'use strict';
/**
 * Onboarding C: the platform admin's review, ask / approve / decline, permissions, audit and the 90-day retention.
 *   node --test test/onboardingAdmin.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, tok = {};
const PW = 'sunny harbour kettle', ADMINPW = 'correct horse battery';
const P = (p) => '/api/platform' + p;
const as = (who, m, p, b) => t.call(tok[who], m, P(p), b);
let seq = 0;
async function apply(over) {
  seq++;
  const r = await t.call(null, 'POST', '/api/onboarding/register', { fullName: 'Ann Applicant ' + seq, email: `ann${seq}@example.test`, venueName: 'Venue ' + seq, country: 'FI', city: 'Turku', posSystem: 'Square', venueType: 'cafe',
    username: `ann${seq}@venue${seq}`, password: PW, acceptTerms: true, note: 'We open in May', ...(over || {}) });
  assert.strictEqual(r.body.ok, true, JSON.stringify(r.body));
  const q = await t.db.query(`SELECT id, restaurant_id, owner_user_id FROM onboarding_requests WHERE lower(email) = $1`, [`ann${seq}@example.test`]);
  const login = await t.call(null, 'POST', '/api/login', { username: `ann${seq}@venue${seq}`, pin: PW });
  return { reqId: q.rows[0].id, rid: q.rows[0].restaurant_id, token: login.body.token, username: `ann${seq}@venue${seq}` };
}

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup(); if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  const h = await hashPassword(ADMINPW);
  for (const [u, role] of [['boss', 'super_admin'], ['helper', 'support'], ['money', 'finance']]) {
    await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ($1,$2,$3)`, [u, h, role]);
    tok[u] = (await t.call(null, 'POST', '/api/login', { username: u, pin: ADMINPW })).body.token;
  }
  const FI = await t.db.query(`SELECT 1 FROM country_presets WHERE code = 'FI'`);
  if (!FI.rows.length) await t.db.query(`INSERT INTO country_presets (code, name, timezone, currency) VALUES ('FI','Finland','Europe/Helsinki','EUR')`);
  await t.db.query(`INSERT INTO country_presets (code, name, timezone, currency) VALUES ('SE','Sweden','Europe/Stockholm','SEK') ON CONFLICT DO NOTHING`);
});
test.after(async () => { if (t) await t.close(); });

test('ON-1 permissions: view for support/finance/super, actions for super only, anonymous and restaurant tokens refused', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply();
  for (const who of ['boss', 'helper', 'money']) assert.strictEqual((await as(who, 'GET', '/onboarding')).status, 200, who + ' may read');
  for (const who of ['helper', 'money']) {
    for (const [m, p, b] of [['POST', `/onboarding/${a.reqId}/ask`, { text: 'q' }], ['POST', `/onboarding/${a.reqId}/approve`, {}], ['POST', `/onboarding/${a.reqId}/decline`, { reason: 'x' }],
      ['POST', `/onboarding/${a.reqId}/note`, { text: 'n' }], ['DELETE', `/onboarding/${a.reqId}`, {}], ['POST', '/onboarding/cleanup', {}]]) {
      assert.strictEqual((await as(who, m, p, b)).status, 403, who + ' ' + m + ' ' + p);
    }
  }
  assert.strictEqual((await t.call(null, 'GET', P('/onboarding'))).status, 401);
  assert.ok([401, 403].includes((await t.call(t.A.token, 'GET', P('/onboarding'))).status));
  assert.strictEqual((await t.call(a.token, 'GET', P('/onboarding'))).status === 200, false, 'an applicant token never opens the platform');
});

test('ON-2 list: newest first, status filter, search, counts; detail shows answers but no secrets; applicant data only', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const first = await apply({ venueName: 'Zebra Cafe' });
  await new Promise((r) => setTimeout(r, 15));
  const second = await apply({ venueName: 'Aardvark Bar' });
  const all = (await as('boss', 'GET', '/onboarding')).body;
  const ids = all.requests.map((x) => x.id);
  assert.ok(ids.indexOf(second.reqId) < ids.indexOf(first.reqId), 'newest first');
  assert.strictEqual((await as('boss', 'GET', '/onboarding?search=zebra')).body.requests.length, 1);
  assert.strictEqual((await as('boss', 'GET', '/onboarding?search=' + encodeURIComponent('%'))).body.requests.length, 0, '% is literal');
  assert.ok((await as('boss', 'GET', '/onboarding?status=declined')).body.requests.every((x) => x.status === 'declined'));
  assert.ok(all.counts.new >= 2 && all.counts.needsAction === all.counts.new);
  const d = (await as('helper', 'GET', '/onboarding/' + first.reqId)).body.request;
  assert.strictEqual(d.venueName, 'Zebra Cafe'); assert.strictEqual(d.applicantNote, 'We open in May'); assert.strictEqual(d.username, first.username);
  const dump = JSON.stringify(d);
  assert.ok(!dump.includes(PW) && !/scrypt|password_hash|"token"/.test(dump), 'no credentials in the detail');
  assert.ok(d.timeline.some((e) => e.kind === 'submitted'));
  assert.strictEqual((await as('boss', 'GET', '/onboarding/not-a-uuid')).body.ok, false);
});

test('ON-3 ask for information: applicant sees the question and replies; status goes info_requested then back to new', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply();
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/ask`, { text: '   ' })).body.code, 'VALIDATION_ERROR');
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/ask`, { text: 'Which POS do you use exactly?' })).body.ok, true);
  assert.strictEqual((await t.db.query(`SELECT status FROM onboarding_requests WHERE id = $1`, [a.reqId])).rows[0].status, 'info_requested');
  const st = (await t.call(a.token, 'GET', '/api/onboarding/status')).body;
  assert.strictEqual(st.status, 'info_requested'); assert.strictEqual(st.thread[0].body, 'Which POS do you use exactly?');
  assert.strictEqual((await t.call(a.token, 'POST', '/api/onboarding/reply', { text: 'Square, two terminals.' })).body.status, 'new');
  const d = (await as('boss', 'GET', '/onboarding/' + a.reqId)).body.request;
  assert.deepStrictEqual(d.messages.map((m) => m.from), ['admin', 'applicant']); assert.strictEqual(d.status, 'new');
});

test('ON-4 approve: one transaction, trial, owner kept, editable name/country/timezone, applicant unlocked at once, audit has no secrets', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply();
  assert.strictEqual((await t.call(a.token, 'GET', '/api/serving-units')).status, 403);
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/approve`, { country: 'XX' })).body.ok, false);
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/approve`, { timezone: 'Mars/Base' })).body.ok, false);
  const r = await as('boss', 'POST', `/onboarding/${a.reqId}/approve`, { name: 'Edited Venue Name', country: 'SE', timezone: 'Europe/Stockholm' });
  assert.strictEqual(r.body.ok, true); assert.strictEqual(r.body.status, 'trial');
  const row = (await t.db.query(`SELECT status, name, country, timezone FROM restaurants WHERE id = $1`, [a.rid])).rows[0];
  assert.deepStrictEqual(row, { status: 'trial', name: 'Edited Venue Name', country: 'SE', timezone: 'Europe/Stockholm' });
  assert.strictEqual((await t.db.query(`SELECT status FROM onboarding_requests WHERE id = $1`, [a.reqId])).rows[0].status, 'approved');
  const owner = (await t.db.query(`SELECT is_owner, credential_type FROM users WHERE id = (SELECT owner_user_id FROM onboarding_requests WHERE id = $1)`, [a.reqId])).rows[0];
  assert.deepStrictEqual(owner, { is_owner: true, credential_type: 'password' });
  assert.strictEqual((await t.call(a.token, 'GET', '/api/serving-units')).status, 200, 'same session, now approved');
  assert.strictEqual((await t.call(null, 'POST', '/api/login', { username: a.username, pin: PW })).body.onboarding, undefined, 'login now returns the normal workspace');
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/approve`, {})).body.code, 'NOT_ALLOWED', 'cannot approve twice');
  const au = (await t.db.query(`SELECT action, details::text AS d FROM platform_audit_log WHERE action = 'ONBOARDING_APPROVED' ORDER BY created_at DESC LIMIT 1`)).rows[0];
  assert.ok(au && !au.d.includes(PW) && !/pin|password|hash|token/i.test(au.d.replace(/"requestId"/g, '')), au && au.d);
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1 AND status = 'trial'`, [t.A.rid])).rows[0].n, 0, 'other restaurants untouched');
});

test('ON-5 decline: internal reason never reaches the applicant, they see our message and the deletion date (90 days)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply();
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/decline`, { reason: '' })).body.code, 'VALIDATION_ERROR');
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/decline`, { reason: 'Looks like a competitor SECRETREASON', message: 'Sorry, not a fit right now.' })).body.ok, true);
  const st = (await t.call(a.token, 'GET', '/api/onboarding/status')).body;
  assert.strictEqual(st.status, 'declined'); assert.strictEqual(st.declineMessage, 'Sorry, not a fit right now.');
  assert.ok(!JSON.stringify(st).includes('SECRETREASON'));
  const days = Math.round((new Date(st.deleteOn) - Date.now()) / 86400000); assert.ok(days >= 89 && days <= 90, 'deletes in ' + days + ' days');
  assert.strictEqual((await t.db.query(`SELECT status FROM restaurants WHERE id = $1`, [a.rid])).rows[0].status, 'declined');
  assert.strictEqual((await t.call(a.token, 'GET', '/api/serving-units')).status, 403, 'declined account stays locked');
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/approve`, {})).body.code, 'NOT_ALLOWED', 'a declined request is not approved again');
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/ask`, { text: 'hi' })).body.code, 'NOT_ALLOWED');
  const d = (await as('boss', 'GET', '/onboarding/' + a.reqId)).body.request; assert.ok(d.declineReason.includes('SECRETREASON'), 'admins do see the internal reason');
});

test('ON-6 private notes: only admins see them; audit has ids not text', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await apply();
  assert.strictEqual((await as('boss', 'POST', `/onboarding/${a.reqId}/note`, { text: 'Called them, sounds legit NOTEBODY' })).body.ok, true);
  assert.strictEqual((await as('boss', 'GET', '/onboarding/' + a.reqId)).body.request.notes[0].body, 'Called them, sounds legit NOTEBODY');
  assert.ok(!JSON.stringify((await t.call(a.token, 'GET', '/api/onboarding/status')).body).includes('NOTEBODY'));
  const au = await t.db.query(`SELECT details::text AS d FROM platform_audit_log WHERE action IN ('ONBOARDING_NOTE_ADDED','ONBOARDING_INFO_REQUESTED','ONBOARDING_DECLINED')`);
  assert.ok(au.rows.every((r) => !/NOTEBODY|Which POS|SECRETREASON|Sorry, not a fit/.test(r.d)), 'no message bodies in the audit log');
});

test('ON-7 delete: declined only; removes the record, restaurant and users; a second restaurant is untouched', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const keep = await apply(), gone = await apply();
  assert.strictEqual((await as('boss', 'DELETE', '/onboarding/' + gone.reqId)).body.code, 'NOT_ALLOWED', 'a pending request cannot be deleted');
  await as('boss', 'POST', `/onboarding/${gone.reqId}/decline`, { reason: 'spam' });
  assert.strictEqual((await as('boss', 'DELETE', '/onboarding/' + gone.reqId)).body.ok, true);
  for (const [tbl, col, v] of [['onboarding_requests', 'id', gone.reqId], ['restaurants', 'id', gone.rid], ['users', 'restaurant_id', gone.rid], ['roles', 'restaurant_id', gone.rid]]) {
    assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM ${tbl} WHERE ${col} = $1`, [v])).rows[0].n, 0, tbl);
  }
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM users WHERE restaurant_id = $1`, [keep.rid])).rows[0].n, 1);
  assert.strictEqual((await t.call(keep.token, 'GET', '/api/onboarding/status')).body.status, 'new');
});

test('ON-8 retention: expired declined requests are removed by the cleanup; pending / info-requested never; manual "Delete expired now"', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const exp = await apply(), notYet = await apply(), pend = await apply(), info = await apply();
  await as('boss', 'POST', `/onboarding/${exp.reqId}/decline`, { reason: 'old' });
  await as('boss', 'POST', `/onboarding/${notYet.reqId}/decline`, { reason: 'recent' });
  await as('boss', 'POST', `/onboarding/${info.reqId}/ask`, { text: 'q?' });
  await t.db.query(`UPDATE onboarding_requests SET delete_after = NOW() - interval '1 minute' WHERE id = $1`, [exp.reqId]);
  await t.db.query(`UPDATE onboarding_requests SET created_at = NOW() - interval '400 days' WHERE id IN ($1,$2)`, [pend.reqId, info.reqId]);   // very old, still never deleted
  const r = await as('boss', 'POST', '/onboarding/cleanup', {}); assert.strictEqual(r.body.ok, true); assert.ok(r.body.deleted >= 1);
  const exists = async (id) => (await t.db.query(`SELECT COUNT(*)::int n FROM onboarding_requests WHERE id = $1`, [id])).rows[0].n;
  assert.deepStrictEqual([await exists(exp.reqId), await exists(notYet.reqId), await exists(pend.reqId), await exists(info.reqId)], [0, 1, 1, 1]);
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1`, [exp.rid])).rows[0].n, 0);
  const { cleanupExpired } = require('../src/platform/onboarding.service');
  assert.strictEqual((await cleanupExpired()).deleted, 0, 'idempotent');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(/startRetention\(\)/.test(src), 'the hourly in-process check is started by the server');
});

test('ON-9 Home "Needs attention" gets an onboarding line; applicants are not restaurants in the list', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await apply();
  const ex = (await as('boss', 'GET', '/dashboard/extras')).body;
  const line = ex.needsAttention.find((i) => i.type === 'onboarding');
  assert.ok(line && line.count >= 1);
  const names = (await as('boss', 'GET', '/restaurants')).body.restaurants.map((r) => r.displayName);
  assert.ok(!names.some((n) => /^Venue \d+$/.test(n)));
});
