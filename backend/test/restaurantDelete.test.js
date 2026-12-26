'use strict';
/**
 * Onboarding D: permanent restaurant delete (suspended only, super_admin only, name typed) and the inactivity flag.
 *   node --test test/restaurantDelete.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, tok = {}, X = null;
const ADMINPW = 'correct horse battery';
const P = (p) => '/api/platform' + p;
const as = (who, m, p, b) => t.call(tok[who], m, P(p), b);
const n = async (sql, a) => (await t.db.query(sql, a)).rows[0].n;

async function addData(rid) {
  const { v4: uuid } = require('uuid'); const iid = uuid();
  await t.db.query(`INSERT INTO items (id, name, restaurant_id) VALUES ($1,'Secret Tomato',$2)`, [iid, rid]);
  await t.db.query(`INSERT INTO inventory_adjustments (restaurant_id) VALUES ($1)`, [rid]).catch(() => {});
  await t.db.query(`INSERT INTO pos_sales (restaurant_id, product_name, sold_at) VALUES ($1,'Secret Burger',NOW())`, [rid]).catch(() => {});
  return iid;
}

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup(); if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  const h = await hashPassword(ADMINPW);
  for (const [u, role] of [['boss', 'super_admin'], ['helper', 'support'], ['money', 'finance']]) {
    await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ($1,$2,$3)`, [u, h, role]);
    tok[u] = (await t.call(null, 'POST', '/api/login', { username: u, pin: ADMINPW })).body.token;
  }
  // The doomed restaurant: suspended, with an invoice, data and a user
  const rid = t.uuid(); const code = 'doomed';
  await t.db.query(`INSERT INTO restaurants (id, name, restaurant_code, status) VALUES ($1,'Doomed Diner',$2,'suspended')`, [rid, code]);
  await t.db.query(`INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active) VALUES ($1,'D Owner','owner@doomed','manager',$2,'x',TRUE)`, [t.uuid(), rid]);
  await addData(rid); await addData(t.A.rid); await addData(t.B.rid);
  await t.db.query(`INSERT INTO platform_invoices (restaurant_id, period, invoice_no, amount_cents, issued_on, due_on, status, paid_on) VALUES ($1,'2026-01','INV-D-1',1900,'2026-01-05','2026-01-19','paid','2026-01-10')`, [rid]);
  X = { rid };
});
test.after(async () => { if (t) await t.close(); });

test('RD-1 permissions: delete is super_admin only; support/finance/anonymous/restaurant tokens refused; nothing changes', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const who of ['helper', 'money']) {
    assert.strictEqual((await as(who, 'DELETE', '/restaurants/' + X.rid, { confirmName: 'Doomed Diner' })).status, 403, who);
    assert.strictEqual((await as(who, 'GET', `/restaurants/${X.rid}/delete-preview`)).status, 403, who);
    assert.strictEqual((await as(who, 'POST', '/restaurants/bulk-suspend', { ids: [t.A.rid] })).status, 403, who);
  }
  assert.strictEqual((await t.call(null, 'DELETE', P('/restaurants/' + X.rid), {})).status, 401);
  assert.notStrictEqual((await t.call(t.A.token, 'DELETE', P('/restaurants/' + X.rid), { confirmName: 'Doomed Diner' })).status, 200);
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1`, [X.rid]), 1);
});

test('RD-2 preview shows counts only (never contents)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await as('boss', 'GET', `/restaurants/${X.rid}/delete-preview`);
  assert.strictEqual(r.body.ok, true);
  const p = r.body.preview; assert.strictEqual(p.canDelete, true);
  assert.deepStrictEqual(Object.keys(p.counts).sort(), ['countRecords', 'products', 'salesRows', 'users']);
  assert.ok(p.counts.users >= 1 && p.counts.products === 1);
  assert.ok(!JSON.stringify(r.body).includes('Secret'), 'no product names or sales text in the preview');
});

test('RD-3 only suspended restaurants can be deleted; the exact name must be typed', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual((await as('boss', 'DELETE', '/restaurants/' + t.A.rid, { confirmName: 'Alpha' })).body.code, 'NOT_ALLOWED', 'a live restaurant is refused');
  for (const bad of ['', 'doomed diner', 'Doomed Diner ', 'Doomed', undefined]) {
    assert.strictEqual((await as('boss', 'DELETE', '/restaurants/' + X.rid, { confirmName: bad })).body.code, 'CONFIRM_MISMATCH', JSON.stringify(bad));
  }
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1`, [X.rid]), 1);
  assert.strictEqual((await as('boss', 'GET', '/restaurants/not-a-uuid/delete-preview')).body.ok, false);
});

test('RD-4 delete: one restaurant gone, billing history kept by name, other restaurants untouched, audit has id and name only', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const before = { aUsers: await n(`SELECT COUNT(*)::int n FROM users WHERE restaurant_id = $1`, [t.A.rid]), bItems: await n(`SELECT COUNT(*)::int n FROM items WHERE restaurant_id = $1`, [t.B.rid]),
    aSales: await n(`SELECT COUNT(*)::int n FROM pos_sales WHERE restaurant_id = $1`, [t.A.rid]), aAdj: await n(`SELECT COUNT(*)::int n FROM inventory_adjustments WHERE restaurant_id = $1`, [t.A.rid]) };
  const r = await as('boss', 'DELETE', '/restaurants/' + X.rid, { confirmName: 'Doomed Diner' });
  assert.strictEqual(r.body.ok, true, JSON.stringify(r.body));
  for (const tbl of ['restaurants:id', 'users:restaurant_id', 'items:restaurant_id', 'pos_sales:restaurant_id', 'inventory_adjustments:restaurant_id', 'roles:restaurant_id']) {
    const [tn, col] = tbl.split(':'); assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM ${tn} WHERE ${col} = $1`, [X.rid]), 0, tn);
  }
  const inv = (await t.db.query(`SELECT restaurant_id, restaurant_name, amount_cents FROM platform_invoices WHERE invoice_no = 'INV-D-1'`)).rows[0];
  assert.deepStrictEqual({ ...inv }, { restaurant_id: null, restaurant_name: 'Doomed Diner', amount_cents: 1900 });
  const list = (await as('boss', 'GET', '/finance/invoices')).body;
  assert.ok((list.invoices || []).some((i) => i.invoiceNo === 'INV-D-1' && i.restaurant === 'Doomed Diner'), 'the invoice still lists, with the plain-text name');
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM users WHERE restaurant_id = $1`, [t.A.rid]), before.aUsers);
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM items WHERE restaurant_id = $1`, [t.B.rid]), before.bItems);
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM pos_sales WHERE restaurant_id = $1`, [t.A.rid]), before.aSales);
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM inventory_adjustments WHERE restaurant_id = $1`, [t.A.rid]), before.aAdj);
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM restaurants WHERE id IN ($1,$2)`, [t.A.rid, t.B.rid]), 2);
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/serving-units')).status, 200, 'the other restaurant still works');
  const au = (await t.db.query(`SELECT restaurant_name, restaurant_id, details::text AS d FROM platform_audit_log WHERE action = 'RESTAURANT_DELETED'`)).rows;
  assert.strictEqual(au.length, 1); assert.strictEqual(au[0].restaurant_name, "Doomed Diner"); assert.ok(!/Secret|count|users|products/i.test(au[0].d || ""), au[0].d);
  assert.strictEqual((await as('boss', 'DELETE', '/restaurants/' + X.rid, { confirmName: 'Doomed Diner' })).body.ok, false, 'second delete: gone');
});

test('RD-5 a failure rolls everything back (nothing half-deleted)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const rid = t.uuid();
  await t.db.query(`INSERT INTO restaurants (id, name, restaurant_code, status) VALUES ($1,'Rollback Cafe','rollback','suspended')`, [rid]);
  await addData(rid);
  const { purge } = require('../src/platform/restaurantPurge');
  await assert.rejects(t.db.transaction(async (tx) => { await purge(tx, rid); throw new Error('boom'); }));
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM items WHERE restaurant_id = $1`, [rid]), 1);
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1`, [rid]), 1);
});

test('RD-6 inactivity: 60 days without login, count or import flags active/trial restaurants; suspended and recently active do not', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const svc = require('../src/platform/restaurants.service'); assert.strictEqual(svc.INACTIVE_DAYS, 60);
  const old = "NOW() - interval '90 days'";
  await t.db.query(`UPDATE restaurants SET created_at = ${old} WHERE id IN ($1,$2)`, [t.A.rid, t.B.rid]);
  await t.db.query(`UPDATE users SET last_login_at = ${old} WHERE restaurant_id = $1`, [t.A.rid]);
  await t.db.query(`DELETE FROM sessions WHERE restaurant_id = $1`, [t.A.rid]);
  await t.db.query(`UPDATE users SET last_login_at = NOW() - interval '5 days' WHERE restaurant_id = $1`, [t.B.rid]);
  await t.db.query(`DELETE FROM inventory_adjustments WHERE restaurant_id IN ($1,$2)`, [t.A.rid, t.B.rid]);
  const get = async () => { const r = (await as('boss', 'GET', '/restaurants')).body.restaurants; return Object.fromEntries(r.map((x) => [x.id, x])); };
  let m = await get();
  assert.strictEqual(m[t.A.rid].inactive, true); assert.ok(m[t.A.rid].inactiveDays >= 90); assert.strictEqual(m[t.A.rid].inactiveAfterDays, 60);
  assert.strictEqual(m[t.B.rid].inactive, false, 'a recent login keeps it active');
  await t.db.query(`INSERT INTO inventory_adjustments (restaurant_id, created_at) VALUES ($1, NOW() - interval '2 days')`, [t.A.rid]);
  m = await get(); assert.strictEqual(m[t.A.rid].inactive, false, 'a recent stock count keeps it active');
  await t.db.query(`DELETE FROM inventory_adjustments WHERE restaurant_id = $1`, [t.A.rid]);
  const ex = (await as('boss', 'GET', '/dashboard/extras')).body;
  assert.ok(ex.needsAttention.some((i) => i.type === 'inactive' && i.count >= 1), 'Needs attention has the inactive line');
  await t.db.query(`UPDATE restaurants SET status = 'suspended' WHERE id = $1`, [t.A.rid]);
  m = await get(); assert.strictEqual(m[t.A.rid].inactive, false, 'already suspended is not flagged');
  await t.db.query(`UPDATE restaurants SET status = 'active' WHERE id = $1`, [t.A.rid]);
});

test('RD-7 bulk suspend: confirmed list only, ends sessions, audited per restaurant; nothing happens automatically', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual((await as('boss', 'POST', '/restaurants/bulk-suspend', { ids: [] })).body.code, 'VALIDATION_ERROR');
  t.A.token = await t.auth.createSession(t.A.uid, t.A.rid);
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/serving-units')).status, 200);
  const r = await as('boss', 'POST', '/restaurants/bulk-suspend', { ids: [t.A.rid, 'nonsense', t.A.rid] });
  assert.strictEqual(r.body.suspended, 1);
  assert.strictEqual((await t.db.query(`SELECT status FROM restaurants WHERE id = $1`, [t.A.rid])).rows[0].status, 'suspended');
  assert.strictEqual((await t.db.query(`SELECT status FROM restaurants WHERE id = $1`, [t.B.rid])).rows[0].status, 'active', 'unlisted restaurant untouched');
  assert.notStrictEqual((await t.call(t.A.token, 'GET', '/api/serving-units')).status, 200, 'the sessions ended');
  assert.strictEqual(await n(`SELECT COUNT(*)::int n FROM platform_audit_log WHERE action = 'RESTAURANT_SUSPENDED' AND details::text LIKE '%bulk%'`), 1);
  // no code path suspends or deletes on its own: no timers reference these actions
  const fs = require('fs'), path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/platform/restaurants.service.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'src/platform/series.service.js'), 'utf8');
  assert.ok(!/setInterval|setTimeout|cron/.test(src), 'inactivity is only a flag');
});
