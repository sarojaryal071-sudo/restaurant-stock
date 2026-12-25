'use strict';
/**
 * Security: injection and malformed input.  Every GET route gets hostile query values, every write route gets hostile bodies
 * (SQL metacharacters, huge/negative/NaN numbers, arrays/objects where strings are expected, __proto__). A request may be refused
 * (ok:false) but must never crash (5xx), leak SQL/stack text, or pollute Object.prototype.  Manager token, synthetic data only.
 *   node --test test/securityInput.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
const { listRoutes, fill } = require('./helpers/routes');

let t = null, routes = [];
test.before(async () => { t = await setup(); if (t) routes = listRoutes(require('../server').app); });
test.after(async () => { if (t) await t.close(); });

const LEAK = /syntax error|pg_catalog|relation "|column "|at \w+ \(\/|node_modules|SELECT .* FROM|invalid input syntax/i;
const NASTY = ["'", "1; DROP TABLE users;--", "' OR '1'='1", '1e999', '-1', '99999999999999999999', 'NaN', 'Infinity', '%', '_', '\\', '../../etc/passwd', 'x'.repeat(3000), '\u0000', '{"a":1}'];
const NAMES = ['page', 'pageSize', 'limit', 'q', 'search', 'sort', 'sortBy', 'dir', 'order', 'status', 'from', 'to', 'days', 'month', 'period', 'category', 'categoryId', 'staffId', 'importId', 'view', 'group', 'action', 'type', 'reason', 'itemId', 'date', 'basis', 'months', 'end'];

async function raw(method, path, body) {
  const res = await fetch(t.base + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t.A.token }, body: body === undefined ? undefined : body });
  const text = await res.text();
  return { status: res.status, text };
}
const skip = (r) => r.path.startsWith('/api/platform') || r.path.startsWith('/api/support') || r.path === '/api/logout' || r.path === '/api/login' || r.path === '/api/pos/testSale';

test('SEC-C1 hostile query values never crash a GET route or leak SQL', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const bad = [];
  for (const r of routes.filter((x) => x.method === 'GET' && !skip(x))) {
    for (const v of NASTY) {
      const qs = NAMES.map((n) => n + '=' + encodeURIComponent(v)).join('&');
      const res = await raw('GET', fill(r.path) + '?' + qs);
      if (res.status >= 500 || LEAK.test(res.text)) bad.push(`${r.path} [${v.slice(0, 20)}] -> ${res.status} ${res.text.slice(0, 90)}`);
    }
  }
  assert.deepStrictEqual(bad.slice(0, 15), []);
});

test('SEC-C2 hostile JSON bodies never crash a write route, leak SQL or pollute the prototype', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const bodies = [
    '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}',
    JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, "'; DROP TABLE users;--"]))),
    JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, -1e308]))),
    JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, [{ a: { b: [] } }]]))),
    JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, 'x'.repeat(5000)]))),
    JSON.stringify({ items: [null, 1, 'a', {}], updates: [{ itemId: null, quantity: 'NaN' }, { itemId: {}, quantity: 1e400 }], ingredients: 'x', name: ['a'], pin: {}, roleId: [] }),
    '[]', 'null', '"str"', '12'
  ];
  const bad = [];
  for (const r of routes.filter((x) => x.method !== 'GET' && !skip(x))) {
    for (const b of bodies) {
      const res = await raw(r.method, fill(r.path), b);
      if (res.status >= 500 || LEAK.test(res.text)) bad.push(`${r.method} ${r.path} [${b.slice(0, 24)}] -> ${res.status} ${res.text.slice(0, 90)}`);
    }
  }
  for (const a of [...require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8').matchAll(/case '(\w+)':/g)].map((m) => m[1])) {
    for (const b of bodies.slice(0, 6)) {
      const o = { action: a, ...(() => { try { const j = JSON.parse(b); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (e) { return {}; } })() };
      const res = await raw('POST', '/api', JSON.stringify(o));
      if (res.status >= 500 || LEAK.test(res.text)) bad.push(`action ${a} [${b.slice(0, 24)}] -> ${res.status} ${res.text.slice(0, 90)}`);
    }
  }
  assert.strictEqual({}.polluted, undefined, 'Object.prototype polluted');
  assert.deepStrictEqual(bad.slice(0, 15), []);
});

test('SEC-C3 absurd quantities are refused: negative, NaN, Infinity, overflow never reach the stock table', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const cat = t.uuid(), item = t.uuid();
  await t.db.query(`INSERT INTO categories (id, restaurant_id, name) VALUES ($1,$2,'C')`, [cat, t.A.rid]);
  await t.db.query(`INSERT INTO items (id, restaurant_id, category_id, name, unit) VALUES ($1,$2,$3,'Gin','bottle')`, [item, t.A.rid, cat]);
  await t.db.query(`INSERT INTO stocks (id, item_id, restaurant_id, quantity) VALUES ($1,$2,$3,10)`, [t.uuid(), item, t.A.rid]);
  const reasons = (await t.call(t.A.token, 'GET', '/api/config')).body.inventory.adjustmentReasons;
  const reason = (reasons.increase[0] || {}).value;
  for (const q of [-5, 'NaN', 1e400, 1e30, '1e30', null, '', [], {}, 'abc']) {
    await raw('POST', '/api', JSON.stringify({ action: 'saveStock', updates: [{ itemId: item, quantity: q, reason }] }));
  }
  const qty = Number((await t.db.query(`SELECT quantity FROM stocks WHERE item_id = $1`, [item])).rows[0].quantity);
  assert.ok(Number.isFinite(qty) && qty >= 0 && qty < 1e9, 'stock is ' + qty);
});

test('SEC-C9 an oversize JSON body is refused with 413 and no stack text', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const res = await fetch(t.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'a', pin: 'x'.repeat(400000) }) });
  assert.strictEqual(res.status, 413);
  assert.ok(!/at \w+ \(|node_modules/.test(await res.text()));
});
