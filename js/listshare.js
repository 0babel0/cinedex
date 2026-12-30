// Sharing a list: everything travels in the link (listcode.js), a frozen copy that needs no server.

import { t } from './i18n.js';
import { toast } from './ui.js';
import { appUrl, shareLink } from './share.js';
import { encodeList, MAX_LINK_TITLES } from './listcode.js';

export function frozenLink(list) {
  return `${appUrl()}#/shared/${encodeList(list)}`;
}

export async function shareList(list) {
  if (!list.items.length) { toast(t('lists.noTitles')); return; }
  if (list.items.length > MAX_LINK_TITLES) toast(t('lists.linkLimit', { n: MAX_LINK_TITLES }), { duration: 6000 });
  await shareLink(list.name, frozenLink(list));
}
