#!/usr/bin/env node
'use strict';
/**
 * Demo restaurant seed - DEV TOOLING ONLY, for marketing screenshots.
 *
 *   DATABASE_URL=postgresql://user:pw@localhost:5432/demobar node backend/scripts/seed-demo-restaurant.js
 *   DATABASE_URL=... node backend/scripts/seed-demo-restaurant.js --reset     # removes ONLY the demo restaurant
 *
 * SAFETY: refuses to run unless DATABASE_URL points at localhost / 127.0.0.1 / ::1 AND NODE_ENV is not
 * production. It never reads backend/.env on purpose (the app's own dotenv call cannot override a DATABASE_URL that
 * is already set, and NODE_ENV is re-checked after the app modules load).
 *
 * Idempotent: if the demo restaurant (owner login "alex@demobar") already exists nothing is duplicated.
 * All data is generic and synthetic: venue "Demo Bar", first names only, generic product names, made-up numbers.
 * Everything goes through the app's own HTTP routes / services, so every table the app needs is populated.
 */

// ---------------------------------------------------------------------------------------------------------------------
// 1. Safety guard - runs BEFORE anything from the app is required.
// ---------------------------------------------------------------------------------------------------------------------
function refuse(msg) {
  console.error('\nSEED REFUSED: ' + msg + '\n' +
    'This script only runs against a throwaway LOCAL Postgres (localhost / 127.0.0.1 / ::1) and never with NODE_ENV=production.\n');
  process.exit(1);
}
function guard() {
  const raw = process.env.DATABASE_URL;
  if (!raw) refuse('DATABASE_URL is not set (set it explicitly to your local throwaway database).');
  if ((process.env.NODE_ENV || '').toLowerCase() === 'production') refuse('NODE_ENV is "production".');
  let host;
  try { host = new URL(raw).hostname.toLowerCase(); } catch (e) { refuse('DATABASE_URL is not a valid URL.'); }
  host = host.replace(/^\[|\]$/g, '');
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) refuse(`DATABASE_URL host "${host}" is not local.`);
}
guard();

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { v4: uuid } = require('uuid');

const DEMO_PIN = process.env.DEMO_PIN || '4821';          // throwaway PIN for the LOCAL demo database (documented in the README)
const OWNER_USERNAME = 'alex@demobar';
const RESET = process.argv.includes('--reset');
const DATA_DIR = path.resolve(__dirname, '../../tools/landing-screenshots/data');

const db = require('../database');
const { runMigrations } = require('../migration');
if ((process.env.NODE_ENV || '').toLowerCase() === 'production') refuse('NODE_ENV became "production" while loading the app.');
guard();   // a dotenv file loaded by the app can never override an explicitly set DATABASE_URL, but re-check anyway

// ---------------------------------------------------------------------------------------------------------------------
// 2. Small helpers
// ---------------------------------------------------------------------------------------------------------------------
let seed = 20240607;
function rnd() { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const daysAgo = (n, hour = 10, min = 0) => { const d = new Date(Date.now() - n * 864e5); d.setUTCHours(hour - 2, min, 0, 0); return d; };
const r2 = (n) => Math.round(n * 100) / 100;

let BASE = null;
async function call(token, method, url, body) {
  const u = new URL(BASE + url);
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (method === 'GET') u.searchParams.set('token', token);
  else opts.body = JSON.stringify({ ...(body || {}), token });
  const res = await fetch(u, opts);
  const json = await res.json().catch(() => null);
  return json || { ok: false, error: 'HTTP ' + res.status };
}
const act = (token, action, body) => call(token, 'POST', '/api', { action, ...(body || {}) });
function must(r, what) { if (!r || r.ok === false) throw new Error(`${what} failed: ${(r && (r.error || r.code)) || 'no response'}`); return r; }

// ---------------------------------------------------------------------------------------------------------------------
// 3. Catalogue (all generic names). vol = bottle size in cl; end = wanted quantity AFTER the sales import (counted unit).
//    serv = default serving size (cl) used when a sales line only gives a name.
// ---------------------------------------------------------------------------------------------------------------------
const B = 'bottle';
const ITEMS = [
  // Spirits
  { cat: 'Spirits', name: 'London dry gin', unit: B, vol: 70, serv: [4, 'Shot'], end: 4 },
  { cat: 'Spirits', name: 'Blanco tequila', unit: B, vol: 70, serv: [4, 'Shot'], end: 3 },
  { cat: 'Spirits', name: 'Aged rum', unit: B, vol: 70, serv: [4, 'Shot'], end: 6 },
  { cat: 'Spirits', name: 'White rum', unit: B, vol: 70, serv: [4, 'Shot'], end: 7 },
  { cat: 'Spirits', name: 'Bourbon whiskey', unit: B, vol: 70, serv: [4, 'Shot'], end: 5 },
  { cat: 'Spirits', name: 'Vodka', unit: B, vol: 70, serv: [4, 'Shot'], end: 8 },
  { cat: 'Spirits', name: 'Mezcal', unit: B, vol: 70, serv: [4, 'Shot'], end: 0 },
  { cat: 'Spirits', name: 'Blended Scotch whisky', unit: B, vol: 70, serv: [4, 'Shot'], end: 6 },
  // Liqueurs and vermouth
  { cat: 'Liqueurs and vermouth', name: 'Dry vermouth', unit: B, vol: 100, serv: [6, 'Glass'], end: 5 },
  { cat: 'Liqueurs and vermouth', name: 'Sweet vermouth', unit: B, vol: 100, serv: [6, 'Glass'], end: 4 },
  { cat: 'Liqueurs and vermouth', name: 'Orange liqueur', unit: B, vol: 70, serv: [4, 'Shot'], end: 3 },
  { cat: 'Liqueurs and vermouth', name: 'Aperitif bitter', unit: B, vol: 70, serv: [4, 'Shot'], end: 5 },
  { cat: 'Liqueurs and vermouth', name: 'Coffee liqueur', unit: B, vol: 70, serv: [4, 'Shot'], end: 7 },
  { cat: 'Liqueurs and vermouth', name: 'Elderflower liqueur', unit: B, vol: 50, serv: [4, 'Shot'], end: 1 },
  // Wine
  { cat: 'Wine', name: 'House red wine', unit: B, vol: 75, serv: [15, 'Glass'], end: 9 },
  { cat: 'Wine', name: 'House white wine', unit: B, vol: 75, serv: [15, 'Glass'], end: 11 },
  { cat: 'Wine', name: 'Prosecco', unit: B, vol: 75, serv: [12, 'Glass'], end: 8 },
  { cat: 'Wine', name: 'Rosé wine', unit: B, vol: 75, serv: [15, 'Glass'], end: 6 },
  // Beer
  { cat: 'Beer', name: 'Lager 0.33 l', unit: B, vol: 33, end: 48 },
  { cat: 'Beer', name: 'Pale ale 0.33 l', unit: B, vol: 33, end: 24 },
  { cat: 'Beer', name: 'Wheat beer 0.5 l', unit: B, vol: 50, end: 12 },
  { cat: 'Beer', name: 'Alcohol-free lager 0.33 l', unit: B, vol: 33, end: 18 },
  { cat: 'Beer', name: 'Cider 0.33 l', unit: 'can', vol: 33, end: 2 },
  // Mixers
  { cat: 'Mixers', name: 'Tonic water', unit: B, vol: 20, end: 30 },
  { cat: 'Mixers', name: 'Soda water', unit: B, vol: 20, end: 36 },
  { cat: 'Mixers', name: 'Ginger beer', unit: B, vol: 20, end: 4 },
  { cat: 'Mixers', name: 'Cola', unit: 'can', vol: 33, end: 40 },
  { cat: 'Mixers', name: 'Ginger ale', unit: B, vol: 20, end: 16 },
  // Syrups and juices (the two house syrups are preps and are created with the recipes)
  { cat: 'Syrups and juices', name: 'Lime juice', unit: B, vol: 100, end: 3 },
  { cat: 'Syrups and juices', name: 'Lemon juice', unit: B, vol: 100, end: 4 },
  { cat: 'Syrups and juices', name: 'Orange juice', unit: B, vol: 100, end: 5 },
  { cat: 'Syrups and juices', name: 'Pineapple juice', unit: B, vol: 100, end: 6 },
  { cat: 'Syrups and juices', name: 'Cranberry juice', unit: B, vol: 100, end: 4 },
  { cat: 'Syrups and juices', name: 'Agave syrup', unit: B, vol: 70, end: 2 },
  { cat: 'Syrups and juices', name: 'Angostura-style bitters', unit: B, vol: 20, end: 3 },
  { cat: 'Syrups and juices', name: 'Pasteurised egg white', unit: 'pack', vol: 100, end: 3 },
  // Garnish
  { cat: 'Garnish', name: 'Mint', unit: 'pack', end: 6 },
  { cat: 'Garnish', name: 'Limes', unit: 'pcs', end: 24 },
  { cat: 'Garnish', name: 'Lemons', unit: 'pcs', end: 18 },
  { cat: 'Garnish', name: 'Oranges', unit: 'pcs', end: 22 },
  { cat: 'Garnish', name: 'Olives', unit: 'pack', end: 5 },
  { cat: 'Garnish', name: 'Cocktail cherries', unit: 'pack', end: 4 },
  { cat: 'Garnish', name: 'Chili peppers', unit: 'pcs', end: 0 },
  { cat: 'Garnish', name: 'Sugar cubes', unit: 'box', end: 6 }
];
const CATEGORIES = ['Spirits', 'Liqueurs and vermouth', 'Wine', 'Beer', 'Mixers', 'Syrups and juices', 'Garnish'];

// Recipes: [item, amount, unit]. cl for liquids, pcs / pack for garnish.
const RECIPE_CATEGORIES = ['Classics', 'Sours', 'Long drinks', 'House specials'];
const PREPS = [
  { name: 'Simple syrup', yield: [1, 'l'], ingredients: [{ customName: 'Sugar', amount: 1000, unit: 'ml' }, { customName: 'Water', amount: 1000, unit: 'ml' }], batches: 6 },
  { name: 'Pineapple syrup', yield: [1, 'l'], ingredients: [{ item: 'Pineapple juice', amount: 50, unit: 'cl' }, { customName: 'Sugar', amount: 500, unit: 'ml' }], batches: 3 }
];
const RECIPES = [
  { name: 'Margarita', cat: 'Classics', glass: 'Coupe', garnish: 'Lime wheel and salt rim', method: 'Shake all ingredients with ice and strain into a chilled glass.',
    ing: [['Blanco tequila', 5, 'cl'], ['Orange liqueur', 2, 'cl'], ['Lime juice', 2.5, 'cl'], ['Simple syrup', 1, 'cl'], ['Limes', 0.1, 'pcs']] },
  { name: 'Old Fashioned', cat: 'Classics', glass: 'Rocks glass', garnish: 'Orange peel', method: 'Stir with ice until cold and strain over a large cube.',
    ing: [['Bourbon whiskey', 6, 'cl'], ['Simple syrup', 0.75, 'cl'], ['Angostura-style bitters', 0.2, 'cl'], ['Oranges', 0.1, 'pcs']] },
  { name: 'Negroni', cat: 'Classics', glass: 'Rocks glass', garnish: 'Orange slice', method: 'Stir with ice and strain over fresh ice.',
    ing: [['London dry gin', 3, 'cl'], ['Sweet vermouth', 3, 'cl'], ['Aperitif bitter', 3, 'cl'], ['Oranges', 0.1, 'pcs']] },
  { name: 'Mojito', cat: 'Long drinks', glass: 'Highball', garnish: 'Mint sprig', method: 'Muddle mint with lime and syrup, add rum and crushed ice, top with soda.',
    ing: [['White rum', 5, 'cl'], ['Lime juice', 2.5, 'cl'], ['Simple syrup', 2, 'cl'], ['Soda water', 6, 'cl'], ['Mint', 0.05, 'pack'], ['Limes', 0.1, 'pcs']] },
  { name: 'Spicy Pineapple Margarita', cat: 'House specials', glass: 'Rocks glass', garnish: 'Chili slice and lime wheel', method: 'Shake all ingredients hard with ice and a slice of chili, double strain over fresh ice.',
    ing: [['Blanco tequila', 5, 'cl'], ['Orange liqueur', 1.5, 'cl'], ['Lime juice', 2.5, 'cl'], ['Pineapple syrup', 2, 'cl'], ['Chili peppers', 0.1, 'pcs'], ['Limes', 0.1, 'pcs']] },
  { name: 'Gin and Tonic', cat: 'Long drinks', glass: 'Highball', garnish: 'Lime wedge', method: 'Build over ice and stir gently.',
    ing: [['London dry gin', 4, 'cl'], ['Tonic water', 15, 'cl'], ['Limes', 0.1, 'pcs']] },
  { name: 'Whiskey Sour', cat: 'Sours', glass: 'Rocks glass', garnish: 'Cocktail cherry', method: 'Dry shake, then shake with ice and strain over a large cube.',
    ing: [['Bourbon whiskey', 5, 'cl'], ['Lemon juice', 2.5, 'cl'], ['Simple syrup', 1.5, 'cl'], ['Pasteurised egg white', 0.015, 'pack'], ['Cocktail cherries', 0.01, 'pack']] },
  { name: 'Spritz', cat: 'Long drinks', glass: 'Wine glass', garnish: 'Orange slice', method: 'Build over ice: sparkling wine first, then bitter, then a splash of soda.',
    ing: [['Prosecco', 9, 'cl'], ['Aperitif bitter', 6, 'cl'], ['Soda water', 3, 'cl'], ['Oranges', 0.1, 'pcs']] }
];

// Sales lines: [productName, qty, consumption] where consumption is [{item, cl|units}] used to estimate stock use.
const recipeOf = (n) => RECIPES.find(r => r.name === n);
const volOf = (n) => (ITEMS.find(i => i.name === n) || {}).vol;
const shot = (item, cl) => ({ item, cl });
const unitsOf = (item, qty) => ({ item, units: qty });
function recipeUse(name) { return recipeOf(name).ing.map(([item, amt, u]) => (u === 'cl' ? { item, cl: amt } : { item, units: amt })); }

function salesPlan(period) {
  const exact = [];
  const R = (n, q) => exact.push({ name: n, qty: q, use: recipeUse(n) });
  R('Margarita', 118); R('Old Fashioned', 74); R('Negroni', 61); R('Mojito', 96);
  R('Spicy Pineapple Margarita', 83); R('Gin and Tonic', 142); R('Whiskey Sour', 47); R('Spritz', 129);
  for (const [n, q] of [['Lager 0.33 l', 210], ['Pale ale 0.33 l', 96], ['Wheat beer 0.5 l', 38], ['Alcohol-free lager 0.33 l', 27], ['Cider 0.33 l', 22],
    ['Tonic water', 54], ['Soda water', 31], ['Ginger beer', 40], ['Cola', 63], ['Ginger ale', 18]]) exact.push({ name: n, qty: q, use: [unitsOf(n, 1)] });
  for (const [n, q] of [['London dry gin', 58], ['Blanco tequila', 44], ['Aged rum', 37], ['White rum', 21], ['Bourbon whiskey', 52], ['Vodka', 49], ['Mezcal', 33], ['Blended Scotch whisky', 28]])
    exact.push({ name: `${n} 4 cl`, qty: q, use: [shot(n, 4)] });
  for (const [n, q] of [['London dry gin', 24], ['Vodka', 19], ['Bourbon whiskey', 15], ['Aged rum', 12], ['Blanco tequila', 16], ['Mezcal', 9], ['Blended Scotch whisky', 11]]) exact.push({ name: `${n} 8 cl`, qty: q, use: [shot(n, 8)] });
  for (const [n, cl, q] of [['Dry vermouth', 6, 12], ['Sweet vermouth', 6, 9], ['Orange liqueur', 4, 11], ['Aperitif bitter', 4, 26], ['Coffee liqueur', 4, 17], ['Elderflower liqueur', 4, 21]])
    exact.push({ name: `${n} ${cl} cl`, qty: q, use: [shot(n, cl)] });
  for (const [n, cl, q] of [['House red wine', 15, 88], ['House white wine', 15, 102], ['Prosecco', 12, 74], ['Rosé wine', 15, 33]])
    exact.push({ name: `${n} ${cl} cl`, qty: q, use: [shot(n, cl)] });
  for (const [n, cl, q] of [['Orange juice', 20, 29], ['Pineapple juice', 20, 16], ['Cranberry juice', 20, 12], ['House red wine', 75, 6], ['Prosecco', 75, 9]])
    exact.push({ name: `${n} ${cl} cl`, qty: q, use: [shot(n, cl)] });
  const near = period === 'main' ? [
    // [pos name, qty, expected suggestion target, kind, consumption]
    ['Old Fashioned Bourbon', 31, 'Old Fashioned', 'recipe'], ['Negroni Classic', 18, 'Negroni', 'recipe'], ['Whiskey Sour Large', 22, 'Whiskey Sour', 'recipe'],
    ['Mojito Pitcher', 9, 'Mojito', 'recipe'], ['Spritz 12 cl', 27, 'Spritz', 'recipe'], ['Spicy Margarita', 19, 'Spicy Pineapple Margarita', 'recipe'],
    ['Dry gin tonic', 35, 'Gin and Tonic', 'recipe'], ['Pale ale bottle 33 cl', 14, 'Pale ale 0.33 l', 'item', 33],
    ['House red wine glass 15 cl', 23, 'House red wine', 'item', 15], ['Prosecco glass 12 cl', 17, 'Prosecco', 'item', 12]
  ] : [
    ['Margarita Large', 12, 'Margarita', 'recipe'], ['Old Fashioned Smoked', 9, 'Old Fashioned', 'recipe'], ['Mojito Strawberry', 14, 'Mojito', 'recipe'],
    ['Negroni Bitter', 11, 'Negroni', 'recipe'], ['Whiskey Sour Dry', 13, 'Whiskey Sour', 'recipe'], ['Gin Tonic Premium', 20, 'Gin and Tonic', 'recipe'],
    ['Spritz Garden', 16, 'Spritz', 'recipe'], ['Lager bottle 33 cl', 30, 'Lager 0.33 l', 'item', 33],
    ['House white wine glass 15 cl', 18, 'House white wine', 'item', 15], ['Rosé wine glass 15 cl', 8, 'Rosé wine', 'item', 15]
  ];
  const unmatched = period === 'main' ? [['Peanuts bowl', 14], ['Gift voucher', 3]] : [['Snack plate', 10], ['Table deposit', 2]];
  return { exact, near, unmatched };
}

// Consumption in the item's counted unit for the plan (exact + confirmed near names; unmatched lines use no stock).
function estimateUse(plan) {
  const use = {};
  const add = (item, units) => { use[item] = (use[item] || 0) + units; };
  const eat = (lineQty, spec) => {
    for (const s of spec) {
      if (s.cl !== undefined) add(s.item, lineQty * s.cl / volOf(s.item));
      else add(s.item, lineQty * s.units);
    }
  };
  for (const l of plan.exact) eat(l.qty, l.use);
  for (const [, qty, target, kind, cl] of plan.near) {
    if (kind === 'recipe') eat(qty, recipeUse(target)); else add(target, qty * cl / volOf(target));
  }
  // The two house syrups are made from their own batches: 1 batch = 1 l.
  return use;
}

// ---------------------------------------------------------------------------------------------------------------------
// 4. CSV files (Flatpay-style: "Product Name,Sale" plus period metadata lines)
// ---------------------------------------------------------------------------------------------------------------------
function csvFor(period) {
  const plan = salesPlan(period);
  const to = period === 'main' ? 1 : 31, from = period === 'main' ? 30 : 60;
  const rows = [['Product Name', 'Sale'], ['Period:', `${ymd(daysAgo(from))} - ${ymd(daysAgo(to))}`], ['Generated', ymd(daysAgo(0))]];
  const lines = [...plan.exact.map(l => [l.name, l.qty]), ...plan.near.map(n => [n[0], n[1]]), ...plan.unmatched];
  // deterministic shuffle so the report does not look grouped
  const exactLines = plan.exact.map(l => [l.name, l.qty]);
  const head = period === 'next' ? [...plan.near.map(n => [n[0], n[1]]), ...plan.unmatched] : [];
  const order = (period === 'next' ? exactLines : lines).map((l, i) => [rnd(), l]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
  const esc = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const body = [...rows.slice(0, 1), ...rows.slice(1), ...head, ...order].map(r => r.map(esc).join(',')).join('\n') + '\n';
  return { body, lines: lines.length, plan };
}

// ---------------------------------------------------------------------------------------------------------------------
// 5. Reset
// ---------------------------------------------------------------------------------------------------------------------
async function findDemo() {
  const r = await db.query(`SELECT u.restaurant_id AS id, r.name FROM users u JOIN restaurants r ON r.id = u.restaurant_id WHERE lower(u.username) = $1`, [OWNER_USERNAME]);
  const row = r.rows[0];
  return row && row.name === 'Demo Bar' ? row.id : null;
}

async function resetDemo(rid) {
  // Delete every row that belongs to the restaurant. Child rows without a restaurant_id are removed by their cascades;
  // tables are retried until foreign keys allow the delete (savepoints keep the transaction usable).
  const cols = await db.query(`SELECT table_name FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'restaurant_id' AND table_name <> 'restaurants'`);
  const tables = cols.rows.map(r => r.table_name);
  const names = ['inventory_adjustment_items', 'sales_import_effects', 'sales_import_items', 'stock_intake_items', 'recipe_ingredients', 'pending_allocation_details'];
  await db.transaction(async (tx) => {
    // children that reference parents through other keys
    const del = async (sql) => { try { await tx('SAVEPOINT s'); await tx(sql, [rid]); await tx('RELEASE SAVEPOINT s'); return true; } catch (e) { await tx('ROLLBACK TO SAVEPOINT s'); return false; } };
    for (let pass = 0; pass < 12; pass++) {
      let left = 0;
      for (const t of [...names.filter(n => !tables.includes(n)).map(n => ({ n, special: true })), ...tables.map(n => ({ n }))]) {
        // special child tables are handled through their parents' cascades; skip
        if (t.special) continue;
        const ok = await del(`DELETE FROM "${t.n}" WHERE restaurant_id = $1`);
        if (!ok) left++;
      }
      if (!left) break;
    }
    await tx(`UPDATE users SET role_id = NULL WHERE restaurant_id = $1`, [rid]).catch(() => {});
    await tx(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE restaurant_id = $1)`, [rid]).catch(() => {});
    await tx(`DELETE FROM users WHERE restaurant_id = $1`, [rid]);
    await tx(`DELETE FROM restaurants WHERE id = $1`, [rid]);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// 6. Main
// ---------------------------------------------------------------------------------------------------------------------
async function backdate(rid, mark, when) {
  // The app stamps NOW(); the demo history is moved back in time so the weeks look lived-in.
  await db.query(`UPDATE inventory_adjustments SET created_at = $3 WHERE restaurant_id = $1 AND created_at >= $2`, [rid, mark, when]);
  await db.query(`UPDATE logs SET "timestamp" = $3 WHERE restaurant_id = $1 AND "timestamp" >= $2`, [rid, mark, when]);
  await db.query(`UPDATE stock_intakes SET created_at = $3 WHERE restaurant_id = $1 AND created_at >= $2`, [rid, mark, when]);
  await db.query(`UPDATE prep_batches SET created_at = $3 WHERE restaurant_id = $1 AND created_at >= $2`, [rid, mark, when]).catch(() => {});
}
async function dbNow() { return (await db.query(`SELECT clock_timestamp() AS n`)).rows[0].n; }

async function main() {
  await runMigrations();
  const existing = await findDemo();
  if (RESET) {
    if (!existing) { console.log('No demo restaurant found - nothing to remove.'); return; }
    await resetDemo(existing);
    console.log('Demo restaurant removed (only "Demo Bar" / alex@demobar was touched).');
    return;
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const main = csvFor('main'), next = csvFor('next');
  fs.writeFileSync(path.join(DATA_DIR, 'demo-sales.csv'), main.body);
  fs.writeFileSync(path.join(DATA_DIR, 'demo-sales-next.csv'), next.body);
  if (existing) {
    console.log('Demo restaurant already exists (login alex@demobar) - nothing duplicated. CSV files refreshed in tools/landing-screenshots/data/. Use --reset first for a clean rebuild.');
    return;
  }

  const crypto2 = require('crypto');
  const auth = require('../auth');
  const restaurantsService = require('../src/platform/restaurants.service');
  const rolesService = require('../src/roles/roles.service');
  const { app } = require('../server');
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  BASE = `http://127.0.0.1:${server.address().port}`;
  await db.query(`UPDATE settings SET value = 'true' WHERE key = 'requireAuth'`);
  auth.clearAllAuthCaches();

  // --- Restaurant + owner (through the platform service, exactly like the admin console does) ---
  const created = await restaurantsService.create({ name: 'Demo Bar', ownerName: 'Alex', ownerUsername: OWNER_USERNAME, country: 'FI', status: 'active', currency: 'EUR', timezone: 'Europe/Helsinki' });
  const rid = created.id;
  const hash = auth.hashPin(DEMO_PIN);
  await db.query(`UPDATE users SET password_hash = $1, must_change_pin = FALSE WHERE restaurant_id = $2`, [hash, rid]);
  const owner = (await db.query(`SELECT id, role_id FROM users WHERE restaurant_id = $1`, [rid])).rows[0];
  const staffRole = (await db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND name = 'Staff'`, [rid])).rows[0].id;
  const tok = async (uid) => auth.createSession(uid, rid);
  let T = await tok(owner.id);

  // --- Roles + staff ---
  const bartender = await rolesService.createRole(rid, 'Bartender', staffRole);
  const barback = await rolesService.createRole(rid, 'Bar back', staffRole);
  // Bartender: the standard counting rights copied from Staff (nothing extra). Bar back: the same, copied as-is.
  const mk = async (name, roleId) => must(await call(T, 'POST', '/api/staff', { name, pin: DEMO_PIN, roleId }), 'create staff ' + name).user;
  const sam = await mk('Sam', owner.role_id), maya = await mk('Maya', bartender.id), jon = await mk('Jon', barback.id);
  const TS = { alex: T, sam: await tok(sam.id), maya: await tok(maya.id), jon: await tok(jon.id) };

  // --- Categories, items ---
  const cat = {};
  for (const c of CATEGORIES) {
    const r = must(await act(T, 'addCategory', { name: c }), 'addCategory ' + c);
    cat[c] = r.category ? r.category.id : r.id;
  }
  const itemId = {};
  for (const it of ITEMS) {
    const body = { categoryId: cat[it.cat], name: it.name, unit: it.unit, quantity: 0 };
    if (it.vol) { body.volume = it.vol; body.volumeUnit = 'cl'; }
    if (it.serv) { body.salesVolume = it.serv[0]; body.salesVolumeUnit = 'cl'; body.servingName = it.serv[1]; }
    const r = must(await act(T, 'addCustomItem', body), 'addCustomItem ' + it.name);
    itemId[it.name] = r.item.id;
  }

  // --- Recipe categories, preps, recipes ---
  const rcat = {};
  for (const c of RECIPE_CATEGORIES) {
    const r = must(await act(T, 'createRecipeCategory', { name: c }), 'createRecipeCategory ' + c);
    rcat[c] = (r.category && r.category.id) || r.id;
  }
  const recipeId = {};
  for (const p of PREPS) {
    const r = must(await act(T, 'createRecipe', {
      name: p.name, kind: 'prep', yieldAmount: p.yield[0], yieldUnit: p.yield[1], categoryId: null,
      ingredients: p.ingredients.map(i => i.item ? { inventoryItemId: itemId[i.item], amount: i.amount, unit: i.unit } : { customName: i.customName, amount: i.amount, unit: i.unit })
    }), 'create prep ' + p.name);
    recipeId[p.name] = r.recipe.id;
    const prepItem = await db.query(`SELECT id FROM items WHERE prep_recipe_id = $1`, [r.recipe.id]);
    itemId[p.name] = prepItem.rows[0].id;
  }
  for (const r of RECIPES) {
    const res = must(await act(T, 'createRecipe', {
      name: r.name, glass: r.glass, garnish: r.garnish, method: r.method, categoryId: rcat[r.cat],
      description: '', ingredients: r.ing.map(([item, amount, unit]) => ({ inventoryItemId: itemId[item], amount, unit }))
    }), 'createRecipe ' + r.name);
    recipeId[r.name] = res.recipe.id;
  }

  // --- Stock history ---
  const plan = main.plan;
  const use = estimateUse(plan);
  // prep items used by recipes are consumed in litres (1 l bottle-equivalent = 100 cl)
  for (const it of ITEMS.concat(PREPS.map(p => ({ name: p.name, vol: 100, end: 2 })))) { if (!itemId[it.name]) continue; }
  const prepEnd = { 'Simple syrup': 2, 'Pineapple syrup': 1 };
  const ALL = ITEMS.map(i => ({ name: i.name, end: i.end })).concat(PREPS.map(p => ({ name: p.name, end: prepEnd[p.name], prep: true })));
  // Prep consumption comes from the recipes' cl amounts against a 100 cl prep bottle.
  for (const [name, qty] of [...plan.exact.map(l => [l.name, l.qty]), ...plan.near.filter(n => n[3] === 'recipe').map(n => [n[2], n[1]])]) {
    const r = recipeOf(name); if (!r) continue;
    for (const [item, amt, u] of r.ing) if (PREPS.find(p => p.name === item) && u === 'cl') use[item] = (use[item] || 0) + qty * amt / 100;
  }
  for (const p of PREPS) for (const i of p.ingredients) if (i.item) use[i.item] = (use[i.item] || 0) + p.batches * i.amount / volOf(i.item);
  // 6a. plan every delivery and count-drift in memory so the totals add up exactly
  const qty = {};            // running expected quantity
  const delivered = {};
  const countDrift = {};
  const weekly = [[34, 33], [27, 26], [20, 19], [13, 12], [6, 5]];      // [delivery day, count day]
  const drifts = [];          // per count: [{name, diff, reason, note}]
  const deliveries = [];      // per delivery: [{name, units}]
  const spendable = ALL.filter(a => !a.prep);
  for (let w = 0; w < weekly.length; w++) {
    const d = [], c = [];
    for (const a of spendable) {
      if (rnd() < 0.28) d.push({ name: a.name, units: Math.max(1, Math.round((use[a.name] || 3) / 4)) });
      if (rnd() < 0.22) {
        const down = rnd() < 0.7;
        const u = (ITEMS.find(i => i.name === a.name).unit);
        const step = ['pcs'].includes(u) ? 2 : (u === 'bottle' && volOf(a.name) < 40 ? 2 : 0.5);
        const diff = (down ? -1 : 1) * step * (rnd() < 0.3 ? 2 : 1);
        c.push({ name: a.name, diff, reason: down ? pick(['spillage', 'broken', 'staff_consumption', 'inventory_count_correction_decrease']) : pick(['found_stock', 'inventory_count_correction_increase']) });
      }
    }
    deliveries.push(d); drifts.push(c);
  }
  for (const d of deliveries) for (const x of d) delivered[x.name] = (delivered[x.name] || 0) + x.units;
  for (const c of drifts) for (const x of c) countDrift[x.name] = (countDrift[x.name] || 0) + x.diff;
  const opening = {};
  for (const a of ALL) {
    const base = (a.end || 0) + (use[a.name] || 0) - (delivered[a.name] || 0) - (countDrift[a.name] || 0);
    opening[a.name] = a.prep ? 0 : Math.max(1, Math.ceil(base * 2) / 2 + 1);
  }
  // 6b. opening count (35 days ago, by Alex)
  let mark = await dbNow();
  must(await act(TS.alex, 'saveStock', { updates: spendable.map(a => ({ itemId: itemId[a.name], quantity: opening[a.name], reason: 'opening_stock' })) }), 'opening count');
  await backdate(rid, mark, daysAgo(35, 9));
  qty._ = 0; for (const a of spendable) qty[a.name] = opening[a.name];
  // 6c. house-syrup batches (keep prep stock realistic)
  for (const p of PREPS) {
    mark = await dbNow();
    must(await call(TS.sam, 'POST', `/api/recipes/${recipeId[p.name]}/batch`, { batches: p.batches }), 'batch ' + p.name).ok;
    await backdate(rid, mark, daysAgo(31, 14));
  }
  // 6d. five weeks of deliveries and counts
  const countBy = ['sam', 'maya', 'jon', 'maya', 'sam'];
  const deliverBy = ['alex', 'sam', 'alex', 'sam', 'alex'];
  for (let w = 0; w < weekly.length; w++) {
    const [dDay, cDay] = weekly[w];
    if (deliveries[w].length) {
      mark = await dbNow();
      must(await call(TS[deliverBy[w]], 'POST', '/api/stock-intake', { items: deliveries[w].map(x => ({ itemId: itemId[x.name], quantityPurchased: x.units })), purchaseDate: ymd(daysAgo(dDay)) }), 'intake ' + w);
      await backdate(rid, mark, daysAgo(dDay, 11, 15));
      for (const x of deliveries[w]) qty[x.name] += x.units;
    }
    if (drifts[w].length) {
      mark = await dbNow();
      const cur = (await db.query(`SELECT item_id, quantity::float AS q FROM stocks WHERE restaurant_id = $1`, [rid])).rows;
      const actual = Object.fromEntries(cur.map(r => [r.item_id, r.q]));
      const updates = [];
      for (const x of drifts[w]) {
        const from = actual[itemId[x.name]] || 0, to = Math.max(0, from + x.diff);
        if (to === from) continue;
        const up = to > from;
        const reason = up ? (x.diff > 0 ? x.reason : 'inventory_count_correction_increase') : (x.diff < 0 ? x.reason : 'inventory_count_correction_decrease');
        updates.push({ itemId: itemId[x.name], quantity: to, reason });
      }
      if (updates.length) must(await act(TS[countBy[w]], 'saveStock', { updates }), 'count ' + w);
      await backdate(rid, mark, daysAgo(cDay, 22, 30));
    }
  }

  // --- Sales import through the app's own routes (preview -> confirm suggested names -> apply) ---
  const headers = {};
  async function preview(csv) {
    const fd = new FormData();
    fd.append('file', new Blob([csv], { type: 'text/csv' }), 'sales-report.csv');
    const res = await fetch(`${BASE}/api/pos/sales/import/preview?token=${encodeURIComponent(T)}`, { method: 'POST', body: fd });
    return must(await res.json(), 'preview');
  }
  let pv = await preview(main.body);
  const wanted = Object.fromEntries(plan.near.map(n => [n[0], n]));
  const confirmations = [];
  for (const it of pv.items) {
    const n = wanted[it.sourceProductName];
    if (!n || !it.suggestions) continue;
    const s = it.suggestions.find(x => x.name === n[2]);
    if (!s) throw new Error(`No suggestion "${n[2]}" for "${it.sourceProductName}" (got ${(it.suggestions || []).map(x => x.name).join(', ') || 'none'})`);
    confirmations.push(s.type === 'recipe' ? { name: it.sourceProductName, recipeId: s.id }
      : { name: it.sourceProductName, itemId: s.id, salesVolume: s.size ? s.size.amount : null, salesVolumeUnit: s.size ? s.size.unit : null });
  }
  if (confirmations.length !== plan.near.length) throw new Error(`Missing: ${plan.near.filter(n => !pv.items.find(i => i.sourceProductName === n[0] && i.suggestions)).map(n => n[0] + ' => ' + JSON.stringify(pv.items.find(i => i.sourceProductName === n[0]))).join('; ')}. Expected ${plan.near.length} suggestions, found ${confirmations.length}`);
  must(await call(T, 'POST', '/api/pos/sales/import/confirm-names', { confirmations }), 'confirm names');
  pv = await preview(main.body);
  const applyItems = pv.items.map(it => ({ itemId: it.itemId || undefined, recipeId: it.recipeId || undefined, sourceProductName: it.sourceProductName, quantitySold: it.quantitySold, unit: it.type === 'inventory' ? (it.unit || null) : null, reportUnit: it.reportUnit || null }));
  const ap = must(await call(T, 'POST', '/api/pos/sales/import/apply', { fileHash: pv.fileHash, periodStart: pv.periodStart, periodEnd: pv.periodEnd, items: applyItems }), 'apply import');
  console.log(`Sales import: ${ap.applied} lines applied, ${ap.waiting} waiting (period ${pv.periodStart} -> ${pv.periodEnd}).`);

  // --- Final count today (Maya): align the shelves with the believable end-of-month picture ---
  const stockNow = await db.query(`SELECT i.name, s.quantity::float AS q, i.id FROM stocks s JOIN items i ON i.id = s.item_id WHERE s.restaurant_id = $1`, [rid]);
  const final = [];
  let maxDiff = 0;
  for (const row of stockNow.rows) {
    const a = ALL.find(x => x.name === row.name); if (!a) continue;
    maxDiff = Math.max(maxDiff, Math.abs(a.end - row.q));
    if (Math.abs(a.end - row.q) >= 0.05) final.push({ itemId: row.id, quantity: a.end, reason: a.end > row.q ? 'inventory_count_correction_increase' : 'inventory_count_correction_decrease' });
  }
  if (final.length) must(await act(TS.maya, 'saveStock', { updates: final }), 'final count');
  console.log(`Final count: ${final.length} items adjusted (largest correction ${r2(maxDiff)}).`);

  // --- A short Team conversation, so the Messages page has something to show (different senders; the owner is Alex) ---
  const chat = [['maya', 'Morning. Delivery came in, I put the lemons and limes in the walk-in.'], ['sam', 'Thanks Maya. Can someone check the tonic count before tonight?'],
    ['jon', 'On it, we are low on the 200 ml bottles.'], [null, 'Good catch. I will add tonic to tomorrow\'s order.']];
  for (const [who, text] of chat) must(await call(who ? TS[who] : T, 'POST', '/api/team/messages', { body: text }), 'team message');
  console.log('Team chat: ' + chat.length + ' messages.');

  console.log('\nDemo restaurant ready.');
  console.log('  Login:    ' + OWNER_USERNAME + '  (staff: sam@demobar, maya@demobar, jon@demobar - see the README for the throwaway PIN)');
  console.log('  Restaurant id: ' + rid);
  server.close();
}

main().then(() => process.exit(0)).catch((e) => { console.error('Seed failed:', e && e.stack || e); process.exit(1); });
