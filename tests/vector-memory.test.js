const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const between = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
function harness(extra = {}) {
  const db = new Map(), calls = [];
  let slot = 'default', id = 0;
  const c = { id: 'c1', name: 'Lin', offlineMode: false };
  const ctx = {
    console: { log() {}, error() {}, warn() {} },
    charList: [c], activeCharId: c.id, currentQuote: null,
    store: { cache:{}, get: (key, fallback) => fallback, set() {}, _realKey: key => `slot_${slot}::${key}` },
    dataDB: {
      get: async key => structuredClone(db.get(key)),
      set: async (key, value) => { db.set(key, structuredClone(value)); },
    },
    embApi: { key: 'mock', baseUrl: 'https://example.test/v1', model: 'model-a' },
    fetch: async (url, options) => {
      calls.push({ url, ...JSON.parse(options.body) });
      return { ok: true, json: async () => ({ data: [{ embedding: [1, 0] }] }) };
    },
    AbortSignal, AbortController, _recordModelUsage() {}, uid: () => `id${++id}`,
    getMsgs: () => [], saveMsgs() {}, saveCharList() {}, alert() {},
    getMemApi: () => ({ key: 'mock' }), askAIJson: async () => null,
    getApi: () => ({ key: 'mock' }), window:{}, worldBooks:[], styleBooks:[],
    _personaAvatarB64: async () => null, liveCtx: () => '',
    setTimeout, clearTimeout,
    ...extra,
  };
  vm.runInNewContext(between('let globalMemory=', 'function refreshPlaceUnlocks('), ctx);
  ctx.sysPrompt = (_stable, role, _text, _context, options) => ctx.getMemoryPromptText(role.id, options);
  vm.runInNewContext(between('function _recentCheckup(', 'function liveCtx(')
    + between('window.getSmartChatReply =', '// 全局单例：监听互动卡片'), ctx);
  return { ctx, c, db, calls, switchSlot(value) { slot = value; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('vector eligibility precedes topK and returns original event provenance', async () => {
  const {ctx,c,db}=harness();
  ctx.embApi.key='';
  for(let i=0;i<8;i++)ctx.addMemoryEvent(c.id,`Source fact ${i}`,'chat','online',false,[{_memoryId:`msg-${i}`}]);
  const events=ctx.getCharMemory(c.id).keyEvents;
  db.set(ctx._vecKey(c.id),events.map(e=>({text:e.text,source:e.source,emb:[1,0],space:ctx._embeddingSpace()})));
  ctx.embApi.key='mock';
  const hits=await ctx.searchMemoryByVector(c.id,'related question',1,ctx.captureMemoryScope(c.id),e=>e.messageIds.includes('msg-7'));
  assert.equal(hits.length,1);assert.equal(hits[0].id,events[7].id);
  assert.deepEqual(Array.from(hits[0].messageIds),['msg-7']);
});

test('bge-m3 float encoding writes a vector with one request', async () => {
  const requests=[],errors=[];
  const {ctx,c,db}=harness({fetch:async(_url,{body})=>{
    const request=JSON.parse(body);requests.push(request);
    return {ok:true,status:200,json:async()=>({data:[{embedding:request.encoding_format==='float'?[0.25,-0.001]:'mock-encoded-vector'}]})};
  }});
  ctx.embApi.key='';ctx.addMemoryEvent(c.id,'historic appointment','chat');
  ctx.embApi.key='mock';ctx.embApi.model='bge-m3';
  const scope=ctx.captureMemoryScope(c.id);
  assert.equal(await ctx.rebuildMemoryVectors(scope,{onError:e=>errors.push(e)}),'complete');
  assert.equal(requests.length,1);
  assert.equal(requests[0].model,'bge-m3');
  assert.equal(requests[0].encoding_format,'float');
  assert.deepEqual(db.get(scope.key)[0].emb,[0.25,-0.001]);
  assert.deepEqual(errors,[]);
});

test('embedding validation distinguishes response shapes using only fixed diagnostics', async () => {
  for(const [payload,reason] of [
    [{},'响应缺少有效的 data 数组'],
    [{data:[]},'响应缺少有效的 data 数组'],
    [{data:[{}]},'响应缺少 embedding 字段'],
    [{data:[{embedding:'SECRET_KEY private vector'}]},'embedding 为字符串编码，需返回 float 数组'],
    [{data:[{embedding:{secret:'SECRET_KEY'}}]},'embedding 类型无效，需返回数组'],
    [{data:[{embedding:[]}]},'embedding 为空数组'],
    [{data:[{embedding:[1,'SECRET_KEY']}]},'embedding 含非数值或非有限数值'],
    [{data:[{embedding:[Infinity]}]},'embedding 含非数值或非有限数值'],
    [{data:[{embedding:[0,0]}]},'embedding 为全零数组'],
  ]){
    let calls=0;const errors=[];
    const {ctx}=harness({fetch:async()=>{
      calls++;return {ok:true,status:200,json:async()=>payload};
    }});
    assert.equal(await ctx.getEmbedding('private input',undefined,{onError:e=>errors.push(e)}),null);
    assert.equal(calls,1);
    assert.deepEqual(JSON.parse(JSON.stringify(errors)),[{category:'响应格式',status:200,reason,fatal:false}]);
  }
});

test('fatal configuration errors stop a 16-event rebuild and expose only safe diagnostics', async () => {
  for(const status of [401,403,404,400]){
    let calls=0;const errors=[];
    const {ctx,c}=harness({fetch:async()=>{
      calls++;return {ok:false,status,json:async()=>({error:{message:'model not supported SECRET_KEY private input'}})};
    }});
    ctx.embApi.key='';
    for(let i=0;i<16;i++)ctx.addMemoryEvent(c.id,`historic appointment ${i}`,'chat');
    ctx.embApi.key='mock';
    assert.equal(await ctx.rebuildMemoryVectors(ctx.captureMemoryScope(c.id),{onError:e=>errors.push(e)}),'failed');
    assert.equal(calls,1);assert.equal(errors[0].status,status);assert.equal(errors[0].fatal,true);
    assert.doesNotMatch(JSON.stringify(errors),/SECRET_KEY|private input/);
    const state=await ctx.vectorIndexStatus(ctx.captureMemoryScope(c.id));
    assert.equal(state.failed,1);assert.equal(state.pending.length,16);
    assert.ok(ctx.searchMemoryByKeyword(c.id,'historic appointment',5).length);
  }
});

test('default 4s and rebuild 90s budgets support cancellation without AbortSignal static methods', async () => {
  const timers=new Map(), errors=[];
  const {ctx,c}=harness({AbortSignal:{},setTimeout:(fn,ms)=>{timers.set(ms,fn);return ms},clearTimeout:ms=>timers.delete(ms),
    fetch:async(_url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('secret network text'))))});
  const query=ctx.getEmbedding('query',undefined,{onError:e=>errors.push(e)});
  assert.ok(timers.has(4000));timers.get(4000)();await query;
  assert.equal(errors[0].category,'超时');assert.equal(timers.size,0);
  ctx.embApi.key='';ctx.addMemoryEvent(c.id,'historic appointment','chat');ctx.embApi.key='mock';
  const controller=new AbortController();
  const rebuild=ctx.rebuildMemoryVectors(ctx.captureMemoryScope(c.id),{signal:controller.signal});
  await flush();assert.ok(timers.has(90000));assert.equal(timers.has(4000),false);
  controller.abort();assert.equal(await rebuild,'cancelled');assert.equal(timers.size,0);
  let calls=0;ctx.fetch=async()=>{calls++};
  await ctx.getEmbedding('query',controller.signal);assert.equal(calls,0);
});

test('rebuild waits past 30s, stops at 90s without retries and preserves earlier successes', async () => {
  for(const successful of [0,1]){
    let now=0,id=0,calls=0,settled=false;
    const timers=new Map(),errors=[];
    const {ctx,c,db}=harness({
      setTimeout:(fn,ms)=>{const key=++id;timers.set(key,{fn,at:now+ms});return key},
      clearTimeout:key=>timers.delete(key),
      fetch:async(_url,{signal})=>{
        if(++calls<=successful)return {ok:true,status:200,json:async()=>({data:[{embedding:[1,0]}]})};
        return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}));
      }
    });
    const advance=async ms=>{
      now+=ms;
      for(const [key,timer] of timers)if(timer.at<=now){timers.delete(key);timer.fn()}
      await flush();
    };
    ctx.embApi.key='';
    for(let i=0;i<4;i++)ctx.addMemoryEvent(c.id,`historic timeout event ${i}`,'chat');
    ctx.embApi.key='mock';
    const scope=ctx.captureMemoryScope(c.id);
    const rebuild=ctx.rebuildMemoryVectors(scope,{onError:e=>errors.push(e)}).then(result=>{settled=true;return result});
    await flush();
    assert.equal(calls,successful+1);
    assert.ok(db.get(scope.key+'::claim').until>Date.now()+119000);
    await advance(30001);assert.equal(settled,false);assert.equal(errors.length,0);
    await advance(59998);assert.equal(settled,false);
    await advance(1);assert.equal(await rebuild,'failed');
    assert.equal(errors.length,1);assert.equal(errors[0].category,'超时');
    assert.match(errors[0].reason,/90 秒/);
    await advance(180000);assert.equal(calls,successful+1);
    const state=await ctx.vectorIndexStatus(scope);
    assert.equal(state.ready,successful);assert.equal(state.failed,1);
    assert.equal(state.pending.length,4-successful);
    assert.equal(timers.size,0);assert.equal(db.get(scope.key+'::claim'),null);
  }
});

test('concurrent requests isolate errors and reject malformed responses without retries', async () => {
  const errorsA=[],errorsB=[];let finish;
  const {ctx}=harness({fetch:async(_url,{body})=>JSON.parse(body).input==='first'
    ?new Promise(resolve=>{finish=resolve})
    :{ok:true,status:200,json:async()=>({data:[{embedding:[0,0]}]})}});
  const first=ctx.getEmbedding('first',undefined,{onError:e=>errorsA.push(e)});
  await ctx.getEmbedding('second',undefined,{onError:e=>errorsB.push(e)});
  finish({ok:false,status:503,json:async()=>{throw new Error('html with secret')}});await first;
  assert.equal(errorsA[0].status,503);assert.equal(errorsB[0].category,'响应格式');
  assert.equal(errorsA.length,1);assert.equal(errorsB.length,1);
});

test('mixed rebuild preserves successes and network/JSON errors provide safe reasons', async () => {
  let calls=0;
  const {ctx,c}=harness({fetch:async()=>++calls===1
    ?{ok:false,status:500,json:async()=>({error:'secret'})}
    :{ok:true,status:200,json:async()=>({data:[{embedding:[1,0]}]})}});
  ctx.embApi.key='';
  for(let i=0;i<2;i++)ctx.addMemoryEvent(c.id,`historic event ${i}`,'chat');
  ctx.embApi.key='mock';
  assert.equal(await ctx.rebuildMemoryVectors(ctx.captureMemoryScope(c.id)),'failed');
  assert.equal(calls,2);
  const state=await ctx.vectorIndexStatus(ctx.captureMemoryScope(c.id));
  assert.equal(state.ready,1);assert.equal(state.failed,1);
  for(const [fetch,category] of [
    [async()=>{throw new Error('secret')},'网络'],
    [async()=>({ok:true,status:200,json:async()=>{throw new Error('secret')}}),'响应格式'],
    [async()=>({ok:true,status:200,json:async()=>null}),'响应格式'],
  ]){
    ctx.fetch=fetch;const errors=[];
    assert.equal(await ctx.getEmbedding('query',undefined,{onError:e=>errors.push(e)}),null);
    assert.equal(errors[0].category,category);assert.doesNotMatch(JSON.stringify(errors),/secret/);
  }
});

test('long turn saves selected source facts without copying narrative into memory', async () => {
  const {ctx,c,calls}=harness();
  ctx.rememberChatTurn(c,[{text:'a'.repeat(9000)+'TAIL_USER'}],[{text:'b'.repeat(9000)+'TAIL_REPLY'}],[{kind:'事实',from:'user',quote:'TAIL_USER'},{kind:'承诺',from:'assistant',quote:'TAIL_REPLY'}]);
  await flush();
  assert.equal(calls.length,1);
  assert.match(calls[0].input,/TAIL_USER/);
  assert.match(calls[0].input,/TAIL_REPLY/);
  assert.ok(Buffer.byteLength(calls[0].input)<=6000);
  assert.doesNotMatch(ctx.getCharMemory(c.id).keyEvents[0].text,/中段已截断|aaaa|bbbb/);
  assert.ok(Buffer.byteLength(ctx.getMemoryPromptText(c.id))<2000);
});

test('semantic results arriving after avatar deadline are included without retries', async () => {
  const timers=new Map();let sent,release;
  const {ctx,c}=harness({
    setTimeout:(fn,ms)=>{timers.set(ms,fn);return ms;},clearTimeout:ms=>timers.delete(ms),
    _personaAvatarB64:()=>new Promise(()=>{}),
    callLLM:async options=>{sent=options;return {ok:true,text:'reply'};},
  });
  ctx.searchMemoryByVector=()=>new Promise(resolve=>release=resolve);
  const reply=ctx.window.getSmartChatReply('a relevant avatar query',c);
  timers.get(1200)();await flush();
  assert.equal(sent,undefined);
  release([{text:'LATE_SEMANTIC_FACT'}]);await reply;
  assert.match(sent.messages.at(-1).content,/LATE_SEMANTIC_FACT/);
  assert.equal(timers.size,0);
});

test('manual rebuild reports actual legacy, missing and failure states and skips valid events', async () => {
  const {ctx,c,db,calls}=harness();
  ctx.embApi.key='';
  for(let i=0;i<3;i++)ctx.addMemoryEvent(c.id,`historic event ${i}`,'chat');
  db.set(ctx._vecKey(c.id),[{text:'historic event 0',source:'chat',emb:[1,0]}]);
  ctx.embApi.key='mock';
  const scope=ctx.captureMemoryScope(c.id);
  assert.equal((await ctx.vectorIndexStatus(scope)).legacy,1);
  assert.equal(calls.length,0);
  assert.equal(await ctx.rebuildMemoryVectors(scope),'complete');
  assert.equal(calls.length,3);
  assert.equal((await ctx.vectorIndexStatus(scope)).ready,3);
  await ctx.rebuildMemoryVectors(scope);
  assert.equal(calls.length,3);
  ctx.embApi.model='failure-model';ctx.getEmbedding=async()=>null;
  assert.equal(await ctx.rebuildMemoryVectors(scope),'failed');
  assert.equal((await ctx.vectorIndexStatus(scope)).failed,3);
  ctx.embApi.model='model-a';
  assert.equal((await ctx.vectorIndexStatus(scope)).ready,3);
});

test('rebuild cancels pending commit on deletion, edit, model, slot, greeting and explicit cancel', async () => {
  for(const change of ['delete','edit','model','slot','greeting','cancel','persona']){
    const {ctx,c,db,switchSlot}=harness();
    ctx.embApi.key='';ctx.addMemoryEvent(c.id,'the historical appointment','chat');ctx.embApi.key='mock';
    let release;ctx.getEmbedding=()=>new Promise(resolve=>release=resolve);
    const controller=new AbortController();
    const scope=ctx.captureMemoryScope(c.id);
    const pending=ctx.rebuildMemoryVectors(scope,{signal:controller.signal});
    await flush();
    assert.equal(await ctx.rebuildMemoryVectors(scope),'busy');
    if(change==='delete')scope.memory.keyEvents=[];
    if(change==='delete'||change==='edit')scope.memory._deleteRevision=1;
    if(change==='model')ctx.embApi.model='other';
    if(change==='slot')switchSlot('other');
    if(change==='greeting')c.currentGreeting=1;
    if(change==='persona')c.bindPersonaId='other';
    if(change==='cancel')controller.abort();
    release([1,0]);
    assert.equal(await pending,'cancelled',change);
    assert.equal(db.has(scope.key),false,change);
  }
});

test('captured request invalidation releases ownership without rollback into another save', () => {
  for(const change of ['slot','greeting','persona','deleted']){
    const {ctx,c,switchSlot}=harness({AbortController});
    vm.runInNewContext(between('const _chatRequestsInFlight=', 'function saveMsgs(cid,arr)'),ctx);
    let rollback=0;
    const request=ctx._beginChatRequest(c.id,{onCancel:()=>rollback++});
    if(change==='slot')switchSlot('other');
    if(change==='greeting')c.currentGreeting=1;
    if(change==='persona')c.bindPersonaId='other';
    if(change==='deleted')c.isDeleted=true;
    assert.equal(request.active,false,change);
    assert.equal(request.signal.aborted,true);
    assert.equal(rollback,0);
    assert.equal(request.finish(),false);
  }
});

test('vector writes use the same save namespace as startup migration and remain readable', async () => {
  const { ctx, c, db } = harness();
  ctx.rememberChatTurn(c, [{ text: 'Remember the blue umbrella' }], [{ text: 'I will bring it tomorrow' }], [{kind:'事实',from:'user',quote:'Remember the blue umbrella'}]);
  await flush();
  assert.equal(db.get('slot_default::_vec_c1')?.length, 1);
  assert.equal(db.has('_vec_c1'), false);
  assert.equal(ctx.store.cache['slot_default::_vec_c1'].length, 1);
  assert.equal((await ctx.searchMemoryByVector(c.id, 'umbrella tomorrow', 5)).length, 1);
});

test('actual startup migration keeps tagged vectors readable after reload', async () => {
  const { ctx, c, db } = harness();
  ctx.embApi.key = '';
  ctx.addMemoryEvent(c.id, 'A memory surviving reload', 'chat');
  db.set('_vec_c1', [{text:'A memory surviving reload',source:'chat',emb:[1,0],space:ctx._embeddingSpace()}]);
  const storage = {
    dataDB:{
      init:async()=>{}, getAll:async()=>Object.fromEntries(db),
      set:async(key,value)=>db.set(key,structuredClone(value)), del:async key=>db.delete(key),
    },
    localStorage:{length:0}, stripLegacyCharacterAffection:()=>false, console,
  };
  vm.runInNewContext(between('const GLOBAL_KEYS =', '// ===== TTS音频管理')+'\nthis.storage=store;', storage);
  await storage.storage.initAll();
  ctx.store = storage.storage;
  ctx.embApi.key = 'mock';
  assert.equal(db.has('_vec_c1'), false);
  assert.equal((await ctx.searchMemoryByVector(c.id, 'a related question')).length, 1);
});

test('real write, semantic ranking and smart reply injection recover an older event in both modes', async () => {
  for (const offline of [false, true]) {
    let sent;
    const { ctx, c, calls } = harness({ callLLM: async options => {
      sent = options; return { ok:true, text:'I remember.' };
    } });
    c.offlineMode = offline;
    ctx.rememberChatTurn(c, [{ text:'The blue umbrella is at the station' }], [{ text:'I will collect it' }], [{kind:'事实',from:'user',quote:'The blue umbrella is at the station'}]);
    await flush();
    ctx.embApi.key = '';
    for(let i=0;i<15;i++) ctx.addMemoryEvent(c.id, `Unrelated conversation ${i}`, 'chat');
    ctx.embApi.key = 'mock';
    await ctx.window.getSmartChatReply('Where did we leave that item?', c);
    assert.match(sent.messages.at(-1).content, /blue umbrella/);
    assert.doesNotMatch(sent.system, /blue umbrella/);
    assert.equal(calls.length, 2);
  }
});

test('legacy untagged vectors, deleted events, wrong dimensions and other roles do not leak into recall', async () => {
  const { ctx, c, db } = harness();
  ctx.embApi.key = '';
  ctx.addMemoryEvent(c.id, 'A surviving event', 'chat');
  const base = { text:'A surviving event', source:'chat', emb:[1,0], space:ctx._embeddingSpace() };
  db.set(ctx._vecKey(c.id), [
    {...base, space:undefined}, {...base, emb:[1,0,0]}, {...base, text:'Deleted event'},
  ]);
  ctx.embApi.key = 'mock';
  assert.equal((await ctx.searchMemoryByVector(c.id, 'anything relevant')).length, 0);
  db.set(ctx._vecKey(c.id), [base]);
  ctx.charList.push({ id:'c2', bindPersonaId:'p2' });
  assert.equal((await ctx.searchMemoryByVector('c2', 'anything relevant')).length, 0);
  assert.equal((await ctx.searchMemoryByVector(c.id, 'anything relevant')).length, 1);
});

test('cosine threshold and topK retain descending relevance without extra requests', async () => {
  const { ctx, c, db, calls } = harness();
  ctx.embApi.key = '';
  const vectors = [[0,1], [0.5,0.5], [1,0], [-1,0]];
  vectors.forEach((emb,i) => ctx.addMemoryEvent(c.id, `Event number ${i}`, 'chat'));
  db.set(ctx._vecKey(c.id), vectors.map((emb,i)=>({text:`Event number ${i}`,source:'chat',emb,space:ctx._embeddingSpace()})));
  ctx.embApi.key = 'mock';
  const hits = await ctx.searchMemoryByVector(c.id, 'query with no lexical match', 2);
  assert.deepEqual(Array.from(hits,h=>h.text), ['Event number 2','Event number 1']);
  assert.equal(calls.length, 1);
});

test('concurrent actual event writes preserve every vector with cloned database reads', async () => {
  const { ctx, c, db, calls } = harness();
  for (let i = 0; i < 8; i++) ctx.addMemoryEvent(c.id, `A unique appointment ${i}`, 'chat');
  await flush();
  assert.equal(db.get(ctx._vecKey(c.id))?.length, 8);
  assert.equal(calls.length, 8);
});

test('save and greeting switches during embedding cannot redirect a pending write or recall', async () => {
  let finish;
  const { ctx, c, db, switchSlot } = harness();
  ctx.getEmbedding = () => new Promise(resolve => { finish = resolve; });
  const pending = ctx.storeMemoryVec(c.id, 'original save memory', 'chat');
  await flush();
  switchSlot('other'); c.currentGreeting = 1;
  finish([1, 0]); await pending;
  assert.equal(db.get('slot_default::_vec_c1'), undefined);
  assert.equal(db.has('slot_other::_vec_c1_g1'), false);
  c.currentGreeting = 0;
  const search = ctx.searchMemoryByVector(c.id, 'original save memory');
  switchSlot('third');
  assert.equal((await search).length, 0);
});

test('same-dimensional vectors from different embedding models are never compared', async () => {
  const { ctx, c, db } = harness();
  ctx.addMemoryEvent(c.id, 'A unique old appointment', 'chat');
  await flush();
  ctx.embApi.model = 'model-b';
  assert.equal((await ctx.searchMemoryByVector(c.id, 'a related question')).length, 0);
  await ctx.storeMemoryVec(c.id, 'A unique old appointment', 'chat');
  assert.equal((await ctx.searchMemoryByVector(c.id, 'a related question')).length, 1);
  assert.equal(db.get(ctx._vecKey(c.id)).length, 2);
});

test('HTTP errors and malformed embeddings are rejected before persistence', async () => {
  for (const [ok, embedding] of [[false, [1, 0]], [true, []], [true, [0, 0]], [true, [1, '2']], [true, [NaN, 1]]]) {
    const { ctx, c, db } = harness({ fetch: async () => ({ ok, json: async () => ({ data: [{ embedding }] }) }) });
    await ctx.storeMemoryVec(c.id, 'must not be indexed', 'chat');
    assert.equal(db.has(ctx._vecKey(c.id)), false, JSON.stringify([ok, embedding]));
  }
});

test('keyword recency cannot lift a single weak character match over the relevance threshold', () => {
  const { ctx, c } = harness();
  ctx.getCharMemory(c.id).keyEvents = Array.from({ length: 1000 }, (_, i) => ({ text: `无关记录${i}`, source: 'chat' }));
  ctx.getCharMemory(c.id).keyEvents[999].text = '苹果庄园';
  assert.equal(ctx.searchMemoryByKeyword(c.id, '苹果树下', 5).length, 1);
  assert.equal(ctx.searchMemoryByKeyword(c.id, '果园', 5).length, 0);
});

test('automatic summary cannot overwrite a manual edit made while the request is pending', async () => {
  let finish;
  const { ctx, c } = harness({ callLLM: () => new Promise(resolve => { finish = resolve; }) });
  ctx.embApi.key = '';
  ctx.addMemoryEvent(c.id, 'Our appointment next week', 'chat');
  const pending = ctx.autoSummarizeMemory(c.id, true);
  ctx.getCharMemory(c.id).summary = 'A new manually edited summary';
  finish({ ok: true, text: 'A stale automatic summary' });
  assert.equal(await pending, false);
  assert.equal(ctx.getCharMemory(c.id).summary, 'A new manually edited summary');
});
