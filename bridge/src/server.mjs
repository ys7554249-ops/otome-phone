import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authorizeRequest } from './auth.mjs';
import { BindingService, BindingError } from './bindings.mjs';
import { loadBridgeConfig } from './config.mjs';
import { EventStreamService } from './events.mjs';
import { createRequestId, publicError, sendError, sendSuccess } from './http.mjs';
import { ExternalMcpManager, normalizeMcpToolName } from './mcp-manager.mjs';
import { OutboundDeliveryService } from './outbound.mjs';
import { RoleMcpService } from './role-mcp.mjs';
import { BridgeStateStore } from './state-store.mjs';
import { WeChatKfService } from './wechat-kf.mjs';

export const PROTOCOL_VERSION = 1;

async function readJsonBody(request, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(new BindingError('payload_too_large', 'Request payload is too large', 413));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const source = Buffer.concat(chunks).toString('utf8');
      if (!source.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(source));
      } catch (error) {
        reject(new BindingError('invalid_json', 'Request body must be valid JSON'));
      }
    });
    request.on('error', () => reject(new BindingError('bad_request', 'Unable to read request body')));
  });
}

function authorizeClient(request, response, config, requestId) {
  const auth = authorizeRequest(request, config, 'client');
  if (!auth.ok) {
    sendError(response, { ...auth, requestId });
    return false;
  }
  return true;
}

async function handleRequest(request, response, config, services) {
  const requestId = createRequestId();
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);

  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS'
    });
    response.end();
    return;
  }

  if (request.method === 'GET' && url.pathname === '/health') {
    sendSuccess(response, { status: 'ready', protocolVersion: PROTOCOL_VERSION }, requestId);
    return;
  }

  if (url.pathname === '/wechat/kf/callback') {
    await services.wechatKf.handleCallback(request, response, url);
    return;
  }

  if (url.pathname === '/mcp') {
    const auth = authorizeRequest(request, config, 'role');
    if (!auth.ok) {
      sendError(response, { ...auth, requestId });
      return;
    }
    await services.roleMcp.handleRequest(request, response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/status') {
    const auth = authorizeRequest(request, config, 'admin');
    if (!auth.ok) {
      sendError(response, { ...auth, requestId });
      return;
    }

    sendSuccess(response, {
      protocolVersion: PROTOCOL_VERSION,
      secrets: config.secretStatus
    }, requestId);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/client/status') {
    if (!authorizeClient(request, response, config, requestId)) return;
    await services.roleMcp.sweepExpired?.();
    const inbox = await services.store.read('inbox');
    const wechatState = await services.store.read('wechat');
    const failedOutbounds = wechatState.outbound.filter((item) => item.state === 'failed');
    const failedRetrievals = inbox.events.filter((item) => item.kind === 'wechat-retrieval' && item.state === 'failed');
    const mcpTools = await services.mcp.refresh();
    const pendingEvents = inbox.events.filter((event) =>
      event.state === 'queued' || event.state === 'delivered').length;
    const failedEvents = inbox.events.filter((event) => event.state === 'failed').length;

    sendSuccess(response, {
      protocolVersion: PROTOCOL_VERSION,
      bridge: { connected: true },
      features: {
        externalMcp: {
          ready: mcpTools.ready,
          toolCount: mcpTools.tools.length,
          servers: mcpTools.servers
        },
        roleMcp: { ready: Boolean(config.secrets?.roleToken) },
        callback: {
          ready: services.wechatKf.isConfigured(),
          error: failedRetrievals.at(-1)?.lastErrorCode || null
        },
        wechatAccount: {
          ready: services.wechatKf.isConfigured(),
          error: failedOutbounds.at(-1)?.errorCode || null
        },
        wechatKf: {
          ready: services.wechatKf.isConfigured(),
          callbackReady: services.wechatKf.isConfigured(),
          accountReady: services.wechatKf.isConfigured(),
          latestError: failedRetrievals.at(-1)?.lastErrorCode || failedOutbounds.at(-1)?.errorCode || null
        }
      },
      queues: { pendingEvents, failedEvents: failedEvents + failedOutbounds.length },
      failedItems: [
        ...inbox.events.filter((item) => item.state === 'failed' && item.kind !== 'wechat-retrieval').map((event) => ({
          id: event.eventId,
          kind: event.kind,
          attempts: event.attempts || 0,
          errorCode: event.lastErrorCode || 'event_failed',
          retryable: false,
          idempotencyKey: event.idempotencyKey
        })),
        ...failedRetrievals.map((event) => ({
          id: event.eventId,
          kind: event.kind,
          attempts: event.attempts || 0,
          errorCode: event.lastErrorCode || 'wechat_sync_failed',
          retryable: event.retryable === true,
          idempotencyKey: event.idempotencyKey
        })),
        ...failedOutbounds.map((item) => ({
          id: item.outboundId,
          kind: 'wechat-reply',
          attempts: item.attempts || 0,
          errorCode: item.errorCode || 'wechat_send_failed',
          retryable: item.retryable === true,
          idempotencyKey: item.idempotencyKey,
          sentParts: item.sentParts || 0,
          partCount: item.parts?.length || 0
        }))
      ],
      lastError: failedRetrievals.length || failedOutbounds.length
        ? { layer: 'wechat', code: failedRetrievals.at(-1)?.lastErrorCode || failedOutbounds.at(-1)?.errorCode || 'wechat_failure' }
        : mcpTools.lastError ? { layer: 'external-mcp', code: mcpTools.lastError.code || 'mcp_unavailable' } : null
    }, requestId);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/client/mcp/tools') {
    if (!authorizeClient(request, response, config, requestId)) return;
    const catalog = await services.mcp.refresh();
    sendSuccess(response, catalog, requestId);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/client/mcp/tools/refresh') {
    if (!authorizeClient(request, response, config, requestId)) return;
    const catalog = await services.mcp.refresh();
    sendSuccess(response, catalog, requestId);
    return;
  }

  const mcpToolPath = url.pathname.match(/^\/api\/client\/mcp\/tools\/([^/]+)\/call$/);
  if (request.method === 'POST' && mcpToolPath) {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const toolName = normalizeMcpToolName(decodeURIComponent(mcpToolPath[1]));
      const body = await readJsonBody(request);
      const result = await services.mcp.callTool({
        qualifiedName: toolName,
        arguments: body.arguments || body.input || {}
      });
      sendSuccess(response, result, requestId);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/client/events') {
    if (!authorizeClient(request, response, config, requestId)) return;
    await services.events.handleStream(request, response, url);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/client/wechat/replies') {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const body = await readJsonBody(request);
      const reply = await services.outbound.enqueueReply(body);
      sendSuccess(response, { reply }, requestId, 201);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  const outboundRetryPath = url.pathname.match(/^\/api\/client\/wechat\/replies\/([^/]+)\/retry$/);
  if (request.method === 'POST' && outboundRetryPath) {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const reply = await services.outbound.retryFailed(decodeURIComponent(outboundRetryPath[1]));
      sendSuccess(response, { reply }, requestId);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  const retrievalRetryPath = url.pathname.match(/^\/api\/client\/wechat\/retrievals\/([^/]+)\/retry$/);
  if (request.method === 'POST' && retrievalRetryPath) {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const event = await services.wechatKf.retryFailed(decodeURIComponent(retrievalRetryPath[1]));
      sendSuccess(response, { event }, requestId);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/client/wechat/static-replies') {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const body = await readJsonBody(request);
      const reply = await services.outbound.enqueueStaticReply(body);
      sendSuccess(response, { reply }, requestId, 201);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  const eventAckPath = url.pathname.match(/^\/api\/client\/events\/([^/]+)\/ack$/);
  if (request.method === 'POST' && eventAckPath) {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const body = await readJsonBody(request);
      const eventId = decodeURIComponent(eventAckPath[1]);
      const inbox = await services.store.read('inbox');
      const event = inbox.events.find((item) => item.eventId === eventId);
      const acknowledgement = await services.bindings.acknowledgeEvent({
        ...body,
        eventId
      });
      if (event?.kind === 'wechat-static-reply') {
        await services.outbound.enqueueStaticReply({
          idempotencyKey: body.idempotencyKey || event.idempotencyKey,
          openKfId: event.payload?.openKfId,
          externalUserId: event.payload?.externalUserId,
          inboundMessageId: event.payload?.inputMessageId,
          text: event.payload?.text
        });
      }
      services.roleMcp.resolveEvent(eventId, acknowledgement.event);
      sendSuccess(response, acknowledgement, requestId);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/client/bindings') {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const body = await readJsonBody(request);
      const data = await services.bindings.createBindingCode(body);
      sendSuccess(response, data, requestId, 201);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/client/bindings') {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const data = await services.bindings.listBindings();
      sendSuccess(response, { bindings: data }, requestId);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  const bindingPath = url.pathname.match(/^\/api\/client\/bindings\/([^/]+)$/);
  if (request.method === 'DELETE' && bindingPath) {
    if (!authorizeClient(request, response, config, requestId)) return;
    try {
      const binding = await services.bindings.revokeBinding(decodeURIComponent(bindingPath[1]));
      await services.bindings.appendInboxEvent({
        kind: 'binding.changed',
        idempotencyKey: `binding-changed:${binding.bindingId}:revoked:${binding.revokedAt}`,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        payload: { bindingId: binding.bindingId, action: 'revoked' }
      });
      sendSuccess(response, { binding }, requestId);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
    }
    return;
  }

  sendError(response, {
    statusCode: 404,
    code: 'not_found',
    message: 'Endpoint not found',
    retryable: false,
    requestId
  });
}

export function createBridgeServer(config) {
  const store = config.store || new BridgeStateStore({ stateDir: config.stateDir });
  const bindings = config.bindings || new BindingService({ store, config });
  const wechatKf = config.wechatKf || new WeChatKfService({
    store,
    config,
    onMessageNormalized: (message) => bindings.routeInbound(message)
  });
  const outbound = config.outbound || new OutboundDeliveryService({
    store,
    config,
    bindings,
    wechatKf
  });
  const events = config.events || new EventStreamService({ store });
  const mcp = config.mcp || new ExternalMcpManager({ config });
  const roleMcp = config.roleMcp || new RoleMcpService({ store, bindings, config });
  const services = {
    store,
    bindings,
    wechatKf,
    outbound,
    events,
    mcp,
    roleMcp
  };
  const server = createServer((request, response) => {
    void handleRequest(request, response, config, services).catch((error) => {
      if (!response.headersSent) {
        sendError(response, {
          ...publicError(error),
          requestId: createRequestId()
        });
        return;
      }
      response.destroy();
    });
  });
  server.on('close', () => {
    events.closeAll?.();
    void mcp.close?.();
    void roleMcp.close?.();
    void outbound.close?.();
    void wechatKf.close?.();
  });
  return server;
}

const isEntryPoint = process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isEntryPoint) {
  const config = await loadBridgeConfig();
  const server = createBridgeServer(config);
  server.listen(config.port, config.host, () => {
    console.log(`Bridge listening on http://${config.host}:${config.port}`);
  });

  const close = () => server.close(() => process.exit(0));
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
}
