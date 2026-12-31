const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const externalTurnSource = fs.readFileSync(path.join(root, 'external-turn.js'), 'utf8');
const bridgeClientSource = fs.readFileSync(path.join(root, 'bridge-client.js'), 'utf8');
const mcpToolsSource = fs.readFileSync(path.join(root, 'mcp-tools.js'), 'utf8');
const prepareSource = fs.readFileSync(path.join(root, 'scripts', 'prepare-www.mjs'), 'utf8');
const serviceWorkerSource = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

function between(start, end, includeEnd = false) {
  const from = html.indexOf(start);
  assert.ok(from >= 0, `${start} exists`);
  if (!end) return html.slice(from);
  const to = html.indexOf(end, from);
  assert.ok(to > from, `${end} exists after ${start}`);
  return html.slice(from, to + (includeEnd ? end.length : 0));
}

const memoryCode = between('let globalMemory=', 'function refreshPlaceUnlocks(');
const messageAccessCode = between('function _msgKey(cid){', '\nconst _chatRequestsInFlight=new Set()')
  + between('function saveMsgs(cid,arr){', 'function _externalSourceLabel(source){');
const parserCode = between(
  'function parseAssistantChatOutput(',
  'pages.chat=()=>{'
);
const chatLifecycleCode = between(
  'const _chatRequestsInFlight=new Set()',
  'function saveMsgs(cid,arr){'
);
const externalTurnCode = between(
  'function _externalSourceLabel(source){',
  '// Shared reply commit for manual chat and external turns.'
);
const commitCode = between(
  'function commitChatReply({',
  '// ===== 头像 ====='
);
const externalRuntimeCode = between(
  'let bridgeConfig=globalThis.OtomeBridgeClient.normalizeBridgeConfig(',
  'function stripLegacyCharacterAffection('
);
const turnHelpersCode = between(
  'function _replyUserTurn(messages){',
  '// 每轮都会变的状态'
);

function createStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  const store = {
    cache: Object.fromEntries(values),
    _realKey: key => key.startsWith('slot_') ? key : `slot_default::${key}`,
    get(key, fallback) {
      const real = store._realKey(key);
      return values.has(real) ? structuredClone(values.get(real)) : fallback;
    },
    set(key, value) {
      const real = store._realKey(key);
      store.cache[real] = structuredClone(value);
      values.set(real, store.cache[real]);
    },
    del(key) {
      const real = store._realKey(key);
      delete store.cache[real];
      values.delete(real);
    }
  };
  return { store, values };
}

function createHarness(extra = {}) {
  const c = {
    id: 'c1',
    name: 'Lin',
    mood: '平静',
    status: '看书',
    offlineMode: false,
    currentGreeting: 0,
    bindPersonaId: ''
  };
  const { store, values } = createStore();
  const messages = new Map();
  const notices = [];
  let uidCounter = 0;
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    charList: [c],
    activeCharId: c.id,
    activePersonaId: 'p1',
    bridgeConfig: { wechatFallbackText: '（这条消息暂时没有可显示的文本）' },
    currentQuote: null,
    embApi: { key: '', baseUrl: '', model: '' },
    sending: false,
    store,
    uid: () => `id-${++uidCounter}`,
    now: () => new Date('2026-12-30T10:00:00Z'),
    ftime: value => `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`,
    escHtml: value => String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]),
    document: { getElementById: () => null },
    window: {},
    AbortController,
    URL: { revokeObjectURL() {} },
    setTimeout,
    clearTimeout,
    structuredClone,
    TextEncoder,
    alert: text => notices.push(String(text)),
    getMsgs: cid => messages.get(cid) || [],
    saveMsgs: (cid, list) => messages.set(cid, structuredClone(list)),
    saveGlobalMemory: () => {},
    saveCharList: () => {},
    saveMusicList: () => {},
    walletReceive: () => {},
    parseDelivery(value) {
      const match = String(value || '').match(/^（?-?(\d+(?:\.\d+)?)(?:元|块)?/);
      return match ? Number(match[1]) : 0;
    },
    StickerLibrary: {
      brief: value => String(value ?? ''),
      replyParts: (_stickers, line) => [line]
    },
    stickers: [],
    ttsApi: { key: '', autoVoice: false, autoPlay: false, voice: '', voiceId: '' },
    chatAutoAudioEpoch: 0,
    chatAutoVoiceEnabled: () => false,
    chatTtsText: (_message, _character, _offline) => '',
    splitTtsText: text => [String(text || '')],
    genTTS: async () => '',
    playTtsUrl: () => {},
    showToast: () => {},
    _itunesSearch: async () => [],
    _userMusicApi: () => null,
    _userSearch: async () => null,
    musicList: [],
    autoSummarizeMemory: async () => false,
    rememberChatTurn: () => {},
    recordChatState: () => {},
    render: () => {},
    globalMemory: {},
    getApi: () => null,
    getMemApi: () => null,
    dataDB: { get: async () => undefined, set: async () => {}, update: async () => undefined },
    getEmbedding: async () => null,
    _embeddingSpace: () => 'test',
    _vecKey: charId => `_vec_${charId}`,
    saveMemApi: () => {},
    ...extra
  };

  vm.createContext(ctx);
  vm.runInContext(externalTurnSource, ctx);
  vm.runInContext(bridgeClientSource, ctx);
  vm.runInContext(mcpToolsSource, ctx);
  ctx.globalThis = ctx;
  vm.runInContext(externalRuntimeCode, ctx);
  vm.runInContext(chatLifecycleCode, ctx);
  vm.runInContext(messageAccessCode, ctx);
  vm.runInContext(parserCode, ctx);
  vm.runInContext(externalTurnCode, ctx);
  vm.runInContext(commitCode, ctx);
  vm.runInContext(turnHelpersCode, ctx);
  vm.runInContext(memoryCode, ctx);
  Object.assign(ctx, extra);
  if (!Object.prototype.hasOwnProperty.call(extra, 'getMsgs')) {
    ctx.getMsgs = cid => messages.get(cid) || [];
  }
  if (!Object.prototype.hasOwnProperty.call(extra, 'saveMsgs')) {
    ctx.saveMsgs = (cid, list) => messages.set(cid, structuredClone(list));
  }

  return { ctx, c, messages, notices, store, values };
}

function publicValue(ctx, value) {
  return JSON.parse(JSON.stringify(ctx, value));
}

test('external turn input keeps outer SSE identity and parses WeChat and MCP envelopes', () => {
  const { ctx } = createHarness();
  const wechat = ctx._externalTurnInput({
    event: {
      type: 'wechat.inbound',
      eventId: 'evt_outer',
      data: {
        eventId: 'evt_inner',
        idempotencyKey: 'wechat-kf:kf:user:msg',
        payload: {
          text: '微信消息',
          providerMessageId: 'msg',
          openKfId: 'kf',
          externalUserId: 'user',
          roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 },
          roleTurnExpiresAt: Date.now() + 60000,
          source: { client: 'wechat', requestId: 'binding-request' }
        }
      }
    }
  });
  assert.equal(wechat.eventId, 'evt_outer');
  assert.equal(wechat.idempotencyKey, 'wechat-kf:kf:user:msg');
  assert.equal(wechat.source, 'wechat-kf');
  assert.equal(wechat.characterId, 'c1');
  assert.equal(wechat.text, '微信消息');
  assert.equal(wechat.externalConversationId, 'kf:user');
  assert.equal(wechat.externalMessageId, 'msg');
  assert.equal(wechat.roleGreeting, 0);
  assert.equal(wechat.sourceClientId, 'binding-request');

  const mcp = ctx._externalTurnInput({
    event: {
      type: 'mcp.request',
      eventId: 'evt_mcp',
      data: {
        idempotencyKey: 'role-mcp:append_user_message:req-1',
        payload: {
          operation: 'append_user_message',
          roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 },
          arguments: {
            roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 },
            text: 'MCP 消息'
          },
          source: { client: 'external-client', requestId: 'req-1' }
        }
      }
    }
  });
  assert.equal(mcp.eventId, 'evt_mcp');
  assert.equal(mcp.source, 'mcp');
  assert.equal(mcp.characterId, 'c1');
  assert.equal(mcp.text, 'MCP 消息');
  assert.equal(mcp.sourceClientId, 'req-1');
  assert.equal(publicValue({ args: mcp.roleScope }).args.personaId, 'p1');
});

test('scope validation rejects missing roles, mismatched personas and switched branches', () => {
  const { ctx, c } = createHarness();
  c.bindPersonaId = 'p-persona';
  c.currentGreeting = 2;
  assert.equal(ctx._externalScopeRejection('missing', {}, 0).errorCode, 'role_not_found');
  assert.equal(ctx._externalScopeRejection('c1', { personaId: 'p-other' }, 2).errorCode, 'role_scope_mismatch');
  assert.equal(ctx._externalScopeRejection('c1', { personaId: 'p-persona' }, 1).errorCode, 'role_scope_mismatch');
  assert.equal(ctx._externalScopeRejection('c1', { personaId: 'p-persona' }, 2), null);
});

test('external turn saves source metadata, commits through the shared path and returns channel-safe outbound', async () => {
  const handled = [];
  const { ctx, c, messages } = createHarness({
    window: {
      getSmartChatReply: async (texts, _character, _onPartial, options) => ({
        text: '<status>平静</status>\n第一段\n第二段',
        thoughts: '内部想法',
        state: { mood: '开心' },
        memoryFacts: []
      })
    }
  });
  const originalRemember = ctx.rememberChatTurn;
  ctx.rememberChatTurn = (...args) => {
    handled.push(args);
    return originalRemember(...args);
  };

  const result = await ctx.processExternalChatTurn({
    charId: 'c1',
    text: '在微信里问候',
    source: 'wechat-kf',
    externalConversationId: 'kf:user',
    externalMessageId: 'msg-1',
    deliveryState: 'received'
  });

  assert.equal(result.accepted, true, JSON.stringify(result));
  assert.equal(result.acceptToBridge, true);
  assert.equal(result.outbound.length, 1);
  assert.equal(result.outbound[0].parts[0].text, '第一段\n第二段');
  assert.equal(result.outbound[0].idempotencyKey.includes('msg-1'), true);
  assert.equal(handled.length, 1);
  assert.equal(handled[0][0].id, c.id);
  const saved = messages.get(c.id);
  assert.equal(saved.length, 2);
  assert.equal(saved[0].channel, 'wechat-kf');
  assert.equal(saved[0].externalMessageId, 'msg-1');
  assert.equal(saved[0].replied, true);
  assert.equal(saved[1].channel, 'wechat-kf');
  assert.match(saved[1].text, /第一段/);
  assert.equal(c.mood, '开心');
});

test('duplicate external messages replay without generating or duplicating messages', async () => {
  let calls = 0;
  const { ctx, c, messages } = createHarness({
    window: {
      getSmartChatReply: async () => {
        calls++;
        return { text: '只回复一次', thoughts: '', state: {}, memoryFacts: [] };
      }
    }
  });
  const input = {
    charId: 'c1',
    text: '重复请求',
    source: 'mcp',
    externalMessageId: 'dup-1'
  };
  const first = await ctx.processExternalChatTurn(input);
  const second = await ctx.processExternalChatTurn(input);
  assert.equal(first.accepted, true, JSON.stringify(first));
  assert.equal(second.accepted, true);
  assert.equal(second.duplicate, true);
  assert.equal(calls, 1);
  assert.equal(messages.get(c.id).length, 2);
});

test('WeChat handler serializes outbound posts, reuses saved turns after reconnect and applies delivery receipts', async () => {
  const generated = [];
  const { ctx, c, store } = createHarness({
    window: { async getSmartChatReply(texts) {
      generated.push(texts[0]);
      return { text: `reply to ${texts[0]}`, state: {}, memoryFacts: [] };
    } }
  });
  const scope = { characterId: c.id, personaId: 'p1', greeting: 0 };
  const event = id => ({
    type: 'wechat.inbound', eventId: `evt-${id}`,
    data: { payload: { roleScope: scope, providerMessageId: id, text: id, bindingId: 'bind-1', openKfId: 'kf', externalUserId: 'user' } }
  });
  const key = store._realKey('msgs_c1_g0');
  ctx.getMsgs = () => store.get(key, []);
  ctx.saveMsgs = (_id, list) => store.set(key, list);
  const posts = [];
  let unblock;
  let firstPost;
  const firstPosted = new Promise(resolve => { firstPost = resolve; });
  const fetch = async (_url, options) => {
    const payload = JSON.parse(options.body);
    posts.push(payload);
    if (posts.length === 1) {
      firstPost();
      await new Promise(resolve => { unblock = resolve; });
      throw new Error('connection lost');
    }
    return new Response(JSON.stringify({ ok: true, data: { reply: { outboundId: 'out-1', state: posts.length === 2 ? 'queued' : 'expired' } } }));
  };
  ctx.fetch = fetch;
  ctx.URL = URL;
  const config = { baseUrl: 'https://bridge.example.com', clientToken: 'test-client' };
  const first = ctx._handleWechatInbound(event('msg-1'), config, () => true);
  const second = ctx._handleWechatInbound(event('msg-2'), config, () => true);
  const disconnected = assert.rejects(first, /connection lost/);
  await firstPosted;
  assert.deepEqual(generated, ['msg-1']);
  assert.equal(ctx.getMsgs(c.id).length, 2);
  unblock();
  await disconnected;
  const next = await second;
  assert.equal(next.deliveryState, 'queued');
  assert.deepEqual(generated, ['msg-1', 'msg-2']);
  assert.equal(posts[0].bindingId, 'bind-1');
  assert.equal(posts[0].inboundMessageId, 'msg-1');
  assert.deepEqual(posts[0].parts, [{ text: 'reply to msg-1' }]);

  const restarted = createHarness({
    store, URL, fetch,
    getMsgs: () => store.get(key, []),
    saveMsgs: (_id, list) => store.set(key, list),
    window: { getSmartChatReply() { assert.fail('replay must use the persisted turn'); } }
  });
  const replay = await restarted.ctx._handleWechatInbound(event('msg-1'), config, () => true);
  assert.equal(replay.deliveryState, 'expired');
  assert.deepEqual(posts[2], posts[0]);
  const receipt = { roleScope: scope, state: 'expired', localMessageIds: next.replyMessageIds, inboundMessageId: 'msg-2', bindingId: 'bind-1' };
  restarted.c.currentGreeting = 1;
  restarted.ctx._applyWechatDelivery({ ...receipt, bindingId: 'other' });
  assert.equal(store.get(key)[3].deliveryState, 'queued');
  restarted.ctx._applyWechatDelivery(receipt);
  assert.deepEqual(Array.from(store.get(key), message => message.deliveryState), ['received', 'expired', 'received', 'expired']);
  assert.match(restarted.ctx._messageMetadataHtml(store.get(key)[3]), /已过期/);
});

test('MCP continuation uses pending messages or advances without creating a user message', async () => {
  const calls = [];
  const { ctx, c, messages } = createHarness({
    window: {
      async getSmartChatReply(texts, _character, _partial, options) {
        calls.push({ texts: Array.from(texts), advance: options.advance });
        return { text: '角色回复', state: {}, memoryFacts: [] };
      }
    }
  });
  const input = { charId: c.id, source: 'mcp', advance: true, externalMessageId: 'advance-1' };
  ctx.saveMsgs(c.id, [{ from: 'u', text: '待回复的消息', replied: false, _memoryId: 'pending' }]);
  const pending = await ctx.processExternalChatTurn(input);
  assert.equal(pending.accepted, true, JSON.stringify(pending));
  assert.equal(pending.localMessageIds.length, 0);
  assert.equal(messages.get(c.id)[0].replied, true);
  const continuation = { ...input, externalMessageId: 'advance-2' };
  const advanced = await ctx.processExternalChatTurn(continuation);
  assert.equal(advanced.accepted, true, JSON.stringify(advanced));
  assert.equal(advanced.localMessageIds.length, 0);
  assert.equal((await ctx.processExternalChatTurn(continuation)).duplicate, true);
  assert.deepEqual(calls, [{ texts: ['待回复的消息'], advance: false }, { texts: [], advance: true }]);
  assert.deepEqual(Array.from(messages.get(c.id), message => message.from), ['u', 'c', 'c']);
});

test('AI failure rolls back the persisted external user message and remains retryable', async () => {
  let calls = 0;
  const { ctx, c, messages } = createHarness({
    window: {
      getSmartChatReply: async () => {
        calls++;
        if (calls === 1) return { err: '模型不可用', text: '', thoughts: '' };
        return { text: '重试成功', thoughts: '', state: {}, memoryFacts: [] };
      }
    }
  });
  const input = {
    charId: 'c1',
    text: '失败的回合',
    source: 'wechat-kf',
    externalMessageId: 'retry-1'
  };
  const failed = await ctx.processExternalChatTurn(input);
  assert.equal(failed.accepted, false);
  assert.equal(failed.retryable, true);
  assert.equal(failed.errorCode, 'role_reply_failed');
  assert.equal(messages.get(c.id).length, 0);
  const retried = await ctx.processExternalChatTurn(input);
  assert.equal(retried.accepted, true, JSON.stringify(retried));
  assert.equal(messages.get(c.id).length, 2);
});

test('chat_busy rejects an external turn while manual chat owns the character', async () => {
  const { ctx, c, messages } = createHarness();
  ctx.sending = true;
  const result = await ctx.processExternalChatTurn({
    charId: 'c1',
    text: '稍后再说',
    source: 'wechat-kf',
    externalMessageId: 'busy-1'
  });
  assert.equal(result.accepted, false);
  assert.equal(result.errorCode, 'chat_busy');
  assert.equal(result.retryable, true);
  assert.equal(messages.get(c.id) || 0, 0);
});

test('same-conversation turns serialize and a failed turn does not block the next', async () => {
  let firstResolve;
  let calls = 0;
  const order = [];
  const { ctx } = createHarness({
    window: {
      getSmartChatReply: async () => {
        calls++;
        order.push(`start-${calls}`);
        if (calls === 1) {
          await new Promise(resolve => { firstResolve = resolve; });
          order.push('fail-1');
          throw new Error('first failed');
        }
        order.push(`finish-${calls}`);
        return { text: '第二个成功', thoughts: '', state: {}, memoryFacts: [] };
      }
    }
  });
  const one = ctx.processExternalChatTurn({
    charId: 'c1',
    text: '第一条',
    source: 'wechat-kf',
    externalConversationId: 'conv-1',
    externalMessageId: 'serial-1'
  });
  await Promise.resolve();
  const two = ctx.processExternalChatTurn({
    charId: 'c1',
    text: '第二条',
    source: 'wechat-kf',
    externalConversationId: 'conv-1',
    externalMessageId: 'serial-2'
  });
  await Promise.resolve();
  assert.equal(calls, 1);
  firstResolve();
  const [first, second] = await Promise.all([one, two]);
  assert.equal(first.accepted, false);
  assert.equal(second.accepted, true, JSON.stringify(second));
  assert.deepEqual(order, ['start-1', 'fail-1', 'start-2', 'finish-2']);
});

test('remaining turn deadline is passed to the request lifecycle', async () => {
  let timeoutMs = 0;
  const { ctx } = createHarness({
    window: {
      getSmartChatReply: async () => ({ text: '按时回复', thoughts: '', state: {}, memoryFacts: [] })
    }
  });
  const originalBegin = ctx._beginChatRequest;
  ctx._beginChatRequest = (charId, options) => {
    timeoutMs = options.timeoutMs;
    return originalBegin(charId, options);
  };
  await ctx.processExternalChatTurn({
    charId: 'c1',
    text: '看剩余时间',
    source: 'wechat-kf',
    externalMessageId: 'deadline-1',
    roleTurnExpiresAt: Date.now() + 12000
  });
  assert.ok(timeoutMs > 0 && timeoutMs <= 12000);
});

test('external source memory uses channel sources, pending extraction and deletion semantics', async () => {
  const { ctx, c, messages } = createHarness();
  const user = { from: 'u', text: '微信用户消息测试文本', _memoryId: 'u-1', channel: 'wechat-kf' };
  const reply = { from: 'c', text: '微信角色回复测试文本', _memoryId: 'c-1', channel: 'wechat-kf' };
  messages.set(c.id, [user, reply]);
  ctx.rememberChatTurn(c, [user], [reply], [], { channel: 'wechat-kf' });
  const mem = ctx.getCharMemory(c.id);
  assert.equal(mem.keyEvents.length, 1);
  assert.equal(mem.keyEvents[0].pending, true);
  assert.equal(mem.keyEvents[0].source, 'wechat-kf');
  assert.deepEqual(publicValue({ ids: mem.keyEvents[0].messageIds }).ids, ['u-1', 'c-1']);
  assert.equal(ctx.getMemoryHistory(c.id).records[0].channel, 'wechat-kf');

  ctx.rememberChatTurn(c, [user], [reply], [{ kind: '事实', from: 'user', quote: user.text }], { channel: 'mcp' });
  assert.equal(ctx.getCharMemory(c.id).keyEvents[1].source, 'mcp');
  assert.equal(ctx._externalSourceLabel('wechat-kf'), '微信');
  assert.equal(ctx._externalSourceLabel('mcp'), 'MCP');
  assert.equal(ctx._externalSourceLabel('chat'), '聊天');
  assert.equal(ctx._externalSourceLabel('unknown'), '');

  const html = ctx._messageMetadataHtml({ channel: 'wechat-kf', deliveryState: 'sent' });
  assert.match(html, /来源：微信/);
  assert.match(html, /投递：已发送/);

  ctx.removeChatMessages(c, [user, reply], [user, reply]);
  assert.equal(ctx.getCharMemory(c.id).keyEvents.some(event => event.source === 'wechat-kf'), false);
});

test('pending WeChat events are included by immediate extraction and history recovery labels channels', async () => {
  const prompts = [];
  const { ctx, c, messages } = createHarness({
    callLLM: async options => {
      prompts.push(options.messages[0].content);
      return { ok: true, text: '包含微信线索的摘要' };
    },
    askAIJson: async () => ({ profile: [], relation: [], promise: [], preference: [] }),
    getApi: () => ({ key: 'test', model: 'chat' }),
    getMemApi: () => ({ key: 'test', model: 'memory' }),
    getMemoryPromptText: () => '',
    updateMemoryTableAfterSummary: () => {},
    _memorySummariesInFlight: new Set(),
    _isPromptGroupRestricted: () => false,
    _queueRestrictedMemoryBatch: () => 0,
    _cutMemoryText: text => [text],
    _splitMemoryBatches: items => [{ text: items.map(item => item.text).join(''), items }],
    _commitSummarizedBatch: () => {},
    captureMemoryScope: charId => ({
      key: `_vec_${charId}`,
      memoryKey: charId,
      valid: () => true
    })
  });
  const user = { from: 'u', text: '微信约定周五见面', _memoryId: 'u-wechat', channel: 'wechat-kf', mode: 'online', time: '10:00', replied: true };
  const reply = { from: 'c', text: '好的周五见', _memoryId: 'c-wechat', channel: 'mcp', mode: 'online', time: '10:01' };
  messages.set(c.id, [user, reply]);
  ctx.rememberChatTurn(c, [user], [reply], [], { channel: 'wechat-kf' });

  const summary = await ctx.summarizeMemoryHistory(c.id, 'all');
  assert.equal(summary, true);
  assert.match(prompts[0], /微信 ·/);
  assert.match(prompts[0], /MCP ·/);
  assert.match(prompts[0], /微信约定周五见面/);
});

test('manual and external commits share parsing, state, memory and metadata behavior', async () => {
  let externalResolved;
  const calls = [];
  const { ctx, c, messages } = createHarness({
    window: {
      getSmartChatReply: async () => {
        calls.push('reply');
        return {
          text: '第一句\n第二句',
          thoughts: '只给自己',
          state: { mood: '开心' },
          memoryFacts: [{ kind: '事实', from: 'user', quote: '共享提交测试' }]
        };
      }
    }
  });
  const user = { from: 'u', text: '共享提交测试', replied: false, _memoryId: 'manual-user' };
  messages.set(c.id, [user]);
  const tokens = ctx._snapshotPendingUserMessages(messages.get(c.id));
  const result = ctx.commitChatReply({
    c,
    targetCharId: c.id,
    pendingTokens: tokens,
    pendingLength: 1,
    aiRes: await ctx.window.getSmartChatReply(),
    reply: '第一句\n第二句',
    thoughts: '只给自己',
    metadata: { channel: 'wechat-kf', deliveryState: 'sent' }
  });
  assert.equal(result.ok, true);
  assert.equal(result.replies.length, 2);
  assert.equal(result.replies[0].channel, 'wechat-kf');
  assert.equal(result.replies[0].deliveryState, 'sent');
  assert.equal(messages.get(c.id).length, 3);
  assert.equal(c.mood, '开心');
  assert.equal(ctx.getCharMemory(c.id).keyEvents.length, 1);
});

test('manual chat commit and memory remain available with failed bridge diagnostics', async () => {
  const { ctx, c, messages } = createHarness({
    bridgeConfig: { enabled: true, baseUrl: 'http://127.0.0.1:8787', clientToken: 'token', lastError: 'unreachable' },
    window: { getSmartChatReply: async () => ({ text: '本地回复', thoughts: '', state: {}, memoryFacts: [{ kind: '事实', from: 'user', quote: '本地记忆测试' }] }) }
  });
  const user = { from: 'u', text: '本地记忆测试', replied: false, _memoryId: 'offline-user' };
  messages.set(c.id, [user]);
  const result = ctx.commitChatReply({
    c, targetCharId: c.id, pendingTokens: ctx._snapshotPendingUserMessages([user]), pendingLength: 1,
    aiRes: await ctx.window.getSmartChatReply(), reply: '本地回复', thoughts: '', metadata: {}
  });
  assert.equal(result.ok, true);
  assert.equal(messages.get(c.id).length, 2);
  assert.equal(messages.get(c.id)[1].text, '本地回复');
  assert.equal(ctx.getCharMemory(c.id).keyEvents.length, 1);
});

test('packaging includes the external turn module and service-worker cache version', () => {
  assert.match(html, /<script src="\.\/external-turn\.js\?v=20261230-turn-1"><\/script>/);
  assert.match(prepareSource, /'external-turn\.js'/);
  assert.match(serviceWorkerSource, /otome-phone-static-20261231-bridge-diagnostics/);
});
