// Shared rules for member-to-member features (directory, prayer wall), mirroring src/Services/Community.php.
import { Db, Row } from '../core/db';
import { ApiError } from '../core/http';

export const Community = {
  /** The signed-in user's member record with unit path; optionally require an active membership. */
  member(userId: number, requireActive = true): Row {
    const m = Db.one(
      `SELECT m.*, o.path AS unit_path, o.name AS unit_name, o.parent_id AS unit_parent_id
         FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?`,
      [userId],
    );
    if (!m) throw new ApiError(403, 'This account is not linked to a membership.');
    if (requireActive && m.status !== 'active') throw new ApiError(403, 'This is available once your membership is active.');
    return m;
  },

  /** Path prefix for a directory scope: 'branch' = own unit, 'district' = parent unit (if it is not the root). */
  directoryBase(member: Row, scope: string): string {
    if (scope === 'district' && member.unit_parent_id) {
      const parent = Db.one('SELECT path, parent_id FROM org_units WHERE id = ?', [member.unit_parent_id]);
      if (parent && parent.parent_id !== null) return String(parent.path);
    }
    return String(member.unit_path);
  },

  /** Can viewerUserId see memberId in the directory (used for photo access)? */
  directoryVisible(viewerUserId: number, memberId: number): boolean {
    const target = Db.one('SELECT m.directory_opt_in, m.status, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?', [memberId]);
    if (!target || !Number(target.directory_opt_in) || target.status !== 'active') return false;
    let viewer: Row;
    try {
      viewer = Community.member(viewerUserId);
    } catch (e) {
      if (e instanceof ApiError) return false;
      throw e;
    }
    return String(target.path).startsWith(Community.directoryBase(viewer, 'district'));
  },
};
