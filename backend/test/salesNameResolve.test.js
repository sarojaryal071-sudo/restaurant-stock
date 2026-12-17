'use strict';

/**
 * Tests for posSalesImport.service.js:resolveSaleFromMaps's new
 * "Sales report names" branch (a mapping with isSalesName = true), and
 * that a pre-existing exact mapping (isSalesName = false, the legacy
 * Sales-screen quick-mapping path) still wins and is untouched.
 *
 * Run with: node --test test/
 */

const test = require('node:test');
const assert = require('node:assert/strict');

// resolveSaleFromMaps isn't exported directly - access it the same way
// the rest of this suite's preview-resolution tests do, by requiring the
// module and reaching the function off its internal scope via a small
// re-require trick is unnecessary here since the function IS exported.
const service = require('../src/posSalesImport/posSalesImport.service');

function maps(itemsById) {
  return { itemsById: new Map(itemsById.map(i => [i.id, i])), recipesById: new Map(), itemsByName: new Map(), recipesByName: new Map() };
}

test('resolveSaleFromMaps: a confirmed sized row resolves with the right stockReduction', () => {
  const item = { id: 'item-1', name: 'Quadis', unit: 'Bottle', volume: 750, volume_unit: 'ml', sales_volume: null, sales_volume_unit: null };
  const mapping = { itemId: 'item-1', recipeId: null, unit: null, isSalesName: true, salesVolume: 16, salesVolumeUnit: 'cl' };

  const result = service.resolveSaleFromMaps('R Quadis 16 cl', 3, null, mapping, maps([item]));

  assert.equal(result.matched, true);
  assert.equal(result.type, 'inventory');
  assert.equal(result.itemId, 'item-1');
  assert.equal(result.stockReduction, 0.64);
});

test('resolveSaleFromMaps: a counted-unit row ("Bottle") resolves to exactly quantitySold', () => {
  const item = { id: 'item-1', name: 'Quadis', unit: 'Bottle', volume: 750, volume_unit: 'ml', sales_volume: null, sales_volume_unit: null };
  const mapping = { itemId: 'item-1', recipeId: null, unit: null, isSalesName: true, salesVolume: 1, salesVolumeUnit: 'Bottle' };

  const result = service.resolveSaleFromMaps('R Quadis Bottle', 4, null, mapping, maps([item]));

  assert.equal(result.matched, true);
  assert.equal(result.stockReduction, 4);
});

test('resolveSaleFromMaps: a sized row with no item Volume set needs attention and does not deduct', () => {
  const item = { id: 'item-1', name: 'Quadis', unit: 'Bottle', volume: null, volume_unit: null, sales_volume: null, sales_volume_unit: null };
  const mapping = { itemId: 'item-1', recipeId: null, unit: null, isSalesName: true, salesVolume: 16, salesVolumeUnit: 'cl' };

  const result = service.resolveSaleFromMaps('R Quadis 16 cl', 1, null, mapping, maps([item]));

  assert.equal(result.matched, false);
  assert.equal(result.type, 'needs_attention');
  assert.equal(result.stockReduction, null);
  assert.match(result.error, /Volume/);
});

test('resolveSaleFromMaps: a plain sales name with a Default Serving Size converts via it', () => {
  const item = { id: 'item-2', name: 'Kalajoki Bay Surf Ale', unit: 'Keg', volume: 30, volume_unit: 'L', sales_volume: 400, sales_volume_unit: 'ml' };
  const mapping = { itemId: 'item-2', recipeId: null, unit: null, isSalesName: true, salesVolume: null, salesVolumeUnit: null };

  const result = service.resolveSaleFromMaps('Kalajoki Bay Surf Ale', 5, null, mapping, maps([item]));

  assert.equal(result.matched, true);
  assert.equal(Number(result.stockReduction.toFixed(4)), 0.0667);
});

test('resolveSaleFromMaps: an old exact mapping (isSalesName false) is untouched by the new branch', () => {
  const item = { id: 'item-1', name: 'Quadis', unit: 'Bottle', volume: 750, volume_unit: 'ml', sales_volume: null, sales_volume_unit: null };
  const mapping = { itemId: 'item-1', recipeId: null, unit: 'cl', isSalesName: false, salesVolume: null, salesVolumeUnit: null };

  const result = service.resolveSaleFromMaps('R Quadis 16 cl', 3, null, mapping, maps([item]));

  // Legacy shape: no stockReduction field at all - applyImport's own
  // legacy logic (unchanged) decides the deduction at apply time.
  assert.equal('stockReduction' in result, false);
  assert.equal(result.matched, true);
  assert.equal(result.unit, 'cl');
});
