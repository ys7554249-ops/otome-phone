const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

const parser = html.slice(
  html.indexOf('function parseAssistantChatOutput('),
  html.indexOf('pages.chat=()=>{')
);

function parse(reply, options = {}) {
  const calls = { wallet: [], avatar: [], render: [] };
  const c = { name: '林舟', offlineMode: false, avatar: 'old.png', avatarPool: ['old.png', 'new.png'] };
  const context = {
    c,
    store: { get: (key, fallback) => key === 'autoVoiceEnabled' ? false : fallback },
    StickerLibrary: { replyParts: (stickers, line) => [line] },
    stickers: [],
    ttsApi: { autoVoice: false },
    Math: { random: () => 0, floor: Math.floor },
    setTimeout: (fn, ms) => { calls.render.push(ms); fn(); },
    render: name => calls.render.push(name),
    saveCharList: () => calls.avatar.push(c.avatar),
    walletReceive: (amount, desc) => calls.wallet.push({ amount, desc }),
    _pendingDateInvite: () => false,
    _resolveInviteDate: value => value === '明天' ? '2026-12-30' : '',
    now: () => ({ getTime: () => 1234567890 }),
    chatTtsText: ({ text }) => text,
    ...options,
  };
  vm.runInNewContext(parser, context);
  const result = context.parseAssistantChatOutput({
    c,
    targetCharId: 'character',
    reply,
    thoughts: '',
    timeStr: '12:00',
    previousMessages: options.previousMessages || [],
    applySideEffects: options.applySideEffects,
  });
  return {
    result: JSON.parse(JSON.stringify(result)),
    calls,
    c,
    context,
  };
}

test('replayed output parses cards without replaying wallet or avatar effects', () => {
  const { result, calls, c } = parse([
    '普通文本',
    '[发红包:8:新年快乐]',
    '[退转账]',
    '[换头像]',
    '[约会邀请|明天|19:00|公园|散步]',
    '[语音回复] 晚安',
  ].join('\n'), {
    applySideEffects: false,
    previousMessages: [{ from: 'u', text: '[转账] 12元 — 车费' }],
  });

  assert.deepEqual(result.processedLines.map(item => item.text), [
    '普通文本',
    '[红包] 8元 — 新年快乐',
    '[转账] 12元 — 已退还',
    '[约会邀请] 散步',
    '[语音] 晚安',
  ]);
  assert.equal(result.processedLines[1]._claimed, true);
  assert.equal(result.processedLines[2]._returned, true);
  assert.equal(result.processedLines[3].dateInvite.date, '2026-12-30');
  assert.equal(result.processedLines[4].doTts, true);
  assert.deepEqual(calls.wallet, []);
  assert.deepEqual(calls.avatar, []);
  assert.equal(c.avatar, 'old.png');
});

test('normal output keeps wallet and avatar side effects', () => {
  const { result, calls, c } = parse('[发红包:8:新年快乐]\n[换头像]', {
    applySideEffects: true,
  });

  assert.deepEqual(result.processedLines.map(item => item.text), ['[红包] 8元 — 新年快乐']);
  assert.deepEqual(calls.wallet.map(item => [item.amount, item.desc]), [[8, '林舟的红包']]);
  assert.deepEqual(calls.avatar, ['new.png']);
  assert.equal(c.avatar, 'new.png');
  assert.deepEqual(calls.render.map(item => typeof item === 'number' ? item : 'render'), [100, 'render']);
});
