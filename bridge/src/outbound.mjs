import { randomUUID } from 'node:crypto';
import { BindingError } from './bindings.mjs';
import { WeChatProviderError } from './wechat-kf.mjs';

const MAX_MESSAGE_BYTES = 2048;
const MAX_ATTEMPTS = 5;
const DELIVERY_WINDOW_MS = 48 * 60 * 60 * 1000;
const QUOTA_EXPIRED_CODES = new Set([95001, 95002, 95004, 95024]);
const TOKEN_EXPIRED_CODES = new Set([40014, 42001]);

function isExpiredCode(code) {
  return QUOTA_EXPIRED_CODES.has(Number(code));
}

export function canRetryOutbound(item, now) {
  if (!Array.isArray(item.parts)) return false;
  const sentParts = Number(item.sentParts || 0);
  return item.state === 'failed' && item.retryable === true && item.deadline > now &&
    sentParts < item.parts.length && (!item.providerMessageId || sentParts > 0);
}

export class OutboundDeliveryService {
  constructor({
    store,
    config,
    bindings,
    wechatKf,
    now = Date.now,
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout,
    logger = console
  }) {
    if (!store || !config || !bindings || !wechatKf) {
      throw new TypeError('store, config, bindings and wechatKf are required');
    }
    this.store = store;
    this.config = config;
    this.bindings = bindings;
    this.wechatKf = wechatKf;
    this.now = now;
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;
    this.logger = logger;
    this.processing = Promise.resolve();
    this.retryTimer = null;
    this.closed = false;
  }

  async enqueueReply(input = {}) {
    const idempotencyKey = String(input.idempotencyKey || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 300) {
      throw new BindingError('idempotency_key_required', 'idempotencyKey is required');
    }
    if (!Array.isArray(input.parts) || input.parts.length === 0) {
      throw new BindingError('invalid_reply', 'parts must contain at least one message');
    }
    const existingData = await this.store.read('wechat');
    const existing = existingData.outbound.find((item) => item.idempotencyKey === idempotencyKey);
    if (existing) return existing;

    const binding = await this.bindings.resolveOutboundBinding({
      bindingId: input.bindingId,
      openKfId: input.openKfId,
      externalUserId: input.externalUserId
    });
    const inbound = typeof input.inboundMessageId === 'string'
      ? await this.findInboundMessage(input.inboundMessageId, binding.bindingId)
      : null;
    if (input.inboundMessageId && !inbound) {
      throw new BindingError('inbound_not_found', 'Inbound message was not found for this binding', 404);
    }
    const parts = input.parts.map((part, index) => normalizePart(part, index));
    if (parts.some((part) => part.type !== 'text')) {
      throw new BindingError('invalid_reply', 'Only text reply parts are supported');
    }
    const now = Number(this.now());
    const createdAt = now;
    const deadline = inbound?.outboundDeadline
      ? Number(inbound.outboundDeadline)
      : createdAt + DELIVERY_WINDOW_MS;
    const outboundId = `out_${randomUUID()}`;
    const record = {
      outboundId,
      idempotencyKey,
      bindingId: binding.bindingId,
      openKfId: binding.openKfId,
      externalUserId: binding.externalUserId,
      inboundMessageId: input.inboundMessageId || null,
      ...(inbound ? { roleScope: inbound.roleScope } : {}),
      localMessageIds: Array.isArray(input.localMessageIds) ? input.localMessageIds.map(String) : [],
      state: 'queued',
      attempts: 0,
      nextAttemptAt: now,
      deadline,
      createdAt,
      updatedAt: now,
      sentAt: null,
      providerMessageId: null,
      errorCode: null,
      parts
    };

    await this.store.update('wechat', (data) => {
      if (data.outbound.some((item) => item.idempotencyKey === idempotencyKey)) return data;
      return { ...data, outbound: [...data.outbound, record] };
    });
    this.schedule();
    const saved = (await this.store.read('wechat')).outbound.find((item) => item.idempotencyKey === idempotencyKey);
    return saved || record;
  }

  async enqueueStaticReply(input = {}) {
    const idempotencyKey = String(input.idempotencyKey || '').trim();
    const text = String(input.text || '').trim();
    const openKfId = String(input.openKfId || '').trim();
    const externalUserId = String(input.externalUserId || '').trim();
    if (!idempotencyKey || !text || !openKfId || !externalUserId) {
      throw new BindingError('invalid_static_reply', 'idempotencyKey, text, openKfId and externalUserId are required');
    }
    const wechat = await this.store.read('wechat');
    const existing = wechat.outbound.find((item) => item.idempotencyKey === idempotencyKey);
    if (existing) return existing;
    const now = Number(this.now());
    const binding = await this.resolveStaticBinding(openKfId, externalUserId);
    const record = {
      outboundId: `out_${randomUUID()}`,
      idempotencyKey,
      bindingId: binding?.bindingId || null,
      openKfId,
      externalUserId,
      inboundMessageId: input.inboundMessageId || null,
      localMessageIds: [],
      state: 'queued',
      attempts: 0,
      nextAttemptAt: now,
      deadline: now + DELIVERY_WINDOW_MS,
      createdAt: now,
      updatedAt: now,
      sentAt: null,
      providerMessageId: null,
      errorCode: null,
      parts: [{ type: 'text', text: normalizePart({ text }, 0).text }]
    };
    await this.store.update('wechat', (data) => {
      if (data.outbound.some((item) => item.idempotencyKey === idempotencyKey)) return data;
      return { ...data, outbound: [...data.outbound, record] };
    });
    this.schedule();
    return (await this.store.read('wechat')).outbound.find((item) => item.idempotencyKey === idempotencyKey) || record;
  }

  async resolveStaticBinding(openKfId, externalUserId) {
    const data = await this.store.read('bindings');
    return data.bindings.find((item) =>
      !item.revokedAt &&
      item.openKfId === openKfId &&
      item.externalUserId === externalUserId) || null;
  }

  async findInboundMessage(messageId, bindingId) {
    const inbox = await this.store.read('inbox');
    return inbox.events.find((event) =>
      event.kind === 'wechat-inbound' &&
      event.payload?.bindingId === bindingId &&
      event.payload?.providerMessageId === messageId)?.payload || null;
  }

  schedule(delayMs = 0) {
    if (this.retryTimer || this.closed) return;
    this.retryTimer = this.setTimeoutImpl(() => {
      this.retryTimer = null;
      this.processQueued().catch((error) => {
        this.logger.error?.(`WeChat outbound processing failed: ${error.code || 'unknown'}`);
      });
    }, delayMs);
  }

  async waitForIdle() {
    await this.processing;
  }

  async processQueued() {
    this.processing = this.processing.catch(() => {}).then(async () => {
      if (this.closed) return;
      const wechat = await this.store.read('wechat');
      const queued = wechat.outbound.filter((item) =>
        item.state === 'queued' && Number(item.nextAttemptAt || 0) <= Number(this.now()));
      for (const item of queued) {
        if (this.closed) return;
        await this.deliver(item);
      }
      const remaining = (await this.store.read('wechat')).outbound.some((item) => item.state === 'queued');
      if (remaining && !this.closed) this.schedule(2_000);
    });
    await this.processing;
  }

  async deliver(item) {
    const now = Number(this.now());
    if (item.deadline <= now) {
      await this.updateOutbound(item.outboundId, {
        state: 'expired',
        errorCode: 'delivery_window_expired',
        updatedAt: now
      });
      return;
    }
    const usage = await this.deliveryUsage(item, now);
    if (usage.count >= 5 || usage.deadline <= now) {
      await this.updateOutbound(item.outboundId, {
        state: 'expired',
        errorCode: 'delivery_quota_exhausted',
        updatedAt: now
      });
      return;
    }
    if (!this.wechatKf.isConfigured()) {
      await this.updateOutbound(item.outboundId, {
        state: 'failed',
        errorCode: 'wechat_not_configured',
        retryable: true,
        updatedAt: now
      });
      return;
    }

    await this.updateOutbound(item.outboundId, {
      state: 'sending',
      attempts: (item.attempts || 0) + 1,
      updatedAt: now
    });

    let partIndex = Number(item.sentParts || 0);
    const retryBase = Number(item.retryBase || 0);
    try {
      for (; partIndex < item.parts.length; partIndex += 1) {
        const part = item.parts[partIndex];
        const sent = await this.sendPart(item, part);
        await this.updateOutbound(item.outboundId, {
          state: partIndex + 1 === item.parts.length ? 'sent' : 'sending',
          sentParts: partIndex + 1,
          providerMessageId: sent.providerMessageId,
          sentText: part.text,
          sentAt: Number(this.now()),
          errorCode: null,
          updatedAt: Number(this.now())
        });
      }
    } catch (error) {
      await this.handleDeliveryError({ ...item, sentParts: partIndex, retryBase }, error);
    }
  }

  async deliveryUsage(item, now) {
    const inbox = await this.store.read('inbox');
    const messages = inbox.events
      .filter((event) =>
        event.kind === 'wechat-inbound' &&
        event.payload?.openKfId === item.openKfId &&
        event.payload?.externalUserId === item.externalUserId)
      .map((event) => ({
        receivedAt: Number(event.payload?.receivedAt || event.createdAt || 0) * (Number(event.payload?.receivedAt) > 1e12 ? 1 : 1000)
      }));
    const latest = messages.filter((message) => message.receivedAt > 0).sort((a, b) => b.receivedAt - a.receivedAt)[0];
    if (!latest) return { count: 0, deadline: now + DELIVERY_WINDOW_MS };
    const wechat = await this.store.read('wechat');
    const count = wechat.outbound.filter((out) =>
      out.openKfId === item.openKfId &&
      out.externalUserId === item.externalUserId &&
      (out.state === 'sent' || out.state === 'sending')).length;
    return {
      count,
      deadline: latest.receivedAt + DELIVERY_WINDOW_MS
    };
  }

  async sendPart(item, part) {
    const token = await this.wechatKf.getAccessToken();
    const endpoint = new URL('/cgi-bin/kf/send_msg', this.config.wechatApiBaseUrl);
    endpoint.searchParams.set('access_token', token);
    const response = await this.wechatKf.fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        touser: item.externalUserId,
        open_kfid: item.openKfId,
        msgtype: 'text',
        text: { content: part.text }
      }),
      signal: AbortSignal.timeout(15_000)
    }).catch(() => {
      throw new WeChatProviderError('wechat_delivery_unconfirmed', 'WeChat reply outcome is unknown', false);
    });
    if (!response.ok) {
      throw new WeChatProviderError(
        response.status === 429 || response.status >= 500 ? 'wechat_unavailable' : 'wechat_rejected',
        `WeChat API request failed with HTTP ${response.status}`,
        response.status === 429 || response.status >= 500
      );
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw new WeChatProviderError('wechat_invalid_response', 'WeChat API returned invalid JSON', false);
    }
    const errcode = Number(payload.errcode || 0);
    const providerMessageId = String(payload.msgid || '').trim();
    if (errcode !== 0 || !providerMessageId) {
      const expired = isExpiredCode(errcode);
      throw new WeChatProviderError(
        expired ? 'wechat_delivery_expired' : TOKEN_EXPIRED_CODES.has(errcode) ? 'wechat_token_rejected' : 'wechat_send_failed',
        'WeChat reply delivery failed',
        !expired && errcode !== 0
      );
    }
    return { providerMessageId };
  }

  async handleDeliveryError(item, error) {
    const now = Number(this.now());
    const code = error?.code || 'wechat_send_failed';
    if (code === 'wechat_token_rejected') {
      this.wechatKf.accessToken = null;
      this.wechatKf.accessTokenExpiresAt = 0;
    }
    if (code === 'wechat_delivery_expired') {
      await this.updateOutbound(item.outboundId, {
        state: 'expired',
        errorCode: code,
        updatedAt: now
      });
      return;
    }
    const attempts = Number(item.attempts || 0) + 1;
    const retryable = error?.retryable === true && code !== 'wechat_delivery_unconfirmed';
    if (retryable && attempts - Number(item.retryBase || 0) < MAX_ATTEMPTS) {
      await this.updateOutbound(item.outboundId, {
        state: 'queued',
        errorCode: code,
        nextAttemptAt: now + Math.min(60_000, 1_000 * (2 ** attempts)),
        updatedAt: now
      });
      return;
    }
    await this.updateOutbound(item.outboundId, {
      state: 'failed',
      retryable,
      errorCode: code,
      updatedAt: now
    });
  }

  async updateOutbound(outboundId, patch) {
    let updated;
    await this.store.update('wechat', (data) => ({
      ...data,
      outbound: data.outbound.map((item) =>
        item.outboundId === outboundId ? (updated = { ...item, ...patch }) : item)
    }));
    if (updated?.inboundMessageId && updated.localMessageIds?.length && ['sent', 'failed', 'expired'].includes(patch.state)) {
      await this.bindings.appendInboxEvent({
        kind: 'wechat.delivery',
        idempotencyKey: `wechat-delivery:${outboundId}:${patch.state}:${updated.attempts}`,
        payload: {
          bindingId: updated.bindingId,
          inboundMessageId: updated.inboundMessageId,
          localMessageIds: updated.localMessageIds,
          roleScope: updated.roleScope,
          state: patch.state
        }
      }).catch((error) => {
        this.logger.error?.(`WeChat delivery receipt persistence failed: ${error.code || 'unknown'}`);
      });
    }
  }

  async retryFailed(outboundId) {
    const now = Number(this.now());
    let queued;
    await this.store.update('wechat', (data) => {
      const item = data.outbound.find((entry) => entry.outboundId === outboundId);
      if (!item) throw new BindingError('outbound_not_found', 'Outbound reply was not found', 404);
      if (item.state === 'sent') {
        throw new BindingError('outbound_already_sent', 'Outbound reply was already accepted by the provider', 409);
      }
      if (item.providerMessageId && Number(item.sentParts || 0) === 0) {
        throw new BindingError('outbound_delivery_unknown', 'Provider outcome is unknown; manual retry could duplicate a reply', 409);
      }
      if (!canRetryOutbound(item, now)) {
        throw new BindingError('outbound_not_retryable', 'Outbound reply is not retryable', 409);
      }
      queued = { ...item, state: 'queued', retryBase: item.attempts, nextAttemptAt: now, updatedAt: now };
      return { ...data, outbound: data.outbound.map((entry) => entry === item ? queued : entry) };
    });
    this.schedule();
    return queued;
  }

  async close() {
    this.closed = true;
    if (this.retryTimer) {
      this.clearTimeoutImpl(this.retryTimer);
      this.retryTimer = null;
    }
    await this.waitForIdle();
  }
}

function normalizePart(part, index) {
  const source = part && typeof part === 'object' ? part : { text: part };
  if (source.type && source.type !== 'text') {
    throw new BindingError('invalid_reply', 'Only text replies are supported');
  }
  const text = String(source.text || '').trim();
  if (!text) throw new BindingError('invalid_reply', `Reply part ${index + 1} is empty`);
  if (Buffer.byteLength(text, 'utf8') > MAX_MESSAGE_BYTES) {
    throw new BindingError('reply_too_long', `Reply part ${index + 1} exceeds 2048 bytes`);
  }
  return { type: 'text', text };
}

export function createOutboundDeliveryService(options) {
  return new OutboundDeliveryService(options);
}
