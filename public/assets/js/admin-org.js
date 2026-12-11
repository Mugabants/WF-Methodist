/* Administration: documents and information, organisation, accounts and roles, audit log, own account. Loaded after admin.js. */
(function () {
  'use strict';
  const { h, mount, icon, badge, toast, modal, confirmDialog, busy, field, input, select, textarea, empty, skeleton, errorBox, pager, debounce } = WF;
  const A = window.A, api = A.api;
  const named = (n, f) => { f.dataset.name = n; return f; };
  const dl = (id, name) => api.download('/attachments/' + id, null, name).catch((e) => toast(e.message, 'error'));

  /* ---------------- documents and information ---------------- */
  A.route('/documents', { title: 'Documents and information', perm: 'documents.manage', async render(box) {
    const cats = (await api.get('/document-categories')).data;
    const st = { category_id: '', q: '', page: 1 };
    const cat = select([['', 'All categories'], ...cats.map((c) => [c.id, c.name])], '', { 'aria-label': 'Category' }), q = input({ type: 'search', placeholder: 'Search documents', 'aria-label': 'Search' });
    const body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(4));
      try {
        const r = await api.get('/documents', st);
        if (!r.data.length) { mount(body, empty('No documents', 'Upload the constitution, policies, newsletters and other resources for members.', h('button', { class: 'btn', onclick: () => upload(load) }, 'Upload document'), 'file')); return; }
        mount(body, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Title', 'Category', 'Published for', 'Without sign-in', 'Added', 'Size', ''].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.data.map((d) => h('tr', {}, h('td', {}, h('button', { class: 'rowlink btn ghost', style: 'padding:0', onclick: () => dl(d.attachment_id, d.original_name) }, d.title), d.description ? h('div', { class: 'small muted' }, d.description) : null), h('td', {}, d.category), h('td', {}, d.unit_name),
            h('td', {}, h('label', { class: 'check', style: 'min-height:0' }, h('input', { type: 'checkbox', checked: !!d.is_public, 'aria-label': 'Show ' + d.title + ' without sign-in', onchange: async (x) => { try { await api.patch('/admin/documents/' + d.id, { is_public: x.target.checked }); toast(x.target.checked ? 'Now visible without sign-in.' : 'Now for members only.'); x.target.nextSibling.textContent = x.target.checked ? 'Yes' : 'No'; } catch (er) { toast(er.message, 'error'); x.target.checked = !x.target.checked; } } }), h('span', { class: 'small' }, d.is_public ? 'Yes' : 'No'))),
            h('td', { class: 'small' }, WF.date(d.created_at)), h('td', { class: 'small' }, WF.bytes(d.size)),
            h('td', {}, h('button', { class: 'btn ghost sm', 'aria-label': 'Delete ' + d.title, onclick: () => confirmDialog({ title: 'Delete this document?', message: '"' + d.title + '" will be removed for everyone.', confirmLabel: 'Delete', danger: true, onConfirm: async () => { await api.del('/admin/documents/' + d.id); toast('Deleted.'); load(); } }) }, 'Delete'))))))), pager(r.meta, (p) => { st.page = p; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    function upload(done) {
      const f = { title: input({ maxlength: 160 }), description: input({ maxlength: 500 }), category_id: select(cats.map((c) => [c.id, c.name]), ''), org_unit_id: A.unitSelect('documents.manage', ''), file: h('input', { type: 'file', class: 'input', accept: '.pdf,.png,.jpg,.jpeg,.docx,.xlsx' }) };
      const fm = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() }, named('title', field('Title', f.title)), named('category_id', field('Category', f.category_id)), named('description', field('Short description (optional)', f.description, { class: 'wide' })),
        named('org_unit_id', field('Visible to', f.org_unit_id, { hint: 'Everyone in this unit and below can read it.' })), named('file', field('File', f.file, { hint: 'PDF, image, Word or Excel, up to 15 MB.' })), (f.pub = A.publicCheck(false)).el);
      modal({ title: 'Upload document', wide: true, body: fm, actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => {
        if (!f.file.files[0]) { fm.querySelector('[data-name=file]').setError('Choose a file.'); return; }
        const fd = new FormData(); fd.append('title', f.title.value); fd.append('description', f.description.value); fd.append('category_id', f.category_id.value); fd.append('org_unit_id', f.org_unit_id.value); fd.append('is_public', f.pub.cb.checked ? '1' : '0'); fd.append('file', f.file.files[0]);
        try { await api.upload('/admin/documents', fd); toast('Document uploaded.'); close(); done(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Upload')] });
    }
    const apply = debounce(() => { st.category_id = cat.value; st.q = q.value; st.page = 1; load(); });
    cat.addEventListener('change', apply); q.addEventListener('input', apply);
    const parts = [A.head('Documents and information', 'Resources for members and the pages that describe the organisation.', h('button', { class: 'btn', onclick: () => upload(load) }, icon('plus', 18), 'Upload document')),
      h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field grow' }, h('label', {}, 'Search'), q), h('div', { class: 'field' }, h('label', {}, 'Category'), cat)), body)];
    if (A.can('info.manage')) {
      const info = (await api.get('/info')).data;
      parts.push(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Organisation pages'), h('span', { class: 'small muted' }, 'Shown to members under Information')),
        h('div', { class: 'panel-body stack' }, info.map((p) => { const ta = textarea({ rows: 4, maxlength: 20000 }); ta.value = p.body; const t = input({ value: p.title, maxlength: 120 });
          return h('form', { onsubmit: async (e) => { e.preventDefault(); await busy(e.currentTarget.querySelector('button'), async () => { try { await api.put('/admin/info/' + p.page_key, { title: t.value, body: ta.value }); toast('Saved.'); } catch (x) { toast(x.message, 'error'); } }); } }, field('Page title', t), field('Content', ta), h('button', { class: 'btn secondary sm', type: 'submit', style: 'margin-top:8px' }, 'Save ' + p.title)); }))));
    }
    mount(box, ...parts); load();
  } });

  /* ---------------- organisation ---------------- */
  A.route('/organisation', { title: 'Organisation', perm: 'org.manage', async render(box) {
    const [units, types] = await Promise.all([api.get('/admin/units'), api.get('/admin/unit-types')]);
    A.units = units.data;
    const reload = () => A.reload();
    const rows = units.data.map((u) => h('tr', {}, h('td', { style: 'padding-left:' + (12 + Math.max(0, u.depth) * 22) + 'px' }, h('b', {}, u.name)), h('td', {}, u.type_name), h('td', { class: 'num' }, u.code), h('td', { class: 'num' }, u.direct_members), h('td', {}, badge(u.status)),
      h('td', {}, h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', onclick: () => unitForm(u) }, 'Edit'), u.parent_id ? h('button', { class: 'btn ghost sm', onclick: () => moveForm(u) }, 'Move') : null, u.parent_id ? h('button', { class: 'btn ghost sm', 'aria-label': 'Remove ' + u.name, onclick: () => removeUnit(u) }, 'Remove') : null))));
    function removeUnit(u) {
      confirmDialog({ title: 'Remove ' + u.name + '?', message: 'This removes ' + u.name + ' from the organisation for good. It only works when nothing belongs to it: no members, roles, sections beneath it, announcements, events, documents or money records. If it still has any of these, set its status to Inactive instead.', confirmLabel: 'Remove', danger: true,
        onConfirm: async () => { try { await api.del('/admin/units/' + u.id); toast(u.name + ' removed.'); reload(); } catch (x) { toast(x.message, 'error'); } } });
    }
    function unitForm(u) {
      const parent = A.unitSelect('org.manage', u ? u.parent_id : ''), type = select(types.data.filter((t) => t.is_active).map((t) => [t.id, t.name]), u ? u.type_id : ''), f = { name: input({ value: u ? u.name : '' }), code: input({ value: u ? u.code : '', maxlength: 12 }), email: input({ type: 'email', value: u ? u.email || '' : '' }), phone: input({ value: u ? u.phone || '' : '' }), status: select([['active', 'Active'], ['inactive', 'Inactive']], u ? u.status : 'active') };
      const fm = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() }, named('name', field('Name', f.name)), u ? null : named('code', field('Short code', f.code, { hint: 'Letters and numbers, used in membership numbers.' })), u ? null : named('parent_id', field('Sits under', parent)), u ? null : named('type_id', field('Level', type)),
        named('email', field('Email', f.email)), named('phone', field('Phone', f.phone)), u ? named('status', field('Status', f.status)) : null);
      modal({ title: u ? 'Edit ' + u.name : 'Add section, district or province', body: fm, actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try {
        if (u) await api.patch('/admin/units/' + u.id, { name: f.name.value, email: f.email.value || null, phone: f.phone.value || null, status: f.status.value });
        else await api.post('/admin/units', { name: f.name.value, code: f.code.value, parent_id: Number(parent.value), type_id: Number(type.value), email: f.email.value || null, phone: f.phone.value || null });
        toast('Saved.'); close(); reload(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Save')] });
    }
    function moveForm(u) {
      const parent = A.unitSelect('org.manage', u.parent_id); const fm = h('form', { onsubmit: (e) => e.preventDefault() }, named('parent_id', field('New parent', parent, { hint: 'Everything beneath ' + u.name + ' moves with it. Past financial reports keep the position it had when each record was made.' })));
      modal({ title: 'Move ' + u.name, body: fm, actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try { await api.post('/admin/units/' + u.id + '/move', { parent_id: Number(parent.value) }); toast('Moved.'); close(); reload(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Move')] });
    }
    function typeForm() {
      const n = input({ maxlength: 60 }), r = input({ type: 'number', min: 1, max: 50 }); const fm = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() }, named('name', field('Level name', n, { hint: 'For example Region or Circuit.' })), named('level_rank', field('Rank', r, { hint: 'Lower numbers are higher up. National is 1, Section is 4.' })));
      modal({ title: 'Add organisational level', body: fm, actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try { await api.post('/admin/unit-types', { name: n.value, level_rank: Number(r.value) }); toast('Level added.'); close(); reload(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Add level')] });
    }
    mount(box, A.head('Organisation', 'The structure of the Federation. Levels and names are configurable, so you can reflect what has been confirmed.', h('button', { class: 'btn', onclick: () => unitForm(null) }, icon('plus', 18), 'Add unit')),
      h('section', { class: 'panel' }, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Unit', 'Level', 'Code', 'Members', 'Status', ''].map((c) => h('th', {}, c)))), h('tbody', {}, rows)))),
      h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Levels'), h('button', { class: 'btn secondary sm', onclick: typeForm }, 'Add level')), h('div', { class: 'panel-body' }, h('div', { class: 'row' }, types.data.map((t) => h('span', { class: 'badge' }, t.level_rank + '. ' + t.name))))));
  } });

  /* ---------------- accounts and roles ---------------- */
  A.route('/users', { title: 'Accounts and roles', perm: 'users.manage', async render(box) {
    const st = { q: '', page: 1 }, q = input({ type: 'search', placeholder: 'Name or email', 'aria-label': 'Search accounts' }), body = h('div', { class: 'panel-body flush' });
    let roleInfo = null, slugInfo = new Map(), roleList = []; // role name -> description, role slug -> description, all roles
    /** A line under a role picker that says what the chosen role does, kept in step with the picker. */
    function roleAbout(selectEl, describe) {
      const el = h('p', { class: 'small muted role-about', 'aria-live': 'polite' });
      const sync = () => { el.textContent = describe(selectEl.value) || ''; };
      selectEl.addEventListener('change', sync); sync();
      for (const o of selectEl.options) { const d = describe(o.value); if (d) o.title = d; }
      return el;
    }
    async function load() {
      mount(body, skeleton(5));
      try {
        if (!roleInfo) {
          const all = await api.get('/admin/roles').then((x) => x.data).catch(() => []);
          roleInfo = new Map(all.map((ro) => [ro.name, ro.description])); slugInfo = new Map(all.map((ro) => [ro.slug, ro.description])); roleList = all;
        }
        const r = await api.get('/admin/users', st);
        mount(body, r.data.length ? h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Name', 'Email', 'Section', 'Roles', 'Status', ''].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.data.map((u) => h('tr', {}, h('td', {}, u.full_name), h('td', { class: 'small' }, u.email), h('td', {}, u.unit_name), h('td', { class: 'small' }, u.roles ? u.roles.split(', ').map((n, i) => [i ? ', ' : null, A.roleTag(n, roleInfo.get(n))]) : A.roleTag('Member', slugInfo.get('member'))), h('td', {}, badge(u.is_active ? 'active' : 'inactive')),
            h('td', {}, h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', onclick: () => roleForm(u) }, 'Roles'), u.id !== A.me.id ? h('button', { class: 'btn ghost sm', onclick: () => confirmDialog({ title: u.is_active ? 'Deactivate this account?' : 'Reactivate this account?', message: u.is_active ? u.full_name + ' will be signed out and unable to sign in. Their records are kept.' : u.full_name + ' will be able to sign in again.', confirmLabel: u.is_active ? 'Deactivate' : 'Reactivate', danger: u.is_active, onConfirm: async () => { await api.patch('/admin/users/' + u.id, { is_active: !u.is_active }); toast('Updated.'); load(); } }) }, u.is_active ? 'Deactivate' : 'Reactivate') : null, u.id !== A.me.id ? h('button', { class: 'btn ghost sm', style: 'color:var(--bad)', onclick: () => confirmDialog({ title: 'Delete this account?', message: 'This removes ' + u.full_name + ', their sign-in account and their member record for good. Their name and contact details are erased; any payments they made stay on the books without their name. This cannot be undone.', confirmLabel: 'Delete account', danger: true, onConfirm: async () => { try { await api.del('/admin/users/' + u.id); toast('Account deleted.'); load(); } catch (ex) { toast(ex.message, 'error'); } } }) }, 'Delete') : null))))))) : empty('No accounts found', 'Try a different search.', null, 'users'), pager(r.meta, (p) => { st.page = p; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    async function roleForm(u) {
      const [roles, prof] = await Promise.all([api.get('/admin/roles'), api.get('/admin/users', { q: u.email })]).catch((e) => { toast(e.message, 'error'); return []; });
      if (!roles) return;
      const list = roles.data.filter((r) => r.slug !== 'member'), sel = select(list.map((r) => [r.id, r.name]), ''), unit = A.unitSelect('users.manage', ''), out = h('div');
      const about = roleAbout(sel, (v) => (list.find((r) => String(r.id) === v) || {}).description);
      modal({ title: 'Roles for ' + u.full_name, body: [h('p', { class: 'muted' }, 'A role applies to one unit and everything beneath it. You can only give roles whose permissions you hold yourself.'), h('div', { class: 'form-grid' }, field('Role', sel), field('Applies to', unit)), about, out],
        actions: (close) => [h('button', { class: 'btn ghost', onclick: () => { close(); load(); } }, 'Close'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try { const r = await api.post('/admin/users/' + u.id + '/roles', { role_id: Number(sel.value), org_unit_id: Number(unit.value) }); out.replaceChildren(h('div', { class: 'alert ok' }, 'Role assigned.'), h('ul', {}, r.data.roles.map((x) => h('li', {}, A.roleTag(x.role_name, x.role_description), ' · ' + x.unit_name, x.role !== 'member' ? h('button', { class: 'btn ghost sm', onclick: async () => { try { await api.del('/admin/role-assignments/' + x.assignment_id); toast('Removed.'); close(); load(); } catch (ex) { toast(ex.message, 'error'); } } }, 'Remove') : null)))); } catch (x) { out.replaceChildren(h('div', { class: 'alert error' }, x.message)); } }); } }, 'Assign role')] });
    }
    function createForm() {
      const roles = [['', 'Member only'], ...roleList.filter((ro) => !['member', 'super_admin'].includes(ro.slug)).map((ro) => [ro.slug, ro.name])];
      const f = { first_name: input({}), last_name: input({}), email: input({ type: 'email' }), org_unit_id: A.unitSelect('users.manage', ''), role: select(roles, '') };
      const fm = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() }, named('first_name', field('First name', f.first_name)), named('last_name', field('Last name', f.last_name)), named('email', field('Email', f.email)), named('org_unit_id', field('Section', f.org_unit_id)), named('role', field('Role', f.role)));
      modal({ title: 'Create account', body: [fm, roleAbout(f.role, (v) => slugInfo.get(v || 'member'))], actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try {
        const r = await api.post('/admin/users', { first_name: f.first_name.value, last_name: f.last_name.value, email: f.email.value, org_unit_id: Number(f.org_unit_id.value), role: f.role.value || null });
        close(); load(); modal({ title: 'Account created', body: r.data.email_sent ? [h('p', {}, 'We have emailed ' + f.email.value + ' a link to choose a password. The link works for 7 days; after that they can use "Forgot password" on the sign-in page.')] : [h('div', { class: 'alert error' }, 'The email could not be sent.'), h('p', {}, 'Give this temporary password to the person instead. It is shown only once and must be changed at first sign-in.'), h('p', {}, h('code', { style: 'font-size:1.2rem;user-select:all' }, r.data.temporary_password))], actions: (c2) => [h('button', { class: 'btn', onclick: c2 }, 'Done')] });
      } catch (x) { A.formErrors(fm, x); } }); } }, 'Create account')] });
    }
    const apply = debounce(() => { st.q = q.value; st.page = 1; load(); }); q.addEventListener('input', apply);
    const parts = [A.head('Accounts and roles', 'Who can sign in, and what each person can do in their part of the organisation.', h('button', { class: 'btn', onclick: createForm }, icon('plus', 18), 'Create account')), h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field grow' }, h('label', {}, 'Search'), q)), body)];
    if (A.can('roles.manage')) {
      const [roles, perms] = await Promise.all([api.get('/admin/roles'), api.get('/admin/permissions')]);
      parts.push(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'What each role can do'), h('span', { class: 'small muted' }, 'Changes apply immediately')), h('div', { class: 'panel-body stack' },
        roles.data.filter((r) => r.slug !== 'super_admin').map((r) => { const boxes = perms.data.map((p) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: p.name, checked: r.permissions.includes(p.name) }), ' ', p.description || p.name));
          return h('details', {}, h('summary', {}, h('b', {}, r.name), h('span', { class: 'muted small' }, ' · ' + r.permissions.length + ' permissions'), r.description ? h('div', { class: 'small muted role-desc' }, r.description) : null), h('div', { class: 'checklist' }, boxes), h('button', { class: 'btn secondary sm', onclick: (e) => busy(e.currentTarget, async () => { try { await api.put('/admin/roles/' + r.id + '/permissions', { permissions: boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value) }); toast('Permissions saved for ' + r.name + '.'); } catch (x) { toast(x.message, 'error'); } }) }, 'Save ' + r.name)); }))));
    }
    mount(box, ...parts); load();
  } });

  /* ---------------- audit ---------------- */
  A.route('/audit', { title: 'Audit log', perm: 'audit.view', async render(box) {
    const st = { entity_type: '', action: '', page: 1 }, ent = select([['', 'Everything'], ['transaction', 'Finance'], ['member', 'Members'], ['user', 'Accounts'], ['announcement', 'Announcements'], ['event', 'Events'], ['document', 'Documents'], ['org_unit', 'Organisation'], ['role', 'Roles']], '', { 'aria-label': 'Area' }), act = input({ type: 'search', placeholder: 'Action starts with…', 'aria-label': 'Action' }), body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(6));
      try {
        const r = await api.get('/admin/audit', st);
        mount(body, r.data.length ? h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['When', 'Who', 'Action', 'Record', 'From'].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.data.map((a) => h('tr', {}, h('td', { class: 'small' }, WF.dateTime(a.created_at)), h('td', {}, a.actor || 'System'), h('td', {}, h('code', {}, a.action), a.after_json ? h('details', {}, h('summary', { class: 'small' }, 'Details'), h('pre', { class: 'small', style: 'white-space:pre-wrap;max-width:420px' }, (a.before_json ? 'Before: ' + a.before_json + '\n' : '') + 'After: ' + a.after_json)) : null), h('td', { class: 'small' }, a.entity_type + (a.entity_id ? ' #' + a.entity_id : '')), h('td', { class: 'small' }, a.ip || '-')))))) : empty('No entries', 'Nothing matches those filters.', null, 'shield'), pager(r.meta, (p) => { st.page = p; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    const apply = debounce(() => { st.entity_type = ent.value; st.action = act.value; st.page = 1; load(); }); ent.addEventListener('change', apply); act.addEventListener('input', apply);
    mount(box, A.head('Audit log', 'A permanent record of who did what. Entries cannot be edited or deleted.'), h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field' }, h('label', {}, 'Area'), ent), h('div', { class: 'field grow' }, h('label', {}, 'Action'), act)), body)); load();
  } });

  /* ---------------- own account ---------------- */
  A.route('/account', { title: 'My account', async render(box) {
    const me = (await api.get('/me')).data;
    const cur = WF.password({ autocomplete: 'current-password' }), nw = WF.password({ autocomplete: 'new-password' });
    const pf = h('form', { onsubmit: (e) => e.preventDefault() }, named('current_password', field('Current password', cur)), named('password', field('New password', nw, { hint: 'At least 8 characters, with letters and numbers.' })), h('button', { class: 'btn', style: 'margin-top:12px', onclick: (e) => busy(e.currentTarget, async () => { try { await api.post('/me/password', { current_password: cur.value, password: nw.value }); toast('Password changed. Other devices were signed out.'); cur.value = nw.value = ''; load(); } catch (x) { A.formErrors(pf, x); } }) }, 'Change password'));
    const sess = h('div', { class: 'panel-body flush' });
    async function load() {
      const r = (await api.get('/me/sessions')).data;
      mount(sess, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Signed in', 'Last used', 'From', ''].map((c) => h('th', {}, c)))), h('tbody', {}, r.map((s) => h('tr', {}, h('td', { class: 'small' }, WF.dateTime(s.created_at)), h('td', { class: 'small' }, s.last_used_at ? WF.ago(s.last_used_at) : '-'), h('td', { class: 'small' }, (s.client === 'mobile' ? 'Member app' : 'Web') + (s.ip ? ' · ' + s.ip : '')),
        h('td', {}, s.current ? badge('active') : h('button', { class: 'btn ghost sm', onclick: async () => { await api.del('/me/sessions/' + s.id); toast('Session ended.'); load(); } }, 'Sign out'))))))));
    }
    mount(box, A.head('My account', me.full_name + ' · ' + me.email), h('div', { class: 'cols' }, h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Change password')), h('div', { class: 'panel-body' }, pf)), h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'Where you are signed in')), sess)));
    load();
  } });
})();
