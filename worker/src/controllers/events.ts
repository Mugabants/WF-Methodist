// Events (admin and member) and read-only public access:
// src/Controllers/EventController.php and PublicController.php.
import { Db, Row } from '../core/db';
import { ApiError, Req, Res, toInt } from '../core/http';
import { Policy } from '../core/policy';
import { Audit, Push } from '../core/support';
import { addMonths, fmt, now, phpDate, today } from '../core/time';
import { validate } from '../core/validator';
import { randomHex, sha256 } from '../core/crypto';
import { id, ok, only, paged, targetUnits, truthy } from './base';
import { sendAttachment } from './comms';

function ev(eventId: number): Row {
  const e = Db.one('SELECT e.*, o.path AS owner_path FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE e.id = ?', [eventId]);
  if (!e) throw new ApiError(404, 'Event not found.');
  return e;
}

function evAdmin(r: Req, eventId: number): Row {
  const e = ev(eventId);
  if (!Policy.canInPath(r.u, 'events.manage', e.owner_path)) throw new ApiError(403, 'You do not have permission to do that.');
  return e;
}

function memberOf(r: Req): Row {
  const m = Db.one('SELECT m.id, m.status, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [r.u.id]);
  if (!m) throw new ApiError(404, 'No member profile.');
  return m;
}

function visibleToMember(eventId: number, memberPath: string): boolean {
  return !!Db.val("SELECT 1 FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.event_id = ? AND ? LIKE tu.path || '%' LIMIT 1", [eventId, memberPath]);
}

const COUNTS = `((SELECT COUNT(*) FROM event_registrations x WHERE x.event_id = e.id AND x.status = 'registered')
                 + (SELECT COUNT(*) FROM event_guests g WHERE g.event_id = e.id AND g.status = 'registered')) AS registered,
                ((SELECT COUNT(*) FROM attendance a JOIN event_registrations x ON x.id = a.registration_id WHERE x.event_id = e.id)
                 + (SELECT COUNT(*) FROM event_guests g WHERE g.event_id = e.id AND g.checked_in_at IS NOT NULL AND g.status = 'registered')) AS attended`;

/** Places taken: member registrations plus people who signed up without an account. */
export function taken(eventId: number): number {
  return Number(Db.val(`SELECT (SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = 'registered')
                             + (SELECT COUNT(*) FROM event_guests WHERE event_id = ? AND status = 'registered')`, [eventId, eventId]));
}

/* ---------- admin ---------- */
export function adminList(r: Req): Res {
  const [scope, sp] = Policy.scopeWhere(r.u, 'events.manage', 'o.path');
  const p: any[] = [...sp];
  let q = `SELECT e.id, e.title, e.location, e.starts_at, e.ends_at, e.capacity, e.status, ${COUNTS}
             FROM events e JOIN org_units o ON o.id = e.owner_unit_id WHERE ${scope}`;
  if (r.q('when') === 'upcoming') {
    q += ' AND e.ends_at >= ?';
    p.push(now());
  } else if (r.q('when') === 'past') {
    q += ' AND e.ends_at < ?';
    p.push(now());
  }
  return paged(Db.paginate(q + ' ORDER BY e.starts_at DESC', p, ...r.page()));
}

export function adminShow(r: Req): Res {
  const { owner_path: _o, ...e } = evAdmin(r, id(r));
  e.targets = Db.all('SELECT o.id, o.name FROM event_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.event_id = ?', [e.id]);
  e.registered = taken(Number(e.id));
  e.attended = Number(Db.val('SELECT COUNT(*) FROM attendance a JOIN event_registrations x ON x.id = a.registration_id WHERE x.event_id = ?', [e.id]))
    + Number(Db.val("SELECT COUNT(*) FROM event_guests WHERE event_id = ? AND status = 'registered' AND checked_in_at IS NOT NULL", [e.id]));
  return ok(e);
}

function rules(create: boolean): Record<string, string> {
  const req = create ? 'required|' : 'sometimes|';
  return {
    title: req + 'string|max:160', description: 'sometimes|nullable|string|max:10000', location: 'sometimes|nullable|string|max:200',
    starts_at: req + 'datetime', ends_at: req + 'datetime', capacity: 'sometimes|nullable|int|min:1',
    status: 'sometimes|in:draft,published,cancelled', is_public: 'sometimes|bool', targets: (create ? 'required' : 'sometimes') + '|array',
  };
}

export function notifyAudience(eventId: number, title: string, type: string): void {
  const e = ev(eventId);
  const uids = Db.all(
    `SELECT DISTINCT m.user_id FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id
       JOIN org_units mu ON mu.path LIKE tu.path || '%' JOIN members m ON m.org_unit_id = mu.id AND m.status = 'active' AND m.user_id IS NOT NULL
      WHERE t.event_id = ?`, [eventId]).map((x) => Number(x.user_id));
  const body = phpDate('D j M Y, H:i', e.starts_at) + (e.location ? ` · ${e.location}` : '');
  for (const uid of uids) {
    Db.insert('notifications', { user_id: uid, type, title, body, data_json: JSON.stringify({ event_id: eventId }), created_at: now() });
  }
  Push.send(uids, title, body, { event_id: eventId });
}

export function create(r: Req): Res {
  const v = validate(r.body, rules(true));
  if (v.ends_at < v.starts_at) throw new ApiError(422, 'Validation failed', { ends_at: ['The end must not be before the start.'] });
  const targets = targetUnits(r.u, 'events.manage', v.targets);
  const eventId = Db.tx(() => {
    const newId = Db.insert('events', {
      title: v.title, description: v.description ?? null, location: v.location ?? null,
      starts_at: v.starts_at, ends_at: v.ends_at, capacity: v.capacity ?? null,
      status: v.status ?? 'published', is_public: v.is_public ? 1 : 0, owner_unit_id: targets[0], created_by: r.u.id,
    });
    for (const t of targets) Db.exec('INSERT INTO event_targets(event_id, org_unit_id) VALUES (?,?)', [newId, t]);
    Audit.log(r.u, 'event.created', 'event', newId, null, { title: v.title });
    if ((v.status ?? 'published') === 'published') notifyAudience(newId, `New event: ${v.title}`, 'event_new');
    return newId;
  });
  return ok({ id: eventId }, 201);
}

export function update(r: Req): Res {
  const eventId = id(r);
  const e = evAdmin(r, eventId);
  const v = validate(r.body, rules(false));
  const start = v.starts_at ?? e.starts_at;
  const end = v.ends_at ?? e.ends_at;
  if (end < start) throw new ApiError(422, 'Validation failed', { ends_at: ['The end must not be before the start.'] });
  if (v.capacity !== undefined && v.capacity !== null && v.capacity < taken(eventId)) {
    throw new ApiError(422, 'Validation failed', { capacity: ['Capacity is lower than the number already registered.'] });
  }
  const up = only(v, ['title', 'description', 'location', 'starts_at', 'ends_at', 'capacity', 'status', 'is_public']);
  if (up.is_public !== undefined && up.is_public !== null) up.is_public = up.is_public ? 1 : 0;
  Db.tx(() => {
    if (v.targets !== undefined && v.targets !== null) {
      const targets = targetUnits(r.u, 'events.manage', v.targets);
      Db.exec('DELETE FROM event_targets WHERE event_id = ?', [eventId]);
      for (const t of targets) Db.exec('INSERT INTO event_targets(event_id, org_unit_id) VALUES (?,?)', [eventId, t]);
    }
    Db.update('events', eventId, up);
    Audit.log(r.u, 'event.updated', 'event', eventId, null, up);
    if (v.status === 'cancelled' && e.status !== 'cancelled') notifyAudience(eventId, `Event cancelled: ${e.title}`, 'event_cancelled');
  });
  return ok({ id: eventId });
}

const strcasecmp = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

export function registrations(r: Req): Res {
  const eventId = id(r);
  evAdmin(r, eventId);
  const members = Db.all(
    `SELECT x.id AS registration_id, NULL AS guest_id, m.id AS member_id, m.membership_number, m.first_name, m.last_name, o.name AS unit_name, x.status, x.created_at, a.checked_in_at,
            'app' AS source, NULL AS email, NULL AS phone
       FROM event_registrations x JOIN members m ON m.id = x.member_id JOIN org_units o ON o.id = m.org_unit_id
       LEFT JOIN attendance a ON a.registration_id = x.id WHERE x.event_id = ?`, [eventId]);
  const guests = Db.all(
    `SELECT NULL AS registration_id, g.id AS guest_id, g.member_id, m.membership_number, g.full_name, o.name AS unit_name, g.status, g.created_at, g.checked_in_at,
            'guest' AS source, g.email, g.phone
       FROM event_guests g LEFT JOIN members m ON m.id = g.member_id LEFT JOIN org_units o ON o.id = m.org_unit_id WHERE g.event_id = ?`, [eventId])
    .map(({ full_name, ...g }) => {
      const s = String(full_name ?? '');
      const i = s.indexOf(' ');
      return { ...g, first_name: i < 0 ? s : s.slice(0, i), last_name: i < 0 ? '' : s.slice(i + 1) };
    });
  const all = [...members, ...guests];
  all.sort((a, b) => strcasecmp(`${a.last_name} ${a.first_name}`, `${b.last_name} ${b.first_name}`));
  return ok(all);
}

export function checkin(r: Req): Res {
  const eventId = id(r);
  const e = ev(eventId);
  if (!Policy.canInPath(r.u, 'events.checkin', e.owner_path)) throw new ApiError(403, 'You do not have permission to do that.');
  const v = validate(r.body, { registration_id: 'sometimes|int', guest_id: 'sometimes|int', present: 'sometimes|bool' });
  if (v.guest_id !== undefined && v.guest_id !== null) {
    const g = Db.one("SELECT id FROM event_guests WHERE id = ? AND event_id = ? AND status = 'registered'", [v.guest_id, eventId]);
    if (!g) throw new ApiError(404, 'Registration not found.');
    const present = v.present ?? true;
    Db.tx(() => {
      Db.exec('UPDATE event_guests SET checked_in_at = ?, checked_in_by = ? WHERE id = ?', [present ? now() : null, present ? r.u.id : null, g.id]);
      Audit.log(r.u, 'event.attendance', 'event', eventId, null, { guest_id: g.id, present });
    });
    return ok({ ok: true });
  }
  if (v.registration_id === undefined || v.registration_id === null) {
    throw new ApiError(422, 'Validation failed', { registration_id: ['This field is required.'] });
  }
  const reg = Db.one("SELECT * FROM event_registrations WHERE id = ? AND event_id = ? AND status = 'registered'", [v.registration_id, eventId]);
  if (!reg) throw new ApiError(404, 'Registration not found.');
  Db.tx(() => {
    if ((v.present ?? true) === false) {
      Db.exec('DELETE FROM attendance WHERE registration_id = ?', [reg.id]);
    } else {
      Db.exec('INSERT INTO attendance(registration_id, checked_in_at, checked_in_by) VALUES (?,?,?) ON CONFLICT DO NOTHING', [reg.id, now(), r.u.id]);
    }
    Audit.log(r.u, 'event.attendance', 'event', eventId, null, { registration_id: reg.id, present: v.present ?? true });
  });
  return ok({ ok: true });
}

export function report(r: Req): Res {
  const eventId = id(r);
  const e = evAdmin(r, eventId);
  const by = Db.all(
    `SELECT o.name AS unit, COUNT(*) AS registered, SUM(CASE WHEN a.registration_id IS NOT NULL THEN 1 ELSE 0 END) AS attended
       FROM event_registrations x JOIN members m ON m.id = x.member_id JOIN org_units o ON o.id = m.org_unit_id
       LEFT JOIN attendance a ON a.registration_id = x.id WHERE x.event_id = ? AND x.status = 'registered' GROUP BY o.id ORDER BY o.name`, [eventId]);
  const gs = Db.one("SELECT COUNT(*) AS registered, SUM(CASE WHEN checked_in_at IS NOT NULL THEN 1 ELSE 0 END) AS attended FROM event_guests WHERE event_id = ? AND status = 'registered'", [eventId])!;
  if (Number(gs.registered) > 0) by.push({ unit: 'Signed up without an account', registered: Number(gs.registered), attended: Number(gs.attended) });
  const reg = by.reduce((a, b) => a + Number(b.registered), 0);
  const att = by.reduce((a, b) => a + Number(b.attended), 0);
  return ok({
    event: { id: eventId, title: e.title, starts_at: e.starts_at }, registered: reg, attended: att,
    attendance_rate: reg ? Math.round((att / reg) * 1000) / 10 : 0, by_unit: by,
  });
}

/* ---------- member side ---------- */
export function memberList(r: Req): Res {
  const m = memberOf(r);
  const from = truthy(r.q('from')) ? r.q('from') : today().slice(0, 8) + '01';
  let to = r.q('to');
  if (!truthy(to)) {
    const d = addMonths(today(), 2);
    to = phpDate('Y-m-t', d) + ' 23:59:59';
  }
  return ok(Db.all(
    `SELECT e.id, e.title, e.description, e.location, e.starts_at, e.ends_at, e.capacity, e.status, ${COUNTS},
            (SELECT status FROM event_registrations x WHERE x.event_id = e.id AND x.member_id = ?) AS my_status
       FROM events e WHERE e.status <> 'draft' AND e.ends_at >= ? AND e.starts_at <= ?
        AND EXISTS (SELECT 1 FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.event_id = e.id AND ? LIKE tu.path || '%')
      ORDER BY e.starts_at`, [m.id, from, to, m.path]));
}

export function memberHistory(r: Req): Res {
  const m = memberOf(r);
  return ok(Db.all(
    `SELECT e.id, e.title, e.location, e.starts_at, x.status, (a.registration_id IS NOT NULL) AS attended
       FROM event_registrations x JOIN events e ON e.id = x.event_id LEFT JOIN attendance a ON a.registration_id = x.id
      WHERE x.member_id = ? ORDER BY e.starts_at DESC LIMIT 100`, [m.id]));
}

export function register(r: Req): Res {
  const m = memberOf(r);
  if (m.status !== 'active') throw new ApiError(403, 'Only active members can register for events.');
  const eventId = id(r);
  const e = ev(eventId);
  if (e.status !== 'published' || !visibleToMember(eventId, m.path)) throw new ApiError(404, 'Event not found.');
  if (e.ends_at < now()) throw new ApiError(409, 'This event has already finished.');
  Db.tx(() => {
    const existing = Db.one('SELECT id, status FROM event_registrations WHERE event_id = ? AND member_id = ?', [eventId, m.id]);
    if (existing && existing.status === 'registered') throw new ApiError(409, 'You are already registered.');
    if (e.capacity !== null && taken(eventId) >= Number(e.capacity)) throw new ApiError(409, 'This event is full.');
    if (existing) {
      Db.exec("UPDATE event_registrations SET status = 'registered', reminded_at = NULL WHERE id = ?", [existing.id]);
    } else {
      Db.insert('event_registrations', { event_id: eventId, member_id: m.id, status: 'registered' });
    }
  });
  return ok({ registered: true }, 201);
}

export function unregister(r: Req): Res {
  const m = memberOf(r);
  Db.exec("UPDATE event_registrations SET status = 'cancelled' WHERE event_id = ? AND member_id = ?", [id(r), m.id]);
  return ok({ registered: false });
}

/** In-app reminders for events starting within 24h to registered members who have not been reminded. */
export function sendReminders(): number {
  const rows = Db.all(
    `SELECT x.id, m.user_id, e.id AS event_id, e.title, e.starts_at, e.location FROM event_registrations x
       JOIN events e ON e.id = x.event_id AND e.status = 'published' JOIN members m ON m.id = x.member_id
      WHERE x.status = 'registered' AND x.reminded_at IS NULL AND m.user_id IS NOT NULL AND e.starts_at BETWEEN ? AND ?`,
    [now(), fmt(Date.now() + 86400000)]);
  for (const row of rows) {
    const when = phpDate('D j M, H:i', row.starts_at);
    Db.tx(() => {
      Db.insert('notifications', {
        user_id: row.user_id, type: 'event_reminder', title: `Reminder: ${row.title}`,
        body: when + (row.location ? ` · ${row.location}` : ''), data_json: JSON.stringify({ event_id: row.event_id }), created_at: now(),
      });
      Db.exec('UPDATE event_registrations SET reminded_at = ? WHERE id = ?', [now(), row.id]);
    });
    Push.send([Number(row.user_id)], `Reminder: ${row.title}`, when);
  }
  return rows.length;
}

/* ---------------- public (no sign-in) ---------------- */

/** [sql fragment, params] restricting a target path column to the chosen unit and its ancestors. */
function unitFilter(r: Req, col: string): [string, any[]] {
  const uid = r.q('unit_id');
  if (uid === null || uid === undefined || uid === '') return ['', []];
  const path = Db.val("SELECT path FROM org_units WHERE id = ? AND status = 'active'", [toInt(uid)]);
  if (!truthy(path)) throw new ApiError(404, 'Section not found.');
  return [` AND ? LIKE ${col} || '%'`, [path]];
}

export function publicNews(r: Req): Res {
  const [f, p] = unitFilter(r, 'tu.path');
  const q = `SELECT a.id, a.title, a.body, a.category, a.priority, a.published_at,
                    (SELECT ${Db.concatAgg('o.name')} FROM announcement_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.announcement_id = a.id) AS audience
               FROM announcements a
              WHERE a.status = 'published' AND a.is_public = 1
                AND EXISTS (SELECT 1 FROM announcement_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.announcement_id = a.id${f})`;
  return paged(Db.paginate(q + ' ORDER BY a.published_at DESC, a.id DESC', p, ...r.page()));
}

export function publicNewsShow(r: Req): Res {
  const a = Db.one("SELECT id, title, body, category, priority, published_at FROM announcements WHERE id = ? AND status = 'published' AND is_public = 1", [id(r)]);
  if (!a) throw new ApiError(404, 'Not found.');
  a.attachments = Db.all("SELECT id, original_name, mime, size FROM attachments WHERE owner_type = 'announcement' AND owner_id = ?", [a.id]);
  return ok(a);
}

const EVENT_COLS = `e.id, e.title, e.description, e.location, e.starts_at, e.ends_at, e.capacity, e.status,
                    (SELECT ${Db.concatAgg('o.name')} FROM event_targets t JOIN org_units o ON o.id = t.org_unit_id WHERE t.event_id = e.id) AS audience`;

function withPlaces(e: Row): Row {
  const t = taken(Number(e.id));
  return { ...e, places_left: e.capacity === null ? null : Math.max(0, Number(e.capacity) - t) };
}

export function publicEvents(r: Req): Res {
  const [f, p] = unitFilter(r, 'tu.path');
  const rows = Db.all(
    `SELECT ${EVENT_COLS} FROM events e
      WHERE e.is_public = 1 AND e.status IN ('published','cancelled') AND e.ends_at >= ?
        AND EXISTS (SELECT 1 FROM event_targets t JOIN org_units tu ON tu.id = t.org_unit_id WHERE t.event_id = e.id${f})
      ORDER BY e.starts_at LIMIT 100`, [now(), ...p]);
  return ok(rows.map(withPlaces));
}

function publicEvent(eventId: number): Row {
  const e = Db.one(`SELECT ${EVENT_COLS} FROM events e WHERE e.id = ? AND e.is_public = 1 AND e.status IN ('published','cancelled')`, [eventId]);
  if (!e) throw new ApiError(404, 'Event not found.');
  return e;
}

export function publicEventShow(r: Req): Res {
  return ok(withPlaces(publicEvent(id(r))));
}

function normPhone(p: string): string | null {
  p = p.trim();
  if (p === '') return null;
  return (p.startsWith('+') ? '+' : '') + p.replace(/\D+/g, '');
}

/** Link to a member record when the email or phone matches exactly one member. */
function matchMember(email: string | null, phone: string | null): number | null {
  let ids: number[] = [];
  if (email) ids = Db.all('SELECT id FROM members WHERE lower(email) = ?', [email]).map((x) => Number(x.id));
  if (!ids.length && phone) {
    const digits = phone.replace(/^\++/, '');
    for (const m of Db.all("SELECT id, phone FROM members WHERE phone IS NOT NULL AND phone <> ''")) {
      const d = String(m.phone).replace(/\D+/g, '');
      if (d !== '' && (digits.endsWith(d) || d.endsWith(digits))) ids.push(Number(m.id));
    }
  }
  return ids.length === 1 ? ids[0] : null;
}

export async function publicRegister(r: Req): Promise<Res> {
  const e = publicEvent(id(r));
  const v = validate(r.body, { full_name: 'required|string|min:2|max:120', email: 'sometimes|nullable|email', phone: 'sometimes|nullable|string|max:40' });
  const email = v.email !== undefined && v.email !== null && v.email !== '' ? String(v.email).trim().toLowerCase() : null;
  const phone = v.phone !== undefined && v.phone !== null ? normPhone(String(v.phone)) : null;
  if (!email && !phone) throw new ApiError(422, 'Validation failed', { email: ['Give an email address or a phone number so the organisers can reach you.'] });
  if (phone !== null && phone.replace(/^\++/, '').length < 7) throw new ApiError(422, 'Validation failed', { phone: ['Enter a full phone number.'] });
  if (e.status === 'cancelled') throw new ApiError(409, 'This event has been cancelled.');
  if (e.ends_at < now()) throw new ApiError(409, 'This event has already finished.');
  const token = randomHex(16);
  const tokenHash = await sha256(token);
  Db.tx(() => {
    const dupe = Db.val(
      "SELECT 1 FROM event_guests WHERE event_id = ? AND status = 'registered' AND ((? IS NOT NULL AND email = ?) OR (? IS NOT NULL AND phone = ?))",
      [e.id, email, email, phone, phone]);
    if (dupe) throw new ApiError(409, 'Someone has already signed up for this event with that email or phone number.');
    if (e.capacity !== null && taken(Number(e.id)) >= Number(e.capacity)) throw new ApiError(409, 'This event is full.');
    Db.insert('event_guests', {
      event_id: e.id, member_id: matchMember(email, phone), full_name: String(v.full_name).trim(),
      email, phone, cancel_token_hash: tokenHash,
    });
  });
  return ok({ registered: true, cancel_token: token, note: 'Keep this link if you may need to cancel. It is shown only once.' }, 201);
}

export async function publicCancel(r: Req): Promise<Res> {
  const token = r.params.token ?? '';
  const g = /^[a-f0-9]{32}$/.test(token)
    ? Db.one('SELECT g.id, g.status, e.title, e.starts_at FROM event_guests g JOIN events e ON e.id = g.event_id WHERE g.cancel_token_hash = ?', [await sha256(token)])
    : null;
  if (!g) throw new ApiError(404, 'This cancellation link is not valid.');
  if (r.method === 'DELETE' && g.status === 'registered') {
    Db.exec("UPDATE event_guests SET status = 'cancelled' WHERE id = ?", [g.id]);
    g.status = 'cancelled';
  }
  return ok({ title: g.title, starts_at: g.starts_at, status: g.status });
}

export function publicDocuments(r: Req): Res {
  const [f, fp] = unitFilter(r, 'o.path');
  const p: any[] = [...fp];
  let q = `SELECT d.id, d.title, d.description, c.name AS category, d.category_id, d.created_at, o.name AS unit_name, a.original_name, a.mime, a.size
             FROM documents d JOIN document_categories c ON c.id = d.category_id JOIN org_units o ON o.id = d.org_unit_id JOIN attachments a ON a.id = d.attachment_id
            WHERE d.is_public = 1${f}`;
  const c = r.q('category_id');
  if (truthy(c)) {
    q += ' AND d.category_id = ?';
    p.push(toInt(c));
  }
  return paged(Db.paginate(q + ' ORDER BY d.created_at DESC', p, ...r.page()));
}

export function publicDocumentFile(r: Req): Promise<Res> {
  return sendAttachment(Db.one('SELECT a.* FROM documents d JOIN attachments a ON a.id = d.attachment_id WHERE d.id = ? AND d.is_public = 1', [id(r)]));
}

/** Attachments of a public news item. */
export function publicNewsFile(r: Req): Promise<Res> {
  return sendAttachment(Db.one(
    `SELECT x.* FROM attachments x JOIN announcements a ON a.id = x.owner_id
      WHERE x.id = ? AND x.owner_type = 'announcement' AND a.is_public = 1 AND a.status = 'published'`,
    [toInt(r.params.file ?? 0)]));
}
