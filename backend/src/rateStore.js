'use strict';
// The ONLY place request-rate counters live. In memory today (per process, reset by a restart, not shared between instances).
// To share limits across several servers, replace this module with one exposing the same two functions backed by Redis/Postgres:
//   hit(key, limit, windowMs, now?) -> { allowed, count, limit, retryAfterSec }     (fixed window, counts the hit)
//   reset()                                                                          (tests)
const buckets = new Map();   // key -> { start, count, ms }
const MAX_KEYS = 50000;

function sweep(now) {
  for (const [k, b] of buckets) if (now - b.start >= b.ms) buckets.delete(k);
  if (buckets.size > MAX_KEYS) {                      // still too many live keys: drop the oldest quarter rather than grow without bound
    const old = [...buckets.entries()].sort((a, b) => a[1].start - b[1].start).slice(0, Math.ceil(MAX_KEYS / 4));
    for (const [k] of old) buckets.delete(k);
  }
}

function hit(key, limit, windowMs, now = Date.now()) {
  let b = buckets.get(key);
  if (!b || now - b.start >= windowMs) { b = { start: now, count: 0, ms: windowMs }; buckets.set(key, b); if (buckets.size > MAX_KEYS) sweep(now); }
  b.count++;
  const retryAfterSec = Math.max(1, Math.ceil((b.start + windowMs - now) / 1000));
  return { allowed: b.count <= limit, count: b.count, limit, retryAfterSec };
}
function reset() { buckets.clear(); }
function size() { return buckets.size; }

const timer = setInterval(() => sweep(Date.now()), 60 * 1000); timer.unref();

module.exports = { hit, reset, size };
