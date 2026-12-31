(function (root) {
  'use strict';

  const MAX_ROUNDS = 4;
  const MAX_CALLS_PER_ROUND = 3;
  const MAX_RESULT_CHARS = 12000;
  const APPROVAL_MODES = Object.freeze(['always', 'read-only', 'never']);
  const CONTEXT_CATEGORIES = Object.freeze([
    '当前对话',
    '角色设定',
    '世界书',
    '相关长期记忆',
    '本轮工具参数'
  ]);
  const STORAGE_KEY = 'externalMcpToolSettings';

  function text(value, limit) {
    const result = String(value == null ? '' : value).trim();
    return limit && result.length > limit ? result.slice(0, limit) : result;
  }

  function normalizeApprovalMode(value) {
    return APPROVAL_MODES.includes(value) ? value : 'always';
  }

  function normalizeCatalogEntry(tool) {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return null;
    const qualifiedName = text(tool.qualifiedName, 500);
    const serverId = text(tool.serverId || qualifiedName.split('/')[0], 200);
    if (!qualifiedName || !serverId) return null;
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
      ? tool.inputSchema
      : { type: 'object', properties: {} };
    return {
      serverId,
      qualifiedName,
      title: text(tool.title || qualifiedName, 300),
      description: text(tool.description, 4000),
      inputSchema: schema,
      enabled: tool.enabled !== false,
      approvalMode: normalizeApprovalMode(tool.approvalMode),
      riskHints: Array.isArray(tool.riskHints)
        ? tool.riskHints.map((value) => text(value, 200)).filter(Boolean).slice(0, 20)
        : []
    };
  }

  function normalizeCatalog(value) {
    const raw = Array.isArray(value)
      ? value
      : (value && Array.isArray(value.tools) ? value.tools : []);
    const byName = new Map();
    for (const tool of raw) {
      const entry = normalizeCatalogEntry(tool);
      if (entry && !byName.has(entry.qualifiedName)) byName.set(entry.qualifiedName, entry);
    }
    return [...byName.values()];
  }

  function normalizeSettingsStore(value) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const tools = input.tools && typeof input.tools === 'object' && !Array.isArray(input.tools)
      ? input.tools
      : {};
    const normalized = {};
    for (const [owner, entries] of Object.entries(tools)) {
      if (!owner || !entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
      normalized[owner] = {};
      for (const [name, setting] of Object.entries(entries)) {
        if (!name || !setting || typeof setting !== 'object' || Array.isArray(setting)) continue;
        normalized[owner][name] = {
          enabled: setting.enabled === true,
          approvalMode: normalizeApprovalMode(setting.approvalMode),
          disclosed: setting.disclosed === true
        };
      }
    }
    return { version: 1, tools: normalized };
  }

  function createToolSettingsStore(storage, options) {
    const settings = options && typeof options === 'object' ? options : {};
    const key = settings.key || STORAGE_KEY;
    const reader = storage && typeof storage.get === 'function' ? storage : { get() { return null; }, set() {} };
    let state = normalizeSettingsStore(reader.get(key, { version: 1, tools: {} }));
    const persist = () => {
      if (typeof reader.set === 'function') reader.set(key, {
        version: 1,
        tools: JSON.parse(JSON.stringify(state.tools))
      });
    };
    const ownerEntries = (owner) => {
      const ownerKey = text(owner, 300);
      if (!ownerKey) return {};
      if (!state.tools[ownerKey]) state.tools[ownerKey] = {};
      return state.tools[ownerKey];
    };
    return {
      key,
      snapshot() {
        return { version: 1, tools: JSON.parse(JSON.stringify(state.tools)) };
      },
      get(owner, qualifiedName) {
        const name = text(qualifiedName, 500);
        const saved = ownerEntries(owner)[name];
        return saved ? { ...saved } : null;
      },
      entry(owner, tool) {
        const name = text(tool && tool.qualifiedName, 500);
        const saved = name ? ownerEntries(owner)[name] : null;
        return {
          owner: text(owner, 300),
          qualifiedName: name,
          enabled: saved ? saved.enabled === true : false,
          approvalMode: saved ? normalizeApprovalMode(saved.approvalMode) : normalizeApprovalMode(tool?.approvalMode),
          disclosed: saved ? saved.disclosed === true : false
        };
      },
      set(owner, qualifiedName, patch) {
        const name = text(qualifiedName, 500);
        const ownerKey = text(owner, 300);
        if (!ownerKey || !name) return null;
        const entries = ownerEntries(ownerKey);
        const previous = entries[name] || { enabled: false, approvalMode: 'always', disclosed: false };
        const next = {
          enabled: patch && patch.enabled !== undefined ? patch.enabled === true : previous.enabled,
          approvalMode: patch && patch.approvalMode !== undefined
            ? normalizeApprovalMode(patch.approvalMode)
            : previous.approvalMode,
          disclosed: patch && patch.disclosed !== undefined ? patch.disclosed === true : previous.disclosed
        };
        entries[name] = next;
        persist();
        return { ...next };
      },
      clear(owner, qualifiedName) {
        const ownerKey = text(owner, 300);
        const name = text(qualifiedName, 500);
        if (!ownerKey || !state.tools[ownerKey] || !state.tools[ownerKey][name]) return false;
        delete state.tools[ownerKey][name];
        if (!Object.keys(state.tools[ownerKey]).length) delete state.tools[ownerKey];
        persist();
        return true;
      }
    };
  }

  function approvalFor(entry) {
    if (!entry || entry.enabled !== true) return 'never';
    if (entry.approvalMode === 'never') return 'never';
    if (entry.approvalMode === 'read-only') return 'read-only';
    return 'always';
  }

  function catalogForOwner(owner, catalog, settings) {
    const ownerKey = text(owner, 300);
    const records = normalizeCatalog(catalog);
    const store = settings && typeof settings.entry === 'function'
      ? settings
      : createToolSettingsStore(null);
    return records.map((tool) => {
      const saved = store.entry(ownerKey, tool);
      const enabled = saved.enabled === true;
      return {
        ...tool,
        owner: ownerKey,
        selected: enabled,
        effectiveApproval: enabled ? approvalFor(saved) : 'never',
        needsDisclosure: enabled && !saved.disclosed
      };
    });
  }

  function selectedTools(owner, catalog, settings) {
    return catalogForOwner(owner, catalog, settings).filter((tool) => tool.selected === true);
  }

  function disclosureFor(tool) {
    const item = normalizeCatalogEntry(tool) || {};
    const selected = tool && typeof tool === 'object' ? tool : {};
    return {
      serverId: item.serverId || text(selected.serverId, 200),
      serverName: text(selected.serverName || item.serverId || selected.serverId, 200),
      qualifiedName: item.qualifiedName || text(selected.qualifiedName, 500),
      title: text(selected.title || item.title || item.qualifiedName, 300),
      approvalMode: approvalFor({
        enabled: true,
        approvalMode: selected.approvalMode || item.approvalMode
      }),
      contextCategories: CONTEXT_CATEGORIES.slice(),
      riskHints: item.riskHints || []
    };
  }

  function schemaName(qualifiedName) {
    const safe = String(qualifiedName || '').replace(/[^A-Za-z0-9_-]/g, '__').replace(/^_+/, '');
    const name = safe || 'mcp_tool';
    return name.slice(0, 64);
  }

  function toToolDefinitions(owner, catalog, settings, options) {
    const settingsOptions = options && typeof options === 'object' ? options : {};
    const includePending = settingsOptions.includePending === true;
    return catalogForOwner(owner, catalog, settings)
      .filter((tool) => tool.selected && (includePending || tool.needsDisclosure !== true))
      .map((tool) => {
        const parameters = tool.inputSchema && typeof tool.inputSchema === 'object'
          ? JSON.parse(JSON.stringify(tool.inputSchema))
          : { type: 'object', properties: {} };
        if (!parameters.type) parameters.type = 'object';
        if (!parameters.properties) parameters.properties = {};
        return {
          type: 'function',
          function: {
            name: schemaName(tool.qualifiedName),
            description: tool.description || tool.title || tool.qualifiedName,
            parameters,
            ...(settingsOptions.strict === true ? { strict: true } : {})
          }
        };
      });
  }

  function resolveToolDefinition(definitions, name) {
    const target = text(name, 200);
    if (!target) return null;
    const list = Array.isArray(definitions) ? definitions : [];
    const definition = list.find((item) => item && item.function && item.function.name === target);
    if (!definition) return null;
    return {
      schemaName: definition.function.name,
      qualifiedName: definition.qualifiedName || definition._qualifiedName || '',
      serverId: definition.serverId || definition._serverId || '',
      title: definition.title || definition.function.name,
      approvalMode: definition.approvalMode || 'always'
    };
  }

  function attachToolIdentity(definition, tool) {
    const next = definition && typeof definition === 'object' ? { ...definition } : {};
    if (next.function && tool) {
      next.function = { ...next.function, name: schemaName(tool.qualifiedName) };
      if (tool.qualifiedName !== next.function.name) {
        next.function.name = schemaName(tool.qualifiedName) + '__' + simpleHash(tool.qualifiedName).slice(0, 4);
      }
    }
    next.qualifiedName = tool && tool.qualifiedName || '';
    next.serverId = tool && tool.serverId || '';
    next.title = tool && (tool.title || tool.qualifiedName) || '';
    next.approvalMode = tool && tool.approvalMode ? tool.approvalMode : 'always';
    next._qualifiedName = next.qualifiedName;
    next._serverId = next.serverId;
    return next;
  }

  function simpleHash(value) {
    let hash = 2166136261;
    const source = String(value || '');
    for (let index = 0; index < source.length; index++) {
      hash ^= source.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function toolDefinitionsForOwner(owner, catalog, settings, options) {
    const settingsOptions = options && typeof options === 'object' ? options : {};
    const includePending = settingsOptions.includePending === true;
    const definitions = [];
    const usedNames = new Set();
    for (const tool of catalogForOwner(owner, catalog, settings)) {
      if (!tool.selected || (!includePending && tool.needsDisclosure)) continue;
      const base = schemaName(tool.qualifiedName);
      const candidate = base.length >= 64
        ? (base.slice(0, 59) + '_' + simpleHash(tool.qualifiedName).slice(0, 4)).slice(0, 64)
        : base;
      let name = candidate;
      if (usedNames.has(name)) {
        const suffix = '_' + simpleHash(tool.qualifiedName + ':' + definitions.length).slice(0, 4);
        name = candidate.slice(0, 64 - suffix.length) + suffix;
        while (usedNames.has(name)) {
          const fallback = '_' + simpleHash(tool.qualifiedName + ':' + definitions.length + ':' + usedNames.size).slice(0, 8);
          name = candidate.slice(0, 64 - fallback.length) + fallback;
        }
      }
      const parameters = tool.inputSchema && typeof tool.inputSchema === 'object'
        ? JSON.parse(JSON.stringify(tool.inputSchema))
        : { type: 'object', properties: {} };
      if (!parameters.type) parameters.type = 'object';
      if (!parameters.properties) parameters.properties = {};
      const definition = {
        type: 'function',
        function: {
          name,
          description: tool.description || tool.title || tool.qualifiedName,
          parameters
        },
        qualifiedName: tool.qualifiedName,
        serverId: tool.serverId,
        title: tool.title,
        approvalMode: tool.approvalMode,
        effectiveApproval: tool.effectiveApproval
      };
      definitions.push(definition);
      usedNames.add(name);
    }
    return definitions;
  }

  function findToolBySchemaName(owner, schema, catalog, settings, options) {
    const target = text(schema, 200);
    if (!target) return null;
    const wantedQualified = text(options && options.qualifiedName, 500);
    if (wantedQualified) {
      const byQualified = findTool(owner, wantedQualified, catalog, settings);
      if (!byQualified) return null;
      const definitions = toolDefinitionsForOwner(owner, catalog, settings, { includePending: true });
      const match = definitions.find((definition) => definition.function.name === target);
      return match && byQualified.qualifiedName === match.qualifiedName ? byQualified : null;
    }
    const definition = toolDefinitionsForOwner(owner, catalog, settings, { includePending: true })
      .find((item) => item.function.name === target);
    return definition ? findTool(owner, definition.qualifiedName, catalog, settings) : null;
  }

  function findTool(owner, qualifiedName, catalog, settings) {
    const name = text(qualifiedName, 500);
    if (!name) return null;
    return catalogForOwner(owner, catalog, settings).find((tool) => tool.qualifiedName === name) || null;
  }

  function approvalRequired(tool) {
    return tool && tool.selected && tool.effectiveApproval === 'always';
  }

  function approvalReadOnly(tool) {
    return tool && tool.selected && tool.effectiveApproval === 'read-only';
  }

  function errorResult(error, fallbackCode) {
    const code = text(error && error.code, 100) || fallbackCode || 'mcp_tool_failed';
    const message = text(error && error.message, 1000) || 'MCP 工具调用失败';
    return {
      ok: false,
      code,
      message,
      retryable: error && error.retryable === true
    };
  }

  function successResult(result) {
    const raw = result && typeof result === 'object' ? result : {};
    const value = raw.text !== undefined ? raw.text : raw.result !== undefined ? raw.result : raw;
    let rendered;
    if (typeof value === 'string') rendered = value;
    else {
      try { rendered = JSON.stringify(value); } catch (error) { rendered = String(value); }
    }
    rendered = String(rendered || '').slice(0, MAX_RESULT_CHARS);
    return {
      ok: raw.isError !== true,
      code: raw.isError === true ? 'mcp_tool_error' : '',
      message: raw.isError === true ? 'MCP 工具返回错误' : '',
      content: rendered,
      serverId: text(raw.serverId, 200),
      qualifiedName: text(raw.qualifiedName, 500)
    };
  }

  function structuredToolMessage(outcome) {
    const result = outcome && typeof outcome === 'object' ? outcome : {};
    return JSON.stringify({
      ok: result.ok === true,
      code: result.code || '',
      message: result.message || '',
      content: result.content || '',
      serverId: result.serverId || '',
      qualifiedName: result.qualifiedName || '',
      retryable: result.retryable === true
    });
  }

  function sanitizeToolPayload(value, limit) {
    let output = String(value == null ? '' : value);
    output = output
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<(?:tool_call|tool_calls|tool_result|tool_response|mcp_call|mcp_result|function_call|function_results?)\b[^>]*>[\s\S]*?(?:<\/[^>]+>|$)/gi, '')
      .replace(/^\s*(?:\[?工具结果\]?|工具调用|MCP工具|MCP 工具)\s*[:：][^\n]*$/gim, '');
    return limit && output.length > limit ? output.slice(0, limit) : output;
  }

  function toolPayloadMessage(payload) {
    return {
      from: 'a',
      text: '',
      toolPayload: true,
      toolName: text(payload && payload.qualifiedName, 500),
      toolServer: text(payload && payload.serverId, 200),
      toolResult: text(payload && payload.content, MAX_RESULT_CHARS),
      createdAt: Date.now()
    };
  }

  function normalizeToolSettingsFromExport(value) {
    return normalizeSettingsStore(value);
  }

  root.OtomeMcpTools = Object.freeze({
    MAX_ROUNDS,
    MAX_CALLS_PER_ROUND,
    MAX_RESULT_CHARS,
    STORAGE_KEY,
    APPROVAL_MODES,
    CONTEXT_CATEGORIES,
    normalizeApprovalMode,
    normalizeCatalogEntry,
    normalizeCatalog,
    normalizeSettingsStore,
    createToolSettingsStore,
    catalogForOwner,
    selectedTools,
    disclosureFor,
    schemaName,
    toolDefinitionsForOwner,
    toToolDefinitions,
    resolveToolDefinition,
    attachToolIdentity,
    findTool,
    findToolBySchemaName,
    approvalFor,
    approvalRequired,
    approvalReadOnly,
    errorResult,
    successResult,
    structuredToolMessage,
    sanitizeToolPayload,
    toolPayloadMessage,
    normalizeToolSettingsFromExport
  });
})(globalThis);
