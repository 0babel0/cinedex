// Server: accounts, synchronisation, and above all who sees what. node --test tests/*.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { startServer, INVITE } from './server-helper.mjs';
import { backup } from '../server/db.js';

let s;
before(async () => { s = await startServer(); });
after(() => s.stop());

const T0 = '2026-01-01T10:00:00.000Z';
const T1 = '2026-01-02T10:00:00.000Z';
const T2 = '2026-01-03T10:00:00.000Z';
const item = (id, extra = {}) => ({
  id: `movie:${id}`, title: `Film ${id}`, year: 2000, posterPath: `/p${id}.jpg`, status: 'watched', rating: 4,
  notes: 'secret note', tags: ['secret tag'], watches: ['2026-01-01'], createdAt: T0, updatedAt: T0, ...extra,
});
const show = (extra = {}) => item(1, { id: 'tv:1', title: 'Show', posterPath: null, seasons: 1, seriesStatus: 'finished', seasonRuntimes: [500], ...extra });
const list = (id, extra = {}) => ({ id, name: `Liste ${id}`, description: '', visibility: 'private', items: [{ id: 'movie:603', title: 'The Matrix', year: 1999, posterPath: '/m.jpg' }], createdAt: T0, updatedAt: T0, ...extra });
const put = (kind, data) => ({ kind, id: data.id, updatedAt: data.updatedAt, data });
const del = (kind, id, updatedAt) => ({ kind, id, updatedAt, data: null });

let n = 0;
async function member(name = `user${++n}`) {
  const { body } = await s.call('POST', '/api/register', { username: name, password: 'correct horse', invite: INVITE, device: 'Test' });
  const call = (method, url, data) => s.call(method, url, data, body.token);
  return { ...body.user, token: body.token, call, 
    async sync(changes = [], cursor = 0, epoch = this.epoch) {
      const { body: answer } = await call('POST', '/api/sync', { cursor, epoch, changes });
      this.epoch = answer.epoch;
      return answer;
    } };
}

test('accounts: invitation, login, devices, password, deletion', async () => {
  const account = { username: 'Zoé', password: 'correct horse', invite: INVITE };
  assert.equal((await s.call('POST', '/api/register', { ...account, invite: 'nope' })).body.error, 'bad_invite');
  assert.equal((await s.call('POST', '/api/register', { ...account, password: 'short' })).body.error, 'bad_password');
  assert.equal((await s.call('POST', '/api/register', { ...account, username: '<b>' })).body.error, 'bad_username');
  const phone = (await s.call('POST', '/api/register', { ...account, device: 'Phone' })).body;
  assert.deepEqual([phone.user.username, phone.user.visibility], ['Zoé', 'lists']);
  assert.equal((await s.call('POST', '/api/register', { ...account, username: 'ZOÉ' })).body.error, 'username_taken');

  assert.deepEqual((await s.call('POST', '/api/login', { username: 'zoé', password: 'wrong' })), { status: 401, body: { error: 'bad_credentials' } });
  assert.deepEqual((await s.call('POST', '/api/login', { username: 'nobody', password: 'wrong' })), { status: 401, body: { error: 'bad_credentials' } });
  const pc = (await s.call('POST', '/api/login', { username: ' zoé ', password: 'correct horse', device: 'PC' })).body;
  const devices = (await s.call('GET', '/api/devices', undefined, pc.token)).body;
  assert.deepEqual(devices.map((d) => [d.device, d.current]).sort(), [['PC', true], ['Phone', false]]);

  assert.equal((await s.call('PATCH', '/api/me', { newPassword: 'another horse', password: 'wrong' }, pc.token)).status, 403);
  assert.equal((await s.call('PATCH', '/api/me', { newPassword: 'another horse', password: 'correct horse' }, pc.token)).status, 204);
  assert.equal((await s.call('GET', '/api/me', undefined, phone.token)).status, 401, 'other devices are disconnected');
  assert.equal((await s.call('GET', '/api/me', undefined, pc.token)).status, 200);

  assert.equal((await s.call('DELETE', '/api/me', { password: 'correct horse' }, pc.token)).status, 403);
  assert.equal((await s.call('DELETE', '/api/me', { password: 'another horse' }, pc.token)).status, 204);
  assert.equal((await s.call('GET', '/api/me', undefined, pc.token)).status, 401);
});

test('accounts: another username, and a deletion that leaves nothing behind', async () => {
  const own = await startServer(); // the registrations of a server are limited
  const join = async (username) => {
    const { body } = await own.call('POST', '/api/register', { username, password: 'correct horse', invite: INVITE });
    return { ...body.user, call: (method, url, data) => own.call(method, url, data, body.token) };
  };
  const [zoe, other] = [await join('Zoé'), await join('Taken')];
  const rename = (username, password = 'correct horse') => zoe.call('PATCH', '/api/me', { username, password });
  assert.equal((await rename('Zelda', 'wrong')).status, 403);
  assert.equal((await rename('<b>')).body.error, 'bad_username');
  assert.equal((await rename('tAKEN')).body.error, 'username_taken');
  assert.equal((await rename('Zelda')).status, 204);
  assert.equal((await rename('ZELDA')).status, 204, 'only the case changes');
  assert.deepEqual((await zoe.call('GET', '/api/me')).body, { id: zoe.id, username: 'ZELDA', visibility: 'lists' });
  const login = (username) => own.call('POST', '/api/login', { username, password: 'correct horse' });
  assert.deepEqual([(await login('Zoé')).status, (await login('zelda')).status], [401, 200]);

  // Every table, in both directions.
  await zoe.call('POST', '/api/sync', { cursor: 0, changes: [put('item', item(1)), put('list', list('aaaaaaaa'))] });
  await other.call('POST', '/api/sync', { cursor: 0, changes: [put('list', list('bbbbbbbb'))] });
  for (const [from, listId, to] of [[zoe, 'aaaaaaaa', other], [other, 'bbbbbbbb', zoe]]) {
    const { token } = own.db.prepare('SELECT token FROM links WHERE list_id = ?').get((await from.call('POST', `/api/lists/${listId}/link`)) && listId);
    assert.equal((await to.call('POST', '/api/received', { token })).status, 204);
  }
  const rows = () => [['users', 'id'], ['sessions', 'user_id'], ['entries', 'user_id'], ['links', 'owner_id'], ['received', 'user_id'], ['received', 'owner_id']]
    .map(([table, column]) => own.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).get(zoe.id).n);
  assert.deepEqual(rows(), [1, 2, 2, 1, 1, 1]);
  execFileSync(process.execPath, ['--no-warnings', 'server/cli.js', 'delete-user', 'zelda'], { env: { ...process.env, DATA_DIR: own.dir } });
  assert.deepEqual(rows(), [0, 0, 0, 0, 0, 0]);
  await own.stop();
});

test('nothing but the public routes answers without a session', async () => {
  for (const [method, url] of [['GET', '/api/me'], ['GET', '/api/config'], ['POST', '/api/sync'], ['GET', '/api/members'], ['GET', '/api/members/1'], ['GET', '/api/received'], ['GET', '/api/devices'], ['POST', '/api/lists/aaaaaaaa/link']]) {
    assert.equal((await s.call(method, url, method === 'POST' ? {} : undefined)).status, 401, url);
  }
  assert.equal((await s.call('GET', '/api/health')).body.app, 'cinedex');
  assert.equal((await (await member()).call('GET', '/api/config')).body.tmdbKey, 'tmdb-token');
});

test('repeated failures are blocked', async () => {
  const name = (await member()).username;
  const other = await startServer(); // its own counters
  try {
    let last;
    for (let i = 0; i < 11; i++) last = await other.call('POST', '/api/login', { username: name, password: 'wrong' });
    assert.equal(last.status, 429);
  } finally { await other.stop(); }
});

test('CORS: the app only, except for public routes', async () => {
  const origin = async (url, value) => (await fetch(s.url + url, { headers: { Origin: value } })).headers.get('access-control-allow-origin');
  assert.equal(await origin('/api/me', 'https://app.example.com'), 'https://app.example.com');
  assert.equal(await origin('/api/me', 'https://evil.example.com'), null);
  assert.equal(await origin('/api/health', 'https://evil.example.com'), '*');
});

test('sync: two devices, conflicts and deletions', async () => {
  const u = await member();
  const a = await u.sync([put('item', item(1)), put('item', item(2)), put('list', list('list-one'))]);
  assert.equal(a.changes.length, 3);
  assert.deepEqual((await u.sync([], a.cursor)).changes, [], 'nothing new');

  // Another device edits, then an older edit arrives: the most recent one wins and is sent back.
  const b = await u.sync([put('item', item(1, { rating: 5, updatedAt: T2 }))], a.cursor);
  const late = await u.sync([put('item', item(1, { rating: 1, updatedAt: T1 }))], b.cursor);
  assert.deepEqual(late.changes.map((c) => [c.id, c.data.rating]), [['movie:1', 5]]);

  const d = await u.sync([del('item', 'movie:2', T1)], late.cursor);
  assert.deepEqual(d.changes.map((c) => [c.id, c.data]), [['movie:2', null]]);
  assert.equal((await u.sync([put('item', item(2))], d.cursor)).changes[0].data, null, 'an older copy does not bring it back');
  assert.equal((await u.sync([put('item', item(2, { updatedAt: T2 }))], d.cursor)).changes[0].data.title, 'Film 2', 'adding it again does');
  assert.equal((await (await member()).sync()).changes.length, 0, 'nothing leaks to another account');

  // Season lengths found after the sync: not an edit, but the server needs them.
  const lengths = async () => (await u.sync()).changes.find((c) => c.id === 'tv:1').data;
  const short = show({ seasonRuntimes: null });
  await u.sync([put('item', short)]);
  assert.equal((await lengths()).seasonRuntimes, null);
  await u.sync([put('item', show())]);
  assert.deepEqual((await lengths()).seasonRuntimes, [500]);
  // Same date but another content, or fewer lengths: the version of the server stays.
  await u.sync([put('item', show({ rating: 1, seasonRuntimes: [500, 600] }))]);
  await u.sync([put('item', short)]);
  const kept = await lengths();
  assert.deepEqual([kept.rating, kept.seasonRuntimes], [4, [500]]);
});

test('sync: clocks ahead, invalid entries, pages, restored database', async () => {
  const u = await member();
  const r = await u.sync([
    put('item', item(1, { updatedAt: '2199-01-01T00:00:00.000Z' })),
    put('item', { ...item(2), title: '' }), { kind: 'constructor', id: 'x', data: {} }, null,
    { ...put('item', item(3)), id: 'movie:4' },
  ]);
  assert.ok(r.changes[0].updatedAt <= new Date().toISOString());
  assert.equal(r.rejected.length, 4);

  const many = await member();
  await many.sync(Array.from({ length: 500 }, (_, i) => put('item', item(i + 1))));
  await many.sync(Array.from({ length: 100 }, (_, i) => put('item', item(i + 501))));
  const first = await many.sync();
  const second = await many.sync([], first.cursor);
  assert.deepEqual([first.changes.length, first.more, second.changes.length, second.more], [500, true, 100, false]);
  assert.equal(second.reset, false);
  const restored = await many.sync([], second.cursor, 'another copy');
  assert.deepEqual([restored.reset, restored.changes.length], [true, 500]);
  assert.equal((await many.call('POST', '/api/sync', { changes: Array(501).fill(null) })).status, 413);
});

test('at most 100 lists', async () => {
  const u = await member();
  const r = await u.sync(Array.from({ length: 101 }, (_, i) => put('list', list(`list-${1000 + i}`))));
  assert.deepEqual(r.rejected, ['list:list-1100']);
});

test('visibility: each level shows what it says and nothing more', async () => {
  const owner = await member('Owner');
  const viewer = await member('Viewer');
  await owner.sync([put('item', item(1, { runtime: 100 })), put('item', item(2, { status: 'watchlist' })), put('item', show()), put('list', list('private1')), put('list', list('members1', { visibility: 'members' }))]);
  const url = `/api/members/${owner.id}`;
  const see = async (visibility) => {
    await owner.call('PATCH', '/api/me', { visibility });
    const profile = await viewer.call('GET', url);
    const inList = (await viewer.call('GET', '/api/members')).body.find((m) => m.id === owner.id);
    return { ...profile, inList, raw: JSON.stringify([profile, inList]) };
  };
  const hidden = await see('hidden');
  assert.deepEqual([hidden.status, hidden.inList], [404, undefined]);

  const lists = await see('lists');
  assert.deepEqual([lists.body.lists.map((l) => l.id), lists.body.diary, lists.body.minutes, lists.inList.seen], [['members1'], null, null, null]);

  const diary = await see('diary');
  assert.deepEqual(diary.body.diary.find((d) => d.id === 'movie:1'), { id: 'movie:1', title: 'Film 1', year: 2000, posterPath: '/p1.jpg', rating: 4 });
  assert.equal(diary.inList.seen, 2);
  assert.equal(diary.body.minutes, 100 + 500);

  const full = await see('full');
  const film = full.body.diary.find((d) => d.id === 'movie:1');
  assert.deepEqual([film.notes, film.tags, film.watches], ['secret note', ['secret tag'], ['2026-01-01']]);

  for (const r of [hidden, lists, diary]) assert.doesNotMatch(r.raw, /secret|private1|2026-01-01"\]/);
  for (const r of [lists, diary, full]) assert.doesNotMatch(r.raw, /private1|movie:2|password|scrypt/);
  assert.equal((await owner.call('PATCH', '/api/me', { visibility: 'everyone' })).status, 400);
});

test('list link: opens without an account, until it is revoked', async () => {
  const owner = await member();
  const fan = await member();
  await owner.sync([put('list', list('linked-1', { name: '<script>alert(1)</script>', description: '"quoted"' }))]);
  assert.equal((await owner.call('POST', '/api/lists/unknown-1/link')).status, 404);
  assert.equal((await fan.call('POST', '/api/lists/linked-1/link')).status, 404, 'only its owner can share it');
  const { token, url } = (await owner.call('POST', '/api/lists/linked-1/link')).body;
  assert.equal((await owner.call('POST', '/api/lists/linked-1/link')).body.token, token, 'one link per list');
  assert.deepEqual((await owner.sync()).links, { 'linked-1': token });
  assert.match(url, /^https:\/\/cinedex\.example\.com\/l\/[\w-]{12}$/);

  const page = await fetch(`${s.url}/l/${token}`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /The Matrix/);
  assert.match(html, /property="og:image"/);
  assert.match(html, /https:\/\/app\.example\.com\/#\/shared\/[\w-]{12}\?s=https%3A%2F%2Fcinedex\.example\.com/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const shared = (await s.call('GET', `/api/shared/${token}`)).body;
  assert.deepEqual(Object.keys(shared).sort(), ['description', 'id', 'items', 'name', 'owner', 'updatedAt']);

  assert.equal((await fan.call('POST', '/api/received', { token })).status, 204);
  assert.equal((await owner.call('POST', '/api/received', { token })).body.error, 'own_list');
  assert.deepEqual((await fan.call('GET', '/api/received')).body.map((l) => [l.owner, l.via]), [[owner.username, 'link']]);

  assert.equal((await owner.call('DELETE', '/api/lists/linked-1/link')).status, 204);
  assert.equal((await s.call('GET', `/api/shared/${token}`)).status, 404);
  assert.equal((await fetch(`${s.url}/l/${token}`)).status, 404);
  assert.deepEqual((await fan.call('GET', '/api/received')).body, []);
});

test('list sent to members: follows the edits, can be withdrawn, disappears with the list', async () => {
  const [owner, a, b] = [await member(), await member(), await member()];
  const received = async (u) => (await u.call('GET', '/api/received')).body;
  await owner.sync([put('list', list('sent-one'))]);
  const send = (...users) => owner.call('PUT', '/api/lists/sent-one/shares', { users });
  assert.equal((await send(a.id, b.id)).status, 204);
  await owner.sync([put('list', list('sent-one', { name: 'Renamed', updatedAt: T1 }))]);
  assert.equal((await received(a))[0].name, 'Renamed');
  await send(b.id);
  assert.deepEqual([(await received(a)).length, (await received(b)).length], [0, 1]);
  assert.deepEqual((await owner.call('GET', '/api/lists/sent-one/shares')).body, [b.id]);
  const [{ ref }] = await received(b);
  assert.equal((await b.call('DELETE', `/api/received/${encodeURIComponent(ref)}`)).status, 204);
  assert.equal((await received(b)).length, 0);
  await send(a.id);
  await owner.sync([del('list', 'sent-one', T2)]);
  assert.equal((await received(a)).length, 0);
  assert.equal((await a.call('PUT', '/api/lists/sent-one/shares', { users: [b.id] })).status, 404);
  assert.equal((await send(a.id, 99999)).status, 404);
});

test('malformed requests get an error, not a crash', async () => {
  const u = await member();
  assert.equal((await fetch(`${s.url}/api/login`, { method: 'POST', body: '{' })).status, 400);
  assert.equal((await fetch(`${s.url}/api/login`, { method: 'POST', body: 'x'.repeat(20000) })).status, 413);
  assert.equal((await s.call('POST', '/api/login', { username: { a: 1 }, password: ['x'] })).status, 401);
  assert.equal((await u.call('GET', '/api/members/%E0%A4%A')).status, 400);
  assert.equal((await u.call('GET', '/api/nothing')).status, 404);
  assert.equal((await u.call('PUT', '/api/me', {})).status, 405);
  assert.equal((await fetch(`${s.url}/../../etc/passwd`)).status, 404);
});

test('command line and backups', async () => {
  const u = await member('Forgetful');
  const cli = (...args) => execFileSync(process.execPath, ['--no-warnings', 'server/cli.js', ...args], { env: { ...process.env, DATA_DIR: s.dir }, encoding: 'utf8' });
  assert.match(cli('users'), /Forgetful\t0 titles/);
  const password = cli('reset-password', 'forgetful').trim().split(': ')[1];
  assert.equal((await u.call('GET', '/api/me')).status, 401);
  assert.equal((await s.call('POST', '/api/login', { username: 'Forgetful', password })).status, 200);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinedex-backup-'));
  for (let day = 1; day <= 9; day++) backup(s.db, dir, `2026-01-0${day}`);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')).length, 7);
  const copy = new DatabaseSync(path.join(dir, 'backups', 'cinedex-2026-01-09.db'));
  const epoch = (db) => db.prepare('SELECT epoch FROM counter').get().epoch;
  assert.notEqual(epoch(copy), epoch(s.db), 'a restored copy can be told apart');
  copy.close();
  fs.rmSync(dir, { recursive: true });
});
