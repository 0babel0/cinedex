# Cinedex

A small, private, offline-first diary for the movies and TV shows you watch.

- **No backend, no account, no trackers** by default. Your diary lives in your browser's IndexedDB, on your device.
- **Bring your own TMDB key.** The only network calls go from your device to the TMDB API and its image server.
- **Installable PWA.** Works offline for browsing your list; only adding a title needs the network.
- **Optional self-hosted server.** Only if you want your diary on several devices and lists shared with
  a few people: see [Optional server](#optional-server). The app is complete without it.
- **Bilingual UI** (French by default, English), dark theme by default, light and auto themes available.

<p align="center">
  <img src="docs/screenshots/list.png" alt="Films: poster grid" width="200">
  <img src="docs/screenshots/detail.png" alt="Adding a title: detail sheet with half-star rating" width="200">
  <img src="docs/screenshots/mylist.png" alt="A list" width="200">
  <img src="docs/screenshots/stats.png" alt="Stats" width="200">
</p>

<sub>Screenshots use fictional titles and generated posters.</sub>

## Features

Three tabs (Add · Films · Stats), switched from the bottom bar or by swiping left / right.
Settings sit behind the gear icon.

- **Add**: search movies and TV shows as you type (TMDB `search/multi`), open a detail sheet
  (poster, localized and original title, year, runtime or seasons, TMDB community score, genres,
  director or creators, main cast, synopsis with English fallback), then save it as **Watched** or **Watchlist**
  with a half-star rating, notes, free tags and a watch date (or "no date"). The sheet stays open
  after saving, to keep editing. TV shows get a light progress
  tracker: status (watching / finished / dropped) and last season watched; the whole show counts as
  seen by default.
- **Films → Seen** (home screen): poster grid or compact list, text search (local title, original title, notes),
  sort (watch date, rating, title, release year) and filters (type, genre, tag, minimum rating).
  Open an entry to edit it (changes are saved automatically), log a rewatch or delete it.
- **People**: tap a director, creator or actor to see their filmography. It comes from the person's
  TMDB credits (by id), so a namesake title never shows up.
- **Films → Watchlist**: titles to watch as a checklist (tick a title once watched, with undo).
- **Films → Lists**: up to 100 lists of titles, picked from your diary or added from any sheet, in the
  order you choose. Sharing one makes a link that carries the whole list (up to 100 titles, about
  300 characters for 50): no server involved, a frozen copy that recipients can save to their own lists.
  They need a TMDB key to see titles and posters.
- **Stats**: counts, hours watched (total, movies, TV shows up to the last season watched),
  average rating, rating distribution, top genres, viewings per month and per year
  (titles without a date come first, as "Other").
- **Backup**: export to JSON (complete) or CSV (simplified), sent through the Android share sheet
  (Drive, Nextcloud, email…) when available; import a JSON export (merge).
- **Share a title**: the share button on any sheet sends a link to that title. Recipients who use
  Cinedex get the full sheet (in the installed app when their browser opens links in it); others
  get a preview card with the poster and a link to TMDB.
- **Share to Cinedex** (Android, app installed from Chrome): share a TMDB or IMDb link to Cinedex
  to open its detail sheet directly.

Posters are downloaded once (`w342`) when you add a title and stored in IndexedDB:
browsing your list never hits the network.

## Getting started

### 1. Get a TMDB API key

1. Create a free account on [themoviedb.org](https://www.themoviedb.org/signup).
2. Go to **Settings → API** ([direct link](https://www.themoviedb.org/settings/api)) and request
   an API key (type "Developer", personal use). The form asks for a short description and a URL:
   any honest answer works for personal use.
3. Copy either the **API Read Access Token** (v4, recommended, a long string starting with `eyJ`)
   or the **API Key** (v3, 32 characters). Cinedex accepts both.
4. In Cinedex, open **Settings** (gear icon) → paste the key → **Save & test**.

The key is stored only on your device and sent only to `api.themoviedb.org`.

### 2. Install the app

Open the Cinedex URL (for example `https://<user>.github.io/cinedex/`) and:

- **Android, Chrome**: menu ⋮ → **Install app**. Cinedex shows up in the app drawer like a regular app
  and can receive shared links.
- **Android, other browsers** (Brave, Firefox…): menu → **Add to home screen**. Works the same,
  but the icon carries the browser's badge and sharing links to Cinedex isn't available.
- **iPhone / iPad, Safari**: Share → **Add to Home Screen**.
- **Desktop, Chrome / Edge**: the install icon in the address bar.

Your data belongs to the browser you installed from: an entry added in Brave isn't visible in Chrome.
Use export / import to move it.

Updates are automatic: when a new version is published, the app offers to reload.

Notes on Android:

- On launch, Android first shows its own screen (the app icon on the app's background color),
  then Cinedex's splash continues from the same picture. The splash plays on cold starts only,
  not when the app reloads; pull-to-refresh is disabled.
- Some launchers (e.g. Huawei EMUI) put web app icons on their own white plate, which can leave a thin
  light edge around the icon. Launchers that support adaptive icons use the maskable icon instead.

## Backup format

**JSON** (complete, re-importable). Stable, indented with 2 spaces, versioned with `schemaVersion`:

```json
{
  "app": "cinedex",
  "schemaVersion": 2,
  "exportedAt": "2026-11-13T21:00:00.000Z",
  "items": [{
    "id": "movie:603",
    "tmdbId": 603, "type": "movie", "imdbId": "tt0133093",
    "title": "Matrix", "originalTitle": "The Matrix", "year": 1999,
    "runtime": 136, "seasons": null, "seasonRuntimes": null,
    "genres": ["Action", "Science-Fiction"],
    "directors": ["Lana Wachowski", "Lilly Wachowski"],
    "cast": ["Keanu Reeves", "Laurence Fishburne"],
    "overview": "…", "posterPath": "/abc.jpg", "metaLang": "fr-FR",
    "status": "watched",
    "rating": 4.5, "notes": "…", "tags": ["ciné"],
    "watches": ["2026-11-13"],
    "seriesStatus": null, "lastSeason": null,
    "createdAt": "2026-11-13T21:00:00.000Z", "updatedAt": "2026-11-13T21:00:00.000Z"
  }],
  "lists": [{
    "id": "5f0c1c9e-…", "name": "Winter evenings", "description": "", "visibility": "private",
    "items": [{ "id": "movie:603", "title": "Matrix", "year": 1999, "posterPath": "/abc.jpg" }],
    "createdAt": "2026-11-13T21:00:00.000Z", "updatedAt": "2026-11-13T21:00:00.000Z"
  }]
}
```

| Field | Meaning |
| --- | --- |
| `id` | `movie:<tmdbId>` or `tv:<tmdbId>`, unique key used for merging |
| `type` | `movie` or `tv` |
| `status` | `watched` or `watchlist` |
| `rating` | 0.5 to 5 in half points, or `null` |
| `watches` | watch dates (`YYYY-MM-DD`), one per viewing, sorted; empty on a watched title = seen at an unknown date |
| `seriesStatus` | TV only: `watching`, `finished`, `dropped` (or `null`) |
| `lastSeason` | TV only: last season watched (or `null`) |
| `metaLang` | language of the TMDB metadata (`fr-FR` / `en-US`) |
| `runtime` | minutes (movies); `seasons`: number of seasons (TV) |
| `seasonRuntimes` | TV only: total minutes of each season, in order (or `null`; fetched again when missing) |

`lists[].visibility` (`private` or `members`) only matters with a server.
Version 1 files (without lists) are still accepted.

**Import** merges by `id`: when both sides have an entry, the one with the most recent `updatedAt` wins.
Posters aren't part of the export; they are downloaded again after the import.

**CSV** (simplified, for spreadsheets): type, titles, year, status, rating, watch dates, tags, notes,
genres, directors, series progress and ids. Lists are joined with `; `. Not re-importable.

## Optional server

A small server you can host yourself, for you and the people you invite. It adds:

- **an account**: the same diary and lists on all your devices, kept in sync. Each device still has
  everything: it works offline, or with the server down, and catches up later. When the same entry was
  edited on two devices, the latest edit wins;
- **a "Circle" tab**: lists sent to you, and what the other members chose to show: nothing, their
  lists (default), their diary (titles, stars and total hours), or everything (comments, tags and dates too).
  The server filters, not the app;
- **short links** to lists: anyone can open them, without an account or a TMDB key. They follow your
  edits, and you can turn them off;
- **the TMDB key** for everyone, if you put yours on the server: it replaces the personal key while
  connected. It is copied to the members' devices, so they can read it. Check that this fits the
  [TMDB API terms](https://www.themoviedb.org/api-terms-of-use); otherwise leave it empty and
  each member uses their own.

The app itself stays where it is hosted: the server only holds the data and the pages of shared lists.

### Host it

You need Docker and a reverse proxy that provides HTTPS (the example is written for Traefik), with a
domain name reachable by the members. The image is built for amd64 and arm64.

1. Copy [`server/compose.example.yml`](server/compose.example.yml) as `compose.yml` and
   [`server/.env.example`](server/.env.example) as `.env` into the same folder.
2. Fill in `.env`: at least `CINEDEX_HOST` and `INVITE_CODE` (`openssl rand -hex 12` makes a good one).
3. Create the data folder. The server doesn't run as root: the folder has to belong to user 1000.
   `mkdir data && sudo chown 1000:1000 data`
4. `docker compose up -d`
5. In Cinedex: **Settings → Server → Connect to a server**, then **New account**.

Once everybody has joined, close the registrations: leave `INVITE_CODE` empty in `.env` and run
`docker compose up -d` again. Existing accounts keep working.

```sh
docker compose exec cinedex node server/cli.js users
docker compose exec cinedex node server/cli.js reset-password <user>  # prints a new one
docker compose exec cinedex node server/cli.js delete-user <user>     # with everything they stored there
```

Everything is in one SQLite file, `data/cinedex.db`, copied once a day to `data/backups` (7 kept).
To restore one: stop the container, put the copy back as `cinedex.db` and remove `cinedex.db-wal` and
`cinedex.db-shm`. The devices notice it and send again what the copy misses (titles
deleted since then come back).

### Security

- Passwords are hashed with scrypt; the app never stores them. Each device has its own random token,
  stored hashed on the server, that you can revoke from another device.
- Members change their username or password in **Settings → Server → Account**.
- Failed logins are limited per address and per account.
- The server is reachable from the app's address only (CORS), apart from shared lists.
- The administrator of a server can read what its members store there.
- All sites under one `<user>.github.io` share the same browser storage: only publish code you trust
  next to your copy of Cinedex.

Without Docker: Node 22.13 or later, no dependency. `PUBLIC_URL=https://… node server/index.js`
(settings in `server/config.js`).

## Development

No build step, no dependencies: plain ES modules served as static files.

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

- The service worker caches the app shell: in DevTools → Application → Service Workers,
  tick **Update on reload** while developing.
- On each release, bump `CACHE_VERSION` in `sw.js` and `APP_VERSION` in `js/version.js`
  (and list any new file in `SHELL`).
- A strict Content-Security-Policy in `index.html` only runs the app's own scripts. Connections are
  limited to `https:`, since the address of a server is up to the user; without one, only
  `api.themoviedb.org` and `image.tmdb.org` are contacted (checked by the tests).
- Tests (Node 22.13+; Playwright has to be installed for the end-to-end ones, TMDB is simulated):
  `node --test tests/*.test.mjs` and `node --test tests/*.e2e.mjs`.
- A new `APP_VERSION` on `main` publishes the server image and tags the commit
  (`.github/workflows/server.yml`).
- App icons: edit `icons/icon.svg` (full-bleed square on the manifest background color, mark inside the
  maskable safe zone) and export the PNGs with a renderer that keeps transparency. `assets/mark.svg`
  (same framing, no background) is the splash logo.

Code map:

| Path | Role |
| --- | --- |
| `js/app.js` | startup, hash router, swipe between tabs, service worker registration |
| `js/pages.js` | heavy tabs kept ready between two visits |
| `js/db.js`, `js/items.js`, `js/posters.js` | IndexedDB, entries, poster Blobs |
| `js/runtimes.js`, `js/totals.js` | season lengths, watch time (totals shared with the server) |
| `js/tmdb.js` | TMDB client (v3 key or v4 token) |
| `js/schema.js` | data model and validation, shared with the server |
| `js/lists.js`, `js/listcode.js`, `js/listshare.js` | lists, link format, sharing |
| `js/backup.js`, `js/share.js` | export / import, title links and share target |
| `js/api.js`, `js/sync.js`, `js/outbox.js` | optional server: client, synchronisation, pending changes |
| `js/views/` | one file per page |
| `server/` | the optional server |
| `sw.js` | offline app shell |

### Deploy your own copy

Fork the repository, then in **Settings → Pages** set **Source: GitHub Actions**.
Every push to `main` publishes the site with the workflow in `.github/workflows/pages.yml`.
GitHub Pages on a free plan requires a public repository.

## Credits

<img src="assets/tmdb.svg" alt="TMDB" width="160">

This product uses the TMDB API but is not endorsed or certified by TMDB.

## License

[MIT](LICENSE)
