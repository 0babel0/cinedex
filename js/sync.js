// Synchronisation with the optional server. The device keeps working on its own data: local changes
// wait in the "outbox" store, and each sync sends them and brings back what changed elsewhere.
// The server decides which version wins (the latest edit), so its answer replaces the local record,
// unless that record changed again in the meantime.

import * as db from './db.js';
import { getSetting, setSetting } from './settings.js';
import { call, isConnected, ServerError } from './api.js';
import { onLocalChange, outboxKey } from './outbox.js';
import { sanitizeItem, sanitizeList } from './schema.js';
import { fetchMissingPosters, setPoster } from './posters.js';
import { fetchMissingRuntimes } from './runtimes.js';

const STORES = { item: 'items', list: 'lists' };
const MAX_CHANGES = 200;      // per request (the server accepts 500)
const MAX_CHARS = 1_000_000;  // per request, about
const AFTER_CHANGE = 2000;
const RETRY = 60_000;
const CONFIG_EVERY = 3600_000;

let running = null;
let again = false;
let timer = null;
let configAt = 0;
let status = { state: 'idle', error: null }; // 'idle' | 'syncing' | 'error'
const statusListeners = new Set();
const dataListeners = new Set();

/** fn(status) on every change of state. Returns an unsubscribe function. */
export function onSyncStatus(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}
/** fn({ rejected }) after a sync changed the local data (or some entries were refused). */
export function onRemoteChange(fn) { dataListeners.add(fn); }
export const syncStatus = () => status;
const setStatus = (state, error = null) => { status = { state, error }; statusListeners.forEach((fn) => fn(status)); };

/** Changes not sent yet. */
export const pendingCount = async () => (await db.keys('outbox')).length;

/** Syncs now (or right after the sync in progress). Rejects with a ServerError. */
export function syncNow() {
  if (!isConnected()) return Promise.reject(new ServerError('server', 'not_connected'));
  if (running) { again = true; return running; }
  clearTimeout(timer);
  setStatus('syncing');
  running = (async () => {
    do { again = false; await run(); } while (again && isConnected());
  })().then(() => setStatus('idle'), async (err) => {
    if (err.code === 'not_connected' && isConnected()) {
      // Session closed from another device: the local data stays, the user has to log in again.
      await setSetting('server', { ...getSetting('server'), token: '' });
    }
    setStatus('error', err);
    if (isConnected() && document.visibilityState === 'visible') schedule(RETRY);
    throw err;
  }).finally(() => { running = null; });
  return running;
}

/** Same, for automatic syncs: failures only show in the settings. */
function quietly() {
  if (isConnected() && navigator.onLine) syncNow().catch((err) => console.info('Sync failed:', err.message));
}

function schedule(delay) {
  clearTimeout(timer);
  timer = setTimeout(quietly, delay);
}

export function startSync() {
  updateNews();
  onLocalChange(() => schedule(AFTER_CHANGE));
  window.addEventListener('online', quietly);
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') quietly();
    else if (isConnected() && await pendingCount()) quietly(); // last chance before the OS suspends the app
  });
  quietly();
}

async function run() {
  const { token } = getSetting('server');
  const stillHere = () => getSetting('server')?.token === token;
  let changed = false;
  let rejected = 0;
  for (let more = true; more;) {
    const pending = await nextChanges();
    const answer = await call('POST', 'sync', { cursor: getSetting('syncCursor'), epoch: getSetting('syncEpoch'), changes: pending.changes });
    if (!stillHere()) return; // disconnected meanwhile
    if (answer.reset) {
      // A backup was restored on the server: send it everything before reading it again.
      await setSetting('syncCursor', 0);
      await queueEverything();
      continue;
    }
    if (await applyAnswer(answer, pending.entries)) changed = true;
    if (answer.epoch !== getSetting('syncEpoch')) await setSetting('syncEpoch', answer.epoch);
    await setSetting('syncCursor', answer.cursor);
    rejected += answer.rejected.length;
    if (JSON.stringify(answer.links) !== JSON.stringify(getSetting('listLinks'))) await setSetting('listLinks', answer.links);
    more = answer.more || pending.more;
  }
  if (Date.now() - configAt > CONFIG_EVERY) {
    const [config, user] = await Promise.all([call('GET', 'config'), call('GET', 'me')]);
    if (!stillHere()) return;
    configAt = Date.now();
    if (config.tmdbKey !== getSetting('serverTmdbKey')) { await setSetting('serverTmdbKey', config.tmdbKey); changed = true; }
    await setSetting('server', { ...getSetting('server'), user });
  }
  const received = await call('GET', 'received');
  if (!stillHere()) return;
  await storeReceived(received);
  await setSetting('lastSyncAt', new Date().toISOString());
  if (changed || rejected) dataListeners.forEach((fn) => fn({ rejected }));
  if (changed) {
    fetchMissingPosters();
    fetchMissingRuntimes().catch((err) => console.warn('Season runtimes failed', err));
  }
}

/** Reads the next local changes to send: { entries: Map(key → rev), changes, more }. */
async function nextChanges() {
  const all = Object.entries(await db.entries('outbox'));
  const some = all.slice(0, MAX_CHANGES);
  const records = new Map();
  for (const kind of Object.keys(STORES)) {
    const ids = some.filter(([, e]) => e.kind === kind && !e.deletedAt).map(([, e]) => e.id);
    if (ids.length) (await db.getMany(STORES[kind], ids)).forEach((r, i) => records.set(outboxKey(kind, ids[i]), r));
  }
  const entries = new Map();
  const changes = [];
  let chars = 0;
  for (const [key, { kind, id, deletedAt, rev }] of some) {
    const data = deletedAt ? null : records.get(key);
    const size = data ? JSON.stringify(data).length : 0;
    if (changes.length && chars + size > MAX_CHARS) break;
    entries.set(key, rev);
    if (data === undefined) continue; // deleted while reading: its deletion is in the outbox by now
    chars += size;
    changes.push({ kind, id, updatedAt: deletedAt || data.updatedAt, data });
  }
  return { entries, changes, more: entries.size < all.length };
}

/** Writes an answer of the server. Resolves to true when the local data changed. */
async function applyAnswer({ changes }, sent) {
  // Several versions of a record may come: the last one is the current one.
  const incoming = [...new Map(changes.filter((c) => STORES[c.kind]).map((c) => [outboxKey(c.kind, c.id), c])).entries()];
  const dropped = [];
  let changed = false;
  const sentKeys = [...sent.keys()];
  const reads = [
    ...sentKeys.map((key) => ({ store: 'outbox', key })),
    ...incoming.flatMap(([key, c]) => [{ store: 'outbox', key }, { store: STORES[c.kind], key: c.id }]),
  ];
  if (!reads.length) return false;
  await db.readThenWrite(['items', 'lists', 'posters', 'outbox'], reads, (values) => {
    const ops = [];
    sentKeys.forEach((key, i) => {
      // Changed again while it was being sent: stays in the outbox.
      if (values[i]?.rev === sent.get(key)) ops.push({ store: 'outbox', key, remove: true });
    });
    incoming.forEach(([key, change], i) => {
      const waiting = values[sentKeys.length + 2 * i];
      const mine = values[sentKeys.length + 2 * i + 1];
      if (waiting && waiting.rev !== sent.get(key)) return;
      const store = STORES[change.kind];
      if (change.data === null) {
        if (!mine) return;
        ops.push({ store, key: change.id, remove: true });
        if (store === 'items') { ops.push({ store: 'posters', key: change.id, remove: true }); dropped.push(change.id); }
        changed = true;
        return;
      }
      const value = change.kind === 'item' ? sanitizeItem(change.data) : sanitizeList(change.data);
      if (!value) return;
      if (store === 'items' && mine) {
        value.seasonRuntimes ??= mine.seasonRuntimes; // computed on each device, not an edit
        if (value.posterPath !== mine.posterPath) { ops.push({ store: 'posters', key: value.id, remove: true }); dropped.push(value.id); }
      }
      if (mine && sameRecord(mine, value)) return;
      ops.push({ store, value });
      changed = true;
    });
    return ops;
  });
  dropped.forEach(setPoster);
  return changed;
}

const sameRecord = (a, b) => Object.keys(b).every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k]));

async function queueEverything() {
  const waiting = new Set(await db.keys('outbox'));
  const ops = [];
  for (const [kind, store] of Object.entries(STORES)) {
    for (const id of await db.keys(store)) {
      const key = outboxKey(kind, id);
      if (!waiting.has(key)) ops.push({ store: 'outbox', key, value: { kind, id, deletedAt: null, rev: crypto.randomUUID() } });
    }
  }
  if (ops.length) await db.write(ops);
}

// ---------- Received lists ----------

async function storeReceived(lists) {
  const ops = lists.map((l) => {
    const list = sanitizeList(l);
    return list && { store: 'received', value: { ...list, ref: String(l.ref), owner: String(l.owner), via: l.via, receivedAt: l.receivedAt } };
  });
  await db.write([{ store: 'received', clear: true }, ...ops.filter(Boolean)]);
  // First answer of this account on this device: what is already there isn't news.
  if (getSetting('receivedSeenAt') === null) await markReceivedSeen();
  await updateNews();
}

let news = new Set(); // refs of the lists sent by a member and not seen yet
const newsListeners = new Set();
export const newReceived = () => news;
/** fn(refs) whenever the lists not seen yet change. */
export function onNewReceived(fn) { newsListeners.add(fn); }

export async function updateNews() {
  const seenAt = getSetting('receivedSeenAt');
  // A list followed from a link was added by the user: not news.
  const lists = isConnected() && seenAt !== null ? await getReceived() : [];
  news = new Set(lists.filter((l) => l.via === 'share' && String(l.receivedAt) > seenAt).map((l) => l.ref));
  newsListeners.forEach((fn) => fn(news));
}

/** The user has the lists received under the eyes. */
export async function markReceivedSeen() {
  const latest = String((await getReceived())[0]?.receivedAt ?? '');
  if (latest > (getSetting('receivedSeenAt') ?? '') || getSetting('receivedSeenAt') === null) await setSetting('receivedSeenAt', latest);
  await updateNews();
}

/** Copies kept on the device, latest first. */
export async function getReceived() {
  return (await db.getAll('received')).sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
}

export async function refreshReceived() {
  await storeReceived(await call('GET', 'received'));
}

// ---------- Account ----------

/** True when the data on this device was last synchronised with another account. */
export async function isForeignData({ url, user }) {
  const last = getSetting('lastAccount');
  if (!last || (last.url === url && last.id === user.id)) return false;
  return (await db.keys('items')).length + (await db.keys('lists')).length > 0;
}

/** Starts using an account: server = { url, token, user }. replace: forget the local data instead of merging it. */
export async function useAccount(server, { replace = false } = {}) {
  await db.write([{ store: 'outbox', clear: true }, ...(replace ? wipeOps() : [])]);
  if (!replace) await queueEverything();
  await setSetting('syncCursor', 0);
  await setSetting('lastSyncAt', null);
  await setSetting('receivedSeenAt', null);
  await setSetting('lastAccount', { url: server.url, id: server.user.id });
  configAt = 0;
  await setSetting('server', server);
}

/** Stops using the server. wipe: also removes the diary and the lists from this device. */
export async function disconnect({ wipe = false } = {}) {
  const server = getSetting('server');
  clearTimeout(timer);
  await setSetting('server', null);
  await running?.catch(() => {}); // a sync in progress stops at its next step
  for (const [key, value] of Object.entries({ serverTmdbKey: '', syncCursor: 0, lastSyncAt: null, listLinks: {}, receivedSeenAt: null })) await setSetting(key, value);
  await db.write([{ store: 'outbox', clear: true }, { store: 'received', clear: true }, ...(wipe ? wipeOps() : [])]);
  if (wipe) await setSetting('lastAccount', null);
  if (server?.token) call('POST', 'logout', undefined, server).catch(() => {}); // unreachable: can be revoked from another device
}

const wipeOps = () => ['items', 'lists', 'posters'].map((store) => ({ store, clear: true }));
