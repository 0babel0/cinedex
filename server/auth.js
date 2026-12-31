// Accounts and device sessions. Passwords are salted and hashed with scrypt; session tokens are
// random and only their hash is stored, so a stolen database lets nobody in.

import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { ApiError } from './errors.js';

const scrypt = promisify(scryptCallback);
const COST = { N: 32768, r: 8, p: 3 }; // 32 MB per hash, one of the settings recommended by OWASP
const SESSION_DAYS = 365; // without being used

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, { ...COST, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function checkPassword(password, stored) {
  const [, N, r, p, salt, key] = stored.split('$');
  const expected = Buffer.from(key, 'base64');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(actual, expected);
}

const tokenHash = (token) => createHash('sha256').update(token).digest();
const nameKey = (username) => username.normalize('NFKC').toLowerCase();
const same = (a, b) => timingSafeEqual(tokenHash(a), tokenHash(b));
const now = () => new Date().toISOString();

function validUsername(value) {
  const name = typeof value === 'string' ? value.trim().normalize('NFKC') : '';
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_.-]{1,23}$/u.test(name)) throw new ApiError(400, 'bad_username');
  return name;
}

function validPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) throw new ApiError(400, 'bad_password');
  return value;
}

export function createAuth(db, { inviteCode }) {
  const q = {
    byName: db.prepare('SELECT * FROM users WHERE username_key = ?'),
    byId: db.prepare('SELECT * FROM users WHERE id = ?'),
    addUser: db.prepare('INSERT INTO users (username, username_key, password, created_at) VALUES (?, ?, ?, ?)'),
    setPassword: db.prepare('UPDATE users SET password = ? WHERE id = ?'),
    setName: db.prepare('UPDATE users SET username = ?, username_key = ? WHERE id = ?'),
    setVisibility: db.prepare('UPDATE users SET visibility = ? WHERE id = ?'),
    deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
    addSession: db.prepare('INSERT INTO sessions (user_id, token_hash, device, created_at, last_seen) VALUES (?, ?, ?, ?, ?)'),
    session: db.prepare('SELECT s.id AS session_id, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'),
    touch: db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?'),
    sessions: db.prepare('SELECT id, device, created_at, last_seen FROM sessions WHERE user_id = ? ORDER BY last_seen DESC'),
    endSession: db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?'),
    endOthers: db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?'),
  };
  // Checked when the account doesn't exist, so that the answer takes as long as for a wrong password.
  const decoy = hashPassword(randomBytes(16).toString('hex'));

  const profile = (user) => ({ id: user.id, username: user.username, visibility: user.visibility });

  function openSession(user, device) {
    const token = randomBytes(32).toString('base64url');
    const name = typeof device === 'string' && device.trim() ? device.trim().slice(0, 60) : '?';
    q.addSession.run(user.id, tokenHash(token), name, now(), now());
    return { token, user: profile(user) };
  }

  return {
    profile,

    async register({ username, password, invite, device }) {
      if (!inviteCode) throw new ApiError(403, 'registration_closed');
      if (typeof invite !== 'string' || !same(invite.trim(), inviteCode)) throw new ApiError(403, 'bad_invite');
      const name = validUsername(username);
      const hash = await hashPassword(validPassword(password));
      if (q.byName.get(nameKey(name))) throw new ApiError(409, 'username_taken');
      const { lastInsertRowid } = q.addUser.run(name, nameKey(name), hash, now());
      return openSession(q.byId.get(lastInsertRowid), device);
    },

    async login({ username, password, device }) {
      const user = typeof username === 'string' ? q.byName.get(nameKey(username.trim())) : undefined;
      const ok = await checkPassword(typeof password === 'string' ? password.slice(0, 200) : '', user?.password ?? await decoy);
      if (!user || !ok) throw new ApiError(401, 'bad_credentials');
      return openSession(user, device);
    },

    /** User of a session token, with its session_id; undefined when the token isn't valid (any more). */
    authenticate(token) {
      const user = token && q.session.get(tokenHash(token));
      if (!user) return undefined;
      const idle = Date.now() - Date.parse(user.last_seen);
      if (idle > SESSION_DAYS * 864e5) { q.endSession.run(user.session_id, user.id); return undefined; }
      if (idle > 3600e3) q.touch.run(now(), user.session_id);
      return user;
    },

    async confirm(user, password) {
      if (typeof password !== 'string' || !await checkPassword(password.slice(0, 200), user.password)) throw new ApiError(403, 'bad_credentials');
    },

    /** Changes the password and disconnects the other devices (all of them without a current session). */
    async setPassword(user, password) {
      q.setPassword.run(await hashPassword(validPassword(password)), user.id);
      q.endOthers.run(user.id, user.session_id ?? -1);
    },

    rename(user, username) {
      const name = validUsername(username);
      const owner = q.byName.get(nameKey(name));
      if (owner && owner.id !== user.id) throw new ApiError(409, 'username_taken');
      q.setName.run(name, nameKey(name), user.id);
    },

    setVisibility: (user, visibility) => q.setVisibility.run(visibility, user.id),
    devices: (user) => q.sessions.all(user.id).map((s) => ({ id: s.id, device: s.device, createdAt: s.created_at, lastSeen: s.last_seen, current: s.id === user.session_id })),
    endSession: (user, id) => q.endSession.run(id, user.id).changes > 0,
    deleteUser: (user) => q.deleteUser.run(user.id),
    findUser: (username) => q.byName.get(nameKey(username)),
  };
}
