// Shared controller helpers, mirroring src/Controllers/BaseController.php, plus small PHP equivalents.
import { Db, Row } from '../core/db';
import { ApiError, Req, Res, toInt } from '../core/http';
import { Policy } from '../core/policy';

export type Handler = (r: Req) => Res | Promise<Res>;

export function ok(data: unknown, status = 200, extra: Row = {}): Res {
  return Res.json({ data, ...extra }, status);
}

export function paged(result: unknown): Res {
  return Res.json(result);
}

/** Route parameter as a positive integer (404 otherwise). */
export function id(r: Req, name = 'id'): number {
  const v = r.params[name] ?? '';
  if (!/^\d+$/.test(v)) throw new ApiError(404, 'Not found.');
  return parseInt(v, 10);
}

export function unit(unitId: number): Row {
  const u = Db.one('SELECT o.*, t.name AS type_name, t.level_rank FROM org_units o JOIN org_unit_types t ON t.id = o.type_id WHERE o.id = ?', [unitId]);
  if (!u) throw new ApiError(404, 'Organisational unit not found.');
  return u;
}

/** Paths covered by any of the user's permissions (used for unit pickers). */
export function anyPaths(user: { id: number }, perms: string[] | null = null): string[] {
  const paths = new Set<string>();
  for (const p of perms ?? Policy.permissions(user)) for (const path of Policy.paths(user, p)) paths.add(path);
  return [...paths];
}

export function requireUnitIn(user: { id: number }, perm: string, unitId: number): Row {
  const u = unit(unitId);
  if (!Policy.canInPath(user, perm, u.path)) throw new ApiError(403, 'You do not have permission to do that.');
  return u;
}

/** Validate a list of unit ids and require perm on each. */
export function targetUnits(user: { id: number }, perm: string, ids: unknown): number[] {
  const list = Array.isArray(ids) ? ids : ids && typeof ids === 'object' ? Object.values(ids) : null;
  if (!list || !list.length) throw new ApiError(422, 'Validation failed', { targets: ['Choose at least one audience.'] });
  const out: number[] = [];
  for (const x of [...new Set(list.map((v) => toInt(v)))]) out.push(Number(requireUnitIn(user, perm, x).id));
  return out;
}

/** PHP truthiness: null, '', '0', 0, false and empty arrays are false. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '' || v === '0') return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/** array_intersect_key($a, $b) */
export function intersectKeys(a: Row, b: Row): Row {
  const out: Row = {};
  for (const k of Object.keys(a)) if (k in b) out[k] = a[k];
  return out;
}

/** Pick keys present in obj. */
export function only(obj: Row, keys: string[]): Row {
  const out: Row = {};
  for (const k of keys) if (k in obj) out[k] = obj[k];
  return out;
}

export const mbSubstr = (s: unknown, start: number, len?: number) => {
  const chars = [...String(s ?? '')];
  return chars.slice(start, len === undefined ? undefined : start + len).join('');
};

/** fputcsv(..., escape: "") */
export function csvLine(fields: unknown[]): string {
  return fields.map((f) => {
    const s = f === null || f === undefined ? '' : String(f);
    return /[",\n\r\t ]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',') + '\n';
}

/** fgetcsv over a whole text (RFC 4180 style). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  let any = false;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      any = true;
      i++;
    } else if (c === ',') {
      row.push(field);
      field = '';
      any = true;
      i++;
    } else if (c === '\n' || c === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      any = false;
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += c;
      any = true;
      i++;
    }
  }
  if (any || field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
