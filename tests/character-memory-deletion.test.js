const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function between(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return html.slice(from, to);
}
const code = between('let globalMemory=', 'function refreshPlaceUnlocks(')
  + between('function _offlineHistoryText(', 'function _worldBookPromptText(')
  + between('function _recentCheckup(', 'function liveCtx(')
  + between('window.getSmartChatReply =', '// 全局单例：监听互动卡片');

test('request deduplicates after filtering and trimming; summarized old facts remain recallable', async () => {
  let sent;
  const {ctx,c,messages}=harness({callLLM:async options=>{sent=options;return {ok:true,text:'继续'}}});
  c.offlineMode=false;
  const old={from:'u',replied:true,text:'旧约定周五书店见',_memoryId:'old'};
  const recent={from:'c',text:'新的书店安排已确认',_memoryId:'recent'};
  messages.set(c.id,[old,recent,{from:'system',isSystem:true,text:'不进入请求的内部事件'},{from:'u',text:'待回复草稿'}]);
  ctx.store.get=(key,fallback)=>key==='maxHistoryCount'?1:fallback;
  ctx.addMemoryEvent(c.id,old.text,'chat','online',false,[old]);
  ctx.addMemoryEvent(c.id,recent.text,'chat','online',false,[recent]);
  ctx.getCharMemory(c.id).keyEvents[0].summarized=true;
  ctx.getCharMemory(c.id).summary='用户手写摘要，不含约定细节';
  await ctx.window.getSmartChatReply('书店约定呢',c);
  const payload=JSON.stringify(sent);
  assert.equal(payload.split(recent.text).length-1,1);
  assert.equal(payload.split(old.text).length-1,1);
  assert.match(sent.messages.at(-1).content,/旧约定周五书店见/);
  assert.doesNotMatch(sent.system,/旧约定|新的书店/);
  assert.doesNotMatch(payload,/不进入请求的内部事件|待回复草稿/);
});

test('invalid facts retain source references, full recovery and deletion without narrative copies', async () => {
  let prompt;
  const {ctx,c,messages}=harness({callLLM:async options=>{prompt=options.messages[0].content;return {ok:true,text:'提炼后的约定'}}});
  const user={from:'u',replied:true,text:'完整前文'.repeat(500)+'周五书店见'};
  const reply={from:'c',text:'我们周五在书店见面。'};
  messages.set(c.id,[user,reply]);
  ctx.rememberChatTurn(c,[user],[reply],[{kind:'承诺',from:'assistant',quote:'完全编造的来源'}]);
  const event=ctx.getCharMemory(c.id).keyEvents[0];
  assert.equal(event.pending,true);assert.ok(event.text.length<20);
  assert.equal(event.messageIds.length,2);
  assert.equal(ctx.searchMemoryByKeyword(c.id,'周五书店',5).length,1);
  assert.doesNotMatch(ctx.getMemoryPromptText(c.id),/完整前文|待提炼/);
  assert.equal(await ctx.autoSummarizeMemory(c.id,true),true);
  assert.match(prompt,/周五书店见/);assert.match(prompt,/完整前文/);
  ctx.removeChatMessages(c,[user,reply],[user]);
  assert.equal(ctx.searchMemoryByKeyword(c.id,'周五书店',5).length,0);
  assert.equal(ctx.getCharMemory(c.id).summary,'提炼后的约定');
});

test('facts strip from complete and partial streamed output and validate the actual saved source', async () => {
  let streamed='';
  const facts=[{kind:'承诺',from:'assistant',quote:'周五我会到书店。'}];
  const {ctx,c}=harness({callLLM:async options=>{
    options.onChunk?.('周五我会到书店。<memory_facts>[{"kind":');
    return {ok:true,text:'周五我会到书店。<memory_facts>'+JSON.stringify(facts)+'</memory_facts>'};
  }});
  const result=await ctx.window.getSmartChatReply('到时见',c,text=>{streamed=text});
  assert.equal(streamed,'周五我会到书店。');assert.equal(result.text,'周五我会到书店。');
  ctx.rememberChatTurn(c,[],[{from:'c',text:result.text}],result.memoryFacts);
  assert.equal(ctx.getCharMemory(c.id).keyEvents[0].text,'承诺·Lin：周五我会到书店。');
});

test('legacy overlap is conservative and recent versus recall is exclusive', async () => {
  let sent;
  const {ctx,c,messages}=harness({callLLM:async options=>{sent=options;return {ok:true,text:'继续'}}});
  const text='我们明确约好下周五下午三点在老书店门口见面';
  messages.set(c.id,[{from:'c',text}]);
  ctx.addMemoryEvent(c.id,'角色：'+text,'chat');
  ctx.addMemoryEvent(c.id,'旧书店另一个约定','chat');
  await ctx.window.getSmartChatReply('书店约定',c);
  assert.equal(JSON.stringify(sent).split(text).length-1,1);
  assert.equal(JSON.stringify(sent).split('旧书店另一个约定').length-1,1);
  assert.equal(ctx.getCharMemory(c.id).keyEvents[0].text,'角色：'+text);
});

test('history summary marks only covered events and chat count excludes internal records', async () => {
  const {ctx,c,messages}=harness({callLLM:async()=>({ok:true,text:'手动整理的摘要'})});
  const old={from:'c',text:'早期事实',_memoryId:'a'}, latest={from:'c',text:'最近承诺',_memoryId:'b'};
  messages.set(c.id,[old,{from:'system',isSystem:true,text:'日期通知'},{from:'c',isCard:true,text:'附加卡片'},latest,{from:'u',image:'image-only'}]);
  ctx.addMemoryEvent(c.id,old.text,'chat','online',false,[old]);
  ctx.addMemoryEvent(c.id,latest.text,'chat','online',false,[latest]);
  assert.equal(ctx.getChatMessages(c.id).length,3);
  assert.equal(await ctx.summarizeMemoryHistory(c.id,'1'),true);
  const events=ctx.getCharMemory(c.id).keyEvents;
  assert.equal(events[0].summarized,undefined);assert.equal(events[1].summarized,true);
  assert.doesNotMatch(ctx.getMemoryPromptText(c.id),/最近承诺/);
  assert.equal(ctx.searchMemoryByKeyword(c.id,'最近承诺',5).length,1);
  c.currentGreeting=1;
  assert.equal(ctx.searchMemoryByKeyword(c.id,'最近承诺',5).length,0);
});

function harness(extra = {}) {
  const c = { id: 'c1', name: 'Lin', mood: '平静', status: '看书', offlineMode: true };
  const messages = new Map();
  const db = new Map();
  const notices = [];
  let id = 0;
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    charList: [c], activeCharId: c.id, currentQuote: null,
    store: { cache:{}, get: (_key, fallback) => fallback, set() {}, _realKey: key => `slot_default::${key}` },
    getMsgs: cid => messages.get(cid) || [],
    saveMsgs: (cid, history) => messages.set(cid, structuredClone(history)),
    saveCharList() {},
    uid: () => `id-${++id}`,
    embApi: {},
    setTimeout, clearTimeout,
    dataDB: { get: async key => db.get(key), set: async (key, value) => db.set(key, value) },
    getMemApi: () => ({ key: 'test', model: 'memory' }),
    getApi: () => ({ key: 'test', model: 'chat' }),
    askAIJson: async () => null,
    alert: text => notices.push(text),
    window: {}, worldBooks: [], styleBooks: [],
    _personaAvatarB64: async () => null,
    liveCtx: role => `live:${role.mood}/${role.status}`,
    sysPrompt: (_stable, role, _text, _context, options) => ctx.getMemoryPromptText(role.id, options),
    ...extra,
  };
  vm.runInNewContext(code, ctx);
  return { ctx, c, messages, db, notices };
}

test('online scene time requires evidence, persists across modes and clears reversibly', async () => {
  let output = '早上好\n[剧情时间:08:00]';
  const { ctx, c, messages } = harness({ callLLM: async () => ({ok:true,text:output}) });
  c.offlineMode = false;
  const reply = text => ctx.window.getSmartChatReply(text,c);
  assert.equal((await reply('你好')).state.storyTimeline, undefined);
  output += '[时间依据:当前场景是早上八点]';
  assert.equal((await reply('你好')).state.storyTimeline, undefined);
  const first = await reply('当前场景是早上八点');
  assert.equal(first.state.storyTimeline, '08:00');
  assert.doesNotMatch(first.text,/剧情时间|时间依据/);
  const saved = {from:'c',mode:'online',text:first.text};
  ctx.recordChatState(c,saved,first.state);
  messages.set(c.id,[saved]);
  c.offlineMode = true;
  output = '继续\n[剧情时间:08:05]';
  assert.equal((await reply('继续')).state.storyTimeline,'08:05');
  c.offlineMode = false;
  c.isTavernCard = true;
  output = '<status>心情：平静</status>\n继续\n[剧情时间:第二天清晨]';
  assert.equal((await reply('跳到第二天清晨')).state.storyTimeline,'第二天清晨');
  output = '继续\n[剧情时间:清除][时间依据:清除场景时间，恢复现实时间]';
  assert.equal((await reply('你好')).state.storyTimeline,undefined);
  const cleared = await reply('清除场景时间，恢复现实时间');
  const clearMessage = {from:'c',mode:'online',text:cleared.text};
  ctx.recordChatState(c,clearMessage,cleared.state);
  assert.equal(c.storyTimeline,'');
  ctx.removeChatMessages(c,[saved,clearMessage],[clearMessage]);
  assert.equal(c.storyTimeline,'08:00');
  ctx.removeChatMessages(c,[saved],[saved]);
  assert.equal(c.storyTimeline,'');
});

test('time evidence uses the requested character and retained user history', async () => {
  const {ctx,c,messages} = harness({callLLM:async()=>({ok:true,text:'继续\n[剧情时间:黄昏][时间依据:场景恒为黄昏]'})});
  c.offlineMode=false;
  c.personality='场景恒为黄昏';
  assert.equal((await ctx.window.getSmartChatReply('继续',c)).state.storyTimeline,'黄昏');
  c.personality='普通朋友';
  messages.set(c.id,[{from:'c',text:'场景恒为黄昏'},{from:'u',text:'场景恒为黄昏',replied:false}]);
  assert.equal((await ctx.window.getSmartChatReply('继续',c)).state.storyTimeline,undefined);
  messages.set(c.id,[{from:'u',text:'场景恒为黄昏',replied:true}]);
  assert.equal((await ctx.window.getSmartChatReply('继续',c)).state.storyTimeline,'黄昏');
});

test('advance assembles retained history once and ends with a user continuation', async () => {
  let request;
  const { ctx, c } = harness({ callLLM: async options => {
    request = options;
    return { ok: true, text: '继续准备面试' };
  } });
  for (const offline of [false, true]) {
    c.offlineMode = offline;
    const user = { from: 'u', text: '明天面试需要准备', replied: true };
    const kept = { from: 'c', text: '先准备介绍' };
    const removed = { from: 'c', text: '已删除的回复' };
    for (const history of [[user, kept, removed], [user, removed]]) {
      ctx.removeChatMessages(c, history, [removed]);
      await ctx.window.getSmartChatReply([], c, null, { advance: true, userMessages: [] });
      assert.deepEqual(JSON.parse(JSON.stringify(request.messages)), [
        ...history.filter(m => m !== removed).map(m => ({
          role: m.from === 'u' ? 'user' : 'assistant', content: m.text,
        })),
        { role: 'user', content: request.messages.at(-1).content },
      ]);
      assert.match(request.messages.at(-1).content, /^【系统续写指令】/);
      assert.match(request.system, /系统续写指令/);
      assert.match(request.system, /承接用户已经表达的内容/);
      assert.doesNotMatch(request.system, /我有一段时间没找你了|我没有说话|用户发送了一张图片/);
    }
  }
});

test('history recovery includes earliest legacy messages and splits long messages without truncation', async () => {
  const prompts = [], progress = [];
  const { ctx, c, messages } = harness({ callLLM: async options => {
    prompts.push(options.messages[0].content);
    return { ok: true, text: `合并记忆${prompts.length}` };
  } });
  messages.set(c.id, [
    { from: 'system', isSystem: true, text: '忽略系统' },
    { from: 'u', text: '最早的用户约定' },
    { from: 'c', text: '长'.repeat(25000) + '末尾约定' },
    ...Array.from({ length: 40 }, (_, i) => ({ from: 'c', text: `后续${i}` })),
    { from: 'u', image: 'image-only' },
  ]);
  assert.equal(ctx.getMemoryHistory(c.id).total, 43);
  assert.equal(ctx.getMemoryHistory(c.id).records.length, 42);
  assert.equal(await ctx.summarizeMemoryHistory(c.id, 'all', (...args) => progress.push(args)), true);
  assert.equal(prompts.length, 3);
  assert.match(prompts[0], /最早的用户约定/);
  assert.match(prompts.at(-1), /末尾约定/);
  assert.match(prompts[1], /合并记忆1/);
  assert.doesNotMatch(prompts.join(''), /忽略系统/);
  assert.equal(ctx.getCharMemory(c.id).summary, '合并记忆3');
  assert.deepEqual(progress.at(-1), [3, 3, 42]);
});

test('history recovery keeps completed batches if a later batch fails and allows retry', async () => {
  let calls = 0;
  const { ctx, c, messages, notices } = harness({ callLLM: async () => ++calls === 2
    ? { ok: false, err: '请求失败' } : { ok: true, text: '恢复结果' } });
  const mem = ctx.getCharMemory(c.id);
  mem.summary = '原记忆';
  messages.set(c.id, [{ from: 'c', text: '长'.repeat(13000) }]);
  assert.equal(await ctx.summarizeMemoryHistory(c.id), false);
  assert.equal(mem.summary, '恢复结果');
  assert.match(notices[0], /前 1 批已写入/);
  assert.equal(await ctx.summarizeMemoryHistory(c.id), true);
  assert.equal(mem.summary, '恢复结果');
});

test('history recovery splits a group-restricted 403 batch instead of discarding it', async () => {
  const prompts=[];
  const {ctx,c,messages,notices}=harness({callLLM:async options=>{
    const content=options.messages[0].content;
    prompts.push(content);
    const chunk=content.split('【历史聊天')[1]||'';
    if(chunk.includes('超长历史约定') && chunk.length>8000)
      return {ok:false,err:'（API失败 403：没有权限或被拦截。\n服务商返回：请求内容触发该分组的限制，请检查本次输入的提示词。）'};
    return {ok:true,text:`合并记忆${prompts.length}`};
  }});
  messages.set(c.id,[{from:'c',text:'超长历史约定'+'长'.repeat(12000),_memoryId:'hist-1'}]);
  assert.equal(await ctx.summarizeMemoryHistory(c.id),true);
  assert.deepEqual(notices,[]);
  assert.ok(prompts.length>=2);
  assert.match(ctx.getCharMemory(c.id).summary,/合并记忆/);
  assert.equal(ctx.getCharMemory(c.id).coveredMessageIds.length,1);
});

test('history recovery respects selected count and does not overwrite concurrent manual edits', async () => {
  let finish, prompt;
  const { ctx, c, messages } = harness({ callLLM: options => {
    prompt = options.messages[0].content;
    return new Promise(resolve => { finish = resolve; });
  } });
  messages.set(c.id, [{ from: 'u', text: '较早消息' }, { from: 'c', text: '最新消息' }]);
  const pending = ctx.summarizeMemoryHistory(c.id, '1');
  assert.match(prompt, /最新消息/);
  assert.doesNotMatch(prompt, /较早消息/);
  ctx.getCharMemory(c.id).summary = '手动修改';
  finish({ ok: true, text: '过期结果' });
  assert.equal(await pending, false);
  assert.equal(ctx.getCharMemory(c.id).summary, '手动修改');
});

test('manual extraction uses a surviving legacy turn and saves before optional table extraction finishes', async () => {
  let prompt;
  const { ctx, c, messages } = harness({
    callLLM: async options => {
      assert.equal(options.api.model, 'memory');
      prompt = options.messages[0].content;
      return { ok: true, text: '我们约好下周去看展。' };
    },
    askAIJson: () => new Promise(() => {}),
  });
  messages.set(c.id, [
    { from: 'system', isSystem: true, text: '已切换到线下' },
    { from: 'c', mode: 'offline', text: '下周去看展吧。[心情:兴奋]' },
    { from: 'u', replied: false, text: '未发送到模型' },
  ]);
  assert.equal(await ctx.autoSummarizeMemory(c.id, true), true);
  assert.match(prompt, /下周去看展吧/);
  assert.doesNotMatch(prompt, /兴奋|已切换到线下|未发送到模型/);
  assert.equal(ctx.getCharMemory(c.id).summary, '我们约好下周去看展。');
});

test('manual extraction includes leftover chats beyond the last 30 and does not resend them', async () => {
  const prompts=[];
  const {ctx,c,messages,notices}=harness({callLLM:async options=>{prompts.push(options.messages[0].content);return {ok:true,text:`摘要${prompts.length}`}}});
  messages.set(c.id,[
    {from:'c',text:'最早的书店约定'},
    ...Array.from({length:34},(_,i)=>({from:'c',text:`后续闲聊${i}`})),
  ]);
  assert.equal(await ctx.autoSummarizeMemory(c.id,true),true);
  assert.equal(prompts.length,1);
  assert.match(prompts[0],/最早的书店约定/);
  assert.match(prompts[0],/后续闲聊33/);
  assert.equal(await ctx.autoSummarizeMemory(c.id,true),true);
  assert.equal(prompts.length,1);
  assert.equal(ctx.getCharMemory(c.id).summary,'摘要1');
  assert.deepEqual(notices,[]);
});

test('manual extraction keeps unsummarized events past the automatic 60-event cap', async () => {
  let prompt='';
  const {ctx,c}=harness({callLLM:async options=>{prompt=options.messages[0].content;return {ok:true,text:'完整时间线'}}});
  for(let i=0;i<61;i++) ctx.addMemoryEvent(c.id,`事件编号${i}约定`,'chat');
  assert.equal(await ctx.autoSummarizeMemory(c.id,true),true);
  assert.match(prompt,/事件编号0约定/);
  assert.match(prompt,/事件编号60约定/);
});

test('failed extraction preserves events and exposes the API reason', async () => {
  const { ctx, c, notices } = harness({ callLLM: async () => ({ ok: false, err: '模型不可用' }) });
  ctx.addMemoryEvent(c.id, '约好一起去看展', 'chat');
  assert.equal(await ctx.autoSummarizeMemory(c.id, true), false);
  assert.equal(ctx.getCharMemory(c.id).keyEvents.length, 1);
  assert.deepEqual(notices, ['模型不可用']);
});

test('later extraction batch failure keeps earlier summaries and retries leftover only', async () => {
  let calls=0;
  const prompts=[];
  const {ctx,c,messages,notices}=harness({callLLM:async options=>{
    prompts.push(options.messages[0].content);
    return ++calls===3 ? {ok:false,err:'（API失败 403：没有权限或被拦截）'} : {ok:true,text:`摘要${calls}`};
  }});
  const body=tag=>{
    const prefix='[时间: 未知时间 | 场景: Lin] ';
    return tag+'x'.repeat(12000-prefix.length-1-tag.length);
  };
  messages.set(c.id,[
    {from:'c',text:body('第一批约定')},
    {from:'c',text:body('第二批约定')},
    {from:'c',text:body('第三批约定')},
  ]);
  assert.equal(await ctx.autoSummarizeMemory(c.id,true),false);
  assert.equal(ctx.getCharMemory(c.id).summary,'摘要2');
  assert.match(notices[0],/前 2 批已写入/);
  assert.equal(await ctx.autoSummarizeMemory(c.id,true),true);
  assert.equal(prompts.length,4);
  assert.doesNotMatch(prompts[3],/第一批约定|第二批约定/);
  assert.match(prompts[3],/第三批约定/);
  assert.equal(ctx.getCharMemory(c.id).summary,'摘要4');
});

test('group-restricted 403 splits the rejected batch and keeps earlier summaries', async () => {
  const prompts=[];
  const {ctx,c,messages,notices}=harness({callLLM:async options=>{
    const content=options.messages[0].content;
    prompts.push(content);
    const events=content.split('【近期新发生的事件记录】')[1]||'';
    if(events.includes('第三批约定') && events.length>8000)
      return {ok:false,err:'（API失败 403：没有权限或被拦截。\n服务商返回：请求内容触发该分组的限制，请检查本次输入的提示词。）'};
    return {ok:true,text:`摘要${prompts.length}`};
  }});
  const body=tag=>{
    const prefix='[时间: 未知时间 | 场景: Lin] ';
    return tag+'x'.repeat(12000-prefix.length-1-tag.length);
  };
  messages.set(c.id,[
    {from:'c',text:body('第一批约定')},
    {from:'c',text:body('第二批约定')},
    {from:'c',text:body('第三批约定')},
  ]);
  assert.equal(await ctx.autoSummarizeMemory(c.id,true),true);
  assert.deepEqual(notices,[]);
  assert.ok(prompts.length>=4);
  assert.match(ctx.getCharMemory(c.id).summary,/摘要/);
  assert.equal(ctx.getCharMemory(c.id).coveredMessageIds.length,3);
});

test('a stale extraction cannot reintroduce a deleted conversation', async () => {
  let resolve;
  const { ctx, c } = harness({ callLLM: () => new Promise(r => { resolve = r; }) });
  const reply = { from: 'c', mode: 'offline', text: '桥边的争吵' };
  ctx.rememberChatTurn(c, [], [reply]);
  const pending = ctx.autoSummarizeMemory(c.id, true);
  ctx.removeChatMessages(c, [reply], [reply]);
  resolve({ ok: true, text: '桥边的争吵' });
  assert.equal(await pending, false);
  assert.equal(ctx.getCharMemory(c.id).summary, '');
  assert.equal(ctx.getCharMemory(c.id).keyEvents.length, 0);
});

test('extraction keeps new events pending and late table updates respect deletion', async () => {
  let finishSummary;
  let finishTable;
  const { ctx, c } = harness({
    callLLM: () => new Promise(resolve => { finishSummary = resolve; }),
    askAIJson: () => new Promise(resolve => { finishTable = resolve; }),
  });
  const reply = { from: 'c', mode: 'offline', text: '和好后重新约定见面' };
  ctx.rememberChatTurn(c, [], [reply]);
  const pending = ctx.autoSummarizeMemory(c.id, true);
  ctx.addMemoryEvent(c.id, '新的朋友圈', 'moments');
  finishSummary({ ok: true, text: '约好再次见面' });
  assert.equal(await pending, true);
  const mem = ctx.getCharMemory(c.id);
  assert.deepEqual(Array.from(mem.keyEvents, e => Boolean(e.summarized)), [true, false]);

  ctx.removeChatMessages(c, [reply], [reply]);
  finishTable({ promise: [{ k: '再见面', v: '周五' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mem.memoryTable.promise.length, 0);
  assert.equal(mem.keyEvents[0].text, '新的朋友圈');
});

test('table update survives save cloning and reports success to the memory panel', async () => {
  let finishTable;
  const cache = {};
  const store = {
    cache,
    _realKey: key => `slot_default::${key}`,
    get: (key, fallback) => cache[store._realKey(key)] !== undefined ? structuredClone(cache[store._realKey(key)]) : fallback,
    set: (key, value) => { cache[store._realKey(key)] = JSON.parse(JSON.stringify(value)); },
  };
  let panelUpdates = 0;
  const { ctx, c } = harness({
    store,
    callLLM: async () => ({ ok: true, text: '约好周五去书店。' }),
    askAIJson: () => new Promise(resolve => { finishTable = resolve; }),
  });
  ctx.rememberChatTurn(c, [], [{ from: 'c', mode: 'offline', text: '周五去书店吧' }]);
  assert.equal(await ctx.autoSummarizeMemory(c.id, true), true);
  finishTable({});
  await new Promise(resolve => setImmediate(resolve));
  const pending = ctx.updateMemoryTableAfterSummary(c.id, '周五约定', ctx.getCharMemory(c.id), { key: 'test' }, () => true, () => panelUpdates++);
  assert.equal(ctx.getCharMemory(c.id).tableStatus, '档案正在更新…');
  finishTable({
    profile: [{ k: '身份', v: '书店店员' }],
    relation: [],
    promise: [{ k: '见面', v: '周五书店' }],
    preference: [],
  });
  await pending;
  const mem = ctx.getCharMemory(c.id);
  assert.equal(mem.tableStatus, '档案已更新');
  assert.deepEqual(Array.from(mem.memoryTable.profile, item => ({ ...item })), [{ k: '身份', v: '书店店员' }]);
  assert.deepEqual(Array.from(mem.memoryTable.promise, item => ({ ...item })), [{ k: '见面', v: '周五书店' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(cache['slot_default::globalMemory'][c.id].memoryTable)), JSON.parse(JSON.stringify(mem.memoryTable)));
  assert.equal(panelUpdates, 1);
});

test('deletion unwinds state, removes only the linked duplicate turn and preserves consolidated memory', async () => {
  const { ctx, c, messages, db } = harness();
  const old = { from: 'c', mode: 'online', text: '这句重复的话' };
  const removed = { from: 'c', mode: 'offline', text: old.text };
  const deletedUser = { from: 'u', mode: 'offline', text: '桥边的争吵', replied: true };
  const quoted = { from: 'u', mode: 'online', text: '继续', quote: { text: deletedUser.text } };
  ctx.recordChatState(c, old, { mood: '期待', status: '等车' });
  ctx.rememberChatTurn(c, [], [old], [{kind:'事实',from:'assistant',quote:old.text}]);
  ctx.recordChatState(c, removed, { mood: '生气', status: '争执', storyTimeline: '三年后' });
  ctx.rememberChatTurn(c, [deletedUser], [removed], [{kind:'事实',from:'user',quote:deletedUser.text}]);
  const mem = ctx.getCharMemory(c.id);
  const [keptEvent, droppedEvent] = mem.keyEvents;
  db.set(ctx._vecKey(c.id), [keptEvent, droppedEvent].map(e => ({ ...e, text:e.text.slice(0,500), emb: [1, 0], space:ctx._embeddingSpace() })));
  ctx.getEmbedding = async () => [1, 0];
  mem.summary = '自动摘要：桥边的争吵';
  mem.manualSummary = '用户手写的设定';
  mem.lastSummaryTime = Date.now();
  mem.memoryTable.promise = [{ k: '旧约定', v: '手写', manual: true }, { k: '新约定', v: '自动档案' }];
  ctx.removeChatMessages(c, [old, deletedUser, removed, quoted], [deletedUser, removed]);

  assert.deepEqual([c.mood, c.status, c.storyTimeline], ['期待', '等车', '']);
  assert.equal(messages.get(c.id)[0]._memoryId, old._memoryId);
  assert.deepEqual(messages.get(c.id)[1], { from: 'u', mode: 'online', text: '继续' });
  assert.equal(mem.keyEvents.length, 1);
  assert.equal(mem.keyEvents[0], keptEvent);
  assert.equal(mem.summary, '自动摘要：桥边的争吵');
  assert.deepEqual(Array.from(mem.memoryTable.promise), [{ k: '旧约定', v: '手写', manual: true }, { k: '新约定', v: '自动档案' }]);
  const hits = await ctx.searchMemoryByVector(c.id, '桥边的争吵', 5);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, keptEvent.text);
});

test('consolidated memory survives deleting source or newer messages and reloading storage', async () => {
  for (const deleteSource of [true, false]) {
    const storage = new Map();
    const store = {
      _realKey: key => `slot_default::${key}`,
      get: (key, fallback) => storage.has(key) ? structuredClone(storage.get(key)) : fallback,
      set: (key, value) => storage.set(key, structuredClone(value)),
    };
    const { ctx, c, messages } = harness({
      store,
      callLLM: async () => ({ ok: true, text: '我们约好周五在书店见面。' }),
    });
    const source = { from: 'c', mode: 'offline', text: '周五在书店见面吧' };
    ctx.rememberChatTurn(c, [], [source]);
    assert.equal(await ctx.autoSummarizeMemory(c.id, true), true);
    const mem = ctx.getCharMemory(c.id);
    const summaryTime = mem.lastSummaryTime;
    mem.memoryTable.promise = [{ k: '见面', v: '周五书店' }];
    const newer = { from: 'c', mode: 'offline', text: '今天天气很好' };
    ctx.rememberChatTurn(c, [], [newer]);
    ctx.removeChatMessages(c, [source, newer], [deleteSource ? source : newer]);
    assert.equal(messages.get(c.id).length, 1);

    const reloaded = harness({ store }).ctx;
    const saved = reloaded.getCharMemory(c.id);
    assert.equal(saved.summary, '我们约好周五在书店见面。');
    assert.equal(saved.lastSummaryTime, summaryTime);
    assert.deepEqual(Array.from(saved.memoryTable.promise), [{ k: '见面', v: '周五书店' }]);
    assert.equal(saved.keyEvents.length, 1);
    assert.equal(Boolean(saved.keyEvents[0].summarized), !deleteSource);
    assert.match(reloaded.getMemoryPromptText(c.id), /我们约好周五在书店见面/);
  }
});

test('deleting an older turn preserves newer state and rewires its later rollback', () => {
  const { ctx, c, messages } = harness();
  const first = { from: 'c', mode: 'offline', text: 'first' };
  const second = { from: 'c', mode: 'offline', text: 'second' };
  ctx.recordChatState(c, first, { mood: '生气' });
  ctx.recordChatState(c, second, { mood: '开心' });
  ctx.removeChatMessages(c, [first, second], [first]);
  assert.equal(c.mood, '开心');
  const remaining = messages.get(c.id);
  ctx.removeChatMessages(c, remaining, remaining);
  assert.equal(c.mood, '平静');
});

test('smart chat follows surviving dialogue and retrieves older related events without embeddings', async () => {
  let sent;
  const { ctx, c, messages } = harness({ callLLM: async options => {
    sent = options;
    return { ok: true, text: '好，周五见。[状态:等车|心情:轻松]' };
  } });
  c.offlineMode = false;
  const kept = { from: 'c', mode: 'online', text: '我们周五见' };
  const removed = { from: 'c', mode: 'offline', text: '桥边的大争吵' };
  const marker = { from: 'system', mode: 'offline', isSystem: true, text: '已切换到线下' };
  Object.assign(c, { mood: '生气', status: '争执', storyTimeline: '午夜' });
  ctx.addMemoryEvent(c.id, '旧书店约好周五见面', 'chat', 'online');
  for (let i = 0; i < 12; i++) ctx.addMemoryEvent(c.id, `无关的咖啡记录${i}`, 'moments', 'online');
  ctx.addMemoryEvent(c.id, 'Lin：桥边的大争吵', 'chat', 'offline');
  ctx.removeChatMessages(c, [kept, marker, removed], [removed]);
  const reply = await ctx.window.getSmartChatReply(['还记得旧书店吗？'], c);
  assert.equal(messages.get(c.id).length, 2);
  assert.deepEqual([c.mood, c.status, c.storyTimeline], ['', '', '']);
  assert.doesNotMatch(sent.system, /旧书店|大争吵/);
  assert.equal(sent.messages[0].content, kept.text);
  assert.match(sent.messages.at(-1).content, /与当前话题相关的过往记忆[\s\S]*旧书店约好周五见面/);
  assert.doesNotMatch(JSON.stringify(sent.messages), /大争吵|已切换|承接最后一段线下剧情|live:生气|午夜/);
  assert.equal(reply.state.mood, '轻松');
  assert.equal(c.mood, '', 'generation alone does not mutate the stored character state');
});

test('continuity still carries the latest surviving offline dialogue into online chat', async () => {
  let sent;
  const { ctx, c, messages } = harness({ callLLM: async options => {
    sent = options.messages;
    return { ok: true, text: '周五见。' };
  } });
  c.offlineMode = false;
  messages.set(c.id, [{ from: 'c', mode: 'offline', text: '在书店约好周五见' }]);
  await ctx.window.getSmartChatReply(['到时见'], c);
  assert.match(sent[0].content, /线下见面时.*在书店约好周五见/);
  assert.match(sent.at(-1).content, /承接最后一段线下剧情/);
});

test('online chat gives stalled retrieval its independent four-second deadline', async () => {
  let expire, expireSearch, sent, avatarRole, searched;
  const stalled = new Promise(() => {});
  const { ctx, c } = harness({
    setTimeout(fn, ms) { if(ms===4000)expireSearch=fn;else {assert.equal(ms,1200);expire=fn;} return 1; },
    clearTimeout() {},
    _personaAvatarB64(role) { avatarRole = role; return stalled; },
    callLLM: async options => { sent = options; return { ok: true, text: '周五见。' }; }
  });
  c.offlineMode = false;
  c.avatar = 'data:image/jpeg;base64,example';
  ctx.addMemoryEvent(c.id, '旧书店约好周五见面', 'chat', 'online');
  ctx.embApi.key = 'test';
  ctx.searchMemoryByVector = () => { searched = true; return stalled; };
  const reply = ctx.window.getSmartChatReply(['你的头像是在旧书店拍的吗？'], c);
  await Promise.resolve();
  assert.equal(avatarRole, c);
  assert.equal(searched, true);
  assert.equal(sent, undefined);
  expire();
  await Promise.resolve();
  assert.equal(sent,undefined);
  expireSearch();
  assert.equal((await reply).text, '周五见。');
  const parts = sent.messages.at(-1).content;
  assert.equal(parts.find(part => part.type === 'image_url').image_url.url, c.avatar);
  assert.match(JSON.stringify(sent), /旧书店约好周五见面/);
});

test('offline replies also bound retrieval independently of avatars', async () => {
  let expire, expireSearch, sent;
  const { ctx, c } = harness({
    setTimeout(fn, ms) { if(ms===4000)expireSearch=fn;else {assert.equal(ms,1200);expire=fn;} return 1; },
    clearTimeout() {},
    _personaAvatarB64: () => new Promise(() => {}),
    callLLM: async options => { sent = options; return { ok: true, text: '继续故事。' }; },
  });
  c.offlineMode = true;
  ctx.embApi.key = 'test';
  ctx.searchMemoryByVector = () => new Promise(() => {});
  const reply = ctx.window.getSmartChatReply(['我们继续在书店聊天吧'], c);
  await Promise.resolve();
  assert.equal(sent, undefined);
  expire();
  expireSearch();
  assert.equal((await reply).text, '继续故事。');
  assert.ok(sent);
});

test('online chat keeps a user attachment required when optional context times out', async () => {
  let expire, failImage, sent = false;
  const { ctx, c, messages } = harness({
    setTimeout(fn) { expire = fn; return 1; },
    clearTimeout() {},
    _personaAvatarB64: () => new Promise(() => {}),
    imgDB: { load: () => new Promise((_resolve, reject) => { failImage = reject; }) },
    callLLM: async () => { sent = true; return { ok: true, text: '收到。' }; }
  });
  c.offlineMode = false;
  messages.set(c.id, [{ from: 'u', image: 'img_test' }]);
  const reply = ctx.window.getSmartChatReply(['（发送了图片）'], c);
  failImage(new Error('read error'));
  expire();
  assert.match((await reply).err, /聊天图片读取失败/);
  assert.equal(sent, false);
});

test('regeneration reconnects a saved legacy checkup across gift notices without using later messages', async () => {
  let sent;
  const { ctx, c, messages } = harness({
    callLLM: async options => { sent = options.messages; return { ok: true, text: '我问的是方亦楷。' }; },
  });
  c.offlineMode = false;
  const opening = '整整一百二十四个小时不回我消息，原来是忙着去问方亦楷‘笨蛋在干嘛？’啊。';
  const list = [
    { from: 'c', text: opening },
    { from: 'c', text: '别装看不见，现在立刻给我解释清楚。' },
    { from: 'u', text: '解释什么？解释白城是大笨蛋嘛？', replied: true },
    { from: 'system', text: '送出了手织围巾', isSystem: true },
    { from: 'u', text: '？', replied: true },
    { from: 'system', text: '收下了手织围巾', isSystem: true },
    { from: 'c', text: '反正奶茶只有一杯' },
    { from: 'u', text: '后来聊了别的', replied: true },
  ];
  messages.set(c.id, list);
  const turn = ctx._regenerationUserTurn(list, 5);
  assert.equal(turn.start, 2);
  const texts = Array.from(turn.users, m => m.text);
  assert.deepEqual(texts, [list[2].text, list[4].text]);
  await ctx.window.getSmartChatReply(texts, c, null, { history: list.slice(0, turn.start), userMessages: turn.users });
  assert.ok(sent.some(m => m.role === 'assistant' && m.content === opening));
  assert.match(sent.at(-1).content, /你本人主动发消息/);
  assert.match(sent.at(-1).content, /方亦楷/);
  assert.doesNotMatch(JSON.stringify(sent), /后来聊了别的|奶茶只有一杯/);
});

test('new checkup context is used for the next direct reply and stops after that exchange', async () => {
  let last;
  const { ctx, c, messages } = harness({ callLLM: async ({ messages }) => {
    last = messages.at(-1).content;
    return { ok: true, text: '问你在干嘛。' };
  } });
  c.offlineMode = false;
  const list = [{ from: 'c', text: '刚才在跟谁聊天？', _checkup: { evidence: '给另一个角色发的消息' } }];
  messages.set(c.id, list);
  await ctx.window.getSmartChatReply('？', c);
  assert.match(last, /刚才在跟谁聊天/);
  assert.doesNotMatch(last, /给另一个角色发的消息/);
  list.push({ from: 'u', text: '？', replied: true }, { from: 'c', text: '问你在干嘛。' });
  await ctx.window.getSmartChatReply('今天去哪？', c);
  assert.doesNotMatch(last, /承接当前对话|给另一个角色发的消息/);
});
