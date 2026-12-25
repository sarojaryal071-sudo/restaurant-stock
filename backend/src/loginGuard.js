'use strict';
// Brute-force protection for the restaurant PIN login (4-6 digit PINs are only safe if guesses are limited).
// Counts FAILED attempts only, in memory (per process, reset by a restart), in three windows:
//   user+IP  : 5 / 15 min   - a person mistyping on the shared restaurant Wi-Fi only locks THEIR name from that IP
//   user     : 30 / 30 min  - stops one account being guessed from many addresses
//   IP       : 60 / 15 min  - stops one address trying many usernames
// A locked key is refused before the PIN is even checked, so a lockout reveals nothing about the PIN.
const WIN = 15 * 60 * 1000;
const RULES = [
  { name: 'user+ip', max: 5, ms: WIN, key: (u, ip) => 'ui:' + u + '|' + ip },
  { name: 'user', max: 30, ms: 2 * WIN, key: (u) => 'u:' + u },
  { name: 'ip', max: 60, ms: WIN, key: (u, ip) => 'i:' + ip }
];
const fails = new Map();   // key -> [timestamps]
const live = (k, ms, now) => { const a = (fails.get(k) || []).filter((t) => now - t < ms); if (a.length) fails.set(k, a); else fails.delete(k); return a; };

// The LAST x-forwarded-for entry is the one our own proxy appended; the first is client-controlled.
const ipOf = (req) => String((req.headers && req.headers['x-forwarded-for']) || req.ip || '').split(',').pop().trim() || 'unknown';
const norm = (u) => String(u || '').trim().toLowerCase().slice(0, 100);

// -> 0 when allowed, else the seconds to wait.
function blockedFor(username, ip, now = Date.now()) {
  let wait = 0;
  for (const r of RULES) {
    const a = live(r.key(norm(username), ip), r.ms, now);
    if (a.length >= r.max) wait = Math.max(wait, Math.ceil((a[0] + r.ms - now) / 1000));
  }
  return wait;
}
function recordFailure(username, ip, now = Date.now()) {
  for (const r of RULES) { const k = r.key(norm(username), ip); const a = live(k, r.ms, now); a.push(now); fails.set(k, a); }
  if (fails.size > 20000) for (const [k, v] of fails) if (!v.length || now - v[v.length - 1] > 2 * WIN) fails.delete(k);
}
function recordSuccess(username, ip) { fails.delete(RULES[0].key(norm(username), ip)); }
// Clear every lockout counter that involves this username (any address). The address-only counter is left alone.
function clearUser(username) {
  const u = norm(username);
  for (const k of [...fails.keys()]) if (k === 'u:' + u || k.startsWith('ui:' + u + '|')) fails.delete(k);
}
// Wrong tries recorded for this name from this address (the strictest window). Counts unknown names exactly like real ones.
function failuresFor(username, ip, now = Date.now()) { return live(RULES[0].key(norm(username), ip), RULES[0].ms, now).length; }
function reset() { fails.clear(); }

module.exports = { failuresFor, blockedFor, recordFailure, recordSuccess, clearUser, ipOf, reset, RULES };
