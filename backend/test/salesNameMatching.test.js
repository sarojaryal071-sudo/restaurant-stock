'use strict';

/**
 * Pure-function tests for the "Sales report names (Flatpay)" matching and
 * deduction math added to posSalesImport.repository.js: normalizeSalesName
 * (exact-name matching, ignoring case/spacing) and computeSaleDeduction
 * (sized row, counted-unit row, plain name with/without a Default Serving
 * Size, and the "no Volume set" error case). No database involved.
 *
 * Run with: node --test test/
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeSalesName, computeSaleDeduction } = require('../src/posSalesImport/posSalesImport.repository');

test('normalizeSalesName: "16cl", "16 CL", "16 cl" all normalize the same', () => {
  const a = normalizeSalesName('R Quadis 16cl');
  const b = normalizeSalesName('R Quadis 16 CL');
  const c = normalizeSalesName('r   quadis  16   cl');
  assert.equal(a, b);
  assert.equal(b, c);
});

test('normalizeSalesName: two different wines never normalize the same', () => {
  assert.notEqual(normalizeSalesName('R Quadis 16 cl'), normalizeSalesName('W Riesling 16 cl'));
});

test('computeSaleDeduction: 16 cl of a 750 ml bottle x1 = 0.2133', () => {
  const item = { name: 'Quadis', volume: 750, volume_unit: 'ml', unit: 'Bottle', sales_volume: null, sales_volume_unit: null };
  const { stockReduction, error } = computeSaleDeduction(1, 16, 'cl', item);
  assert.equal(error, null);
  assert.equal(Number(stockReduction.toFixed(4)), 0.2133);
});

test('computeSaleDeduction: 16 cl of a 750 ml bottle x3 = 0.64 exactly', () => {
  const item = { name: 'Quadis', volume: 750, volume_unit: 'ml', unit: 'Bottle', sales_volume: null, sales_volume_unit: null };
  const { stockReduction } = computeSaleDeduction(3, 16, 'cl', item);
  assert.equal(stockReduction, 0.64);
});

test('computeSaleDeduction: 12 cl and 24 cl of the same bottle', () => {
  const item = { name: 'Quadis', volume: 750, volume_unit: 'ml', unit: 'Bottle', sales_volume: null, sales_volume_unit: null };
  const r12 = computeSaleDeduction(1, 12, 'cl', item).stockReduction;
  const r24 = computeSaleDeduction(1, 24, 'cl', item).stockReduction;
  assert.equal(Number(r12.toFixed(4)), 0.16);
  assert.equal(Number(r24.toFixed(4)), 0.32);
});

test('computeSaleDeduction: a counted-unit row ("Bottle") is exactly N, no conversion', () => {
  const item = { name: 'Quadis', volume: 750, volume_unit: 'ml', unit: 'Bottle', sales_volume: null, sales_volume_unit: null };
  const { stockReduction, error } = computeSaleDeduction(4, 1, 'Bottle', item);
  assert.equal(error, null);
  assert.equal(stockReduction, 4);
});

test('computeSaleDeduction: plain name with a Default Serving Size - beer keg example (x5, 400 ml serving, 30 L keg = 0.0667 keg)', () => {
  const item = { name: 'Kalajoki Bay Surf Ale', volume: 30, volume_unit: 'L', unit: 'Keg', sales_volume: 400, sales_volume_unit: 'ml' };
  const { stockReduction, error } = computeSaleDeduction(5, null, null, item);
  assert.equal(error, null);
  assert.equal(Number(stockReduction.toFixed(4)), 0.0667);
});

test('computeSaleDeduction: plain name with NO Default Serving Size deducts N raw counted units', () => {
  const item = { name: 'Napkins', volume: null, volume_unit: null, unit: 'Box', sales_volume: null, sales_volume_unit: null };
  const { stockReduction, error } = computeSaleDeduction(7, null, null, item);
  assert.equal(error, null);
  assert.equal(stockReduction, 7);
});

test('computeSaleDeduction: a cl/ml/dl/l size with no item Volume set deducts nothing and errors clearly', () => {
  const item = { name: 'Quadis', volume: null, volume_unit: null, unit: 'Bottle', sales_volume: null, sales_volume_unit: null };
  const { stockReduction, error } = computeSaleDeduction(1, 16, 'cl', item);
  assert.equal(stockReduction, null);
  assert.match(error, /Volume/);
});

test('computeSaleDeduction: decimal precision is kept, never rounded to an integer', () => {
  const item = { name: 'Quadis', volume: 750, volume_unit: 'ml', unit: 'Bottle', sales_volume: null, sales_volume_unit: null };
  const { stockReduction } = computeSaleDeduction(1, 16, 'cl', item);
  assert.notEqual(stockReduction, Math.round(stockReduction));
});

test('computeSaleDeduction: a dl size converts correctly (new unit added alongside ml/cl/l)', () => {
  const item = { name: 'Quadis', volume: 750, volume_unit: 'ml', unit: 'Bottle', sales_volume: null, sales_volume_unit: null };
  const { stockReduction, error } = computeSaleDeduction(1, 1, 'dl', item);
  assert.equal(error, null);
  // 1 dl = 100 ml; 100 / 750 = 0.1333...
  assert.equal(Number(stockReduction.toFixed(4)), 0.1333);
});
