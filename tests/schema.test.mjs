import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeItem, sanitizeList, nextUpdate, isoDate, MAX_LIST_TITLES } from '../js/schema.js';
import { encodeList, decodeList, MAX_LINK_TITLES } from '../js/listcode.js';

const v1Item = {
  id: 'movie:603', tmdbId: 603, type: 'movie', imdbId: 'tt0133093', title: 'Matrix', originalTitle: 'The Matrix', year: 1999,
  runtime: 136, seasons: null, seasonRuntimes: null, genres: ['Action'], directors: ['Lana Wachowski'], cast: ['Keanu Reeves'],
  overview: '…', posterPath: '/abc.jpg', metaLang: 'fr-FR', status: 'watched', rating: 4.5, notes: 'x', tags: ['ciné'],
  watches: ['2026-11-13'], seriesStatus: null, lastSeason: null,
  createdAt: '2026-11-13T21:00:00.000Z', updatedAt: '2026-11-13T21:00:00.000Z',
};

test('an entry exported by version 1 is kept as is', () => {
  assert.deepEqual(sanitizeItem(v1Item), v1Item);
});

test('unusable entries are refused, bad fields are cleaned', () => {
  for (const bad of [null, 'x', {}, { ...v1Item, id: 'movie:0' }, { ...v1Item, id: '../etc' }, { ...v1Item, title: '' }]) assert.equal(sanitizeItem(bad), null);
  const item = sanitizeItem({ ...v1Item, rating: 9, posterPath: 'https://evil.test/x.jpg', watches: ['nope', '2026-01-02', '2026-01-01'], extra: 1 });
  assert.equal(item.rating, null);
  assert.equal(item.posterPath, null);
  assert.deepEqual(item.watches, ['2026-01-01', '2026-01-02']);
  assert.ok(!('extra' in item));
});

test('dates are normalized to UTC so that they compare as strings', () => {
  assert.equal(isoDate('2026-01-01T01:00:00+02:00'), '2025-12-31T23:00:00.000Z');
  assert.equal(isoDate('garbage'), null);
});

test('an edit is always newer than the version it replaces, even with a late clock', () => {
  const future = new Date(Date.now() + 3600e3).toISOString();
  assert.ok(nextUpdate(future) > future);
  assert.ok(Math.abs(Date.parse(nextUpdate(undefined)) - Date.now()) < 1000);
});

test('lists: duplicates and extra titles are dropped, a name is required', () => {
  const items = Array.from({ length: MAX_LIST_TITLES + 10 }, (_, i) => ({ id: `movie:${i + 1}`, title: `T${i}` }));
  const list = sanitizeList({ id: 'abcdefgh', name: '  Soirée  ', visibility: 'everyone', items: [items[0], ...items] });
  assert.equal(list.name, 'Soirée');
  assert.equal(list.visibility, 'private');
  assert.equal(list.items.length, MAX_LIST_TITLES);
  assert.equal(sanitizeList({ id: 'abcdefgh', name: ' ' }), null);
});

test('list link: round trip, order and types kept', () => {
  const list = { name: 'Soirée 🎬', items: [{ id: 'movie:603' }, { id: 'tv:1399' }, { id: 'movie:1234567' }, { id: 'tv:9999999999' }] };
  const code = encodeList(list);
  assert.match(code, /^[\w-]+$/);
  assert.deepEqual(decodeList(code), { name: list.name, ids: list.items.map((i) => i.id) });
});

test('list link: 50 titles stay around 300 characters', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ id: `${i % 4 ? 'movie' : 'tv'}:${1e6 - i * 7919}` }));
  const length = `https://example.github.io/cinedex/#/shared/${encodeList({ name: 'Une liste au nom plutôt long', items })}`.length;
  assert.ok(length < 320, `${length} characters`);
});

test('list link: damaged text gives null, never an exception', () => {
  const code = encodeList({ name: 'Liste', items: [{ id: 'movie:603' }, { id: 'tv:1399' }] });
  for (const bad of ['', '!!!', 'AAAA', code.slice(0, 4), code.slice(0, -1), `B${code.slice(1)}`, 'é']) {
    const result = decodeList(bad);
    assert.ok(result === null || result.ids.length, bad);
  }
  assert.equal(decodeList(encodeList({ name: 'x', items: [] })), null);
  const many = Array.from({ length: 300 }, (_, i) => ({ id: `movie:${i + 1}` }));
  assert.equal(decodeList(encodeList({ name: 'x', items: many })).ids.length, MAX_LINK_TITLES);
});
