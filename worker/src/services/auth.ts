// Sign-in, tokens, registration and passwords, mirroring src/Services/Auth.php.
import { Config } from '../core/config';
import { Db, Row } from '../core/db';
import { ApiError, User } from '../core/http';
import { Audit, Mailer, RateLimiter } from '../core/support';
import { fmt, now, toMs } from '../core/time';
import { validate } from '../core/validator';
import { hashPassword, needsRehash, randomHex, sha256, verifyPassword } from '../core/crypto';
import { Policy } from '../core/policy';
import { Members } from './members';
import { Setup } from './setup';

export const Auth = {
  hash: hashPassword,

  async authenticate(token: string): Promise<User | null> {
    const t = now();
    const row = Db.one(
      `SELECT t.id AS token_id, t.last_used_at, u.id, u.email, u.full_name, u.phone, u.is_active, u.must_change_password
         FROM api_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = ? AND t.revoked_at IS NULL AND t.expires_at > ? AND u.is_active = 1`,
      [await sha256(token), t],
    );
    if (!row) return null;
    if (!row.last_used_at || (toMs(row.last_used_at) ?? 0) < Date.now() - 60000) {
      Db.exec('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', [t, row.token_id]);
    }
    row.must_change_password = Number(row.must_change_password);
    return row as User;
  },

  async issueToken(userId: number, client: string, device: string | null, ip: string): Promise<string> {
    const token = randomHex(32);
    const ttl = client === 'mobile' ? 30 * 86400 : 12 * 3600;
    Db.insert('api_tokens', {
      user_id: userId,
      token_hash: await sha256(token),
      client,
      device_name: device ? device.slice(0, 100) : null,
      ip,
      created_at: now(),
      expires_at: fmt(Date.now() + ttl * 1000),
    });
    return token;
  },

  async login(input: Row, ip: string): Promise<Row> {
    const v = validate(input, {
      email: 'required|email',
      password: 'required|string|max:200',
      client: 'sometimes|in:web,mobile',
      device_name: 'sometimes|nullable|string|max:100',
    });
    RateLimiter.hit(`login-ip:${ip}`, 30, 900);
    RateLimiter.hit(`login-email:${v.email}`, 8, 900);
    const user = Db.one('SELECT * FROM users WHERE lower(email) = lower(?)', [v.email]);
    const ok = await verifyPassword(v.password, user?.password_hash);
    if (!user || !ok) {
      Audit.log(null, 'auth.login_failed', 'user', user?.id ?? null, null, { email: v.email });
      throw new ApiError(401, 'Invalid email or password.');
    }
    if (!Number(user.is_active)) {
      throw new ApiError(403, 'This account has been deactivated. Please contact your administrator.');
    }
    RateLimiter.clear(`login-email:${v.email}`);
    const up: Row = { last_login_at: now() };
    if (needsRehash(String(user.password_hash))) up.password_hash = await hashPassword(v.password);
    Db.update('users', Number(user.id), up);
    const token = await Auth.issueToken(Number(user.id), v.client ?? 'web', v.device_name ?? null, ip);
    Audit.log(user, 'auth.login', 'user', Number(user.id));
    return { token, user: Auth.profile(Number(user.id)) };
  },

  profile(userId: number): Row {
    const u = Db.one('SELECT id, email, full_name, phone, is_active, must_change_password, last_login_at FROM users WHERE id = ?', [userId])!;
    u.must_change_password = !!Number(u.must_change_password);
    u.permissions = Policy.permissions(u as any);
    u.roles = Db.all(
      `SELECT ra.id AS assignment_id, r.slug AS role, r.name AS role_name, r.description AS role_description, o.id AS unit_id, o.name AS unit_name, o.code AS unit_code
         FROM role_assignments ra JOIN roles r ON r.id = ra.role_id JOIN org_units o ON o.id = ra.org_unit_id
        WHERE ra.user_id = ? ORDER BY r.id`,
      [userId],
    );
    u.member = Db.one(
      `SELECT m.id, m.membership_number, m.first_name, m.last_name, m.status, m.org_unit_id, o.name AS unit_name, o.code AS unit_code,
              m.photo_attachment_id, m.dob, m.address, m.joined_on
         FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?`,
      [userId],
    );
    u.is_admin = u.permissions.length > 0;
    const scopes: Record<string, string[]> = {};
    for (const perm of u.permissions) scopes[perm] = [...new Set(Policy.paths(u as any, perm).map(String))];
    u.scopes = scopes;
    return u;
  },

  async register(input: Row, ip: string): Promise<Row> {
    RateLimiter.hit(`register:${ip}`, 10, 3600);
    const v = validate(input, {
      first_name: 'required|string|max:80',
      last_name: 'required|string|max:80',
      email: 'required|email',
      phone: 'sometimes|nullable|string|max:40',
      password: 'required|password',
      unit_id: 'sometimes|nullable|int',
      client: 'sometimes|in:web,mobile',
    });
    // The section is optional: without one the member starts at the top level and an administrator assigns a section later.
    const unit = v.unit_id == null
      ? Db.one('SELECT id, code FROM org_units WHERE id = ?', [Setup.rootUnitId()])
      : Db.one("SELECT id, code FROM org_units WHERE id = ? AND status = 'active'", [v.unit_id]);
    if (!unit) throw new ApiError(422, 'Validation failed', { unit_id: ['Choose a valid section.'] });
    if (Db.one('SELECT 1 FROM users WHERE lower(email) = lower(?)', [v.email])) {
      throw new ApiError(422, 'Validation failed', { email: ['An account with this email already exists.'] });
    }
    const hash = await hashPassword(v.password);
    const userId = Db.tx(() => {
      const uid = Db.insert('users', { email: v.email, phone: v.phone ?? null, full_name: `${v.first_name} ${v.last_name}`, password_hash: hash });
      Members.createRecord({
        first_name: v.first_name, last_name: v.last_name, email: v.email,
        phone: v.phone ?? null, org_unit_id: Number(unit.id), status: 'pending',
      }, uid);
      const roleId = Number(Db.val("SELECT id FROM roles WHERE slug = 'member'"));
      Db.insert('role_assignments', { user_id: uid, role_id: roleId, org_unit_id: Number(unit.id) });
      Audit.log({ id: uid }, 'auth.register', 'user', uid);
      return uid;
    });
    const token = await Auth.issueToken(userId, v.client ?? 'web', null, ip);
    return { token, user: Auth.profile(userId) };
  },

  logout(user: User): void {
    Db.exec('UPDATE api_tokens SET revoked_at = ? WHERE id = ?', [now(), user.token_id]);
    Audit.log(user, 'auth.logout', 'user', Number(user.id));
  },

  revokeAll(userId: number, exceptTokenId: number | null = null): void {
    Db.exec('UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?', [now(), userId, exceptTokenId ?? 0]);
  },

  async forgot(email: string, ip: string): Promise<void> {
    RateLimiter.hit(`forgot:${ip}`, 5, 3600);
    const v = validate({ email }, { email: 'required|email' });
    const user = Db.one('SELECT id, email, full_name FROM users WHERE lower(email) = lower(?) AND is_active = 1', [v.email]);
    if (!user) return; // never reveal whether an account exists
    const token = randomHex(24);
    Db.insert('password_resets', { user_id: user.id, token_hash: await sha256(token), expires_at: fmt(Date.now() + 3600000) });
    const base = (Config.get('APP_URL', 'http://localhost:8787') ?? '').replace(/\/+$/, '');
    await Mailer.send(user.email, 'Reset your password', `Hello ${user.full_name},\nUse this link within 1 hour: ${base}/app/#/reset?token=${token}\nIf you did not ask for this, ignore this message.`);
    Audit.log(user as any, 'auth.password_reset_requested', 'user', Number(user.id));
  },

  /** Email a new account holder a link to choose her own password. Returns false if the email could not be sent. */
  async sendWelcome(userId: number): Promise<boolean> {
    const user = Db.one('SELECT id, email, full_name FROM users WHERE id = ?', [userId]);
    if (!user) return false;
    const token = randomHex(24);
    Db.insert('password_resets', { user_id: user.id, token_hash: await sha256(token), expires_at: fmt(Date.now() + 7 * 86400000) });
    const base = (Config.get('APP_URL', 'http://localhost:8787') ?? '').replace(/\/+$/, '');
    return Mailer.send(user.email, 'Set your password', `Hello ${user.full_name},\nAn account has been made for you. Your sign-in email is ${user.email}.\nChoose your password with this link within 7 days: ${base}/app/#/reset?token=${token}\nIf the link has expired, use "Forgot password" on the sign-in page.`);
  },

  async reset(input: Row): Promise<void> {
    const v = validate(input, { token: 'required|string|max:100', password: 'required|password' });
    const row = Db.one('SELECT id, user_id FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?', [await sha256(v.token), now()]);
    if (!row) throw new ApiError(422, 'This reset link is invalid or has expired.');
    const hash = await hashPassword(v.password);
    Db.tx(() => {
      Db.exec('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', [hash, now(), row.user_id]);
      Db.exec('UPDATE password_resets SET used_at = ? WHERE id = ?', [now(), row.id]);
      Auth.revokeAll(Number(row.user_id));
      Audit.log({ id: row.user_id }, 'auth.password_reset', 'user', Number(row.user_id));
    });
  },

  async changePassword(user: User, input: Row): Promise<void> {
    const v = validate(input, { current_password: 'required|string|max:200', password: 'required|password' });
    const hash = Db.val('SELECT password_hash FROM users WHERE id = ?', [user.id]);
    if (!(await verifyPassword(v.current_password, String(hash ?? '')))) {
      throw new ApiError(422, 'Validation failed', { current_password: ['Current password is incorrect.'] });
    }
    Db.exec('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', [await hashPassword(v.password), now(), user.id]);
    Auth.revokeAll(Number(user.id), Number(user.token_id));
    Audit.log(user, 'auth.password_changed', 'user', Number(user.id));
  },
};
