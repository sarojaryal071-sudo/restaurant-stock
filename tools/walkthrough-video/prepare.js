#!/usr/bin/env node
'use strict';
/**
 * Turns the freshly seeded "Demo Bar" into the state the film needs. LOCAL throwaway database only.
 *   node prepare.js month    one synthetic sales report per day for the demo month (yesterday and back), purchase costs,
 *                            one tax rate, recipe prices, a short team chat; writes work/data/demo-bar-sales.csv
 *   node prepare.js today    imports that last report too, with its new names confirmed (state AFTER scene 3)
 * Everything except back-dating of timestamps goes through the app's own API.
 */
const fs = require('fs'), path = require('path');
const raw = process.env.DATABASE_URL || '';
let host = ''; try { host = new URL(raw).hostname; } catch (e) { /* refused below */ }
if (!['localhost', '127.0.0.1'].includes(host) || /production/i.test(process.env.NODE_ENV || '')) {
  console.error('REFUSED: DATABASE_URL must point at a throwaway local Postgres.'); process.exit(1);
}
const B = path.resolve(__dirname, '../../backend');
const { demoToday, addDays } = require('./demo-date');
const TODAY = demoToday(), DATA = path.join(__dirname, 'work', 'data');
const CSV = path.join(DATA, 'demo-bar-sales.csv');

// Invented product lines: [name on the report, average sold per day]
const DAILY = [['Gin and Tonic', 8], ['Spritz', 7], ['Margarita', 6], ['Mojito', 5], ['Spicy Pineapple Margarita', 4], ['Negroni', 4], ['Old Fashioned', 4],
  ['Whiskey Sour', 3], ['Lager 0.33 l', 12], ['Pale ale 0.33 l', 6], ['Wheat beer 0.5 l', 3], ['Alcohol-free lager 0.33 l', 2], ['House white wine 15 cl', 7],
  ['House red wine 15 cl', 6], ['Prosecco 12 cl', 5], ['Vodka 4 cl', 3], ['London dry gin 4 cl', 3], ['Bourbon whiskey 4 cl', 3], ['Cola', 4], ['Tonic water', 3]];
const WEEKDAY = [0.8, 0.55, 0.65, 0.8, 1.0, 1.6, 1.9];
// The report imported on camera: four names the app has not seen before, then names it already knows.
const TONIGHT = [['Margarita Large', 12, 'Margarita'], ['House white wine glass 15 cl', 18, 'House white wine'], ['Mojito Jug', 14, 'Mojito'], ['Lager bottle 33 cl', 30, 'Lager 0.33 l'],
  ['Gin and Tonic', 21], ['Spritz', 17], ['Negroni', 9], ['Old Fashioned', 8], ['Pale ale 0.33 l', 13], ['House red wine 15 cl', 11], ['Prosecco 12 cl', 10], ['Vodka 4 cl', 7]];

const COST = { 'London dry gin': 21.9, 'Blanco tequila': 24.5, 'Aged rum': 26, 'White rum': 18.9, 'Bourbon whiskey': 25.5, Vodka: 17.8, Mezcal: 34, 'Blended Scotch whisky': 23.5,
  'Dry vermouth': 11.5, 'Sweet vermouth': 11.5, 'Orange liqueur': 18.6, 'Aperitif bitter': 16.4, 'Coffee liqueur': 17.2, 'Elderflower liqueur': 16.9, 'House red wine': 8.4,
  'House white wine': 7.9, Prosecco: 8.8, 'Rosé wine': 8.6, 'Lime juice': 5.2, 'Lemon juice': 4.8, 'Orange juice': 3.1, 'Pineapple juice': 3.4, 'Cranberry juice': 3.2,
  'Tonic water': 0.75, 'Soda water': 0.6, 'Ginger beer': 0.95, 'Ginger ale': 0.8, Cola: 0.85, Oranges: 0.45, Limes: 0.35, Lemons: 0.35, Mint: 1.9 };

let n = 7; const rnd = () => { n = (n * 1103515245 + 12345) & 0x7fffffff; return n / 0x7fffffff; };
const report = (lines, day) => ['Product Name,Sale', `Period:,${day} - ${day}`, `Generated,${day}`, ...lines.map(([p, q]) => `${p},${q}`)].join('\n') + '\n';

async function main() {
  const db = require(B + '/database'), auth = require(B + '/auth'), store = require(B + '/src/rateStore');
  const { app } = require(B + '/server');
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const users = (await db.query(`SELECT id, name, restaurant_id FROM users WHERE username LIKE '%@demobar'`)).rows;
  const alex = users.find((u) => u.name === 'Alex'), rid = alex.restaurant_id;
  const tokens = {}; for (const u of users) tokens[u.name] = await auth.createSession(u.id, rid);
  const call = async (method, url, body, who = 'Alex') => {
    store.reset();
    const form = body instanceof FormData;
    const r = await fetch(base + url, { method, headers: { Authorization: 'Bearer ' + tokens[who], ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: body ? (form ? body : JSON.stringify(body)) : undefined });
    const j = await r.json(); if (!j || j.ok === false) throw new Error(`${method} ${url} ${(body && body.action) || ''}: ${JSON.stringify(j).slice(0, 300)}`);
    return j.data !== undefined ? j.data : j;
  };
  const act = (action, body) => call('POST', '/api', { action, ...body });
  const stockRows = async () => (await db.query(`SELECT i.id, i.name, s.quantity::float q FROM items i JOIN stocks s ON s.item_id = i.id WHERE i.restaurant_id = $1`, [rid])).rows;
  const setStock = async (rows) => { if (rows.length) await act('saveStock', { updates: rows.map((r) => ({ itemId: r.id, quantity: r.to, reason: r.to > r.q ? 'inventory_count_correction_increase' : 'inventory_count_correction_decrease' })) }); };
  const importCsv = async (csv, want = {}) => {
    const preview = async () => { const fd = new FormData(); fd.append('file', new Blob([csv], { type: 'text/csv' }), 'report.csv'); return call('POST', '/api/pos/sales/import/preview', fd); };
    let pv = await preview();
    const conf = pv.items.filter((i) => !i.matched && want[i.sourceProductName]).map((i) => {
      const s = (i.suggestions || []).find((x) => x.name === want[i.sourceProductName]);
      if (!s) throw new Error('no suggestion for ' + i.sourceProductName + ': ' + JSON.stringify(i.suggestions));
      return s.type === 'recipe' ? { name: i.sourceProductName, recipeId: s.id } : { name: i.sourceProductName, itemId: s.id, salesVolume: s.size ? s.size.amount : null, salesVolumeUnit: s.size ? s.size.unit : null };
    });
    if (conf.length) { await call('POST', '/api/pos/sales/import/confirm-names', { confirmations: conf }); pv = await preview(); }
    const open = pv.items.filter((i) => !i.matched); if (open.length) throw new Error('unmatched: ' + open.map((i) => i.sourceProductName));
    return call('POST', '/api/pos/sales/import/apply', { fileHash: pv.fileHash, periodStart: pv.periodStart, periodEnd: pv.periodEnd,
      items: pv.items.map((i) => ({ itemId: i.itemId || undefined, recipeId: i.recipeId || undefined, sourceProductName: i.sourceProductName, quantitySold: i.quantitySold, unit: i.type === 'inventory' ? (i.unit || null) : null })) });
  };

  if (process.argv[2] === 'today') {
    await importCsv(fs.readFileSync(CSV, 'utf8'), Object.fromEntries(TONIGHT.filter((t) => t[2]).map((t) => [t[0], t[2]])));
  } else {
    // 1. The seed's own 30-day report moves to the month before the demo month (the app's "Edit date").
    const first = TODAY.slice(0, 8) + '01';
    const imp = (await db.query(`SELECT id FROM sales_imports WHERE restaurant_id = $1`, [rid])).rows[0];
    const router = fs.readFileSync(B + '/server.js', 'utf8').match(/app\.(put|patch|post)\('([^']*import[^']*period[^']*)'/);
    if (!router) throw new Error('edit-period route not found');
    await call(router[1].toUpperCase(), router[2].replace(':id', imp.id), { from: addDays(first, -30), to: addDays(first, -1) });
    // 2. One report per day, with plenty on the shelves so nothing runs out on the way.
    const before = await stockRows();
    await setStock(before.map((r) => ({ ...r, to: r.q + 400 })));
    for (let d = first; d < TODAY; d = addDays(d, 1)) {
      const f = WEEKDAY[new Date(d + 'T12:00:00Z').getUTCDay()];
      const lines = DAILY.map(([p, q]) => [p, Math.round(q * f * (0.7 + 0.6 * rnd()))]).filter((l) => l[1] > 0);
      await importCsv(report(lines, d));
    }
    const target = Object.fromEntries(before.map((r) => [r.id, r.q]));
    const SHELF = { Mezcal: 2, 'Blended Scotch whisky': 5.5, Vodka: 8.3, 'Orange liqueur': 4, 'Orange juice': 6, Oranges: 24, 'Chili peppers': 9 };   // a believable shelf on the film day
    for (const r of before) if (SHELF[r.name] !== undefined) target[r.id] = SHELF[r.name];
    await setStock((await stockRows()).map((r) => ({ ...r, to: target[r.id] })).filter((r) => r.to !== r.q));
    fs.writeFileSync(CSV, report(TONIGHT, TODAY));
    // 3. Costs, one tax rate, prices.
    const tax = await call('POST', '/api/tax-rates', { name: 'Standard', percent: 24 });
    const taxId = (tax.taxRate || tax.rate || tax).id;
    for (const c of (await db.query(`SELECT id, name FROM categories WHERE restaurant_id = $1`, [rid])).rows) await act('updateCategory', { categoryId: c.id, name: c.name, taxRateId: taxId }).catch((e) => { if (!/prep/i.test(c.name)) throw e; });
    for (const i of (await db.query(`SELECT * FROM items WHERE restaurant_id = $1`, [rid])).rows) {
      if (!COST[i.name]) continue;
      await act('updateItem', { itemId: i.id, name: i.name, categoryId: i.category_id, unit: i.unit, volume: i.volume && +i.volume, volumeUnit: i.volume_unit,
        salesVolume: i.sales_volume && +i.sales_volume, salesVolumeUnit: i.sales_volume_unit, servingName: i.serving_name, purchaseCost: COST[i.name] });
    }
    // Two roles with clearly different access: the bartender can work with recipes and sales, the bar back can only count.
    const roles = (await call('GET', '/api/roles')).roles, defs = (await call('GET', '/api/permissions')).definitions;
    const perms = (keep) => { const o = {}; for (const d of defs) if (d.enabled) (o[d.module] = o[d.module] || {})[d.permission] = keep(d.module, d.permission); return o; };
    const role = (name) => roles.find((r) => r.name === name).id;
    await call('PUT', `/api/roles/${role('Bar back')}/permissions`, { permissions: perms((m, p) => m === 'inventory' && ['view', 'save'].includes(p)) });
    await call('PUT', `/api/roles/${role('Bartender')}/permissions`, { permissions: perms((m, p) => (m === 'inventory' && ['view', 'save', 'add', 'edit'].includes(p)) || (m === 'recipes' && p !== 'delete') || (m === 'intake' && p !== 'edit') || (['sales', 'pos'].includes(m))) });
    // 4. Team chat: one afternoon of work talk.
    await db.query(`DELETE FROM team_messages WHERE restaurant_id = $1`, [rid]);
    const chat = [['Maya', 'Delivery is in. Lemons and limes are in the walk-in.', '13:12'], ['Sam', 'Thanks Maya. Can someone count the tonic before tonight?', '13:20'],
      ['Jon', 'On it. I will save the count in ten minutes.', '13:24']];
    for (const [who, text] of chat) await call('POST', '/api/team/messages', { body: text }, who);
    for (const [, text, t] of chat) await db.query(`UPDATE team_messages SET created_at = ($1 || 'T' || $2 || ':00')::timestamp AT TIME ZONE 'Europe/Helsinki' WHERE restaurant_id = $3 AND body = $4`, [TODAY, t, rid, text]);
  }
  if (process.argv[2] !== 'today') {
    // Messages sent while filming get the film's clock too (17:42 and on), not the real one. Local database only.
    await db.query(`CREATE SEQUENCE IF NOT EXISTS film_minute`);
    await db.query(`CREATE OR REPLACE FUNCTION film_clock() RETURNS trigger AS $f$ BEGIN NEW.created_at := (('${TODAY}'::date + TIME '17:42') AT TIME ZONE 'Europe/Helsinki') + nextval('film_minute') * interval '20 seconds'; RETURN NEW; END $f$ LANGUAGE plpgsql`);
    await db.query(`CREATE TRIGGER film_clock BEFORE INSERT ON team_messages FOR EACH ROW EXECUTE FUNCTION film_clock()`);
  }
  // Nothing in the film happened "after" the film's today.
  await db.query(`UPDATE sales_imports SET created_at = ((COALESCE(sales_date_to, $2::date) + TIME '23:40') AT TIME ZONE 'Europe/Helsinki') WHERE restaurant_id = $1`, [rid, TODAY]);
  await db.query(`DELETE FROM sessions`);
  console.log('prepared', process.argv[2], 'film day', TODAY);
  server.close(); process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
