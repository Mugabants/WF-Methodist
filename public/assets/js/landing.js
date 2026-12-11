/* Landing page: fills "Coming up" and "Latest news" from the public API (items marked "Show without sign-in"). */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => n.setAttribute(k, v));
    kids.flat().forEach((k) => { if (k != null) n.append(k instanceof Node ? k : String(k)); });
    return n;
  };
  const parse = (s) => new Date(String(s).replace(' ', 'T'));
  const when = (s) => parse(s).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ago = (s) => {
    const d = Math.round((Date.now() - parse(s)) / 86400000);
    return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : d < 30 ? d + ' days ago' : parse(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const get = (p) => fetch('/api/v1' + p, { headers: { Accept: 'application/json' } }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
  const empty = (text, href, link) => el('div', { class: 'l-empty' }, text + ' ', el('a', { href }, link));

  get('/public/events').then((r) => {
    const list = (r.data || []).filter((e) => e.status !== 'cancelled').slice(0, 6);
    $('l-events').replaceChildren(...(list.length ? list.map((e) => {
      const d = parse(e.starts_at);
      const tag = e.places_left === 0 ? 'Full' : e.places_left != null ? e.places_left + ' places left' : 'Open to everyone';
      return el('a', { class: 'l-event', href: '/app/#/guest/events/' + e.id },
        el('div', { class: 'datebox', 'aria-hidden': 'true' }, el('b', {}, d.getDate()), el('span', {}, d.toLocaleDateString(undefined, { month: 'short' }))),
        el('div', {}, el('h3', {}, e.title), el('p', {}, when(e.starts_at) + (e.location ? ' · ' + e.location : '')), el('div', { class: 'tag' }, tag)));
    }) : [empty('No public events are planned right now. Members see all events for their section.', '/app/#/login', 'Sign in')]));
  }).catch(() => $('l-events').replaceChildren(empty('Events could not be loaded.', '/app/#/guest/events', 'Try the events page')));

  get('/public/news?per_page=4').then((r) => {
    const list = r.data || [];
    $('l-news').replaceChildren(...(list.length ? list.map((a) => el('a', { class: 'l-news', href: '/app/#/guest/news/' + a.id },
      el('h3', {}, a.title), el('p', {}, a.body), el('div', { class: 'meta' }, ago(a.published_at) + (a.audience ? ' · ' + a.audience : ''))))
      : [empty('No public news yet. Members get every notice for their section.', '/app/#/register', 'Create an account')]));
    if (!list.length) $('l-news').classList.remove('l-list');
  }).catch(() => $('l-news').replaceChildren(empty('News could not be loaded.', '/app/#/guest/news', 'Try the news page')));
})();
