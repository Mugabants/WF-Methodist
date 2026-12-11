// Prayer requests, dashboard and audit log: src/Controllers/PrayerController.php and ReportController.php.
import { Config } from '../core/config';
import { Db, Row } from '../core/db';
import { ApiError, Req, Res } from '../core/http';
import { Policy } from '../core/policy';
import { Audit, Push } from '../core/support';
import { addMonths, now, today } from '../core/time';
import { formatMoney, validate } from '../core/validator';
import { Community } from '../services/community';
import { id, ok, paged, truthy } from './base';

const MEMBER_COLS = `p.id, p.body, p.visibility, p.status, p.answered_at, p.created_at, p.is_anonymous,
    CASE WHEN p.is_anonymous = 1 AND m.user_id <> ? THEN NULL ELSE m.first_name || ' ' || substr(m.last_name, 1, 1) || '.' END AS author,
    (m.user_id = ?) AS is_mine,
    (SELECT COUNT(*) FROM prayer_support s WHERE s.prayer_id = p.id) AS prayed_count,
    EXISTS (SELECT 1 FROM prayer_support s WHERE s.prayer_id = p.id AND s.user_id = ?) AS i_prayed`;

const shape = (x: Row): Row => ({ ...x, is_mine: !!Number(x.is_mine), i_prayed: !!Number(x.i_prayed), is_anonymous: !!Number(x.is_anonymous), prayed_count: Number(x.prayed_count) });

export function index(r: Req): Res {
  const uid = Number(r.u.id);
  const tab = r.q('tab') === 'mine' ? 'mine' : 'wall';
  const me = Community.member(uid, tab === 'wall');
  let q = `SELECT ${MEMBER_COLS} FROM prayer_requests p JOIN members m ON m.id = p.member_id WHERE `;
  const p: any[] = [uid, uid, uid];
  if (tab === 'mine') {
    q += 'p.member_id = ?';
    p.push(me.id);
  } else {
    q += "p.org_unit_id = ? AND p.visibility = 'branch' AND p.status = 'approved'";
    p.push(me.org_unit_id);
  }
  const res = Db.paginate(q + ' ORDER BY (p.answered_at IS NOT NULL), p.created_at DESC', p, ...r.page());
  res.data = res.data.map(shape);
  return paged(res);
}

export function create(r: Req): Res {
  const me = Community.member(Number(r.u.id));
  const v = validate(r.body, { body: 'required|string|min:5|max:1000', is_anonymous: 'sometimes|bool', visibility: 'sometimes|in:branch,leaders' });
  const open = Number(Db.val("SELECT COUNT(*) FROM prayer_requests WHERE member_id = ? AND status = 'pending'", [me.id]));
  if (open >= 5) throw new ApiError(429, 'You have 5 requests waiting for review. Please wait until your leaders have seen them.');
  const pid = Db.tx(() => {
    const x = Db.insert('prayer_requests', {
      member_id: me.id, org_unit_id: me.org_unit_id, body: v.body, is_anonymous: v.is_anonymous ? 1 : 0, visibility: v.visibility ?? 'branch',
    });
    Audit.log(r.u, 'prayer.created', 'prayer', x, null, { visibility: v.visibility ?? 'branch' });
    return x;
  });
  return ok({ id: pid, status: 'pending' }, 201);
}

/** An approved branch-wall request in the caller's own branch. */
function wallItem(r: Req): Row {
  const me = Community.member(Number(r.u.id));
  const p = Db.one("SELECT * FROM prayer_requests WHERE id = ? AND org_unit_id = ? AND visibility = 'branch' AND status = 'approved'", [id(r), me.org_unit_id]);
  if (!p) throw new ApiError(404, 'Prayer request not found.');
  return p;
}

function mine(r: Req): Row {
  const me = Community.member(Number(r.u.id), false);
  const p = Db.one('SELECT * FROM prayer_requests WHERE id = ? AND member_id = ?', [id(r), me.id]);
  if (!p) throw new ApiError(404, 'Prayer request not found.');
  return p;
}

function counts(pid: number, uid: number): Row {
  return {
    id: pid,
    prayed_count: Number(Db.val('SELECT COUNT(*) FROM prayer_support WHERE prayer_id = ?', [pid])),
    i_prayed: !!Db.val('SELECT 1 FROM prayer_support WHERE prayer_id = ? AND user_id = ?', [pid, uid]),
  };
}

export function pray(r: Req): Res {
  const p = wallItem(r);
  Db.exec('INSERT INTO prayer_support(prayer_id, user_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING', [p.id, r.u.id, now()]);
  return ok(counts(Number(p.id), Number(r.u.id)));
}

export function unpray(r: Req): Res {
  const p = wallItem(r);
  Db.exec('DELETE FROM prayer_support WHERE prayer_id = ? AND user_id = ?', [p.id, r.u.id]);
  return ok(counts(Number(p.id), Number(r.u.id)));
}

export function answered(r: Req): Res {
  const p = mine(r);
  const v = validate(r.body, { answered: 'sometimes|bool' });
  const ans = v.answered ?? true;
  Db.tx(() => {
    Db.update('prayer_requests', Number(p.id), { answered_at: ans ? now() : null });
    Audit.log(r.u, ans ? 'prayer.answered' : 'prayer.unanswered', 'prayer', Number(p.id));
  });
  return ok({ id: Number(p.id), answered: ans });
}

export function destroy(r: Req): Res {
  const p = mine(r);
  Db.tx(() => {
    Db.exec('DELETE FROM prayer_requests WHERE id = ?', [p.id]);
    Audit.log(r.u, 'prayer.withdrawn', 'prayer', Number(p.id));
  });
  return ok({ id: Number(p.id) });
}

export function adminList(r: Req): Res {
  const [scope, sp] = Policy.scopeWhere(r.u, 'prayers.moderate', 'o.path');
  const p: any[] = [...sp];
  let q = `SELECT p.id, p.body, p.visibility, p.status, p.is_anonymous, p.answered_at, p.created_at, p.moderated_at, p.moderation_note,
                  m.first_name || ' ' || m.last_name AS member_name, m.membership_number, o.name AS unit_name, mu.full_name AS moderated_by_name,
                  (SELECT COUNT(*) FROM prayer_support s WHERE s.prayer_id = p.id) AS prayed_count
             FROM prayer_requests p JOIN members m ON m.id = p.member_id JOIN org_units o ON o.id = p.org_unit_id
             LEFT JOIN users mu ON mu.id = p.moderated_by
            WHERE ${scope}`;
  const st = r.q('status');
  if (['pending', 'approved', 'hidden'].includes(st)) {
    q += ' AND p.status = ?';
    p.push(st);
  }
  const vis = r.q('visibility');
  if (['branch', 'leaders'].includes(vis)) {
    q += ' AND p.visibility = ?';
    p.push(vis);
  }
  const res = Db.paginate(q + " ORDER BY (p.status = 'pending') DESC, p.created_at DESC", p, ...r.page());
  res.data = res.data.map((x) => ({ ...x, is_anonymous: !!Number(x.is_anonymous), prayed_count: Number(x.prayed_count) }));
  return paged(res);
}

export function pendingCount(r: Req): Res {
  const [scope, sp] = Policy.scopeWhere(r.u, 'prayers.moderate', 'o.path');
  return ok({ count: Number(Db.val(`SELECT COUNT(*) FROM prayer_requests p JOIN org_units o ON o.id = p.org_unit_id WHERE p.status = 'pending' AND ${scope}`, sp)) });
}

export function moderate(r: Req): Res {
  const p = Db.one('SELECT p.*, o.path, m.user_id AS author_user_id FROM prayer_requests p JOIN org_units o ON o.id = p.org_unit_id JOIN members m ON m.id = p.member_id WHERE p.id = ?', [id(r)]);
  if (!p) throw new ApiError(404, 'Prayer request not found.');
  if (!Policy.canInPath(r.u, 'prayers.moderate', p.path)) throw new ApiError(403, 'You do not have permission to do that.');
  const v = validate(r.body, { decision: 'required|in:approved,hidden', note: 'sometimes|nullable|string|max:300' });
  Db.tx(() => {
    Db.update('prayer_requests', Number(p.id), { status: v.decision, moderated_by: r.u.id, moderated_at: now(), moderation_note: v.note ?? null });
    Audit.log(r.u, 'prayer.' + v.decision, 'prayer', Number(p.id), { status: p.status }, { status: v.decision });
    if (p.author_user_id && p.status !== v.decision) {
      const [title, body] = p.visibility === 'leaders'
        ? ['Your leaders have read your prayer request', 'They are praying with you.']
        : v.decision === 'approved'
          ? ['Your prayer request is on the section wall', 'Members of your section can now pray with you.']
          : ['Your prayer request was not shared', v.note ?? 'A leader reviewed it and kept it off the section wall.'];
      Db.insert('notifications', { user_id: p.author_user_id, type: 'prayer_moderated', title, body, data_json: JSON.stringify({ prayer_id: Number(p.id) }), created_at: now() });
      Push.send([Number(p.author_user_id)], title, body, { prayer_id: Number(p.id) });
    }
  });
  return ok({ id: Number(p.id), status: v.decision });
}

/* ---------------- reports ---------------- */

export function dashboard(r: Req): Res {
  const u = r.u;
  const out: Row = { currency: Config.currency() };
  const since = addMonths(today(), -11).slice(0, 8) + '01';
  const [ms, mp] = Policy.scopeWhere(u, 'reports.view', 'o.path');
  const members: Row = {
    by_status: Db.all(`SELECT m.status, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE ${ms} AND m.deleted_at IS NULL GROUP BY m.status`, mp),
    by_unit: Db.all(`SELECT o.name, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE ${ms} AND m.deleted_at IS NULL AND m.status = 'active' GROUP BY o.id ORDER BY n DESC LIMIT 12`, mp),
    joined_by_month: Db.all(`SELECT substr(m.joined_on,1,7) AS month, COUNT(*) AS n FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE ${ms} AND m.deleted_at IS NULL AND m.joined_on >= ? GROUP BY month ORDER BY month`, [...mp, since]),
  };
  members.total = members.by_status.reduce((a: number, b: Row) => a + Number(b.n), 0);
  members.active = Number(members.by_status.find((s: Row) => s.status === 'active')?.n ?? 0);
  members.inactive = members.total - members.active;
  out.members = members;

  out.events = {
    upcoming: Number(Db.val(`SELECT COUNT(*) FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE ${ms} AND e.status = 'published' AND e.starts_at >= ?`, [...mp, now()])),
    recent: Db.all(`SELECT e.id, e.title, e.starts_at,
            (SELECT COUNT(*) FROM event_registrations x WHERE x.event_id = e.id AND x.status = 'registered') AS registered,
            (SELECT COUNT(*) FROM attendance a JOIN event_registrations x ON x.id = a.registration_id WHERE x.event_id = e.id) AS attended
       FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE ${ms} AND e.status = 'published' AND e.starts_at < ? ORDER BY e.starts_at DESC LIMIT 8`, [...mp, now()]),
  };

  if (Policy.can(u, 'finance.view')) {
    const [fs, fp] = Policy.scopeWhere(u, 'finance.view', 't.org_unit_path');
    const sg = "(CASE WHEN t.kind = 'reversal' THEN -t.amount_minor ELSE t.amount_minor END)";
    let inc = 0;
    let exp = 0;
    for (const t of Db.all(`SELECT t.direction, SUM(${sg}) AS total FROM financial_transactions t WHERE ${fs} AND t.status = 'approved' GROUP BY t.direction`, fp)) {
      if (t.direction === 'income') inc = Number(t.total);
      else exp = Number(t.total);
    }
    out.finance = {
      income: formatMoney(Math.max(0, inc)), expense: formatMoney(Math.max(0, exp)),
      net: (inc - exp < 0 ? '-' : '') + formatMoney(Math.abs(inc - exp)),
      pending: Number(Db.val(`SELECT COUNT(*) FROM financial_transactions t WHERE ${fs} AND t.status = 'pending'`, fp)),
      monthly: Db.all(`SELECT substr(t.occurred_on,1,7) AS month, t.direction, SUM(${sg}) AS total FROM financial_transactions t WHERE ${fs} AND t.status = 'approved' AND t.occurred_on >= ? GROUP BY month, t.direction ORDER BY month`, [...fp, since]),
      annual: Db.all(`SELECT substr(t.occurred_on,1,4) AS year, t.direction, SUM(${sg}) AS total FROM financial_transactions t WHERE ${fs} AND t.status = 'approved' GROUP BY year, t.direction ORDER BY year`, fp),
      by_category: Db.all(`SELECT c.name AS category, t.direction, SUM(${sg}) AS total FROM financial_transactions t JOIN financial_categories c ON c.id = t.category_id WHERE ${fs} AND t.status = 'approved' GROUP BY c.id, t.direction ORDER BY total DESC LIMIT 12`, fp),
    };
    const [os, op] = Policy.scopeWhere(u, 'finance.view', 'o.path');
    const rows = Db.all(`SELECT ob.amount_minor, ob.due_on, COALESCE((SELECT SUM(CASE WHEN t.kind='reversal' THEN -t.amount_minor ELSE t.amount_minor END) FROM financial_transactions t WHERE t.obligation_id = ob.id AND t.status='approved'),0) AS paid
                           FROM contribution_obligations ob JOIN org_units o ON o.id = ob.org_unit_id WHERE ${os}`, op);
    let expected = 0;
    let paid = 0;
    let overdue = 0;
    const t = today();
    for (const row of rows) {
      expected += Number(row.amount_minor);
      paid += Math.min(Number(row.paid), Number(row.amount_minor));
      if (row.due_on < t && Number(row.paid) < Number(row.amount_minor)) overdue++;
    }
    out.contributions = { expected: formatMoney(expected), collected: formatMoney(paid), outstanding: formatMoney(expected - paid), overdue_count: overdue };
  }
  return ok(out);
}

export function audit(r: Req): Res {
  let q = `SELECT a.id, a.action, a.entity_type, a.entity_id, a.before_json, a.after_json, a.ip, a.created_at, u.full_name AS actor
             FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id WHERE 1=1`;
  const p: any[] = [];
  const e = r.q('entity_type');
  if (truthy(e)) {
    q += ' AND a.entity_type = ?';
    p.push(e);
  }
  const a = r.q('action');
  if (truthy(a)) {
    q += " AND a.action LIKE ? ESCAPE '\\'";
    p.push(Db.likeEscape(String(a)) + '%');
  }
  return paged(Db.paginate(q + ' ORDER BY a.id DESC', p, ...r.page()));
}
