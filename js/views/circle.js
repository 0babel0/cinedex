// "Circle" tab, only with a server: lists received from others, and the other members.

import { t } from '../i18n.js';
import { call, serverErrorText } from '../api.js';
import { getReceived, markReceivedSeen, newReceived, refreshReceived } from '../sync.js';
import { posterIds } from '../posters.js';
import { h } from '../ui.js';
import { newDot, sectionTabs } from '../nav.js';
import { countText, listRow } from './lists.js';

const SECTIONS = { received, members };
let lastMembers = null; // shown while the current list loads

export async function render({ params }) {
  const section = params[0];
  return h('section', { class: 'page' },
    h('h1', { class: 'page-title', text: t('nav.circle') }),
    sectionTabs('circle', Object.keys(SECTIONS).map((id) => ({ id, label: t(`circle.${id}`), isNew: id === 'received' && newReceived().size > 0 })), section),
    await SECTIONS[section]());
}

const empty = (text) => h('div', { class: 'empty' }, h('p', { text }));

/** Draws what the device knows, then again with the answer of the server. */
function refreshing(draw, refresh) {
  const box = h('div', {}, draw());
  const note = h('p', { class: 'status fold', role: 'status' });
  refresh().then((fresh) => box.replaceChildren(draw(fresh)), (err) => { note.textContent = serverErrorText(err); });
  return h('div', {}, note, box);
}

async function received() {
  const stored = await posterIds();
  let lists = await getReceived();
  const fresh = new Set(newReceived()); // stay marked during this visit
  const draw = () => (lists.length ? h('ul', { class: 'results' }, lists.map((l) => listRow(l, stored, {
    href: `#/received/${encodeURIComponent(l.ref)}`, sub: l.owner, mark: fresh.has(l.ref) && newDot(),
  }))) : empty(t('circle.noReceived')));
  return refreshing(draw, async () => {
    await refreshReceived();
    lists = await getReceived();
    newReceived().forEach((ref) => fresh.add(ref));
    if (/^#\/circle(\/received)?$/.test(location.hash)) await markReceivedSeen();
  });
}

async function members() {
  const draw = () => {
    if (!lastMembers) return h('p', { class: 'muted center', text: t('shared.loading') });
    return lastMembers.length ? h('ul', { class: 'results' }, lastMembers.map(memberRow)) : empty(t('circle.noMembers'));
  };
  return refreshing(draw, async () => { lastMembers = await call('GET', 'members'); });
}

/** Forgets the members of an account that is not used any more. */
export function forgetMembers() { lastMembers = null; }

export function avatar(name) {
  return h('span', { class: 'avatar', 'aria-hidden': 'true', text: [...name][0].toUpperCase() });
}

function memberRow(m) {
  const sub = [m.lists && t(m.lists > 1 ? 'circle.lists' : 'circle.list1', { n: m.lists }), m.seen && countText(m.seen)].filter(Boolean).join(' · ');
  return h('li', {}, h('a', { class: 'result', href: `#/member/${m.id}` },
    avatar(m.username),
    h('span', { class: 'result-text' },
      h('span', { class: 'result-title', text: m.username }),
      h('span', { class: 'result-sub', text: sub || t('circle.nothingShared') }))));
}
