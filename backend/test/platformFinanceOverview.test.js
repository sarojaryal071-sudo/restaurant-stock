'use strict';
/**
 * Finance Overview + Home summary (platform owner's own billing). Hand-computed fixtures (see the comments); money in integer cents.
 *   node --test test/platformFinanceOverview.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, tok = {}, R = {};
const PASSWORD = 'correct horse battery';
const P = (p) => '/api/platform' + p;
const get = (who, p) => t.call(tok[who], 'GET', P(p));
const today = new Date().toISOString().slice(0, 10);
const plusDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);
const yearAgo = (d) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCFullYear(x.getUTCFullYear() - 1); return x.toISOString().slice(0, 10); };
let invSeq = 0;

async function reset() {
  await t.db.query(`DELETE FROM platform_invoices`);
  await t.db.query(`DELETE FROM platform_expenses`);
  await t.db.query(`UPDATE restaurants SET monthly_fee_cents = NULL, billing_start_date = NULL`);
}
async function mkRest(name, code, fee, status = 'active') {
  const id = t.uuid();
  await t.db.query(`INSERT INTO restaurants (id, name, restaurant_code, status, monthly_fee_cents) VALUES ($1,$2,$3,$4,$5)`, [id, name, code, status, fee]);
  return id;
}
async function inv(rid, period, cents, status, { issued, due, paid } = {}) {
  await t.db.query(`INSERT INTO platform_invoices (restaurant_id, period, invoice_no, amount_cents, status, issued_on, due_on, paid_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [rid, period, 'T-' + (++invSeq), cents, status, issued || period + '-01', due || period + '-28', paid || null]);
}
async function exp(spent, cat, desc, cents, recurring = 'none', end = null) {
  await t.db.query(`INSERT INTO platform_expenses (spent_on, category, description, amount_cents, recurring, end_on) VALUES ($1,$2,$3,$4,$5,$6)`, [spent, cat, desc, cents, recurring, end]);
}

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  const h = await hashPassword(PASSWORD);
  for (const [u, role] of [['boss', 'super_admin'], ['helper', 'support'], ['money', 'finance']]) {
    await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ($1,$2,$3)`, [u, h, role]);
    tok[u] = (await t.call(null, 'POST', '/api/login', { username: u, pin: PASSWORD })).body.token;
  }
  await t.db.query(`UPDATE users SET name = 'Hidden Staffperson Zorp' WHERE id = $1`, [t.A.uid]);
});
test.after(async () => { if (t) await t.close(); });

test('FO-1 permissions: finance and super admin allowed, support 403, anonymous 401, restaurant token refused', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const g of ['/finance/overview', '/finance/summary-lite']) {
    assert.strictEqual((await get('boss', g)).status, 200, g);
    assert.strictEqual((await get('money', g)).status, 200, g);
    assert.strictEqual((await get('helper', g)).status, 403, g);
    assert.strictEqual((await t.call(null, 'GET', P(g))).status, 401, g);
    const r = await t.call(t.A.token, 'GET', P(g)); assert.ok([401, 403].includes(r.status), 'restaurant token refused ' + r.status);
  }
  // The platform API reports validation problems as ok:false with a code (existing convention).
  assert.strictEqual((await get('boss', '/finance/overview?month=2026-13')).body.code, 'BAD_PERIOD');
  assert.strictEqual((await get('boss', '/finance/overview?basis=bogus')).body.code, 'BAD_BASIS');
});

test('FO-2 empty database: zeros, empty lists, never an error (and a 12-month zero-filled series)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await reset();
  const r = await get('boss', '/finance/overview');
  assert.strictEqual(r.status, 200); const o = r.body;
  for (const k of ['mrrCents', 'invoicedCents', 'collectedCents', 'outstandingCents', 'overdueCents', 'expensesCents', 'marginCents', 'payingRestaurants']) assert.strictEqual(o[k], 0, k);
  assert.strictEqual(o.hasFees, false); assert.strictEqual(o.oldestOverdueDays, null);
  assert.deepStrictEqual(o.incomeByRestaurant, []); assert.deepStrictEqual(o.overdueInvoices, []); assert.deepStrictEqual(o.upcomingExpenses, []);
  assert.strictEqual(o.series.labels.length, 12);
  for (const k of ['collectedCents', 'invoicedCents', 'expensesCents', 'marginCents']) assert.deepStrictEqual(o.series[k], Array(12).fill(0), k);
  assert.strictEqual(o.deltas.collected.changePct, null);
  const l = await get('boss', '/finance/summary-lite');
  assert.strictEqual(l.status, 200); assert.strictEqual(l.body.mrrCents, 0); assert.deepStrictEqual(l.body.series.collectedCents, Array(6).fill(0));
});

test('FO-3 sums on a hand-computed fixture: paid / unpaid / overdue / month boundaries, spread and cash bases, cent rounding, deltas, zero-fill', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await reset();
  // Restaurants: A 4900, B 2900, C 1999 (all active), D active without a fee, S suspended with a fee (must not count towards MRR).
  const A = t.A.rid, B = t.B.rid;
  await t.db.query(`UPDATE restaurants SET monthly_fee_cents = 4900, status = 'active' WHERE id = $1`, [A]);
  await t.db.query(`UPDATE restaurants SET monthly_fee_cents = 2900, status = 'active' WHERE id = $1`, [B]);
  const C = await mkRest('Charlie', 'charlie', 1999), D = await mkRest('Delta', 'delta', null);
  await mkRest('Sleepy', 'sleepy', 5000, 'suspended');
  // MRR = 4900 + 2900 + 1999 = 9799; paying 3; active = A, B, C, D (+ E..H below) .
  const E = await mkRest('Echo', 'echo', null), F = await mkRest('Foxtrot', 'foxtrot', null), G = await mkRest('Golf', 'golf', null), H = await mkRest('Hotel', 'hotel', null);
  const M = '2026-06';
  // June 2026 invoices: A 4900 paid 06-10; B 2900 issued, overdue (due 06-30); C 1999 paid 07-02 (paid AFTER June, so not collected in June).
  await inv(A, '2026-06', 4900, 'paid', { paid: '2026-06-10' });
  await inv(B, '2026-06', 2900, 'issued', { due: '2026-06-30' });
  await inv(C, '2026-06', 1999, 'paid', { paid: '2026-07-02' });
  // May 2026: A 4900 paid 05-12; B 2900 paid 06-03 (a May invoice paid in June counts as June income).
  await inv(A, '2026-05', 4900, 'paid', { paid: '2026-05-12' });
  await inv(B, '2026-05', 2900, 'paid', { paid: '2026-06-03' });
  await inv(C, '2026-04', 1999, 'void');                                                       // void: ignored everywhere
  await inv(C, '2099-01', 1000, 'issued', { due: '2099-02-01' });                              // issued, not overdue
  // small paid invoices for the "top 5 + Others" split (window: paid 2025-07-01 .. 2026-06-30)
  await inv(E, '2026-01', 800, 'paid', { paid: '2026-01-20' });
  await inv(F, '2026-01', 700, 'paid', { paid: '2026-01-20' });
  await inv(G, '2026-01', 600, 'paid', { paid: '2026-01-20' });
  await inv(H, '2026-01', 500, 'paid', { paid: '2026-01-20' });
  // Expenses: yearly 10000 from 2026-03-15; monthly 5000 from 2026-01-05; one-off 700 on 2026-06-20; quarterly 3000 from 2026-04-01.
  await exp('2026-03-15', 'domain', 'Domain yearly', 10000, 'yearly');
  await exp('2026-01-05', 'hosting', 'Hosting', 5000, 'monthly');
  await exp('2026-06-20', 'tools', 'One-off tool', 700);
  await exp('2026-04-01', 'database', 'Database quarterly', 3000, 'quarterly');

  const s = (await get('boss', `/finance/overview?month=${M}&basis=spread`)).body;
  // June, spread: yearly k=3 -> 10000/12 = 833 rem 4, cycle index 3 < 4 so 834; monthly 5000; one-off 700; quarterly 3000/3 = 1000  => 7534.
  assert.strictEqual(s.mrrCents, 9799); assert.strictEqual(s.payingRestaurants, 3);
  assert.strictEqual(s.activeRestaurants, 8, 'A B C D E F G H (the suspended one is not active)');
  assert.strictEqual(s.invoicedCents, 4900 + 2900 + 1999, 'invoiced = invoices of period June (void excluded)');
  assert.strictEqual(s.collectedCents, 4900 + 2900, 'collected = paid in June by paid date');
  assert.strictEqual(s.outstandingCents, 2900 + 1000); assert.strictEqual(s.overdueCents, 2900); assert.strictEqual(s.overdueCount, 1);
  assert.strictEqual(s.oldestOverdueDays, daysBetween('2026-06-30', today));
  assert.strictEqual(s.expensesCents, 834 + 5000 + 700 + 1000);
  assert.strictEqual(s.marginCents, 7800 - 7534);
  assert.strictEqual(s.hasFees, true);
  // May (previous month), spread: yearly k=2 -> 834; monthly 5000; quarterly k=1 -> 1000 => 6834. Collected May 4900 (A paid 05-12). Invoiced May 4900 + 2900.
  assert.strictEqual(s.previous.month, '2026-05');
  assert.strictEqual(s.previous.collectedCents, 4900); assert.strictEqual(s.previous.invoicedCents, 7800);
  assert.strictEqual(s.previous.expensesCents, 6834); assert.strictEqual(s.previous.marginCents, 4900 - 6834);
  assert.strictEqual(s.deltas.collected.changeCents, 7800 - 4900); assert.strictEqual(s.deltas.collected.changePct, 59.2);
  assert.strictEqual(s.deltas.expenses.changeCents, 7534 - 6834);
  assert.strictEqual(s.deltas.margin.changeCents, 266 - (-1934)); assert.strictEqual(s.deltas.margin.changePct, 113.8);
  assert.strictEqual(s.deltas.mrr.changeCents, 0, 'MRR uses today\'s fees for both months (no fee history is kept)');
  // 12-month series ending June 2026: 2025-07 .. 2026-06, zero-filled
  assert.deepStrictEqual(s.series.labels, ['2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
  assert.deepStrictEqual(s.series.collectedCents, [0, 0, 0, 0, 0, 0, 2600, 0, 0, 0, 4900, 7800], 'Jan = 800+700+600+500');
  assert.deepStrictEqual(s.series.invoicedCents, [0, 0, 0, 0, 0, 0, 2600, 0, 0, 0, 7800, 9799]);
  assert.strictEqual(s.series.expensesCents[11], 7534); assert.strictEqual(s.series.expensesCents[10], 6834);
  assert.strictEqual(s.series.expensesCents[0], 0, 'before the first expense');
  assert.strictEqual(s.series.expensesCents[6], 5000, 'Jan 2026: only the monthly hosting');
  assert.ok(s.series.marginCents.every((v, i) => v === s.series.collectedCents[i] - s.series.expensesCents[i]));
  // income by restaurant, last 12 months: A 9800, B 2900, E 800, F 700, G 600, then Others (H 500); C paid in July is outside the window
  assert.deepStrictEqual(s.incomeByRestaurant.map((x) => [x.name, x.cents]), [['Alpha', 9800], ['Bravo', 2900], ['Echo', 800], ['Foxtrot', 700], ['Golf', 600], ['Others', 500]]);
  // most overdue invoices
  assert.strictEqual(s.overdueInvoices.length, 1); assert.strictEqual(s.overdueInvoices[0].amountCents, 2900); assert.strictEqual(s.overdueInvoices[0].restaurant, 'Bravo');
  assert.strictEqual(s.overdueInvoices[0].daysOverdue, daysBetween('2026-06-30', today)); assert.ok(s.overdueInvoices[0].id && s.overdueInvoices[0].invoiceNo);

  // cash basis: yearly only in its charge month (March) -> 0 in June; monthly 5000; one-off 700; quarterly only in April/July -> 0  => 5700.
  const c = (await get('money', `/finance/overview?month=${M}&basis=cash`)).body;
  assert.strictEqual(c.expensesCents, 5700); assert.strictEqual(c.marginCents, 7800 - 5700);
  assert.strictEqual(c.previous.expensesCents, 5000); assert.strictEqual(c.deltas.margin.changeCents, 2100 - (-100));
  assert.strictEqual(c.series.expensesCents[8], 10000 + 5000, 'March 2026 cash: yearly charge + monthly');
  // the cost basis never changes income figures
  assert.strictEqual(c.collectedCents, s.collectedCents); assert.strictEqual(c.mrrCents, s.mrrCents);
  // the lite summary uses the same building blocks for the current month
  const nowYm = today.slice(0, 7);
  await inv(A, nowYm, 123, 'paid', { paid: today, issued: today, due: plusDays(today, 14) }).catch(() => {});
  const l = (await get('boss', '/finance/summary-lite')).body;
  assert.strictEqual(l.month, nowYm); assert.strictEqual(l.mrrCents, 9799); assert.strictEqual(l.series.labels.length, 6); assert.strictEqual(l.series.labels[5], nowYm);
  const cur = (await get('boss', `/finance/overview?month=${nowYm}`)).body;
  assert.strictEqual(l.collectedCents, cur.collectedCents); assert.strictEqual(l.outstandingCents, cur.outstandingCents); assert.strictEqual(l.marginCents, cur.marginCents);
  assert.strictEqual(l.series.collectedCents[5], cur.collectedCents);
  // top 5 overdue are ordered oldest first and capped at 5
  for (let i = 0; i < 6; i++) { const r = await mkRest('Late' + i, 'late' + i, null); await inv(r, '2026-0' + (i + 1), 100 + i, 'issued', { due: '2026-0' + (i + 1) + '-15' }); }
  const od = (await get('boss', `/finance/overview?month=${M}`)).body.overdueInvoices;
  assert.strictEqual(od.length, 5); assert.ok(od[0].daysOverdue >= od[4].daysOverdue); assert.strictEqual(od[0].restaurant, 'Late0');
});

test('FO-4 upcoming expenses: recurring charges due in the next 30 days only, ended and one-off ones excluded, day clamped to month length', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await reset();
  await exp(yearAgo(plusDays(today, 12)), 'domain', 'Yearly in 12 days', 12000, 'yearly');
  await exp(yearAgo(plusDays(today, 45)), 'tools', 'Yearly in 45 days', 9000, 'yearly');
  await exp(plusDays(today, -400), 'hosting', 'Ended monthly', 500, 'monthly', plusDays(today, -40));
  await exp(plusDays(today, 5), 'other', 'One-off soon (not recurring)', 777);
  await exp(yearAgo(plusDays(today, 3)), 'database', 'Yearly in 3 days', 4000, 'yearly');
  const u = (await get('boss', '/finance/overview')).body.upcomingExpenses;
  assert.deepStrictEqual(u.map((x) => [x.description, x.dueOn, x.amountCents]), [['Yearly in 3 days', plusDays(today, 3), 4000], ['Yearly in 12 days', plusDays(today, 12), 12000]]);
  const { nextCharge } = require('../src/platform/finance.service');
  assert.strictEqual(nextCharge('2026-01-31', 1, null, new Date('2026-02-10T00:00:00Z')).toISOString().slice(0, 10), '2026-02-28');
  assert.strictEqual(nextCharge('2026-01-31', 1, null, new Date('2026-04-10T00:00:00Z')).toISOString().slice(0, 10), '2026-04-30');
  assert.strictEqual(nextCharge('2026-01-31', 1, '2026-03-01', new Date('2026-04-10T00:00:00Z')), null, 'ended');
});

test('FO-5 no sales, price, recipe or staff data in any response (restaurant names and amounts only)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const g of ['/finance/overview', '/finance/overview?month=2026-06&basis=cash', '/finance/summary-lite']) {
    const raw = JSON.stringify((await get('boss', g)).body).toLowerCase();
    for (const bad of ['zorp', 'sales', 'price', 'recipe', 'staff', 'username', 'password', 'item', 'stock', 'quantity']) assert.ok(!raw.includes(bad), g + ' contains ' + bad);
  }
  const o = (await get('boss', '/finance/overview')).body;
  const keys = new Set(); const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.keys(v).forEach((k) => { keys.add(k); walk(v[k]); }); }; walk(o);
  assert.ok([...keys].every((k) => !/sale|price|recipe|staff|user|pin/i.test(k)), [...keys].join());
});
