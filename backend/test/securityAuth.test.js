'use strict';
/**
 * Security: authentication, sessions, headers, error hygiene, staff escalation.
 * Runs the real app against a throwaway schema (helpers/tenants.js). Synthetic users only.
 *   node --test test/securityAuth.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { setup } = require('./helpers/tenants');

let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });
test.beforeEach(() => { require('../src/loginGuard').reset(); });

const login = (username, pin, headers = {}) => fetch(t.base + '/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ username, pin })
}).then(async (r) => ({ status: r.status, headers: r.headers, body: await r.json() }));
const pwOf = async (username) => (await t.db.query(`SELECT password_hash FROM users WHERE username = $1`, [username])).rows[0].password_hash;

test('SEC-A1 brute force: 5 wrong PINs lock that user+IP, the right PIN is refused while locked, other users are unaffected', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const ip = { 'X-Forwarded-For': '203.0.113.7' };
  for (let i = 0; i < 5; i++) {
    const r = await login('owner@alpha', '000' + i, ip);
    assert.strictEqual(r.body.code, 'INVALID_PIN');
  }
  const locked = await login('owner@alpha', '1234', ip);       // correct PIN, but locked
  assert.strictEqual(locked.status, 429);
  assert.strictEqual(locked.body.code, 'TOO_MANY_ATTEMPTS');
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
  // Shared restaurant Wi-Fi: the same IP can still sign in as someone else.
  const other = await login('owner@bravo', '1234', ip);
  assert.strictEqual(other.body.ok, true);
});

test('SEC-A2 brute force: one IP cannot walk many usernames (per-IP cap) and per-user cap holds across IPs', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const g = require('../src/loginGuard');
  for (let i = 0; i < 60; i++) g.recordFailure('user' + i, '198.51.100.9');
  assert.ok(g.blockedFor('someone-new', '198.51.100.9') > 0, 'IP cap');
  for (let i = 0; i < 30; i++) g.recordFailure('owner@alpha', '10.0.0.' + i);
  assert.ok(g.blockedFor('owner@alpha', '10.9.9.9') > 0, 'user cap across IPs');
  assert.strictEqual(g.blockedFor('owner@bravo', '10.9.9.9'), 0);
});

test('SEC-A3 a spoofed first X-Forwarded-For entry does not dodge the limiter (last entry is the proxy-appended one)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (let i = 0; i < 5; i++) await login('owner@alpha', '999' + i, { 'X-Forwarded-For': `1.1.1.${i}, 203.0.113.50` });
  const r = await login('owner@alpha', '1234', { 'X-Forwarded-For': '8.8.8.8, 203.0.113.50' });
  assert.strictEqual(r.status, 429);
});

test('SEC-A4 no user enumeration: unknown user and wrong PIN give the identical response', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await login('nobody@nowhere', '1234');
  const b = await login('owner@alpha', '9999');
  assert.deepStrictEqual(a.body, b.body);
  assert.strictEqual(a.status, b.status);
});

test('SEC-A5 type confusion on login is a clean refusal, not a 500', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const body of [{ username: { $ne: '' }, pin: '1234' }, { username: 'owner@alpha', pin: ['1234'] }, { username: ['a'], pin: { a: 1 } }, { username: 'x'.repeat(5000), pin: '1' }, {}]) {
    const r = await fetch(t.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(r.status < 500, JSON.stringify(body).slice(0, 40) + ' -> ' + r.status);
    const j = await r.json(); assert.strictEqual(j.ok, false);
  }
});

test('SEC-A6 PINs are stored as salted scrypt after a change; the legacy sha256 hash still logs in and is upgraded', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const before = await pwOf('owner@alpha');
  assert.match(before, /^[0-9a-f]{64}$/, 'fixture starts with the legacy format');
  const r = await login('owner@alpha', '1234');
  assert.strictEqual(r.body.ok, true);
  await new Promise((res) => setTimeout(res, 400));            // the upgrade runs after the response
  const after = await pwOf('owner@alpha');
  assert.match(after, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
  assert.ok(!after.includes(crypto.createHash('sha256').update('1234').digest('hex')));
  assert.strictEqual((await login('owner@alpha', '1234')).body.ok, true, 'still logs in with the upgraded hash');
  // Two users with the same PIN no longer share a hash (per-user salt).
  const role = (await t.call(t.A.token, 'POST', '/api/roles', { name: 'Floor' })).body.role.id;
  await t.call(t.A.token, 'POST', '/api/staff', { name: 'Same One', pin: '4242', roleId: role });
  await t.call(t.A.token, 'POST', '/api/staff', { name: 'Same Two', pin: '4242', roleId: role });
  const hs = (await t.db.query(`SELECT password_hash FROM users WHERE name LIKE 'Same %'`)).rows.map((x) => x.password_hash);
  assert.strictEqual(hs.length, 2); assert.notStrictEqual(hs[0], hs[1]);
  hs.forEach((h) => assert.match(h, /^scrypt\$/));
});

test('SEC-A7 failed logins are audited without the PIN', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await login('owner@alpha', '31337');
  await new Promise((res) => setTimeout(res, 200));
  const r = await t.db.query(`SELECT details FROM logs WHERE action = 'LOGIN_FAILED' ORDER BY timestamp DESC LIMIT 5`);
  assert.ok(r.rows.length >= 1);
  r.rows.forEach((x) => assert.ok(!/31337/.test(x.details)));
});

test('SEC-A8 sessions: bearer header works, garbage and "none" tokens do not, logout revokes', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const who = await fetch(t.base + '/api/serving-units', { headers: { Authorization: 'Bearer ' + t.A.token } });
  assert.strictEqual((await who.json()).ok, true);
  const none = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + Buffer.from('{"userId":"x"}').toString('base64url') + '.';
  for (const tok of [none, '', 'null', "' OR 1=1 --", t.A.token + 'x', t.A.token.toUpperCase()]) {
    const r = await fetch(t.base + '/api/staff', { headers: { Authorization: 'Bearer ' + tok } });
    assert.ok([401, 403].includes(r.status) || (await r.json()).ok === false, 'accepted ' + tok.slice(0, 12));
  }
  const tok = await t.auth.createSession(t.A.uid, t.A.rid);
  assert.strictEqual((await t.call(tok, 'GET', '/api/staff')).ok, true);
  await t.call(tok, 'POST', '/api/logout', {});
  assert.strictEqual((await t.call(tok, 'GET', '/api/staff')).ok, false, 'token dead after logout');
});

test('SEC-A9 changing a PIN signs out the other devices but keeps this one', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const mine = await t.auth.createSession(t.A.uid, t.A.rid);
  const stolen = await t.auth.createSession(t.A.uid, t.A.rid);
  const r = await t.call(mine, 'POST', '/api/change-pin', { currentPin: '1234', newPin: '5937' });
  assert.strictEqual(r.ok, true, JSON.stringify(r.body));
  t.auth.clearAllAuthCaches();
  assert.strictEqual((await t.call(stolen, 'GET', '/api/staff')).ok, false, 'old session revoked');
  assert.strictEqual((await t.call(mine, 'GET', '/api/staff')).ok, true, 'current session kept');
  // wrong current PIN is refused and throttled
  for (let i = 0; i < 6; i++) await t.call(mine, 'POST', '/api/change-pin', { currentPin: '0000', newPin: '2846' });
  assert.strictEqual((await t.call(mine, 'POST', '/api/change-pin', { currentPin: '5937', newPin: '8264' })).status, 429);
});

test('SEC-D1 security headers on every API answer, no stack/SQL in errors, no X-Powered-By', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await fetch(t.base + '/api/ping');
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(r.headers.get('referrer-policy'), 'no-referrer');
  assert.strictEqual(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(r.headers.get('cache-control'), /no-store/);
  assert.ok(!r.headers.get('x-powered-by'));
  const bad = await fetch(t.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":' });
  assert.strictEqual(bad.status, 400);
  assert.ok(!/SyntaxError|at \w+ \(|node_modules/.test(await bad.text()));
});

test('SEC-D2 CORS: foreign origin gets no allow header and a 403 (not a 500); production drops localhost origins', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await fetch(t.base + '/api/ping', { headers: { Origin: 'https://evil.example' } });
  assert.strictEqual(r.status, 403);
  assert.ok(!r.headers.get('access-control-allow-origin'));
  const sec = require('../src/middleware/security');
  const old = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try { assert.ok(!sec.allowedOrigins().some((o) => /localhost|127\.0\.0\.1/.test(o))); } finally { process.env.NODE_ENV = old; }
});

test('SEC-D3 production 500s never carry the internal message', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const sec = require('../src/middleware/security');
  const old = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try {
    let sent = null;
    const res = { statusCode: 200, locals: {}, json(b) { sent = b; return this; } };
    sec.hideServerErrors({}, res, () => {});
    res.statusCode = 500; res.json({ ok: false, code: 'SERVER_ERROR', error: 'relation "users" does not exist at /srv/app/db.js' });
    assert.strictEqual(sent.error, sec.GENERIC_500);
  } finally { process.env.NODE_ENV = old; }
});

test('SEC-F1 staff escalation: a non-manager with staff permission cannot create, edit, delete or reset a Manager', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  t.A.token = await t.auth.createSession(t.A.uid, t.A.rid);   // earlier tests revoked the shared owner token on purpose
  // A role that holds every "staff" switch but is not the Manager role.
  const roleRes = await t.call(t.A.token, 'POST', '/api/roles', { name: 'HR Lead' });
  const roleId = roleRes.body.role.id;
  const perms = (await t.call(t.A.token, 'GET', '/api/roles/' + roleId + '/permissions')).body;
  const p = perms.permissions || {};
  p.staff = Object.fromEntries(Object.keys(p.staff || { view: 1, create: 1, edit: 1, delete: 1 }).map((k) => [k, true]));
  await t.call(t.A.token, 'PUT', '/api/roles/' + roleId + '/permissions', { permissions: p });
  const hr = await t.call(t.A.token, 'POST', '/api/staff', { name: 'Hr Person', pin: '2468', roleId });
  assert.strictEqual(hr.ok, true, JSON.stringify(hr.body));
  const hrTok = await t.auth.createSession(hr.body.user.id, t.A.rid);
  t.auth.clearAllAuthCaches();
  const mgrRole = (await t.db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND is_system = TRUE`, [t.A.rid])).rows[0].id;
  const before = await pwOf('owner@alpha');

  const reset = await t.call(hrTok, 'PATCH', '/api/staff/' + t.A.uid, { pin: '1111' });
  assert.strictEqual(reset.ok, false); assert.ok(['FORBIDDEN', 'OWNER_PROTECTED'].includes(reset.body.code), reset.body.code);
  const promote = await t.call(hrTok, 'PATCH', '/api/staff/' + hr.body.user.id, { roleId: mgrRole });
  assert.strictEqual(promote.ok, false);
  const create = await t.call(hrTok, 'POST', '/api/staff', { name: 'Evil Mgr', pin: '1357', roleId: mgrRole });
  assert.strictEqual(create.ok, false); assert.strictEqual(create.body.code, 'FORBIDDEN');
  const del = await t.call(hrTok, 'DELETE', '/api/staff/' + t.A.uid, {});
  assert.strictEqual(del.ok, false);
  assert.strictEqual(await pwOf('owner@alpha'), before, 'owner PIN untouched');
  // The Manager can still do all of it (no behaviour change for real owners).
  const ok = await t.call(t.A.token, 'POST', '/api/staff', { name: 'Second Mgr', pin: '1357', roleId: mgrRole });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok.body));
});

test('SEC-F2 resetting a staff PIN or deactivating them ends their sessions at once', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  t.A.token = await t.auth.createSession(t.A.uid, t.A.rid);
  const role = (await t.call(t.A.token, 'POST', '/api/roles', { name: 'Cleaner' })).body.role.id;
  const s = (await t.call(t.A.token, 'POST', '/api/staff', { name: 'Temp Worker', pin: '8642', roleId: role })).body.user;
  const tok = await t.auth.createSession(s.id, t.A.rid);
  await t.call(t.A.token, 'PATCH', '/api/staff/' + s.id, { pin: '7531' });
  assert.strictEqual((await t.db.query(`SELECT 1 FROM sessions WHERE user_id = $1`, [s.id])).rows.length, 0);
  t.auth.clearAllAuthCaches();
  assert.strictEqual((await t.call(tok, 'GET', '/api/serving-units')).ok, false);   // requireAuth-only route
});

test('SEC-A15 a session token in the query string, the body or the socket auth payload is refused (header only)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const tok = await t.auth.createSession(t.A.uid, t.A.rid); t.auth.clearAllAuthCaches();
  const ok = await fetch(t.base + '/api/serving-units', { headers: { Authorization: 'Bearer ' + tok } });
  assert.strictEqual((await ok.json()).ok, true, 'header works');
  const q = await fetch(t.base + '/api/serving-units?token=' + tok);
  assert.strictEqual((await q.json()).ok, false, 'query token accepted');
  const b = await fetch(t.base + '/api/serving-units', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x', token: tok }) });
  assert.strictEqual((await b.json()).ok, false, 'body token accepted');
  for (const h of ['Basic ' + tok, 'Bearer', 'Bearer  ', tok, 'bearer ' + tok + ' extra']) {
    const r = await fetch(t.base + '/api/serving-units', { headers: { Authorization: h } });
    assert.strictEqual((await r.json()).ok, false, 'accepted header form ' + h.slice(0, 12));
  }
  // logout with a body/query token must not revoke anything either
  await fetch(t.base + '/api/logout?token=' + tok, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tok }) });
  assert.strictEqual((await t.call(tok, 'GET', '/api/serving-units')).ok, true);
  // socket: token inside `auth` is not read
  const { io } = require('socket.io-client');
  require('../src/support/hub').attach(t.server, { cors: { origin: true } });
  const res = await new Promise((resolve) => {
    const s = io(t.base, { auth: { kind: 'restaurant', token: tok }, reconnection: false, transports: ['websocket'], timeout: 3000 });
    s.on('connect', () => { s.close(); resolve('connected'); });
    s.on('connect_error', (e) => { s.close(); resolve(e.message); });
    setTimeout(() => { s.close(); resolve('timeout'); }, 4000).unref();
  });
  assert.notStrictEqual(res, 'connected');
});
