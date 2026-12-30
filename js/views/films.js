// "Films" tab: seen titles, titles to watch and lists. The section is part of the address
// (#/films/seen, #/films/watchlist, #/films/lists); #/films opens the last one used.

import { t } from '../i18n.js';
import { h } from '../ui.js';
import { sectionTabs } from '../nav.js';
import * as seen from './list.js';
import * as watchlist from './watchlist.js';
import * as lists from './lists.js';

const VIEWS = { seen, watchlist, lists };

export async function render({ params }) {
  const section = params[0];
  return h('section', { class: 'page' },
    h('h1', { class: 'page-title', text: t('films.title') }),
    sectionTabs('films', Object.keys(VIEWS).map((id) => ({ id, label: t(`films.${id}`) })), section),
    await VIEWS[section].render());
}
