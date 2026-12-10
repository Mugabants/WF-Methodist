/* Minimal QR Code encoder: byte mode, error correction M, versions 1-6 (up to 106 bytes). No dependencies. */
(function () {
  'use strict';
  const EXP = new Array(512), LOG = new Array(256);
  (function () { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  function gen(n) { let p = [1]; for (let i = 0; i < n; i++) { const q = new Array(p.length + 1).fill(0); for (let j = 0; j < p.length; j++) { q[j] ^= p[j]; q[j + 1] ^= mul(p[j], EXP[i]); } p = q; } return p; }
  function rs(data, n) { const g = gen(n), r = new Array(n).fill(0); for (const d of data) { const f = d ^ r[0]; r.shift(); r.push(0); if (f) for (let i = 0; i < n; i++) r[i] ^= mul(g[i + 1], f); } return r; }

  // version -> [total codewords, ecc codewords per block, blocks]
  const V = { 1: [26, 10, 1], 2: [44, 16, 1], 3: [70, 26, 1], 4: [100, 18, 2], 5: [134, 24, 2], 6: [172, 16, 4] };

  function utf8(s) { return Array.from(new TextEncoder().encode(s)); }

  function codewords(bytes, ver) {
    const [total, eccPer, blocks] = V[ver], dataCw = total - eccPer * blocks;
    const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
    put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8));
    for (let i = 0; i < 4 && bits.length < dataCw * 8; i++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    const data = []; for (let i = 0; i < bits.length; i += 8) { let v = 0; for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]; data.push(v); }
    for (let pad = 0; data.length < dataCw; pad++) data.push(pad % 2 ? 0x11 : 0xec);
    const per = dataCw / blocks, d = [], e = [];
    for (let b = 0; b < blocks; b++) { const blk = data.slice(b * per, (b + 1) * per); d.push(blk); e.push(rs(blk, eccPer)); }
    const out = [];
    for (let i = 0; i < per; i++) d.forEach((blk) => out.push(blk[i]));
    for (let i = 0; i < eccPer; i++) e.forEach((blk) => out.push(blk[i]));
    return out;
  }

  const MASKS = [
    (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  function build(cw, ver, mask) {
    const n = 17 + 4 * ver, m = Array.from({ length: n }, () => new Array(n).fill(false)), fn = Array.from({ length: n }, () => new Array(n).fill(false));
    const set = (r, c, v) => { m[r][c] = v; fn[r][c] = true; };
    const finder = (r0, c0) => { for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) { const rr = r0 + r, cc = c0 + c; if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue; const on = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)); set(rr, cc, on); } };
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
    for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    if (ver >= 2) { const p = n - 7; for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(p + r, p + c, Math.max(Math.abs(r), Math.abs(c)) !== 1); }
    for (let i = 0; i < 9; i++) { fn[8][i] = true; fn[i][8] = true; }
    for (let i = 0; i < 8; i++) { fn[8][n - 1 - i] = true; fn[n - 1 - i][8] = true; }
    set(n - 8, 8, true);
    const bits = []; cw.forEach((b) => { for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1); });
    let idx = 0, inc = -1, row = n - 1;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (;;) {
        for (let k = 0; k < 2; k++) { const c = col - k; if (!fn[row][c]) { let v = idx < bits.length ? bits[idx++] === 1 : false; if (MASKS[mask](row, c)) v = !v; m[row][c] = v; } }
        row += inc; if (row < 0 || row >= n) { row -= inc; inc = -inc; break; }
      }
    }
    let rem = mask << 10; for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    const fmt = ((mask << 10) | rem) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const v = ((fmt >> i) & 1) === 1;
      if (i < 6) m[i][8] = v; else if (i < 8) m[i + 1][8] = v; else m[n - 15 + i][8] = v;
      if (i < 8) m[8][n - i - 1] = v; else if (i < 9) m[8][15 - i] = v; else m[8][14 - i] = v;
    }
    m[n - 8][8] = true;
    return m;
  }

  function penalty(m) {
    const n = m.length; let p = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let a = 0; a < n; a++) {
        let run = 1;
        for (let b = 1; b < n; b++) {
          const cur = pass ? m[b][a] : m[a][b], prev = pass ? m[b - 1][a] : m[a][b - 1];
          if (cur === prev) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
        }
        const line = []; for (let b = 0; b < n; b++) line.push(pass ? m[b][a] : m[a][b]);
        for (let b = 0; b + 10 < n; b++) {
          const s = line.slice(b, b + 11).map((x) => (x ? 1 : 0)).join('');
          if (s === '10111010000' || s === '00001011101') p += 40;
        }
      }
    }
    for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) p += 3;
    let dark = 0; m.forEach((row) => row.forEach((v) => { if (v) dark++; }));
    p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
    return p;
  }

  function matrix(text) {
    const bytes = utf8(text); let ver = 0;
    for (let v = 1; v <= 6; v++) { const [t, e, b] = V[v]; if (bytes.length + 2 <= t - e * b) { ver = v; break; } }
    if (!ver) throw new Error('QR payload too long');
    const cw = codewords(bytes, ver); let best = null, bp = Infinity;
    for (let mk = 0; mk < 8; mk++) { const m = build(cw, ver, mk), p = penalty(m); if (p < bp) { bp = p; best = m; } }
    return best;
  }

  /** Returns an <svg> element (white background, 4-module quiet zone). */
  function qr(text, px) {
    const m = matrix(text), n = m.length, q = 4, size = n + q * 2; let d = '';
    for (let r = 0; r < n; r++) { let c = 0; while (c < n) { if (m[r][c]) { let e = c; while (e < n && m[r][e]) e++; d += `M${c + q} ${r + q}h${e - c}v1h-${e - c}z`; c = e; } else c++; } }
    const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', `0 0 ${size} ${size}`); s.setAttribute('width', px || 180); s.setAttribute('height', px || 180);
    s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'Membership verification QR code'); s.setAttribute('shape-rendering', 'crispEdges');
    const bg = document.createElementNS(ns, 'rect'); bg.setAttribute('width', size); bg.setAttribute('height', size); bg.setAttribute('fill', '#fff');
    const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); p.setAttribute('fill', '#000');
    s.append(bg, p); return s;
  }
  window.QR = { matrix, qr };
})();
