'use strict';
/**
 * Login / logout sequences: the repeated sign-in flows behind the "cannot log in again" report, plus the diagnostics
 * (LOGIN_FAILED reason codes, the gentle lockout hint, the minutes remaining). Throwaway schema only; synthetic users.
 *   node --test test/loginSequences.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null;
const PIN = '2846';
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });
const skip = (tc) => !t && (tc.skip('no Postgres'), true);

const mkUser = async (username, pin, { legacy = false, rid } = {}) => {
  const id = t.uuid(); rid = rid || t.A.rid;
  const role = (await t.db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND is_system = TRUE`, [rid])).rows[0].id;
  const pinHash = require('../src/pinHash');
  const hash = legacy ? pinHash.legacySha(pin) : await pinHash.hashPinSecure(pin);
  await t.db.query(`INSERT INTO users (id, name, username, role, role_id, restaurant_id, password_hash, is_active) VALUES ($1,'Synthetic','${username}','manager',$2,$3,$4,TRUE)`, [id, role, rid, hash]);
  return id;
};
const login = (username, pin, token) => t.call(token || null, 'POST', '/api/login', { username, pin });
const guard = () => require('../src/loginGuard');
const lastFailure = async (name) => (await t.db.query(`SELECT details FROM logs WHERE action = 'LOGIN_FAILED' AND details LIKE $1 ORDER BY timestamp DESC LIMIT 1`, ['%"' + name + '"%'])).rows[0];
const settle = () => new Promise((r) => setTimeout(r, 150));   // the audit write and the PIN upgrade are fire-and-forget

test('LGN-1 login, logout, login again: five times in a row, every attempt succeeds', async (tc) => {
  if (skip(tc)) return;
  await mkUser('seq1@alpha', PIN);
  let token = null;
  for (let i = 0; i < 5; i++) {
    // The login request carries no leftover token (the client drops it); even if a stale one were sent it must not matter.
    const r = await login('seq1@alpha', PIN, i % 2 ? 'stale-token-from-the-last-session' : null);
    assert.strictEqual(r.body.ok, true, 'attempt ' + (i + 1) + ': ' + JSON.stringify({ s: r.status, c: r.body && r.body.code }));
    assert.ok(r.body.token && r.body.token !== token, 'a new session token each time');
    token = r.body.token;
    assert.strictEqual((await t.call(token, 'GET', '/api/account/me')).body.ok, true);
    assert.strictEqual((await t.call(token, 'POST', '/api/logout')).body.ok, true);
    assert.strictEqual((await t.call(token, 'GET', '/api/account/me')).status, 401, 'the old token is dead after logout');
  }
});

test('LGN-2 logout request that fails or never arrives does not affect the next login', async (tc) => {
  if (skip(tc)) return;
  await mkUser('seq2@alpha', PIN);
  const first = await login('seq2@alpha', PIN);
  // No logout call at all (slow or lost): a fresh login still works, both sessions are independent.
  const second = await login('seq2@alpha', PIN);
  assert.strictEqual(second.body.ok, true);
  assert.notStrictEqual(first.body.token, second.body.token);
  assert.strictEqual((await t.call(first.body.token, 'GET', '/api/account/me')).body.ok, true, 'the earlier session is simply still valid until it expires');
  // Logging out with a garbage token is harmless and a following login works.
  await t.call('garbage', 'POST', '/api/logout');
  assert.strictEqual((await login('seq2@alpha', PIN)).body.ok, true);
});

test('LGN-3 a legacy (unsalted) PIN logs in, is upgraded once, and the very next login works too (also two at once)', async (tc) => {
  if (skip(tc)) return;
  const id = await mkUser('legacy1@alpha', PIN, { legacy: true });
  const hashOf = async () => (await t.db.query(`SELECT password_hash FROM users WHERE id = $1`, [id])).rows[0].password_hash;
  assert.match(await hashOf(), /^[0-9a-f]{64}$/);
  const a = await login('legacy1@alpha', PIN); assert.strictEqual(a.body.ok, true);
  await settle();
  assert.match(await hashOf(), /^scrypt\$/, 'upgraded after the first login');
  const b = await login('legacy1@alpha', PIN); assert.strictEqual(b.body.ok, true, 'the login right after the upgrade works');
  // Two logins started at the same moment on a fresh legacy user.
  const id2 = await mkUser('legacy2@alpha', PIN, { legacy: true });
  const both = await Promise.all([login('legacy2@alpha', PIN), login('legacy2@alpha', PIN), login('legacy2@alpha', PIN)]);
  both.forEach((r, i) => assert.strictEqual(r.body.ok, true, 'parallel login ' + (i + 1)));
  await settle();
  assert.match((await t.db.query(`SELECT password_hash FROM users WHERE id = $1`, [id2])).rows[0].password_hash, /^scrypt\$/);
  assert.strictEqual((await login('legacy2@alpha', PIN)).body.ok, true);
  // And the wrong PIN is still refused for a legacy row.
  await mkUser('legacy3@alpha', PIN, { legacy: true });
  assert.strictEqual((await login('legacy3@alpha', '9999')).body.ok, false);
  assert.strictEqual((await login('legacy3@alpha', PIN)).body.ok, true);
});

test('LGN-4 a wrong PIN once, then the right one: it works, and the success clears that name\'s failure count', async (tc) => {
  if (skip(tc)) return;
  guard().reset();
  await mkUser('wr1@alpha', PIN);
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 4; i++) assert.strictEqual((await login('wr1@alpha', '1111')).body.ok, false);   // 4 wrong (limit is 5)
    const ok = await login('wr1@alpha', PIN);
    assert.strictEqual(ok.body.ok, true, 'round ' + round + ': the right PIN still works after 4 wrong tries');
  }
  assert.strictEqual(guard().failuresFor('wr1@alpha', guard().ipOf({ headers: {}, ip: '::ffff:127.0.0.1' })) >= 0, true);
});

test('LGN-5 diagnostics: LOGIN_FAILED reason codes, the hint from the 3rd wrong try, locked message with minutes, nothing about the PIN', async (tc) => {
  if (skip(tc)) return;
  guard().reset();
  await mkUser('dg1@alpha', PIN);
  const r1 = await login('dg1@alpha', '1111'); const r2 = await login('dg1@alpha', '2222');
  assert.strictEqual(r1.body.error, 'The PIN you entered is incorrect.');
  assert.ok(!/locked/.test(r1.body.error) && !/locked/.test(r2.body.error), 'no hint before the 3rd wrong try');
  const r3 = await login('dg1@alpha', '3333');
  assert.match(r3.body.error, /After 5 wrong tries this name is locked for 15 minutes\./);
  // The same text for a name that does not exist: nothing reveals whether the username is real.
  const u1 = await login('ghost@alpha', '1111'), u2 = await login('ghost@alpha', '2222'), u3 = await login('ghost@alpha', '3333');
  assert.strictEqual(u1.body.error, r1.body.error); assert.strictEqual(u2.body.error, r2.body.error); assert.strictEqual(u3.body.error, r3.body.error);
  assert.strictEqual(u3.body.code, r3.body.code);
  await settle();
  assert.match((await lastFailure('dg1@alpha')).details, /\(reason: bad_pin\)/);
  assert.match((await lastFailure('ghost@alpha')).details, /\(reason: unknown_user\)/);
  await login('dg1@alpha', '4444'); await login('dg1@alpha', '5555');
  const locked = await login('dg1@alpha', PIN);                       // 5 wrong already: locked even for the right PIN
  assert.strictEqual(locked.status, 429); assert.strictEqual(locked.body.code, 'TOO_MANY_ATTEMPTS');
  assert.match(locked.body.error, /Try again in (1[0-5]|[1-9]) minute\(s\)\./);
  await settle();
  assert.match((await lastFailure('dg1@alpha')).details, /\(reason: locked\)/);
  const all = (await t.db.query(`SELECT details FROM logs WHERE action = 'LOGIN_FAILED'`)).rows.map((r) => r.details).join('\n');
  for (const secret of [PIN, '1111', '2222', '3333', '4444', '5555']) assert.ok(!all.includes(secret), 'no PIN in the audit log');
  guard().reset();
});

test('LGN-6 reset PIN flow: temporary PIN logs in, must be changed, then the new PIN logs in repeatedly', async (tc) => {
  if (skip(tc)) return;
  guard().reset();
  const id = await mkUser('rs1@alpha', PIN);
  assert.strictEqual((await t.call(t.A.token, 'PATCH', '/api/staff/' + id, { pin: '5821' })).body.ok, true);
  assert.strictEqual((await login('rs1@alpha', PIN)).body.ok, false, 'the old PIN stopped working');
  const tmp = await login('rs1@alpha', '5821');
  assert.strictEqual(tmp.body.ok, true); assert.strictEqual(tmp.body.mustChangePin, true);
  assert.strictEqual((await t.call(tmp.body.token, 'POST', '/api/account/change-pin', { currentPin: '5821', newPin: '9137' })).body.ok, true);
  await t.call(tmp.body.token, 'POST', '/api/logout');
  for (let i = 0; i < 3; i++) {
    const r = await login('rs1@alpha', '9137');
    assert.strictEqual(r.body.ok, true, 'login ' + (i + 1) + ' with the new PIN'); assert.strictEqual(r.body.mustChangePin, undefined);
    await t.call(r.body.token, 'POST', '/api/logout');
  }
  assert.strictEqual((await login('rs1@alpha', '5821')).body.ok, false, 'the temporary PIN is gone');
});

test('LGN-7 idle/expired session: the 401 is the only error and the next login works', async (tc) => {
  if (skip(tc)) return;
  await mkUser('ex1@alpha', PIN);
  const a = await login('ex1@alpha', PIN);
  await t.db.query(`UPDATE sessions SET last_activity_at = NOW() - INTERVAL '2 days' WHERE token = $1 OR id::text = $1`, [a.body.token]).catch(() => {});
  await t.db.query(`UPDATE sessions SET last_activity_at = NOW() - INTERVAL '2 days' WHERE user_id = (SELECT id FROM users WHERE username = 'ex1@alpha')`);
  t.auth.clearAllAuthCaches();
  const gone = await t.call(a.body.token, 'GET', '/api/account/me');
  assert.strictEqual(gone.status, 401);
  // A login request that still carries the dead token is not rejected because of it.
  const again = await login('ex1@alpha', PIN, a.body.token);
  assert.strictEqual(again.body.ok, true, JSON.stringify({ s: again.status, c: again.body && again.body.code }));
});

test('LGN-8 hostile login bodies stay a plain refusal', async (tc) => {
  if (skip(tc)) return;
  for (const body of [{ username: '<script>alert(1)</script>', pin: '1234' }, { username: 'a"b\'c', pin: '12\u00004' }, { username: 'x'.repeat(100000), pin: '1' }, { username: ['a'], pin: { x: 1 } }]) {
    const r = await t.call(null, 'POST', '/api/login', body);
    assert.ok(r.status < 500, 'no server error');
    assert.notStrictEqual(r.body && r.body.ok, true);
  }
});

test('LGN-9 a platform admin can sign in and out many times in a row: successes do not use up the per-name/per-address limiter', async (tc) => {
  if (skip(tc)) return;
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  const { hashPassword } = require('../src/platform/passwords');
  const PW = 'correct horse battery';
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('rep1', $1, 'super_admin')`, [await hashPassword(PW)]);
  for (let i = 0; i < 40; i++) {
    const r = await login('rep1', PW);
    assert.strictEqual(r.body.ok, true, 'sign-in ' + (i + 1) + ': ' + JSON.stringify(r.body && r.body.code));
  }
  // Wrong passwords still count and still get the same generic refusal.
  let refused = 0; for (let i = 0; i < 35; i++) { const r = await login('rep1', 'wrong wrong wrong wrong'); if (r.body.ok === false) refused++; }
  assert.strictEqual(refused, 35);
  assert.strictEqual((await login('rep1', PW)).body.ok, false, 'locked after repeated wrong passwords, even for the right one');
});
