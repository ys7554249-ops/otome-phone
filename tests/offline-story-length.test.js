const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
  const marker = `function ${name}(`;
  const start = html.indexOf(marker);
  assert.notEqual(start, -1, `${name} exists`);
  const open = html.indexOf('{', start + marker.length);
  let depth = 0;
  for (let i = open; i < html.length; i++) {
    if (html[i] === '{') depth++;
    if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`Could not extract ${name}`);
}

function makeContext(styleBooks = []) {
  const context = {
    styleBooks,
    _fillCharUser: text => text,
    _styleScope: book => book.scope || (book.fromFile ? 'offline' : 'all')
  };
  vm.createContext(context);
  vm.runInContext(`${extractFunction('_stylePromptText')}\n${extractFunction('_offlineStoryLengthPrompt')}`, context);
  return context;
}

test('offline story default requires a complete 2000-3000 character scene', () => {
  const context = makeContext();
  const prompt = context._offlineStoryLengthPrompt({ offlineMode: true, styleBookIds: [] });

  assert.match(prompt, /2000-3000字/);
  assert.match(prompt, /不少于2000字/);
  assert.match(prompt, /完整起承转合的场景/);
  assert.match(prompt, /不统计状态栏、HTML卡片、元数据或标签/);
  assert.match(prompt, /禁止重复、注水或为达字数硬凑/);
  assert.match(html, /完整的场景片段。\$\{_offlineStoryLengthPrompt\(c\)\}/);
});

test('HTML preset uses the same offline story target and excludes card markup from its count', () => {
  const start = html.indexOf("if(_hasHtmlPreset){", html.indexOf('window.getSmartChatReply'));
  const end = html.indexOf('\n      }', start);
  assert.notEqual(start, -1);
  const htmlCardPrompt = html.slice(start, end);

  assert.ok(htmlCardPrompt.includes("'+_offlineStoryLengthPrompt(c)+'"));
  assert.match(htmlCardPrompt, /HTML卡片不计入剧情正文篇幅/);
  assert.doesNotMatch(htmlCardPrompt, /至少200字/);
});

test('explicit enabled style-book word count overrides the generic offline target', () => {
  const context = makeContext([
    { id: 'selected', enabled: true, wordCount: '600-800字', content: '', scope: 'offline' },
    { id: 'disabled', enabled: false, wordCount: '100字', content: '', scope: 'offline' }
  ]);
  const explicit = { offlineMode: true, styleBookIds: ['selected', 'disabled'] };
  const defaulted = { offlineMode: true, styleBookIds: ['disabled'] };

  assert.match(context._offlineStoryLengthPrompt(explicit), /明确字数偏好/);
  assert.doesNotMatch(context._offlineStoryLengthPrompt(explicit), /2000-3000字/);
  assert.ok(context._stylePromptText(context.styleBooks[0], explicit).includes('篇幅（明确偏好，优先于线下通用篇幅要求）：600-800字'));
  assert.match(context._offlineStoryLengthPrompt(defaulted), /2000-3000字/);
});

test('online prompts keep their existing length behavior', () => {
  const context = makeContext([{ id: 'selected', enabled: true, wordCount: '10行' }]);

  assert.equal(context._offlineStoryLengthPrompt({ offlineMode: false, styleBookIds: ['selected'] }), '');
  assert.equal(context._stylePromptText(context.styleBooks[0], { offlineMode: false }), '【写作约束】篇幅：10行');
  const offlineBranch = html.slice(html.indexOf('if(isOffline){', html.indexOf('function sysPrompt(')), html.indexOf('// 酒馆角色的结构'));
  const onlineBranch = html.slice(html.indexOf('// 酒馆角色的结构'), html.indexOf('// 替换 Tavern 角色卡占位符'));
  assert.match(offlineBranch, /_offlineStoryLengthPrompt\(c\)/);
  assert.doesNotMatch(onlineBranch, /_offlineStoryLengthPrompt/);
});

test('length guidance adds no model call or retry and preserves existing token budgets', () => {
  const start = html.indexOf('// 卡片模式给足 token', html.indexOf('window.getSmartChatReply'));
  const end = html.indexOf('\n\n    let text = r.text;', start);
  const dispatch = html.slice(start, end);

  assert.equal((dispatch.match(/callLLM\(/g) || []).length, 3, 'the dispatch retains one normal call and the existing two-call card flow');
  assert.match(dispatch, /maxTokens: 8192, onChunk:reportChunk/);
  assert.match(dispatch, /maxTokens: 4000, signal/);
  assert.match(dispatch, /_cardHit \? 8192 : \(c\.offlineMode \? 16384 : 8192\)/);
  assert.doesNotMatch(dispatch, /retry|重试|再次调用/);
});

test('offline interactive-card story call reuses the same prompt and existing two-call flow', () => {
  const start = html.indexOf('if(_cardHit && c.offlineMode)', html.indexOf('window.getSmartChatReply'));
  const end = html.indexOf('\n    } else {', start);
  const cardFlow = html.slice(start, end);

  assert.match(cardFlow, /system: sys \+ storyForcedTag/);
  assert.ok(cardFlow.includes("cardPrompt + '\\n\\n（角色背景仅作填充参考）\\n' + sys"));
  assert.equal((cardFlow.match(/callLLM\(/g) || []).length, 2);
  assert.match(cardFlow, /maxTokens: 8192/);
  assert.match(cardFlow, /maxTokens: 4000/);
});
