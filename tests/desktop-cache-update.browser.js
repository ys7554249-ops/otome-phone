const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {chromium}=require('/usr/local/lib/node_modules/playwright');
(async()=>{
  const base='http://127.0.0.1:8000/',browser=await chromium.launch();
  try{
    const context=await browser.newContext({hasTouch:true,viewport:{width:390,height:850}});
    let old=true;
    const worker="self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));self.addEventListener('fetch',e=>{if(e.request.method==='GET')e.respondWith(fetch(e.request));});";
    await context.route('**/*',async r=>{
      if(!r.request().url().startsWith(base))return r.abort();
      if(old&&new URL(r.request().url()).pathname==='/sw.js')return r.fulfill({contentType:'application/javascript',body:worker});
      return r.continue();
    });
    const p=await context.newPage();await p.goto(base);await p.locator('#_homeslider').waitFor();
    await p.evaluate(async()=>{await navigator.serviceWorker.ready;localStorage.setItem('desktop-cache-regression','preserve');});
    old=false;
    await p.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update();});
    await p.reload();await p.locator('#_homeslider').waitFor();
    assert.equal(await p.evaluate(()=>localStorage.getItem('desktop-cache-regression')),'preserve');
    for(const file of ['desktop-studio.js','desktop-widgets.js','desktop-widgets.css','sw.js']){
       const served=await p.evaluate(async file=>{const r=await fetch('./'+file+'?v=20261206-studio-3');return {status:r.status,text:await r.text()};},file);
      assert.equal(served.status,200);assert.equal(served.text,await fs.readFile(file,'utf8'));
    }
    await p.locator('#_app_beauty').tap();await p.locator('#_desktopStudio').tap();
    await p.getByLabel('桌面页面',{exact:true}).selectOption('0');await p.getByRole('button',{name:'移除 时钟',exact:true}).tap();
    await p.locator('[data-action="apply"]').tap();await p.locator('.dw-studio').waitFor({state:'detached'});
    await p.reload();await p.locator('#_homeslider').waitFor();assert.equal(await p.locator('[data-layout-id="clock"]').count(),0);
    console.log('PASS legacy network-first SW upgrade, served bytes, storage preserved, real removal click and reload');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
