// Scroll positions, so that "back" lands exactly where the user was. Kept per history entry (any
// page) and per tab (tapping a tab returns to its last position). Stored in sessionStorage: they
// survive a reload or the OS discarding the app in the background, not a fresh launch.

const KEY = 'cinedex.scroll';
const GIVE_UP_AFTER = 20000;

const viewEl = document.getElementById('view');
let memory = { entries: {}, tabs: {} };
try {
  memory = { ...memory, ...JSON.parse(sessionStorage.getItem(KEY)) };
} catch { /* storage blocked or unreadable: start empty */ }

let shown = null; // page on screen: { path, idx, isTab }
let restoring = null; // position not reached yet because the content is still loading: { y, stop }

const entryKey = ({ idx, path }) => `${idx}:${path}`;

export function tabScroll(path) {
  return memory.tabs[path] || 0;
}

/** Remembers the position of the page on screen. Call before replacing it. */
export function saveScroll() {
  if (!shown) return;
  const y = restoring ? restoring.y : viewEl.scrollTop;
  memory.entries[entryKey(shown)] = y;
  if (shown.isTab) memory.tabs[shown.path] = y;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(memory));
  } catch { /* storage blocked: memory only */ }
}

/** The current page is about to be replaced by `path`, laid out the same way: stay at this position. */
export function keepScrollFor(path) {
  if (shown) memory.entries[entryKey({ idx: shown.idx, path })] = viewEl.scrollTop;
}

/** Position where this page will be shown. */
export function savedScroll(page) {
  const known = page.isNew ? undefined : memory.entries[entryKey(page)];
  return known ?? (page.isTab ? tabScroll(page.path) : 0);
}

/** Call once a page is in the view. page: { path, idx, isTab, isNew } (isNew: not a "back"). */
export function restoreScroll(page) {
  restoring?.stop();
  shown = page;
  scrollToWhenReady(savedScroll(page));
}

/** Scrolls to y, waiting for content that is still loading unless the user takes over. */
function scrollToWhenReady(y) {
  viewEl.scrollTop = y;
  const reached = () => viewEl.scrollTop >= y - 1;
  if (reached() || !viewEl.firstElementChild) return;

  const userEvents = ['touchstart', 'wheel', 'keydown', 'pointerdown'];
  const observer = new ResizeObserver(() => {
    viewEl.scrollTop = y;
    if (reached()) stop();
  });
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    userEvents.forEach((e) => window.removeEventListener(e, stop));
    restoring = null;
  };
  const timer = setTimeout(stop, GIVE_UP_AFTER);
  userEvents.forEach((e) => window.addEventListener(e, stop, { passive: true }));
  restoring = { y, stop };
  observer.observe(viewEl.firstElementChild);
}

window.addEventListener('pagehide', saveScroll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveScroll(); });
