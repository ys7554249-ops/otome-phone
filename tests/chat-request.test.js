const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const helperSource = html.match(/const _chatRequestsInFlight=new Set\(\)[\s\S]*?(?=function saveMsgs\(cid,arr\)\s*\{)/);
assert.ok(helperSource, 'chat request lifecycle helpers exist');
const turnHelpersSource = html.match(/function _replyUserTurn\(messages\)[\s\S]*?(?=\/\/ 每轮都会变的状态)/);
assert.ok(turnHelpersSource, 'chat turn selection helpers exist');

function createHarness(extra = {}) {
  let uid = 0;
  const messages = new Map();
  const context = {
    uid: () => `request-${++uid}`,
    getMsgs: charId => messages.get(charId) || [],
    saveMsgs: (charId, value) => messages.set(charId, structuredClone(value)),
    saveGlobalMemory() {},
    AbortController,
    setTimeout,
    clearTimeout,
    structuredClone,
    ...extra
  };
  vm.runInNewContext(`${helperSource[0]}\nglobalThis.api={
    begin:_beginChatRequest,
    snapshot:_snapshotPendingUserMessages,
    finishPending:_finishPendingUserMessages,
    rollback:_rollbackChatReply,
    restoreRegeneration:_restoreChatRegeneration,
    requests:_chatRequestsInFlight,
    regenerations:_chatRegenerationsInFlight,
    bindButton:_bindChatReplyButton,
    bindStream:_bindChatStream,
    listeners:_chatRequestListeners,
    streamHtml:_offlineStreamHtml
  }`, context);
  vm.runInNewContext(`${turnHelpersSource[0]}\nglobalThis.turns={reply:_replyUserTurn,advance:_advanceUserTurn}`, context);
  return { api: context.api, messages, turns: context.turns };
}

test('advancing after deleting the latest assistant reply keeps the preceding user turn in history', () => {
  const { turns } = createHarness();
  const history = [
    { from: 'u', text: '我刚才告诉你我明天要面试', replied: true },
    { from: 'c', text: '原来的回复' },
    { from: 'is', text: '时间提示', isSystem: true },
  ];

  const advance = turns.advance(history);

  assert.deepEqual(JSON.parse(JSON.stringify(advance.history)), [
    { from: 'u', text: '我刚才告诉你我明天要面试', replied: true },
    { from: 'c', text: '原来的回复' },
    { from: 'is', text: '时间提示', isSystem: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(advance.events)), []);
});

test('draft filtering respects exact tag names and whitespace in closing tags', () => {
  const { api } = createHarness();
  const request = api.begin('filter');
  try {
    request.updatePartial('<analysis-result>正文</analysis-result><think>secret</think >尾部');
    assert.equal(request.partial, '<analysis-result>正文</analysis-result>尾部');
    request.updatePartial('<thinking mode="on">secret</thinking\n>正文<analysis>hidden');
    assert.equal(request.partial, '正文');
    request.updatePartial('<think>secret</analysis>still secret</think>正文');
    assert.equal(request.partial, '正文');
  } finally { request.finish(); }
});

test('requests serialize per character while separate characters proceed independently', () => {
  const { api } = createHarness();
  const first = api.begin('char-a');
  assert.ok(first);
  assert.equal(api.begin('char-a'), null);
  const otherCharacter = api.begin('char-b');
  assert.ok(otherCharacter);

  assert.equal(first.finish(), true);
  const retry = api.begin('char-a');
  assert.ok(retry);
  assert.equal(first.finish(), false);
  assert.equal(api.requests.has('char-a'), true, 'an old request cannot release its successor');

  retry.finish();
  otherCharacter.finish();
  assert.equal(api.requests.size, 0);
});

test('owner defaults to five minutes, renews idle only and retains the thirty-minute hard limit', () => {
  const timers = new Map();
  let id = 0;
  const { api } = createHarness({
    setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id; },
    clearTimeout(key) { timers.delete(key); },
  });
  const request = api.begin('default');
  assert.deepEqual([...timers.values()].map(t => t.ms), [300000, 1800000]);
  const hardTimer = request.hardTimer;
  const idleTimer = request.timer;
  request.signal.dispatchEvent(new Event('llm-progress'));
  assert.equal(timers.has(idleTimer), false);
  assert.equal(request.hardTimer, hardTimer);
  assert.equal(timers.get(request.timer).ms, 300000);
  timers.get(hardTimer).fn();
  assert.equal(request.signal.aborted, true);
  assert.equal(timers.size, 0);
});

test('effective transport progress renews the owner deadline; silence still releases it', async () => {
  const { api } = createHarness();
  let expired = 0;
  const request = api.begin('renew', { timeoutMs: 80, onTimeout: () => expired++ });
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
    request.signal.dispatchEvent(new Event('llm-progress'));
    assert.equal(request.active, true);
  }
  await new Promise(resolve => setTimeout(resolve, 110));
  assert.equal(expired, 1);
  assert.equal(request.signal.aborted, true);
  assert.equal(api.requests.size, 0);
  api.begin('renew').finish();
});

test('reentering chat reconnects the reply button to the background request and permits stop then retry', () => {
  const { api, messages } = createHarness();
  messages.set('char-a', [{ from: 'u', text: '等你回复', replied: false }]);
  const firstButton = {};
  let request, calls = 0, released = 0;
  const reply = () => {
    calls++;
    const original = messages.get('char-a');
    const snapshot = original.map(m => ({ ...m }));
    const tokens = api.snapshot(original);
    request = api.begin('char-a', {
      onCancel: () => api.rollback('char-a', snapshot, tokens),
      onRelease: () => released++,
    });
  };
  const leave = api.bindButton('char-a', firstButton, reply);
  assert.equal(firstButton.textContent, '回复');
  firstButton.onclick();
  const previous = request;
  assert.equal(firstButton.textContent, '停止');
  leave();
  assert.equal(api.listeners.size, 0);
  assert.equal(previous.active, true, 'navigation keeps background generation running');
  const nextButton = {};
  const leaveAgain = api.bindButton('char-a', nextButton, reply);
  assert.equal(nextButton.textContent, '停止');
  nextButton.onclick();
  assert.equal(previous.signal.aborted, true);
  assert.equal(previous.active, false);
  assert.equal(released, 1);
  assert.equal(nextButton.textContent, '回复');
  assert.equal(messages.get('char-a')[0].replied, false);
  assert.equal(messages.get('char-a')[0]._replyRequestToken, undefined);
  nextButton.onclick();
  assert.equal(calls, 2);
  assert.equal(request.active, true);
  assert.equal(previous.finish(), false, 'late completion cannot release the new request');
  assert.equal(previous.cancel(), false);
  assert.equal(nextButton.textContent, '停止');
  messages.get('char-a')[0].replied = true;
  request.finish();
  assert.equal(nextButton.textContent, '推进');
  leaveAgain();
});

test('background completion updates the new page only and other characters remain independent', () => {
  const { api } = createHarness();
  const oldButton = {}, newButton = {}, otherButton = {};
  const leave = api.bindButton('char-a', oldButton, () => {});
  const pending = api.begin('char-a');
  leave();
  const leaveNew = api.bindButton('char-a', newButton, () => {});
  const leaveOther = api.bindButton('char-b', otherButton, () => {});
  assert.equal(newButton.textContent, '停止');
  assert.equal(otherButton.textContent, '推进');
  pending.finish();
  assert.equal(newButton.textContent, '推进');
  assert.equal(oldButton.textContent, '停止', 'detached page no longer receives state updates');
  leaveNew();
  leaveOther();
  assert.equal(api.listeners.size, 0);
});

test('stream text survives leaving and reentering, follows the new page and ignores cancelled chunks', () => {
  const { api } = createHarness();
  function page() {
    let typing;
    const list = { scrollHeight: 100, scrollTop: 0, clientHeight: 100, querySelector: () => typing?.isConnected ? typing : null };
    const append = () => (typing = {
      isConnected: true, lastElementChild: { style: {}, textContent: '等待' },
      remove() { this.isConnected = false; },
    });
    const leave = api.bindStream('char-a', list, append);
    return { leave, get bubble() { return typing?.lastElementChild; }, get typing() { return typing; } };
  }
  const first = page();
  const request = api.begin('char-a');
  request.updatePartial('第一段');
  assert.equal(first.bubble.textContent, '第一段');
  first.leave();
  first.typing.remove();
  request.updatePartial('第一段\n后台第二段');
  const second = page();
  assert.equal(second.bubble.textContent, '第一段\n后台第二段');
  request.updatePartial('完整流式文本');
  assert.equal(second.bubble.textContent, '完整流式文本');
  assert.equal(first.bubble.textContent, '第一段');
  request.cancel();
  assert.equal(second.typing.isConnected, false);
  const retry = api.begin('char-a');
  retry.updatePartial('新的回复');
  request.updatePartial('迟到的旧回复');
  assert.equal(second.bubble.textContent, '新的回复');
  retry.finish();
  assert.equal(second.typing.isConnected, false);
  second.leave();
  assert.equal(api.listeners.size, 0);
});

test('offline stream html uses novel paragraphs and hides inner-thought tags', () => {
  const { api } = createHarness();
  const html = api.streamHtml('[状态:扶住袖口|心情:平静|心声:舍不得松开]\n他伸手扶住轮圈。\n「哥哥。」\n他仰起脸，\n「就是今日能不能多坐一会儿？');
  assert.match(html, /<p>他伸手扶住轮圈。<\/p>/);
  assert.match(html, /<span class="_dlg">「哥哥。」<\/span>/);
  assert.match(html, /<span class="_dlg">「就是今日能不能多坐一会儿？<\/span>/);
  assert.doesNotMatch(html, /心声|扶住袖口|舍不得松开/);
  assert.match(api.streamHtml(''), /animation:typing/);
  assert.doesNotMatch(api.streamHtml('[状态:扶住袖口|心情:平'), /状态|扶住袖口/);
});

test('offline stream paints novel markup instead of a chat bubble', () => {
  const { api } = createHarness();
  let typing;
  const host = { innerHTML: '' };
  const list = { scrollHeight: 100, scrollTop: 0, clientHeight: 100, querySelector: () => typing?.isConnected ? typing : null };
  const append = () => (typing = {
    isConnected: true,
    dataset: { offline: '1' },
    querySelector: sel => sel === '._novel' ? host : null,
    lastElementChild: host,
    remove() { this.isConnected = false; },
  });
  const leave = api.bindStream('char-a', list, append);
  const request = api.begin('char-a');
  request.updatePartial('[状态:低头看袖|心情:柔软|心声:我实在在想你得很]\n他伸手扶住轮圈。\n「哥哥。」');
  assert.match(host.innerHTML, /_dlg/);
  assert.match(host.innerHTML, /他伸手扶住轮圈/);
  assert.doesNotMatch(host.innerHTML, /心声|低头看袖/);
  request.finish();
  leave();
});

test('request timeout aborts work, calls recovery, and releases only its own locks', async () => {
  const { api } = createHarness();
  const messages = [{ from: 'u', text: 'keep this', replied: false }];
  const snapshot = messages.map(message => ({ ...message }));
  const memory = { keyEvents: [{ text: 'old event' }] };
  const memorySnapshot = memory.keyEvents.slice();
  let timeouts = 0;
  const otherCharacter = api.begin('char-b');
  const timedOut = api.begin('char-a', {
    regeneration: true,
    timeoutMs: 10,
    onTimeout() {
      timeouts++;
      assert.equal(timedOut.signal.aborted, true);
      api.restoreRegeneration('char-a', snapshot, memory, memorySnapshot);
    }
  });
  assert.ok(timedOut);

  await new Promise(resolve => setTimeout(resolve, 30));

  assert.equal(timeouts, 1);
  assert.equal(timedOut.finish(), false);
  assert.equal(api.requests.has('char-a'), false);
  assert.equal(api.requests.has('char-b'), true);
  assert.equal(api.regenerations.has('char-a'), false);
  assert.deepEqual(messages, [{ from: 'u', text: 'keep this', replied: false }]);
  assert.deepEqual(JSON.parse(JSON.stringify(memory.keyEvents)), [{ text: 'old event' }]);
  assert.deepEqual(apiRequests(api), ['char-b']);
  otherCharacter.finish();
});

function apiRequests(api) {
  return [...api.requests];
}

test('successful replies mark only the captured pending messages as replied', () => {
  const { api } = createHarness();
  const captured = [
    { from: 'u', text: 'first', time: '10:00', replied: false },
    { from: 'u', text: 'already handled', time: '09:00', replied: true }
  ];
  const tokens = api.snapshot(captured);
  const arrivingDuringRequest = { from: 'u', text: 'second', time: '10:01', replied: false };
  const otherRoleMessage = { from: 'u', text: 'other character', replied: false };
  const current = [...captured, arrivingDuringRequest, otherRoleMessage];

  api.finishPending(current, tokens, true);

  assert.equal(captured[0].replied, true);
  assert.equal(captured[1].replied, true);
  assert.equal(arrivingDuringRequest.replied, false);
  assert.equal(otherRoleMessage.replied, false);
  assert.equal('_replyRequestToken' in captured[0], false);
});

test('failed replies restore the original conversation and retain messages sent meanwhile', () => {
  const { api, messages } = createHarness();
  const original = [
    { from: 'u', text: 'retry me', time: '10:00', replied: false },
    { from: 'c', text: 'old answer', time: '10:00' }
  ];
  const snapshot = original.map(message => ({ ...message }));
  const pendingTokens = api.snapshot(original);
  messages.set('char-a', [
    ...original.slice(0, 1),
    { from: 'u', text: 'new message', time: '10:01', replied: false },
    { from: 'c', text: 'partial answer' }
  ]);

  const restored = api.rollback('char-a', snapshot, pendingTokens);

  assert.deepEqual(JSON.parse(JSON.stringify(restored)), [
    { from: 'u', text: 'retry me', time: '10:00', replied: false },
    { from: 'c', text: 'old answer', time: '10:00' },
    { from: 'u', text: 'new message', time: '10:01', replied: false }
  ]);
  assert.deepEqual(messages.get('char-a'), JSON.parse(JSON.stringify(restored)));
});

test('ordinary reply and regeneration use cancellable owned request lifecycles', () => {
  const doReply = html.match(/const doReply=async\(\)=>\{[\s\S]*?\n  \}\n  \}\n\n\n  \/\/ 功能面板开关/);
  const regeneration = html.match(/const regenBtn = e\.target\.closest\('\._regen'\)[\s\S]*?\n    \}\n  \}\);/);
  assert.ok(doReply, 'ordinary reply flow exists');
  assert.ok(regeneration, 'regeneration flow exists');
  assert.match(doReply[0], /_beginChatRequest\(targetCharId/);
  assert.match(doReply[0], /\{signal:request\.signal[,}]/);
  assert.match(doReply[0], /_rollbackChatReply\(targetCharId,messageSnapshot,pendingTokens\)/);
  assert.match(regeneration[0], /_beginChatRequest\(targetCharId,\{[\s\S]*?regeneration:true/);
  assert.match(regeneration[0], /\{signal:request\.signal[,}]/);
  assert.match(regeneration[0], /_restoreRegen\(\)/);
});

test('feature-panel replies also isolate pending messages and follow request lifecycle', () => {
  const featureReply = html.match(/const funcReply=async\(userText,aiPrompt\)=>\{[\s\S]*?\n    \}\n\n    switch\(fn\)/);
  assert.ok(featureReply, 'feature-panel reply flow exists');
  assert.match(featureReply[0], /_beginChatRequest\(targetCharId/);
  assert.match(featureReply[0], /_snapshotPendingUserMessages\(\[userMessage\]\)/);
  assert.match(featureReply[0], /_finishPendingUserMessages\(newArr,pendingTokens,true\)/);
  assert.match(featureReply[0], /_finishPendingUserMessages\(current,pendingTokens,false\)/);
  assert.match(featureReply[0], /\{signal:request\.signal\}/);
});
