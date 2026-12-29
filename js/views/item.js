// Diary entry editor (#/item/{id}). Every change is saved automatically (no "Save" button):
// rating, notes, tags, watch dates (rewatches), series progress. Delete asks for confirmation.

import { t, errorText } from '../i18n.js';
import { getSetting } from '../settings.js';
import { getItem, allTags, updateItem, deleteItem, today } from '../items.js';
import { getDetails } from '../tmdb.js';
import { posterUrl, setPoster } from '../posters.js';
import { h, append, toast, confirmDialog } from '../ui.js';
import { goBack, onLeave } from '../nav.js';
import { ratingInput, tagInput } from '../components.js';
import { header, field, formatDate, seriesInputs, sheetHead, undatedCheckbox } from './sheet.js';

export async function render({ params, back }) {
  const id = params[0];
  const fallback = `#/${back}`;
  const [item, knownTags, poster] = await Promise.all([getItem(id), allTags(), posterUrl(id)]);

  const page = h('section', { class: 'page detail' });
  if (!item) {
    page.append(sheetHead(fallback), h('div', { class: 'empty' }, h('p', { text: t('item.notFound') })));
    return page;
  }

  const saver = autoSaver(id);
  const isTv = item.type === 'tv';
  let watches = [...item.watches];

  const rating = ratingInput(item.rating, (rating) => saver.queue({ rating }, 300));
  const notes = h('textarea', { class: 'field', id: 'notes', rows: 4, placeholder: t('form.notesPlaceholder') });
  notes.value = item.notes || '';
  notes.addEventListener('input', () => saver.queue({ notes: notes.value.trim() }, 400));
  notes.addEventListener('blur', () => saver.flush());
  const tags = tagInput(item.tags || [], knownTags, (tags) => saver.queue({ tags }));
  const series = isTv ? seriesInputs(item.seasons, item, (patch) => saver.queue(patch)) : null;

  // --- Watch dates ---
  // Each date is directly editable. "Add" appends a row: today, or an empty one if today is taken.
  let rows = watches.slice().reverse(); // most recent first; '' = date not chosen yet
  const watchList = h('ul', { class: 'watches' });
  const saveWatches = () => {
    watches = [...new Set(rows.filter(Boolean))].sort();
    saver.queue({ watches });
  };
  const renderWatches = () => {
    watchList.replaceChildren(...rows.map((d, i) => {
      const input = h('input', {
        class: 'field', type: 'date', min: '1888-01-01', max: today(), required: true, 'aria-label': t('item.watchDate'),
      });
      input.value = d;
      // Rows are not re-sorted here: it would steal the focus of someone typing the date.
      input.addEventListener('change', () => {
        if (!input.value || !input.checkValidity()) return; // incomplete: keep the previous date
        rows[i] = input.value;
        saveWatches();
      });
      input.addEventListener('blur', () => { if (!input.checkValidity()) input.value = rows[i]; });
      const label = d ? `${t('item.removeWatch')} ${formatDate(d)}` : t('item.removeWatch');
      return h('li', {}, input, h('button', {
        type: 'button', class: 'icon-btn small', 'aria-label': label, title: t('item.removeWatch'),
        html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
        onClick: () => { rows.splice(i, 1); renderWatches(); saveWatches(); },
      }));
    }));
    watchList.hidden = !rows.length;
    undated.input.checked = !rows.length;
    undated.el.hidden = rows.length > 1; // several viewings: dates are removed one by one
  };
  // No date at all = seen once, at an unknown date. Unticking brings the previous date back.
  let previous = [];
  const undated = undatedCheckbox(!rows.length, (on) => {
    if (on) { previous = rows; rows = []; } else rows = previous.some(Boolean) ? previous : [today()];
    renderWatches();
    saveWatches();
  });
  renderWatches();
  const addWatch = h('button', { type: 'button', class: 'btn small', text: t('item.addWatch') });
  addWatch.addEventListener('click', () => {
    if (!rows.includes('')) rows.unshift(rows.includes(today()) ? '' : today());
    renderWatches();
    saveWatches();
    const input = watchList.querySelector('input');
    if (!input.value) {
      input.focus();
      try { input.showPicker(); } catch { /* not supported: the field is focused */ }
    }
  });

  // --- Watchlist → watched ---
  const watchedSection = h('div', { class: 'form-group' });
  const promote = h('div', { class: 'notice row spread' },
    h('span', { text: t('item.inWatchlist') }),
    h('button', { type: 'button', class: 'btn primary small', text: t('item.markWatched'), onClick: () => {
      if (!watches.length) { watches = [today()]; rows = [...watches]; }
      renderWatches();
      saver.queue({
        status: 'watched', watches,
        seriesStatus: isTv ? series.status : null,
        lastSeason: isTv ? series.lastSeason : null,
      });
      promote.remove();
      watchedSection.hidden = false;
    } }));
  watchedSection.hidden = item.status !== 'watched';
  append(watchedSection,
    series?.nodes,
    field(t('item.watches'), h('div', { class: 'watch-field' }, watchList, undated.el, addWatch)),
  );

  // --- Delete ---
  const del = h('button', { type: 'button', class: 'btn ghost danger-text', text: t('item.delete') });
  del.addEventListener('click', async () => {
    const ok = await confirmDialog(t('item.confirmDelete', { title: item.title }), {
      confirmLabel: t('item.delete'), cancelLabel: t('item.cancel'), danger: true,
    });
    if (!ok) return;
    await saver.cancel();
    await deleteItem(id);
    setPoster(id, null);
    toast(t('item.deleted', { title: item.title }));
    goBack(fallback);
  });

  const head = sheetHead(fallback, item);
  head.insertBefore(saver.indicator, head.querySelector('button')); // before the share button
  const sheetTop = header(item, poster);
  append(page,
    head,
    sheetTop,
    item.status === 'watchlist' && promote,
    h('section', { class: 'card' },
      h('h2', { text: t('form.yourTake') }),
      field(t('form.rating'), rating.el), // also before marking a watchlist title as watched
      watchedSection,
      field(t('form.notes'), notes, 'notes'),
      field(t('form.tags'), tags.el),
    ),
    h('p', { class: 'muted small center', text: t('item.addedOn', { date: formatDate(localDate(item.createdAt)) }) }),
    h('div', { class: 'center' }, del),
  );

  // Leaving: commit a half-typed tag (reading the value does it), then write what's pending.
  onLeave(() => { void tags.value; return saver.close(); });

  enrichHeader(item, poster, sheetTop);
  return page;
}

/**
 * Stored entries keep names only. When online, fetch the title once more to make names
 * clickable (TMDB person ids) and show the community score. Silent on failure.
 */
async function enrichHeader(item, poster, node) {
  if (!getSetting('tmdbKey') || !navigator.onLine) return;
  try {
    const fresh = await getDetails(item.type, item.tmdbId, { language: item.metaLang || undefined, overviewFallback: false });
    const src = poster || await posterUrl(item.id); // just added: it may have arrived meanwhile
    if (!node.isConnected) return;
    node.replaceWith(header({ ...item, people: fresh.people, vote: fresh.vote }, src));
  } catch (err) {
    console.info('Header enrichment skipped:', errorText(err));
  }
}

/**
 * Debounced, ordered saves. queue(patch, delay) merges patches; flush() writes now.
 * Pending changes are also written when leaving the page or hiding the app.
 */
function autoSaver(id) {
  let pending = {};
  let timer = null;
  let chain = Promise.resolve();
  const indicator = h('span', { class: 'save-state', role: 'status', 'aria-live': 'polite' });
  let hideTimer = null;

  const show = (key, kind) => {
    clearTimeout(hideTimer);
    indicator.textContent = t(key);
    indicator.dataset.kind = kind;
    indicator.classList.add('visible');
    if (kind === 'ok') hideTimer = setTimeout(() => indicator.classList.remove('visible'), 1500);
  };

  const flush = () => {
    clearTimeout(timer);
    if (!Object.keys(pending).length) return chain;
    const patch = pending;
    pending = {};
    show('item.saving', 'busy');
    chain = chain
      .then(() => updateItem(id, patch))
      .then(() => show('item.saved', 'ok'))
      .catch((err) => {
        console.error(err);
        pending = { ...patch, ...pending }; // kept: written with the next change
        show('detail.saveError', 'error');
        toast(t('detail.saveError'));
      });
    return chain;
  };

  const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', onHide);

  return {
    indicator,
    queue(patch, delay = 0) {
      Object.assign(pending, patch);
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
    /** Drops pending changes; resolves when the save in progress (if any) is done. */
    cancel() { clearTimeout(timer); pending = {}; return chain; },
    /** Leaving the editor: write what's pending and stop listening. */
    close() {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHide);
      return flush();
    },
  };
}

/** ISO timestamp → local YYYY-MM-DD. */
function localDate(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
