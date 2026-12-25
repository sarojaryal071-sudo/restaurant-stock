'use strict';
// Tiny in-memory sliding-window limiter (per process). key -> timestamps.
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { hits.set(key, arr); return true; }
  arr.push(now); hits.set(key, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
  return false;
}
// Give back the hit just counted by limited(): a correct password (or the "enter your code" prompt) is not a guess, so a person who
// signs in and out many times is never locked out by their own successful sign-ins. Wrong attempts keep counting.
function refund(key) { const a = hits.get(key); if (a && a.length) a.pop(); }
module.exports = { limited, refund };
