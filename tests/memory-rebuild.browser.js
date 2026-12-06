const assert = require('node:assert/strict');
const { chromium } = require('/usr/local/lib/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    let calls=0, release, delayed=false, onEmbedding;
    await context.route('**/*',async route=>{
      const url=route.request().url();
      if(url==='https://memory.invalid/v1/models')return route.fulfill({json:{data:[{id:'mock-embedding-model'}]}});
      if(url==='https://memory.invalid/v1/embeddings'){
        calls++;
        if(delayed)await new Promise(resolve=>{release=resolve;onEmbedding?.();});
        return route.fulfill({json:{data:[{embedding:[1,0]}]}}).catch(()=>{});
      }
      if(url.startsWith('http://127.0.0.1:8000/'))return route.continue();
      return route.abort();
    });
    const page=await context.newPage();
    await page.goto('http://127.0.0.1:8000/');
    await page.locator('#_homeslider').waitFor();
    await page.evaluate(async()=>{
      embApi={key:'',baseUrl:'https://memory.invalid/v1',model:'mock'};
      getCharMemory(C().id).keyEvents=[];
      addMemoryEvent(C().id,'Historical appointment with a tail fact','chat');
      await dataDB.set(store._realKey('globalMemory'),globalMemory);
      embApi.key='mock';
      const root=document.createElement('div');root.id='test-index';root.style.cssText='position:absolute;inset:0;background:white;padding:20px';app.replaceChildren(root);
      mountVectorIndexPanel(root,C().id);
    });
    const root=page.locator('#test-index');
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('待重建 1'));
    await root.locator('[data-rebuild]').click();
    await page.locator('#_nc_cancel').click();
    assert.equal(calls,0);
    delayed=true;
    await root.locator('[data-rebuild]').click();
    assert.match(await page.locator('#_nc_ok').evaluate(el=>el.parentElement.parentElement.textContent),/收费/);
    await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('重建进度'));
    await root.locator('[data-cancel]').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('已取消'));
    if(release)release();
    delayed=false;
    await page.waitForFunction(()=>!document.querySelector('[data-rebuild]').disabled);
    await root.locator('[data-rebuild]').click();
    await page.locator('#_nc_ok').click();
    await page.waitForFunction(()=>document.querySelector('[data-status]').textContent.includes('已完成'));
    assert.match(await root.locator('[data-status]').textContent(),/当前可用 1\/1/);
    const before=calls;
    await page.evaluate(()=>rebuildMemoryVectors(captureMemoryScope(C().id)));
    assert.equal(calls,before);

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
