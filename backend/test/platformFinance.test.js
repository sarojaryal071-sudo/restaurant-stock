'use strict';
/**
 * Platform finance (the platform owner's own billing).
 *   node --test test/platformFinance.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, tok = {}, cId = null;
const PASSWORD = 'correct horse battery';
const P = (p) => '/api/platform' + p;
const today = new Date().toISOString().slice(0, 10);
const ym = today.slice(0, 7);
const prev = (n) => { const [y, m] = ym.split('-').map(Number); const k = y * 12 + (m - 1) - n; return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`; };
const plusDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
const get = (who, p) => t.call(tok[who], 'GET', P(p));
const post = (who, p, b) => t.call(tok[who], 'POST', P(p), b || {});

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
  cId = t.uuid();
  await t.db.query(`INSERT INTO restaurants (id, name, restaurant_code) VALUES ($1, 'Charlie', 'charlie')`, [cId]);
  // restaurant sales / staff / recipe data that must never show up in finance payloads
  await t.db.query(`UPDATE users SET name = 'Hidden Staffperson Zorp' WHERE id = $1`, [t.A.uid]);
});
test.after(async () => { if (t) await t.close(); });

test('money helper: equal split always sums exactly', () => {
  const { splitEqually } = require('../src/platform/finance.service');
  for (const [total, n] of [[10000, 3], [10001, 3], [1, 3], [0, 4], [99999, 7], [5, 1]]) {
    const parts = splitEqually(total, n);
    assert.strictEqual(parts.length, n);
    assert.strictEqual(parts.reduce((a, b) => a + b, 0), total, `${total}/${n}`);
    assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
  }
  assert.deepStrictEqual(splitEqually(100, 0), []);
});

test('permissions: finance and super admin yes, support no, anonymous no', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const gets = ['/finance/summary', '/finance/trend', '/finance/restaurants', '/finance/invoices', '/finance/expenses'];
  for (const g of gets) {
    assert.strictEqual((await get('boss', g)).status, 200, g);
    assert.strictEqual((await get('money', g)).status, 200, g);
    assert.strictEqual((await get('helper', g)).status, 403, g);
    assert.strictEqual((await t.call(null, 'GET', P(g))).status, 401, g);
  }
  for (const [m, p] of [['POST', '/finance/invoices/generate'], ['POST', '/finance/expenses'], ['PATCH', `/finance/restaurants/${t.A.rid}/fee`]]) {
    assert.strictEqual((await t.call(tok.helper, m, P(p), {})).status, 403, p);
    assert.notStrictEqual((await t.call(tok.money, m, P(p), {})).status, 403, p);
  }
  // finance may not reach support/audit/settings; support may not reach finance
  for (const g of ['/audit', '/team', '/support/tickets', '/errors', '/health', '/dashboard']) assert.strictEqual((await get('money', g)).status, 403, g);
  assert.strictEqual((await t.call(tok.money, 'POST', P(`/restaurants/${t.A.rid}/suspend`), {})).status, 403);
});

test('empty state: zeros, no invented numbers', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const s = (await get('money', '/finance/summary')).body;
  assert.strictEqual(s.currency, 'EUR');
  for (const k of ['mrrCents', 'payingRestaurants', 'billedCents', 'collectedCents', 'outstandingCents', 'overdueCents', 'overdueCount', 'costsCents', 'marginCents']) assert.strictEqual(s[k], 0, k);
  assert.deepStrictEqual(s.has, { fees: false, invoices: false, expenses: false });
  const tr = (await get('money', '/finance/trend?months=12')).body;
  assert.strictEqual(tr.labels.length, 12);
  assert.strictEqual(tr.labels[11], ym);
  for (const k of ['billedCents', 'collectedCents', 'costsCents', 'marginCents', 'mrrCents']) assert.ok(tr[k].length === 12 && tr[k].every(x => x === 0), k);
});

test('fees: set, validate, clear; audit holds cents only', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const fee = (id, b) => t.call(tok.money, 'PATCH', P(`/finance/restaurants/${id}/fee`), b);
  assert.strictEqual((await fee(t.A.rid, { monthlyFeeCents: 12.5 })).body.code, 'BAD_AMOUNT');
  assert.strictEqual((await fee(t.A.rid, { monthlyFeeCents: -1 })).body.code, 'BAD_AMOUNT');
  assert.strictEqual((await fee(t.A.rid, { monthlyFeeCents: 5000, billingStartDate: '2026-02-30' })).body.code, 'BAD_DATE');
  assert.strictEqual((await fee(t.uuid(), { monthlyFeeCents: 5000 })).body.code, 'NOT_FOUND');
  assert.ok((await fee(t.A.rid, { monthlyFeeCents: 4900 })).body.ok);          // Alpha 49.00
  assert.ok((await fee(t.B.rid, { monthlyFeeCents: 9900 })).body.ok);          // Bravo 99.00
  assert.ok((await fee(cId, { monthlyFeeCents: 2500, billingStartDate: prev(1) + '-01' })).body.ok);   // Charlie 25.00
  const a = (await get('boss', '/audit?action=FEE_CHANGED')).body.rows;
  assert.strictEqual(a.length, 3);
  assert.deepStrictEqual(a.find(x => x.restaurant_id === t.A.rid).details, { from: { feeCents: null, start: null }, to: { feeCents: 4900, start: null } });
});

test('MRR counts active restaurants with a fee only; trial and suspended count zero', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  let s = (await get('money', '/finance/summary')).body;
  assert.strictEqual(s.mrrCents, 4900 + 9900 + 2500);
  assert.strictEqual(s.payingRestaurants, 3);
  assert.strictEqual(s.has.fees, true);
  await t.db.query(`UPDATE restaurants SET status = 'trial' WHERE id = $1`, [t.B.rid]);
  await t.db.query(`UPDATE restaurants SET status = 'suspended' WHERE id = $1`, [cId]);
  s = (await get('money', '/finance/summary')).body;
  assert.strictEqual(s.mrrCents, 4900); assert.strictEqual(s.payingRestaurants, 1);
  await t.db.query(`UPDATE restaurants SET status = 'active' WHERE id = ANY($1)`, [[t.B.rid, cId]]);
});

test('generate for month: one invoice per active restaurant with a fee, sequential numbers, due +14 days, idempotent', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`UPDATE restaurants SET status = 'trial' WHERE id = $1`, [cId]);
  assert.strictEqual((await post('money', '/finance/invoices/generate', { period: '2026-13' })).body.code, 'BAD_PERIOD');
  const g1 = (await post('money', '/finance/invoices/generate', { period: ym })).body;
  assert.deepStrictEqual([g1.createdCount, g1.skippedCount], [2, 0], 'trial restaurant is not billed');
  const g2 = (await post('money', '/finance/invoices/generate', { period: ym })).body;
  assert.deepStrictEqual([g2.createdCount, g2.skippedCount], [0, 2], 'second run creates nothing');
  const inv = (await get('money', '/finance/invoices')).body;
  assert.strictEqual(inv.total, 2);
  const yr = today.slice(0, 4);
  assert.deepStrictEqual(inv.invoices.map(i => i.invoiceNo).sort(), [`INV-${yr}-0001`, `INV-${yr}-0002`]);
  for (const i of inv.invoices) { assert.strictEqual(i.status, 'issued'); assert.strictEqual(i.issuedOn, today); assert.strictEqual(i.dueOn, plusDays(today, 14)); assert.strictEqual(i.period, ym); assert.ok(Number.isInteger(i.amountCents)); }
  assert.deepStrictEqual(inv.invoices.map(i => i.amountCents).sort((a, b) => a - b), [4900, 9900]);
  // the unique index also holds at the database level
  await assert.rejects(t.db.query(`INSERT INTO platform_invoices (restaurant_id, period, invoice_no, amount_cents, issued_on, due_on) VALUES ($1,$2,'X-1',1,$3,$3)`, [t.A.rid, ym, today]));
  await t.db.query(`UPDATE restaurants SET status = 'active' WHERE id = $1`, [cId]);
  const g3 = (await post('money', '/finance/invoices/generate', { period: ym })).body;
  assert.deepStrictEqual([g3.createdCount, g3.skippedCount], [1, 2]);
  const a = (await get('boss', '/audit?action=INVOICES_GENERATED')).body.rows;
  assert.strictEqual(a.length, 3);
});

test('summary math: billed, outstanding, overdue is derived (never stored), collected by paid_on', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  let s = (await get('money', '/finance/summary')).body;
  assert.strictEqual(s.billedCents, 4900 + 9900 + 2500);
  assert.strictEqual(s.outstandingCents, 17300); assert.strictEqual(s.outstandingCount, 3);
  assert.strictEqual(s.overdueCents, 0); assert.strictEqual(s.overdueCount, 0);
  // make Bravo's invoice overdue by moving the due date: nothing else changes
  await t.db.query(`UPDATE platform_invoices SET due_on = $2 WHERE restaurant_id = $1`, [t.B.rid, plusDays(today, -1)]);
  s = (await get('money', '/finance/summary')).body;
  assert.strictEqual(s.overdueCents, 9900); assert.strictEqual(s.overdueCount, 1);
  assert.strictEqual((await t.db.query(`SELECT count(*)::int n FROM platform_invoices WHERE status = 'overdue'`)).rows[0].n, 0, 'overdue is not a stored status');
  const od = (await get('money', '/finance/invoices?status=overdue')).body;
  assert.strictEqual(od.total, 1); assert.strictEqual(od.invoices[0].status, 'overdue');
  assert.strictEqual((await get('money', '/finance/invoices?status=issued')).body.total, 2);
  // pay Alpha today, Bravo on a date in the previous month
  const list = (await get('money', '/finance/invoices')).body.invoices;
  const A = list.find(i => i.restaurantId === t.A.rid), B = list.find(i => i.restaurantId === t.B.rid), C = list.find(i => i.restaurantId === cId);
  assert.strictEqual((await post('money', `/finance/invoices/${A.id}/pay`, { paidOn: plusDays(today, 3) })).body.code, 'BAD_DATE', 'not in the future');
  assert.ok((await post('money', `/finance/invoices/${A.id}/pay`, {})).body.ok);
  assert.strictEqual((await post('money', `/finance/invoices/${A.id}/pay`, {})).body.code, 'ALREADY_PAID');
  assert.ok((await post('money', `/finance/invoices/${B.id}/pay`, { paidOn: prev(1) + '-15' })).body.ok);
  assert.strictEqual((await post('money', `/finance/invoices/${A.id}/void`)).body.code, 'PAID');
  assert.ok((await post('money', `/finance/invoices/${C.id}/void`)).body.ok);
  assert.strictEqual((await post('money', `/finance/invoices/${C.id}/pay`, {})).body.code, 'VOID');
  s = (await get('money', '/finance/summary')).body;
  assert.strictEqual(s.collectedCents, 4900, 'only payments dated this month');
  assert.strictEqual(s.outstandingCents, 0); assert.strictEqual(s.billedCents, 4900 + 9900, 'void is not billed');
  const prevS = (await get('money', `/finance/summary?month=${prev(1)}`)).body;
  assert.strictEqual(prevS.collectedCents, 9900);
  // a void invoice no longer blocks a new one for the same restaurant and month
  const again = (await post('money', '/finance/invoices/generate', { period: ym })).body;
  assert.deepStrictEqual([again.createdCount, again.skippedCount], [1, 2]);
  assert.ok((await t.call(tok.money, 'PATCH', P(`/finance/invoices/${A.id}`), { note: 'Paid by bank transfer' })).body.ok);
  assert.strictEqual((await get('money', '/finance/invoices')).body.invoices.find(i => i.id === A.id).note, 'Paid by bank transfer');
});

test('expenses: one-off, monthly with an end date, validation, totals, margin and equal cost split', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const exp = (b) => post('money', '/finance/expenses', b);
  assert.strictEqual((await exp({ spentOn: today, category: 'cheese', amountCents: 100 })).body.code, 'BAD_CATEGORY');
  assert.strictEqual((await exp({ spentOn: today, category: 'hosting', amountCents: 0 })).body.code, 'BAD_AMOUNT');
  assert.strictEqual((await exp({ spentOn: today, category: 'hosting', amountCents: 99.5 })).body.code, 'BAD_AMOUNT');
  assert.strictEqual((await exp({ spentOn: today, category: 'hosting', amountCents: 100, recurring: 'monthly', endOn: plusDays(today, -5) })).body.code, 'BAD_DATE');
  const host = (await exp({ spentOn: prev(2) + '-10', category: 'hosting', description: 'Render hosting', amountCents: 2500, recurring: 'monthly' })).body.expense;
  const old = (await exp({ spentOn: prev(3) + '-05', category: 'tools', description: 'Old tool', amountCents: 1000, recurring: 'monthly', endOn: prev(2) + '-20' })).body.expense;
  const once = (await exp({ spentOn: today, category: 'domain', description: 'Domain', amountCents: 1501 })).body.expense;
  const month = (await get('money', '/finance/expenses')).body;
  assert.strictEqual(month.monthTotalCents, 2500 + 1501, 'hosting recurs, old tool ended, domain once');
  assert.deepStrictEqual(month.expenses.map(e => e.category).sort(), ['domain', 'hosting']);
  assert.strictEqual((await get('money', `/finance/expenses?month=${prev(2)}`)).body.monthTotalCents, 2500 + 1000);
  assert.strictEqual((await get('money', `/finance/expenses?month=${prev(1)}`)).body.monthTotalCents, 2500);
  assert.strictEqual((await get('money', `/finance/expenses?month=${prev(4)}`)).body.monthTotalCents, 0);
  const tr = (await get('money', '/finance/trend?months=6')).body;
  assert.deepStrictEqual(tr.costsCents.slice(-4), [1000, 3500, 2500, 4001]);
  assert.strictEqual(tr.marginCents[5], 4900 - 4001);
  const s = (await get('money', '/finance/summary')).body;
  assert.strictEqual(s.costsCents, 4001); assert.strictEqual(s.marginCents, 4900 - 4001);
  // per restaurant: costs split across the 3 active restaurants, parts sum to the cost exactly
  const tbl = (await get('money', '/finance/restaurants')).body;
  assert.strictEqual(tbl.estimate, true); assert.ok(/estimate/i.test(tbl.estimateNote));
  assert.strictEqual(tbl.restaurants.reduce((a, r) => a + r.estCostShareCents, 0), 4001);
  assert.deepStrictEqual(tbl.restaurants.map(r => r.estCostShareCents).sort(), [1333, 1334, 1334]);
  const alpha = tbl.restaurants.find(r => r.id === t.A.rid);
  assert.strictEqual(alpha.collectedMonthCents, 4900); assert.strictEqual(alpha.estMarginCents, 4900 - alpha.estCostShareCents);
  assert.strictEqual(alpha.lastInvoice.period, ym); assert.strictEqual(alpha.lastInvoice.status, 'paid');
  assert.strictEqual(tbl.restaurants.find(r => r.id === t.B.rid).collected12mCents, 9900);
  assert.ok((await t.call(tok.money, 'PATCH', P('/finance/expenses/' + once.id), { spentOn: today, category: 'domain', amountCents: 2000 })).body.ok);
  assert.strictEqual((await get('money', '/finance/expenses')).body.monthTotalCents, 4500);
  assert.ok((await t.call(tok.money, 'DELETE', P('/finance/expenses/' + once.id))).body.ok);
  assert.strictEqual((await t.call(tok.money, 'DELETE', P('/finance/expenses/' + once.id))).body.code, 'NOT_FOUND');
  assert.strictEqual((await get('money', '/finance/expenses')).body.monthTotalCents, 2500);
  const au = (await get('boss', '/audit')).body.rows.filter(r => /^EXPENSE_/.test(r.action));
  assert.ok(au.length >= 5);
  assert.ok(!JSON.stringify(au).includes('Render hosting') && !JSON.stringify(au).includes('Old tool'), 'audit has no free text');
  assert.ok(host.id && old.id);
});

test('finance payloads carry no restaurant sales, prices, recipes or staff data', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const paths = ['/finance/summary', '/finance/trend', '/finance/restaurants', '/finance/invoices', '/finance/expenses'];
  const bad = /price|sale|recipe|staff|owner|password|email|phone|wage|salary|stock|item|ingredient|pos/i;
  const keys = (o, acc = []) => { if (Array.isArray(o)) o.forEach(x => keys(x, acc)); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { acc.push(k); keys(v, acc); } return acc; };
  for (const p of paths) {
    const body = (await get('money', p)).body;
    const offending = keys(body).filter(k => bad.test(k));
    assert.deepStrictEqual(offending, [], p);
    const text = JSON.stringify(body);
    assert.ok(!text.includes('Zorp') && !text.includes('owner@'), p + ' leaks staff data');
  }
});

test('invoices: pagination and restaurant / period filters', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const one = (await get('money', `/finance/invoices?restaurantId=${t.A.rid}`)).body;
  assert.ok(one.invoices.length >= 1 && one.invoices.every(i => i.restaurantId === t.A.rid));
  const pg = (await get('money', '/finance/invoices?pageSize=2&page=2')).body;
  assert.strictEqual(pg.pageSize, 2); assert.ok(pg.invoices.length <= 2 && pg.total >= 3);
  assert.strictEqual((await get('money', `/finance/invoices?from=${prev(5)}&to=${prev(4)}`)).body.total, 0);
  assert.strictEqual((await get('money', '/finance/invoices?from=bad')).body.code, 'BAD_PERIOD');
});
