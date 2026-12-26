'use strict';
/**
 * Onboarding A: owners may use a free password, staff keep PINs, login routes by account type without revealing names.
 *   node --test test/ownerPassword.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
const { assertPassword } = require('../src/credential');

let t = null;
const ADMIN_PW = 'correct horse battery';
const OWNER_PW = 'purple kettle window';   // 20 chars with spaces
const LONG_PW = 'abcdefghij1234';          // 14 chars, no spaces
const login = (username, pin, extra) => t.call(null, 'POST', '/api/login', { username, pin, ...(extra || {}) });

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const { hashPinSecure } = require('../src/pinHash');
  const h = await hashPinSecure(OWNER_PW);
  await t.db.query(`UPDATE users SET password_hash = $1, credential_type = 'password', is_owner = TRUE WHERE id = $2`, [h, t.A.uid]);
  const h14 = await hashPinSecure(LONG_PW);
  await t.db.query(`INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active, is_owner, credential_type) VALUES ($1,'Bravo Boss','boss@bravo','manager',$2,$3,TRUE,FALSE,'password')`, [t.uuid(), t.B.rid, h14]);
  await t.db.query(`INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active) VALUES ($1,'Staffer','staff@bravo','staff',$2,$3,TRUE)`, [t.uuid(), t.B.rid, await hashPinSecure('4821')]);
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('root', $1, 'super_admin')`, [await hashPassword(ADMIN_PW)]);
});
test.after(async () => { if (t) await t.close(); });

test('OP-1 policy: 10-128 chars, spaces allowed, common passwords rejected', () => {
  assert.throws(() => assertPassword('short'), (e) => e.code === 'WEAK_PASSWORD');
  assert.throws(() => assertPassword('x'.repeat(129)), (e) => e.code === 'VALIDATION_ERROR');
  assert.throws(() => assertPassword('password123'), (e) => e.code === 'WEAK_PASSWORD');
  assert.throws(() => assertPassword('Password 123'.replace(' ', '')), (e) => e.code === 'WEAK_PASSWORD');
  assert.throws(() => assertPassword('          '), (e) => e.code === 'WEAK_PASSWORD');
  assert.throws(() => assertPassword('aaaaaaaaaaaa'), (e) => e.code === 'WEAK_PASSWORD');
  assert.strictEqual(assertPassword('a sentence with spaces'), 'a sentence with spaces');
  assert.strictEqual(assertPassword('abcdefgh'.repeat(16)).length, 128);
});

test('OP-2 owner signs in with a 20-char password with spaces (kept exactly as typed)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await login('owner@alpha', OWNER_PW);
  assert.strictEqual(r.body.ok, true); assert.strictEqual(r.body.user.isOwner, true);
  assert.strictEqual((await login('owner@alpha', OWNER_PW + ' ')).body.ok, false, 'trailing space is part of the secret');
});

test('OP-3 owner with a 14-char password does NOT take the platform admin path', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await login('boss@bravo', LONG_PW);
  assert.strictEqual(r.body.ok, true); assert.notStrictEqual(r.body.kind, 'platform'); assert.ok(r.body.restaurant);
});

test('OP-4 staff PIN still works', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await login('staff@bravo', '4821');
  assert.strictEqual(r.body.ok, true);
});

test('OP-5 platform admin still signs in (kind platform)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await login('root', ADMIN_PW);
  assert.strictEqual(r.body.ok, true); assert.strictEqual(r.body.kind, 'platform'); assert.ok(r.body.token);
  assert.strictEqual((await login('root', 'wrong wrong wrong')).body.ok, false);
});

test('OP-6 unknown user, wrong secret and wrong admin password all answer identically', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await login('nobody@nowhere', 'whatever long secret 123');
  const b = await login('owner@alpha', 'whatever long secret 123');
  const c = await login('root', 'whatever long secret 123');
  const d = await login('staff@bravo', '9999');
  for (const x of [a, b, c, d]) assert.strictEqual(x.body.ok, false);
  const msg = (x) => x.body.error.replace(/ After 5 wrong tries.*/, '');
  assert.strictEqual(a.body.code, b.body.code); assert.strictEqual(b.body.code, c.body.code); assert.strictEqual(c.body.code, d.body.code);
  assert.strictEqual(msg(a), msg(b)); assert.strictEqual(msg(b), msg(c)); assert.strictEqual(msg(c), msg(d));
  assert.strictEqual(a.status, c.status);
});

test('OP-7 unknown and restaurant names are throttled alike; admin names keep their own silent lockout', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const codes = {};
  for (const name of ['ghost@nowhere', 'staff@bravo']) {
    let last;
    for (let i = 0; i < 7; i++) last = await login(name, 'wrong-secret-' + i);
    codes[name] = last.body.code + ':' + last.status;
  }
  const vals = Object.values(codes); assert.ok(vals.every((v) => v === vals[0]), JSON.stringify(codes));
  // Platform admin: unchanged behaviour (generic 200 answer, lockout handled by platform_admins, never the visible 429).
  let r; for (let i = 0; i < 7; i++) r = await login('root', 'wrong-secret-' + i);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.code, 'INVALID_PIN');
});

test('OP-8 owner switches PIN -> password in My account; staff cannot; weak refused', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const own = await t.db.query(`SELECT id FROM users WHERE username = 'owner@bravo'`);
  await t.db.query(`UPDATE users SET is_owner = TRUE WHERE id = $1`, [own.rows[0].id]);   // legacy PIN 1234
  const tok = await t.auth.createSession(t.B.uid, t.B.rid);
  const call = (b) => t.call(tok, 'POST', '/api/account/change-pin', b);
  assert.strictEqual((await call({ currentPin: '1234', newPassword: 'password123' })).body.code, 'WEAK_PASSWORD');
  assert.strictEqual((await call({ currentPin: '0000', newPassword: 'a fresh long passphrase' })).body.ok, false);
  const ok = await call({ currentPin: '1234', newPassword: 'a fresh long passphrase' });
  assert.strictEqual(ok.body.ok, true); assert.strictEqual(ok.body.credentialType, 'password');
  assert.strictEqual((await login('owner@bravo', 'a fresh long passphrase')).body.ok, true);
  assert.strictEqual((await login('owner@bravo', '1234')).body.ok, false);
  // staff may not
  const st = await t.db.query(`SELECT id FROM users WHERE username = 'staff@bravo'`);
  const stTok = await t.auth.createSession(st.rows[0].id, t.B.rid);
  const r = await t.call(stTok, 'POST', '/api/account/change-pin', { currentPin: '4821', newPassword: 'a fresh long passphrase' });
  assert.strictEqual(r.body.ok, false); assert.strictEqual(r.body.code, 'FORBIDDEN');
  // staff PIN rules unchanged
  assert.strictEqual((await t.call(stTok, 'POST', '/api/account/change-pin', { currentPin: '4821', newPin: '1234' })).body.code, 'WEAK_PIN');
});
