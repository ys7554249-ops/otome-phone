(function (root) {
  'use strict';

  const DEFAULT_BRIDGE = Object.freeze({
    enabled: false,
    baseUrl: '',
    clientToken: '',
    protocolVersion: 1,
    mcpEnabled: false,
    roleMcpEnabled: false,
    roleMcpWriteEnabled: false,
    wechatEnabled: false,
    openKfId: '',
    wechatFallbackText: ''
  });
  const EVENT_TYPES = Object.freeze([
    'wechat.inbound',
    'wechat.static_reply',
    'wechat.delivery',
    'mcp.request',
    'binding.changed'
  ]);
  const ROLE_MCP_READ_OPERATIONS = Object.freeze([
    'list_roles',
    'get_role',
    'get_role_memory',
    'get_role_history'
  ]);
  const ROLE_MCP_WRITE_OPERATIONS = Object.freeze([
    'append_user_message',
    'generate_role_reply',
    'send_role_message'
  ]);
  const ROLE_MCP_OPERATIONS = Object.freeze([
    ...ROLE_MCP_READ_OPERATIONS,
    ...ROLE_MCP_WRITE_OPERATIONS
  ]);

  function normalizeBaseUrl(value) {
    const raw = String(value || '').trim().replace(/\/+$/, '');
    if (!raw) return '';
    let parsed;
    try {
      parsed = new URL(raw);
    } catch (error) {
      throw new Error('桥接地址必须是有效的 http:// 或 https:// 地址');
    }
    if (!/^https?:$/.test(parsed.protocol)) {
      throw new Error('桥接地址仅支持 http:// 或 https://');
    }
    return parsed.href.replace(/\/+$/, '');
  }

  function normalizeBridgeConfig(value) {
    const input = value && typeof value === 'object' ? value : {};
    return {
      enabled: input.enabled === true,
      baseUrl: String(input.baseUrl || '').trim().replace(/\/+$/, ''),
      clientToken: String(input.clientToken || '').trim(),
      protocolVersion: Number.isInteger(input.protocolVersion) && input.protocolVersion > 0
        ? input.protocolVersion
        : 1,
      mcpEnabled: input.mcpEnabled === true,
      roleMcpEnabled: input.roleMcpEnabled === true,
      roleMcpWriteEnabled: input.roleMcpWriteEnabled === true,
      wechatEnabled: input.wechatEnabled === true,
      openKfId: String(input.openKfId || '').trim(),
      wechatFallbackText: String(input.wechatFallbackText || '').trim().slice(0, 200)
    };
  }

  function maskToken(token) {
    const value = String(token || '');
    if (!value) return '未填写';
    if (value.length <= 6) return '•'.repeat(value.length);
    return value.slice(0, 3) + '…' + value.slice(-3);
  }

  function exportBridgeConfig(config, selection) {
    const source = normalizeBridgeConfig(config);
    const result = { ...source };
    if (!selection || !Array.isArray(selection.categories) || !selection.categories.includes('credentials')) {
      delete result.clientToken;
    }
    return result;
  }

  async function requestJson(baseUrl, path, options) {
    const settings = options || {};
    const response = await fetch(normalizeBaseUrl(baseUrl) + path, {
      method: settings.method || 'GET',
      headers: {
        ...(settings.token ? { authorization: 'Bearer ' + settings.token } : {}),
        ...(settings.body ? { 'content-type': 'application/json' } : {})
      },
      body: settings.body ? JSON.stringify(settings.body) : undefined,
      ...(settings.signal ? { signal: settings.signal } : {})
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error('桥接服务返回了无法解析的响应');
    }
    if (!response.ok || !payload || payload.ok !== true) {
      const detail = payload && payload.error ? payload.error : {};
      const err = new Error(detail.message || ('桥接请求失败（HTTP ' + response.status + '）'));
      err.code = detail.code || 'http_' + response.status;
      err.statusCode = response.status;
      err.retryable = detail.retryable === true;
      throw err;
    }
    return payload;
  }

  async function testConnection(input) {
    const config = normalizeBridgeConfig(input);
    if (!config.baseUrl) throw new Error('请先填写桥接地址');
    if (!config.clientToken) throw new Error('请先填写客户端访问令牌');
    let health;
    try {
      health = await requestJson(config.baseUrl, '/health');
    } catch (error) {
      error.layer = error.layer || 'network';
      throw error;
    }
    if (health.data.protocolVersion !== config.protocolVersion) {
      const error = new Error('桥接协议版本不匹配：需要 v' + config.protocolVersion + '，服务端为 v' + health.data.protocolVersion);
      error.code = 'protocol_mismatch';
      error.layer = 'protocol';
      throw error;
    }
    let status;
    try {
      status = await requestJson(config.baseUrl, '/api/client/status', {
        token: config.clientToken
      });
    } catch (error) {
      error.layer = error.statusCode === 401 || error.statusCode === 403 ? 'authentication' : 'status';
      throw error;
    }
    return { health: health.data, status: status.data, requestId: status.requestId };
  }

  function describeBridgeError(error) {
    const labels = {
      network: '网络层',
      protocol: '协议版本层',
      authentication: '客户端鉴权层',
      status: '状态接口层',
      wechat: '微信客服层',
      'external-mcp': '外部 MCP 层'
    };
    const layer = labels[error?.layer] || '连接层';
    const detail = error?.message || '桥接请求失败';
    return layer + '：' + detail + (error?.statusCode ? '（HTTP ' + error.statusCode + '）' : '');
  }

  async function refreshStatus(input) {
    const config = normalizeBridgeConfig(input);
    const status = await requestJson(config.baseUrl, '/api/client/status', {
      token: config.clientToken
    });
    return status.data;
  }

  async function acknowledgeEvent(input, eventId, result) {
    const config = normalizeBridgeConfig(input);
    return requestJson(config.baseUrl, '/api/client/events/' + encodeURIComponent(eventId) + '/ack', {
      method: 'POST',
      token: config.clientToken,
      body: result || { result: { accepted: true } }
    });
  }

  async function postWechatReply(input, reply) {
    const config = normalizeBridgeConfig(input);
    return requestJson(config.baseUrl, '/api/client/wechat/replies', {
      method: 'POST',
      token: config.clientToken,
      signal: root.AbortSignal?.timeout?.(15000),
      body: reply
    });
  }

  async function retryWechatFailure(input, failure) {
    const config = normalizeBridgeConfig(input);
    const item = failure && typeof failure === 'object' ? failure : {};
    if (!item.id || item.retryable !== true || !['wechat-retrieval', 'wechat-reply'].includes(item.kind)) throw new Error('该失败记录当前不可重试');
    const path = item.kind === 'wechat-retrieval'
      ? '/api/client/wechat/retrievals/' + encodeURIComponent(item.id) + '/retry'
      : '/api/client/wechat/replies/' + encodeURIComponent(item.id) + '/retry';
    return requestJson(config.baseUrl, path, {
      method: 'POST',
      token: config.clientToken,
      signal: root.AbortSignal?.timeout?.(15000)
    });
  }

  async function listMcpTools(input) {
    const config = normalizeBridgeConfig(input);
    const response = await requestJson(config.baseUrl, '/api/client/mcp/tools', {
      token: config.clientToken
    });
    return response.data;
  }

  async function callMcpTool(input, qualifiedName, args) {
    const config = normalizeBridgeConfig(input);
    const name = String(qualifiedName || '').trim();
    if (!name) throw new Error('请选择 MCP 工具');
    const response = await requestJson(
      config.baseUrl,
      '/api/client/mcp/tools/' + encodeURIComponent(name) + '/call',
      {
        method: 'POST',
        token: config.clientToken,
        body: { arguments: args && typeof args === 'object' ? args : {} }
      }
    );
    return response.data;
  }

  async function createBinding(input, roleScope) {
    const config = normalizeBridgeConfig(input);
    const response = await requestJson(config.baseUrl, '/api/client/bindings', {
      method: 'POST',
      token: config.clientToken,
      body: { roleScope: roleScope && typeof roleScope === 'object' ? roleScope : {} }
    });
    return response.data;
  }

  async function listBindings(input) {
    const config = normalizeBridgeConfig(input);
    const response = await requestJson(config.baseUrl, '/api/client/bindings', {
      token: config.clientToken
    });
    return Array.isArray(response.data?.bindings) ? response.data.bindings : [];
  }

  async function revokeBinding(input, bindingId) {
    const config = normalizeBridgeConfig(input);
    const id = String(bindingId || '').trim();
    if (!id) throw new Error('缺少要撤销的绑定标识');
    const response = await requestJson(
      config.baseUrl,
      '/api/client/bindings/' + encodeURIComponent(id),
      {
        method: 'DELETE',
        token: config.clientToken
      }
    );
    return response.data?.binding || null;
  }

  function classifyEventType(event) {
    if (!event) return '';
    const type = String(event.type || event.event || '').trim();
    if (EVENT_TYPES.includes(type)) return type;
    if (event.kind && EVENT_TYPES.includes(event.kind)) return event.kind;
    return '';
  }

  function createEventStream(input, handlers) {
    const config = normalizeBridgeConfig(input);
    const callbacks = handlers && typeof handlers === 'object' ? handlers : {};
    if (!config.baseUrl || !config.clientToken) {
      throw new Error('桥接地址和客户端访问令牌不能为空');
    }
    const state = {
      running: false,
      controller: null,
      timer: null,
      attempts: 0,
      lastEventId: String(callbacks.lastEventId || ''),
      parser: { buffer: '', frame: '', decoder: null }
    };
    const call = (name, payload) => {
      if (typeof callbacks[name] === 'function') return callbacks[name](payload);
    };
    const close = () => {
      state.running = false;
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      if (state.controller) state.controller.abort();
      state.controller = null;
      state.parser.buffer = '';
      state.parser.frame = '';
    };
    const scheduleReconnect = () => {
      if (!state.running) return;
      const delayMs = Math.min(30000, 250 * (2 ** Math.min(state.attempts, 7)));
      state.attempts += 1;
      call('onReconnect', { attempt: state.attempts, delayMs });
      state.timer = setTimeout(() => {
        state.timer = null;
        void connect();
      }, delayMs);
      if (state.timer && typeof state.timer.unref === 'function') state.timer.unref();
    };
    const feed = (text) => {
      const str = String(text || '');
      const pos = str.indexOf('\n');
      if (pos < 0) {
        state.parser.buffer += str;
        return;
      }
      let line = state.parser.buffer + str.slice(0, pos);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      state.parser.buffer = '';
      if (line) {
        state.parser.frame += line + '\n';
        feed(str.slice(pos + 1));
        return;
      }
      const frame = state.parser.frame;
      state.parser.frame = '';
      if (frame) handleFrame(frame);
      feed(str.slice(pos + 1));
    };
    const handleFrame = (frame) => {
      const lines = String(frame || '').split(/\r?\n/);
      let eventName = '';
      let eventId = '';
      const data = [];
      for (const line of lines) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('id:')) eventId = line.slice(3).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      if (!data.length) return;
      let payload;
      try {
        payload = JSON.parse(data.join('\n'));
      } catch (error) {
        call('onError', { code: 'invalid_event', message: '桥接事件数据无法解析', frame, phase: 'event' });
        return;
      }
      const transcript = classifyEventType({ type: eventName, kind: payload?.kind });
      if (typeMatchesFilter(eventName, config, payload)) {
        if (eventId) state.lastEventId = eventId;
        const event = { type: transcript, eventId: eventId || payload.eventId || '', data: payload };
        try {
          const outcome = call('onEvent', event);
          if (outcome && typeof outcome.then === 'function') {
            outcome.catch((error) => call('onError', {
              code: error?.code || 'event_handler_failed',
              statusCode: error?.statusCode,
              message: error?.message || '桥接事件处理失败',
              phase: 'event'
            }));
          }
        } catch (error) {
          call('onError', {
            code: error?.code || 'event_handler_failed',
            statusCode: error?.statusCode,
            message: error?.message || '桥接事件处理失败',
            phase: 'event'
          });
        }
      }
    };
    const connect = async () => {
      if (!state.running) return;
      const url = normalizeBaseUrl(config.baseUrl) +
        '/api/client/events?kinds=' + encodeURIComponent(selectedKinds(config).join(','));
      const controller = new AbortController();
      state.controller = controller;
      try {
        const response = await fetch(url, {
          headers: {
            authorization: 'Bearer ' + config.clientToken,
            ...(state.lastEventId ? { 'last-event-id': state.lastEventId } : {})
          },
          signal: controller.signal
        });
        if (!response.ok) {
          let detail = null;
          try { detail = await response.json(); } catch (error) {}
          const failure = new Error(detail?.error?.message || ('桥接事件流连接失败（HTTP ' + response.status + '）'));
          failure.statusCode = response.status;
          failure.code = detail?.error?.code || 'stream_http_' + response.status;
          throw failure;
        }
        if (!response.body || typeof response.body.getReader !== 'function') {
          throw new Error('当前环境不支持读取桥接事件流');
        }
        state.attempts = 0;
        call('onOpen', { baseUrl: config.baseUrl, lastEventId: state.lastEventId });
        const reader = response.body.getReader();
        const decoder = state.parser.decoder || new TextDecoder();
        while (state.running) {
          const chunk = await reader.read();
          if (chunk.done) break;
          feed(decoder.decode(chunk.value, { stream: true }));
        }
        if (state.running) throw new Error('桥接事件流已断开');
      } catch (error) {
        if (!state.running || error?.name === 'AbortError') return;
        call('onError', {
          code: error.code || 'stream_unavailable',
          statusCode: error.statusCode,
          message: error.message || '桥接事件流连接失败',
          phase: 'stream'
        });
        if (error.statusCode === 401 || error.statusCode === 403) {
          state.running = false;
          return;
        }
        scheduleReconnect();
      } finally {
        if (state.controller === controller) state.controller = null;
      }
    };
    return {
      start() {
        if (state.running) return;
        state.running = true;
        void connect();
      },
      stop: close,
      close,
      acknowledge(eventId) {
        const value = String(eventId || '');
        if (value) state.lastEventId = value;
      },
      get lastEventId() { return state.lastEventId; },
      set lastEventId(value) { state.lastEventId = String(value || ''); },
      handleFrame,
      feed,
      get running() { return state.running; }
    };
  }

  function selectedKinds(config) {
    const kinds = [];
    if (config.wechatEnabled) kinds.push('wechat-inbound', 'wechat-static-reply', 'wechat.delivery');
    if (config.roleMcpEnabled) kinds.push('mcp.request');
    kinds.push('binding.changed');
    return kinds;
  }

  function typeMatchesFilter(eventName, config, payload) {
    const kind = classifyEventType({ type: eventName, kind: payload?.kind });
    if (kind === 'binding.changed') return true;
    if (kind === 'wechat.inbound' || kind === 'wechat.static_reply' || kind === 'wechat.delivery') return config.wechatEnabled === true;
    if (kind === 'mcp.request') return config.roleMcpEnabled === true;
    return false;
  }

  function parseRoleMcpRequest(input) {
    const event = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const data = event.type && event.type !== 'mcp.request' || event.data && typeof event.data === 'object'
      ? (event.data && typeof event.data === 'object' && !Array.isArray(event.data) ? event.data : {})
      : event;
    const payload = data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)
      ? data.payload
      : data;
    const operation = String(payload.operation || data.operation || event.operation || '').trim();
    const mode = String(payload.mode || data.mode || event.mode || '').trim().toLowerCase();
    const operationMode = ROLE_MCP_READ_OPERATIONS.includes(operation)
      ? 'read'
      : ROLE_MCP_WRITE_OPERATIONS.includes(operation)
        ? 'write'
        : mode;
    const rawScope = payload.roleScope || data.roleScope || event.roleScope || {};
    const scope = rawScope && typeof rawScope === 'object' && !Array.isArray(rawScope) ? rawScope : {};
    const rawArgs = payload.arguments !== undefined
      ? payload.arguments
      : data.arguments !== undefined
        ? data.arguments
        : payload.args !== undefined
          ? payload.args
          : data.args;
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const rawSource = payload.source || data.source || event.source || {};
    const source = rawSource && typeof rawSource === 'object' && !Array.isArray(rawSource)
      ? rawSource
      : { client: String(rawSource || 'external-mcp') };
    const eventId = String(event.eventId || event.id || data.eventId || data.id || '').trim();
    const idempotencyKey = String(
      event.idempotencyKey || data.idempotencyKey || payload.idempotencyKey || ''
    ).trim();
    const requestId = String(
      payload.requestId || data.requestId || source.requestId || idempotencyKey || eventId
    ).trim();
    const greeting = Number(scope.greeting);
    return {
      eventId,
      idempotencyKey,
      requestId,
      operation,
      mode: operationMode,
      supported: ROLE_MCP_OPERATIONS.includes(operation),
      roleScope: {
        characterId: String(scope.characterId || '').trim(),
        personaId: String(scope.personaId || '').trim(),
        greeting: Number.isInteger(greeting) && greeting >= 0 ? greeting : 0
      },
      arguments: args,
      source: {
        client: String(source.client || source.name || 'external-mcp'),
        requestId: String(source.requestId || requestId)
      },
      text: typeof args.text === 'string' ? args.text : '',
      channel: typeof args.channel === 'string' ? args.channel : '',
      expiresAt: Number(payload.expiresAt || data.expiresAt || event.expiresAt) || 0,
      data,
      payload
    };
  }

  function roleMcpRejection(errorCode, message, retryable) {
    return {
      accepted: false,
      errorCode: String(errorCode || 'local_rejected'),
      message: String(message || '本地客户端拒绝了该请求'),
      retryable: retryable === true,
      acceptToBridge: true
    };
  }

  function mergeImportedBridgeConfig(current, imported) {
    const base = normalizeBridgeConfig(current);
    const incoming = normalizeBridgeConfig(imported);
    return normalizeBridgeConfig({
      ...base,
      ...incoming,
      clientToken: base.clientToken
    });
  }

  function createClientRuntime(input, handlers) {
    const config = normalizeBridgeConfig(input);
    const hooks = handlers && typeof handlers === 'object' ? handlers : {};
    const snapshot = {
      connection: config.enabled ? 'disconnected' : 'disabled',
      lastError: null,
      lastEventId: String(hooks.lastEventId || ''),
      status: null,
      pendingEvents: 0,
      failedEvents: 0,
      toolCount: 0,
      externalMcpReady: false,
      roleMcpReady: false,
      wechatReady: false,
      failedItems: [],
      checkedAt: null
    };
    const notifyState = () => {
      if (typeof hooks.onState === 'function') {
        try { hooks.onState({ ...snapshot }); } catch (error) { console.error('[bridge state]', error); }
      }
    };
    const setError = (error, fallback = 'stream_unavailable') => {
      snapshot.lastError = {
        code: error?.code || fallback,
        message: error?.message || '桥接请求失败',
        statusCode: error?.statusCode || 0,
        layer: error?.layer || ''
      };
      notifyState();
    };
    const readCachedAck = (event) => {
      const inputKey = event?.data?.idempotencyKey || event?.data?.eventId || event?.eventId || '';
      if (!inputKey || !hooks.getAck) return null;
      return hooks.getAck('bridgeEventAck:' + inputKey) || null;
    };
    const markAcknowledged = (eventId) => {
      const value = String(eventId || '');
      if (!value) return;
      if (stream && value === stream.lastEventId) {
        snapshot.lastEventId = value;
        return;
      }
      snapshot.lastEventId = value;
      if (stream) stream.acknowledge(value);
    };
    const recordAcknowledgement = async (event, result) => {
      const inputKey = event?.data?.idempotencyKey || event?.data?.eventId || event?.eventId || '';
      if (!inputKey) return null;
      const key = 'bridgeEventAck:' + inputKey;
      const cached = hooks.getAck ? hooks.getAck(key) : null;
      if (cached) {
        markAcknowledged(event?.eventId || event?.data?.eventId);
        return cached;
      }
      const eventId = event?.eventId || event?.data?.eventId || '';
      if (!eventId) return null;
      const idempotencyKey = event?.data?.idempotencyKey || event?.data?.eventId || eventId;
      const payload = await acknowledgeEvent(config, eventId, { eventId, idempotencyKey, result });
      const acknowledged = payload?.data || { accepted: true };
      if (hooks.setAck) hooks.setAck(key, acknowledged);
      markAcknowledged(eventId);
      return acknowledged;
    };
    const normalizeRoleMcpResult = (body) => {
      const result = body && typeof body === 'object' ? body : {};
      if (result.accepted === false) {
        return {
          accepted: false,
          errorCode: result.errorCode || result.error?.code || 'local_rejected',
          message: result.message || result.error?.message || '本地客户端拒绝了该请求',
          retryable: result.retryable === true || result.error?.retryable === true
        };
      }
      if (result.result && typeof result.result === 'object') return result;
      return { accepted: true, result };
    };
    const dispatchEvent = async (event) => {
      const type = event.type;
      const cached = readCachedAck(event);
      if (cached) {
        markAcknowledged(event?.eventId || event?.data?.eventId);
        return cached;
      }
      if (type === 'wechat.static_reply') {
        return recordAcknowledgement(event, { accepted: true });
      }
      if (type === 'wechat.delivery') {
        const outcome = await hooks.onWechatDelivery?.(event);
        if (outcome?.acceptToBridge === false) return outcome;
        return recordAcknowledgement(event, { accepted: true });
      }
      if (type === 'wechat.inbound') {
        const outcome = typeof hooks.onWechatInbound === 'function'
          ? await hooks.onWechatInbound(event)
          : { accepted: true };
        const accepted = outcome && typeof outcome === 'object' ? outcome : { accepted: true };
        if (accepted.acceptToBridge === false) return accepted;
        await recordAcknowledgement(event, accepted);
        return accepted;
      }
      if (type === 'mcp.request') {
        let body;
        try {
          const raw = typeof hooks.onRoleMcpRequest === 'function'
            ? await hooks.onRoleMcpRequest(event)
            : { accepted: false, errorCode: 'local_rejected', message: '本地客户端未处理角色 MCP 请求' };
          if (raw && typeof raw === 'object' && raw.acceptToBridge === false) return raw;
          body = normalizeRoleMcpResult(raw);
        } catch (error) {
          body = {
            accepted: false,
            errorCode: error?.code || 'local_failed',
            message: error?.message || '本地客户端处理角色 MCP 请求失败',
            retryable: error?.retryable === true
          };
        }
        const ack = body.accepted === false
          ? { accepted: false, errorCode: body.errorCode, message: body.message, retryable: body.retryable }
          : { accepted: true, result: body.result ?? body };
        await recordAcknowledgement(event, ack);
        return body;
      }
      if (type === 'binding.changed') {
        if (typeof hooks.onBindingChanged === 'function') await hooks.onBindingChanged(event);
        await recordAcknowledgement(event, { accepted: true });
        return { accepted: true };
      }
      return null;
    };
    const stream = (config.enabled && config.baseUrl && config.clientToken)
      ? createEventStream(config, {
        lastEventId: snapshot.lastEventId,
        onOpen(info) {
          snapshot.connection = 'connected';
          snapshot.lastError = null;
          snapshot.lastEventId = info?.lastEventId || snapshot.lastEventId;
          snapshot.checkedAt = Date.now();
          notifyState();
          if (typeof hooks.onOpen === 'function') hooks.onOpen(info);
        },
        onEvent(event) {
          return dispatchEvent(event);
        },
        onReconnect(info) {
          snapshot.connection = 'reconnecting';
          notifyState();
          if (typeof hooks.onReconnect === 'function') hooks.onReconnect(info);
        },
        onError(error) {
          const streamError = error?.phase !== 'event';
          if (streamError) {
            snapshot.connection = error?.statusCode === 401 || error?.statusCode === 403
              ? 'unauthorized'
              : 'reconnecting';
          }
          snapshot.lastError = {
            code: error?.code || 'stream_unavailable',
            message: error?.message || '桥接事件流连接失败',
            statusCode: error?.statusCode || 0,
            layer: error?.layer || ''
          };
          snapshot.checkedAt = Date.now();
          notifyState();
          if (typeof hooks.onError === 'function') hooks.onError(error);
        }
      })
      : null;
    const refresh = async () => {
      if (!config.enabled) {
        snapshot.connection = 'disabled';
        notifyState();
        return { ...snapshot };
      }
      try {
        const result = await testConnection(config);
        snapshot.status = result.status;
        snapshot.pendingEvents = result.status?.queues?.pendingEvents || 0;
        snapshot.failedEvents = result.status?.queues?.failedEvents || 0;
        snapshot.failedItems = Array.isArray(result.status?.failedItems) ? result.status.failedItems : [];
        snapshot.toolCount = result.status?.features?.externalMcp?.toolCount ?? snapshot.toolCount;
        snapshot.externalMcpReady = result.status?.features?.externalMcp?.ready === true;
        snapshot.roleMcpReady = result.status?.features?.roleMcp?.ready === true;
        snapshot.wechatReady = result.status?.features?.wechatKf?.ready === true;
        snapshot.lastError = null;
        snapshot.connection = stream?.running ? 'connected' : 'ready';
        snapshot.checkedAt = Date.now();
        notifyState();
        return { ...snapshot };
      } catch (error) {
        snapshot.connection = error?.statusCode === 401 || error?.statusCode === 403 ? 'unauthorized' : 'disconnected';
        setError(error, 'connection_failed');
        throw error;
      }
    };
    return {
      snapshot: () => ({ ...snapshot }),
      start() { stream?.start(); notifyState(); },
      stop() { stream?.stop(); snapshot.connection = config.enabled ? 'stopped' : 'disabled'; notifyState(); },
      restart() { stream?.stop?.(); if (stream) stream.start(); notifyState(); },
      refresh,
      dispatchEvent,
      acknowledge: recordAcknowledgement,
      get lastEventId() { return stream?.lastEventId || snapshot.lastEventId; },
      set lastEventId(value) { snapshot.lastEventId = String(value || ''); if (stream) stream.lastEventId = snapshot.lastEventId; }
    };
  }

  function replyProjection(message) {
    const source = message && typeof message === 'object' ? message : { text: message };
    let text = String(source.text || '');
    if (source.from === 'a' && source.toolPayload) return '';
    if (source.isSystem || source.isCard || source._isCard) return '';
    text = text
      .replace(/<memory_facts\b[^>]*>[\s\S]*?(?:<\/memory_facts>|$)/gi, '')
      .replace(/<(?:status|ztl|plot|StatusBar|novel_status)\b[^>]*>[\s\S]*?<\/(?:status|ztl|plot|StatusBar|novel_status)>/gi, '')
      .replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\[(?:心声|状态|心情|剧情时间|时间依据|拉黑)[^\]]*\]/g, '')
      .replace(/\[(?:发红包|发转账|送礼物|约会邀请|点歌)[^\]]*\]/g, '')
      .replace(/\[status\][\s\S]*?\[\/status\]/gi, '')
      .trim();
    return text;
  }

  function projectReplyText(messages, fallback) {
    const list = Array.isArray(messages) ? messages : [messages];
    const lines = list.map(replyProjection).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) return fallback || '';
    return [...new Set(lines)].join('\n').slice(0, 2000);
  }

  root.OtomeBridgeClient = Object.freeze({
    DEFAULT_BRIDGE,
    normalizeBaseUrl,
    normalizeBridgeConfig,
    maskToken,
    exportBridgeConfig,
    requestJson,
    testConnection,
    describeBridgeError,
    refreshStatus,
    acknowledgeEvent,
    postWechatReply,
    retryWechatFailure,
    listMcpTools,
    callMcpTool,
    createBinding,
    listBindings,
    revokeBinding,
    classifyEventType,
    selectedKinds,
    createEventStream,
    createClientRuntime,
    mergeImportedBridgeConfig,
    replyProjection,
    projectReplyText,
    ROLE_MCP_READ_OPERATIONS,
    ROLE_MCP_WRITE_OPERATIONS,
    parseRoleMcpRequest,
    roleMcpRejection
  });
})(globalThis);
