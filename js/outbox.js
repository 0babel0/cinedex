// Journal of local changes waiting to be sent to the server ("outbox" store). An entry only says
// which record changed; its content is read when sending. Without a server nothing is recorded:
// connecting sends everything anyway.

import { getSetting } from './settings.js';

const listeners = new Set();

/** Called shortly after local changes were recorded (see sync.js). */
export function onLocalChange(fn) {
  listeners.add(fn);
}

export const outboxKey = (kind, id) => `${kind}:${id}`;

/**
 * Database operations recording a change, to run in the same transaction as the change itself.
 * kind: 'item' | 'list'. deletedAt: ISO date when the record is deleted.
 */
export function changeOps(kind, ids, { deletedAt = null } = {}) {
  if (!getSetting('server')) return [];
  setTimeout(() => listeners.forEach((fn) => fn()));
  // rev tells an entry already sent from a change made while it was being sent.
  return ids.map((id) => ({
    store: 'outbox', key: outboxKey(kind, id), value: { kind, id, deletedAt, rev: crypto.randomUUID() },
  }));
}
