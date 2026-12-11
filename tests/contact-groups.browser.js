const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('/usr/local/lib/node_modules/playwright');
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({serviceWorkers:'block', viewport:{width:390,height:844}});
    // Use the running preview; block external requests, including model APIs.
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === 'http://127.0.0.1:8000') return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    const response = await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(async () => {
      charList=[{id:'a',name:'Alice',bindPersonaId:activePersonaId,status:'hello'},{id:'b',name:'Bob',bindPersonaId:activePersonaId,contactGroupId:'orphan'},{id:'h',name:'Hidden',bindPersonaId:activePersonaId,isHidden:true},{id:'o',name:'Other',bindPersonaId:'other'}];
      saveCharList();await dataDB.set(store._realKey('charList'),charList);
    });
    await page.locator('#_app_msg').click();
    assert.equal(await page.locator('._msgenter').count(),2);
    await page.evaluate(() => {
      charList.find(c => c.id === 'b').name = 'LongContactName'.repeat(12);
      render('msglist');
    });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({width,height:900});
      const layout = await page.evaluate(() => {
        const group = document.querySelector('._contact_group'), row = document.querySelector('._msgenter');
        return { groupBorder:getComputedStyle(group).borderTopWidth, rowBorder:getComputedStyle(row).borderTopWidth,
          background:getComputedStyle(row).backgroundColor, gap:row.getBoundingClientRect().left-group.getBoundingClientRect().left,
          overflow:document.documentElement.scrollWidth>innerWidth || [...document.querySelectorAll('._msgenter')].some(el => el.scrollWidth > el.clientWidth), arrow:!!group.querySelector('svg') };
      });
      assert.deepEqual(layout,{groupBorder:'0px',rowBorder:'0px',background:'rgba(0, 0, 0, 0)',gap:0,overflow:false,arrow:true});
      assert.equal(await page.getByRole('button',{name:'管理分组',exact:true}).isVisible(),false);
    }
    await page.setViewportSize({width:390,height:844});
    const open = async () => {
      await page.getByRole('button',{name:'微聊菜单',exact:true}).click();
      await page.getByRole('button',{name:'管理分组',exact:true}).click();
    };
    await open();
    await page.getByLabel('分组名称',{exact:true}).fill('Draft');
    await page.getByRole('button',{name:'完成',exact:true}).click();
    assert.equal(await page.getByRole('dialog').count(),1);
    assert.match(await page.locator('[data-group-list]').textContent(),/Draft/);
    await page.getByLabel('Alice的分组').selectOption({label:'Draft'});
    assert.equal(await page.getByRole('dialog').count(),1);
    assert.equal(await page.getByLabel('Alice的分组').inputValue(),await page.evaluate(()=>charList.find(c=>c.id==='a').contactGroupId));
    await page.getByRole('button',{name:'删除',exact:true}).click();
    await page.getByRole('button',{name:'确认删除分组',exact:true}).click();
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
    assert.equal(await page.getByRole('button',{name:'微聊菜单',exact:true}).evaluate(el=>el===document.activeElement),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.setViewportSize({width:1280,height:900});
    assert.equal(await page.locator('._msgenter').count(),2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.evaluate(()=>{activePersonaId='other';render('msglist');});
    assert.equal(await page.locator('._msgenter').count(),1);
    assert.match(await page.locator('._msgenter').textContent(),/Other/);
    console.log('PASS contact groups: real DOM CRUD, keyboard, search, refresh, orphan, persona, export/import, 320/390/1280px flat layout and long names; external network blocked');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
