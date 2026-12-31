const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15000;

const EVENT_NAMES = Object.freeze({
  'wechat-inbound': 'wechat.inbound',
  'wechat-static-reply': 'wechat.static_reply',
  'wechat.delivery': 'wechat.delivery',
  'mcp.request': 'mcp.request',
  'binding.changed': 'binding.changed'
});

const CLIENT_EVENT_KINDS = Object.freeze(Object.keys(EVENT_NAMES));
const TERMINAL_STATES = new Set(['acknowledged', 'failed', 'expired']);

function parseKinds(value) {
  const parts = String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!parts.length || parts.includes('all')) {
    return new Set(CLIENT_EVENT_KINDS);
  }
  return new Set(parts.filter((item) => EVENT_NAMES[item]));
}

function publicEvent(event) {
  return {
    eventId: event.eventId,
    kind: event.kind,
    idempotencyKey: event.idempotencyKey,
    state: event.state,
    attempts: event.attempts || 0,
    expiresAt: event.expiresAt,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    payload: event.payload || {}
  };
}

function writeEvent(response, event) {
  const name = EVENT_NAMES[event.kind];
  if (!name) return false;
  const payload = JSON.stringify(publicEvent(event));
  response.write(`event: ${name}\nid: ${event.eventId}\ndata: ${payload}\n\n`);
  return true;
}

export class EventStreamService {
  constructor({
    store,
    now = Date.now,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS
  }) {
    if (!store) throw new TypeError('store is required');
    this.store = store;
    this.now = now;
    this.pollIntervalMs = pollIntervalMs;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.connections = new Set();
  }

  async handleStream(request, response, url) {
    const kinds = parseKinds(url.searchParams.get('kinds') || url.searchParams.get('kind'));
    const after = String(
      request.headers['last-event-id'] ||
      url.searchParams.get('after') ||
      ''
    ).trim();
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, content-type, last-event-id',
      'access-control-allow-methods': 'GET, OPTIONS'
    });
    response.write('retry: 3000\n: connected\n\n');
    response.flushHeaders?.();

    const connection = {
      response,
      kinds,
      known: new Set(),
      polling: false,
      pollTimer: null,
      heartbeatTimer: null
    };
    this.connections.add(connection);

    const cleanup = () => {
      if (!this.connections.delete(connection)) return;
      if (connection.pollTimer) clearInterval(connection.pollTimer);
      if (connection.heartbeatTimer) clearInterval(connection.heartbeatTimer);
      if (!response.writableEnded) response.end();
    };
    request.on('close', cleanup);
    response.on('error', cleanup);

    const initial = await this.store.read('inbox');
    this.seedKnown(connection, initial.events, after);
    await this.pollConnection(connection);

    connection.pollTimer = setInterval(() => {
      void this.pollConnection(connection);
    }, this.pollIntervalMs);
    connection.heartbeatTimer = setInterval(() => {
      if (!response.writableEnded) response.write(': heartbeat\n\n');
    }, this.heartbeatIntervalMs);
    connection.pollTimer.unref?.();
    connection.heartbeatTimer.unref?.();
  }

  seedKnown(connection, events, after) {
    if (!after) return;
    // The transport cursor can advance before earlier concurrent handlers finish.
    for (const event of events) {
      if (TERMINAL_STATES.has(event.state)) connection.known.add(event.eventId);
    }
  }

  async pollConnection(connection) {
    if (connection.polling || connection.response.writableEnded) return;
    connection.polling = true;
    try {
      const inbox = await this.store.read('inbox');
      const now = Number(this.now());
      const expired = inbox.events.filter((event) =>
        connection.kinds.has(event.kind) &&
        !connection.known.has(event.eventId) &&
        !TERMINAL_STATES.has(event.state) &&
        Number(event.expiresAt || 0) <= now);
      if (expired.length) {
        const ids = new Set(expired.map((event) => event.eventId));
        await this.store.update('inbox', (data) => ({
          ...data,
          events: data.events.map((event) => ids.has(event.eventId)
            ? {
              ...event,
              state: 'expired',
              updatedAt: now,
              completedAt: now
            }
            : event)
        }));
      }

      const latest = await this.store.read('inbox');
      for (const event of latest.events) {
        if (!connection.kinds.has(event.kind)) continue;
        if (connection.known.has(event.eventId)) continue;
        connection.known.add(event.eventId);
        if (TERMINAL_STATES.has(event.state)) continue;
        if (Number(event.expiresAt || 0) <= now) continue;
        writeEvent(connection.response, event);
      }
    } finally {
      connection.polling = false;
    }
  }

  closeAll() {
    for (const connection of [...this.connections]) {
      if (connection.pollTimer) clearInterval(connection.pollTimer);
      if (connection.heartbeatTimer) clearInterval(connection.heartbeatTimer);
      if (!connection.response.writableEnded) connection.response.end();
    }
    this.connections.clear();
  }
}

export const CLIENT_EVENT_KINDS_LIST = CLIENT_EVENT_KINDS;

export function createEventStreamService(options) {
  return new EventStreamService(options);
}
