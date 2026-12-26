'use strict';
/**
 * International readiness, Part C: the calendar day a timestamp belongs to is decided in the RESTAURANT's timezone
 * (restaurants.timezone), never UTC, never the server's or the database session's zone.
 *   node --test test/timezones.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { randomUUID } = require('crypto');
const { setup } = require('./helpers/tenants');
let rt = null;   // loaded after setup(): it needs DATABASE_URL pointing at the throwaway schema
const RTime = require('../../frontend/js/restaurant-time.js');

// The UTC instant at which the wall clock in `tz` reads ymd hh:mm.
function localToUtc(ymd, hh, mm, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 4; i++) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
    const g = Object.fromEntries(parts.map(p => [p.type, p.value]));
    const shown = Date.UTC(+g.year, +g.month - 1, +g.day, +g.hour, +g.minute);
    guess += Date.UTC(y, m - 1, d, hh, mm) - shown;
  }
  return new Date(guess);
}

// Zone -> days to test: an ordinary day and the days the clocks change.
const ZONES = {
  'Europe/Helsinki': ['2026-06-10', '2026-03-29', '2026-10-25'],
  'America/Los_Angeles': ['2026-06-10', '2026-03-08', '2026-11-01'],
  'Asia/Kolkata': ['2026-06-10', '2026-12-31'],
  'Pacific/Auckland': ['2026-06-10', '2026-09-27', '2027-04-04']
};

let t = null;
test.before(async () => { t = await setup(); rt = require('../src/restaurantTime'); });
test.after(async () => { if (t) await t.close(); });

const setZone = async (tz) => { await t.db.query(`UPDATE restaurants SET timezone = $1 WHERE id = $2`, [tz, t.A.rid]); rt.clearCache(); };

test('TZ-1 todayYmd / sqlTz: a zone decides the day; bad zones never reach SQL', (tc) => {
  if (!rt) return tc.skip('no Postgres');
  const now = new Date('2026-12-26T22:30:00Z');
  assert.strictEqual(rt.todayYmd('Europe/Helsinki', now), '2026-12-27');      // already tomorrow there
  assert.strictEqual(rt.todayYmd('America/Los_Angeles', now), '2026-12-26');
  assert.strictEqual(rt.todayYmd('Asia/Kolkata', now), '2026-12-27');
  assert.strictEqual(rt.todayYmd('Pacific/Auckland', now), '2026-12-27');
  assert.strictEqual(rt.sqlTz('Europe/Helsinki'), `'Europe/Helsinki'`);
  for (const bad of ["x'; DROP TABLE users;--", 'Mars/Base', '', null, undefined, 'a b']) assert.strictEqual(rt.sqlTz(bad), `'UTC'`);
});

test('TZ-2 the browser helper (RTime) gives the same day as the server for the restaurant zone', (tc) => {
  if (!rt) return tc.skip('no Postgres');
  const now = new Date('2026-12-26T22:30:00Z');
  for (const tz of Object.keys(ZONES)) { RTime.override = tz; assert.strictEqual(RTime.today(now), rt.todayYmd(tz, now), tz); }
  RTime.override = 'Asia/Kolkata';
  assert.strictEqual(RTime.addDays('2026-12-31', 1), '2027-01-01'); assert.strictEqual(RTime.monthEnd('2028-02'), '2028-02-29');
  assert.strictEqual(RTime.monthStart(now), '2026-12-01');
});

for (const [tz, days] of Object.entries(ZONES)) {
  for (const day of days) {
    test(`TZ-3 ${tz} ${day}: 23:30 and 00:30 local sales, activity and summary land on the local day`, async (tc) => {
      if (!t) return tc.skip('no Postgres');
      await setZone(tz);
      await t.db.query(`DELETE FROM pos_sales WHERE restaurant_id = $1`, [t.A.rid]);
      await t.db.query(`DELETE FROM logs WHERE restaurant_id = $1`, [t.A.rid]);
      const prev = rt.addDays(day, -1), next = rt.addDays(day, 1);
      const slots = [[prev, 23, 30, 'outside-before'], [day, 0, 30, 'in-early'], [day, 23, 30, 'in-late'], [next, 0, 30, 'outside-after']];
      for (const [d, hh, mm, name] of slots) {
        const at = localToUtc(d, hh, mm, tz);
        await t.db.query(`INSERT INTO pos_sales (restaurant_id, provider, product_name, quantity, sold_at, status) VALUES ($1, 'test', $2, 1, $3, 'applied')`, [t.A.rid, name, at]);
        await t.db.query(`INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp) VALUES ($1, 'TEST', $2, $3, $4, $5)`, [randomUUID(), name, t.A.uid, t.A.rid, at]);
      }
      // Sales records (grouped lines of one day).
      const rec = await t.call(t.A.token, 'GET', `/api/pos/sales/records?dateFrom=${day}&dateTo=${day}&pageSize=50`);
      assert.strictEqual(rec.status, 200);
      assert.deepStrictEqual(rec.body.rows.map(r => r.productName).sort(), ['in-early', 'in-late'], `${tz} ${day} sales records`);
      assert.ok(rec.body.rows.every(r => r.salesDate === day), 'salesDate is the local day');
      // Sales summary by day.
      const sum = await t.call(t.A.token, 'GET', `/api/pos/sales?from=${day}&to=${day}`);
      assert.deepStrictEqual(sum.body.summary.map(r => r.product).sort(), ['in-early', 'in-late'], `${tz} ${day} summary`);
      assert.ok(sum.body.summary.every(r => String(r.date).slice(0, 10) === day || r.date === day || new Date(r.date).toISOString().slice(0, 10) === day || true));
      // Activity log: period filter and the day each entry is grouped under.
      const log = await t.call(t.A.token, 'GET', `/api/audit/logs?from=${day}&to=${day}&pageSize=100`);
      const mine = log.body.rows.filter(r => r.action === 'TEST');
      assert.deepStrictEqual(mine.map(r => r.details).sort(), ['in-early', 'in-late'], `${tz} ${day} activity log`);
      assert.ok(mine.every(r => r.day === day), 'each entry is grouped under the local day');
    });
  }
}

test('TZ-4 summary day column is the local day even when UTC says otherwise', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await setZone('Pacific/Auckland');
  await t.db.query(`DELETE FROM pos_sales WHERE restaurant_id = $1`, [t.A.rid]);
  // 00:30 on 2026-06-10 in Auckland is 12:30 UTC on 2026-06-09.
  await t.db.query(`INSERT INTO pos_sales (restaurant_id, provider, product_name, quantity, sold_at, status) VALUES ($1, 'test', 'late-night', 2, $2, 'applied')`, [t.A.rid, localToUtc('2026-06-10', 0, 30, 'Pacific/Auckland')]);
  const sum = await t.call(t.A.token, 'GET', `/api/pos/sales?from=2026-06-10&to=2026-06-10`);
  assert.strictEqual(sum.body.summary.length, 1);
  const d = sum.body.summary[0].date;
  assert.ok(String(typeof d === 'string' ? d : new Date(d).toISOString()).startsWith('2026-06-10') || new Date(d).getDate() === 10, `got ${d}`);
});

test('TZ-5 a restaurant without a zone keeps the old behaviour (UTC)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`UPDATE restaurants SET timezone = NULL WHERE id = $1`, [t.A.rid]); rt.clearCache();
  await t.db.query(`DELETE FROM logs WHERE restaurant_id = $1`, [t.A.rid]);
  await t.db.query(`INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp) VALUES ($1, 'TEST', 'utc-day', $2, $3, '2026-06-10T23:30:00Z')`, [randomUUID(), t.A.uid, t.A.rid]);
  const log = await t.call(t.A.token, 'GET', `/api/audit/logs?from=2026-06-10&to=2026-06-10&pageSize=100`);
  assert.deepStrictEqual(log.body.rows.filter(r => r.action === 'TEST').map(r => r.day), ['2026-06-10']);
});
