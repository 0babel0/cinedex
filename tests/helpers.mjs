// Shared by the end-to-end tests: static site, scripted browser, recorded TMDB answers.
// Playwright is not a dependency of the project: it has to be installed on the machine.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const { chromium, devices } = createRequire(import.meta.url)('playwright');
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

export async function serveSite() {
  const server = http.createServer((req, res) => {
    let p = new URL(req.url, 'http://x').pathname;
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, r));
  return { url: `http://localhost:${server.address().port}/`, close: () => server.close() };
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGNgaGj4DwQMCAoAPu4H+eBMyvUAAAAASUVORK5CYII=', 'base64');
export const TMDB_KEY = '0123456789abcdef0123456789abcdef';
const TITLES = { movie: { 603: 'Matrix', 550: 'Fight Club', 27205: 'Inception' }, tv: { 1399: 'Game of Thrones' } };

function details(type, id) {
  const name = TITLES[type][id];
  if (!name) return null;
  const common = { id, overview: `Synopsis ${name}`, poster_path: `/${type}${id}.jpg`, genres: [{ id: 1, name: 'Drame' }], vote_count: 10, vote_average: 8, credits: { cast: [{ id: 1, name: 'Acteur', order: 0 }], crew: [] }, external_ids: {} };
  return type === 'movie'
    ? { ...common, title: name, original_title: name, release_date: '1999-03-30', runtime: 120, imdb_id: 'tt0000001' }
    : { ...common, name, original_name: name, first_air_date: '2011-04-17', number_of_seasons: 1, seasons: [{ season_number: 1 }], 'season/1': { episodes: [{ runtime: 60 }] } };
}

/** Browser context as a phone; every TMDB call is answered from here and listed in `calls`. */
export async function phone(browser, options = {}) {
  const context = await browser.newContext({ ...devices['Pixel 7'], locale: 'fr-FR', serviceWorkers: 'block', ...options });
  const errors = [];
  const hosts = new Set();
  context.on('request', (r) => hosts.add(new URL(r.url()).host));
  const cors = { 'access-control-allow-origin': '*' };
  await context.route('https://image.tmdb.org/**', (r) => r.fulfill({ body: PNG, contentType: 'image/png', headers: cors }));
  await context.route('https://api.themoviedb.org/**', (r) => {
    const url = new URL(r.request().url());
    const key = url.searchParams.get('api_key');
    const json = (status, body) => r.fulfill({ status, json: body, headers: cors });
    if (key !== TMDB_KEY) return json(401, {});
    const m = /^\/3\/(movie|tv)\/(\d+)$/.exec(url.pathname);
    if (m) { const d = details(m[1], Number(m[2])); return json(d ? 200 : 404, d || {}); }
    if (url.pathname === '/3/search/multi') {
      const q = url.searchParams.get('query').toLowerCase();
      const results = Object.entries(TITLES).flatMap(([type, list]) => Object.keys(list).map((id) => ({ ...details(type, Number(id)), media_type: type }))).filter((x) => (x.title || x.name).toLowerCase().includes(q));
      return json(200, { results });
    }
    return json(200, {});
  });
  context.setDefaultTimeout(6000);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  return { context, page, errors, hosts };
}

export function item(id, patch = {}) {
  const [type, n] = id.split(':');
  const at = '2026-01-01T00:00:00.000Z';
  return {
    id, tmdbId: Number(n), type, imdbId: null, title: `Titre ${n}`, originalTitle: '', year: 2000, runtime: 100, seasons: null, seasonRuntimes: null,
    genres: ['Drame'], directors: [], cast: [], overview: '', posterPath: null, metaLang: 'fr-FR', status: 'watched', rating: 4, notes: '', tags: [],
    watches: ['2026-01-01'], seriesStatus: null, lastSeason: null, createdAt: at, updatedAt: at, ...patch,
  };
}

/** Fills the diary the way version 1.3 left it (database version 1), before the app runs. */
export async function seedV1(page, url, items, settings = {}) {
  await page.goto(`${url}assets/logo.svg`);
  await page.evaluate(([items, settings]) => new Promise((resolve, reject) => {
    const req = indexedDB.open('cinedex', 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore('items', { keyPath: 'id' });
      s.createIndex('status', 'status');
      s.createIndex('updatedAt', 'updatedAt');
      req.result.createObjectStore('posters');
      req.result.createObjectStore('settings');
    };
    req.onsuccess = () => {
      const tx = req.result.transaction(['items', 'settings'], 'readwrite');
      items.forEach((i) => tx.objectStore('items').put(i));
      Object.entries(settings).forEach(([k, v]) => tx.objectStore('settings').put(v, k));
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), [items, settings]);
}
