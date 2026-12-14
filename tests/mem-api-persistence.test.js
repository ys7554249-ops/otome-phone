const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// 从真实源码里抽取 initAll() 之后的 API 配置重读行，验证保存过的记忆配置不会被默认值覆盖
function reloadBlock() {
  const from = html.indexOf('// ★ 数据库加载完毕，重新读取所有全局变量');
  const to = html.indexOf('// ✅ 修复后', from);
  assert.ok(from >= 0 && to > from, 'startup reload section');
  return html.slice(from, to).split('\n')
    .filter(line => /^\s*(embApi|ttsApi|memApi)=store\.get\('/.test(line))
    .join('\n');
}

function bootReload(data) {
  const defaults = {
    memApi: { provider: 'openai', name: '', key: '', baseUrl: '', model: '' },
    embApi: { key: '', baseUrl: 'https://api.openai.com/v1', model: 'text-embedding-3-small' },
    ttsApi: { provider: 'openai', key: '', baseUrl: 'https://api.openai.com/v1', model: 'tts-1', voice: 'nova', speed: 1, temperature: 1, groupId: '', voiceId: '' },
  };
  const ctx = vm.createContext({
    store: { get: (key, fallback) => data[key] !== undefined ? data[key] : fallback },
    memApi: defaults.memApi,
    embApi: defaults.embApi,
    ttsApi: defaults.ttsApi,
  });
  vm.runInContext(reloadBlock(), ctx);
  return ctx;
}

test('saved memory API survives a restart instead of reverting to defaults', () => {
  const saved = { provider: 'claude', name: 'memory', key: 'sk-mem', baseUrl: 'https://mem.invalid/v1', model: 'claude-3-haiku' };
  const ctx = bootReload({ memApi: saved });
  assert.deepEqual({ ...ctx.memApi }, saved);
  // 相邻 API 配置的重读行为保持一致
  assert.equal(ctx.embApi.model, 'text-embedding-3-small');
});

test('missing memory API still falls back to the built-in default after restart', () => {
  const ctx = bootReload({});
  assert.deepEqual({ ...ctx.memApi }, { provider: 'openai', name: '', key: '', baseUrl: '', model: '' });
});

test('startup reload block reads every global API config that has a persisted store entry', () => {
  const block = reloadBlock();
  assert.match(block, /embApi=store\.get\('embApi',embApi\)/);
  assert.match(block, /ttsApi=store\.get\('ttsApi',ttsApi\)/);
  assert.match(block, /memApi=store\.get\('memApi',memApi\)/);
});
