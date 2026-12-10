// Uploads and downloads (Cloudflare R2), mirroring src/Services/Files.php.
import { Config } from '../core/config';
import { Db, Row } from '../core/db';
import { ApiError, UploadFile } from '../core/http';
import { Log } from '../core/support';
import { Policy } from '../core/policy';
import { now } from '../core/time';
import { randomHex, sha256 } from '../core/crypto';
import { Announcements } from './announcements';
import { Community } from './community';

export const DOCS = ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'xlsx'];
export const PROOF = ['pdf', 'png', 'jpg', 'jpeg'];
export const IMAGES = ['png', 'jpg', 'jpeg'];

const MIME: Record<string, string[]> = {
  pdf: ['application/pdf'],
  png: ['image/png'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip', 'application/octet-stream'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip', 'application/octet-stream'],
};

let bucket: R2Bucket;

const ascii = (b: Uint8Array, start: number, len: number) => String.fromCharCode(...b.subarray(start, start + len));
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Content sniffing comparable to PHP's finfo for the types we accept. */
function sniff(b: Uint8Array, ext: string): string {
  if (ascii(b, 0, 5) === '%PDF-') return 'application/pdf';
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(b, 0, 4) === 'PK\x03\x04') {
    if (ext === 'docx' && Files.zipHasEntry(b, 'word/document.xml')) return MIME.docx[0];
    if (ext === 'xlsx' && Files.zipHasEntry(b, 'xl/workbook.xml')) return MIME.xlsx[0];
    return 'application/zip';
  }
  return 'application/octet-stream-unknown';
}

/** Like getimagesize(): can we read the image's dimensions? */
function imageReadable(b: Uint8Array, mime: string): boolean {
  if (mime === 'image/png') {
    return b.length >= 24 && ascii(b, 12, 4) === 'IHDR' && u32be(b, 16) > 0 && u32be(b, 20) > 0;
  }
  if (mime === 'image/jpeg') {
    for (let o = 2; o + 9 < b.length;) {
      if (b[o] !== 0xff) return false;
      const m = b[o + 1];
      if (m === 0xd9 || m === 0xda) return false;
      const len = u16be(b, o + 2);
      if (len < 2) return false;
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return u16be(b, o + 5) > 0 && u16be(b, o + 7) > 0;
      }
      o += 2 + len;
    }
  }
  return false;
}

export const Files = {
  DOCS, PROOF, IMAGES,

  init(b: R2Bucket): void {
    bucket = b;
  },

  /** Largest upload allowed: the smaller of the feature's own limit and UPLOAD_MAX_MB. */
  limit(bytes: number): number {
    const mb = parseFloat(Config.get('UPLOAD_MAX_MB', '0') || '0');
    return mb > 0 ? Math.floor(Math.min(bytes, mb * 1048576)) : bytes;
  },

  async put(disk: string, bytes: Uint8Array, mime: string): Promise<void> {
    try {
      await bucket.put(disk, bytes, { httpMetadata: { contentType: mime } });
    } catch (e) {
      Log.write('storage', `upload ${disk} failed: ${(e as Error).message}`);
      throw new ApiError(502, 'Could not store the file. Please try again.');
    }
  },

  /** The stored object for an attachment, or null if missing. */
  async get(att: Row): Promise<R2ObjectBody | null> {
    return bucket.get(String(att.disk_name).split('/').pop()!);
  },

  async delete(att: Row): Promise<void> {
    try {
      await bucket.delete(String(att.disk_name));
    } catch (e) {
      Log.write('storage', `delete ${att.disk_name} failed: ${(e as Error).message}`);
    }
  },

  /** The single uploaded file for field. */
  pick(files: Record<string, UploadFile>, field: string): UploadFile {
    const f = files[field];
    if (!f || f.multiple) throw new ApiError(422, 'Validation failed', { [field]: ['A file is required.'] });
    return f;
  },

  validate(file: UploadFile, exts: string[], maxBytes: number): { ext: string; mime: string; size: number; name: string; bytes: Uint8Array } {
    maxBytes = Files.limit(maxBytes);
    const size = file.bytes.length;
    if (size <= 0 || size > maxBytes) {
      throw new ApiError(422, `File is empty or larger than ${Math.round((maxBytes / 1048576) * 10) / 10} MB.`);
    }
    const name = file.name || 'file';
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 || (dot === 0 && name.length > 1) ? name.slice(dot + 1).toLowerCase() : '';
    if (!exts.includes(ext)) throw new ApiError(422, `This file type is not allowed. Allowed: ${exts.join(', ')}.`);
    const mime = sniff(file.bytes, ext);
    if (!MIME[ext].includes(mime)) throw new ApiError(422, 'The file content does not match its extension.');
    if (IMAGES.includes(ext) && !imageReadable(file.bytes, mime)) throw new ApiError(422, 'The image file is corrupted.');
    if (ext === 'pdf' && ascii(file.bytes, 0, 5) !== '%PDF-') throw new ApiError(422, 'The PDF file is invalid.');
    if ((ext === 'docx' || ext === 'xlsx') && !Files.zipHasEntry(file.bytes, '[Content_Types].xml')) {
      throw new ApiError(422, 'The Office file is invalid.');
    }
    return { ext, mime, size, name, bytes: file.bytes };
  },

  /** Does the ZIP archive list an entry called entry? Reads the central directory. */
  zipHasEntry(b: Uint8Array, entry: string): boolean {
    const size = b.length;
    if (size < 22) return false;
    const tail = Math.min(size, 22 + 65535);
    let pos = -1;
    for (let i = size - 22; i >= size - tail; i--) {
      if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) {
        pos = i;
        break;
      }
    }
    if (pos < 0) return false;
    const entries = u16le(b, pos + 10);
    const cdsize = u32le(b, pos + 12);
    const cdoffset = u32le(b, pos + 16);
    if (cdoffset + cdsize > size || cdsize > 16 * 1048576) return false;
    const td = new TextDecoder();
    let off = cdoffset;
    const end = cdoffset + cdsize;
    for (let i = 0; i < entries && off + 46 <= end; i++) {
      if (ascii(b, off, 4) !== 'PK\x01\x02') return false;
      const nlen = u16le(b, off + 28);
      const xlen = u16le(b, off + 30);
      const clen = u16le(b, off + 32);
      if (td.decode(b.subarray(off + 46, off + 46 + nlen)) === entry) return true;
      off += 46 + nlen + xlen + clen;
    }
    return false;
  },

  async store(file: UploadFile, exts: string[], maxBytes: number, ownerType: string, ownerId: number | null, userId: number | null): Promise<number> {
    const v = Files.validate(file, exts, maxBytes);
    const disk = `${randomHex(16)}.${v.ext}`;
    const sha = await sha256(v.bytes);
    await Files.put(disk, v.bytes, v.mime);
    return Db.insert('attachments', {
      owner_type: ownerType, owner_id: ownerId, disk_name: disk, original_name: Files.cleanName(v.name),
      mime: v.mime, size: v.size, sha256: sha, uploaded_by: userId, created_at: now(),
    });
  },

  /** Store the file first, then record it inside the caller's transaction. */
  async upload(file: UploadFile, exts: string[], maxBytes: number): Promise<{ record: (ownerType: string, ownerId: number | null, userId: number | null) => number; disk: string }> {
    const v = Files.validate(file, exts, maxBytes);
    const disk = `${randomHex(16)}.${v.ext}`;
    const sha = await sha256(v.bytes);
    await Files.put(disk, v.bytes, v.mime);
    return {
      disk,
      record: (ownerType, ownerId, userId) => Db.insert('attachments', {
        owner_type: ownerType, owner_id: ownerId, disk_name: disk, original_name: Files.cleanName(v.name),
        mime: v.mime, size: v.size, sha256: sha, uploaded_by: userId, created_at: now(),
      }),
    };
  },

  /** Profile photos: the original JPEG/PNG with its metadata (EXIF, GPS, XMP, comments, text chunks) removed. */
  async storePhoto(file: UploadFile, ownerType: string, ownerId: number | null, userId: number | null): Promise<number> {
    const v = Files.validate(file, IMAGES, 4 * 1048576);
    const png = v.ext === 'png';
    const clean = Files.stripImageMetadata(v.bytes, png ? 'png' : 'jpeg');
    if (!clean) throw new ApiError(422, 'The image file is corrupted.');
    const mime = png ? 'image/png' : 'image/jpeg';
    const disk = `${randomHex(16)}${png ? '.png' : '.jpg'}`;
    const sha = await sha256(clean);
    await Files.put(disk, clean, mime);
    return Db.insert('attachments', {
      owner_type: ownerType, owner_id: ownerId, original_name: png ? 'photo.png' : 'photo.jpg', disk_name: disk,
      mime, size: clean.length, sha256: sha, uploaded_by: userId, created_at: now(),
    });
  },

  stripImageMetadata(bytes: Uint8Array, type: 'png' | 'jpeg'): Uint8Array | null {
    const n = bytes.length;
    const parts: Uint8Array[] = [];
    if (type === 'png') {
      if (n < 8 || bytes[0] !== 0x89 || ascii(bytes, 1, 7) !== 'PNG\r\n\x1a\n') return null;
      parts.push(bytes.subarray(0, 8));
      for (let o = 8; o + 12 <= n;) {
        const len = u32be(bytes, o);
        const chunk = ascii(bytes, o + 4, 4);
        if (o + 12 + len > n) return null;
        if (!['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'].includes(chunk)) parts.push(bytes.subarray(o, o + 12 + len));
        o += 12 + len;
        if (chunk === 'IEND') return concat(parts);
      }
      return null;
    }
    if (n < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    parts.push(bytes.subarray(0, 2));
    for (let o = 2; o + 4 <= n;) {
      if (bytes[o] !== 0xff) return null;
      const m = bytes[o + 1];
      if (m === 0xd9) return concat([...parts, new Uint8Array([0xff, 0xd9])]);
      const len = u16be(bytes, o + 2);
      if (len < 2 || o + 2 + len > n) return null;
      if (m === 0xda) return concat([...parts, bytes.subarray(o)]);
      if (!((m >= 0xe1 && m <= 0xef) || m === 0xfe)) parts.push(bytes.subarray(o, o + 2 + len));
      o += 2 + len;
    }
    return null;
  },

  cleanName(n: string): string {
    n = n.split(/[\\/]/).pop() ?? '';
    n = n.replace(/[^\p{L}\p{N}._ -]/gu, '_') || 'file';
    return [...n].slice(0, 120).join('');
  },

  /** Can user download this attachment? Rules depend on what owns it. */
  canView(user: { id: number }, att: Row): boolean {
    const id = Number(att.id);
    const owner = Number(att.owner_id ?? 0);
    switch (att.owner_type) {
      case 'finance_proof': {
        const path = Db.val('SELECT org_unit_path FROM financial_transactions WHERE id = ?', [owner]);
        return path !== null && Policy.canInPath(user, 'finance.view', String(path));
      }
      case 'member_photo': {
        const m = Db.one('SELECT m.user_id, o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.id = ?', [owner]);
        return !!m && (Number(m.user_id) === Number(user.id) || Policy.canInPath(user, 'members.view', m.path) || Community.directoryVisible(Number(user.id), owner));
      }
      case 'announcement': {
        const a = Db.one('SELECT a.status, o.path FROM announcements a JOIN org_units o ON o.id = a.owner_unit_id WHERE a.id = ?', [owner]);
        if (!a) return false;
        if (Policy.canInPath(user, 'announcements.manage', a.path)) return true;
        return a.status === 'published' && Announcements.visibleToUser(owner, Number(user.id));
      }
      case 'submission': {
        const s = Db.one('SELECT s.submitted_by, o.path FROM content_submissions s JOIN org_units o ON o.id = s.org_unit_id WHERE s.id = ?', [owner]);
        return !!s && (Number(s.submitted_by) === Number(user.id) || Policy.canInPath(user, 'content.approve', s.path));
      }
      case 'document': {
        const d = Db.one('SELECT o.path FROM documents d JOIN org_units o ON o.id = d.org_unit_id WHERE d.attachment_id = ?', [id]);
        if (!d) return false;
        if (Policy.canInPath(user, 'documents.manage', d.path)) return true;
        const mp = Db.val('SELECT o.path FROM members m JOIN org_units o ON o.id = m.org_unit_id WHERE m.user_id = ?', [user.id]);
        return mp !== null && String(mp).startsWith(d.path);
      }
    }
    return false;
  },
};
