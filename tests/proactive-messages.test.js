const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function harness() {
  let clock = 100000000, serial = 0;
  const timers = new Map(), intervals = [], saved = new Map([['autoBgMsgEnabled', true]]);
  let messages = [{ from: 'u', text: '之前约好明天见面', ts: 1 }];
  const calls = [], notifications = [];
  const c = {
    Date: class extends Date { static now() { return clock; } },
    Math: Object.assign(Object.create(Math), { random: () => 0 }),
    AbortController, console,
    setTimeout: fn => { timers.set(++serial, fn); return serial; },
    clearTimeout: id => timers.delete(id),
    setInterval: fn => { intervals.push(fn); return intervals.length; }, clearInterval() {},
    store: { get: (k, d) => saved.has(k) ? saved.get(k) : d, set: (k, v) => saved.set(k, v) },
    document: { getElementById: () => null },
    charList: [{ id: 'a', name: '角色' }], getMyChars: () => c.charList,
    getApi: () => ({ key: 'mock-only' }), getMsgs: () => structuredClone(messages),
    saveMsgs: (id, arr) => { messages = structuredClone(arr); },
    _msgTimeMs: m => m?.ts ?? NaN,
    P: () => ({ name: '用户' }), getMemoryPromptText: () => '长期记忆',
    uid: () => `event-${++serial}`,
    sysPrompt: () => '长期记忆', liveCtx: () => '',
    embApi: {}, searchMemoryByKeyword: () => [],
    _stripSelfPrefix: t => String(t).trim(), isLLMError: () => false,
    now: () => new Date(clock), ftime: () => '12:00',
    saveCharList() {}, addMemoryEvent() {},
    showBgNotification: (char, text) => notifications.push(text),
    askAI: (...args) => new Promise((resolve, reject) => calls.push({ args, resolve, reject })),
    askAIJson: (...args) => new Promise((resolve, reject) => calls.push({ args, resolve: value => resolve(typeof value==='string'?{messages:[value]}:value), reject })),
  };
  vm.createContext(c);
  vm.runInContext([
    html.slice(html.indexOf('const _chatRequestsInFlight=new Set()'), html.indexOf('function saveMsgs(cid,arr)')),
    html.slice(html.indexOf('const _autoMessageRequests=new Map()'), html.indexOf('// 被抓包处理')),
    html.slice(html.indexOf('let _bgTimer=null'), html.indexOf('function showBgNotification(c,text)')),
    html.slice(html.indexOf('function _recentCheckup('), html.indexOf('// 每轮都会变的状态')),
  ].join('\n'), c);
  c.startBackgroundMessages();
  return { c, calls, notifications, saved, timers,
    get messages() { return messages; }, set messages(v) { messages = v; },
    advance: () => { clock += 1800001; },
    tick: () => intervals[0](),
    check: () => c._runAutoMessage('a', (r, valid) => c.triggerCharCheckup('a', r, valid)),
  };
}
test('timer and checkup serialize, keep history, and stop after one unanswered turn even when read', async () => {
  const h = harness(); h.advance();
  const pending = h.tick();
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].args[0], /之前约好明天见面/);
  assert.match(h.calls[0].args[0], /长期记忆/);
  h.advance(); await h.tick(); await h.check();
  assert.equal(h.calls.length, 1);
  h.calls[0].resolve('我还记得明天约好了见面'); await pending;
  h.messages = h.messages.map(m => ({ ...m, read: true }));
  h.advance(); await h.tick(); await h.check();
  assert.equal(h.calls.length, 1);
  assert.equal(h.notifications.length, 1);
});

test('grouped proactive continuity stops at another event and ordinary reply', () => {
  const h = harness();
  const list = [
    {from:'c',text:'earlier',isBgInitiated:true,autoEventId:'old'},
    {from:'c',text:'first',isBgInitiated:true,autoEventId:'new'},
    {isSystem:true,text:'system notice'},
    {from:'c',text:'second',_checkup:{},autoEventId:'new'},
    {from:'u',text:'why'},
  ];
  assert.equal(h.c._recentCheckup(list).opening, 'first\nsecond');
  list.push({from:'c',text:'ordinary answer'}, {from:'u',text:'new topic'});
  assert.equal(h.c._recentCheckup(list), null);
});

test('scope switch cancels late generation and skip stays silent without retry', async () => {
  const h = harness(); let valid = true;
  h.c.captureMemoryScope = () => ({valid:()=>valid});
  const pending = h.check(); valid = false;
  h.calls[0].resolve({messages:['late']}); await pending;
  assert.equal(h.messages.length, 1);
  assert.equal(h.calls[0].args[5].aborted, true);
  valid = true; h.advance();
  const next = h.check(); h.calls[1].resolve({shouldSend:false,messages:['must ignore']}); await next;
  await h.check();
  assert.equal(h.calls.length, 2);
  assert.equal(h.notifications.length, 0);
});

test('offline return uses the same owner, opt-in and JSON generation', async () => {
  const h = harness();
  h.c.localStorage = {getItem:()=>String(h.c.Date.now()-7200000),setItem(){}};
  vm.runInContext(html.slice(html.indexOf('function startAutoCheckup('),html.indexOf('// ===== 移植自时空机：查岗恶作剧')),h.c);
  h.c.startAutoCheckup();
  const callback=[...h.timers.values()][0];
  const pending=callback();
  assert.equal(h.calls.length,1);
  assert.match(h.calls[0].args[1], /应用离线后恢复/);
  h.calls[0].resolve({messages:['hello','again']}); await pending;
  assert.ok(h.messages.slice(1).every(m=>m.mode==='online'&&m.ts&&m.autoEventId&&m.isBgInitiated));
  const disabled=harness(); disabled.saved.set('autoBgMsgEnabled',false);
  disabled.c.localStorage=h.c.localStorage;
  vm.runInContext(html.slice(html.indexOf('function startAutoCheckup('),html.indexOf('// ===== 移植自时空机：查岗恶作剧')),disabled.c);
  disabled.c.startAutoCheckup(); await [...disabled.timers.values()][0]();
  assert.equal(disabled.calls.length,0);
});
test('checkup deduplicates output and blocks both automatic paths until user responds', async () => {
  const h = harness(); const pending = h.check();
  assert.match(h.calls[0].args[0], /之前约好明天见面/);
  h.calls[0].resolve({ messages: ['你今天忙完了吗我在等你', '你今天忙完了吗我在等你'] });
  await pending;
  assert.equal(h.messages.length, 2);
  h.messages = h.messages.map(m => ({ ...m, read: true }));
  h.advance(); await h.check(); await h.tick();
  assert.equal(h.calls.length, 1);
  h.messages.push({ from: 'u', text: '忙完了', ts: 1 });
  h.advance(); const next = h.check();
  h.calls[1].resolve({ messages: ['那我们聊聊明天的安排吧'] }); await next;
  assert.equal(h.messages.length, 4);
});
test('hung request times out, releases lock and rejects its late result without releasing successor', async () => {
  const h = harness(); h.advance(); const pending = h.tick();
  for (const fn of [...h.timers.values()]) fn();
  assert.equal(h.calls[0].args[5].aborted, true);
  h.advance(); const next = h.tick();
  h.calls[0].resolve('迟到的消息'); await pending;
  assert.equal(h.messages.length, 1);
  assert.equal(h.c._beginChatRequest('a'), null);
  h.calls[1].resolve('新的消息'); await next;
  assert.equal(h.messages.length, 2);
});
test('failure releases request and retains attempt cooldown', async () => {
  const h = harness(); h.advance(); const pending = h.tick();
  h.calls[0].reject(new Error('mock failure')); await pending;
  await h.check(); assert.equal(h.calls.length, 1);
  const normal = h.c._beginChatRequest('a'); assert.ok(normal); normal.finish();
  h.advance(); const next = h.check(); h.calls[1].resolve(null); await next;
});
for (const change of ['close', 'cancel', 'new-message', 'blocked']) {
  test(`${change} suppresses late writes and notifications`, async () => {
    const h = harness(); h.advance(); const pending = h.tick();
    if (change === 'close') { h.saved.set('autoBgMsgEnabled', false); h.c._cancelAutoMessages(); h.saved.set('autoBgMsgEnabled', true); }
    if (change === 'cancel') h.c._cancelAutoMessages();
    if (change === 'new-message') h.messages.push({ from: 'u', text: '新消息', ts: 2 });
    if (change === 'blocked') h.c.charList[0].isBlocked = true;
    h.calls[0].resolve('旧上下文产生的消息'); await pending;
    assert.equal(h.messages.filter(m => m.from === 'c').length, 0);
    assert.equal(h.notifications.length, 0);
  });
}
test('ordinary reply owns shared lock and recent chat / legacy checkups prevent sending', async () => {
  const h = harness(); const normal = h.c._beginChatRequest('a');
  h.advance(); await h.tick(); await h.check(); assert.equal(h.calls.length, 0); normal.finish();
  h.messages = [{ from: 'c', text: '旧查岗', read: true, _checkup: {}, ts: 1 }];
  h.advance(); await h.tick(); await h.check(); assert.equal(h.calls.length, 0);
  h.messages = [{ from: 'u', text: '刚发的', ts: h.c.Date.now() }];
  await h.check(); assert.equal(h.calls.length, 0);
});
test('identical historical output is not saved or notified again', async () => {
  const h = harness();
  h.messages.unshift({ from: 'c', text: '相同的历史消息', read: true, ts: 1 });
  h.advance(); const pending = h.tick();
  h.calls[0].resolve('相同的历史消息'); await pending;
  assert.equal(h.messages.length, 2);
  assert.equal(h.notifications.length, 0);
});
test('background photo-only output is skipped and mixed output retains only dialogue', async () => {
  for (const reply of ['[图片] 桌面和耳机', '刚收拾好桌子就想起你了\n[图片] 桌面和耳机']) {
    const h = harness(); h.advance(); const pending = h.tick();
    assert.match(h.calls[0].args[0], /后台主动消息仅支持文字/);
    h.calls[0].resolve(reply); await pending;
    assert.equal(h.calls.length, 1);
    assert.equal(h.messages.some(m => m.text.includes('[图片]')), false);
    assert.equal(h.notifications.length, reply.startsWith('[图片]') ? 0 : 1);
    if (h.notifications.length) assert.equal(h.messages.at(-1).text, '刚收拾好桌子就想起你了');
  }
});
test('checkup cancellation aborts signal and drops late JSON response', async () => {
  const h = harness(); const pending = h.check();
  h.c._cancelAutoMessages();
  assert.equal(h.calls[0].args[5].aborted, true);
  h.calls[0].resolve({ messages: ['取消以后迟到的查岗消息'] }); await pending;
  assert.equal(h.messages.length, 1);
  assert.equal(h.notifications.length, 0);
});
test('automatic generation uses local memory without embedding requests', async () => {
  const h = harness();
  h.c.embApi.key = 'mock-only';
  h.c.searchMemoryByVector = () => { throw new Error('unexpected paid retrieval'); };
  h.advance(); const pending = h.tick();
  h.calls[0].resolve({shouldSend:false,messages:[]}); await pending;
  assert.equal(h.calls.length, 1);
  assert.equal(h.notifications.length, 0);
  const normal = h.c._beginChatRequest('a'); assert.ok(normal); normal.finish();
});
