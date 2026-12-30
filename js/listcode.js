// A list packed into a link, for sharing without a server. Only the name and the TMDB ids travel:
// about 4 characters per title. Layout, before base64url:
//   version (1 byte) · length of the name (varint) · name (UTF-8) · one varint per title: tmdbId × 2 + (1 for a TV show)

import { MAX_LIST_NAME, parseTitleId } from './schema.js';

const VERSION = 1;
export const MAX_LINK_TITLES = 100;

function pushVarint(bytes, n) {
  // Not bitwise: tmdbId × 2 may exceed 32 bits.
  while (n >= 128) { bytes.push(n % 128 + 128); n = Math.floor(n / 128); }
  bytes.push(n);
}

/** { name, items: [{ id }] } → text safe in a URL. */
export function encodeList({ name, items }) {
  const label = new TextEncoder().encode(name);
  const bytes = [VERSION];
  pushVarint(bytes, label.length);
  bytes.push(...label);
  for (const { id } of items.slice(0, MAX_LINK_TITLES)) {
    const { type, tmdbId } = parseTitleId(id);
    pushVarint(bytes, tmdbId * 2 + (type === 'tv' ? 1 : 0));
  }
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Reverse of encodeList: { name, ids: ['movie:603', …] }, or null when the text is damaged. */
export function decodeList(code) {
  try {
    const bytes = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    let at = 0;
    const varint = () => {
      let n = 0;
      for (let scale = 1; ; scale *= 128) {
        if (at >= bytes.length || scale > 2 ** 42) throw new Error('truncated');
        const b = bytes[at++];
        n += (b % 128) * scale;
        if (b < 128) return n;
      }
    };
    if (bytes[at++] !== VERSION) return null;
    const length = varint();
    if (at + length > bytes.length) return null;
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(at, at += length)).trim().slice(0, MAX_LIST_NAME);
    const ids = new Set();
    while (at < bytes.length) {
      const n = varint();
      const id = `${n % 2 ? 'tv' : 'movie'}:${Math.floor(n / 2)}`;
      if (!parseTitleId(id)) return null;
      ids.add(id);
    }
    return name && ids.size && ids.size <= MAX_LINK_TITLES ? { name, ids: [...ids] } : null;
  } catch {
    return null;
  }
}
