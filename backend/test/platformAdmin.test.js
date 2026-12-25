'use strict';
/**
 * Platform admin foundation: separate login kind, session separation, lockout, restaurants CRUD, suspend,
 * owner PIN reset, audit log. Real app on a throwaway schema.   node --test test/platformAdmin.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, admin = null;
const PASSWORD = 'correct horse battery';

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash) VALUES ('root', $1)`, [await hashPassword(PASSWORD)]);
});
test.after(async () => { if (t) await t.close(); });

const login = (username, pin) => t.call(null, 'POST', '/api/login', { username, pin });
async function adminToken() {
  const r = await login('root', PASSWORD);
  assert.strictEqual(r.body.kind, 'platform');
  return r.body.token;
}

test('platform login uses the same endpoint and returns a platform session', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await login('root', PASSWORD);
  assert.strictEqual(r.body.ok, true); assert.strictEqual(r.body.kind, 'platform'); assert.ok(r.body.token);
  const me = await t.call(r.body.token, 'GET', '/api/platform/me');
  assert.strictEqual(me.body.admin.username, 'root');
});

test('unknown user and wrong password get the identical response', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const wrong = await login('root', 'wrong password here!');
  const unknown = await login('nobody', 'wrong password here!');
  assert.deepStrictEqual(wrong.body, unknown.body);
  assert.strictEqual(wrong.body.ok, false);
  // the same text a restaurant PIN failure gives
  const restaurantFail = await login('owner@alpha', '9999');
  assert.deepStrictEqual({ ...restaurantFail.body }, { ...wrong.body });
});

test('5 failures lock the account for 15 minutes, silently (correct password still fails)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (let i = 0; i < 5; i++) await login('root', 'definitely wrong ' + i);
  const r = await login('root', PASSWORD);
  assert.strictEqual(r.body.ok, false);
  await t.db.query(`UPDATE platform_admins SET failed_logins = 0, first_failed_at = NULL, locked_until = NULL WHERE username = 'root'`);
  assert.strictEqual((await login('root', PASSWORD)).body.ok, true);
});

test('session kinds are separated both ways', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const tok = await adminToken();
  const a = await t.call(t.A.token, 'GET', '/api/platform/restaurants');           // restaurant token on platform route
  assert.strictEqual(a.status, 401);
  const b = await t.call(tok, 'GET', '/api?action=loadStock');                      // platform token on restaurant route
  assert.strictEqual(b.status, 401);
  const c = await t.call(null, 'GET', '/api/platform/restaurants');
  assert.strictEqual(c.status, 401);
});

test('create restaurant: owner, roles, serving units, one-time PIN, audit without secrets', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const tok = await adminToken();
  const r = await t.call(tok, 'POST', '/api/platform/restaurants', { name: 'Gamma Bistro', country: 'FI', ownerName: 'Gina Owner', posType: 'Flatpay' });
  assert.strictEqual(r.body.ok, true, JSON.stringify(r.body));
  const { id, username, temporaryPin } = r.body.restaurant;
  assert.match(temporaryPin, /^\d{6}$/);
  const roles = await t.db.query(`SELECT name, is_system FROM roles WHERE restaurant_id = $1 ORDER BY name`, [id]);
  assert.deepStrictEqual(roles.rows.map(x => x.name), ['Manager', 'Staff']);
  const info = await t.db.query(`SELECT timezone, currency, country, status FROM restaurants WHERE id = $1`, [id]);
  assert.deepStrictEqual(info.rows[0], { timezone: 'Europe/Helsinki', currency: 'EUR', country: 'FI', status: 'active' });
  // the owner can log in with the temporary PIN and has manager rights
  const l = await login(username, temporaryPin);
  assert.strictEqual(l.body.mustChangePin, true);
  assert.strictEqual((await t.call(l.body.token, 'POST', '/api/change-pin', { currentPin: temporaryPin, newPin: '482913' })).body.ok, true);
  const changedPin = '482913';
  assert.strictEqual(l.body.ok, true, JSON.stringify(l.body));
  assert.strictEqual(l.body.user.role, 'manager');
  const stock = await t.call(l.body.token, 'GET', '/api?action=loadStock');
  assert.strictEqual(stock.body.ok, true);
  const units = await t.call(l.body.token, 'GET', '/api/serving-units');
  assert.ok(units.body.units.length >= 5);
  // audit holds the action but never the PIN
  const log = await t.db.query(`SELECT action, details::text AS d FROM platform_audit_log WHERE action = 'RESTAURANT_CREATED'`);
  assert.strictEqual(log.rows.length, 1);
  assert.ok(!log.rows[0].d.includes(temporaryPin));
  // another restaurant's data is not visible to the new owner
  const lists = await t.call(l.body.token, 'GET', '/api/staff');
  assert.ok(!JSON.stringify(lists.body).includes('Alpha Owner'));
  t.gamma = { id, username, pin: changedPin, token: l.body.token };
});

test('suspend ends sessions and blocks login with a clear message; reactivate restores', async (tc) => {
  if (!t || !t.gamma) return tc.skip('depends on create');
  const tok = await adminToken();
  assert.strictEqual((await t.call(t.gamma.token, 'GET', '/api?action=loadStock')).body.ok, true);
  const s = await t.call(tok, 'POST', `/api/platform/restaurants/${t.gamma.id}/suspend`, {});
  assert.strictEqual(s.body.ok, true);
  assert.strictEqual((await t.call(t.gamma.token, 'GET', '/api?action=loadStock')).status, 401);
  const l = await login(t.gamma.username, t.gamma.pin);
  assert.strictEqual(l.body.code, 'RESTAURANT_SUSPENDED');
  assert.match(l.body.error, /suspended/i);
  await t.call(tok, 'POST', `/api/platform/restaurants/${t.gamma.id}/reactivate`, {});
  assert.strictEqual((await login(t.gamma.username, t.gamma.pin)).body.ok, true);
});

test('reset owner PIN: old PIN stops working, new PIN is shown once', async (tc) => {
  if (!t || !t.gamma) return tc.skip('depends on create');
  const tok = await adminToken();
  const r = await t.call(tok, 'POST', `/api/platform/restaurants/${t.gamma.id}/reset-owner-pin`, {});
  assert.strictEqual(r.body.ok, true);
  assert.notStrictEqual(r.body.temporaryPin, t.gamma.pin);
  assert.strictEqual((await login(t.gamma.username, t.gamma.pin)).body.ok, false);
  assert.strictEqual((await login(t.gamma.username, r.body.temporaryPin)).body.ok, true);
  const log = await t.db.query(`SELECT details::text AS d FROM platform_audit_log WHERE action = 'OWNER_PIN_RESET'`);
  assert.ok(!log.rows[0].d.includes(r.body.temporaryPin));
});

test('list shows counts and dates only; detail strips POS credentials; presets editable', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const tok = await adminToken();
  const list = await t.call(tok, 'GET', '/api/platform/restaurants');
  const names = list.body.restaurants.map(x => x.name);
  assert.ok(names.includes('Alpha') && names.includes('Bravo'));
  for (const k of Object.keys(list.body.restaurants[0])) assert.ok(!/price|cost|amount|recipe|pin/i.test(k), 'unexpected field ' + k);
  const d = await t.call(tok, 'GET', '/api/platform/restaurants/' + t.A.rid);
  assert.ok(d.body.restaurant.settings && !('configuration' in (d.body.restaurant.settings.posIntegration || {})));
  const p = await t.call(tok, 'GET', '/api/platform/country-presets');
  const fi = p.body.presets.find(x => x.code === 'FI');
  assert.deepStrictEqual(fi.vatRates, []);
  assert.strictEqual((await t.call(tok, 'PUT', '/api/platform/country-presets', { code: 'SE', name: 'Sweden', timezone: 'Europe/Stockholm', currency: 'SEK', dateFormat: 'ymd', vatRates: [{ name: 'Standard', percent: 25 }] })).body.ok, true);
  assert.strictEqual((await t.call(tok, 'PUT', '/api/platform/country-presets', { code: 'XX', name: 'Bad', timezone: 'Mars/Base' })).body.ok, false);
  assert.strictEqual((await t.call(tok, 'DELETE', '/api/platform/country-presets/SE')).body.ok, true);
  const au = await t.call(tok, 'GET', '/api/platform/audit?limit=5');
  assert.ok(au.body.rows.length > 0 && au.body.actions.includes('ADMIN_LOGIN'));
});

test('SEC-A16 a platform token in the query string or body is refused (Authorization header only)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const login = await t.call(null, 'POST', '/api/login', { username: 'root', pin: 'correct horse battery' });
  const tok = login.body && login.body.token;
  if (!tok) return tc.skip('fixture login not available');
  assert.strictEqual((await fetch(t.base + '/api/platform/me', { headers: { Authorization: 'Bearer ' + tok } })).status, 200);
  assert.strictEqual((await fetch(t.base + '/api/platform/me?token=' + tok)).status, 401);
  const r = await fetch(t.base + '/api/platform/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tok }) });
  assert.ok(r.status === 401 || r.status === 404);
});
