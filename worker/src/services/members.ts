// Member records and cards, mirroring src/Services/Members.php.
import { Db, Row } from '../core/db';
import { ApiError } from '../core/http';
import { Audit } from '../core/support';
import { now, today, year } from '../core/time';
import { hashPassword, randomHex } from '../core/crypto';
import { Policy } from '../core/policy';
import { Files } from './files';

export const STATUSES = ['pending', 'active', 'inactive', 'suspended', 'deceased'];

export const Members = {
  STATUSES,

  nextNumber(unitId: number): string {
    const code = String(Db.val('SELECT code FROM org_units WHERE id = ?', [unitId]));
    const y = year();
    const key = `member:${unitId}:${y}`;
    Db.exec('INSERT INTO sequences(name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1', [key]);
    const n = Number(Db.val('SELECT value FROM sequences WHERE name = ?', [key]));
    return `${code}-${y}-${String(n).padStart(4, '0')}`;
  },

  /** Inserts a member plus an active membership card. */
  createRecord(d: Row, userId: number | null = null): number {
    return Db.tx(() => {
      const id = Db.insert('members', {
        user_id: userId,
        org_unit_id: d.org_unit_id,
        membership_number: Members.nextNumber(Number(d.org_unit_id)),
        first_name: d.first_name,
        last_name: d.last_name,
        dob: d.dob ?? null,
        email: d.email ?? null,
        phone: d.phone ?? null,
        address: d.address ?? null,
        status: d.status ?? 'pending',
        joined_on: d.joined_on ?? today(),
      });
      Members.issueCard(id);
      return id;
    });
  },

  issueCard(memberId: number): string {
    Db.exec('UPDATE membership_cards SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', [now(), memberId]);
    const token = randomHex(16);
    Db.insert('membership_cards', { member_id: memberId, verify_token: token, issued_at: now() });
    return token;
  },

  find(id: number): Row {
    const m = Db.one(
      'SELECT m.*, o.name AS unit_name, o.code AS unit_code, o.path AS unit_path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ? AND m.deleted_at IS NULL',
      [id],
    );
    if (!m) throw new ApiError(404, 'Member not found.');
    return m;
  },

  /**
   * Delete a member and her login account. A member with payments on record keeps an anonymous, hidden row so the
   * books still add up; everyone else is removed outright. The account is wiped (it cannot be removed, because the
   * audit log records what it did). Returns 'deleted' or 'anonymised'.
   */
  async erase(actor: Row & { id: number }, memberId: number): Promise<string> {
    const m = Members.find(memberId);
    if (!Policy.canInPath(actor as any, 'members.manage', m.unit_path)) throw new ApiError(403, 'You do not have permission to do that.');
    const uid = m.user_id !== null && m.user_id !== undefined ? Number(m.user_id) : null;
    if (uid !== null) {
      if (uid === Number(actor.id)) throw new ApiError(422, 'You cannot delete your own account.');
      if (!Policy.canInPath(actor as any, 'users.manage', m.unit_path)) throw new ApiError(403, 'You do not have permission to delete login accounts.');
      const held = Db.all("SELECT ra.org_unit_id, ra.role_id FROM role_assignments ra JOIN roles r ON r.id = ra.role_id WHERE ra.user_id = ? AND r.slug <> 'member'", [uid]);
      for (const a of held) {
        for (const p of Db.all('SELECT p.name FROM permission_role pr JOIN permissions p ON p.id = pr.permission_id WHERE pr.role_id = ?', [a.role_id])) {
          if (!Policy.canIn(actor as any, String(p.name), Number(a.org_unit_id))) {
            throw new ApiError(403, 'This person holds a role with rights you do not have. Ask someone above them to delete the account.');
          }
        }
      }
    }
    const keep = !!Db.val('SELECT 1 FROM financial_transactions WHERE member_id = ? UNION ALL SELECT 1 FROM contribution_obligations WHERE member_id = ? LIMIT 1', [memberId, memberId]);
    const photo = m.photo_attachment_id ? Db.one('SELECT * FROM attachments WHERE id = ?', [m.photo_attachment_id]) : null;
    const wiped = uid !== null ? await hashPassword(randomHex(24)) : '';
    Db.tx(() => {
      if (uid !== null) {
        Db.exec('UPDATE users SET email = ?, full_name = ?, phone = NULL, password_hash = ?, is_active = 0, must_change_password = 0, updated_at = ? WHERE id = ?',
          [`deleted-${uid}@deleted.invalid`, 'Deleted user', wiped, now(), uid]);
        for (const t of ['role_assignments', 'api_tokens', 'device_tokens', 'password_resets', 'notifications']) Db.exec(`DELETE FROM ${t} WHERE user_id = ?`, [uid]);
        Audit.log(actor, 'user.deleted', 'user', uid, { membership_number: m.membership_number }, null);
      }
      if (keep) {
        Db.exec('UPDATE members SET user_id = NULL, first_name = ?, last_name = ?, dob = NULL, email = NULL, phone = NULL, address = NULL, photo_attachment_id = NULL, status = ?, directory_opt_in = 0, deleted_at = ?, updated_at = ? WHERE id = ?',
          ['Deleted', 'member', 'inactive', now(), now(), memberId]);
        Db.exec('UPDATE membership_cards SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL', [now(), memberId]);
        Db.exec('DELETE FROM event_registrations WHERE member_id = ?', [memberId]);
        Db.exec('DELETE FROM prayer_requests WHERE member_id = ?', [memberId]);
      } else {
        Db.exec('DELETE FROM members WHERE id = ?', [memberId]);
      }
      if (photo) Db.exec('DELETE FROM attachments WHERE id = ?', [photo.id]);
      Members.audit(actor, keep ? 'member.anonymised' : 'member.deleted', memberId, { membership_number: m.membership_number }, null);
    });
    if (photo) await Files.delete(photo);
    return keep ? 'anonymised' : 'deleted';
  },

  csvSafe(v: unknown): string {
    const s = v === null || v === undefined ? '' : String(v);
    return s !== '' && '=+-@\t\r'.includes(s[0]) ? "'" + s : s;
  },

  present(m: Row): Row {
    const { unit_path: _p, ...rest } = m;
    return rest;
  },

  audit(user: { id?: number | null } | null, action: string, id: number, before: unknown, after: unknown): void {
    Audit.log(user, action, 'member', id, before, after);
  },
};
