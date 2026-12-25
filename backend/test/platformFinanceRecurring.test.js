'use strict';
/**
 * Expense recurrence (monthly / quarterly / yearly) and the spread vs cash costs basis.
 *   node --test test/platformFinanceRecurring.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, tok = null;
const PASSWORD = 'correct horse battery';
const P = (p) => '/api/platform' + p;
const get = (p) => t.call(tok, 'GET', P(p));
const add = (b) => t.call(tok, 'POST', P('/finance/expenses'), b);
const costs = async (month, basis) => (await get(`/finance/summary?month=${month}&basis=${basis}`)).body.costsCents;

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('money', $1, 'finance')`, [await hashPassword(PASSWORD)]);
  tok = (await t.call(null, 'POST', '/api/login', { username: 'money', pin: PASSWORD })).body.token;
});
test.after(async () => { if (t) await t.close(); });

test('database accepts the new recurrence values and keeps the old rows valid', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  // an "old" monthly row inserted straight into the table, as it would exist before this change
  await t.db.query(`INSERT INTO platform_expenses (spent_on, category, description, amount_cents, recurring) VALUES ('2026-01-10','hosting','legacy',2500,'monthly')`);
  for (const r of ['none', 'monthly', 'quarterly', 'yearly']) assert.ok((await add({ spentOn: '2030-01-01', category: 'other', amountCents: 100, recurring: r })).body.ok, r);
  assert.strictEqual((await add({ spentOn: '2030-01-01', category: 'other', amountCents: 100, recurring: 'weekly' })).body.code, 'BAD_RECURRING');
  await t.db.query(`DELETE FROM platform_expenses WHERE spent_on = '2030-01-01'`);
  assert.strictEqual((await get('/finance/summary?basis=nope')).body.code, 'BAD_BASIS');
  assert.strictEqual((await get('/finance/summary')).body.basis, 'spread', 'spread is the default');
});

test('existing monthly rows give the same cost in both bases, month after month', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const m of ['2025-12', '2026-01', '2026-02', '2026-11', '2027-03']) {
    const want = m < '2026-01' ? 0 : 2500;
    assert.strictEqual(await costs(m, 'spread'), want, m + ' spread');
    assert.strictEqual(await costs(m, 'cash'), want, m + ' cash');
  }
});

test('quarterly across a year boundary: cash charges every 3rd month, spread is a third each month', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`DELETE FROM platform_expenses`);
  await add({ spentOn: '2025-11-15', category: 'tools', description: 'Q', amountCents: 10000, recurring: 'quarterly' });
  const tr = (b) => get(`/finance/trend?months=8&end=2026-06&basis=${b}`).then(r => r.body);
  const cash = await tr('cash'), spread = await tr('spread');
  assert.deepStrictEqual(cash.labels, ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
  assert.deepStrictEqual(cash.costsCents, [10000, 0, 0, 10000, 0, 0, 10000, 0]);   // Nov, Feb, May
  // 10000 / 3: 3334, 3333, 3333 per cycle (cycle starts Nov, Feb, May, ...)
  assert.deepStrictEqual(spread.costsCents, [3334, 3333, 3333, 3334, 3333, 3333, 3334, 3333]);
  assert.strictEqual(cash.basis, 'cash'); assert.strictEqual(spread.basis, 'spread');
  assert.strictEqual(spread.costsCents.slice(0, 6).reduce((a, b) => a + b, 0), 20000, 'two full cycles add up exactly');
});

test('yearly across a year boundary, with and without an end date', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`DELETE FROM platform_expenses`);
  const y = (await add({ spentOn: '2025-12-20', category: 'domain', description: 'Y', amountCents: 12000, recurring: 'yearly' })).body.expense;
  const tr = async (b) => (await get(`/finance/trend?months=14&end=2027-01&basis=${b}`)).body;
  const cash = await tr('cash'), spread = await tr('spread');
  assert.strictEqual(cash.labels[0], '2025-12');
  assert.deepStrictEqual(cash.costsCents.map((v, i) => (v ? cash.labels[i] : null)).filter(Boolean), ['2025-12', '2026-12']);
  assert.ok(cash.costsCents.every(v => v === 0 || v === 12000));
  assert.ok(spread.costsCents.every(v => v === 1000), 'each month a twelfth');
  // end date inside the second year: the month that contains end_on is still counted, later months are not
  assert.ok((await t.call(tok, 'PATCH', P('/finance/expenses/' + y.id), { spentOn: '2025-12-20', category: 'domain', amountCents: 12000, recurring: 'yearly', endOn: '2026-03-05' })).body.ok);
  const sp2 = await tr('spread'), ca2 = await tr('cash');
  assert.deepStrictEqual(sp2.costsCents.slice(0, 5), [1000, 1000, 1000, 1000, 0], 'Dec, Jan, Feb, Mar then stopped');
  assert.strictEqual(sp2.costsCents.slice(4).every(v => v === 0), true);
  assert.deepStrictEqual(ca2.costsCents.filter(Boolean), [12000], 'only the first charge happened before the end date');
});

test('spread rounding adds up exactly over a full cycle', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`DELETE FROM platform_expenses`);
  await add({ spentOn: '2026-01-31', category: 'hosting', amountCents: 10000, recurring: 'yearly' });
  await add({ spentOn: '2026-01-02', category: 'tools', amountCents: 100, recurring: 'quarterly' });
  const sp = (await get('/finance/trend?months=12&end=2026-12&basis=spread')).body;
  // 10000/12 = 833 r4 -> first 4 months 834; 100/3 = 33 r1 -> first month of each cycle 34
  const y = [834, 834, 834, 834, 833, 833, 833, 833, 833, 833, 833, 833], q = [34, 33, 33, 34, 33, 33, 34, 33, 33, 34, 33, 33];
  assert.deepStrictEqual(sp.costsCents, y.map((v, i) => v + q[i]));
  assert.strictEqual(sp.costsCents.reduce((a, b) => a + b, 0), 10000 + 400);
  const cash = (await get('/finance/trend?months=12&end=2026-12&basis=cash')).body;
  assert.strictEqual(cash.costsCents.reduce((a, b) => a + b, 0), 10000 + 400, 'same yearly total on both bases');
});

test('cash vs spread for a mix of one-off, monthly, quarterly and yearly', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`DELETE FROM platform_expenses`);
  await add({ spentOn: '2026-03-10', category: 'other', amountCents: 5000 });                                   // one-off, March
  await add({ spentOn: '2026-01-05', category: 'hosting', amountCents: 2000, recurring: 'monthly' });
  await add({ spentOn: '2026-01-20', category: 'tools', amountCents: 9000, recurring: 'quarterly' });          // Jan Apr Jul Oct
  await add({ spentOn: '2026-03-01', category: 'domain', amountCents: 1200, recurring: 'yearly' });            // March
  // March: cash = 5000 + 2000 + 0 + 1200 ; spread = 5000 + 2000 + 3000 + 100
  assert.strictEqual(await costs('2026-03', 'cash'), 8200);
  assert.strictEqual(await costs('2026-03', 'spread'), 10100);
  // April: cash has the quarterly charge, spread the third of it
  assert.strictEqual(await costs('2026-04', 'cash'), 2000 + 9000);
  assert.strictEqual(await costs('2026-04', 'spread'), 2000 + 3000 + 100);
  // before anything started
  assert.strictEqual(await costs('2025-12', 'cash'), 0);
  assert.strictEqual(await costs('2025-12', 'spread'), 0);
  // margin and the per-restaurant cost share follow the requested basis
  const s = (await get('/finance/summary?month=2026-03&basis=cash')).body;
  assert.strictEqual(s.marginCents, s.collectedCents - 8200);
  for (const [b, total] of [['cash', 8200], ['spread', 10100]]) {
    const tbl = (await get(`/finance/restaurants?month=2026-03&basis=${b}`)).body;
    assert.strictEqual(tbl.basis, b); assert.strictEqual(tbl.costsCents, total);
    assert.strictEqual(tbl.restaurants.reduce((a, r) => a + r.estCostShareCents, 0), tbl.activeRestaurants ? total : 0, 'shares add up exactly');
  }
  const ex = (await get('/finance/expenses?month=2026-03&basis=spread')).body;
  assert.strictEqual(ex.monthTotalCents, 10100); assert.strictEqual(ex.basis, 'spread');
  assert.strictEqual((await get('/finance/expenses?month=2026-03&basis=cash')).body.monthTotalCents, 8200);
});

test('expenses list: next due date and monthly equivalent', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`DELETE FROM platform_expenses`);
  const today = new Date().toISOString().slice(0, 10);
  const y = Number(today.slice(0, 4));
  await add({ spentOn: `${y - 2}-02-28`, category: 'domain', description: 'yearly', amountCents: 12000, recurring: 'yearly' });
  await add({ spentOn: `${y - 1}-01-31`, category: 'tools', description: 'quarterly', amountCents: 9001, recurring: 'quarterly', endOn: `${y - 1}-06-30` });
  await add({ spentOn: `${y - 1}-01-15`, category: 'hosting', description: 'monthly', amountCents: 2500, recurring: 'monthly' });
  await add({ spentOn: today, category: 'other', description: 'once', amountCents: 700 });
  const ex = (await get('/finance/expenses?month=' + today.slice(0, 7))).body.expenses;
  const by = (d) => ex.find(e => e.description === d);
  assert.ok(by('yearly').nextDueOn >= today && /-02-(28|29)$/.test(by('yearly').nextDueOn), by('yearly').nextDueOn);
  assert.strictEqual(by('yearly').monthlyEquivalentCents, 1000);
  assert.ok(by('monthly').nextDueOn >= today && by('monthly').nextDueOn.endsWith('-15'));
  assert.strictEqual(by('once') && by('once').nextDueOn, null); assert.strictEqual(by('once').monthlyEquivalentCents, null);
  const q = (await get(`/finance/expenses?month=${y - 1}-03`)).body.expenses.find(e => e.description === 'quarterly');
  assert.strictEqual(q.nextDueOn, null, 'ended');
  assert.strictEqual(q.monthlyEquivalentCents, 3000);
  assert.ok(!ex.find(e => e.description === 'quarterly'), 'ended expense is not in this month');
});

test('finance payloads still carry no restaurant sales, price, recipe or staff data', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const bad = /price|sale|recipe|staff|owner|password|email|phone|wage|salary|stock|ingredient/i;
  const keys = (o, acc = []) => { if (Array.isArray(o)) o.forEach(x => keys(x, acc)); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { acc.push(k); keys(v, acc); } return acc; };
  for (const p of ['/finance/summary?basis=cash', '/finance/trend?basis=spread', '/finance/restaurants?basis=cash', '/finance/expenses?basis=spread'])
    assert.deepStrictEqual(keys((await get(p)).body).filter(k => bad.test(k)), [], p);
});
