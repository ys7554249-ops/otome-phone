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

const messageAccessCode = between('function _msgKey(cid){', '\nconst _chatRequestsInFlight=new Set()')
  + between('function saveMsgs(cid,arr){', 'function _externalSourceLabel(source){');
const mcpPageCode = between('let _mcpToolCatalog={tools:[]}', 'const _externalTurnPending=new Map()')
  + between('function _mcpOwnerForCharacter(character){', 'function _refreshBridgeStatusView(prefix){');
const roleStageStart = 'const mcpDefs=typeof _mcpToolDefinitionsForOwner';
const roleStageFrom = html.indexOf(roleStageStart);
assert.ok(roleStageFrom >= 0, 'role MCP stage exists');
const roleStageEnd = html.indexOf('if(!r.ok) return { text: r.text ||', roleStageFrom);
assert.ok(roleStageEnd > roleStageFrom, 'role MCP stage boundary exists');
const roleToolStageCode = html.slice(roleStageFrom, roleStageEnd);

const catalog = {
  tools: [
    {
      serverId: 'demo', qualifiedName: 'demo/read_doc', title: '读取文档',
      description: '读取文档', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      enabled: true, approvalMode: 'always', riskHints: ['外部读取']
    },
    {
      serverId: 'demo', qualifiedName: 'demo/other_tool', title: '另一个工具',
      description: '另一个工具', inputSchema: { type: 'object', properties: {} },
      enabled: true, approvalMode: 'read-only', riskHints: []
    }
  ]
};

function memoryStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    cache: {},
    _realKey: key => key.startsWith('slot_') ? key : `slot_default::${key}`,
    get(key, fallback) { const real = this._realKey(key); return values.has(real) ? structuredClone(values.get(real)) : fallback; },
    set(key, value) { values.set(this._realKey(key), structuredClone(value)); },
    values
  };
}

function createMcpHarness(options = {}) {
  const store = memoryStore(options.store || {});
  const dialogs = [];
  const calls = [];
  const messages = new Map();
  const queryNodes = new Map();
  const document = {
    querySelector(selector) { return queryNodes.get(selector) || null; },
    querySelectorAll() { return []; }
  };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    window: {},
    document,
    store,
    charList: [{ id: 'c1', name: 'Lin', offlineMode: false, bindPersonaId: '', currentGreeting: 0 }],
    activeCharId: 'c1',
    activePersonaId: 'p1',
    bridgeConfig: {
      enabled: true, baseUrl: 'http://127.0.0.1:8787', clientToken: 'client-token',
      protocolVersion: 1, mcpEnabled: true, roleMcpEnabled: false, roleMcpWriteEnabled: false,
      wechatEnabled: false, openKfId: '', wechatFallbackText: ''
    },
    escHtml: value => String(value ?? ''),
    uid: (() => { let id = 0; return () => `id-${++id}`; })(),
    now: () => new Date('2026-12-30T10:00:00Z'),
    ftime: () => '10:00',
    getMsgs: cid => messages.get(cid) || [],
    saveMsgs: (cid, list) => messages.set(cid, structuredClone(list)),
    getApi: () => ({ key: 'test' }),
    sysPrompt: () => 'system',
    liveCtx: () => 'live',
    stickerContext: '',
    memoryScopeValid: true,
    captureMemoryScope: () => ({ valid: () => true }),
    memoryEventInHistory: () => false,
    searchMemoryByKeyword: () => [],
    searchMemoryByVector: async () => [],
    boundedMemorySearch: promise => promise,
    boundedMemoryText: value => value,
    _recentCheckup: () => null,
    _offlineHistoryText: value => value,
    _fillCharUser: value => value,
    _personaAvatarB64: async () => null,
    StickerLibrary: { preview: value => value, brief: value => value, roleContext: () => '' },
    personaList: [{ id: 'p1', name: '我' }],
    worldBooks: [],
    styleBooks: [],
    embApi: {},
    parseAssistantChatOutput: ({ reply }) => ({
      messages: [{ from: 'c', text: reply }], firstReplyIndex: 0,
      state: {}, memoryFacts: [], text: reply, thoughts: ''
    }),
    showNiceConfirm(text, onOk, onCancel) {
      dialogs.push(text);
      (options.approve === false ? onCancel : onOk)();
    },
    onCancel: () => {},
    OtomeBridgeClient: { callMcpTool: async (config, name, args) => {
      calls.push({ config, name, args });
      return { serverId: 'demo', qualifiedName: name, isError: false, text: '文档内容' };
    } }
  };
  if (options.bridgeCallTool) ctx.OtomeBridgeClient.callMcpTool = options.bridgeCallTool;
  vm.createContext(ctx);
  vm.runInContext(externalTurnSource, ctx);
  vm.runInContext(bridgeClientSource, ctx);
  vm.runInContext(mcpToolsSource, ctx);
  ctx.OtomeBridgeClient = {
    callMcpTool: async (config, name, args) => {
      calls.push({ config, name, args });
      return { serverId: 'demo', qualifiedName: name, isError: false, text: '文档内容' };
    }
  };
  if (options.bridgeCallTool) ctx.OtomeBridgeClient.callMcpTool = options.bridgeCallTool;
  ctx.__catalog = catalog;
  vm.runInContext(messageAccessCode, ctx);
  const pageCode = mcpPageCode.replace('let _mcpToolCatalog={tools:[]}', 'var _mcpToolCatalog=__catalog');
  const pageScript = new vm.Script(pageCode);
  pageScript.runInContext(ctx);
  ctx._mcpToolSettings = vm.runInContext('_mcpToolSettings', ctx);
  ctx._mcpExecuteToolCall = vm.runInContext('_mcpExecuteToolCall', ctx);
  ctx._mcpToolDefinitionsForOwner = vm.runInContext('_mcpToolDefinitionsForOwner', ctx);
  ctx._mcpToolCatalogForOwner = vm.runInContext('_mcpToolCatalogForOwner', ctx);
  ctx._confirmMcpDisclosure = vm.runInContext('_confirmMcpDisclosure', ctx);
  Object.assign(ctx, options.extra || {});
  if (options.settings) {
    for (const [owner, rows] of Object.entries(options.settings)) {
      for (const [name, patch] of Object.entries(rows)) ctx._mcpToolSettings.set(owner, name, patch);
    }
  }
  return { ctx, store, dialogs, calls, messages };
}

function runRoleToolStage(ctx) {
  const body = `return (async()=>{\nlet r;\n${roleToolStageCode}\nreturn r;\n})()`;
  return vm.runInContext(`(function(){${body}})()`, ctx);
}

test('settings require disclosure and do not send undisclosed schemas to models', async () => {
  const { ctx, dialogs, store } = createMcpHarness();
  const owner = ctx._mcpOwnerForCharacter(ctx.charList[0]);
  const entry = ctx._mcpToolSettings.entry(owner, catalog.tools[0]);
  assert.equal({ ...entry }.enabled, false);
  const pending = { ...entry, enabled: true, selected: true, approvalMode: 'always', disclosed: false };
  assert.equal(await ctx._confirmMcpDisclosure(owner, pending), true);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0], /服务：demo/);
  assert.match(dialogs[0], /工具：demo\/read_doc/);
  assert.match(dialogs[0], /当前对话/);
  assert.match(dialogs[0], /每次确认/);
  const saved = ctx._mcpToolSettings.entry(owner, catalog.tools[0]);
  assert.equal({ ...saved }.enabled, true);
  assert.equal({ ...saved }.disclosed, true);
  ctx._mcpToolSettings.set(owner, 'demo/other_tool', { enabled: true, disclosed: false });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx._mcpToolDefinitionsForOwner(owner).map(item => item.qualifiedName))), ['demo/read_doc']);

  const undisclosedCtx = ctx._mcpToolCatalogForOwner(owner);
  assert.equal(undisclosedCtx.find(item => item.qualifiedName === 'demo/other_tool').needsDisclosure, true);
  const result = await ctx._mcpExecuteToolCall({ owner, schemaName: 'demo/other_tool', args: {} });
  assert.equal(result.code, 'mcp_tool_disclosure_required');
  assert.equal(store.values.has('slot_default::externalMcpToolSettings'), true);
});

test('interactive approval shows server, tool and arguments and rejection prevents the bridge call', async () => {
  const { ctx, dialogs, calls } = createMcpHarness({
    approve: false,
    settings: { assistant: { 'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'always' } } }
  });
  const outcome = await ctx._mcpExecuteToolCall({
    owner: 'assistant', schemaName: 'demo/read_doc', args: { id: 'doc-7' }
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, 'mcp_tool_rejected');
  assert.equal(calls.length, 0);
  assert.match(dialogs[0], /服务：demo/);
  assert.match(dialogs[0], /读取文档/);
  assert.match(dialogs[0], /doc-7/);
});

test('accepted tool calls use the bridge and read-only tools skip confirmation', async () => {
  const { ctx, calls, dialogs } = createMcpHarness({
    settings: {
      assistant: {
        'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'always' },
        'demo/other_tool': { enabled: true, disclosed: true, approvalMode: 'read-only' }
      }
    }
  });
  const approved = await ctx._mcpExecuteToolCall({ owner: 'assistant', schemaName: 'demo/read_doc', args: { id: 'ok-1' } });
  assert.equal(approved.ok, true);
  assert.equal(approved.content, '文档内容');
  assert.equal(calls[0].name, 'demo/read_doc');
  const readOnly = await ctx._mcpExecuteToolCall({ owner: 'assistant', schemaName: 'demo/other_tool', args: {} });
  assert.equal(readOnly.ok, true);
  assert.equal(dialogs.length, 1);
  assert.equal(calls.length, 2);
});

test('bridge failures become structured tool errors instead of throwing', async () => {
  const { ctx } = createMcpHarness({
    settings: { assistant: { 'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'read-only' } } },
    bridgeCallTool: async () => { const error = new Error('timeout'); error.code = 'mcp_tool_timeout'; throw error; }
  });
  const result = await ctx._mcpExecuteToolCall({ owner: 'assistant', schemaName: 'demo/read_doc', args: {} });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'mcp_tool_timeout');
  assert.equal(typeof result.message, 'string');
});

test('disabled external MCP gate blocks catalog refresh and calls while preserving settings', async () => {
  const { ctx, calls, store } = createMcpHarness({
    settings: { assistant: { 'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'read-only' } } },
    extra: { OtomeBridgeClient: {
      listMcpTools: async () => { calls.push({ kind: 'catalog' }); return catalog; },
      callMcpTool: async () => { calls.push({ kind: 'tool' }); return { text: 'unexpected' }; }
    } }
  });
  ctx.bridgeConfig.mcpEnabled = false;
  const catalogBefore = ctx._mcpToolSettings.get('assistant', 'demo/read_doc');
  await ctx._refreshMcpToolCatalogFromView(true);
  const result = await ctx._mcpExecuteToolCall({ owner: 'assistant', schemaName: 'demo/read_doc', args: {} });
  assert.equal(calls.length, 0);
  assert.equal(result.code, 'mcp_disabled');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx._mcpToolSettings.get('assistant', 'demo/read_doc'))), JSON.parse(JSON.stringify(catalogBefore)));
  assert.equal(store.values.has('slot_default::externalMcpToolSettings'), true);
});

test('closing external MCP while approval is open prevents the pending call', async () => {
  let approve;
  const { ctx, calls } = createMcpHarness({
    settings: { assistant: { 'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'always' } } },
    extra: { showNiceConfirm(text, onOk) { approve = onOk; }, OtomeBridgeClient: {
      callMcpTool: async () => { calls.push('called'); return { text: 'unexpected' }; }
    } }
  });
  const pending = ctx._mcpExecuteToolCall({ owner: 'assistant', schemaName: 'demo/read_doc', args: {} });
  ctx.bridgeConfig.mcpEnabled = false;
  approve();
  const result = await pending;
  assert.equal(result.code, 'mcp_disabled');
  assert.deepEqual(calls, []);
});

test('assistant tool router preserves local tools and routes unknown names to MCP', async () => {
  const { ctx, calls } = createMcpHarness({
    settings: { assistant: { 'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'read-only' } } }
  });
  const routerCode = between('async function _asRunToolAsync(name,args){', '  // 从 pos 处扫描一个完整 JSON 对象');
  vm.runInContext('var _asTools={local_tool:function(a){return {text:"local:"+(a&&a.v||"")}}}', ctx);
  vm.runInContext(between('function _asRunTool(name,args){', 'async function _asRunToolAsync(name,args){'), ctx);
  vm.runInContext(routerCode, ctx);
  const local = await ctx._asRunToolAsync('local_tool', { v: 'x' });
  assert.equal(local.ok, true);
  assert.equal(local.msg, 'local:x');
  assert.equal(calls.length, 0);
  const external = await ctx._asRunToolAsync('demo/read_doc', { id: 'doc-1' });
  assert.equal(external.ok, true);
  assert.equal(external.mcp, true);
  assert.equal(calls[0].name, 'demo/read_doc');
});

test('role tool phase runs bounded non-streaming rounds and requests a final text-only response', async () => {
  const requests = [];
  const responses = [
    { ok: true, text: '', toolCalls: [{ id: 'call-1', name: 'demo/read_doc', args: { id: 'doc-1' } }] },
    { ok: true, text: '', toolCalls: [{ id: 'call-2', name: 'demo/read_doc', args: { id: 'doc-2' } }] },
    { ok: true, text: '最终文本' }
  ];
  const harnessCtx = createMcpHarness({
    roleStage: true,
    settings: {
      'character:c1': { 'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'read-only' } }
    },
    extra: {
      c: { id: 'c1', name: 'Lin', offlineMode: false, bindPersonaId: '', currentGreeting: 0 },
      requestOptions: {},
      mcpOwner: 'character:c1',
      hist: [{ role: 'user', content: '查一下文档' }],
      finalSys: 'system',
      maxTokens: 100,
      reportChunk: () => {},
      callLLM: async options => {
        requests.push(JSON.parse(JSON.stringify(options)));
        return responses.shift() || { ok: true, text: '最终文本' };
      }
    }
  });
  const final = await runRoleToolStage(harnessCtx.ctx);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map(item => item.stream === false), [true, true, true, false]);
  assert.equal(requests[0].tools[0].qualifiedName, 'demo/read_doc');
  const toolMessages = requests[3].messages.filter(item => item.role === 'tool');
  assert.equal(toolMessages.length, 2);
  assert.match(toolMessages[0].content, /文档内容/);
  assert.match(requests[3].system, /工具阶段已结束/);
  assert.equal(final.text, '最终文本');
});

test('role tool stage caps call count and returns final text after maximum rounds', async () => {
  const requests = [];
  let calls = 0;
  const harnessCtx = createMcpHarness({
    roleStage: true,
    settings: {
      'character:c1': { 'demo/read_doc': { enabled: true, disclosed: true, approvalMode: 'read-only' } }
    },
    extra: {
      c: { id: 'c1', name: 'Lin', offlineMode: false, bindPersonaId: '', currentGreeting: 0 },
      requestOptions: {}, mcpOwner: 'character:c1', hist: [{ role: 'user', content: '查文档' }],
      finalSys: 'system', maxTokens: 100, reportChunk: () => {},
      callLLM: async options => {
        requests.push(JSON.parse(JSON.stringify(options)));
        calls++;
        if (calls <= harnessCtx.ctx.OtomeMcpTools.MAX_ROUNDS) {
          return { ok: true, text: '', toolCalls: [
            { id: `call-${calls}-a`, name: 'demo/read_doc', args: { id: 'a' } },
            { id: `call-${calls}-b`, name: 'demo/read_doc', args: { id: 'b' } },
            { id: `call-${calls}-c`, name: 'demo/read_doc', args: { id: 'c' } },
            { id: `call-${calls}-d`, name: 'demo/read_doc', args: { id: 'd' } }
          ] };
        }
        return { ok: true, text: '最后回复' };
      }
    }
  });
  const final = await runRoleToolStage(harnessCtx.ctx);
  assert.equal(requests.length, harnessCtx.ctx.OtomeMcpTools.MAX_ROUNDS + 1);
  assert.ok(requests.slice(0, -1).every(item => item.stream === false && item.tools.length === 1));
  assert.equal(requests.at(-1).stream, undefined);
  assert.equal(final.text, '最后回复');
});
