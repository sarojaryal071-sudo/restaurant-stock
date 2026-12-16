'use strict';

/**
 * Standalone measurement harness (not a *.test.js - it prints numbers,
 * it doesn't assert). Simulates a remote database by adding an
 * artificial 80ms delay to every real Postgres round trip (harness
 * only - no application code is touched), then measures DB round
 * trips and wall time for: login, first load after login (the
 * preload calls the frontend fires on login/session-restore), one
 * page switch, and saveStock with 20 items.
 *
 * Usage: DATABASE_URL=postgresql://... node test/perfHarness.js
 * (falls back to a local stockspeed_harness DB if DATABASE_URL unset)
 */

process.env.DATABASE_URL = process.env.DATABASE_URL
  || 'postgresql://stockspeed:stockspeed@localhost:5432/stockspeed_harness';

const ROUND_TRIP_DELAY_MS = 80;

const { v4: uuidv4 } = require('uuid');
const { Client } = require('pg');
const { query, pool } = require('../database');
const { runMigrations } = require('../migration');
const auth = require('../auth');
const inventory = require('../inventory');
const recipes = require('../recipes');
const settingsController = require('../src/settings/settings.controller');
const permissionsController = require('../src/permissions/permissions.controller');
const staffActions = require('../src/staff/staff.actions');
const posSalesActions = require('../src/posSales/posSales.actions');

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function makeRes() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; }
  };
}

async function measure(label, fn) {
  const original = Client.prototype.query;
  let count = 0;
  Client.prototype.query = async function (...args) {
    count++;
    await delay(ROUND_TRIP_DELAY_MS);
    return original.apply(this, args);
  };
  const t0 = Date.now();
  let result, error;
  try {
    result = await fn();
  } catch (e) {
    error = e;
  } finally {
    Client.prototype.query = original;
  }
  const ms = Date.now() - t0;
  console.log(`${label}: ${count} round trips, ${ms} ms (at ${ROUND_TRIP_DELAY_MS}ms/round trip)` + (error ? ` -- THREW: ${error.message}` : ''));
  return { count, ms, result, error };
}

async function callThroughAuth(token, handler, extraBody, extraQuery) {
  const req = { body: { token, ...(extraBody || {}) }, query: { ...(extraQuery || {}) } };
  const res = makeRes();
  await new Promise((resolve) => {
    auth.requireAuth(req, res, async () => {
      await handler(req, res);
      resolve();
    });
  });
  return res;
}

async function main() {
  await query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await runMigrations();
  await query(`INSERT INTO settings (key, value) VALUES ('requireAuth','true') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);

  const restaurantId = uuidv4();
  const userId = uuidv4();
  const pin = '1234';
  const crypto = require('crypto');
  const hash = crypto.createHash('sha256').update(pin).digest('hex');
  await query(`INSERT INTO restaurants (id, name, created_at) VALUES ($1,'Harness',NOW())`, [restaurantId]);
  await query(
    `INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active, created_at)
     VALUES ($1,'Harness Manager','harness-manager',$2,$3,$4,TRUE,NOW())`,
    [userId, 'manager', restaurantId, hash]
  );

  // 10 categories x 20 items, matching the audit's original shape.
  const allItemIds = [];
  for (let c = 0; c < 10; c++) {
    const catId = uuidv4();
    await query(`INSERT INTO categories (id, name, restaurant_id, is_deleted, sort_order, created_at) VALUES ($1,$2,$3,FALSE,$4,NOW())`, [catId, `Cat ${c}`, restaurantId, c]);
    for (let i = 0; i < 20; i++) {
      const itemId = uuidv4();
      allItemIds.push(itemId);
      await query(`INSERT INTO items (id, name, category_id, restaurant_id, is_deleted, created_at) VALUES ($1,$2,$3,$4,FALSE,NOW())`, [itemId, `Item ${c}-${i}`, catId, restaurantId]);
      await query(`INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at) VALUES ($1,$2,$3,$4,NOW())`, [uuidv4(), itemId, restaurantId, 10]);
    }
  }
  // A few recipes so listRecipes has something to return.
  for (let r = 0; r < 5; r++) {
    await query(`INSERT INTO recipes (id, name, restaurant_id, created_at) VALUES ($1,$2,$3,NOW())`, [uuidv4(), `Recipe ${r}`, restaurantId]);
  }

  console.log(`\n=== Measuring (${ROUND_TRIP_DELAY_MS}ms simulated per-round-trip delay) ===\n`);

  let token;
  await measure('1. Login', async () => {
    const req = { body: { username: 'harness-manager', pin } };
    const res = makeRes();
    await auth.login(req, res);
    token = res.body.token;
    if (!token) throw new Error('login did not return a token: ' + JSON.stringify(res.body));
  });

  await measure('2. First load after login (loadStock + listRecipes + config, via requireAuth)', async () => {
    await Promise.all([
      callThroughAuth(token, inventory.loadStock),
      callThroughAuth(token, recipes.listRecipes),
      (async () => {
        // GET /api/config is public (no requireAuth) - same two queries
        // server.js's handler runs, replicated here since it's inline there.
        await query(`SELECT value, display_name AS label FROM inventory_units WHERE enabled = TRUE ORDER BY sort_order ASC`);
        await query(`SELECT value, display_name AS label, direction FROM inventory_adjustment_reasons WHERE enabled = TRUE ORDER BY direction, sort_order ASC`);
      })()
    ]);
  });

  await measure('3. Page switch (listRecipes again, same token)', async () => {
    await callThroughAuth(token, recipes.listRecipes);
  });

  await measure('2b. First load after login, MANAGER (adds settings/permissions/staff/posSales - 7 requests total)', async () => {
    await Promise.all([
      callThroughAuth(token, inventory.loadStock),
      callThroughAuth(token, recipes.listRecipes),
      (async () => {
        await query(`SELECT value, display_name AS label FROM inventory_units WHERE enabled = TRUE ORDER BY sort_order ASC`);
        await query(`SELECT value, display_name AS label, direction FROM inventory_adjustment_reasons WHERE enabled = TRUE ORDER BY direction, sort_order ASC`);
      })(),
      callThroughAuth(token, settingsController.getAll),
      callThroughAuth(token, permissionsController.getPermissions),
      callThroughAuth(token, staffActions.list),
      callThroughAuth(token, posSalesActions.getSalesSummary, null, { period: 'today' })
    ]);
  });

  await measure('4. saveStock, 20 items changed', async () => {
    const updates = allItemIds.slice(0, 20).map((itemId, n) => ({
      itemId, quantity: n % 2 === 0 ? 15 : 5, reason: n % 2 === 0 ? 'purchase' : 'spillage'
    }));
    const res = await callThroughAuth(token, inventory.saveStock, { updates });
    if (!res.body || res.body.ok !== true) throw new Error('saveStock did not succeed: ' + JSON.stringify(res.body));
  });

  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
