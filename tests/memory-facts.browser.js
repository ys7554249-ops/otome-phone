const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({serviceWorkers:'block'});
    const payloads=[];
    const fact='周五我会到书店。';
    await page.route('**/*',route=>{
      const url=route.request().url();
      if(url.startsWith('https://chat.invalid/')){
        payloads.push(route.request().postDataJSON());
        return route.fulfill({json:{choices:[{message:{content:fact+'\n到时见\n<memory_facts>'+JSON.stringify([{kind:'承诺',from:'assistant',quote:fact}])+'</memory_facts>'}}]}});
      }
      return url.startsWith('http://127.0.0.1:8000/')?route.continue():route.abort();
    });
    const response=await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(),fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(()=>{
      apiList=[{id:'mock',provider:'openai',baseUrl:'https://chat.invalid/v1',key:'mock-only',model:'mock'}];activeApiId='mock';embApi={};
      store.set('streamDisplay',false);store.set('autoVoiceEnabled',false);store.set('autoBgMsgEnabled',false);
      Object.assign(C(),{avatar:'',offlineMode:false,firstMsg:'',quote:''});
      saveMsgs(C().id,[{from:'system',isSystem:true,text:'内部事件'}]);
    });
    await page.locator('#_app_msg').click();await page.locator('._msgenter').first().click();
    assert.match(await page.locator('#_inputbar').innerText(),/对话条数 · 0/);
    await page.locator('#_ci').fill('周五书店见');await page.locator('#_cadd').click();
    await page.getByText('回复',{exact:true}).click();
    await page.waitForFunction(()=>_chatRequestsInFlight.size===0);
    assert.match(await page.locator('#_inputbar').innerText(),/对话条数 · 3/);
    await page.setViewportSize({width:390,height:844});
    assert.match(await page.locator('#_inputbar').innerText(),/对话条数 · 3/);
    assert.doesNotMatch(await page.locator('#_msglist').innerText(),/memory_facts/);
    const event=await page.evaluate(()=>getCharMemory(C().id).keyEvents.at(-1));
    assert.ok(event.text.includes(fact));assert.ok(event.text.length<100);assert.equal(event.messageIds.length,3);
    await page.getByText('推进',{exact:true}).click();await page.waitForFunction(()=>_chatRequestsInFlight.size===0);
    const request=JSON.stringify(payloads.at(-1));
    assert.equal(request.split(fact).length-1,1,'recent history fact appears exactly once');
    await page.locator('#_chatmenu').click();await page.locator('#_mm_memory').click();
    assert.match(await page.locator('.modal-mask').innerText(),/承诺/);
    assert.match(await page.locator('.modal-mask').innerText(),/5 条聊天消息/);
    await page.evaluate(()=>{
      document.querySelector('.modal-mask').remove();
      addMemoryEvent(C().id,'旧书店约定'+ '旧剧情'.repeat(1000),'chat');
    });
    await page.locator('#_chatmenu').click();await page.locator('#_mm_memory').click();
    const panel=await page.locator('.modal-mask').innerText();
    assert.ok(panel.includes('旧书店约定'));assert.ok(panel.length<5000);
    assert.ok(await page.evaluate(()=>getCharMemory(C().id).keyEvents.at(-1).text.length)>1000);
    console.log('PASS: actual chat entry, 0/3/5 message counts, source facts, request deduplication and bounded legacy display; external traffic blocked');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
