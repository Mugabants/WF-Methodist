// Backend authorisation, mirroring src/Core/Policy.php. Role assignments are scoped to an organisational unit and
// cover that unit and all its descendants (path prefix).
import { Db } from './db';
import { ApiError } from './http';
import { ctx } from './support';

type U = { id: number | string };

function grants(userId: number): Map<string, string[]> {
  const cache = ctx().grants;
  let map = cache.get(userId);
  if (!map) {
    map = new Map();
    const rows = Db.all(
      `SELECT p.name AS perm, u.path AS path
         FROM role_assignments ra
         JOIN permission_role pr ON pr.role_id = ra.role_id
         JOIN permissions p ON p.id = pr.permission_id
         JOIN org_units u ON u.id = ra.org_unit_id
        WHERE ra.user_id = ?
        ORDER BY ra.id, p.id`,
      [userId],
    );
    for (const r of rows) {
      const list = map.get(r.perm) ?? [];
      list.push(r.path);
      map.set(r.perm, list);
    }
    cache.set(userId, map);
  }
  return map;
}

export const Policy = {
  flush(): void {
    ctx().grants.clear();
  },

  permissions(user: U): string[] {
    return [...grants(Number(user.id)).keys()];
  },

  can(user: U, perm: string): boolean {
    return (grants(Number(user.id)).get(perm) ?? []).length > 0;
  },

  paths(user: U, perm: string): string[] {
    return grants(Number(user.id)).get(perm) ?? [];
  },

  canIn(user: U, perm: string, unitId: number): boolean {
    const path = Db.val('SELECT path FROM org_units WHERE id = ?', [unitId]);
    return path !== null && Policy.canInPath(user, perm, String(path));
  },

  canInPath(user: U, perm: string, path: string): boolean {
    return Policy.paths(user, perm).some((p) => path.startsWith(p));
  },

  /** SQL fragment restricting column (an org_units.path) to the user's scope. */
  scopeWhere(user: U, perm: string, column: string): [string, string[]] {
    const paths = [...new Set(Policy.paths(user, perm))];
    if (!paths.length) return ['1 = 0', []];
    return [`(${paths.map(() => `${column} LIKE ?`).join(' OR ')})`, paths.map((p) => p + '%')];
  },

  require(user: U, perm: string, unitId: number | null = null): void {
    const ok = unitId === null ? Policy.can(user, perm) : Policy.canIn(user, perm, unitId);
    if (!ok) throw new ApiError(403, 'You do not have permission to do that.');
  },
};
