'use strict';
/**
 * Security: request-rate limiting (src/middleware/rateLimit.js on top of src/rateStore.js).   node --test test/securityRateLimit.test.js
 * Raw fetch is used on purpose (the shared t.call helper resets the counters).
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
const store = require('../src/rateStore');
const rl = require('../src/middleware/rateLimit');

let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });
test.beforeEach(() => store.reset());

const get = (path, token, headers = {}) => fetch(t.base + path, { headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers } });
const fresh = async () => { const k = await t.auth.createSession(t.A.uid, t.A.rid); return k; };

test('RL-1 the store counts per key and window, reports Retry-After, and starts a fresh window', () => {
  for (let i = 1; i <= 3; i++) assert.strictEqual(store.hit('k', 3, 1000, 5000).allowed, true);
  const r = store.hit('k', 3, 1000, 5500);
  assert.strictEqual(r.allowed, false); assert.ok(r.retryAfterSec >= 1 && r.retryAfterSec <= 1);
  assert.strictEqual(store.hit('other', 3, 1000, 5500).allowed, true, 'keys are independent');
  assert.strictEqual(store.hit('k', 3, 1000, 6001).allowed, true, 'new window');
});

test('RL-2 expensive routes are classified; ordinary routes are not', () => {
  const c = (method, path, body) => rl.classOf({ method, path, body });
  assert.strictEqual(c('GET', '/reports/sales'), 'reports');
  assert.strictEqual(c('GET', '/pos/sales/records/export'), 'export');
  assert.strictEqual(c('POST', '', { action: 'exportInventory' }), 'export');
  assert.strictEqual(c('POST', '/pos/sales/import/preview'), 'import');
  assert.strictEqual(c('POST', '/pos/sales/import/apply'), 'import');
  assert.strictEqual(c('POST', '/support/tickets/abc/messages'), 'message');
  assert.strictEqual(c('POST', '/platform/support/tickets/abc/messages'), 'message');
  assert.strictEqual(c('POST', '/platform/finance/invoices/generate'), 'invoiceGenerate');
  assert.strictEqual(c('GET', '/platform/finance/summary'), 'finance');
  assert.strictEqual(c('GET', '/serving-units'), null);
  assert.strictEqual(c('POST', '', { action: 'getInventory' }), null);
});

test('RL-3 report routes: the strict limit answers 429 + Retry-After + JSON body, per user, and another user is unaffected', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await fresh(), b = await fresh();
  let last;
  for (let i = 0; i < rl.LIMITS.reports; i++) { last = await get('/api/reports/sales', a); assert.notStrictEqual(last.status, 429, 'limited too early at ' + i); }
  const over = await get('/api/reports/sales', a);
  assert.strictEqual(over.status, 429);
  assert.ok(Number(over.headers.get('retry-after')) >= 1);
  const body = await over.json();
  assert.strictEqual(body.ok, false); assert.strictEqual(body.code, 'RATE_LIMITED');
  assert.ok(!/at \w+ \(|node_modules/.test(JSON.stringify(body)));
  assert.notStrictEqual((await get('/api/reports/sales', b)).status, 429, 'second session shares nothing');
  assert.notStrictEqual((await get('/api/serving-units', a)).status, 429, 'ordinary routes of the limited user still work');
});

test('RL-4 imports and exports have their own small budgets', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await fresh();
  for (let i = 0; i < rl.LIMITS.export; i++) assert.notStrictEqual((await get('/api/pos/sales/records/export', a)).status, 429);
  assert.strictEqual((await get('/api/pos/sales/records/export', a)).status, 429);
  const post = () => fetch(t.base + '/api/pos/sales/import/preview', { method: 'POST', headers: { Authorization: 'Bearer ' + a } });
  for (let i = 0; i < rl.LIMITS.import; i++) assert.notStrictEqual((await post()).status, 429);
  const over = await post();
  assert.strictEqual(over.status, 429); assert.ok(over.headers.get('retry-after'));
});

test('RL-5 a busy restaurant (12 devices on one Wi-Fi, 100 calls each in a minute) is never limited', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const tokens = []; for (let i = 0; i < 12; i++) tokens.push(await fresh());
  const statuses = new Set();
  for (let round = 0; round < 10; round++) {
    await Promise.all(tokens.flatMap((tk) => Array.from({ length: 10 }, async () => { statuses.add((await get('/api/serving-units', tk, { 'X-Forwarded-For': '203.0.113.7' })).status); })));
  }
  assert.ok(!statuses.has(429), 'saw ' + [...statuses].join(','));
});

test('RL-6 the per-IP ceiling stops one address flooding; a different address (last x-forwarded-for hop) is separate; ping is exempt', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (let i = 0; i < rl.LIMITS.ip; i++) store.hit('g:ip:198.51.100.9', rl.LIMITS.ip, 60000);
  const flooded = await get('/api/serving-units', null, { 'X-Forwarded-For': '1.2.3.4, 198.51.100.9' });
  assert.strictEqual(flooded.status, 429);
  const spoofFirstHop = await get('/api/serving-units', null, { 'X-Forwarded-For': '198.51.100.9, 192.0.2.55' });
  assert.notStrictEqual(spoofFirstHop.status, 429, 'a client-controlled first hop must not pick the bucket');
  assert.strictEqual((await get('/api/ping', null, { 'X-Forwarded-For': '198.51.100.9' })).status, 200);
});

test('RL-7 unauthenticated callers are limited by IP only and garbage tokens do not each get a fresh budget', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (let i = 0; i < rl.LIMITS.ip; i++) store.hit('g:ip:192.0.2.77', rl.LIMITS.ip, 60000);
  const r = await get('/api/serving-units', 'garbage-' + Math.random(), { 'X-Forwarded-For': '192.0.2.77' });
  assert.strictEqual(r.status, 429);
});
