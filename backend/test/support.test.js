'use strict';
/**
 * Communication: ticket isolation between restaurants, internal notes never reach restaurants, socket rooms enforce the
 * same rule, announcements, escaping/limits.   node --test test/support.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null, adminTok = null, io = null;
const PASSWORD = 'correct horse battery';

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash) VALUES ('root', $1)`, [await hashPassword(PASSWORD)]);
  adminTok = (await t.call(null, 'POST', '/api/login', { username: 'root', pin: PASSWORD })).body.token;
  require('../src/support/hub').attach(t.server);
  io = require('socket.io-client').io;
});
test.after(async () => { if (t) await t.close(); });

const connect = (kind, token) => new Promise((resolve) => {
  const s = io(t.base, { auth: { kind }, extraHeaders: token ? { Authorization: 'Bearer ' + token } : {}, reconnection: false, transports: ['websocket'] });
  s.on('connect', () => resolve(s));
  s.on('connect_error', () => resolve(null));
});
const once = (s, ev, ms = 1500) => new Promise((resolve) => { const to = setTimeout(() => resolve(null), ms); s.once(ev, (d) => { clearTimeout(to); resolve(d); }); });
const join = (s, id) => new Promise((resolve) => s.emit('ticket:join', id, resolve));
const P = (p) => '/api/platform' + p;

let ticketA = null;
test('restaurant can open a ticket and read only its own', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const c = await t.call(t.A.token, 'POST', '/api/support/tickets', { type: 'problem', text: 'Printer <b>broken</b>', context: { page: 'sales', device: 'Phone' } });
  assert.strictEqual(c.body.ok, true);
  ticketA = c.body.ticket.id;
  const listA = await t.call(t.A.token, 'GET', '/api/support/tickets');
  assert.strictEqual(listA.body.tickets.length, 1);
  const listB = await t.call(t.B.token, 'GET', '/api/support/tickets');
  assert.strictEqual(listB.body.tickets.length, 0);
  assert.strictEqual(listB.body.ok, true);
});

test('restaurant B cannot read or reply to restaurant A ticket', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const read = await t.call(t.B.token, 'GET', '/api/support/tickets/' + ticketA);
  assert.strictEqual(read.body.ok, false);
  assert.ok(!JSON.stringify(read.body).includes('Printer'));
  const reply = await t.call(t.B.token, 'POST', `/api/support/tickets/${ticketA}/messages`, { text: 'hello' });
  assert.strictEqual(reply.body.ok, false);
  const n = await t.db.query(`SELECT COUNT(*)::int AS n FROM support_messages WHERE ticket_id = $1`, [ticketA]);
  assert.strictEqual(n.rows[0].n, 1);
});

test('internal notes never reach restaurants; admin reply does', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const note = await t.call(adminTok, 'POST', P(`/support/tickets/${ticketA}/messages`), { text: 'SECRET-NOTE they are a difficult client', internal: true });
  assert.strictEqual(note.body.ok, true);
  const rep = await t.call(adminTok, 'POST', P(`/support/tickets/${ticketA}/messages`), { text: 'We are on it.' });
  assert.strictEqual(rep.body.ok, true);
  const thread = await t.call(t.A.token, 'GET', '/api/support/tickets/' + ticketA);
  const txt = JSON.stringify(thread.body);
  assert.ok(txt.includes('We are on it.'));
  assert.ok(!txt.includes('SECRET-NOTE') && !txt.includes('internal'));
  const adminView = await t.call(adminTok, 'GET', P('/support/tickets/' + ticketA));
  assert.ok(JSON.stringify(adminView.body).includes('SECRET-NOTE'));
});

test('unread dot: reply makes it unread, opening the thread clears it', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await t.call(adminTok, 'POST', P(`/support/tickets/${ticketA}/messages`), { text: 'Any news?' });
  const before = await t.call(t.A.token, 'GET', '/api/support/unread');
  assert.strictEqual(before.body.unread, 1);
  await t.call(t.A.token, 'GET', '/api/support/tickets/' + ticketA);
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/support/unread')).body.unread, 0);
});

test('platform and restaurant tokens are not interchangeable for support routes', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual((await t.call(t.A.token, 'GET', P('/support/tickets'))).status, 401);
  const r = await t.call(adminTok, 'GET', '/api/support/tickets');
  assert.strictEqual(r.body.ok, false);
});

test('a non-owner is refused on every support route and cannot join a support room (even with every switch on)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const uid = t.uuid();
  await t.db.query(`INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active) VALUES ($1,'Sam','sam@alpha','staff',$2,'x',TRUE)`, [uid, t.A.rid]);
  const tok = await t.auth.createSession(uid, t.A.rid);
  for (const [m, p, b] of [['GET', '/api/support/tickets'], ['GET', '/api/support/unread'], ['POST', '/api/support/tickets', { text: 'hi' }], ['GET', '/api/support/tickets/' + t.uuid()], ['POST', '/api/support/tickets/' + t.uuid() + '/messages', { text: 'x' }]]) {
    const r = await t.call(tok, m, p, b);
    assert.strictEqual(r.status, 403, m + ' ' + p); assert.strictEqual(r.body.code, 'FORBIDDEN');
  }
  // Even a Manager who is NOT the owner is refused (the owner flag decides, no switch does).
  const mgrRole = (await t.db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND is_system = TRUE`, [t.A.rid])).rows[0].id;
  const mid = t.uuid();
  await t.db.query(`INSERT INTO users (id, name, username, role, role_id, restaurant_id, password_hash, is_active) VALUES ($1,'Second','second@alpha','manager',$2,$3,'x',TRUE)`, [mid, mgrRole, t.A.rid]);
  const mtok = await t.auth.createSession(mid, t.A.rid);
  assert.strictEqual((await t.call(mtok, 'GET', '/api/support/tickets')).status, 403);
  // Socket: the team room is open to any active member, but the support rooms are not.
  const s = await connect('restaurant', tok);
  assert.ok(s, 'a non-owner may connect (team chat)');
  const ack = await new Promise((res) => { const to = setTimeout(() => res(null), 1500); s.emit('ticket:join', t.uuid(), (a) => { clearTimeout(to); res(a); }); });
  assert.deepStrictEqual(ack, { ok: false });
  const rooms = require('../src/support/hub')._rooms();
  assert.ok(!rooms.has('restaurant:' + t.A.rid) || ![...rooms.get('restaurant:' + t.A.rid)].some((id) => id === s.id), 'not in the support room');
  s.close();
});

test('length limit, plain text storage and rate limit', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const long = await t.call(t.A.token, 'POST', '/api/support/tickets', { text: 'x'.repeat(4001) });
  assert.strictEqual(long.body.ok, false);
  const empty = await t.call(t.A.token, 'POST', '/api/support/tickets', { text: '   ' });
  assert.strictEqual(empty.body.ok, false);
  const m = await t.db.query(`SELECT body FROM support_messages WHERE body LIKE '%<b>%'`);
  assert.strictEqual(m.rows[0].body, 'Printer <b>broken</b>');           // stored verbatim, escaped on display
  let limited = false;
  for (let i = 0; i < 25 && !limited; i++) limited = (await t.call(t.B.token, 'POST', '/api/support/tickets', { text: 'spam ' + i })).body.code === 'RATE_LIMITED';
  assert.ok(limited);
});

test('sockets: restaurant B cannot join A ticket room or hear its messages; admins can', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual(await connect('restaurant', 'not-a-token'), null);
  assert.strictEqual(await connect('platform', t.A.token), null);          // restaurant token as admin
  assert.strictEqual(await connect('restaurant', adminTok), null);         // admin token as restaurant
  const sa = await connect('restaurant', t.A.token), sb = await connect('restaurant', t.B.token), ad = await connect('platform', adminTok);
  assert.ok(sa && sb && ad);
  assert.deepStrictEqual(await join(sa, ticketA), { ok: true });
  assert.deepStrictEqual(await join(sb, ticketA), { ok: false });
  assert.deepStrictEqual(await join(ad, ticketA), { ok: true });
  const heardA = once(sa, 'ticket:message'), heardB = once(sb, 'ticket:message', 700), adminList = once(ad, 'ticket:changed');
  await t.call(adminTok, 'POST', P(`/support/tickets/${ticketA}/messages`), { text: 'second' });
  const a = await heardA;
  assert.ok(a && a.ticketId === ticketA);
  assert.deepStrictEqual(Object.keys(a), ['ticketId']);                    // ids only, never text
  assert.strictEqual(await heardB, null);
  assert.ok(await adminList);
  // internal note: admins hear it, the restaurant does not
  const noteA = once(sa, 'ticket:message', 700), noteAdmin = once(ad, 'ticket:changed');
  await t.call(adminTok, 'POST', P(`/support/tickets/${ticketA}/messages`), { text: 'quiet', internal: true });
  assert.strictEqual(await noteA, null);
  assert.strictEqual((await noteAdmin).from, 'internal_note');
  [sa, sb, ad].forEach(s => s.close());
});

test('support online presence follows admin connections; logout disconnects the socket', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const sa = await connect('restaurant', t.A.token);
  const first = once(sa, 'support:presence');
  const ad = await connect('platform', adminTok);
  const up = await first;
  assert.strictEqual(up.online, true);
  const down = once(sa, 'support:presence');
  const gone = new Promise(r => ad.on('disconnect', r));
  await t.call(adminTok, 'POST', P('/logout'), {});
  await gone;
  assert.strictEqual((await down).online, false);
  sa.close();
  adminTok = (await t.call(null, 'POST', '/api/login', { username: 'root', pin: PASSWORD })).body.token;
});

test('suspending a restaurant disconnects its sockets', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const sb = await connect('restaurant', t.B.token);
  const gone = new Promise(r => sb.on('disconnect', r));
  await t.call(adminTok, 'POST', P(`/restaurants/${t.B.rid}/suspend`), {});
  await gone;
  assert.ok(true);
  await t.call(adminTok, 'POST', P(`/restaurants/${t.B.rid}/reactivate`), {});
});

test('admin: filters, status/department change, assignment; restaurants only see their own status', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const upd = await t.call(adminTok, 'PATCH', P('/support/tickets/' + ticketA), { department: 'technical', status: 'in_progress', priority: 'high' });
  assert.strictEqual(upd.body.ok, true);
  const f = await t.call(adminTok, 'GET', P('/support/tickets?department=technical&status=in_progress'));
  assert.strictEqual(f.body.tickets.length, 1);
  assert.strictEqual(f.body.tickets[0].restaurant, 'Alpha');
  const none = await t.call(adminTok, 'GET', P('/support/tickets?department=finance'));
  assert.strictEqual(none.body.tickets.length, 0);
  const s = await t.call(adminTok, 'GET', P('/support/tickets?search=printer'));
  assert.ok(s.body.tickets.length >= 1);
  const bad = await t.call(adminTok, 'PATCH', P('/support/tickets/' + ticketA), { status: 'bogus' });
  assert.strictEqual(bad.body.ok, false);
  const restSide = await t.call(t.A.token, 'GET', '/api/support/tickets');
  assert.ok(!JSON.stringify(restSide.body).includes('technical') && !JSON.stringify(restSide.body).includes('high'));
});

test('announcements: one active banner delivered with login and session restore; dormant when expired or off', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const c = await t.call(adminTok, 'POST', P('/announcements'), { message: 'Maintenance <i>tonight</i>', level: 'warning' });
  assert.strictEqual(c.body.ok, true);
  const health = await t.call(t.A.token, 'GET', '/api/health');
  assert.strictEqual(health.body.announcement.level, 'warning');
  assert.strictEqual(health.body.announcement.message, 'Maintenance <i>tonight</i>');
  assert.strictEqual(typeof health.body.support.unread, 'number');
  await t.call(adminTok, 'PATCH', P('/announcements/' + c.body.announcement.id), { endsAt: new Date(Date.now() - 1000).toISOString() });
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/health')).body.announcement, null);
  const bad = await t.call(adminTok, 'POST', P('/announcements'), { message: '', level: 'info' });
  assert.strictEqual(bad.body.ok, false);
});

test('the old support.use switch is hidden from the permission UI; the owner (by flag) can use support', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const d = await t.db.query(`SELECT enabled FROM permission_definitions WHERE module='support' AND permission='use'`);
  assert.strictEqual(d.rows[0].enabled, false);
  assert.strictEqual((await t.call(t.A.token, 'GET', '/api/support/tickets')).body.ok, true, 'the owner is allowed');
});
