// Client of the optional Cinedex server (see server/). Nothing here runs without a server address.

import { getSetting } from './settings.js';
import { t } from './i18n.js';

export class ServerError extends Error {
  constructor(kind, code, status) {
    super(code || kind);
    this.kind = kind; // 'offline' | 'timeout' | 'server' (it answered an error: see code)
    this.code = code; // see ApiError in server/
    this.status = status;
  }
}

/** What the user typed → "https://host[:port][/path]", or null. */
export function serverUrl(text) {
  const raw = (text || '').trim();
  if (!raw || /\s/.test(raw)) return null;
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
    // A page served over https can't reach plain http, and a password must not travel in clear.
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export const isConnected = () => Boolean(getSetting('server')?.token);

/** Calls the server; resolves to the decoded answer (null when empty), rejects with a ServerError. */
export async function call(method, path, body, { url, token = '', timeout = 20000 } = getSetting('server') || {}) {
  if (!url) throw new ServerError('server', 'not_connected');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${url}/api/${path}`, {
      method,
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: controller.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { throw new ServerError('server', 'not_cinedex', res.status); }
    if (!res.ok) throw new ServerError('server', data?.error, res.status);
    return data;
  } catch (err) {
    if (err instanceof ServerError) throw err;
    throw new ServerError(controller.signal.aborted ? 'timeout' : 'offline');
  } finally {
    clearTimeout(timer);
  }
}

const CODES = [
  'bad_credentials', 'bad_invite', 'registration_closed', 'bad_username', 'bad_password', 'username_taken',
  'too_many_requests', 'not_connected', 'not_cinedex', 'list_not_found', 'member_not_found', 'own_list',
];

/** User-facing message of a ServerError. */
export function serverErrorText(err) {
  if (CODES.includes(err?.code)) return t(`server.err.${err.code}`);
  if (err?.kind === 'offline' || err?.kind === 'timeout') return t('server.err.unreachable');
  if (err?.kind !== 'server') console.error(err);
  return t('server.err.other');
}
