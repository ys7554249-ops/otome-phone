const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const policy = html.slice(html.indexOf('function chatAutoVoiceEnabled(){'), html.indexOf('\n}', html.indexOf('function chatAutoVoiceEnabled(){')) + 2);
const start = html.indexOf('      const ttsText=shouldTts?');
const automatic = html.slice(start, html.indexOf('      // 【核心修复2】', start));
function harness(autoPlay, globalValue) {
  const calls = [], played = [], revoked = [];
  let resolve;
  const ctx = {
    ttsApi: { key: 'mock-only', autoVoice: true, autoPlay },
    chatAutoAudioEpoch: 0, CHAT_AUTO_AUDIO_OWNER: 'chat-auto-audio',
    store: { get: (key, fallback) => globalValue === undefined ? fallback : globalValue },
    c: { voiceId: 'character-voice' }, shouldTts: true, targetCharId: 'a',
    _msgObj: { text: '[语音] 你好', mode: 'online' }, uid: () => 'id',
    chatTtsText: m => m.text, document: { getElementById: () => null },
    genTTS: (...args) => { calls.push(args); return new Promise(r => { resolve = r; }); },
    playTtsUrl: (...args) => played.push(args), URL: { revokeObjectURL: url => revoked.push(url) },
    saveMsgs() {},
  };
  ctx.getMsgs = () => [ctx._msgObj];
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('function splitTtsText('),html.indexOf('// 轻提示，替代阻塞式 alert')),ctx);
  vm.runInContext(policy, ctx);
  return { ctx, calls, played, revoked,
    run: () => vm.runInContext('{ ' + automatic + ' }', ctx),
    finish: async () => { resolve('mock-url'); await new Promise(setImmediate); },
  };
}
test('voice markers require explicit private-chat opt-in in online and offline replies', () => {
  for (const setting of [undefined, false, 'true', 1]) {
    for (const global of [undefined, false, true]) {
      for (const mode of ['online', 'offline']) {
        const h = harness(setting, global); h.ctx._msgObj.mode = mode; h.run();
        assert.equal(h.calls.length, 0);
      }
    }
  }
});
test('only new explicit playback opt-in permits synthesis; global opt-out wins', async () => {
  for (const global of [undefined, true, false, 'true', 1]) {
    const h = harness(true, global); h.run();
    const enabled = global === undefined || global === true;
    assert.equal(h.calls.length, enabled ? 1 : 0);
    if (enabled) {
      assert.equal(h.calls[0][1].voiceId, 'character-voice');
      await h.finish(); assert.equal(h.played.length, 1);
      assert.equal(h.played[0][2](), true);
       h.ctx.ttsApi.autoPlay = false;
      assert.equal(h.played[0][2](), false);
    }
  }
});
test('late synthesis drops audio after either opt-out, block or message removal', async () => {
  for (const change of ['private', 'global', 'blocked', 'removed']) {
    const h = harness(true); h.run();
    if (change === 'private') h.ctx.ttsApi.autoPlay = false;
    if (change === 'global') h.ctx.store.get = () => false;
    if (change === 'blocked') h.ctx.c.isBlocked = true;
    if (change === 'removed') h.ctx.getMsgs = () => [];
    await h.finish();
    assert.equal(h.played.length, 0); assert.deepEqual(h.revoked, ['mock-url']);
  }
});
test('blocked replies never synthesize; saved configuration restores opt-in only', () => {
  const h = harness(true); h.ctx.c.isBlocked = true; h.run(); assert.equal(h.calls.length, 0);
  for (const setting of [undefined, false, true]) {
    const restored = JSON.parse(JSON.stringify({ autoPlay: setting }));
    const page = harness(restored.autoPlay);
    assert.equal(page.ctx.chatAutoVoiceEnabled(), setting === true);
    assert.equal(page.calls.length, 0);
  }
});
test('long automatic voice synthesizes each chunk once and opt-out prevents remaining chunks', async () => {
  const h = harness(true);
  h.ctx._msgObj.text = '长'.repeat(650);
  h.run(); await h.finish(); await h.finish(); await h.finish();
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls.map(call => call[0]).join(''), '长'.repeat(650));
  assert.equal(h.played.length, 3);
  const cancelled = harness(true);
  cancelled.ctx._msgObj.text = '长'.repeat(650);
  cancelled.run(); cancelled.ctx.chatAutoAudioEpoch++;
  await cancelled.finish();
  assert.equal(cancelled.calls.length, 1);
  assert.equal(cancelled.played.length, 0);
});
test('queued automatic audio rechecks permission while manual audio still plays', () => {
  const played = [], revoked = [];
  const ctx = { window: {}, URL: { revokeObjectURL: url => revoked.push(url) },
    Audio: function(url) { this.play = () => { played.push(url); return Promise.resolve(); }; },
  };
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('window.audioQueue = [];'), html.indexOf('// ===== 主题 =====')), ctx);
  ctx.playTtsUrl('manual');
  let allowed = true;
  ctx.playTtsUrl('automatic', undefined, () => allowed);
  ctx.playTtsUrl('next-manual');
  allowed = false;
  vm.runInContext('currentTts.finish()', ctx);
  assert.deepEqual(played, ['manual', 'next-manual']);
  assert.deepEqual(revoked, ['manual', 'automatic']);
});
test('stream display, proactive writers and group history rendering contain no synthesis or playback', () => {
  for (const [from, to] of [
    ['function _bindChatStream(', 'function _bindChatReplyButton('],
    ['async function triggerCharCheckup(', '// 被抓包处理'],
    ['function startBackgroundMessages(', 'function showBgNotification('],
    ['function renderGroupMsg(', 'const _gcOnChunk='],
  ]) {
    const begin = html.indexOf(from), end = html.indexOf(to, begin);
    assert.ok(begin >= 0 && end > begin, from);
    const source = html.slice(begin, end);
    assert.doesNotMatch(source, /\b(?:genTTS|playTtsUrl)\(/, from);
  }
});
