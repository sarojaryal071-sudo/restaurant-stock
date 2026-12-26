'use strict';

/**
 * Covers the requireAuth + permissions-cache rewrite:
 *   - requireAuth resolves a token with one joined query (session+user)
 *     on a cache miss, and caches the session for up to 30s.
 *   - permission definitions and each (restaurant, role) effective
 *     permission set are cached in permissions.service.js, shared
 *     across every token that resolves to that restaurant+role, and
 *     cleared the instant they're saved.
 *   - every cache hit still confirms is_active live (one tiny indexed
 *     query) - the one deliberate exception to "0 queries on a hit",
 *     because the clean fix needs a hook in backend/src/staff/*,
 *     which is outside this task's scope. See auth.js's comment above
 *     sessionCache for the full explanation.
 *
 * Needs a real throwaway Postgres database (requireAuth runs real SQL).
 * Skips cleanly if one isn't reachable so `npm test` stays green with
 * no Postgres running.
 *
 * Run with: node --test test/
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { v4: uuidv4 } = require('uuid');
const { setDatabaseUrl, canConnect } = require('./helpers/testDb');

const TEST_DB_URL = process.env.TEST_AUTH_DATABASE_URL
  || 'postgresql://stockspeed:stockspeed@localhost:5432/stockspeed_auth';

let dbReady = false;
let query, requireAuth, clearAllAuthCaches, deleteSession, runMigrations;
let permissionsService, permissionsRepository, settingsService;

function makeRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
  return res;
}

async function callRequireAuth(token) {
  // Tokens travel in the Authorization header only (a token in the body or query string is ignored since the security hardening).
  const req = { body: {}, query: {}, headers: token ? { authorization: 'Bearer ' + token } : {} };
  const res = makeRes();
  let nextCalled = false;
  await requireAuth(req, res, () => { nextCalled = true; });
  return { req, res, nextCalled };
}

async function countQueries(fn) {
  const { Client } = require('pg');
  const original = Client.prototype.query;
  let count = 0;
  Client.prototype.query = function (...args) {
    count++;
    return original.apply(this, args);
  };
  try {
    const result = await fn();
    return { result, count };
  } finally {
    Client.prototype.query = original;
  }
}

async function seedRestaurantAndUser({ role = 'staff', isActive = true } = {}) {
  const restaurantId = uuidv4();
  const userId = uuidv4();
  await query(
    `INSERT INTO restaurants (id, name, created_at) VALUES ($1, 'Test Restaurant', NOW())`,
    [restaurantId]
  );
  // Roles are rows now (a restaurant created through the app always has them): a system Manager and an editable Staff role.
  await query(`INSERT INTO roles (restaurant_id, name, is_system) VALUES ($1, 'Manager', TRUE), ($1, 'Staff', FALSE)`, [restaurantId]);
  await query(
    `INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active, created_at)
     VALUES ($1, 'Test User', $2, $3, $4, 'x', $5, NOW())`,
    [userId, `user-${userId}`, role, restaurantId, isActive]
  );
  return { restaurantId, userId };
}

async function createSessionToken(userId, restaurantId, { expiresInMs = 24 * 60 * 60 * 1000 } = {}) {
  const token = uuidv4();
  await query(
    `INSERT INTO sessions (id, user_id, restaurant_id, token, created_at, expires_at)
     VALUES ($1, $2, $3, $4, NOW(), $5)`,
    [uuidv4(), userId, restaurantId, token, new Date(Date.now() + expiresInMs).toISOString()]
  );
  return token;
}

test.before(async () => {
  dbReady = await canConnect(TEST_DB_URL);
  if (!dbReady) return;

  setDatabaseUrl(TEST_DB_URL);
  ({ query } = require('../database'));
  ({ requireAuth, clearAllAuthCaches, deleteSession } = require('../auth'));
  ({ runMigrations } = require('../migration'));
  permissionsService = require('../src/permissions/permissions.service');
  permissionsRepository = require('../src/permissions/permissions.repository');
  settingsService = require('../src/settings/settings.service');

  await query(`
    DROP SCHEMA public CASCADE;
    CREATE SCHEMA public;
  `);
  await runMigrations();
  // requireAuth's token branch only runs when this setting is 'true'.
  await query(
    `INSERT INTO settings (key, value) VALUES ('requireAuth', 'true')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
  );
});

test.after(async () => {
  if (!dbReady) return;
  const { pool } = require('../database');
  await pool.end();
});

test('missing token is rejected (unchanged behaviour)', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  const { res, nextCalled } = await callRequireAuth(undefined);
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'UNAUTHORIZED');
});

test('invalid token is rejected (unchanged behaviour)', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  const { res, nextCalled } = await callRequireAuth('not-a-real-token');
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
});

test('valid token resolves the same role + permissions as the old per-request lookup', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  const { restaurantId, userId } = await seedRestaurantAndUser({ role: 'manager' });
  const token = await createSessionToken(userId, restaurantId);

  // New restaurants only get role_permissions rows seeded by migration's
  // one-time loop over restaurants that existed at migration time;
  // seed this one explicitly, same as a real restaurant-creation flow.
  const expected = await permissionsRepository.getAllDefinitions(false);
  for (const def of expected) {
    await permissionsRepository.upsertRolePermission(restaurantId, 'manager', def.module, def.permission, true);
  }

  const { req, nextCalled } = await callRequireAuth(token);

  assert.equal(nextCalled, true);
  assert.equal(req.auth.userId, userId);
  assert.equal(req.auth.restaurantId, restaurantId);
  assert.equal(req.auth.role, 'manager');
  // Manager gets every enabled definition set to true (migration's seed).
  for (const def of expected) {
    assert.equal(req.auth.permissions[def.module][def.permission], true,
      `expected manager permission ${def.module}.${def.permission} to be true`);
  }
});

test('a cache hit costs far fewer queries than a cache miss', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  const { restaurantId, userId } = await seedRestaurantAndUser({ role: 'staff' });
  const token = await createSessionToken(userId, restaurantId);

  // Cache miss, cold: 1 settings + 1 session join + 1 definitions + 1 role_permissions = 4.
  const miss = await countQueries(() => callRequireAuth(token));
  assert.equal(miss.result.nextCalled, true);

  // Cache hit, warm: 1 tiny is_active liveness check, permissions served from the
  // now-warm (restaurant, role) cache for 0 further queries.
  const hit = await countQueries(() => callRequireAuth(token));
  assert.equal(hit.result.nextCalled, true);

  assert.ok(hit.count < miss.count,
    `expected a cache hit (${hit.count} queries) to cost fewer queries than a miss (${miss.count})`);
  // A hit now costs: the user liveness/role read, the restaurant status check (the approval gate: a suspended or pending
  // restaurant is refused on the very next request, so it is deliberately not cached) and, for a user without a role_id, the role lookup by name.
  assert.ok(hit.count <= 3, `expected a cache hit to cost at most 3 small queries, got ${hit.count}`);
});

test('a second token for the same (restaurant, role) reuses the warm permissions cache', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  const { restaurantId, userId: userId1 } = await seedRestaurantAndUser({ role: 'staff' });
  const token1 = await createSessionToken(userId1, restaurantId);
  await callRequireAuth(token1); // warms the (restaurantId, 'staff') permissions cache

  const userId2 = uuidv4();
  await query(
    `INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active, created_at)
     VALUES ($1, 'Second User', $2, 'staff', $3, 'x', TRUE, NOW())`,
    [userId2, `user-${userId2}`, restaurantId]
  );
  const token2 = await createSessionToken(userId2, restaurantId);

  // Brand new token (session cache miss) but the SAME restaurant+role, so
  // permission resolution itself costs nothing: just the session join.
  const result = await countQueries(() => callRequireAuth(token2));
  assert.equal(result.result.nextCalled, true);
  // The session join, plus the same small per-request checks as a hit (see above); no permission definitions or role_permissions are read again.
  assert.ok(result.count <= 4, `a new session for an already-warm role should cost at most 4 small queries (got ${result.count})`);
});

test('a deactivated user is rejected on the next request', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  const { restaurantId, userId } = await seedRestaurantAndUser({ role: 'staff', isActive: true });
  const token = await createSessionToken(userId, restaurantId);

  const first = await callRequireAuth(token);
  assert.equal(first.nextCalled, true, 'active user should be let through');

  await query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [userId]);

  const second = await callRequireAuth(token);
  assert.equal(second.nextCalled, false, 'deactivated user must be rejected on the very next request');
  assert.equal(second.res.statusCode, 401);
});

test('a permission save (through permissions.service, like the real PATCH /api/permissions) applies on the next request', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  const { restaurantId, userId } = await seedRestaurantAndUser({ role: 'staff' });
  const token = await createSessionToken(userId, restaurantId);

  const before = await callRequireAuth(token);
  assert.equal(before.req.auth.permissions.recipes.edit, false, 'staff defaults to no recipes.edit');

  await permissionsService.updateRolePermissions(restaurantId, 'staff', { recipes: { edit: true } });

  const after = await callRequireAuth(token);
  assert.equal(after.nextCalled, true);
  assert.equal(after.req.auth.permissions.recipes.edit, true,
    'permission change must be visible on the very next request, not after the cache TTL');
});

test('toggling a permission definition clears the whole permissions cache', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  const { restaurantId, userId } = await seedRestaurantAndUser({ role: 'staff' });
  const token = await createSessionToken(userId, restaurantId);

  await callRequireAuth(token); // warm the cache
  const defs = await permissionsRepository.getAllDefinitions(true);
  const target = defs.find(d => d.module === 'recipes' && d.permission === 'view');
  assert.ok(target, 'expected a recipes.view definition to exist');

  await permissionsService.updateDefinitionEnabledBulk([{ definitionId: target.id, enabled: false }]);

  const after = await callRequireAuth(token);
  assert.equal(after.nextCalled, true);
  assert.equal(after.req.auth.permissions.recipes.view, undefined,
    'a disabled definition must disappear from effective permissions on the next request');

  // restore, so later tests in this file aren't affected
  await permissionsService.updateDefinitionEnabledBulk([{ definitionId: target.id, enabled: true }]);
  clearAllAuthCaches();
});

test('logout clears the session cache for that token', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  const { restaurantId, userId } = await seedRestaurantAndUser({ role: 'staff' });
  const token = await createSessionToken(userId, restaurantId);

  await callRequireAuth(token); // populate cache
  await deleteSession(token);

  const after = await callRequireAuth(token);
  assert.equal(after.nextCalled, false, 'a logged-out token must not be served from cache');
  assert.equal(after.res.statusCode, 401);
});

test('cache clears when settings are saved', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();

  // Warm the requireAuth-setting cache at 'true' (any call - with or
  // without a token - reads and caches the setting first).
  await callRequireAuth(undefined);
  // Simulate the setting being flipped out from under the cache (there
  // is no in-app write path for this particular global key - see the
  // comment in settings.service.js).
  await query(`UPDATE settings SET value = 'false' WHERE key = 'requireAuth'`);

  // Still cached as 'true' - a token-less request still takes the
  // token branch and is rejected for having no token.
  const stillCached = await callRequireAuth(undefined);
  assert.equal(stillCached.res.statusCode, 401);

  // Any settings save clears the requireAuth-setting cache.
  const { restaurantId } = await seedRestaurantAndUser({ role: 'staff' });
  await settingsService.updateSection(restaurantId, 'inventoryBehaviour', { negativeStockAllowed: false, showNegativeWarning: true });

  const afterSave = await callRequireAuth(undefined);
  assert.equal(afterSave.nextCalled, true, 'after a settings save, the fresh requireAuth=false value must be picked up');
  assert.equal(afterSave.req.auth.role, 'staff');

  await query(`UPDATE settings SET value = 'true' WHERE key = 'requireAuth'`);
  clearAllAuthCaches();
});

test('legacy no-token mode (requireAuth setting not "true") still resolves staff permissions', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_AUTH_DATABASE_URL)');
  clearAllAuthCaches();
  await query(`UPDATE settings SET value = 'false' WHERE key = 'requireAuth'`);
  try {
    const { req, nextCalled } = await callRequireAuth(undefined);
    assert.equal(nextCalled, true);
    assert.equal(req.auth.role, 'staff');
    assert.ok(req.auth.restaurantId, 'should resolve to some restaurant');
  } finally {
    await query(`UPDATE settings SET value = 'true' WHERE key = 'requireAuth'`);
  }
});
