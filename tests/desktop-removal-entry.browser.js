const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {chromium}=require('/usr/local/lib/node_modules/playwright');
const base='http://127.0.0.1:8000/';
(async()=>{
  for(const file of ['index.html','desktop-studio.js','desktop-widgets.js','desktop-css.js','desktop-widgets.css','sw.js']){
     const response=await fetch(base+file+'?v=20261206-studio-3');
    assert.equal(response.status,200);assert.equal(await response.text(),await fs.readFile(require('node:path').join(__dirname,'..',file),'utf8'));
  }
  const browser=await chromium.launch({headless:true});
  try{for(const legacy of [false,true]){
    const context=await browser.newContext({viewport:{width:legacy?320:390,height:850},hasTouch:true,isMobile:true});
    // Keep the real service worker enabled; block every external origin, including worker requests.
    await context.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
    const p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
    await p.goto(base);await p.locator('#_homeslider').waitFor();
    if(legacy){
      // Seed only historic data; all editing and navigation below use actual touch controls.
      await p.evaluate(async()=>{store.set('desktopLayout',null);store.set('desktopWidgets',[{id:'wlegacy',type:'note',title:'旧配置保留',body:'原内容',width:1,height:180}]);await new Promise(r=>setTimeout(r,300));});
      await p.reload();await p.locator('#_homeslider').waitFor();
    }
    await p.locator('#_app_beauty').tap();await p.locator('#_desktopStudio').tap();
     const originals=await p.evaluate(()=>DesktopWidgets.originals.filter(([id])=>DesktopWidgets.capability(id).removable));
     assert.equal(originals.length,12);
    for(const [id,label,page] of originals){
      await p.getByLabel('桌面页面',{exact:true}).selectOption(String(page));
      const target='.dw-draft [data-layout-id="'+id+'"]';
      const before=await p.locator(target+' .dw-content').textContent();
      const remove=p.getByRole('button',{name:'移除 '+label,exact:true});
      assert.ok((await remove.boundingBox()).height>=44);
      await remove.tap();assert.equal(await p.locator(target).count(),0);
      assert.match(await p.locator('.dw-status').textContent(),/已移除/);
      assert.match(await p.locator('[data-original-id="'+id+'"]').textContent(),/已移除/);
      await p.locator('[data-action="preview"]').tap();
      await p.frameLocator('.dw-preview').locator('#_homeslider').waitFor();
      assert.equal(await p.frameLocator('.dw-preview').locator('[data-layout-id="'+id+'"]').count(),0);
      await p.locator('[data-action="apply"]').tap();await p.locator('.dw-studio').waitFor({state:'detached'});
      assert.equal(await p.locator('[data-layout-id="'+id+'"]').count(),0);
       assert.match(await p.locator('#_atlasToast').textContent(),/已应用并保存/);
      await p.reload();await p.locator('#_homeslider').waitFor();
      assert.equal(await p.locator('[data-layout-id="'+id+'"]').count(),0);
      await p.getByRole('button',{name:'编辑桌面',exact:true}).tap();
      await p.getByLabel('桌面页面',{exact:true}).selectOption(String(page));
      await p.getByRole('button',{name:'重新添加 '+label,exact:true}).tap();
      await p.locator('[data-action="apply"]').tap();await p.locator('.dw-studio').waitFor({state:'detached'});
      const restored=p.locator('[data-layout-id="'+id+'"] .dw-content');
      assert.equal(await restored.isVisible(),true,id);
      if(!['clock','battery','dayProgress'].includes(id))assert.equal(await restored.textContent(),before,id);
      await p.getByRole('button',{name:'编辑桌面',exact:true}).tap();
      console.log('verified',legacy?'legacy':'fresh',id);
    }
    await p.locator('[data-action="cancel"]').tap();
    await p.goto(base+'?safe=1');await p.locator('#_nc_cancel').tap();await p.getByRole('button',{name:'编辑桌面',exact:true}).tap();
    await p.getByLabel('桌面页面',{exact:true}).selectOption('0');
    await p.evaluate(()=>{delete window.CSSScopeRule;});
    await p.locator('.dw-catalog').getByRole('button',{name:'选择 时钟',exact:true}).tap();
    await p.getByRole('button',{name:'还原默认样式',exact:true}).tap();
    assert.equal(await p.locator('[data-action="apply"]').isDisabled(),false);
    await p.getByRole('button',{name:'移除 时钟',exact:true}).tap();
    await p.locator('[data-action="apply"]').tap();await p.locator('.dw-studio').waitFor({state:'detached'});
    assert.equal(await p.locator('[data-layout-id="clock"]').count(),0);
    if(legacy)assert.equal(await p.locator('[data-layout-id="wlegacy"] .dw-title').textContent(),'旧配置保留');
    const sw=await p.evaluate(async()=>({controlled:!!navigator.serviceWorker.controller,active:(await navigator.serviceWorker.getRegistration()).active.scriptURL}));
    assert.equal(sw.controlled,true);assert.match(sw.active,/sw.js$/);assert.deepEqual(errors,[]);
     console.log('PASS real touch entry, 12 removable widgets remove/preview/apply/reload/restore, safe mode, no @scope, real SW:',legacy?'legacy 320':'fresh 390');
    await context.close();
  }}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
