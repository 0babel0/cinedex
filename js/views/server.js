// Settings card of the optional server: connection, account, devices.

import { t, lang } from '../i18n.js';
import { getSetting, setSetting } from '../settings.js';
import { PROFILE_VISIBILITIES } from '../schema.js';
import { call, isConnected, serverErrorText, serverUrl } from '../api.js';
import { disconnect, isForeignData, onSyncStatus, pendingCount, syncNow, syncStatus, useAccount } from '../sync.js';
import { h, append, chooseDialog, confirmDialog, promptDialog, segmented, toast } from '../ui.js';
import { field } from './sheet.js';

/** onAccount: called when the user connects or disconnects (the page shows other things). */
export function serverSection(onAccount) {
  const card = h('section', { class: 'card server-card' });
  const draw = (...content) => { card.replaceChildren(); append(card, h('h2', { text: t(getSetting('server') ? 'server.titleConnected' : 'server.title') }), ...content); };
  if (isConnected()) draw(account(onAccount));
  else if (getSetting('server')) draw(h('p', { class: 'status', dataset: { kind: 'warn' }, text: t('server.expired') }), form(onAccount), leaveButton(onAccount));
  else {
    draw(h('p', { class: 'muted', text: t('server.help') }),
      h('button', { type: 'button', class: 'btn', text: t('server.connect'), onClick: () => { draw(form(onAccount)); card.querySelector('#server-url').focus(); } }));
  }
  return card;
}

const button = (label, onClick, kind = '') => h('button', { type: 'button', class: `btn small ${kind}`, text: label, onClick });

// ---------- Connection ----------

/** Logging in or creating an account: two separate forms, so that password managers tell them apart. */
function form(onAccount) {
  const last = getSetting('server');
  const typed = { url: last?.url.replace(/^https:\/\//, '') ?? '', username: last?.user.username ?? '' };
  const box = h('div', { class: 'server-form' });
  const show = (mode) => {
    const old = box.querySelector('form');
    if (old) for (const name of Object.keys(typed)) typed[name] = old.elements[name].value;
    const next = accountForm(mode === 'register', typed, onAccount);
    if (old) old.replaceWith(next); else box.append(next);
  };
  box.append(segmented('server-mode', [{ value: 'login', label: t('server.haveAccount') }, { value: 'register', label: t('server.newAccount') }], 'login', show));
  show('login');
  return box;
}

function accountForm(isNew, typed, onAccount) {
  const input = (name, attrs) => h('input', { class: 'field', type: 'text', name, id: `server-${name}`, required: true, autocapitalize: 'off', spellcheck: 'false', ...attrs });
  const url = input('url', { inputmode: 'url', autocomplete: 'url', placeholder: 'cinedex.example.com' });
  url.value = typed.url;
  const username = input('username', { autocomplete: 'username', maxlength: 24 });
  username.value = typed.username;
  const password = input('password', { type: 'password', autocomplete: isNew ? 'new-password' : 'current-password', minlength: 8, maxlength: 200 });
  const invite = isNew && input('invite', { autocomplete: 'off' });
  const status = h('p', { class: 'status', role: 'status' });
  const submit = h('button', { type: 'submit', class: 'btn primary', text: t(isNew ? 'server.register' : 'server.login') });

  const send = async (e) => {
    e.preventDefault();
    const address = serverUrl(url.value);
    if (!address) { status.dataset.kind = 'error'; status.textContent = t('server.badUrl'); return; }
    submit.disabled = true;
    status.dataset.kind = '';
    status.textContent = t('server.connecting');
    try {
      const body = { username: username.value, password: password.value, device: deviceName(), ...(isNew && { invite: invite.value }) };
      const session = await call('POST', isNew ? 'register' : 'login', body, { url: address });
      if (!session?.token) throw Object.assign(new Error('not a Cinedex server'), { kind: 'server', code: 'not_cinedex' });
      const server = { url: address, token: session.token, user: session.user };
      const how = await isForeignData(server) ? await askAboutLocalData(session.user) : 'merge';
      if (!how) {
        call('POST', 'logout', undefined, server).catch(() => {});
        status.textContent = '';
        return;
      }
      await useAccount(server, { replace: how === 'replace' });
      onAccount();
      await syncNow().catch(() => {}); // shown by the card
      onAccount();
    } catch (err) {
      status.dataset.kind = 'error';
      status.textContent = serverErrorText(err);
    } finally {
      submit.disabled = false;
    }
  };

  return h('form', { method: 'post', onSubmit: send },
    field(t('server.url'), url, url.id),
    invite && field(t('server.invite'), invite, invite.id),
    field(t('server.username'), username, username.id),
    field(t('server.password'), password, password.id),
    h('p', { class: 'muted small', text: t('server.mergeHint') }),
    submit, status);
}

/** The diary of this device belongs to another account: mixing two people's diaries must be a choice. */
function askAboutLocalData(user) {
  return chooseDialog(t('server.foreignTitle'), [
    { value: 'replace', label: t('server.foreignReplace'), hint: t('server.foreignReplaceHint', { name: user.username }) },
    { value: 'merge', label: t('server.foreignMerge'), hint: t('server.foreignMergeHint', { name: user.username }) },
  ], { cancelLabel: t('item.cancel') });
}

/** "Chrome · Android", to recognize the device in the list. */
function deviceName() {
  const ua = navigator.userAgent;
  const find = (pairs) => pairs.find(([re]) => re.test(ua))?.[1];
  const browser = find([[/Edg/, 'Edge'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
  const system = find([[/Android/, 'Android'], [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux']]);
  return [browser, system].filter(Boolean).join(' · ') || '?';
}

// ---------- Account ----------

function account(onAccount) {
  const { url, user } = getSetting('server');
  const status = h('p', { class: 'status', role: 'status' });
  const again = button(t('server.sync'), () => syncNow().catch(() => {}));
  const showStatus = async ({ state, error }) => {
    const at = getSetting('lastSyncAt');
    const pending = await pendingCount();
    again.disabled = state === 'syncing';
    status.dataset.kind = state === 'error' ? 'warn' : '';
    status.textContent = state === 'syncing' ? t('server.syncing')
      : [state === 'error' ? serverErrorText(error) : at && t('server.synced', { date: new Date(at).toLocaleString(lang(), { dateStyle: 'medium', timeStyle: 'short' }) }),
        pending > 0 && t('server.pending', { n: pending })].filter(Boolean).join(' ');
  };
  const stop = onSyncStatus((s) => {
    if (!status.isConnected) stop();
    else if (isConnected()) showStatus(s);
    else onAccount(); // session closed from elsewhere
  });
  showStatus(syncStatus());

  const hint = h('p', { class: 'muted small' });
  const showHint = (v) => { hint.textContent = t(`server.visibility.${v}Hint`); };
  showHint(user.visibility);
  const visibility = segmented('profile-visibility', PROFILE_VISIBILITIES.map((v) => ({ value: v, label: t(`server.visibility.${v}`) })), user.visibility, async (value) => {
    try {
      await call('PATCH', 'me', { visibility: value });
      const server = getSetting('server');
      await setSetting('server', { ...server, user: { ...server.user, visibility: value } });
      showHint(value);
    } catch (err) {
      toast(serverErrorText(err));
      visibility.querySelector(`[value="${getSetting('server').user.visibility}"]`).checked = true;
    }
  });

  const devices = h('ul', { class: 'devices' });
  const details = h('details', { class: 'guide', onToggle: () => details.open && showDevices(devices) },
    h('summary', { text: t('server.account') }),
    h('h4', { text: t('server.devices') }), devices,
    h('div', { class: 'row wrap' },
      button(t('server.changeUsername'), () => changeUsername(onAccount)),
      button(t('server.changePassword'), changePassword),
      button(t('server.deleteAccount'), () => deleteAccount(onAccount), 'ghost danger-text')));

  return [
    h('p', {}, h('strong', { text: user.username }), h('span', { class: 'muted', text: ` · ${url.replace(/^https:\/\//, '')}` })),
    status,
    h('div', { class: 'row wrap' }, again, leaveButton(onAccount)),
    h('h3', { text: t('server.visibility') }), visibility, hint,
    details,
  ];
}

async function showDevices(ul) {
  try {
    const list = await call('GET', 'devices');
    ul.replaceChildren(...list.map((d) => h('li', { class: 'row spread' },
      h('span', {}, d.device, h('span', { class: 'muted small', text: ` · ${d.current ? t('server.thisDevice') : new Date(d.lastSeen).toLocaleDateString(lang(), { dateStyle: 'medium' })}` })),
      !d.current && button(t('server.revoke'), async () => {
        try { await call('DELETE', `devices/${d.id}`); } catch (err) { toast(serverErrorText(err)); }
        showDevices(ul);
      }, 'ghost'))));
  } catch (err) {
    ul.replaceChildren(h('li', { class: 'muted small', text: serverErrorText(err) }));
  }
}

const askPassword = (title, autocomplete) => promptDialog(title, {
  label: t('server.password'), type: 'password', autocomplete, username: getSetting('server').user.username, minLength: 8, maxLength: 200, cancelLabel: t('item.cancel'),
});

async function changeUsername(onAccount) {
  const { user } = getSetting('server');
  const username = await promptDialog(t('server.newUsername'), { label: t('server.username'), value: user.username, maxLength: 24, cancelLabel: t('item.cancel') });
  if (!username || username === user.username) return;
  const password = await askPassword(t('server.currentPassword'), 'current-password');
  if (!password) return;
  try {
    await call('PATCH', 'me', { username, password });
    const me = await call('GET', 'me');
    await setSetting('server', { ...getSetting('server'), user: me });
    toast(t(me.username === user.username ? 'server.tooOld' : 'server.usernameChanged', { name: me.username }), { duration: 5000 });
    onAccount();
  } catch (err) { toast(serverErrorText(err)); }
}

async function changePassword() {
  const password = await askPassword(t('server.currentPassword'), 'current-password');
  const newPassword = password && await askPassword(t('server.newPassword'), 'new-password');
  if (!newPassword) return;
  try {
    await call('PATCH', 'me', { password, newPassword });
    toast(t('server.passwordChanged'), { duration: 5000 });
  } catch (err) { toast(serverErrorText(err)); }
}

async function deleteAccount(onAccount) {
  const { user } = getSetting('server');
  if (!await confirmDialog(t('server.confirmDelete', { name: user.username }), { confirmLabel: t('item.delete'), cancelLabel: t('item.cancel'), danger: true })) return;
  const password = await askPassword(t('server.currentPassword'), 'current-password');
  if (!password) return;
  try {
    await call('DELETE', 'me', { password });
  } catch (err) { toast(serverErrorText(err)); return; }
  await disconnect();
  onAccount();
}

function leaveButton(onAccount) {
  return button(t('server.disconnect'), async () => {
    if (isConnected() && await pendingCount()) await syncNow().catch(() => {});
    const pending = await pendingCount();
    const choice = await chooseDialog(t('server.disconnectTitle'), [
      { value: 'keep', label: t('server.keepData'), hint: t('server.keepDataHint') },
      { value: 'wipe', label: t('server.wipeData'), hint: pending ? t('server.wipeDataPending', { n: pending }) : t('server.wipeDataHint') },
    ], { cancelLabel: t('item.cancel') });
    if (!choice) return;
    await disconnect({ wipe: choice === 'wipe' });
    onAccount();
  }, 'ghost');
}
