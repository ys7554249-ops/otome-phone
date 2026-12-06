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
    AbortSignal, _recordModelUsage() {}, uid: () => `id${++id}`,
    getMsgs: () => [], saveMsgs() {}, saveCharList() {}, alert() {},
    getMemApi: () => ({ key: 'mock' }), askAIJson: async () => null,
    getApi: () => ({ key: 'mock' }), window:{}, worldBooks:[], styleBooks:[],
    _personaAvatarB64: async () => null, liveCtx: () => '',
    setTimeout, clearTimeout,
    ...extra,
  };
  vm.runInNewContext(between('let globalMemory=', 'function refreshPlaceUnlocks('), ctx);
  ctx.sysPrompt = (_stable, role) => ctx.getMemoryPromptText(role.id);
  vm.runInNewContext(between('function _recentCheckup(', 'function liveCtx(')
    + between('window.getSmartChatReply =', '// 全局单例：监听互动卡片'), ctx);
  return { ctx, c, db, calls, switchSlot(value) { slot = value; } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('long turn retains tail facts in one bounded embedding and bounded injected memory', async () => {
  const {ctx,c,calls}=harness();
  ctx.rememberChatTurn(c,[{text:'a'.repeat(9000)+'TAIL_USER'}],[{text:'b'.repeat(9000)+'TAIL_REPLY'}]);
  await flush();
  assert.equal(calls.length,1);
  assert.match(calls[0].input,/TAIL_USER/);
  assert.match(calls[0].input,/TAIL_REPLY/);
  assert.ok(Buffer.byteLength(calls[0].input)<=6000);
  assert.match(ctx.getCharMemory(c.id).keyEvents[0].text,/中段已截断/);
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
  const reply=ctx.window.getSmartChatReply('a relevant query',c);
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
  ctx.rememberChatTurn(c, [{ text: 'Remember the blue umbrella' }], [{ text: 'I will bring it tomorrow' }]);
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
    ctx.rememberChatTurn(c, [{ text:'The blue umbrella is at the station' }], [{ text:'I will collect it' }]);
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
