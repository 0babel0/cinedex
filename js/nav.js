// In-app history: lets "back" buttons go back in history when there is somewhere to go back to
// (e.g. title → person → title), and fall back to a tab when the page was opened directly
// (shared link, app launch).

import { h } from './ui.js';
import { t } from './i18n.js';

let lastIdx = -1;

/**
 * Called on every route render: numbers history entries through history.state.
 * Returns { idx, isNew }; isNew is false when coming back to an entry (or reloading it).
 */
export function trackHistory() {
  let idx = history.state?.idx;
  const isNew = typeof idx !== 'number';
  if (isNew) {
    idx = lastIdx + 1;
    history.replaceState({ ...history.state, idx }, '');
  }
  lastIdx = idx;
  return { idx, isNew };
}

export function canGoBack() {
  return (history.state?.idx ?? 0) > 0;
}

export function goBack(fallbackHash) {
  if (canGoBack()) history.back();
  else replaceRoute(fallbackHash);
}

/**
 * Replaces the current page without adding a history entry. Unlike location.replace(), keeps the
 * entry's number: otherwise a page opened directly would look like it has a previous page.
 */
export function replaceRoute(hash) {
  history.replaceState(history.state, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

let leaveHook = null;

/** Registers work to finish before the next page is rendered (e.g. saving pending edits). */
export function onLeave(fn) {
  leaveHook = fn;
}

export async function runLeaveHook() {
  const fn = leaveHook;
  leaveHook = null;
  await fn?.();
}

const BACK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';

export function backLink(fallbackHash) {
  return h('a', {
    class: 'icon-btn', href: fallbackHash, 'aria-label': t('nav.back'), title: t('nav.back'), html: BACK_ICON,
    onClick: (e) => { e.preventDefault(); goBack(fallbackHash); },
  });
}

/** Red dot next to a label: something new. */
export const newDot = () => h('span', { class: 'new-dot', role: 'img', 'aria-label': t('circle.new') });

/** Switch between the sections of a tab (see TAB_SECTIONS in app.js). sections: [{ id, label, isNew? }]. */
export function sectionTabs(route, sections, current) {
  return h('nav', { class: 'section-switch segmented' }, sections.map(({ id, label, isNew }) => h('a', {
    href: `#/${route}/${id}`, 'aria-current': id === current && 'page', text: label, dataset: { section: id },
    // Not a step in the history: "back" leaves the tab instead of walking through its sections.
    onClick: (e) => { e.preventDefault(); if (id !== current) replaceRoute(`#/${route}/${id}`); },
  }, isNew && newDot())));
}
