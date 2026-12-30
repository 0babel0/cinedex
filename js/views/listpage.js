// One of the user's lists (#/mylist/{id}), and the picker that fills it from the diary (#/mylist/{id}/pick).

import { t } from '../i18n.js';
import { getSetting } from '../settings.js';
import { getAllItems } from '../items.js';
import { getList, updateList, addToList, removeFromList, moveInList, deleteList } from '../lists.js';
import { LIST_VISIBILITIES, MAX_LIST_NAME, MAX_LIST_DESCRIPTION } from '../schema.js';
import { posterIds } from '../posters.js';
import { h, append, toast, segmented, confirmDialog, promptDialog } from '../ui.js';
import { backLink, goBack } from '../nav.js';
import { shareList } from '../listshare.js';
import { fold } from './list.js';
import { countText, listErrorText } from './lists.js';
import { titleRow } from './titles.js';
import { field } from './sheet.js';

const icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const iconButton = (label, path, onClick, disabled = false) => h('button', {
  type: 'button', class: 'icon-btn small', 'aria-label': label, title: label, html: icon(path), onClick, disabled,
});

const LISTS = '#/films/lists';

export async function render({ params }) {
  const [id, mode] = params;
  const list = await getList(id);
  const page = h('section', { class: 'page mylist' });
  if (!list) return append(page, h('div', { class: 'page-head' }, backLink(LISTS)), h('div', { class: 'empty' }, h('p', { text: t('lists.notFound') })));
  return mode === 'pick' ? picker(page, list) : show(page, list);
}

async function show(page, first) {
  const { id } = first;
  const stored = await posterIds();
  let list = first;
  let editing = false;

  const attempt = async (action) => {
    try { await action(); } catch (err) { toast(listErrorText(err)); }
    const next = await getList(id);
    if (next) { list = next; draw(); }
  };

  const draw = () => {
    const edit = h('button', { type: 'button', class: `btn small ${editing ? 'primary' : 'ghost'}`, text: t(editing ? 'lists.done' : 'lists.edit'), onClick: () => { editing = !editing; draw(); } });
    const add = h('a', { class: 'btn', href: `#/mylist/${id}/pick`, text: t('lists.addTitles') });
    page.replaceChildren();
    append(page,
      h('div', { class: 'page-head' }, backLink(LISTS), h('span', { class: 'spacer' }), edit,
        h('button', { type: 'button', class: 'btn small', text: t('share.button'), disabled: !list.items.length, onClick: () => shareList(list) })),
      h('h1', { class: 'page-title', text: list.name }),
      list.description && h('p', { class: 'muted', text: list.description }),
      editing && settings(),
      h('p', { class: 'muted small count', text: countText(list.items.length) }),
      list.items.length
        ? h('ul', { class: 'results' }, list.items.map((title, i) => titleRow(title, stored, editing ? { href: null, after: tools(title, i) } : {})))
        : h('div', { class: 'empty' }, h('p', { text: t('lists.noTitles') })),
      h('div', { class: 'center' }, add));
  };

  const tools = (title, i) => h('span', { class: 'row tight' },
    iconButton(t('lists.up'), 'M6 15l6-6 6 6', () => attempt(() => moveInList(id, title.id, -1)), i === 0),
    iconButton(t('lists.down'), 'M6 9l6 6 6-6', () => attempt(() => moveInList(id, title.id, 1)), i === list.items.length - 1),
    iconButton(`${t('lists.remove')} : ${title.title}`, 'M6 6l12 12M18 6L6 18', () => attempt(() => removeFromList(id, title.id))));

  const settings = () => h('div', { class: 'card' },
    h('div', { class: 'row wrap' },
      h('button', { type: 'button', class: 'btn small', text: t('lists.rename'), onClick: async () => {
        const name = await promptDialog(t('lists.rename'), { label: t('lists.name'), value: list.name, maxLength: MAX_LIST_NAME, cancelLabel: t('item.cancel') });
        if (name) attempt(() => updateList(id, () => ({ name })));
      } }),
      h('button', { type: 'button', class: 'btn small', text: t('lists.description'), onClick: async () => {
        const description = await promptDialog(t('lists.description'), { label: t('lists.description'), value: list.description, maxLength: MAX_LIST_DESCRIPTION, multiline: true, cancelLabel: t('item.cancel') });
        if (description !== null) attempt(() => updateList(id, () => ({ description })));
      } }),
      h('button', { type: 'button', class: 'btn small ghost danger-text', text: t('item.delete'), onClick: async () => {
        const ok = await confirmDialog(t('lists.confirmDelete', { name: list.name }), { confirmLabel: t('item.delete'), cancelLabel: t('item.cancel'), danger: true });
        if (!ok) return;
        await deleteList(id);
        goBack(LISTS);
      } })),
    getSetting('server') && field(t('lists.visibility'), segmented('list-visibility',
      LIST_VISIBILITIES.map((v) => ({ value: v, label: t(`lists.visibility.${v}`) })), list.visibility,
      (visibility) => attempt(() => updateList(id, () => ({ visibility }))))));

  draw();
  return page;
}

/** Titles of the diary not in the list yet, with a search: tick several, add them at once. */
async function picker(page, list) {
  const back = `#/mylist/${list.id}`;
  const [items, stored] = await Promise.all([getAllItems(), posterIds()]);
  const have = new Set(list.items.map((i) => i.id));
  const choices = items.filter((i) => !have.has(i.id)).sort((a, b) => a.title.localeCompare(b.title));
  const picked = new Map();

  const search = h('input', { class: 'field', type: 'search', placeholder: t('lists.pickSearch'), 'aria-label': t('lists.pickSearch') });
  const results = h('ul', { class: 'results' });
  const add = h('button', { type: 'button', class: 'btn primary', onClick: async () => {
    add.disabled = true;
    try {
      await addToList(list.id, [...picked.values()]);
      goBack(back);
    } catch (err) {
      toast(listErrorText(err));
      add.disabled = false;
    }
  } });
  const sync = () => { add.textContent = t('lists.addN', { n: picked.size }); add.disabled = !picked.size; };

  const row = (item) => {
    const box = h('input', { type: 'checkbox', checked: picked.has(item.id), 'aria-label': item.title, onChange: () => {
      if (box.checked) picked.set(item.id, item); else picked.delete(item.id);
      sync();
    } });
    const li = titleRow(item, stored, { href: null, sub: item.status === 'watchlist' ? t('films.watchlist') : '', before: box });
    li.classList.add('pick');
    li.addEventListener('click', (e) => { if (e.target !== box) box.click(); });
    return li;
  };
  const update = () => {
    const q = fold(search.value.trim());
    results.replaceChildren(...choices.filter((i) => !q || fold(`${i.title}\n${i.originalTitle}`).includes(q)).map(row));
  };
  search.addEventListener('input', update);
  update();
  sync();
  return append(page,
    h('div', { class: 'page-head' }, backLink(back), h('h1', { class: 'page-title', text: list.name })),
    search,
    choices.length ? results : h('div', { class: 'empty' }, h('p', { text: t('lists.pickEmpty') })),
    h('p', { class: 'muted small', text: t('lists.pickHint') }),
    h('div', { class: 'actions' }, add));
}
