// Data model of the diary, shared by the app and the server: no DOM, no IndexedDB in here.
// Everything read from a file, a link or the network goes through sanitizeItem / sanitizeList.

export const SCHEMA_VERSION = 2; // 1: diary only; 2: + lists

export const MAX_LISTS = 100;       // per person
export const MAX_LIST_TITLES = 500; // per list
export const MAX_LIST_NAME = 80;
export const MAX_LIST_DESCRIPTION = 500;

/** Who sees a list on a server: its owner only, or every member. A link is a separate matter. */
export const LIST_VISIBILITIES = ['private', 'members'];
/** What the other members see of someone: nothing, shared lists, + titles and ratings, + comments, dates and tags. */
export const PROFILE_VISIBILITIES = ['hidden', 'lists', 'diary', 'full'];

/** Field order of an exported item (keeps the JSON stable and readable). */
const ITEM_FIELDS = [
  'id', 'tmdbId', 'type', 'imdbId', 'title', 'originalTitle', 'year', 'runtime', 'seasons', 'seasonRuntimes',
  'genres', 'directors', 'cast', 'overview', 'posterPath', 'metaLang',
  'status', 'rating', 'notes', 'tags', 'watches', 'seriesStatus', 'lastSeason',
  'createdAt', 'updatedAt',
];
const LIST_FIELDS = ['id', 'name', 'description', 'visibility', 'items', 'createdAt', 'updatedAt'];

const ordered = (fields, value) => Object.fromEntries(fields.map((f) => [f, value[f] ?? null]));
export const orderedItem = (item) => ordered(ITEM_FIELDS, item);
export const orderedList = (list) => ordered(LIST_FIELDS, list);

const str = (v) => (typeof v === 'string' ? v : '');
const strOrNull = (v) => (typeof v === 'string' && v ? v : null);
const int = (v) => (Number.isInteger(v) ? v : null);
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TITLE_ID = /^(movie|tv):([1-9]\d{0,9})$/;
const LIST_ID = /^[\w-]{8,64}$/;
const posterPath = (v) => (typeof v === 'string' && /^\/[\w.-]+$/.test(v) ? v : null);

/** Any parseable date as a UTC ISO string, so that dates compare as strings; null otherwise. */
export function isoDate(v) {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(ms) || ms < 0 ? null : new Date(ms).toISOString();
}

/** "movie:603" → { type: 'movie', tmdbId: 603 }, or null. */
export function parseTitleId(id) {
  const m = TITLE_ID.exec(id);
  return m && { type: m[1], tmdbId: Number(m[2]) };
}

export function isListId(id) {
  return typeof id === 'string' && LIST_ID.test(id);
}

/**
 * updatedAt of a new edit: now, but always after the version it replaces. Otherwise an edit made on
 * a device whose clock is late would lose against the older version it was made from.
 */
export function nextUpdate(previous) {
  const before = Date.parse(previous) || 0;
  return new Date(Math.max(Date.now(), before + 1)).toISOString();
}

/** Validates and normalizes one diary entry; returns null when unusable. */
export function sanitizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ref = parseTitleId(raw.id);
  if (!ref || !str(raw.title)) return null;
  const { type } = ref;
  const now = new Date().toISOString();
  return orderedItem({
    id: raw.id,
    tmdbId: ref.tmdbId,
    type,
    imdbId: strOrNull(raw.imdbId),
    title: raw.title,
    originalTitle: str(raw.originalTitle),
    year: int(raw.year),
    runtime: int(raw.runtime),
    seasons: int(raw.seasons),
    seasonRuntimes: type === 'tv' && Array.isArray(raw.seasonRuntimes) ? raw.seasonRuntimes.map(int) : null,
    genres: strings(raw.genres),
    directors: strings(raw.directors),
    cast: strings(raw.cast),
    overview: str(raw.overview),
    posterPath: posterPath(raw.posterPath),
    metaLang: strOrNull(raw.metaLang),
    status: raw.status === 'watchlist' ? 'watchlist' : 'watched',
    rating: typeof raw.rating === 'number' && raw.rating >= 0.5 && raw.rating <= 5 ? Math.round(raw.rating * 2) / 2 : null,
    notes: str(raw.notes),
    tags: [...new Set(strings(raw.tags))],
    watches: [...new Set(strings(raw.watches).filter((d) => DATE.test(d)))].sort(),
    seriesStatus: type === 'tv' && ['watching', 'finished', 'dropped'].includes(raw.seriesStatus) ? raw.seriesStatus : null,
    lastSeason: type === 'tv' ? int(raw.lastSeason) : null,
    createdAt: isoDate(raw.createdAt) || now,
    updatedAt: isoDate(raw.updatedAt) || isoDate(raw.createdAt) || now,
  });
}

/** What a list keeps of a title: enough to show it without TMDB. Accepts diary entries and TMDB metadata. */
export function listTitle(raw) {
  if (!raw || !parseTitleId(raw.id) || !str(raw.title)) return null;
  return { id: raw.id, title: raw.title.slice(0, 300), year: int(raw.year), posterPath: posterPath(raw.posterPath) };
}

/** Validates and normalizes one list; returns null when unusable. */
export function sanitizeList(raw) {
  if (!raw || typeof raw !== 'object' || !isListId(raw.id)) return null;
  const name = str(raw.name).trim().slice(0, MAX_LIST_NAME);
  if (!name) return null;
  const titles = new Map();
  for (const entry of Array.isArray(raw.items) ? raw.items : []) {
    const title = listTitle(entry);
    if (title && !titles.has(title.id) && titles.size < MAX_LIST_TITLES) titles.set(title.id, title);
  }
  const now = new Date().toISOString();
  return orderedList({
    id: raw.id,
    name,
    description: str(raw.description).trim().slice(0, MAX_LIST_DESCRIPTION),
    visibility: LIST_VISIBILITIES.includes(raw.visibility) ? raw.visibility : 'private',
    items: [...titles.values()],
    createdAt: isoDate(raw.createdAt) || now,
    updatedAt: isoDate(raw.updatedAt) || isoDate(raw.createdAt) || now,
  });
}
