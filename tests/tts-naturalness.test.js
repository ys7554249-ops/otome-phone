const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function harness() {
  const requests = [];
  const ctx = { ttsApi: { provider: 'minimax', model: 'speech-2.8-hd', key: 'mock-only', voiceId: 'global' },
    P: () => ({ name: '用户' }), window: {}, Blob, URL: { createObjectURL: () => 'blob:mock' },
    _ttsErrMsg: () => null,
    fetch: async (url, options) => { requests.push(JSON.parse(options.body)); return {
      ok: true, json: async () => ({ data: { audio: 'abcd' } }),
      headers: { get: () => 'audio/mpeg' }, blob: async () => new Blob(['mock']) }; },
  };
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('function chatTtsText('), html.indexOf('// 轻提示，替代阻塞式 alert')) +
    html.slice(html.indexOf('async function genTTS('), html.indexOf('// 生图', html.indexOf('async function genTTS('))), ctx);
  return { ctx, requests };
}
test('CRLF, paragraphs, whitespace, ellipsis and Chinese punctuation survive real synthesis', async () => {
  const { ctx, requests } = harness();
  await ctx.genTTS('  等等……\r\n\r\n  我\t 想说，<#0.3#>晚安！  ');
  assert.equal(requests[0].text, '等等……\n\n我 想说，<#0.3#>晚安！');
});
test('offline extraction preserves only exact 2.8 sounds and omits thoughts, actors and unknown tags', () => {
  const { ctx } = harness();
  const input = { text: '他走近。\n林舟：“你好(laughs)（挥手）(unknown)。”\n林舟心想：“秘密。”\n用户：“别读。”\n林舟：“晚安(sighs)。”' };
  assert.equal(ctx.chatTtsText(input, { name: '林舟' }, true), '你好(laughs)。\n晚安(sighs)。');
  assert.equal(ctx.chatTtsText({text:'林舟：“你好(心想(laughs)秘密)。”'}, {name:'林舟'}, true), '你好。');
  for (const model of ['speech-2.8-turbo', 'speech-2.6-hd', 'custom']) {
    ctx.ttsApi.model = model;
    assert.equal(ctx.normalizeTtsText('你好(laughs)(unknown)'), model === 'speech-2.8-turbo' ? '你好(laughs)' : '你好');
  }
  ctx.ttsApi.provider = 'openai';
  assert.equal(ctx.normalizeTtsText('你好(laughs)<#0.3#>。'), '你好。');
});
test('official pause range, precision, adjacency and endpoints are validated', () => {
  const { ctx } = harness();
  for (const n of ['0', '100', '0.001', '-1', 'abc', '1e1', ' 0.3 '])
    assert.equal(ctx.normalizeTtsText(`前<#${n}#>后`), '前后', n);
  for (const n of ['0.01', '99.99', '1', '0.3']) assert.equal(ctx.normalizeTtsText(`前<#${n}#>后`), `前<#${n}#>后`);
  assert.equal(ctx.normalizeTtsText('<#1#>前<#0.3#> <#2#>后<#1#>'), '前<#0.3#>后');
  assert.equal(ctx.normalizeTtsText('……<#0.3#>后'), '……后');
  assert.equal(ctx.normalizeTtsText('前<#0.3#>(sighs)。'), '前(sighs)。');
});
test('chunking preserves controls, words, paragraphs and exact long-text reconstruction', () => {
  const { ctx } = harness();
  const text = '前'.repeat(298) + '甲<#0.3#>乙(laughs)hello-world……\n\n' + '后。'.repeat(400);
  const chunks = Array.from(ctx.splitTtsText(text));
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => chunk.length <= 300));
  assert.ok(chunks.some(chunk => chunk.includes('甲<#0.3#>乙')));
  assert.ok(chunks.some(chunk => chunk.includes('(laughs)')));
  assert.ok(chunks.some(chunk => chunk.includes('hello-world')));
  const punctuated = '长'.repeat(297) + '前， <#0.3#> (sighs)后。';
  const parts = Array.from(ctx.splitTtsText(punctuated));
  assert.equal(parts.join(''), punctuated);
  assert.ok(parts.some(part => part.includes('前， <#0.3#> (sighs)后')));
  assert.ok(parts.some(part => ctx.normalizeTtsText(part).includes('<#0.3#>')));
});
test('legacy neutral maps to calm; automatic omits emotion; temperature never reaches request', async () => {
  const { ctx, requests } = harness();
  ctx.ttsApi.emotion = 'neutral'; ctx.ttsApi.temperature = 1.8;
  await ctx.genTTS('你好', { voiceId: 'role' });
  assert.equal(requests[0].voice_setting.emotion, 'calm');
  assert.equal(requests[0].voice_setting.voice_id, 'role');
  assert.equal(requests[0].parameters, undefined);
  assert.equal(ctx.ttsApi.emotion, 'neutral');
  ctx.ttsApi.emotion = '';
  await ctx.genTTS('你好');
  assert.equal(requests[1].voice_setting.emotion, undefined);
  ctx.ttsApi.provider = 'openai';
  await ctx.genTTS('第一段\n第二段(laughs)', { voice: 'role-openai' });
  assert.equal(requests[2].voice, 'role-openai');
  assert.equal(requests[2].input, '第一段\n第二段');
});
test('preview ignores inactive temperature and shares neutral/calm cache without mutating settings', async () => {
  const { ctx, requests } = harness();
  ctx.ttsApi.emotion = 'neutral';
  await ctx.genTtsPreview();
  ctx.ttsApi.emotion = 'calm'; ctx.ttsApi.temperature = 2;
  await ctx.genTtsPreview();
  assert.equal(requests.length, 1);
  assert.equal(ctx.ttsApi.temperature, 2);
});
test('overlong direct synthesis refuses intact text without network or silent truncation; display hides controls', async () => {
  const { ctx, requests } = harness();
  assert.equal(await ctx.genTTS('长'.repeat(1501)), null);
  assert.equal(requests.length, 0);
  assert.equal(ctx.ttsDisplayText('你好(laughs)<#0.3#>。\n晚安(sighs)'), '你好。\n晚安');
});
