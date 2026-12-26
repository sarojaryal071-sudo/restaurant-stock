'use strict';
/**
 * International readiness, Part D: registration with country-derived time zone and currency, the POS answer,
 * currency in the approve dialog, and platform-admin-only currency change with a warning.
 *   node --test test/internationalOnboarding.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, boss = null;
const PW = 'sunny harbour kettle', ADMINPW = 'correct horse battery';
const P = (p) => '/api/platform' + p;
let seq = 0;
async function apply(over) {
  seq++;
  const body = { fullName: 'Ida Intl ' + seq, email: `ida${seq}@example.test`, venueName: 'Intl Venue ' + seq, country: 'US', city: 'Austin', posSystem: 'none', venueType: 'bar',
    username: `ida${seq}@intl${seq}`, password: PW, acceptTerms: true, ...(over || {}) };
  const r = await t.call(null, 'POST', '/api/onboarding/register', body);
  const q = r.body.ok ? (await t.db.query(`SELECT o.id, o.restaurant_id, o.pos_system, rs.timezone, rs.currency, rs.country FROM onboarding_requests o JOIN restaurants rs ON rs.id = o.restaurant_id WHERE lower(o.email) = $1`, [body.email])).rows[0] : null;
  return { r, row: q };
}

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup(); if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('boss', $1, 'super_admin')`, [await hashPassword(ADMINPW)]);
  boss = (await t.call(null, 'POST', '/api/login', { username: 'boss', pin: ADMINPW })).body.token;
});
test.after(async () => { if (t) await t.close(); });

test('IO-1 a US applicant gets USD and a zone of that country; the default zone is used when none is sent', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply();
  assert.strictEqual(a.r.body.ok, true, JSON.stringify(a.r.body));
  assert.deepStrictEqual({ tz: a.row.timezone, cur: a.row.currency, c: a.row.country }, { tz: 'America/New_York', cur: 'USD', c: 'US' });
  const b = await apply({ timezone: 'America/Los_Angeles', currency: 'usd' });
  assert.strictEqual(b.row.timezone, 'America/Los_Angeles'); assert.strictEqual(b.row.currency, 'USD');
  const c = await apply({ country: 'JP' });
  assert.deepStrictEqual({ tz: c.row.timezone, cur: c.row.currency }, { tz: 'Asia/Tokyo', cur: 'JPY' });
});

test('IO-2 a zone from another country, a bad zone and a bad currency are refused; nothing is created', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const before = (await t.db.query(`SELECT COUNT(*)::int n FROM restaurants`)).rows[0].n;
  for (const over of [{ timezone: 'Europe/Helsinki' }, { timezone: 'Mars/Base' }, { country: 'IN', timezone: 'America/New_York' }, { currency: 'EURO' }, { currency: 'XXQ' }, { currency: '12$' }]) {
    const a = await apply(over);
    assert.strictEqual(a.r.body.ok, false, JSON.stringify(over));
  }
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM restaurants`)).rows[0].n, before);
});

test('IO-3 POS answer: Flatpay, None, Other + text are stored as readable labels; Other without text is refused', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual((await apply({ posSystem: 'flatpay' })).row.pos_system, 'Flatpay');
  assert.strictEqual((await apply({ posSystem: 'none' })).row.pos_system, 'None');
  assert.strictEqual((await apply({ posSystem: 'other', posOther: 'Lightspeed' })).row.pos_system, 'Other: Lightspeed');
  assert.strictEqual((await apply({ posSystem: 'other', posOther: '  ' })).r.body.ok, false);
  assert.strictEqual((await apply({ posSystem: 'other' })).r.body.ok, false);
  assert.strictEqual((await apply({ posSystem: '' })).r.body.ok, false);
});

test('IO-4 admin detail shows country, city, zone and currency; approve can edit all of them, including currency', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply({ country: 'GB', city: 'Leeds' });
  const d = (await t.call(boss, 'GET', P(`/onboarding/${a.row.id}`))).body.request;
  assert.deepStrictEqual({ c: d.country, city: d.city, tz: d.timezone, cur: d.currency }, { c: 'GB', city: 'Leeds', tz: 'Europe/London', cur: 'GBP' });
  const bad = await t.call(boss, 'POST', P(`/onboarding/${a.row.id}/approve`), { currency: 'ZZZZ' });
  assert.strictEqual(bad.body.ok, false);
  const r = await t.call(boss, 'POST', P(`/onboarding/${a.row.id}/approve`), { country: 'IE', timezone: 'Europe/Dublin', currency: 'EUR' });
  assert.strictEqual(r.body.ok, true, JSON.stringify(r.body));
  const row = (await t.db.query(`SELECT country, timezone, currency, status FROM restaurants WHERE id = $1`, [a.row.restaurant_id])).rows[0];
  assert.deepStrictEqual(row, { country: 'IE', timezone: 'Europe/Dublin', currency: 'EUR', status: 'trial' });
  // Changing only the country re-defaults the currency unless one is given.
  const b = await apply({ country: 'GB' });
  await t.call(boss, 'POST', P(`/onboarding/${b.row.id}/approve`), { country: 'JP', timezone: 'Asia/Tokyo' });
  assert.strictEqual((await t.db.query(`SELECT currency FROM restaurants WHERE id = $1`, [b.row.restaurant_id])).rows[0].currency, 'JPY');
});

test('IO-5 changing the currency of a live restaurant needs a platform admin and an explicit confirmation; it is audited', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply({ country: 'FI' });
  await t.call(boss, 'POST', P(`/onboarding/${a.row.id}/approve`), {});
  const id = a.row.restaurant_id;
  assert.ok([401, 403].includes((await t.call(t.A.token, 'PATCH', P(`/restaurants/${id}`), { currency: 'USD' })).status), 'a restaurant user cannot');
  const warn = await t.call(boss, 'PATCH', P(`/restaurants/${id}`), { currency: 'USD' });
  assert.strictEqual(warn.body.ok, false); assert.strictEqual(warn.body.code, 'CONFIRM_REQUIRED');
  assert.match(warn.body.error, /shown in the new currency without conversion/);
  assert.strictEqual((await t.db.query(`SELECT currency FROM restaurants WHERE id = $1`, [id])).rows[0].currency, 'EUR', 'nothing changed without the confirmation');
  assert.strictEqual((await t.call(boss, 'PATCH', P(`/restaurants/${id}`), { currency: 'NOPE', confirmCurrencyChange: true })).body.ok, false);
  const ok = await t.call(boss, 'PATCH', P(`/restaurants/${id}`), { currency: 'usd', confirmCurrencyChange: true });
  assert.strictEqual(ok.body.ok, true, JSON.stringify(ok.body));
  assert.strictEqual((await t.db.query(`SELECT currency FROM restaurants WHERE id = $1`, [id])).rows[0].currency, 'USD');
  // Saving other fields with the same currency does not ask again.
  assert.strictEqual((await t.call(boss, 'PATCH', P(`/restaurants/${id}`), { currency: 'USD', posType: 'Square' })).body.ok, true);
  const log = (await t.db.query(`SELECT details FROM platform_audit_log WHERE action = 'RESTAURANT_UPDATED' AND details::text LIKE '%currencyFrom%' ORDER BY created_at DESC LIMIT 1`)).rows[0];
  assert.ok(log, 'the currency change is audited with its old and new value');
  assert.strictEqual(log.details.currencyFrom, 'EUR'); assert.strictEqual(log.details.currencyTo, 'USD');
});

test('IO-6 the restaurant app receives the restaurant currency and zone at login', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply({ country: 'JP' });
  await t.call(boss, 'POST', P(`/onboarding/${a.row.id}/approve`), {});
  const login = await t.call(null, 'POST', '/api/login', { username: `ida${seq}@intl${seq}`, pin: PW });
  assert.strictEqual(login.body.restaurant.currency, 'JPY'); assert.strictEqual(login.body.restaurant.timezone, 'Asia/Tokyo');
});
