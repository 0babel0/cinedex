// HTTP interface: JSON API under /api, public pages of shared lists under /l.

import http from 'node:http';
import { PROFILE_VISIBILITIES } from '../js/schema.js';
import { openDatabase } from './db.js';
import { createAuth } from './auth.js';
import { createSync } from './sync.js';
import { createSocial } from './social.js';
import { ApiError } from './errors.js';
import { rateLimiter } from './ratelimit.js';
import { listPage, gonePage, PAGE_CSP } from './page.js';

const MAX_BODY = 16 * 1024 * 1024;
const MAX_ANONYMOUS_BODY = 16 * 1024;
const MINUTE = 60e3;

export function createApp(config) {
  const db = openDatabase(config.dataDir);
  const auth = createAuth(db, config);
  const { sync } = createSync(db);
  const social = createSocial(db);

  // Only failures count for these two: per address, and per account whatever the address.
  const failuresByIp = rateLimiter(20, 15 * MINUTE);
  const failuresByName = rateLimiter(10, 15 * MINUTE);
  const attemptsByIp = rateLimiter(30, MINUTE); // hashing a password is expensive
  const publicByIp = rateLimiter(120, MINUTE);
  const requestsByUser = rateLimiter(600, MINUTE);

  /** Runs a password check, counting the failures. */
  async function guarded(ip, name, check) {
    const account = `name:${String(name).trim().toLowerCase().slice(0, 40)}`;
    failuresByIp.check(ip);
    failuresByName.check(account);
    attemptsByIp.check(ip);
    attemptsByIp.hit(ip);
    try {
      return await check();
    } catch (err) {
      if (['bad_credentials', 'bad_invite'].includes(err.code)) { failuresByIp.hit(ip); failuresByName.hit(account); }
      throw err;
    }
  }

  const listUrl = (token) => `${config.publicUrl}/l/${token}`;

  // [method, path pattern, handler({ user, body, params, ip })]; `open` routes need no session.
  const routes = [
    ['GET', '/api/health', () => ({ app: 'cinedex', api: 1, registration: Boolean(config.inviteCode) }), 'open'],
    ['POST', '/api/register', ({ body, ip }) => guarded(ip, `invite:${ip}`, () => auth.register(body)), 'open'],
    ['POST', '/api/login', ({ body, ip }) => guarded(ip, body.username, () => auth.login(body)), 'open'],
    ['GET', '/api/shared/:token', ({ params, ip }) => {
      publicByIp.check(ip);
      publicByIp.hit(ip);
      const list = social.linkedList(params.token);
      if (!list) throw new ApiError(404, 'list_not_found');
      return list;
    }, 'open'],

    ['POST', '/api/logout', ({ user }) => { auth.endSession(user, user.session_id); }],
    ['GET', '/api/me', ({ user }) => auth.profile(user)],
    ['PATCH', '/api/me', async ({ user, body, ip }) => {
      if (body.visibility !== undefined) {
        if (!PROFILE_VISIBILITIES.includes(body.visibility)) throw new ApiError(400, 'bad_request');
        auth.setVisibility(user, body.visibility);
      }
      if (body.newPassword !== undefined || body.username !== undefined) {
        await guarded(ip, user.username, () => auth.confirm(user, body.password));
        if (body.username !== undefined) auth.rename(user, body.username);
        if (body.newPassword !== undefined) await auth.setPassword(user, body.newPassword);
      }
    }],
    ['DELETE', '/api/me', async ({ user, body, ip }) => {
      await guarded(ip, user.username, () => auth.confirm(user, body.password));
      auth.deleteUser(user);
    }],
    ['GET', '/api/devices', ({ user }) => auth.devices(user)],
    ['DELETE', '/api/devices/:id', ({ user, params }) => {
      if (!auth.endSession(user, Number(params.id) || 0)) throw new ApiError(404, 'device_not_found');
    }],
    ['GET', '/api/config', () => ({ tmdbKey: config.tmdbToken })],
    ['POST', '/api/sync', ({ user, body }) => sync(user, body)],

    ['GET', '/api/members', ({ user }) => social.members(user)],
    ['GET', '/api/members/:id', ({ user, params }) => social.member(user, Number(params.id) || 0)],
    ['POST', '/api/lists/:id/link', ({ user, params }) => {
      const token = social.createLink(user, params.id);
      return { token, url: listUrl(token) };
    }],
    ['DELETE', '/api/lists/:id/link', ({ user, params }) => social.revokeLink(user, params.id)],
    ['GET', '/api/lists/:id/shares', ({ user, params }) => social.recipients(user, params.id)],
    ['PUT', '/api/lists/:id/shares', ({ user, params, body }) => social.share(user, params.id, body.users)],
    ['GET', '/api/received', ({ user }) => social.received(user)],
    ['POST', '/api/received', ({ user, body }) => social.follow(user, body.token)],
    ['DELETE', '/api/received/:ref', ({ user, params }) => social.forgetReceived(user, params.ref)],
  ].map(([method, pattern, handler, access]) => ({
    method, handler, open: access === 'open',
    regex: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`),
  }));

  const clientIp = (req) => (config.trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;

  async function readBody(req, limit) {
    if (Number(req.headers['content-length']) > limit) throw new ApiError(413, 'too_large');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new ApiError(413, 'too_large');
      chunks.push(chunk);
    }
    if (!size) return {};
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch { /* answered below */ }
    throw new ApiError(400, 'bad_request');
  }

  async function api(req, res, pathname) {
    // Sessions travel in the Authorization header, never in a cookie: reading the public routes
    // from any site is harmless, and the others stay limited to the known addresses of the app.
    const { origin } = req.headers;
    const isPublic = pathname === '/api/health' || pathname.startsWith('/api/shared/');
    res.setHeader('Vary', 'Origin');
    if (origin && (isPublic || config.allowedOrigins.includes(origin))) res.setHeader('Access-Control-Allow-Origin', isPublic ? '*' : origin);
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '86400');
      res.writeHead(204).end();
      return;
    }

    const matches = routes.filter((r) => r.regex.test(pathname));
    const route = matches.find((r) => r.method === req.method);
    if (!route) throw new ApiError(matches.length ? 405 : 404, 'not_found');
    let user;
    if (!route.open) {
      user = auth.authenticate(/^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]);
      if (!user) throw new ApiError(401, 'not_connected');
      requestsByUser.check(user.id);
      requestsByUser.hit(user.id);
    }
    const params = { ...route.regex.exec(pathname).groups };
    for (const k in params) params[k] = decodeURIComponent(params[k]);
    const body = req.method === 'GET' ? {} : await readBody(req, user ? MAX_BODY : MAX_ANONYMOUS_BODY);
    const result = await route.handler({ user, body, params, ip: clientIp(req) });
    send(res, result === undefined ? 204 : 200, result);
  }

  function send(res, status, body) {
    res.setHeader('Cache-Control', 'no-store');
    if (body === undefined) { res.writeHead(status).end(); return; }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
  }

  function publicPage(req, res, token) {
    const ip = clientIp(req);
    publicByIp.check(ip);
    publicByIp.hit(ip);
    const list = social.linkedList(token);
    const lang = req.headers['accept-language'];
    res.setHeader('Content-Security-Policy', PAGE_CSP);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Accept-Language');
    res.writeHead(list ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(list ? listPage(list, `${config.appUrl}#/shared/${token}?s=${encodeURIComponent(config.publicUrl)}`, lang) : gonePage(lang));
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      const page = /^\/l\/([\w-]+)$/.exec(pathname);
      if (page && ['GET', 'HEAD'].includes(req.method)) publicPage(req, res, page[1]);
      else if (pathname.startsWith('/api/')) await api(req, res, pathname);
      else throw new ApiError(404, 'not_found');
    } catch (err) {
      const known = err instanceof ApiError ? err : err instanceof URIError || err.code === 'ERR_INVALID_URL' ? new ApiError(400, 'bad_request') : null;
      if (!known) console.error(err);
      if (res.headersSent) { res.destroy(); return; }
      if (known?.status === 413) res.setHeader('Connection', 'close');
      send(res, known?.status ?? 500, { error: known?.code ?? 'server_error' });
    }
  });
  server.requestTimeout = 60e3;
  return { server, db, auth };
}
