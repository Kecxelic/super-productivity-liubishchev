"""Offline integration test. Uses the packaged iframe and an intercepted phone page."""
import json
from pathlib import Path
from zipfile import ZipFile
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'mobile/static'
manifest = json.loads((ROOT / 'manifest.json').read_text())
archive = ROOT / f"{manifest['id']}-v{manifest['version']}.zip"
with ZipFile(archive) as z:
    html = z.read('index.html').decode()
    assert html == (ROOT / 'plugin/index.html').read_text()
    assert all(z.read(n) == (ROOT / ('' if n=='manifest.json' else 'plugin') / n).read_bytes() for n in z.namelist())

def check(browser, plugin):
    page = browser.new_page(timezone_id='Asia/Shanghai')
    page.set_default_timeout(4500)
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    def route(r):
        path=r.request.url.split('/')[-1]
        if not path: r.fulfill(content_type='text/html',body=html if plugin else (WEB/'index.html').read_text())
        elif path in ('app.js','style.css'): r.fulfill(path=WEB/path)
        else: r.abort()
    page.route('**/*',route)
    page.add_init_script('''
      window.day='2026-12-29';window.fail=false;window.archiveFail=false;
      window.savingFails=true;window.hooks={};window.parallel=0;window.peak=0;
      window.rows=['专注学习，自我提升','杂活、工作','生活','娱乐','睡眠','其他'].map((title,i)=>({id:String(i),title}));
      window.input=rows.map(({id},i)=>({id,projectId:id,title:i?'长标题'.repeat(30):'<b>示例</b>',timeSpentOnDay:{[day]:60000*(i+1),'2026-12-27':300000}}));
      window.fixture=async()=>{
        parallel++;peak=Math.max(peak,parallel);await new Promise(r=>setTimeout(r,60));parallel--;
        if(fail) throw Error('offline');return {todayStr:day,tasks:input,projects:rows,currentTask:input[0],currentTaskId:'0',snapshotAt:Date.parse(day+'T12:00:00+08:00')};
      };
      window.fetch=async url=>{if(url==='/api/config') return {ok:!savingFails,json:async()=>({ok:!savingFails})}; const snap=await fixture();return {ok:true,json:async()=>snap}};
    '''+('''window.PluginAPI={getAppState:fixture,getDayContext:async()=>({todayStr:day}),
      getArchivedTasks:async()=>{if(archiveFail)throw Error('archive');return []},
      Hooks:new Proxy({},{get:(o,k)=>k}),registerHook:(k,h)=>{hooks[k]=h},
      persistDataSynced:async()=>{if(savingFails)throw Error('write')},loadSyncedData:async()=>null};''' if plugin else ''))
    page.goto('https://test.invalid/')
    page.wait_for_selector('.trend-point')
    assert page.locator('.trend-point').count()==2 and not page.locator('.trend-line').count()
    assert '<b>示例</b>' in page.locator('#active').inner_text() and not page.locator('#active b').count()
    for width in [320,390,540,550,760,1140]:
        page.set_viewport_size({'width':width,'height':810})
        page.wait_for_timeout(100)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'),width
        assert page.evaluate('''()=>{const b=document.querySelector('.bar').getBoundingClientRect();let y=b.top-1;
          return [...document.querySelectorAll('.callout')].every(e=>{let r=e.getBoundingClientRect();let ok=r.top>=y && r.bottom<=b.bottom+1;y=r.bottom;return ok})}'''),width
    page.locator('summary').click()
    page.evaluate('()=>{for(let i=0;i<10;i++)refresh();}')
    page.wait_for_timeout(320)
    assert page.evaluate('peak===1 && document.querySelector("details").open')
    page.locator('[data-key=choreProject]').select_option('')
    page.wait_for_function('document.querySelector("#saved").textContent.includes("未确认")')
    assert page.locator('[data-key=choreProject]').input_value()=='杂活'
    page.evaluate('()=>{input[0].timeSpentOnDay["2026-12-27"]=3600000;return refresh(true)}')
    page.wait_for_function('document.querySelector(".trend-point title").textContent.includes("1h 05min")')
    page.locator('.trend-point').first.click()
    assert page.locator('#date').input_value()=='2026-12-27'
    page.locator('#next').click()
    assert '无计时记录' in page.locator('#warning').inner_text()
    page.locator('#today').click()
    count=page.locator('.task-row').count()
    page.evaluate('()=>{fail=true;return refresh(true)}')
    page.wait_for_selector('#problem')
    assert page.locator('.task-row').count()==count and '过期' in page.locator('#problem').inner_text()
    page.evaluate('()=>{fail=false;archiveFail=true;return refresh(true)}')
    page.wait_for_selector('#problem',state='hidden')
    if plugin: assert '归档' in page.locator('#warning').inner_text()
    page.evaluate('()=>{archiveFail=false;day="2026-12-30";return refresh(true)}')
    page.wait_for_function('document.querySelector("#date").value==="2026-12-30"')
    assert page.locator('.summary strong').first.inner_text()=='0min'
    assert not errors,errors
    print('PASS', 'ZIP' if plugin else 'web', '6 widths, trends, save failure, refresh overlap, offline and rollover')
    page.close()

with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True)
    for plugin in [True,False]: check(browser,plugin)
    browser.close()
