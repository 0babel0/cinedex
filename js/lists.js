// Lists of titles made to be shared. A list keeps what it needs to be shown without TMDB
// (title, year, poster path), so its titles don't have to be in the diary.

import * as db from './db.js';
import { changeOps } from './outbox.js';
import { MAX_LISTS, MAX_LIST_TITLES, listTitle, nextUpdate, sanitizeList } from './schema.js';

export class ListError extends Error {
  constructor(kind) { super(kind); this.kind = kind; } // 'tooMany' (lists) | 'full' (titles) | 'missing'
}

/** All lists, last modified first. */
export async function getLists() {
  return (await db.getAll('lists')).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getList(id) {
  return db.get('lists', id);
}

export async function createList({ name, description = '', items = [] }) {
  if ((await db.keys('lists')).length >= MAX_LISTS) throw new ListError('tooMany');
  if (items.length > MAX_LIST_TITLES) throw new ListError('full');
  const now = new Date().toISOString();
  const list = sanitizeList({ id: crypto.randomUUID(), name, description, items, createdAt: now, updatedAt: now });
  await db.write([{ store: 'lists', value: list }, ...changeOps('list', [list.id])]);
  return list;
}

/** Atomic edit: change(list) returns the fields to replace. Resolves to the new list. */
export function updateList(id, change) {
  return db.update('lists', id, (list) => {
    if (!list) throw new ListError('missing');
    return sanitizeList({ ...list, ...change(list), id, updatedAt: nextUpdate(list.updatedAt) });
  }, changeOps('list', [id]));
}

/** Adds titles (diary entries or TMDB metadata) at the end, skipping those already there. Resolves to the number added. */
export async function addToList(id, titles) {
  let added = 0;
  await updateList(id, (list) => {
    const have = new Set(list.items.map((i) => i.id));
    const fresh = titles.map(listTitle).filter((i) => i && !have.has(i.id) && have.add(i.id));
    if (list.items.length + fresh.length > MAX_LIST_TITLES) throw new ListError('full');
    added = fresh.length;
    return { items: [...list.items, ...fresh] };
  });
  return added;
}

export function removeFromList(id, titleId) {
  return updateList(id, (list) => ({ items: list.items.filter((i) => i.id !== titleId) }));
}

/** Moves a title by one place (step: -1 up, 1 down). */
export function moveInList(id, titleId, step) {
  return updateList(id, ({ items }) => {
    const from = items.findIndex((i) => i.id === titleId);
    const to = from + step;
    if (from < 0 || to < 0 || to >= items.length) return { items };
    const next = items.slice();
    [next[from], next[to]] = [next[to], next[from]];
    return { items: next };
  });
}

export async function deleteList(id) {
  const list = await getList(id);
  if (!list) return;
  await db.write([
    { store: 'lists', key: id, remove: true },
    ...changeOps('list', [id], { deletedAt: nextUpdate(list.updatedAt) }),
  ]);
}
