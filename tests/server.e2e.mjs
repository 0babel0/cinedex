// The app with a server: a phone, a computer and a friend, facing the real server and its real
// database. Its address (https://cinedex.example.com) is redirected to a local port by the browser.
// Run: node --test tests/server.e2e.mjs
import { before, after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, phone, serveSite, seedV1, item, TMDB_KEY } from './helpers.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, INVITE } from './server-helper.mjs';
import { backup } from '../server/db.js';

const OWN_KEY = 'f'.repeat(32);
const tmdbKey = (page) => page.evaluate(() => import('./js/tmdb.js').then((m) => m.tmdbKey()));
const ADDRESS = 'https://cinedex.example.com';
let browser; let site; let server; let options;
before(async () => {
  [browser, site] = await Promise.all([chromium.launch(), serveSite()]);
  options = { allowedOrigins: [new URL(site.url).origin], appUrl: site.url, tmdbToken: TMDB_KEY };
  server = await startServer(options);
});
after(async () => { await browser.close(); site.close(); await server.stop(); });

const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, animations: 'disabled' });

/** A device whose requests to ADDRESS reach getServer(); no answer when it returns null. */
async function device(getServer = () => server, contextOptions) {
  const d = await phone(browser, contextOptions);
  await d.context.route(`${ADDRESS}/**`, async (route) => {
    const target = getServer();
    if (!target) return route.abort('connectionrefused');
    const request = route.request();
    const url = new URL(request.url());
    const res = await fetch(target.url + url.pathname, { method: request.method(), headers: await request.allHeaders().then(({ host, 'content-length': _, ...h }) => h), body: request.postDataBuffer() ?? undefined });
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
  return d;
}

async function connect(page, username, { register = false, password = 'correct horse' } = {}) {
  await page.goto(`${site.url}#/settings`);
  await page.getByRole('button', { name: 'Se connecter à un serveur' }).click();
  if (register) await page.getByRole('radio', { name: 'Nouveau compte' }).check();
  await page.locator('#server-url').fill('cinedex.example.com');
  await page.locator('#server-username').fill(username);
  await page.locator('#server-password').fill(password);
  if (register) { await page.locator('#server-invite').fill(INVITE); await shot(page, 'server-form'); }
  await page.locator('.server-form [type=submit]').click();
}
const synced = (page) => page.locator('.server-card .status', { hasText: 'Synchronisé' }).waitFor();
const sync = (page) => page.evaluate(() => import('./js/sync.js').then((m) => m.syncNow()));
async function until(check) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`Never true: ${check}`);
}
const items = (page) => page.evaluate(async () => {
  const { getAllItems } = await import('./js/items.js');
  return Object.fromEntries((await getAllItems()).map((i) => [i.id, i.rating]));
});
const edit = (page, id, patch) => page.evaluate(([id, patch]) => import('./js/items.js').then((m) => m.updateItem(id, patch)), [id, patch]);
const remove = (page, id) => page.evaluate((id) => import('./js/items.js').then((m) => m.deleteItem(id)), id);

describe('app with a server', { concurrency: true }, () => {

test('one account on two devices: merge, live edits, offline edits, deletion, disconnection', async () => {
  const a = await device();
  const b = await device();
  await seedV1(a.page, site.url, [item('movie:1'), item('movie:603', { title: 'Matrix', posterPath: '/movie603.jpg' })]);
  await seedV1(b.page, site.url, [item('movie:2', { rating: 2 })], { tmdbKey: OWN_KEY });
  await a.page.goto(site.url);
  await a.page.waitForSelector('.poster-card');
  assert.equal(await a.page.locator('.tabbar a:visible').count(), 3);
  await connect(a.page, 'Alice', { register: true });
  await synced(a.page);
  await shot(a.page, 'server-connected');
  assert.equal(await a.page.locator('.tabbar a:visible').count(), 4);
  assert.equal(await a.page.locator('.key-form').count(), 0, 'the server provides the key');
  await connect(b.page, 'alice');
  await synced(b.page);
  assert.deepEqual(await items(b.page), { 'movie:1': 4, 'movie:2': 2, 'movie:603': 4 });

  // The server's key replaces the one of the device, and the poster comes from TMDB.
  await b.page.goto(`${site.url}#/add`);
  await b.page.locator('input[type=search]').fill('inception');
  await b.page.getByText('Inception').waitFor();
  await until(() => b.page.evaluate(() => import('./js/posters.js').then((m) => m.posterIds()).then((s) => s.has('movie:603'))));

  // An edit leaves by itself; the other device shows it without being reloaded.
  await a.page.goto(`${site.url}#/films/seen`);
  await a.page.waitForSelector('.poster-card');
  await sync(a.page);
  await until(async () => await a.page.locator('.poster-card').count() === 3);
  await edit(b.page, 'movie:1', { rating: 5 });
  await until(() => b.page.evaluate(() => import('./js/sync.js').then((m) => m.pendingCount()).then((n) => n === 0)));
  await sync(a.page);
  await a.page.locator('.poster-rating', { hasText: '5' }).waitFor();

  // Both offline: different titles merge, the latest edit of a same title wins.
  await Promise.all([a, b].map((d) => d.context.setOffline(true)));
  await edit(a.page, 'movie:2', { rating: 1 });
  await edit(a.page, 'movie:1', { rating: 3 });
  await edit(b.page, 'movie:1', { rating: 0.5 });
  await remove(b.page, 'movie:603');
  await Promise.all([a, b].map((d) => d.context.setOffline(false)));
  await sync(a.page); await sync(b.page); await sync(a.page);
  const expected = { 'movie:1': 0.5, 'movie:2': 1 };
  assert.deepEqual([await items(a.page), await items(b.page)], [expected, expected]);

  // Another username, from the settings.
  await a.page.goto(`${site.url}#/settings`);
  await a.page.getByText('Compte et appareils').click();
  await a.page.locator('.devices li').first().waitFor();
  await a.page.locator('.server-card').evaluate((e) => e.scrollIntoView());
  await a.page.locator('#view').evaluate((e) => { e.scrollTop -= 70; });
  await shot(a.page, 'server-card');
  await a.page.getByRole('button', { name: 'Changer l’identifiant' }).click();
  await a.page.locator('dialog .field').fill('Alicia');
  await a.page.keyboard.press('Enter');
  await a.page.locator('dialog input[type=password]').fill('correct horse');
  assert.equal(await a.page.locator('dialog input[autocomplete=username]').inputValue(), 'Alice');
  await a.page.keyboard.press('Enter');
  await a.page.getByText('Votre identifiant est maintenant Alicia').waitFor();
  assert.equal(await a.page.locator('.server-card strong').innerText(), 'Alicia');

  // Leaving with the data kept: back to an app without a server, no key left behind.
  await b.page.goto(`${site.url}#/settings`);
  await b.page.getByRole('button', { name: 'Se déconnecter' }).click();
  await b.page.locator('.choice', { hasText: 'Les garder' }).click();
  await b.page.getByRole('button', { name: 'Se connecter à un serveur' }).waitFor();
  assert.equal(await b.page.locator('.tabbar a:visible').count(), 3);
  assert.deepEqual(await items(b.page), expected);
  // The personal key was only set aside.
  assert.equal(await b.page.locator('#tmdb-key').inputValue(), OWN_KEY);
  assert.equal(await tmdbKey(b.page), OWN_KEY);

  // Someone else logs in there: their data is not mixed without asking.
  await connect(b.page, 'Someone', { register: true });
  await b.page.getByText('données d’un autre compte').waitFor();
  await b.page.locator('.choice', { hasText: 'Les remplacer' }).click();
  await synced(b.page);
  assert.deepEqual(await items(b.page), {});
  assert.deepEqual([...a.errors, ...b.errors], []);
  await Promise.all([a, b].map((d) => d.context.close()));
});

test('large diary: sent and received in several requests', async () => {
  const a = await device();
  const b = await device();
  await seedV1(a.page, site.url, Array.from({ length: 1100 }, (_, i) => item(`movie:${i + 1}`)));
  await connect(a.page, 'Collector', { register: true });
  await synced(a.page);
  await connect(b.page, 'Collector');
  await synced(b.page);
  assert.equal(Object.keys(await items(b.page)).length, 1100);
  await Promise.all([a, b].map((d) => d.context.close()));
});

test('backup restored on the server: the device sends back what the copy misses', async () => {
  let own = await startServer(options);
  const a = await device(() => own);
  await seedV1(a.page, site.url, [item('movie:1'), item('movie:2')]);
  await connect(a.page, 'Restored', { register: true });
  await synced(a.page);
  const copy = fs.readFileSync(backup(own.db, own.dir));
  await edit(a.page, 'movie:1', { rating: 5 });
  await a.page.evaluate(() => import('./js/lists.js').then((m) => m.createList({ name: 'Récente' })));
  await sync(a.page);

  await own.stop();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinedex-'));
  fs.writeFileSync(path.join(dir, 'cinedex.db'), copy);
  own = await startServer({ ...options, dir });
  await sync(a.page);
  const entries = own.db.prepare('SELECT id, data FROM entries').all().map((e) => JSON.parse(e.data));
  assert.equal(entries.find((e) => e.id === 'movie:1').rating, 5);
  assert.ok(entries.some((e) => e.name === 'Récente'));
  assert.deepEqual(await items(a.page), { 'movie:1': 5, 'movie:2': 4 });
  assert.deepEqual(a.errors, []);
  await a.context.close();
  await own.stop();
});

test('server stopped, then session closed from elsewhere: the app goes on', async () => {
  let up = true;
  const a = await device(() => (up ? server : null));
  await seedV1(a.page, site.url, [item('movie:1')]);
  await connect(a.page, 'Bob', { register: true });
  await synced(a.page);
  up = false;
  await a.page.goto(site.url);
  await a.page.waitForSelector('.poster-card');
  await edit(a.page, 'movie:1', { rating: 1 });
  await a.page.goto(`${site.url}#/add`); // TMDB still answers
  await a.page.locator('input[type=search]').fill('matrix');
  await a.page.getByText('Matrix').waitFor();
  await a.page.goto(`${site.url}#/circle/members`);
  await a.page.getByText('Serveur injoignable').waitFor();
  await a.page.goto(`${site.url}#/settings`);
  await a.page.getByRole('button', { name: 'Synchroniser' }).click();
  await a.page.getByText(/injoignable.*En attente d’envoi : 1/).waitFor();
  up = true;
  await a.page.getByRole('button', { name: 'Synchroniser' }).click();
  await synced(a.page);

  const { body } = await server.call('POST', '/api/login', { username: 'Bob', password: 'correct horse' });
  const devices = (await server.call('GET', '/api/devices', undefined, body.token)).body;
  await server.call('DELETE', `/api/devices/${devices.find((d) => !d.current).id}`, undefined, body.token);
  await a.page.getByRole('button', { name: 'Synchroniser' }).click();
  await a.page.getByText('Session terminée').waitFor();
  assert.deepEqual(await items(a.page), { 'movie:1': 1 });
  assert.equal(await a.page.locator('#server-username').inputValue(), 'Bob');
  await a.page.locator('#server-password').fill('correct horse');
  await a.page.locator('.server-form [type=submit]').click();
  await synced(a.page);
  assert.deepEqual(a.errors, []);
  await a.context.close();
});

test('circle: short link, sending to a member, member page, following', async () => {
  const clipboard = { permissions: ['clipboard-read', 'clipboard-write'] };
  const owner = await device(undefined, clipboard);
  const friend = await device();
  await seedV1(owner.page, site.url, [item('movie:603', { title: 'Matrix', posterPath: '/movie603.jpg', notes: 'Revu avec plaisir', tags: ['sf'] }), item('tv:1399', { title: 'Game of Thrones', rating: 3, seasons: 1 })]);
  await owner.page.goto(site.url);
  await owner.page.waitForSelector('.poster-card');
  const listId = await owner.page.evaluate(async () => {
    const [lists, store] = await Promise.all([import('./js/lists.js'), import('./js/items.js')]);
    return (await lists.createList({ name: 'Soirée ciné', description: 'À voir cet hiver', items: await store.getAllItems() })).id;
  });
  await connect(owner.page, 'Camille', { register: true });
  await synced(owner.page);
  await connect(friend.page, 'Dominique', { register: true });
  await synced(friend.page);

  await owner.page.goto(`${site.url}#/mylist/${listId}`);
  await owner.page.evaluate(() => { navigator.share = undefined; });
  const share = async (choice) => {
    await owner.page.getByRole('button', { name: 'Partager' }).click();
    await owner.page.locator('.choice', { hasText: choice }).first().waitFor();
    await shot(owner.page, 'share-choices');
    await owner.page.locator('.choice', { hasText: choice }).first().click();
  };
  await share('Lien court');
  await owner.page.getByText('Lien copié').waitFor();
  const link = await owner.page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /^https:\/\/cinedex\.example\.com\/l\/[\w-]{12}$/);

  // A stranger: the page of the server, then the app, without an account nor a key.
  const stranger = await device();
  await stranger.page.goto(link);
  await stranger.page.getByText('Matrix').waitFor();
  assert.equal(await stranger.page.evaluate(() => document.scripts.length), 0);
  await shot(stranger.page, 'public-page');
  await stranger.page.getByRole('link', { name: 'Ouvrir dans Cinedex' }).click();
  await stranger.page.getByText('Par Camille · 2 titres').waitFor();
  assert.deepEqual(await stranger.page.locator('.result-title').allTextContents(), ['Matrix', 'Game of Thrones']);
  assert.equal(await stranger.page.getByRole('button', { name: 'Suivre' }).count(), 0);
  await shot(stranger.page, 'shared-in-app');
  await stranger.page.getByRole('button', { name: 'Enregistrer dans mes listes' }).click();
  await stranger.page.keyboard.press('Enter');
  await stranger.page.locator('.mylist .result').nth(1).waitFor();

  // Sent to a member, then edited: they read the new version.
  await share('Envoyer à des membres');
  await owner.page.locator('.choice.tick', { hasText: 'Dominique' }).click();
  await shot(owner.page, 'share-members');
  await owner.page.getByRole('button', { name: 'Valider' }).click();
  await owner.page.getByText('Destinataires mis à jour').waitFor();
  // Announced by a dot on the tab, then on the section and on the list, until the next visit.
  const dot = (where) => friend.page.locator(`${where} .new-dot`);
  assert.equal(await dot('.tabbar').count(), 0);
  await sync(friend.page);
  await dot('.tabbar [data-route=circle]').waitFor();
  await shot(friend.page, 'new-tab');
  await friend.page.locator('.tabbar a', { hasText: 'Cercle' }).click();
  await dot('.section-switch [data-section=received]').waitFor();
  assert.deepEqual(await dot('.section-switch').evaluate((e) => [e.offsetWidth, e.offsetHeight]), [8, 8]);
  await dot('.result').waitFor();
  await until(async () => await dot('.tabbar').count() === 0);
  await friend.page.getByText('Soirée ciné').waitFor();
  await shot(friend.page, 'circle-received');
  await owner.page.evaluate((id) => import('./js/lists.js').then((m) => m.updateList(id, () => ({ name: 'Hiver', visibility: 'members' }))), listId);
  await sync(owner.page);
  await friend.page.locator('.section-switch a', { hasText: 'Membres' }).click();
  await friend.page.getByText('Camille').waitFor();
  await shot(friend.page, 'circle-members');
  await friend.page.locator('.section-switch a', { hasText: 'Reçues' }).click();
  await friend.page.getByRole('link', { name: 'Hiver' }).waitFor();
  assert.equal(await friend.page.locator('.new-dot').count(), 0, 'seen, and an edit is not a new list');
  await friend.page.getByRole('link', { name: 'Hiver' }).click();
  await friend.page.getByText('Par Camille · 2 titres').waitFor();
  await friend.page.context().setOffline(true);
  await friend.page.goBack();
  await friend.page.getByRole('link', { name: 'Hiver' }).click();
  await friend.page.getByText('Matrix').waitFor(); // still readable offline
  await friend.page.context().setOffline(false);

  // What a member page shows follows the level chosen by its owner.
  const camille = () => friend.page.evaluate(() => fetch('https://cinedex.example.com/api/members', { headers: { Authorization: '' } }).then((r) => r.status));
  assert.equal(await camille(), 401);
  await friend.page.goto(`${site.url}#/circle/members`);
  await friend.page.getByText('Camille').click();
  await friend.page.getByText('Hiver').waitFor();
  assert.equal(await friend.page.getByText('Game of Thrones').count(), 0, 'lists only by default');
  await owner.page.goto(`${site.url}#/settings`);
  await owner.page.getByRole('radio', { name: 'Tout' }).check();
  await owner.page.getByText('Aussi vos commentaires').waitFor();
  await friend.page.reload();
  await friend.page.getByText('Revu avec plaisir').waitFor();
  // 100 minutes of Matrix, and a season whose length was found by the owner's device after the sync.
  await until(() => owner.page.evaluate(() => Promise.all([import('./js/items.js'), import('./js/sync.js')]).then(async ([i, s]) => (await i.getItem('tv:1399')).seasonRuntimes && !await s.pendingCount())));
  await friend.page.reload();
  await friend.page.getByText('Revu avec plaisir').waitFor();
  assert.equal(await friend.page.locator('.member-totals').innerText().then((s) => s.replace(/\s+/g, ' ')), '1 film 1 série 3 h au total');
  await shot(friend.page, 'member');
  // A title opened from there still belongs to the Circle.
  await friend.page.getByRole('link', { name: 'Matrix' }).click();
  await friend.page.locator('.detail-titles', { hasText: 'Matrix' }).waitFor();
  assert.equal(await friend.page.locator('.tabbar [aria-current=page]').innerText(), 'Cercle');
  await friend.page.goBack();
  await friend.page.getByRole('link', { name: 'Hiver' }).click();
  await friend.page.getByText('Par Camille').waitFor();

  // Link turned off.
  await owner.page.goto(`${site.url}#/mylist/${listId}`);
  await share('Désactiver le lien court');
  await owner.page.getByText('Lien désactivé').waitFor();
  assert.equal((await stranger.page.goto(link)).status(), 404);
  assert.deepEqual([...owner.errors, ...friend.errors, ...stranger.errors], []);
  await Promise.all([owner, friend, stranger].map((d) => d.context.close()));
});

});
