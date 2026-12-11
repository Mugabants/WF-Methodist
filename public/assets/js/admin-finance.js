/* Administration: finance (transactions, approvals, corrections, statements, contributions, published summaries). Loaded after admin.js. */
(function () {
  'use strict';
  const { h, mount, icon, badge, toast, modal, confirmDialog, busy, field, input, select, textarea, empty, skeleton, errorBox, pager, debounce } = WF;
  const A = window.A, api = A.api;
  const METHODS = [['bank_deposit', 'Bank deposit'], ['cash', 'Cash'], ['mobile_money', 'Mobile money'], ['cheque', 'Cheque'], ['other', 'Other']];
  const named = (n, f) => { f.dataset.name = n; return f; };
  const today = () => new Date().toISOString().slice(0, 10);
  let CATS = [];
  async function cats() { if (!CATS.length) CATS = (await api.get('/admin/finance/categories')).data; return CATS; }
  const amt = (t) => h('span', { class: 'num' + (t.kind === 'reversal' || t.direction === 'expense' ? ' neg' : '') }, WF.money(t.signed_amount));
  const kindLabel = (t) => (t.kind === 'reversal' ? 'Reversal' : WF.cap(t.direction));

  A.route('/finance', { title: 'Finance', perm: 'finance.view', async render(box) {
    await cats();
    const tabs = [['transactions', 'Transactions'], ['statement', 'Statements and reports'], ['contributions', 'Contributions'], ...(A.can('finance.publish') ? [['summaries', 'Member summaries']] : [])];
    const content = h('div');
    let cur = (location.hash.split('?tab=')[1]) || 'transactions';
    const nav = h('div', { class: 'tabs', role: 'tablist' });
    function go(t) {
      cur = t;
      nav.replaceChildren(...tabs.map(([k, l]) => h('button', { role: 'tab', 'aria-selected': k === cur ? 'true' : 'false', class: k === cur ? 'active' : '', onclick: () => go(k) }, l)));
      ({ transactions, statement, contributions, summaries })[cur](content);
    }
    mount(box, A.head('Finance', 'Record deposits, income and expenditure. Every entry is reviewed by a second person before it counts.',
      A.can('finance.record') ? h('button', { class: 'btn', onclick: () => txForm(() => go(cur)) }, icon('plus', 18), 'Record transaction') : null), nav, content);
    go(cur);
  } });

  /* ---------- transactions ---------- */
  function transactions(box) {
    const st = { q: '', status: '', direction: '', unit_id: '', from: '', to: '', page: 1 };
    const q = input({ type: 'search', placeholder: 'Reference or description', 'aria-label': 'Search' });
    const status = select([['', 'All statuses'], ['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']], '', { 'aria-label': 'Status' });
    const dir = select([['', 'Income and expenditure'], ['income', 'Income'], ['expense', 'Expenditure']], '', { 'aria-label': 'Type' });
    const unit = A.unitSelect('finance.view', '', { all: 'Whole scope', attrs: { 'aria-label': 'Unit' } });
    const from = input({ type: 'date', 'aria-label': 'From date' }), to = input({ type: 'date', 'aria-label': 'To date' });
    const body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(6));
      try {
        const r = await api.get('/admin/finance/transactions', st);
        if (!r.data.length) { mount(body, empty('No transactions', 'Nothing matches. Record a deposit or adjust the filters.', null, 'coins')); return; }
        mount(body, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Date', 'Section', 'Category', 'Type', 'Amount', 'Reference', 'Status'].map((c) => h('th', { class: c === 'Amount' ? 'right' : '' }, c)))),
          h('tbody', {}, r.data.map((t) => h('tr', {}, h('td', { class: 'small' }, WF.date(t.occurred_on)), h('td', {}, t.unit_name), h('td', {}, h('a', { class: 'rowlink', href: '#/finance', onclick: (e) => { e.preventDefault(); txDetail(t.id, load); } }, t.category)),
            h('td', {}, kindLabel(t)), h('td', { class: 'right' }, amt(t)), h('td', { class: 'small' }, t.reference || '-'), h('td', {}, badge(t.status), t.proof_count ? h('span', { class: 'small muted', title: 'Proof of payment attached' }, ' ·', icon('file', 14)) : null)))))), pager(r.meta, (p) => { st.page = p; load(); }));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    const apply = debounce(() => { Object.assign(st, { q: q.value, status: status.value, direction: dir.value, unit_id: unit.value, from: from.value, to: to.value, page: 1 }); load(); });
    [q, status, dir, unit, from, to].forEach((el) => el.addEventListener(el === q ? 'input' : 'change', apply));
    mount(box, h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field grow' }, h('label', {}, 'Search'), q), h('div', { class: 'field' }, h('label', {}, 'Status'), status), h('div', { class: 'field' }, h('label', {}, 'Type'), dir),
      h('div', { class: 'field' }, h('label', {}, 'Section or district'), unit), h('div', { class: 'field' }, h('label', {}, 'From'), from), h('div', { class: 'field' }, h('label', {}, 'To'), to)), body));
    load();
  }

  async function txForm(done) {
    await cats();
    const unit = A.unitSelect('finance.record', '');
    const dir = select([['income', 'Income (money received or deposited)'], ['expense', 'Expenditure (money spent)']], 'income');
    const cat = select([], '');
    const fillCats = () => { cat.replaceChildren(...CATS.filter((c) => c.direction === dir.value).map((c) => h('option', { value: c.id }, c.name))); };
    dir.addEventListener('change', fillCats); fillCats();
    const f = { amount: input({ inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off' }), occurred_on: input({ type: 'date', value: today(), max: today() }), payment_method: select(METHODS, 'bank_deposit'),
      reference: input({ maxlength: 80, placeholder: 'Bank slip or receipt number' }), description: textarea({ rows: 3, maxlength: 500 }) };
    const proof = h('input', { type: 'file', class: 'input', accept: '.pdf,.png,.jpg,.jpeg' });
    const fm = h('form', { class: 'form-grid', novalidate: true, onsubmit: (e) => e.preventDefault() },
      named('org_unit_id', field('Section or district', unit)), named('direction', field('Type', dir)), named('category_id', field('Category', cat)), named('amount', field('Amount', f.amount, { hint: 'Numbers only, up to 2 decimals.' })),
      named('occurred_on', field('Date', f.occurred_on)), named('payment_method', field('Payment method', f.payment_method)), named('reference', field('Reference', f.reference, { hint: 'Must be unique within the section.' })),
      named('description', field('Description (optional)', f.description, { class: 'wide' })), named('file', field('Proof of payment (optional)', proof, { class: 'wide', hint: 'PDF or image, up to 6 MB. Can also be added later.' })));
    modal({ title: 'Record transaction', wide: true, body: [h('div', { class: 'alert info' }, 'This entry will be pending until a different authorised person approves it.'), fm],
      actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => {
        await busy(e.currentTarget, async () => {
          try {
            const r = await api.post('/admin/finance/transactions', { org_unit_id: Number(unit.value), direction: dir.value, category_id: Number(cat.value), amount: f.amount.value.trim(), occurred_on: f.occurred_on.value, payment_method: f.payment_method.value, reference: f.reference.value.trim() || null, description: f.description.value.trim() || null });
            if (proof.files[0]) { const fd = new FormData(); fd.append('file', proof.files[0]); try { await api.upload('/admin/finance/transactions/' + r.data.id + '/proof', fd); } catch (x) { toast('Saved, but the proof was not attached: ' + x.message, 'error'); } }
            toast('Transaction recorded and awaiting approval.'); close(); done(); A.refreshPending();
          } catch (x) { A.formErrors(fm, x); }
        });
      } }, 'Save transaction')] });
  }

  async function txDetail(id, done) {
    const m = modal({ title: 'Transaction', wide: true, body: skeleton(5) });
    const bodyEl = m.box.querySelector('.body');
    async function render() {
      try {
        const t = (await api.get('/admin/finance/transactions/' + id)).data;
        const mine = t.created_by === A.me.id;
        const acts = [];
        if (t.status === 'pending' && A.can('finance.approve')) {
          if (mine) acts.push(h('span', { class: 'alert warn' }, 'You recorded this entry, so another authorised person must approve it.'));
          else acts.push(h('button', { class: 'btn', onclick: () => confirmDialog({ title: 'Approve this transaction?', message: WF.money(t.signed_amount) + ' will be counted in reports. Approved records cannot be changed, only corrected.', confirmLabel: 'Approve', onConfirm: async () => { await api.post('/admin/finance/transactions/' + id + '/decision', { decision: 'approved' }); toast('Approved.'); A.refreshPending(); done(); render(); } }) }, icon('check', 18), 'Approve'),
            h('button', { class: 'btn danger', onclick: () => reject(t) }, 'Reject'));
        }
        if (t.kind === 'entry' && t.status === 'approved' && A.can('finance.correct')) acts.push(h('button', { class: 'btn secondary', onclick: () => correct(t) }, 'Correct this record'));
        if (t.status !== 'rejected' && A.can('finance.record')) acts.push(h('label', { class: 'btn secondary', style: 'cursor:pointer' }, icon('plus', 16), 'Add proof', h('input', { type: 'file', class: 'sr-only', accept: '.pdf,.png,.jpg,.jpeg', onchange: async (e) => { const fd = new FormData(); fd.append('file', e.target.files[0]); try { await api.upload('/admin/finance/transactions/' + id + '/proof', fd); toast('Proof attached.'); render(); done(); } catch (x) { toast(x.message, 'error'); } } })));
        const row = (k, v) => h('div', {}, h('dt', { class: 'small muted' }, k), h('dd', { style: 'margin:0 0 10px' }, v));
        mount(bodyEl, h('div', { class: 'stack' },
          h('div', { class: 'row spread' }, h('div', { class: 'row' }, badge(t.status), h('span', { class: 'badge' }, kindLabel(t))), h('div', { class: 'fig', style: 'font-size:1.6rem' }, amt(t))),
          h('dl', { class: 'form-grid' }, row('Category', t.category), row('Section', t.unit_name), row('Date', WF.date(t.occurred_on)), row('Payment method', WF.cap(t.payment_method)), row('Reference', t.reference || '-'), row('Recorded by', t.created_by_name), row('Description', t.description || '-')),
          t.corrects_id ? h('div', { class: 'alert info' }, 'This entry reverses transaction #' + t.corrects_id + '.') : null, t.replaces_id ? h('div', { class: 'alert info' }, 'This entry replaces transaction #' + t.replaces_id + '.') : null,
          t.proofs.length ? h('div', {}, h('b', {}, 'Proof of payment'), h('ul', {}, t.proofs.map((p) => h('li', {}, h('button', { class: 'btn ghost sm', onclick: () => api.download('/attachments/' + p.id, null, p.original_name).catch((e) => toast(e.message, 'error')) }, icon('download', 16), p.original_name))))) : h('p', { class: 'small muted' }, 'No proof of payment attached.'),
          t.approvals.length ? h('div', {}, h('b', {}, 'Review'), h('ul', {}, t.approvals.map((a) => h('li', {}, WF.cap(a.decision) + ' by ' + a.reviewer + ' on ' + WF.dateTime(a.decided_at) + (a.comment ? ': ' + a.comment : '')))) ) : null,
          h('div', { class: 'row' }, acts),
          h('details', {}, h('summary', {}, 'History'), h('ol', { class: 'timeline' }, t.history.map((x) => h('li', {}, WF.cap(x.action.replace('transaction.', '')) + ' · ' + (x.actor || 'System') + ' · ' + WF.dateTime(x.created_at)))))));
      } catch (e) { mount(bodyEl, errorBox(e)); }
    }
    function reject(t) {
      const reason = textarea({ rows: 3, maxlength: 500 }); const fld = named('comment', field('Reason for rejecting', reason)); const fm = h('form', { onsubmit: (e) => e.preventDefault() }, fld);
      modal({ title: 'Reject transaction', body: fm, actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn danger', onclick: async (e) => { await busy(e.currentTarget, async () => { try { await api.post('/admin/finance/transactions/' + id + '/decision', { decision: 'rejected', comment: reason.value }); toast('Rejected.'); close(); A.refreshPending(); done(); render(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Reject')] });
    }
    function correct(t) {
      const reason = textarea({ rows: 3, maxlength: 500 }), withRep = h('input', { type: 'checkbox', id: 'rep' }), amount = input({ value: t.amount, inputmode: 'decimal' }), ref = input({ value: '' }), date = input({ type: 'date', value: t.occurred_on });
      const repBox = h('div', { class: 'hidden form-grid' }, named('amount', field('Correct amount', amount)), named('reference', field('Reference', ref)), named('occurred_on', field('Date', date)));
      withRep.addEventListener('change', () => repBox.classList.toggle('hidden', !withRep.checked));
      const fm = h('form', { onsubmit: (e) => e.preventDefault() }, h('p', {}, 'The original stays on record. A reversal cancels it and, if you add one, a corrected entry replaces it. Both need approval from another person.'),
        named('reason', field('Reason for the correction', reason)), h('label', { class: 'check', for: 'rep' }, withRep, ' Also enter the corrected record'), repBox);
      modal({ title: 'Correct record', wide: true, body: fm, actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => {
        const body = { reason: reason.value }; if (withRep.checked) body.replacement = { category_id: t.category_id, amount: amount.value.trim(), occurred_on: date.value, payment_method: t.payment_method, reference: ref.value.trim() || null, description: t.description };
        try { await api.post('/admin/finance/transactions/' + id + '/correct', body); toast('Correction submitted for approval.'); close(); A.refreshPending(); done(); render(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Submit correction')] });
    }
    render();
  }

  /* ---------- statements and reports ---------- */
  function statement(box) {
    const st = { unit_id: '', from: new Date().getFullYear() + '-01-01', to: today() };
    const unit = A.unitSelect('finance.view', '', { all: 'Whole scope', attrs: { 'aria-label': 'Unit' } }), from = input({ type: 'date', value: st.from }), to = input({ type: 'date', value: st.to });
    const out = h('div', { class: 'stack' });
    async function load() {
      mount(out, skeleton(4));
      try {
        const d = (await api.get('/admin/finance/statement', st)).data; WF.setCurrency(d.currency);
        const months = [...new Set(d.by_month.map((r) => r.month))].sort(), get = (dirn, m) => Number((d.by_month.find((r) => r.month === m && r.direction === dirn) || {}).total || 0) / 100;
        const ex = A.can('finance.export') ? h('div', { class: 'row' }, ['pdf', 'xlsx', 'csv'].map((f) => h('button', { class: 'btn secondary', onclick: (e) => busy(e.currentTarget, () => api.download('/admin/finance/export', { ...st, format: f }, 'finance.' + f).catch((x) => toast(x.message, 'error'))) }, icon('download', 18), f === 'xlsx' ? 'Excel' : f.toUpperCase()))) : null;
        mount(out, h('div', { class: 'ledger' }, h('div', {}, h('div', { class: 'fig' }, WF.money(d.income)), h('div', { class: 'cap' }, 'Income')), h('div', {}, h('div', { class: 'fig' }, WF.money(d.expense)), h('div', { class: 'cap' }, 'Expenditure')), h('div', {}, h('div', { class: 'fig ' + (d.net_minor < 0 ? 'neg' : '') }, WF.money(d.net)), h('div', { class: 'cap' }, 'Net'))),
          h('p', { class: 'small muted' }, 'Approved records only. Reversals are netted against the entries they correct.'), ex,
          h('div', { class: 'cols' },
            h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'By month')), h('div', { class: 'panel-body' }, months.length ? WF.barChart({ labels: months.map((m) => m.slice(2)), series: [{ name: 'Income', values: months.map((m) => get('income', m)), color: '#2f7a78' }, { name: 'Expenditure', values: months.map((m) => get('expense', m)), color: '#b88a2e' }], label: 'Income and expenditure by month', fmt: (v) => WF.money(v) }) : h('p', { class: 'muted' }, 'No approved records in this period.'))),
            h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'By category')), h('div', { class: 'panel-body' }, d.by_category.length ? WF.hbars({ items: d.by_category.map((c) => ({ label: c.category + (c.direction === 'expense' ? ' (spent)' : ''), value: Number(c.total) / 100 })), label: 'Totals by category', fmt: (v) => WF.money(v) }) : h('p', { class: 'muted' }, 'Nothing to show.')))),
          h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', {}, 'By section')), d.by_unit.length ? h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Section', 'Type', 'Total'].map((c) => h('th', {}, c)))), h('tbody', {}, d.by_unit.map((u) => h('tr', {}, h('td', {}, u.unit), h('td', {}, WF.cap(u.direction)), h('td', { class: 'num' }, WF.money(Number(u.total) / 100))))))) : h('div', { class: 'panel-body' }, h('p', { class: 'muted' }, 'Nothing to show.'))));
      } catch (e) { mount(out, errorBox(e, load)); }
    }
    const apply = debounce(() => { st.unit_id = unit.value; st.from = from.value; st.to = to.value; load(); });
    [unit, from, to].forEach((el) => el.addEventListener('change', apply));
    mount(box, h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field' }, h('label', {}, 'Section or district'), unit), h('div', { class: 'field' }, h('label', {}, 'From'), from), h('div', { class: 'field' }, h('label', {}, 'To'), to))), out);
    load();
  }

  /* ---------- contributions ---------- */
  function contributions(box) {
    const st = { status: '' };
    const status = select([['', 'All'], ['open', 'Open'], ['overdue', 'Overdue'], ['paid', 'Paid']], '', { 'aria-label': 'Status' });
    const body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(5));
      try {
        const r = (await api.get('/admin/finance/obligations', st)).data;
        if (!r.length) { mount(body, empty('No contributions expected', 'Set an expected contribution to track who has paid and who is outstanding.', A.can('finance.record') ? h('button', { class: 'btn', onclick: () => obForm(load) }, 'Add expected contribution') : null, 'coins')); return; }
        mount(body, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Contribution', 'Section', 'Member', 'Due', 'Expected', 'Paid', 'Outstanding', 'Status'].map((c) => h('th', {}, c)))),
          h('tbody', {}, r.map((o) => h('tr', {}, h('td', {}, o.description), h('td', {}, o.unit_name), h('td', { class: 'small' }, o.member_name || 'Whole section'), h('td', { class: 'small' }, WF.date(o.due_on)), h('td', { class: 'num' }, WF.money(o.amount)), h('td', { class: 'num' }, WF.money(o.paid)), h('td', { class: 'num' }, WF.money(o.outstanding)), h('td', {}, badge(o.status))))))));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    status.addEventListener('change', () => { st.status = status.value; load(); });
    mount(box, h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('div', { class: 'field' }, h('label', {}, 'Status'), status), h('span', { class: 'grow' }), A.can('finance.record') ? h('button', { class: 'btn', onclick: () => obForm(load) }, icon('plus', 18), 'Add expected contribution') : null), body));
    load();
  }
  function obForm(done) {
    const unit = A.unitSelect('finance.record', ''), f = { description: input({ maxlength: 200, placeholder: 'e.g. Annual subscription 2026' }), amount: input({ inputmode: 'decimal' }), due_on: input({ type: 'date' }) };
    const fm = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() }, named('org_unit_id', field('Section', unit)), named('description', field('What is it for?', f.description)), named('amount', field('Expected amount', f.amount)), named('due_on', field('Due date', f.due_on)));
    modal({ title: 'Expected contribution', body: fm, actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try { await api.post('/admin/finance/obligations', { org_unit_id: Number(unit.value), description: f.description.value, amount: f.amount.value.trim(), due_on: f.due_on.value }); toast('Saved.'); close(); done(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Save')] });
  }

  /* ---------- summaries published to members ---------- */
  function summaries(box) {
    const body = h('div', { class: 'panel-body flush' });
    async function load() {
      mount(body, skeleton(4));
      try {
        const r = (await api.get('/admin/finance/summaries')).data;
        if (!r.length) { mount(body, empty('Nothing published', 'Members only see financial summaries that you publish here. Individual contributions are never shown to members.', h('button', { class: 'btn', onclick: () => pubForm(load) }, 'Publish a summary'), 'file')); return; }
        mount(body, h('div', { class: 'table-wrap' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['Title', 'Section', 'Period', 'Published', ''].map((c) => h('th', {}, c)))), h('tbody', {}, r.map((s) => h('tr', {}, h('td', {}, s.title), h('td', {}, s.unit_name), h('td', { class: 'small' }, WF.date(s.period_start) + ' to ' + WF.date(s.period_end)), h('td', {}, s.unpublished_at ? badge('archived') : badge('published')),
          h('td', {}, s.unpublished_at ? null : h('button', { class: 'btn ghost sm', onclick: () => confirmDialog({ title: 'Withdraw this summary?', message: 'Members will no longer see it.', confirmLabel: 'Withdraw', danger: true, onConfirm: async () => { await api.post('/admin/finance/summaries/' + s.id + '/unpublish'); toast('Withdrawn.'); load(); } }) }, 'Withdraw'))))))));
      } catch (e) { mount(body, errorBox(e, load)); }
    }
    function pubForm(done) {
      const unit = A.unitSelect('finance.publish', ''), f = { title: input({ maxlength: 160, placeholder: 'e.g. Annual summary 2026' }), a: input({ type: 'date', value: new Date().getFullYear() + '-01-01' }), b: input({ type: 'date', value: today() }) };
      const fm = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() }, named('org_unit_id', field('Section or district', unit)), named('title', field('Title', f.title)), named('period_start', field('From', f.a)), named('period_end', field('To', f.b)));
      modal({ title: 'Publish a summary to members', body: [h('div', { class: 'alert info' }, 'Members in this unit will see totals only: income, expenditure and category totals from approved records. No names, references or individual amounts.'), fm],
        actions: (close) => [h('button', { class: 'btn ghost', onclick: close }, 'Cancel'), h('button', { class: 'btn', onclick: async (e) => { await busy(e.currentTarget, async () => { try { await api.post('/admin/finance/summaries', { org_unit_id: Number(unit.value), title: f.title.value, period_start: f.a.value, period_end: f.b.value }); toast('Published to members.'); close(); done(); } catch (x) { A.formErrors(fm, x); } }); } }, 'Publish')] });
    }
    mount(box, h('section', { class: 'panel' }, h('div', { class: 'filters' }, h('p', { class: 'muted small grow' }, 'Approved summaries visible to members.'), h('button', { class: 'btn', onclick: () => pubForm(load) }, icon('plus', 18), 'Publish a summary')), body));
    load();
  }
})();
