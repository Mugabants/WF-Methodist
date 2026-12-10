/* Shared helpers for both interfaces: DOM builder (text-safe), API client, UI primitives, charts. */
(function () {
  'use strict';
  const SVGNS = 'http://www.w3.org/2000/svg';

  /** Hyperscript. Strings become text nodes, so user content can never inject markup. */
  function h(tag, attrs, ...kids) {
    const svg = tag.startsWith('svg:');
    const el = svg ? document.createElementNS(SVGNS, tag.slice(4)) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.setAttribute('class', v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'selected' || k === 'disabled') { if (v) el.setAttribute(k, ''); el[k] = !!v; }
      else el.setAttribute(k, v === true ? '' : v);
    }
    const add = (c) => {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) return c.forEach(add);
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    kids.forEach(add);
    return el;
  }
  const svg = (tag, attrs, ...kids) => h('svg:' + tag, attrs, ...kids);
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function mount(el, ...kids) {
    clear(el);
    const add = (k) => { if (k === null || k === undefined || k === false) return; if (Array.isArray(k)) return k.forEach(add); el.appendChild(k instanceof Node ? k : document.createTextNode(String(k))); };
    kids.forEach(add);
  }

  /* ---------- icons (stroke icons, 24px) ---------- */
  const ICONS = {
    home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
    users: 'M16 11a4 4 0 10-8 0 4 4 0 008 0zM4 21c0-4 4-6 8-6s8 2 8 6',
    megaphone: 'M3 11v2a1 1 0 001 1h2l6 4V6L6 10H4a1 1 0 00-1 1zM16 8a5 5 0 010 8',
    calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
    coins: 'M12 3c-4.4 0-8 1.3-8 3v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6c0-1.7-3.6-3-8-3zM4 12c0 1.7 3.6 3 8 3s8-1.3 8-3M4 6c0 1.7 3.6 3 8 3s8-1.3 8-3',
    file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6',
    chart: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-8',
    shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
    sitemap: 'M12 3v5M5 14v-3h14v3M12 8v3M3 14h4v5H3zM10 14h4v5h-4zM17 14h4v5h-4z',
    user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6',
    card: 'M3 6h18v12H3zM3 10h18M7 15h4',
    bell: 'M6 16V11a6 6 0 1112 0v5l2 2H4zM10 21h4',
    info: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 11v6M12 7.5v.5',
    logout: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
    plus: 'M12 5v14M5 12h14',
    x: 'M6 6l12 12M18 6L6 18',
    back: 'M15 5l-7 7 7 7',
    menu: 'M4 6h16M4 12h16M4 18h16',
    chevron: 'M9 6l6 6-6 6',
    download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
    check: 'M5 12l5 5 9-10',
    search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4',
    key: 'M14 10a4 4 0 11-3.5-4M14 10l7 7M18 14l-2 2',
    inbox: 'M3 13l3-8h12l3 8v6H3zM3 13h5l1 2h6l1-2h5',
    book: 'M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3zM5 17a3 3 0 013-3h11',
    heart: 'M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z',
    phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 005 5L15 13l5 2v4a1 1 0 01-1 1A16 16 0 014 5a1 1 0 011-1z',
    mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  };
  function icon(name, size = 20) {
    return svg('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
      svg('path', { d: ICONS[name] || ICONS.info }));
  }

  /** Plain wordmark: initials tile plus name. sub = second line (defaults to the full federation name). */
  function brandMark(sub) {
    return h('div', { class: 'brandmark' }, h('span', { class: 'logo', 'aria-hidden': 'true' }, 'WF'),
      h('div', {}, h('b', {}, 'WFMUCW'), h('span', {}, sub || 'World Federation of Methodist and Uniting Church Women')));
  }

  /* ---------- formatting ---------- */
  let CURRENCY = 'USD';
  const setCurrency = (c) => { if (c) CURRENCY = c; };
  function money(v, cur) {
    const n = Number(v);
    if (!isFinite(n)) return '-';
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur || CURRENCY, minimumFractionDigits: 2 }).format(n); }
    catch (e) { return (cur || CURRENCY) + ' ' + n.toFixed(2); }
  }
  function parseDate(s) { return s ? new Date(String(s).replace(' ', 'T')) : null; }
  const dFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const dtFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const tFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  const date = (s) => (s ? dFmt.format(parseDate(s)) : '-');
  const dateTime = (s) => (s ? dtFmt.format(parseDate(s)) : '-');
  const time = (s) => (s ? tFmt.format(parseDate(s)) : '');
  function ago(s) {
    const d = parseDate(s); if (!d) return '-';
    const m = Math.round((Date.now() - d.getTime()) / 60000);
    if (m < 1) return 'just now'; if (m < 60) return m + ' min ago';
    if (m < 1440) return Math.round(m / 60) + ' h ago'; if (m < 43200) return Math.round(m / 1440) + ' d ago';
    return date(s);
  }
  const toInputDT = (s) => (s ? s.replace(' ', 'T').slice(0, 16) : '');
  const fromInputDT = (s) => (s ? s.replace('T', ' ') + ':00' : null);
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : '');
  const bytes = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

  const STATUS = {
    active: 'ok', approved: 'ok', published: 'ok', paid: 'ok', registered: 'ok',
    pending: 'warn', draft: 'warn', scheduled: 'info', open: 'info', inactive: 'bad',
    suspended: 'bad', rejected: 'bad', overdue: 'bad', cancelled: 'bad', deceased: 'bad', archived: '',
  };
  const badge = (s) => h('span', { class: 'badge ' + (STATUS[s] || '') }, cap(s));

  /* ---------- API ---------- */
  function createApi(storage, tokenKey, onAuthLost) {
    const store = { get: () => { try { return storage.getItem(tokenKey); } catch (e) { return null; } }, set: (v) => { try { v ? storage.setItem(tokenKey, v) : storage.removeItem(tokenKey); } catch (e) { /* storage unavailable */ } } };
    function qs(q) {
      const p = new URLSearchParams();
      Object.entries(q || {}).forEach(([k, v]) => { if (v !== '' && v !== null && v !== undefined) p.set(k, v); });
      const s = p.toString(); return s ? '?' + s : '';
    }
    async function raw(method, path, opts = {}) {
      const headers = { Accept: 'application/json' };
      const t = store.get(); if (t) headers.Authorization = 'Bearer ' + t;
      let body;
      if (opts.form) body = opts.form; else if (opts.body) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body); }
      let res;
      try { res = await fetch('/api/v1' + path + qs(opts.query), { method, headers, body }); }
      catch (e) { throw Object.assign(new Error('Cannot reach the server. Check your connection and try again.'), { status: 0, errors: {} }); }
      // A 401 anywhere but the sign-in endpoints means the session is gone (expired, revoked, or the token was
      // removed in another tab): forget it and send the person to sign in rather than showing an error.
      if (res.status === 401 && !opts.noAuthRedirect && !path.startsWith('/auth/')) { store.set(null); onAuthLost && onAuthLost(); }
      return res;
    }
    async function call(method, path, opts = {}) {
      const res = await raw(method, path, opts);
      let json = null; try { json = await res.json(); } catch (e) { /* empty */ }
      if (!res.ok) {
        const err = new Error((json && json.error && json.error.message) || 'Something went wrong. Please try again.');
        err.status = res.status; err.errors = (json && json.error && json.error.errors) || {};
        throw err;
      }
      return json;
    }
    const blobCache = new Map();
    return {
      store,
      get: (p, q) => call('GET', p, { query: q }),
      post: (p, b) => call('POST', p, { body: b || {} }),
      patch: (p, b) => call('PATCH', p, { body: b }),
      put: (p, b) => call('PUT', p, { body: b }),
      del: (p) => call('DELETE', p),
      upload: (p, form) => call('POST', p, { form }),
      raw,
      async blobUrl(path) {
        if (blobCache.has(path)) return blobCache.get(path);
        const res = await raw('GET', path); if (!res.ok) throw new Error('File not available.');
        const u = URL.createObjectURL(await res.blob()); blobCache.set(path, u); return u;
      },
      async download(path, query, fallbackName) {
        const res = await raw('GET', path, { query });
        if (!res.ok) { let m = 'Download failed.'; try { m = (await res.json()).error.message; } catch (e) { /* keep */ } throw new Error(m); }
        const cd = res.headers.get('Content-Disposition') || ''; const m = /filename="([^"]+)"/.exec(cd);
        const url = URL.createObjectURL(await res.blob());
        const a = h('a', { href: url, download: (m && m[1]) || fallbackName || 'download' }); document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      },
    };
  }

  /* ---------- UI primitives ---------- */
  function toast(msg, kind) {
    let box = document.querySelector('.toasts');
    if (!box) { box = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(box); }
    const t = h('div', { class: 'toast ' + (kind || '') }, msg); box.appendChild(t);
    setTimeout(() => t.remove(), kind === 'error' ? 7000 : 4000);
  }

  function modal({ title, body, actions, wide, onClose }) {
    const prev = document.activeElement;
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); prev && prev.focus && prev.focus(); onClose && onClose(); };
    const titleId = 'm' + Math.random().toString(36).slice(2, 8);
    const box = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('header', {}, h('h2', { id: titleId }, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('x'))),
      h('div', { class: 'body' }, body),
      actions ? h('footer', {}, actions(close)) : null);
    const ov = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === ov) close(); } }, box);
    function onKey(e) {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') {
        const f = [...box.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])')];
        if (!f.length) return; const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener('keydown', onKey); document.body.appendChild(ov);
    const f = box.querySelector('input,select,textarea,.btn'); (f || box).focus && (f || box).focus();
    return { close, box };
  }

  function confirmDialog({ title, message, confirmLabel, danger, onConfirm }) {
    return modal({
      title, body: h('p', {}, message),
      actions: (close) => [
        h('button', { class: 'btn secondary', onclick: close }, 'Cancel'),
        h('button', { class: 'btn' + (danger ? ' danger' : ''), onclick: async (e) => { const b = e.currentTarget; await busy(b, async () => { await onConfirm(); }); close(); } }, confirmLabel || 'Confirm'),
      ],
    });
  }

  async function busy(btn, fn) {
    const old = [...btn.childNodes]; btn.disabled = true; btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Working');
    try { return await fn(); } finally { btn.disabled = false; btn.replaceChildren(...old); }
  }

  /** Field with label, hint and inline error. */
  function field(label, input, opts = {}) {
    const id = input.id || (input.id = 'f' + Math.random().toString(36).slice(2, 8));
    const err = h('div', { class: 'error', id: id + '-err', role: 'alert' });
    input.setAttribute('aria-describedby', id + '-err');
    const w = h('div', { class: 'field' + (opts.class ? ' ' + opts.class : '') }, h('label', { for: id }, label), input._wrap || input, opts.hint ? h('div', { class: 'hint' }, opts.hint) : null, err);
    w.setError = (m) => { err.textContent = m || ''; input.setAttribute('aria-invalid', m ? 'true' : 'false'); };
    return w;
  }
  function showErrors(form, errors) {
    let first = null;
    form.querySelectorAll('[data-name]').forEach((w) => {
      const m = errors && errors[w.dataset.name]; w.setError && w.setError(m ? m[0] : '');
      if (m && !first) first = w;
    });
    if (first) { const i = first.querySelector('input,select,textarea'); i && i.focus(); }
  }
  const input = (attrs) => h('input', Object.assign({ class: 'input' }, attrs));
  /** Password input with a Show/Hide button. Returns the <input>; field() places its wrapper. */
  function password(attrs) {
    const el = h('input', Object.assign({ class: 'input', type: 'password', autocapitalize: 'off', spellcheck: 'false' }, attrs, { type: 'password' }));
    const btn = h('button', { type: 'button', class: 'pw-toggle', 'aria-pressed': 'false', 'aria-label': 'Show password' }, 'Show');
    btn.addEventListener('click', () => {
      const show = el.type === 'password';
      el.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      el.focus();
    });
    el._wrap = h('div', { class: 'pw' }, el, btn);
    return el;
  }

  /** Account dropdown: trigger content + list of [label, icon, href|onclick, cls]. Closes on outside click / Escape. */
  function menu(trigger, label, header, items) {
    const pop = h('div', { class: 'menu-pop', role: 'menu', hidden: true });
    const btn = h('button', { type: 'button', class: 'menu-btn-acc', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': label }, trigger);
    const close = () => { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', key); };
    const outside = (e) => { if (!wrap.contains(e.target)) close(); };
    const key = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
    btn.addEventListener('click', () => {
      if (!pop.hidden) return close();
      pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
      document.addEventListener('mousedown', outside); document.addEventListener('keydown', key);
      const f = pop.querySelector('a,button'); f && f.focus();
    });
    pop.append(header || '', ...items.map(([text, ic, act, cls]) => {
      const kids = [ic ? icon(ic, 18) : null, text];
      const el = typeof act === 'string' ? h('a', { href: act, role: 'menuitem', class: cls }, kids) : h('button', { type: 'button', role: 'menuitem', class: cls, onclick: act }, kids);
      el.addEventListener('click', close);
      return el;
    }));
    const wrap = h('div', { class: 'menu' }, btn, pop);
    return wrap;
  }
  const select = (options, value, attrs) => h('select', Object.assign({ class: 'input' }, attrs), options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v, selected: String(v) === String(value) }, l); }));
  const textarea = (attrs) => h('textarea', Object.assign({ class: 'input' }, attrs));

  function empty(title, message, action, ic) {
    return h('div', { class: 'empty' }, icon(ic || 'inbox', 56), h('h3', {}, title), message ? h('p', {}, message) : null, action || null);
  }
  const skeleton = (n = 4) => h('div', { 'aria-busy': 'true', 'aria-label': 'Loading' }, Array.from({ length: n }, () => h('div', { class: 'skeleton' })));
  function errorBox(e, retry) {
    return h('div', { class: 'alert error', role: 'alert' }, e.message || 'Something went wrong.', ' ', retry ? h('button', { class: 'btn sm secondary', onclick: retry }, 'Try again') : null);
  }
  function pager(meta, go) {
    if (!meta || meta.last_page <= 1) return h('div', { class: 'pager small muted' }, meta ? `${meta.total} record${meta.total === 1 ? '' : 's'}` : '');
    return h('div', { class: 'pager' }, h('span', { class: 'small muted' }, `Page ${meta.page} of ${meta.last_page} · ${meta.total} records`),
      h('div', { class: 'row' }, h('button', { class: 'btn sm secondary', disabled: meta.page <= 1, onclick: () => go(meta.page - 1) }, 'Previous'), h('button', { class: 'btn sm secondary', disabled: meta.page >= meta.last_page, onclick: () => go(meta.page + 1) }, 'Next')));
  }
  function debounce(fn, ms = 300) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  /* ---------- charts (SVG, no dependencies) ---------- */
  const PAL = ['#6b1d45', '#3e6a8a', '#4c7a59', '#a26b2c', '#77708a', '#a5383d'];
  function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; }
  function axisFmt(v) { return v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(v % 1e3 ? 1 : 0) + 'k' : String(v); }

  /** Grouped bar chart. series: [{name, values[], color}], labels[]. */
  function barChart({ labels, series, label, height = 220, fmt }) {
    const W = 640, H = height, m = { l: 44, r: 8, t: 10, b: 28 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
    const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
    const g = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label });
    for (let i = 0; i <= 4; i++) { const y = m.t + ih - (ih * i) / 4; g.append(svg('line', { class: 'grid', x1: m.l, x2: W - m.r, y1: y, y2: y }), svg('text', { x: m.l - 6, y: y + 4, 'text-anchor': 'end' }, axisFmt((max * i) / 4))); }
    const gw = iw / Math.max(1, labels.length), bw = Math.min(28, (gw * 0.7) / series.length);
    labels.forEach((l, i) => {
      const x0 = m.l + gw * i + (gw - bw * series.length) / 2;
      series.forEach((s, j) => {
        const v = s.values[i] || 0, bh = (v / max) * ih;
        g.append(svg('rect', { x: x0 + bw * j, y: m.t + ih - bh, width: Math.max(1, bw - 2), height: bh, rx: 2, fill: s.color || PAL[j % PAL.length] }, svg('title', {}, `${s.name ? s.name + ', ' : ''}${l}: ${fmt ? fmt(v) : v}`)));
      });
      if (labels.length <= 14 || i % Math.ceil(labels.length / 12) === 0) g.append(svg('text', { x: m.l + gw * i + gw / 2, y: H - 8, 'text-anchor': 'middle' }, l));
    });
    const wrap = h('div', {}, g);
    if (series.length > 1 || series[0].name) wrap.append(h('div', { class: 'legend' }, series.map((s, j) => h('span', {}, h('i', { style: `background:${s.color || PAL[j % PAL.length]}` }), s.name))));
    return wrap;
  }

  /** Horizontal bars for ranked categories. items: [{label, value}] */
  function hbars({ items, label, fmt, color }) {
    const max = Math.max(1, ...items.map((i) => i.value));
    return h('div', { role: 'img', 'aria-label': label }, items.map((i) => h('div', { style: 'margin:0 0 10px' },
      h('div', { class: 'row spread small' }, h('span', {}, i.label), h('span', { class: 'num' }, fmt ? fmt(i.value) : i.value)),
      h('div', { style: 'background:var(--stone);height:8px;border-radius:4px;overflow:hidden' }, h('div', { style: `width:${(i.value / max) * 100}%;height:100%;background:${color || 'var(--claret)'}` })))));
  }

  /** Donut with legend. items: [{label, value, color}] */
  function donut({ items, label, center }) {
    const total = items.reduce((a, b) => a + b.value, 0) || 1, R = 52, C = 2 * Math.PI * R; let off = 0;
    const g = svg('svg', { viewBox: '0 0 140 140', width: 150, height: 150, role: 'img', 'aria-label': label },
      svg('circle', { cx: 70, cy: 70, r: R, fill: 'none', stroke: '#e6e2e6', 'stroke-width': 18 }));
    items.forEach((it, i) => {
      const len = (it.value / total) * C; if (!len) return;
      g.append(svg('circle', { cx: 70, cy: 70, r: R, fill: 'none', stroke: it.color || PAL[i % PAL.length], 'stroke-width': 18, 'stroke-dasharray': `${len} ${C - len}`, 'stroke-dashoffset': -off, transform: 'rotate(-90 70 70)' }, svg('title', {}, `${it.label}: ${it.value}`)));
      off += len;
    });
    g.append(svg('text', { x: 70, y: 76, 'text-anchor': 'middle', style: 'font:600 20px var(--sans);fill:var(--ink)' }, String(center ?? total)));
    return h('div', { class: 'row', style: 'gap:20px' }, g, h('div', { class: 'legend', style: 'flex-direction:column;gap:6px;margin:0' }, items.map((it, i) => h('span', {}, h('i', { style: `background:${it.color || PAL[i % PAL.length]}` }), `${it.label} (${it.value})`))));
  }

  window.WF = { h, svg, clear, mount, icon, brandMark, password, menu, money, setCurrency, date, dateTime, time, ago, toInputDT, fromInputDT, cap, bytes, badge, createApi, toast, modal, confirmDialog, busy, field, showErrors, input, select, textarea, empty, skeleton, errorBox, pager, debounce, barChart, hbars, donut, PAL, parseDate };
})();
