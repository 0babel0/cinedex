// Export (JSON + simplified CSV) and import (JSON merge) of the diary and the lists.
// Posters are not exported: they are downloaded again after an import.

import * as db from './db.js';
import { getAllItems, today } from './items.js';
import { setSetting } from './settings.js';
import { setPoster } from './posters.js';
import { getLists } from './lists.js';
import { changeOps } from './outbox.js';
import { SCHEMA_VERSION, MAX_LISTS, orderedItem, orderedList, sanitizeItem, sanitizeList } from './schema.js';

function byId(a, b) {
  return a.id.localeCompare(b.id, 'en', { numeric: true });
}

export async function exportJson() {
  const items = (await getAllItems()).sort(byId).map(orderedItem);
  const lists = (await getLists()).map(orderedList);
  const data = { app: 'cinedex', schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), items, lists };
  return new File([JSON.stringify(data, null, 2) + '\n'], `cinedex-${today()}.json`, { type: 'application/json' });
}

export async function exportCsv() {
  const cols = ['type', 'title', 'originalTitle', 'year', 'status', 'rating', 'watches', 'tags', 'notes',
    'genres', 'directors', 'seriesStatus', 'lastSeason', 'tmdbId', 'imdbId'];
  const cell = (v) => {
    const s = Array.isArray(v) ? v.join('; ') : v == null ? '' : String(v);
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = (await getAllItems()).sort(byId).map((i) => cols.map((c) => cell(i[c])).join(','));
  // BOM so spreadsheet apps read UTF-8 accents correctly.
  return new File(['﻿' + [cols.join(','), ...rows].join('\r\n') + '\r\n'], `cinedex-${today()}.csv`, { type: 'text/csv' });
}

/**
 * Hands a file to the OS share sheet (Drive, Nextcloud, mail…) when supported, else downloads it.
 * Resolves to 'shared' | 'downloaded' | 'cancelled'.
 */
export async function shareOrDownload(file) {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return 'shared';
    } catch (err) {
      if (err.name === 'AbortError') return 'cancelled';
      // Some browsers expose share() but refuse files at call time: fall back to a download.
    }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'downloaded';
}

export async function markExported() {
  await setSetting('lastExportAt', new Date().toISOString());
}

export class ImportError extends Error {
  constructor(kind) { super(kind); this.kind = kind; } // 'format' | 'newer'
}

/**
 * Merges an export into the local data: per id, the entry with the most recent updatedAt wins.
 * Resolves to { added, updated, skipped, invalid, lists } (lists: number added or updated).
 */
export async function importJson(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new ImportError('format');
  }
  if (data?.app !== 'cinedex' || !Array.isArray(data.items)) throw new ImportError('format');
  if (typeof data.schemaVersion !== 'number' || data.schemaVersion > SCHEMA_VERSION) throw new ImportError('newer');

  const local = new Map((await getAllItems()).map((i) => [i.id, i]));
  const result = { added: 0, updated: 0, skipped: 0, invalid: 0, lists: 0 };
  const ops = [];
  const stale = [];
  for (const raw of data.items) {
    const item = sanitizeItem(raw);
    if (!item) { result.invalid++; continue; }
    const mine = local.get(item.id);
    if (!mine) result.added++;
    else if (Date.parse(item.updatedAt) > Date.parse(mine.updatedAt || 0)) result.updated++;
    else { result.skipped++; continue; }
    ops.push({ store: 'items', value: item });
    // Different poster: drop the stored one, it gets downloaded again.
    if (mine && mine.posterPath !== item.posterPath) stale.push(item.id);
  }
  const localLists = new Map((await getLists()).map((l) => [l.id, l]));
  for (const raw of Array.isArray(data.lists) ? data.lists : []) {
    const list = sanitizeList(raw);
    const mine = list && localLists.get(list.id);
    if (!list || (!mine && localLists.size >= MAX_LISTS)) { result.invalid++; continue; }
    if (mine && Date.parse(list.updatedAt) <= Date.parse(mine.updatedAt)) continue;
    localLists.set(list.id, list);
    result.lists++;
    ops.push({ store: 'lists', value: list });
  }
  if (ops.length) {
    const ids = (store) => ops.filter((o) => o.store === store).map((o) => o.value.id);
    await db.write([...ops, ...changeOps('item', ids('items')), ...changeOps('list', ids('lists'))]);
  }
  if (stale.length) {
    await db.write(stale.map((key) => ({ store: 'posters', key, remove: true })));
    stale.forEach((id) => setPoster(id));
  }
  return result;
}
