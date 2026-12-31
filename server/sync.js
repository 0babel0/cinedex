// Synchronisation of the diary and the lists. A device sends its changes with the last seq it has
// seen and gets everything that changed since. When two versions meet, the latest updatedAt wins.

import { MAX_LISTS, isoDate, isListId, orderedItem, orderedList, parseTitleId, sanitizeItem, sanitizeList } from '../js/schema.js';
import { transaction } from './db.js';
import { ApiError } from './errors.js';

const MAX_CHANGES = 500;     // per request
const PAGE = 500;            // changes sent back per answer
const MAX_ITEMS = 20000;     // per account
const MAX_SIZE = 200 * 1024; // characters of JSON per entry

const KINDS = {
  item: { valid: (id) => Boolean(parseTitleId(id)), clean: (raw) => { const v = sanitizeItem(raw); return v && orderedItem(v); }, max: MAX_ITEMS },
  list: { valid: isListId, clean: (raw) => { const v = sanitizeList(raw); return v && orderedList(v); }, max: MAX_LISTS },
};

const known = (item) => (item.seasonRuntimes || []).filter(Boolean).length;

/** The same version of a show, with season lengths found since: they are not an edit, so the date is the same. */
function addsRuntimes(current, data) {
  return known(data) > known(current) && JSON.stringify({ ...current, seasonRuntimes: data.seasonRuntimes }) === JSON.stringify(data);
}

export function createSync(db) {
  const q = {
    get: db.prepare('SELECT * FROM entries WHERE user_id = ? AND kind = ? AND id = ?'),
    put: db.prepare(`INSERT INTO entries (user_id, kind, id, data, updated_at, seq) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, seq = excluded.seq`),
    count: db.prepare('SELECT count(*) AS n FROM entries WHERE user_id = ? AND kind = ? AND data IS NOT NULL'),
    since: db.prepare('SELECT * FROM entries WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?'),
    current: db.prepare('SELECT seq, epoch FROM counter'),
    next: db.prepare('UPDATE counter SET seq = seq + 1 RETURNING seq'),
    unlink: db.prepare('DELETE FROM links WHERE owner_id = ? AND list_id = ?'),
    unshare: db.prepare('DELETE FROM received WHERE owner_id = ? AND list_id = ?'),
    links: db.prepare('SELECT list_id, token FROM links WHERE owner_id = ?'),
  };
  const toChange = (row) => ({ kind: row.kind, id: row.id, updatedAt: row.updated_at, data: row.data && JSON.parse(row.data) });

  /** Applies one change; resolves to 'ok', 'stale' (an existing version wins) or 'rejected' (unusable). */
  function apply(userId, change) {
    const kind = Object.hasOwn(KINDS, change?.kind ?? '') ? KINDS[change.kind] : null;
    if (!kind || !kind.valid(change.id)) return 'rejected';
    const deleted = change.data === null;
    const data = deleted ? null : kind.clean(change.data);
    let updatedAt = isoDate(deleted ? change.updatedAt : data?.updatedAt);
    if ((!deleted && data?.id !== change.id) || !updatedAt) return 'rejected';
    // A device whose clock is ahead must not win over every later edit.
    const now = new Date().toISOString();
    if (updatedAt > now) updatedAt = now;
    if (data) data.updatedAt = updatedAt;
    const json = data && JSON.stringify(data);
    if (json?.length > MAX_SIZE) return 'rejected';

    const current = q.get.get(userId, change.kind, change.id);
    if (current?.data && data && current.updated_at === updatedAt && addsRuntimes(JSON.parse(current.data), data)) {
      q.put.run(userId, change.kind, change.id, json, updatedAt, q.next.get().seq);
      return 'ok';
    }
    if (current && current.updated_at >= updatedAt) return current.data === json ? 'ok' : 'stale';
    if (data && !current?.data && q.count.get(userId, change.kind).n >= kind.max) return 'rejected';
    q.put.run(userId, change.kind, change.id, json, updatedAt, q.next.get().seq);
    if (deleted && change.kind === 'list') {
      q.unlink.run(userId, change.id);
      q.unshare.run(userId, change.id);
    }
    return 'ok';
  }

  return {
    /**
     * body: { cursor, epoch, changes: [{ kind, id, updatedAt, data | null }] }.
     * Answer: { cursor, more, reset, epoch, changes, rejected: ["kind:id"], links: { listId: token } }.
     */
    sync(user, body) {
      let cursor = Number.isSafeInteger(body?.cursor) && body.cursor >= 0 ? body.cursor : 0;
      // This device was following another copy of the database: a backup has been restored. Start
      // again from the beginning, and let the device know that it has to send everything too.
      const { epoch } = q.current.get();
      const reset = cursor > 0 && body.epoch !== epoch;
      if (reset) cursor = 0;
      const incoming = Array.isArray(body?.changes) ? body.changes : [];
      if (incoming.length > MAX_CHANGES) throw new ApiError(413, 'too_many_changes');
      return transaction(db, () => {
        const rejected = [];
        const stale = [];
        for (const change of incoming) {
          const outcome = apply(user.id, change);
          if (outcome === 'rejected') rejected.push(`${change?.kind}:${change?.id}`);
          if (outcome === 'stale') stale.push(change);
        }
        const rows = q.since.all(user.id, cursor, PAGE);
        // The version that won, even if this device received it before (it has just been edited there).
        const sent = new Set(rows.map((r) => `${r.kind}:${r.id}`));
        const winners = stale.filter((c) => !sent.has(`${c.kind}:${c.id}`)).map((c) => q.get.get(user.id, c.kind, c.id));
        return {
          cursor: rows.at(-1)?.seq ?? cursor,
          more: rows.length === PAGE,
          reset,
          epoch,
          changes: [...winners, ...rows].map(toChange),
          rejected,
          links: Object.fromEntries(q.links.all(user.id).map((l) => [l.list_id, l.token])),
        };
      });
    },
  };
}
