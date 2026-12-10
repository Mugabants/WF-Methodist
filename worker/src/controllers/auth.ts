// Sign-in, profile and sessions, plus the scheduled job: src/Controllers/AuthController.php and CronController.php.
import { Config } from '../core/config';
import { Db } from '../core/db';
import { ApiError, Req, Res } from '../core/http';
import { Audit, RateLimiter } from '../core/support';
import { iso, now } from '../core/time';
import { safeEqual } from '../core/crypto';
import { validate } from '../core/validator';
import { Auth } from '../services/auth';
import { Files } from '../services/files';
import { Members } from '../services/members';
import { Announcements } from '../services/announcements';
import { id, ok, only } from './base';
import { sendReminders } from './events';

export function health(_r: Req): Res {
  Db.val('SELECT 1');
  return ok({ status: 'ok', time: iso() });
}

export async function register(r: Req): Promise<Res> {
  return ok(await Auth.register(r.body, r.ip), 201);
}

export async function login(r: Req): Promise<Res> {
  return ok(await Auth.login(r.body, r.ip));
}

export function logout(r: Req): Res {
  Auth.logout(r.u);
  return ok({ message: 'Signed out.' });
}

export async function forgot(r: Req): Promise<Res> {
  await Auth.forgot(String(r.input('email', '') ?? ''), r.ip);
  return ok({ message: 'If an account exists for that email, a reset link has been sent.' });
}

export async function reset(r: Req): Promise<Res> {
  await Auth.reset(r.body);
  return ok({ message: 'Password updated. You can now sign in.' });
}

export function me(r: Req): Res {
  return ok(Auth.profile(Number(r.u.id)));
}

export function updateMe(r: Req): Res {
  const v = validate(r.body, {
    first_name: 'sometimes|string|max:80', last_name: 'sometimes|string|max:80', phone: 'sometimes|nullable|string|max:40',
    address: 'sometimes|nullable|string|max:300', dob: 'sometimes|nullable|date',
  });
  const uid = Number(r.u.id);
  const member = Db.one('SELECT * FROM members WHERE user_id = ?', [uid]);
  if (member) {
    Db.tx(() => {
      const mUp = only(v, ['first_name', 'last_name', 'phone', 'address', 'dob']);
      Db.update('members', Number(member.id), mUp);
      const first = v.first_name ?? member.first_name;
      const last = v.last_name ?? member.last_name;
      Db.update('users', uid, { full_name: `${first} ${last}`, phone: v.phone ?? member.phone });
      Members.audit(r.u, 'member.profile_updated', Number(member.id), null, mUp);
    });
  }
  return ok(Auth.profile(uid));
}

export async function changePassword(r: Req): Promise<Res> {
  await Auth.changePassword(r.u, r.body);
  return ok({ message: 'Password changed. Other devices have been signed out.' });
}

export function sessions(r: Req): Res {
  const rows = Db.all(
    `SELECT id, client, device_name, ip, created_at, last_used_at, expires_at FROM api_tokens
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY id DESC`,
    [r.u.id, now()],
  );
  return ok(rows.map((row) => ({ ...row, current: Number(row.id) === Number(r.u.token_id) })));
}

export function revokeSession(r: Req): Res {
  const n = Db.exec('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', [now(), id(r), r.u.id]);
  if (!n) throw new ApiError(404, 'Session not found.');
  return ok({ message: 'Session ended.' });
}

export function deviceToken(r: Req): Res {
  const v = validate(r.body, { token: 'required|string|max:500', platform: 'sometimes|in:web,android,ios' });
  Db.exec(
    `INSERT INTO device_tokens(user_id, token, platform, created_at, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at`,
    [r.u.id, v.token, v.platform ?? 'web', now(), now()],
  );
  return ok({ message: 'Device registered.' }, 201);
}

export async function myPhoto(r: Req): Promise<Res> {
  const m = Db.one('SELECT id FROM members WHERE user_id = ?', [r.u.id]);
  if (!m) throw new ApiError(404, 'No member profile.');
  const aid = await Files.storePhoto(Files.pick(r.files, 'photo'), 'member_photo', Number(m.id), Number(r.u.id));
  Db.tx(() => {
    Db.update('members', Number(m.id), { photo_attachment_id: aid });
    Audit.log(r.u, 'member.photo_changed', 'member', Number(m.id));
  });
  return ok(Auth.profile(Number(r.u.id)));
}

export function publicUnits(_r: Req): Res {
  return ok(Db.all(
    `SELECT o.id, o.name, o.code, t.name AS type_name, p.name AS parent_name
       FROM org_units o JOIN org_unit_types t ON t.id = o.type_id LEFT JOIN org_units p ON p.id = o.parent_id
      WHERE o.status = 'active' AND o.parent_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM org_units c WHERE c.parent_id = o.id AND c.status = 'active')
      ORDER BY p.name, o.name`,
  ));
}

/** Scheduled jobs. The Worker's Cron Trigger calls this with "Authorization: Bearer <CRON_SECRET>". */
export function cron(r: Req): Res {
  const secret = Config.get('CRON_SECRET', '') ?? '';
  const given = r.headers['authorization'] ?? '';
  if (secret === '' || !safeEqual(`Bearer ${secret}`, given)) throw new ApiError(404, 'Not found.');
  return ok(runScheduled());
}

export function runScheduled(): { published: number; reminders: number; expired_tokens_removed: number } {
  const published = Announcements.publishDue();
  const reminders = sendReminders();
  const tokens = Db.exec('DELETE FROM api_tokens WHERE expires_at < ?', [now()]);
  Db.exec('DELETE FROM rate_limits WHERE window_start < ?', [Math.floor(Date.now() / 1000) - 86400]);
  RateLimiter.resetMemory();
  return { published, reminders, expired_tokens_removed: tokens };
}
