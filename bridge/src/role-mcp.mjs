import { randomUUID } from 'node:crypto';
import { McpServer, createMcpHandler, fromJsonSchema } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { BindingError, normalizeRoleScope } from './bindings.mjs';

const OPERATIONS = [
  ['list_roles', 'List available local roles and their channel capabilities.', 'read'],
  ['get_role', 'Read a role profile and selected section.', 'read'],
  ['get_role_memory', 'Read long-term memory summary and structured memory.', 'read'],
  ['get_role_history', 'Read a bounded history slice for a role.', 'read'],
  ['append_user_message', 'Append a user message after explicit confirmation.', 'write'],
  ['generate_role_reply', 'Generate or continue a role turn after explicit confirmation.', 'write'],
  ['send_role_message', 'Deliver an approved role message after explicit confirmation.', 'write']
].map(([name, description, mode]) => ({ name, description, mode }));

const scopeSchema = {
  type: 'object',
  properties: {
    characterId: { type: 'string' },
    personaId: { type: 'string' },
    greeting: { type: 'integer', minimum: 0 }
  },
  required: ['characterId']
};

function inputSchema(operation) {
  return fromJsonSchema({
    type: 'object',
    properties: {
      roleScope: scopeSchema,
      include: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
      text: { type: 'string' },
      source: { type: 'object' },
      channel: { type: 'string' },
      requestId: { type: 'string' },
      waitForResult: { type: 'boolean' }
    },
    required: operation === 'list_roles' ? [] : ['roleScope']
  });
}

function validateArguments(operation, input) {
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (operation === 'list_roles' && args.roleScope === undefined) return {};
  const scope = normalizeRoleScope(args.roleScope);
  if (operation === 'get_role_history') {
    const limit = args.limit === undefined ? 50 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new BindingError('invalid_mcp_arguments', 'limit must be an integer from 1 to 200');
    }
    return { roleScope: scope, limit };
  }
  if (operation === 'append_user_message' || operation === 'send_role_message') {
    if (typeof args.text !== 'string' || !args.text.trim()) {
      throw new BindingError('invalid_mcp_arguments', `${operation} requires non-empty text`);
    }
    return {
      roleScope: scope,
      text: args.text,
      ...(args.source && typeof args.source === 'object' ? { source: args.source } : {}),
      ...(args.channel ? { channel: String(args.channel) } : {})
    };
  }
  if (operation === 'get_role') {
    return { roleScope: scope, include: typeof args.include === 'string' ? args.include : 'profile' };
  }
  if (operation === 'generate_role_reply') {
    return { roleScope: scope, requestId: args.requestId || null, ...(typeof args.text === 'string' ? { text: args.text } : {}) };
  }
  return { roleScope: scope };
}

export class RoleMcpService {
  constructor({ store, bindings, config, now = Date.now, waitForAcknowledgement = true } = {}) {
    if (!store) throw new TypeError('store is required');
    if (!bindings) throw new TypeError('bindings is required');
    this.store = store;
    this.bindings = bindings;
    this.config = config || {};
    this.now = now;
    this.waitForAcknowledgement = waitForAcknowledgement;
    this.waiters = new Map();
    this.sweepPromise = null;
    this.server = null;
    this.handler = null;
    this.nodeHandler = null;
  }

  operationList() {
    return OPERATIONS.map((operation) => ({ ...operation }));
  }

  createServer() {
    const server = new McpServer({
      name: 'otome-phone-role-mcp',
      version: '0.1.0'
    });
    for (const operation of OPERATIONS) {
      server.registerTool(
        operation.name,
        {
          title: operation.name,
          description: operation.description,
          inputSchema: inputSchema(operation.name)
        },
        async (args, ctx) => {
          const result = await this.enqueueOperation(operation, args, ctx);
          return {
            content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }],
            structuredContent: typeof result === 'object' ? result : { result }
          };
        }
      );
    }
    return server;
  }

  ensureHandler() {
    if (this.handler) return this.handler;
    this.server = this.createServer();
    this.handler = createMcpHandler(() => this.createServer(), {
      legacy: 'stateless'
    });
    this.nodeHandler = toNodeHandler(this.handler, {
      onerror: () => {}
    });
    return this.handler;
  }

  async handleRequest(request, response) {
    this.ensureHandler();
    return this.nodeHandler(request, response);
  }

  async enqueueOperation(operation, input, context = {}) {
    const now = Number(this.now());
    const args = validateArguments(operation.name, input);
    const requestIdentity = context?.requestInfo?.id || context?.requestId || randomUUID();
    const idempotencyKey = `role-mcp:${operation.name}:${String(requestIdentity)}`;
    const expiresAt = now + Number(this.config.roleMcpQueueTtlMs || 5 * 60 * 1000);
    const source = {
      client: context?.clientInfo?.name || 'external-mcp',
      requestId: String(requestIdentity)
    };

    let event = null;
    await this.store.update('inbox', (data) => {
      const existing = data.events.find((item) => item.idempotencyKey === idempotencyKey);
      if (existing) {
        event = existing;
        return data;
      }
      event = {
        eventId: `evt_${randomUUID()}`,
        kind: 'mcp.request',
        idempotencyKey,
        state: 'queued',
        attempts: 0,
        nextAttemptAt: now,
        expiresAt,
        payload: {
          requestId: idempotencyKey,
          operation: operation.name,
          mode: operation.mode,
          roleScope: args.roleScope,
          arguments: args,
          source,
          expiresAt
        },
        createdAt: now,
        updatedAt: now
      };
      return { ...data, events: [...data.events, event] };
    });

    if (event.state === 'expired' || event.expiresAt <= now) {
      return this.timeoutResult(event);
    }
    if (event.acknowledgement) return this.acknowledgementResult(event.acknowledgement);
    if (!this.waitForAcknowledgement) {
      return { accepted: true, queued: true, eventId: event.eventId, operation: operation.name };
    }

    return new Promise((resolve) => {
      const timeoutMs = Math.max(1, Number(this.config.roleMcpTimeoutMs || 30_000));
      const finish = (result) => {
        clearTimeout(timer);
        this.waiters.delete(event.eventId);
        resolve(result);
      };
      const timer = setTimeout(() => {
        finish({ error: { code: 'client_offline', message: 'Local client is unavailable', retryable: true }, eventId: event.eventId });
      }, timeoutMs);
      this.waiters.set(event.eventId, finish);
    });
  }

  resolveEvent(eventId, acknowledgement) {
    const finish = this.waiters.get(eventId);
    if (finish) finish(this.acknowledgementResult(acknowledgement));
  }

  acknowledgementResult(acknowledgement) {
    if (acknowledgement?.accepted === false) {
      return {
        error: {
          code: acknowledgement.errorCode || 'local_rejected',
          message: acknowledgement.message || 'Local client rejected the request',
          retryable: Boolean(acknowledgement.retryable)
        }
      };
    }
    return acknowledgement?.result ?? acknowledgement;
  }

  timeoutResult(event) {
    return {
      error: { code: 'client_offline', message: 'Local client is unavailable', retryable: true },
      eventId: event.eventId
    };
  }

  async sweepExpired() {
    if (this.sweepPromise) return this.sweepPromise;
    this.sweepPromise = this.doSweepExpired().finally(() => {
      this.sweepPromise = null;
    });
    return this.sweepPromise;
  }

  async doSweepExpired() {
    const now = Number(this.now());
    const expired = [];
    await this.store.update('inbox', (data) => ({
      ...data,
      events: data.events.map((event) => {
        if (event.kind === 'mcp.request' && event.state === 'queued' && event.expiresAt <= now) {
          const next = {
            ...event,
            state: 'expired',
            updatedAt: now,
            completedAt: now,
            lastErrorCode: 'client_offline'
          };
          expired.push(next);
          return next;
        }
        return event;
      })
    }));
    for (const event of expired) this.resolveEvent(event.eventId, { accepted: false, errorCode: 'client_offline' });
    return expired;
  }

  async close() {
    await this.handler?.close?.();
    this.handler = null;
    this.nodeHandler = null;
    this.server = null;
  }
}

export function createRoleMcpService(options) {
  return new RoleMcpService(options);
}

export { OPERATIONS, validateArguments };
