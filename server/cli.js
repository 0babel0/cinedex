// Administration from the command line: node server/cli.js <command>

import { randomBytes } from 'node:crypto';
import { openDatabase, backup } from './db.js';
import { createAuth } from './auth.js';

const [command, name] = process.argv.slice(2);
const dataDir = process.env.DATA_DIR || './data';
const db = openDatabase(dataDir);
const auth = createAuth(db, {});

function user() {
  const found = name && auth.findUser(name);
  if (!found) { console.error(name ? `Unknown user: ${name}` : 'Which user?'); process.exit(1); }
  return found;
}

const commands = {
  users() {
    for (const u of db.prepare(`SELECT username, visibility, created_at,
      (SELECT max(last_seen) FROM sessions WHERE user_id = users.id) AS seen,
      (SELECT count(*) FROM entries WHERE user_id = users.id AND kind = 'item' AND data IS NOT NULL) AS titles FROM users ORDER BY username_key`).all()) {
      console.log(`${u.username}\t${u.titles} titles\t${u.visibility}\tcreated ${u.created_at.slice(0, 10)}\tlast seen ${u.seen?.slice(0, 10) ?? 'never'}`);
    }
  },
  async 'reset-password'() {
    const target = user();
    const password = randomBytes(9).toString('base64url');
    await auth.setPassword(target, password); // also disconnects every device
    console.log(`New password for ${target.username}: ${password}`);
  },
  'delete-user'() {
    const target = user();
    auth.deleteUser(target);
    console.log(`Deleted: ${target.username}`);
  },
  backup() { console.log(backup(db, dataDir, new Date().toISOString().slice(0, 10))); },
};

if (Object.hasOwn(commands, command ?? '')) await commands[command]();
else {
  console.log('Commands: users | reset-password <user> | delete-user <user> | backup');
  process.exitCode = 1;
}
db.close();
