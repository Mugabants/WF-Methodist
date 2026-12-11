// Member submissions of news, events and documents, and their approval: src/Controllers/SubmissionController.php.
import { Db, Row } from '../core/db';
import { ApiError, Req, Res } from '../core/http';
import { Policy } from '../core/policy';
import { Audit, Push } from '../core/support';
import { now, parseTime } from '../core/time';
import { validate } from '../core/validator';
import { Announcements } from '../services/announcements';
import { Files } from '../services/files';
import { id, ok, paged, truthy } from './base';
import { notifyAudience } from './events';

const MAX_PENDING = 10;

/** Unit a user submits for: their member branch (must be active), otherwise the unit of their first role. */
function homeUnit(user: { id: number }): Row {
  const m = Db.one('SELECT m.status, o.id, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [user.id]);
  if (m) {
    if (m.status !== 'active') throw new ApiError(403, 'You can share news, events and documents once your membership is active.');
    return m;
  }
  const u = Db.one('SELECT o.id, o.path FROM role_assignments ra JOIN org_units o ON o.id = ra.org_unit_id WHERE ra.user_id = ? ORDER BY ra.id LIMIT 1', [user.id]);
  if (!u) throw new ApiError(403, 'Your account is not linked to a section.');
  return u;
}

function find(sid: number): Row {
  const s = Db.one('SELECT s.*, o.path FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id WHERE s.id = ?', [sid]);
  if (!s) throw new ApiError(404, 'Submission not found.');
  return s;
}

function notify(s: Row, title: string, body: string | null): void {
  Db.insert('notifications', {
    user_id: s.submitted_by, type: 'submission_reviewed', title, body,
    data_json: JSON.stringify({ submission_id: Number(s.id) }), created_at: now(),
  });
  Push.send([Number(s.submitted_by)], title, String(body ?? ''), { submission_id: Number(s.id) });
}

/** Create the real item for the submitter's unit, mark the submission approved, notify. Returns the new item's id. */
function approve(s: Row, approver: Row & { id: number }, note: string | null, isPublic = false): number {
  return Db.tx(() => {
    const unit = Number(s.org_unit_id);
    const pub = isPublic ? 1 : 0;
    let newId: number;
    let announcementId: number | null = null;
    let eventId: number | null = null;
    if (s.kind === 'news') {
      newId = Db.insert('announcements', {
        title: s.title, body: String(s.body ?? ''), category: truthy(s.category) ? s.category : 'general',
        priority: 'normal', is_public: pub, status: 'draft', author_id: s.submitted_by, owner_unit_id: unit,
      });
      Db.exec('INSERT INTO announcement_targets(announcement_id, org_unit_id) VALUES (?,?)', [newId, unit]);
      announcementId = newId;
    } else if (s.kind === 'event') {
      newId = Db.insert('events', {
        title: s.title, description: s.body, location: s.location, starts_at: s.starts_at,
        ends_at: s.ends_at, capacity: s.capacity, status: 'published', is_public: pub, owner_unit_id: unit, created_by: s.submitted_by,
      });
      Db.exec('INSERT INTO event_targets(event_id, org_unit_id) VALUES (?,?)', [newId, unit]);
      eventId = newId;
    } else {
      newId = Db.insert('documents', {
        title: s.title, description: s.body, category_id: s.document_category_id,
        org_unit_id: unit, attachment_id: s.attachment_id, uploaded_by: s.submitted_by, is_public: pub,
      });
      Db.exec("UPDATE attachments SET owner_type = 'document', owner_id = ? WHERE id = ?", [newId, s.attachment_id]);
    }
    Db.update('content_submissions', Number(s.id), { status: 'approved', reviewed_by: approver.id, reviewed_at: now(), review_note: note, published_id: newId });
    Audit.log(approver, 'submission.approved', 'submission', Number(s.id), { status: 'pending' }, { status: 'approved', kind: s.kind, published_id: newId });
    if (Number(s.submitted_by) !== Number(approver.id)) {
      notify(s, `Published: ${s.title}`, note ?? `Your ${s.kind === 'news' ? 'news item' : s.kind} is now visible to your section.`);
    }
    if (announcementId) Announcements.publish(announcementId, approver);
    if (eventId) notifyAudience(eventId, `New event: ${s.title}`, 'event_new');
    return newId;
  });
}

export async function create(r: Req): Promise<Res> {
  const u = homeUnit(r.u);
  const kind = String(r.body.kind ?? '');
  const rules: Record<string, string> = { kind: 'required|in:news,event,document', title: 'required|string|min:3|max:160' };
  if (kind === 'news') Object.assign(rules, { body: 'required|string|max:10000', category: 'sometimes|in:' + Announcements.CATEGORIES.join(',') });
  else if (kind === 'event') {
    Object.assign(rules, {
      body: 'sometimes|nullable|string|max:10000', location: 'sometimes|nullable|string|max:200',
      starts_at: 'required|datetime', ends_at: 'required|datetime', capacity: 'sometimes|nullable|int|min:1',
    });
  } else if (kind === 'document') Object.assign(rules, { body: 'sometimes|nullable|string|max:500', category_id: 'required|int' });
  const v = validate(r.body, rules);
  if (kind === 'event') {
    if (v.ends_at < v.starts_at) throw new ApiError(422, 'Validation failed', { ends_at: ['The end must not be before the start.'] });
    if ((parseTime(v.starts_at) ?? 0) < Date.now()) throw new ApiError(422, 'Validation failed', { starts_at: ['Choose a date and time in the future.'] });
  }
  if (kind === 'document' && !Db.val('SELECT 1 FROM document_categories WHERE id = ?', [v.category_id])) {
    throw new ApiError(422, 'Validation failed', { category_id: ['Unknown category.'] });
  }
  const file = kind === 'document' ? Files.pick(r.files, 'file') : null;
  const pending = Number(Db.val("SELECT COUNT(*) FROM content_submissions WHERE submitted_by = ? AND status = 'pending'", [r.u.id]));
  if (pending >= MAX_PENDING) {
    throw new ApiError(429, `You have ${MAX_PENDING} items waiting for approval. Please wait until they have been reviewed.`);
  }
  const autoApprove = Policy.canInPath(r.u, 'content.approve', u.path);
  const up = file ? await Files.upload(file, Files.DOCS, 15 * 1048576) : null;
  const sid = Db.tx(() => {
    const x = Db.insert('content_submissions', {
      kind, submitted_by: r.u.id, org_unit_id: u.id, title: v.title,
      body: v.body ?? null, category: kind === 'news' ? v.category ?? 'general' : null,
      location: v.location ?? null, starts_at: v.starts_at ?? null, ends_at: v.ends_at ?? null,
      capacity: v.capacity ?? null, document_category_id: v.category_id ?? null,
    });
    if (up) Db.update('content_submissions', x, { attachment_id: up.record('submission', x, Number(r.u.id)) });
    Audit.log(r.u, 'submission.created', 'submission', x, null, { kind, title: v.title });
    if (autoApprove) approve(find(x), r.u, null);
    return x;
  });
  return ok({ id: sid, status: autoApprove ? 'approved' : 'pending' }, 201);
}

export function mine(r: Req): Res {
  return paged(Db.paginate(
    `SELECT s.id, s.kind, s.title, s.status, s.review_note, s.reviewed_at, s.created_at, s.starts_at, s.published_id, o.name AS unit_name
       FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id
      WHERE s.submitted_by = ? ORDER BY s.id DESC`,
    [r.u.id], ...r.page()));
}

export async function withdraw(r: Req): Promise<Res> {
  const s = Db.one('SELECT * FROM content_submissions WHERE id = ? AND submitted_by = ?', [id(r), r.u.id]);
  if (!s) throw new ApiError(404, 'Submission not found.');
  if (s.status !== 'pending') throw new ApiError(409, 'Only items waiting for approval can be withdrawn.');
  const att = s.attachment_id ? Db.one('SELECT * FROM attachments WHERE id = ?', [s.attachment_id]) : null;
  Db.tx(() => {
    Db.exec('DELETE FROM content_submissions WHERE id = ?', [s.id]);
    if (s.attachment_id) Db.exec('DELETE FROM attachments WHERE id = ?', [s.attachment_id]);
    Audit.log(r.u, 'submission.withdrawn', 'submission', Number(s.id), { title: s.title }, null);
  });
  if (att) await Files.delete(att);
  return ok({ id: Number(s.id) });
}

export function adminList(r: Req): Res {
  const [scope, sp] = Policy.scopeWhere(r.u, 'content.approve', 'o.path');
  const p: any[] = [...sp];
  let q = `SELECT s.id, s.kind, s.title, s.body, s.category, s.location, s.starts_at, s.ends_at, s.capacity, s.status, s.review_note,
                  s.reviewed_at, s.created_at, s.attachment_id, s.published_id, o.name AS unit_name, u.full_name AS submitted_by_name,
                  u.email AS submitted_by_email, rv.full_name AS reviewed_by_name, dc.name AS document_category,
                  a.original_name, a.size
             FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id JOIN users u ON u.id = s.submitted_by
             LEFT JOIN users rv ON rv.id = s.reviewed_by LEFT JOIN document_categories dc ON dc.id = s.document_category_id
             LEFT JOIN attachments a ON a.id = s.attachment_id
            WHERE ${scope}`;
  const st = r.q('status');
  if (['pending', 'approved', 'rejected'].includes(st)) {
    q += ' AND s.status = ?';
    p.push(st);
  }
  const k = r.q('kind');
  if (['news', 'event', 'document'].includes(k)) {
    q += ' AND s.kind = ?';
    p.push(k);
  }
  return paged(Db.paginate(q + " ORDER BY (s.status = 'pending') DESC, s.id DESC", p, ...r.page()));
}

export function pendingCount(r: Req): Res {
  const [scope, p] = Policy.scopeWhere(r.u, 'content.approve', 'o.path');
  return ok({ count: Number(Db.val(`SELECT COUNT(*) FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id WHERE s.status = 'pending' AND ${scope}`, p)) });
}

export function review(r: Req): Res {
  const s = find(id(r));
  if (!Policy.canInPath(r.u, 'content.approve', s.path)) throw new ApiError(403, 'You do not have permission to do that.');
  const v = validate(r.body, { decision: 'required|in:approved,rejected', note: 'sometimes|nullable|string|max:500', is_public: 'sometimes|bool' });
  if (s.status !== 'pending') throw new ApiError(409, 'This item has already been reviewed.');
  if (v.decision === 'rejected' && !truthy(v.note)) {
    throw new ApiError(422, 'Validation failed', { note: ['Tell the person why, so they can fix it and resubmit.'] });
  }
  if (v.decision === 'approved') {
    const publishedId = approve(s, r.u, v.note ?? null, !!(v.is_public ?? false));
    return ok({ id: Number(s.id), status: 'approved', published_id: publishedId });
  }
  Db.tx(() => {
    Db.update('content_submissions', Number(s.id), { status: 'rejected', reviewed_by: r.u.id, reviewed_at: now(), review_note: v.note });
    Audit.log(r.u, 'submission.rejected', 'submission', Number(s.id), { status: 'pending' }, { status: 'rejected', note: v.note });
    notify(s, `Not published: ${s.title}`, v.note);
  });
  return ok({ id: Number(s.id), status: 'rejected' });
}
