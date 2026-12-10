// Cloudflare entry point. Static pages are served from ../public by Workers Static Assets; /api/* reaches this
// Worker, which forwards to a single Durable Object ("main") that owns the SQLite database. One object means one
// writer, so the PHP version's transactions port directly (transactionSync) and requests never see partial writes.
import { DurableObject } from 'cloudflare:workers';
import { Config, Env } from './core/config';
import { Db } from './core/db';
import { Req } from './core/http';
import { safeEqual } from './core/crypto';
import { Mailer, RateLimiter, requestContext } from './core/support';
import { Files } from './services/files';
import { Setup } from './services/setup';
import { handle } from './kernel';
import { runScheduled } from './controllers/auth';
import { testHook } from './testing';

const IP_HEADER = 'x-wf-client-ip';

export class AppStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    Config.init(env as unknown as Record<string, unknown>);
    Db.init(ctx.storage);
    Files.init(env.FILES);
    ctx.blockConcurrencyWhile(async () => {
      Setup.migrate();
      Setup.seedSystem();
    });
  }

  async fetch(request: Request): Promise<Response> {
    const ip = request.headers.get(IP_HEADER) || '0.0.0.0';
    return requestContext.run({ ip, agent: request.headers.get('user-agent'), grants: new Map() }, async () => {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/api/v1/__test/')) {
        if (!Config.isTesting()) return new Response('Not found', { status: 404 });
        return testHook(request, this.ctx.storage);
      }
      if (url.pathname === '/api/v1/setup/first-admin') return this.firstAdminRoute(request);
      let r: Req;
      try {
        r = await Req.from(request, ip);
      } catch (e) {
        const message = (e as { status?: number }).status === 400 ? (e as Error).message : 'Bad request';
        return Response.json({ error: { message, errors: {} } }, { status: 400 });
      }
      return (await handle(r)).toResponse();
    });
  }

  /** Daily job (Cron Trigger). */
  async runCron(): Promise<unknown> {
    return requestContext.run({ ip: null, agent: 'cron', grants: new Map() }, async () => runScheduled());
  }

  /**
   * One-time creation of the first Super Administrator: POST /api/v1/setup/first-admin with
   * "Authorization: Bearer <SETUP_TOKEN>" and {email, name, password}. Disabled unless the SETUP_TOKEN secret is set,
   * and refuses once any Super Administrator exists. Delete the secret afterwards (`npx wrangler secret delete SETUP_TOKEN`).
   */
  private async firstAdminRoute(request: Request): Promise<Response> {
    const token = Config.get('SETUP_TOKEN', '') ?? '';
    const given = request.headers.get('authorization') ?? '';
    if (request.method !== 'POST' || token.length < 16 || !safeEqual(`Bearer ${token}`, given)) {
      return Response.json({ error: { message: 'Not found.', errors: {} } }, { status: 404 });
    }
    const body: any = await request.json().catch(() => ({}));
    const res = await this.createFirstAdmin(String(body.email ?? ''), String(body.name ?? ''), String(body.password ?? ''));
    return res.id ? Response.json({ data: { id: res.id, message: 'Super Administrator created. Now delete the SETUP_TOKEN secret.' } }, { status: 201 })
      : Response.json({ error: { message: res.error, errors: {} } }, { status: 409 });
  }

  /** Refuses when a Super Administrator already exists. */
  async createFirstAdmin(email: string, name: string, password: string): Promise<{ id?: number; error?: string }> {
    return requestContext.run({ ip: null, agent: 'setup', grants: new Map() }, async () => {
      if (Db.val("SELECT 1 FROM role_assignments ra JOIN roles r ON r.id = ra.role_id WHERE r.slug = 'super_admin'")) {
        return { error: 'A Super Administrator already exists. Use the admin app to add more.' };
      }
      try {
        return { id: await Setup.createAdmin(email, name, password) };
      } catch (e) {
        return { error: (e as Error).message + ' ' + JSON.stringify((e as { errors?: unknown }).errors ?? {}) };
      }
    });
  }

  resetForTests(): void {
    Mailer.outbox.length = 0;
    RateLimiter.resetMemory();
    Config.clearOverrides();
  }
}

function store(env: Env) {
  return env.APP.get(env.APP.idFromName('main')) as unknown as DurableObjectStub<AppStore>;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const headers = new Headers(request.headers);
      // CF-Connecting-IP is set by Cloudflare's edge and cannot be forged by the client.
      // Tests (APP_ENV=testing only) may pick the client address to exercise per-IP rate limits.
      const testIp = env.APP_ENV === 'testing' ? request.headers.get('x-test-ip') : null;
      headers.set(IP_HEADER, testIp || request.headers.get('cf-connecting-ip') || '127.0.0.1');
      return store(env).fetch(new Request(request, { headers }));
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(store(env).runCron());
  },
} satisfies ExportedHandler<Env>;
