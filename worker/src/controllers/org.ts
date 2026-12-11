// Organisation structure, info pages, users and roles: src/Controllers/OrgController.php and UserController.php.
import { Db, Row } from '../core/db';
import { ApiError, Req, Res } from '../core/http';
import { Policy } from '../core/policy';
import { Audit } from '../core/support';
import { now } from '../core/time';
import { validate } from '../core/validator';
import { randomHex } from '../core/crypto';
import { Setup } from '../services/setup';
import { Auth } from '../services/auth';
import { Members } from '../services/members';
import { anyPaths, id, intersectKeys, ok, only, paged, requireUnitIn, truthy, unit } from './base';

export function units(r: Req): Res {
  const paths = anyPaths(r.u);
  if (!paths.length) return ok([]);
  const rows = Db.all(
    `SELECT o.id, o.name, o.code, o.path, o.parent_id, o.status, o.email, o.phone, o.address, t.id AS type_id, t.name AS type_name, t.level_rank,
            (SELECT COUNT(*) FROM members m WHERE m.org_unit_id = o.id AND m.deleted_at IS NULL) AS direct_members
       FROM org_units o JOIN org_unit_types t ON t.id = o.type_id WHERE ${paths.map(() => 'o.path LIKE ?').join(' OR ')} ORDER BY o.path`,
    paths.map((p) => p + '%'),
  );
  for (const row of rows) row.depth = String(row.path).split('/').length - 1 - 2;
  return ok(rows);
}

export function types(_r: Req): Res {
  return ok(Db.all('SELECT id, name, level_rank, is_active FROM org_unit_types ORDER BY level_rank'));
}

export function createType(r: Req): Res {
  Policy.require(r.u, 'org.manage', Setup.rootUnitId());
  const v = validate(r.body, { name: 'required|string|max:60', level_rank: 'required|int|min:1|max:50' });
  if (Db.one('SELECT 1 FROM org_unit_types WHERE name = ? OR level_rank = ?', [v.name, v.level_rank])) {
    throw new ApiError(422, 'Validation failed', { name: ['A level with that name or rank already exists.'] });
  }
  const tid = Db.tx(() => {
    const t = Db.insert('org_unit_types', { name: v.name, level_rank: v.level_rank });
    Audit.log(r.u, 'org.type_created', 'org_unit_type', t, null, v);
    return t;
  });
  return ok(Db.one('SELECT * FROM org_unit_types WHERE id = ?', [tid]), 201);
}

export function createUnit(r: Req): Res {
  const v = validate(r.body, {
    name: 'required|string|max:120',
    code: 'required|regex:/^[A-Za-z0-9]{2,12}$/',
    type_id: 'required|int',
    parent_id: 'required|int',
    email: 'sometimes|nullable|email',
    phone: 'sometimes|nullable|string|max:40',
    address: 'sometimes|nullable|string|max:300',
  });
  const parent = requireUnitIn(r.u, 'org.manage', v.parent_id);
  const type = Db.one('SELECT * FROM org_unit_types WHERE id = ? AND is_active = 1', [v.type_id]);
  if (!type || Number(type.level_rank) <= Number(parent.level_rank)) {
    throw new ApiError(422, 'Validation failed', { type_id: ["The level must be below the parent unit's level."] });
  }
  if (Db.one('SELECT 1 FROM org_units WHERE code = ?', [String(v.code).toUpperCase()])) {
    throw new ApiError(422, 'Validation failed', { code: ['That code is already in use.'] });
  }
  const uid = Db.tx(() => {
    const u = Setup.createUnit(Number(v.type_id), Number(v.parent_id), v.name, v.code, only(v, ['email', 'phone', 'address']));
    Audit.log(r.u, 'org.unit_created', 'org_unit', u, null, v);
    return u;
  });
  Policy.flush();
  return ok(unit(uid), 201);
}

export function updateUnit(r: Req): Res {
  const uid = id(r);
  const u = requireUnitIn(r.u, 'org.manage', uid);
  const v = validate(r.body, {
    name: 'sometimes|string|max:120', status: 'sometimes|in:active,inactive',
    email: 'sometimes|nullable|email', phone: 'sometimes|nullable|string|max:40', address: 'sometimes|nullable|string|max:300',
  });
  Db.tx(() => {
    Db.update('org_units', uid, v);
    Audit.log(r.u, 'org.unit_updated', 'org_unit', uid, intersectKeys(u, v), v);
  });
  return ok(unit(uid));
}

export function moveUnit(r: Req): Res {
  const uid = id(r);
  const v = validate(r.body, { parent_id: 'required|int' });
  const u = requireUnitIn(r.u, 'org.manage', uid);
  const newParent = requireUnitIn(r.u, 'org.manage', v.parent_id);
  if (u.parent_id === null) throw new ApiError(422, 'The top-level unit cannot be moved.');
  if (String(newParent.path).startsWith(u.path)) throw new ApiError(422, 'A unit cannot be moved beneath itself.');
  if (Number(u.level_rank) <= Number(newParent.level_rank)) throw new ApiError(422, 'The new parent must be at a higher level.');
  const old = String(u.path);
  const neu = `${newParent.path}${uid}/`;
  Db.tx(() => {
    Db.exec('UPDATE org_units SET parent_id = ?, updated_at = ? WHERE id = ?', [v.parent_id, now(), uid]);
    Db.exec('UPDATE org_units SET path = ? || substr(path, ?) WHERE path LIKE ?', [neu, old.length + 1, old + '%']);
    Audit.log(r.u, 'org.unit_moved', 'org_unit', uid, { path: old }, { path: neu });
  });
  Policy.flush();
  return ok(unit(uid));
}

/** Everything that can point at a unit. A unit is only removed when none of these do. */
const UNIT_REFS: [string, string, string][] = [
  ['org_units', 'parent_id', 'sections or districts beneath it'],
  ['members', 'org_unit_id', 'members'],
  ['role_assignments', 'org_unit_id', 'role assignments'],
  ['announcements', 'owner_unit_id', 'announcements'],
  ['announcement_targets', 'org_unit_id', 'announcements'],
  ['events', 'owner_unit_id', 'events'],
  ['event_targets', 'org_unit_id', 'events'],
  ['contribution_obligations', 'org_unit_id', 'contribution records'],
  ['financial_transactions', 'org_unit_id', 'financial transactions'],
  ['financial_summaries', 'org_unit_id', 'financial summaries'],
  ['documents', 'org_unit_id', 'documents'],
  ['prayer_requests', 'org_unit_id', 'prayer requests'],
  ['content_submissions', 'org_unit_id', 'member submissions'],
];

export function deleteUnit(r: Req): Res {
  const uid = id(r);
  const u = requireUnitIn(r.u, 'org.manage', uid);
  if (u.parent_id === null) throw new ApiError(422, 'The top-level unit cannot be removed.');
  const inUse = [...new Set(UNIT_REFS.filter(([t, c]) => Db.one(`SELECT 1 FROM ${t} WHERE ${c} = ? LIMIT 1`, [uid])).map(([, , label]) => label))];
  if (inUse.length) {
    throw new ApiError(409, `${u.name} still has ${inUse.join(', ')}. Move or remove those first, or set its status to Inactive instead.`);
  }
  Db.tx(() => {
    Db.exec('DELETE FROM org_units WHERE id = ?', [uid]);
    Audit.log(r.u, 'org.unit_deleted', 'org_unit', uid, { name: u.name, code: u.code, path: u.path }, null);
  });
  Policy.flush();
  return ok({ deleted: true });
}

export function info(_r: Req): Res {
  return ok(Db.all('SELECT page_key, title, body, updated_at FROM org_info ORDER BY rowid'));
}

export function updateInfo(r: Req): Res {
  const key = r.params.key ?? '';
  if (!Db.one('SELECT * FROM org_info WHERE page_key = ?', [key])) throw new ApiError(404, 'Page not found.');
  const v = validate(r.body, { title: 'sometimes|string|max:120', body: 'sometimes|string|max:20000' });
  Db.tx(() => {
    Db.exec('UPDATE org_info SET title = COALESCE(?, title), body = COALESCE(?, body), updated_by = ?, updated_at = ? WHERE page_key = ?',
      [v.title ?? null, v.body ?? null, r.u.id, now(), key]);
    Audit.log(r.u, 'info.updated', 'org_info', null, { page: key }, { page: key });
  });
  return ok(Db.one('SELECT page_key, title, body, updated_at FROM org_info WHERE page_key = ?', [key]));
}

/** Leadership structure derived from role assignments: names, roles and units only. */
export function leadership(_r: Req): Res {
  return ok(Db.all(
    `SELECT u.full_name AS name, ro.name AS role, o.name AS unit, t.level_rank
       FROM role_assignments ra JOIN users u ON u.id = ra.user_id AND u.is_active = 1
       JOIN roles ro ON ro.id = ra.role_id AND ro.slug NOT IN ('member', 'super_admin')
       JOIN org_units o ON o.id = ra.org_unit_id JOIN org_unit_types t ON t.id = o.type_id
      ORDER BY t.level_rank, o.name, ro.id`,
  ));
}

/* ---------------- users and roles ---------------- */

function targetUser(r: Req, uid: number, perm = 'users.manage'): Row {
  const u = Db.one('SELECT u.id, u.email, u.full_name, u.is_active, m.org_unit_id, o.path FROM users u JOIN members m ON m.user_id = u.id JOIN org_units o ON o.id = m.org_unit_id WHERE u.id = ?', [uid]);
  if (!u) throw new ApiError(404, 'User not found.');
  if (!Policy.canInPath(r.u, perm, u.path)) throw new ApiError(403, 'You do not have permission to do that.');
  return u;
}

export function userIndex(r: Req): Res {
  const [scope, sp] = Policy.scopeWhere(r.u, 'users.manage', 'o.path');
  let q = `SELECT u.id, u.email, u.full_name, u.is_active, u.last_login_at, o.name AS unit_name, o.id AS unit_id,
                  (SELECT ${Db.concatAgg('ro.name')} FROM role_assignments ra JOIN roles ro ON ro.id = ra.role_id WHERE ra.user_id = u.id AND ro.slug <> 'member') AS roles
             FROM users u JOIN members m ON m.user_id = u.id JOIN org_units o ON o.id = m.org_unit_id WHERE ${scope}`;
  const params: any[] = [...sp];
  const s = r.q('q');
  if (truthy(s)) {
    q += " AND (u.full_name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')";
    const like = `%${Db.likeEscape(String(s))}%`;
    params.push(like, like);
  }
  return paged(Db.paginate(q + ' ORDER BY u.full_name', params, ...r.page()));
}

/** Grant a role; the assigner may only hand out permissions they themselves hold at that unit. */
function grant(actor: Row & { id: number }, uid: number, roleId: number, unitId: number): void {
  const role = Db.one('SELECT * FROM roles WHERE id = ?', [roleId]);
  if (!role) throw new ApiError(422, 'Validation failed', { role_id: ['Unknown role.'] });
  const perms = Db.all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ?', [roleId]).map((x) => x.name);
  for (const p of perms) {
    // Whoever approves money may appoint the people who record it (the Treasurer). The maker-checker
    // rule still stops anyone approving an entry they recorded themselves.
    const held = Policy.canIn(actor, p, unitId)
      || (['finance.record', 'finance.correct'].includes(p) && Policy.canIn(actor, 'finance.approve', unitId));
    if (!held) throw new ApiError(403, 'You cannot assign a role that carries permissions you do not hold.');
  }
  Db.tx(() => {
    Db.exec('INSERT INTO role_assignments(user_id, role_id, org_unit_id, created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING', [uid, roleId, unitId, now()]);
    Audit.log(actor, 'role.assigned', 'user', uid, null, { role: role.slug, unit_id: unitId });
  });
  Policy.flush();
}

export async function userCreate(r: Req): Promise<Res> {
  const v = validate(r.body, {
    first_name: 'required|string|max:80', last_name: 'required|string|max:80', email: 'required|email',
    phone: 'sometimes|nullable|string|max:40', org_unit_id: 'required|int', role: 'sometimes|nullable|string|max:40',
  });
  const u = requireUnitIn(r.u, 'users.manage', v.org_unit_id);
  if (Db.one('SELECT 1 FROM users WHERE lower(email) = lower(?)', [v.email])) {
    throw new ApiError(422, 'Validation failed', { email: ['An account with this email already exists.'] });
  }
  let role: Row | null = null;
  if (truthy(v.role) && v.role !== 'member') {
    role = Db.one('SELECT id FROM roles WHERE slug = ?', [v.role]);
    if (!role) throw new ApiError(422, 'Validation failed', { role: ['Unknown role.'] });
  }
  const temp = randomHex(6).slice(0, 10) + 'A7';
  const hash = await Auth.hash(temp);
  const uid = Db.tx(() => {
    const newId = Db.insert('users', {
      email: v.email, phone: v.phone ?? null, full_name: `${v.first_name} ${v.last_name}`,
      password_hash: hash, must_change_password: 1,
    });
    Members.createRecord({ first_name: v.first_name, last_name: v.last_name, email: v.email, phone: v.phone ?? null, org_unit_id: Number(u.id), status: 'active' }, newId);
    Db.insert('role_assignments', { user_id: newId, role_id: Db.val("SELECT id FROM roles WHERE slug = 'member'"), org_unit_id: u.id });
    Audit.log(r.u, 'user.created', 'user', newId, null, { email: v.email });
    return newId;
  });
  if (role) grant(r.u, uid, Number(role.id), Number(u.id));
  // The new user chooses her own password from an emailed link. Only if the email cannot be sent does the
  // administrator get the temporary password to pass on instead.
  if (await Auth.sendWelcome(uid)) return ok({ id: uid, email_sent: true }, 201);
  return ok({ id: uid, email_sent: false, temporary_password: temp, note: 'Shown once. The user must change it at first sign-in.' }, 201);
}

export function userUpdate(r: Req): Res {
  const uid = id(r);
  const t = targetUser(r, uid);
  const v = validate(r.body, { is_active: 'required|bool' });
  if (!v.is_active && uid === Number(r.u.id)) throw new ApiError(422, 'You cannot deactivate your own account.');
  Db.tx(() => {
    Db.update('users', uid, { is_active: v.is_active ? 1 : 0 });
    if (!v.is_active) Auth.revokeAll(uid);
    Audit.log(r.u, v.is_active ? 'user.activated' : 'user.deactivated', 'user', uid, { is_active: Number(t.is_active) }, { is_active: v.is_active ? 1 : 0 });
  });
  return ok({ id: uid, is_active: !!v.is_active });
}

export function roles(_r: Req): Res {
  const list = Db.all('SELECT id, slug, name, description FROM roles ORDER BY id');
  for (const ro of list) {
    ro.permissions = Db.all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ? ORDER BY p.name', [ro.id]).map((x) => x.name);
  }
  return ok(list);
}

export function permissions(_r: Req): Res {
  return ok(Db.all('SELECT name, description FROM permissions ORDER BY name'));
}

export function setRolePermissions(r: Req): Res {
  Policy.require(r.u, 'roles.manage');
  const rid = id(r);
  const role = Db.one('SELECT * FROM roles WHERE id = ?', [rid]);
  if (!role) throw new ApiError(404, 'Role not found.');
  if (role.slug === 'super_admin') throw new ApiError(422, 'The Super Administrator role always holds every permission.');
  const v = validate(r.body, { permissions: 'required|array' });
  const known = new Set(Db.all('SELECT name FROM permissions').map((x) => x.name));
  const list = Array.isArray(v.permissions) ? v.permissions : Object.values(v.permissions);
  const neu = [...new Set(list.map(String))];
  for (const p of neu) if (!known.has(p)) throw new ApiError(422, 'Validation failed', { permissions: [`Unknown permission: ${p}`] });
  const before = Db.all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ?', [rid]).map((x) => x.name);
  Db.tx(() => {
    Db.exec('DELETE FROM permission_role WHERE role_id = ?', [rid]);
    for (const p of neu) Db.exec('INSERT INTO permission_role(role_id, permission_id) SELECT ?, id FROM permissions WHERE name = ?', [rid, p]);
    Audit.log(r.u, 'role.permissions_changed', 'role', rid, before, neu);
  });
  Policy.flush();
  return roles(r);
}

export function assign(r: Req): Res {
  const uid = id(r);
  targetUser(r, uid);
  const v = validate(r.body, { role_id: 'required|int', org_unit_id: 'required|int' });
  requireUnitIn(r.u, 'users.manage', v.org_unit_id);
  grant(r.u, uid, v.role_id, v.org_unit_id);
  return ok(Auth.profile(uid), 201);
}

/** Delete a login account and the member record that goes with it. */
export async function userDestroy(r: Req): Promise<Res> {
  const uid = id(r);
  targetUser(r, uid);
  const mid = Number(Db.val('SELECT id FROM members WHERE user_id = ?', [uid]));
  return ok({ id: uid, result: await Members.erase(r.u as any, mid) });
}

export function unassign(r: Req): Res {
  const a = Db.one('SELECT ra.*, ro.slug, o.path FROM role_assignments ra JOIN roles ro ON ro.id = ra.role_id JOIN org_units o ON o.id = ra.org_unit_id WHERE ra.id = ?', [id(r)]);
  if (!a) throw new ApiError(404, 'Assignment not found.');
  if (!Policy.canInPath(r.u, 'users.manage', a.path)) throw new ApiError(403, 'You do not have permission to do that.');
  if (a.slug === 'member') throw new ApiError(422, 'The base member role cannot be removed.');
  if (a.slug === 'super_admin' && Number(Db.val('SELECT COUNT(*) FROM role_assignments ra JOIN users u ON u.id = ra.user_id AND u.is_active = 1 WHERE ra.role_id = ?', [a.role_id])) < 2) {
    throw new ApiError(422, 'At least one active Super Administrator must remain.');
  }
  Db.tx(() => {
    Db.exec('DELETE FROM role_assignments WHERE id = ?', [a.id]);
    Audit.log(r.u, 'role.unassigned', 'user', Number(a.user_id), { role: a.slug, unit_id: a.org_unit_id }, null);
  });
  Policy.flush();
  return ok({ message: 'Role removed.' });
}
