// Member records and cards, mirroring src/Services/Members.php.
import { Db, Row } from '../core/db';
import { ApiError } from '../core/http';
import { Audit } from '../core/support';
import { now, today, year } from '../core/time';
import { randomHex } from '../core/crypto';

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
      'SELECT m.*, o.name AS unit_name, o.code AS unit_code, o.path AS unit_path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?',
      [id],
    );
    if (!m) throw new ApiError(404, 'Member not found.');
    return m;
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
