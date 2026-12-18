const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    let tableMode='success', release, tablePrompt='', tableCalls=0;
    await context.route('**/*', async route => {
      const url=route.request().url();
      if(url==='https://memory.invalid/v1/chat/completions'){
        const request=route.request().postDataJSON();
        const isTable=request.messages.some(m=>m.content.includes('只输出JSON'));
        let text='已确认：周五书店见面，喜欢红茶。';
        if(isTable){
          tableCalls++;tablePrompt=JSON.stringify(request);
          await new Promise(resolve=>{release=resolve});
          if(tableMode==='http')return route.fulfill({status:503,json:{error:{message:'fixture failure'}}});
          text=tableMode==='invalid'?'档案解析失败':JSON.stringify({profile:[],relation:[],promise:[{k:'见面',v:'周五书店'}],preference:[{k:'饮品',v:'红茶'}]});
        }
        return route.fulfill({json:{choices:[{message:{content:text}}]}});
      }
      if(url.startsWith('http://127.0.0.1:8000/'))return route.continue();
      return route.abort();
    });
    const page=await context.newPage();
    page.on('dialog',dialog=>dialog.accept());
    const response=await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(),fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(()=>{
      memApi={key:'fixture',baseUrl:'https://memory.invalid/v1',model:'fixture'};
      embApi.key='';
      const mem=getCharMemory(C().id);
      mem.summary='已确认：周五书店见面，喜欢红茶。';mem.keyEvents=[];
      saveMsgs(C().id,[{from:'c',text:'周五书店见面，我喜欢红茶。',time:'周四'}]);
      saveGlobalMemory();
    });
    async function open(){
      await page.locator('#_app_msg').click();
      await page.locator('._msgenter').first().click();
      await page.locator('#_chatmenu').click();
      await page.locator('#_mm_memory').click();
    }
    await open();
    await page.locator('#_forcesumm').click();
    await page.waitForFunction(()=>document.querySelector('[data-table-status]')?.textContent.includes('正在更新'));
    while(!release)await new Promise(r=>setTimeout(r,10));
    assert.match(tablePrompt,/已确认/);
    release();release=null;
    await page.waitForFunction(()=>document.querySelector('[data-table-status]')?.textContent==='档案已更新');
    assert.match(await page.locator('._mtshow[data-cat="promise"]').textContent(),/周五书店/);
    assert.match(await page.locator('._mtshow[data-cat="preference"]').textContent(),/红茶/);
    assert.match(await page.locator('._mtshow[data-cat="profile"]').textContent(),/暂无/);
    await page.reload();await page.locator('#_homeslider').waitFor();await open();
    assert.match(await page.locator('._mtshow[data-cat="promise"]').textContent(),/周五书店/);
    await page.evaluate(()=>{memApi={key:'fixture',baseUrl:'https://memory.invalid/v1',model:'fixture'}});
    for(const mode of ['invalid','http']){
      tableMode=mode;
      await page.locator('#_forcesumm').click();
      while(!release)await new Promise(r=>setTimeout(r,10));
      release();release=null;
      await page.waitForFunction(()=>document.querySelector('[data-table-status]')?.textContent.includes('档案更新失败'));
      assert.match(await page.locator('#_memdisplay').textContent(),/周五书店/);
      assert.match(await page.locator('._mtshow[data-cat="promise"]').textContent(),/周五书店/);
    }
    tableMode='success';
    await page.locator('#_historysumm').click();
    while(!release)await new Promise(r=>setTimeout(r,10));
    release();release=null;
    await page.waitForFunction(()=>document.querySelector('[data-table-status]')?.textContent.includes('已检查'));
    assert.equal(tableCalls,4);
    console.log('PASS: visible extraction/recovery, delayed table rendering, structured categories, reload persistence, invalid JSON and HTTP failures; external requests blocked');
  } finally {await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
