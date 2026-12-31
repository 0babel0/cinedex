// Tabs kept ready between two visits. Building the Films tab of a large diary takes long enough to
// be felt when it happens during a swipe: the page last shown is kept as it was, and used again as
// long as nothing it shows has changed.

import { dataVersion } from './db.js';
import { onSettingChange } from './settings.js';
import { today } from './items.js';
import { keepPosters, releasePosters } from './posters.js';

/** The other tabs are light, or have to ask the server again. */
export const isHeavy = (tab) => ['films', 'stats'].includes(tab);
const SHOWN = ['lang', 'listView', 'server', 'tmdbKey', 'serverTmdbKey', 'listLinks']; // settings that change what a page shows

const pages = new Map(); // tab → { path, node, version }
let settingsVersion = 0;
onSettingChange((key) => { if (SHOWN.includes(key)) settingsVersion++; });

const version = () => `${dataVersion()}/${settingsVersion}/${today()}`;
const tabName = (path) => path.split('/')[0];

/** Page of this address, or null when there is none or it is out of date. */
export function keptPage(path) {
  const page = pages.get(tabName(path));
  return page?.path === path && page.version === version() ? page.node : null;
}

/** Builds a page and keeps it when it is worth it. render() returns a node or a promise. */
export async function buildPage(path, render) {
  const at = version(); // before reading the data: a change made meanwhile makes the page out of date
  const node = await render();
  const tab = tabName(path);
  if (isHeavy(tab)) {
    const old = pages.get(tab)?.node;
    pages.set(tab, { path, node, version: at });
    keepPosters(node);
    if (old && old !== node) releasePosters(old);
  }
  return node;
}
