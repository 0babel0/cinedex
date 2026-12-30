// A list opened from a link. Two kinds of links:
// - #/shared/{code}: the link carries the TMDB ids; the titles come from the diary when they are in
//   it, otherwise from TMDB;
// - #/shared/{token}?s={server}: the list is on a server, with its titles. No account needed.

import { t, tmdbLang } from '../i18n.js';
import { getAllItems } from '../items.js';
import { decodeList } from '../listcode.js';
import { listTitle, parseTitleId, sanitizeList } from '../schema.js';
import { getSetting } from '../settings.js';
import { call, isConnected, serverErrorText, serverUrl } from '../api.js';
import { refreshReceived } from '../sync.js';
import { posterIds } from '../posters.js';
import { getTitle, tmdbKey } from '../tmdb.js';
import { h, append, toast } from '../ui.js';
import { backLink } from '../nav.js';
import { countText, newList } from './lists.js';
import { titleRow } from './titles.js';

export async function render({ params, query }) {
  if (query.has('s')) return serverList(params[0] || '', serverUrl(query.get('s')));
  const list = decodeList(params[0] || '');
  const page = h('section', { class: 'page' }, h('div', { class: 'page-head' }, backLink('#/films')));
  if (!list) return append(page, h('div', { class: 'empty' }, h('p', { text: t('shared.broken') })));

  const [mine, stored] = await Promise.all([getAllItems(), posterIds()]);
  const known = new Map(mine.map((i) => [i.id, listTitle(i)]));
  const rows = h('ul', { class: 'results' });
  const note = h('p', { class: 'status', role: 'status' });
  const found = () => list.ids.map((id) => known.get(id)).filter(Boolean);
  const save = saveCopyButton(() => ({ name: list.name, items: found() }));
  const draw = () => {
    rows.replaceChildren(...list.ids.map((id) => (known.has(id) ? titleRow(known.get(id), stored) : unknownRow(id))));
    save.disabled = !found().length;
  };

  const load = async () => {
    const missing = list.ids.filter((id) => !known.has(id));
    note.textContent = missing.length ? t('shared.loading') : '';
    let failed = 0;
    const worker = async () => {
      while (missing.length) {
        const id = missing.shift();
        const { type, tmdbId } = parseTitleId(id);
        try { known.set(id, listTitle(await getTitle(type, tmdbId, { language: tmdbLang() }))); } catch { failed++; }
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    draw();
    note.replaceChildren(...(failed ? [t('shared.failed', { n: failed }), ' ', h('button', { type: 'button', class: 'btn small', text: t('detail.retry'), onClick: load })] : []));
  };

  draw();
  append(page,
    h('h1', { class: 'page-title', text: list.name }),
    h('p', { class: 'muted small count', text: countText(list.ids.length) }),
    note, rows);
  if (tmdbKey()) {
    append(page, h('div', { class: 'center' }, save));
    load();
  } else {
    append(page, h('section', { class: 'card' },
      h('h2', { text: t('shared.needKeyTitle') }),
      h('p', { class: 'muted', text: t('shared.needKey') }),
      h('a', { class: 'btn primary', href: '#/settings', text: t('add.goSettings') })));
  }
  return page;
}

/** Button copying a list into the user's own ones. getList: () => ({ name, items }). */
export function saveCopyButton(getList) {
  return h('button', { type: 'button', class: 'btn primary', text: t('shared.save'), onClick: async () => {
    const { name, items } = getList();
    const created = await newList(items, name);
    if (created) location.hash = `#/mylist/${created.id}`;
  } });
}

/** Someone else's list, with its titles. */
export function readOnlyList(page, list, stored, { owner, actions = [] }) {
  return append(page,
    h('h1', { class: 'page-title', text: list.name }),
    h('p', { class: 'muted small count', text: `${t('shared.by', { name: owner })} · ${countText(list.items.length)}` }),
    list.description && h('p', { text: list.description }),
    list.items.length ? h('ul', { class: 'results' }, list.items.map((title) => titleRow(title, stored)))
      : h('div', { class: 'empty' }, h('p', { text: t('lists.noTitles') })),
    h('div', { class: 'row wrap center-row' }, actions));
}

async function serverList(token, url) {
  const page = h('section', { class: 'page' }, h('div', { class: 'page-head' }, backLink('#/films')));
  let raw;
  try {
    if (!url) throw Object.assign(new Error('bad link'), { kind: 'server', code: 'list_not_found' });
    raw = await call('GET', `shared/${encodeURIComponent(token)}`, undefined, { url, timeout: 10000 });
  } catch (err) {
    return append(page, h('div', { class: 'empty', role: 'alert' }, h('p', { text: serverErrorText(err) }),
      err.kind !== 'server' && h('button', { type: 'button', class: 'btn', text: t('detail.retry'), onClick: () => location.reload() })));
  }
  const list = sanitizeList(raw);
  if (!list) return append(page, h('div', { class: 'empty' }, h('p', { text: t('shared.broken') })));
  // Members of the same server can follow the list instead of copying it.
  const server = getSetting('server');
  const canFollow = isConnected() && server.url === url && server.user.username !== raw.owner;
  const follow = canFollow && h('button', { type: 'button', class: 'btn', text: t('shared.follow'), onClick: async () => {
    try {
      await call('POST', 'received', { token });
      await refreshReceived();
      location.hash = '#/circle/received';
    } catch (err) { toast(serverErrorText(err)); }
  } });
  return readOnlyList(page, list, await posterIds(), { owner: String(raw.owner), actions: [saveCopyButton(() => list), follow] });
}

/** Without a TMDB key only the id is known: link to the title on TMDB. */
function unknownRow(id) {
  const { type, tmdbId } = parseTitleId(id);
  return h('li', {}, h('a', { class: 'result', href: `https://www.themoviedb.org/${type}/${tmdbId}`, target: '_blank', rel: 'noopener noreferrer' },
    h('span', { class: 'thumb' }, h('span', { class: 'thumb-empty' })),
    h('span', { class: 'result-text' },
      h('span', { class: 'result-title', text: `${t(`type.${type}`)} · TMDB ${tmdbId}` }),
      h('span', { class: 'result-sub', text: t('share.openTmdb') }))));
}
