'use strict';
/**
 * Roles and permissions for the platform admin.
 *   node --test test/platformRoles.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null; const tok = {};
const PASSWORD = 'correct horse battery';
const P = (p) => '/api/platform' + p;

test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup();
  if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  const h = await hashPassword(PASSWORD);
  for (const [u, role] of [['boss', 'super_admin'], ['helper', 'support'], ['money', 'finance']]) {
    await t.db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ($1, $2, $3)`, [u, h, role]);
    tok[role] = (await t.call(null, 'POST', '/api/login', { username: u, pin: PASSWORD })).body.token;
  }
});
test.after(async () => { if (t) await t.close(); });

test('every platform route declares a permission', () => {
  const router = require('../src/platform/routes');
  const missing = [];
  let n = 0;
  for (const layer of router.stack) {
    if (!layer.route) continue;
    n++;
    if (!layer.route.stack.some(l => l.handle && l.handle.perm)) missing.push(Object.keys(layer.route.methods)[0] + ' ' + layer.route.path);
  }
  assert.ok(n > 25, 'found the routes');
  assert.deepStrictEqual(missing, []);
});

// [method, path, allowed roles]
const ALLOWED = {
  'dashboard.view': ['super_admin', 'support'], 'restaurants.view': ['super_admin', 'support', 'finance'], 'health.view': ['super_admin', 'support'],
  'errors.view': ['super_admin', 'support'], 'messages.use': ['super_admin', 'support'], 'audit.view': ['super_admin'],
  'finance.view': ['super_admin', 'finance'], 'settings.team': ['super_admin']
};
const GETS = [
  ['/me', ['super_admin', 'support', 'finance']],
  ['/dashboard', ALLOWED['dashboard.view']], ['/dashboard/series', ALLOWED['dashboard.view']], ['/dashboard/extras', ALLOWED['dashboard.view']],
  ['/restaurants', ALLOWED['restaurants.view']], ['/country-presets', ALLOWED['restaurants.view']],
  ['/health', ALLOWED['health.view']], ['/errors', ALLOWED['errors.view']], ['/errors/series', ALLOWED['errors.view']],
  ['/support/tickets', ALLOWED['messages.use']], ['/support/unread', ALLOWED['messages.use']], ['/support/admins', ALLOWED['messages.use']],
  ['/announcements', ALLOWED['messages.use']], ['/audit', ALLOWED['audit.view']]
];

test('GET matrix: each role gets 200 or 403 as specified', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const [path, roles] of GETS) for (const role of ['super_admin', 'support', 'finance']) {
    const r = await t.call(tok[role], 'GET', P(path));
    assert.strictEqual(r.status, roles.includes(role) ? 200 : 403, `${role} GET ${path} -> ${r.status}`);
  }
  const rid = (await t.call(tok.super_admin, 'GET', P('/restaurants'))).body.restaurants[0].id;
  for (const role of ['super_admin', 'support', 'finance']) {
    assert.strictEqual((await t.call(tok[role], 'GET', P(`/restaurants/${rid}`))).status, role === 'finance' || role === 'support' || role === 'super_admin' ? 200 : 403);
    assert.strictEqual((await t.call(tok[role], 'GET', P(`/restaurants/${rid}/insights`))).status, 200);
  }
});

test('mutations: only the roles the spec names get past the permission check', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const rid = t.A.rid;
  const cases = [
    ['POST', '/restaurants', ['super_admin']], ['PATCH', `/restaurants/${rid}`, ['super_admin']],
    ['POST', `/restaurants/${rid}/suspend`, ['super_admin']], ['POST', `/restaurants/${rid}/reactivate`, ['super_admin']],
    ['POST', `/restaurants/${rid}/reset-owner-pin`, ['super_admin', 'support']], ['POST', `/restaurants/${rid}/unlock`, ['super_admin', 'support']],
    ['PUT', '/country-presets', ['super_admin']], ['DELETE', '/country-presets/ZZ', ['super_admin']],
    ['POST', '/announcements', ['super_admin', 'support']],
    ['POST', '/support/tickets/00000000-0000-0000-0000-000000000000/messages', ['super_admin', 'support']]
  ];
  for (const [m, path, roles] of cases) for (const role of ['super_admin', 'support', 'finance']) {
    const r = await t.call(tok[role], m, P(path), m === 'POST' || m === 'PUT' || m === 'PATCH' ? {} : undefined);
    if (roles.includes(role)) assert.notStrictEqual(r.status, 403, `${role} ${m} ${path} should pass the check`);
    else assert.strictEqual(r.status, 403, `${role} ${m} ${path} should be 403 (got ${r.status})`);
  }
});

test('/me lists the role and its permissions; finance gets no support permissions', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const f = (await t.call(tok.finance, 'GET', P('/me'))).body.admin;
  assert.strictEqual(f.role, 'finance');
  assert.ok(f.permissions.includes('finance.manage') && f.permissions.includes('restaurants.view'));
  assert.ok(!f.permissions.includes('messages.use') && !f.permissions.includes('restaurants.manage'));
  const s = (await t.call(tok.support, 'GET', P('/me'))).body.admin;
  assert.ok(s.permissions.includes('restaurants.support') && !s.permissions.includes('audit.view') && !s.permissions.includes('finance.view'));
  const a = (await t.call(tok.super_admin, 'GET', P('/me'))).body.admin;
  for (const p of ['settings.team', 'settings.platform', 'audit.view', 'restaurants.manage']) assert.ok(a.permissions.includes(p), p);
});

test('a role change or a disable takes effect on the very next request', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.strictEqual((await t.call(tok.support, 'GET', P('/health'))).status, 200);
  await t.db.query(`UPDATE platform_admins SET role = 'finance' WHERE username = 'helper'`);
  assert.strictEqual((await t.call(tok.support, 'GET', P('/health'))).status, 403);
  await t.db.query(`UPDATE platform_admins SET role = 'support' WHERE username = 'helper'`);
  assert.strictEqual((await t.call(tok.support, 'GET', P('/health'))).status, 200);
  await t.db.query(`UPDATE platform_admins SET disabled = TRUE WHERE username = 'helper'`);
  assert.strictEqual((await t.call(tok.support, 'GET', P('/health'))).status, 401);
  await t.db.query(`UPDATE platform_admins SET disabled = FALSE WHERE username = 'helper'`);
});
