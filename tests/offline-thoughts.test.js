const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function section(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return html.slice(from, to);
}

function smartReplyContext() {
  const ctx = vm.createContext({
    captureMemoryScope: () => ({ valid: () => true, memory: { keyEvents: [] } }),
    window: {}, getApi: () => ({ key: 'test' }), store: { get: (_key, fallback) => fallback },
    getMsgs: () => [], worldBooks: [], styleBooks: [], embApi: {}, stickers: [],
    searchMemoryByKeyword: () => [], sysPrompt: () => '', liveCtx: () => '',
    setTimeout, clearTimeout,
  });
  vm.runInContext(
    section('function _recentCheckup(', 'function liveCtx(')
    + section('window.getSmartChatReply =', '// 全局单例：监听互动卡片'),
    ctx,
  );
  return ctx;
}

async function reply(ctx, text, role = { id: 'c1', name: 'Lin', mood: '平静', offlineMode: true }) {
  ctx.callLLM = async () => ({ ok: true, text });
  return ctx.window.getSmartChatReply(['你好'], role);
}

test('offline LLM user turn asks for a leading inner-thought tag', async () => {
  const ctx = smartReplyContext();
  let payload;
  ctx.callLLM = async opts => {
    payload = opts;
    return { ok: true, text: '[状态:坐着|心情:平静|心声:还好你来了]\n他抬眼看你。' };
  };
  await ctx.window.getSmartChatReply(['你好'], { id: 'c1', name: 'Lin', mood: '平静', offlineMode: true });
  const user = payload.messages.find(m => m.role === 'user').content;
  assert.match(user, /回复必须从下面这一行内部标签开始/);
  assert.match(user, /\[状态:当前动作\|心情:当前心情\|心声:/);
  assert.doesNotMatch(user, /请在小说正文彻底写完之后，必须另起一行附加/);
});

test('offline prompts put the inner-thought tag on the first line', () => {
  const offlineForced = html.slice(
    html.indexOf('if (c.offlineMode) {', html.indexOf('window.getSmartChatReply')),
    html.indexOf('} else if (c.isTavernCard)'),
  );
  assert.match(offlineForced, /回复必须从下面这一行内部标签开始/);
  assert.match(offlineForced, /写长文时也绝不能省/);
  assert.doesNotMatch(offlineForced, /请在小说正文彻底写完之后，必须另起一行附加/);
  assert.match(html, /系统强制要求的开头 \[状态:\|心情:\|心声:\] 内部标签必须作为回复第一行原样输出/);
  assert.match(html, /【第零部分·内部读心标签】第一行必须是 \[状态:当前动作\|心情:当前心情\|心声:此刻不会说出口的真心话\]/);
});

test('offline replies keep leading and trailing inner-thought tags', async () => {
  const ctx = smartReplyContext();
  const novel = '他伸手扶住轮圈，往顾砚之跟前挪了半尺。'.repeat(80);
  const leading = await reply(ctx, `[状态:扶住袖口|心情:平静|心声:舍不得松开]\n${novel}`);
  assert.equal(leading.thoughts, '舍不得松开');
  assert.equal(leading.state.status, '扶住袖口');
  assert.equal(leading.state.mood, '平静');
  assert.doesNotMatch(leading.text, /心声|扶住袖口/);
  assert.match(leading.text, /他伸手扶住轮圈/);

  const trailing = await reply(ctx, `${novel}\n[状态:低头看袖|心情:柔软|心声:我实在在想你得很]`);
  assert.equal(trailing.thoughts, '我实在在想你得很');
  assert.equal(trailing.state.mood, '柔软');
  assert.doesNotMatch(trailing.text, /心声|我实在在想你得很/);
});

test('offline Chinese thought tags still become saved inner thoughts', async () => {
  const ctx = smartReplyContext();
  const tagged = await reply(ctx, '<时间>午后</时间><地点>巷口</地点><心声>想拉住他</心声>\n木轮碾过青砖缝。');
  assert.equal(tagged.thoughts, '想拉住他');
});

test('combined time tag preserves private state before metadata cleanup', async () => {
  const ctx = smartReplyContext();
  const result = await reply(ctx, '[剧情时间:午后|状态:散步|心情:期待|心声:舍不得松开]\n他走到你身边。');
  assert.equal(result.thoughts, '舍不得松开');
  assert.equal(result.state.status, '散步');
  assert.equal(result.state.mood, '期待');
  assert.equal(result.text, '他走到你身边。');
});

test('prompts forbid writing user or other characters into inner thoughts', async () => {
  const ctx = smartReplyContext();
  let payload;
  ctx.callLLM = async opts => {
    payload = opts;
    return { ok: true, text: '[状态:坐着|心情:平静|心声:自己的心声]\n他抬眼看你。' };
  };
  await ctx.window.getSmartChatReply(['你好'], { id: 'c1', name: 'Lin', mood: '平静', offlineMode: true });
  const user = payload.messages.find(m => m.role === 'user').content;
  assert.match(user, /「心声」字段只能写当前角色自己的内心独白/);
  assert.match(user, /严禁写用户、对方、玩家或任何其他人的心声/);
});

test('user thoughts never replace or mix into the character inner voice', async () => {
  const ctx = smartReplyContext();
  const combined = await reply(ctx, '[状态:平静|心声:角色的想法|用户心声:用户的想法]\n他抬头看你。');
  assert.equal(combined.thoughts, '角色的想法');
  assert.doesNotMatch(combined.text, /用户的想法|用户心声|角色.*用户/);
  assert.equal(combined.text, '他抬头看你。');

  const onlyUser = await reply(ctx, '[用户心声:用户的想法]\n他抬头看你。');
  assert.equal(onlyUser.thoughts, '');
  assert.doesNotMatch(onlyUser.text, /用户的想法|用户心声|\[用户/);
  assert.equal(onlyUser.text, '他抬头看你。');

  const multiline = await reply(ctx, '他抬头看你。\n[状态:坐着|心情:平静]\n[心声:角色自己的心声]\n[用户内心:用户的心声]');
  assert.equal(multiline.thoughts, '角色自己的心声');
  assert.doesNotMatch(multiline.text, /用户的心声|用户内心/);

  const inline = await reply(ctx, '他抬头看你。\n[状态:坐着|心情:平静|心声:角色想法；用户心声：用户想法]');
  assert.match(inline.thoughts, /角色想法/);
  assert.doesNotMatch(inline.thoughts, /用户想法|用户心声/);
  assert.doesNotMatch(inline.text, /用户想法|用户心声/);
});

test('card thoughts also discard user-attributed thought tags', async () => {
  const ctx = smartReplyContext();
  const card = await reply(ctx, '<div>卡片</div>\n[心声:卡片里角色自己的想法]\n[用户心声:用户的想法]', {
    id: 'c2', name: 'Lin', mood: '平静', offlineMode: false,
  });
  assert.equal(card.thoughts, '卡片里角色自己的想法');
  assert.doesNotMatch(card.text, /用户的想法|用户心声/);
});
