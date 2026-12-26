'use strict';
/**
 * Onboarding B: public registration, the pending status screen, and the strict server-side gate.
 *   node --test test/onboardingGate.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { setup } = require('./helpers/tenants');
const { listRoutes, fill } = require('./helpers/routes');

let t = null;
const PW = 'sunny harbour kettle';
const reg = (o) => t.call(null, 'POST', '/api/onboarding/register', {
  fullName: 'Pat Applicant', email: 'pat@example.test', venueName: 'Harbour Bar', country: 'FI', city: 'Helsinki', posSystem: 'Lightspeed', venueType: 'bar',
  username: 'pat@harbourbar', password: PW, acceptTerms: true, ...(o || {}) });
const login = (u, p) => t.call(null, 'POST', '/api/login', { username: u, pin: p });
let pendingTok = null, pendingRid = null;

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const FI = await t.db.query(`SELECT 1 FROM country_presets WHERE code = 'FI'`);
  if (!FI.rows.length) await t.db.query(`INSERT INTO country_presets (code, name, timezone, currency) VALUES ('FI','Finland','Europe/Helsinki','EUR')`);
});
test.after(async () => { if (t) await t.close(); });

test('OB-1 registration creates a pending restaurant, owner (password) and request; the password is never stored or returned', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await reg();
  assert.strictEqual(r.body.ok, true); assert.strictEqual(r.body.username, 'pat@harbourbar');
  assert.ok(!JSON.stringify(r.body).includes(PW));
  const q = await t.db.query(`SELECT r.id, r.status, o.status AS ostatus, u.is_owner, u.credential_type, u.password_hash FROM onboarding_requests o JOIN restaurants r ON r.id = o.restaurant_id JOIN users u ON u.id = o.owner_user_id`);
  assert.strictEqual(q.rows.length, 1);
  const row = q.rows[0]; pendingRid = row.id;
  assert.strictEqual(row.status, 'pending'); assert.strictEqual(row.ostatus, 'new'); assert.strictEqual(row.is_owner, true); assert.strictEqual(row.credential_type, 'password');
  assert.ok(!row.password_hash.includes(PW));
  const roles = await t.db.query(`SELECT name FROM roles WHERE restaurant_id = $1 ORDER BY name`, [row.id]);
  assert.deepStrictEqual(roles.rows.map((x) => x.name), ['Manager', 'Staff']);
});

test('OB-2 pending owner can sign in, sees permissions {} and status "new"; reply is refused until a question exists', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const l = await login('pat@harbourbar', PW);
  assert.strictEqual(l.body.ok, true); assert.deepStrictEqual(l.body.permissions, {}); assert.strictEqual(l.body.onboarding.status, 'pending');
  pendingTok = l.body.token;
  const st = await t.call(pendingTok, 'GET', '/api/onboarding/status');
  assert.strictEqual(st.body.ok, true); assert.strictEqual(st.body.status, 'new');
  assert.strictEqual((await t.call(pendingTok, 'POST', '/api/onboarding/reply', { text: 'hello' })).body.code, 'NOT_ALLOWED');
  const q = await t.db.query(`SELECT id FROM onboarding_requests`);
  await t.db.query(`UPDATE onboarding_requests SET status = 'info_requested' WHERE id = $1`, [q.rows[0].id]);
  await t.db.query(`INSERT INTO onboarding_messages (request_id, direction, body, author) VALUES ($1,'admin','How many venues?','boss')`, [q.rows[0].id]);
  const st2 = await t.call(pendingTok, 'GET', '/api/onboarding/status');
  assert.strictEqual(st2.body.status, 'info_requested'); assert.strictEqual(st2.body.thread[0].from, 'us');
  const rp = await t.call(pendingTok, 'POST', '/api/onboarding/reply', { text: 'Just one.' });
  assert.strictEqual(rp.body.ok, true); assert.strictEqual(rp.body.status, 'new'); assert.strictEqual(rp.body.thread.length, 2);
});

test('OB-3 GATE: every route in route-inventory.md is 403 for a pending account except the allow-list (proof output)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const md = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'security', 'route-inventory.md'), 'utf8');
  const rows = [...md.matchAll(/^\| (GET|POST|PUT|PATCH|DELETE) \| `([^`]+)` \| ([^|]+?) \|/gm)].map((m) => ({ method: m[1], path: m[2], auth: m[3] }));
  assert.ok(rows.length > 100, 'inventory rows: ' + rows.length);
  // The inventory must cover the live router (it is generated from it): nothing may be missing.
  const live = listRoutes(require('../server').app).map((r) => r.method + ' ' + r.path), doc = new Set(rows.map((r) => r.method + ' ' + r.path));
  assert.deepStrictEqual(live.filter((k) => !doc.has(k)), [], 'routes missing from docs/security/route-inventory.md (run node backend/scripts/route-inventory.js)');
  const ALLOW = new Set(['GET /api/onboarding/status', 'POST /api/onboarding/reply', 'POST /api/logout', 'GET /api/account/me', 'POST /api/account/change-pin',
    'POST /api/change-pin', 'GET /api/account/theme', 'PUT /api/account/theme', 'POST /api/session/touch']);
  const bad = [], proof = { refused403: 0, allowListed: 0, platformOrPublic: 0 };
  for (const r of rows) {
    const key = r.method + ' ' + r.path;
    if (r.path === '/api') { proof.dispatcher = (proof.dispatcher || 0) + 1; continue; }   // the bare dispatcher holds no data: every action is checked one by one below
    if (key === 'POST /api/logout') { proof.allowListed++; continue; }   // signing out ends the session this test is using; it is allow-listed by design
    const res = await t.call(pendingTok, r.method, fill(r.path), {});
    if (r.auth === 'restaurant session') {
      if (ALLOW.has(key)) { proof.allowListed++; assert.notStrictEqual(res.status, 403, key + ' is allow-listed'); continue; }
      if (res.status !== 403 || !res.body || res.body.code !== 'ONBOARDING_NOT_APPROVED') bad.push(key + ' -> ' + res.status + ' ' + JSON.stringify(res.body).slice(0, 80));
      else proof.refused403++;
    } else { proof.platformOrPublic++; if (r.auth.startsWith('platform') && res.body && res.body.ok === true) bad.push(key + ' OPEN to a restaurant token'); }
  }
  // the action dispatcher too
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const actions = [...src.matchAll(/case '(\w+)':/g)].map((m) => m[1]);
  let acts = 0;
  for (const a of actions) { const res = await t.call(pendingTok, 'POST', '/api', { action: a }); if (res.status !== 403) bad.push('action ' + a + ' -> ' + res.status); else acts++; }
  console.log('GATE PROOF: restaurant-session routes refused with 403 ONBOARDING_NOT_APPROVED: ' + proof.refused403 + '; allow-listed: ' + proof.allowListed + '; platform/public rows checked: ' + proof.platformOrPublic + '; dispatcher actions refused: ' + acts + '/' + actions.length);
  assert.deepStrictEqual(bad, []);
  assert.ok(proof.refused403 > 60);
});

test('OB-4 the team chat is refused for a pending account', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual((await t.call(pendingTok, 'GET', '/api/team/messages')).status, 403);
  assert.strictEqual((await t.call(pendingTok, 'POST', '/api/team/messages', { text: 'hi' })).status, 403);
});

test('OB-5 status is read from the database each request: approving unlocks the same token at once, no client field matters', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  // a client-supplied status or restaurantId changes nothing
  const forged = await fetch(t.base + '/api/serving-units?status=trial&restaurantId=' + t.A.rid, { headers: { Authorization: 'Bearer ' + pendingTok, 'X-Restaurant-Status': 'active' } });
  assert.strictEqual(forged.status, 403);
  await t.db.query(`BEGIN`).catch(() => {});
  await t.db.query(`ROLLBACK`).catch(() => {});
  const client = await t.db.pool.connect();
  try {
    await client.query('BEGIN'); await client.query(`SELECT set_config('app.onboarding_transition', 'approve', true)`);
    await client.query(`UPDATE restaurants SET status = 'trial' WHERE id = $1`, [pendingRid]); await client.query('COMMIT');
  } finally { client.release(); }
  const ok = await t.call(pendingTok, 'GET', '/api/serving-units');
  assert.strictEqual(ok.status, 200, 'same token, now approved');
  assert.strictEqual((await t.call(pendingTok, 'GET', '/api/team/messages')).status, 200);
});

test('OB-6 TRIGGER: a raw status update away from pending/declined fails outside the approve transaction', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const id = t.uuid();
  await t.db.query(`INSERT INTO restaurants (id, name, restaurant_code, status) VALUES ($1,'Raw Test','rawtest','pending')`, [id]);
  for (const to of ['active', 'trial', 'suspended']) {
    await assert.rejects(() => t.db.query(`UPDATE restaurants SET status = $2 WHERE id = $1`, [id, to]), /cannot leave pending/, 'pending -> ' + to);
  }
  // a wrong or unrelated flag does not help, and the flag does not outlive its transaction
  const c = await t.db.pool.connect();
  try {
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.onboarding_transition', 'decline', true)`);
    await assert.rejects(() => c.query(`UPDATE restaurants SET status = 'trial' WHERE id = $1`, [id]));
    await c.query('ROLLBACK');
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.onboarding_transition', 'approve', true)`); await c.query('COMMIT');
    await assert.rejects(() => c.query(`UPDATE restaurants SET status = 'trial' WHERE id = $1`, [id]), /cannot leave pending/, 'flag is transaction-local');
    // a live restaurant can never be turned back into pending / declined
    await assert.rejects(() => c.query(`UPDATE restaurants SET status = 'pending' WHERE id = $1`, [t.A.rid]), /cannot be moved back/);
  } finally { c.release(); }
  await t.db.query(`DELETE FROM restaurants WHERE id = $1`, [id]);   // deleting is not a status change
});

test('OB-7 spam: honeypot, duplicate email (generic), per-IP limit of 3 per hour, length caps', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const raw = (o) => { const rs = require('../src/rateStore'); const body = { fullName: 'A B', email: 'x@example.test', venueName: 'V', country: 'FI', city: 'C', posSystem: 'none', venueType: 'bar', username: 'ab@v1', password: PW, acceptTerms: true, ...o };
    return fetch(t.base + '/api/onboarding/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': o.__ip || '9.9.9.9' }, body: JSON.stringify(body) }).then(async (x) => ({ status: x.status, body: await x.json() })); };
  require('../src/rateStore').reset();
  const hp = await raw({ website: 'http://spam.example', email: 'bot@example.test', username: 'bot@bot' });
  assert.strictEqual(hp.body.ok, true);
  assert.strictEqual((await t.db.query(`SELECT 1 FROM onboarding_requests WHERE lower(email) = 'bot@example.test'`)).rows.length, 0, 'honeypot creates nothing');
  const dup = await raw({ email: 'PAT@example.test', username: 'other@dupe', __ip: '8.8.8.8' });
  assert.strictEqual(dup.body.ok, false); assert.strictEqual(dup.body.code, 'CANNOT_REGISTER');
  assert.ok(!/email|exists|already registered/i.test(dup.body.error.replace('If you already applied', '')), dup.body.error);
  // length caps: an oversize name is trimmed, never stored in full
  const long = await raw({ fullName: 'N'.repeat(500), email: 'long@example.test', username: 'long@longvenue', venueName: 'Long' + 'x'.repeat(300), __ip: '7.7.7.1' });
  assert.strictEqual(long.body.ok, true);
  const stored = await t.db.query(`SELECT full_name, venue_name FROM onboarding_requests WHERE lower(email) = 'long@example.test'`);
  assert.ok(stored.rows[0].full_name.length <= 80 && stored.rows[0].venue_name.length <= 80);
  const results = [];
  for (let i = 0; i < 4; i++) results.push((await raw({ email: 'lim' + i + '@example.test', username: 'lim' + i + '@limvenue' + i, venueName: 'Lim' + i, __ip: '6.6.6.6' })).body);
  assert.deepStrictEqual(results.map((x) => x.ok), [true, true, true, false]); assert.strictEqual(results[3].code, 'RATE_LIMITED');
});

test('OB-8 weak/short password and username rules; availability check; suggestion', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  require('../src/rateStore').reset();
  assert.strictEqual((await reg({ email: 'w1@example.test', username: 'w1@w', password: 'short' })).body.code, 'WEAK_PASSWORD');
  assert.strictEqual((await reg({ email: 'w2@example.test', username: 'w2@w', password: 'password123' })).body.code, 'WEAK_PASSWORD');
  assert.strictEqual((await reg({ email: 'w3@example.test', username: 'nodomain' })).body.code, 'VALIDATION_ERROR');
  assert.strictEqual((await reg({ email: 'bad-email', username: 'w4@w' })).body.code, 'VALIDATION_ERROR');
  assert.strictEqual((await reg({ email: 'w5@example.test', username: 'w5@w', acceptTerms: false })).body.code, 'VALIDATION_ERROR');
  assert.strictEqual((await reg({ email: 'w6@example.test', username: 'pat@harbourbar' })).body.code, 'USERNAME_TAKEN');
  const av = await t.call(null, 'POST', '/api/onboarding/username-available', { username: 'pat@harbourbar' });
  assert.strictEqual(av.body.available, false);
  assert.strictEqual((await t.call(null, 'POST', '/api/onboarding/username-available', { username: 'free@name' })).body.available, true);
  const sg = await t.call(null, 'POST', '/api/onboarding/suggest', { fullName: 'Pat Q', venueName: 'Harbour Bar' });
  assert.match(sg.body.username, /^pat@harbourbar\d*$/); assert.notStrictEqual(sg.body.username, 'pat@harbourbar');
});

test('OB-9 pending and declined restaurants are excluded from health, dashboard, finance, support and the restaurant list', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('root9', $1, 'super_admin') ON CONFLICT DO NOTHING`, [await hashPassword('correct horse battery')]);
  const adm = (await t.call(null, 'POST', '/api/login', { username: 'root9', pin: 'correct horse battery' })).body.token;
  const rid = t.uuid(), did = t.uuid();
  await t.db.query(`INSERT INTO restaurants (id, name, restaurant_code, status, monthly_fee_cents) VALUES ($1,'Zzz Pending Place','zzzpending','pending', 9900)`, [rid]);
  await t.db.query(`INSERT INTO restaurants (id, name, restaurant_code, status, monthly_fee_cents) VALUES ($1,'Zzz Declined Place','zzzdeclined','declined', 9900)`, [did]);
  const before = (await t.call(adm, 'GET', '/api/platform/dashboard')).body.dashboard;
  const has = (o) => JSON.stringify(o).includes('Zzz ');
  for (const url of ['/api/platform/restaurants', '/api/platform/health', '/api/platform/dashboard', '/api/platform/finance/restaurants', '/api/platform/finance/overview', '/api/platform/support/tickets']) {
    const r = await t.call(adm, 'GET', url); assert.strictEqual(r.status, 200, url); assert.ok(!has(r.body), url + ' leaks an applicant');
  }
  assert.strictEqual((await t.call(adm, 'GET', '/api/platform/restaurants/' + rid)).body.ok, false, 'detail of an applicant is not a restaurant');
  const fin = (await t.call(adm, 'GET', '/api/platform/finance/overview')).body;
  assert.ok(!/9900|99\.00/.test(JSON.stringify(fin.summary || fin).replace(/99900/g, '')), 'fees of applicants never count in MRR');
  await t.db.query(`DELETE FROM restaurants WHERE id IN ($1,$2)`, [rid, did]);
  const after = (await t.call(adm, 'GET', '/api/platform/dashboard')).body.dashboard;
  assert.deepStrictEqual(after.restaurants || after.counts || after, before.restaurants || before.counts || before, 'dashboard numbers are the same with and without applicants');
});

test('OB-10 a pending account cannot open the live channel (socket) either', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const hub = require('../src/support/hub'); hub.attach(t.server);
  const { io } = require('socket.io-client');
  const l = await login('pat@harbourbar', PW);   // approved by OB-5; make it pending again through the owner path: a fresh applicant
  require('../src/rateStore').reset();
  const r = await reg({ email: 'sock@example.test', username: 'sock@sockvenue', venueName: 'Sock Venue' });
  assert.strictEqual(r.body.ok, true);
  const tok = (await login('sock@sockvenue', PW)).body.token;
  const connect = (token) => new Promise((resolve) => {
    const s = io(t.base, { path: '/socket.io', auth: { kind: 'restaurant' }, extraHeaders: { Authorization: 'Bearer ' + token }, transports: ['websocket'], reconnection: false });
    s.on('connect', () => { s.close(); resolve('connected'); }); s.on('connect_error', () => { s.close(); resolve('refused'); });
    setTimeout(() => { s.close(); resolve('timeout'); }, 4000);
  });
  assert.strictEqual(await connect(tok), 'refused');
  assert.strictEqual(await connect(l.body.token), 'connected', 'an approved account still connects');
});
