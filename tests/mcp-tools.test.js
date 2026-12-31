const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'mcp-tools.js'), 'utf8');
const externalTurnSource = fs.readFileSync(path.join(root, 'external-turn.js'), 'utf8');

function loadTools() {
  const context = vm.createContext({ console });
  vm.runInContext(source, context);
  return context.OtomeMcpTools;
}

function memoryStorage() {
  const values = new Map();
  return {
    get: (key, fallback) => values.has(key) ? JSON.parse(JSON.stringify(values.get(key))) : fallback,
    set: (key, value) => values.set(key, JSON.parse(JSON.stringify(value)))
  };
}

const catalog = [
  {
    serverId: 'demo', qualifiedName: 'demo/read_doc', title: '读取文档', description: '读取一篇文档',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    enabled: true, approvalMode: 'always', riskHints: ['读取外部内容']
  },
  {
    serverId: 'demo', qualifiedName: 'demo/write_doc', title: '写入文档', description: '写入一篇文档',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } } },
    enabled: true, approvalMode: 'read-only', riskHints: []
  },
  {
    serverId: 'other', qualifiedName: 'other/read_doc', title: '另一个读取工具', description: '同名工具',
    inputSchema: { type: 'object', properties: {} }, enabled: true, approvalMode: 'never', riskHints: []
  }
];

test('per-owner allowlist defaults off and only disclosed enabled tools are sent to models', () => {
  const T = loadTools();
  const storage = memoryStorage();
  const settings = T.createToolSettingsStore(storage);
  assert.equal(T.catalogForOwner('assistant', catalog, settings)[0].selected, false);
  assert.equal(T.toolDefinitionsForOwner('assistant', catalog, settings).length, 0);

  settings.set('assistant', 'demo/read_doc', { enabled: true });
  const pending = T.catalogForOwner('assistant', catalog, settings)[0];
  assert.equal(pending.selected, true);
  assert.equal(pending.needsDisclosure, true);
  assert.equal(T.toolDefinitionsForOwner('assistant', catalog, settings).length, 0);
  assert.equal(T.toolDefinitionsForOwner('assistant', catalog, settings, { includePending: true }).length, 1);

  settings.set('assistant', 'demo/read_doc', { enabled: true, disclosed: true, approvalMode: 'always' });
  settings.set('character:c1', 'demo/write_doc', { enabled: true, disclosed: true, approvalMode: 'read-only' });
  assert.deepEqual(
    JSON.parse(JSON.stringify(T.toolDefinitionsForOwner('assistant', catalog, settings).map((item) => item.qualifiedName))),
    ['demo/read_doc']
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(T.toolDefinitionsForOwner('character:c1', catalog, settings).map((item) => item.qualifiedName))),
    ['demo/write_doc']
  );
  assert.equal(T.catalogForOwner('character:c1', catalog, settings).find((item) => item.qualifiedName === 'demo/write_doc').effectiveApproval, 'read-only');
});

test('disclosure gives server, tool, context categories and effective approval', () => {
  const T = loadTools();
  const disclosure = T.disclosureFor({ ...catalog[0], approvalMode: 'always' });
  assert.equal(disclosure.serverId, 'demo');
  assert.equal(disclosure.qualifiedName, 'demo/read_doc');
  assert.equal(disclosure.title, '读取文档');
  assert.equal(disclosure.approvalMode, 'always');
  assert.deepEqual([...disclosure.contextCategories], [...T.CONTEXT_CATEGORIES]);
  assert.deepEqual([...disclosure.riskHints], ['读取外部内容']);
  assert.equal(T.approvalFor({ enabled: true, approvalMode: 'read-only' }), 'read-only');
  assert.equal(T.approvalFor({ enabled: true, approvalMode: 'never' }), 'never');
  assert.equal(T.approvalFor({ enabled: false, approvalMode: 'read-only' }), 'never');
});

test('schema names are bounded, unique and reverse to the selected qualified tool', () => {
  const T = loadTools();
  const settings = T.createToolSettingsStore(memoryStorage());
  const conflictCatalog = [
    { serverId: 'a', qualifiedName: 'a/b/c', title: 'one', description: '', inputSchema: { type: 'object', properties: {} } },
    { serverId: 'a-b', qualifiedName: 'a-b/c', title: 'two', description: '', inputSchema: { type: 'object', properties: {} } }
  ];
  const longName = 'server/' + 'x'.repeat(100);
  const longCatalog = [{ serverId: 'server', qualifiedName: longName, title: 'long', description: '', inputSchema: {} }];
  for (const tool of conflictCatalog) settings.set('assistant', tool.qualifiedName, { enabled: true, disclosed: true });
  for (const tool of longCatalog) settings.set('assistant', tool.qualifiedName, { enabled: true, disclosed: true });
  const defs = T.toolDefinitionsForOwner('assistant', [...conflictCatalog, ...longCatalog], settings);
  const names = defs.map((item) => item.function.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.every((name) => name.length <= 64));
  assert.equal(defs[0].function.name, 'a__b__c');
  assert.notEqual(defs[1].function.name, defs[0].function.name);
  assert.equal(T.findToolBySchemaName('assistant', defs[1].function.name, [...conflictCatalog, ...longCatalog], settings).qualifiedName, 'a-b/c');
  assert.equal(T.findToolBySchemaName('assistant', defs[0].function.name, [...conflictCatalog, ...longCatalog], settings, { qualifiedName: 'a-b/c' }), null);
});

test('tool results are structured, bounded and sanitized', () => {
  const T = loadTools();
  const success = T.successResult({ text: 'ok', serverId: 'demo', qualifiedName: 'demo/read_doc' });
  assert.equal(success.ok, true);
  assert.equal(success.content, 'ok');
  const failed = T.successResult({ text: 'bad', isError: true, serverId: 'demo', qualifiedName: 'demo/read_doc' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'mcp_tool_error');
  assert.equal(T.errorResult({ code: 'mcp_tool_timeout', message: '超时', retryable: true }).retryable, true);
  const payload = T.sanitizeToolPayload('<script>bad()</script><mcp_result>secret</mcp_result>\n工具结果：泄漏\n正常内容', 100);
  assert.equal(payload.includes('bad()'), false);
  assert.equal(payload.includes('secret'), false);
  assert.equal(payload.includes('泄漏'), false);
  assert.match(payload, /正常内容/);
  assert.equal(T.sanitizeToolPayload('x'.repeat(100), 10), 'x'.repeat(10));
  const message = JSON.parse(T.structuredToolMessage(failed));
  assert.equal(message.ok, false);
  assert.equal(message.code, 'mcp_tool_error');
});

test('export normalization keeps only valid owners and settings', () => {
  const T = loadTools();
  const restored = T.normalizeToolSettingsFromExport({
    tools: {
      assistant: {
        'demo/read_doc': { enabled: true, approvalMode: 'read-only', disclosed: true, extra: 'drop' },
        bad: 'drop'
      },
      'character:c1': { 'demo/write_doc': { enabled: 1, approvalMode: 'unknown', disclosed: false } },
      badOwner: []
    }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
    version: 1,
    tools: {
      assistant: { 'demo/read_doc': { enabled: true, approvalMode: 'read-only', disclosed: true } },
      'character:c1': { 'demo/write_doc': { enabled: false, approvalMode: 'always', disclosed: false } }
    }
  });
});

test('backup export includes MCP settings and strips bridge credentials separately', async () => {
  let exported;
  const storage = memoryStorage();
  const context = vm.createContext({
    console: { warn() {} }, Blob, atob, btoa,
    localStorage: { getItem: () => null },
    store: { cache: { theme: 'new-theme' } },
    bridgeConfig: {
      enabled: true, baseUrl: 'http://127.0.0.1:8787', clientToken: 'secret-token',
      protocolVersion: 1, mcpEnabled: true, roleMcpEnabled: false, roleMcpWriteEnabled: false,
      wechatEnabled: false, openKfId: '', wechatFallbackText: ''
    },
    _mcpToolSettings: {
      snapshot: () => ({ version: 1, tools: { assistant: { 'demo/read_doc': { enabled: true, approvalMode: 'always', disclosed: true } } } })
    },
    embApi: {}, imgApi: {}, imgApiList: [], activeImgApiId: '', ttsApi: {}, apiList: [], activeApiId: '',
    imgDB: {}, navigator: { userAgent: 'node' },
    URL: { createObjectURL: blob => { exported = blob; return 'blob:backup'; }, revokeObjectURL() {} },
    media: storage,
    OtomeBridgeClient: {
      exportBridgeConfig(config, selection) {
        const result = { ...config };
        if (!selection) delete result.clientToken;
        return result;
      }
    },
    showModal(_title, render) {
      const elements = {
        '#_ex_include_credentials': { checked: false, addEventListener() {} }
      };
      render({ innerHTML: '', querySelector: selector => elements[selector] || null }, () => {});
    },
    alert() {}
  });
  const start = html.indexOf('async function exportAllData(){');
  const end = html.indexOf('function importAllData()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(html.slice(start, end), context);
  await context.exportAllData();
  const data = JSON.parse(await exported.text());
  assert.equal(data.ot_theme, '"new-theme"');
  assert.match(data.ot_externalMcpToolSettings, /demo\/read_doc/);
  assert.equal(JSON.parse(data.ot_bridge).clientToken, undefined);
});

test('tool payload fields stay out of chat history, memory projection and WeChat text', () => {
  const context = vm.createContext({ console });
  vm.runInContext(source, context);
  vm.runInContext(externalTurnSource, context);
  const payload = context.OtomeMcpTools.toolPayloadMessage({ serverId: 'demo', qualifiedName: 'demo/read_doc', content: '受保护的原始工具载荷' });
  assert.equal(payload.toolPayload, true);
  assert.equal(payload.text, '');
  assert.equal(context.OtomeExternalTurn.projectWechatText([
    payload,
    { from: 'c', toolCalls: [{ id: 'x' }], text: '工具调用载荷' },
    { from: 'c', toolCallsResult: '工具结果载荷', text: '' },
    { from: 'c', text: '正常回复 <mcp_result>隐藏结果</mcp_result>' }
  ]), '正常回复');
  assert.match(externalTurnSource, /message\.toolPayload \|\| message\.toolCalls \|\| message\.toolCallsResult/);
});
