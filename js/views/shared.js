// A list opened from a link (#/shared/{code}): the link carries the TMDB ids, the titles come from the
// diary when they are in it, otherwise from TMDB.

import { t, tmdbLang } from '../i18n.js';
import { getAllItems } from '../items.js';
import { decodeList } from '../listcode.js';
import { listTitle, parseTitleId } from '../schema.js';
import { posterIds } from '../posters.js';
import { getTitle, tmdbKey } from '../tmdb.js';
import { h, append } from '../ui.js';
import { backLink } from '../nav.js';
import { countText, newList } from './lists.js';
import { titleRow } from './titles.js';

export async function render({ params }) {
  const list = decodeList(params[0] || '');
  const page = h('section', { class: 'page' }, h('div', { class: 'page-head' }, backLink('#/films')));
  if (!list) return append(page, h('div', { class: 'empty' }, h('p', { text: t('shared.broken') })));

  const [mine, stored] = await Promise.all([getAllItems(), posterIds()]);
  const known = new Map(mine.map((i) => [i.id, listTitle(i)]));
  const rows = h('ul', { class: 'results' });
  const note = h('p', { class: 'status', role: 'status' });
  const save = h('button', { type: 'button', class: 'btn primary', text: t('shared.save') });
  const found = () => list.ids.map((id) => known.get(id)).filter(Boolean);
  const draw = () => {
    rows.replaceChildren(...list.ids.map((id) => (known.has(id) ? titleRow(known.get(id), stored) : unknownRow(id))));
    save.disabled = !found().length;
  };

  save.addEventListener('click', async () => {
    const created = await newList(found(), list.name);
    if (created) location.hash = `#/mylist/${created.id}`;
  });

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

/** Without a TMDB key only the id is known: link to the title on TMDB. */
function unknownRow(id) {
  const { type, tmdbId } = parseTitleId(id);
  return h('li', {}, h('a', { class: 'result', href: `https://www.themoviedb.org/${type}/${tmdbId}`, target: '_blank', rel: 'noopener noreferrer' },
    h('span', { class: 'thumb' }, h('span', { class: 'thumb-empty' })),
    h('span', { class: 'result-text' },
      h('span', { class: 'result-title', text: `${t(`type.${type}`)} · TMDB ${tmdbId}` }),
      h('span', { class: 'result-sub', text: t('share.openTmdb') }))));
}
