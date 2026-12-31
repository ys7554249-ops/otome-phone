const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const bridgeClientSource = fs.readFileSync(path.join(root, 'bridge-client.js'), 'utf8');
const externalTurnSource = fs.readFileSync(path.join(root, 'external-turn.js'), 'utf8');

function sliceBetween(start, end) {
  const from = html.indexOf(start);
  assert.ok(from >= 0, `${start} exists`);
  const to = html.indexOf(end, from);
  assert.ok(to > from, `${end} exists after ${start}`);
  return html.slice(from, to);
}

const roleMcpCode = sliceBetween('function _roleMcpResponseError(', 'function _restartPageBridgeRuntime(');

function createHarness(options = {}) {
  const roles = options.roles || [
    { id: 'c1', name: 'Lin', relation: '朋友', personality: '直接', currentGreeting: 0, bindPersonaId: 'p1', offlineMode: false },
    { id: 'c2', name: 'Su', relation: '同伴', currentGreeting: 1, bindPersonaId: 'p1', offlineMode: false }
  ];
  const stored = new Map();
  const dialogs = [];
  const calls = [];
  const memory = [];
  let id = 0;
  const messageKey = characterId => `msgs_${characterId}_g${roles.find(role => role.id === characterId)?.currentGreeting}`;
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    charList: roles,
    activeCharId: 'c1',
    activePersonaId: 'p1',
    _curPage: 'settings',
    bridgeConfig: options.config || { enabled: true, roleMcpEnabled: true, roleMcpWriteEnabled: true, wechatEnabled: false, openKfId: '' },
    _bridgeBindings: options.bindings || [],
    personaList: [{ id: 'p1', name: 'Me' }],
    _msgKey: messageKey,
    store: {
      _realKey: key => `slot_test::${key}`,
      get: (key, fallback) => structuredClone(stored.get(key) ?? fallback),
      set: (key, value) => stored.set(key, structuredClone(value))
    },
    getMsgs: characterId => ctx.store.get(ctx.store._realKey(messageKey(characterId)), []),
    saveMsgs: (characterId, messages) => ctx.store.set(ctx.store._realKey(messageKey(characterId)), messages),
    rememberChatTurn: (...args) => memory.push(args),
    getCharMemory: characterId => ({ summary: `summary:${characterId}`, memoryTable: { profile: ['fact'] }, lastUpdate: 12 }),
    getMemoryTableText: memory => JSON.stringify(memory.memoryTable),
    _bridgeRoleList: () => roles.filter(role => !role.isDeleted && !role.isHidden),
    _bridgeBindingScopeForRole: role => ({ characterId: role.id, personaId: role.bindPersonaId || 'p1', greeting: role.currentGreeting || 0 }),
    _bridgeBindingScopeText: scope => `${scope.characterId}/${scope.personaId}/${scope.greeting}`,
    _externalScopeRejection(characterId, roleScope, greeting) {
      const role = roles.find(item => item.id === characterId && !item.isDeleted && !item.isHidden);
      if (!role) return { accepted: false, errorCode: 'role_not_found', message: 'missing role' };
      if (roleScope.personaId && role.bindPersonaId && roleScope.personaId !== role.bindPersonaId) {
        return { accepted: false, errorCode: 'role_scope_mismatch', message: 'persona mismatch' };
      }
      if (greeting !== role.currentGreeting) return { accepted: false, errorCode: 'role_scope_mismatch', message: 'greeting mismatch' };
      return null;
    },
    uid: () => `message-${++id}`,
    render(page) { calls.push({ kind: 'render', page }); },
    showNiceConfirm(text, onOk, onCancel) {
      dialogs.push(text);
      if (options.confirm) options.confirm(ctx, onOk, onCancel);
      else (options.approve === false ? onCancel : onOk)();
    },
    async processExternalChatTurn(input) {
      calls.push({ kind: 'external-turn', input });
      if (options.turnResult) return options.turnResult;
      return { accepted: true, replyMessageIds: ['reply-1'], localMessageIds: [], replies: [{ text: 'reply text', _memoryId: 'reply-1' }] };
    },
    async listBindings() { calls.push({ kind: 'list-bindings' }); return options.bindings || []; },
    async postWechatReply(config, payload) {
      calls.push({ kind: 'post-reply', config, payload });
      return options.postReply ? options.postReply(ctx, payload) : { data: { reply: { outboundId: 'out-1', state: 'queued' } } };
    }
  };
  vm.createContext(ctx);
  vm.runInContext(externalTurnSource, ctx);
  vm.runInContext(bridgeClientSource, ctx);
  ctx.OtomeBridgeClient = {
    ...ctx.OtomeBridgeClient,
    listBindings: ctx.listBindings,
    postWechatReply: ctx.postWechatReply
  };
  vm.runInContext(roleMcpCode, ctx);
  return { ctx, dialogs, calls, memory };
}

function event(operation, args = {}, roleScope = { characterId: 'c1', personaId: 'p1', greeting: 0 }) {
  return {
    type: 'mcp.request',
    eventId: `evt-${operation}`,
    data: {
      payload: {
        operation,
        roleScope,
        arguments: args,
        source: { client: 'test-client', requestId: `request-${operation}` }
      }
    }
  };
}

test('real role MCP handler lists roles without scope and returns selected profile sections', async () => {
  const { ctx } = createHarness();
  const list = await ctx._handleRoleMcpRequest(event('list_roles', {}, {}));
  assert.equal(list.accepted, true);
  assert.deepEqual(JSON.parse(JSON.stringify(list.result.roles.map(role => role.characterId))), ['c1', 'c2']);

  const memory = await ctx._handleRoleMcpRequest(event('get_role', { include: 'memory' }));
  assert.equal(memory.result.memory.summary, 'summary:c1');
  const history = await ctx._handleRoleMcpRequest(event('get_role_history', { limit: 2 }));
  assert.equal(history.result.limit, 2);
  assert.equal(history.result.messages.length, 0);
  const invalid = await ctx._handleRoleMcpRequest(event('get_role_history', { limit: 201 }));
  assert.equal(invalid.errorCode, 'invalid_mcp_arguments');
});

test('role MCP write confirmation displays request and target, then appends a source-tagged user message', async () => {
  const { ctx, dialogs } = createHarness();
  const request = event('append_user_message', { text: 'hello from MCP' });
  const result = await ctx._handleRoleMcpRequest(request);
  assert.equal(result.accepted, true);
  assert.match(dialogs[0], /test-client/);
  assert.match(dialogs[0], /append_user_message/);
  assert.match(dialogs[0], /Lin/);
  assert.match(dialogs[0], /hello from MCP/);
  assert.equal(ctx.getMsgs('c1')[0].from, 'u');
  assert.equal(ctx.getMsgs('c1')[0].channel, 'mcp');
  assert.equal(ctx.getMsgs('c1')[0].sourceClientId, 'request-append_user_message');
  const replay = await ctx._handleRoleMcpRequest(request);
  assert.equal(replay.result.messageId, result.result.messageId);
  assert.equal(ctx.getMsgs('c1').length, 1);
  const nextRequest = { ...request, eventId: 'evt-next-append' };
  await ctx._handleRoleMcpRequest(nextRequest);
  assert.equal(ctx.getMsgs('c1').length, 2);
  assert.equal(dialogs.length, 3);
});

test('disabled write access and cancelled confirmation reject without changing messages', async () => {
  const disabled = createHarness({ config: { enabled: true, roleMcpEnabled: true, roleMcpWriteEnabled: false } });
  const disabledResult = await disabled.ctx._handleRoleMcpRequest(event('append_user_message', { text: 'blocked' }));
  assert.equal(disabledResult.errorCode, 'role_mcp_write_disabled');
  assert.equal(disabled.dialogs.length, 0);

  const cancelled = createHarness({ approve: false });
  const cancelledResult = await cancelled.ctx._handleRoleMcpRequest(event('append_user_message', { text: 'cancelled' }));
  assert.equal(cancelledResult.errorCode, 'mcp_write_rejected');
  assert.equal(cancelled.ctx.getMsgs('c1').length, 0);
});

test('send_role_message uses local chat or an exact active WeChat binding', async () => {
  const local = createHarness();
  const localResult = await local.ctx._handleRoleMcpRequest(event('send_role_message', { text: 'local message' }));
  assert.equal(localResult.result.channel, 'local');
  assert.equal(local.ctx.getMsgs('c1')[0].from, 'c');
  assert.equal(local.memory.length, 1);
  assert.equal(local.calls.length, 0);

  const binding = { bindingId: 'bind-c1', openKfId: 'kf-1', revokedAt: null, roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 } };
  const wechat = createHarness({
    config: { enabled: true, roleMcpEnabled: true, roleMcpWriteEnabled: true, wechatEnabled: true, openKfId: 'kf-1' },
    bindings: [binding]
  });
  const result = await wechat.ctx._handleRoleMcpRequest(event('send_role_message', { text: 'wechat message', channel: 'wechat-kf' }));
  assert.equal(result.result.deliveryState, 'queued');
  assert.equal(wechat.calls.find(call => call.kind === 'post-reply').payload.bindingId, 'bind-c1');
  assert.equal(wechat.calls.find(call => call.kind === 'post-reply').payload.parts[0].text, 'wechat message');

  const unavailable = createHarness({
    config: { enabled: true, roleMcpEnabled: true, roleMcpWriteEnabled: true, wechatEnabled: true },
    bindings: []
  });
  const unavailableResult = await unavailable.ctx._handleRoleMcpRequest(event('send_role_message', { text: 'no binding', channel: 'wechat' }));
  assert.equal(unavailableResult.errorCode, 'channel_unavailable');
  assert.equal(unavailable.ctx.getMsgs('c1').length, 0);

  const ambiguous = createHarness({ config: wechat.ctx.bridgeConfig, bindings: [binding, { ...binding, bindingId: 'other' }] });
  assert.equal((await ambiguous.ctx._handleRoleMcpRequest(event('send_role_message', { text: 'ambiguous', channel: 'wechat' }))).errorCode, 'channel_unavailable');
  assert.equal(ambiguous.ctx.getMsgs('c1').length, 0);
  assert.equal(ambiguous.calls.some(call => call.kind === 'post-reply'), false);
});

test('approval rechecks the active scope, settings and request deadline', async () => {
  const request = event('append_user_message', { text: 'approved' });
  for (const [change, code] of [
    [ctx => { ctx.charList[0].currentGreeting = 1; }, 'role_scope_mismatch'],
    [ctx => { ctx.bridgeConfig = { ...ctx.bridgeConfig, roleMcpWriteEnabled: false }; }, 'role_mcp_config_changed']
  ]) {
    const { ctx } = createHarness({ confirm(ctx, approve) { change(ctx); approve(); } });
    assert.equal((await ctx._handleRoleMcpRequest(request)).errorCode, code);
    assert.equal(ctx.getMsgs('c1').length, 0);
  }
  request.data.payload.expiresAt = Date.now() - 1;
  const { ctx, dialogs } = createHarness();
  assert.equal((await ctx._handleRoleMcpRequest(request)).errorCode, 'request_expired');
  assert.equal(dialogs.length, 0);
});

test('WeChat posting preserves concurrent messages and reuses message and delivery identities', async () => {
  const binding = { bindingId: 'binding-1', roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 } };
  let posts = 0;
  const { ctx, calls, memory } = createHarness({
    config: { enabled: true, roleMcpEnabled: true, roleMcpWriteEnabled: true, wechatEnabled: true },
    bindings: [binding],
    postReply(ctx) {
      if (++posts === 1) {
        ctx.saveMsgs('c1', [...ctx.getMsgs('c1'), { _memoryId: 'manual', text: 'concurrent edit' }]);
        ctx.charList[0].currentGreeting = 1;
      }
      return { data: { reply: { id: 'out-1', state: 'expired' } } };
    }
  });
  const request = event('send_role_message', { text: 'message', channel: 'wechat-kf' });
  const first = await ctx._handleRoleMcpRequest(request);
  assert.equal(first.result.deliveryState, 'expired');
  assert.equal(ctx.getMsgs('c1').length, 0);
  ctx.charList[0].currentGreeting = 0;
  assert.equal(ctx.getMsgs('c1')[0].deliveryState, 'expired');
  assert.equal(ctx.getMsgs('c1')[1]._memoryId, 'manual');
  const replay = await ctx._handleRoleMcpRequest(request);
  assert.equal(replay.result.messageId, first.result.messageId);
  assert.equal(replay.result.idempotencyKey, first.result.idempotencyKey);
  assert.deepEqual(calls.filter(call => call.kind === 'post-reply').map(call => call.payload.idempotencyKey), [first.result.idempotencyKey, first.result.idempotencyKey]);
  assert.equal(ctx.getMsgs('c1').length, 2);
  assert.equal(memory.length, 1);
});

test('generate_role_reply routes new text and continuation through the external turn pipeline', async () => {
  const { ctx, calls } = createHarness();
  const continuation = await ctx._handleRoleMcpRequest(event('generate_role_reply'));
  assert.equal(continuation.accepted, true);
  assert.equal(calls[0].input.advance, true);
  assert.equal(calls[0].input.text, undefined);

  const withText = await ctx._handleRoleMcpRequest(event('generate_role_reply', { text: 'continue from this message' }));
  assert.equal(withText.accepted, true);
  assert.equal(calls[1].input.text, 'continue from this message');
  assert.equal(calls[1].input.advance, undefined);

  const failed = createHarness({ turnResult: { accepted: false, retryable: true, errorCode: 'chat_busy', message: 'busy' } });
  const failure = await failed.ctx._handleRoleMcpRequest(event('generate_role_reply'));
  assert.equal(failure.errorCode, 'chat_busy');
  assert.equal(failure.retryable, true);
});
