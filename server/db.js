// SQLite storage: one file, with the schema version in user_version.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS = [`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL,
    username_key TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'lists',
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    token_hash BLOB NOT NULL UNIQUE,
    device TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions (user_id);
  -- Diary entries and lists. seq orders changes for the devices, whatever their clocks say.
  CREATE TABLE entries (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    data TEXT,
    updated_at TEXT NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, id)
  );
  CREATE UNIQUE INDEX entries_seq ON entries (user_id, seq);
  -- epoch changes in every backup copy: devices notice when one is restored (see sync.js).
  CREATE TABLE counter (seq INTEGER NOT NULL, epoch TEXT NOT NULL);
  INSERT INTO counter VALUES (0, lower(hex(randomblob(8))));
  -- Public link of a list: at most one.
  CREATE TABLE links (
    token TEXT PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    list_id TEXT NOT NULL,
    UNIQUE (owner_id, list_id)
  );
  -- Lists of others kept by a user: sent by the owner ('share') or followed from a link ('link').
  CREATE TABLE received (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    owner_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    list_id TEXT NOT NULL,
    via TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, owner_id, list_id)
  );
`];

export function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'cinedex.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > MIGRATIONS.length) throw new Error('This database was created by a newer version of the server.');
  MIGRATIONS.slice(version).forEach((sql, i) => transaction(db, () => db.exec(`${sql}; PRAGMA user_version = ${version + i + 1};`)));
  return db;
}

/** Runs fn in a transaction; fn must be synchronous. */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const KEEP = 7;

/** Consistent copy of the database in <dataDir>/backups, one per day; the oldest ones are removed. */
export function backup(db, dataDir, day = new Date().toISOString().slice(0, 10)) {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `cinedex-${day}.db`);
  if (!fs.existsSync(file)) {
    const partial = `${file}.tmp`;
    fs.rmSync(partial, { force: true });
    db.prepare('VACUUM INTO ?').run(partial);
    const copy = new DatabaseSync(partial);
    copy.exec('UPDATE counter SET epoch = lower(hex(randomblob(8)))');
    copy.close();
    fs.renameSync(partial, file);
  }
  const old = fs.readdirSync(dir).filter((f) => /^cinedex-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -KEEP);
  old.forEach((f) => fs.rmSync(path.join(dir, f)));
  return file;
}
