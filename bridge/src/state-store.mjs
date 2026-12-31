import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const COLLECTION_FILES = Object.freeze({
  bindings: 'bindings.json',
  inbox: 'inbox.json',
  wechat: 'wechat.json'
});

const DAY_MS = 24 * 60 * 60 * 1000;
const TERMINAL_EVENT_STATES = new Set(['acknowledged', 'failed', 'expired']);
const TERMINAL_OUTBOUND_STATES = new Set(['sent', 'failed', 'expired']);

const DEFAULT_LIMITS = Object.freeze({
  usedCodes: { maxCount: 500, maxAgeMs: 30 * DAY_MS },
  inboxTerminal: { maxCount: 1000, maxAgeMs: 30 * DAY_MS },
  seenMessageIds: { maxCount: 2000 },
  outboundTerminal: { maxCount: 1000, maxAgeMs: 30 * DAY_MS }
});

const DEFAULT_FILE_SYSTEM = { mkdir, readFile, rename, unlink, writeFile };

export class BridgeStorageError extends Error {
  constructor(operation, collection, cause) {
    super(`Bridge storage ${operation} failed for ${collection}`, { cause });
    this.name = 'BridgeStorageError';
    this.code = 'storage_failure';
    this.operation = operation;
    this.collection = collection;
    this.causeCode = cause?.code || 'unknown';
    this.retryable = true;
  }
}

function defaultCollectionData(collection) {
  if (collection === 'bindings') {
    return { bindings: [], usedCodes: [] };
  }
  if (collection === 'inbox') {
    return { events: [], providerMessageIndex: {} };
  }
  return { cursor: '', seenMessageIds: [], outbound: [] };
}

function clone(value) {
  return structuredClone(value);
}

function normalizeLimits(limits = {}) {
  const result = {};
  for (const [name, defaults] of Object.entries(DEFAULT_LIMITS)) {
    result[name] = { ...defaults, ...(limits[name] || {}) };
  }
  return result;
}

function timestampOf(item, keys) {
  if (!item || typeof item !== 'object') return null;
  for (const key of keys) {
    const raw = item[key];
    if (raw === null || raw === undefined || raw === '') continue;
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

function itemKey(item) {
  return item && typeof item === 'object' ? `${typeof item}:${JSON.stringify(item)}` : `${typeof item}:${String(item)}`;
}

function trimByAgeAndCount(items, { now, maxAgeMs, maxCount, getTimestamp }) {
  const keptByAge = maxAgeMs
    ? items.filter((item) => {
      const timestamp = getTimestamp(item);
      return timestamp === null || now - timestamp <= maxAgeMs;
    })
    : items;

  if (!maxCount || keptByAge.length <= maxCount) return keptByAge;
  return keptByAge.slice(keptByAge.length - maxCount);
}

function normalizeCollection(collection, value, now, limits) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`Collection ${collection} must be an object`);
  }

  if (collection === 'bindings') {
    const bindings = Array.isArray(value.bindings) ? value.bindings : [];
    const usedCodes = trimByAgeAndCount(
      Array.isArray(value.usedCodes) ? value.usedCodes : [],
      {
        now,
        ...limits.usedCodes,
        getTimestamp: (item) => timestampOf(item, ['usedAt', 'consumedAt', 'expiresAt'])
      }
    );
    return { ...value, bindings, usedCodes };
  }

  if (collection === 'inbox') {
    const events = Array.isArray(value.events) ? value.events : [];
    const keptIds = new Set(events.map((event) => event?.eventId).filter(Boolean));
    const providerMessageIndex = {};
    if (value.providerMessageIndex && typeof value.providerMessageIndex === 'object') {
      for (const [providerMessageId, eventId] of Object.entries(value.providerMessageIndex)) {
        if (keptIds.has(eventId)) providerMessageIndex[providerMessageId] = eventId;
      }
    }
  const terminal = events.filter((event) => TERMINAL_EVENT_STATES.has(event?.state));
    const keptTerminal = new Set(
      trimByAgeAndCount(terminal, {
        now,
        ...limits.inboxTerminal,
        getTimestamp: (item) => timestampOf(item, ['completedAt', 'updatedAt', 'createdAt', 'expiresAt'])
      }).map(itemKey)
    );
    return {
      ...value,
      events: events.filter(
        (event) => !TERMINAL_EVENT_STATES.has(event?.state) || keptTerminal.has(itemKey(event))
      ),
      providerMessageIndex
    };
  }

  const seenMessageIds = Array.isArray(value.seenMessageIds)
    ? value.seenMessageIds.slice(-limits.seenMessageIds.maxCount)
    : [];
  const outbound = Array.isArray(value.outbound) ? value.outbound : [];
  const terminal = outbound.filter((item) => TERMINAL_OUTBOUND_STATES.has(item?.state));
  const keptTerminal = new Set(
    trimByAgeAndCount(terminal, {
      now,
      ...limits.outboundTerminal,
      getTimestamp: (item) => timestampOf(item, ['sentAt', 'updatedAt', 'createdAt'])
    }).map(itemKey)
  );

  return {
    cursor: typeof value.cursor === 'string' ? value.cursor : '',
    seenMessageIds,
    outbound: outbound.filter(
      (item) => !TERMINAL_OUTBOUND_STATES.has(item?.state) || keptTerminal.has(itemKey(item))
    )
  };
}

export class BridgeStateStore {
  constructor({
    stateDir,
    fs = {},
    now = Date.now,
    limits = {}
  } = {}) {
    if (!stateDir) throw new TypeError('stateDir is required');
    this.stateDir = path.resolve(stateDir);
    this.fs = { ...DEFAULT_FILE_SYSTEM, ...fs };
    this.now = now;
    this.limits = normalizeLimits(limits);
    this.queue = Promise.resolve();
    this.directoryReady = false;
  }

  filePath(collection) {
    const fileName = COLLECTION_FILES[collection];
    if (!fileName) throw new TypeError(`Unknown collection: ${collection}`);
    return path.join(this.stateDir, fileName);
  }

  async init() {
    await this.ensureDirectory();
    return this;
  }

  async flush() {
    await this.queue;
  }

  async read(collection) {
    await this.flush();
    return this.readRaw(collection);
  }

  update(collection, updater) {
    if (!COLLECTION_FILES[collection]) {
      return Promise.reject(new TypeError(`Unknown collection: ${collection}`));
    }
    if (typeof updater !== 'function') {
      return Promise.reject(new TypeError('Storage updater must be a function'));
    }

    const operation = this.queue.then(async () => {
      await this.ensureDirectory();
      const current = await this.readRaw(collection);
      const next = await updater(clone(current));
      const normalized = normalizeCollection(collection, next, Number(this.now()), this.limits);
      await this.writeAtomic(collection, normalized);
      return clone(normalized);
    });
    this.queue = operation.catch(() => {});
    return operation;
  }

  async ensureDirectory() {
    if (this.directoryReady) return;
    try {
      await this.fs.mkdir(this.stateDir, { recursive: true, mode: 0o700 });
      this.directoryReady = true;
    } catch (error) {
      throw new BridgeStorageError('mkdir', 'state', error);
    }
  }

  async readRaw(collection) {
    const filePath = this.filePath(collection);
    try {
      const source = await this.fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(source);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new TypeError('State file must contain a JSON object');
      }
      return { ...defaultCollectionData(collection), ...parsed };
    } catch (error) {
      if (error?.code === 'ENOENT') return defaultCollectionData(collection);
      throw new BridgeStorageError('read', collection, error);
    }
  }

  async writeAtomic(collection, data) {
    const filePath = this.filePath(collection);
    const tempPath = path.join(
      this.stateDir,
      `.${collection}.${process.pid}.${randomUUID()}.tmp`
    );
    const payload = `${JSON.stringify(data, null, 2)}\n`;

    try {
      await this.fs.writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600 });
      await this.fs.rename(tempPath, filePath);
    } catch (error) {
      await this.fs.unlink(tempPath).catch(() => {});
      throw new BridgeStorageError('write', collection, error);
    }
  }
}
