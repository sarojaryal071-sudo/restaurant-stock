'use strict';
/**
 * Part 2: read-only series endpoints for the platform admin charts.
 *   node --test test/platformSeries.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, adminTok = null, series = null;
const PASSWORD = 'correct horse battery';
const P = (p) => '/api/platform' + p;

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  series = require('../src/platform/series.service');
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash) VALUES ('root', $1)`, [await hashPassword(PASSWORD)]);
  adminTok = (await t.call(null, 'POST', '/api/login', { username: 'root', pin: PASSWORD })).body.token;
  // activity for Alpha: 2 imports today, 1 import 3 days ago, 1 count today
  await t.db.query(`INSERT INTO sales_imports (restaurant_id, imported_by, file_hash) VALUES ($1,$2,'s1'),($1,$2,'s2')`, [t.A.rid, t.A.uid]);
  await t.db.query(`INSERT INTO sales_imports (restaurant_id, imported_by, file_hash, created_at) VALUES ($1,$2,'s3', NOW() - INTERVAL '3 days')`, [t.A.rid, t.A.uid]);
  await t.db.query(`INSERT INTO inventory_adjustments (restaurant_id, user_id) VALUES ($1,$2)`, [t.A.rid, t.A.uid]);
  await t.db.query(`INSERT INTO platform_errors (restaurant_id, method, route, status, message, fingerprint) VALUES ($1,'GET','/api/x',500,'boom','fp1')`, [t.A.rid]).catch(() => {});
  await t.call(t.A.token, 'POST', '/api/support/tickets', { type: 'problem', text: 'Price list is wrong £4.50' });
});
test.after(async () => { if (t) await t.close(); });

const sum = (a) => a.reduce((x, y) => x + y, 0);

test('every new endpoint is platform-admin only', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const paths = ['/dashboard/series', '/dashboard/extras', '/errors/series', `/restaurants/${t.A.rid}/insights`];
  for (const p of paths) {
    assert.ok([401, 403, 404].includes((await t.call(null, 'GET', P(p))).status), 'anonymous ' + p);
    assert.ok([401, 403, 404].includes((await t.call(t.A.token, 'GET', P(p))).status), 'restaurant token ' + p);
    assert.strictEqual((await t.call(adminTok, 'GET', P(p))).status, 200, 'admin ' + p);
  }
});

test('dashboard series: days param (7/30/90, default 30), UTC note, one value per day', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const d = (await t.call(adminTok, 'GET', P('/dashboard/series'))).body;
  assert.strictEqual(d.days, 30); assert.strictEqual(d.timezone, 'UTC'); assert.ok(/UTC/.test(d.note));
  for (const k of ['labels', 'imports', 'counts', 'errors', 'conversations']) assert.strictEqual(d[k].length, 30, k);
  assert.strictEqual(sum(d.imports), 3); assert.strictEqual(sum(d.counts), 1); assert.strictEqual(sum(d.conversations), 1);
  assert.strictEqual((await t.call(adminTok, 'GET', P('/dashboard/series?days=7'))).body.labels.length, 7);
  assert.strictEqual((await t.call(adminTok, 'GET', P('/dashboard/series?days=90'))).body.labels.length, 90);
  assert.strictEqual((await t.call(adminTok, 'GET', P('/dashboard/series?days=5; DROP TABLE x'))).body.days, 30);
  assert.strictEqual(sum((await t.call(adminTok, 'GET', P('/dashboard/series?days=7'))).body.imports), 3);
});

test('dashboard extras: weekly active, conversations by status, structured needs-attention, kpis', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const d = (await t.call(adminTok, 'GET', P('/dashboard/extras'))).body;
  assert.strictEqual(d.activeRestaurantsWeekly.values.length, 8);
  assert.strictEqual(d.conversationsByStatus.open, 1);
  assert.ok(d.kpis.imports.value === 3 && typeof d.kpis.imports.previous === 'number');
  assert.ok(Array.isArray(d.needsAttention));
  for (const i of d.needsAttention) {
    assert.deepStrictEqual(Object.keys(i).sort(), ['count', 'restaurantId', 'restaurantName', 'severity', 'type']);
    assert.ok(['errors', 'unmatched', 'silent', 'no_activity', 'never_counted', 'stale_count', 'awaiting_reply'].includes(i.type), i.type);
  }
  assert.ok(d.needsAttention.some(i => i.type === 'awaiting_reply' && i.restaurantId === t.A.rid), 'open conversation awaiting reply');
  // same rules as the dots: a restaurant with an amber/red dot for these reasons appears, one that is green does not
  const health = require('../src/platform/health.service');
  const m = [...(await health.metricsFor(null)).values()];
  for (const x of m) {
    const sig = health.evaluate(x).signals.filter(s => ['errors', 'unmatched', 'silent', 'no_activity', 'never_counted', 'stale_count'].includes(s.type));
    const got = d.needsAttention.filter(i => i.restaurantId === x.id && i.type !== 'awaiting_reply');
    assert.strictEqual(got.length, sig.length, 'attention rows match health rules for ' + x.id);
  }
});

test('restaurant list: 14-day activity per restaurant from ONE grouped query', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const database = require('../database');
  const real = database.pool.query.bind(database.pool);
  let n = 0;
  database.pool.query = (...a) => { const sql = typeof a[0] === 'string' ? a[0] : (a[0] && a[0].text) || ''; if (/FROM sales_imports/.test(sql) && /FROM inventory_adjustments/.test(sql) && /ANY\(\$2/.test(sql)) n++; return real(...a); };
  let list;
  try { list = (await t.call(adminTok, 'GET', P('/restaurants'))).body.restaurants; } finally { database.pool.query = real; }
  assert.strictEqual(n, 1, 'one grouped activity query for all restaurants, not one per restaurant');
  const alpha = list.find(r => r.id === t.A.rid);
  assert.strictEqual(alpha.activity.length, 14); assert.strictEqual(sum(alpha.activity), 4);
  assert.strictEqual(list.find(r => r.id === t.B.rid).activity.length, 14); assert.strictEqual(sum(list.find(r => r.id === t.B.rid).activity), 0);
});

test('restaurant insights: 30-day series, plain counts, five signals, events (no who)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const d = (await t.call(adminTok, 'GET', P(`/restaurants/${t.A.rid}/insights`))).body;
  assert.strictEqual(d.series.labels.length, 30); assert.strictEqual(d.totals.imports, 3); assert.strictEqual(d.totals.counts, 1);
  assert.deepStrictEqual(Object.keys(d.usage).sort(), ['items', 'recipes', 'users']);
  assert.deepStrictEqual(d.signals.map(s => s.key), ['imports7', 'counts7', 'unmatched', 'negative', 'errors24']);
  for (const s of d.signals) assert.ok(['green', 'amber', 'red', 'grey'].includes(s.dot));
  assert.ok(d.events.length >= 1 && d.events.length <= 10);
  for (const e of d.events) assert.deepStrictEqual(Object.keys(e).sort(), ['at', 'type']);
  assert.strictEqual((await t.call(adminTok, 'GET', P(`/restaurants/${t.uuid()}/insights`))).body.ok, false);
  // tenant data stays separate
  const b = (await t.call(adminTok, 'GET', P(`/restaurants/${t.B.rid}/insights`))).body;
  assert.strictEqual(b.totals.imports, 0);
});

test('errors series', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const d = (await t.call(adminTok, 'GET', P('/errors/series?days=7'))).body;
  assert.strictEqual(d.labels.length, 7); assert.strictEqual(d.values.length, 7); assert.strictEqual(d.timezone, 'UTC');
});

test('new endpoints return counts/dates/statuses only: no prices, sales amounts, recipe contents or staff details', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const bodies = [];
  for (const p of ['/dashboard/series', '/dashboard/extras', '/errors/series', '/restaurants', `/restaurants/${t.A.rid}/insights`]) bodies.push((await t.call(adminTok, 'GET', P(p))).body);
  const keys = [];
  (function walk(v) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } })(bodies);
  for (const k of keys) assert.ok(!/price|amount|revenue|total_?sales|ingredient|quantity|email|phone|address|password|token|hash|pin$/i.test(k), 'suspicious key: ' + k);
  const dump = JSON.stringify(bodies);
  for (const bad of ['4.50', 'Price list', 'owner@alpha']) assert.ok(!dump.includes(bad), 'leaked: ' + bad);
});
