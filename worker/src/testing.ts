// Test-only endpoints, reachable only when APP_ENV=testing (see index.ts). tests/run.php drives the Worker
// over HTTP and uses these to reset the database, run SQL, override settings and read the mail outbox.
import { Config } from './core/config';
import { Db } from './core/db';
import { Policy } from './core/policy';
import { Mailer, RateLimiter, smtpMessage } from './core/support';
import { Setup } from './services/setup';
import { Announcements } from './services/announcements';
import { sendReminders } from './controllers/events';
import { Files } from './services/files';

const b64 = (u: Uint8Array) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(''));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function testHook(request: Request, storage: DurableObjectStorage): Promise<Response> {
  const name = new URL(request.url).pathname.slice('/api/v1/__test/'.length);
  const body: any = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
  try {
    switch (name) {
      case 'reset': {
        await storage.deleteAll();
        Db.resetColumns();
        Mailer.outbox.length = 0;
        RateLimiter.resetMemory();
        Config.clearOverrides();
        Setup.migrate();
        Setup.seedSystem();
        const seed = body.dev === false ? null : await Setup.seedDev(body.password ?? 'DevPass2026');
        return Response.json({ ok: true, units: seed?.units ?? {} });
      }
      case 'sql': {
        const mode: string = body.mode ?? 'all';
        const params: any[] = body.params ?? [];
        const result = mode === 'one' ? Db.one(body.sql, params)
          : mode === 'val' ? Db.val(body.sql, params)
          : mode === 'exec' ? Db.exec(body.sql, params)
          : mode === 'insert' ? Db.insert(body.table, body.data)
          : Db.all(body.sql, params);
        return Response.json({ result: result ?? null });
      }
      case 'env':
        for (const [k, v] of Object.entries(body)) Config.override(k, v === null ? null : String(v));
        return Response.json({ ok: true });
      case 'outbox': {
        const mails = [...Mailer.outbox];
        if (body.clear) Mailer.outbox.length = 0;
        return Response.json({ result: mails });
      }
      case 'ratelimit-reset':
        RateLimiter.resetMemory();
        Db.exec('DELETE FROM rate_limits');
        return Response.json({ ok: true });
      case 'call': {
        const fn: string = body.fn;
        let result: unknown;
        if (fn === 'sendReminders') result = sendReminders();
        else if (fn === 'publishDue') result = Announcements.publishDue();
        else if (fn === 'can') result = Policy.can(body.user, body.perm);
        else if (fn === 'strip') {
          const out = Files.stripImageMetadata(unb64(body.data), body.type);
          result = out ? b64(out) : null;
        } else if (fn === 'smtpMessage') result = smtpMessage(body.from, body.fromName, body.to, body.subject, body.body);
        else if (fn === 'mail') result = await Mailer.send(body.to, body.subject, body.body);
        else return Response.json({ error: `Unknown fn ${fn}` }, { status: 400 });
        return Response.json({ result });
      }
      default:
        return new Response('Not found', { status: 404 });
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message, stack: (e as Error).stack }, { status: 500 });
  }
}
