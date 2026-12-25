'use strict';
/**
 * Section 4: 5xx error log (sanitized, grouped, purged), health dot rules, the three cards, the dashboard.
 *   node --test test/platformHealth.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, adminTok = null, health = null;
const PASSWORD = 'correct horse battery';
const P = (p) => '/api/platform' + p;

// Registers a GET route that fails, placed BEFORE the app's global error handler (so the real handler runs).
function injectRoute(app, path, handlers) {
  app.get(path, ...handlers);
  const stack = app._router.stack;
  const layer = stack.pop();
  const idx = stack.map(l => l.handle.length).lastIndexOf(4);
  stack.splice(idx, 0, layer);
}

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  health = require('../src/platform/health.service');
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash) VALUES ('root', $1)`, [await hashPassword(PASSWORD)]);
  adminTok = (await t.call(null, 'POST', '/api/login', { username: 'root', pin: PASSWORD })).body.token;
  const { app } = require('../server');
  const { requireAuth } = require('../auth');
  injectRoute(app, '/api/__boom', [requireAuth, (req, res, next) => next(new Error('db exploded token=abcdef123 pin: 1234 password=hunter2 ' + 'a'.repeat(64) + ' owner@alpha.com postgres://u:p@host/db'))]);   // secret-scan:allow (synthetic string for the scrubber test)
  injectRoute(app, '/api/__boom2/:id', [requireAuth, (req, res, next) => next(new Error('widget ' + req.params.id + ' missing'))]);
});
test.after(async () => { if (t) await t.close(); });

test('5xx responses are logged with the restaurant; nothing sensitive is stored', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await t.call(t.A.token, 'GET', '/api/__boom?secretparam=SHOULD-NOT-BE-STORED');
  assert.strictEqual(r.status, 500);
  await new Promise(r2 => setTimeout(r2, 300));
  const rows = (await t.db.query(`SELECT * FROM platform_errors`)).rows;
  assert.strictEqual(rows.length, 1);
  const e = rows[0];
  assert.strictEqual(e.restaurant_id, t.A.rid); assert.strictEqual(e.method, 'GET'); assert.strictEqual(e.status, 500);
  assert.strictEqual(e.route, '/api/__boom');                                     // no query string
  const dump = JSON.stringify(e);
  for (const bad of ['abcdef123', 'hunter2', '1234', 'SHOULD-NOT-BE-STORED', t.A.token, 'owner@alpha.com', 'u:p@host']) assert.ok(!dump.includes(bad), 'stored: ' + bad);
  assert.ok(!/a{40,}/.test(dump));
  assert.ok(e.stack.split('\n').length <= 5);
});

test('4xx and successful responses are never logged', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const before = (await t.db.query(`SELECT COUNT(*)::int AS n FROM platform_errors`)).rows[0].n;
  await t.call(t.A.token, 'GET', '/api/recipes/not-a-uuid');       // 404
  await t.call(null, 'GET', '/api/inventory');                        // 401/404
  await t.call(t.A.token, 'GET', '/api/health');
  await new Promise(r => setTimeout(r, 200));
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int AS n FROM platform_errors`)).rows[0].n, before);
});

test('repeated errors are grouped (ids collapse) and filters work; restaurants cannot read the log', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (let i = 0; i < 3; i++) await t.call(t.B.token, 'GET', `/api/__boom2/${t.uuid()}`);
  await t.call(t.B.token, 'GET', `/api/__boom2/${12345 + 1}`);
  await new Promise(r => setTimeout(r, 400));
  const g = await t.call(adminTok, 'GET', P('/errors'));
  assert.strictEqual(g.body.ok, true);
  const grp = g.body.errors.find(x => x.route === '/api/__boom2/:id');
  assert.ok(grp); assert.strictEqual(grp.count, 4); assert.strictEqual(grp.restaurants, 1);
  const byRest = await t.call(adminTok, 'GET', P('/errors?restaurantId=' + t.A.rid));
  assert.ok(byRest.body.errors.every(x => x.route === '/api/__boom'));
  const flat = await t.call(adminTok, 'GET', P('/errors?group=0&route=boom2'));
  assert.strictEqual(flat.body.errors.length, 4); assert.strictEqual(flat.body.errors[0].restaurant, 'Bravo');
  const occ = await t.call(adminTok, 'GET', P('/errors/' + grp.fingerprint));
  assert.strictEqual(occ.body.occurrences.length, 4);
  assert.strictEqual((await t.call(t.A.token, 'GET', P('/errors'))).status, 401);
});

test('errors older than 30 days are purged when the screen opens', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`INSERT INTO platform_errors (route, method, status, message, fingerprint, created_at) VALUES ('/old','GET',500,'old','${'0'.repeat(40)}', NOW() - INTERVAL '31 days')`);
  const g = await t.call(adminTok, 'GET', P('/errors?group=0'));
  assert.ok(!g.body.errors.some(x => x.route === '/old'));
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int AS n FROM platform_errors WHERE route = '/old'`)).rows[0].n, 0);
});

const base = { status: 'active', errors24: 0, unmatched: 0, unresolved: 0, negativeItems: 0, items: 10, lastActivity: new Date(), daysSilent: 0,
  lastCount: new Date(), daysSinceCount: 1, failedImports7: 0, duplicateImports7: 0 };
test('dot rules (unit)', (tc) => {
  if (!t) return tc.skip('no Postgres');
  const ev = (o) => health.evaluate({ ...base, ...o });
  assert.deepStrictEqual(ev({}), { dot: 'green', reasons: ['Healthy'], signals: [] });
  assert.strictEqual(ev({ status: 'suspended' }).dot, 'red');
  assert.strictEqual(ev({ errors24: 1 }).dot, 'amber');
  assert.strictEqual(ev({ errors24: 5 }).dot, 'red');
  assert.strictEqual(ev({ unmatched: 6, unresolved: 4 }).dot, 'amber');
  assert.strictEqual(ev({ unmatched: 30, unresolved: 20 }).dot, 'red');
  assert.strictEqual(ev({ negativeItems: 1 }).dot, 'amber');
  assert.strictEqual(ev({ negativeItems: 10 }).dot, 'red');
  assert.strictEqual(ev({ lastActivity: null, daysSilent: null }).dot, 'amber');
  assert.strictEqual(ev({ daysSilent: 7 }).dot, 'amber');
  assert.strictEqual(ev({ daysSilent: 6 }).dot, 'green');
  assert.strictEqual(ev({ daysSinceCount: 14 }).dot, 'amber');
  assert.strictEqual(ev({ items: 0, lastCount: null, daysSinceCount: null }).dot, 'green');   // nothing to count yet
  assert.strictEqual(ev({ duplicateImports7: 1 }).dot, 'amber');
  const both = ev({ errors24: 7, negativeItems: 2 });
  assert.strictEqual(both.dot, 'red'); assert.ok(both.reasons[0].includes('server error')); assert.strictEqual(both.reasons.length, 2);
});

test('list dot, reason and the three cards come from real data', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  // Alpha: recent activity, 7 server errors in 24 h, one item below zero. Bravo: left quiet (no activity yet).
  await t.db.query(`DELETE FROM platform_errors WHERE restaurant_id = $1`, [t.B.rid]);
  await t.db.query(`INSERT INTO logs (id, action, details, restaurant_id, timestamp) VALUES ($1,'LOGIN','x',$2,NOW())`, [t.uuid(), t.A.rid]);
  for (let i = 0; i < 6; i++) await t.call(t.A.token, 'GET', '/api/__boom');
  await new Promise(r => setTimeout(r, 400));
  const cat = t.uuid(), item = t.uuid();
  await t.db.query(`INSERT INTO categories (id, name, restaurant_id) VALUES ($1,'C',$2)`, [cat, t.A.rid]);
  await t.db.query(`INSERT INTO items (id, name, category_id, restaurant_id) VALUES ($1,'Gin',$2,$3)`, [item, cat, t.A.rid]);
  await t.db.query(`INSERT INTO stocks (id, item_id, restaurant_id, quantity) VALUES ($1,$2,$3,-2)`, [t.uuid(), item, t.A.rid]);
  const list = await t.call(adminTok, 'GET', P('/restaurants'));
  const a = list.body.restaurants.find(x => x.name === 'Alpha'), b = list.body.restaurants.find(x => x.name === 'Bravo');
  assert.strictEqual(a.dot, 'red'); assert.ok(/server error/.test(a.reason));
  assert.strictEqual(b.dot, 'amber'); assert.strictEqual(b.reason, 'No activity yet');
  const d = await t.call(adminTok, 'GET', P('/restaurants/' + t.A.rid));
  const h = d.body.restaurant.health;
  assert.strictEqual(h.errors.serverErrors24Hours, 7);
  assert.strictEqual(h.dataQuality.itemsBelowZero, 1);
  assert.strictEqual(h.activity.importsLast7Days, 0);
  assert.strictEqual(h.dataQuality.unmatchedSalesLines, 0);
  assert.ok(d.body.restaurant.reasons.length >= 2);
  const hv = await t.call(adminTok, 'GET', P('/health'));
  assert.strictEqual(hv.body.restaurants[0].dot, 'red');                          // worst first
  assert.ok(hv.body.restaurants[0].cards.errors);
});

test('unmatched and unresolved sales lines are counted like the Sales Overview', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const imp = t.uuid();
  await t.db.query(`INSERT INTO sales_imports (id, restaurant_id, file_hash, status) VALUES ($1,$2,'h','active')`, [imp, t.B.rid]);
  for (let i = 0; i < 12; i++)
    await t.db.query(`INSERT INTO pos_sales (id, restaurant_id, product_name, quantity, sold_at, sales_import_id, status) VALUES ($1,$2,$3,1,NOW(),$4,'applied')`, [t.uuid(), t.B.rid, 'Mystery ' + i, imp]);
  await t.db.query(`INSERT INTO pos_sales (id, restaurant_id, product_name, quantity, sold_at, sales_import_id, status) VALUES ($1,$2,'Waiting thing',1,NOW(),$3,'waiting')`, [t.uuid(), t.B.rid, imp]);
  const d = await t.call(adminTok, 'GET', P('/restaurants/' + t.B.rid));
  const q = d.body.restaurant.health.dataQuality;
  assert.strictEqual(q.unmatchedSalesLines, 12); assert.strictEqual(q.unresolvedSalesLines, 1);
  assert.ok(d.body.restaurant.reasons.some(x => /unmatched or unresolved/.test(x)));
});

test('dashboard: three groups, counts only, links to restaurants', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.call(t.A.token, 'POST', '/api/support/tickets', { text: 'help' });
  const r = await t.call(adminTok, 'GET', P('/dashboard'));
  const d = r.body.dashboard;
  assert.deepStrictEqual(Object.keys(d), ['restaurants', 'activity', 'needsAttention']);
  assert.strictEqual(d.restaurants.active, 2); assert.strictEqual(d.restaurants.suspended, 0); assert.strictEqual(d.restaurants.newThisMonth, 2);
  assert.strictEqual(d.activity.activeThisWeek, 1);
  assert.strictEqual(d.needsAttention.openTickets, 1);
  assert.strictEqual(d.needsAttention.withErrors24h.count, 1);
  assert.strictEqual(d.needsAttention.withErrors24h.restaurants[0].name, 'Alpha');
  assert.strictEqual(d.needsAttention.highUnmatched.count, 1);
  assert.strictEqual(d.needsAttention.silent7Days.count, 0);
  const txt = JSON.stringify(r.body);
  assert.ok(!/price|cost|amount|\bpin\b|hash|token/i.test(txt), 'sensitive field in dashboard');
});
