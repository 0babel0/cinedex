// Thin TMDB API client. Supports both credential types:
//   - v3 "API Key"            → sent as ?api_key=…
//   - v4 "Read Access Token"  → sent as Authorization: Bearer …
// The key comes from settings and never leaves the device except to api.themoviedb.org.

import { getSetting } from './settings.js';

const API = 'https://api.themoviedb.org/3';
export const IMG = 'https://image.tmdb.org/t/p';

export class TmdbError extends Error {
  constructor(kind, status, message) {
    super(message || kind);
    this.kind = kind;     // 'nokey' | 'badkey' | 'offline' | 'timeout' | 'http' | 'notfound'
    this.status = status;
  }
}

/**
 * fetch + body reading, bounded in time. Without this, a connection that died while the app was
 * in the background leaves the request pending forever (endless loading).
 */
async function fetchWithTimeout(url, { signal, ...options }, ms, readBody) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; abort(); }, ms);
  try {
    return await readBody(await fetch(url, { ...options, signal: controller.signal }));
  } catch (err) {
    if (err instanceof TmdbError || signal?.aborted) throw err;
    throw new TmdbError(timedOut ? 'timeout' : 'offline');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

/** Returns 'v3', 'v4' or null for an unrecognized format. */
export function keyType(key) {
  const k = (key || '').trim();
  if (/^[a-f0-9]{32}$/i.test(k)) return 'v3';
  if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(k)) return 'v4';
  return null;
}

/** Key in use: the user's own one, else the one handed by their server. Empty when there is none. */
export function tmdbKey() {
  return getSetting('tmdbKey') || getSetting('serverTmdbKey');
}

export async function tmdbFetch(path, params = {}, { key = tmdbKey(), signal } = {}) {
  key = (key || '').trim();
  const type = keyType(key);
  if (!key) throw new TmdbError('nokey');
  if (!type) throw new TmdbError('badkey');

  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  const headers = { Accept: 'application/json' };
  if (type === 'v3') url.searchParams.set('api_key', key);
  else headers.Authorization = `Bearer ${key}`;

  const request = (ms) => fetchWithTimeout(url,
    { headers, signal, referrerPolicy: 'no-referrer', credentials: 'omit' }, ms, (res) => {
      if (res.status === 401) throw new TmdbError('badkey', 401);
      if (res.status === 404) throw new TmdbError('notfound', 404);
      if (!res.ok) throw new TmdbError('http', res.status, `TMDB HTTP ${res.status}`);
      return res.json();
    });
  try {
    return await request(6000);
  } catch (err) {
    if (err.kind !== 'timeout') throw err;
    return request(12000); // stale connection or slow network: one more try
  }
}

/** Checks a key against TMDB. Resolves to its type ('v3' | 'v4'), rejects with TmdbError. */
export async function testKey(key) {
  const data = await tmdbFetch('/authentication', {}, { key });
  if (!data || data.success === false) throw new TmdbError('badkey');
  return keyType(key);
}

// ---------- Search & details ----------

/** Movies and TV shows matching query (people are dropped). */
export async function searchMulti(query, { language, signal } = {}) {
  const data = await tmdbFetch('/search/multi', { query, language, include_adult: 'false' }, { signal });
  return (data.results || [])
    .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
    .map((r) => ({
      type: r.media_type,
      tmdbId: r.id,
      title: r.title ?? r.name ?? '',
      originalTitle: r.original_title ?? r.original_name ?? '',
      year: yearOf(r.release_date ?? r.first_air_date),
      posterPath: r.poster_path || null,
      overview: r.overview || '',
    }));
}

/**
 * Full details for one title, normalized to Cinedex fields (without user fields).
 * One request (credits + external ids appended); a second one only when the
 * localized synopsis is empty, to fall back to the English one.
 */
export async function getDetails(type, tmdbId, { language, signal, overviewFallback = true } = {}) {
  if (type !== 'movie' && type !== 'tv') throw new TmdbError('notfound', 404);
  const d = await tmdbFetch(`/${type}/${tmdbId}`,
    { language, append_to_response: 'credits,external_ids' }, { signal });

  let overview = (d.overview || '').trim();
  if (!overview && overviewFallback && language !== 'en-US') {
    try {
      const en = await tmdbFetch(`/${type}/${tmdbId}`, { language: 'en-US' }, { signal });
      overview = (en.overview || '').trim();
    } catch (err) {
      if (err.name === 'AbortError') throw err; // otherwise: keep the empty synopsis
    }
  }

  const movie = type === 'movie';
  return {
    id: `${type}:${d.id}`,
    tmdbId: d.id,
    type,
    imdbId: (movie ? d.imdb_id : d.external_ids?.imdb_id) || null,
    title: (movie ? d.title : d.name) || '',
    originalTitle: (movie ? d.original_title : d.original_name) || '',
    year: yearOf(movie ? d.release_date : d.first_air_date),
    runtime: movie ? (d.runtime || null) : null,
    seasons: movie ? null : (d.number_of_seasons || null),
    genres: (d.genres || []).map((g) => g.name),
    directors: movie
      ? (d.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name)
      : (d.created_by || []).map((c) => c.name),
    cast: (d.credits?.cast || [])
      .slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .slice(0, 8).map((c) => c.name),
    overview,
    posterPath: d.poster_path || null,
    metaLang: language || 'fr-FR',
    // Not stored in the diary (display only): people with TMDB ids, community score.
    people: {
      directors: movie
        ? (d.credits?.crew || []).filter((c) => c.job === 'Director').map(person)
        : (d.created_by || []).map(person),
      cast: (d.credits?.cast || [])
        .slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .slice(0, 8).map(person),
    },
    vote: d.vote_count ? { average: d.vote_average, count: d.vote_count } : null,
  };
}

/** Just what a list needs: { id, title, year, posterPath }. */
export async function getTitle(type, tmdbId, { language, signal } = {}) {
  const d = await tmdbFetch(`/${type}/${tmdbId}`, { language }, { signal });
  const movie = type === 'movie';
  return {
    id: `${type}:${d.id}`,
    title: (movie ? d.title : d.name) || '',
    year: yearOf(movie ? d.release_date : d.first_air_date),
    posterPath: d.poster_path || null,
  };
}

/**
 * Total minutes of each season of a show, in order, specials excluded; null for a season without
 * episodes yet. An episode without a runtime counts as an average one.
 */
export async function getSeasonRuntimes(tmdbId) {
  const show = await tmdbFetch(`/tv/${tmdbId}`);
  const numbers = (show.seasons || []).map((s) => s.season_number).filter((n) => n > 0).sort((a, b) => a - b);
  const seasons = [];
  for (let i = 0; i < numbers.length; i += 20) { // TMDB appends at most 20 responses
    const keys = numbers.slice(i, i + 20).map((n) => `season/${n}`);
    const data = await tmdbFetch(`/tv/${tmdbId}`, { append_to_response: keys.join(',') });
    seasons.push(...keys.map((k) => (data[k]?.episodes || []).map((e) => e.runtime || null)));
  }
  const known = seasons.flat().filter(Boolean);
  const average = known.length
    ? known.reduce((a, b) => a + b, 0) / known.length
    : show.episode_run_time?.[0] || show.last_episode_to_air?.runtime || 0;
  return seasons.map((episodes) => Math.round(episodes.reduce((sum, m) => sum + (m ?? average), 0)) || null);
}

/** IMDb id (tt…) → { type, tmdbId } or null. */
export async function findByImdb(imdbId) {
  const data = await tmdbFetch(`/find/${encodeURIComponent(imdbId)}`, { external_source: 'imdb_id' });
  const movie = data.movie_results?.[0];
  if (movie) return { type: 'movie', tmdbId: movie.id };
  const tv = data.tv_results?.[0];
  if (tv) return { type: 'tv', tmdbId: tv.id };
  // An episode link: open its show.
  const ep = data.tv_episode_results?.[0] || data.tv_season_results?.[0];
  if (ep?.show_id) return { type: 'tv', tmdbId: ep.show_id };
  return null;
}

export function posterUrl(path, size = 'w342') {
  return path ? `${IMG}/${size}${path}` : null;
}

/**
 * Downloads a poster as a Blob (stored in IndexedDB so lists never hit the network).
 * cache: 'reload' matters: image.tmdb.org only sends CORS headers when the request has an
 * Origin, without "Vary: Origin". A copy cached earlier by a plain <img> (no CORS headers)
 * would make this CORS fetch fail in Chrome, and the poster would never be stored.
 */
export async function fetchPoster(path, { size = 'w342', signal } = {}) {
  if (!path) return null;
  return fetchWithTimeout(posterUrl(path, size), {
    signal, cache: 'reload', mode: 'cors', referrerPolicy: 'no-referrer', credentials: 'omit',
  }, 20000, (res) => {
    if (!res.ok) throw new TmdbError('http', res.status);
    return res.blob();
  });
}

const person = (p) => ({ id: p.id, name: p.name });

/** A person and their movies / TV shows, newest first. Talk shows, news and reality TV are left out. */
export async function getPerson(personId, { language, signal } = {}) {
  const d = await tmdbFetch(`/person/${personId}`, { language, append_to_response: 'combined_credits' }, { signal });
  const NOISE = new Set([10763, 10764, 10767]); // News, Reality, Talk
  const CREW_JOBS = new Set(['Director', 'Creator', 'Screenplay', 'Writer', 'Novel', 'Story']);
  const credit = (c) => ({
    type: c.media_type,
    tmdbId: c.id,
    title: c.title ?? c.name ?? '',
    originalTitle: c.original_title ?? c.original_name ?? '',
    date: c.release_date || c.first_air_date || '',
    year: yearOf(c.release_date || c.first_air_date),
    posterPath: c.poster_path || null,
    role: c.character || c.job || '',
    votes: c.vote_count || 0,
  });
  const keep = (c) => (c.media_type === 'movie' || c.media_type === 'tv') && !(c.genre_ids || []).some((g) => NOISE.has(g));
  // One row per title; several jobs on the same title are merged ("Director, Writer").
  const group = (list) => {
    const map = new Map();
    for (const c of list) {
      const key = `${c.type}:${c.tmdbId}`;
      const prev = map.get(key);
      if (!prev) map.set(key, { ...c });
      else if (c.role && !prev.role.split(', ').includes(c.role)) prev.role = prev.role ? `${prev.role}, ${c.role}` : c.role;
    }
    // Upcoming / undated titles first, then newest first.
    return [...map.values()].sort((a, b) => (b.date || '9999').localeCompare(a.date || '9999'));
  };
  return {
    id: d.id,
    name: d.name || '',
    department: d.known_for_department || '',
    biography: (d.biography || '').trim(),
    birthday: d.birthday || null,
    deathday: d.deathday || null,
    profilePath: d.profile_path || null,
    cast: group((d.combined_credits?.cast || []).filter(keep).map(credit)),
    crew: group((d.combined_credits?.crew || []).filter((c) => keep(c) && CREW_JOBS.has(c.job)).map(credit)),
  };
}

function yearOf(date) {
  const y = parseInt((date || '').slice(0, 4), 10);
  return Number.isFinite(y) ? y : null;
}
