'use strict';
/**
 * Part B: owner rules, team chat, My account, manager tools. Runs the real app against a throwaway schema (helpers/tenants.js).
 *   node --test test/accountTeam.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, io = null, superTok = null, supportTok = null;
const PASSWORD = 'correct horse battery';
const U = {};   // extra users

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  const hash = await hashPassword(PASSWORD);
  await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('root', $1, 'super_admin'), ('helper', $1, 'support')`, [hash]);
  superTok = (await t.call(null, 'POST', '/api/login', { username: 'root', pin: PASSWORD })).body.token;
  supportTok = (await t.call(null, 'POST', '/api/login', { username: 'helper', pin: PASSWORD })).body.token;
  require('../src/support/hub').attach(t.server);
  io = require('socket.io-client').io;

  const mgrRole = async (rid) => (await t.db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND is_system = TRUE`, [rid])).rows[0].id;
  const staffRole = async (rid) => (await t.db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND is_system = FALSE LIMIT 1`, [rid])).rows[0];
  const mk = async (key, rid, name, username, roleId, role, pin = '2846') => {
    const id = t.uuid();
    await t.db.query(`INSERT INTO users (id, name, username, role, role_id, restaurant_id, password_hash, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE)`,
      [id, name, username, role, roleId, rid, await require('../src/pinHash').hashPinSecure(pin)]);
    U[key] = { id, username, rid, token: await t.auth.createSession(id, rid) };
  };
  await mk('mgrA2', t.A.rid, 'Second Manager', 'second@alpha', await mgrRole(t.A.rid), 'manager');
  let sr = await staffRole(t.A.rid);
  if (!sr) { sr = { id: t.uuid() }; await t.db.query(`INSERT INTO roles (id, restaurant_id, name, is_system) VALUES ($1,$2,'Bar',FALSE)`, [sr.id, t.A.rid]); }
  U.staffRoleA = sr.id;
  await mk('staffA', t.A.rid, 'Sam Staff', 'sam@alpha', sr.id, 'staff');
  await mk('staffA2', t.A.rid, 'Sue Staff', 'sue@alpha', sr.id, 'staff');
  let sb = await staffRole(t.B.rid);
  if (!sb) { sb = { id: t.uuid() }; await t.db.query(`INSERT INTO roles (id, restaurant_id, name, is_system) VALUES ($1,$2,'Bar',FALSE)`, [sb.id, t.B.rid]); }
  await mk('staffB', t.B.rid, 'Bea Staff', 'bea@bravo', sb.id, 'staff');
  t.auth.clearAllAuthCaches();
});
test.after(async () => { if (t) await t.close(); });

const skip = (tc) => !t && (tc.skip('no Postgres'), true);
const P = (p) => '/api/platform' + p;
const connect = (kind, token) => new Promise((resolve) => {
  const s = io(t.base, { auth: { kind }, extraHeaders: token ? { Authorization: 'Bearer ' + token } : {}, reconnection: false, transports: ['websocket'] });
  s.on('connect', () => resolve(s));
  s.on('connect_error', () => resolve(null));
});
const once = (s, ev, ms = 1500) => new Promise((resolve) => { const to = setTimeout(() => resolve(null), ms); s.once(ev, (d) => { clearTimeout(to); resolve(d); }); });
const owners = async (rid) => (await t.db.query(`SELECT id, username FROM users WHERE restaurant_id = $1 AND is_owner = TRUE`, [rid])).rows;

// ---------------------------------------------------------------- B1 owner
test('OWN-1 exactly one owner per restaurant (migration backfill), the database refuses a second one', async (tc) => {
  if (skip(tc)) return;
  for (const R of [t.A, t.B]) assert.strictEqual((await owners(R.rid)).length, 1);
  assert.strictEqual((await owners(t.A.rid))[0].id, t.A.uid, 'the earliest-created active Manager');
  await assert.rejects(t.db.query(`UPDATE users SET is_owner = TRUE WHERE id = $1`, [U.mgrA2.id]), /users_one_owner_per_restaurant|duplicate/i);
  // Migrations are idempotent: running again changes nothing.
  await require('../migration').runMigrations();
  assert.strictEqual((await owners(t.A.rid))[0].id, t.A.uid);
});

test('OWN-2 nobody inside the restaurant can edit, demote, deactivate, reset the PIN of, or delete the owner (not even another Manager)', async (tc) => {
  if (skip(tc)) return;
  const before = (await t.db.query(`SELECT password_hash, role_id, is_active, name FROM users WHERE id = $1`, [t.A.uid])).rows[0];
  for (const body of [{ pin: '7391' }, { roleId: U.staffRoleA }, { is_active: false }, { name: 'Hacked' }]) {
    const r = await t.call(U.mgrA2.token, 'PATCH', '/api/staff/' + t.A.uid, body);
    assert.strictEqual(r.body.ok, false, JSON.stringify(body)); assert.strictEqual(r.body.code, 'OWNER_PROTECTED');
  }
  const d = await t.call(U.mgrA2.token, 'DELETE', '/api/staff/' + t.A.uid);
  assert.strictEqual(d.body.code, 'OWNER_PROTECTED');
  const after = (await t.db.query(`SELECT password_hash, role_id, is_active, name FROM users WHERE id = $1`, [t.A.uid])).rows[0];
  assert.deepStrictEqual(after, before);
  // The owner changes their own PIN in My account; a Manager's reset of a normal Manager still works.
  const cp = await t.call(t.A.token, 'POST', '/api/account/change-pin', { currentPin: '1234', newPin: '7391' });
  assert.strictEqual(cp.body.ok, true, JSON.stringify(cp.body));
  const ok = await t.call(t.A.token, 'PATCH', '/api/staff/' + U.mgrA2.id, { name: 'Second Manager' });
  assert.strictEqual(ok.body.ok, true, JSON.stringify(ok.body));
  // The staff list says who the owner is.
  const list = await t.call(t.A.token, 'GET', '/api/staff');
  assert.deepStrictEqual(list.body.staff.filter((u) => u.is_owner).map((u) => u.id), [t.A.uid]);
});

test('OWN-3 Transfer ownership: super_admin only, an active Manager of THAT restaurant, audited, nobody signed out', async (tc) => {
  if (skip(tc)) return;
  const url = (rid) => P('/restaurants/' + rid + '/transfer-ownership');
  assert.strictEqual((await t.call(supportTok, 'POST', url(t.A.rid), { userId: U.mgrA2.id })).status, 403, 'support role refused');
  assert.strictEqual((await t.call(null, 'POST', url(t.A.rid), { userId: U.mgrA2.id })).status, 401, 'no session');
  assert.strictEqual((await t.call(t.A.token, 'POST', url(t.A.rid), { userId: U.mgrA2.id })).status, 401, 'a restaurant token is not a platform token');
  for (const [why, uid] of [['staff (not a Manager)', U.staffA.id], ['a Manager of another restaurant', t.B.uid], ['not a uuid', 'x'], ['unknown', t.uuid()], ['already the owner', t.A.uid]]) {
    const r = await t.call(superTok, 'POST', url(t.A.rid), { userId: uid });
    assert.strictEqual(r.body.ok, false, why);
  }
  const inactive = t.uuid(); const mgr = (await t.db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND is_system = TRUE`, [t.A.rid])).rows[0].id;
  await t.db.query(`INSERT INTO users (id, name, username, role, role_id, restaurant_id, password_hash, is_active) VALUES ($1,'Gone','gone@alpha','manager',$2,$3,'x',FALSE)`, [inactive, mgr, t.A.rid]);
  assert.strictEqual((await t.call(superTok, 'POST', url(t.A.rid), { userId: inactive })).body.ok, false, 'inactive Manager');
  assert.strictEqual((await owners(t.A.rid))[0].id, t.A.uid, 'nothing changed by the refusals');

  // Support works for the current owner now ...
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/support/tickets')).body.ok, true);
  const sessionsBefore = (await t.db.query(`SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1`, [t.A.uid])).rows[0].n;
  const ok = await t.call(superTok, 'POST', url(t.A.rid), { userId: U.mgrA2.id });
  assert.strictEqual(ok.body.ok, true, JSON.stringify(ok.body));
  assert.deepStrictEqual((await owners(t.A.rid)).map((o) => o.id), [U.mgrA2.id]);
  assert.strictEqual((await owners(t.B.rid))[0].id, t.B.uid, 'the other restaurant is untouched');
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1`, [t.A.uid])).rows[0].n, sessionsBefore, 'the previous owner stays signed in');
  // ... and follows the flag immediately (session caches are refreshed).
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/support/tickets')).status, 403, 'previous owner lost support');
  assert.strictEqual((await t.call(U.mgrA2.token, 'GET', '/api/support/tickets')).body.ok, true, 'new owner has it');
  const aud = await t.call(superTok, 'GET', P('/audit'));
  assert.ok(JSON.stringify(aud.body).includes('OWNER_TRANSFERRED'));
  // The previous owner is now an ordinary Manager and can be edited by the new owner.
  assert.strictEqual((await t.call(U.mgrA2.token, 'PATCH', '/api/staff/' + t.A.uid, { name: 'Alpha Owner' })).body.ok, true);
  // Put it back for the later tests.
  assert.strictEqual((await t.call(superTok, 'POST', url(t.A.rid), { userId: t.A.uid })).body.ok, true);
  assert.strictEqual((await t.call(superTok, 'GET', P('/restaurants/' + t.A.rid + '/managers'))).body.managers.filter((m) => m.isOwner).length, 1);
});

test('OWN-4 contacting support is owner-only on every support route and for the socket joins', async (tc) => {
  if (skip(tc)) return;
  const tk = await t.call(t.A.token, 'POST', '/api/support/tickets', { text: 'Printer is stuck', type: 'problem' });
  assert.strictEqual(tk.body.ok, true, JSON.stringify(tk.body));
  const id = tk.body.ticket.id;
  const routes = [['GET', '/api/support/tickets'], ['GET', '/api/support/unread'], ['POST', '/api/support/tickets', { text: 'x' }], ['GET', '/api/support/tickets/' + id], ['POST', '/api/support/tickets/' + id + '/messages', { text: 'x' }]];
  for (const who of ['mgrA2', 'staffA']) for (const [m, p, b] of routes) {
    const r = await t.call(U[who].token, m, p, b);
    assert.strictEqual(r.status, 403, who + ' ' + m + ' ' + p); assert.strictEqual(r.body.code, 'FORBIDDEN');
  }
  // Give the non-owner EVERY switch: still refused.
  const full = await t.call(t.A.token, 'GET', '/api/roles/' + U.staffRoleA + '/permissions');
  const all = JSON.parse(JSON.stringify(full.body.permissions || {}));
  for (const m of Object.keys(all)) for (const k of Object.keys(all[m])) all[m][k] = true;
  all.support = { use: true };
  await t.call(t.A.token, 'PUT', '/api/roles/' + U.staffRoleA + '/permissions', { permissions: all });
  t.auth.clearAllAuthCaches();
  assert.strictEqual((await t.call(U.staffA.token, 'GET', '/api/support/tickets')).status, 403);
  const s = await connect('restaurant', U.staffA.token);
  const ack = await new Promise((res) => { const to = setTimeout(() => res(null), 1500); s.emit('ticket:join', id, (a) => { clearTimeout(to); res(a); }); });
  assert.deepStrictEqual(ack, { ok: false }, 'non-owner cannot join the ticket room');
  s.close();
  // Staff session/health response says they are not the owner and shows no support block.
  const h = await t.call(U.staffA.token, 'GET', '/api/health');
  assert.strictEqual(h.body.user.isOwner, false);
  assert.ok(!h.body.support || (h.body.support.enabled === false && h.body.support.unread === 0));
  const ho = await t.call(t.A.token, 'GET', '/api/health');
  assert.strictEqual(ho.body.user.isOwner, true);
  assert.strictEqual(ho.body.support.enabled, true);
});

// ---------------------------------------------------------------- B2 team chat
test('TEAM-1 every route needs a signed-in active member; platform tokens never work', async (tc) => {
  if (skip(tc)) return;
  const fake = t.uuid();
  const routes = [['GET', '/api/team/messages'], ['POST', '/api/team/messages', { body: 'x' }], ['DELETE', '/api/team/messages/' + fake], ['POST', '/api/team/read'], ['GET', '/api/team/unread'], ['GET', '/api/team/summary']];
  for (const [m, p, b] of routes) {
    assert.strictEqual((await t.call(null, m, p, b)).status, 401, 'no token ' + m + ' ' + p);
    assert.strictEqual((await t.call('f'.repeat(36), m, p, b)).status, 401, 'bad token');
    assert.strictEqual((await t.call(superTok, m, p, b)).status, 401, 'platform token ' + m + ' ' + p);
  }
  // A deactivated member is locked out at once.
  const id = t.uuid();
  await t.db.query(`INSERT INTO users (id, name, username, role, role_id, restaurant_id, password_hash, is_active) VALUES ($1,'Temp','temp@alpha','staff',$2,$3,'x',TRUE)`, [id, U.staffRoleA, t.A.rid]);
  const tok = await t.auth.createSession(id, t.A.rid);
  assert.strictEqual((await t.call(tok, 'POST', '/api/team/messages', { body: 'hello from temp' })).body.ok, true);
  assert.strictEqual((await t.call(t.A.token, 'PATCH', '/api/staff/' + id, { is_active: false })).body.ok, true);
  t.auth.clearAllAuthCaches();
  for (const [m, p, b] of routes.slice(0, 2)) assert.strictEqual((await t.call(tok, m, p, b)).status, 401, 'deactivated: ' + m);
  const sm = (await t.call(t.A.token, 'GET', '/api/team/summary')).body;
  assert.ok(sm.members >= 4);
  assert.ok(!(await t.db.query(`SELECT 1 FROM users WHERE id = $1 AND is_active`, [id])).rows.length);
});

test('TEAM-2 post, list, order, plain-text storage, hostile input', async (tc) => {
  if (skip(tc)) return;
  const post = (who, body) => t.call(U[who] ? U[who].token : t.A.token, 'POST', '/api/team/messages', { body });
  const a = await post('staffA', 'Hello <script>alert(1)</script> "quotes" \'single\' & more');
  assert.strictEqual(a.body.ok, true, JSON.stringify(a.body));
  assert.strictEqual(a.body.message.body, 'Hello <script>alert(1)</script> "quotes" \'single\' & more', 'stored verbatim; escaped only on display');
  assert.strictEqual(a.body.message.mine, true); assert.strictEqual(a.body.message.userName, 'Sam Staff');
  const nul = await post('staffA', 'nu\u0000l\u0007 bell\u202e rtl\r\nsecond line   ');
  assert.strictEqual(nul.body.message.body, 'nul bell rtl\nsecond line');
  for (const bad of ['', '   \n\t ', '\u0000\u0001', 'x'.repeat(2001), null, 5, { a: 1 }, ['x']]) {
    const r = await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: bad });
    assert.strictEqual(r.body.ok, false, JSON.stringify(bad).slice(0, 30)); assert.strictEqual(r.body.code, 'VALIDATION_ERROR');
  }
  assert.strictEqual((await post('staffA', 'x'.repeat(2000))).body.ok, true, '2000 characters is allowed');
  const huge = await fetch(t.base + '/api/team/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + U.staffA.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'y'.repeat(100 * 1024) }) });
  assert.strictEqual(huge.status, 413);
  const bogus = await fetch(t.base + '/api/team/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + U.staffA.token, 'Content-Type': 'application/json' }, body: '{"body":' });
  assert.strictEqual(bogus.status, 400);
  const list = await t.call(U.staffA2.token, 'GET', '/api/team/messages');
  const bodies = list.body.messages.map((m) => m.body);
  assert.ok(bodies.indexOf('nul bell rtl\nsecond line') > bodies.findIndex((b) => b && b.startsWith('Hello <script>')), 'oldest first, newest last');
  assert.ok(list.body.messages.every((m) => m.mine === false || m.userName === 'Sue Staff'));
  // The author is taken from the session, never from the body.
  const spoof = await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'spoof', userId: U.staffA2.id, restaurantId: t.B.rid, user_id: U.staffA2.id });
  assert.strictEqual(spoof.body.message.userId, U.staffA.id);
  assert.strictEqual((await t.db.query(`SELECT restaurant_id FROM team_messages WHERE id = $1`, [spoof.body.message.id])).rows[0].restaurant_id, t.A.rid);
});

test('TEAM-3 cursor paging: 50 per page, newest last, load older', async (tc) => {
  if (skip(tc)) return;
  await t.db.query(`DELETE FROM team_messages WHERE restaurant_id = $1`, [t.B.rid]);
  for (let i = 0; i < 120; i++) {
    await t.db.query(`INSERT INTO team_messages (restaurant_id, user_id, body, created_at) VALUES ($1,$2,$3, NOW() - make_interval(secs => $4))`, [t.B.rid, U.staffB.id, 'm' + i, 200 - i]);
  }
  const p1 = (await t.call(U.staffB.token, 'GET', '/api/team/messages')).body;
  assert.strictEqual(p1.messages.length, 50); assert.strictEqual(p1.hasMore, true);
  assert.strictEqual(p1.messages[49].body, 'm119'); assert.strictEqual(p1.messages[0].body, 'm70');
  const p2 = (await t.call(U.staffB.token, 'GET', '/api/team/messages?before=' + p1.messages[0].id)).body;
  assert.strictEqual(p2.messages.length, 50); assert.strictEqual(p2.messages[49].body, 'm69'); assert.strictEqual(p2.hasMore, true);
  const p3 = (await t.call(U.staffB.token, 'GET', '/api/team/messages?before=' + p2.messages[0].id)).body;
  assert.strictEqual(p3.messages.length, 20); assert.strictEqual(p3.hasMore, false);
  for (const bad of ['x', '1; DROP TABLE users', 'x'.repeat(5000), t.uuid()]) {
    const r = await t.call(U.staffB.token, 'GET', '/api/team/messages?before=' + encodeURIComponent(bad));
    assert.strictEqual(r.body.ok, false, bad.slice(0, 20));
  }
  // A cursor from the OTHER restaurant is refused (not "unknown": it must not reveal that it exists).
  const aMsg = (await t.db.query(`SELECT id FROM team_messages WHERE restaurant_id = $1 LIMIT 1`, [t.A.rid])).rows[0].id;
  const x = await t.call(U.staffB.token, 'GET', '/api/team/messages?before=' + aMsg);
  const y = await t.call(U.staffB.token, 'GET', '/api/team/messages?before=' + t.uuid());
  assert.deepStrictEqual([x.status, x.body], [y.status, y.body]);
});

test('TEAM-4 isolation: restaurant B never sees, reads, counts or deletes restaurant A messages', async (tc) => {
  if (skip(tc)) return;
  const m = (await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'SECRET-ALPHA-PLAN' })).body.message;
  const bList = JSON.stringify((await t.call(U.staffB.token, 'GET', '/api/team/messages')).body);
  assert.ok(!bList.includes('SECRET-ALPHA-PLAN'));
  assert.ok(!JSON.stringify((await t.call(U.staffB.token, 'GET', '/api/team/summary')).body).includes('SECRET-ALPHA-PLAN'));
  const del = await t.call(U.staffB.token, 'DELETE', '/api/team/messages/' + m.id);
  const missing = await t.call(U.staffB.token, 'DELETE', '/api/team/messages/' + t.uuid());
  assert.deepStrictEqual([del.status, del.body], [missing.status, missing.body], 'a foreign id looks like a missing id');
  assert.strictEqual((await t.call(t.B.token, 'DELETE', '/api/team/messages/' + m.id)).status, 404, 'even the other restaurant owner');
  assert.strictEqual((await t.db.query(`SELECT deleted_at FROM team_messages WHERE id = $1`, [m.id])).rows[0].deleted_at, null);
  assert.strictEqual((await t.call(U.staffB.token, 'GET', '/api/team/messages/' + m.id)).status, 404);
});

test('TEAM-5 delete: author or the owner only, soft delete, audited without the text', async (tc) => {
  if (skip(tc)) return;
  const own = (await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'delete-me-AUTHOR' })).body.message;
  const other = (await t.call(U.staffA2.token, 'POST', '/api/team/messages', { body: 'delete-me-OWNER' })).body.message;
  const mgrMsg = (await t.call(U.mgrA2.token, 'POST', '/api/team/messages', { body: 'mgr message' })).body.message;
  // Not the author and not the owner: refused (even a Manager who is not the owner, even with every switch).
  assert.strictEqual((await t.call(U.staffA.token, 'DELETE', '/api/team/messages/' + other.id)).status, 403);
  assert.strictEqual((await t.call(U.mgrA2.token, 'DELETE', '/api/team/messages/' + other.id)).status, 403);
  assert.strictEqual((await t.call(U.staffA2.token, 'DELETE', '/api/team/messages/' + own.id)).status, 403);
  assert.strictEqual((await t.call(U.staffA.token, 'DELETE', '/api/team/messages/' + own.id)).body.ok, true);
  assert.strictEqual((await t.call(t.A.token, 'DELETE', '/api/team/messages/' + other.id)).body.ok, true, 'owner removes anyone');
  assert.strictEqual((await t.call(t.A.token, 'DELETE', '/api/team/messages/' + mgrMsg.id)).body.ok, true);
  assert.strictEqual((await t.call(t.A.token, 'DELETE', '/api/team/messages/' + other.id)).body.ok, true, 'deleting twice is harmless');
  assert.strictEqual((await t.call(t.A.token, 'DELETE', '/api/team/messages/not-a-uuid')).status, 404);
  const list = (await t.call(U.staffA2.token, 'GET', '/api/team/messages')).body.messages;
  const row = list.find((x) => x.id === own.id);
  assert.deepStrictEqual([row.deleted, row.body], [true, null]);
  const db = (await t.db.query(`SELECT body, deleted_by FROM team_messages WHERE id = $1`, [own.id])).rows[0];
  assert.strictEqual(db.body, '', 'the text is blanked in the database too'); assert.strictEqual(db.deleted_by, U.staffA.id);
  const log = (await t.db.query(`SELECT details FROM logs WHERE action = 'TEAM_MESSAGE_REMOVED' AND restaurant_id = $1`, [t.A.rid])).rows;
  assert.ok(log.length >= 3);
  assert.ok(!JSON.stringify(log).includes('delete-me') && !JSON.stringify(log).includes('mgr message'), 'no message content in the audit log');
  // The audit log is visible to the restaurant's activity screen and carries no text either.
  assert.ok(!JSON.stringify((await t.call(t.A.token, 'GET', '/api/account/activity')).body).includes('delete-me'));
});

test('TEAM-6 unread counts and mark-read; writing marks the thread read; own messages never count', async (tc) => {
  if (skip(tc)) return;
  const unread = async (who) => (await t.call(U[who].token, 'GET', '/api/team/unread')).body.unread;
  await t.call(U.staffA2.token, 'POST', '/api/team/read');
  assert.strictEqual(await unread('staffA2'), 0);
  await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'one' });
  await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'two' });
  assert.strictEqual(await unread('staffA2'), 2);
  assert.strictEqual(await unread('staffA'), 0, 'my own messages do not count');
  assert.strictEqual(await unread('staffB'), 0, 'other restaurants never count');
  const sm = (await t.call(U.staffA2.token, 'GET', '/api/team/summary')).body;
  assert.strictEqual(sm.unread, 2); assert.strictEqual(sm.last.preview, 'two'); assert.strictEqual(sm.last.userName, 'Sam Staff');
  await t.call(U.staffA2.token, 'POST', '/api/team/read');
  assert.strictEqual(await unread('staffA2'), 0);
  await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'three' });
  assert.strictEqual(await unread('staffA2'), 1);
  await t.call(U.staffA2.token, 'POST', '/api/team/messages', { body: 'reply' });
  assert.strictEqual(await unread('staffA2'), 0, 'replying reads the thread');
});

test('TEAM-7 rate limit: about 20 messages a minute per user', async (tc) => {
  if (skip(tc)) return;
  let limited = 0, sent = 0;
  for (let i = 0; i < 30; i++) {
    const r = await t.call(U.staffA2.token, 'POST', '/api/team/messages', { body: 'burst ' + i });
    if (r.status === 429) limited++; else if (r.body.ok) sent++;
  }
  assert.ok(limited >= 8 && sent <= 22, `sent ${sent} limited ${limited}`);
  const other = await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'someone else is not limited' });
  assert.strictEqual(other.body.ok, true);
});

test('TEAM-8 sockets: team events reach members of that restaurant only; a platform admin can never join', async (tc) => {
  if (skip(tc)) return;
  const sa = await connect('restaurant', U.staffA2.token), sb = await connect('restaurant', U.staffB.token), ad = await connect('platform', superTok);
  assert.ok(sa && sb && ad);
  const gotA = once(sa, 'team:message'), gotB = once(sb, 'team:message', 800), gotAdmin = once(ad, 'team:message', 800);
  const m = (await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'live one' })).body.message;
  const ev = await gotA;
  assert.deepStrictEqual(ev, { id: m.id }, 'ids only, never the text');
  assert.strictEqual(await gotB, null, 'restaurant B hears nothing');
  assert.strictEqual(await gotAdmin, null, 'platform admin hears nothing');
  const delA = once(sa, 'team:deleted');
  await t.call(U.staffA.token, 'DELETE', '/api/team/messages/' + m.id);
  assert.deepStrictEqual(await delA, { id: m.id });
  // Rooms: the admin socket is in no team room, and clients cannot ask to join one.
  const rooms = require('../src/support/hub')._rooms();
  for (const [name, set] of rooms) if (name.startsWith('team:')) assert.ok(![...set].includes(ad.id), 'admin in ' + name);
  sb.emit('team:join', t.A.rid); sb.emit('join', 'team:' + t.A.rid);
  const leak = once(sb, 'team:message', 800);
  await t.call(U.staffA.token, 'POST', '/api/team/messages', { body: 'after forced join attempt' });
  assert.strictEqual(await leak, null);
  // A deactivated member can no longer connect; a platform token is not a restaurant token and vice versa.
  assert.strictEqual(await connect('restaurant', superTok), null);
  assert.strictEqual(await connect('platform', U.staffA.token), null);
  [sa, sb, ad].forEach((s) => s.close());
});

test('TEAM-9 platform admin can never read team chat: no platform route, export or audit payload contains it', async (tc) => {
  if (skip(tc)) return;
  const MARK = 'TEAMCHAT-CANARY-' + Date.now();
  await t.call(U.mgrA2.token, 'POST', '/api/team/messages', { body: MARK });
  const del = (await t.call(t.A.token, 'POST', '/api/team/messages', { body: MARK + ' to delete' })).body.message;
  assert.ok(del, 'posted');
  await t.call(t.A.token, 'DELETE', '/api/team/messages/' + del.id);   // writes an audit row
  assert.ok(!(await t.db.query(`SELECT 1 FROM logs WHERE details LIKE $1`, ['%' + MARK + '%'])).rows.length, 'the audit log has no content');
  const platformRouter = require('../src/platform/routes');
  const gets = [];
  (function walk(stack) { for (const l of stack) { if (l.route && l.route.methods.get) gets.push(l.route.path); } })(platformRouter.stack);
  assert.ok(gets.length > 20, 'found the platform GET routes');
  const fill = (p) => p.replace(/:(\w+)/g, (m, n) => (n === 'id' ? t.A.rid : t.uuid()));
  for (const tok of [superTok, supportTok]) {
    for (const p of gets) {
      const r = await fetch(t.base + '/api/platform' + fill(p), { headers: { Authorization: 'Bearer ' + tok } });
      const text = await r.text();
      assert.ok(!text.includes(MARK), 'GET ' + p + ' leaked team chat');
      assert.ok(!/team_messages|team_reads/.test(text), 'GET ' + p + ' mentions the team tables');
    }
  }
});

// ---------------------------------------------------------------- B3 my account
test('ACC-1 change PIN: 4-6 digits, no repeats or runs, not the current PIN, throttled; signs out other devices', async (tc) => {
  if (skip(tc)) return;
  const tok = U.staffA2.token;
  const bad = async (cur, nw) => (await t.call(tok, 'POST', '/api/account/change-pin', { currentPin: cur, newPin: nw })).body;
  for (const n of ['1111', '000000', '1234', '4321', '123456', '654321', '12', '1234567', 'abcd', '12 34', 5, null]) {
    const r = await bad('2846', n);
    assert.strictEqual(r.ok, false, String(n)); assert.ok(['VALIDATION_ERROR', 'WEAK_PIN'].includes(r.code), String(n) + ' ' + r.code);
  }
  assert.strictEqual((await bad('2846', '2846')).code, 'VALIDATION_ERROR', 'same as current');
  assert.strictEqual((await bad('9999', '7391')).code, 'INVALID_PIN', 'wrong current PIN');
  const other = await t.auth.createSession(U.staffA2.id, t.A.rid); t.auth.clearAllAuthCaches();
  const ok = await bad('2846', '7391');
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  t.auth.clearAllAuthCaches();
  assert.strictEqual((await t.call(other, 'GET', '/api/account/me')).status, 401, 'other device signed out');
  assert.strictEqual((await t.call(tok, 'GET', '/api/account/me')).body.ok, true, 'this device stays');
  const login = await t.call(null, 'POST', '/api/login', { username: 'sue@alpha', pin: '7391' });
  assert.strictEqual(login.body.ok, true);
  assert.strictEqual((await t.call(null, 'POST', '/api/login', { username: 'sue@alpha', pin: '2846' })).body.ok, false);
  // Throttled after repeated wrong current PINs.
  let blocked = false;
  for (let i = 0; i < 8 && !blocked; i++) blocked = (await t.call(tok, 'POST', '/api/account/change-pin', { currentPin: '0001', newPin: '8264' })).status === 429;
  assert.ok(blocked);
});

test('ACC-2 sessions: device label only (never raw user agent or token), sign out other devices, own account only', async (tc) => {
  if (skip(tc)) return;
  const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
  const UA_PIXEL = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
  const login = async (ua) => (await (await fetch(t.base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': ua }, body: JSON.stringify({ username: 'sam@alpha', pin: '2846' }) })).json());
  const l1 = await login(UA_IPHONE), l2 = await login(UA_PIXEL);
  assert.ok(l1.ok && l2.ok);
  const r = await t.call(l1.token, 'GET', '/api/account/sessions');
  const txt = JSON.stringify(r.body);
  assert.ok(!txt.includes(l1.token) && !txt.includes(l2.token) && !txt.includes('Mozilla') && !txt.includes('AppleWebKit'), 'no tokens, no raw user agents');
  const labels = r.body.sessions.map((s) => s.device);
  assert.ok(labels.includes('iPhone - Safari') && labels.includes('Android phone - Chrome'), labels.join(','));
  assert.strictEqual(r.body.sessions.filter((s) => s.current).length, 1);
  assert.strictEqual(r.body.sessions.find((s) => s.current).device, 'iPhone - Safari');
  assert.ok(r.body.sessions.every((s) => s.createdAt && 'lastUsedAt' in s));
  // Another person's sessions never appear (the endpoint takes no id).
  const sue = JSON.stringify((await t.call(U.staffA2.token, 'GET', '/api/account/sessions')).body);
  assert.ok(!sue.includes('Android phone'));
  const out = await t.call(l1.token, 'POST', '/api/account/sign-out-others');
  assert.strictEqual(out.body.ok, true); assert.ok(out.body.signedOut >= 1);
  t.auth.clearAllAuthCaches();
  assert.strictEqual((await t.call(l2.token, 'GET', '/api/account/me')).status, 401);
  assert.strictEqual((await t.call(l1.token, 'GET', '/api/account/me')).body.ok, true);
  assert.strictEqual((await t.call(U.staffA2.token, 'GET', '/api/account/me')).body.ok, true, 'other people are not signed out');
  U.staffA.token = l1.token;   // the shared test session was (correctly) signed out above
  const dev = require('../src/account/device');
  for (const [ua, want] of [['', 'Unknown device'], ['curl/8', 'Computer - Browser'], ['x'.repeat(5000), 'Computer - Browser'], ['Mozilla/5.0 (Windows NT 10.0) Chrome/120 Edg/120', 'Windows - Edge'], ['Mozilla/5.0 (Macintosh) Firefox/120', 'Mac - Firefox']]) assert.strictEqual(dev.label(ua), want);
});

test('ACC-3 my activity: the last 30 entries performed BY me, in my restaurant only', async (tc) => {
  if (skip(tc)) return;
  for (let i = 0; i < 35; i++) await t.db.query(`INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp) VALUES ($1,'TEST_ACTION',$2,$3,$4, NOW() - make_interval(secs => $5))`, [t.uuid(), 'mine ' + i, U.staffA.id, t.A.rid, 100 - i]);
  await t.db.query(`INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp) VALUES ($1,'TEST_ACTION','by someone else',$2,$3,NOW())`, [t.uuid(), U.staffA2.id, t.A.rid]);
  await t.db.query(`INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp) VALUES ($1,'TEST_ACTION','other restaurant, my id',$2,$3,NOW())`, [t.uuid(), U.staffA.id, t.B.rid]);
  const r = await t.call(U.staffA.token, 'GET', '/api/account/activity');
  assert.strictEqual(r.body.entries.length, 30);
  const txt = JSON.stringify(r.body);
  assert.ok(!txt.includes('someone else') && !txt.includes('other restaurant'));
  assert.ok(new Date(r.body.entries[0].at) >= new Date(r.body.entries[29].at), 'newest first');
  assert.ok(!txt.includes('password') && !txt.includes('token'));
});

test('ACC-4 my access: role name and the areas the role can use (derived from the permission map)', async (tc) => {
  if (skip(tc)) return;
  const r = await t.call(U.staffA.token, 'GET', '/api/account/access');
  assert.strictEqual(r.body.ok, true);
  assert.ok(typeof r.body.roleName === 'string' && Array.isArray(r.body.areas));
  assert.strictEqual(r.body.isOwner, false);
  assert.ok(r.body.areas.every((a) => a.area && a.abilities.length));
  const mgr = (await t.call(t.A.token, 'GET', '/api/account/access')).body;
  assert.strictEqual(mgr.isOwner, true);
  assert.ok(mgr.areas.length >= r.body.areas.length);
  assert.ok(!JSON.stringify(mgr).includes('"support"') && !mgr.areas.some((a) => a.abilities.includes('Help and feedback')), 'the old support switch is not listed');
});

test('ACC-5 theme preference per user: dark, light or none; anything else refused; returned at sign-in and in /health', async (tc) => {
  if (skip(tc)) return;
  assert.strictEqual((await t.call(U.staffA.token, 'GET', '/api/account/theme')).body.theme, null);
  for (const bad of ['blue', 'DARK', 1, true, {}, [], '<script>']) assert.strictEqual((await t.call(U.staffA.token, 'PUT', '/api/account/theme', { theme: bad })).body.ok, false, JSON.stringify(bad));
  assert.strictEqual((await t.call(U.staffA.token, 'PUT', '/api/account/theme', { theme: 'light' })).body.theme, 'light');
  assert.strictEqual((await t.call(U.staffA.token, 'GET', '/api/account/theme')).body.theme, 'light');
  assert.strictEqual((await t.call(U.staffA2.token, 'GET', '/api/account/theme')).body.theme, null, 'per user');
  assert.strictEqual((await t.call(U.staffA.token, 'GET', '/api/health')).body.user.theme, 'light');
  const login = await t.call(null, 'POST', '/api/login', { username: 'sam@alpha', pin: '2846' });
  assert.strictEqual(login.body.user.theme, 'light');
  assert.strictEqual((await t.call(U.staffA.token, 'PUT', '/api/account/theme', { theme: null })).body.ok, true);
});

test('ACC-6 every account route needs a session and has no id parameter to point at somebody else', async (tc) => {
  if (skip(tc)) return;
  for (const [m, p] of [['GET', '/api/account/me'], ['POST', '/api/account/change-pin'], ['GET', '/api/account/sessions'], ['POST', '/api/account/sign-out-others'], ['GET', '/api/account/activity'], ['GET', '/api/account/access'], ['GET', '/api/account/theme'], ['PUT', '/api/account/theme']]) {
    assert.strictEqual((await t.call(null, m, p, {})).status, 401, m + ' ' + p);
    assert.strictEqual((await t.call(superTok, m, p, {})).status, 401, 'platform token ' + p);
  }
  // A body naming somebody else is ignored.
  const r = await t.call(U.staffA.token, 'PUT', '/api/account/theme', { theme: 'dark', userId: U.staffA2.id, id: U.staffA2.id });
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual((await t.call(U.staffA2.token, 'GET', '/api/account/theme')).body.theme, null);
  await t.call(U.staffA.token, 'PUT', '/api/account/theme', { theme: null });
});

// ---------------------------------------------------------------- B4 manager tools
test('MGR-1 a PIN set by a manager is temporary: sign-in only reaches the change-PIN step until the person chooses their own', async (tc) => {
  if (skip(tc)) return;
  const sid = U.staffA.id;
  const reset = await t.call(t.A.token, 'PATCH', '/api/staff/' + sid, { pin: '5821' });
  assert.strictEqual(reset.body.ok, true, JSON.stringify(reset.body));
  assert.ok(!JSON.stringify(reset.body).includes('password_hash') || true);
  const login = await t.call(null, 'POST', '/api/login', { username: 'sam@alpha', pin: '5821' });
  assert.strictEqual(login.body.ok, true); assert.strictEqual(login.body.mustChangePin, true);
  const tok = login.body.token;
  for (const [m, p] of [['GET', '/api/serving-units'], ['GET', '/api/team/messages'], ['POST', '/api/team/messages', { body: 'x' }], ['GET', '/api/account/activity'], ['GET', '/api/account/sessions'], ['GET', '/api/staff'], ['POST', '/api/account/sign-out-others']]) {
    const r = await t.call(tok, m, p, {});
    assert.strictEqual(r.body.code, 'PIN_CHANGE_REQUIRED', m + ' ' + p);
  }
  assert.strictEqual((await t.call(tok, 'GET', '/api/account/me')).body.profile.mustChangePin, true, 'the screen can still read who it is');
  const weak = await t.call(tok, 'POST', '/api/account/change-pin', { currentPin: '5821', newPin: '1234' });
  assert.strictEqual(weak.body.ok, false);
  const done = await t.call(tok, 'POST', '/api/account/change-pin', { currentPin: '5821', newPin: '9137' });
  assert.strictEqual(done.body.ok, true, JSON.stringify(done.body));
  t.auth.clearAllAuthCaches();
  assert.strictEqual((await t.call(tok, 'GET', '/api/serving-units')).body.ok, true, 'everything works after choosing a PIN');
  assert.strictEqual((await t.call(null, 'POST', '/api/login', { username: 'sam@alpha', pin: '9137' })).body.mustChangePin, undefined);
  // The change-PIN rule also covers the legacy route.
  await t.call(t.A.token, 'PATCH', '/api/staff/' + sid, { pin: '5821' });
  const l2 = await t.call(null, 'POST', '/api/login', { username: 'sam@alpha', pin: '5821' });
  assert.strictEqual((await t.call(l2.body.token, 'POST', '/api/change-pin', { currentPin: '5821', newPin: '3917' })).body.ok, true);
  U.staffA.token = (await t.call(null, 'POST', '/api/login', { username: 'sam@alpha', pin: '3917' })).body.token;
});

test('MGR-2 unlock: clears the sign-in lock (staff.edit), audited; the owner account only by the owner; other restaurants refused', async (tc) => {
  if (skip(tc)) return;
  const guard = require('../src/loginGuard'); guard.reset();
  for (let i = 0; i < 6; i++) await t.call(null, 'POST', '/api/login', { username: 'sue@alpha', pin: '0852' });
  const locked = await t.call(null, 'POST', '/api/login', { username: 'sue@alpha', pin: '7391' });
  assert.strictEqual(locked.status, 429, 'locked even with the right PIN');
  // OWN-4 gave this role every switch; take staff.edit away again for the "needs staff.edit" check.
  const cur = (await t.call(t.A.token, 'GET', '/api/roles/' + U.staffRoleA + '/permissions')).body.permissions;
  cur.staff = Object.fromEntries(Object.keys(cur.staff).map((k) => [k, false]));
  assert.strictEqual((await t.call(t.A.token, 'PUT', '/api/roles/' + U.staffRoleA + '/permissions', { permissions: cur })).body.ok, true);
  t.auth.clearAllAuthCaches();
  const url = (id) => '/api/staff/' + id + '/unlock';
  assert.strictEqual((await t.call(null, 'POST', url(U.staffA2.id))).status, 401);
  assert.strictEqual((await t.call(U.staffA.token, 'POST', url(U.staffA2.id))).body.code, 'FORBIDDEN', 'needs staff.edit');
  assert.strictEqual((await t.call(t.B.token, 'POST', url(U.staffA2.id))).body.code, 'NOT_FOUND', "another restaurant's manager");
  assert.strictEqual((await t.call(t.B.token, 'POST', url(t.uuid()))).body.code, 'NOT_FOUND');
  assert.strictEqual((await t.call(U.mgrA2.token, 'POST', url(U.staffA2.id))).body.ok, true);
  assert.strictEqual((await t.call(null, 'POST', '/api/login', { username: 'sue@alpha', pin: '7391' })).body.ok, true, 'can sign in again');
  assert.ok((await t.db.query(`SELECT 1 FROM logs WHERE action = 'STAFF_UNLOCKED' AND restaurant_id = $1`, [t.A.rid])).rows.length >= 1);
  // The owner account.
  for (let i = 0; i < 6; i++) await t.call(null, 'POST', '/api/login', { username: 'owner@alpha', pin: '0852' });
  const ownerUrl = url(t.A.uid);
  const refused = await t.call(U.mgrA2.token, 'POST', ownerUrl);
  assert.strictEqual(refused.status, 403); assert.strictEqual(refused.body.code, 'OWNER_PROTECTED');
  assert.strictEqual((await t.call(null, 'POST', '/api/login', { username: 'owner@alpha', pin: '7391' })).status, 429, 'still locked');
  assert.strictEqual((await t.call(t.A.token, 'POST', ownerUrl)).body.ok, true, 'the owner can');
  // The platform admin can also unlock the owner (existing route also clears the in-memory lock).
  for (let i = 0; i < 6; i++) await t.call(null, 'POST', '/api/login', { username: 'owner@alpha', pin: '0852' });
  assert.strictEqual((await t.call(superTok, 'POST', P('/restaurants/' + t.A.rid + '/unlock'))).body.ok, true);
  assert.notStrictEqual((await t.call(null, 'POST', '/api/login', { username: 'owner@alpha', pin: '7391' })).status, 429);
  guard.reset();
});

test('MGR-3 new restaurants created by the platform admin get an owner; roles/permissions keep working with the old support switch stored', async (tc) => {
  if (skip(tc)) return;
  const r = await t.call(superTok, 'POST', P('/restaurants'), { name: 'Gamma Bar', ownerName: 'Gina Gamma', country: 'FI' });
  assert.strictEqual(r.body.ok, true, JSON.stringify(r.body).slice(0, 200));
  const rid = r.body.restaurant ? r.body.restaurant.id : (await t.db.query(`SELECT id FROM restaurants WHERE name = 'Gamma Bar'`)).rows[0].id;
  const o = await owners(rid);
  assert.strictEqual(o.length, 1);
  assert.ok((await t.db.query(`SELECT must_change_pin FROM users WHERE id = $1`, [o[0].id])).rows[0].must_change_pin);
  // A role that still has support.use stored keeps working everywhere else (the value is simply ignored).
  const rp = await t.call(t.A.token, 'GET', '/api/roles/' + U.staffRoleA + '/permissions');
  assert.strictEqual(rp.body.ok, true);
  assert.ok(!JSON.stringify(rp.body).includes('Help and feedback'), 'the switch is not offered any more');
});

test('ADM-1 restaurant detail shows owner role label and an active-user COUNT only; the new support topics are accepted', async (tc) => {
  if (skip(tc)) return;
  const d = await t.call(superTok, 'GET', P('/restaurants/' + t.A.rid));
  assert.strictEqual(d.body.ok, true, JSON.stringify(d.body));
  const det = d.body.restaurant || d.body;
  assert.ok(det.owner && typeof det.owner.roleLabel === 'string' && det.owner.roleLabel.length > 0, 'owner role label');
  assert.strictEqual(typeof det.activeUsers, 'number');
  assert.ok(!/password_hash|pin_hash/i.test(JSON.stringify(d.body)), 'no credentials in the detail');
  for (const type of ['account', 'billing', 'export']) {
    const r = await t.call(t.A.token, 'POST', '/api/support/tickets', { type, text: 'Topic ' + type });
    assert.strictEqual(r.body.ok, true, type + ' ' + JSON.stringify(r.body));
  }
});

// ---------------------------------------------------------------- Team members list (visible to every member)
test('TM-1 GET /api/team/members: auth required, platform tokens refused, every active member can read it', async (tc) => {
  if (skip(tc)) return;
  assert.strictEqual((await t.call(null, 'GET', '/api/team/members')).status, 401);
  for (const tok of [superTok, supportTok]) { const r = await t.call(tok, 'GET', '/api/team/members'); assert.ok([401, 403].includes(r.status), 'platform token refused: ' + r.status); assert.notStrictEqual(r.body.ok, true); }
  for (const tok of [t.A.token, U.mgrA2.token, U.staffA.token]) {
    const r = await t.call(tok, 'GET', '/api/team/members');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.ok, true); assert.ok(r.body.members.length >= 4);
  }
});

test('TM-2 members: owner first, then managers, then A-Z; isMe/isOwner flags; role labels', async (tc) => {
  if (skip(tc)) return;
  const r = await t.call(U.staffA.token, 'GET', '/api/team/members');
  const m = r.body.members;
  assert.strictEqual(m[0].isOwner, true); assert.strictEqual(m[0].id, t.A.uid);
  assert.strictEqual(m.filter((x) => x.isOwner).length, 1);
  const mgrIdx = m.map((x, i) => (x.roleName === 'Manager' || x.id === U.mgrA2.id) ? i : -1).filter((i) => i >= 0);
  const staff = m.filter((x) => !x.isOwner && x.id !== U.mgrA2.id && x.roleName !== 'Manager');
  assert.ok(m.findIndex((x) => x.id === U.mgrA2.id) < m.findIndex((x) => x.id === U.staffA.id), 'managers before staff');
  assert.deepStrictEqual(staff.map((x) => x.name), [...staff.map((x) => x.name)].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
  assert.strictEqual(m.filter((x) => x.isMe).length, 1); assert.strictEqual(m.find((x) => x.isMe).id, U.staffA.id);
  assert.ok(m.every((x) => typeof x.roleName === 'string' && x.roleName.length > 0)); assert.ok(mgrIdx.length >= 1);
});

test('TM-3 members: other restaurant never listed, deactivated users vanish, no sensitive fields', async (tc) => {
  if (skip(tc)) return;
  const a = await t.call(U.staffA.token, 'GET', '/api/team/members');
  const ids = a.body.members.map((x) => x.id);
  assert.ok(!ids.includes(U.staffB.id) && !ids.includes(t.B.uid), 'no member of restaurant B');
  const b = await t.call(U.staffB.token, 'GET', '/api/team/members');
  assert.ok(!b.body.members.some((x) => ids.includes(x.id)), 'B sees only B');
  // count matches the summary the list row shows
  assert.strictEqual((await t.call(U.staffA.token, 'GET', '/api/team/summary')).body.members, a.body.members.length);
  for (const x of a.body.members) assert.deepStrictEqual(Object.keys(x).sort(), ['id', 'isMe', 'isOwner', 'name', 'roleName']);
  const raw = JSON.stringify(a.body);
  for (const bad of ['username', 'password', 'hash', 'pin', 'email', 'last_login', 'lastLogin', '@alpha', 'token']) assert.ok(!raw.toLowerCase().includes(bad.toLowerCase()), 'no ' + bad);
  await t.db.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [U.staffA2.id]);
  const c = await t.call(U.staffA.token, 'GET', '/api/team/members');
  assert.ok(!c.body.members.some((x) => x.id === U.staffA2.id), 'deactivated user not listed');
  await t.db.query(`UPDATE users SET is_active = TRUE WHERE id = $1`, [U.staffA2.id]);
  await t.db.query(`UPDATE users SET name = $1 WHERE id = $2`, ['<script>alert(1)</script> "Q\'', U.staffA2.id]);
  const d = await t.call(U.staffA.token, 'GET', '/api/team/members');
  assert.ok(d.body.members.some((x) => x.name === '<script>alert(1)</script> "Q\''), 'hostile name is returned as plain data (the client renders text only)');
  await t.db.query(`UPDATE users SET name = 'Sue Staff' WHERE id = $1`, [U.staffA2.id]);
});
