const assert=require('node:assert/strict');
const {chromium}=require('/usr/local/lib/node_modules/playwright');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{for(const width of [320,390,1280]){
  const context=await browser.newContext({viewport:{width,height:850},serviceWorkers:'block'});
  await context.route('**/*',r=>r.request().url().startsWith('http://127.0.0.1:8000/')?r.continue():r.abort());
  await context.addInitScript(()=>{if(window===window.top)navigator.serviceWorker.register=async()=>({update:async()=>{}});});
  const p=await context.newPage();const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.goto('http://127.0.0.1:8000/');await p.locator('#_homeslider').waitFor();
   const open=async()=>{await p.getByRole('button',{name:'编辑桌面',exact:true}).click();};
  const apply=async()=>{await p.locator('[data-action="apply"]').click();await p.locator('.dw-studio').waitFor({state:'detached'});};
  const choose=id=>p.getByLabel('选择桌面项目',{exact:true}).selectOption(id);
  await open();
   const originals=await p.evaluate(()=>DesktopWidgets.originals.filter(([id])=>DesktopWidgets.capability(id).removable));
   assert.equal(originals.length,12);
  // Every original item must survive hide/apply/reopen/restore/apply with its original content.
  for(const [id,label,page] of originals){
    await p.getByLabel('桌面页面',{exact:true}).selectOption(String(page));await choose(id);
    const before=await p.locator('.dw-draft [data-layout-id="'+id+'"] .dw-content').textContent();
    await p.getByRole('button',{name:'移除组件',exact:true}).click();await apply();
    assert.equal(await p.locator('[data-layout-id="'+id+'"]').count(),0,id+' hidden on home');
    await open();await p.getByLabel('桌面页面',{exact:true}).selectOption(String(page));
    await p.locator('[data-restore-id="'+id+'"]').click();await apply();
    const restored=await p.locator('[data-layout-id="'+id+'"] .dw-content').textContent();
    if(!['clock','battery','dayProgress'].includes(id))assert.equal(restored,before,id+' content restored');
    await open();
  }
  await p.getByLabel('桌面页面',{exact:true}).selectOption('0');
  for(let i=0;i<2;i++){await p.locator('.dw-library button').filter({hasText:'方格'}).click();await p.getByLabel('标题',{exact:true}).fill('手账'+i);}
  const ids=await p.locator('.dw-draft .dw-note').evaluateAll(ns=>ns.map(n=>n.parentElement.dataset.layoutId));assert.equal(new Set(ids).size,2);
  await choose(ids[0]);await p.getByLabel('放置到页面',{exact:true}).selectOption('2');
  await p.getByLabel('横坐标',{exact:true}).fill('120');await p.getByLabel('横坐标',{exact:true}).press('Tab');
  const css='.widget {background:rgb(1, 2, 3)!important} .widget::after {content:"scoped"} @media(min-width:1px){.dw-title{color:rgb(4, 5, 6)!important}} @keyframes pulse {from{opacity:.9}to{opacity:1}} .widget{animation:pulse 10s infinite}';
  await p.getByLabel('组件 CSS',{exact:true}).fill(css);
  const target=p.locator('.dw-draft [data-layout-id="'+ids[0]+'"] .dw-content');
  assert.equal(await target.evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(1, 2, 3)');
  assert.equal(await target.evaluate(n=>getComputedStyle(n,'::after').content),'"scoped"');
  assert.equal(await target.locator('.dw-title').evaluate(n=>getComputedStyle(n).color),'rgb(4, 5, 6)');
  assert.match(await target.evaluate(n=>getComputedStyle(n).animationName),/^dw_/);
  await p.getByLabel('组件 CSS',{exact:true}).fill('body {background:rgb(99,88,77)!important} .widget{color:red}');
  assert.notEqual(await p.locator('body').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(99, 88, 77)');
  await p.getByLabel('组件 CSS',{exact:true}).fill('.widget {color:red');
  assert.equal(await p.locator('[data-action="apply"]').isDisabled(),true);
  await p.getByLabel('组件 CSS',{exact:true}).fill(css);
  await p.getByLabel('组件 CSS',{exact:true}).fill('@import "https://example.invalid/a.css";');assert.equal(await p.locator('[data-action="apply"]').isDisabled(),true);
  assert.equal(await target.evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(1, 2, 3)');
  await p.getByLabel('组件 CSS',{exact:true}).fill(css);await p.locator('[data-action="preview"]').click();
  assert.equal(await p.locator('.dw-preview').getAttribute('sandbox'),'');
  assert.equal(await p.frameLocator('.dw-preview').locator('[data-layout-id="'+ids[0]+'"] .dw-content').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(1, 2, 3)');
  await apply();await p.reload();await p.locator('#_homeslider').waitFor();
  assert.equal(await p.locator('[data-layout-id="'+ids[0]+'"] .dw-content').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(1, 2, 3)');
  assert.notEqual(await p.locator('[data-layout-id="'+ids[1]+'"] .dw-content').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(1, 2, 3)');
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await open();await p.getByLabel('桌面页面',{exact:true}).selectOption('2');await choose(ids[0]);
  await p.getByLabel('组件 CSS',{exact:true}).fill('.widget {display:none}');await choose(ids[0]);await p.getByRole('button',{name:'还原默认样式',exact:true}).click();
  await p.locator('[data-action="cancel"]').click();await p.locator('#_nc_ok').click();
  assert.equal(await p.evaluate(id=>store.get('desktopLayout').nodes[id].css,ids[0]),css);
  assert.equal(await p.evaluate(()=>{const slot=_currentSlot;_currentSlot='isolated';const empty=store.get('desktopLayout',null)===null;_currentSlot=slot;return empty;}),true);
   assert.deepEqual(errors,[]);console.log('PASS all pages',width,': 12 removable widgets hide/restore, multi-instance, cross-page, CSS, pseudo, media, keyframes, sandbox, reload, cancel, slot, mobile');
  await context.close();
 }}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
