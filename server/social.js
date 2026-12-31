// What members see of each other: profiles, lists shared between members, public links.
// Every rule about who sees what lives here.

import { randomBytes } from 'node:crypto';
import { isListId } from '../js/schema.js';
import { diaryTotals } from '../js/totals.js';
import { transaction } from './db.js';
import { ApiError } from './errors.js';

const LEVEL = { hidden: 0, lists: 1, diary: 2, full: 3 };

export function createSocial(db) {
  const q = {
    users: db.prepare("SELECT id, username, visibility FROM users WHERE visibility != 'hidden' AND id != ? ORDER BY username_key"),
    // Anyone but me, hidden members included: they can still receive a list from someone who knows their name.
    user: db.prepare('SELECT id, username, visibility FROM users WHERE id = ?'),
    entries: db.prepare('SELECT data FROM entries WHERE user_id = ? AND kind = ? AND data IS NOT NULL'),
    list: db.prepare("SELECT data FROM entries WHERE user_id = ? AND kind = 'list' AND id = ? AND data IS NOT NULL"),
    link: db.prepare('SELECT token FROM links WHERE owner_id = ? AND list_id = ?'),
    addLink: db.prepare('INSERT INTO links (token, owner_id, list_id) VALUES (?, ?, ?)'),
    dropLink: db.prepare('DELETE FROM links WHERE owner_id = ? AND list_id = ?'),
    dropFollowers: db.prepare("DELETE FROM received WHERE owner_id = ? AND list_id = ? AND via = 'link'"),
    byToken: db.prepare(`SELECT l.owner_id, l.list_id, u.username, e.data FROM links l JOIN users u ON u.id = l.owner_id
      JOIN entries e ON e.user_id = l.owner_id AND e.kind = 'list' AND e.id = l.list_id WHERE l.token = ? AND e.data IS NOT NULL`),
    receive: db.prepare('INSERT INTO received (user_id, owner_id, list_id, via, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'),
    forget: db.prepare('DELETE FROM received WHERE user_id = ? AND owner_id = ? AND list_id = ?'),
    received: db.prepare(`SELECT r.owner_id, r.list_id, r.via, r.created_at, u.username, e.data FROM received r JOIN users u ON u.id = r.owner_id
      JOIN entries e ON e.user_id = r.owner_id AND e.kind = 'list' AND e.id = r.list_id
      WHERE r.user_id = ? AND e.data IS NOT NULL ORDER BY r.created_at DESC`),
    recipients: db.prepare("SELECT user_id FROM received WHERE owner_id = ? AND list_id = ? AND via = 'share'"),
  };
  const now = () => new Date().toISOString();
  const lists = (userId) => q.entries.all(userId, 'list').map((r) => JSON.parse(r.data)).filter((l) => l.visibility === 'members');
  const diary = (userId) => q.entries.all(userId, 'item').map((r) => JSON.parse(r.data));
  /** A list as others see it. */
  const publicList = ({ id, name, description, items, updatedAt }) => ({ id, name, description, items, updatedAt });

  function ownList(user, id) {
    const row = isListId(id) && q.list.get(user.id, id);
    if (!row) throw new ApiError(404, 'list_not_found'); // unknown, deleted or not synchronised yet
    return JSON.parse(row.data);
  }

  return {
    members(user) {
      return q.users.all(user.id).map((u) => ({
        id: u.id,
        username: u.username,
        lists: lists(u.id).length,
        seen: LEVEL[u.visibility] >= LEVEL.diary ? diary(u.id).filter((i) => i.status === 'watched').length : null,
      }));
    },

    member(user, id) {
      const member = q.user.get(id);
      if (!member || member.visibility === 'hidden') throw new ApiError(404, 'member_not_found');
      const level = LEVEL[member.visibility];
      const watched = level < LEVEL.diary ? null : diary(member.id).filter((i) => i.status === 'watched');
      const totals = watched && diaryTotals(watched);
      return {
        id: member.id,
        username: member.username,
        lists: lists(member.id).map(publicList),
        minutes: totals && totals.movieMinutes + totals.showMinutes,
        diary: watched && watched.map((i) => ({
          id: i.id, title: i.title, year: i.year, posterPath: i.posterPath, rating: i.rating,
          ...(level >= LEVEL.full ? { notes: i.notes, tags: i.tags, watches: i.watches } : {}),
        })),
      };
    },

    createLink(user, listId) {
      ownList(user, listId);
      const existing = q.link.get(user.id, listId);
      if (existing) return existing.token;
      const token = randomBytes(9).toString('base64url'); // 72 bits
      q.addLink.run(token, user.id, listId);
      return token;
    },

    /** The link stops working, for those who followed it too. */
    revokeLink(user, listId) {
      q.dropLink.run(user.id, listId);
      q.dropFollowers.run(user.id, listId);
    },

    /** List behind a public link, or undefined. */
    linkedList(token) {
      const row = /^[\w-]{12}$/.test(token) ? q.byToken.get(token) : undefined;
      return row && { ...publicList(JSON.parse(row.data)), owner: row.username };
    },

    recipients: (user, listId) => q.recipients.all(user.id, listId).map((r) => r.user_id),

    /** Sends a list to exactly these members: those left out lose it. */
    share(user, listId, userIds) {
      ownList(user, listId);
      if (!Array.isArray(userIds) || userIds.length > 200) throw new ApiError(400, 'bad_request');
      const before = new Set(q.recipients.all(user.id, listId).map((r) => r.user_id));
      const added = userIds.filter((id) => !before.has(id));
      for (const id of added) {
        const target = Number.isInteger(id) && id !== user.id && q.user.get(id);
        if (!target || target.visibility === 'hidden') throw new ApiError(404, 'member_not_found');
      }
      transaction(db, () => {
        for (const id of added) {
          // Sent after having been followed: stays even if the link is revoked.
          q.forget.run(id, user.id, listId);
          q.receive.run(id, user.id, listId, 'share', now());
        }
        for (const id of before) if (!userIds.includes(id)) q.forget.run(id, user.id, listId);
      });
    },

    follow(user, token) {
      const row = typeof token === 'string' && /^[\w-]{12}$/.test(token) ? q.byToken.get(token) : undefined;
      if (!row) throw new ApiError(404, 'list_not_found');
      if (row.owner_id === user.id) throw new ApiError(400, 'own_list');
      q.receive.run(user.id, row.owner_id, row.list_id, 'link', now());
    },

    received(user) {
      return q.received.all(user.id).map((r) => ({
        ref: `${r.owner_id}:${r.list_id}`, owner: r.username, via: r.via, receivedAt: r.created_at, ...publicList(JSON.parse(r.data)),
      }));
    },

    forgetReceived(user, ref) {
      const [ownerId, listId] = ref.split(':');
      q.forget.run(user.id, Number(ownerId) || 0, listId || '');
    },
  };
}
