// What a diary adds up to, shared by the app and the server: no DOM, no IndexedDB in here.

/** Number of viewings. A watched title without any date was seen once, at an unknown date. */
export function viewCount(item) {
  return Math.max(1, item.watches?.length || 0);
}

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

/**
 * Totals of the watched titles. Movie rewatches count: each viewing adds the runtime again. A show
 * counts once, up to the last season seen (its dates may be the seasons of a single run).
 */
export function diaryTotals(watched) {
  const movies = watched.filter((i) => i.type === 'movie');
  const shows = watched.filter((i) => i.type === 'tv');
  return {
    movies: movies.length,
    shows: shows.length,
    movieMinutes: movies.reduce((sum, m) => sum + (m.runtime || 0) * viewCount(m), 0),
    showMinutes: shows.reduce((sum, s) => sum + (showMinutes(s) || 0), 0),
  };
}
