/* Administration dashboard: shell, router, sign-in, dashboard, members. */
(function () {
  'use strict';
  const { h, mount, icon, badge, toast, modal, confirmDialog, busy, field, input, select, textarea, empty, skeleton, errorBox, pager, debounce } = WF;
  const root = document.getElementById('root');

  const A = (window.A = { routes: [], me: null, units: [], pending: 0 });
  A.api = WF.createApi(sessionStorage, 'wf_admin', () => { A.me = null; if (location.hash !== '#/login') location.hash = '#/login'; });
  const api = A.api;

  A.can = (p) => !!(A.me && A.me.permissions.includes(p));
  A.unitsFor = (perm) => {
    const scopes = (A.me && A.me.scopes && A.me.scopes[perm]) || [];
    return A.units.filter((u) => scopes.some((s) => u.path.startsWith(s)));
  };
  A.unitSelect = (perm, value, opts = {}) => {
    const list = perm ? A.unitsFor(perm) : A.units;
    const o = list.map((u) => [u.id, ' '.repeat(Math.max(0, u.depth)) + u.name + ' (' + u.type_name + ')']);
    if (opts.all) o.unshift(['', opts.all]);
    return select(o, value, opts.attrs);
  };
  A.route = (pattern, def) => A.routes.push({ re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), ...def });

  function initials(name) { return (name || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase(); }
  A.avatar = (name, photoId, cls) => {
    const a = h('span', { class: 'avatar ' + (cls || ''), 'aria-hidden': 'true' }, initials(name));
    if (photoId) api.blobUrl('/attachments/' + photoId).then((u) => { a.replaceChildren(h('img', { src: u, alt: '', style: 'width:100%;height:100%;border-radius:50%;object-fit:cover' })); }).catch(() => {});
    return a;
  };
  A.head = (title, sub, actions) => h('div', { class: 'pagehead' }, h('div', {}, h('h2', { style: 'margin:0' }, title), sub ? h('p', {}, sub) : null), actions ? h('div', { class: 'row' }, actions) : null);
  A.formErrors = (form, e) => { if (e.status === 422) WF.showErrors(form, e.errors); else toast(e.message, 'error'); };
  A.name = (m) => m.first_name + ' ' + m.last_name;

  /* ---------------- shell ---------------- */
  const NAV = [
    ['#/dashboard', 'Overview', 'home', 'reports.view'],
    ['#/members', 'Members', 'users', 'members.view'],
    ['#/announcements', 'Announcements', 'megaphone', 'announcements.manage'],
    ['#/events', 'Events', 'calendar', 'events.manage'],
    ['#/finance', 'Finance', 'coins', 'finance.view'],
    ['#/approvals', 'Approvals', 'check', 'content.approve'],
    ['#/prayers', 'Prayer requests', 'heart', 'prayers.moderate'],
    ['#/documents', 'Documents and information', 'file', 'documents.manage'],
    ['#/organisation', 'Organisation', 'sitemap', 'org.manage'],
    ['#/users', 'Accounts and roles', 'key', 'users.manage'],
    ['#/audit', 'Audit log', 'shield', 'audit.view'],
  ];

  function scopeLabel() {
    const units = [...new Map((A.me.roles || []).filter((r) => r.role !== 'member').map((r) => [r.unit_id, r.unit_name])).values()];
    return units.length ? units.slice(0, 2).join(', ') + (units.length > 2 ? ' +' + (units.length - 2) : '') : '';
  }

  /* Tooltips: any element with data-tip shows it on hover, keyboard focus or tap. One fixed-position bubble, so
     scrolling tables and panels cannot clip it. */
  const tipEl = h('div', { class: 'tip', role: 'tooltip', id: 'wf-tip' });
  tipEl.hidden = true;
  let tipFor = null;
  function showTip(t) {
    if (tipFor === t && !tipEl.hidden) return;
    tipFor = t; tipEl.textContent = t.dataset.tip; tipEl.hidden = false;
    if (!tipEl.isConnected) document.body.appendChild(tipEl);
    t.setAttribute('aria-describedby', 'wf-tip');
    const r = t.getBoundingClientRect(), w = tipEl.offsetWidth, ht = tipEl.offsetHeight;
    const x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), document.documentElement.clientWidth - w - 8);
    let y = r.top - ht - 8; if (y < 8) y = r.bottom + 8;
    tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  }
  function hideTip() { if (tipFor) tipFor.removeAttribute('aria-describedby'); tipFor = null; tipEl.hidden = true; }
  const tipTarget = (e) => (e.target instanceof Element ? e.target.closest('[data-tip]') : null);
  document.addEventListener('mouseover', (e) => { const t = tipTarget(e); if (t) showTip(t); else if (tipFor && tipFor !== document.activeElement) hideTip(); });
  document.addEventListener('focusin', (e) => { const t = tipTarget(e); t ? showTip(t) : hideTip(); });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
  addEventListener('scroll', hideTip, true);
  addEventListener('hashchange', hideTip);

  /** A role name that explains itself on hover, focus or tap. */
  A.roleTag = (name, description) => description
    ? h('span', { class: 'role-tag', tabindex: '0', 'data-tip': description }, name)
    : h('span', {}, name);

  const myRole = () => A.me.roles.find((r) => r.role !== 'member');
  const roleName = () => { const r = myRole(); return r ? A.roleTag(r.role_name, r.role_description) : 'Administrator'; };
  function accountMenu() {
    const ini = A.me.full_name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
    return WF.menu([h('span', { class: 'avatar', 'aria-hidden': 'true', style: 'width:28px;height:28px;font-size:.72rem' }, ini), h('span', { class: 'long' }, A.me.full_name.split(' ')[0])], 'Account menu',
      h('div', { class: 'who' }, h('b', {}, A.me.full_name), h('span', { class: 'muted' }, A.me.email), h('div', { class: 'small muted' }, roleName())),
      [['My account', 'user', '#/account'], ['Member app', 'home', '/app/?member'], ['Sign out', 'logout', signOut, 'signout']]);
  }
  function shell(content, title, currentHash) {
    const side = h('aside', { class: 'rail', id: 'rail', 'aria-label': 'Main navigation' },
      WF.brandMark('Administration'),
      h('nav', {}, NAV.filter((n) => A.can(n[3])).map((n) => h('a', { class: 'nav', href: n[0], 'aria-current': currentHash.startsWith(n[0]) ? 'page' : null, onclick: closeRail },
        icon(n[2]), n[1], n[0] === '#/finance' && A.pending ? h('span', { class: 'count', 'aria-label': A.pending + ' awaiting approval' }, A.pending) : null,
        n[0] === '#/approvals' && A.approvalsPending ? h('span', { class: 'count', 'aria-label': A.approvalsPending + ' waiting for approval' }, A.approvalsPending) : null,
        n[0] === '#/prayers' && A.prayersPending ? h('span', { class: 'count', 'aria-label': A.prayersPending + ' awaiting review' }, A.prayersPending) : null))),
      h('div', { class: 'me' }, h('div', { class: 'who' }, h('b', {}, A.me.full_name), h('span', { class: 'muted' }, roleName())),
        h('a', { href: '#/account', onclick: closeRail }, icon('user', 18), 'My account'),
        h('button', { type: 'button', class: 'signout', onclick: signOut }, icon('logout', 18), 'Sign out')));
    function closeRail() { side.classList.remove('open'); const s = document.querySelector('.scrim'); s && s.remove(); }
    const openRail = () => { side.classList.add('open'); document.body.appendChild(h('div', { class: 'scrim', onclick: closeRail })); };
    const scope = scopeLabel();
    mount(root, h('div', { class: 'shell' }, side,
      h('div', { class: 'main' },
        h('header', { class: 'topbar' }, h('button', { class: 'icon-btn menu-btn', 'aria-label': 'Open menu', onclick: openRail }, icon('menu')), h('h1', {}, title), h('span', { class: 'grow' }),
          scope ? h('span', { class: 'scope', title: 'The part of the organisation you administer' }, icon('sitemap', 16), h('span', { class: 'long' }, 'Scope: '), scope) : null, accountMenu()),
        h('main', { class: 'content', id: 'content', tabindex: '-1' }, content))));
  }

  async function signOut() { try { await api.post('/auth/logout'); } catch (e) { /* already signed out */ } api.store.set(null); A.me = null; location.hash = '#/login'; }

  /* ---------------- sign in ---------------- */
  function loginView(msg) {
    const email = input({ type: 'email', autocomplete: 'username', required: true, name: 'email' });
    const pw = WF.password({ autocomplete: 'current-password', required: true, name: 'password' });
    const err = h('div', { role: 'alert' }, msg ? h('div', { class: 'alert error' }, msg) : null);
    const form = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); const btn = form.querySelector('button[type=submit]'); err.replaceChildren();
      await busy(btn, async () => {
        try {
          const r = await api.post('/auth/login', { email: email.value, password: pw.value, client: 'web' });
          api.store.set(r.data.token); location.hash = '#/dashboard'; boot();
        } catch (ex) { err.replaceChildren(h('div', { class: 'alert error' }, ex.message)); }
      });
    } },
    err, WF.field('Email', email), WF.field('Password', pw),
    h('button', { class: 'btn block', type: 'submit' }, 'Sign in'),
    h('div', { class: 'auth-foot' }, h('button', { type: 'button', class: 'btn ghost sm', onclick: forgot }, 'Forgot your password?')));
    mount(root, h('main', { class: 'auth', id: 'content', tabindex: '-1' },
      h('div', { class: 'auth-card' }, WF.brandMark('Administration'), h('h1', {}, 'Sign in'), h('p', { class: 'lead' }, 'For leaders, treasurers and administrators.'), form),
      h('p', { class: 'auth-foot' }, 'Members: use the ', h('a', { href: '/app/' }, 'member app'), '.')));
    email.focus();
  }
  function forgot() {
    const email = input({ type: 'email', autocomplete: 'username' }); const out = h('div');
    modal({ title: 'Reset your password', body: [h('p', {}, 'Enter the email address on your account. If it exists, we will send a reset link that works for one hour.'), WF.field('Email', email), out],
      actions: (close) => [h('button', { class: 'btn secondary', onclick: close }, 'Close'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try { await api.post('/auth/forgot-password', { email: email.value }); out.replaceChildren(h('div', { class: 'alert ok' }, 'If an account exists for that email, a reset link has been sent.')); } catch (ex) { out.replaceChildren(h('div', { class: 'alert error' }, ex.message)); } }); } }, 'Send reset link')] });
  }
  function mustChange() {
    const cur = WF.password({ autocomplete: 'current-password' }), nw = WF.password({ autocomplete: 'new-password' });
    const f1 = WF.field('Temporary password', cur), f2 = WF.field('New password', nw, { hint: 'At least 8 characters, with letters and numbers.' }); f1.dataset.name = 'current_password'; f2.dataset.name = 'password';
    const form = h('form', { onsubmit: async (e) => { e.preventDefault(); await busy(form.querySelector('button'), async () => { try { await api.post('/me/password', { current_password: cur.value, password: nw.value }); toast('Password changed.'); boot(); } catch (ex) { A.formErrors(form, ex); } }); } }, f1, f2, h('button', { class: 'btn block', type: 'submit' }, 'Save new password'));
    mount(root, h('main', { class: 'auth', id: 'content', tabindex: '-1' }, h('div', { class: 'auth-card' }, WF.brandMark('Administration'), h('h1', {}, 'Choose a new password'), h('p', { class: 'lead' }, 'Your account uses a temporary password. Set your own to continue.'), form,
      h('div', { class: 'auth-foot' }, h('button', { type: 'button', class: 'btn ghost sm', onclick: signOut }, 'Sign out')))));
  }

  /* ---------------- router ---------------- */
  async function renderRoute() {
    if (!A.me) return;
    const hash = location.hash || '#/dashboard';
    const path = hash.slice(1).split('?')[0];
    let match = null, params = {};
    for (const r of A.routes) { const m = r.re.exec(path); if (m) { match = r; params = m.groups || {}; break; } }
    if (!match) { const first = NAV.find((n) => A.can(n[3])); if (first && path !== first[0].slice(1)) { location.hash = first[0]; return; } }
    const box = h('div', {}, skeleton(5));
    if (!match) { shell(empty('Page not found', 'Choose a section from the menu.', null, 'info'), 'Not found', hash); return; }
    if (match.perm && !A.can(match.perm)) { shell(empty('No access', 'Your role does not include this section. Ask an administrator above you if you need it.', null, 'shield'), match.title, hash); return; }
    shell(box, match.title, hash);
    document.title = match.title + ' · Administration';
    try { await match.render(box, params); } catch (e) { mount(box, errorBox(e, renderRoute)); }
  }
  window.addEventListener('hashchange', () => { if (A.me) renderRoute(); else boot(); });

  /* On phones, tables are shown as cards (admin.css). Each cell carries its column name so the card can label it. */
  const labelTable = (t) => {
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!heads.length) return;
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => { if (td.dataset.label === undefined) td.dataset.label = heads[i] || ''; }));
  };
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches('table.t')) labelTable(n); else n.querySelectorAll('table.t').forEach(labelTable);
      const t = n.closest && n.closest('table.t'); if (t) labelTable(t);
    }
  }).observe(document.body, { childList: true, subtree: true });

  async function boot() {
    if (!api.store.get()) { loginView(); return; }
    try {
      const [me, units] = await Promise.all([api.get('/me'), api.get('/admin/units').catch(() => ({ data: [] }))]);
      A.me = me.data; A.units = units.data;
      if (A.me.must_change_password) { mustChange(); return; }
      if (!A.me.permissions.length) { api.store.set(null); A.me = null; loginView('This account has no administration access. Members can use the member app.'); return; }
      if (A.can('finance.approve')) { try { A.pending = (await api.get('/admin/finance/pending-count')).data.pending; } catch (e) { A.pending = 0; } }
      if (A.can('content.approve')) { try { A.approvalsPending = (await api.get('/admin/submissions/pending-count')).data.count; } catch (e) { A.approvalsPending = 0; } }
      if (A.can('prayers.moderate')) { try { A.prayersPending = (await api.get('/admin/prayers/pending-count')).data.count; } catch (e) { A.prayersPending = 0; } }
      if (!location.hash || location.hash === '#/login') location.hash = '#/' + ((NAV.find((n) => A.can(n[3])) || NAV[0])[0].slice(2));
      renderRoute();
    } catch (e) { if (e.status === 401) loginView(); else mount(root, h('div', { style: 'padding:24px' }, errorBox(e, boot))); }
  }
  A.refreshPending = async () => { if (A.can('finance.approve')) { try { A.pending = (await api.get('/admin/finance/pending-count')).data.pending; } catch (e) { /* ignore */ } } };
  A.reload = renderRoute;

  /* ---------------- dashboard ---------------- */
  const monthsBack = (n) => Array.from({ length: n }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - (n - 1 - i)); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); });
  const mLabel = (ym) => new Date(ym + '-01T00:00').toLocaleDateString(undefined, { month: 'short' });

  A.route('/dashboard', { title: 'Overview', perm: 'reports.view', async render(box) {
    const d = (await api.get('/admin/reports/dashboard')).data; WF.setCurrency(d.currency);
    const f = d.finance, parts = [];
    const fig = (v, cap, cls) => h('div', {}, h('div', { class: 'fig ' + (cls || '') }, v), h('div', { class: 'cap' }, cap));
    parts.push(h('div', { class: 'ledger' }, fig(d.members.total, 'Registered members'), fig(d.members.active, 'Active members'), fig(d.members.inactive, 'Not active'), fig(d.events.upcoming, 'Upcoming events'),
      f ? fig(WF.money(f.net), 'Net funds recorded', f.net.startsWith('-') ? 'neg' : '') : null, f && A.can('finance.approve') ? fig(f.pending, 'Awaiting approval') : null));
    if (d.members.total === 0) parts.push(h('div', { class: 'panel' }, empty('No members yet', 'Add your first member or import a list to start the register.', h('a', { class: 'btn', href: '#/members' }, 'Go to members'), 'users')));
    const mm = monthsBack(12), joined = Object.fromEntries(d.members.joined_by_month.map((r) => [r.month, r.n]));
    const statusColors = { active: '#2f7a78', pending: '#b88a2e', inactive: '#7b6d8d', suspended: '#a4262c', deceased: '#5b4f57' };
    parts.push(h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'New members, last 12 months')), h('div', { class: 'panel-body' }, WF.barChart({ labels: mm.map(mLabel), series: [{ name: 'Joined', values: mm.map((m) => joined[m] || 0), color: '#4e1631' }], label: 'New members per month' }))),
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Membership by status')), h('div', { class: 'panel-body' }, WF.donut({ label: 'Members by status', center: d.members.total, items: d.members.by_status.map((s) => ({ label: WF.cap(s.status), value: Number(s.n), color: statusColors[s.status] })) })))));
    parts.push(h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Active members by section or district')), h('div', { class: 'panel-body' }, d.members.by_unit.length ? WF.hbars({ items: d.members.by_unit.map((u) => ({ label: u.name, value: Number(u.n) })), label: 'Active members by unit' }) : h('p', { class: 'muted' }, 'No active members yet.'))),
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Recent event attendance'), h('a', { href: '#/events', class: 'small' }, 'All events')), h('div', { class: 'panel-body' },
        d.events.recent.length ? WF.barChart({ labels: d.events.recent.slice().reverse().map((e) => e.title.length > 12 ? e.title.slice(0, 11) + '…' : e.title), series: [{ name: 'Registered', values: d.events.recent.slice().reverse().map((e) => Number(e.registered)), color: '#b88a2e' }, { name: 'Attended', values: d.events.recent.slice().reverse().map((e) => Number(e.attended)), color: '#4e1631' }], label: 'Registered and attended per event' }) : h('p', { class: 'muted' }, 'Past events will appear here with their attendance.')))));
    if (f) {
      const by = (rows, key, dir) => Object.fromEntries(rows.filter((r) => r.direction === dir).map((r) => [r[key], Number(r.total) / 100]));
      const inc = by(f.monthly, 'month', 'income'), exp = by(f.monthly, 'month', 'expense');
      const yrs = [...new Set(f.annual.map((r) => r.year))], yi = by(f.annual, 'year', 'income'), ye = by(f.annual, 'year', 'expense');
      parts.push(h('div', { class: 'ledger' }, fig(WF.money(f.income), 'Income recorded'), fig(WF.money(f.expense), 'Expenditure recorded'), d.contributions ? fig(WF.money(d.contributions.collected), 'Contributions collected') : null, d.contributions ? fig(WF.money(d.contributions.outstanding), d.contributions.overdue_count + ' overdue', 'neg') : null));
      parts.push(h('div', { class: 'cols' },
        h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Income and expenditure by month'), h('a', { href: '#/finance', class: 'small' }, 'Finance')), h('div', { class: 'panel-body' }, WF.barChart({ labels: mm.map(mLabel), series: [{ name: 'Income', values: mm.map((m) => inc[m] || 0), color: '#2f7a78' }, { name: 'Expenditure', values: mm.map((m) => exp[m] || 0), color: '#b88a2e' }], label: 'Monthly income and expenditure', fmt: (v) => WF.money(v) }))),
        h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Annual totals')), h('div', { class: 'panel-body' }, yrs.length ? WF.barChart({ labels: yrs, series: [{ name: 'Income', values: yrs.map((y) => yi[y] || 0), color: '#2f7a78' }, { name: 'Expenditure', values: yrs.map((y) => ye[y] || 0), color: '#b88a2e' }], label: 'Annual income and expenditure', fmt: (v) => WF.money(v) }) : h('p', { class: 'muted' }, 'Approved transactions will appear here.')))));
      const cats = f.by_category.map((c) => ({ label: c.category, value: Number(c.total) / 100, dir: c.direction }));
      parts.push(h('div', { class: 'cols' },
        h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Income by category')), h('div', { class: 'panel-body' }, cats.filter((c) => c.dir === 'income').length ? WF.hbars({ items: cats.filter((c) => c.dir === 'income'), label: 'Income by category', fmt: (v) => WF.money(v), color: '#2f7a78' }) : h('p', { class: 'muted' }, 'No approved income yet.'))),
        h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Expenditure by category')), h('div', { class: 'panel-body' }, cats.filter((c) => c.dir === 'expense').length ? WF.hbars({ items: cats.filter((c) => c.dir === 'expense'), label: 'Expenditure by category', fmt: (v) => WF.money(v), color: '#b88a2e' }) : h('p', { class: 'muted' }, 'No approved expenditure yet.')))));
    }
    mount(box, A.head('Overview', 'Figures cover the part of the organisation you administer. Financial figures include approved records only.'), h('div', { class: 'stack' }, parts));
  } });

  /* ---------------- members ---------------- */
  const MSTAT = ['pending', 'active', 'inactive', 'suspended', 'deceased'];
  A.route('/members', { title: 'Members', perm: 'members.view', async render(box) {
    const st = { q: '', status: '', unit_id: '', page: 1 };
    const q = input({ type: 'search', placeholder: 'Name, number, email or phone', 'aria-label': 'Search members' });
    const status = select([['', 'All statuses'], ...MSTAT.map((s) => [s, WF.cap(s)])], '', { 'aria-label': 'Status' });
    const unit = A.unitSelect('members.view', '', { all: 'Whole scope', attrs: { 'aria-label': 'Unit' } });
    const body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(6));
      try {
        const r = await api.get('/admin/members', st);
        if (!r.data.length) { mount(body, empty(st.q || st.status || st.unit_id ? 'No members match' : 'No members yet', st.q || st.status || st.unit_id ? 'Try a different search or clear the filters.' : 'Add the first member or import a list.', A.can('members.manage') && !st.q ? h('button', { class: 'btn', onclick: () => memberForm(null, load) }, 'Add member') : null, 'users')); return; }
        mount(body, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Member', 'Number', 'Section', 'Status', 'Contact'].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.data.map((m) => h('tr', {}, h('td', {}, h('div', { class: 'row', style: 'gap:10px;flex-wrap:nowrap' }, A.avatar(A.name(m), m.photo_attachment_id), h('a', { class: 'rowlink', href: '#/members', onclick: (e) => { e.preventDefault(); memberDetail(m.id, load); } }, A.name(m)))),
            h('td', { class: 'num' }, m.membership_number), h('td', {}, m.unit_name), h('td', {}, badge(m.status)), h('td', { class: 'small' }, m.email || m.phone || '-')))))), pager(r.meta, (p) => { st.page = p; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    const apply = debounce(() => { st.q = q.value; st.status = status.value; st.unit_id = unit.value; st.page = 1; load(); });
    [q, status, unit].forEach((el) => el.addEventListener(el === q ? 'input' : 'change', apply));
    const acts = [];
    if (A.can('members.export')) acts.push(h('button', { class: 'btn secondary', onclick: (e) => busy(e.currentTarget, () => api.download('/admin/members/export', st, 'members.csv').catch((x) => toast(x.message, 'error'))) }, icon('download', 18), 'Export CSV'));
    if (A.can('members.import')) acts.push(h('button', { class: 'btn secondary', onclick: () => importForm(load) }, 'Import CSV'));
    if (A.can('members.manage')) acts.push(h('button', { class: 'btn', onclick: () => memberForm(null, load) }, icon('plus', 18), 'Add member'));
    mount(box, A.head('Members', 'Everyone registered in your part of the organisation.', acts),
      h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field grow' }, h('label', {}, 'Search'), q), h('div', { class: 'field' }, h('label', {}, 'Status'), status), h('div', { class: 'field' }, h('label', {}, 'Section or district'), unit)), body));
    load();
  } });

  function memberForm(m, done) {
    const f = { first_name: input({ value: m ? m.first_name : '' }), last_name: input({ value: m ? m.last_name : '' }), email: input({ type: 'email', value: m ? m.email || '' : '' }), phone: input({ type: 'tel', value: m ? m.phone || '' : '' }),
      dob: input({ type: 'date', value: m ? m.dob || '' : '' }), address: input({ value: m ? m.address || '' : '' }), org_unit_id: A.unitSelect('members.manage', m ? m.org_unit_id : ''), status: select(MSTAT.map((s) => [s, WF.cap(s)]), m ? m.status : 'active') };
    const fl = [['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email'], ['phone', 'Phone'], ['dob', 'Date of birth'], ['address', 'Address'], ['org_unit_id', 'Section or district'], ['status', 'Membership status']].map(([k, l]) => { const w = field(l, f[k]); w.dataset.name = k; return w; });
    const form = h('form', { class: 'form-grid', novalidate: true }, fl);
    modal({ title: m ? 'Edit member' : 'Add member', body: form, actions: (close) => [h('button', { class: 'btn secondary', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => {
      const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value === '' ? null : el.value])); body.org_unit_id = Number(body.org_unit_id) || null; if (!m) { delete body.dob; if (!f.dob.value) delete body.dob; Object.keys(body).forEach((k) => body[k] === null && delete body[k]); }
      try { m ? await api.patch('/admin/members/' + m.id, body) : await api.post('/admin/members', body); toast(m ? 'Member saved.' : 'Member added.'); close(); done(); } catch (ex) { A.formErrors(form, ex); } }); } }, m ? 'Save changes' : 'Add member')] });
  }

  async function memberDetail(id, done) {
    const m = (await api.get('/admin/members/' + id)).data;
    const photo = A.avatar(A.name(m), m.photo_attachment_id, 'lg');
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg', class: 'sr-only', id: 'ph' + id, onchange: async () => { if (!file.files[0]) return; const fd = new FormData(); fd.append('photo', file.files[0]); try { await api.upload('/admin/members/' + id + '/photo', fd); toast('Photo updated.'); box.close(); done(); } catch (e) { toast(e.message, 'error'); } } });
    const dl = h('dl', { class: 'kv' }, h('dt', {}, 'Number'), h('dd', {}, m.membership_number), h('dt', {}, 'Section'), h('dd', {}, m.unit_name), h('dt', {}, 'Status'), h('dd', {}, badge(m.status)), h('dt', {}, 'Email'), h('dd', {}, m.email || '-'), h('dt', {}, 'Phone'), h('dd', {}, m.phone || '-'), h('dt', {}, 'Joined'), h('dd', {}, WF.date(m.joined_on)), h('dt', {}, 'Sign-in account'), h('dd', {}, m.user_id ? 'Yes' : 'No account'));
    const box = modal({ title: A.name(m), wide: true, body: h('div', { class: 'stack' }, h('div', { class: 'row', style: 'gap:18px;align-items:flex-start' }, photo, dl),
      A.can('members.manage') ? h('div', { class: 'row' }, h('label', { class: 'btn secondary sm', for: 'ph' + id, tabindex: '0' }, 'Change photo'), file) : null),
      actions: (close) => A.can('members.manage') ? [
        h('button', { class: 'btn ghost', style: 'margin-right:auto;color:var(--bad)', onclick: () => confirmDialog({ title: 'Delete ' + A.name(m) + '?', message: 'This removes the member' + (m.user_id ? ' and their sign-in account' : '') + ' for good. Their name and contact details are erased; any payments they made stay on the books without their name. This cannot be undone.', confirmLabel: 'Delete member', danger: true, onConfirm: async () => { try { await api.del('/admin/members/' + id); toast('Member deleted.'); close(); done(); } catch (e) { toast(e.message, 'error'); } } }) }, 'Delete'),
        h('button', { class: 'btn secondary', onclick: () => confirmDialog({ title: 'Issue a new card?', message: 'The current QR code will stop working. The member sees the new card straight away.', confirmLabel: 'Issue new card', onConfirm: async () => { await api.post('/admin/members/' + id + '/card/reissue'); toast('New card issued.'); } }) }, 'Reissue card'),
        h('button', { class: 'btn', onclick: () => { close(); memberForm(m, done); } }, 'Edit member')] : [h('button', { class: 'btn secondary', onclick: close }, 'Close')] });
    box.box.querySelector('.stack').prepend(h('span'));
  }

  function importForm(done) {
    const file = h('input', { type: 'file', accept: '.csv,text/csv', class: 'input' }); const out = h('div');
    const codes = A.unitsFor('members.import').filter((u) => u.status !== 'inactive');
    const sample = () => {
      const c = (codes.find((u) => !A.units.some((x) => x.parent_id === u.id)) || codes[0] || { code: 'BRANCHCODE' }).code;
      const q = (v) => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      const rows = [['first_name', 'last_name', 'email', 'phone', 'unit_code', 'status'],
        ['Example', 'Member', 'example.member@example.com', '+263 77 000 0000', c, 'active'],
        ['Second', 'Example', '', '', c, 'pending']];
      const blob = new Blob(['\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
      const a = h('a', { href: URL.createObjectURL(blob), download: 'members-import-sample.csv' }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const codeList = codes.length ? h('details', {}, h('summary', {}, 'Section and district codes you can use (' + codes.length + ')'), h('ul', { class: 'small' }, codes.map((u) => h('li', {}, h('b', {}, u.code), ' · ' + u.name)))) : null;
    modal({ title: 'Import members', body: [
      h('ol', { class: 'stack', style: 'padding-left:20px;margin:0 0 12px' },
        h('li', {}, 'Download the sample file and open it in Excel or Google Sheets.'),
        h('li', {}, 'Replace the two example rows with your members, one per row. Keep the first row (the column names) as it is.'),
        h('li', {}, h('b', {}, 'first_name, last_name, unit_code'), ' are required. ', h('b', {}, 'email, phone, status'), ' are optional. Status is active, pending, inactive or suspended; leave it empty for active.'),
        h('li', {}, 'Save as CSV, then choose the file below and click Import. If any row has a problem, nothing is imported and you see which lines to fix.')),
      h('p', {}, h('button', { class: 'btn secondary sm', type: 'button', onclick: sample }, icon('download', 16), 'Download sample CSV')),
      codeList, WF.field('CSV file', file), out],
      actions: (close) => [h('button', { class: 'btn secondary', onclick: close }, 'Close'), h('button', { class: 'btn', onclick: async (e) => { if (!file.files[0]) { out.replaceChildren(h('div', { class: 'alert error' }, 'Choose a CSV file first.')); return; } await busy(e.currentTarget, async () => {
        const fd = new FormData(); fd.append('file', file.files[0]);
        try { const r = await api.upload('/admin/members/import', fd); toast(r.data.imported + ' members imported.'); close(); done(); }
        catch (ex) { const rows = ex.errors && ex.errors.rows; out.replaceChildren(h('div', { class: 'alert error' }, ex.message, rows ? h('ul', {}, rows.slice(0, 10).map((r) => h('li', {}, 'Line ' + r.line + ': ' + Object.values(r.errors).flat().join(' ')))) : null)); } }); } }, 'Import')] });
  }

  A.memberDetail = memberDetail;
  boot();
})();
