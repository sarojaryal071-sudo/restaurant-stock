'use strict';
// Pure tests for the POS name matcher (no database). Run: node --test test/nameMatcher.test.js
const test = require('node:test');
const assert = require('node:assert');
const { normalise, match, sameWords, sameSize } = require('../src/posSalesImport/nameMatcher');

const eq = (a, b, o) => { const x = normalise(a, o), y = normalise(b, o); return sameWords(x.words, y.words) && sameSize(x.size, y.size); };

test('word order does not matter', () => assert.ok(eq('R Le Pompon 12 cl', 'R 12 cl Le Pompon')));
test('exact only: Corona is not Corona 0%', () => assert.ok(!eq('Corona', 'Corona 0%')));
test('numbers that are not sizes stay words', () => {
  const n = normalise('Pastor Taquitos (5 tacos)');
  assert.strictEqual(n.size, null); assert.ok(n.words.includes('5') && n.words.includes('tacos'));
  assert.strictEqual(normalise('Corona 0%').size, null);
});
test('decimal comma and litres: 0,33 l is 33 cl', () => {
  const s = normalise('Beer 0,33 l').size;
  assert.strictEqual(s.ml, 330);
  assert.deepStrictEqual({ amount: s.amount, unit: s.unit }, { amount: 0.33, unit: 'L' });
  assert.ok(sameSize(normalise('Beer 33cl').size, s));
});
test('size with or without a space, oz is converted', () => {
  assert.ok(sameSize(normalise('Wine 16cl').size, normalise('Wine 16 CL').size));
  assert.strictEqual(normalise('Shot 1 oz').size.unit, 'ml');
});
test('ignoreWords removes a word from both sides', () => {
  assert.ok(!eq('R Le Pompon', 'Le Pompon'));
  assert.ok(eq('R Le Pompon', 'Le Pompon', { ignoreWords: ['R'] }));
});
test('accents and case are ignored', () => assert.ok(eq('Crème Brûlée', 'creme brulee')));

const catalog = {
  items: [
    { id: 'i1', name: 'Le Pompon', salesNames: [], usedSizes: [{ amount: 12, unit: 'cl' }] },
    { id: 'i2', name: 'Corona', salesNames: [{ name: 'Corona Bottle', salesVolume: null, salesVolumeUnit: null }] },
    { id: 'i3', name: 'Gin Tonic', salesNames: [] },
    { id: 'i4', name: 'Tonic Gin', salesNames: [] }
  ],
  recipes: [{ id: 'r1', name: 'House Spritz' }]
};
test('size is read from the name and resolves the item (known vs new serving size)', () => {
  let m = match('R 12 cl Le Pompon', catalog, { ignoreWords: ['R'] });
  assert.strictEqual(m.status, 'matched'); assert.strictEqual(m.itemId, 'i1'); assert.strictEqual(m.newSize, false);
  m = match('Le Pompon 16 cl', catalog);
  assert.strictEqual(m.itemId, 'i1'); assert.strictEqual(m.newSize, true); assert.deepStrictEqual(m.servingSize, { amount: 16, unit: 'cl' });
  assert.strictEqual(match('Le Pompon 16 cl', catalog, { readSizeFromName: false }).status, 'none');
});
test('saved sales names match in any word order; recipes match by name', () => {
  assert.strictEqual(match('bottle corona', catalog).itemId, 'i2');
  assert.strictEqual(match('Spritz House', catalog).recipeId, 'r1');
});
test('exact only: Corona 0% is not matched to Corona', () => assert.strictEqual(match('Corona 0%', catalog).status, 'none'));
test('ambiguous when the word set equals several items', () => {
  const m = match('Tonic Gin', catalog);
  assert.strictEqual(m.status, 'ambiguous'); assert.strictEqual(m.candidates.length, 2);
});
test('suggestions: contained names first, max 3, never matched automatically', () => {
  const m = match('Le Pompon Rose 75 cl special', catalog);
  assert.strictEqual(m.status, 'none');
  assert.strictEqual(m.suggestions[0].id, 'i1'); assert.ok(m.suggestions.length <= 3);
  assert.deepStrictEqual(m.suggestions[0].size, { amount: 75, unit: 'cl' });
});
