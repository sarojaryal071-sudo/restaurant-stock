'use strict';
/**
 * Admin team, invitations and my account.
 *   node --test test/platformTeam.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null; const tok = {}; const ids = {};
const PASSWORD = 'correct horse battery';
const NEWPW = 'another long passphrase';
const P = (p) => '/api/platform' + p;
const tokenOf = (r) => String(r.body.invitePath).split('invite=')[1];

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  delete process.env.FRONTEND_URL;
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  const h = await hashPassword(PASSWORD);
  for (const [u, role] of [['boss', 'super_admin'], ['helper', 'support'], ['money', 'finance']]) {
    const r = await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id`, [u, h, role]);
    ids[u] = r.rows[0].id;
    tok[u] = (await t.call(null, 'POST', '/api/login', { username: u, pin: PASSWORD })).body.token;
  }
});
test.after(async () => { if (t) await t.close(); });

const invite = (username, role = 'support') => t.call(tok.boss, 'POST', P('/team/invites'), { username, role });
const accept = (token, password) => t.call(null, 'POST', '/api/platform-invite/accept', { token, password });

test('only a super admin may use the team endpoints', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const who of ['helper', 'money']) {
    assert.strictEqual((await t.call(tok[who], 'GET', P('/team'))).status, 403);
    assert.strictEqual((await t.call(tok[who], 'POST', P('/team/invites'), { username: 'zed', role: 'support' })).status, 403);
    assert.strictEqual((await t.call(tok[who], 'GET', P('/platform-info'))).status, 403);
  }
  assert.strictEqual((await t.call(tok.boss, 'GET', P('/team'))).status, 200);
});

test('invite: username and role rules, token shown once, only its hash stored, audit has no secrets', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const bad of ['ab', 'has space', 'a@b.com', 'x'.repeat(41)]) assert.strictEqual((await invite(bad)).body.code, 'BAD_USERNAME', bad);
  assert.strictEqual((await invite('newbie', 'owner')).body.code, 'BAD_ROLE');
  assert.strictEqual((await invite('BOSS')).body.code, 'USERNAME_TAKEN');
  // the link base comes from the Origin header when FRONTEND_URL is not set
  const raw = await fetch(t.base + P('/team/invites'), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok.boss, Origin: 'http://localhost:5500' }, body: JSON.stringify({ username: 'newbie', role: 'finance' }) });
  const j = await raw.json();
  assert.ok(j.ok && /^http:\/\/localhost:5500\/\?invite=[0-9a-f]{64}$/.test(j.inviteUrl), j.inviteUrl);
  const token = j.inviteUrl.split('invite=')[1];
  const row = (await t.db.query(`SELECT * FROM platform_admin_invites WHERE username = 'newbie'`)).rows[0];
  assert.strictEqual(row.token_hash, require('crypto').createHash('sha256').update(token).digest('hex'));
  assert.ok(!JSON.stringify(row).includes(token), 'raw token not stored');
  const hours = (new Date(row.expires_at) - new Date(row.created_at)) / 3600000;
  assert.ok(hours > 47.9 && hours < 48.1);
  const open = await invite('newbie');
  assert.strictEqual(open.body.code, 'INVITE_EXISTS');
  const list = (await t.call(tok.boss, 'GET', P('/team'))).body.team;
  const inv = list.find(x => x.username === 'newbie');
  assert.deepStrictEqual([inv.kind, inv.status, inv.role], ['invite', 'invited', 'finance']);
  assert.ok(!JSON.stringify(list).includes(token));
  const a = (await t.call(tok.boss, 'GET', P('/audit'))).body.rows.filter(r => r.action === 'ADMIN_INVITED');
  assert.ok(a.length >= 1 && !JSON.stringify(a).includes(token));
});

test('accept: lookup shows the username only; weak password refused; single use; then login works', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await invite('carol', 'support'); const token = tokenOf(r);
  assert.deepStrictEqual((await t.call(null, 'POST', '/api/platform-invite/lookup', { token })).body, { ok: true, username: 'carol', role: 'support' });
  assert.strictEqual((await accept(token, 'short')).body.code, 'PASSWORD_TOO_SHORT');
  const ok = await accept(token, NEWPW);
  assert.ok(ok.body.ok && ok.body.token && ok.body.admin.role === 'support' && ok.body.admin.permissions.includes('messages.use'));
  assert.strictEqual((await t.call(ok.body.token, 'GET', P('/me'))).body.admin.username, 'carol');
  assert.ok((await t.call(null, 'POST', '/api/login', { username: 'carol', pin: NEWPW })).body.ok, 'can sign in with the password');
  const again = await accept(token, NEWPW + 'x');
  assert.strictEqual(again.body.code, 'INVALID_INVITE');
  const row = (await t.db.query(`SELECT password_hash FROM platform_admins WHERE username='carol'`)).rows[0];
  assert.ok(row.password_hash.startsWith('scrypt$') && !row.password_hash.includes(NEWPW));
  const au = (await t.db.query(`SELECT * FROM platform_audit_log WHERE action='ADMIN_INVITE_ACCEPTED'`)).rows;
  assert.ok(au.length === 1 && au[0].admin_username === 'carol' && !JSON.stringify(au).includes(token) && !JSON.stringify(au).includes(NEWPW));
});

test('unknown, used, expired, cancelled and re-issued tokens all give the same error', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const errs = [];
  errs.push((await accept('f'.repeat(64), NEWPW)).body);
  const used = tokenOf(await invite('dave')); await accept(used, NEWPW); errs.push((await accept(used, NEWPW)).body);
  const exp = tokenOf(await invite('erin')); await t.db.query(`UPDATE platform_admin_invites SET expires_at = NOW() - INTERVAL '1 minute' WHERE username='erin'`); errs.push((await accept(exp, NEWPW)).body);
  const can = await invite('frank'); await t.call(tok.boss, 'DELETE', P('/team/invites/' + can.body.invite.id)); errs.push((await accept(tokenOf(can), NEWPW)).body);
  const first = await invite('gina'); const second = await t.call(tok.boss, 'POST', P(`/team/invites/${first.body.invite.id}/reissue`));
  assert.ok(second.body.ok && tokenOf(second) !== tokenOf(first));
  errs.push((await accept(tokenOf(first), NEWPW)).body);                                   // the older link is dead
  errs.push((await t.call(null, 'POST', '/api/platform-invite/lookup', { token: 'nope' })).body);
  assert.strictEqual(new Set(errs.map(e => JSON.stringify(e))).size, 1, JSON.stringify(errs));
  assert.strictEqual(errs[0].code, 'INVALID_INVITE');
  assert.ok((await accept(tokenOf(second), NEWPW)).body.ok, 'the new link works');
  // the expired one can be re-issued
  const list = (await t.call(tok.boss, 'GET', P('/team'))).body.team;
  const e = list.find(x => x.username === 'erin');
  assert.ok(e.expired);
  assert.ok((await t.call(tok.boss, 'POST', P(`/team/invites/${e.id}/reissue`))).body.ok);
});

test('guards: last super admin, own role, self lock-out', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual((await t.call(tok.boss, 'PATCH', P('/team/admins/' + ids.boss), { role: 'support' })).body.code, 'SELF_ROLE');
  // boss is the only super admin: cannot be disabled
  assert.strictEqual((await t.call(tok.boss, 'POST', P(`/team/admins/${ids.boss}/disable`))).body.code, 'LAST_SUPER_ADMIN');
  // make a second super admin, demote them back, and prove the guard in both directions
  assert.ok((await t.call(tok.boss, 'PATCH', P('/team/admins/' + ids.helper), { role: 'super_admin' })).body.ok);
  const helperTok = (await t.call(null, 'POST', '/api/login', { username: 'helper', pin: PASSWORD })).body.token;
  assert.ok((await t.call(helperTok, 'PATCH', P('/team/admins/' + ids.boss), { role: 'finance' })).body.ok, 'allowed: helper stays super admin');
  assert.strictEqual((await t.call(helperTok, 'POST', P(`/team/admins/${ids.helper}/disable`))).body.code, 'LAST_SUPER_ADMIN');
  assert.strictEqual((await t.call(tok.boss, 'GET', P('/team'))).status, 403, 'demoted at once');
  assert.ok((await t.call(helperTok, 'PATCH', P('/team/admins/' + ids.boss), { role: 'super_admin' })).body.ok);
  assert.ok((await t.call(tok.boss, 'PATCH', P('/team/admins/' + ids.helper), { role: 'support' })).body.ok);
  assert.strictEqual((await t.call(tok.boss, 'PATCH', P('/team/admins/' + ids.boss), { role: 'bogus' })).body.code, 'BAD_ROLE');
  assert.strictEqual((await t.db.query(`SELECT count(*)::int n FROM platform_admins WHERE role='super_admin' AND NOT disabled`)).rows[0].n >= 1, true);
});

test('disabling an admin ends their session at once; enabling lets them sign in again', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const m1 = (await t.call(null, 'POST', '/api/login', { username: 'money', pin: PASSWORD })).body.token;
  assert.strictEqual((await t.call(m1, 'GET', P('/me'))).status, 200);
  assert.ok((await t.call(tok.boss, 'POST', P(`/team/admins/${ids.money}/disable`))).body.ok);
  assert.strictEqual((await t.call(m1, 'GET', P('/me'))).status, 401);
  assert.strictEqual((await t.call(tok.money, 'GET', P('/me'))).status, 401);
  assert.strictEqual((await t.db.query(`SELECT count(*)::int n FROM platform_sessions WHERE admin_id = $1`, [ids.money])).rows[0].n, 0);
  assert.ok(!(await t.call(null, 'POST', '/api/login', { username: 'money', pin: PASSWORD })).body.ok);
  assert.ok((await t.call(tok.boss, 'POST', P(`/team/admins/${ids.money}/enable`))).body.ok);
  tok.money = (await t.call(null, 'POST', '/api/login', { username: 'money', pin: PASSWORD })).body.token;
  assert.strictEqual((await t.call(tok.money, 'GET', P('/me'))).status, 200);
});

test('change password: checks, lockout counter, other sessions revoked, audit without secrets', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const mine = tok.helper, other = (await t.call(null, 'POST', '/api/login', { username: 'helper', pin: PASSWORD })).body.token;
  const cp = (cur, next) => t.call(mine, 'POST', P('/account/password'), { current: cur, next });
  assert.strictEqual((await cp('wrong wrong wrong', NEWPW)).body.code, 'WRONG_PASSWORD');
  assert.strictEqual((await cp(PASSWORD, 'short')).body.code, 'PASSWORD_TOO_SHORT');
  assert.strictEqual((await cp(PASSWORD, PASSWORD)).body.code, 'SAME_PASSWORD');
  assert.strictEqual((await t.db.query(`SELECT failed_logins FROM platform_admins WHERE username='helper'`)).rows[0].failed_logins, 1);
  assert.ok((await cp(PASSWORD, NEWPW)).body.ok);
  assert.strictEqual((await t.call(mine, 'GET', P('/me'))).status, 200, 'this session stays');
  assert.strictEqual((await t.call(other, 'GET', P('/me'))).status, 401, 'other sessions end');
  assert.ok(!(await t.call(null, 'POST', '/api/login', { username: 'helper', pin: PASSWORD })).body.ok);
  assert.ok((await t.call(null, 'POST', '/api/login', { username: 'helper', pin: NEWPW })).body.ok);
  const au = (await t.db.query(`SELECT * FROM platform_audit_log WHERE action='ADMIN_PASSWORD_CHANGED'`)).rows;
  assert.strictEqual(au.length, 1);
  assert.ok(!JSON.stringify(au).includes(NEWPW) && !JSON.stringify(au).includes(PASSWORD));
  // five wrong current passwords lock the account like a login would
  for (let i = 0; i < 5; i++) await t.call(tok.money, 'POST', P('/account/password'), { current: 'nope nope nope nope', next: NEWPW });
  assert.ok((await t.db.query(`SELECT locked_until FROM platform_admins WHERE username='money'`)).rows[0].locked_until);
});

test('the platform admin is dormant for the public invite endpoints when the flag is off', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/PLATFORM_ADMIN_ENABLED === 'true'\) \{\s*app\.use\('\/api\/platform-invite'/.test(src));
});
