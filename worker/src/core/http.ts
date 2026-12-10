// Request/response types and the API error, mirroring src/Core/Http.php.
import { Config } from './config';

export class ApiError extends Error {
  constructor(public status: number, message: string, public errors: Record<string, string[]> = {}) {
    super(message);
  }
}

export interface UploadFile {
  name: string;
  bytes: Uint8Array;
  size: number;
  /** Set when the browser sent several files under one field name. */
  multiple?: boolean;
}

export type User = Record<string, any> & { id: number; token_id: number; must_change_password: number };

export class Req {
  query: Record<string, any> = {};
  body: Record<string, any> = {};
  files: Record<string, UploadFile> = {};
  headers: Record<string, string> = {};
  params: Record<string, string> = {};
  method = 'GET';
  path = '/';
  ip = '127.0.0.1';
  user: User | null = null;

  get u(): User {
    return this.user as User;
  }

  bearer(): string | null {
    const m = (this.headers['authorization'] ?? '').match(/^Bearer\s+([A-Za-z0-9]{20,128})$/);
    return m ? m[1] : null;
  }

  input(key: string, def: any = null): any {
    return this.body[key] ?? def;
  }

  q(key: string, def: any = null): any {
    const v = this.query[key] ?? def;
    return typeof v === 'string' ? v.trim() : v;
  }

  page(): [number, number] {
    return [toInt(this.query.page ?? 1), toInt(this.query.per_page ?? 25)];
  }

  static async from(request: Request, ip: string): Promise<Req> {
    const r = new Req();
    const url = new URL(request.url);
    r.method = request.method.toUpperCase();
    r.path = url.pathname; // raw: route parameters are decoded one by one, so %2F can't add path segments
    r.query = phpParse([...url.searchParams.entries()]);
    request.headers.forEach((v, k) => (r.headers[k.toLowerCase()] = v));
    r.ip = ip;
    const ct = r.headers['content-type'] ?? '';
    if (r.method === 'GET' || r.method === 'HEAD') return r;
    if (ct.includes('application/json')) {
      const raw = await request.text();
      if (raw !== '') {
        let data: unknown;
        try {
          data = JSON.parse(raw);
        } catch {
          throw new ApiError(400, 'Malformed JSON body');
        }
        if (typeof data !== 'object' || data === null) throw new ApiError(400, 'Malformed JSON body');
        r.body = data as Record<string, any>;
      }
    } else if (ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded')) {
      const fd = await request.formData();
      const fields: [string, string][] = [];
      for (const [k, v] of fd.entries()) {
        if (typeof v === 'string') {
          fields.push([k, v]);
        } else {
          const f = v as unknown as File;
          if (f.size === 0 && f.name === '') continue;
          const name = k.replace(/\[\]$/, '');
          const bytes = new Uint8Array(await f.arrayBuffer());
          if (r.files[name]) {
            r.files[name].multiple = true;
          } else {
            r.files[name] = { name: f.name, bytes, size: bytes.length, multiple: k.endsWith('[]') };
          }
        }
      }
      r.body = phpParse(fields);
    }
    return r;
  }
}

/** Build nested objects from PHP-style keys: a=1, b[]=2, c[x]=3. Numeric-keyed objects become arrays. */
export function phpParse(entries: [string, string][]): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of entries) {
    const m = key.match(/^([^[\]]+)((?:\[[^\]]*\])*)$/);
    if (!m) {
      out[key] = value;
      continue;
    }
    const path = [m[1], ...[...m[2].matchAll(/\[([^\]]*)\]/g)].map((x) => x[1])];
    let node: any = out;
    for (let i = 0; i < path.length; i++) {
      let k: string | number = path[i];
      const last = i === path.length - 1;
      if (k === '') {
        k = Array.isArray(node) ? node.length : Object.keys(node).length;
      }
      if (last) {
        node[k] = value;
      } else {
        if (typeof node[k] !== 'object' || node[k] === null) node[k] = path[i + 1] === '' ? [] : {};
        node = node[k];
      }
    }
  }
  return out;
}

export function toInt(v: unknown): number {
  if (typeof v === 'number') return Math.trunc(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = parseInt(String(v ?? ''), 10);
  return Number.isNaN(n) ? 0 : n;
}

export class Res {
  constructor(public status = 200, public headers: Record<string, string> = {}, public body: string | Uint8Array | ReadableStream | null = '') {}

  static json(data: unknown, status = 200): Res {
    return new Res(status, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(data));
  }

  static raw(body: string | Uint8Array, mime: string, filename: string, status = 200): Res {
    return new Res(status, {
      'Content-Type': mime,
      'Content-Disposition': `attachment; filename="${Res.safeName(filename)}"`,
      'Cache-Control': 'private, no-store',
    }, body);
  }

  static file(body: ReadableStream | Uint8Array, size: number, mime: string, filename: string, inline = false): Res {
    return new Res(200, {
      'Content-Type': mime,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${Res.safeName(filename)}"`,
      'Cache-Control': 'private, no-store',
      'Content-Length': String(size),
    }, body);
  }

  static safeName(n: string): string {
    n = n.split(/[\\/]/).pop() ?? '';
    n = n.replace(/[^A-Za-z0-9._ -]/g, '_') || 'file';
    return n.slice(0, 120);
  }

  toResponse(): Response {
    return new Response(this.body as BodyInit | null, { status: this.status, headers: this.headers });
  }
}

export const isTesting = () => Config.isTesting();
