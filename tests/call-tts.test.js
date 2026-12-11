const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');

test('calls use character voice and omit narrative without changing global settings', async () => {
  const calls = [];
  const ctx = { ttsApi: { voice: 'global' }, P: () => ({ name: 'User' }),
    genTTS: async (text, opts) => { calls.push({ text, ...opts }); return 'audio'; } };
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('function chatTtsText('), html.indexOf('// 轻提示，替代阻塞式 alert')), ctx);
  vm.runInContext(html.slice(html.indexOf('async function genCallTTS('), html.indexOf('async function genTTS(')), ctx);
  const c = { name: 'Alex', voiceId: 'alex-voice' };
  await ctx.genCallTTS('“Hello”', c);
  await ctx.genCallTTS('He smiles.\n“Hello.”\nUser：“Skip.”', c);
  for (const text of ['He smiles.', '我走到窗边，看着外面的雨。', '我心想：“不能说。”', 'User：“Skip.”']) {
    assert.equal(await ctx.genCallTTS(text, c), null);
  }
  assert.deepEqual(calls, [
    { text: 'Hello', voice: 'alex-voice', voiceId: 'alex-voice' },
    { text: 'Hello.', voice: 'alex-voice', voiceId: 'alex-voice' },
  ]);
  assert.equal(ctx.ttsApi.voice, 'global');
  await ctx.genCallTTS('“Default”', { name: 'Alex' });
  assert.deepEqual(calls[2], { text: 'Default' });
});

test('incoming and outgoing call paths use strict speech extraction', () => {
  for (const text of ['text,c', '_clR,c', '_vcR2,c', '_vidR1,c', 'reply,c', '_vidR2,c']) {
    assert.ok(html.includes('genCallTTS(' + text + ')'), text);
  }
});

test('third-person call prompts preserve first-person dialogue in all eight paths', () => {
  const prompts = html.split('\n').filter(line => line.includes('?`[') && line.includes('用第三人称小说体描写') && /通话|电话/.test(line));
  assert.equal(prompts.length, 8);
  for (const prompt of prompts) {
    assert.ok(prompt.includes('旁白使用第三人称'));
    assert.ok(prompt.includes('自称"我"，称对方"你"'));
    assert.ok(!prompt.includes('不要出现"我""你"'));
  }
});
