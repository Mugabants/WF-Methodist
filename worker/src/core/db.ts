// Synchronous SQLite access inside the Durable Object, mirroring src/Core/Db.php.
import { now } from './time';

export type Row = Record<string, any>;
export type Param = string | number | boolean | null | undefined | ArrayBuffer | Uint8Array;

/** A database error (constraint, trigger, syntax). The kernel turns these into 409/500. */
export class DbError extends Error {}

let sql: SqlStorage;
let storage: DurableObjectStorage;
let depth = 0;
const columns = new Map<string, Set<string>>();

function bind(params: Param[]): any[] {
  return params.map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
    return v;
  });
}

export const Db = {
  init(s: DurableObjectStorage): void {
    storage = s;
    sql = s.sql;
  },

  now,

  /** Run a statement and return its cursor (fully read for writes). */
  cursor(query: string, params: Param[] = []): SqlStorageCursor<Row> {
    try {
      return sql.exec<Row>(query, ...bind(params));
    } catch (e) {
      throw new DbError((e as Error).message);
    }
  },

  all(query: string, params: Param[] = []): Row[] {
    try {
      return Db.cursor(query, params).toArray();
    } catch (e) {
      throw e instanceof DbError ? e : new DbError((e as Error).message);
    }
  },

  one(query: string, params: Param[] = []): Row | null {
    const rows = Db.all(query, params);
    return rows.length ? rows[0] : null;
  },

  val(query: string, params: Param[] = []): any {
    try {
      const c = Db.cursor(query, params);
      const raw = c.raw().next();
      if (raw.done) return null;
      const v = (raw.value as any[])[0];
      // drain the cursor so the statement finishes
      for (const _ of c.raw()) { /* */ }
      return v ?? null;
    } catch (e) {
      throw e instanceof DbError ? e : new DbError((e as Error).message);
    }
  },

  /** Execute a write; returns the number of rows changed (like PDO rowCount). */
  exec(query: string, params: Param[] = []): number {
    try {
      Db.cursor(query, params).toArray();
      return Number(sql.exec('SELECT changes() AS n').one().n);
    } catch (e) {
      throw e instanceof DbError ? e : new DbError((e as Error).message);
    }
  },

  /** Run a script of several statements (migrations). */
  script(text: string): void {
    try {
      sql.exec(text);
    } catch (e) {
      throw new DbError((e as Error).message);
    }
  },

  hasColumn(table: string, col: string): boolean {
    let set = columns.get(table);
    if (!set) {
      set = new Set(Db.all(`PRAGMA table_info(${table})`).map((r) => String(r.name)));
      columns.set(table, set);
    }
    return set.has(col);
  },

  resetColumns(): void {
    columns.clear();
  },

  insert(table: string, data: Row): number {
    const t = now();
    data = { ...data };
    for (const c of ['created_at', 'updated_at']) {
      if (!(c in data) && Db.hasColumn(table, c)) data[c] = t;
    }
    const cols = Object.keys(data);
    const q = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
    if (Db.hasColumn(table, 'id')) {
      return Number(Db.val(q + ' RETURNING id', Object.values(data)));
    }
    Db.exec(q, Object.values(data));
    return 0;
  },

  update(table: string, id: number, data: Row): void {
    data = { ...data };
    if (!Object.keys(data).length) return;
    if (!('updated_at' in data) && Db.hasColumn(table, 'updated_at')) data.updated_at = now();
    const set = Object.keys(data).map((c) => `${c} = ?`).join(',');
    Db.exec(`UPDATE ${table} SET ${set} WHERE id = ?`, [...Object.values(data), id]);
  },

  /** Run fn in a transaction (rolled back if it throws). Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (depth > 0) {
      return fn();
    }
    depth++;
    try {
      return storage.transactionSync(() => {
        const r = fn();
        if (r instanceof Promise) throw new Error('Db.tx callback must be synchronous');
        return r;
      });
    } finally {
      depth--;
    }
  },

  paginate(query: string, params: Param[], page: number, perPage: number): { data: Row[]; meta: Row } {
    perPage = Math.max(1, Math.min(200, perPage || 25));
    page = Math.max(1, page || 1);
    const total = Number(Db.val(`SELECT COUNT(*) FROM (${query}) AS page_src`, params));
    const rows = Db.all(`${query} LIMIT ? OFFSET ?`, [...params, perPage, (page - 1) * perPage]);
    return { data: rows, meta: { page, per_page: perPage, total, last_page: Math.max(1, Math.ceil(total / perPage)) } };
  },

  likeEscape(s: string): string {
    return s.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
  },

  concatAgg(expr: string, sep = ', '): string {
    return `GROUP_CONCAT(${expr}, '${sep.replace(/'/g, "''")}')`;
  },
};
