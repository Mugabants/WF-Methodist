/* Member app (mobile-first). Talks to the same API as the administration dashboard. */
(function () {
  'use strict';
  const { h, mount, icon, badge, toast, modal, confirmDialog, busy, field, input, select, empty, skeleton, errorBox, pager } = WF;
  const root = document.getElementById('root');
  const S = { me: null, unread: 0 };
  const api = WF.createApi(localStorage, 'wf_member', () => { S.me = null; if (!/^#\/(login|register|forgot|reset|verify|guest)/.test(location.hash)) location.hash = '#/login'; });
  const named = (n, f) => { f.dataset.name = n; return f; };
  const showErr = (form, e) => { if (e.status === 422) WF.showErrors(form, e.errors); else toast(e.message, 'error'); };
  const CATS = ['general', 'spiritual', 'events', 'finance', 'training', 'news'];
  const first = () => (S.me && S.me.member ? S.me.member.first_name : (S.me ? S.me.full_name.split(' ')[0] : ''));

  /* ---------------- routes ---------------- */
  const routes = [];
  const route = (p, def) => routes.push({ re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), ...def });
  function frame(title, content, opts = {}) {
    document.body.classList.toggle('m-wide', !!opts.wide); // dashboard-style pages use more of a large screen
    const cur = location.hash.split('?')[0];
    const tab = (href, label, ic) => h('a', { href, 'aria-current': cur === href || (href !== '#/home' && cur.startsWith(href + '/')) ? 'page' : null }, icon(ic, 22), label);
    document.title = title + ' · WFMUCW';
    mount(root,
      h('header', { class: 'm-top' }, opts.back ? h('button', { class: 'back', 'aria-label': 'Back', onclick: () => (history.length > 1 ? history.back() : (location.hash = opts.back)) }, icon('back', 22)) : null, h('h1', {}, title),
        h('a', { class: 'icon-btn', href: '#/notifications', 'aria-label': 'Notifications' + (S.unread ? ', ' + S.unread + ' unread' : '') }, icon('bell', 22), S.unread ? h('span', { class: 'dot', 'aria-hidden': 'true' }, S.unread > 9 ? '9+' : S.unread) : null),
        accountMenu()),
      h('main', { class: 'm-main', id: 'main', tabindex: '-1' }, content),
      h('nav', { class: 'm-nav', 'aria-label': 'Main' }, h('span', { class: 'm-logo', 'aria-hidden': 'true' }, 'WF'), tab('#/home', 'Home', 'home'), tab('#/news', 'News', 'megaphone'), tab('#/events', 'Events', 'calendar'), tab('#/card', 'My card', 'card'), tab('#/more', 'More', 'menu')));
    window.scrollTo(0, 0);
    return document.getElementById('main');
  }

  function accountMenu() {
    const name = S.me.member ? S.me.member.first_name + ' ' + S.me.member.last_name : S.me.full_name;
    const av = h('span', { class: 'avatar', 'aria-hidden': 'true', style: 'width:30px;height:30px;font-size:.75rem' }, name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase());
    return WF.menu(av, 'Account menu', h('div', { class: 'who' }, h('b', {}, name), h('span', { class: 'muted' }, S.me.email)),
      [['My profile', 'user', '#/profile'], ['Sign out', 'logout', signOut, 'signout']]);
  }

  async function render() {
    const hash = location.hash || '#/home';
    const path = hash.slice(1).split('?')[0];
    if (/^\/(login|register|forgot|reset)/.test(path)) { if (S.me) { location.hash = '#/home'; return; } return authView(path.slice(1)); }
    const pub = path.match(/^\/verify\/([a-f0-9]{32})$/);
    if (pub) return verifyView(pub[1]);
    if (/^\/guest(\/|$)/.test(path)) return guestView(path);
    if (!S.me) { if (!api.store.get()) { if (!location.hash && !matchMedia('(display-mode: standalone)').matches) { location.replace('/'); return; } location.hash = '#/login'; return; } try { S.me = (await api.get('/me')).data; } catch (e) { api.store.set(null); location.hash = '#/login'; return; } }
    if (S.me.must_change_password) return mustChange();
    refreshUnread();
    let m = null, params = {};
    for (const r of routes) { const x = r.re.exec(path); if (x) { m = r; params = x.groups || {}; break; } }
    if (!m) { location.hash = '#/home'; return; }
    const box = frame(m.title, skeleton(4), { back: m.back, wide: m.wide });
    try { await m.render(box, params); } catch (e) { mount(box, errorBox(e, render)); }
  }
  async function refreshUnread() { try { const r = await api.get('/notifications', { per_page: 1 }); const n = r.meta.unread; if (n !== S.unread) { S.unread = n; const b = document.querySelector('.m-top .icon-btn'); if (b) { b.querySelector('.dot') && b.querySelector('.dot').remove(); if (n) b.appendChild(h('span', { class: 'dot', 'aria-hidden': 'true' }, n > 9 ? '9+' : n)); } } } catch (e) { /* ignore */ } }
  window.addEventListener('hashchange', render);

  /* ---------------- sign in / register / reset ---------------- */
  async function authView(kind) {
    const err = h('div', { role: 'alert' });
    let body;
    if (kind === 'login') {
      const email = input({ type: 'email', autocomplete: 'username', required: true }), pw = WF.password({ autocomplete: 'current-password', required: true });
      body = h('form', { novalidate: true, onsubmit: async (e) => { e.preventDefault(); err.replaceChildren(); await busy(e.currentTarget.querySelector('button[type=submit]'), async () => { try { const r = await api.post('/auth/login', { email: email.value, password: pw.value, client: 'mobile', device_name: navigator.platform || 'browser' }); if (r.data.user.is_admin && !installed() && !wantsMemberApp) { await openAdmin(email.value, pw.value, r.data.token); return; } api.store.set(r.data.token); S.me = r.data.user; location.hash = '#/home'; } catch (x) { err.replaceChildren(h('div', { class: 'alert error' }, x.message)); } }); } },
        err, field('Email', email), field('Password', pw), h('button', { class: 'btn block', type: 'submit' }, 'Sign in'),
        h('div', { class: 'auth-foot' }, h('p', {}, h('a', { href: '#/forgot' }, 'Forgot your password?')), h('p', {}, 'No account yet? ', h('a', { href: '#/register' }, 'Create one'))),
        h('a', { class: 'btn secondary block', href: '#/guest/news', style: 'margin-top:16px' }, 'Continue without signing in'),
        h('p', { class: 'small muted', style: 'text-align:center;margin:8px auto 0' }, 'See public news, events and documents, and sign up for events.'));
    } else if (kind === 'register') {
      let units = []; try { units = (await api.get('/public/units')).data; } catch (e) { /* shown below */ }
      const f = { first_name: input({ autocomplete: 'given-name' }), last_name: input({ autocomplete: 'family-name' }), email: input({ type: 'email', autocomplete: 'email' }), phone: input({ type: 'tel', autocomplete: 'tel' }), password: WF.password({ autocomplete: 'new-password' }), unit: select([['', 'I am not sure yet'], ...units.map((u) => [u.id, u.name + (u.parent_name ? ' (' + u.parent_name + ')' : '')])], '') };
      body = h('form', { novalidate: true, onsubmit: async (e) => { e.preventDefault(); err.replaceChildren(); const fm = e.currentTarget; await busy(fm.querySelector('button[type=submit]'), async () => { try { const r = await api.post('/auth/register', { first_name: f.first_name.value, last_name: f.last_name.value, email: f.email.value, phone: f.phone.value || null, password: f.password.value, unit_id: Number(f.unit.value) || null, client: 'mobile' }); api.store.set(r.data.token); S.me = r.data.user; toast(f.unit.value ? 'Welcome! Your section leader will confirm your membership.' : 'Welcome! An administrator will add you to your section and confirm your membership.'); location.hash = '#/home'; } catch (x) { showErr(fm, x); } }); } },
        err, !units.length ? h('div', { class: 'alert warn' }, 'No sections are available yet. Please ask your leader to add your section.') : null,
        named('first_name', field('First name', f.first_name)), named('last_name', field('Last name', f.last_name)), named('email', field('Email', f.email)), named('phone', field('Phone (optional)', f.phone)), named('unit_id', field('Section (optional)', f.unit, { hint: 'Leave this if you are not sure. An administrator can add you to your section later.' })),
        named('password', field('Password', f.password, { hint: 'At least 8 characters, with letters and numbers.' })), h('button', { class: 'btn block', type: 'submit' }, 'Create account'), h('div', { class: 'auth-foot' }, h('p', {}, 'Already registered? ', h('a', { href: '#/login' }, 'Sign in'))));
    } else if (kind === 'forgot') {
      const email = input({ type: 'email', autocomplete: 'username' });
      body = h('form', { onsubmit: async (e) => { e.preventDefault(); await busy(e.currentTarget.querySelector('button'), async () => { try { await api.post('/auth/forgot-password', { email: email.value }); err.replaceChildren(h('div', { class: 'alert ok' }, 'If an account exists for that email, a reset link has been sent. It works for one hour.')); } catch (x) { err.replaceChildren(h('div', { class: 'alert error' }, x.message)); } }); } },
        err, field('Email', email), h('button', { class: 'btn block', type: 'submit' }, 'Send reset link'), h('div', { class: 'auth-foot' }, h('p', {}, h('a', { href: '#/login' }, 'Back to sign in'))));
    } else {
      const token = new URLSearchParams(location.hash.split('?')[1] || '').get('token') || '', pw = WF.password({ autocomplete: 'new-password' });
      body = h('form', { onsubmit: async (e) => { e.preventDefault(); const fm = e.currentTarget; await busy(fm.querySelector('button'), async () => { try { await api.post('/auth/reset-password', { token, password: pw.value }); toast('Password updated. Please sign in.'); location.hash = '#/login'; } catch (x) { if (x.status === 422 && !x.errors.password) err.replaceChildren(h('div', { class: 'alert error' }, x.message)); else showErr(fm, x); } }); } },
        err, named('password', field('New password', pw, { hint: 'At least 8 characters, with letters and numbers.' })), h('button', { class: 'btn block', type: 'submit' }, 'Save new password'));
    }
    const titles = { login: ['Sign in', 'Member app'], register: ['Create an account', 'A leader at your section confirms new memberships.'], forgot: ['Reset your password', 'We will email you a link to choose a new one.'], reset: ['Choose a new password', ''] };
    document.title = titles[kind][0] + ' · WFMUCW';
    authPage(titles[kind][0], titles[kind][1], body);
  }
  function authPage(title, lead, body) {
    mount(root, h('main', { class: 'auth', id: 'main', tabindex: '-1' }, h('div', { class: 'auth-card' }, WF.brandMark(), h('h1', {}, title), lead ? h('p', { class: 'lead' }, lead) : null, body)));
  }
  function mustChange() {
    const cur = WF.password({ autocomplete: 'current-password' }), nw = WF.password({ autocomplete: 'new-password' });
    const fm = h('form', { onsubmit: async (e) => { e.preventDefault(); await busy(fm.querySelector('button'), async () => { try { await api.post('/me/password', { current_password: cur.value, password: nw.value }); S.me = null; toast('Password changed.'); render(); } catch (x) { showErr(fm, x); } }); } }, named('current_password', field('Temporary password', cur)), named('password', field('New password', nw)), h('button', { class: 'btn block', type: 'submit' }, 'Save'));
    authPage('Choose your own password', 'Your account uses a temporary password. Set your own to continue.', [fm, h('div', { class: 'auth-foot' }, h('button', { class: 'btn ghost sm', onclick: signOut }, 'Sign out'))]);
  }

  /* ---------------- public card verification ---------------- */
  async function verifyView(token) {
    let body;
    try {
      const r = (await api.get('/public/verify/' + token)).data;
      if (!r.status) throw new Error('unknown');
      const ok = r.valid;
      body = h('div', { class: 'vfy' }, h('div', { class: 'big' + (ok ? '' : ' bad') }, icon(ok ? 'check' : 'x', 32)), h('h2', {}, ok ? 'Valid member' : 'Membership not active'), h('p', { style: 'font-size:1.15rem;font-weight:600;margin:0 auto 4px' }, r.name), h('p', { class: 'muted', style: 'margin:0 auto' }, r.unit || r.unit_name), h('p', {}, badge(r.status)));
    } catch (e) { body = h('div', { class: 'vfy' }, h('div', { class: 'big bad' }, icon('x', 32)), h('h2', {}, 'Card not recognised'), h('p', { class: 'muted', style: 'margin:0 auto' }, 'This code is not a valid, current membership card.')); }
    document.title = 'Membership check · WFMUCW';
    authPage('Membership check', 'Shows only first name, surname initial, section and status.', body);
  }

  /* ---------------- home ---------------- */
  const evDate = (s) => { const d = WF.parseDate(s); return h('div', { class: 'datebox', 'aria-hidden': 'true' }, h('b', {}, d.getDate()), h('span', {}, d.toLocaleDateString(undefined, { month: 'short' }))); };
  const annItem = (a) => h('a', { class: 'item', href: '#/news/' + a.id }, h('span', { class: 'unread' + (a.read_at ? ' read' : ''), title: a.read_at ? '' : 'Unread' }), h('div', {}, h('h4', {}, a.priority === 'urgent' ? h('span', { class: 'badge bad', style: 'margin-right:6px' }, 'Urgent') : null, a.title), h('p', {}, a.body), h('div', { class: 'small muted', style: 'margin-top:4px' }, WF.cap(a.category) + ' · ' + WF.ago(a.published_at))));
  const evItem = (e) => h('a', { class: 'item', href: '#/events' }, evDate(e.starts_at), h('div', {}, h('h4', {}, e.title), h('p', {}, WF.dateTime(e.starts_at) + (e.location ? ' · ' + e.location : '')), e.my_status === 'registered' ? h('span', { class: 'badge ok', style: 'margin-top:4px' }, 'You are registered') : null));

  /* ---------------- without signing in: public news, events and documents ---------------- */
  const G = {
    unit: () => localStorage.getItem('wf_guest_unit') || '',
    setUnit: (v) => (v ? localStorage.setItem('wf_guest_unit', v) : localStorage.removeItem('wf_guest_unit')),
    signups: () => { try { return JSON.parse(localStorage.getItem('wf_guest_signups') || '[]'); } catch (e) { return []; } },
    saveSignups: (l) => localStorage.setItem('wf_guest_signups', JSON.stringify(l.slice(-30))),
    units: null,
  };
  const guestRoutes = [];
  const guestRoute = (p, def) => guestRoutes.push({ re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), ...def });
  function guestFrame(title, content, opts = {}) {
    const cur = location.hash.split('?')[0];
    const tab = (href, label, ic) => h('a', { href, 'aria-current': cur === href || cur.startsWith(href + '/') ? 'page' : null }, icon(ic, 22), label);
    document.title = title + ' · WFMUCW';
    mount(root,
      h('header', { class: 'm-top' }, opts.back ? h('button', { class: 'back', 'aria-label': 'Back', onclick: () => (history.length > 1 ? history.back() : (location.hash = opts.back)) }, icon('back', 22)) : null, h('h1', {}, title),
        h('a', { class: 'btn secondary sm', href: '#/login' }, 'Sign in')),
      h('main', { class: 'm-main', id: 'main', tabindex: '-1' }, content),
      h('nav', { class: 'm-nav three', 'aria-label': 'Main' }, tab('#/guest/news', 'News', 'megaphone'), tab('#/guest/events', 'Events', 'calendar'), tab('#/guest/documents', 'Documents', 'file')));
    window.scrollTo(0, 0);
    return document.getElementById('main');
  }
  async function guestView(path) {
    if (path === '/guest' || path === '/guest/') { location.replace('#/guest/news'); return; }
    let m = null, params = {};
    for (const r of guestRoutes) { const x = r.re.exec(path); if (x) { m = r; params = x.groups || {}; break; } }
    if (!m) { location.hash = '#/guest/news'; return; }
    const box = guestFrame(m.title, skeleton(4), { back: m.back });
    try { await m.render(box, params); } catch (e) { mount(box, errorBox(e, render)); }
  }
  /** Branch picker shared by the three lists. Everyone sees items addressed to the whole organisation. */
  async function branchPicker(onChange) {
    if (!G.units) { try { G.units = (await api.get('/public/units')).data; } catch (e) { G.units = []; } }
    const sel = select([['', 'All sections'], ...G.units.map((u) => [u.id, u.name + (u.parent_name ? ' (' + u.parent_name + ')' : '')])], G.unit(), { 'aria-label': 'Section' });
    sel.addEventListener('change', () => { G.setUnit(sel.value); onChange(); });
    return h('div', { class: 'field', style: 'margin:0 0 12px' }, h('label', {}, 'Your section'), sel);
  }
  const guestNote = () => h('p', { class: 'small muted', style: 'margin:4px 0 0' }, 'Showing items your section has made public. ', h('a', { href: '#/login' }, 'Sign in'), ' to see everything for members.');

  guestRoute('/guest/news', { title: 'News', async render(box) {
    const list = h('div', { class: 'card-m' }), st = { page: 1 };
    async function load() {
      mount(list, skeleton(3));
      try {
        const r = await api.get('/public/news', { unit_id: G.unit() || undefined, page: st.page });
        mount(list, r.data.length ? [r.data.map((a) => h('a', { class: 'item', href: '#/guest/news/' + a.id }, h('div', {}, h('h4', {}, a.priority === 'urgent' ? h('span', { class: 'badge bad', style: 'margin-right:6px' }, 'Urgent') : null, a.title), h('p', {}, a.body), h('div', { class: 'small muted', style: 'margin-top:4px' }, (a.audience || '') + ' · ' + WF.ago(a.published_at))))), pager(r.meta, (p) => { st.page = p; load(); })]
          : empty('No public news', 'Nothing has been shared publicly for this section yet.', null, 'megaphone'));
      } catch (e) { mount(list, errorBox(e, load)); }
    }
    mount(box, await branchPicker(() => { st.page = 1; load(); }), list, guestNote()); load();
  } });
  guestRoute('/guest/news/:id', { title: 'News', back: '#/guest/news', async render(box, p) {
    const a = (await api.get('/public/news/' + p.id)).data;
    mount(box, h('article', { class: 'card-m' }, h('h2', { style: 'margin-top:0' }, a.title), h('div', { class: 'small muted' }, WF.cap(a.category) + ' · ' + WF.dateTime(a.published_at)),
      h('p', { style: 'white-space:pre-wrap;margin-top:12px' }, a.body),
      a.attachments.length ? h('div', { class: 'stack', style: 'margin-top:12px' }, a.attachments.map((f) => h('a', { class: 'btn secondary sm', href: '/api/v1/public/news/' + a.id + '/files/' + f.id, download: f.original_name }, icon('download', 16), f.original_name + ' (' + WF.bytes(f.size) + ')'))) : null));
  } });

  guestRoute('/guest/events', { title: 'Events', async render(box) {
    const list = h('div');
    async function load() {
      mount(list, skeleton(3));
      try {
        const r = (await api.get('/public/events', { unit_id: G.unit() || undefined })).data;
        const mine = new Set(G.signups().map((s) => String(s.event_id)));
        mount(list, r.length ? r.map((e) => h('a', { class: 'card-m item', href: '#/guest/events/' + e.id, style: 'display:flex;text-decoration:none;color:inherit' }, evDate(e.starts_at),
          h('div', { class: 'grow' }, h('h4', {}, e.title), h('p', {}, WF.dateTime(e.starts_at) + (e.location ? ' · ' + e.location : '')),
            h('div', { style: 'margin-top:4px' }, e.status === 'cancelled' ? h('span', { class: 'badge bad' }, 'Cancelled') : mine.has(String(e.id)) ? h('span', { class: 'badge ok' }, 'Signed up on this device') : e.places_left === 0 ? h('span', { class: 'badge warn' }, 'Full') : e.places_left !== null ? h('span', { class: 'small muted' }, e.places_left + ' places left') : null))))
          : h('div', { class: 'card-m' }, empty('No public events', 'Nothing has been opened to the public for this section yet.', null, 'calendar')));
      } catch (e) { mount(list, errorBox(e, load)); }
    }
    mount(box, await branchPicker(load), list, guestNote()); load();
  } });
  guestRoute('/guest/events/:id', { title: 'Event', back: '#/guest/events', async render(box, p) {
    const e = (await api.get('/public/events/' + p.id)).data;
    const mine = G.signups().filter((s) => String(s.event_id) === String(e.id));
    const info = h('article', { class: 'card-m' }, h('div', { class: 'row', style: 'flex-wrap:nowrap;align-items:flex-start' }, evDate(e.starts_at), h('div', {}, h('h2', { style: 'margin:0' }, e.title),
      h('div', { class: 'small muted' }, WF.dateTime(e.starts_at) + ' to ' + WF.time(e.ends_at)), e.location ? h('div', { class: 'small muted' }, e.location) : null)),
      e.description ? h('p', { style: 'white-space:pre-wrap;margin-top:12px' }, e.description) : null,
      e.places_left !== null && e.status !== 'cancelled' ? h('p', { class: 'small muted' }, e.places_left ? e.places_left + ' places left' : 'This event is full.') : null);
    let action;
    if (e.status === 'cancelled') action = h('div', { class: 'alert warn' }, 'This event has been cancelled.');
    else if (mine.length) action = h('div', { class: 'card-m' }, h('div', { class: 'alert ok', style: 'margin-top:0' }, 'You signed up on this device as ' + mine[0].name + '.'), h('a', { class: 'btn secondary', href: '#/guest/cancel/' + mine[0].token }, 'Cancel my place'));
    else if (e.places_left === 0) action = null;
    else {
      const f = { full_name: input({ autocomplete: 'name', maxlength: 120 }), email: input({ type: 'email', autocomplete: 'email' }), phone: input({ type: 'tel', autocomplete: 'tel', maxlength: 40 }) };
      const fm = h('form', { novalidate: true, onsubmit: (ev) => ev.preventDefault() }, h('h3', { style: 'margin-top:0' }, 'Sign up'),
        named('full_name', field('Your name', f.full_name)), named('email', field('Email', f.email)), named('phone', field('Phone', f.phone, { hint: 'Give an email or a phone number, or both, so the organisers can reach you.' })),
        h('button', { class: 'btn block', type: 'submit', onclick: (ev) => busy(ev.currentTarget, async () => {
          try {
            const r = await api.post('/public/events/' + e.id + '/register', { full_name: f.full_name.value, email: f.email.value || null, phone: f.phone.value || null });
            G.saveSignups([...G.signups(), { event_id: e.id, title: e.title, starts_at: e.starts_at, name: f.full_name.value, token: r.data.cancel_token }]);
            const link = location.origin + location.pathname + '#/guest/cancel/' + r.data.cancel_token;
            mount(action, h('div', { class: 'card-m' }, h('div', { class: 'alert ok', style: 'margin-top:0' }, 'You are signed up for ' + e.title + '.'),
              h('p', { class: 'small' }, 'If you need to cancel, use this link. It is saved on this device, but keep a copy if you might use another phone.'),
              h('div', { class: 'row', style: 'flex-wrap:nowrap' }, h('input', { class: 'input', readonly: true, value: link, 'aria-label': 'Cancellation link', onfocus: (x) => x.target.select() }),
                h('button', { class: 'btn secondary sm', type: 'button', onclick: () => navigator.clipboard.writeText(link).then(() => toast('Link copied.'), () => toast('Copy the link by hand.', 'error')) }, 'Copy'))));
          } catch (x) { showErr(fm, x); }
        }) }, 'Sign up'));
      action = h('div', { class: 'card-m' }, fm);
    }
    action = action || h('div');
    mount(box, info, action);
  } });
  guestRoute('/guest/cancel/:token', { title: 'Cancel sign-up', back: '#/guest/events', async render(box, p) {
    const g = (await api.get('/public/registrations/' + p.token)).data;
    const done = () => { G.saveSignups(G.signups().filter((s) => s.token !== p.token)); };
    if (g.status === 'cancelled') { done(); mount(box, h('div', { class: 'card-m' }, h('h2', { style: 'margin-top:0' }, g.title), h('p', {}, 'This sign-up has been cancelled.'), h('a', { class: 'btn secondary', href: '#/guest/events' }, 'Back to events'))); return; }
    mount(box, h('div', { class: 'card-m' }, h('h2', { style: 'margin-top:0' }, g.title), h('p', { class: 'muted' }, WF.dateTime(g.starts_at)), h('p', {}, 'Cancel your place at this event? Your place will be given to someone else.'),
      h('button', { class: 'btn danger', onclick: (ev) => busy(ev.currentTarget, async () => { try { await api.del('/public/registrations/' + p.token); done(); toast('Your place has been cancelled.'); location.hash = '#/guest/events'; } catch (x) { toast(x.message, 'error'); } }) }, 'Cancel my place')));
  } });

  guestRoute('/guest/documents', { title: 'Documents', async render(box) {
    const list = h('div', { class: 'card-m' }), st = { page: 1 };
    async function load() {
      mount(list, skeleton(3));
      try {
        const r = await api.get('/public/documents', { unit_id: G.unit() || undefined, page: st.page });
        mount(list, r.data.length ? [r.data.map((d) => h('a', { class: 'item', href: '/api/v1/public/documents/' + d.id + '/file', download: d.original_name }, h('span', { class: 'avatar', 'aria-hidden': 'true', style: 'border-radius:6px' }, icon('file', 18)),
          h('div', { class: 'grow' }, h('h4', {}, d.title), d.description ? h('p', {}, d.description) : null, h('div', { class: 'small muted', style: 'margin-top:4px' }, d.category + ' · ' + d.unit_name + ' · ' + WF.bytes(d.size))), icon('download', 18))), pager(r.meta, (p) => { st.page = p; load(); })]
          : empty('No public documents', 'Nothing has been shared publicly for this section yet.', null, 'file'));
      } catch (e) { mount(list, errorBox(e, load)); }
    }
    mount(box, await branchPicker(() => { st.page = 1; load(); }), list, guestNote()); load();
  } });

  route('/home', { title: 'Home', wide: true, async render(box) {
    // The side panels are extras: if one fails to load, Home still shows the rest.
    const got = (x) => (x.status === 'fulfilled' ? x.value.data : null);
    const [feedR, evR, cardR, prayR, docR] = await Promise.allSettled([api.get('/feed', { per_page: 3 }), api.get('/events', { per_page: 3 }), api.get('/me/card'), api.get('/prayers', { per_page: 2 }), api.get('/documents', { per_page: 3 })]);
    if (feedR.status === 'rejected') throw feedR.reason;
    const feed = got(feedR), events = got(evR) || [], card = got(cardR), prayers = got(prayR), docs = got(docR);
    const m = S.me.member, pending = m && m.status !== 'active';
    const nextReg = events.find((e) => e.my_status === 'registered');
    const action = (href, label, ic) => h('a', { class: 'qa', href }, h('span', { class: 'qa-ico' }, icon(ic, 22)), h('span', {}, label));
    const panel = (title, href, linkText, ...body) => h('section', { class: 'card-m' }, h('div', { class: 'sec-head' }, h('h3', {}, title), href ? h('a', { href }, linkText) : null), body);
    const memberPanel = card ? h('a', { class: 'card-m mini-card', href: '#/card', 'aria-label': 'Open my membership card' },
      h('span', { class: 'mini-logo', 'aria-hidden': 'true' }, 'WF'),
      h('div', { class: 'grow' }, h('div', { class: 'mini-label' }, 'Membership card'), h('b', {}, card.membership_number || 'Number pending'), h('div', { class: 'small' }, card.unit_name || '')),
      h('span', { class: 'badge ' + (card.status === 'active' ? 'ok' : '') }, WF.cap(card.status))) : null;
    const prayerPanel = prayers ? panel('Prayer requests', '#/prayers', 'Pray with others', prayers.length
      ? prayers.map((pr) => h('a', { class: 'item', href: '#/prayers' }, icon('heart', 20), h('div', { class: 'grow' }, h('p', { class: 'clamp2' }, pr.body), h('span', { class: 'small muted' }, (pr.author || 'Anonymous') + ' · ' + (pr.prayed_count === 1 ? '1 prayed' : pr.prayed_count + ' prayed')))))
      : h('p', { class: 'small muted', style: 'margin:8px 0 4px' }, 'No requests yet. ', h('a', { href: '#/prayers' }, 'Share one'), ' and your section can pray with you.')) : null;
    const docPanel = docs && docs.length ? panel('Recent documents', '#/documents', 'All documents', docs.map((d) => h('a', { class: 'item', href: '#/documents' }, icon('file', 20), h('div', { class: 'grow' }, h('h4', {}, d.title), h('span', { class: 'small muted' }, d.category_name || WF.date(d.created_at)))))) : null;
    mount(box,
      h('section', { class: 'greet' }, h('h2', {}, 'Hello, ' + first()), m ? h('p', {}, m.unit_name) : null,
        nextReg ? h('p', { class: 'next-up' }, icon('calendar', 16), 'You are registered for ', h('a', { href: '#/events' }, nextReg.title), ' on ' + WF.date(nextReg.starts_at) + '.') : null),
      pending ? h('div', { class: 'alert warn' }, m.status === 'pending' ? 'Your membership is waiting for confirmation by your section leader. You will start receiving announcements once it is confirmed.' : 'Your membership is currently ' + m.status + '. Please contact your section leader.') : null,
      h('nav', { class: 'qa-row', 'aria-label': 'Quick actions' }, action('#/card', 'My card', 'card'), action('#/events', 'Events', 'calendar'), action('#/share', 'Share', 'plus'), action('#/prayers', 'Pray', 'heart')),
      h('div', { class: 'home-grid' },
        h('div', { class: 'home-col' },
          panel('Latest news', '#/news', 'See all', feed.length ? feed.map(annItem) : empty('No news yet', 'Announcements for your section will appear here.', null, 'megaphone')),
          panel('Upcoming events', '#/events', 'All events', events.length ? events.map(evItem) : empty('No upcoming events', 'When an event is planned for you, it will show here.', null, 'calendar'))),
        h('aside', { class: 'home-col', 'aria-label': 'For you' }, memberPanel, prayerPanel, docPanel)));
  } });

  /* ---------------- news ---------------- */
  route('/news', { title: 'News', async render(box) {
    const st = { category: '', page: 1 }, list = h('div', { class: 'card-m' });
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by category' });
    async function load() {
      chips.replaceChildren(...[['', 'All'], ...CATS.map((c) => [c, WF.cap(c)])].map(([v, l]) => h('button', { class: 'chip', 'aria-pressed': String(st.category === v), onclick: () => { st.category = v; st.page = 1; load(); } }, l)));
      mount(list, skeleton(4));
      try { const r = await api.get('/feed', st); mount(list, r.data.length ? [r.data.map(annItem), pager(r.meta, (p) => { st.page = p; load(); })] : empty('Nothing here', st.category ? 'No announcements in this category.' : 'Announcements for your section will appear here.', null, 'megaphone')); } catch (e) { mount(list, errorBox(e, load)); }
    }
    mount(box, h('div', { class: 'row spread' }, chips, shareBtn('news', 'Submit news')), list); load();
  } });
  route('/news/:id', { title: 'Announcement', back: '#/news', async render(box, p) {
    const a = (await api.get('/feed/' + p.id)).data; refreshUnread();
    mount(box, h('article', { class: 'card-m' }, h('div', { class: 'row' }, a.priority === 'urgent' ? h('span', { class: 'badge bad' }, 'Urgent') : null, h('span', { class: 'badge' }, WF.cap(a.category)), h('span', { class: 'small muted' }, WF.dateTime(a.published_at))), h('h2', { style: 'margin-top:10px' }, a.title), h('p', { style: 'white-space:pre-wrap;max-width:none' }, a.body),
      a.attachments.length ? h('div', {}, h('h3', {}, 'Attachments'), a.attachments.map((x) => h('p', {}, h('button', { class: 'btn secondary', onclick: () => api.download('/attachments/' + x.id, null, x.original_name).catch((e) => toast(e.message, 'error')) }, icon('download', 18), x.original_name + ' (' + WF.bytes(x.size) + ')')))) : null));
  } });

  /* ---------------- events ---------------- */
  route('/events', { title: 'Events', wide: true, async render(box) {
    const r = await api.get('/events', { per_page: 100 });
    const groups = {}; r.data.forEach((e) => { const k = WF.parseDate(e.starts_at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }); (groups[k] = groups[k] || []).push(e); });
    const reload = () => render();
    function card(e) {
      const reg = e.my_status === 'registered', full = e.capacity && Number(e.registered) >= e.capacity && !reg, cancelled = e.status === 'cancelled';
      const act = cancelled ? h('span', { class: 'badge bad' }, 'Cancelled') : reg
        ? h('button', { class: 'btn secondary', onclick: () => confirmDialog({ title: 'Cancel your registration?', message: 'You can register again later if there is space.', confirmLabel: 'Cancel registration', danger: true, onConfirm: async () => { await api.del('/events/' + e.id + '/register'); toast('Registration cancelled.'); reload(); } }) }, 'Cancel registration')
        : h('button', { class: 'btn', disabled: !!full, onclick: (ev) => busy(ev.currentTarget, async () => { try { await api.post('/events/' + e.id + '/register'); toast('You are registered.'); reload(); } catch (x) { toast(x.message, 'error'); } }) }, full ? 'Event is full' : 'Register');
      return h('article', { class: 'card-m' }, h('div', { class: 'row', style: 'flex-wrap:nowrap;align-items:flex-start' }, evDate(e.starts_at), h('div', {}, h('h3', { style: 'margin:0' }, e.title), h('div', { class: 'small muted' }, WF.dateTime(e.starts_at) + ' to ' + WF.time(e.ends_at)), e.location ? h('div', { class: 'small' }, e.location) : null)),
        e.description ? h('p', { style: 'margin-top:10px;white-space:pre-wrap' }, e.description) : null, h('div', { class: 'row spread', style: 'margin-top:8px' }, h('span', { class: 'small muted' }, e.registered + ' registered' + (e.capacity ? ' of ' + e.capacity : '')), reg ? h('span', { class: 'badge ok' }, 'Registered') : null), h('div', { class: 'm-btn-row', style: 'margin-top:10px' }, act));
    }
    const mine = r.data.filter((e) => e.my_status === 'registered' && e.status !== 'cancelled');
    const list = h('div', { class: 'home-col' }, h('div', { class: 'row spread' }, h('a', { href: '#/events/history', class: 'small' }, 'My event history'), shareBtn('event', 'Submit an event')), r.data.length ? Object.entries(groups).map(([k, items]) => h('div', {}, h('h2', { class: 'monthhead' }, k), h('div', { class: 'stack' }, items.map(card)))) : h('div', { class: 'card-m' }, empty('No upcoming events', 'When an event is planned for you, it will show here.', null, 'calendar')));
    // Wide screens only: a summary beside the list (phones already have these links above it).
    const side = h('aside', { class: 'home-col desk-only', 'aria-label': 'Your events' },
      h('section', { class: 'card-m' }, h('div', { class: 'sec-head' }, h('h3', {}, 'You are going to')),
        mine.length ? mine.map((e) => h('div', { class: 'item' }, evDate(e.starts_at), h('div', { class: 'grow' }, h('h4', {}, e.title), h('span', { class: 'small muted' }, WF.time(e.starts_at) + (e.location ? ' · ' + e.location : '')))))
          : h('p', { class: 'small muted', style: 'margin:8px 0 4px' }, 'You have not registered for anything yet. Choose an event and press Register.')),
      h('section', { class: 'card-m' }, h('div', { class: 'sec-head' }, h('h3', {}, 'Past events')), h('p', { class: 'small muted', style: 'margin:6px 0 10px' }, 'See the events you registered for and attended.'), h('a', { class: 'btn secondary block', href: '#/events/history' }, 'My event history')),
      h('section', { class: 'card-m' }, h('div', { class: 'sec-head' }, h('h3', {}, 'Planning something?')), h('p', { class: 'small muted', style: 'margin:6px 0 10px' }, 'Suggest an event for your section. A leader checks it before it is published.'), shareBtn('event', 'Submit an event')));
    mount(box, h('div', { class: 'home-grid' }, list, side));
  } });
  route('/events/history', { title: 'My events', back: '#/events', async render(box) {
    const r = (await api.get('/events/history')).data;
    mount(box, h('div', { class: 'card-m' }, r.length ? r.map((e) => h('div', { class: 'item' }, evDate(e.starts_at), h('div', {}, h('h4', {}, e.title), h('p', {}, WF.date(e.starts_at) + (e.location ? ' · ' + e.location : '')), h('div', { style: 'margin-top:4px' }, e.status === 'cancelled' ? badge('cancelled') : Number(e.attended) ? h('span', { class: 'badge ok' }, 'Attended') : h('span', { class: 'badge info' }, 'Registered'))))) : empty('No events yet', 'Events you register for will be listed here.', null, 'calendar')));
  } });

  /* ---------------- membership card ---------------- */
  route('/card', { title: 'My card', async render(box) {
    let c; try { c = (await api.get('/me/card')).data; } catch (e) { mount(box, h('div', { class: 'card-m' }, empty('No card yet', e.message, null, 'card'))); return; }
    c.name = c.name || (c.first_name + ' ' + c.last_name);
    const av = h('span', { class: 'avatar', 'aria-hidden': 'true' }, c.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase());
    if (c.photo_attachment_id) api.blobUrl('/attachments/' + c.photo_attachment_id).then((u) => av.replaceChildren(h('img', { src: u, alt: '', style: 'width:100%;height:100%;border-radius:50%;object-fit:cover' }))).catch(() => {});
    const qr = c.verify_url && c.status === 'active' ? h('div', { class: 'qr' }, QR.qr(c.verify_url, 128)) : null;
    mount(box, h('section', { class: 'mcard', 'aria-label': 'Digital membership card' }, h('div', { class: 'org' }, 'World Federation of Methodist and Uniting Church Women'),
      h('div', { class: 'who' }, av, h('div', {}, h('div', { class: 'name' }, c.name), h('div', { class: 'num' }, c.membership_number), h('div', { class: 'small', style: 'opacity:.9' }, c.unit_name))),
      h('div', { class: 'foot' }, h('div', {}, h('span', { class: 'badge ' + (c.status === 'active' ? 'ok' : '') }, WF.cap(c.status)), c.joined_on ? h('div', { class: 'small', style: 'margin-top:8px;opacity:.85' }, 'Member since ' + WF.date(c.joined_on)) : null), qr)),
      c.status === 'active' ? h('p', { class: 'small muted' }, 'Show the QR code to confirm your membership. It reveals only your first name, surname initial, section and status, never your contact or financial details.') : h('div', { class: 'alert warn' }, 'The QR code is available once your membership is active.'));
  } });

  /* ---------------- more ---------------- */
  route('/more', { title: 'More', wide: true, async render(box) {
    const link = (href, label, ic, sub) => h('a', { class: 'item', href }, icon(ic, 24), h('div', { class: 'grow' }, h('h4', {}, label), sub ? h('p', {}, sub) : null), h('span', { class: 'chev', 'aria-hidden': 'true' }, icon('chevron', 18)));
    const group = (title, ...links) => h('section', { class: 'm-group', 'aria-label': title }, h('h2', {}, title), h('div', { class: 'card-m m-list' }, links.filter(Boolean)));
    mount(box, h('div', { class: 'more-grid' },
      group('Take part', link('#/share', 'Share news, an event or a document', 'plus', 'A leader approves it before your section sees it'), link('#/submissions', 'My submissions', 'inbox', 'See what is waiting for approval'), link('#/prayers', 'Prayer requests', 'heart', 'Share a request and pray for one another')),
      group('Your section', link('#/directory', 'Member directory', 'users', 'Find members who chose to be listed'), link('#/documents', 'Documents', 'file', 'Constitution, policies, newsletters'), link('#/summaries', 'Financial summaries', 'coins', 'Totals published by your leaders')),
      group('The Federation', link('#/info', 'About the Federation', 'info', 'History, vision, mission and contacts'), link('#/leadership', 'Leadership', 'sitemap', 'Who leads at each level')),
      group('Account', link('#/profile', 'My profile', 'user', 'Details, photo and password'), S.me && S.me.is_admin ? link('/admin/', 'Administration', 'shield', 'Manage members, finance, content and accounts') : null)),
      h('div', { class: 'signout-row' }, h('button', { class: 'btn secondary block', onclick: signOut }, icon('logout', 18), 'Sign out')));
  } });
  const installed = () => matchMedia('(display-mode: standalone)').matches;
  // Signing out (or in) in another tab applies here too.
  addEventListener('storage', (e) => { if (e.key === 'wf_member' && !e.newValue && S.me) { S.me = null; location.hash = '#/login'; } });
  const wantsMemberApp = new URLSearchParams(location.search).has('member'); // the administration's "Member app" link
  /** Leaders and administrators signing in from a browser go straight to the administration. They get its
      short browser-session sign-in rather than the member app's 30-day one, which is signed out again here. */
  async function openAdmin(email, password, memberToken) {
    const w = await api.post('/auth/login', { email, password, client: 'web' });
    api.store.set(memberToken); await api.post('/auth/logout').catch(() => {}); api.store.set(null);
    try { sessionStorage.setItem('wf_admin', w.data.token); } catch (e) { /* storage blocked: the admin will ask to sign in */ }
    location.href = '/admin/';
  }
  async function signOut() { try { await api.post('/auth/logout'); } catch (e) { /* ignore */ } api.store.set(null); S.me = null; location.hash = '#/login'; }

  route('/summaries', { title: 'Financial summaries', back: '#/more', async render(box) {
    const r = (await api.get('/summaries')).data;
    mount(box, h('p', { class: 'small muted' }, 'These are approved totals published by your leaders. Individual members\' contributions are private and are never shown.'), r.length ? r.map((s) => h('article', { class: 'card-m' }, h('h3', {}, s.title), h('div', { class: 'small muted' }, s.unit_name + ' · ' + WF.date(s.period_start) + ' to ' + WF.date(s.period_end)),
      h('div', { class: 'sum-fig' }, h('div', {}, h('b', {}, WF.money(s.income, s.currency)), h('span', {}, 'Income')), h('div', {}, h('b', {}, WF.money(s.expense, s.currency)), h('span', {}, 'Spent')), h('div', {}, h('b', {}, WF.money(s.net, s.currency)), h('span', {}, 'Net'))),
      h('details', {}, h('summary', {}, 'By category'), h('ul', {}, s.categories.map((c) => h('li', {}, c.category + (c.direction === 'expense' ? ' (spent)' : '') + ': ' + WF.money(c.total, s.currency))))))) : h('div', { class: 'card-m' }, empty('Nothing published yet', 'Your leaders can share financial summaries here.', null, 'coins')));
  } });
  route('/documents', { title: 'Documents', back: '#/more', async render(box) {
    const cats = (await api.get('/document-categories')).data, st = { category_id: '', page: 1 }, list = h('div', { class: 'card-m' });
    const sel = select([['', 'All categories'], ...cats.map((c) => [c.id, c.name])], '', { 'aria-label': 'Category' });
    async function load() { mount(list, skeleton(3)); try { const r = await api.get('/documents', st); mount(list, r.data.length ? [r.data.map((d) => h('div', { class: 'item' }, icon('file', 24), h('div', { class: 'grow' }, h('h4', {}, d.title), d.description ? h('p', {}, d.description) : null, h('div', { class: 'small muted' }, d.category + ' · ' + WF.bytes(d.size)), h('button', { class: 'btn secondary sm', style: 'margin-top:8px', onclick: () => api.download('/attachments/' + d.attachment_id, null, d.original_name).catch((e) => toast(e.message, 'error')) }, icon('download', 16), 'Download')))), pager(r.meta, (p) => { st.page = p; load(); })] : empty('No documents', 'Documents shared with you will appear here.', null, 'file')); } catch (e) { mount(list, errorBox(e, load)); } }
    sel.addEventListener('change', () => { st.category_id = sel.value; st.page = 1; load(); });
    mount(box, h('div', { class: 'row spread', style: 'align-items:flex-end' }, h('div', { class: 'field grow', style: 'margin:0' }, h('label', {}, 'Category'), sel), shareBtn('document', 'Upload a document')), list); load();
  } });
  route('/info', { title: 'About the Federation', back: '#/more', async render(box) {
    const r = (await api.get('/info')).data;
    mount(box, r.map((p) => h('section', { class: 'card-m' }, h('h3', {}, p.title), h('p', { style: 'white-space:pre-wrap;max-width:none' }, p.body))), h('p', {}, h('a', { href: '#/leadership' }, 'See our leadership')));
  } });
  route('/leadership', { title: 'Leadership', back: '#/more', async render(box) {
    const r = (await api.get('/leadership')).data;
    mount(box, h('div', { class: 'card-m' }, r.length ? r.map((l) => h('div', { class: 'item' }, icon('user', 24), h('div', {}, h('h4', {}, l.name), h('p', {}, l.role + ' · ' + l.unit)))) : empty('No leaders listed', 'Leadership appointments will appear here.', null, 'sitemap')));
  } });

  /* ---------------- member directory ---------------- */
  const tabs = (items, cur, go, label) => h('div', { class: 'tabs', role: 'tablist', 'aria-label': label }, items.map(([v, l]) => h('button', { role: 'tab', 'aria-selected': String(cur === v), onclick: () => go(v) }, l)));
  const initials = (n) => n.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  function directoryPrefs(prefs, onSaved) {
    const opt = h('input', { type: 'checkbox', checked: prefs.opt_in }), ph = h('input', { type: 'checkbox', checked: prefs.show_phone, disabled: !prefs.opt_in }), em = h('input', { type: 'checkbox', checked: prefs.show_email, disabled: !prefs.opt_in });
    opt.addEventListener('change', () => { ph.disabled = em.disabled = !opt.checked; if (!opt.checked) ph.checked = em.checked = false; });
    return h('div', {}, h('label', { class: 'check' }, opt, 'List me in the member directory'), h('div', { style: 'padding-left:28px' }, h('label', { class: 'check' }, ph, 'Show my phone number'), h('label', { class: 'check' }, em, 'Show my email address')),
      h('p', { class: 'small muted' }, 'Only active members of your section and district can see the directory. Your address, date of birth and membership number are never shown.'),
      h('button', { class: 'btn secondary', onclick: (e) => busy(e.currentTarget, async () => { try { const r = (await api.put('/me/directory', { opt_in: opt.checked, show_phone: ph.checked, show_email: em.checked })).data; toast(r.opt_in ? 'You are listed in the directory.' : 'You are not listed in the directory.'); onSaved && onSaved(r); } catch (x) { toast(x.message, 'error'); } }) }, 'Save directory choices'));
  }
  route('/directory', { title: 'Member directory', back: '#/more', async render(box) {
    const st = { scope: 'branch', q: '', page: 1 }, list = h('div', { class: 'card-m' }), head = h('div');
    const q = input({ type: 'search', placeholder: 'Search by name', 'aria-label': 'Search by name' });
    q.addEventListener('input', WF.debounce(() => { st.q = q.value; st.page = 1; load(); }));
    const person = (p) => {
      const av = h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(p.first_name + ' ' + p.last_name));
      if (p.photo_attachment_id) api.blobUrl('/attachments/' + p.photo_attachment_id).then((u) => av.replaceChildren(h('img', { src: u, alt: '', style: 'width:100%;height:100%;border-radius:50%;object-fit:cover' }))).catch(() => {});
      return h('div', { class: 'item' }, av, h('div', { class: 'grow' }, h('h4', {}, p.first_name + ' ' + p.last_name, p.is_me ? h('span', { class: 'badge info', style: 'margin-left:6px' }, 'You') : null), h('p', {}, p.unit_name),
        p.phone || p.email ? h('div', { class: 'row', style: 'gap:8px;margin-top:6px' }, p.phone ? h('a', { class: 'btn secondary sm', href: 'tel:' + p.phone.replace(/[^+\d]/g, '') }, icon('phone', 16), p.phone) : null, p.email ? h('a', { class: 'btn secondary sm', href: 'mailto:' + p.email }, icon('mail', 16), 'Email') : null) : null));
    };
    async function load() {
      head.replaceChildren(tabs([['branch', 'My section'], ['district', 'My district']], st.scope, (v) => { st.scope = v; st.page = 1; load(); }, 'Directory scope'));
      mount(list, skeleton(4));
      try {
        const r = await api.get('/directory', st);
        mount(list, !r.meta.listed ? h('div', { class: 'alert info', style: 'margin-bottom:12px' }, 'You are not listed yourself. ', h('a', { href: '#/profile' }, 'Choose what to share')) : null,
          r.data.length ? [r.data.map(person), pager(r.meta, (p) => { st.page = p; load(); })] : empty(st.q ? 'No matches' : 'No one listed yet', st.q ? 'Try a different name.' : 'Members appear here once they choose to be listed.', null, 'users'));
      } catch (e) { mount(list, e.status === 403 ? empty('Not available yet', e.message, null, 'users') : errorBox(e, load)); }
    }
    mount(box, head, h('div', { class: 'field', style: 'margin-top:12px' }, q), list); load();
  } });

  /* ---------------- prayer requests ---------------- */
  route('/prayers', { title: 'Prayer requests', back: '#/more', async render(box) {
    const st = { tab: new URLSearchParams(location.hash.split('?')[1] || '').get('tab') === 'mine' ? 'mine' : 'wall', page: 1 }, list = h('div', { class: 'stack' }), head = h('div');
    const STATUS_TXT = { pending: 'Waiting for review', approved: 'Shared', hidden: 'Not shared' };
    function card(p) {
      const count = h('span', { class: 'small muted' }, p.prayed_count === 1 ? '1 person prayed' : p.prayed_count + ' people prayed');
      const prayBtn = h('button', { class: 'btn sm' + (p.i_prayed ? ' secondary' : ''), 'aria-pressed': String(p.i_prayed), onclick: (e) => busy(e.currentTarget, async () => {
        try { const r = (p.i_prayed ? await api.del('/prayers/' + p.id + '/pray') : await api.post('/prayers/' + p.id + '/pray')).data; Object.assign(p, r); list.replaceChild(card(p), el); } catch (x) { toast(x.message, 'error'); }
      }) }, icon('heart', 16), p.i_prayed ? 'You prayed' : 'I prayed');
      const mine = st.tab === 'mine';
      const el = h('article', { class: 'card-m' },
        h('div', { class: 'row spread' }, h('span', { class: 'small muted' }, (mine ? (p.visibility === 'leaders' ? 'To leaders only' : 'Section wall') : (p.author || 'Anonymous')) + ' · ' + WF.ago(p.created_at)),
          p.answered_at ? h('span', { class: 'badge ok' }, 'Answered') : mine ? h('span', { class: 'badge ' + ({ pending: 'warn', approved: 'ok', hidden: '' })[p.status] }, p.visibility === 'leaders' && p.status === 'approved' ? 'Read by leaders' : STATUS_TXT[p.status]) : null),
        h('p', { style: 'white-space:pre-wrap;max-width:none;margin:10px 0' }, p.body),
        h('div', { class: 'row spread' }, p.visibility === 'branch' && p.status === 'approved' ? count : h('span'),
          h('div', { class: 'row', style: 'gap:8px' },
            !mine && !p.is_mine ? prayBtn : null,
            p.is_mine && p.status !== 'hidden' ? h('button', { class: 'btn ghost sm', onclick: (e) => busy(e.currentTarget, async () => { try { await api.post('/prayers/' + p.id + '/answered', { answered: !p.answered_at }); toast(p.answered_at ? 'Marked as not answered yet.' : 'Marked as answered.'); load(); } catch (x) { toast(x.message, 'error'); } }) }, p.answered_at ? 'Not answered yet' : 'Mark answered') : null,
            p.is_mine ? h('button', { class: 'btn ghost sm', onclick: () => confirmDialog({ title: 'Withdraw this request?', message: 'It will be removed for everyone.', confirmLabel: 'Withdraw', danger: true, onConfirm: async () => { await api.del('/prayers/' + p.id); toast('Request withdrawn.'); load(); } }) }, 'Withdraw') : null)));
      return el;
    }
    function compose() {
      const body = WF.textarea({ maxlength: 1000, rows: 5, placeholder: 'What would you like us to pray about?' }), anon = h('input', { type: 'checkbox' });
      const vis = select([['branch', 'My section prayer wall (after a leader reviews it)'], ['leaders', 'My leaders only']], 'branch');
      const fb = named('body', field('Your request', body)), fm = h('form', { onsubmit: (e) => e.preventDefault() }, fb, field('Share with', vis), h('label', { class: 'check' }, anon, 'Do not show my name to other members'));
      modal({ title: 'New prayer request', body: [fm, h('p', { class: 'small muted' }, 'Leaders who review requests can always see who sent them.')],
        actions: (close) => [h('button', { class: 'btn secondary', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => {
          try { await api.post('/prayers', { body: body.value, is_anonymous: anon.checked, visibility: vis.value }); close(); toast(vis.value === 'leaders' ? 'Sent to your leaders.' : 'Thank you. It will appear on the wall once a leader has reviewed it.'); st.tab = 'mine'; load(); } catch (x) { showErr(fm, x); }
        }) }, 'Send request')] });
    }
    async function load() {
      head.replaceChildren(h('div', { class: 'row spread', style: 'margin-bottom:12px' }, tabs([['wall', 'Section wall'], ['mine', 'My requests']], st.tab, (v) => { st.tab = v; st.page = 1; load(); }, 'Prayer lists'), h('button', { class: 'btn sm', onclick: compose }, icon('plus', 16), 'New request')));
      mount(list, skeleton(3));
      try {
        const r = await api.get('/prayers', st);
        mount(list, r.data.length ? [r.data.map(card), pager(r.meta, (p) => { st.page = p; load(); })] : h('div', { class: 'card-m' }, empty(st.tab === 'mine' ? 'No requests yet' : 'The wall is quiet', st.tab === 'mine' ? 'Share a request and your section will pray with you.' : 'Requests from your section appear here after a leader has reviewed them.', null, 'heart')));
      } catch (e) { mount(list, h('div', { class: 'card-m' }, e.status === 403 ? empty('Not available yet', e.message, null, 'heart') : errorBox(e, load))); }
    }
    mount(box, head, list); load();
  } });

  /* ---------------- sharing news, events and documents ---------------- */
  const KIND_LABEL = { news: 'News', event: 'Event', document: 'Document' };
  const shareBtn = (kind, label) => h('a', { class: 'btn secondary sm', href: '#/share?kind=' + kind }, icon('plus', 16), label);
  route('/share', { title: 'Share with your section', back: '#/more', async render(box) {
    const qp = new URLSearchParams(location.hash.split('?')[1] || '');
    const st = { kind: ['news', 'event', 'document'].includes(qp.get('kind')) ? qp.get('kind') : 'news' };
    const formBox = h('div'), head = h('div');
    let cats = null;
    async function draw() {
      head.replaceChildren(tabs([['news', 'News'], ['event', 'Event'], ['document', 'Document']], st.kind, (v) => { st.kind = v; draw(); }, 'What are you sharing?'));
      const f = { title: input({ maxlength: 160 }) }, fields = [named('title', field('Title', f.title))];
      if (st.kind === 'news') {
        f.body = WF.textarea({ rows: 6, maxlength: 10000 }); f.category = select(CATS.map((c) => [c, WF.cap(c)]), 'general');
        fields.push(named('body', field('Message', f.body)), named('category', field('Category', f.category)));
      } else if (st.kind === 'event') {
        f.starts_at = input({ type: 'datetime-local' }); f.ends_at = input({ type: 'datetime-local' }); f.location = input({ maxlength: 200 });
        f.capacity = input({ type: 'number', min: 1, inputmode: 'numeric' }); f.body = WF.textarea({ rows: 4, maxlength: 10000 });
        f.starts_at.addEventListener('change', () => { if (!f.ends_at.value && f.starts_at.value) { const d = new Date(f.starts_at.value); d.setHours(d.getHours() + 2); f.ends_at.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); } });
        fields.push(named('starts_at', field('Starts', f.starts_at)), named('ends_at', field('Ends', f.ends_at)), named('location', field('Place (optional)', f.location)),
          named('capacity', field('Places available (optional)', f.capacity, { hint: 'Leave empty if there is no limit.' })), named('body', field('Details (optional)', f.body)));
      } else {
        if (!cats) cats = (await api.get('/document-categories')).data;
        f.category_id = select(cats.map((c) => [c.id, c.name]), cats[0] && cats[0].id); f.body = input({ maxlength: 500 });
        f.file = h('input', { type: 'file', class: 'input', accept: '.pdf,.docx,.xlsx,.png,.jpg,.jpeg' });
        fields.push(named('category_id', field('Category', f.category_id)), named('file', field('File', f.file, { hint: 'PDF, Word, Excel or an image. Up to 15 MB.' })), named('body', field('Short description (optional)', f.body)));
      }
      const fm = h('form', { novalidate: true, onsubmit: (e) => e.preventDefault() }, fields,
        h('p', { class: 'small muted' }, 'A leader checks everything before it is shown to your section. You will get a notification when it is published.'),
        h('button', { class: 'btn block', type: 'submit', onclick: (e) => busy(e.currentTarget, async () => {
          try {
            let r;
            if (st.kind === 'document') {
              if (!f.file.files[0]) { WF.showErrors(fm, { file: ['Choose a file to upload.'] }); return; }
              const fd = new FormData(); fd.append('kind', 'document'); fd.append('title', f.title.value); fd.append('category_id', f.category_id.value); fd.append('body', f.body.value); fd.append('file', f.file.files[0]);
              r = await api.upload('/submissions', fd);
            } else {
              const b = { kind: st.kind, title: f.title.value, body: f.body.value || null };
              if (st.kind === 'news') b.category = f.category.value;
              else Object.assign(b, { starts_at: WF.fromInputDT(f.starts_at.value), ends_at: WF.fromInputDT(f.ends_at.value), location: f.location.value || null, capacity: f.capacity.value ? Number(f.capacity.value) : null });
              r = await api.post('/submissions', b);
            }
            toast(r.data.status === 'approved' ? 'Published.' : 'Sent for approval.');
            location.hash = '#/submissions';
          } catch (x) { showErr(fm, x); }
        }) }, st.kind === 'document' ? 'Upload for approval' : 'Send for approval'));
      mount(formBox, h('div', { class: 'card-m' }, fm));
    }
    mount(box, head, formBox); draw();
  } });
  route('/submissions', { title: 'My submissions', back: '#/more', async render(box) {
    const st = { page: 1 }, list = h('div', { class: 'card-m' });
    const STATUS = { pending: ['warn', 'Waiting for approval'], approved: ['ok', 'Published'], rejected: ['bad', 'Not published'] };
    async function load() {
      mount(list, skeleton(3));
      try {
        const r = await api.get('/submissions/mine', st);
        mount(list, r.data.length ? [r.data.map((x) => h('div', { class: 'item' }, h('div', { class: 'grow' },
          h('div', { class: 'row spread', style: 'gap:8px' }, h('h4', {}, x.title), h('span', { class: 'badge ' + STATUS[x.status][0] }, STATUS[x.status][1])),
          h('p', {}, KIND_LABEL[x.kind] + ' · sent ' + WF.ago(x.created_at) + (x.reviewed_at ? ' · reviewed ' + WF.ago(x.reviewed_at) : '')),
          x.status === 'rejected' && x.review_note ? h('div', { class: 'alert warn', style: 'margin:8px 0 0' }, x.review_note) : null,
          x.status === 'pending' ? h('button', { class: 'btn ghost sm', style: 'margin-top:6px;padding-left:0', onclick: () => confirmDialog({ title: 'Withdraw this item?', message: 'It will be deleted and not sent for approval.', confirmLabel: 'Withdraw', danger: true, onConfirm: async () => { await api.del('/submissions/' + x.id); toast('Withdrawn.'); load(); } }) }, 'Withdraw') : null))),
          pager(r.meta, (p) => { st.page = p; load(); })] : empty('Nothing shared yet', 'News, events and documents you send for approval appear here.', h('a', { class: 'btn', href: '#/share' }, 'Share something'), 'inbox'));
      } catch (e) { mount(list, errorBox(e, load)); }
    }
    mount(box, h('div', { class: 'row spread' }, h('span', { class: 'small muted' }, 'Items wait for a leader to approve them.'), h('a', { class: 'btn sm', href: '#/share' }, icon('plus', 16), 'Share')), list); load();
  } });

  /* ---------------- notifications ---------------- */
  route('/notifications', { title: 'Notifications', back: '#/home', async render(box) {
    const r = await api.get('/notifications', { per_page: 50 });
    const open = async (n) => { try { await api.post('/notifications/' + n.id + '/read'); } catch (e) { /* ignore */ } let d = {}; try { d = JSON.parse(n.data_json || '{}'); } catch (e) { /* ignore */ } location.hash = d.announcement_id ? '#/news/' + d.announcement_id : d.event_id ? '#/events' : d.prayer_id ? '#/prayers?tab=mine' : d.submission_id ? '#/submissions' : '#/home'; };
    mount(box, r.data.length ? h('div', { class: 'card-m' }, h('div', { class: 'row spread' }, h('span', { class: 'small muted' }, r.meta.unread + ' unread'), r.meta.unread ? h('button', { class: 'btn ghost sm', onclick: async () => { await api.post('/notifications/read-all'); S.unread = 0; render(); } }, 'Mark all as read') : null),
      r.data.map((n) => h('button', { class: 'item', style: 'width:100%;text-align:left;background:none;border:0;border-bottom:1px solid var(--stone);cursor:pointer', onclick: () => open(n) }, h('span', { class: 'unread' + (n.read_at ? ' read' : '') }), h('div', {}, h('h4', {}, n.title), n.body ? h('p', {}, n.body) : null, h('div', { class: 'small muted', style: 'margin-top:4px' }, WF.ago(n.created_at)))))) : h('div', { class: 'card-m' }, empty('No notifications', 'You are all caught up.', null, 'bell')));
  } });

  /* ---------------- profile ---------------- */
  route('/profile', { title: 'My profile', back: '#/more', async render(box) {
    S.me = (await api.get('/me')).data; const m = S.me.member;
    if (!m) { mount(box, h('div', { class: 'card-m' }, empty('No member profile', 'This account is not linked to a membership.', null, 'user'))); return; }
    const f = { first_name: input({ value: m.first_name }), last_name: input({ value: m.last_name }), phone: input({ type: 'tel', value: S.me.phone || '' }), address: input({ value: m.address || '' }), dob: input({ type: 'date', value: m.dob || '' }) };
    const pf = h('form', { novalidate: true, onsubmit: (e) => e.preventDefault() }, named('first_name', field('First name', f.first_name)), named('last_name', field('Last name', f.last_name)), named('phone', field('Phone', f.phone)), named('address', field('Address', f.address)), named('dob', field('Date of birth', f.dob)),
      h('button', { class: 'btn', onclick: (e) => busy(e.currentTarget, async () => { try { S.me = (await api.patch('/me', { first_name: f.first_name.value, last_name: f.last_name.value, phone: f.phone.value || null, address: f.address.value || null, dob: f.dob.value || null })).data; toast('Profile saved.'); } catch (x) { showErr(pf, x); } }) }, 'Save changes'));
    const photo = h('input', { type: 'file', accept: 'image/png,image/jpeg', class: 'sr-only', onchange: async (e) => { const fd = new FormData(); fd.append('photo', e.target.files[0]); try { S.me = (await api.upload('/me/photo', fd)).data; toast('Photo updated.'); render(); } catch (x) { toast(x.message, 'error'); } } });
    const dirBox = h('section', { class: 'card-m' }, h('h3', {}, 'Member directory'));
    api.get('/me/directory').then((r) => dirBox.append(directoryPrefs(r.data))).catch(() => dirBox.remove());
    const cur = WF.password({ autocomplete: 'current-password' }), nw = WF.password({ autocomplete: 'new-password' });
    const pw = h('form', { onsubmit: (e) => e.preventDefault() }, named('current_password', field('Current password', cur)), named('password', field('New password', nw, { hint: 'At least 8 characters, with letters and numbers.' })),
      h('button', { class: 'btn secondary', onclick: (e) => busy(e.currentTarget, async () => { try { await api.post('/me/password', { current_password: cur.value, password: nw.value }); toast('Password changed. Other devices were signed out.'); cur.value = nw.value = ''; } catch (x) { showErr(pw, x); } }) }, 'Change password'));
    mount(box, h('section', { class: 'card-m' }, h('div', { class: 'row' }, h('div', {}, h('b', {}, m.membership_number), h('div', { class: 'small muted' }, m.unit_name + ' · ' + WF.cap(m.status))), h('label', { class: 'btn secondary sm', style: 'margin-left:auto;cursor:pointer' }, 'Change photo', photo))),
      h('section', { class: 'card-m' }, h('h3', {}, 'Your details'), pf), dirBox, h('section', { class: 'card-m' }, h('h3', {}, 'Password'), pw),
      h('div', { class: 'signout-row' }, h('button', { class: 'btn secondary block', onclick: signOut }, icon('logout', 18), 'Sign out')));
  } });

  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => { /* optional */ });
  render();
})();
