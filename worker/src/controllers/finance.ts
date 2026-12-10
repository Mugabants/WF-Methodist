// Finance: entries, approvals, corrections, obligations, statements, exports and member summaries.
// Mirrors src/Controllers/FinanceController.php.
import { Config } from '../core/config';
import { Db, Row } from '../core/db';
import { ApiError, Req, Res, toInt } from '../core/http';
import { Policy } from '../core/policy';
import { Audit } from '../core/support';
import { addDays, fmt, now, today } from '../core/time';
import { formatMoney, money, validate } from '../core/validator';
import { Exporter } from '../services/exporter';
import { Files } from '../services/files';
import { Members } from '../services/members';
import { csvLine, id, ok, paged, requireUnitIn, truthy } from './base';

const SIGNED = "(CASE WHEN t.kind = 'reversal' THEN -t.amount_minor ELSE t.amount_minor END)";
const METHODS = 'cash,bank_deposit,mobile_money,cheque,other';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
type U = { id: number };

function tx(txId: number): Row {
  const t = Db.one('SELECT t.* FROM financial_transactions t WHERE t.id = ?', [txId]);
  if (!t) throw new ApiError(404, 'Transaction not found.');
  return t;
}

function txIn(r: Req, perm: string, txId: number): Row {
  const t = tx(txId);
  if (!Policy.canInPath(r.u, perm, t.org_unit_path)) throw new ApiError(403, 'You do not have permission to do that.');
  return t;
}

function present(t: Row): Row {
  const { org_unit_path: _p, ...out } = t;
  out.amount = formatMoney(Number(t.amount_minor));
  out.signed_amount = t.kind === 'reversal' ? '-' + formatMoney(Number(t.amount_minor)) : formatMoney(Number(t.amount_minor));
  return out;
}

/** WHERE clause shared by list, reports and exports. */
function filters(user: U, query: Row, perm: string): [string, any[]] {
  const q = (k: string) => (typeof query[k] === 'string' ? query[k].trim() : query[k] ?? null);
  const [scope, sp] = Policy.scopeWhere(user, perm, 't.org_unit_path');
  const params: any[] = [...sp];
  let w = scope;
  if (truthy(q('unit_id'))) {
    const path = Db.val('SELECT path FROM org_units WHERE id = ?', [toInt(q('unit_id'))]);
    w += ' AND t.org_unit_path LIKE ?';
    params.push((path ?? '/none/') + '%');
  }
  if (truthy(q('from')) && DATE_RE.test(String(q('from')))) {
    w += ' AND t.occurred_on >= ?';
    params.push(q('from'));
  }
  if (truthy(q('to')) && DATE_RE.test(String(q('to')))) {
    w += ' AND t.occurred_on <= ?';
    params.push(q('to'));
  }
  if (truthy(q('status')) && ['pending', 'approved', 'rejected'].includes(q('status'))) {
    w += ' AND t.status = ?';
    params.push(q('status'));
  }
  if (truthy(q('direction')) && ['income', 'expense'].includes(q('direction'))) {
    w += ' AND t.direction = ?';
    params.push(q('direction'));
  }
  if (truthy(q('category_id'))) {
    w += ' AND t.category_id = ?';
    params.push(toInt(q('category_id')));
  }
  return [w, params];
}

export function categories(_r: Req): Res {
  return ok(Db.all('SELECT id, name, direction FROM financial_categories WHERE is_active = 1 ORDER BY direction, name'));
}

export function index(r: Req): Res {
  let [w, p] = filters(r.u, r.query, 'finance.view');
  const s = r.q('q');
  if (truthy(s)) {
    const like = `%${Db.likeEscape(String(s))}%`;
    w += " AND (t.reference LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')";
    p = [...p, like, like];
  }
  const q = `SELECT t.id, t.org_unit_id, o.name AS unit_name, c.name AS category, t.direction, t.kind, t.amount_minor, t.currency, t.occurred_on,
                    t.payment_method, t.reference, t.description, t.status, t.corrects_id, t.replaces_id, t.created_at, t.decided_at,
                    cu.full_name AS created_by_name, du.full_name AS decided_by_name,
                    (SELECT COUNT(*) FROM attachments a WHERE a.owner_type = 'finance_proof' AND a.owner_id = t.id) AS proof_count
               FROM financial_transactions t JOIN org_units o ON o.id = t.org_unit_id JOIN financial_categories c ON c.id = t.category_id
               JOIN users cu ON cu.id = t.created_by LEFT JOIN users du ON du.id = t.decided_by WHERE ${w} ORDER BY t.occurred_on DESC, t.id DESC`;
  const res = Db.paginate(q, p, ...r.page());
  res.data = res.data.map(present);
  return paged(res);
}

export function show(r: Req): Res {
  const t = txIn(r, 'finance.view', id(r));
  t.unit_name = Db.val('SELECT name FROM org_units WHERE id = ?', [t.org_unit_id]);
  t.category = Db.val('SELECT name FROM financial_categories WHERE id = ?', [t.category_id]);
  t.member = t.member_id ? Db.one('SELECT id, membership_number, first_name, last_name FROM members WHERE id = ?', [t.member_id]) : null;
  t.approvals = Db.all('SELECT a.decision, a.comment, a.decided_at, u.full_name AS reviewer FROM financial_approvals a JOIN users u ON u.id = a.reviewer_id WHERE a.transaction_id = ? ORDER BY a.id', [t.id]);
  t.proofs = Db.all("SELECT id, original_name, mime, size, created_at FROM attachments WHERE owner_type = 'finance_proof' AND owner_id = ?", [t.id]);
  t.created_by_name = Db.val('SELECT full_name FROM users WHERE id = ?', [t.created_by]);
  t.history = Db.all("SELECT a.action, a.created_at, u.full_name AS actor FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE a.entity_type = 'transaction' AND a.entity_id = ? ORDER BY a.id", [t.id]);
  return ok(present(t));
}

function insertEntry(user: U, v: Row, replaces: number | null = null): number {
  const u = requireUnitIn(user, 'finance.record', Number(v.org_unit_id));
  const cat = Db.one('SELECT * FROM financial_categories WHERE id = ? AND is_active = 1', [v.category_id]);
  if (!cat || cat.direction !== v.direction) {
    throw new ApiError(422, 'Validation failed', { category_id: ['Choose a category that matches the transaction type.'] });
  }
  if (v.occurred_on > addDays(today(), 1)) {
    throw new ApiError(422, 'Validation failed', { occurred_on: ['The date cannot be in the future.'] });
  }
  if (truthy(v.member_id)) {
    const m = Db.one('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?', [v.member_id]);
    if (!m || !Policy.canInPath(user, 'finance.record', m.path)) {
      throw new ApiError(422, 'Validation failed', { member_id: ['Member not found in your scope.'] });
    }
  }
  if (truthy(v.obligation_id)) {
    const o = Db.one('SELECT * FROM contribution_obligations WHERE id = ?', [v.obligation_id]);
    if (!o || Number(o.org_unit_id) !== Number(u.id) || v.direction !== 'income') {
      throw new ApiError(422, 'Validation failed', { obligation_id: ['The obligation must belong to the same unit and be income.'] });
    }
  }
  if (truthy(v.reference) && Db.val("SELECT 1 FROM financial_transactions WHERE org_unit_id = ? AND reference = ? AND kind = 'entry' AND status <> 'rejected'", [u.id, v.reference])) {
    throw new ApiError(409, 'A transaction with this reference already exists for this unit.', { reference: ['Duplicate reference.'] });
  }
  const txId = Db.insert('financial_transactions', {
    org_unit_id: u.id, org_unit_path: u.path, category_id: cat.id, direction: v.direction, kind: 'entry',
    amount_minor: v.amount_minor, currency: Config.currency(), occurred_on: v.occurred_on, payment_method: v.payment_method,
    reference: v.reference ?? null, description: v.description ?? null, member_id: v.member_id ?? null,
    obligation_id: v.obligation_id ?? null, replaces_id: replaces, status: 'pending', created_by: user.id,
  });
  Audit.log(user, 'transaction.created', 'transaction', txId, null, { amount_minor: v.amount_minor, direction: v.direction, unit_id: u.id });
  return txId;
}

function entryRules(): Record<string, string> {
  return {
    org_unit_id: 'required|int', direction: 'required|in:income,expense', category_id: 'required|int', amount: 'required',
    occurred_on: 'required|date', payment_method: 'required|in:' + METHODS, reference: 'sometimes|nullable|string|max:80',
    description: 'sometimes|nullable|string|max:500', member_id: 'sometimes|nullable|int', obligation_id: 'sometimes|nullable|int',
  };
}

export function create(r: Req): Res {
  const v = validate(r.body, entryRules());
  v.amount_minor = money(v.amount);
  const txId = Db.tx(() => insertEntry(r.u, v));
  return ok(present(tx(txId)), 201);
}

export function decide(r: Req): Res {
  const txId = id(r);
  const t = txIn(r, 'finance.approve', txId);
  const v = validate(r.body, { decision: 'required|in:approved,rejected', comment: 'sometimes|nullable|string|max:500' });
  if (v.decision === 'rejected' && !truthy(v.comment)) throw new ApiError(422, 'Validation failed', { comment: ['Please give a reason for rejecting.'] });
  if (Number(t.created_by) === Number(r.u.id)) {
    throw new ApiError(403, 'You cannot approve or reject a transaction you recorded. Another authorised person must review it.');
  }
  Db.tx(() => {
    if (tx(txId).status !== 'pending') throw new ApiError(409, 'This transaction has already been reviewed.');
    Db.exec('UPDATE financial_transactions SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?', [v.decision, r.u.id, now(), now(), txId]);
    Db.insert('financial_approvals', { transaction_id: txId, reviewer_id: r.u.id, decision: v.decision, comment: v.comment ?? null, decided_at: now() });
    Audit.log(r.u, 'transaction.' + v.decision, 'transaction', txId, { status: 'pending' }, { status: v.decision, comment: v.comment ?? null });
  });
  return ok(present(tx(txId)));
}

/** Correction = reversal of an approved entry, optionally with a replacement entry. Both then need approval. */
export function correct(r: Req): Res {
  const txId = id(r);
  const t = txIn(r, 'finance.correct', txId);
  const v = validate(r.body, { reason: 'required|string|min:5|max:500', replacement: 'sometimes|nullable|array' });
  if (t.kind !== 'entry' || t.status !== 'approved') throw new ApiError(409, 'Only approved entries can be corrected. Reject pending entries instead.');
  let newId: number | null = null;
  const revId = Db.tx(() => {
    if (Db.val("SELECT 1 FROM financial_transactions WHERE corrects_id = ? AND kind = 'reversal' AND status IN ('pending','approved')", [t.id])) {
      throw new ApiError(409, 'This record already has a correction in progress or applied.');
    }
    const rev = Db.insert('financial_transactions', {
      org_unit_id: t.org_unit_id, org_unit_path: t.org_unit_path, category_id: t.category_id, direction: t.direction,
      kind: 'reversal', amount_minor: t.amount_minor, currency: t.currency, occurred_on: t.occurred_on,
      payment_method: t.payment_method, reference: null, description: 'Reversal: ' + v.reason, member_id: t.member_id,
      obligation_id: t.obligation_id, corrects_id: t.id, status: 'pending', created_by: r.u.id,
    });
    Audit.log(r.u, 'transaction.reversal_created', 'transaction', Number(t.id), null, { reversal_id: rev, reason: v.reason });
    Audit.log(r.u, 'transaction.created', 'transaction', rev, null, { reverses: Number(t.id) });
    if (truthy(v.replacement) && typeof v.replacement === 'object') {
      const rep = validate({ org_unit_id: t.org_unit_id, direction: t.direction, ...v.replacement }, entryRules());
      if (v.replacement.org_unit_id === undefined) rep.org_unit_id = t.org_unit_id;
      rep.amount_minor = money(rep.amount);
      if (truthy(rep.reference) && rep.reference === t.reference) rep.reference += '-C';
      newId = insertEntry(r.u, rep, Number(t.id));
    }
    return rev;
  });
  return ok({ reversal_id: revId, replacement_id: newId }, 201);
}

export async function attachProof(r: Req): Promise<Res> {
  const txId = id(r);
  const t = tx(txId);
  if (!Policy.canInPath(r.u, 'finance.record', t.org_unit_path)) throw new ApiError(403, 'You do not have permission to do that.');
  const up = await Files.upload(Files.pick(r.files, 'file'), Files.PROOF, 6 * 1048576);
  const aid = Db.tx(() => {
    const x = up.record('finance_proof', txId, Number(r.u.id));
    Audit.log(r.u, 'transaction.proof_added', 'transaction', txId, null, { attachment_id: x });
    return x;
  });
  return ok({ id: aid }, 201);
}

/* ---------- obligations ---------- */
export function obligations(r: Req): Res {
  const [scope, p] = Policy.scopeWhere(r.u, 'finance.view', 'o.path');
  const rows = Db.all(
    `SELECT ob.id, ob.description, ob.due_on, ob.amount_minor, ob.org_unit_id, o.name AS unit_name, ob.member_id,
            TRIM(COALESCE(m.first_name,'') || ' ' || COALESCE(m.last_name,'')) AS member_name, m.membership_number,
            COALESCE((SELECT SUM(CASE WHEN t.kind='reversal' THEN -t.amount_minor ELSE t.amount_minor END) FROM financial_transactions t WHERE t.obligation_id = ob.id AND t.status = 'approved'), 0) AS paid_minor
       FROM contribution_obligations ob JOIN org_units o ON o.id = ob.org_unit_id LEFT JOIN members m ON m.id = ob.member_id WHERE ${scope} ORDER BY ob.due_on`, p);
  const t = today();
  const out: Row[] = [];
  const want = r.q('status');
  for (const row of rows) {
    row.outstanding_minor = Math.max(0, Number(row.amount_minor) - Number(row.paid_minor));
    row.status = row.outstanding_minor === 0 ? 'paid' : row.due_on < t ? 'overdue' : 'open';
    for (const k of ['amount', 'paid', 'outstanding']) row[k] = formatMoney(Math.max(0, Number(row[k + '_minor'])));
    if (truthy(want) && want !== row.status) continue;
    out.push(row);
  }
  return ok(out);
}

export function createObligation(r: Req): Res {
  const v = validate(r.body, { org_unit_id: 'required|int', description: 'required|string|max:200', due_on: 'required|date', amount: 'required', member_id: 'sometimes|nullable|int' });
  requireUnitIn(r.u, 'finance.record', v.org_unit_id);
  if (truthy(v.member_id)) {
    const mp = Db.val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?', [v.member_id]);
    if (!truthy(mp) || !Policy.canInPath(r.u, 'finance.record', String(mp))) {
      throw new ApiError(422, 'Validation failed', { member_id: ['Member not found in your scope.'] });
    }
  }
  const amount = money(v.amount);
  const oid = Db.tx(() => {
    const x = Db.insert('contribution_obligations', {
      org_unit_id: v.org_unit_id, member_id: v.member_id ?? null, description: v.description,
      due_on: v.due_on, amount_minor: amount, created_by: r.u.id,
    });
    Audit.log(r.u, 'obligation.created', 'obligation', x, null, v);
    return x;
  });
  return ok({ id: oid }, 201);
}

/* ---------- statements & reports ---------- */
function statementData(user: U, query: Row, perm = 'finance.view'): Row {
  let [w, p] = filters(user, query, perm);
  if (!truthy(query.status)) w += " AND t.status = 'approved'";
  const totals = Db.all(`SELECT t.direction, SUM(${SIGNED}) AS total FROM financial_transactions t WHERE ${w} GROUP BY t.direction`, p);
  let income = 0;
  let expense = 0;
  for (const row of totals) {
    if (row.direction === 'income') income = Number(row.total);
    else expense = Number(row.total);
  }
  const byCat = Db.all(`SELECT c.name AS category, t.direction, SUM(${SIGNED}) AS total FROM financial_transactions t JOIN financial_categories c ON c.id = t.category_id WHERE ${w} GROUP BY c.id, t.direction ORDER BY t.direction, total DESC`, p);
  const byMonth = Db.all(`SELECT substr(t.occurred_on,1,7) AS month, t.direction, SUM(${SIGNED}) AS total FROM financial_transactions t WHERE ${w} GROUP BY month, t.direction ORDER BY month`, p);
  const byUnit = Db.all(`SELECT o.name AS unit, t.direction, SUM(${SIGNED}) AS total FROM financial_transactions t JOIN org_units o ON o.id = t.org_unit_id WHERE ${w} GROUP BY o.id, t.direction ORDER BY o.name`, p);
  return { income_minor: income, expense_minor: expense, net_minor: income - expense, by_category: byCat, by_month: byMonth, by_unit: byUnit };
}

const signedMoney = (n: number) => (n < 0 ? '-' : '') + formatMoney(Math.abs(n));

export function statement(r: Req): Res {
  const d = statementData(r.u, r.query);
  return ok({
    ...d, currency: Config.currency(),
    income: formatMoney(Math.max(0, d.income_minor)), expense: formatMoney(Math.max(0, d.expense_minor)), net: signedMoney(d.net_minor),
  });
}

export function pendingCount(r: Req): Res {
  const [scope, p] = Policy.scopeWhere(r.u, 'finance.approve', 't.org_unit_path');
  return ok({ pending: Number(Db.val(`SELECT COUNT(*) FROM financial_transactions t WHERE t.status = 'pending' AND t.created_by <> ? AND ${scope}`, [r.u.id, ...p])) });
}

export async function exportFile(r: Req): Promise<Res> {
  const format = r.q('format', 'csv');
  if (!['csv', 'xlsx', 'pdf'].includes(format)) throw new ApiError(422, 'Format must be csv, xlsx or pdf.');
  let [w, p] = filters(r.u, r.query, 'finance.export');
  if (!truthy(r.q('status'))) w += " AND t.status = 'approved'";
  const rows = Db.all(
    `SELECT t.occurred_on, o.name AS unit, c.name AS category, t.direction, t.kind, t.amount_minor, t.payment_method, t.reference, t.description, t.status, cu.full_name AS recorded_by
       FROM financial_transactions t JOIN org_units o ON o.id = t.org_unit_id JOIN financial_categories c ON c.id = t.category_id JOIN users cu ON cu.id = t.created_by
      WHERE ${w} ORDER BY t.occurred_on, t.id`, p);
  const cur = Config.currency();
  const head = ['Date', 'Unit', 'Category', 'Type', 'Entry', `Amount (${cur})`, 'Method', 'Reference', 'Description', 'Status', 'Recorded by'];
  let income = 0;
  let expense = 0;
  const data = rows.map((row) => {
    const signed = row.kind === 'reversal' ? -Number(row.amount_minor) : Number(row.amount_minor);
    if (row.direction === 'income') income += signed;
    else expense += signed;
    return [row.occurred_on, row.unit, row.category, row.direction, row.kind, signedMoney(signed), row.payment_method, row.reference, row.description, row.status, row.recorded_by];
  });
  Audit.log(r.u, 'finance.exported', 'transaction', null, null, { format, rows: rows.length });
  const name = 'finance-' + today().replace(/-/g, '');
  const net = income - expense;
  const sumLines = [`Total income: ${formatMoney(income)}   Total expenditure: ${formatMoney(expense)}   Net: ${signedMoney(net)} ${cur}`];
  if (format === 'xlsx') {
    const xrows: any[][] = [head];
    for (const d of data) xrows.push(d.map((c) => (typeof c === 'string' ? Members.csvSafe(c) : c)));
    xrows.push([]);
    xrows.push(['Total income', '', '', '', '', formatMoney(income)]);
    xrows.push(['Total expenditure', '', '', '', '', formatMoney(expense)]);
    xrows.push(['Net', '', '', '', '', signedMoney(net)]);
    return Res.raw(await Exporter.xlsx('Transactions', xrows), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${name}.xlsx`);
  }
  if (format === 'pdf') {
    const sub = `Income and expenditure · ${truthy(r.q('from')) ? r.q('from') : 'start'} to ${truthy(r.q('to')) ? r.q('to') : 'today'} · generated ${fmt(Date.now()).slice(0, 16)}`;
    return Res.raw(Exporter.pdf('WFMUCW Financial Statement', sub, head, data, [9, 14, 12, 7, 7, 9, 9, 10, 18, 7, 11], sumLines), 'application/pdf', `${name}.pdf`);
  }
  let out = csvLine(head);
  for (const d of data) out += csvLine(d.map(Members.csvSafe));
  return Res.raw(out, 'text/csv; charset=utf-8', `${name}.csv`);
}

/* ---------- summaries for members ---------- */
export function publishSummary(r: Req): Res {
  const v = validate(r.body, { org_unit_id: 'required|int', title: 'required|string|max:160', period_start: 'required|date', period_end: 'required|date' });
  const u = requireUnitIn(r.u, 'finance.publish', v.org_unit_id);
  if (v.period_end < v.period_start) throw new ApiError(422, 'Validation failed', { period_end: ['The end must not be before the start.'] });
  const d = statementData(r.u, { unit_id: String(u.id), from: v.period_start, to: v.period_end }, 'finance.publish');
  const pending = Number(Db.val("SELECT COUNT(*) FROM financial_transactions WHERE org_unit_path LIKE ? AND status = 'pending' AND occurred_on BETWEEN ? AND ?", [u.path + '%', v.period_start, v.period_end]));
  const totals = {
    income_minor: d.income_minor, expense_minor: d.expense_minor, net_minor: d.net_minor,
    by_category: d.by_category.map((c: Row) => ({ category: c.category, direction: c.direction, total_minor: Number(c.total) })), pending_excluded: pending,
  };
  const sid = Db.tx(() => {
    const x = Db.insert('financial_summaries', {
      org_unit_id: u.id, title: v.title, period_start: v.period_start, period_end: v.period_end,
      totals_json: JSON.stringify(totals), currency: Config.currency(), published_by: r.u.id, published_at: now(),
    });
    Audit.log(r.u, 'summary.published', 'financial_summary', x, null, { unit_id: u.id, title: v.title });
    return x;
  });
  return ok({ id: sid }, 201);
}

export function unpublishSummary(r: Req): Res {
  const s = Db.one('SELECT s.*, o.path FROM financial_summaries s JOIN org_units o ON o.id = s.org_unit_id WHERE s.id = ?', [id(r)]);
  if (!s) throw new ApiError(404, 'Summary not found.');
  if (!Policy.canInPath(r.u, 'finance.publish', s.path)) throw new ApiError(403, 'You do not have permission to do that.');
  Db.tx(() => {
    Db.exec('UPDATE financial_summaries SET unpublished_at = ? WHERE id = ? AND unpublished_at IS NULL', [now(), s.id]);
    Audit.log(r.u, 'summary.unpublished', 'financial_summary', Number(s.id));
  });
  return ok({ id: Number(s.id) });
}

export function adminSummaries(r: Req): Res {
  const [scope, p] = Policy.scopeWhere(r.u, 'finance.publish', 'o.path');
  return ok(Db.all(`SELECT s.id, s.title, s.period_start, s.period_end, s.published_at, s.unpublished_at, o.name AS unit_name FROM financial_summaries s JOIN org_units o ON o.id = s.org_unit_id WHERE ${scope} ORDER BY s.id DESC LIMIT 100`, p));
}

/** Member-facing: only published aggregates for units above or equal to the member's own unit. */
export function memberSummaries(r: Req): Res {
  const path = Db.val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [r.u.id]);
  if (!truthy(path)) return ok([]);
  const rows = Db.all(
    `SELECT s.id, s.title, s.period_start, s.period_end, s.published_at, s.totals_json, s.currency, o.name AS unit_name
       FROM financial_summaries s JOIN org_units o ON o.id = s.org_unit_id WHERE s.unpublished_at IS NULL AND ? LIKE o.path || '%' ORDER BY s.published_at DESC LIMIT 50`, [path]);
  return ok(rows.map(({ totals_json, ...row }) => {
    const t = JSON.parse(String(totals_json));
    return {
      ...row,
      income: formatMoney(Math.max(0, t.income_minor)),
      expense: formatMoney(Math.max(0, t.expense_minor)),
      net: signedMoney(t.net_minor),
      categories: t.by_category.map((c: Row) => ({ category: c.category, direction: c.direction, total: formatMoney(Math.max(0, c.total_minor)) })),
    };
  }));
}
