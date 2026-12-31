// Minimal promise wrapper around IndexedDB.
// Stores:
//   items    — watched / watchlist entries (keyPath "id", e.g. "movie:603")
//   posters  — poster Blobs, keyed by item id (kept out of the JSON export)
//   settings — key/value pairs (out-of-line keys)
//   lists    — lists of titles made to be shared (keyPath "id")
//   received — copies of the lists received from others through a server (keyPath "ref")
//   outbox   — local changes waiting to be sent to the server (see outbox.js)

const DB_NAME = 'cinedex';
const DB_VERSION = 2;

const OPEN_TIMEOUT = 5000;

let dbPromise = null;

// Changes whenever something the pages kept by pages.js show may have changed.
const SHOWN = ['items', 'posters', 'lists'];
let version = 0;
export const dataVersion = () => version;

/**
 * Opens (once) the database. The connection can die while the app sleeps in the background:
 * the cached promise is dropped whenever that happens, so that the next access reopens it.
 */
export function openDB() {
  if (dbPromise) return dbPromise;
  const opening = new Promise((resolve, reject) => {
    const forget = () => { if (dbPromise === opening) dbPromise = null; };
    let settled = false;
    const fail = (err) => { settled = true; clearTimeout(timer); forget(); reject(err); };
    // After the OS killed the browser, open() may never answer: don't wait forever.
    const timer = setTimeout(() => fail(new Error('IndexedDB open timed out')), OPEN_TIMEOUT);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) {
        const items = db.createObjectStore('items', { keyPath: 'id' });
        items.createIndex('status', 'status');
        items.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('posters')) db.createObjectStore('posters');
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
      // Version 2
      if (!db.objectStoreNames.contains('lists')) db.createObjectStore('lists', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('received')) db.createObjectStore('received', { keyPath: 'ref' });
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox');
    };
    req.onsuccess = () => {
      const db = req.result;
      if (settled) { db.close(); return; } // answered after the timeout
      settled = true;
      clearTimeout(timer);
      db.onclose = forget; // closed by the browser
      db.onversionchange = () => { db.close(); forget(); };
      resolve(db);
    };
    req.onerror = () => fail(req.error);
    req.onblocked = () => fail(new Error('IndexedDB upgrade blocked by another tab'));
  });
  dbPromise = opening;
  return opening;
}

/** Starts a transaction, reopening the database once if the cached connection is dead. */
async function begin(names, mode) {
  if (mode === 'readwrite' && [names].flat().some((n) => SHOWN.includes(n))) version++;
  const db = await openDB();
  try {
    return db.transaction(names, mode);
  } catch (err) {
    if (err.name !== 'InvalidStateError') throw err;
    dbPromise = null;
    return (await openDB()).transaction(names, mode);
  }
}

function promisify(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Resolves once the transaction is committed (a successful request alone can still be rolled back). */
function committed(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => {
      // Again once done: a page may have read the previous data since the start of the transaction.
      if (tx.mode === 'readwrite' && [...tx.objectStoreNames].some((n) => SHOWN.includes(n))) version++;
      resolve();
    };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

/** Runs one read request; a connection lost midway aborts the transaction instead of hanging. */
async function read(name, request) {
  const tx = await begin(name, 'readonly');
  return new Promise((resolve, reject) => {
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    promisify(request(tx.objectStore(name))).then(resolve, reject);
  });
}

export function get(storeName, key) {
  return read(storeName, (s) => s.get(key));
}

export function getAll(storeName) {
  return read(storeName, (s) => s.getAll());
}

/** Reads several keys in one transaction; resolves to the values in the same order. */
export async function getMany(storeName, keyList) {
  const tx = await begin(storeName, 'readonly');
  const s = tx.objectStore(storeName);
  const [, ...values] = await Promise.all([committed(tx), ...keyList.map((k) => promisify(s.get(k)))]);
  return values;
}

export function put(storeName, value, key) {
  return write([{ store: storeName, value, key }]);
}

/**
 * Atomic read-modify-write. change(current) returns the new value. Resolves to that value.
 * ops: other operations (see write) committed together with it.
 */
export async function update(storeName, key, change, ops = []) {
  const tx = await begin([...new Set([storeName, ...ops.map((o) => o.store)])], 'readwrite');
  const done = committed(tx);
  const s = tx.objectStore(storeName);
  let next;
  let failure = null;
  const req = s.get(key);
  req.onsuccess = () => {
    try {
      next = change(req.result);
      s.put(next);
      ops.forEach((op) => apply(tx, op));
    } catch (err) {
      failure = err;
      tx.abort();
    }
  };
  try {
    await done;
  } catch (err) {
    throw failure || err;
  }
  return next;
}

/** Returns all entries of a key/value store as a plain object. */
export async function entries(storeName) {
  const tx = await begin(storeName, 'readonly');
  const s = tx.objectStore(storeName);
  const [, keyList, values] = await Promise.all([committed(tx), promisify(s.getAllKeys()), promisify(s.getAll())]);
  return Object.fromEntries(keyList.map((k, i) => [k, values[i]]));
}

export function keys(storeName) {
  return read(storeName, (s) => s.getAllKeys());
}

function apply(tx, { store, value, key, remove, clear }) {
  const s = tx.objectStore(store);
  if (clear) s.clear();
  else if (remove) s.delete(key);
  else if (key === undefined) s.put(value);
  else s.put(value, key);
}

/**
 * Writes several stores in one atomic transaction, in order.
 * ops: [{ store, value, key? } | { store, key, remove: true } | { store, clear: true }].
 */
export async function write(ops) {
  const tx = await begin([...new Set(ops.map((o) => o.store))], 'readwrite');
  const done = committed(tx);
  ops.forEach((op) => apply(tx, op));
  return done;
}

/** Same, for ops that depend on what is stored. reads: [{ store, key }]; build(values) returns the ops. */
export async function readThenWrite(stores, reads, build) {
  const tx = await begin(stores, 'readwrite');
  const done = committed(tx);
  const values = reads.map(() => undefined);
  let left = reads.length;
  let failure = null;
  reads.forEach(({ store, key }, i) => {
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => {
      values[i] = req.result;
      if (--left) return;
      try { build(values).forEach((op) => apply(tx, op)); } catch (err) { failure = err; tx.abort(); }
    };
  });
  try { await done; } catch (err) { throw failure || err; }
}
