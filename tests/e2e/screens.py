"""Visits every admin and member screen, saves screenshots, reports console errors and failed requests."""
import sys, json
from playwright.sync_api import sync_playwright
S = sys.argv[1]
B = sys.argv[2] if len(sys.argv)>2 else 'http://127.0.0.1:8080'
errs = []
def watch(page, tag):
    page.on('console', lambda m: errs.append(f'[{tag}] console.{m.type}: {m.text}') if m.type in ('error',) else None)
    page.on('pageerror', lambda e: errs.append(f'[{tag}] pageerror: {e}'))
    page.on('response', lambda r: errs.append(f'[{tag}] HTTP {r.status} {r.url}') if r.status >= 400 and '/auth/login' not in r.url else None)
with sync_playwright() as p:
    br = p.chromium.launch()
    # ---- admin, desktop ----
    ctx = br.new_context(viewport={'width': 1360, 'height': 900}); pg = ctx.new_page(); watch(pg, 'admin')
    pg.goto(B + '/admin/'); pg.fill('input[name=email]', 'dev.national@example.test'); pg.fill('input[name=password]', 'DevPass2026'); pg.click('button[type=submit]')
    pg.wait_for_selector('.rail', timeout=8000)
    for name in ['dashboard','members','announcements','events','finance','documents','organisation','users','audit','account']:
        pg.goto(f'{B}/admin/#/{name}'); pg.wait_for_timeout(900)
        pg.screenshot(path=f'{S}/shots/admin-{name}.png', full_page=False)
        txt = pg.inner_text('#content')[:90].replace('\n',' | ')
        print('admin', name, '->', txt)
    ctx.close()
    # ---- member, phone ----
    ctx = br.new_context(viewport={'width': 390, 'height': 800}, device_scale_factor=2, is_mobile=True); pg = ctx.new_page(); watch(pg, 'member')
    pg.goto(B + '/app/'); pg.wait_for_selector('.m-auth'); pg.screenshot(path=f'{S}/shots/app-login.png')
    pg.fill('input[type=email]', 'dev.member1@example.test'); pg.fill('input[type=password]', 'DevPass2026'); pg.click('button[type=submit]')
    pg.wait_for_selector('.m-nav', timeout=8000)
    for name in ['home','news','events','card','more','summaries','documents','info','leadership','notifications','profile']:
        pg.goto(f'{B}/app/#/{name}'); pg.wait_for_timeout(900)
        pg.screenshot(path=f'{S}/shots/app-{name}.png')
        print('app', name, '->', pg.inner_text('#main')[:90].replace('\n',' | '))
    ctx.close(); br.close()
print('\nERRORS:'); print('\n'.join(errs) or 'none')
