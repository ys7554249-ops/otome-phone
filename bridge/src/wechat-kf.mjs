import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID
} from 'node:crypto';
import {
  createRequestId,
  publicError,
  sendError,
} from './http.mjs';

const CALLBACK_SIGNATURE_ALGORITHM = 'sha1';
const MAX_CALLBACK_BODY_BYTES = 256 * 1024;
const MAX_SYNC_PAGES = 100;
const MESSAGE_INDEX_LIMIT = 2000;
const DEFAULT_EVENT_TTL_MS = 24 * 60 * 60 * 1000;
const WECHAT_API_TIMEOUT_MS = 15_000;
const MAX_RETRIEVAL_ATTEMPTS = 5;

export class WeChatCallbackError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'WeChatCallbackError';
    this.code = code;
    this.statusCode = statusCode;
    this.expose = true;
    this.retryable = false;
  }
}

export class WeChatProviderError extends Error {
  constructor(code, message, retryable = true) {
    super(message);
    this.name = 'WeChatProviderError';
    this.code = code;
    this.retryable = retryable;
  }
}

function normalizeEncodingAesKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=?$/.test(value)) {
    throw new WeChatCallbackError('wechat_callback_config', 'Encoding AES key is invalid');
  }
  const key = Buffer.from(`${value}=`, 'base64');
  if (key.length !== 32) {
    throw new WeChatCallbackError('wechat_callback_config', 'Encoding AES key must decode to 32 bytes');
  }
  return key;
}

function signature(...parts) {
  const sorted = parts.map((part) => String(part)).sort();
  return createHash(CALLBACK_SIGNATURE_ALGORITHM).update(sorted.join('')).digest('hex');
}

export function hashSorted(...parts) {
  return signature(...parts);
}

export function verifyCallbackSignature({ token, timestamp, nonce, encrypted, signature: actual }) {
  if (!token || !timestamp || !nonce || !encrypted || !actual) return false;
  const expected = signature(String(token), String(timestamp), String(nonce), String(encrypted));
  return expected.length === String(actual).length && expected === String(actual);
}

export function decryptCallbackPayload(encodingAesKey, encrypted) {
  const key = normalizeEncodingAesKey(encodingAesKey);
  const encryptedBuffer = Buffer.from(String(encrypted || ''), 'base64');
  if (!encryptedBuffer.length || encryptedBuffer.length % 16 !== 0 || encryptedBuffer.length < 32) {
    throw new WeChatCallbackError('wechat_decryption_failed', 'Encrypted callback payload is invalid');
  }

  try {
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
    decipher.setAutoPadding(false);
    const plain = Buffer.concat([decipher.update(encryptedBuffer), decipher.final()]);
    const pad = plain[plain.length - 1];
    if (pad < 1 || pad > 32 || pad > plain.length) {
      throw new Error('Invalid PKCS padding');
    }
    const unpadded = plain.subarray(0, plain.length - pad);
    if (unpadded.length < 20) throw new Error('Decrypted payload is too short');
    const messageLength = unpadded.readUInt32BE(16);
    const messageEnd = 20 + messageLength;
    if (messageEnd > unpadded.length) throw new Error('Invalid message length');
    const xml = unpadded.subarray(20, messageEnd).toString('utf8');
    return {
      xml,
      receiveId: unpadded.subarray(messageEnd).toString('utf8')
    };
  } catch (error) {
    if (error instanceof WeChatCallbackError) throw error;
    throw new WeChatCallbackError('wechat_decryption_failed', 'Unable to decrypt callback payload');
  }
}

export function encryptCallbackPayload(encodingAesKey, message, receiveId = '') {
  const key = normalizeEncodingAesKey(encodingAesKey);
  const messageBuffer = Buffer.from(String(message), 'utf8');
  const receiveBuffer = Buffer.from(String(receiveId), 'utf8');
  const random = randomBytes(16);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(messageBuffer.length, 0);
  const raw = Buffer.concat([random, length, messageBuffer, receiveBuffer]);
  const padLength = raw.length % 32 === 0 ? 32 : 32 - (raw.length % 32);
  const padded = Buffer.concat([raw, Buffer.alloc(padLength, padLength)]);
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
}

function xmlText(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>|<${tag}>([\\s\\S]*?)</${tag}>`));
  return match ? (match[1] ?? match[2] ?? '').trim() : '';
}

export function parseCallbackXml(xml) {
  const value = String(xml || '');
  const event = {
    toUserName: xmlText(value, 'ToUserName'),
    fromUserName: xmlText(value, 'FromUserName'),
    createTime: Number(xmlText(value, 'CreateTime')) || 0,
    msgType: xmlText(value, 'MsgType'),
    event: xmlText(value, 'Event'),
    eventKey: xmlText(value, 'EventKey'),
    token: xmlText(value, 'Token'),
    openKfId: xmlText(value, 'OpenKfId'),
    externalUserId: xmlText(value, 'ExternalUserID') || xmlText(value, 'ExternalUserId') || xmlText(value, 'FromUserName')
  };
  return event;
}

function normalizeMessage(raw, openKfId) {
  const providerMessageId = String(raw?.msgid || raw?.msgId || raw?.messageId || '').trim();
  const externalUserId = String(raw?.external_userid || raw?.externalUserId || raw?.from_userid || '').trim();
  if (!providerMessageId || !externalUserId) return null;
  const rawType = String(raw?.msgtype || raw?.msgType || raw?.type || '').trim().toLowerCase();
  const type = rawType === 'text' ? 'text' : 'unsupported';
  return {
    provider: 'wechat-kf',
    openKfId,
    externalUserId,
    providerMessageId,
    receivedAt: Number(raw?.send_time || raw?.sendTime || raw?.create_time || raw?.createTime) * 1000 || Date.now(),
    type,
    text: type === 'text' ? String(raw?.text?.content ?? raw?.content ?? '') : '',
    rawType,
    origin: Number(raw?.origin) || 0
  };
}

function readRequestBody(request, limit = MAX_CALLBACK_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(new WeChatCallbackError('payload_too_large', 'Callback payload is too large', 413));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', () => reject(new WeChatCallbackError('bad_request', 'Unable to read callback payload', 400)));
  });
}

async function fetchJson(fetchImpl, url, options = {}) {
  const response = await fetchImpl(url, {
    ...options,
    signal: options.signal || AbortSignal.timeout(options.timeoutMs || WECHAT_API_TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new WeChatProviderError(
      response.status === 429 || response.status >= 500 ? 'wechat_unavailable' : 'wechat_rejected',
      `WeChat API request failed with HTTP ${response.status}`,
      response.status === 429 || response.status >= 500
    );
  }
  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch (error) {
    throw new WeChatProviderError('wechat_invalid_response', 'WeChat API returned invalid JSON', true);
  }
  return payload;
}

export class WeChatKfService {
  constructor({
    store,
    config,
    fetchImpl = fetch,
    now = Date.now,
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout,
    eventTtlMs = DEFAULT_EVENT_TTL_MS,
    onMessageNormalized = null,
    logger = console
  }) {
    if (!store) throw new TypeError('store is required');
    if (!config) throw new TypeError('config is required');
    this.store = store;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;
    this.eventTtlMs = eventTtlMs;
    this.onMessageNormalized = onMessageNormalized;
    this.logger = logger;
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    this.syncInFlight = Promise.resolve();
    this.retryTimer = null;
    this.closed = false;
  }

  wechatConfig() {
    return this.config.secrets.wechatKf;
  }

  isConfigured() {
    const wechat = this.wechatConfig();
    return Boolean(wechat.corpId && wechat.corpSecret && wechat.token && wechat.encodingAesKey && wechat.openKfId);
  }

  async handleCallback(request, response, url) {
    const requestId = createRequestId();
    const wechat = this.wechatConfig();
    if (!this.isConfigured()) {
      sendError(response, {
        statusCode: 503,
        code: 'wechat_not_configured',
        message: 'WeChat customer service is not configured',
        retryable: true,
        requestId
      });
      return;
    }

    if (request.method === 'GET') {
      const ok = verifyCallbackSignature({
        token: wechat.token,
        timestamp: url.searchParams.get('timestamp'),
        nonce: url.searchParams.get('nonce'),
        encrypted: url.searchParams.get('echostr'),
        signature: url.searchParams.get('msg_signature') || url.searchParams.get('signature')
      });
      if (!ok) {
        sendError(response, {
          statusCode: 403,
          code: 'callback_signature_invalid',
          message: 'Callback signature verification failed',
          retryable: false,
          requestId
        });
        return;
      }
      try {
        const decrypted = decryptCallbackPayload(wechat.encodingAesKey, url.searchParams.get('echostr'));
        if (decrypted.receiveId && decrypted.receiveId !== wechat.corpId) {
          throw new WeChatCallbackError('callback_receiver_invalid', 'Callback receiver does not match configuration', 403);
        }
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        response.end(decrypted.xml);
      } catch (error) {
        sendError(response, {
          ...publicError(error),
          requestId
        });
      }
      return;
    }

    if (request.method !== 'POST') {
      sendError(response, {
        statusCode: 405,
        code: 'method_not_allowed',
        message: 'Method not allowed',
        retryable: false,
        requestId
      });
      return;
    }

    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
      return;
    }
    const encrypted = xmlText(body, 'Encrypt');
    const ok = verifyCallbackSignature({
      token: wechat.token,
      timestamp: url.searchParams.get('timestamp'),
      nonce: url.searchParams.get('nonce'),
      encrypted,
      signature: url.searchParams.get('msg_signature') || url.searchParams.get('signature')
    });
    if (!ok) {
      sendError(response, {
        statusCode: 403,
        code: 'callback_signature_invalid',
        message: 'Callback signature verification failed',
        retryable: false,
        requestId
      });
      return;
    }

    let decrypted;
    try {
      decrypted = decryptCallbackPayload(wechat.encodingAesKey, encrypted);
      if (decrypted.receiveId && decrypted.receiveId !== wechat.corpId) {
        throw new WeChatCallbackError('callback_receiver_invalid', 'Callback receiver does not match configuration', 403);
      }
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
      return;
    }

    const event = parseCallbackXml(decrypted.xml);
    if (event.toUserName && event.toUserName !== wechat.corpId) {
      sendError(response, {
        statusCode: 403,
        code: 'wechat_corporation_not_allowed',
        message: 'Callback corporation is not configured',
        retryable: false,
        requestId
      });
      return;
    }
    if (event.openKfId && event.openKfId !== wechat.openKfId) {
      sendError(response, {
        statusCode: 403,
        code: 'wechat_account_not_allowed',
        message: 'Callback account is not configured',
        retryable: false,
        requestId
      });
      return;
    }
    if (event.event !== 'kf_msg_or_event' && event.msgType !== 'event') {
      sendError(response, {
        statusCode: 400,
        code: 'callback_event_invalid',
        message: 'Callback event is not supported',
        retryable: false,
        requestId
      });
      return;
    }

    let eventId;
    try {
      eventId = await this.enqueueRetrievalEvent(event, requestId);
    } catch (error) {
      sendError(response, { ...publicError(error), requestId });
      return;
    }

    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    response.end('success');
    this.scheduleSync(eventId);
  }

  async enqueueRetrievalEvent(event, requestId) {
    const now = Number(this.now());
    const idempotencyKey = `wechat-callback:${event.openKfId || this.wechatConfig().openKfId}:${event.token || requestId}`;
    let eventId = '';
    await this.store.update('inbox', (data) => {
      const existing = data.events.find((item) => item.idempotencyKey === idempotencyKey);
      if (existing) {
        eventId = existing.eventId;
        return data;
      }
      eventId = `evt_${randomUUID()}`;
      return {
        ...data,
        events: [
          ...data.events,
          {
            eventId,
            kind: 'wechat-retrieval',
            idempotencyKey,
            state: 'queued',
            attempts: 0,
            nextAttemptAt: now,
            expiresAt: now + this.eventTtlMs,
            payload: {
              openKfId: event.openKfId || this.wechatConfig().openKfId,
              token: event.token || '',
              createTime: event.createTime || 0,
              source: 'callback'
            },
            createdAt: now,
            updatedAt: now
          }
        ]
      };
    });
    return eventId;
  }

  scheduleSync(eventId = '', delayMs = 0) {
    if (delayMs > 0) {
      if (this.retryTimer || this.closed) return;
      this.retryTimer = this.setTimeoutImpl(() => {
        this.retryTimer = null;
        this.scheduleSync(eventId, 0);
      }, delayMs);
      return;
    }
    this.syncInFlight = this.syncInFlight
      .catch(() => {})
      .then(async () => {
        if (this.closed) return;
        try {
          await this.syncMessages();
          if (eventId) {
            await this.markRetrievalEvent(eventId, 'acknowledged');
            await this.drainRetrievalEvents();
          }
        } catch (error) {
          this.logger.error?.(`WeChat sync failed: ${error.code || 'unknown'}`);
          if (eventId) {
            const attempts = Number((await this.store.read('inbox')).events.find((event) => event.eventId === eventId)?.attempts || 0);
            const retryable = error instanceof WeChatProviderError ? error.retryable : true;
            const scheduleRetry = retryable && attempts + 1 < MAX_RETRIEVAL_ATTEMPTS;
            await this.markRetrievalEvent(
              eventId,
              scheduleRetry ? 'queued' : 'failed',
              error.code || 'wechat_sync_failed',
              retryable
            );
            if (scheduleRetry) await this.scheduleRetry(eventId);
          }
        }
      });
  }

  async close() {
    this.closed = true;
    if (this.retryTimer) {
      this.clearTimeoutImpl(this.retryTimer);
      this.retryTimer = null;
    }
    await this.syncInFlight.catch(() => {});
  }

  async getAccessToken(forceRefresh = false) {
    const wechat = this.wechatConfig();
    const now = Number(this.now());
    if (!forceRefresh && this.accessToken && now < this.accessTokenExpiresAt - 60_000) {
      return this.accessToken;
    }
    const endpoint = new URL('/cgi-bin/gettoken', this.config.wechatApiBaseUrl);
    endpoint.searchParams.set('corpid', wechat.corpId);
    endpoint.searchParams.set('corpsecret', wechat.corpSecret);
    try {
      const payload = await fetchJson(this.fetchImpl, endpoint, { timeoutMs: WECHAT_API_TIMEOUT_MS });
      const token = String(payload.access_token || '').trim();
      if (!token || Number(payload.errcode || 0) !== 0) {
        throw new WeChatProviderError(
          'wechat_token_rejected',
          'WeChat access token request was rejected',
          [40001, 40013, 42001].includes(Number(payload.errcode))
        );
      }
      const expiresIn = Number(payload.expires_in || 7200);
      if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
        throw new WeChatProviderError('wechat_token_rejected', 'WeChat access token response is invalid', true);
      }
      this.accessToken = token;
      this.accessTokenExpiresAt = now + expiresIn * 1000;
      return token;
    } catch (error) {
      if (error instanceof WeChatProviderError) throw error;
      throw new WeChatProviderError('wechat_token_unavailable', 'Unable to obtain WeChat access token', true);
    }
  }

  async syncMessages({ cursor = null } = {}) {
    if (!this.isConfigured()) {
      throw new WeChatProviderError('wechat_not_configured', 'WeChat customer service is not configured', false);
    }
    let syncCursor = cursor;
    if (syncCursor === null) {
      syncCursor = (await this.store.read('wechat')).cursor || '';
    }

    for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
      const accessToken = await this.getAccessToken();
      const endpoint = new URL('/cgi-bin/kf/sync_msg', this.config.wechatApiBaseUrl);
      endpoint.searchParams.set('access_token', accessToken);
      let payload;
      try {
        payload = await fetchJson(this.fetchImpl, endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            cursor: syncCursor || '',
            token: this.wechatConfig().token,
            open_kfid: this.wechatConfig().openKfId,
            limit: 1000
          }),
          timeoutMs: WECHAT_API_TIMEOUT_MS
        });
      } catch (error) {
        if (error instanceof WeChatProviderError && error.retryable === false) {
          this.accessToken = null;
          this.accessTokenExpiresAt = 0;
        }
        throw error;
      }
      if (Number(payload.errcode || 0) !== 0) {
        throw new WeChatProviderError(
          Number(payload.errcode) === 42001 ? 'wechat_token_rejected' : 'wechat_sync_failed',
          'WeChat message retrieval failed',
          Number(payload.errcode) === 42001
        );
      }
      const messages = Array.isArray(payload.msg_list) ? payload.msg_list : [];
      const nextCursor = String(payload.next_cursor ?? '');
      const normalized = messages
        .map((message) => normalizeMessage(message, String(message.open_kfid || this.wechatConfig().openKfId)))
        .filter(Boolean);
      await this.persistRetrievedPage(normalized, nextCursor);
      if (!payload.has_more) break;
      syncCursor = nextCursor;
    }
  }

  async persistRetrievedPage(messages, nextCursor) {
    const now = Number(this.now());
    const wechat = await this.store.read('wechat');
    const seen = new Set(wechat.seenMessageIds || []);
    const unseen = [];
    for (const message of messages) {
      if (seen.has(message.providerMessageId)) continue;
      seen.add(message.providerMessageId);
      unseen.push(message);
    }

    if (this.onMessageNormalized) {
      for (const message of unseen) {
        await this.onMessageNormalized(message);
      }
    } else if (unseen.length) {
      await this.store.update('inbox', (data) => {
        const events = [...data.events];
        const providerMessageIndex = { ...(data.providerMessageIndex || {}) };
        for (const message of unseen) {
          const existingEventId = providerMessageIndex[message.providerMessageId];
          if (existingEventId && events.some((event) => event.eventId === existingEventId)) continue;
          const eventId = `evt_${randomUUID()}`;
          events.push({
            eventId,
            kind: 'wechat-inbound',
            idempotencyKey: `wechat-kf:${message.openKfId}:${message.externalUserId}:${message.providerMessageId}`,
            state: 'queued',
            attempts: 0,
            nextAttemptAt: now,
            expiresAt: now + this.eventTtlMs,
            payload: message,
            createdAt: now,
            updatedAt: now
          });
          providerMessageIndex[message.providerMessageId] = eventId;
        }
        const entries = Object.entries(providerMessageIndex).slice(-MESSAGE_INDEX_LIMIT);
        return { ...data, events, providerMessageIndex: Object.fromEntries(entries) };
      });
    }

    for (const message of unseen) {
      await this.store.update('wechat', (data) => ({
        ...data,
        seenMessageIds: data.seenMessageIds.includes(message.providerMessageId)
          ? data.seenMessageIds
          : [...data.seenMessageIds, message.providerMessageId]
      }));
    }
    await this.store.update('wechat', (data) => ({
      ...data,
      cursor: nextCursor
    }));
    return unseen.length > 0;
  }

  async markRetrievalEvent(eventId, state, errorCode = null, retryable = false) {
    const now = Number(this.now());
    await this.store.update('inbox', (data) => ({
      ...data,
      events: data.events.map((event) => event.eventId === eventId
        ? {
          ...event,
          state,
          attempts: event.attempts + 1,
          lastErrorCode: errorCode,
          retryable,
          updatedAt: now,
          completedAt: state === 'acknowledged' || state === 'failed' ? now : null
        }
        : event)
    }));
  }

  async drainRetrievalEvents() {
    for (let count = 0; count < 20; count += 1) {
      const inbox = await this.store.read('inbox');
      const next = inbox.events.find((event) =>
        event.kind === 'wechat-retrieval' &&
        event.state === 'queued' &&
        Number(event.nextAttemptAt || 0) <= Number(this.now()));
      if (!next) return;
      try {
        await this.syncMessages();
        await this.markRetrievalEvent(next.eventId, 'acknowledged');
      } catch (error) {
        const retryable = error instanceof WeChatProviderError ? error.retryable : true;
        const scheduleRetry = retryable && next.attempts + 1 < MAX_RETRIEVAL_ATTEMPTS;
        await this.markRetrievalEvent(
          next.eventId,
          scheduleRetry ? 'queued' : 'failed',
          error.code || 'wechat_sync_failed',
          retryable
        );
        if (scheduleRetry) await this.scheduleRetry(next.eventId);
        return;
      }
    }
  }

  async scheduleRetry(eventId) {
    if (this.closed || this.retryTimer) return;
    const inbox = await this.store.read('inbox');
    const event = inbox.events.find((item) => item.eventId === eventId);
    if (!event || event.state !== 'queued') return;
    const delayMs = Math.min(60_000, 1_000 * (2 ** Math.min(event.attempts || 0, 6)));
    await this.store.update('inbox', (data) => ({
      ...data,
      events: data.events.map((item) => item.eventId === eventId
        ? { ...item, nextAttemptAt: Number(this.now()) + delayMs }
        : item)
    }));
    if (!this.closed && !this.retryTimer) this.scheduleSync(eventId, delayMs);
  }

  async retryFailed(eventId) {
    const now = Number(this.now());
    let queued;
    await this.store.update('inbox', (data) => {
      const event = data.events.find((item) => item.eventId === eventId && item.kind === 'wechat-retrieval');
      if (!event) throw new WeChatProviderError('retrieval_not_found', 'Retrieval event was not found', false);
      if (event.state !== 'failed' || event.retryable !== true || Number(event.expiresAt || 0) <= now) {
        throw new WeChatProviderError('retrieval_not_retryable', 'Retrieval event is not retryable', false);
      }
      queued = { ...event, state: 'queued', nextAttemptAt: now, retryable: true, updatedAt: now };
      return { ...data, events: data.events.map((item) => item.eventId === eventId ? queued : item) };
    });
    this.scheduleSync(eventId);
    return queued;
  }
}

export function createWeChatKfHandler(service) {
  return (request, response, url) => service.handleCallback(request, response, url);
}
