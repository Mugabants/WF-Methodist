"""End-to-end browser tests (Playwright for Python). Needs a running dev server with development data:
  APP_ENV=development php bin/console.php migrate && php bin/console.php seed-dev
  php -S 127.0.0.1:8080 -t public public/index.php
  python3 tests/e2e/e2e.py <screenshot-dir> [base-url]
Login is rate-limited; if you rerun many times, clear the rate_limits table first."""
import sys, re, datetime, time
REF='SLIP-%d' % int(time.time())
from playwright.sync_api import sync_playwright
S=sys.argv[1]; B=sys.argv[2] if len(sys.argv)>2 else 'http://127.0.0.1:8080'
errs=[]; res=[]
def ok(name, cond, extra=''):
    res.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ')+name+(' '+str(extra) if (extra and not cond) else ''))
def watch(pg,tag):
    pg.on('pageerror', lambda e: errs.append(f'[{tag}] pageerror {e}'))
    pg.on('console', lambda m: errs.append(f'[{tag}] console {m.text}') if m.type=='error' and 'status of 4' not in m.text else None)
def admin_login(br, email):
    ctx=br.new_context(viewport={'width':1360,'height':900}); pg=ctx.new_page(); watch(pg,email.split('@')[0])
    pg.goto(B+'/admin/'); pg.fill('input[name=email]',email); pg.fill('input[name=password]','DevPass2026'); pg.click('button[type=submit]'); pg.wait_for_selector('.rail',timeout=8000); return ctx,pg
def modal_btn(pg, text): pg.locator('.modal .btn', has_text=text).last.click()
with sync_playwright() as p:
    br=p.chromium.launch()
    # 1. Branch admin publishes an announcement to their branch
    ctx,pg=admin_login(br,'dev.branch@example.test')
    pg.goto(B+'/admin/#/announcements'); pg.click('text=New announcement')
    pg.fill('.modal input.input >> nth=0','Harvest thanksgiving service'); pg.fill('.modal textarea','Join us on Sunday for the harvest thanksgiving service.')
    pg.locator('.modal .checklist label').first.click()
    modal_btn(pg,'Publish now'); pg.wait_for_selector('.modal >> text=Publish now?'); pg.locator('.modal').last.locator('.btn', has_text='Publish').last.click()
    pg.wait_for_timeout(1200); pg.goto(B+'/admin/#/announcements'); pg.wait_for_timeout(800)
    ok('admin: published announcement appears as Published', 'Harvest thanksgiving' in pg.inner_text('#content') and 'Published' in pg.inner_text('#content'))
    # 2. Event
    pg.goto(B+'/admin/#/events'); pg.click('text=Create event')
    d=datetime.datetime.now()+datetime.timedelta(days=5)
    pg.fill('.modal input.input >> nth=0','Branch prayer retreat'); pg.fill('.modal input[type=datetime-local] >> nth=0', d.strftime('%Y-%m-%dT09:00')); pg.fill('.modal input[type=datetime-local] >> nth=1', d.strftime('%Y-%m-%dT15:00'))
    pg.locator('.modal .checklist label').first.click(); modal_btn(pg,'Save event'); pg.wait_for_timeout(1000)
    ok('admin: event created', 'Branch prayer retreat' in pg.inner_text('#content'))
    ctx.close()
    # 3. Member (branch Grace) sees news + registers for event
    ctx=br.new_context(viewport={'width':390,'height':800},is_mobile=True); pg=ctx.new_page(); watch(pg,'member')
    # find a member of branch Grace: dev.member4 is DVBG (i%4==0 -> index 0 -> DVBG)
    pg.goto(B+'/app/'); pg.fill('input[type=email]','dev.member4@example.test'); pg.fill('input[type=password]','DevPass2026'); pg.click('button[type=submit]'); pg.wait_for_selector('.m-nav')
    pg.goto(B+'/app/#/news'); pg.wait_for_timeout(900)
    ok('member: sees the announcement for their branch', 'Harvest thanksgiving' in pg.inner_text('#main'))
    pg.click('text=Harvest thanksgiving'); pg.wait_for_timeout(700)
    ok('member: announcement opens', 'harvest thanksgiving service' in pg.inner_text('#main').lower())
    pg.goto(B+'/app/#/events'); pg.wait_for_timeout(900); pg.locator('.btn', has_text='Register').first.click(); pg.wait_for_timeout(900)
    ok('member: registered for event', 'Registered' in pg.inner_text('#main'))
    pg.goto(B+'/app/#/card'); pg.wait_for_selector('.mcard svg[role=img]',timeout=5000); pg.screenshot(path=S+'/shots/app-card.png')
    ok('member: card shows QR', pg.locator('.mcard .qr svg').count()==1)
    href=pg.evaluate("document.querySelector('.mcard')?.textContent"); 
    ctx.close()
    # 4. Member of ANOTHER branch (Faith/Joy) must NOT see it
    ctx=br.new_context(viewport={'width':390,'height':800},is_mobile=True); pg=ctx.new_page(); watch(pg,'member2')
    pg.goto(B+'/app/'); pg.fill('input[type=email]','dev.member2@example.test'); pg.fill('input[type=password]','DevPass2026'); pg.click('button[type=submit]'); pg.wait_for_selector('.m-nav')
    pg.goto(B+'/app/#/news'); pg.wait_for_timeout(900)
    ok('member in another branch does NOT see it', 'Harvest thanksgiving' not in pg.inner_text('#main'))
    ctx.close()
    # 5. Treasurer records deposit; branch admin approves; self-approval blocked
    ctx,pg=admin_login(br,'dev.treasurer@example.test')
    pg.goto(B+'/admin/#/finance'); pg.click('text=Record transaction'); pg.wait_for_selector('.modal')
    pg.fill('.modal input[inputmode=decimal]','250.75'); pg.fill('.modal input[maxlength="80"]',REF); modal_btn(pg,'Save transaction'); pg.wait_for_timeout(1200)
    pg.goto(B+'/admin/#/finance'); pg.wait_for_timeout(900)
    ok('treasurer: deposit recorded as pending', REF in pg.inner_text('#content') and 'Pending' in pg.inner_text('#content'))
    pg.locator('tr', has_text=REF).locator('a.rowlink').click(); pg.wait_for_selector('.modal >> text=Transaction'); pg.wait_for_timeout(600)
    ok('treasurer cannot approve own record (no Approve button)', pg.locator('.modal .btn', has_text='Approve').count()==0)
    ctx.close()
    ctx,pg=admin_login(br,'dev.branch@example.test')
    pg.goto(B+'/admin/#/finance'); pg.wait_for_timeout(900); pg.locator('tr', has_text=REF).locator('a.rowlink').click(); pg.wait_for_selector('.modal >> text=Approve'); pg.screenshot(path=S+'/shots/admin-tx-detail.png')
    pg.locator('.modal .btn', has_text='Approve').first.click(); pg.wait_for_selector('.modal >> text=Approve this transaction?'); pg.locator('.modal').last.locator('.btn', has_text='Approve').last.click(); pg.wait_for_timeout(1200)
    pg.keyboard.press('Escape'); pg.goto(B+'/admin/#/finance'); pg.wait_for_timeout(800)
    ok('branch admin approved the deposit', 'Approved' in pg.inner_text('#content'))
    pg.click('button[role=tab]:has-text("Statements")'); pg.wait_for_timeout(1200); pg.screenshot(path=S+'/shots/admin-statement.png')
    ok('statement shows approved income (non-zero)', re.search(r'Income\s*\n?.*', pg.inner_text('#content')) is not None and re.search(r'\$[1-9][\d,]*\.\d\d', pg.inner_text('#content')) is not None)
    with pg.expect_download() as dl: pg.locator('.btn', has_text='PDF').click()
    ok('PDF export downloads', dl.value.suggested_filename.endswith('.pdf'))
    with pg.expect_download() as dl: pg.locator('.btn', has_text='Excel').click()
    ok('Excel export downloads', dl.value.suggested_filename.endswith('.xlsx'))
    # 6. Role restriction: branch admin cannot see organisation or audit sections
    pg.goto(B+'/admin/#/audit'); pg.wait_for_timeout(600)
    ok('branch admin has no audit access', 'No access' in pg.inner_text('#content') or 'Audit' not in pg.inner_text('.rail'))
    ctx.close()
    # 7. Member cannot see finance details via API
    ctx=br.new_context(); pg=ctx.new_page()
    r=pg.request.post(B+'/api/v1/auth/login',data={'email':'dev.member4@example.test','password':'DevPass2026'}); tok=r.json()['data']['token']
    r=pg.request.get(B+'/api/v1/admin/finance/transactions',headers={'Authorization':'Bearer '+tok}); ok('member API: finance transactions forbidden (403)', r.status==403, r.status)
    r=pg.request.get(B+'/api/v1/admin/members',headers={'Authorization':'Bearer '+tok}); ok('member API: member list forbidden (403)', r.status==403, r.status)
    ctx.close(); br.close()
print('\nconsole/page errors:'); print('\n'.join(errs) or 'none')
print(f"\n{sum(1 for _,c in res if c)}/{len(res)} checks passed")
