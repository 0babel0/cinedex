// The app on its own, without a server. Run: node --test tests/app.e2e.mjs
import { before, after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, phone, serveSite, seedV1, item, TMDB_KEY } from './helpers.mjs';

let browser; let site;
before(async () => { [browser, site] = await Promise.all([chromium.launch(), serveSite()]); });
after(async () => { await browser.close(); site.close(); });

const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, animations: 'disabled' });

describe('app without a server', { concurrency: true }, () => {

test('a 1.3 diary survives the update, old addresses still work, only TMDB is contacted', async () => {
  const { page, errors, hosts, context } = await phone(browser);
  await seedV1(page, site.url, [item('movie:1'), item('movie:2', { status: 'watchlist', watches: [] })], { tmdbKey: TMDB_KEY });
  await page.goto(`${site.url}#/list`);
  await page.waitForSelector('.poster-card');
  assert.equal(await page.locator('.poster-card').count(), 1);
  assert.equal(await page.locator('.tabbar a:visible').count(), 3);
  await page.goto(`${site.url}#/watchlist`);
  await page.getByText('Titre 2').waitFor();
  assert.equal(await page.locator('.section-switch a[aria-current]').textContent(), 'À voir');
  await page.waitForTimeout(3500); // background downloads start after 3 s
  assert.deepEqual([...hosts].filter((h) => !h.endsWith('themoviedb.org') && !h.endsWith('tmdb.org')), [new URL(site.url).host]);
  assert.deepEqual(errors, []);
  await context.close();
});

test('sections: remembered by the tab, not stacked in the history, reachable by swipe', async () => {
  const { page, errors, context } = await phone(browser);
  await seedV1(page, site.url, Array.from({ length: 40 }, (_, i) => item(`movie:${i + 1}`)));
  await page.goto(site.url);
  await page.waitForSelector('.poster-card');
  await page.evaluate(() => { document.getElementById('view').scrollTop = 700; });
  await page.locator('.section-switch a', { hasText: 'Listes' }).evaluate((a) => a.click());
  await page.getByText('Créez une liste').waitFor();
  await shot(page, 'lists-empty');
  await page.locator('.tabbar a', { hasText: 'Stats' }).click();
  await page.getByText('films vus').waitFor();
  await page.goBack();
  await page.getByText('Créez une liste').waitFor();
  await page.locator('.section-switch a', { hasText: 'Vus' }).click();
  await page.waitForSelector('.poster-card');
  assert.equal(await page.evaluate(() => document.getElementById('view').scrollTop), 700);
  // Opening then leaving a title returns to the section.
  await page.locator('.poster-card').nth(12).click();
  await page.locator('.detail').waitFor();
  await page.locator('.page-head .icon-btn').first().click();
  await page.waitForSelector('.poster-card');
  assert.match(page.url(), /#\/films\/seen$/);
  const cdp = await context.newCDPSession(page);
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 450 }] });
  await touch('touchStart', 360);
  for (let x = 350; x > 80; x -= 15) { await touch('touchMove', x); await page.waitForTimeout(12); }
  await touch('touchEnd');
  await page.getByText('films vus').waitFor();
  await page.waitForFunction(() => location.hash === '#/stats' && !document.querySelector('.swipe-peer'));
  await touch('touchStart', 60);
  for (let x = 70; x < 340; x += 15) { await touch('touchMove', x); await page.waitForTimeout(12); }
  await touch('touchEnd');
  await page.waitForFunction(() => location.hash === '#/films/seen' && document.querySelector('.poster-card') && !document.querySelector('.swipe-peer'));
  assert.deepEqual(errors, []);
  await context.close();
});

test('large diary: back from a title at the same place, with up-to-date tabs', async () => {
  const { context, page, errors } = await phone(browser);
  const long = (i) => (i % 3 ? `Titre ${i}` : `Titre ${i} avec un nom bien trop long pour une ligne`);
  await seedV1(page, site.url, Array.from({ length: 400 }, (_, i) => item(`movie:${i + 1}`, { title: long(i + 1) })));
  await page.goto(site.url);
  await page.waitForSelector('.poster-card');
  await page.evaluate(async () => {
    for (let y = 0; y <= 9000; y += 300) { document.querySelector('#view').scrollTop = y; await new Promise(requestAnimationFrame); }
  });
  await page.waitForTimeout(300);
  const middle = () => page.evaluate(() => {
    const card = document.elementsFromPoint(200, 430).find((e) => e.closest('.poster-card')).closest('.poster-card');
    return { href: card.getAttribute('href'), top: Math.round(card.getBoundingClientRect().top) };
  });
  const before = await middle();
  await page.evaluate((href) => { location.hash = href; }, before.href);
  await page.locator('.detail-titles').waitFor();
  const id = decodeURIComponent(before.href.split('/').pop());
  await page.evaluate((id) => import('./js/items.js').then((m) => m.updateItem(id, { rating: 5 })), id);
  await page.goBack();
  await page.waitForSelector('.poster-card');
  await page.waitForTimeout(1500);
  assert.deepEqual(await middle(), before);
  assert.match(await page.locator(`.poster-card[href="${before.href}"]`).innerText(), /★ 5/);
  // Kept as is while nothing changes, built again after a change.
  const mark = () => page.evaluate(() => { document.querySelector('.list-page').dataset.mark = '1'; });
  const marked = () => page.locator('.list-page[data-mark]').count();
  const tab = async (name, ready) => { await page.locator('.tabbar a', { hasText: name }).click(); await page.waitForSelector(ready); };
  await mark();
  await tab('Stats', '.tiles');
  await tab('Films', '.poster-card');
  assert.equal(await marked(), 1);
  await page.waitForTimeout(400); // end of the enter animation
  assert.deepEqual(await middle(), before);
  await tab('Stats', '.tiles');
  await page.evaluate(() => import('./js/items.js').then((m) => m.deleteItem('movie:1')));
  await tab('Films', '.poster-card');
  assert.equal(await marked(), 0);
  assert.match(await page.locator('.count').innerText(), /399/);
  assert.deepEqual(errors, []);
  await context.close();
});

test('lists: create, fill, reorder, share as a link, open and save it elsewhere', async () => {
  const { page, errors, context } = await phone(browser, { permissions: ['clipboard-read', 'clipboard-write'] });
  await seedV1(page, site.url, [item('movie:603', { title: 'Matrix' }), item('movie:550', { title: 'Fight Club', status: 'watchlist' }), item('tv:1399', { title: 'Game of Thrones' })], { tmdbKey: TMDB_KEY });
  await page.goto(`${site.url}#/films/lists`);
  await page.getByRole('button', { name: 'Nouvelle liste' }).click();
  await page.locator('dialog input').fill('Soirée d’été');
  await shot(page, 'dialog');
  await page.keyboard.press('Enter');
  await page.getByText('Cette liste est vide').waitFor();
  await page.getByRole('link', { name: 'Ajouter des titres' }).click();
  await page.locator('.pick', { hasText: 'Matrix' }).click();
  await page.locator('.pick', { hasText: 'Game of Thrones' }).click();
  await shot(page, 'pick');
  await page.getByRole('button', { name: 'Ajouter (2)' }).click();
  await page.getByRole('button', { name: 'Modifier' }).waitFor();
  assert.equal(await page.locator('.mylist .result').count(), 2);
  // From the sheet of a title that isn't in the diary.
  await page.goto(`${site.url}#/add/movie/27205`);
  await page.getByRole('button', { name: 'Ajouter à une liste' }).click();
  await page.locator('.choice', { hasText: 'Soirée d’été' }).click();
  await page.locator('.toast', { hasText: 'Ajouté à' }).getByRole('button').click();
  await page.locator('.mylist .result').nth(2).waitFor();
  await page.getByRole('button', { name: 'Modifier' }).click();
  await page.locator('.row-item', { hasText: 'Inception' }).getByRole('button', { name: 'Monter' }).click();
  await shot(page, 'edit');
  await page.getByRole('button', { name: 'Terminé' }).click();
  const titles = () => page.locator('.mylist .result-title').allTextContents();
  const order = await titles();
  assert.deepEqual(order, ['Matrix', 'Inception', 'Game of Thrones']);
  await shot(page, 'list');
  await page.evaluate(() => { navigator.share = undefined; });
  await page.getByRole('button', { name: 'Partager' }).click();
  await page.getByText('Lien copié').waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(link.length < 120, link);

  // Someone else, with a key.
  const other = await phone(browser);
  await seedV1(other.page, site.url, [], { tmdbKey: TMDB_KEY });
  await other.page.goto(link);
  await other.page.getByText('Inception').waitFor();
  assert.deepEqual(await other.page.locator('.result-title').allTextContents(), order);
  await other.page.getByRole('button', { name: 'Enregistrer dans mes listes' }).click();
  await other.page.keyboard.press('Enter');
  await other.page.locator('.mylist .result').nth(2).waitFor();

  // Someone without a key: links to TMDB and how to get started.
  const guest = await phone(browser);
  await guest.page.goto(link);
  await guest.page.getByText('Voir les titres et les affiches').waitFor();
  assert.equal(await guest.page.locator('a.result').first().getAttribute('href'), 'https://www.themoviedb.org/movie/603');
  await shot(guest.page, 'guest');
  assert.deepEqual([...errors, ...other.errors, ...guest.errors], []);
  await Promise.all([context, other.context, guest.context].map((c) => c.close()));
});

test('backup: lists travel with the export, a version 1 file is still accepted', async () => {
  const { page, errors, context } = await phone(browser);
  await seedV1(page, site.url, [item('movie:1')]);
  await page.goto(site.url);
  await page.waitForSelector('.poster-card');
  const result = await page.evaluate(async () => {
    const [backup, lists, items] = await Promise.all([import('./js/backup.js'), import('./js/lists.js'), import('./js/items.js')]);
    const list = await lists.createList({ name: 'A', items: await items.getAllItems() });
    const file = await backup.exportJson();
    await lists.deleteList(list.id);
    const again = await backup.importJson(file);
    const v1 = JSON.stringify({ app: 'cinedex', schemaVersion: 1, items: [{ ...(await items.getItem('movie:1')), id: 'movie:7', title: 'Ancien' }] });
    const old = await backup.importJson(new File([v1], 'x.json'));
    return { again, old, lists: (await lists.getLists()).map((l) => [l.name, l.items.length]), schema: JSON.parse(await file.text()).schemaVersion };
  });
  assert.deepEqual(result, {
    again: { added: 0, updated: 0, skipped: 1, invalid: 0, lists: 1 }, old: { added: 1, updated: 0, skipped: 0, invalid: 0, lists: 0 }, lists: [['A', 1]], schema: 2,
  });
  assert.deepEqual(errors, []);
  await context.close();
});

});
