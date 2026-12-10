// Hashing and random tokens with Web Crypto (no dependencies).
import { Config } from './config';

const enc = new TextEncoder();

export function hex(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

/** bin2hex(random_bytes(n)) */
export function randomHex(n: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(n)));
}

export function randomInt(min: number, max: number): number {
  const range = max - min + 1;
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / range) * range;
  do {
    crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return min + (buf[0] % range);
}

export async function sha256(data: string | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s);
}

function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/**
 * Password hashes: "pbkdf2_sha256$<iterations>$<salt>$<hash>". The iteration count is stored with each hash, so
 * PASSWORD_ITERATIONS can be raised later; older hashes are upgraded on the next sign-in.
 */
export function iterations(): number {
  const n = parseInt(Config.get('PASSWORD_ITERATIONS', '') || '', 10);
  return n >= 1000 && n <= 100000 ? n : 100000;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const it = iterations();
  return `pbkdf2_sha256$${it}$${b64(salt)}$${b64(await pbkdf2(password, salt, it))}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const p = (stored ?? '').split('$');
  if (p.length !== 4 || p[0] !== 'pbkdf2_sha256') {
    // Unknown format: still spend the time so timing does not reveal it.
    await pbkdf2(password, new Uint8Array(16), iterations());
    return false;
  }
  const it = parseInt(p[1], 10);
  if (!(it >= 1000 && it <= 100000)) return false;
  const got = await pbkdf2(password, unb64(p[2]), it);
  return safeEqual(b64(got), p[3]);
}

export function needsRehash(stored: string): boolean {
  const p = stored.split('$');
  return p[0] !== 'pbkdf2_sha256' || parseInt(p[1], 10) !== iterations();
}

export function base64(bytes: Uint8Array | string): string {
  return b64(typeof bytes === 'string' ? enc.encode(bytes) : bytes);
}
