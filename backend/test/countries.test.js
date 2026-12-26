'use strict';
/**
 * International readiness, Part A: the static country data and the public countries endpoint.
 *   node --test test/countries.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const data = require('../src/data/countries');
const { setup } = require('./helpers/tenants');

test('CT-1 data file: ISO codes, unique, every zone known to Intl, every currency valid ISO 4217', () => {
  const list = data.list;
  assert.ok(list.length >= 240, 'about 249 ISO 3166 countries, got ' + list.length);
  assert.strictEqual(new Set(list.map((c) => c.code)).size, list.length);
  const canonical = new Set(Intl.supportedValuesOf('timeZone'));
  for (const c of list) {
    assert.match(c.code, /^[A-Z]{2}$/); assert.ok(c.name && c.name.length > 1, c.code);
    assert.ok(c.zones.length >= 1 && c.zones.includes(c.timezone), c.code + ' default zone must be in its zone list');
    for (const z of c.zones) {
      // Node's list holds the older canonical spellings (Asia/Calcutta); a current name is fine when Intl resolves it to one of those.
      const r = new Intl.DateTimeFormat('en', { timeZone: z }).resolvedOptions().timeZone;
      assert.ok(canonical.has(z) || canonical.has(r) || r === 'UTC' || z === 'UTC', `${c.code}: ${z} -> ${r} is not a zone Intl knows`);
    }
    if (c.currency) assert.doesNotThrow(() => new Intl.NumberFormat('en', { style: 'currency', currency: c.currency }), c.code + ' ' + c.currency);
  }
  assert.ok(list.filter((c) => !c.currency).length <= 2, 'only territories without a currency (Antarctica) may lack one');
  assert.deepStrictEqual(data.byCode.get('FI'), { code: 'FI', name: 'Finland', currency: 'EUR', timezone: 'Europe/Helsinki', zones: ['Europe/Helsinki'] });
  assert.ok(data.byCode.get('US').zones.length >= 20 && data.byCode.get('US').zones.includes('America/Los_Angeles'));
  assert.deepStrictEqual(data.byCode.get('IN').zones, ['Asia/Kolkata']);
  assert.strictEqual(data.byCode.get('JP').currency, 'JPY'); assert.strictEqual(data.byCode.get('NZ').timezone, 'Pacific/Auckland');
});

let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });

test('CT-2 endpoint: all countries sorted by name with currency and zones; Finland unchanged; US many zones; one-zone country', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await t.call(null, 'GET', '/api/onboarding/countries');
  assert.strictEqual(r.body.ok, true); const cs = r.body.countries;
  assert.ok(cs.length >= 240);
  const names = cs.map((c) => c.name);
  for (let i = 1; i < names.length; i++) assert.ok(names[i - 1].toLowerCase() <= names[i].toLowerCase(), 'sorted by name: ' + names[i - 1] + ' > ' + names[i]);
  const by = Object.fromEntries(cs.map((c) => [c.code, c]));
  assert.deepStrictEqual(by.FI, { code: 'FI', name: 'Finland', currency: 'EUR', timezone: 'Europe/Helsinki', zones: ['Europe/Helsinki'] });
  assert.ok(by.US.zones.length >= 20 && by.US.currency === 'USD' && by.US.zones.includes(by.US.timezone));
  assert.deepStrictEqual(by.IN.zones, ['Asia/Kolkata']); assert.strictEqual(by.IN.currency, 'INR'); assert.strictEqual(by.JP.currency, 'JPY');
});

test('CT-3 migration keeps the existing Finland row (date format, edits) and the other rows have empty VAT lists', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const fi = (await t.db.query(`SELECT date_format, vat_rates FROM country_presets WHERE code = 'FI'`)).rows[0];
  assert.strictEqual(fi.date_format, 'dmy');
  await t.db.query(`UPDATE country_presets SET name = 'Suomi (edited)' WHERE code = 'FI'`);
  await require('../migration').runMigrations();
  assert.strictEqual((await t.db.query(`SELECT name FROM country_presets WHERE code = 'FI'`)).rows[0].name, 'Suomi (edited)', 'a second migration run changes nothing');
  assert.strictEqual((await t.db.query(`SELECT COUNT(*)::int n FROM country_presets WHERE vat_rates <> '[]'::jsonb AND code <> 'FI'`)).rows[0].n, 0);
  await t.db.query(`UPDATE country_presets SET name = 'Finland' WHERE code = 'FI'`);
});

test('CT-4 an invalid or unknown country code is rejected at registration', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const bad of ['XX', 'fi1', '', 'ZZ', 'Finland', null]) {
    const r = await t.call(null, 'POST', '/api/onboarding/register', { fullName: 'Ann Applicant', email: 'bad@example.test', venueName: 'Venue', country: bad, city: 'X', username: 'ann@badc', password: 'sunny harbour kettle', acceptTerms: true });
    assert.strictEqual(r.body.ok, false, JSON.stringify(bad)); assert.ok(!r.body.token);
  }
});
