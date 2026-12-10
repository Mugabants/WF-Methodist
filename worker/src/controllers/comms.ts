// Announcements, member feed, notifications, downloads and documents:
// src/Controllers/CommsController.php and ContentController.php.
import { Db, Row } from '../core/db';
import { ApiError, Req, Res, toInt } from '../core/http';
import { Policy } from '../core/policy';
import { Audit } from '../core/support';
import { now, parseTime } from '../core/time';
import { validate } from '../core/validator';
import { Announcements } from '../services/announcements';
import { Files } from '../services/files';
import { id, intersectKeys, ok, only, paged, requireUnitIn, targetUnits, truthy } from './base';

function ann(annId: number): Row {
  const a = Db.one('SELECT a.*, o.path AS owner_path FROM announcements a JOIN org_units o ON o.id = a.owner_unit_id WHERE a.id = ?', [annId]);
  if (!a) throw new ApiError(404, 'Announcement not found.');
  return a;
}

function annAdmin(r: Req, annId: number): Row {
  const a = ann(annId);
  if (!Policy.canInPath(r.u, 'announcements.manage', a.owner_path)) throw new ApiError(403, 'You do not have permission to do that.');
  return a;
}

export function adminList(r: Req): Res {
  const [scope, sp] = Policy.scopeWhere(r.u, 'announcements.manage', 'o.path');
  const p: any[] = [...sp];
  let q = `SELECT a.id, a.title, a.category, a.priority, a.status, a.is_public, a.publish_at, a.published_at, a.created_at, u.full_name AS author,
                  (SELECT COUNT(*) FROM announcement_recipients x WHERE x.announcement_id = a.id) AS delivered,
                  (SELECT COUNT(*) FROM announcement_recipients x WHERE x.announcement_id = a.id AND x.read_at IS NOT NULL) AS read_count
             FROM announcements a JOIN org_units o ON o.id = a.owner_unit_id JOIN users u ON u.id = a.author_id WHERE ${scope}`;
  const s = r.q('status');
  if (truthy(s) && ['draft', 'scheduled', 'published', 'archived'].includes(s)) {
    q += ' AND a.status = ?';
    p.push(s);
  }
  return paged(Db.paginate(q + ' ORDER BY a.id DESC', p, ...r.page()));
}

export function adminShow(r: Req): Res {
  const { owner_path: _o, ...a } = annAdmin(r, id(r));
  a.targets = Announcements.targets(Number(a.id));
  a.attachments = Db.all("SELECT id, original_name, mime, size FROM attachments WHERE owner_type = 'announcement' AND owner_id = ?", [a.id]);
  a.delivered = Number(Db.val('SELECT COUNT(*) FROM announcement_recipients WHERE announcement_id = ?', [a.id]));
  a.read_count = Number(Db.val('SELECT COUNT(*) FROM announcement_recipients WHERE announcement_id = ? AND read_at IS NOT NULL', [a.id]));
  return ok(a);
}

function rules(create: boolean): Record<string, string> {
  const req = create ? 'required|' : 'sometimes|';
  return {
    title: req + 'string|max:160', body: req + 'string|max:10000',
    category: 'sometimes|in:' + Announcements.CATEGORIES.join(','), priority: 'sometimes|in:normal,urgent',
    publish_at: 'sometimes|nullable|datetime', targets: (create ? 'required' : 'sometimes') + '|array',
    action: 'sometimes|in:draft,publish,schedule', is_public: 'sometimes|bool',
  };
}

const futureOrFail = (v: Row) => {
  if (!truthy(v.publish_at) || (parseTime(v.publish_at) ?? 0) <= Date.now()) {
    throw new ApiError(422, 'Validation failed', { publish_at: ['Choose a future date and time.'] });
  }
};

export function create(r: Req): Res {
  const v = validate(r.body, rules(true));
  const targets = targetUnits(r.u, 'announcements.manage', v.targets);
  const action = v.action ?? 'draft';
  if (action === 'schedule') futureOrFail(v);
  const annId = Db.tx(() => {
    const newId = Db.insert('announcements', {
      title: v.title, body: v.body, category: v.category ?? 'general', priority: v.priority ?? 'normal', is_public: v.is_public ? 1 : 0,
      status: action === 'schedule' ? 'scheduled' : 'draft', author_id: r.u.id, owner_unit_id: targets[0],
      publish_at: action === 'schedule' ? v.publish_at : null,
    });
    for (const t of targets) Db.exec('INSERT INTO announcement_targets(announcement_id, org_unit_id) VALUES (?,?)', [newId, t]);
    Audit.log(r.u, 'announcement.created', 'announcement', newId, null, { title: v.title });
    if (action === 'publish') Announcements.publish(newId, r.u);
    return newId;
  });
  return ok({ id: annId }, 201);
}

export function update(r: Req): Res {
  const annId = id(r);
  const a = annAdmin(r, annId);
  const v = validate(r.body, rules(false));
  const keys = Object.keys(v);
  const onlyVisibility = keys.length === 1 && keys[0] === 'is_public';
  if ((a.status === 'published' || a.status === 'archived') && !onlyVisibility) {
    throw new ApiError(409, 'Published announcements cannot be edited. Archive it and post a new one.');
  }
  const up = only(v, ['title', 'body', 'category', 'priority', 'publish_at', 'is_public']);
  if (up.is_public !== undefined && up.is_public !== null) up.is_public = up.is_public ? 1 : 0;
  Db.tx(() => {
    if (v.targets !== undefined && v.targets !== null) {
      const targets = targetUnits(r.u, 'announcements.manage', v.targets);
      Db.exec('DELETE FROM announcement_targets WHERE announcement_id = ?', [annId]);
      for (const t of targets) Db.exec('INSERT INTO announcement_targets(announcement_id, org_unit_id) VALUES (?,?)', [annId, t]);
    }
    if (v.action === 'schedule') {
      futureOrFail(v);
      up.status = 'scheduled';
    }
    Db.update('announcements', annId, up);
    Audit.log(r.u, 'announcement.updated', 'announcement', annId, null, up);
    if (v.action === 'publish') Announcements.publish(annId, r.u);
  });
  return ok({ id: annId });
}

export function publish(r: Req): Res {
  const annId = id(r);
  const a = annAdmin(r, annId);
  if (a.status === 'published') throw new ApiError(409, 'Already published.');
  if (a.status === 'archived') throw new ApiError(409, 'Archived announcements cannot be published.');
  return ok(Announcements.publish(annId, r.u));
}

export function archive(r: Req): Res {
  const annId = id(r);
  annAdmin(r, annId);
  Db.tx(() => {
    Db.update('announcements', annId, { status: 'archived' });
    Audit.log(r.u, 'announcement.archived', 'announcement', annId);
  });
  return ok({ id: annId });
}

export async function attach(r: Req): Promise<Res> {
  const annId = id(r);
  const a = annAdmin(r, annId);
  if (a.status === 'published' || a.status === 'archived') throw new ApiError(409, 'Attachments cannot be added after publishing.');
  const up = await Files.upload(Files.pick(r.files, 'file'), Files.DOCS, 8 * 1048576);
  const aid = Db.tx(() => {
    const x = up.record('announcement', annId, Number(r.u.id));
    Audit.log(r.u, 'announcement.attachment_added', 'announcement', annId, null, { attachment_id: x });
    return x;
  });
  return ok({ id: aid }, 201);
}

/* ---------- member feed ---------- */
export function feed(r: Req): Res {
  let q = `SELECT a.id, a.title, a.body, a.category, a.priority, a.published_at, ar.read_at,
                  (SELECT COUNT(*) FROM attachments x WHERE x.owner_type = 'announcement' AND x.owner_id = a.id) AS attachment_count
             FROM announcement_recipients ar JOIN announcements a ON a.id = ar.announcement_id
            WHERE ar.user_id = ? AND a.status = 'published'`;
  const p: any[] = [r.u.id];
  const c = r.q('category');
  if (truthy(c) && Announcements.CATEGORIES.includes(c)) {
    q += ' AND a.category = ?';
    p.push(c);
  }
  return paged(Db.paginate(q + ' ORDER BY a.published_at DESC, a.id DESC', p, ...r.page()));
}

export function feedShow(r: Req): Res {
  const annId = id(r);
  const a = Db.one(
    `SELECT a.id, a.title, a.body, a.category, a.priority, a.published_at, ar.read_at FROM announcement_recipients ar
       JOIN announcements a ON a.id = ar.announcement_id WHERE ar.user_id = ? AND a.id = ? AND a.status = 'published'`,
    [r.u.id, annId],
  );
  if (!a) throw new ApiError(404, 'Announcement not found.');
  if (!a.read_at) {
    Db.exec('UPDATE announcement_recipients SET read_at = ? WHERE announcement_id = ? AND user_id = ?', [now(), annId, r.u.id]);
    Db.exec("UPDATE notifications SET read_at = ? WHERE user_id = ? AND type = 'announcement' AND read_at IS NULL AND data_json = ?", [now(), r.u.id, JSON.stringify({ announcement_id: annId })]);
  }
  a.attachments = Db.all("SELECT id, original_name, mime, size FROM attachments WHERE owner_type = 'announcement' AND owner_id = ?", [annId]);
  return ok(a);
}

/* ---------- notifications ---------- */
export function notifications(r: Req): Res {
  const res = Db.paginate('SELECT id, type, title, body, data_json, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC', [r.u.id], ...r.page());
  res.meta.unread = Number(Db.val('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL', [r.u.id]));
  return paged(res);
}

export function readNotification(r: Req): Res {
  Db.exec('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?', [now(), id(r), r.u.id]);
  return ok({ ok: true });
}

export function readAllNotifications(r: Req): Res {
  Db.exec('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', [now(), r.u.id]);
  return ok({ ok: true });
}

/** Send a stored attachment (shared by member and public downloads). */
export async function sendAttachment(att: Row | null): Promise<Res> {
  const obj = att ? await Files.get(att) : null;
  if (!att || !obj) throw new ApiError(404, 'File not found.');
  const mime = String(att.mime);
  const inline = mime.startsWith('image/') && mime !== 'image/svg+xml';
  return Res.file(obj.body, obj.size, mime, att.original_name, inline);
}

export async function download(r: Req): Promise<Res> {
  const att = Db.one('SELECT * FROM attachments WHERE id = ?', [id(r)]);
  return sendAttachment(att && Files.canView(r.u, att) ? att : null);
}

/* ---------- documents ---------- */
export function categories(_r: Req): Res {
  return ok(Db.all('SELECT id, name FROM document_categories ORDER BY sort_order, name'));
}

export function documents(r: Req): Res {
  const isAdmin = Policy.can(r.u, 'documents.manage');
  const mp = String(Db.val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [r.u.id]) ?? '');
  // Anyone can read documents published at their unit or above.
  let where = "WHERE ? LIKE o.path || '%'";
  let p: any[] = [mp];
  if (isAdmin) {
    const [scope, sp] = Policy.scopeWhere(r.u, 'documents.manage', 'o.path');
    where = `WHERE (? LIKE o.path || '%' OR ${scope})`;
    p = [mp, ...sp];
  }
  let q = `SELECT d.id, d.title, d.description, d.is_public, c.name AS category, d.category_id, d.created_at, o.name AS unit_name, a.original_name, a.mime, a.size, d.attachment_id
             FROM documents d JOIN document_categories c ON c.id = d.category_id JOIN org_units o ON o.id = d.org_unit_id JOIN attachments a ON a.id = d.attachment_id
            ${where}`;
  const c = r.q('category_id');
  if (truthy(c)) {
    q += ' AND d.category_id = ?';
    p.push(toInt(c));
  }
  const s = r.q('q');
  if (truthy(s)) {
    q += " AND (d.title LIKE ? ESCAPE '\\' OR d.description LIKE ? ESCAPE '\\')";
    const like = `%${Db.likeEscape(String(s))}%`;
    p.push(like, like);
  }
  return paged(Db.paginate(q + ' ORDER BY d.created_at DESC', p, ...r.page()));
}

export async function uploadDocument(r: Req): Promise<Res> {
  const v = validate(r.body, { title: 'required|string|max:160', description: 'sometimes|nullable|string|max:500', category_id: 'required|int', org_unit_id: 'required|int', is_public: 'sometimes|bool' });
  requireUnitIn(r.u, 'documents.manage', v.org_unit_id);
  if (!Db.val('SELECT 1 FROM document_categories WHERE id = ?', [v.category_id])) {
    throw new ApiError(422, 'Validation failed', { category_id: ['Unknown category.'] });
  }
  const up = await Files.upload(Files.pick(r.files, 'file'), Files.DOCS, 15 * 1048576);
  const docId = Db.tx(() => {
    const aid = up.record('document', null, Number(r.u.id));
    const d = Db.insert('documents', {
      title: v.title, description: v.description ?? null, category_id: v.category_id,
      org_unit_id: v.org_unit_id, attachment_id: aid, uploaded_by: r.u.id, is_public: v.is_public ? 1 : 0,
    });
    Db.exec('UPDATE attachments SET owner_id = ? WHERE id = ?', [d, aid]);
    Audit.log(r.u, 'document.uploaded', 'document', d, null, { title: v.title });
    return d;
  });
  return ok({ id: docId }, 201);
}

function doc(r: Req): Row {
  const d = Db.one('SELECT d.*, o.path FROM documents d JOIN org_units o ON o.id = d.org_unit_id WHERE d.id = ?', [id(r)]);
  if (!d) throw new ApiError(404, 'Document not found.');
  if (!Policy.canInPath(r.u, 'documents.manage', d.path)) throw new ApiError(403, 'You do not have permission to do that.');
  return d;
}

/** Change a document's title, description or whether it can be read without signing in. */
export function updateDocument(r: Req): Res {
  const d = doc(r);
  const v = validate(r.body, { title: 'sometimes|string|max:160', description: 'sometimes|nullable|string|max:500', is_public: 'sometimes|bool' });
  if (v.is_public !== undefined && v.is_public !== null) v.is_public = v.is_public ? 1 : 0;
  if (Object.keys(v).length) {
    Db.tx(() => {
      Db.update('documents', Number(d.id), v);
      Audit.log(r.u, 'document.updated', 'document', Number(d.id), intersectKeys(d, v), v);
    });
  }
  return ok({ id: Number(d.id) });
}

export async function destroyDocument(r: Req): Promise<Res> {
  const d = doc(r);
  const att = Db.one('SELECT * FROM attachments WHERE id = ?', [d.attachment_id]);
  Db.tx(() => {
    Db.exec('DELETE FROM documents WHERE id = ?', [d.id]);
    Db.exec('DELETE FROM attachments WHERE id = ?', [d.attachment_id]);
    Audit.log(r.u, 'document.deleted', 'document', Number(d.id), { title: d.title }, null);
  });
  if (att) await Files.delete(att);
  return ok({ id: Number(d.id) });
}
