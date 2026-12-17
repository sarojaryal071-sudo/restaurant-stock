'use strict';

/**
 * Integration-level tests for posSalesImport.repository.js:applyImport's
 * new "Sales report names" lookup (sales_product_mappings rows with
 * is_sales_name = TRUE) - the highest-priority deduction path, ahead of
 * the legacy configured-serving/variable-pour/raw-count logic.
 *
 * Drives the REAL applyImport function and REAL conversion engine
 * (recipes.js) with a mock `tx` standing in for Postgres, same technique
 * as test/servingBasedSalesApply.test.js.
 *
 * Run with: node --test test/
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { applyImport } = require('../src/posSalesImport/posSalesImport.repository');

function makeMockTx(itemsById, salesNameRowsByItemId = {}, stockByItemId = {}, negativeAllowed = true) {
  const calls = [];
  const stocks = { ...stockByItemId };

  async function tx(sql, params = []) {
    calls.push({ sql, params });
    const s = sql.replace(/\s+/g, ' ').trim();

    if (s.startsWith('INSERT INTO sales_imports')) return { rows: [] };
    if (s.startsWith('SELECT id, name, unit, volume, volume_unit, sales_volume, sales_volume_unit, serving_name')) {
      const item = itemsById[params[0]];
      return { rows: item ? [item] : [] };
    }
    if (s.startsWith('SELECT source_product_name, sales_volume, sales_volume_unit')) {
      const itemId = params[1];
      return { rows: salesNameRowsByItemId[itemId] || [] };
    }
    if (s.startsWith('INSERT INTO sales_import_items')) return { rows: [] };
    if (s.startsWith('INSERT INTO sales_import_effects')) return { rows: [] };
    if (s.startsWith('SELECT quantity FROM stocks')) {
      const qty = stocks[params[0]];
      return qty === undefined ? { rows: [] } : { rows: [{ quantity: qty }] };
    }
    if (s.startsWith("SELECT value FROM settings WHERE key = 'negativeStockAllowed'")) {
      return { rows: [{ value: negativeAllowed ? 'true' : 'false' }] };
    }
    if (s.startsWith('UPDATE stocks SET quantity')) {
      stocks[params[1]] = params[0];
      return { rows: [] };
    }
    if (s.startsWith('INSERT INTO stocks')) {
      stocks[params[1]] = params[3];
      return { rows: [] };
    }
    if (s.startsWith('INSERT INTO pos_sales')) return { rows: [] };

    throw new Error(`makeMockTx: unrecognized query: ${s.slice(0, 80)}`);
  }

  return { tx, stocks, calls };
}

const QUADIS = { id: 'item-1', name: 'Quadis', unit: 'Bottle', volume: 750, volume_unit: 'ml', sales_volume: null, sales_volume_unit: null, serving_name: null };

test('applyImport: a sized Sales report name row (16 cl) deducts the converted amount, not the raw quantity', async () => {
  const { tx, stocks } = makeMockTx(
    { 'item-1': QUADIS },
    { 'item-1': [{ source_product_name: 'R Quadis 16 cl', sales_volume: 16, sales_volume_unit: 'cl' }] },
    { 'item-1': 10 }
  );

  await applyImport(tx, 'import-1', 'rest-1', 'user-1', [
    { type: 'inventory', itemId: 'item-1', sourceProductName: 'R Quadis 16 cl', quantitySold: 3, salesUnit: null }
  ], 'hash-1', null, null);

  assert.equal(stocks['item-1'], 10 - 0.64);
});

test('applyImport: matching ignores case/spacing ("16  CL" matches a row stored as "16 cl")', async () => {
  const { tx, stocks } = makeMockTx(
    { 'item-1': QUADIS },
    { 'item-1': [{ source_product_name: 'R Quadis 16 cl', sales_volume: 16, sales_volume_unit: 'cl' }] },
    { 'item-1': 10 }
  );

  await applyImport(tx, 'import-1', 'rest-1', 'user-1', [
    { type: 'inventory', itemId: 'item-1', sourceProductName: 'r quadis   16  CL', quantitySold: 1, salesUnit: null }
  ], 'hash-1', null, null);

  assert.equal(Number(stocks['item-1'].toFixed(4)), Number((10 - 0.2133).toFixed(4)));
});

test('applyImport: a counted-unit row ("Bottle") deducts exactly N, never fractional', async () => {
  const { tx, stocks } = makeMockTx(
    { 'item-1': QUADIS },
    { 'item-1': [{ source_product_name: 'R Quadis Bottle', sales_volume: 1, sales_volume_unit: 'Bottle' }] },
    { 'item-1': 10 }
  );

  await applyImport(tx, 'import-1', 'rest-1', 'user-1', [
    { type: 'inventory', itemId: 'item-1', sourceProductName: 'R Quadis Bottle', quantitySold: 1, salesUnit: null }
  ], 'hash-1', null, null);

  assert.equal(stocks['item-1'], 9);
});

test('applyImport: a sized row with no item Volume set throws ITEM_HAS_NO_VOLUME and deducts nothing', async () => {
  const noVolumeItem = { ...QUADIS, volume: null, volume_unit: null };
  const { tx, stocks } = makeMockTx(
    { 'item-1': noVolumeItem },
    { 'item-1': [{ source_product_name: 'R Quadis 16 cl', sales_volume: 16, sales_volume_unit: 'cl' }] },
    { 'item-1': 10 }
  );

  await assert.rejects(
    () => applyImport(tx, 'import-1', 'rest-1', 'user-1', [
      { type: 'inventory', itemId: 'item-1', sourceProductName: 'R Quadis 16 cl', quantitySold: 1, salesUnit: null }
    ], 'hash-1', null, null),
    (err) => err.code === 'ITEM_HAS_NO_VOLUME'
  );
  assert.equal(stocks['item-1'], 10);
});

test('applyImport: a plain Sales report name with no matching row falls through to the old legacy logic unchanged', async () => {
  const { tx, stocks } = makeMockTx(
    { 'item-1': QUADIS },
    { 'item-1': [] },
    { 'item-1': 10 }
  );

  // No salesUnit, no configured serving, no physical-volume variable-pour
  // match either -> legacy "normal stock-unit sale" path: raw count.
  await applyImport(tx, 'import-1', 'rest-1', 'user-1', [
    { type: 'inventory', itemId: 'item-1', sourceProductName: 'Some Unrelated Name', quantitySold: 2, salesUnit: null }
  ], 'hash-1', null, null);

  assert.equal(stocks['item-1'], 8);
});
