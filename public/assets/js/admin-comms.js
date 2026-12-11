/* Administration: announcements and events. Loaded after admin.js. */
(function () {
  'use strict';
  const { h, mount, icon, badge, toast, modal, confirmDialog, busy, field, input, select, textarea, empty, skeleton, errorBox, pager } = WF;
  const A = window.A, api = A.api;

  /** Audience picker: checkbox list of the units the user may address. Returns {el, value()}. */
  function audiencePicker(perm, selected) {
    const sel = new Set((selected || []).map(Number));
    const units = A.unitsFor(perm);
    const boxes = units.map((u) => {
      const cb = h('input', { type: 'checkbox', value: u.id, checked: sel.has(Number(u.id)), id: 'aud' + u.id });
      return h('label', { class: 'check', for: 'aud' + u.id, style: 'padding-left:' + Math.max(0, u.depth) * 18 + 'px' }, cb, ' ', u.name, ' ', h('span', { class: 'muted small' }, '(' + u.type_name + ')'));
    });
    const el = h('div', { class: 'checklist', role: 'group', 'aria-label': 'Audience', style: 'max-height:200px;overflow:auto' }, boxes.length ? boxes : h('p', { class: 'muted' }, 'You have no units to address.'));
    return { el, value: () => [...el.querySelectorAll('input:checked')].map((i) => Number(i.value)) };
  }
  const formErr = (form, e) => A.formErrors(form, e);
  const named = (name, f) => { f.dataset.name = name; return f; };

  /* ---------------- announcements ---------------- */
  /** "Show without sign-in" checkbox: makes the item visible to anyone with the member-app link. */
  const publicCheck = (on, label) => { const cb = h('input', { type: 'checkbox', checked: !!on }); return { cb, el: h('div', { class: 'wide' }, h('label', { class: 'check' }, cb, h('span', {}, label || 'Show without sign-in')), h('div', { class: 'hint small muted' }, 'Anyone with the member app link can see it, without an account. Leave unticked for members only.')) }; };
  A.publicCheck = publicCheck;
  const CATS = ['general', 'spiritual', 'events', 'finance', 'training', 'news'];

  A.route('/announcements', { title: 'Announcements', perm: 'announcements.manage', async render(box) {
    const st = { status: '', page: 1 };
    const status = select([['', 'All'], ['draft', 'Draft'], ['scheduled', 'Scheduled'], ['published', 'Published'], ['archived', 'Archived']], '', { 'aria-label': 'Status' });
    const body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(5));
      try {
        const r = await api.get('/admin/announcements', st);
        if (!r.data.length) { mount(body, empty('No announcements', st.status ? 'Nothing has this status.' : 'Write your first announcement for your members.', st.status ? null : h('button', { class: 'btn', onclick: () => form(null, load) }, 'New announcement'), 'megaphone')); return; }
        mount(body, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Title', 'Category', 'Status', 'When', 'Delivered', 'Read'].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.data.map((a) => h('tr', {}, h('td', {}, h('a', { class: 'rowlink', href: '#/announcements', onclick: (e) => { e.preventDefault(); detail(a.id, load); } }, a.title), a.priority === 'urgent' ? h('span', { class: 'badge bad', style: 'margin-left:8px' }, 'Urgent') : null),
            h('td', {}, WF.cap(a.category)), h('td', {}, badge(a.status), a.is_public ? h('span', { class: 'badge info', style: 'margin-left:6px' }, 'Public') : null), h('td', { class: 'small' }, WF.dateTime(a.published_at || a.publish_at || a.created_at)),
            h('td', { class: 'num' }, a.delivered), h('td', { class: 'num' }, a.delivered ? Math.round(a.read_count * 100 / a.delivered) + '%' : '-')))))), pager(r.meta, (p) => { st.page = p; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    status.addEventListener('change', () => { st.status = status.value; st.page = 1; load(); });
    mount(box, A.head('Announcements', 'Messages to members, targeted by section, district, province or everyone.', h('button', { class: 'btn', onclick: () => form(null, load) }, icon('plus', 18), 'New announcement')),
      h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field' }, h('label', {}, 'Status'), status)), body));
    load();
  } });

  function form(a, done) {
    const f = {
      title: input({ value: a ? a.title : '', maxlength: 160 }), body: textarea({ rows: 7, maxlength: 10000 }),
      category: select(CATS.map((c) => [c, WF.cap(c)]), a ? a.category : 'general'), priority: select([['normal', 'Normal'], ['urgent', 'Urgent']], a ? a.priority : 'normal'),
      when: input({ type: 'datetime-local', value: a && a.publish_at ? WF.toInputDT(a.publish_at) : '' }),
    };
    f.body.value = a ? a.body : '';
    const pub = publicCheck(a && a.is_public);
    const aud = audiencePicker('announcements.manage', a ? a.targets.map((t) => t.id) : []);
    const files = h('input', { type: 'file', class: 'input', multiple: true, accept: '.pdf,.png,.jpg,.jpeg,.docx,.xlsx' });
    const fm = h('form', { class: 'form-grid', novalidate: true, onsubmit: (e) => e.preventDefault() },
      named('title', field('Title', f.title)), named('body', field('Message', f.body)),
      named('category', field('Category', f.category)), named('priority', field('Priority', f.priority, { hint: 'Urgent messages are marked clearly in the member app.' })),
      named('targets', field('Who should receive it?', aud.el, { class: 'wide', hint: 'Choosing a district includes every section under it.' })),
      named('publish_at', field('Schedule for later (optional)', f.when, { hint: 'Leave empty to publish now or save as a draft.' })),
      pub.el,
      a ? null : named('file', field('Attachments (optional)', files, { hint: 'PDF, images, Word or Excel, up to 8 MB each.' })));
    const payload = (action) => ({ title: f.title.value, body: f.body.value, category: f.category.value, priority: f.priority.value, targets: aud.value(), action, publish_at: f.when.value ? WF.fromInputDT(f.when.value) : null, is_public: pub.cb.checked });
    async function save(action, btn, close) {
      await busy(btn, async () => {
        try {
          let id = a && a.id;
          if (a) await api.patch('/admin/announcements/' + id, payload(action)); else id = (await api.post('/admin/announcements', payload(action === 'publish' ? 'draft' : action))).data.id;
          for (const file of (files.files || [])) { const fd = new FormData(); fd.append('file', file); await api.upload('/admin/announcements/' + id + '/attachments', fd); }
          if (!a && action === 'publish') { const r = await api.post('/admin/announcements/' + id + '/publish'); toast('Published to ' + r.data.recipients + ' members.'); }
          else toast(action === 'schedule' ? 'Scheduled.' : 'Saved.');
          close(); done();
        } catch (e) { formErr(fm, e); }
      });
    }
    modal({ title: a ? 'Edit announcement' : 'New announcement', wide: true, body: fm,
      actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'),
        h('button', { class: 'btn secondary', onclick: (e) => save('draft', e.currentTarget, close) }, 'Save draft'),
        h('button', { class: 'btn secondary', onclick: (e) => save('schedule', e.currentTarget, close) }, 'Schedule'),
        h('button', { class: 'btn', onclick: (e) => { const btn = e.currentTarget, n = aud.value().length; if (!n) { fm.querySelector('[data-name=targets]').setError('Choose at least one audience.'); return; } confirmDialog({ title: 'Publish now?', message: 'Members in the chosen audience will be notified immediately. A published announcement cannot be edited.', confirmLabel: 'Publish', onConfirm: () => save('publish', btn, close) }); } }, 'Publish now')] });
  }

  async function detail(id, done) {
    const m = modal({ title: 'Announcement', wide: true, body: skeleton(4) });
    const bodyEl = m.box.querySelector('.body');
    try {
      const a = (await api.get('/admin/announcements/' + id)).data;
      const acts = [];
      if (a.status === 'draft' || a.status === 'scheduled') {
        acts.push(h('button', { class: 'btn secondary', onclick: () => { m.close(); form(a, done); } }, 'Edit'),
          h('button', { class: 'btn', onclick: () => confirmDialog({ title: 'Publish now?', message: 'Members in the chosen audience will be notified immediately.', confirmLabel: 'Publish', onConfirm: async () => { const r = await api.post('/admin/announcements/' + id + '/publish'); toast('Published to ' + r.data.recipients + ' members.'); m.close(); done(); } }) }, 'Publish now'));
      }
      if (a.status !== 'archived') acts.push(h('button', { class: 'btn ghost', onclick: () => confirmDialog({ title: 'Archive this announcement?', message: 'It will disappear from the member feed.', confirmLabel: 'Archive', danger: true, onConfirm: async () => { await api.post('/admin/announcements/' + id + '/archive'); toast('Archived.'); m.close(); done(); } }) }, 'Archive'));
      mount(bodyEl, h('div', { class: 'stack' },
        h('div', { class: 'row' }, badge(a.status), a.priority === 'urgent' ? h('span', { class: 'badge bad' }, 'Urgent') : null, h('span', { class: 'badge' }, WF.cap(a.category))),
        h('h3', { class: 'serif', style: 'margin:0' }, a.title), h('p', { style: 'white-space:pre-wrap' }, a.body),
        h('p', { class: 'small muted' }, 'Audience: ', a.targets.map((t) => t.name).join(', ')),
        a.status !== 'archived' ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!a.is_public, onchange: async (x) => { try { await api.patch('/admin/announcements/' + id, { is_public: x.target.checked }); toast(x.target.checked ? 'Now visible without sign-in.' : 'Now for members only.'); done(); } catch (er) { toast(er.message, 'error'); x.target.checked = !x.target.checked; } } }), h('span', {}, 'Show without sign-in')) : null,
        a.attachments.length ? h('div', {}, h('b', {}, 'Attachments'), h('ul', {}, a.attachments.map((x) => h('li', {}, h('button', { class: 'btn ghost sm', onclick: () => api.download('/attachments/' + x.id, null, x.original_name).catch((e) => toast(e.message, 'error')) }, icon('download', 16), x.original_name, ' (', WF.bytes(x.size), ')'))))) : null,
        a.status === 'published' ? h('div', { class: 'ledger' }, h('div', {}, h('div', { class: 'fig' }, a.delivered), h('div', { class: 'cap' }, 'Delivered')), h('div', {}, h('div', { class: 'fig' }, a.read_count), h('div', { class: 'cap' }, 'Read')), h('div', {}, h('div', { class: 'fig' }, a.delivered ? Math.round(a.read_count * 100 / a.delivered) + '%' : '-'), h('div', { class: 'cap' }, 'Read rate'))) : null,
        h('div', { class: 'row' }, acts)));
    } catch (e) { mount(bodyEl, errorBox(e)); }
  }

  /* ---------------- events ---------------- */
  A.route('/events', { title: 'Events', perm: 'events.manage', async render(box) {
    const st = { when: 'upcoming', page: 1 };
    const when = select([['upcoming', 'Upcoming'], ['past', 'Past'], ['', 'All']], 'upcoming', { 'aria-label': 'When' });
    const body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(5));
      try {
        const r = await api.get('/admin/events', st);
        if (!r.data.length) { mount(body, empty('No events', 'Create an event so members can see it and register.', h('button', { class: 'btn', onclick: () => eventForm(null, load) }, 'Create event'), 'calendar')); return; }
        mount(body, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Event', 'When', 'Where', 'Status', 'Registered', 'Attended'].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.data.map((e) => h('tr', {}, h('td', {}, h('a', { class: 'rowlink', href: '#/events', onclick: (ev) => { ev.preventDefault(); eventDetail(e.id, load); } }, e.title)), h('td', { class: 'small' }, WF.dateTime(e.starts_at)), h('td', { class: 'small' }, e.location || '-'),
            h('td', {}, badge(e.status)), h('td', { class: 'num' }, e.registered + (e.capacity ? ' / ' + e.capacity : '')), h('td', { class: 'num' }, e.attended)))))), pager(r.meta, (p) => { st.page = p; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    when.addEventListener('change', () => { st.when = when.value; st.page = 1; load(); });
    mount(box, A.head('Events', 'Plan gatherings, take registrations and record attendance.', h('button', { class: 'btn', onclick: () => eventForm(null, load) }, icon('plus', 18), 'Create event')),
      h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field' }, h('label', {}, 'Show'), when)), body));
    load();
  } });

  function eventForm(e, done) {
    const f = { title: input({ value: e ? e.title : '', maxlength: 160 }), description: textarea({ rows: 5 }), location: input({ value: e ? e.location || '' : '' }),
      starts_at: input({ type: 'datetime-local', value: e ? WF.toInputDT(e.starts_at) : '' }), ends_at: input({ type: 'datetime-local', value: e ? WF.toInputDT(e.ends_at) : '' }),
      capacity: input({ type: 'number', min: 1, value: e && e.capacity ? e.capacity : '' }), status: select([['published', 'Published (visible to members)'], ['draft', 'Draft'], ['cancelled', 'Cancelled']], e ? e.status : 'published') };
    f.description.value = e && e.description ? e.description : '';
    const pub = publicCheck(e && e.is_public, 'Show without sign-in, and let people without an account sign up');
    const aud = audiencePicker('events.manage', e ? e.targets.map((t) => t.id) : []);
    const fm = h('form', { class: 'form-grid', novalidate: true, onsubmit: (ev) => ev.preventDefault() },
      named('title', field('Event name', f.title)), named('description', field('Description', f.description, { class: 'wide' })), named('location', field('Location', f.location)),
      named('starts_at', field('Starts', f.starts_at)), named('ends_at', field('Ends', f.ends_at)), named('capacity', field('Capacity (optional)', f.capacity, { hint: 'Leave empty for no limit.' })),
      named('status', field('Status', f.status)), named('targets', field('Who is invited?', aud.el, { class: 'wide' })), pub.el);
    modal({ title: e ? 'Edit event' : 'Create event', wide: true, body: fm,
      actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (ev) => {
        await busy(ev.currentTarget, async () => {
          const data = { title: f.title.value, description: f.description.value || null, location: f.location.value || null, starts_at: WF.fromInputDT(f.starts_at.value), ends_at: WF.fromInputDT(f.ends_at.value),
            capacity: f.capacity.value ? Number(f.capacity.value) : null, status: f.status.value, targets: aud.value(), is_public: pub.cb.checked };
          try { if (e) await api.patch('/admin/events/' + e.id, data); else await api.post('/admin/events', data); toast('Event saved.'); close(); done(); } catch (x) { formErr(fm, x); }
        });
      } }, 'Save event')] });
  }

  async function eventDetail(id, done) {
    const m = modal({ title: 'Event', wide: true, body: skeleton(4) });
    const bodyEl = m.box.querySelector('.body');
    async function render() {
      try {
        const [e, regs] = await Promise.all([api.get('/admin/events/' + id), api.get('/admin/events/' + id + '/registrations', { per_page: 200 })]);
        const ev = e.data, canCheck = A.can('events.checkin');
        mount(bodyEl, h('div', { class: 'stack' },
          h('div', { class: 'row' }, badge(ev.status), ev.is_public ? h('span', { class: 'badge info' }, 'Public') : null, h('span', { class: 'muted' }, WF.dateTime(ev.starts_at) + ' to ' + WF.dateTime(ev.ends_at)), ev.location ? h('span', { class: 'muted' }, '· ' + ev.location) : null),
          ev.description ? h('p', { style: 'white-space:pre-wrap' }, ev.description) : null,
          h('div', { class: 'ledger' }, h('div', {}, h('div', { class: 'fig' }, ev.registered), h('div', { class: 'cap' }, 'Registered')), h('div', {}, h('div', { class: 'fig' }, ev.attended), h('div', { class: 'cap' }, 'Attended')), h('div', {}, h('div', { class: 'fig' }, ev.registered ? Math.round(ev.attended * 100 / ev.registered) + '%' : '-'), h('div', { class: 'cap' }, 'Attendance rate'))),
          h('div', { class: 'row' }, h('button', { class: 'btn secondary', onclick: () => { m.close(); eventForm(ev, done); } }, 'Edit event')),
          h('h4', { style: 'margin:8px 0 0' }, 'Registrations'),
          regs.data.length ? h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Name', 'Member no. / contact', 'Section', 'Status', canCheck ? 'Present' : ''].map((c) => h('th', {}, c)))),
            h('tbody', {}, regs.data.map((r) => h('tr', {}, h('td', {}, r.first_name + ' ' + r.last_name, r.source === 'guest' ? h('span', { class: 'badge', style: 'margin-left:6px', title: 'Signed up without an account' }, 'No account') : null),
              h('td', { class: 'small' }, r.membership_number || '', r.source === 'guest' ? h('div', { class: 'muted' }, [r.email, r.phone].filter(Boolean).join(' · ')) : null), h('td', {}, r.unit_name || '-'), h('td', {}, badge(r.status)),
              h('td', {}, canCheck && r.status === 'registered' ? h('input', { type: 'checkbox', checked: !!r.checked_in_at, 'aria-label': 'Present: ' + r.first_name + ' ' + r.last_name, onchange: async (x) => { try { await api.post('/admin/events/' + id + '/checkin', Object.assign(r.guest_id ? { guest_id: r.guest_id } : { registration_id: r.registration_id }, { present: x.target.checked })); render(); done(); } catch (er) { toast(er.message, 'error'); x.target.checked = !x.target.checked; } } }) : (r.checked_in_at ? 'Yes' : ''))))))) : empty('No registrations yet', ev.is_public ? 'People will appear here when they sign up in the app, with or without an account.' : 'Members will appear here when they register in the app.', null, 'users')));
      } catch (er) { mount(bodyEl, errorBox(er)); }
    }
    render();
  }
  /* ---------------- prayer requests ---------------- */
  A.route('/prayers', { title: 'Prayer requests', perm: 'prayers.moderate', async render(box) {
    const st = { status: 'pending', visibility: '', page: 1 };
    const status = select([['pending', 'Waiting for review'], ['approved', 'Shared / read'], ['hidden', 'Not shared'], ['', 'All']], st.status, { 'aria-label': 'Status' });
    const vis = select([['', 'Wall and leaders-only'], ['branch', 'Section wall'], ['leaders', 'Leaders only']], '', { 'aria-label': 'Audience' });
    const body = h('div', { class: 'panel-body' });
    async function refreshCount() { try { A.prayersPending = (await api.get('/admin/prayers/pending-count')).data.count; const c = document.querySelector('a.nav[href="#/prayers"] .count'); if (c) { if (A.prayersPending) c.textContent = A.prayersPending; else c.remove(); } } catch (e) { /* ignore */ } }
    function decide(p, decision) {
      const note = textarea({ rows: 3, maxlength: 300, placeholder: 'Optional. Sent to the member.' });
      if (decision === 'approved') return busy(document.activeElement, async () => { try { await api.post('/admin/prayers/' + p.id + '/moderate', { decision }); toast(p.visibility === 'leaders' ? 'Marked as read. The member has been told.' : 'Shared on the section wall.'); load(); refreshCount(); } catch (e) { toast(e.message, 'error'); } });
      modal({ title: 'Keep this request off the wall?', body: [h('p', {}, 'The member will be told it was not shared. You can add a kind note, for example that you will follow up personally.'), field('Note to the member', note)],
        actions: (close) => [h('button', { class: 'btn secondary', onclick: close }, 'Cancel'), h('button', { class: 'btn danger', onclick: (e) => busy(e.currentTarget, async () => { try { await api.post('/admin/prayers/' + p.id + '/moderate', { decision: 'hidden', note: note.value || null }); close(); toast('Request not shared.'); load(); refreshCount(); } catch (x) { toast(x.message, 'error'); } }) }, 'Do not share')] });
    }
    async function load() {
      mount(body, skeleton(4));
      try {
        const r = await api.get('/admin/prayers', st);
        if (!r.data.length) { mount(body, empty(st.status === 'pending' ? 'Nothing waiting' : 'No requests', st.status === 'pending' ? 'All prayer requests in your scope have been reviewed.' : 'No prayer requests match these filters.', null, 'heart')); return; }
        mount(body, h('div', { class: 'stack' }, r.data.map((p) => h('article', { class: 'panel', style: 'padding:16px' },
          h('div', { class: 'row spread' }, h('div', {}, h('b', {}, p.member_name), ' ', h('span', { class: 'small muted' }, p.membership_number + ' · ' + p.unit_name)),
            h('div', { class: 'row', style: 'gap:6px' }, p.visibility === 'leaders' ? h('span', { class: 'badge info' }, 'Leaders only') : h('span', { class: 'badge' }, 'Section wall'), p.is_anonymous ? h('span', { class: 'badge' }, 'Anonymous to members') : null, p.answered_at ? h('span', { class: 'badge ok' }, 'Answered') : null, badge(p.status))),
          h('p', { style: 'white-space:pre-wrap;max-width:none;margin:10px 0' }, p.body),
          h('div', { class: 'row spread small muted' }, h('span', {}, 'Sent ' + WF.dateTime(p.created_at) + (p.moderated_at ? ' · reviewed by ' + (p.moderated_by_name || 'a leader') + ' ' + WF.ago(p.moderated_at) : '') + (p.visibility === 'branch' && p.status === 'approved' ? ' · ' + p.prayed_count + ' prayed' : '')),
            h('div', { class: 'row', style: 'gap:8px' },
              p.status !== 'approved' ? h('button', { class: 'btn sm', onclick: () => decide(p, 'approved') }, icon('check', 16), p.visibility === 'leaders' ? 'Mark as read' : 'Share on wall') : null,
              p.status !== 'hidden' && p.visibility === 'branch' ? h('button', { class: 'btn sm secondary', onclick: () => decide(p, 'hidden') }, p.status === 'approved' ? 'Remove from wall' : 'Do not share') : null)),
          p.moderation_note ? h('p', { class: 'small', style: 'margin:8px 0 0' }, 'Note to member: ' + p.moderation_note) : null))), pager(r.meta, (pg) => { st.page = pg; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    status.addEventListener('change', () => { st.status = status.value; st.page = 1; load(); });
    vis.addEventListener('change', () => { st.visibility = vis.value; st.page = 1; load(); });
    mount(box, A.head('Prayer requests', 'Review requests before they appear on a section prayer wall. Leaders-only requests are never shown to other members.'),
      h('div', { class: 'filters row' }, WF.field('Status', status), WF.field('Audience', vis)), body);
    load();
  } });
  /* ---------------- approvals: news, events and documents from members ---------------- */
  A.route('/approvals', { title: 'Approvals', perm: 'content.approve', async render(box) {
    const st = { status: 'pending', kind: '', page: 1 };
    const status = select([['pending', 'Waiting for approval'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['', 'All']], st.status, { 'aria-label': 'Status' });
    const kind = select([['', 'All types'], ['news', 'News'], ['event', 'Events'], ['document', 'Documents']], '', { 'aria-label': 'Type' });
    const body = h('div');
    const KIND = { news: 'News', event: 'Event', document: 'Document' };
    async function refreshCount() { try { A.approvalsPending = (await api.get('/admin/submissions/pending-count')).data.count; const c = document.querySelector('a.nav[href="#/approvals"] .count'); if (c) { if (A.approvalsPending) c.textContent = A.approvalsPending; else c.remove(); } } catch (e) { /* ignore */ } }
    async function decide(x, decision, btn, isPublic) {
      if (decision === 'approved') {
        return busy(btn, async () => { try { await api.post('/admin/submissions/' + x.id + '/review', { decision, is_public: !!isPublic }); toast('Published to ' + x.unit_name + (isPublic ? ', also without sign-in.' : '.')); load(); refreshCount(); } catch (e) { toast(e.message, 'error'); } });
      }
      const note = textarea({ rows: 3, maxlength: 500, placeholder: 'For example: please add the start time.' }), nf = named('note', field('Reason (sent to ' + x.submitted_by_name + ')', note)), fm = h('form', { onsubmit: (e) => e.preventDefault() }, nf);
      modal({ title: 'Reject "' + x.title + '"?', body: [h('p', { class: 'muted' }, 'It will not be published. The person can fix it and send it again.'), fm],
        actions: (close) => [h('button', { class: 'btn secondary', onclick: close }, 'Cancel'), h('button', { class: 'btn danger', onclick: (e) => busy(e.currentTarget, async () => { try { await api.post('/admin/submissions/' + x.id + '/review', { decision: 'rejected', note: note.value }); close(); toast('Rejected. The person has been told why.'); load(); refreshCount(); } catch (err) { formErr(fm, err); } }) }, 'Reject')] });
    }
    function details(x) {
      if (x.kind === 'event') return h('dl', { class: 'kv small', style: 'margin:8px 0' }, h('dt', {}, 'When'), h('dd', {}, WF.dateTime(x.starts_at) + ' to ' + WF.time(x.ends_at)), x.location ? [h('dt', {}, 'Where'), h('dd', {}, x.location)] : null, x.capacity ? [h('dt', {}, 'Places'), h('dd', {}, x.capacity)] : null);
      if (x.kind === 'document') return h('div', { class: 'row', style: 'margin:8px 0' }, h('button', { class: 'btn secondary sm', onclick: () => api.download('/attachments/' + x.attachment_id, null, x.original_name).catch((e) => toast(e.message, 'error')) }, icon('download', 16), (x.original_name || 'File') + (x.size ? ' (' + WF.bytes(x.size) + ')' : '')), h('span', { class: 'small muted' }, x.document_category));
      return x.category ? h('div', { class: 'small muted', style: 'margin-top:4px' }, WF.cap(x.category)) : null;
    }
    async function load() {
      mount(body, skeleton(4));
      try {
        const r = await api.get('/admin/submissions', st);
        if (!r.data.length) { mount(body, h('div', { class: 'panel' }, empty(st.status === 'pending' ? 'Nothing waiting' : 'Nothing here', st.status === 'pending' ? 'Everything members have shared in your scope has been reviewed.' : 'No items match these filters.', null, 'check'))); return; }
        mount(body, h('div', { class: 'stack' }, r.data.map((x) => h('article', { class: 'panel', style: 'padding:14px 16px' },
          h('div', { class: 'row spread' }, h('div', { class: 'row', style: 'gap:8px' }, h('span', { class: 'badge info' }, KIND[x.kind]), h('b', {}, x.title)), badge(x.status === 'rejected' ? 'rejected' : x.status)),
          h('div', { class: 'small muted', style: 'margin-top:4px' }, 'From ' + x.submitted_by_name + ' · for ' + x.unit_name + ' · ' + WF.ago(x.created_at)),
          details(x),
          x.body ? h('p', { style: 'white-space:pre-wrap;max-width:none;margin:8px 0' }, x.body) : null,
          x.status === 'pending'
            ? h('div', { class: 'row', style: 'gap:8px;margin-top:8px' }, ((pc) => [h('button', { class: 'btn sm', onclick: (e) => decide(x, 'approved', e.currentTarget, pc.checked) }, icon('check', 16), 'Approve and publish'), h('label', { class: 'check small', style: 'min-height:0;order:3' }, pc, h('span', {}, 'Also show without sign-in'))])(h('input', { type: 'checkbox' })), h('button', { class: 'btn secondary sm', onclick: (e) => decide(x, 'rejected', e.currentTarget) }, 'Reject'))
            : h('div', { class: 'small muted', style: 'margin-top:6px' }, (x.status === 'approved' ? 'Approved' : 'Rejected') + ' by ' + (x.reviewed_by_name || 'a leader') + ' ' + WF.ago(x.reviewed_at) + (x.review_note ? ': ' + x.review_note : ''))))),
          h('div', { class: 'panel' }, pager(r.meta, (p) => { st.page = p; load(); })));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    status.addEventListener('change', () => { st.status = status.value; st.page = 1; load(); });
    kind.addEventListener('change', () => { st.kind = kind.value; st.page = 1; load(); });
    mount(box, A.head('Approvals', 'News, events and documents that members want to share. Nothing is shown to others until you approve it.'),
      h('div', { class: 'row', style: 'margin-bottom:14px' }, WF.field('Status', status), WF.field('Type', kind)), body);
    load();
  } });
})();
