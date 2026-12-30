// Sharing a list. Without a server everything travels in the link (listcode.js): a frozen copy.
// With a server: a short link that follows the edits and can be turned off, or sending to members.

import { t } from './i18n.js';
import { getSetting, setSetting } from './settings.js';
import { call, isConnected, serverErrorText } from './api.js';
import { syncNow } from './sync.js';
import { chooseDialog, pickDialog, toast } from './ui.js';
import { appUrl, shareLink } from './share.js';
import { encodeList, MAX_LINK_TITLES } from './listcode.js';

export function frozenLink(list) {
  return `${appUrl()}#/shared/${encodeList(list)}`;
}

const shortLink = (token) => `${getSetting('server').url}/l/${token}`;

export async function shareList(list) {
  if (!list.items.length) { toast(t('lists.noTitles')); return; }
  if (!isConnected()) { await shareFrozen(list); return; }
  const token = getSetting('listLinks')[list.id];
  const choice = await chooseDialog(t('lists.share'), [
    { value: 'short', label: t('listshare.short'), hint: t('listshare.shortHint') },
    { value: 'members', label: t('listshare.members'), hint: t('listshare.membersHint') },
    { value: 'frozen', label: t('listshare.frozen'), hint: t('listshare.frozenHint') },
    token && { value: 'revoke', label: t('listshare.revoke'), hint: t('listshare.revokeHint') },
  ].filter(Boolean), { cancelLabel: t('item.cancel') });
  try {
    if (choice === 'short') await shareLink(list.name, shortLink(token || await createLink(list)));
    if (choice === 'members') await sendToMembers(list);
    if (choice === 'frozen') await shareFrozen(list);
    if (choice === 'revoke') {
      await call('DELETE', `lists/${list.id}/link`);
      await rememberLink(list, undefined);
      toast(t('listshare.revoked'));
    }
  } catch (err) {
    toast(serverErrorText(err));
  }
}

async function shareFrozen(list) {
  if (list.items.length > MAX_LINK_TITLES) toast(t('lists.linkLimit', { n: MAX_LINK_TITLES }), { duration: 6000 });
  await shareLink(list.name, frozenLink(list));
}

async function createLink(list) {
  await syncNow(); // the server must have the list
  const { token } = await call('POST', `lists/${list.id}/link`);
  await rememberLink(list, token);
  return token;
}

async function rememberLink(list, token) {
  const { [list.id]: _, ...others } = getSetting('listLinks');
  await setSetting('listLinks', token ? { ...others, [list.id]: token } : others);
}

async function sendToMembers(list) {
  await syncNow();
  const [members, have] = await Promise.all([call('GET', 'members'), call('GET', `lists/${list.id}/shares`)]);
  if (!members.length) { toast(t('circle.noMembers')); return; }
  const chosen = await pickDialog(t('listshare.members'), members.map((m) => ({ value: m.id, label: m.username })), have,
    { confirmLabel: t('listshare.send'), cancelLabel: t('item.cancel') });
  if (!chosen) return;
  // Members who hid their profile since are not in the dialog: they keep the list.
  const unseen = have.filter((id) => !members.some((m) => m.id === id));
  await call('PUT', `lists/${list.id}/shares`, { users: [...chosen, ...unseen] });
  toast(t('listshare.sent'));
}
