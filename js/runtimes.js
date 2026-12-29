// Watch time. A movie carries its runtime; a TV show needs the length of each season, fetched
// from TMDB once and stored in the entry (seasonRuntimes), so that Stats work offline.

import * as db from './db.js';
import { getSetting } from './settings.js';
import { getAllItems } from './items.js';
import { getSeasonRuntimes } from './tmdb.js';

/** Number of seasons seen; null when the entry doesn't tell (in progress or dropped, no last season). */
export function seasonsSeen(item) {
  if (item.lastSeason) return item.lastSeason;
  if (item.seriesStatus === 'watching' || item.seriesStatus === 'dropped') return null;
  return item.seasonRuntimes?.length || item.seasons || null;
}

/** Minutes spent on a TV show: every season up to the last one seen, once. null when unknown. */
export function showMinutes(item) {
  const seen = seasonsSeen(item);
  if (!seen) return null;
  return (item.seasonRuntimes || []).slice(0, seen).reduce((sum, m) => sum + (m || 0), 0) || null;
}

function isMissing(item) {
  if (item.type !== 'tv' || item.status !== 'watched') return false;
  // A season released after the last fetch is missing or still empty.
  return !item.seasonRuntimes || (item.lastSeason > 0 && !item.seasonRuntimes[item.lastSeason - 1]);
}

const tried = new Set(); // "id:lastSeason" TMDB had no answer for: not asked again until next launch
let running = null;

/** Fetches the season lengths missing from watched shows. Resolves to true when something was stored. */
export function fetchMissingRuntimes() {
  running ??= run().finally(() => { running = null; });
  return running;
}

async function run() {
  if (!navigator.onLine || !getSetting('tmdbKey')) return false;
  const key = (i) => `${i.id}:${i.lastSeason}`;
  let stored = false;
  for (const item of (await getAllItems()).filter((i) => isMissing(i) && !tried.has(key(i)))) {
    try {
      const seasonRuntimes = await getSeasonRuntimes(item.tmdbId);
      // Not a user edit: updatedAt stays, or this copy would win over a real edit when importing.
      await db.update('items', item.id, (current) => {
        if (!current) throw new Error(`No item ${item.id}`); // deleted meanwhile
        return { ...current, seasonRuntimes };
      });
      stored = true;
      if (!isMissing({ ...item, seasonRuntimes })) continue;
    } catch (err) {
      if (['offline', 'timeout', 'badkey'].includes(err.kind)) break; // the next ones would fail too
      console.info('Season runtimes skipped:', item.id, err.message);
    }
    tried.add(key(item));
  }
  return stored;
}
