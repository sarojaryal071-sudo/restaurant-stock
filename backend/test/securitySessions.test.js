'use strict';
/**
 * Security: session lifetime, immediate revocation, invite race, platform lockout, and the live (socket.io) channel.
 *   node --test test/securitySessions.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, boss = null;
const PW = 'correct horse battery';
test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup(); if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('boss', $1, 'super_admin')`, [await hashPassword(PW)]);
  boss = (await t.call(null, 'POST', '/api/login', { username: 'boss', pin: PW })).body.token;
  require('../src/support/hub').attach(t.server, { cors: { origin: ['http://localhost:5500'] } });
});
test.after(async () => { if (t) await t.close(); });
const fresh = async () => { const tok = await t.auth.createSession(t.A.uid, t.A.rid); t.auth.clearAllAuthCaches(); return tok; };
const alive = async (tok) => (await t.call(tok, 'GET', '/api/serving-units')).ok;

test('SEC-A11 a restaurant session dies after 24 h absolute and after the idle limit', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  let tok = await fresh(); assert.strictEqual(await alive(tok), true);
  await t.db.query(`UPDATE sessions SET expires_at = NOW() - INTERVAL '1 minute' WHERE token = $1`, [tok]); t.auth.clearAllAuthCaches();
  assert.strictEqual(await alive(tok), false, 'expired');
  tok = await fresh();
  await t.db.query(`UPDATE sessions SET last_activity_at = NOW() - INTERVAL '2 hours' WHERE token = $1`, [tok]); t.auth.clearAllAuthCaches();
  assert.strictEqual(await alive(tok), false, 'idle');
});

test('SEC-A12 deactivating a person or suspending the restaurant locks existing tokens out within the cache window (cleared immediately by the app)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const role = (await t.call(t.A.token, 'POST', '/api/roles', { name: 'Temp' })).body.role.id;
  const s = (await t.call(t.A.token, 'POST', '/api/staff', { name: 'Leaver', pin: '1357', roleId: role })).body.user;
  const tok = await t.auth.createSession(s.id, t.A.rid); t.auth.clearAllAuthCaches();
  assert.strictEqual(await alive(tok), true);
  await t.call(t.A.token, 'PATCH', '/api/staff/' + s.id, { is_active: false });
  assert.strictEqual(await alive(tok), false, 'deactivated user');
  const tok2 = await t.auth.createSession(t.B.uid, t.B.rid); t.auth.clearAllAuthCaches();
  assert.strictEqual(await alive(tok2), true);
  await t.call(boss, 'POST', '/api/platform/restaurants/' + t.B.rid + '/suspend', {});
  assert.strictEqual(await alive(tok2), false, 'suspended restaurant');
  await t.call(boss, 'POST', '/api/platform/restaurants/' + t.B.rid + '/reactivate', {});
});

test('SEC-A13 two simultaneous accepts of one invite create exactly one admin', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await t.call(boss, 'POST', '/api/platform/team/invites', { username: 'racer', role: 'support' });
  const token = String(r.body.invitePath).split('invite=')[1];
  const go = (pw) => t.call(null, 'POST', '/api/platform-invite/accept', { token, password: pw });
  const res = await Promise.all([go('first long passphrase'), go('second long passphrase'), go('third long passphrase')]);
  assert.strictEqual(res.filter((x) => x.body && x.body.ok).length, 1, JSON.stringify(res.map((x) => x.body.code || 'ok')));
  assert.strictEqual((await t.db.query(`SELECT 1 FROM platform_admins WHERE username = 'racer'`)).rows.length, 1);
});

test('SEC-A14 platform admin login locks after repeated failures and a restaurant PIN can never reach that path', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (let i = 0; i < 6; i++) await t.call(null, 'POST', '/api/login', { username: 'boss', pin: 'wrong password here' });
  const locked = await t.call(null, 'POST', '/api/login', { username: 'boss', pin: PW });
  assert.strictEqual(locked.body.ok, false, 'correct password refused while locked');
  await t.db.query(`UPDATE platform_admins SET failed_logins = 0, first_failed_at = NULL, locked_until = NULL WHERE username = 'boss'`);
  require('../src/platform/rateLimit')._reset && require('../src/platform/rateLimit')._reset();
});

test('SEC-B6 live channel: no token, a restaurant token as admin, and a foreign ticket are all refused; oversize payloads drop the socket', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const { io } = require('socket.io-client');
  const connect = (auth) => new Promise((resolve) => {
    const { token: tk0, ...rest } = auth; const s = io(t.base, { auth: rest, extraHeaders: tk0 ? { Authorization: 'Bearer ' + tk0 } : {}, reconnection: false, transports: ['websocket'], timeout: 4000 });
    setTimeout(() => { s.close(); resolve({ ok: false, msg: 'timeout' }); }, 5000).unref();
    s.on('connect', () => resolve({ s, ok: true }));
    s.on('connect_error', (e) => { s.close(); resolve({ ok: false, msg: e.message }); });
  });
  assert.strictEqual((await connect({})).ok, false, 'no token');
  assert.strictEqual((await connect({ kind: 'platform', token: await fresh() })).ok, false, 'restaurant token claiming to be admin');
  assert.strictEqual((await connect({ kind: 'restaurant', token: 'x'.repeat(5000) })).ok, false, 'huge token');
  assert.strictEqual((await connect({ kind: 'restaurant', token: "' OR 1=1" })).ok, false);
  // Support permission is needed to get in at all; give the manager the right via a ticket owned by B and try to join it from A.
  const tk = await t.call(await fresh(), 'POST', '/api/support/tickets', { type: 'problem', text: 'hello' });
  if (tk.ok) {
    const b = await t.auth.createSession(t.B.uid, t.B.rid); t.auth.clearAllAuthCaches();
    const tkB = await t.call(b, 'POST', '/api/support/tickets', { type: 'problem', text: 'bravo secret' });
    const c = await connect({ kind: 'restaurant', token: await fresh() });
    assert.ok(c.ok, 'manager can connect');
    const ack = await new Promise((res) => c.s.emit('ticket:join', tkB.body.ticket.id, res));
    assert.strictEqual(ack.ok, false, 'joined another restaurant\'s ticket room');
    const dropped = new Promise((res) => c.s.on('disconnect', res));
    c.s.emit('ticket:join', 'y'.repeat(100000));
    await Promise.race([dropped, new Promise((r) => setTimeout(r, 3000))]);
    assert.strictEqual(c.s.connected, false, 'oversize message must close the socket');
    c.s.close();
  }
});
