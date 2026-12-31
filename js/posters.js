// Poster Blobs (IndexedDB), so lists never touch the network.
// Chromium keeps every decoded <img> it has shown in a cache (~700 KB per poster, 400 MB after
// scrolling through 500 titles), even once the <img> is gone. Lists draw their posters on canvases
// instead, only around the screen: the app decides when that memory is released.

import * as db from './db.js';
import { fetchPoster } from './tmdb.js';

const urls = new Map(); // id → object URL, only for the titles opened during this session

// Posters requested in the same tick are read in a single transaction.
let batch = null;
function readPoster(id) {
  if (!batch) {
    const ids = [];
    batch = { ids, blobs: Promise.resolve().then(() => { batch = null; return db.getMany('posters', ids); }) };
  }
  const i = batch.ids.push(id) - 1;
  return batch.blobs.then((blobs) => blobs[i]);
}

/** Ids of the stored posters. */
export async function posterIds() {
  return new Set(await db.keys('posters'));
}

/** Object URL of one poster (or null), for a title page. */
export async function posterUrl(id) {
  if (!urls.has(id)) {
    const blob = await readPoster(id);
    if (!(blob instanceof Blob)) return null;
    if (!urls.has(id)) urls.set(id, URL.createObjectURL(blob));
  }
  return urls.get(id);
}

/** Call after a poster was written or deleted. */
export function setPoster(id) {
  if (urls.has(id)) URL.revokeObjectURL(urls.get(id));
  urls.delete(id);
}

// ---------- Posters in lists ----------

const tracked = new WeakMap(); // holder → { id, near: Set of observers seeing it }

function onIntersect(entries, observer) {
  for (const { target, isIntersecting } of entries) {
    // Page put aside (see pages.js): keeps the few posters it was showing, to come back at once.
    if (!target.isConnected && target.closest('[data-kept]')) continue;
    const state = tracked.get(target);
    const before = state.near.size;
    if (isIntersecting) state.near.add(observer); else state.near.delete(observer);
    if (!before && state.near.size) draw(target, state);
    else if (before && !state.near.size) clear(target);
  }
}

async function draw(holder, state) {
  try {
    const blob = await readPoster(state.id);
    if (!blob || !state.near.size) return;
    const bitmap = await createImageBitmap(blob);
    if (state.near.size && !holder.firstChild) {
      // Drawn at the size shown, never larger than the stored poster.
      const width = Math.min(bitmap.width, Math.round(holder.clientWidth * devicePixelRatio) || bitmap.width);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = Math.round(width * bitmap.height / bitmap.width);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      holder.append(canvas);
    }
    bitmap.close();
  } catch (err) {
    console.info('Poster not drawn:', state.id, err.message); // tried again next time it comes near
  }
}

function clear(holder) {
  const canvas = holder.firstChild;
  if (!canvas) return;
  canvas.remove();
  canvas.width = canvas.height = 0; // releases the pixels now, without waiting for the GC
}

/** The posters drawn in this page stay when it leaves the document, until releasePosters(). */
export function keepPosters(page) {
  page.dataset.kept = 'yes';
}

export function releasePosters(page) {
  delete page.dataset.kept;
  if (!page.isConnected) page.querySelectorAll('.poster-canvas').forEach(clear);
}

let observers = null;

/** Element showing a stored poster: drawn when it comes near the screen, released when it leaves. */
export function posterThumb(id) {
  const holder = document.createElement('span');
  holder.className = 'poster-canvas';
  holder.setAttribute('aria-hidden', 'true');
  tracked.set(holder, { id, near: new Set() });
  observers ??= [
    // One screen ahead, in both directions of the scrolling view…
    new IntersectionObserver(onIntersect, { root: document.getElementById('view'), rootMargin: '100% 0px' }),
    // …and the neighbouring tab, rendered beside the view during a swipe.
    new IntersectionObserver(onIntersect, { rootMargin: '0px 100%' }),
  ];
  observers.forEach((o) => o.observe(holder));
  return holder;
}

/**
 * Downloads posters missing from IndexedDB (e.g. after an import). Runs a few at a time.
 * onProgress(done, total). Resolves to the number of posters fetched.
 */
export function fetchMissingPosters(onProgress) {
  downloads = downloads.then(() => downloadMissing(onProgress), () => downloadMissing(onProgress));
  return downloads;
}

let downloads = Promise.resolve(); // one pass at a time, so that nothing is downloaded twice

async function downloadMissing(onProgress = () => {}) {
  if (!navigator.onLine) return 0;
  const [items, have] = await Promise.all([db.getAll('items'), posterIds()]);
  const todo = items.filter((i) => i.posterPath && !have.has(i.id));
  if (!todo.length) return 0;

  const total = todo.length;
  let done = 0;
  let fetched = 0;
  const worker = async () => {
    while (todo.length) {
      const item = todo.shift();
      try {
        const blob = await fetchPoster(item.posterPath);
        if (blob) {
          await db.put('posters', blob, item.id);
          setPoster(item.id);
          fetched++;
        }
      } catch { /* offline or missing image: retried on a later launch */ }
      onProgress(++done, total);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return fetched;
}
