'use strict';

/**
 * Proves the batched saveStock (audit P1-1: 106 DB round trips to save
 * 20 changed items) produces identical stock rows, adjustment rows and
 * rejections as the pre-batching logic, for the same input - including
 * with the "Allow Negative Stock" setting on and off. (saveStock itself
 * never reads that setting - it's enforced only in the frontend input
 * floor and in stock intake - so this also guards against the rewrite
 * accidentally growing a dependency on it.)
 *
 * Needs a real throwaway Postgres database. Skips cleanly if one isn't
 * reachable so `npm test` stays green with no Postgres running.
 *
 * Run with: node --test test/
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { v4: uuidv4 } = require('uuid');
const { setDatabaseUrl, canConnect } = require('./helpers/testDb');

const TEST_DB_URL = process.env.TEST_STOCK_DATABASE_URL
  || 'postgresql://stockspeed:stockspeed@localhost:5432/stockspeed_stock';

let dbReady = false;
let query, transaction, pool, runMigrations, saveStock, saveStockOld;

const ITEM_COUNT = 20;

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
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

async function freshRestaurantWithItems() {
  const restaurantId = uuidv4();
  const categoryId = uuidv4();
  const userId = uuidv4();
  await query(`INSERT INTO restaurants (id, name, created_at) VALUES ($1, 'Speed Test', NOW())`, [restaurantId]);
  await query(
    `INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active, created_at)
     VALUES ($1, 'Tester', $2, 'manager', $3, 'x', TRUE, NOW())`,
    [userId, `tester-${userId}`, restaurantId]
  );
  await query(
    `INSERT INTO categories (id, name, restaurant_id, is_deleted, sort_order, created_at)
     VALUES ($1, 'Test Category', $2, FALSE, 1, NOW())`,
    [categoryId, restaurantId]
  );

  const itemIds = [];
  for (let n = 0; n < ITEM_COUNT; n++) {
    const itemId = uuidv4();
    itemIds.push(itemId);
    await query(
      `INSERT INTO items (id, name, category_id, restaurant_id, is_deleted, created_at)
       VALUES ($1, $2, $3, $4, FALSE, NOW())`,
      [itemId, `Item ${n}`, categoryId, restaurantId]
    );
    await query(
      `INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at)
       VALUES ($1, $2, $3, $4, NOW())`,
      [uuidv4(), itemId, restaurantId, 10 + n]
    );
  }
  return { restaurantId, userId, itemIds };
}

// Half the items increase (needs an 'increase' reason), half decrease.
function buildUpdates(itemIds, { skipReasonOn = -1 } = {}) {
  return itemIds.map((itemId, n) => {
    const increase = n % 2 === 0;
    const newQty = increase ? 10 + n + 5 : Math.max(0, 10 + n - 5);
    const reason = n === skipReasonOn ? '' : (increase ? 'purchase' : 'spillage');
    return { itemId, quantity: newQty, reason };
  });
}

async function snapshot(restaurantId) {
  const stocks = await query(
    `SELECT item_id, quantity FROM stocks WHERE restaurant_id = $1 ORDER BY item_id`,
    [restaurantId]
  );
  const items = await query(
    `SELECT ai.item_id, ai.old_quantity, ai.new_quantity, ai.difference, ai.reason, ai.note
     FROM inventory_adjustment_items ai
     JOIN inventory_adjustments a ON a.id = ai.adjustment_id
     WHERE a.restaurant_id = $1
     ORDER BY ai.item_id`,
    [restaurantId]
  );
  const logs = await query(
    `SELECT action, details FROM logs WHERE restaurant_id = $1 AND action = 'BATCH_SAVE'`,
    [restaurantId]
  );
  return {
    stocks: stocks.rows.map(r => ({ itemId: r.item_id, quantity: Number(r.quantity) })),
    adjustmentItems: items.rows.map(r => ({
      itemId: r.item_id,
      oldQuantity: Number(r.old_quantity),
      newQuantity: Number(r.new_quantity),
      difference: Number(r.difference),
      reason: r.reason,
      note: r.note
    })),
    batchSaveLogs: logs.rows.map(r => r.details)
  };
}

async function resetSchema() {
  await query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await runMigrations();
}

test.before(async () => {
  dbReady = await canConnect(TEST_DB_URL);
  if (!dbReady) return;

  setDatabaseUrl(TEST_DB_URL);
  ({ query, transaction, pool } = require('../database'));
  ({ runMigrations } = require('../migration'));
  ({ saveStock } = require('../inventory'));
  ({ saveStockOld } = require('./fixtures/saveStockOld'));
});

test.after(async () => {
  if (!dbReady) return;
  await pool.end();
});

async function runBoth(negativeStockAllowed, buildUpdatesOpts) {
  await resetSchema();
  const seeded = await freshRestaurantWithItems();
  await query(
    `INSERT INTO settings (key, value) VALUES ('negativeStockAllowed', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [String(negativeStockAllowed)]
  );
  const updates = buildUpdates(seeded.itemIds, buildUpdatesOpts);

  const oldReq = { auth: { restaurantId: seeded.restaurantId, userId: seeded.userId }, body: { updates } };
  const oldRes = makeRes();
  await saveStockOld(oldReq, oldRes);
  const oldSnapshot = await snapshot(seeded.restaurantId);

  // Reset to the same starting state and run the new logic.
  await resetSchema();
  const seeded2 = await freshRestaurantWithItems();
  // freshRestaurantWithItems() mints new UUIDs each call, so re-derive
  // updates against the new item ids but the same old/new quantities.
  const updates2 = buildUpdates(seeded2.itemIds, buildUpdatesOpts);
  await query(
    `INSERT INTO settings (key, value) VALUES ('negativeStockAllowed', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [String(negativeStockAllowed)]
  );
  const newReq = { auth: { restaurantId: seeded2.restaurantId, userId: seeded2.userId }, body: { updates: updates2 } };
  const newRes = makeRes();
  const counted = await countQueries(() => saveStock(newReq, newRes));
  const newSnapshot = await snapshot(seeded2.restaurantId);

  return { oldRes, newRes, newQueryCount: counted.count, oldSnapshot, newSnapshot, itemIds: seeded.itemIds, itemIds2: seeded2.itemIds };
}

function normalizeByPosition(snapshot, itemIds) {
  const order = new Map(itemIds.map((id, idx) => [id, idx]));
  return {
    stocks: [...snapshot.stocks].sort((a, b) => order.get(a.itemId) - order.get(b.itemId))
      .map(r => r.quantity),
    adjustmentItems: [...snapshot.adjustmentItems].sort((a, b) => order.get(a.itemId) - order.get(b.itemId))
      .map(r => ({ oldQuantity: r.oldQuantity, newQuantity: r.newQuantity, difference: r.difference, reason: r.reason, note: r.note }))
  };
}

for (const negativeStockAllowed of [false, true]) {
  test(`old and new saveStock produce identical stock + adjustment rows (negativeStockAllowed=${negativeStockAllowed})`, async (t) => {
    if (!dbReady) return t.skip('no reachable test database (set TEST_STOCK_DATABASE_URL)');

    const { oldRes, newRes, newQueryCount, oldSnapshot, newSnapshot, itemIds, itemIds2 } =
      await runBoth(negativeStockAllowed);

    assert.deepEqual(oldRes.body, { ok: true });
    assert.deepEqual(newRes.body, { ok: true });

    const oldByPos = normalizeByPosition(oldSnapshot, itemIds);
    const newByPos = normalizeByPosition(newSnapshot, itemIds2);
    assert.deepEqual(newByPos.stocks, oldByPos.stocks, 'resulting stock quantities must match');
    assert.deepEqual(newByPos.adjustmentItems, oldByPos.adjustmentItems, 'adjustment rows must match');
    assert.deepEqual(newSnapshot.batchSaveLogs, oldSnapshot.batchSaveLogs, 'the BATCH_SAVE log entry must match too');

    assert.ok(newQueryCount <= 10,
      `expected saving ${ITEM_COUNT} items to take at most 10 DB round trips, got ${newQueryCount}`);
  });
}

test('both old and new reject a change with no reason, identically', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_STOCK_DATABASE_URL)');

  const { oldRes, newRes } = await runBoth(false, { skipReasonOn: 0 });

  assert.equal(oldRes.body.ok, false);
  assert.equal(oldRes.body.code, 'VALIDATION_ERROR');
  assert.deepEqual(newRes.body, oldRes.body);
});

test('both old and new reject an "other" reason with no note, identically', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_STOCK_DATABASE_URL)');

  await resetSchema();
  const seededOld = await freshRestaurantWithItems();
  const updatesOld = [{ itemId: seededOld.itemIds[0], quantity: 999, reason: 'other_increase' }];
  const oldReq = { auth: { restaurantId: seededOld.restaurantId, userId: seededOld.userId }, body: { updates: updatesOld } };
  const oldRes = makeRes();
  await saveStockOld(oldReq, oldRes);

  await resetSchema();
  const seededNew = await freshRestaurantWithItems();
  const updatesNew = [{ itemId: seededNew.itemIds[0], quantity: 999, reason: 'other_increase' }];
  const newReq = { auth: { restaurantId: seededNew.restaurantId, userId: seededNew.userId }, body: { updates: updatesNew } };
  const newRes = makeRes();
  await saveStock(newReq, newRes);

  assert.equal(oldRes.body.code, 'VALIDATION_ERROR');
  assert.deepEqual(newRes.body, oldRes.body);
});

test('both old and new reject a decrease-only reason used for an increase, identically', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_STOCK_DATABASE_URL)');

  await resetSchema();
  const seededOld = await freshRestaurantWithItems();
  // Item 0 starts at quantity 10; asking for 15 is an increase, but
  // 'spillage' is a decrease-only reason.
  const updatesOld = [{ itemId: seededOld.itemIds[0], quantity: 15, reason: 'spillage' }];
  const oldReq = { auth: { restaurantId: seededOld.restaurantId, userId: seededOld.userId }, body: { updates: updatesOld } };
  const oldRes = makeRes();
  await saveStockOld(oldReq, oldRes);

  await resetSchema();
  const seededNew = await freshRestaurantWithItems();
  const updatesNew = [{ itemId: seededNew.itemIds[0], quantity: 15, reason: 'spillage' }];
  const newReq = { auth: { restaurantId: seededNew.restaurantId, userId: seededNew.userId }, body: { updates: updatesNew } };
  const newRes = makeRes();
  await saveStock(newReq, newRes);

  assert.equal(oldRes.body.code, 'VALIDATION_ERROR');
  assert.deepEqual(newRes.body, oldRes.body);
});

test('both old and new reject an unknown/disabled reason value, identically', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_STOCK_DATABASE_URL)');

  await resetSchema();
  const seededOld = await freshRestaurantWithItems();
  const updatesOld = [{ itemId: seededOld.itemIds[0], quantity: 15, reason: 'not_a_real_reason' }];
  const oldReq = { auth: { restaurantId: seededOld.restaurantId, userId: seededOld.userId }, body: { updates: updatesOld } };
  const oldRes = makeRes();
  await saveStockOld(oldReq, oldRes);

  await resetSchema();
  const seededNew = await freshRestaurantWithItems();
  const updatesNew = [{ itemId: seededNew.itemIds[0], quantity: 15, reason: 'not_a_real_reason' }];
  const newReq = { auth: { restaurantId: seededNew.restaurantId, userId: seededNew.userId }, body: { updates: updatesNew } };
  const newRes = makeRes();
  await saveStock(newReq, newRes);

  assert.equal(oldRes.body.code, 'VALIDATION_ERROR');
  assert.deepEqual(newRes.body, oldRes.body);
});

test('an unknown item id is silently skipped by both, identically', async (t) => {
  if (!dbReady) return t.skip('no reachable test database (set TEST_STOCK_DATABASE_URL)');

  await resetSchema();
  const seededOld = await freshRestaurantWithItems();
  const updatesOld = [{ itemId: uuidv4(), quantity: 5, reason: 'purchase' }];
  const oldReq = { auth: { restaurantId: seededOld.restaurantId, userId: seededOld.userId }, body: { updates: updatesOld } };
  const oldRes = makeRes();
  await saveStockOld(oldReq, oldRes);

  await resetSchema();
  const seededNew = await freshRestaurantWithItems();
  const updatesNew = [{ itemId: uuidv4(), quantity: 5, reason: 'purchase' }];
  const newReq = { auth: { restaurantId: seededNew.restaurantId, userId: seededNew.userId }, body: { updates: updatesNew } };
  const newRes = makeRes();
  await saveStock(newReq, newRes);

  // Nothing changed -> "ok" with no adjustment created, for both.
  assert.deepEqual(newRes.body, oldRes.body);
  assert.deepEqual(newRes.body, { ok: true });
});
