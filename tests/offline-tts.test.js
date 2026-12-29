const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function harness() {
  const calls = [], played = [], notices = [];
  const ctx = { c: { name: '林舟', voiceId: 'mock-voice', offlineMode: false },
    P: () => ({ name: '小雨' }), ttsApi: { key: 'mock-only' },
    genTTS: async text => { calls.push(text); return 'mock-url'; },
    playTtsUrl: url => played.push(url), showToast: msg => notices.push(msg), window: {},
  };
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('function chatTtsText('), html.indexOf('// 轻提示，替代阻塞式 alert')), ctx);
  vm.runInContext(html.slice(html.indexOf('const _msgModeOf=m=>'), html.indexOf('  if(c.bindPersonaId')), ctx);
  vm.runInContext('async function click(e){' + html.slice(html.indexOf("    const btn=e.target.closest('._playtts')"), html.indexOf('    // 翻译按钮')) + '}', ctx);
  const extract = (text, extra = {}) => {
    ctx.msg = { from: 'c', text, mode: 'offline', ...extra };
    return vm.runInContext('chatTtsText(msg,c,_msgIsOffline(msg))', ctx);
  };
  const button = text => ({ dataset: { text: encodeURIComponent('旁白全文'), ttsText: encodeURIComponent(text) }, innerHTML: 'play' });
  const click = btn => ctx.click({ target: { closest: () => btn } });
  return { ctx, calls, played, notices, extract, button, click };
}
test('four quote styles and unnamed main-character dialogue omit narration', () => {
  const h = harness();
  assert.equal(h.extract('他走近。\n“你好。”\n"再见。"\n「等等！」\n『晚安。』\n风吹过。'), '你好。\n再见。\n等等！\n晚安。');
});
test('named lines, multiple speakers, user and trailing attribution', () => {
  const h = harness();
  assert.equal(h.extract('林舟：你好（挥手）\n小雨：我来了\n用户：“不要读我。”\n路人：「也不要读。」\n林舟说：“出发。”小雨说：“等等。”\n“我回来了。”小雨说。'), '你好\n出发。');
  assert.equal(h.extract('小雨：“第一句。”“第二句。”\n林舟：「轮到我。」'), '轮到我。');
});
test('thoughts, actions and empty quotes never fall back to full text', () => {
  const h = harness();
  for (const text of ['他走过长街。', '“”「 」', '我心想：“不能说。”“继续想。”', '“不能说。”我心想。', '林舟心想：“别读。”']) {
    assert.equal(h.extract(text), '', text);
  }
  assert.equal(h.extract('我心想：“不能说。”\n林舟说：“可以说。”'), '可以说。');
});
test('cards and HTML contents are excluded, preceding dialogue survives', () => {
  const h = harness();
  for (const text of ['<div title="秘密">“卡片对白”</div>', '[小剧场]\n林舟：台词', '```html\n<div>“卡片”</div>\n```', '[对方消息|林舟|“卡片”]']) assert.equal(h.extract(text), '');
  assert.equal(h.extract('“正文。”<div><p>“卡片”</p></div>“尾部”'), '正文。');
  assert.equal(h.extract('“卡片”', { isCard: true }), '');
  assert.equal(h.extract('“卡片”', { _isCard: true }), '');
});
test('message mode overrides current mode, old messages use existing fallback; explicit voice survives', () => {
  const h = harness();
  assert.equal(h.extract('旁白。“对白。”'), '对白。');
  h.ctx.c.offlineMode = true;
  assert.equal(h.extract('旁白。“对白。”', { mode: 'online' }), '旁白。“对白。”');
  assert.equal(h.extract('旁白。“对白。”', { mode: undefined }), '对白。');
  assert.equal(h.extract('[语音] 已提取的台词'), '已提取的台词');
});
test('manual no-dialogue shows notice without TTS; online text remains unchanged', async () => {
  const h = harness();
  const empty = h.button(h.extract('只有动作旁白'));
  await h.click(empty);
  assert.equal(h.calls.length, 0); assert.match(h.notices[0], /没有可识别的角色对白/);
  assert.equal(empty.innerHTML, 'play');
  await h.click(h.button(h.extract('线上整句（动作）', { mode: 'online' })));
  assert.deepEqual(h.calls, ['线上整句（动作）']);
});
test('manual long dialogue uses original chunking, prevents repeated clicks and restores button', async () => {
  const h = harness(); let resolve;
  h.ctx.genTTS = text => { h.calls.push(text); return new Promise(r => { resolve = r; }); };
  const text = '长'.repeat(650) + '。';
  const btn = h.button(h.extract('旁白。\n“' + text + '”'));
  const pending = h.click(btn);
  await h.click(btn); assert.equal(h.calls.length, 1);
  resolve('mock-1'); await new Promise(setImmediate);
  resolve('mock-2'); await new Promise(setImmediate);
  resolve('mock-3'); await pending;
  assert.equal(h.calls.join(''), text); assert.ok(h.calls.every(t => t.length <= 300));
  assert.equal(h.played.length, 3); assert.equal(btn._isLoading, false); assert.equal(btn.innerHTML, 'play');
});
test('automatic synthesis filters offline prose and preserves already extracted voice', async () => {
  const h = harness();
  h.ctx.shouldTts = true; h.ctx.targetCharId = 'mock-char';
  h.ctx.chatAutoVoiceEnabled = () => true;
  h.ctx.chatAutoAudioEpoch = 0; h.ctx.CHAT_AUTO_AUDIO_OWNER = 'chat-auto-audio';
  h.ctx.uid = () => 'mock-id'; h.ctx.document = { getElementById: () => null };
  h.ctx.getMsgs = () => [h.ctx._msgObj]; h.ctx.saveMsgs = () => {};
  const start = html.indexOf('      const ttsText=shouldTts?');
  const source = html.slice(start, html.indexOf('      // 【核心修复2】', start));
  for (const [text, mode, expected] of [
    ['旁白。“你好。”', 'offline', '你好。'], ['只有旁白', 'offline', null],
    ['[语音] 已提取的台词', 'offline', '已提取的台词'], ['线上全文', 'online', '线上全文'],
  ]) {
    h.calls.length = 0; h.ctx._msgObj = { from: 'c', text, mode };
    vm.runInContext('{ ' + source + ' }', h.ctx); await new Promise(setImmediate);
    assert.deepEqual(h.calls, expected === null ? [] : [expected]);
  }
});
test('rendered manual buttons carry text selected using per-message mode', () => {
  assert.equal((html.match(/data-tts-text="\$\{encodeURIComponent\(chatTtsText\(m,c,_msgIsOffline\(m\)\)\)\}"/g) || []).length, 2);
});
test('automatic voice-marker parsing filters before truncation and handles extracted next-line speech', () => {
  const h = harness(); h.ctx.c.offlineMode = true;
  const start = html.indexOf('    const voiceMatch = line.match(');
  const source = html.slice(start, html.indexOf('    const complex=isOffline', start));
  vm.runInContext('function parseVoice(line, next=""){ const idx=0, lines=[line,next], processedLines=[]; (function(){' + source + '})(); return processedLines; }', h.ctx);
  assert.equal(h.ctx.parseVoice('[语音回复] 他走近。“你好。”')[0].text, '[语音] 你好。');
  assert.equal(h.ctx.parseVoice('[语音回复] 我心想：“秘密。”').length, 0);
  assert.equal(h.ctx.parseVoice('[语音回复] 小雨：“用户台词。”').length, 0);
  assert.equal(h.ctx.parseVoice('[语音回复] <div>“卡片。”</div>').length, 0);
  assert.equal(h.ctx.parseVoice('[语音回复] 已提取的台词')[0].text, '[语音] 已提取的台词');
  assert.equal(h.ctx.parseVoice('[语音回复]', '“下一行台词”')[0].text, '[语音] 下一行台词');
  assert.equal(h.ctx.parseVoice('[语音回复]', '小雨：“用户台词。”').length, 0);
  assert.equal(h.ctx.parseVoice('[语音回复] 小雨：用户台词').length, 0);
   assert.equal(h.ctx.parseVoice('[语音回复] 旁白。“' + '长'.repeat(40) + '”')[0].text, '[语音] ' + '长'.repeat(40));
});
