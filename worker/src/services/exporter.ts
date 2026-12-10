// Dependency-free XLSX (ZIP) and PDF table writers, mirroring src/Services/Exporter.php.
import { fmt } from '../core/time';

const te = new TextEncoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const out = new Response(new Blob([data]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

class Bytes {
  parts: Uint8Array[] = [];
  length = 0;
  push(b: Uint8Array): void {
    this.parts.push(b);
    this.length += b.length;
  }
  u16(v: number): void {
    this.push(new Uint8Array([v & 0xff, (v >>> 8) & 0xff]));
  }
  u32(v: number): void {
    this.push(new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]));
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export const Exporter = {
  /** Build a ZIP archive in memory (DEFLATE). files: name => contents */
  async zip(files: Record<string, string | Uint8Array>): Promise<Uint8Array> {
    const out = new Bytes();
    const central = new Bytes();
    const p = fmt(Date.now()).match(/\d+/g)!.map(Number); // local time, like PHP getdate()
    const dosTime = (p[3] << 11) | (p[4] << 5) | Math.floor(p[5] / 2);
    const dosDate = (Math.max(0, p[0] - 1980) << 9) | (p[1] << 5) | p[2];
    const names = Object.keys(files);
    for (const name of names) {
      const data = typeof files[name] === 'string' ? te.encode(files[name] as string) : (files[name] as Uint8Array);
      const crc = crc32(data);
      const body = await deflateRaw(data);
      const nameB = te.encode(name);
      const offset = out.length;
      const common = (b: Bytes) => {
        b.u16(20); b.u16(0x0800); b.u16(8); b.u16(dosTime); b.u16(dosDate);
        b.u32(crc); b.u32(body.length); b.u32(data.length); b.u16(nameB.length);
      };
      out.u32(0x04034b50); common(out); out.u16(0); out.push(nameB); out.push(body);
      central.u32(0x02014b50); central.u16(20); common(central);
      central.u16(0); central.u16(0); central.u16(0); central.u16(0); central.u32(0); central.u32(offset); central.push(nameB);
    }
    const cd = central.done();
    const cdOffset = out.length;
    out.push(cd);
    out.u32(0x06054b50); out.u16(0); out.u16(0); out.u16(names.length); out.u16(names.length); out.u32(cd.length); out.u32(cdOffset); out.u16(0);
    return out.done();
  },

  /** rows: first row = header */
  async xlsx(sheetName: string, rows: (string | number | null | undefined)[][]): Promise<Uint8Array> {
    const col = (i: number) => {
      let s = '';
      for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
      return s;
    };
    let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
    rows.forEach((row, ri) => {
      x += `<row r="${ri + 1}">`;
      row.forEach((cell, ci) => {
        const ref = col(ci) + (ri + 1);
        const style = ri === 0 ? ' s="1"' : '';
        if (typeof cell === 'number' || (typeof cell === 'string' && ri > 0 && /^-?\d{1,12}(\.\d+)?$/.test(cell) && !/^0\d/.test(cell))) {
          x += `<c r="${ref}"${style}><v>${cell}</v></c>`;
        } else {
          const t = xmlEsc(String(cell ?? '')).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
          x += `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${t}</t></is></c>`;
        }
      });
      x += '</row>';
    });
    x += '</sheetData></worksheet>';
    const name = xmlEsc([...sheetName.replace(/[[\]*?/\\:]/g, ' ')].slice(0, 31).join(''));
    return Exporter.zip({
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>',
      'xl/worksheets/sheet1.xml': x,
    });
  },

  /** Simple paginated landscape A4 PDF table. widths are relative column weights. */
  pdf(title: string, subtitle: string, header: string[], rows: unknown[][], widths: number[], summaryLines: string[] = []): Uint8Array {
    const pageW = 842;
    const pageH = 595;
    const margin = 36;
    const usable = pageW - 2 * margin;
    const sum = widths.reduce((a, b) => a + b, 0);
    const xs: [number, number][] = [];
    let x = margin;
    for (const w of widths) {
      xs.push([x, (usable * w) / sum]);
      x += (usable * w) / sum;
    }
    const enc = (s: string) => toWin1252(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const fit = (s: string, width: number, size: number) => {
      const max = Math.floor(width / (size * 0.52)) - 1;
      const chars = [...s];
      return enc(chars.length > max ? chars.slice(0, Math.max(1, max - 1)).join('') + '...' : s);
    };
    const r1 = (n: number) => String(Math.round(n * 10) / 10);
    const pages: string[] = [];
    let cur = '';
    let y = 0;
    const newPage = () => {
      cur = `0.36 0.10 0.23 rg 0 ${pageH - 54} ${pageW} 54 re f\n1 1 1 rg BT /F2 16 Tf ${margin} ${pageH - 30} Td (${enc(title)}) Tj ET\n`;
      cur += `BT /F1 9 Tf ${margin} ${pageH - 46} Td (${enc(subtitle)}) Tj ET\n`;
      y = pageH - 78;
      cur += '0.1 0.1 0.1 rg\n';
      header.forEach((h, i) => {
        cur += `BT /F2 9 Tf ${r1(xs[i][0])} ${y} Td (${fit(h, xs[i][1], 9)}) Tj ET\n`;
      });
      cur += `0.78 0.62 0.25 RG 0.8 w ${margin} ${y - 4} m ${pageW - margin} ${y - 4} l S\n`;
      y -= 18;
    };
    newPage();
    for (const row of rows) {
      if (y < margin + 24) {
        pages.push(cur);
        newPage();
      }
      cur += '0.1 0.1 0.1 rg\n';
      row.forEach((c, i) => {
        cur += `BT /F1 8.5 Tf ${r1(xs[i][0])} ${r1(y)} Td (${fit(c === null || c === undefined ? '' : String(c), xs[i][1] - 4, 9)}) Tj ET\n`;
      });
      y -= 14;
    }
    for (const line of summaryLines) {
      if (y < margin + 24) {
        pages.push(cur);
        newPage();
      }
      y -= 4;
      cur += `0.1 0.1 0.1 rg BT /F2 10 Tf ${margin} ${r1(y)} Td (${enc(line)}) Tj ET\n`;
      y -= 14;
    }
    pages.push(cur);
    const n = pages.length;
    for (let i = 0; i < n; i++) pages[i] += `0.4 0.4 0.4 rg BT /F1 8 Tf ${pageW - margin - 60} 20 Td (Page ${i + 1} of ${n}) Tj ET\n`;
    const objs: Record<number, string> = {};
    objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
    const kids = pages.map((_, i) => `${6 + i * 2} 0 R`);
    objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>`;
    objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
    objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
    objs[5] = '<< >>';
    pages.forEach((content, i) => {
      const po = 6 + i * 2;
      objs[po] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${po + 1} 0 R >>`;
      objs[po + 1] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;
    });
    let out = '%PDF-1.4\n';
    const offsets: Record<number, number> = {};
    const nums = Object.keys(objs).map(Number).sort((a, b) => a - b);
    for (const num of nums) {
      offsets[num] = out.length;
      out += `${num} 0 obj\n${objs[num]}\nendobj\n`;
    }
    const xref = out.length;
    const max = Math.max(...nums);
    out += `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= max; i++) out += `${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${max + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    // Every character is a single byte (Windows-1252), so string length equals byte length.
    const bytes = new Uint8Array(out.length);
    for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
    return bytes;
  },
};

const WIN1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88,
  0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93,
  0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/** UTF-8 -> Windows-1252 as a byte string, transliterating accents and dropping what cannot be shown. */
function toWin1252(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out += String.fromCharCode(c);
    else if (WIN1252[c]) out += String.fromCharCode(WIN1252[c]);
    else {
      const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
      if (base && base !== ch && [...base].every((b) => b.charCodeAt(0) < 0x80)) out += base;
    }
  }
  return out;
}
