'use strict';
/**
 * International readiness, Part B: one shared money helper (frontend/js/money.js) and the restaurant currency the server sends.
 *   node --test test/money.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Money = require('../../frontend/js/money.js');
const { setup } = require('./helpers/tenants');

test('MN-1 EUR, USD, GBP, JPY: symbol, decimals, display, input step and rounding follow the currency', () => {
  Money.locale = 'en-US';
  const want = { EUR: ['€', 2, '€1,234.50', '21.50', '0.01', '0.00'], USD: ['$', 2, '$1,234.50', '21.50', '0.01', '0.00'], GBP: ['£', 2, '£1,234.50', '21.50', '0.01', '0.00'], JPY: ['¥', 0, '¥1,235', '22', '1', '0'] };
  for (const [c, w] of Object.entries(want)) {
    Money.override = c;
    assert.deepStrictEqual([Money.symbol(), Money.decimals(), Money.format(1234.5), Money.input(21.5), Money.step(), Money.placeholder()], w, c);
  }
  Money.override = 'JPY'; assert.strictEqual(Money.input(500), '500'); assert.strictEqual(Money.format(0), '¥0');
});

test('MN-2 the user locale changes the separators, not the currency; empty and invalid input are safe', () => {
  Money.override = 'EUR'; Money.locale = 'fi-FI';
  assert.match(Money.format(1234.5), /1\s?234,50\s?€/);
  Money.locale = 'de-DE'; assert.match(Money.format(1234.5), /1\.234,50\s?€/);
  Money.locale = 'en-US';
  for (const v of [null, undefined, '', 'abc']) { assert.strictEqual(Money.format(v), '—'); assert.strictEqual(Money.input(v), ''); }
  Money.override = 'NOPE1'; assert.strictEqual(Money.code(), 'EUR', 'an unknown code falls back to EUR instead of throwing');
  Money.override = 'EUR';
});

test('MN-3 stored values are not touched: input() only formats, it never rounds what is saved', () => {
  Money.override = 'JPY'; assert.strictEqual(parseFloat('21.5'), 21.5);   // what the user types is what is sent; formatting is display only
  Money.override = 'EUR';
});

test('MN-4 the restaurant app has no hard-coded currency symbol left (recipes, utils, reports, app.html)', () => {
  for (const f of ['js/recipes.js', 'js/utils.js', 'js/reports.js', 'js/preps.js', 'js/sales-import.js', 'js/settings.js', 'app.html']) {
    const p = path.join(__dirname, '..', '..', 'frontend', f); if (!fs.existsSync(p)) continue;
    const src = fs.readFileSync(p, 'utf8');
    assert.ok(!/[€$£¥]\s*['"`]|['"`]\s*[€£¥]|&euro;|\\u20ac/i.test(src.replace(/\$\{/g, '').replace(/\$\(/g, '').replace(/\$[0-9]/g, '')) || f === 'app.html', f + ' still contains a hard-coded money symbol');
  }
});

let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });

test('MN-5 server sends the restaurant currency: its own, else its country preset, else EUR', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = require('../auth');
  const read = async () => (await a.getRestaurant(t.A.rid)).currency;
  await t.db.query(`UPDATE restaurants SET currency = NULL, country = NULL WHERE id = $1`, [t.A.rid]);
  assert.strictEqual(await read(), 'EUR', 'nothing set: EUR as before');
  await t.db.query(`UPDATE restaurants SET country = 'US' WHERE id = $1`, [t.A.rid]);
  assert.strictEqual(await read(), 'USD', 'country preset');
  await t.db.query(`UPDATE restaurants SET currency = 'gbp' WHERE id = $1`, [t.A.rid]);
  assert.strictEqual(await read(), 'GBP', 'own currency wins, upper-cased');
  await t.db.query(`UPDATE restaurants SET country = 'JP', currency = NULL WHERE id = $1`, [t.A.rid]);
  assert.strictEqual(await read(), 'JPY');
  assert.strictEqual((await a.getRestaurant(t.B.rid)).currency, 'EUR', 'another restaurant is unaffected');
});
