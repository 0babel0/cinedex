// A list received from another member (#/received/{ref}): the copy kept on this device, readable offline.

import { t } from '../i18n.js';
import * as db from '../db.js';
import { call, serverErrorText } from '../api.js';
import { posterIds } from '../posters.js';
import { h, append, toast } from '../ui.js';
import { backLink, goBack } from '../nav.js';
import { readOnlyList, saveCopyButton } from './shared.js';

const BACK = '#/circle/received';

export async function render({ params: [ref] }) {
  const [list, stored] = await Promise.all([db.get('received', ref), posterIds()]);
  const page = h('section', { class: 'page' }, h('div', { class: 'page-head' }, backLink(BACK)));
  if (!list) return append(page, h('div', { class: 'empty' }, h('p', { text: t('lists.notFound') })));
  const remove = h('button', { type: 'button', class: 'btn ghost', text: t('lists.remove'), onClick: async () => {
    try {
      await call('DELETE', `received/${encodeURIComponent(ref)}`);
      await db.write([{ store: 'received', key: ref, remove: true }]);
      goBack(BACK);
    } catch (err) { toast(serverErrorText(err)); }
  } });
  return readOnlyList(page, list, stored, { owner: list.owner, actions: [saveCopyButton(() => list), remove] });
}
