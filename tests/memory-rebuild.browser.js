const assert = require('node:assert/strict');
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    let calls=0, release, delayed=false, onEmbedding, failureStatus=0, slow=false, encoded=false, timeoutAfter=Infinity;
    const vector=Array.from({length:1024},(_,i)=>i===0?0.25:-0.001);
    await context.route('**/*',async route=>{
      const url=route.request().url();
      if(url==='https://memory.invalid/v1/models')return route.fulfill({json:{data:[{id:'mock-embedding-model'}]}});
      if(url==='https://memory.invalid/v1/embeddings'){
        calls++;
        if(failureStatus)return route.fulfill({status:failureStatus,json:{error:{message:'SECRET_KEY private input'}}});
        if(slow)await new Promise(resolve=>setTimeout(resolve,4200));
        if(delayed||calls>timeoutAfter)await new Promise(resolve=>{release=resolve;onEmbedding?.();});
        const request=route.request().postDataJSON();
        return route.fulfill({json:{object:'list',model:'bge-m3',data:[{object:'embedding',index:0,embedding:encoded||request.encoding_format!=='float'?'mock-encoded-vector':vector}],usage:{prompt_tokens:12,total_tokens:12}}}).catch(()=>{});
      }
      if(url.startsWith('http://127.0.0.1:8000/'))return route.continue();
      return route.abort();
    });
    const page=await context.newPage();
    const response=await page.goto('http://127.0.0.1:8000/');
    assert.equal(await response.text(),require('node:fs').readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8'));
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(async()=>{
      embApi={key:'',baseUrl:'https://memory.invalid/v1',model:'bge-m3'};
      getCharMemory(C().id).keyEvents=[];
      addMemoryEvent(C().id,'Historical appointment with a tail fact','chat');
      await dataDB.set(store._realKey('globalMemory'),globalMemory);
      embApi.key='mock';
    });
    await page.locator('#_app_msg').click();
    await page.locator('._msgenter').first().click();
    await page.locator('#_chatmenu').click();
    await page.locator('#_mm_memory').click();
    const root=page.locator('#_vectorindex');
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('待重建 1'));
    await root.locator('[data-rebuild]').click();
    await page.locator('#_nc_cancel').click();
    assert.equal(calls,0);
    delayed=true;
    await root.locator('[data-rebuild]').click();
    assert.match(await page.locator('#_nc_ok').evaluate(el=>el.parentElement.parentElement.textContent),/收费/);
    await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('重建进度'));
    assert.match(await root.locator('[data-status]').textContent(),/单次请求最多等待 90 秒.*可点击取消重建/);
    await root.locator('[data-cancel]').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('已取消'));
    if(release)release();
    delayed=false;slow=true;
    const beforeSingle=calls;
    await page.waitForFunction(()=>!document.querySelector('[data-rebuild]').disabled);
    await root.locator('[data-rebuild]').click();
    await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('已完成'));
    slow=false;
    assert.equal(calls-beforeSingle,1);
    assert.equal(await page.evaluate(async()=>(await dataDB.get(_vecKey(C().id))).filter(v=>v.space===_embeddingSpace()&&v.emb.length===1024).length),1);
    assert.match(await root.locator('[data-status]').textContent(),/当前可用 1\/1/);
    await page.waitForFunction(()=>document.querySelector('[data-rebuild]').disabled);
    const before=calls;
    await page.evaluate(()=>rebuildMemoryVectors(captureMemoryScope(C().id)));
    assert.equal(calls,before);

    await page.evaluate(async()=>{
      embApi.key='';
      for(let i=0;i<15;i++)addMemoryEvent(C().id,'Additional historic event '+i,'chat');
      await dataDB.set(store._realKey('globalMemory'),globalMemory);
      embApi.key='mock';embApi.model='bad-model';
      document.querySelector('.modal-mask').remove();
    });
    await page.locator('#_chatmenu').click();await page.locator('#_mm_memory').click();
    failureStatus=401;const beforeFailure=calls;
    await root.locator('[data-rebuild]').click();await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('HTTP 401'));
    const failureText=await root.locator('[data-status]').textContent();
    assert.match(failureText,/当前可用 0\/16/);assert.match(failureText,/全部失败/);
    assert.match(failureText,/已停止后续请求/);assert.doesNotMatch(failureText,/SECRET_KEY|private input|部分失败/);
    assert.equal(calls-beforeFailure,1);
    failureStatus=503;const beforeAll=calls;
    await root.locator('[data-rebuild]').click();await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('HTTP 503'));
    assert.equal(calls-beforeAll,16);
    assert.match(await root.locator('[data-status]').textContent(),/失败 16.*全部失败/);
    failureStatus=0;
    // Exercise the real usage recorder and IDB implementation after HTTP success.
    encoded=true;const beforeEncoded=calls;
    await root.locator('[data-rebuild]').click();await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('响应格式'));
    assert.equal(calls-beforeEncoded,16);
    assert.match(await root.locator('[data-status]').textContent(),/失败 16.*全部失败.*HTTP 200/);
    assert.match(await root.locator('[data-status]').textContent(),/embedding 为字符串编码，需返回 float 数组/);
    assert.doesNotMatch(await root.locator('[data-status]').textContent(),/mock-encoded-vector/);
    encoded=false;const beforeSuccess=calls;
    await root.locator('[data-rebuild]').click();await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('已完成'));
    assert.equal(calls-beforeSuccess,16);
    assert.match(await root.locator('[data-status]').textContent(),/当前可用 16\/16.*失败 0/);
    const persisted=await page.evaluate(async()=>({
      rows:(await dataDB.get(_vecKey(C().id))).filter(v=>v.space===_embeddingSpace()),
      usage:Object.values(await dataDB.get('modelUsageByDay')).filter(v=>v.requests>=32)
    }));
    assert.equal(persisted.rows.length,16);
    assert.ok(persisted.rows.every(v=>v.emb.length===1024&&v.emb[0]===0.25));
    assert.equal(persisted.usage.length,1);
    assert.ok(persisted.usage[0].input>=32*12);
    const usageFailure=await page.evaluate(async()=>{
      const original=store.get,errors=[];
      store.get=(key,fallback)=>{if(key==='modelUsageByDay')throw new Error('mock usage read failure');return original(key,fallback)};
      try{return {vector:await getEmbedding('usage failure probe',undefined,{onError:e=>errors.push(e)}),errors}}
      finally{store.get=original}
    });
    assert.equal(usageFailure.vector.length,1024);
    assert.deepEqual(usageFailure.errors,[]);
    // Drive the real panel with a simulated clock and one success before timeout.
    await page.evaluate(()=>{embApi.model='timeout-model';document.querySelector('.modal-mask').remove()});
    await page.locator('#_chatmenu').click();await page.locator('#_mm_memory').click();
    await page.clock.install();
    await page.clock.pauseAt(new Date());
    const beforeTimeout=calls;
    timeoutAfter=calls+1;release=null;
    const timeoutStarted=new Promise(resolve=>onEmbedding=resolve);
    await root.locator('[data-rebuild]').click();await page.locator('#_nc_ok').click();
    await timeoutStarted;onEmbedding=null;
    await page.clock.runFor(30001);
    assert.match(await root.locator('[data-status]').textContent(),/重建进度 1\/16.*90 秒.*取消重建/);
    assert.equal(calls-beforeTimeout,2);
    await page.clock.runFor(59999);
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('本次重建已停止'));
    const timeoutText=await root.locator('[data-status]').textContent();
    assert.match(timeoutText,/当前可用 1\/16.*部分失败，成功索引已保留/);
    assert.match(timeoutText,/请求超过 90 秒.*已停止后续请求，剩余 14 项未尝试/);
    assert.match(timeoutText,/无自动重试.*服务端可能仍在处理已发出的请求并计费/);
    await page.clock.runFor(180000);assert.equal(calls-beforeTimeout,2);
    if(release)release();
    timeoutAfter=Infinity;await page.clock.resume();
    await page.evaluate(()=>{embApi.model='bad-model'});
    await page.evaluate(async()=>{
      getCharMemory(C().id).keyEvents=getCharMemory(C().id).keyEvents.slice(0,1);
      await dataDB.set(store._realKey('globalMemory'),globalMemory);
      document.querySelector('.modal-mask').remove();
    });

    const other=await context.newPage();
    await other.goto('http://127.0.0.1:8000/');await other.locator('#_homeslider').waitFor();
    const atomic=tab=>tab.evaluate(async()=>{
      for(let i=0;i<30;i++)await dataDB.update('test-atomic',old=>(old||0)+1);
    });
    await Promise.all([atomic(page),atomic(other)]);
    assert.equal(await page.evaluate(()=>dataDB.get('test-atomic')),60);
    // Both tabs use the actual persisted event and real IDB claims, with Web Locks disabled.
    for(const tab of [page,other])await tab.evaluate(()=>{
      Object.defineProperty(navigator,'locks',{value:undefined,configurable:true});
      embApi={key:'mock',baseUrl:'https://memory.invalid/v1',model:'new-model'};
    });
    const start=calls;
    await Promise.all([page,other].map(tab=>tab.evaluate(()=>rebuildMemoryVectors(captureMemoryScope(C().id)))));
    assert.equal(calls-start,1);
    delayed=true;release=null;
    const embeddingStarted=new Promise(resolve=>onEmbedding=resolve);
    await page.evaluate(()=>{
      embApi.model='delete-race';
      window.rebuildRace=rebuildMemoryVectors(captureMemoryScope(C().id));
    });
    await embeddingStarted;onEmbedding=null;
    await other.evaluate(async()=>{
      const key=store._realKey('globalMemory');
      await dataDB.update(key,saved=>{
        saved[_memKey(C().id)].keyEvents=[];
        saved[_memKey(C().id)]._deleteRevision=1;
        return saved;
      });
    });
    if(release)release();
    assert.equal(await page.evaluate(()=>window.rebuildRace),'cancelled');
    assert.equal(await page.evaluate(async()=>(await dataDB.get(_vecKey(C().id))).some(v=>v.space.includes('delete-race'))),false);
    delayed=false;
    // Real reply controller drops a delayed result after changing greeting and rendering.
    await page.evaluate(()=>{
      embApi.key='';render('chat');saveMsgs(C().id,[]);
      window.getSmartChatReply=()=>new Promise(resolve=>window.releaseReply=resolve);
      render('chat');
    });
    await page.getByText('推进',{exact:true}).click();
    await page.waitForFunction(()=>!!window.releaseReply);
    await page.evaluate(()=>{
      C().currentGreeting=1;saveCharList();render('chat');
      window.releaseReply({text:'LATE_REPLY_MUST_BE_DROPPED',thoughts:''});
    });
    assert.equal(await page.evaluate(()=>getMsgs(C().id).some(m=>(m.text||'').includes('LATE_REPLY'))),false);
    await page.evaluate(()=>{render('settings');});
    await page.locator('#_emb_key').fill('mock');
    await page.locator('#_emb_base').fill('https://memory.invalid/v1');
    await page.locator('#_emb_fetch').click();
    await page.getByLabel('选择 Embedding 模型').selectOption('mock-embedding-model');
    assert.equal(await page.locator('#_emb_model').inputValue(),'mock-embedding-model');
    await page.evaluate(()=>openTtsApiEditor());
    await page.locator('#_taprov').selectOption('minimax');
    await page.locator('._mmmodel[data-v="speech-2.8-hd"]').click();
    assert.equal(await page.locator('#_tmmodel').inputValue(),'speech-2.8-hd');
    console.log('PASS: real DOM confirmation/cancel/status, atomic cross-tab IDB, no-lock deduplication, late reply isolation, embedding and MiniMax selectors');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
