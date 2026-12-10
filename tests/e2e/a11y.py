"""Automated accessibility measurements (contrast, touch targets, names, landmarks, reflow, focus).
Usage: python3 tests/e2e/a11y.py [base-url]. Needs the dev server and development data (see e2e.py).
This catches only part of WCAG; keyboard-only and screen-reader testing by a person is still needed."""
import sys, json
from playwright.sync_api import sync_playwright
B = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8080'
JS = r"""
() => {
  const out = {contrast: [], small: [], noname: [], unlabeled: [], meta: {}};
  const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(s => parseFloat(s)); return {r:p[0], g:p[1], b:p[2], a: p.length > 3 ? p[3] : 1}; };
  const lum = ({r,g,b}) => { const f = v => { v/=255; return v <= .03928 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4); }; return .2126*f(r)+.7152*f(g)+.0722*f(b); };
  const blend = (fg, bg) => ({r: fg.r*fg.a + bg.r*(1-fg.a), g: fg.g*fg.a + bg.g*(1-fg.a), b: fg.b*fg.a + bg.b*(1-fg.a), a: 1});
  const bgOf = el => { let layers = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage !== 'none') return {grad: true}; const c = parse(cs.backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a === 1) break; } } let base = {r:255,g:255,b:255,a:1}; for (let i = layers.length-1; i >= 0; i--) base = blend(layers[i], base); return base; };
  const visible = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
  const seen = new Set();
  document.querySelectorAll('body *').forEach(el => {
    if (!visible(el)) return;
    const own = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!own) return;
    const cs = getComputedStyle(el); const fg = parse(cs.color); const bg = bgOf(el);
    if (!fg || bg.grad) return;
    const f = blend(fg, bg); const L1 = lum(f), L2 = lum(bg); const ratio = (Math.max(L1,L2)+.05)/(Math.min(L1,L2)+.05);
    const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight) >= 700; const large = size >= 24 || (size >= 18.66 && bold);
    const need = large ? 3 : 4.5;
    if (ratio < need) { const key = el.tagName + cs.color + JSON.stringify(bg) + own.slice(0,20); if (!seen.has(key)) { seen.add(key); out.contrast.push({text: own.slice(0,40), ratio: +ratio.toFixed(2), need, fg: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`, size}); } }
  });
  const inter = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=tab],summary';
  document.querySelectorAll(inter).forEach(el => {
    if (!visible(el) && !(el.type === 'file')) return;
    const r = el.getBoundingClientRect();
    if (el.type !== 'file' && el.type !== 'checkbox' && (r.width < 44 || r.height < 44) && getComputedStyle(el).display !== 'inline') out.small.push({tag: el.tagName, text: (el.innerText || el.getAttribute('aria-label') || el.name || '').trim().slice(0,30), w: Math.round(r.width), h: Math.round(r.height)});
    const name = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || '').trim();
    const labelled = el.id && document.querySelector(`label[for="${el.id}"]`) || el.closest('label') || el.getAttribute('aria-labelledby');
    if (['INPUT','SELECT','TEXTAREA'].includes(el.tagName)) { if (!labelled && !el.getAttribute('aria-label')) out.unlabeled.push({tag: el.tagName, type: el.type, ph: el.placeholder}); }
    else if (!name) out.noname.push({tag: el.tagName, cls: el.className, href: el.getAttribute('href')});
  });
  out.meta = {lang: document.documentElement.lang, title: document.title, h1: document.querySelectorAll('h1').length, main: document.querySelectorAll('main,[role=main]').length, nav: document.querySelectorAll('nav').length, skip: !!document.querySelector('a[href="#main"],a[href="#content"],.skip'), hscroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, imgNoAlt: [...document.images].filter(i => !i.hasAttribute('alt')).length};
  return out;
}
"""
def login_admin(pg, email):
    pg.goto(B + '/admin/'); pg.fill('input[name=email]', email); pg.fill('input[name=password]', 'DevPass2026'); pg.click('button[type=submit]'); pg.wait_for_selector('.rail')
def login_app(pg, email):
    pg.goto(B + '/app/'); pg.fill('input[type=email]', email); pg.fill('input[type=password]', 'DevPass2026'); pg.click('button[type=submit]'); pg.wait_for_selector('.m-nav')
report = {}
with sync_playwright() as p:
    br = p.chromium.launch()
    def run(label, ctxargs, pages, login=None):
        ctx = br.new_context(**ctxargs); pg = ctx.new_page()
        if login: login(pg)
        for name, url in pages:
            pg.goto(B + url); pg.wait_for_timeout(700)
            report[f'{label}:{name}'] = pg.evaluate(JS)
        return ctx, pg
    ctx = br.new_context(viewport={'width': 1360, 'height': 900}); pg = ctx.new_page(); pg.goto(B + '/admin/'); pg.wait_for_timeout(500); report['admin:login'] = pg.evaluate(JS); ctx.close()
    ctx, pg = run('admin', {'viewport': {'width': 1360, 'height': 900}}, [(n, f'/admin/#/{n}') for n in ['dashboard','members','announcements','events','finance','documents','organisation','users','audit']], lambda pg: login_admin(pg, 'dev.national@example.test'))
    pg.goto(B + '/admin/#/finance'); pg.wait_for_timeout(500); pg.click('text=Record transaction'); pg.wait_for_timeout(500); report['admin:finance-modal'] = pg.evaluate(JS)
    ctx.close()
    ctx = br.new_context(viewport={'width': 390, 'height': 800}, is_mobile=True); pg = ctx.new_page(); pg.goto(B + '/app/'); pg.wait_for_timeout(500); report['app:login'] = pg.evaluate(JS)
    pg.goto(B + '/app/#/register'); pg.wait_for_timeout(700); report['app:register'] = pg.evaluate(JS); ctx.close()
    ctx, pg = run('app', {'viewport': {'width': 390, 'height': 800}, 'is_mobile': True}, [(n, f'/app/#/{n}') for n in ['home','news','events','card','more','summaries','documents','info','leadership','notifications','profile']], lambda pg: login_app(pg, 'dev.member4@example.test'))
    ctx.close()
    # reflow at 320 css px (equivalent to 400% zoom on 1280) for member app and admin
    ctx = br.new_context(viewport={'width': 320, 'height': 700}); pg = ctx.new_page(); login_app(pg, 'dev.member4@example.test')
    for n in ['home','news','events','card','profile']:
        pg.goto(B + f'/app/#/{n}'); pg.wait_for_timeout(600); report[f'reflow320-app:{n}'] = {'hscroll': pg.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1')}
    ctx.close()
    ctx = br.new_context(viewport={'width': 320, 'height': 700}); pg = ctx.new_page(); login_admin(pg, 'dev.national@example.test')
    for n in ['dashboard','members','finance','announcements']:
        pg.goto(B + f'/admin/#/{n}'); pg.wait_for_timeout(700); report[f'reflow320-admin:{n}'] = {'hscroll': pg.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth + 1')}
    ctx.close(); br.close()
json.dump(report, open(sys.argv[2] if len(sys.argv) > 2 else '/dev/null', 'w'))
# ---- summary ----
agg = {'contrast': {}, 'small': {}, 'noname': {}, 'unlabeled': {}}
for k, v in report.items():
    for cat in agg:
        for item in v.get(cat, []):
            key = json.dumps({a: b for a, b in item.items() if a not in ('w', 'h')} if cat != 'contrast' else {a: b for a, b in item.items() if a in ('fg', 'bg', 'ratio', 'need')}, sort_keys=True)
            agg[cat].setdefault(key, set()).add(k.split(':')[0] + ':' + k.split(':')[1])
for cat, d in agg.items():
    print(f'\n== {cat.upper()} ({len(d)} distinct)')
    for key, pages in sorted(d.items(), key=lambda x: -len(x[1]))[:14]: print(' ', key[:150], '<-', len(pages), 'page(s)')
print('\n== PAGE META (missing items)')
for k, v in report.items():
    m = v.get('meta')
    if m: 
        issues = [x for x, bad in [('no lang', not m['lang']), ('no <main>', m['main'] == 0), ('h1 count %d' % m['h1'], m['h1'] != 1), ('hscroll', m['hscroll']), ('no skip link', not m['skip'])] if bad]
        if issues: print(' ', k, '->', ', '.join(issues))
print('\n== REFLOW @320px (horizontal scroll = fail)')
for k, v in report.items():
    if k.startswith('reflow'): print(' ', k, 'FAIL' if v['hscroll'] else 'ok')
