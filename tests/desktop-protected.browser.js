const assert=require('node:assert/strict');
const {chromium}=require('/usr/local/lib/node_modules/playwright');
const base='http://127.0.0.1:8000/';
(async()=>{
 const browser=await chromium.launch();
 try{for(const width of [320,390,1280]){
  const context=await browser.newContext({viewport:{width,height:900}});
  await context.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
  const p=await context.newPage();await p.goto(base);await p.locator('#_homeslider').waitFor();
  await p.locator('#_app_beauty').click();await p.locator('#_desktopStudio').click();
  await p.screenshot({path:'/tmp/opencode/studio-library-'+width+'.png'});
  const apps=await p.evaluate(()=>DesktopWidgets.originals.filter(([id])=>!DesktopWidgets.capability(id).removable));
  assert.equal(apps.length,22);
  for(const [id,label,page] of apps){
   await p.getByLabel('桌面页面',{exact:true}).selectOption(String(page));
   await p.getByLabel('选择桌面项目',{exact:true}).selectOption(id);
   assert.equal(await p.getByRole('button',{name:'移除 '+label,exact:true}).count(),0);
   assert.equal(await p.getByRole('button',{name:'移除组件',exact:true}).count(),0);
   assert.equal(await p.getByLabel('组件 CSS',{exact:true}).count(),0);
  }
  await p.locator('.dw-library button').filter({hasText:'拍立得'}).click();
  await p.getByLabel('标题',{exact:true}).fill('午后的一帧');
  await p.locator('.dw-inspector').scrollIntoViewIfNeeded();
  await p.screenshot({path:'/tmp/opencode/studio-panel-'+width+'.png'});
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const footer=await p.locator('.dw-footer').boundingBox();assert.ok(footer.y+footer.height<=901);
  await p.locator('[data-action="apply"]').click();await p.locator('.dw-studio').waitFor({state:'detached'});
  await p.screenshot({path:'/tmp/opencode/studio-home-'+width+'.png'});
  // Import historic hidden application flags through the real theme import chooser.
  await p.reload();await p.locator('#_app_beauty').click();
  const historic=await p.evaluate(()=>({type:'otome_beauty',store:{desktopWidgets:[],desktopLayout:{nodes:Object.fromEntries(DesktopWidgets.applicationIds.map(id=>[id,{hidden:true,css:'.widget{display:none}',x:0,y:0}]))}}}));
  await p.locator('._beautyTab[data-tab="lib"]').click();await p.locator('#_impbeauty').scrollIntoViewIfNeeded();
  const chooser=p.waitForEvent('filechooser');chooser.catch(()=>{});await p.locator('#_impbeauty').click();
  await (await chooser).setFiles({name:'historic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(historic))});
  await p.locator('#_desktopCanvas0').waitFor();await p.reload();await p.locator('#_desktopCanvas0').waitFor();
  for(const [id,label,page] of apps){
   await p.getByRole('button',{name:'编辑桌面',exact:true}).click();
   await p.getByLabel('桌面页面',{exact:true}).selectOption(String(page));
   await p.locator('[data-action="apply"]').click();await p.locator('.dw-studio').waitFor({state:'detached'});
   const icon=p.locator('[data-layout-id="'+id+'"] .dw-content');await icon.click();
   assert.equal(await p.evaluate(()=>_curPage),({msg:'msglist',dungeon:'dungeons'})[id]||id,label);
   await p.goto(base);await p.locator('#_homeslider').waitFor();
  }
  console.log('PASS protected',width,'22 real route clicks, import/reload visibility, protected controls, library/editor/home screenshots, footer/overflow');
  await context.close();
 }}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
