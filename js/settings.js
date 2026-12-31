// App settings, persisted in IndexedDB ("settings" store) and cached in memory.
// theme and lang are mirrored to localStorage for flash-free startup (see boot.js).

import * as db from './db.js';

const DEFAULTS = {
  tmdbKey: '',
  lang: 'fr',          // 'fr' | 'en'
  theme: 'dark',       // 'auto' | 'light' | 'dark'
  listView: 'grid',    // 'grid' | 'list'
  lastExportAt: null,  // ISO-8601
  persistAsked: false,
  filmsSection: 'seen', // last section of the Films tab: 'seen' | 'watchlist' | 'lists'
  circleSection: 'received', // 'received' | 'members'
  server: null,        // { url, token, user: { id, username, visibility } } once connected (see sync.js); token '' = session over
  lastAccount: null,   // { url, id } this device was last synchronised with
  listLinks: {},       // short links: list id → token
  serverTmdbKey: '',   // TMDB key handed by the server, used instead of the personal key while connected
  syncCursor: 0,
  syncEpoch: '',       // copy of the server's database the cursor belongs to
  receivedSeenAt: null, // date of the latest list received that was seen; null: nothing received yet from this account
  lastSyncAt: null,    // ISO-8601
};

const MIRRORED = ['theme', 'lang'];

let cache = { ...DEFAULTS };
const listeners = new Set();

export async function loadSettings() {
  const stored = await db.entries('settings');
  cache = { ...DEFAULTS, ...stored };
  MIRRORED.forEach(mirror);
  return cache;
}

export function getSetting(key) {
  return cache[key];
}

export async function setSetting(key, value) {
  if (!(key in DEFAULTS)) throw new Error(`Unknown setting: ${key}`);
  cache[key] = value;
  if (MIRRORED.includes(key)) mirror(key);
  await db.put('settings', value, key);
  listeners.forEach((fn) => fn(key, value));
}

/** Subscribe to setting changes. Returns an unsubscribe function. */
export function onSettingChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function mirror(key) {
  try {
    localStorage.setItem(`cinedex.${key}`, cache[key]);
  } catch { /* storage blocked: startup falls back to defaults */ }
}
