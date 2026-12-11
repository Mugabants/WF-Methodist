// Members, cards and the opt-in directory: src/Controllers/MemberController.php and DirectoryController.php.
import { Config } from '../core/config';
import { Db, Row } from '../core/db';
import { ApiError, Req, Res, toInt } from '../core/http';
import { Policy } from '../core/policy';
import { Audit } from '../core/support';
import { fmt } from '../core/time';
import { validate } from '../core/validator';
import { Files } from '../services/files';
import { Members } from '../services/members';
import { Community } from '../services/community';
import { csvLine, id, intersectKeys, mbSubstr, ok, paged, parseCsv, requireUnitIn, truthy } from './base';

function scoped(r: Req, perm: string, memberId: number): Row {
  const m = Members.find(memberId);
  if (!Policy.canInPath(r.u, perm, m.unit_path)) throw new ApiError(403, 'You do not have permission to do that.');
  return m;
}

function listQuery(r: Req, perm: string): [string, any[]] {
  const [scope, scopeParams] = Policy.scopeWhere(r.u, perm, 'o.path');
  const params: any[] = [...scopeParams];
  let q = `SELECT m.id, m.membership_number, m.first_name, m.last_name, m.email, m.phone, m.status, m.joined_on, m.org_unit_id,
                  o.name AS unit_name, o.code AS unit_code, m.photo_attachment_id, (m.user_id IS NOT NULL) AS has_login
             FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE ${scope} AND m.deleted_at IS NULL`;
  const s = r.q('q');
  if (truthy(s)) {
    const like = `%${Db.likeEscape(String(s))}%`;
    q += " AND (m.first_name LIKE ? ESCAPE '\\' OR m.last_name LIKE ? ESCAPE '\\' OR m.membership_number LIKE ? ESCAPE '\\' OR m.email LIKE ? ESCAPE '\\' OR m.phone LIKE ? ESCAPE '\\')";
    params.push(like, like, like, like, like);
  }
  const st = r.q('status');
  if (truthy(st) && Members.STATUSES.includes(st)) {
    q += ' AND m.status = ?';
    params.push(st);
  }
  const u = r.q('unit_id');
  if (truthy(u)) {
    const path = Db.val('SELECT path FROM org_units WHERE id = ?', [toInt(u)]);
    if (truthy(path)) {
      q += ' AND o.path LIKE ?';
      params.push(path + '%');
    }
  }
  return [q + ' ORDER BY m.last_name, m.first_name, m.id', params];
}

export function index(r: Req): Res {
  const [q, p] = listQuery(r, 'members.view');
  return paged(Db.paginate(q, p, ...r.page()));
}

export function show(r: Req): Res {
  return ok(Members.present(scoped(r, 'members.view', id(r))));
}

export function create(r: Req): Res {
  const v = validate(r.body, {
    first_name: 'required|string|max:80', last_name: 'required|string|max:80', org_unit_id: 'required|int',
    email: 'sometimes|nullable|email', phone: 'sometimes|nullable|string|max:40', address: 'sometimes|nullable|string|max:300',
    dob: 'sometimes|nullable|date', status: 'sometimes|in:pending,active,inactive,suspended,deceased', joined_on: 'sometimes|nullable|date',
  });
  requireUnitIn(r.u, 'members.manage', v.org_unit_id);
  const mid = Members.createRecord(v);
  Members.audit(r.u, 'member.created', mid, null, v);
  return ok(Members.present(Members.find(mid)), 201);
}

export function update(r: Req): Res {
  const mid = id(r);
  const m = scoped(r, 'members.manage', mid);
  const v = validate(r.body, {
    first_name: 'sometimes|string|max:80', last_name: 'sometimes|string|max:80', org_unit_id: 'sometimes|int',
    email: 'sometimes|nullable|email', phone: 'sometimes|nullable|string|max:40', address: 'sometimes|nullable|string|max:300',
    dob: 'sometimes|nullable|date', status: 'sometimes|in:pending,active,inactive,suspended,deceased',
  });
  if (v.org_unit_id !== undefined && v.org_unit_id !== null && v.org_unit_id !== Number(m.org_unit_id)) {
    requireUnitIn(r.u, 'members.manage', v.org_unit_id);
  }
  Db.tx(() => {
    Db.update('members', mid, v);
    if (m.user_id && v.org_unit_id != null && v.org_unit_id !== Number(m.org_unit_id)) {
      // Keep the member role at the member's own section, so their news, events and directory follow the move.
      Db.exec("UPDATE role_assignments SET org_unit_id = ? WHERE user_id = ? AND org_unit_id = ? AND role_id = (SELECT id FROM roles WHERE slug = 'member')",
        [v.org_unit_id, Number(m.user_id), Number(m.org_unit_id)]);
    }
    if (m.user_id && (v.first_name != null || v.last_name != null)) {
      Db.update('users', Number(m.user_id), { full_name: `${v.first_name ?? m.first_name} ${v.last_name ?? m.last_name}` });
    }
    Members.audit(r.u, 'member.updated', mid, intersectKeys(m, v), v);
  });
  return ok(Members.present(Members.find(mid)));
}

export async function photo(r: Req): Promise<Res> {
  const mid = id(r);
  scoped(r, 'members.manage', mid);
  const aid = await Files.storePhoto(Files.pick(r.files, 'photo'), 'member_photo', mid, Number(r.u.id));
  Db.update('members', mid, { photo_attachment_id: aid });
  Members.audit(r.u, 'member.photo_changed', mid, null, { attachment_id: aid });
  return ok(Members.present(Members.find(mid)));
}

export function exportCsv(r: Req): Res {
  const [q, p] = listQuery(r, 'members.export');
  const rows = Db.all(q, p);
  let out = csvLine(['Membership number', 'First name', 'Last name', 'Email', 'Phone', 'Status', 'Section', 'Joined']);
  for (const row of rows) {
    out += csvLine([row.membership_number, row.first_name, row.last_name, row.email, row.phone, row.status, row.unit_name, row.joined_on].map(Members.csvSafe));
  }
  Audit.log(r.u, 'member.exported', 'member', null, null, { rows: rows.length });
  return Res.raw(out, 'text/csv; charset=utf-8', `members-${fmt(Date.now(), true).replace(/-/g, '')}.csv`);
}

/** CSV columns: first_name,last_name,email,phone,unit_code[,status]. All-or-nothing per file after validation. */
export function importCsv(r: Req): Res {
  const f = Files.pick(r.files, 'file');
  if (f.size > 2 * 1048576) throw new ApiError(422, 'Upload a CSV file smaller than 2 MB.');
  const rows = parseCsv(new TextDecoder().decode(f.bytes));
  const head = (rows[0] ?? []).map((c) => c.replace(/^[ \t\n\r\0\x0B﻿]+|[ \t\n\r\0\x0B﻿]+$/g, '').toLowerCase());
  for (const req of ['first_name', 'last_name', 'unit_code']) {
    if (!head.includes(req)) throw new ApiError(422, `The CSV must have a '${req}' column.`);
  }
  const errors: Row[] = [];
  const valid: Row[] = [];
  let line = 1;
  for (const cols of rows.slice(1)) {
    if (line >= 2001) break;
    line++;
    if (cols.length === 1 && cols[0].trim() === '') continue;
    const row: Row = {};
    head.forEach((h, i) => (row[h] = cols[i] ?? ''));
    try {
      const v = validate(row, {
        first_name: 'required|string|max:80', last_name: 'required|string|max:80',
        email: 'sometimes|nullable|email', phone: 'sometimes|nullable|string|max:40',
        unit_code: 'required|string|max:12', status: 'sometimes|nullable|in:pending,active,inactive,suspended',
      });
      const u = Db.one('SELECT id, path FROM org_units WHERE code = ?', [String(v.unit_code).toUpperCase()]);
      if (!u || !Policy.canInPath(r.u, 'members.import', u.path)) {
        throw new ApiError(422, 'x', { unit_code: ['Unknown unit or outside your scope.'] });
      }
      valid.push({ first_name: v.first_name, last_name: v.last_name, email: v.email ?? null, phone: v.phone ?? null, org_unit_id: Number(u.id), status: v.status ?? 'active' });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      errors.push({ line, errors: e.errors });
    }
  }
  if (errors.length) throw new ApiError(422, 'The file has errors; nothing was imported.', { rows: errors.slice(0, 50) as any });
  Db.tx(() => {
    for (const d of valid) Members.createRecord(d);
    Audit.log(r.u, 'member.imported', 'member', null, null, { rows: valid.length });
  });
  return ok({ imported: valid.length }, 201);
}

export function stats(r: Req): Res {
  const [scope, p] = Policy.scopeWhere(r.u, 'members.view', 'o.path');
  const by = Db.all(`SELECT m.status, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE ${scope} AND m.deleted_at IS NULL GROUP BY m.status`, p);
  const byUnit = Db.all(`SELECT o.id, o.name, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE ${scope} AND m.deleted_at IS NULL AND m.status = 'active' GROUP BY o.id ORDER BY n DESC LIMIT 20`, p);
  const total = by.reduce((a, b) => a + Number(b.n), 0);
  return ok({ total, by_status: by, by_unit: byUnit });
}

export async function destroy(r: Req): Promise<Res> {
  const mid = id(r);
  scoped(r, 'members.manage', mid);
  return ok({ id: mid, result: await Members.erase(r.u as any, mid) });
}

export function reissueCard(r: Req): Res {
  const mid = id(r);
  scoped(r, 'members.manage', mid);
  Db.tx(() => {
    Members.issueCard(mid);
    Members.audit(r.u, 'member.card_reissued', mid, null, null);
  });
  return ok({ message: 'A new card was issued. The previous QR code no longer verifies.' });
}

/** Own digital card. */
export function myCard(r: Req): Res {
  const m = Db.one(
    `SELECT m.id, m.first_name, m.last_name, m.membership_number, m.status, m.photo_attachment_id, o.name AS unit_name, c.verify_token
       FROM members m JOIN org_units o ON o.id = m.org_unit_id
       JOIN membership_cards c ON c.member_id = m.id AND c.revoked_at IS NULL WHERE m.user_id = ?`,
    [r.u.id],
  );
  if (!m) throw new ApiError(404, 'No membership card found.');
  m.verify_url = `${(Config.get('APP_URL', '') ?? '').replace(/\/+$/, '')}/app/#/verify/${m.verify_token}`;
  return ok(m);
}

/** Public verification: reveals only first name, initial, status and branch. */
export function verify(r: Req): Res {
  const t = r.params.token ?? '';
  const row = /^[a-f0-9]{32}$/.test(t) ? Db.one(
    `SELECT m.first_name, m.last_name, m.status, m.membership_number, o.name AS unit_name
       FROM membership_cards c JOIN members m ON m.id = c.member_id JOIN org_units o ON o.id = m.org_unit_id
      WHERE c.verify_token = ? AND c.revoked_at IS NULL`,
    [t],
  ) : null;
  if (!row) return ok({ valid: false });
  return ok({ valid: row.status === 'active', status: row.status, name: `${row.first_name} ${mbSubstr(row.last_name, 0, 1)}.`, unit: row.unit_name, membership_number: row.membership_number });
}

/* ---------------- directory ---------------- */

function prefs(m: Row): Row {
  return { opt_in: !!Number(m.directory_opt_in), show_phone: !!Number(m.directory_show_phone), show_email: !!Number(m.directory_show_email) };
}

export function directory(r: Req): Res {
  const me = Community.member(Number(r.u.id));
  const scope = r.q('scope') === 'district' ? 'district' : 'branch';
  const base = Community.directoryBase(me, scope);
  let q = `SELECT m.id, m.first_name, m.last_name, o.name AS unit_name,
                  CASE WHEN m.directory_show_phone = 1 THEN m.phone END AS phone,
                  CASE WHEN m.directory_show_email = 1 THEN m.email END AS email,
                  m.photo_attachment_id, (m.user_id = ?) AS is_me
             FROM members m JOIN org_units o ON o.id = m.org_unit_id
            WHERE m.directory_opt_in = 1 AND m.status = 'active' AND o.path LIKE ? ESCAPE '\\'`;
  const p: any[] = [r.u.id, Db.likeEscape(base) + '%'];
  const s = r.q('q');
  if (truthy(s)) {
    q += " AND (m.first_name || ' ' || m.last_name) LIKE ? ESCAPE '\\'";
    p.push(`%${Db.likeEscape(String(s))}%`);
  }
  const res = Db.paginate(q + ' ORDER BY m.last_name, m.first_name', p, ...r.page());
  res.data = res.data.map((row) => ({ ...row, is_me: !!Number(row.is_me) }));
  res.meta.scope = scope;
  res.meta.listed = !!Number(me.directory_opt_in);
  return paged(res);
}

export function directorySettings(r: Req): Res {
  return ok(prefs(Community.member(Number(r.u.id), false)));
}

export function updateDirectorySettings(r: Req): Res {
  const me = Community.member(Number(r.u.id), false);
  const v = validate(r.body, { opt_in: 'required|bool', show_phone: 'sometimes|bool', show_email: 'sometimes|bool' });
  const up = {
    directory_opt_in: v.opt_in ? 1 : 0,
    directory_show_phone: v.opt_in && (v.show_phone ?? false) ? 1 : 0,
    directory_show_email: v.opt_in && (v.show_email ?? false) ? 1 : 0,
  };
  Db.tx(() => {
    Db.update('members', Number(me.id), up);
    Members.audit(r.u, 'member.directory_settings', Number(me.id), prefs(me), prefs(up));
  });
  return ok(prefs(up));
}
