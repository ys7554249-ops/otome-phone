const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'external-turn.js'), 'utf8');

function load() {
  const context = { TextEncoder, console };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.OtomeExternalTurn;
}

test('message metadata is optional and normalized without dropping legacy fields', () => {
  const api = load();
  const legacy = { from: 'u', text: '旧消息', time: '10:00' };
  assert.equal(api.normalizeMessageMetadata(legacy), legacy);
  assert.equal('channel' in legacy, false);

  const message = { from: 'u', source: 'wechat_kf', externalMessageId: 'm1' };
  api.normalizeMessages([message], {
    externalConversationId: 'conv-1',
    sourceClientId: 'client-a',
    deliveryState: 'queued'
  });
  assert.equal(message.channel, 'wechat-kf');
  assert.equal(message.externalConversationId, 'conv-1');
  assert.equal(message.externalMessageId, 'm1');
  assert.equal(message.sourceClientId, 'client-a');
  assert.equal(message.deliveryState, 'queued');
  assert.equal(api.messageIdentity(message), 'wechat-kf\u0000m1');
  assert.equal(api.normalizeSource('role-mcp'), 'mcp');
  assert.equal(api.normalizeDeliveryState('unknown'), '');
});

test('bounded idempotency index keeps recent records and rejects empty identities', () => {
  const api = load();
  const values = new Map();
  const storage = {
    get: (key, fallback) => values.has(key) ? values.get(key) : fallback,
    set: (key, value) => values.set(key, value)
  };
  const index = api.createIdempotencyIndex(storage, { maxEntries: 2 });
  index.upsert({ source: 'wechat', externalMessageId: 'm1', localMessageIds: ['a', 'a', 'b'], state: 'received', updatedAt: 1 });
  index.upsert({ source: 'mcp', externalMessageId: 'm2', localMessageIds: ['c'], state: 'queued', updatedAt: 2 });
  index.upsert({ source: 'mcp', externalMessageId: 'm3', localMessageIds: ['d'], state: 'sent', updatedAt: 3 });
  assert.equal(index.entries().length, 2);
  assert.equal(index.find('wechat', 'm1'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(index.find('mcp', 'm2').localMessageIds)), ['c']);
  assert.equal(index.upsert({ source: 'wechat', externalMessageId: '' }), null);

  const persistent = api.normalizeIndex({
    entries: [
      { source: 'invalid', externalMessageId: 'x' },
      { source: 'wechat-kf', externalMessageId: 'm1', localMessageIds: Array.from({ length: 30 }, (_, i) => `id-${i}`) }
    ]
  });
  assert.equal(persistent.entries.length, 1);
  assert.equal(persistent.entries[0].localMessageIds.length, 20);
});

test('external turn persists once and returns the stored duplicate result after reconnect', async () => {
  const api = load();
  const values = new Map();
  let calls = 0;
  const storage = {
    get: (key, fallback) => values.has(key) ? structuredClone(values.get(key)) : fallback,
    set: (key, value) => values.set(key, structuredClone(value))
  };
  const turn = api.createExternalTurn({
    index: api.createIdempotencyIndex(storage),
    async processTurn({ source }) {
      calls++;
      return {
        accepted: true,
        source,
        messages: [{ _memoryId: 'in-1' }],
        replies: [{ _memoryId: 'out-1', text: '你好' }],
        outbound: [{ idempotencyKey: 'reply-1', parts: [{ text: '你好' }] }],
        deliveryState: 'queued'
      };
    }
  });
  const first = await turn.run({
    source: 'wechat-kf',
    externalConversationId: 'conv-1',
    externalMessageId: 'm1'
  });
  const second = await turn.run({ source: 'wechat', externalMessageId: 'm1' });
  assert.equal(calls, 1);
  assert.equal(first.accepted, true);
  assert.equal(first.duplicate, false);
  assert.deepEqual(Array.from(first.localMessageIds), ['in-1']);
  assert.deepEqual(Array.from(first.replyMessageIds), ['out-1']);
  assert.equal(second.accepted, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.state, 'queued');
  assert.equal(second.outbound[0].idempotencyKey, 'reply-1');
});

test('concurrent duplicate waits for the first turn and failed turns release the pending lock', async () => {
  const api = load();
  let release;
  let calls = 0;
  const pending = new Map();
  const turn = api.createExternalTurn({
    index: api.createIdempotencyIndex({ get: () => ({ entries: [] }), set() {} }),
    async processTurn() {
      calls++;
      await new Promise((resolve) => { release = resolve; });
      return { accepted: true, localMessageIds: ['m1'], replyMessageIds: ['r1'], outbound: [] };
    }
  });
  const input = { source: 'wechat-kf', externalMessageId: 'm1', pending };
  const first = turn.run(input);
  await Promise.resolve();
  const duplicate = turn.run(input);
  release();
  const [one, two] = await Promise.all([first, duplicate]);
  assert.equal(calls, 1);
  assert.equal(one.accepted, true);
  assert.equal(two.accepted, true);
  assert.equal(two.duplicate, true);
  assert.equal(pending.size, 0);

  const retryPending = new Map();
  let failures = 0;
  const retry = api.createExternalTurn({
    index: api.createIdempotencyIndex({ get: () => ({ entries: [] }), set() {} }),
    async processTurn() {
      failures++;
      if (failures === 1) throw Object.assign(new Error('offline'), { code: 'local_failed', retryable: true });
      return { accepted: true, localMessageIds: ['m2'], outbound: [] };
    }
  });
  const failed = await retry.run({ source: 'mcp', externalMessageId: 'm2', pending: retryPending });
  assert.equal(failed.accepted, false);
  assert.equal(failed.errorCode, 'local_failed');
  assert.equal(retryPending.size, 0);
  const success = await retry.run({ source: 'mcp', externalMessageId: 'm2', pending: retryPending });
  assert.equal(success.accepted, true);
  assert.equal(failures, 2);
});

test('wechat text projection strips internal payloads, merges bubbles and respects the byte limit', () => {
  const api = load();
  const projected = api.projectWechatText([
    {
      text: '<status>心情很好</status><memory_facts>{"fact":"hidden"}</memory_facts>' +
        '<script>alert(1)</script><div>第一句</div>\n第二句\n[心情:开心]\n[心声:不能发出去]\n' +
        '<tool_call>{"name":"search"}</tool_call>\n<details><summary>卡片</summary><div>隐藏</div></details>'
    },
    { text: '第一句', from: 'c' },
    { text: '工具结果', from: 'a', toolPayload: true },
    { text: '卡片内容', isCard: true }
  ]);
  assert.equal(projected, '第一句\n第二句');
  assert.equal(api.projectWechatText([{ text: '' }], '自定义兜底'), '自定义兜底');
  assert.equal(api.projectWechatText([]), api.DEFAULT_WECHAT_FALLBACK);
  const large = api.projectWechatText([{ text: '汉'.repeat(1000) }]);
  assert.ok(api.MAX_OUTBOUND_BYTES >= Buffer.byteLength(large, 'utf8'));
  assert.ok(Buffer.byteLength(large, 'utf8') > api.MAX_OUTBOUND_BYTES - 4);
});
