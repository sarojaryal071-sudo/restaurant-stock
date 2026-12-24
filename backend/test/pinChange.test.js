'use strict';
/** Temporary owner PIN must be replaced at first login.   node --test test/pinChange.test.js */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
let t = null, adminTok = null, rest = null;
test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup(); if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash) VALUES ('root', $1)`, [await hashPassword('correct horse battery')]);
  adminTok = (await t.call(null, 'POST', '/api/login', { username: 'root', pin: 'correct horse battery' })).body.token;
  rest = (await t.call(adminTok, 'POST', '/api/platform/restaurants', { name: 'Pin Cafe', ownerName: 'Pia' })).body.restaurant;
});
test.after(async () => { if (t) await t.close(); });
const login = (u, p) => t.call(null, 'POST', '/api/login', { username: u, pin: p });

test('temporary PIN login is flagged, everything else is blocked until a new PIN is saved', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const l = await login(rest.username, rest.temporaryPin);
  assert.strictEqual(l.body.ok, true); assert.strictEqual(l.body.mustChangePin, true);
  const tok = l.body.token;
  const blocked = await t.call(tok, 'GET', '/api/?action=loadStock');
  assert.strictEqual(blocked.body.code, 'PIN_CHANGE_REQUIRED');
  assert.strictEqual((await t.call(tok, 'GET', '/api/settings')).body.code, 'PIN_CHANGE_REQUIRED');
  assert.strictEqual((await t.call(tok, 'GET', '/api/health')).body.mustChangePin, true);
  // validation
  for (const newPin of ['123', '1234567', 'correct horse battery', rest.temporaryPin]) {
    assert.strictEqual((await t.call(tok, 'POST', '/api/change-pin', { currentPin: rest.temporaryPin, newPin })).body.ok, false, 'accepted ' + newPin);
  }
  assert.strictEqual((await t.call(tok, 'POST', '/api/change-pin', { currentPin: '000000', newPin: '482913' })).body.ok, false);   // wrong current
  assert.strictEqual((await t.call(tok, 'POST', '/api/change-pin', { currentPin: rest.temporaryPin, newPin: '482913' })).body.ok, true);
  assert.strictEqual((await t.call(tok, 'GET', '/api/?action=loadStock')).body.code, undefined);   // unblocked
  assert.strictEqual((await login(rest.username, rest.temporaryPin)).body.ok, false);              // old PIN is dead
  const again = await login(rest.username, '482913');
  assert.strictEqual(again.body.ok, true); assert.strictEqual(again.body.mustChangePin, undefined);
});

test('reset owner PIN forces the change again; other users are never flagged', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await t.call(adminTok, 'POST', `/api/platform/restaurants/${rest.id}/reset-owner-pin`, {});
  assert.strictEqual((await login(rest.username, r.body.temporaryPin)).body.mustChangePin, true);
  assert.strictEqual((await login('owner@alpha', '1234')).body.mustChangePin, undefined);
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/?action=loadStock')).body.code, undefined);
});
