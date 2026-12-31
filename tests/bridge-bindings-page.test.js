const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const bridgeClientSource = fs.readFileSync(path.join(root, 'bridge-client.js'), 'utf8');
const externalTurnSource = fs.readFileSync(path.join(root, 'external-turn.js'), 'utf8');
const mcpToolsSource = fs.readFileSync(path.join(root, 'mcp-tools.js'), 'utf8');

function between(start, end) {
  const from = html.indexOf(start);
  assert.ok(from >= 0, `${start} exists`);
  const to = html.indexOf(end, from);
  assert.ok(to > from, `${end} exists after ${start}`);
  return html.slice(from, to);
}

const bindingStateCode = between(
  'let bridgeConfig=globalThis.OtomeBridgeClient.normalizeBridgeConfig(',
  'let _mcpToolCatalog={tools:[]}'
);
const bindingPageCode = between(
  'const _BRIDGE_DELIVERY_LABELS=',
  'function _refreshBridgeStatusView(prefix){'
);
const bindingHostCode = between(
  '<div id="_bridge_bindings_section"',
  '<div class="mcp-tool-list-host"'
);

function createHarness(options = {}) {
  const dialogs = [];
  const notices = [];
  const nodes = new Map();
  const requests = [];
  const fakeBridge = {
    normalizeBridgeConfig(value) { return { ...value }; },
    async listBindings() {
      if (options.listError) throw options.listError;
      return options.bindings || [];
    },
    async createBinding(config, roleScope) {
      requests.push({ config, roleScope });
      return options.created || {
        code: '123456',
        expiresAt: Date.now() + 300000,
        roleScope
      };
    },
    async revokeBinding(config, bindingId) {
      requests.push({ config, bindingId });
      return { bindingId, revokedAt: Date.now() };
    },
    describeBridgeError(error) {
      return String(error && error.message || '请求失败');
    }
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    document: {
      querySelector(selector) { return nodes.get(selector) || null; },
      querySelectorAll() { return []; }
    },
    charList: options.charList || [
      { id: 'c1', name: '林', bindPersonaId: 'p1', currentGreeting: 0 },
      { id: 'c2', name: '苏', bindPersonaId: 'p1', currentGreeting: 2 }
    ],
    personaList: [{ id: 'p1', name: '我' }],
    activeCharId: 'c1',
    activePersonaId: 'p1',
    escHtml: value => String(value ?? ''),
    showToast: text => notices.push(text),
    showNiceConfirm(text, onOk, onCancel) {
      dialogs.push(text);
      (options.approve === false ? onCancel : onOk)();
    },
    OtomeBridgeClient: fakeBridge
  };
  for (const id of ['#_bridge_binding_code', '#_bridge_bindings', '#_bridge_binding_role', '#_bridge_binding_create']) {
    nodes.set(id, { innerHTML: '', value: '', disabled: false });
  }
  vm.createContext(ctx);
  vm.runInContext(externalTurnSource, ctx);
  vm.runInContext(bridgeClientSource, ctx);
  vm.runInContext(mcpToolsSource, ctx);
  ctx.OtomeBridgeClient = fakeBridge;
  ctx.__bridgeConfig = options.bridge || {
    enabled: true,
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token',
    protocolVersion: 1
  };
  ctx.__storeGet = () => ({});
  ctx.store = { get: ctx.__storeGet, set() {} };
  vm.runInContext(bindingStateCode.replace('let bridgeConfig=', 'var bridgeConfig='), ctx);
  vm.runInContext('bridgeConfig=__bridgeConfig', ctx);
  vm.runInContext(bindingPageCode, ctx);
  ctx._refreshBridgeBindingsFromView = vm.runInContext('_refreshBridgeBindingsFromView', ctx);
  ctx._createBridgeBindingFromView = vm.runInContext('_createBridgeBindingFromView', ctx);
  ctx._revokeBridgeBindingFromView = vm.runInContext('_revokeBridgeBindingFromView', ctx);
  ctx._renderBridgeBindingSection = vm.runInContext('_renderBridgeBindingSection', ctx);
  return { ctx, nodes, dialogs, notices, requests, htmlSource: bindingHostCode };
}

test('binding management renders generated code, role scope and latest delivery status', async () => {
  const { ctx, nodes, notices, requests, htmlSource } = createHarness({
    bindings: [{
      bindingId: 'bind_1',
      openKfId: 'kf_100',
      externalUserId: 'wx_user_123456789',
      createdAt: Date.parse('2026-12-30T10:00:00Z'),
      revokedAt: null,
      roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 },
      latestDelivery: { state: 'sent', errorCode: null, updatedAt: Date.parse('2026-12-30T10:01:00Z') }
    }]
  });
  assert.match(htmlSource, /id="_bridge_binding_role"/);
  assert.match(htmlSource, /id="_bridge_binding_create"/);
  assert.match(htmlSource, /id="_bridge_binding_code"/);
  assert.match(htmlSource, /id="_bridge_bindings"/);
  await ctx._refreshBridgeBindingsFromView();
  const listHtml = nodes.get('#_bridge_bindings').innerHTML;
  assert.match(listHtml, /角色：林 · 马甲：我 · 默认开场白/);
  assert.match(listHtml, /客服账号：kf_100/);
  assert.match(listHtml, /外部用户：微信用户 …456789/);
  assert.match(listHtml, /最新投递：已发送/);
  await ctx._createBridgeBindingFromView();
  assert.equal(requests[0].roleScope.characterId, 'c1');
  assert.equal(requests[0].roleScope.greeting, 0);
  assert.match(nodes.get('#_bridge_binding_code').innerHTML, /123456/);
  assert.match(notices.at(-1), /绑定码已生成/);
});

test('revoking a binding requires confirmation and preserves cancelled state', async () => {
  const binding = {
    bindingId: 'bind_1',
    openKfId: 'kf_100',
    externalUserId: 'wx_user_1',
    revokedAt: null,
    roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 }
  };
  const cancelled = createHarness({ bindings: [binding], approve: false });
  await cancelled.ctx._refreshBridgeBindingsFromView();
  assert.equal(await cancelled.ctx._revokeBridgeBindingFromView('bind_1'), null);
  assert.match(cancelled.dialogs[0], /撤销微信绑定/);
  assert.match(cancelled.dialogs[0], /已同步的聊天记录会保留/);
  assert.equal(cancelled.requests.length, 0);

  const approved = createHarness({ bindings: [binding] });
  await approved.ctx._refreshBridgeBindingsFromView();
  await approved.ctx._revokeBridgeBindingFromView('bind_1');
  assert.equal(approved.requests.length, 1);
  assert.equal(approved.requests[0].bindingId, 'bind_1');
  assert.match(approved.notices.at(-1), /已撤销/);
});

test('binding list failures are visible without disabling the connection form', async () => {
  const { ctx, nodes } = createHarness({ listError: new Error('bridge unavailable') });
  await ctx._refreshBridgeBindingsFromView();
  assert.match(nodes.get('#_bridge_bindings').innerHTML, /绑定操作失败：bridge unavailable/);
});
