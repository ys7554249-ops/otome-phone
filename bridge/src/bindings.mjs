import { createHash, randomInt, randomUUID } from 'node:crypto';

const DAY_MS = 24 * 60 * 60 * 1000;
const TERMINAL_EVENT_STATES = new Set(['acknowledged', 'failed', 'expired']);

export class BindingError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'BindingError';
    this.code = code;
    this.statusCode = statusCode;
    this.expose = true;
    this.retryable = false;
  }
}

function bindingSecret(config) {
  return config?.bindingSecret || config?.secrets?.clientToken || 'local-binding-secret';
}

export function normalizeRoleScope(scope) {
  const input = scope && typeof scope === 'object' ? scope : {};
  const characterId = String(input.characterId || '').trim();
  const personaId = String(input.personaId || '').trim();
  const greeting = Number(input.greeting);
  if (!characterId || characterId.length > 200) {
    throw new BindingError('invalid_role_scope', 'characterId is required');
  }
  if (personaId.length > 200 || (input.personaId != null && !personaId)) {
    throw new BindingError('invalid_role_scope', 'personaId must be a non-empty string when provided');
  }
  if (!Number.isInteger(greeting) || greeting < 0) {
    throw new BindingError('invalid_role_scope', 'greeting must be a non-negative integer');
  }
  return { characterId, personaId, greeting };
}

export function hashBindingCode(code, config) {
  return createHash('sha256')
    .update(`${bindingSecret(config)}:${String(code || '').trim()}`)
    .digest('hex');
}

function createCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function staticPolicy(config) {
  return {
    policy: String(config?.wechatUnboundPolicy || 'ignore').trim().toLowerCase(),
    text: String(config?.wechatUnboundText || '').trim(),
    unsupportedText: String(config?.wechatUnsupportedText || '').trim()
  };
}

export class BindingService {
  constructor({ store, config, now = Date.now }) {
    if (!store) throw new TypeError('store is required');
    if (!config) throw new TypeError('config is required');
    this.store = store;
    this.config = config;
    this.now = now;
    this.turnLocks = new Map();
  }

  async createBindingCode({ roleScope, expiresInMs } = {}) {
    const scope = normalizeRoleScope(roleScope);
    const now = Number(this.now());
    const configuredTtl = Number(this.config.bindingCodeTtlMs || 5 * 60 * 1000);
    const requestedTtl = Number(expiresInMs);
    const ttl = Number.isFinite(requestedTtl) && requestedTtl > 0
      ? Math.min(requestedTtl, configuredTtl)
      : configuredTtl;
    let code = '';
    let expiresAt = now + ttl;

    await this.store.update('bindings', (data) => {
      const active = data.usedCodes.filter((item) => item.expiresAt > now);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        code = createCode();
        const codeHash = hashBindingCode(code, this.config);
        if (!active.some((item) => item.codeHash === codeHash)) {
          active.push({
            codeHash,
            roleScope: scope,
            createdAt: now,
            expiresAt
          });
          break;
        }
        code = '';
      }
      if (!code) {
        throw new BindingError('binding_code_generation_failed', 'Unable to allocate a unique binding code', 503);
      }
      return { ...data, usedCodes: active };
    });

    return { code, expiresAt, roleScope: scope };
  }

  async resolveOutboundBinding({ bindingId, openKfId, externalUserId } = {}) {
    const data = await this.store.read('bindings');
    const binding = bindingId
      ? data.bindings.find((item) => item.bindingId === bindingId)
      : data.bindings.find((item) =>
        !item.revokedAt &&
        item.openKfId === openKfId &&
        item.externalUserId === externalUserId);
    if (!binding || binding.revokedAt) {
      throw new BindingError('binding_not_found', 'Active binding was not found', 404);
    }
    if (bindingId && openKfId && binding.openKfId !== openKfId) {
      throw new BindingError('binding_scope_mismatch', 'Binding does not belong to this WeChat account', 403);
    }
    if (bindingId && externalUserId && binding.externalUserId !== externalUserId) {
      throw new BindingError('binding_scope_mismatch', 'Binding does not belong to this external user', 403);
    }
    return binding;
  }

  async revokeBinding(bindingId) {
    const now = Number(this.now());
    let result = null;
    await this.store.update('bindings', (data) => ({
      ...data,
      bindings: data.bindings.map((binding) => {
        if (binding.bindingId !== bindingId) return binding;
        result = { ...binding, revokedAt: binding.revokedAt || now };
        return result;
      })
    }));
    if (!result) throw new BindingError('binding_not_found', 'Binding was not found', 404);
    return result;
  }

  async listBindings() {
    const data = await this.store.read('bindings');
    const wechat = await this.store.read('wechat');
    return data.bindings
      .map((binding) => {
        const latest = wechat.outbound
          .filter((item) => item.bindingId === binding.bindingId)
          .slice(-1)[0];
        return {
          ...binding,
          latestDelivery: latest
            ? {
              outboundId: latest.outboundId,
              state: latest.state,
              errorCode: latest.errorCode || null,
              updatedAt: latest.updatedAt || latest.createdAt || null
            }
            : null
        };
      })
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  async consumeBindingCode({ code, openKfId, externalUserId } = {}) {
    const normalizedCode = String(code || '').trim();
    if (!normalizedCode || !openKfId || !externalUserId) return null;
    const now = Number(this.now());
    const codeHash = hashBindingCode(normalizedCode, this.config);
    let outcome = null;

    await this.store.update('bindings', (data) => {
      const candidate = data.usedCodes.find((item) => item.codeHash === codeHash);
      if (!candidate) return data;
      if (candidate.expiresAt <= now) {
        outcome = { status: 'expired', binding: null };
        const existing = data.bindings.find((item) =>
          !item.revokedAt &&
          item.openKfId === String(openKfId) &&
          item.externalUserId === String(externalUserId));
        if (existing) outcome.binding = existing;
        return data;
      }

      const previous = data.bindings.find((item) =>
        !item.revokedAt &&
        item.openKfId === openKfId &&
        item.externalUserId === externalUserId);
      const sameScope = previous &&
        previous.roleScope.characterId === candidate.roleScope.characterId &&
        previous.roleScope.personaId === candidate.roleScope.personaId &&
        previous.roleScope.greeting === candidate.roleScope.greeting;
      const usedCodes = data.usedCodes.filter((item) => item !== candidate);

      if (previous && !sameScope) {
        outcome = { status: 'scope_mismatch', binding: previous };
        return data;
      }
      if (previous) {
        outcome = { status: 'already_bound', binding: previous };
        return data;
      }

      usedCodes.push({
        ...candidate,
        usedAt: now,
        openKfId,
        externalUserId
      });

      const binding = {
        bindingId: `bind_${randomUUID()}`,
        openKfId: String(openKfId),
        externalUserId: String(externalUserId),
        roleScope: normalizeRoleScope(candidate.roleScope),
        createdAt: now,
        revokedAt: null
      };
      outcome = { status: 'bound', binding };
      return {
        ...data,
        bindings: [...data.bindings.filter((item) => item.revokedAt), binding],
        usedCodes
      };
    });

    if (outcome?.binding) {
      const action = outcome.status === 'bound'
        ? 'created'
        : outcome.status === 'expired'
          ? 'expired'
          : 'rejected';
      await this.appendInboxEvent({
        kind: 'binding.changed',
        idempotencyKey: `binding-changed:${outcome.binding.bindingId}:${action}:${now}`,
        expiresAt: now + DAY_MS,
        payload: { bindingId: outcome.binding.bindingId, action }
      });
    }
    return outcome;
  }

  async appendInboxEvent({ kind, idempotencyKey, payload, expiresAt }) {
    const now = Number(this.now());
    await this.store.update('inbox', (data) => {
      if (data.events.some((event) => event.idempotencyKey === idempotencyKey)) return data;
      return {
        ...data,
        events: [
          ...data.events,
          {
            eventId: kind === 'binding.changed' ? `bind_${randomUUID()}` : `evt_${randomUUID()}`,
            kind,
            idempotencyKey,
            state: 'queued',
            attempts: 0,
            nextAttemptAt: now,
            expiresAt: expiresAt || now + DAY_MS,
            payload,
            createdAt: now,
            updatedAt: now
          }
        ]
      };
    });
  }

  async routeInbound(message) {
    const now = Number(this.now());
    const data = await this.store.read('bindings');
    const binding = data.bindings.find((item) =>
      !item.revokedAt &&
      item.openKfId === message.openKfId &&
      item.externalUserId === message.externalUserId);

    if (message.type === 'text') {
      const consumed = await this.consumeBindingCode({
        code: message.text,
        openKfId: message.openKfId,
        externalUserId: message.externalUserId
      });
      if (consumed?.status === 'bound') {
        return { action: 'binding' };
      }
      if (consumed?.status === 'already_bound' || consumed?.status === 'scope_mismatch') {
        return this.enqueueStaticReply(binding || consumed.binding, message, 'binding_rejected');
      }
      if (consumed?.status === 'expired') {
        return { action: 'binding_rejected', reason: 'expired', binding };
      }
    }

    if (!binding) {
      const policy = staticPolicy(this.config);
      if (policy.policy === 'reply' && policy.text) {
        await this.appendInboxEvent({
          kind: 'wechat-static-reply',
          idempotencyKey: `wechat-unbound:${message.openKfId}:${message.externalUserId}:${message.providerMessageId}`,
          expiresAt: now + DAY_MS,
          payload: {
            inputMessageId: message.providerMessageId,
            openKfId: message.openKfId,
            externalUserId: message.externalUserId,
            text: policy.text,
            reason: 'unbound'
          }
        });
        return { action: 'static_reply', text: policy.text };
      }
      return { action: 'ignored' };
    }

    if (message.type !== 'text') {
      const policy = staticPolicy(this.config);
      if (!policy.unsupportedText) return { action: 'unsupported_ignored', binding };
      return this.enqueueStaticReply(binding, message, 'unsupported');
    }

    const eventId = await this.appendInboundEvent(binding, message);
    return { action: 'queued', eventId, binding };
  }

  async enqueueStaticReply(binding, message, reason) {
    const now = Number(this.now());
    const policy = staticPolicy(this.config);
    const fallback = reason === 'binding_rejected'
      ? (policy.unsupportedText || policy.text)
      : policy.unsupportedText;
    if (!fallback) return { action: reason === 'binding_rejected' ? 'binding_rejected' : 'unsupported_ignored', binding };
    await this.appendInboxEvent({
      kind: 'wechat-static-reply',
      idempotencyKey: `wechat-static:${reason}:${message.openKfId}:${message.externalUserId}:${message.providerMessageId}`,
      expiresAt: now + DAY_MS,
      payload: {
        inputMessageId: message.providerMessageId,
        openKfId: message.openKfId,
        externalUserId: message.externalUserId,
        text: fallback,
        reason
      }
    });
    return { action: 'static_reply', text: fallback, binding };
  }

  async appendInboundEvent(binding, message) {
    const now = Number(this.now());
    const receivedAt = Number(message.receivedAt) || now;
    const idempotencyKey = message.idempotencyKey ||
      `wechat-kf:${message.openKfId}:${message.externalUserId}:${message.providerMessageId}`;
    let eventId = '';
    await this.store.update('inbox', (data) => {
      if (data.events.some((event) => event.idempotencyKey === idempotencyKey)) return data;
      eventId = `evt_${randomUUID()}`;
      return {
        ...data,
        events: [
          ...data.events,
          {
            eventId,
            kind: 'wechat-inbound',
            idempotencyKey,
            state: 'queued',
            attempts: 0,
            nextAttemptAt: now,
            expiresAt: now + DAY_MS,
            payload: {
              ...message,
              bindingId: binding.bindingId,
              roleScope: binding.roleScope,
              outboundDeadline: receivedAt + 48 * 60 * 60 * 1000,
              roleTurnExpiresAt: now + Number(this.config.roleTurnTimeoutMs || 5 * 60 * 1000),
              activeTurnAt: this.turnLocks.get(binding.bindingId) || null
            },
            createdAt: now,
            updatedAt: now
          }
        ]
      };
    });
    return eventId;
  }

  async withConversationTurn({ bindingId, run, releaseOnError = false }) {
    const now = Number(this.now());
    const active = this.turnLocks.get(bindingId);
    if (active && active.expiresAt > now) {
      throw new BindingError('role_turn_busy', 'A role turn is already active for this conversation', 409);
    }
    this.turnLocks.set(bindingId, { startedAt: now, expiresAt: now + Number(this.config.roleTurnTimeoutMs || 300_000) });
    try {
      return await run();
    } catch (error) {
      if (releaseOnError) this.turnLocks.delete(bindingId);
      throw error;
    }
  }

  releaseConversationTurn(bindingId) {
    this.turnLocks.delete(bindingId);
  }

  async acknowledgeEvent({ eventId, idempotencyKey, result } = {}) {
    const now = Number(this.now());
    if (!eventId || !result || typeof result.accepted !== 'boolean') {
      throw new BindingError('invalid_acknowledgement', 'eventId and accepted result are required');
    }
    let storedEvent = null;
    let replayed = false;
    await this.store.update('inbox', (data) => ({
      ...data,
      events: data.events.map((event) => {
        if (event.eventId !== eventId) return event;
        if (event.acknowledgement) {
          storedEvent = event.acknowledgement;
          replayed = true;
          return event;
        }
        if (TERMINAL_EVENT_STATES.has(event.state)) {
          storedEvent = event.acknowledgement || { accepted: event.state === 'acknowledged', eventId };
          return event;
        }
        const accepted = Boolean(result.accepted);
        storedEvent = { ...result, eventId, idempotencyKey: idempotencyKey || event.idempotencyKey };
        return {
          ...event,
          idempotencyKey: idempotencyKey || event.idempotencyKey,
          state: accepted ? 'acknowledged' : 'failed',
          acknowledgement: storedEvent,
          attempts: (event.attempts || 0) + 1,
          lastErrorCode: accepted ? null : (result.errorCode || 'local_rejected'),
          updatedAt: now,
          completedAt: accepted ? now : now
        };
      })
    }));
    if (!storedEvent) {
      throw new BindingError('event_not_found', 'Inbox event was not found', 404);
    }
    return { event: storedEvent, replayed };
  }

  async claimNextConversationEvent({ openKfId, externalUserId, bindingId } = {}) {
    const now = Number(this.now());
    const inbox = await this.store.read('inbox');
    const pending = inbox.events.filter((event) =>
      event.kind === 'wechat-inbound' &&
      event.state === 'queued' &&
      event.expiresAt > now &&
      event.payload?.openKfId === openKfId &&
      event.payload?.externalUserId === externalUserId &&
      (!bindingId || event.payload?.bindingId === bindingId));
    if (!pending.length) return null;
    pending.sort((left, right) => Number(left.payload?.receivedAt || left.createdAt) - Number(right.payload?.receivedAt || right.createdAt));
    return pending[0];
  }

  async acknowledgeNextConversationEvent({ openKfId, externalUserId } = {}) {
    const inbox = await this.store.read('inbox');
    const now = Number(this.now());
    const pending = inbox.events
      .filter((event) =>
        event.kind === 'wechat-inbound' &&
        event.state === 'queued' &&
        event.expiresAt > now &&
        event.payload?.openKfId === openKfId &&
        event.payload?.externalUserId === externalUserId)
      .sort((left, right) =>
        Number(left.payload?.receivedAt || left.createdAt) -
        Number(right.payload?.receivedAt || right.createdAt));
    if (!pending.length) return null;
    return this.acknowledgeEvent({
      eventId: pending[0].eventId,
      idempotencyKey: pending[0].idempotencyKey,
      result: { accepted: true, localMessageIds: [], outbound: [] }
    });
  }
}

export function createBindingService(options) {
  return new BindingService(options);
}
