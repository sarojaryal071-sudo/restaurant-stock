'use strict';
/**
 * Security: authorization sweep over EVERY route the app registers (found by walking the Express router, so a new route is
 * covered automatically).  1) no token -> refused  2) a user whose role has no switches -> refused (except the few routes that
 * are deliberately "any signed-in user")  3) restaurant tokens never open /api/platform  4) the simulator is gone in production.
 *   node --test test/securityRoutes.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
const { listRoutes, fill } = require('./helpers/routes');

let t = null, routes = [], bareTok = null;
// Public on purpose (no session needed) and routes any signed-in user may call.
const PUBLIC = new Set(['GET /api/ping', 'GET /api/health', 'GET /api/getConfig', 'GET /api/config', 'POST /api/login', 'POST /api/logout',
  'POST /api/platform-invite/lookup', 'POST /api/platform-invite/accept',
  // public registration (rate limited, honeypot; creates only a pending applicant)
  'GET /api/onboarding/countries', 'POST /api/onboarding/suggest', 'POST /api/onboarding/username-available', 'POST /api/onboarding/register']);
const ANY_SIGNED_IN = new Set(['GET /api/onboarding/status', 'POST /api/onboarding/reply', 'POST /api/change-pin', 'POST /api/session/touch', 'GET /api/serving-units']);

test.before(async () => {
  t = await setup(); if (!t) return;
  routes = listRoutes(require('../server').app);
  const role = (await t.call(t.A.token, 'POST', '/api/roles', { name: 'Nothing' })).body.role.id;   // new roles start with every switch OFF
  const u = (await t.call(t.A.token, 'POST', '/api/staff', { name: 'Bare User', pin: '2222', roleId: role })).body.user;
  bareTok = await t.auth.createSession(u.id, t.A.rid);
  t.auth.clearAllAuthCaches();
});
test.after(async () => { if (t) await t.close(); });

const refused = (r) => r.status === 401 || r.status === 403 || r.status === 404 || (r.body && r.body.ok === false && ['UNAUTHORIZED', 'FORBIDDEN', 'SESSION_EXPIRED', 'NOT_FOUND', 'UNKNOWN_ACTION', 'NOT_IMPLEMENTED'].includes(r.body.code));

test('SEC-B1 every non-public route refuses a request with no token (and never 500s)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  assert.ok(routes.length > 100, 'route walk found ' + routes.length);
  const bad = [];
  for (const r of routes) {
    const key = r.method + ' ' + r.path;
    if (PUBLIC.has(key)) continue;
    const res = await t.call(null, r.method, fill(r.path), {});
    if (!refused(res) || res.status >= 500) bad.push(key + ' -> ' + res.status + ' ' + JSON.stringify(res.body).slice(0, 80));
  }
  assert.deepStrictEqual(bad, []);
});

test('SEC-B2 the action dispatcher refuses every action without a token', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  const actions = [...src.matchAll(/case '(\w+)':/g)].map((m) => m[1]);
  assert.ok(actions.length > 20, 'found ' + actions.length + ' actions');
  const bad = [];
  for (const a of actions) {
    const res = await t.call(null, 'POST', '/api', { action: a });
    if (!refused(res)) bad.push(a + ' -> ' + JSON.stringify(res.body).slice(0, 80));
  }
  assert.deepStrictEqual(bad, []);
});

test('SEC-B3 a signed-in user whose role has no switches is refused on every route that needs a permission, and on every action', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const bad = [];
  assert.strictEqual((await t.call(bareTok, 'GET', '/api/serving-units')).ok, true, 'the zero-switch user is really signed in');
  for (const r of routes) {
    const key = r.method + ' ' + r.path;
    if (PUBLIC.has(key) || ANY_SIGNED_IN.has(key) || r.path.startsWith('/api/platform') || r.path.startsWith('/api/support') || r.path.startsWith('/api/account') || r.path.startsWith('/api/team')) continue;   // account + team: any signed-in member by design (own data only; see accountTeam.test.js)
    const res = await t.call(bareTok, r.method, fill(r.path), {});
    if (res.body && res.body.ok === true) bad.push(key + ' ALLOWED');
    if (res.status >= 500) bad.push(key + ' -> 500');
  }
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  const actions = [...src.matchAll(/case '(\w+)':/g)].map((m) => m[1]);
  // listRecipeCategories is documented as any-signed-in-user (it feeds a dropdown); everything else needs a switch.
  for (const a of actions) {
    const res = await t.call(bareTok, 'POST', '/api', { action: a });
    if (res.body && res.body.ok === true && a !== 'listRecipeCategories') bad.push('action ' + a + ' ALLOWED');
  }
  assert.strictEqual((await t.call(bareTok, 'GET', '/api/serving-units')).ok, true, 'the sweep did not just sign the user out');
  assert.deepStrictEqual(bad, []);
});

test('SEC-B4 a restaurant token (even a Manager) never opens a platform route', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const bad = [];
  for (const r of routes.filter((x) => x.path.startsWith('/api/platform/'))) {
    const res = await t.call(t.A.token, r.method, fill(r.path), {});
    if (res.status !== 401 && res.status !== 403) bad.push(r.method + ' ' + r.path + ' -> ' + res.status);
    if (res.body && res.body.ok === true) bad.push(r.method + ' ' + r.path + ' ALLOWED');
  }
  assert.deepStrictEqual(bad, []);
});

test('SEC-B5 the POS simulator endpoint does not exist in production', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const old = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try {
    const res = await t.call(t.A.token, 'POST', '/api/pos/testSale', { productId: 'x', quantity: 5 });
    assert.strictEqual(res.status, 404);
  } finally { process.env.NODE_ENV = old; }
});
