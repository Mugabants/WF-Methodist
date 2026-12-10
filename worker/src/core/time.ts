// Dates are stored as 'YYYY-MM-DD HH:MM:SS' in the organisation's time zone (APP_TIMEZONE), as the PHP version does.
import { Config } from './config';

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function parts(ms: number, tz = Config.tz()): Record<string, number> {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  const out: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) {
    if (p.type === 'weekday') {
      out.weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.value);
    } else if (p.type !== 'literal') {
      out[p.type] = Number(p.value);
    }
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Offset of the configured zone from UTC at instant ms, in milliseconds. */
export function tzOffset(ms: number): number {
  const p = parts(ms);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** 'Y-m-d H:i:s' (default) or 'Y-m-d' for instant ms. */
export function fmt(ms: number, dateOnly = false): string {
  const p = parts(ms);
  const d = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  return dateOnly ? d : `${d} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

export function now(): string {
  return fmt(Date.now());
}

export function today(): string {
  return fmt(Date.now(), true);
}

export function year(ms = Date.now()): string {
  return String(parts(ms).year);
}

/** ISO 8601 with offset (PHP date('c')). */
export function iso(ms = Date.now()): string {
  const off = tzOffset(ms) / 60000;
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  return fmt(ms).replace(' ', 'T') + `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** Local wall-clock components -> instant (ms). */
export function localToMs(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let ms = guess - tzOffset(guess);
  ms = guess - tzOffset(ms); // second pass for DST edges
  return ms;
}

/**
 * Parse a date/time like PHP's strtotime for the formats clients send: 'YYYY-MM-DD', 'YYYY-MM-DD HH:MM[:SS]',
 * 'YYYY-MM-DDTHH:MM[:SS][.fff]', optionally with 'Z' or '+HH:MM'. Returns ms, or null.
 */
export function parseTime(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if (!m) {
    if (s.toLowerCase() === 'now') return Date.now();
    return null;
  }
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  if (m[7]) {
    const z = m[7].toUpperCase();
    let off = 0;
    if (z !== 'Z') {
      const sign = z[0] === '-' ? -1 : 1;
      const digits = z.slice(1).replace(':', '');
      off = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60000;
    }
    return Date.UTC(y, mo - 1, d, h, mi, se) - off;
  }
  return localToMs(y, mo, d, h, mi, se);
}

/** Valid calendar date 'YYYY-MM-DD'? */
export function isDate(v: unknown): boolean {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Local date 'YYYY-MM-DD' shifted by whole days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** PHP date() for a stored local 'Y-m-d H:i:s' string. Supports D j d M m n Y y H i s t. */
export function phpDate(format: string, local: string): string {
  const m = String(local).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return '';
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] ?? '0', m[5] ?? '0', m[6] ?? '0'].map(Number);
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const map: Record<string, string> = {
    D: DAYS[dow], j: String(d), d: pad(d), M: MONTHS[mo - 1], m: pad(mo), n: String(mo), Y: String(y), y: String(y).slice(-2),
    H: pad(h), i: pad(mi), s: pad(s), t: String(last),
  };
  return [...format].map((c) => map[c] ?? c).join('');
}

/** Local date 'YYYY-MM-DD' plus whole months, overflowing like PHP strtotime('+N months'). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Stored local time string -> ms (null if empty or invalid). */
export function toMs(s: unknown): number | null {
  return parseTime(s);
}
