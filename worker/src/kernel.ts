// Request handling for /api/v1, mirroring src/Core/Kernel.php (router, auth, permissions, errors, headers).
import { Config } from './core/config';
import { DbError } from './core/db';
import { ApiError, Req, Res } from './core/http';
import { Policy } from './core/policy';
import { Log, RateLimiter } from './core/support';
import { Auth } from './services/auth';
import { Announcements } from './services/announcements';
import { routes } from './routes';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
};

async function dispatch(r: Req): Promise<Res> {
  const allowed: string[] = [];
  for (const route of routes) {
    const m = route.re.exec(r.path);
    if (!m) continue;
    if (route.method !== r.method) {
      allowed.push(route.method);
      continue;
    }
    r.params = {};
    for (const [k, v] of Object.entries(m.groups ?? {})) {
      try {
        r.params[k] = decodeURIComponent(v);
      } catch {
        r.params[k] = v;
      }
    }
    const o = route.opts;
    if (o.limit) RateLimiter.hit(`${o.limit[0]}:${r.ip}`, o.limit[1], o.limit[2]);
    if (!o.public) {
      const token = r.bearer();
      const user = token ? await Auth.authenticate(token) : null;
      if (!user) throw new ApiError(401, 'Authentication required.');
      r.user = user;
      if (o.perm) Policy.require(user, o.perm);
      if (user.must_change_password && !r.path.startsWith('/me')) {
        throw new ApiError(403, 'You must change your password before continuing.');
      }
    }
    return await route.handler(r);
  }
  if (allowed.length) throw new ApiError(405, 'Method not allowed.');
  throw new ApiError(404, 'Not found.');
}

function errorJson(message: string, status: number, errors: Record<string, unknown> = {}): Res {
  return Res.json({ error: { message, errors } }, status);
}

export async function handle(r: Req): Promise<Res> {
  let res: Res;
  try {
    const prefix = '/api/v1';
    if (!r.path.startsWith(prefix + '/') && r.path !== prefix) throw new ApiError(404, 'Not found.');
    r.path = r.path.slice(prefix.length).replace(/\/+$/, '') || '/';
    RateLimiter.hit(`global:${r.ip}`, parseInt(Config.get('RATE_LIMIT_PER_MIN', '600')!, 10), 60);
    Announcements.publishDue();
    res = await dispatch(r);
  } catch (e) {
    if (e instanceof ApiError) {
      res = errorJson(e.message, e.status, e.errors);
    } else if (e instanceof DbError) {
      Log.write('error', `DB: ${e.message}`);
      const integrity = /constraint|immutable|cannot be|append-only/i.test(e.message);
      res = errorJson(integrity ? 'The request conflicts with existing data or data rules.' : 'Server error.', integrity ? 409 : 500);
    } else {
      Log.write('error', `${(e as Error)?.name}: ${(e as Error)?.message} ${(e as Error)?.stack ?? ''}`);
      res = errorJson('Server error.', 500);
    }
  }
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!(k in res.headers)) res.headers[k] = v;
  return res;
}
