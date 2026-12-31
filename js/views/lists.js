// Lists: the "Lists" section of the Films tab, and the dialog that adds titles to a list.

import { t } from '../i18n.js';
import { getLists, createList, addToList } from '../lists.js';
import { MAX_LISTS, MAX_LIST_TITLES, MAX_LIST_NAME } from '../schema.js';
import { posterIds } from '../posters.js';
import { h, toast, chooseDialog, promptDialog } from '../ui.js';
import { shareList } from '../listshare.js';
import { listCover } from './titles.js';

const SHARE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/></svg>';

export async function render() {
  const [lists, stored] = await Promise.all([getLists(), posterIds()]);
  const create = h('button', { type: 'button', class: 'btn primary', text: t('lists.new'), onClick: async () => {
    const list = await newList();
    if (list) location.hash = `#/mylist/${list.id}`;
  } });
  if (!lists.length) return h('div', { class: 'empty' }, h('p', { text: t('lists.empty') }), create);
  return h('div', {},
    h('ul', { class: 'results' }, lists.map((list) => listRow(list, stored, {
      href: `#/mylist/${list.id}`,
      after: h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('lists.share'), title: t('lists.share'), html: SHARE_ICON, onClick: () => shareList(list) }),
    }))),
    h('div', { class: 'center' }, create));
}

export function listRow(list, stored, { href, sub, mark, after }) {
  return h('li', { class: 'row-item' },
    h('a', { class: 'result', href },
      listCover(list.items, stored),
      h('span', { class: 'result-text' },
        h('span', { class: 'result-title', text: list.name }, mark && ' ', mark),
        h('span', { class: 'result-sub', text: [countText(list.items.length), sub].filter(Boolean).join(' · ') }))),
    after);
}

export function countText(n) {
  return t(n > 1 ? 'lists.titles' : 'lists.title1', { n });
}

/** Asks for a name and creates the list; resolves to it, or null when cancelled or refused. */
export async function newList(items = [], name = '') {
  const chosen = await promptDialog(t('lists.new'), { label: t('lists.name'), value: name, maxLength: MAX_LIST_NAME, confirmLabel: t('lists.create'), cancelLabel: t('item.cancel') });
  if (!chosen) return null;
  try {
    return await createList({ name: chosen, items });
  } catch (err) {
    toast(listErrorText(err));
    return null;
  }
}

export function listErrorText(err) {
  if (err.kind === 'tooMany') return t('lists.tooMany', { n: MAX_LISTS });
  if (err.kind === 'full') return t('lists.full', { n: MAX_LIST_TITLES });
  if (err.kind === 'missing') return t('lists.notFound');
  console.error(err);
  return t('detail.saveError');
}

/** Dialog: which list should these titles go to? */
export async function addToListDialog(titles) {
  const lists = await getLists();
  const NEW = 'new';
  const choice = lists.length ? await chooseDialog(t('lists.addTo'), [
    ...lists.map((l) => ({ value: l.id, label: l.name, hint: countText(l.items.length) })),
    { value: NEW, label: `+ ${t('lists.new')}` },
  ], { cancelLabel: t('item.cancel') }) : NEW;
  if (!choice) return;
  try {
    const list = choice === NEW ? await newList(titles) : lists.find((l) => l.id === choice);
    if (!list) return;
    const added = choice === NEW ? titles.length : await addToList(list.id, titles);
    toast(t(added ? 'lists.added' : 'lists.already', { name: list.name }), {
      action: { label: t('lists.open'), onClick: () => { location.hash = `#/mylist/${list.id}`; } },
    });
  } catch (err) {
    toast(listErrorText(err));
  }
}
