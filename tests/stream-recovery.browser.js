const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'));

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', route => route.request().url().startsWith('http://127.0.0.1:8000/') ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('console', msg => { if(msg.type()==='error')console.log(msg.text()); });
    page.on('dialog', dialog => dialog.dismiss());
    const response = await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(), fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8'));
    await page.locator('#_homeslider').waitFor();
    const install = async () => page.evaluate(() => {
      apiList = [{ id:'fixture', provider:'openai', baseUrl:'https://fixture.invalid/v1', key:'fixture-only', model:'fixture' }];
      activeApiId='fixture'; embApi={}; ttsApi={};
      store.set('streamDisplay',true); store.set('autoVoiceEnabled',false); store.set('autoBgMsgEnabled',false);
      const nativeTimeout=window.setTimeout;
      window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===300000?1000:ms,...args);
       const nativeFetch=window.fetch;
       const smartReply=window.getSmartChatReply;
       window.getSmartChatReply=async(...args)=>{const result=await smartReply(...args);window.fixtureResult=result;return result};
       window.fixtureCalls=0;
       window.fetch=(url,options)=>{
         if(!String(url).startsWith('https://fixture.invalid/'))return nativeFetch(url,options);
         window.fixtureCalls++;
        const encoder=new TextEncoder();
        return Promise.resolve(new Response(new ReadableStream({start(controller){
          options.signal.addEventListener('abort',()=>controller.error(new DOMException('Aborted','AbortError')),{once:true});
          window.fixtureChunk=text=>controller.enqueue(encoder.encode('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n'));
           window.fixtureEnd=()=>{controller.enqueue(encoder.encode('data: [DONE]\n\n'));controller.close()};
           window.fixtureEOF=()=>controller.close();
           window.fixtureReason=()=>controller.enqueue(encoder.encode('data: '+JSON.stringify({choices:[{delta:{reasoning_content:'隐藏推理'}}]})+'\n\n'));
           window.fixtureLength=()=>{controller.enqueue(encoder.encode('data: '+JSON.stringify({choices:[{delta:{},finish_reason:'length'}]})+'\n\n'));controller.close()};
          window.fixtureFail=()=>controller.error(new TypeError('fixture disconnected'));
          window.fixtureReady=true;
        }}),{headers:{'Content-Type':'text/event-stream'}}));
      };
      render('chat');
    });
    await install();
    await page.locator('#_ci').fill('测试持续回复');
    await page.locator('#_cadd').click();
    const start = async () => {
      await page.evaluate(()=>window.fixtureReady=false);
      await page.locator('#_creply').click();
      await page.waitForFunction(()=>window.fixtureReady);
    };
    const released = async () => page.waitForFunction(()=>_chatRequestsInFlight.size===0);
    await start();
    for(let i=0;i<12;i++){
      await page.evaluate(i=>fixtureChunk(i===0?'[状态:测试|心声:秘密]\n持续正文':'继续正文'),i);
      await page.waitForTimeout(200);
    }
    assert.equal(await page.locator('#_creply').innerText(),'停止');
    await page.evaluate(()=>fixtureEnd());await released();
    assert.equal(await page.locator('._unfinished-reply').count(),0);
    assert.equal(await page.evaluate(()=>getMsgs().filter(m=>m.from==='u').at(-1).replied),true);
    console.log('PASS active SSE exceeds both old scaled fixed deadlines, commits once');
    const baseline=await page.evaluate(()=>JSON.stringify(getMsgs()));
    await start();await released();
    assert.equal(await page.evaluate(()=>JSON.stringify(getMsgs())),baseline);
    console.log('PASS first-content stall releases controls and preserves conversation');
    await start();await page.evaluate(()=>fixtureChunk('[心声:秘密]\n中断正文已收到'));
    await released();
    assert.match(await page.locator('._unfinished-reply').innerText(),/中断正文已收到/);
    assert.doesNotMatch(await page.locator('._unfinished-reply').innerText(),/秘密/);
    assert.equal(await page.evaluate(()=>JSON.stringify(getMsgs())),baseline);
    await page.reload();await page.locator('#_homeslider').waitFor();await install();
    assert.match(await page.locator('._unfinished-reply').innerText(),/中断正文已收到/);
    console.log('PASS idle stall preserves separate draft across reload');
    await start();await page.evaluate(()=>{fixtureChunk('网络中断正文');fixtureFail()});await released();
    assert.match(await page.locator('._unfinished-reply').innerText(),/网络中断正文/);
    await start();await page.evaluate(()=>{fixtureChunk('手动停止正文');fixtureChunk('节流窗口内最后正文')});
    await page.waitForFunction(()=>[..._chatRequestOwners.values()][0]?.partial.endsWith('节流窗口内最后正文'));
    await page.locator('#_creply').click();await released();
    assert.match(await page.locator('._unfinished-reply').innerText(),/手动停止正文节流窗口内最后正文/);
    await page.reload();await page.locator('#_homeslider').waitFor();await install();
    assert.match(await page.locator('._unfinished-reply').innerText(),/手动停止正文节流窗口内最后正文/);
    await start();
    for(let i=0;i<8;i++){
      await page.evaluate(()=>fixtureReason());
      await page.waitForTimeout(200);
    }
    assert.equal(await page.locator('#_creply').innerText(),'停止');
    assert.doesNotMatch(await page.locator('#_typing').innerText(),/隐藏推理/);
    await page.evaluate(()=>{fixtureChunk('截断正文');fixtureLength()});await released();
    assert.equal(await page.evaluate(()=>fixtureResult.partialText),'截断正文');
    assert.equal(await page.evaluate(()=>fixtureResult.incomplete),true);
    assert.match(await page.locator('._unfinished-reply').innerText(),/截断正文/);
    assert.equal(await page.evaluate(()=>fixtureCalls),1,'no automatic retry');
    await start();await page.evaluate(()=>{fixtureChunk('正常EOF正文');fixtureEOF()});await released();
    assert.equal(await page.evaluate(()=>getMsgs().filter(m=>m.text==='正常EOF正文').length),1);
    assert.equal(await page.locator('._unfinished-reply').count(),0);
    console.log('PASS rapid stop and reload, hidden reasoning activity, length partial propagation, normal EOF and no automatic retry');
    await start();await page.evaluate(()=>{fixtureChunk('重试完整正文');fixtureEnd()});await released();
    assert.equal(await page.locator('._unfinished-reply').count(),0);
    assert.equal(await page.evaluate(()=>getMsgs().filter(m=>m.text==='重试完整正文').length),1);
    console.log('PASS network interruption, manual stop, next request and draft cleanup');
    const beforeRegen=await page.evaluate(()=>JSON.stringify(getMsgs()));
    await page.evaluate(()=>window.fixtureReady=false);
    await page.locator('._regen').last().click();
    await page.waitForFunction(()=>window.fixtureReady);
    assert.equal(await page.evaluate(()=>JSON.stringify(getMsgs())),beforeRegen);
    await page.evaluate(()=>fixtureChunk('重说未完成正文'));
    await page.waitForTimeout(100);
    await page.evaluate(()=>fixtureFail());await released();
    assert.equal(await page.evaluate(()=>JSON.stringify(getMsgs())),beforeRegen);
    assert.match(await page.locator('._unfinished-reply').innerText(),/重说未完成正文/);
    console.log('PASS regeneration failure retains original messages and separate draft');
    await page.evaluate(()=>window.fixtureReady=false);
    await page.locator('._regen').last().click();
    await page.waitForFunction(()=>window.fixtureReady);
    assert.equal(await page.evaluate(()=>JSON.stringify(getMsgs())),beforeRegen);
    await page.evaluate(()=>{fixtureChunk('重说成功替换正文');fixtureEnd()});await released();
    assert.equal(await page.evaluate(()=>getMsgs().filter(m=>m.text==='重试完整正文').length),0);
    assert.equal(await page.evaluate(()=>getMsgs().filter(m=>m.text==='重说成功替换正文').length),1);
    assert.equal(await page.locator('._unfinished-reply').count(),0);
    console.log('PASS successful regeneration replaces original only after completion and clears draft');
    await context.close();
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
