const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('/usr/local/lib/node_modules/playwright');
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({serviceWorkers:'block', viewport:{width:390,height:844}});
    // Serve local assets in-process; every other request is blocked, including model APIs.
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === 'http://contacts.test' && ['/', '/skin-plum.css', '/desktop-css.js', '/desktop-widgets.css', '/desktop-widgets.js', '/desktop-studio.js', '/icon.svg', '/manifest.json'].includes(url.pathname)) {
        const file = path.join(__dirname, '..', url.pathname === '/' ? 'index.html' : url.pathname);
        return route.fulfill({body:fs.readFileSync(file),contentType:url.pathname === '/' ? 'text/html' : url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.js') ? 'text/javascript' : 'text/plain'});
      }
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto('http://contacts.test/');
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(async () => {
      charList=[{id:'a',name:'Alice',bindPersonaId:activePersonaId,status:'hello'},{id:'b',name:'Bob',bindPersonaId:activePersonaId,contactGroupId:'orphan'},{id:'h',name:'Hidden',bindPersonaId:activePersonaId,isHidden:true},{id:'o',name:'Other',bindPersonaId:'other'}];
      saveCharList();await dataDB.set(store._realKey('charList'),charList);render('msglist');
    });
    assert.equal(await page.locator('._msgenter').count(),2);
    const open = () => page.getByRole('button',{name:'管理分组',exact:true}).click();
    await open();
    await page.getByLabel('分组名称',{exact:true}).fill('  Friends  ');
    await page.getByRole('button',{name:'新建分组',exact:true}).press('Enter');
    await page.getByLabel('分组名称',{exact:true}).fill(' Friends ');
    await page.getByRole('button',{name:'新建分组',exact:true}).click();
    assert.match(await page.locator('[data-group-error]').textContent(),/同名/);
    await page.getByLabel('Alice的分组').selectOption({label:'Friends'});
    await page.getByRole('button',{name:'重命名',exact:true}).click();
    await page.getByLabel('分组名称',{exact:true}).fill('<b>Friends</b>');
    await page.getByRole('button',{name:'保存名称',exact:true}).click();
    assert.equal(await page.locator('[data-group-list] b').count(),0);
    await page.getByRole('button',{name:'完成',exact:true}).click();
    const group = page.locator('._contact_group').filter({hasText:'<b>Friends</b>'});
    await group.focus();await group.press('Enter');
    assert.equal(await group.getAttribute('aria-expanded'),'false');
    await page.evaluate(()=>{window.contactTestSlot=_currentSlot;_currentSlot='contact-test-other';render('msglist');});
    assert.equal(await page.locator('._contact_group').count(),1);
    await page.evaluate(()=>{_currentSlot=window.contactTestSlot;render('msglist');});
    assert.equal(await group.getAttribute('aria-expanded'),'false');
    assert.equal(await page.locator('._msgenter').count(),1);
    await page.evaluate(() => {const input=document.querySelector('#_msginp');input.value='Alice';input.dispatchEvent(new Event('input'));});
    assert.equal(await page.locator('._msgenter').count(),1);
    assert.equal(await group.getAttribute('aria-expanded'),'true');
    await page.evaluate(() => {const input=document.querySelector('#_msginp');input.value='';input.dispatchEvent(new Event('input'));});
    assert.equal(await group.getAttribute('aria-expanded'),'false');
    await page.reload();await page.locator('#_homeslider').waitFor();await page.evaluate(()=>render('msglist'));
    assert.equal(await group.getAttribute('aria-expanded'),'false');
    // Real export creates a Blob; feed its bytes into the real import dialog.
    const backup = await page.evaluate(async()=>{
      const create=URL.createObjectURL;let saved;
      URL.createObjectURL=blob=>{saved=blob;return create(blob);};
      await exportAllData();URL.createObjectURL=create;
      document.querySelectorAll('.modal-mask').forEach(el=>el.remove());
      return saved.text();
    });
    assert.ok(Object.keys(JSON.parse(backup)).some(k=>k.includes('contactGroups_')));
    await page.evaluate(()=>{store.set('contactGroups_'+activePersonaId,{groups:[],collapsed:[]});importAllData();});
    await page.locator('#_im_text').fill(backup);
    page.once('dialog',dialog=>dialog.accept());
    await page.locator('#_im_btn').click();
    await page.waitForLoadState();await page.locator('#_homeslider').waitFor();await page.evaluate(()=>render('msglist'));
    assert.equal(await group.getAttribute('aria-expanded'),'false');
    await open();
    await page.getByRole('button',{name:'删除',exact:true}).click();
    await page.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'删除',exact:true}).count(),1);
    await page.getByRole('button',{name:'删除',exact:true}).click();
    await page.getByRole('button',{name:'确认删除分组',exact:true}).press('Enter');
    assert.equal(await page.getByRole('button',{name:'删除',exact:true}).count(),0);
    assert.equal(await page.getByLabel('Alice的分组').inputValue(),'');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.equal(await page.getByRole('button',{name:'管理分组',exact:true}).evaluate(el=>el===document.activeElement),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.setViewportSize({width:1280,height:900});
    assert.equal(await page.locator('._msgenter').count(),2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.evaluate(()=>{activePersonaId='other';render('msglist');});
    assert.equal(await page.locator('._msgenter').count(),1);
    assert.match(await page.locator('._msgenter').textContent(),/Other/);
    console.log('PASS contact groups: real DOM CRUD, keyboard, search, refresh, orphan, persona, export/import, mobile/desktop; all network mocked');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
