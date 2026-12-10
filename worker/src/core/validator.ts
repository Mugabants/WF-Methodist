// Input validation, mirroring src/Core/Validator.php (same rules, messages and normalisation).
import { ApiError } from './http';
import { fmt, isDate, parseTime } from './time';
import { validEmail } from './support';

const mbLen = (s: string) => [...s].length;

/** PHP is_numeric */
export function isNumeric(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'string') return false;
  return /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(v);
}

/** PHP filter_var(FILTER_VALIDATE_INT) -> number or null */
export function filterInt(v: unknown): number | null {
  if (typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isInteger(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!/^[+-]?(0|[1-9]\d*)$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/** PHP filter_var(FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) */
export function filterBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : null;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(s)) return true;
  if (['0', 'false', 'off', 'no', ''].includes(s)) return false;
  return null;
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)
    || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);
}

function phpRegex(r: string): RegExp {
  const d = r[0];
  const end = r.lastIndexOf(d);
  return new RegExp(r.slice(1, end), r.slice(end + 1).replace(/[^imsu]/g, ''));
}

export function validate(data: Record<string, any>, rules: Record<string, string>): Record<string, any> {
  const out: Record<string, any> = {};
  const errors: Record<string, string[]> = {};
  const err = (f: string, m: string) => (errors[f] ??= []).push(m);
  for (const [field, ruleStr] of Object.entries(rules)) {
    const rs = ruleStr.split('|');
    const has = data != null && Object.prototype.hasOwnProperty.call(data, field) && data[field] !== undefined;
    let val: any = has ? data[field] : null;
    if (typeof val === 'string') val = val.trim();
    if (!has && rs.includes('sometimes')) continue;
    if (isEmpty(val)) {
      if (rs.includes('required')) err(field, 'This field is required.');
      else if (has && rs.includes('nullable')) out[field] = null;
      continue;
    }
    const isNumericRule = rs.includes('int') || rs.includes('numeric');
    for (const rule of rs) {
      const i = rule.indexOf(':');
      const name = i < 0 ? rule : rule.slice(0, i);
      const arg = i < 0 ? '' : rule.slice(i + 1);
      switch (name) {
        case 'string':
          if (typeof val !== 'string') err(field, 'Must be text.');
          else if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(val)) err(field, 'Contains invalid characters.');
          break;
        case 'email':
          if (typeof val !== 'string' || !validEmail(val) || val.length > 190) err(field, 'Must be a valid email address.');
          else val = val.toLowerCase();
          break;
        case 'int': {
          const n = filterInt(val);
          if (n === null) err(field, 'Must be a whole number.');
          else val = n;
          break;
        }
        case 'numeric':
          if (!isNumeric(val)) err(field, 'Must be a number.');
          break;
        case 'bool': {
          const b = filterBool(val);
          if (b === null) err(field, 'Must be true or false.');
          else val = b;
          break;
        }
        case 'date':
          if (!isDate(val)) err(field, 'Must be a date (YYYY-MM-DD).');
          break;
        case 'datetime': {
          const ts = parseTime(val);
          if (ts === null) err(field, 'Must be a valid date and time.');
          else val = fmt(ts);
          break;
        }
        case 'password':
          if (typeof val !== 'string' || val.length < 8 || !/[A-Za-z]/.test(val) || !/\d/.test(val) || val.length > 200) {
            err(field, 'Password must be at least 8 characters and contain letters and numbers.');
          }
          break;
        case 'in': {
          const sv = typeof val === 'boolean' ? (val ? '1' : '') : typeof val === 'object' ? 'Array' : String(val);
          if (!arg.split(',').includes(sv)) err(field, `Must be one of: ${arg.split(',').join(', ')}.`);
          break;
        }
        case 'min':
          if (isNumericRule ? parseFloat(String(val)) < parseFloat(arg) : typeof val === 'string' && mbLen(val) < parseInt(arg, 10)) {
            err(field, `Must be at least ${arg}${isNumericRule ? '.' : ' characters.'}`);
          }
          break;
        case 'max':
          if (isNumericRule ? parseFloat(String(val)) > parseFloat(arg) : typeof val === 'string' && mbLen(val) > parseInt(arg, 10)) {
            err(field, `Must be at most ${arg}${isNumericRule ? '.' : ' characters.'}`);
          }
          break;
        case 'regex':
          if (typeof val !== 'string' || !phpRegex(arg).test(val)) err(field, 'Format is invalid.');
          break;
        case 'array':
          if (typeof val !== 'object' || val === null) err(field, 'Must be a list.');
          break;
      }
    }
    out[field] = val;
  }
  if (Object.keys(errors).length) throw new ApiError(422, 'Validation failed', errors);
  return out;
}

/** "125.50" -> 12550. Rejects negatives, more than 2 decimals and zero. */
export function money(v: unknown, field = 'amount'): number {
  const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) {
    throw new ApiError(422, 'Validation failed', { [field]: ['Must be a positive amount with at most 2 decimals.'] });
  }
  const [whole, frac = ''] = s.split('.');
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (minor <= 0) throw new ApiError(422, 'Validation failed', { [field]: ['Amount must be greater than zero.'] });
  return minor;
}

export function formatMoney(minor: number): string {
  return (Number(minor) / 100).toFixed(2);
}

export const Validator = { validate, money, formatMoney };
