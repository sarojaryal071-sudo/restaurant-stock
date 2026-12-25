'use strict';
/**
 * Platform admin two-factor sign-in (TOTP + recovery codes). Synthetic admins, throwaway schema.   node --test test/platformTwoFactor.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
const totp = require('../src/platform/totp');

const KEY = 'unit-test-key-' + 'k'.repeat(30);          // synthetic, >= 32 chars
const PW = 'correct horse battery';
let t = null, n = 0;
test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  process.env.PLATFORM_2FA_KEY = KEY;
  delete process.env.PLATFORM_REQUIRE_2FA;
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  const h = await hashPassword(PW);
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('root', $1, 'super_admin'), ('ops', $1, 'support'), ('amy', $1, 'super_admin'), ('bob', $1, 'super_admin'), ('cat', $1, 'super_admin'), ('dan', $1, 'super_admin'), ('eve', $1, 'super_admin')`, [h]);
});
test.after(async () => { delete process.env.PLATFORM_REQUIRE_2FA; if (t) await t.close(); });

// Raw fetch with a unique client address per call, so the (separate, tested elsewhere) per-IP login limiter never interferes.
async function req(method, path, body, token) {
  const res = await fetch(t.base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.' + (++n >> 8) + '.' + (n & 255), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  let j = null; try { j = await res.json(); } catch (e) { /* */ }
  return { status: res.status, body: j };
}
const login = (u, code, pw = PW) => req('POST', '/api/login', { username: u, pin: pw, ...(code !== undefined ? { code } : {}) });
const step = () => Math.floor(Date.now() / 1000 / 30);
const codeFor = (secret, d = 0) => totp.codeAt(secret, step() + d);
const row = async (u) => (await t.db.query(`SELECT * FROM platform_admins WHERE username = $1`, [u])).rows[0];
const auditActions = async (u) => (await t.db.query(`SELECT action FROM platform_audit_log WHERE admin_username = $1 OR details->>'username' = $1`, [u])).rows.map((r) => r.action);

// Signs in (no 2FA yet), enrols, returns { token, secret, recovery }.
async function enrol(u) {
  const l = await login(u); assert.strictEqual(l.body.ok, true);
  const b = await req('POST', '/api/platform/account/2fa/begin', { password: PW }, l.body.token);
  assert.strictEqual(b.body.ok, true, JSON.stringify(b.body));
  const e = await req('POST', '/api/platform/account/2fa/enable', { code: codeFor(b.body.secret) }, l.body.token);
  assert.strictEqual(e.body.ok, true, JSON.stringify(e.body));
  return { token: l.body.token, secret: b.body.secret, recovery: e.body.recoveryCodes };
}

test('2FA-1 the TOTP implementation matches the RFC 6238 test vectors and base32 round-trips', () => {
  const secret = totp.base32(Buffer.from('12345678901234567890'));
  assert.strictEqual(totp.codeAt(secret, Math.floor(59 / 30), 8), '94287082');
  assert.strictEqual(totp.codeAt(secret, Math.floor(1111111109 / 30), 8), '07081804');
  assert.strictEqual(totp.codeAt(secret, Math.floor(1234567890 / 30), 8), '89005924');
  assert.strictEqual(totp.verify(secret, '287082', 59 * 1000), Math.floor(59 / 30));
  assert.strictEqual(totp.verify(secret, '287082', (59 + 30) * 1000), Math.floor(59 / 30), 'one step of drift allowed');
  assert.strictEqual(totp.verify(secret, '287082', (59 + 90) * 1000), null, 'three steps away refused');
  for (const bad of ['', '12345', '1234567', 'abcdef', null, undefined]) assert.strictEqual(totp.verify(secret, bad, 59 * 1000), null);
  assert.strictEqual(totp.unbase32(secret).toString(), '12345678901234567890');
});

test('2FA-2 the secret is encrypted at rest (AES-GCM), tamper-evident, and unusable without the key', () => {
  const s = totp.newSecret();
  const blob = totp.encrypt(s);
  assert.ok(!blob.includes(s));
  assert.strictEqual(totp.decrypt(blob), s);
  assert.notStrictEqual(totp.encrypt(s), blob, 'fresh IV each time');
  const parts = blob.split(':'); parts[3] = Buffer.from('x' + Buffer.from(parts[3], 'base64').toString('latin1').slice(1), 'latin1').toString('base64');
  assert.throws(() => totp.decrypt(parts.join(':')));
  const keep = process.env.PLATFORM_2FA_KEY;
  process.env.PLATFORM_2FA_KEY = 'z'.repeat(40); assert.throws(() => totp.decrypt(blob));
  process.env.PLATFORM_2FA_KEY = 'short'; assert.strictEqual(totp.available(), false); assert.throws(() => totp.encrypt(s));
  process.env.PLATFORM_2FA_KEY = keep;
});

test('2FA-3 setup is refused without the key; with it, needs the password, shows the secret ONCE and stores it encrypted', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const l = await login('amy'); const tok = l.body.token;
  process.env.PLATFORM_2FA_KEY = '';
  const noKey = await req('POST', '/api/platform/account/2fa/begin', { password: PW }, tok);
  process.env.PLATFORM_2FA_KEY = KEY;
  assert.strictEqual(noKey.body.ok, false); assert.strictEqual(noKey.body.code, 'TWO_FACTOR_UNAVAILABLE');
  assert.strictEqual((await row('amy')).totp_secret_enc, null);
  const wrong = await req('POST', '/api/platform/account/2fa/begin', { password: 'not the password!!' }, tok);
  assert.strictEqual(wrong.body.code, 'WRONG_PASSWORD');
  const ok = await req('POST', '/api/platform/account/2fa/begin', { password: PW }, tok);
  assert.strictEqual(ok.body.ok, true);
  assert.match(ok.body.secret, /^[A-Z2-7]{32}$/); assert.match(ok.body.qr, /^data:image\/png;base64,/); assert.match(ok.body.otpauthUrl, /^otpauth:\/\/totp\//);
  const stored = (await row('amy')).totp_secret_enc;
  assert.ok(stored.startsWith('v1:') && !stored.includes(ok.body.secret));
  // Nothing afterwards returns the secret.
  const st = await req('GET', '/api/platform/account/2fa', null, tok), me = await req('GET', '/api/platform/me', null, tok), team = await req('GET', '/api/platform/team', null, tok);
  for (const r of [st, me, team]) assert.ok(!JSON.stringify(r.body).includes(ok.body.secret) && !/secret|totp_/i.test(JSON.stringify(r.body).replace(/"twoFactor"/g, '')), 'leak in ' + JSON.stringify(r.body).slice(0, 120));
  assert.strictEqual(st.body.twoFactor.enabled, false);
});

test('2FA-4 enabling needs a valid code (a wrong one is refused), then yields 8 recovery codes, stored hashed', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const l = await login('bob'); const tok = l.body.token;
  const b = await req('POST', '/api/platform/account/2fa/begin', { password: PW }, tok);
  const bad = await req('POST', '/api/platform/account/2fa/enable', { code: '000000' === codeFor(b.body.secret) ? '111111' : '000000' }, tok);
  assert.strictEqual(bad.body.code, 'INVALID_CODE'); assert.strictEqual((await row('bob')).totp_enabled, false);
  const ok = await req('POST', '/api/platform/account/2fa/enable', { code: codeFor(b.body.secret) }, tok);
  assert.strictEqual(ok.body.ok, true); assert.strictEqual(ok.body.recoveryCodes.length, 8);
  assert.strictEqual(new Set(ok.body.recoveryCodes).size, 8);
  for (const c of ok.body.recoveryCodes) assert.match(c, /^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  const stored = (await t.db.query(`SELECT code_hash FROM platform_recovery_codes WHERE admin_id = (SELECT id FROM platform_admins WHERE username='bob')`)).rows;
  assert.strictEqual(stored.length, 8);
  for (const r of stored) { assert.match(r.code_hash, /^scrypt\$/); for (const c of ok.body.recoveryCodes) assert.ok(!r.code_hash.includes(c.replace('-', ''))); }
  assert.ok((await auditActions('bob')).includes('ADMIN_2FA_ENABLED'));
  const again = await req('POST', '/api/platform/account/2fa/begin', { password: PW }, tok);
  assert.strictEqual(again.body.code, 'ALREADY_ENABLED');
});

test('2FA-5 login asks for the code after the password; wrong/missing codes give no session; a used code cannot be replayed', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const e = await enrol('cat');
  const pwOnly = await login('cat');
  assert.strictEqual(pwOnly.body.ok, false); assert.strictEqual(pwOnly.body.code, 'TOTP_REQUIRED'); assert.ok(!pwOnly.body.token);
  const wrongPw = await login('cat', codeFor(e.secret, 1), 'wrong password here!');
  assert.strictEqual(wrongPw.body.code, 'INVALID_PIN', 'a wrong password never reaches the code step');
  const bad = await login('cat', '000000' === codeFor(e.secret, 1) ? '111111' : '000000');
  assert.strictEqual(bad.body.code, 'INVALID_CODE'); assert.ok(!bad.body.token);
  const next = codeFor(e.secret, 1);            // enrolment consumed the current step; the next one is valid (drift window)
  const good = await login('cat', next);
  assert.strictEqual(good.body.ok, true, JSON.stringify(good.body)); assert.strictEqual(good.body.kind, 'platform');
  assert.strictEqual((await req('GET', '/api/platform/me', null, good.body.token)).body.admin.twoFactor.enabled, true);
  const replay = await login('cat', next);
  assert.strictEqual(replay.body.ok, false); assert.strictEqual(replay.body.code, 'INVALID_CODE', 'replay of a used code');
  const old = await login('cat', codeFor(e.secret, 0));
  assert.strictEqual(old.body.ok, false, 'an older step than the last accepted one is refused too');
});

test('2FA-6 a recovery code works exactly once, is audited, and the remaining count drops', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const e = await enrol('dan');
  const rc = e.recovery[0];
  const first = await login('dan', rc.toLowerCase().replace('-', ' '));   // case / separator tolerant
  assert.strictEqual(first.body.ok, true, JSON.stringify(first.body));
  const second = await login('dan', rc);
  assert.strictEqual(second.body.ok, false); assert.strictEqual(second.body.code, 'INVALID_CODE');
  assert.strictEqual((await req('GET', '/api/platform/account/2fa', null, first.body.token)).body.twoFactor.recoveryCodesLeft, 7);
  assert.ok((await auditActions('dan')).includes('ADMIN_2FA_RECOVERY_USED'));
  assert.strictEqual((await login('dan', 'AAAAA-AAAAA')).body.code, 'INVALID_CODE');
  // regenerate: needs password + a code; old codes die
  const re = await req('POST', '/api/platform/account/2fa/recovery-codes', { password: PW, code: e.recovery[1] }, first.body.token);
  assert.strictEqual(re.body.recoveryCodes.length, 8);
  assert.strictEqual((await login('dan', e.recovery[2])).body.ok, false, 'old set is gone');
  assert.strictEqual((await login('dan', re.body.recoveryCodes[0])).body.ok, true);
});

test('2FA-7 wrong codes feed the same lockout as wrong passwords (5 -> locked, even the right code is then refused)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const e = await enrol('eve');
  for (let i = 0; i < 5; i++) assert.strictEqual((await login('eve', '12345' + (i % 9))).body.ok, false);
  const a = await row('eve'); assert.ok(a.locked_until && new Date(a.locked_until) > new Date(), 'locked');
  const locked = await login('eve', codeFor(e.secret, 1));
  assert.strictEqual(locked.body.ok, false); assert.strictEqual(locked.body.code, 'INVALID_PIN');
  assert.ok((await auditActions('eve')).includes('ADMIN_LOCKED'));
  await t.db.query(`UPDATE platform_admins SET locked_until = NULL, failed_logins = 0, first_failed_at = NULL WHERE username = 'eve'`);
  assert.strictEqual((await login('eve', codeFor(e.secret, 1))).body.ok, true, 'after the lock expires the right code works');
});

test('2FA-8 account changes need password + code: turning off, and a wrong code does not turn it off', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) SELECT 'fay', password_hash, 'super_admin' FROM platform_admins WHERE username = 'root'`);
  const e = await enrol('fay');
  const bad = await req('POST', '/api/platform/account/2fa/disable', { password: PW, code: '000001' }, e.token);
  assert.strictEqual(bad.body.code, 'INVALID_CODE'); assert.strictEqual((await row('fay')).totp_enabled, true);
  const noPw = await req('POST', '/api/platform/account/2fa/disable', { password: 'nope nope nope nope', code: e.recovery[0] }, e.token);
  assert.strictEqual(noPw.body.code, 'WRONG_PASSWORD');
  const ok = await req('POST', '/api/platform/account/2fa/disable', { password: PW, code: e.recovery[0] }, e.token);
  assert.strictEqual(ok.body.ok, true);
  const a = await row('fay'); assert.strictEqual(a.totp_enabled, false); assert.strictEqual(a.totp_secret_enc, null);
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM platform_recovery_codes WHERE admin_id = $1`, [a.id])).rows[0].n, 0);
  assert.strictEqual((await login('fay')).body.ok, true, 'password alone works again');
  assert.ok((await auditActions('fay')).includes('ADMIN_2FA_DISABLED'));
});

test('2FA-9 enabled account + missing server key: sign-in is refused (fail closed), never bypassed', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const e = await enrol('ops');
  process.env.PLATFORM_2FA_KEY = '';
  try {
    const r = await login('ops', codeFor(e.secret, 1));
    assert.strictEqual(r.body.ok, false); assert.ok(!r.body.token);
    assert.strictEqual((await login('ops')).body.ok, false, 'no TOTP_REQUIRED hint either, and no session');
  } finally { process.env.PLATFORM_2FA_KEY = KEY; }
});

test('2FA-10 a super admin can reset ANOTHER admin\'s 2FA (audited, sessions ended); others cannot; not oneself', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const opsRow = await row('ops'); assert.strictEqual(opsRow.totp_enabled, true);
  const opsSession = (await t.db.query(`SELECT COUNT(*)::int n FROM platform_sessions WHERE admin_id = $1`, [opsRow.id])).rows[0].n;
  assert.ok(opsSession > 0);
  const rootTok = (await login('root')).body.token;
  const opsTok = await (async () => { const e = await row('ops'); const sec = totp.decrypt(e.totp_secret_enc); return (await login('ops', codeFor(sec, 1))).body.token; })();
  // a support-role admin may not reset anyone
  const denied = await req('POST', '/api/platform/team/admins/' + (await row('root')).id + '/2fa/reset', {}, opsTok);
  assert.strictEqual(denied.status, 403);
  assert.strictEqual((await row('root')).totp_enabled, false);
  const self = await req('POST', '/api/platform/team/admins/' + (await row('root')).id + '/2fa/reset', {}, rootTok);
  assert.strictEqual(self.body.code, 'USE_DISABLE');
  const ok = await req('POST', '/api/platform/team/admins/' + opsRow.id + '/2fa/reset', {}, rootTok);
  assert.strictEqual(ok.body.ok, true);
  const after = await row('ops');
  assert.strictEqual(after.totp_enabled, false); assert.strictEqual(after.totp_secret_enc, null);
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM platform_sessions WHERE admin_id = $1`, [opsRow.id])).rows[0].n, 0);
  assert.ok((await t.db.query(`SELECT 1 FROM platform_audit_log WHERE action = 'ADMIN_2FA_RESET' AND admin_username = 'root'`)).rows.length >= 1);
  assert.strictEqual((await login('ops')).body.ok, true);
  assert.strictEqual((await req('POST', '/api/platform/team/admins/00000000-0000-0000-0000-000000000000/2fa/reset', {}, rootTok)).body.code, 'NOT_FOUND');
});

test('2FA-11 PLATFORM_REQUIRE_2FA=true: an unenrolled admin may only enrol and sign out; turning off is refused; enrolling opens everything', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) SELECT 'gus', password_hash, 'super_admin' FROM platform_admins WHERE username = 'root'`);
  const tok = (await login('gus')).body.token;
  assert.strictEqual((await req('GET', '/api/platform/restaurants', null, tok)).status, 200, 'not enforced yet');
  process.env.PLATFORM_REQUIRE_2FA = 'true';
  try {
    const blocked = await req('GET', '/api/platform/restaurants', null, tok);
    assert.strictEqual(blocked.status, 403); assert.strictEqual(blocked.body.code, 'TWO_FACTOR_REQUIRED');
    for (const p of ['/api/platform/finance/summary', '/api/platform/team', '/api/platform/audit']) assert.strictEqual((await req('GET', p, null, tok)).status, 403, p);
    const me = await req('GET', '/api/platform/me', null, tok);
    assert.strictEqual(me.status, 200); assert.strictEqual(me.body.admin.twoFactor.required, true);
    const b = await req('POST', '/api/platform/account/2fa/begin', { password: PW }, tok);
    assert.strictEqual(b.body.ok, true);
    const en = await req('POST', '/api/platform/account/2fa/enable', { code: codeFor(b.body.secret) }, tok);
    assert.strictEqual(en.body.ok, true);
    assert.strictEqual((await req('GET', '/api/platform/restaurants', null, tok)).status, 200, 'enrolled: open');
    const off = await req('POST', '/api/platform/account/2fa/disable', { password: PW, code: en.body.recoveryCodes[0] }, tok);
    assert.strictEqual(off.body.code, 'TWO_FACTOR_REQUIRED');
    assert.strictEqual((await req('POST', '/api/platform/logout', {}, tok)).body.ok, true);
    // key missing while "required": cannot be enforced (nobody could enrol) -> not enforced, reported as misconfigured
    process.env.PLATFORM_2FA_KEY = '';
    const t2 = (await login('root')).body.token;
    assert.strictEqual((await req('GET', '/api/platform/restaurants', null, t2)).status, 200);
    assert.strictEqual((await req('GET', '/api/platform/me', null, t2)).body.admin.twoFactor.misconfigured, true);
  } finally { process.env.PLATFORM_2FA_KEY = KEY; delete process.env.PLATFORM_REQUIRE_2FA; }
});

test('2FA-12 nothing about two-factor reaches restaurant logins; a code field on a PIN login is ignored', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await req('POST', '/api/login', { username: t.A.username || 'nobody', pin: '000000', code: '123456' });
  assert.strictEqual(r.body.ok, false); assert.notStrictEqual(r.body.code, 'TOTP_REQUIRED'); assert.notStrictEqual(r.body.code, 'INVALID_CODE');
});
