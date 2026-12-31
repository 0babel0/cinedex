// What a member shows to the others: #/member/{id}, and one of their lists: #/member/{id}/{listId}.
// The server only sends what the member chose to show.

import { t, lang } from '../i18n.js';
import { call, serverErrorText } from '../api.js';
import { listTitle, sanitizeList } from '../schema.js';
import { posterIds } from '../posters.js';
import { h, append } from '../ui.js';
import { backLink } from '../nav.js';
import { formatRating } from '../components.js';
import { avatar } from './circle.js';
import { countText, listRow } from './lists.js';
import { readOnlyList, saveCopyButton } from './shared.js';
import { formatDate, formatHours } from './sheet.js';
import { titleRow } from './titles.js';

const cache = new Map(); // id → profile, so that opening a list and coming back is immediate

export async function render({ params: [id, listId] }) {
  const back = listId ? `#/member/${id}` : '#/circle/members';
  const page = h('section', { class: 'page' });
  let member = listId ? cache.get(id) : null;
  try {
    member ??= await call('GET', `members/${encodeURIComponent(id)}`);
  } catch (err) {
    return append(page, h('div', { class: 'page-head' }, backLink(back)), h('div', { class: 'empty', role: 'alert' }, h('p', { text: serverErrorText(err) })));
  }
  cache.set(id, member);
  const stored = await posterIds();
  const lists = member.lists.map(sanitizeList).filter(Boolean);

  if (listId) {
    const list = lists.find((l) => l.id === listId);
    append(page, h('div', { class: 'page-head' }, backLink(back)));
    return list ? readOnlyList(page, list, stored, { owner: member.username, actions: [saveCopyButton(() => list)] })
      : append(page, h('div', { class: 'empty' }, h('p', { text: t('lists.notFound') })));
  }

  const diary = (member.diary || []).map((d) => ({ ...d, ...listTitle(d) })).filter((d) => listTitle(d))
    .sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title));
  return append(page,
    h('div', { class: 'page-head' }, backLink(back), avatar(member.username), h('h1', { class: 'page-title', text: member.username })),
    diary.length > 0 && totals(member, diary),
    lists.length > 0 && [h('h2', { class: 'section-title', text: t('films.lists') }),
      h('ul', { class: 'results' }, lists.map((l) => listRow(l, stored, { href: `#/member/${id}/${l.id}` })))],
    diary.length > 0 && [h('h2', { class: 'section-title', text: t('films.seen') }),
      h('p', { class: 'muted small count', text: countText(diary.length) }),
      h('ul', { class: 'results' }, diary.map((d) => seenTitle(d, stored)))],
    !lists.length && !diary.length && h('div', { class: 'empty' }, h('p', { text: t('circle.nothingShared') })));
}

/** Movies, shows and hours on one line. An older server doesn't send the hours. */
function totals({ minutes }, diary) {
  const nf = new Intl.NumberFormat(lang());
  const shows = diary.filter((d) => d.id.startsWith('tv:')).length;
  const movies = diary.length - shows;
  const total = (value, label) => h('span', {}, h('strong', { text: value }), ` ${label}`);
  return h('p', { class: 'member-totals' },
    total(nf.format(movies), t(movies > 1 ? 'member.movies' : 'member.movie')),
    total(nf.format(shows), t(shows > 1 ? 'member.shows' : 'member.show')),
    minutes > 0 && total(formatHours(minutes), t('stats.hoursTotal')));
}

function seenTitle(d, stored) {
  const li = titleRow(d, stored, { meta: typeof d.rating === 'number' && h('span', { class: 'rating-inline', text: `★ ${formatRating(d.rating)}` }) });
  // Only with the "everything" level.
  const facts = [d.watches?.length && formatDate(d.watches.at(-1)), ...(d.tags || []).map((tag) => `#${tag}`)].filter(Boolean).join(' · ');
  if (!facts && !d.notes) return li;
  li.classList.add('with-comment');
  return append(li, h('div', { class: 'comment' }, d.notes && h('p', { text: d.notes }), facts && h('p', { class: 'muted small', text: facts })));
}
