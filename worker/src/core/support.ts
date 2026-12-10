// Logging, audit trail, rate limiting, email and push, mirroring src/Core/Support.php.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Config } from './config';
import { Db } from './db';
import { ApiError } from './http';
import { now } from './time';
import { randomHex, base64 } from './crypto';

/** Per-request context: the Durable Object can interleave requests across awaits. */
export interface Ctx {
  ip: string | null;
  agent: string | null;
  grants: Map<number, Map<string, string[]>>;
}
export const requestContext = new AsyncLocalStorage<Ctx>();
export function ctx(): Ctx {
  return requestContext.getStore() ?? { ip: null, agent: null, grants: new Map() };
}

export const Log = {
  write(channel: string, msg: string): void {
    console.log(`[${channel}] ${msg.replace(/[\r\n]+/g, ' ')}`);
  },
};

export const Audit = {
  log(user: { id?: number | null } | null, action: string, entityType: string, entityId: number | null, before: unknown = null, after: unknown = null): void {
    const c = ctx();
    Db.insert('audit_logs', {
      actor_id: user?.id ?? null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      before_json: before === null || before === undefined ? null : JSON.stringify(before),
      after_json: after === null || after === undefined ? null : JSON.stringify(after),
      ip: c.ip,
      user_agent: c.agent ? c.agent.slice(0, 250) : null,
      created_at: now(),
    });
  },
};

/**
 * Fixed-window rate limits. Kept in the database like the PHP version so limits survive the object being
 * unloaded; the global per-minute limit is kept in memory to save writes on every request.
 */
const memory = new Map<string, { start: number; hits: number }>();
export const RateLimiter = {
  hit(bucket: string, max: number, windowSeconds: number): void {
    const t = Math.floor(Date.now() / 1000);
    if (bucket.startsWith('global:')) {
      const row = memory.get(bucket);
      if (!row || row.start + windowSeconds <= t) {
        memory.set(bucket, { start: t, hits: 1 });
        if (memory.size > 5000) {
          for (const [k, v] of memory) if (v.start + 60 <= t) memory.delete(k);
        }
        return;
      }
      if (row.hits >= max) throw new ApiError(429, 'Too many attempts. Please try again later.');
      row.hits++;
      return;
    }
    Db.tx(() => {
      const row = Db.one('SELECT window_start, hits FROM rate_limits WHERE bucket = ?', [bucket]);
      if (!row || Number(row.window_start) + windowSeconds <= t) {
        Db.exec('INSERT INTO rate_limits(bucket, window_start, hits) VALUES (?,?,1) ON CONFLICT(bucket) DO UPDATE SET window_start = excluded.window_start, hits = 1', [bucket, t]);
        return;
      }
      if (Number(row.hits) >= max) throw new ApiError(429, 'Too many attempts. Please try again later.');
      Db.exec('UPDATE rate_limits SET hits = hits + 1 WHERE bucket = ?', [bucket]);
    });
  },

  clear(bucket: string): void {
    Db.exec('DELETE FROM rate_limits WHERE bucket = ?', [bucket]);
  },

  resetMemory(): void {
    memory.clear();
  },
};

/**
 * Outgoing email. MAIL_DRIVER=log (default) writes to the Worker logs; MAIL_DRIVER=smtp delivers through an SMTP
 * server over Cloudflare TCP sockets (STARTTLS or implicit TLS, AUTH LOGIN). Failures are logged, never shown.
 */
export const Mailer = {
  outbox: [] as { to: string; subject: string; body: string }[],

  async send(to: string, subject: string, body: string): Promise<boolean> {
    Mailer.outbox.push({ to, subject, body });
    if (Config.get('MAIL_DRIVER', 'log') !== 'smtp') {
      Log.write('mail', `TO: ${to} | ${subject} | ${body.replace(/\n/g, ' ')}`);
      return true;
    }
    try {
      await smtpSend(to, subject, body);
      Log.write('mail', `SENT via smtp TO: ${to} | ${subject}`);
      return true;
    } catch (e) {
      Log.write('mail', `FAILED TO: ${to} | ${subject} | ${(e as Error).message}`);
      Log.write('error', `Mail delivery failed: ${(e as Error).message}`);
      return false;
    }
  },
};

const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/;
export function validEmail(s: unknown): boolean {
  return typeof s === 'string' && s.length <= 254 && EMAIL_RE.test(s) && !s.includes('..');
}

function encodeHeader(s: string): string {
  return /[^\x20-\x7E]/.test(s) ? `=?UTF-8?B?${base64(s)}?=` : s;
}

export function smtpMessage(from: string, fromName: string, to: string, subject: string, body: string): string {
  const domain = from.includes('@') ? from.slice(from.lastIndexOf('@') + 1) : 'localhost';
  const headers = [
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `From: ${encodeHeader(fromName.replace(/["\r\n]/g, ''))} <${from}>`,
    `To: <${to}>`,
    `Subject: ${encodeHeader(subject.replace(/[\r\n]/g, ' '))}`,
    `Message-ID: <${randomHex(12)}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  const b = base64(body.replace(/\r\n?/g, '\n'));
  const lines = b.match(/.{1,76}/g) ?? [];
  // base64 lines never start with ".", so no dot-stuffing is needed
  return headers.join('\r\n') + '\r\n\r\n' + lines.join('\r\n');
}

async function smtpSend(to: string, subject: string, body: string): Promise<void> {
  const { connect } = await import('cloudflare:sockets');
  const from = Config.get('MAIL_FROM', 'no-reply@localhost')!;
  for (const a of [from, to]) if (!validEmail(a)) throw new Error(`Invalid address: ${a}`);
  const host = Config.get('MAIL_HOST', 'localhost')!;
  const port = parseInt(Config.get('MAIL_PORT', '587')!, 10);
  const encryption = (Config.get('MAIL_ENCRYPTION', 'tls') ?? 'tls').toLowerCase();
  const timeout = parseInt(Config.get('MAIL_TIMEOUT', '15')!, 10) * 1000;
  let socket = connect({ hostname: host, port }, { secureTransport: encryption === 'ssl' ? 'on' : encryption === 'tls' ? 'starttls' : 'off', allowHalfOpen: false });
  const te = new TextEncoder();
  const td = new TextDecoder();
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  let buf = '';
  const deadline = <T>(p: Promise<T>) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('SMTP timeout')), timeout))]);
  const expect = async (codes: number[]): Promise<string> => {
    for (;;) {
      const lines = buf.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        const l = lines[i];
        if (l.length < 4 || l[3] === ' ') {
          const all = lines.slice(0, i + 1).join('\r\n');
          buf = lines.slice(i + 1).join('\r\n');
          const got = parseInt(all.slice(0, 3), 10);
          if (!codes.includes(got)) throw new Error(`SMTP error: ${all.trim()}`);
          return all;
        }
      }
      const { value, done } = await deadline(reader.read());
      if (done) throw new Error('SMTP error: connection closed');
      buf += td.decode(value, { stream: true });
    }
  };
  const cmd = async (line: string, codes: number[]) => {
    await writer.write(te.encode(line + '\r\n'));
    return expect(codes);
  };
  try {
    await expect([220]);
    let ehlo = await cmd('EHLO localhost', [250]);
    if (encryption === 'tls') {
      if (!ehlo.includes('STARTTLS')) throw new Error('Server does not offer STARTTLS.');
      await cmd('STARTTLS', [220]);
      reader.releaseLock();
      writer.releaseLock();
      socket = socket.startTls();
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
      ehlo = await cmd('EHLO localhost', [250]);
    }
    const user = Config.get('MAIL_USERNAME');
    if (user) {
      await cmd('AUTH LOGIN', [334]);
      await cmd(base64(user), [334]);
      await cmd(base64(Config.get('MAIL_PASSWORD', '') ?? ''), [235]);
    }
    await cmd(`MAIL FROM:<${from}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd('DATA', [354]);
    await writer.write(te.encode(smtpMessage(from, Config.get('MAIL_FROM_NAME', 'WFMUCW')!, to, subject, body) + '\r\n.\r\n'));
    await expect([250]);
    await cmd('QUIT', [221]);
  } finally {
    try {
      await socket.close();
    } catch {
      /* already closed */
    }
  }
}

/** Push provider. Only the logging driver is implemented; nothing is sent to real devices. */
export const Push = {
  send(userIds: number[], title: string, _body: string, _data: Record<string, unknown> = {}): number {
    if (!userIds.length) return 0;
    const tokens = Db.all(`SELECT token FROM device_tokens WHERE user_id IN (${userIds.map(() => '?').join(',')})`, userIds);
    const driver = Config.get('PUSH_DRIVER', 'log');
    if (driver !== 'log') Log.write('push', `Driver '${driver}' is not implemented; falling back to log driver.`);
    Log.write('push', `PUSH users=${userIds.length} devices=${tokens.length} title=${title}`);
    return tokens.length;
  },
};
