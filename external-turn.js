(function (root) {
  'use strict';

  const SOURCES = Object.freeze(['wechat-kf', 'mcp']);
  const DELIVERY_STATES = Object.freeze(['received', 'queued', 'sent', 'failed', 'expired']);
  const MAX_INDEX_ENTRIES = 500;
  const MAX_CONVERSATION_ID_LENGTH = 200;
  const MAX_MESSAGE_ID_LENGTH = 300;
  const MAX_OUTBOUND_BYTES = 2048;
  const DEFAULT_WECHAT_FALLBACK = '（这条消息暂时没有可显示的文本）';
  const STORAGE_KEY = 'externalTurnIndex';

  function text(value, maxLength) {
    const result = String(value == null ? '' : value).trim();
    return maxLength && result.length > maxLength ? result.slice(0, maxLength) : result;
  }

  function normalizeSource(value) {
    const source = text(value);
    if (!source) return '';
    if (source === 'wechat' || source === 'wechat_kf' || source === 'wechat-kf') return 'wechat-kf';
    if (source === 'role-mcp' || source === 'role_mcp' || source === 'mcp') return 'mcp';
    return SOURCES.includes(source) ? source : '';
  }

  function normalizeDeliveryState(value) {
    const state = text(value);
    return DELIVERY_STATES.includes(state) ? state : '';
  }

  function normalizeMessageMetadata(message, defaults) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return message;
    const source = normalizeSource(message.channel) || normalizeSource(message.source) || normalizeSource(defaults && defaults.channel);
    const externalConversationId = text(
      message.externalConversationId,
      MAX_CONVERSATION_ID_LENGTH
    ) || text(defaults && defaults.externalConversationId, MAX_CONVERSATION_ID_LENGTH);
    const externalMessageId = text(
      message.externalMessageId,
      MAX_MESSAGE_ID_LENGTH
    ) || text(defaults && defaults.externalMessageId, MAX_MESSAGE_ID_LENGTH);
    const sourceClientId = text(message.sourceClientId, MAX_CONVERSATION_ID_LENGTH)
      || text(defaults && defaults.sourceClientId, MAX_CONVERSATION_ID_LENGTH);
    const deliveryState = normalizeDeliveryState(message.deliveryState)
      || normalizeDeliveryState(defaults && defaults.deliveryState);
    if (source) message.channel = source;
    if (externalConversationId) message.externalConversationId = externalConversationId;
    if (externalMessageId) message.externalMessageId = externalMessageId;
    if (sourceClientId) message.sourceClientId = sourceClientId;
    if (deliveryState) message.deliveryState = deliveryState;
    return message;
  }

  function normalizeMessages(messages, defaults) {
    if (!Array.isArray(messages)) return messages;
    for (const message of messages) normalizeMessageMetadata(message, defaults);
    return messages;
  }

  function messageIdentity(message, defaults) {
    if (!message || typeof message !== 'object') return '';
    const source = normalizeSource(message.channel)
      || normalizeSource(message.source)
      || normalizeSource(defaults && defaults.channel);
    const id = text(message.externalMessageId, MAX_MESSAGE_ID_LENGTH)
      || text(defaults && defaults.externalMessageId, MAX_MESSAGE_ID_LENGTH);
    return source && id ? source + '\u0000' + id : '';
  }

  function normalizeIndex(index) {
    const raw = index && typeof index === 'object' && !Array.isArray(index) ? index : {};
    const entries = Array.isArray(raw.entries) ? raw.entries : [];
    const normalized = entries
      .map((entry, position) => {
        if (!entry || typeof entry !== 'object') return null;
        const source = normalizeSource(entry.source || entry.channel);
        const externalMessageId = text(entry.externalMessageId, MAX_MESSAGE_ID_LENGTH);
        if (!source || !externalMessageId) return null;
        return {
          source,
          externalMessageId,
          externalConversationId: text(entry.externalConversationId, MAX_CONVERSATION_ID_LENGTH),
          localMessageIds: Array.isArray(entry.localMessageIds)
            ? entry.localMessageIds.map((id) => text(id)).filter(Boolean).slice(0, 20)
            : [],
          replyMessageIds: Array.isArray(entry.replyMessageIds)
            ? entry.replyMessageIds.map((id) => text(id)).filter(Boolean).slice(0, 50)
            : [],
          outbound: Array.isArray(entry.outbound)
            ? entry.outbound.filter((item) => item && typeof item === 'object' && !Array.isArray(item)).slice(0, 20)
            : [],
          state: text(entry.state, 40),
          updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : position,
          position
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.updatedAt - b.updatedAt || a.position - b.position)
      .slice(-MAX_INDEX_ENTRIES)
      .map(({ position, ...entry }) => entry);
    return { entries: normalized };
  }

  function createReservation() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return {
      active: true,
      accepted: false,
      promise,
      resolve(value) {
        if (this.settled) return;
        this.settled = true;
        resolve(value);
      }
    };
  }

  function createIdempotencyIndex(storage, options) {
    const settings = options && typeof options === 'object' ? options : {};
    const key = settings.key || STORAGE_KEY;
    const maxEntries = Number.isInteger(settings.maxEntries) && settings.maxEntries > 0
      ? settings.maxEntries
      : MAX_INDEX_ENTRIES;
    const store = storage && typeof storage.get === 'function' ? storage : {
      get() { return null; },
      set() {}
    };
    const entries = normalizeIndex(store.get(key, { entries: [] })).entries;
    const find = (source, externalMessageId) => {
      const channel = normalizeSource(source);
      const id = text(externalMessageId, MAX_MESSAGE_ID_LENGTH);
      if (!channel || !id) return null;
      for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry.source === channel && entry.externalMessageId === id) return { ...entry };
      }
      return null;
    };
    const persist = () => {
      const bounded = entries
        .map((entry, position) => ({ ...entry, position }))
        .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0) || a.position - b.position)
        .slice(-maxEntries)
        .map(({ position, ...entry }) => entry);
      entries.splice(0, entries.length, ...bounded);
      store.set(key, { entries: bounded });
    };
    const upsert = (value) => {
      if (!value || typeof value !== 'object') return null;
      const source = normalizeSource(value.source || value.channel);
      const externalMessageId = text(value.externalMessageId, MAX_MESSAGE_ID_LENGTH);
      if (!source || !externalMessageId) return null;
      const previous = find(source, externalMessageId) || {};
      const next = {
        source,
        externalMessageId,
        externalConversationId: text(
          value.externalConversationId,
          MAX_CONVERSATION_ID_LENGTH
        ) || previous.externalConversationId || '',
        localMessageIds: value.localMessageIds === undefined
          ? previous.localMessageIds || []
          : [...new Set((Array.isArray(value.localMessageIds) ? value.localMessageIds : [])
            .map((id) => text(id)).filter(Boolean))].slice(0, 20),
        replyMessageIds: value.replyMessageIds === undefined
          ? previous.replyMessageIds || []
          : [...new Set((Array.isArray(value.replyMessageIds) ? value.replyMessageIds : [])
            .map((id) => text(id)).filter(Boolean))].slice(0, 50),
        outbound: value.outbound === undefined
          ? previous.outbound || []
          : (Array.isArray(value.outbound) ? value.outbound : [])
            .filter((item) => item && typeof item === 'object' && !Array.isArray(item)).slice(0, 20),
        state: text(value.state, 40) || previous.state || '',
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now()
      };
      const index = entries.findIndex((entry) =>
        entry.source === source && entry.externalMessageId === externalMessageId);
      if (index >= 0) entries[index] = next;
      else entries.push(next);
      persist();
      return { ...next };
    };
    const reserve = (source, externalMessageId, fallback) => {
      const existed = find(source, externalMessageId);
      if (existed) return { duplicate: true, entry: existed, reservation: null };
      if (fallback) {
        const fingerprint = source + '\u0000' + externalMessageId;
        const occupied = typeof fallback.get === 'function' ? fallback.get(fingerprint) : null;
        if (occupied) {
          return {
            duplicate: true,
            pending: true,
            promise: occupied.promise || null,
            entry: { source, externalMessageId, state: 'reserved' },
            reservation: null
          };
        }
        if (fallback.has && fallback.has(fingerprint)) {
          return { duplicate: true, entry: { source, externalMessageId, state: 'reserved' }, reservation: null };
        }
        const reservation = createReservation();
        if (typeof fallback.set === 'function') fallback.set(fingerprint, reservation);
        else if (typeof fallback.add === 'function') fallback.add(reservation);
        else return { duplicate: false, entry: null, reservation };
        return { duplicate: false, entry: null, reservation };
      }
      const reservation = createReservation();
      return { duplicate: false, entry: null, reservation };
    };
    const commit = (source, externalMessageId, value) => {
      const saved = upsert({ ...value, source, externalMessageId });
      if (value && value.reservation) value.reservation.active = false;
      return saved;
    };
    const release = (source, externalMessageId, reservation, fallback) => {
      if (reservation) reservation.active = false;
      if (fallback && (!reservation || reservation.accepted === false)) {
        const fingerprint = normalizeSource(source) + '\u0000' + text(externalMessageId, MAX_MESSAGE_ID_LENGTH);
        if (typeof fallback.get === 'function') {
          if (!reservation || fallback.get(fingerprint) === reservation) fallback.delete(fingerprint);
        } else if (fallback.delete) {
          fallback.delete(fingerprint);
        }
      }
    };
    return {
      key,
      entries: () => entries.map((entry) => ({ ...entry })),
      find,
      upsert,
      reserve,
      commit,
      release
    };
  }

  function safeTagText(value) {
    return String(value == null ? '' : value)
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
      .replace(/<memory_facts\b[^>]*>[\s\S]*?(?:<\/memory_facts>|$)/gi, '')
      .replace(/<(?:tool_call|tool_calls|tool_result|tool_response|mcp_call|mcp_result|function_call|function_results?)\b[^>]*>[\s\S]*?(?:<\/[^>]+>|$)/gi, '')
      .replace(/<(?:status|ztl|plot|StatusBar|novel_status)\b[^>]*>[\s\S]*?<\/(?:status|ztl|plot|StatusBar|novel_status)>/gi, '')
      .replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, '');
  }

  function stripJsonPayloads(value) {
    return value
      .replace(/```(?:json)?\s*\{[\s\S]*?\}\s*```/gi, '')
      .replace(/<JSONPatch\b[^>]*>[\s\S]*?<\/JSONPatch>/gi, '')
      .replace(/<UpdateVariable\b[^>]*>[\s\S]*?<\/UpdateVariable>/gi, '')
      .replace(/<Analysis\b[^>]*>[\s\S]*?<\/Analysis>/gi, '')
      .replace(/^\s*(?:tool|mcp)\s*(?:call|calls|result|response)\s*[:：]\s*[\s\S]*$/gim, '')
      .replace(/^\s*\{[^{}\n]{0,80}(?:"(?:tool|name|arguments|content|mcp|server|roleScope)"|"[^"]+"\s*:)[\s\S]*\}\s*$/gim, '');
  }

  function projectWechatText(messages, fallback) {
    const list = Array.isArray(messages) ? messages : [messages];
    const lines = [];
    for (const item of list) {
      if (item == null) continue;
      const message = typeof item === 'object' ? item : { text: item };
      if (message.isSystem || message.isCard || message._isCard) continue;
      if (message.toolPayload || message.toolCalls || message.toolCallsResult) continue;
      let value = String(message.text || '');
      value = stripJsonPayloads(safeTagText(value))
        .replace(/<(?:tool_call|tool_calls|tool_result|tool_response|mcp_call|mcp_result|function_call|function_results?)\b[^>]*>/gi, '')
        .replace(/^\s*\[(?:status|xml|analysis)\][\s\S]*?\[\/(?:status|xml|analysis)\]\s*$/gim, '')
        .replace(/\[(?:状态|心情|心声|内心|剧情时间|时间依据|发红包|发转账|送礼物|约会邀请|点歌|语音|图片|音乐)[^\]]*\]/g, '')
        .replace(/\[(?:状态|心情|心声|内心|剧情时间|时间依据|发红包|发转账|送礼物|约会邀请|点歌|语音|图片|音乐)\][^\n]*/g, '')
        .trim();
      value = value
        .split(/\n+/)
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
      for (const line of value.split('\n')) {
        if (line && !lines.includes(line)) lines.push(line);
      }
    }
    let result = lines.join('\n');
    const maxBytes = MAX_OUTBOUND_BYTES;
    if (utf8Length(result) > maxBytes) {
      const chars = Array.from(result);
      let cut = '';
      let bytes = 0;
      for (const ch of chars) {
        const size = utf8Length(ch);
        if (bytes + size > maxBytes) break;
        cut += ch;
        bytes += size;
      }
      result = cut;
    }
    if (!result) result = text(fallback, 200) || DEFAULT_WECHAT_FALLBACK;
    return result;
  }

  function localMessageIds(messages) {
    return (Array.isArray(messages) ? messages : [])
      .map((message) => message && message._memoryId)
      .filter(Boolean)
      .map((id) => String(id));
  }

  function createExternalTurn({index, processTurn, storageDefaults, persistMessages, aiId}) {
    const store = index;
    const process = typeof processTurn === 'function' ? processTurn : null;
    const persist = typeof persistMessages === 'function' ? persistMessages : null;
    const fallback = typeof aiId === 'function' ? aiId : (() => '');
    const run = async (input) => {
      if (!process) throw new Error('external turn processor is unavailable');
      const source = normalizeSource(input && (input.source || input.channel));
      const externalMessageId = text(input && input.externalMessageId, MAX_MESSAGE_ID_LENGTH);
      const externalConversationId = text(input && input.externalConversationId, MAX_CONVERSATION_ID_LENGTH);
      if (!source || !externalMessageId) {
        return { accepted: false, errorCode: 'invalid_external_identity', message: '外部消息缺少来源或消息标识' };
      }
      const previous = store && store.find ? store.find(source, externalMessageId) : null;
      if (previous) {
        return {
          accepted: true,
          duplicate: true,
          localMessageIds: previous.localMessageIds.slice(),
          replyMessageIds: previous.replyMessageIds ? previous.replyMessageIds.slice() : [],
          outbound: previous.outbound || [],
          state: previous.state || 'received'
        };
      }
      const reservation = store && store.reserve
        ? store.reserve(source, externalMessageId, input?.pending)
        : { duplicate: false, reservation: createReservation() };
      if (reservation.duplicate) {
          if (reservation.pending && reservation.promise) {
            const waited = await reservation.promise;
            if (waited && waited.accepted) return { ...waited, duplicate: true };
            if (waited) return waited;
        }
        const entry = reservation.entry || previous || {};
        return {
          accepted: true,
          duplicate: true,
          localMessageIds: entry.localMessageIds || [],
          replyMessageIds: entry.replyMessageIds || [],
          outbound: entry.outbound || [],
          state: entry.state || 'received'
        };
      }
      let result;
      try {
        result = await process({
          ...input,
          source,
          externalMessageId,
          externalConversationId
        });
        if (!result || result.accepted === false) {
          const rejected = result || { accepted: false, errorCode: 'local_rejected', message: '外部回合未完成' };
        if (store && store.release) store.release(source, externalMessageId, reservation.reservation, input?.pending);
        if (input?.pending && typeof input.pending.delete === 'function') {
          input.pending.delete(source + '\u0000' + externalMessageId);
        }
        if (reservation.reservation) reservation.reservation.resolve(rejected);
          return rejected;
        }
        const messages = Array.isArray(result.messages) ? result.messages : [];
        const ids = Array.isArray(result.localMessageIds) ? result.localMessageIds : localMessageIds(messages);
        const replyIds = Array.isArray(result.replyMessageIds) ? result.replyMessageIds : localMessageIds(result.replies || []);
        if (persist) await persist(result);
        if (store && store.commit) {
          store.commit(source, externalMessageId, {
            externalConversationId,
            localMessageIds: ids,
            replyMessageIds: replyIds,
            outbound: result.outbound || [],
            state: result.deliveryState || 'received',
            updatedAt: Date.now(),
            reservation: reservation.reservation
          });
        }
        if (reservation.reservation) reservation.reservation.accepted = true;
        if (input?.pending && typeof input.pending.delete === 'function') input.pending.delete(source + '\u0000' + externalMessageId);
        const finished = { accepted: true, ...result, duplicate: result.duplicate === true, localMessageIds: ids, replyMessageIds: replyIds, outbound: result.outbound || [] };
        if (reservation.reservation) reservation.reservation.resolve(finished);
        return finished;
      } catch (error) {
        const failed = {
          accepted: false,
          errorCode: error?.code || 'local_failed',
          message: error?.message || '外部回合处理失败',
          retryable: error?.retryable === true
        };
        if (store && store.release) store.release(source, externalMessageId, reservation.reservation, input?.pending);
        if (input?.pending && typeof input.pending.delete === 'function') {
          input.pending.delete(source + '\u0000' + externalMessageId);
        }
        if (reservation.reservation) reservation.reservation.resolve(failed);
        return failed;
      }
    };
    return {
      run,
      find: (source, externalMessageId) => store && store.find ? store.find(source, externalMessageId) : null,
      peek: () => store && store.entries ? store.entries() : [],
      storageDefaults
    };
  }

  function utf8Length(value) {
    const source = String(value == null ? '' : value);
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(source).length;
    if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
      return Buffer.byteLength(source, 'utf8');
    }
    let length = 0;
    for (const ch of Array.from(source)) {
      const code = ch.codePointAt(0);
      length += code > 0xffff ? 4 : code > 0x7ff ? 3 : code > 0x7f ? 2 : 1;
    }
    return length;
  }

  root.OtomeExternalTurn = Object.freeze({
    SOURCES,
    DELIVERY_STATES,
    MAX_INDEX_ENTRIES,
    MAX_OUTBOUND_BYTES,
    DEFAULT_WECHAT_FALLBACK,
    STORAGE_KEY,
    normalizeSource,
    normalizeDeliveryState,
    normalizeMessageMetadata,
    normalizeMessages,
    messageIdentity,
    normalizeIndex,
    createIdempotencyIndex,
    projectWechatText,
    localMessageIds,
    createExternalTurn
  });
})(globalThis);
