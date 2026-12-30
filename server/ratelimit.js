// In-memory limiter: at most `max` hits per key over a sliding window.

import { ApiError } from './errors.js';

export function rateLimiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => {
    const limit = Date.now() - windowMs;
    for (const [key, times] of hits) if (times.at(-1) < limit) hits.delete(key);
  }, windowMs).unref();
  const recent = (key) => (hits.get(key) || []).filter((t) => t > Date.now() - windowMs);
  return {
    /** Throws when the key has used up its hits. */
    check(key) { if (recent(key).length >= max) throw new ApiError(429, 'too_many_requests'); },
    hit(key) { hits.set(key, [...recent(key), Date.now()]); },
  };
}
