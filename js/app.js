// App entry: loads settings, wires the hash router, registers the service worker.

import { openDB } from './db.js';
import { loadSettings, getSetting, setSetting, onSettingChange } from './settings.js';
import { applyI18n, t, errorText } from './i18n.js';
import { consumeShare } from './share.js';
import { fetchMissingPosters } from './posters.js';
import { fetchMissingRuntimes } from './runtimes.js';
import { h, toast, isStandalone } from './ui.js';
import * as addView from './views/add.js';
import { setSearchQuery } from './views/add.js';
import * as filmsView from './views/films.js';
import * as circleView from './views/circle.js';
import * as memberView from './views/member.js';
import * as receivedView from './views/received.js';
import * as statsView from './views/stats.js';
import * as listPageView from './views/listpage.js';
import * as sharedView from './views/shared.js';
import * as settingsView from './views/settings.js';
import * as itemView from './views/item.js';
import * as personView from './views/person.js';
import { isConnected } from './api.js';
import { markReceivedSeen, onNewReceived, startSync, onRemoteChange } from './sync.js';
import { buildPage, isHeavy, keptPage } from './pages.js';
import { newDot, trackHistory, runLeaveHook } from './nav.js';
import { saveScroll, restoreScroll, savedScroll, tabScroll } from './scroll.js';
import { skeleton } from './views/sheet.js';

const TABS = { add: addView, films: filmsView, circle: circleView, stats: statsView };
const ROUTES = {
  ...TABS, settings: settingsView, item: itemView, person: personView, mylist: listPageView, shared: sharedView,
  member: memberView, received: receivedView,
};
const SERVER_ROUTES = ['circle', 'member', 'received'];
const HOME = 'films';
const RENDER_TIMEOUT = 12000;
// Tabs made of sections: #/films/seen… The setting remembers the last one used.
const TAB_SECTIONS = {
  films: { ids: ['seen', 'watchlist', 'lists'], setting: 'filmsSection' },
  circle: { ids: ['received', 'members'], setting: 'circleSection' },
};
const OLD_ROUTES = { list: 'films/seen', watchlist: 'films/watchlist' }; // before 2.0

const tabOrder = () => (isConnected() ? ['add', 'films', 'circle', 'stats'] : ['add', 'films', 'stats']); // same order as the tab bar

/** Address of a tab, with its last section when it has some. */
const tabPath = (tab) => (TAB_SECTIONS[tab] ? `${tab}/${getSetting(TAB_SECTIONS[tab].setting)}` : tab);

/** Tab shown at this address, or null for any other page (a title opened from Add isn't the tab itself). */
function tabOf(path) {
  const [tab, section] = (path || '').split('/');
  return tabOrder().includes(tab) && (TAB_SECTIONS[tab] || !section) ? tab : null;
}

const viewEl = document.getElementById('view');
let lastTab = HOME; // address of the last tab
let currentPath = null;
let renderToken = 0;
// Page pre-rendered by a swipe, taken as-is by the next render of the same path.
let adopted = null;

/**
 * "#/add/movie/603?t=Matrix" →
 * { route: 'add', params: ['movie', '603'], query: URLSearchParams, path: 'add/movie/603' }
 */
function parseRoute() {
  const [rawPath, rawQuery = ''] = location.hash.replace(/^#\/?/, '').split('?');
  let [name, ...params] = (OLD_ROUTES[rawPath] ?? rawPath).split('/').filter(Boolean).map(safeDecode);
  const known = Object.hasOwn(ROUTES, name ?? '') && (isConnected() || !SERVER_ROUTES.includes(name));
  const route = known ? name : HOME;
  const sections = TAB_SECTIONS[route];
  if (sections) params = [known && sections.ids.includes(params[0]) ? params[0] : getSetting(sections.setting)];
  return {
    route,
    params: known || sections ? params : [],
    query: new URLSearchParams(rawQuery),
    path: [route, ...(known || sections ? params : [])].join('/'),
  };
}

/** A malformed link must not break the router. */
function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Page of a tab: the one kept from the last visit when it is still up to date. */
function tabPage(path) {
  const [route, ...params] = path.split('/');
  return keptPage(path) ?? buildPage(path, () => ROUTES[route].render({ back: path, params, query: new URLSearchParams() }));
}

function render(route, ctx) {
  return TAB_SECTIONS[route] || (TABS[route] && !ctx.params.length) ? tabPage([route, ...ctx.params].join('/')) : ROUTES[route].render(ctx);
}

const seenPages = new WeakSet();
/**
 * Cards out of the screen only have an estimated height (content-visibility in app.css). A new page
 * shown directly at a position needs the real ones; the browser then remembers them until the page
 * leaves the document (see rememberHeights).
 */
function layOutExactly(page, y) {
  const isNew = !seenPages.has(page);
  seenPages.add(page);
  if (!isNew || !y) return;
  page.classList.add('exact');
  setTimeout(() => page.classList.remove('exact'), 1000);
}

/** Notes the heights of a page about to be put aside, to find the same position when it comes back. */
function rememberHeights(page) {
  if (!page?.dataset.kept) return;
  const rows = [...page.querySelectorAll('.poster-grid > li, .list-page .results > li')];
  const heights = rows.map((row) => `auto ${row.getBoundingClientRect().height}px`); // all reads first
  rows.forEach((row, i) => { if (row.style.containIntrinsicHeight !== heights[i]) row.style.containIntrinsicHeight = heights[i]; });
}

const whenIdle = window.requestIdleCallback ? (fn) => requestIdleCallback(fn, { timeout: 3000 }) : (fn) => setTimeout(fn, 300);

/** Builds the neighbours of the tab on screen while nothing happens, so that a swipe has no work to do. */
function prepareNeighbours() {
  const token = renderToken;
  setTimeout(() => whenIdle(async () => {
    const at = tabOrder().indexOf(tabOf(currentPath));
    if (at < 0) return;
    for (const tab of [tabOrder()[at - 1], tabOrder()[at + 1]]) {
      if (token !== renderToken || document.hidden || document.querySelector('.swipe-peer')) return;
      if (tab && isHeavy(tab)) await Promise.resolve(tabPage(tabPath(tab))).catch((err) => console.warn('Tab not prepared', err));
    }
  }), 400);
}

/** Renders a page; a failure or a hang gives an error page with a way out, never a blank screen. */
async function renderPage(route, ctx) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Rendering "${route}" timed out`)), RENDER_TIMEOUT);
  });
  try {
    return await Promise.race([render(route, ctx), timeout]);
  } catch (err) {
    console.error(err);
    return errorPage(t('app.loadError'));
  } finally {
    clearTimeout(timer);
  }
}

function errorPage(message) {
  return h('section', { class: 'page' }, h('div', { class: 'empty', role: 'alert' },
    h('p', { text: message }),
    h('button', { type: 'button', class: 'btn primary', text: t('detail.retry'), onClick: () => location.reload() })));
}

async function renderRoute({ force = false } = {}) {
  const entry = trackHistory();
  // Safety net: no leftover swipe panel may ever cover the page.
  document.querySelectorAll('.swipe-peer').forEach((n) => n.remove());
  const { route, params, query, path } = parseRoute();
  if (path === currentPath && !force) {
    // Never leave the view shifted by a swipe, even when there is nothing to re-render.
    viewEl.style.cssText = '';
    adopted = null;
    return;
  }
  const changed = path !== currentPath;
  // Tab to tab (tap or swipe): slide in from the side of the new tab.
  const prevTab = tabOrder().indexOf(tabOf(currentPath));
  const nextTab = tabOrder().indexOf(tabOf(path));
  const slide = prevTab >= 0 && nextTab >= 0 && prevTab !== nextTab ? (nextTab > prevTab ? 'enter-right' : 'enter-left') : 'enter';
  saveScroll();
  // A title sheet belongs to the tab it was opened from. Opened directly: the tab it is closest to.
  if (tabOf(path)) lastTab = path;
  else if (!currentPath && route === 'add') lastTab = 'add';
  else if (!currentPath && SERVER_ROUTES.includes(route)) lastTab = tabPath('circle');
  currentPath = path;
  const sections = TAB_SECTIONS[route];
  if (sections && getSetting(sections.setting) !== params[0]) setSetting(sections.setting, params[0]).catch(console.error);

  const token = ++renderToken;
  const swiped = adopted?.path === path ? adopted : null;
  adopted = null;
  // Pending edits first, so that the next page reads up-to-date data.
  await runLeaveHook();
  if (token !== renderToken) return;
  const node = swiped ? swiped.node : await renderPage(route, { back: lastTab, params, query });
  if (token !== renderToken) return; // a newer navigation won the race
  layOutExactly(node, changed ? savedScroll({ ...entry, path, isTab: Boolean(tabOf(path)) }) : viewEl.scrollTop);
  if (viewEl.firstElementChild !== node) rememberHeights(viewEl.firstElementChild);
  viewEl.replaceChildren(node);
  viewEl.style.cssText = ''; // end of a swipe: drop the drag offset now that the new page is in
  document.body.dataset.route = route;
  if (swiped) {
    // Already on screen at its place: no enter animation.
    viewEl.classList.remove('enter', 'enter-left', 'enter-right');
  } else if (changed) {
    viewEl.classList.remove('enter', 'enter-left', 'enter-right');
    void viewEl.offsetWidth; // restart the enter animation
    viewEl.classList.add(slide);
  }
  // Back: where the user was. Otherwise tabs keep their position and sheets open at the top.
  if (changed) restoreScroll({ ...entry, path, isTab: Boolean(tabOf(path)) });

  document.querySelectorAll('.tabbar a').forEach((a) => {
    if (a.dataset.route === lastTab.split('/')[0]) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  // Now on screen, and not only built beside the page during a swipe.
  if (path === 'circle/received') markReceivedSeen().catch(console.error);
  prepareNeighbours();
  // Arrow / Page keys scroll the focused element: the view, unless the page focused a field.
  if (matchMedia('(pointer: fine)').matches && !viewEl.contains(document.activeElement)) viewEl.focus({ preventScroll: true });
  document.title = TABS[route] || route === 'settings' ? `${t(`nav.${route}`)} · Cinedex` : 'Cinedex';
}

/**
 * Swipe between tabs, carousel style: the neighbouring tab is rendered next to the current one
 * and both follow the finger. On release the movement continues at the finger's speed (or snaps
 * back), and the neighbour's already-rendered page is adopted by the router (no second render).
 * Only on tabs, not from the screen edges (Android back gesture), not on controls that need
 * horizontal moves, and only once the gesture is clearly horizontal; vertical scrolling stays
 * native (`touch-action: pan-y` on the view).
 */
function enableTabSwipe() {
  const EDGE = 24;
  let s = null;
  const width = () => window.innerWidth;
  const tabIndex = () => tabOrder().indexOf(tabOf(currentPath));

  const removePeer = (g) => { g.peer?.frame.remove(); g.peer = null; };
  const makePeer = (g, path) => {
    removePeer(g);
    const inner = document.createElement('div');
    const frame = document.createElement('div');
    frame.className = 'swipe-peer';
    frame.append(inner);
    // Same scroll offset the tab will get once shown.
    inner.style.transform = `translateY(${-tabScroll(path)}px)`;
    document.body.append(frame);
    const peer = { path, frame, node: null };
    const show = (node) => {
      if (g.peer !== peer) return;
      peer.node = node;
      layOutExactly(node, tabScroll(path));
      inner.append(node);
    };
    g.peer = peer;
    const page = tabPage(path); // a node when it is ready, otherwise a promise
    if (page instanceof Node) show(page);
    else page.then(show).catch((err) => console.error('Swipe pre-render failed', err)); // release falls back to a normal render
  };
  const place = (g, dx) => {
    viewEl.style.transform = `translateX(${dx}px)`;
    if (g.peer) g.peer.frame.style.transform = `translateX(${dx + (dx < 0 ? width() : -width())}px)`;
  };

  document.addEventListener('touchstart', (e) => {
    const p = e.touches[0];
    if (s?.settling) return; // previous swipe still landing
    s = e.touches.length === 1 && tabIndex() >= 0
      && p.clientX > EDGE && p.clientX < width() - EDGE
      && !e.target.closest('input, textarea, select, .stars, .filters, dialog, .toasts')
      ? { x: p.clientX, y: p.clientY, lock: null, dx: 0, samples: [], peer: null } : null;
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!s || s.settling) return;
    const p = e.touches[0];
    const dx = p.clientX - s.x;
    const dy = p.clientY - s.y;
    if (!s.lock) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      s.lock = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : 'v';
      if (s.lock === 'v') { s = null; return; }
      viewEl.classList.remove('enter', 'enter-left', 'enter-right');
      viewEl.classList.add('dragging');
    }
    const nextTab = tabOrder()[tabIndex() + (dx < 0 ? 1 : -1)];
    const next = nextTab && tabPath(nextTab);
    if (next && s.peer?.path !== next) makePeer(s, next);
    if (!next && s.peer) removePeer(s);
    s.dx = next ? dx : dx / 4; // rubber band on the first / last tab
    s.samples.push({ x: p.clientX, t: performance.now() });
    if (s.samples.length > 6) s.samples.shift();
    place(s, s.dx);
  }, { passive: true });

  const finish = (cancelled) => {
    if (!s || s.settling) return;
    if (s.lock !== 'h') { s = null; return; }
    const g = s;
    g.settling = true;
    const first = g.samples[0];
    const last = g.samples[g.samples.length - 1];
    const v = first && last && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0; // px/ms
    const dir = g.dx < 0 ? -1 : 1;
    const flick = Math.abs(v) > 0.35 && Math.sign(v) === dir;
    const go = !cancelled && g.peer && (Math.abs(g.dx) > width() * 0.35 || flick);
    const target = go ? dir * width() : 0;
    // Keep the finger's speed: duration from the remaining distance, within sensible bounds.
    const remaining = Math.abs(target - g.dx);
    const duration = Math.round(Math.min(320, Math.max(140, remaining / Math.max(Math.abs(v), 1.4))));
    const ease = `transform ${duration}ms cubic-bezier(.25, .8, .25, 1)`;
    viewEl.style.transition = ease;
    if (g.peer) g.peer.frame.style.transition = ease;
    requestAnimationFrame(() => place(g, target));

    setTimeout(() => {
      viewEl.classList.remove('dragging');
      if (go) {
        const { path, node } = g.peer;
        removePeer(g);
        // Hand the pre-rendered page to the router (if it is ready) and navigate right away, so
        // currentPath is up to date before the next gesture. The hashchange that follows finds
        // the same path and does nothing. Gestures are ignored until this is done.
        adopted = node && path !== currentPath ? { path, node } : null;
        history.pushState(null, '', `#/${path}`);
        renderRoute().finally(() => { viewEl.style.cssText = ''; s = null; });
      } else {
        viewEl.style.cssText = '';
        removePeer(g);
        s = null;
      }
    }, duration);
  };
  document.addEventListener('touchend', () => finish(false), { passive: true });
  document.addEventListener('touchcancel', () => finish(true), { passive: true });
}

function applyTheme() {
  const theme = getSetting('theme');
  document.documentElement.dataset.theme = theme;
  // Keep the browser chrome in sync with the effective background.
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  document.querySelector('meta[name="theme-color"]').content = bg || '#0f0d13';
}

/** iOS shifts the whole document to reveal a field above the keyboard and may leave it shifted. */
function resetShiftAfterKeyboard() {
  document.addEventListener('focusout', () => setTimeout(() => {
    if (!document.activeElement?.matches('input, textarea, select')) window.scrollTo(0, 0);
  }, 50));
}

/** The Circle tab only exists with a server. */
function showTabs() {
  document.querySelector('.tabbar [data-route="circle"]').hidden = !isConnected();
  if (!isConnected()) {
    circleView.forgetMembers();
    if (lastTab.startsWith('circle')) lastTab = HOME;
  }
}

/** Another device changed the diary: draws the tab on screen again, unless the user is busy with it. */
function refreshTab() {
  const tab = tabOf(currentPath);
  const busy = document.querySelector('dialog, .swipe-peer, .view.dragging') || document.activeElement?.matches('input, textarea, select');
  if (tab && tab !== 'add' && !busy) renderRoute({ force: true });
}

function watchConnectivity() {
  const pill = document.getElementById('offline-pill');
  const update = () => { pill.hidden = navigator.onLine; };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

/**
 * Ask for persistent storage so the browser doesn't evict the diary.
 * Chrome grants it silently from heuristics (installed app, engagement), so a refusal
 * in the browser tab is common: retry on each launch of the installed app and right
 * after installation. In a plain tab, ask only once (Firefox shows a prompt).
 */
async function requestPersistence() {
  if (!navigator.storage?.persist) return;
  try {
    if (await navigator.storage.persisted()) return;
    if (getSetting('persistAsked') && !isStandalone()) return;
    await navigator.storage.persist();
  } catch (err) {
    console.warn('storage.persist failed', err);
  } finally {
    if (!getSetting('persistAsked')) await setSetting('persistAsked', true);
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const offerUpdate = (worker) => {
      toast(t('app.updateReady'), {
        duration: 0,
        action: { label: t('app.reload'), onClick: () => worker.postMessage('SKIP_WAITING') },
      });
    };
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker?.addEventListener('statechange', () => {
        // Only an *update* if a previous worker already controls the page.
        if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
      });
    });
  }).catch((err) => console.warn('SW registration failed', err));

  let reloading = false;
  // First visit: the worker claims a page that had none. That is not an update, don't reload.
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; }
    if (reloading) return;
    reloading = true;
    location.reload();
  });
}

const SPLASH_INTRO = 410; // ms: the title has appeared (see splash-title in app.css)

function dismissSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const remove = () => splash.remove();
  splash.addEventListener('animationend', (e) => { if (e.target === splash) remove(); });
  setTimeout(remove, 2000); // safety net (e.g. animations disabled)
}

/** The first page is ready: starts the exit of the splash as soon as its intro is over. */
function hurrySplash() {
  const exits = document.getElementById('splash')?.getAnimations?.({ subtree: true })
    .filter((a) => ['splash-exit', 'splash-bg'].includes(a.animationName)) ?? [];
  if (!exits.length) return;
  setTimeout(() => {
    // Same jump for both, so that they stay in step.
    const delay = Math.min(...exits.map((a) => a.effect.getTiming().delay));
    const skipped = delay - exits[0].currentTime;
    if (skipped > 0) exits.forEach((a) => { a.currentTime += skipped; });
  }, SPLASH_INTRO - exits[0].currentTime);
}

async function start() {
  dismissSplash();
  try {
    await openDB().catch(openDB); // the first attempt can fail right after the OS killed the app
    await loadSettings();
  } catch (err) {
    console.error(err);
    applyI18n();
    viewEl.replaceChildren(errorPage(t('app.dbError')));
    registerServiceWorker(); // a fix must still be able to reach the device
    return;
  }
  applyTheme();
  applyI18n();
  showTabs();

  onSettingChange((key) => {
    if (key === 'theme') applyTheme();
    if (key === 'server') showTabs();
    if (key === 'lang') { applyI18n(); renderRoute({ force: true }); }
  });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);

  window.addEventListener('hashchange', () => renderRoute());
  // Resolving an IMDb link needs the network: show that something is happening.
  if (location.search) viewEl.replaceChildren(h('section', { class: 'page' }, skeleton()));
  const share = await consumeShare().catch(() => null);
  if (share?.hash) history.replaceState(null, '', share.hash);
  else if (share?.error) {
    if (share.query) setSearchQuery(share.query);
    history.replaceState(null, '', '#/add');
  }
  await renderRoute({ force: true });
  hurrySplash();
  if (share?.error) toast(shareErrorText(share.error), { duration: 5000 });

  watchConnectivity();
  enableTabSwipe();
  resetShiftAfterKeyboard();
  requestPersistence();
  window.addEventListener('appinstalled', () => setTimeout(requestPersistence, 1000));
  registerServiceWorker();
  // Posters and season lengths missing locally (after an import, or a failed download): fetch them quietly.
  const fetchMissing = () => {
    fetchMissingPosters();
    fetchMissingRuntimes().catch((err) => console.warn('Season runtimes failed', err));
  };
  setTimeout(fetchMissing, 3000);
  onRemoteChange(({ rejected }) => {
    refreshTab();
    if (rejected) toast(t('server.rejected', { n: rejected }), { duration: 6000 });
  });
  onNewReceived((refs) => {
    const tab = document.querySelector('.tabbar [data-route="circle"]');
    tab.querySelector('.new-dot')?.remove();
    if (refs.size) tab.append(newDot());
    // The dot of the section on screen stays until the next visit.
    const section = viewEl.querySelector('.section-switch [data-section="received"]');
    if (refs.size && section && !section.querySelector('.new-dot')) section.append(newDot());
  });
  startSync();
  window.addEventListener('online', fetchMissing);
}

function shareErrorText(error) {
  if (error === 'unrecognized') return t('share.unrecognized');
  if (error === 'notfound') return t('share.notFound');
  return errorText(error);
}

start();
