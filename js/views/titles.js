// Rows of titles that may not be in the diary (lists, links, other members).

import { t } from '../i18n.js';
import { h } from '../ui.js';
import { posterThumb } from '../posters.js';
import { posterUrl } from '../tmdb.js';
import { titleQuery } from '../share.js';
import { parseTitleId } from '../schema.js';

/** Address of a title sheet; the query lets it show something without a TMDB key. */
export function titleHash(title) {
  return `#/add/${title.id.replace(':', '/')}?${titleQuery(title)}`;
}

/** Poster of a title: the stored one when there is one, otherwise a small one from TMDB. */
export function titleThumb(title, stored) {
  if (stored.has(title.id)) return posterThumb(title.id);
  if (!title.posterPath) return h('span', { class: 'thumb-empty' });
  return h('img', { src: posterUrl(title.posterPath, 'w92'), crossorigin: 'anonymous', alt: '', loading: 'lazy', width: 46, height: 69 });
}

/**
 * One row: poster, title, type and year. stored: ids of the stored posters.
 * href: null for a row that isn't a link; meta: extra nodes after the year; sub: line under the title.
 */
export function titleRow(title, stored, { href = titleHash(title), meta, sub, before, after } = {}) {
  const { type } = parseTitleId(title.id);
  return h('li', { class: 'row-item' },
    before,
    h(href ? 'a' : 'div', { class: 'result', href },
      h('span', { class: 'thumb' }, titleThumb(title, stored)),
      h('span', { class: 'result-text' },
        h('span', { class: 'result-title', text: title.title }),
        h('span', { class: 'result-meta' },
          h('span', { class: `badge ${type}`, text: t(`type.${type}`) }),
          title.year && h('span', { text: title.year }),
          meta),
        sub && h('span', { class: 'result-sub', text: sub }))),
    after);
}

/** Up to three overlapping posters, as the picture of a list. */
export function listCover(items, stored) {
  const shown = items.filter((i) => i.posterPath || stored.has(i.id)).slice(0, 3);
  return h('span', { class: 'list-cover', 'aria-hidden': 'true' },
    (shown.length ? shown : [null]).map((i) => h('span', { class: 'thumb' }, i ? titleThumb(i, stored) : h('span', { class: 'thumb-empty' }))));
}
