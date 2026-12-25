#!/usr/bin/env node
'use strict';
/**
 * Platform finance demo seed - DEV TOOLING ONLY, for local screenshots of Finance > Overview and the Home "Business" panel.
 *
 *   DATABASE_URL=postgresql://user:pw@localhost:5432/demobar node backend/scripts/seed-demo-finance.js
 *   DATABASE_URL=... node backend/scripts/seed-demo-finance.js --reset      # removes ONLY what this script created
 *
 * SAFETY: refuses to run unless DATABASE_URL points at localhost / 127.0.0.1 / ::1 AND NODE_ENV is not production.
 * It never reads backend/.env. All names and amounts are synthetic. Idempotent (marker: invoice numbers "DEMOFIN-...",
 * expense descriptions "[demo] ...", restaurant codes "demofin-...").
 */
function refuse(msg) { console.error('\nSEED REFUSED: ' + msg + '\nThis script only runs against a throwaway LOCAL Postgres and never with NODE_ENV=production.\n'); process.exit(1); }
function guard() {
  const raw = process.env.DATABASE_URL;
  if (!raw) refuse('DATABASE_URL is not set (set it explicitly to your local throwaway database).');
  if ((process.env.NODE_ENV || '').toLowerCase() === 'production') refuse('NODE_ENV is "production".');
  let host; try { host = new URL(raw).hostname.toLowerCase(); } catch (e) { refuse('DATABASE_URL is not a valid URL.'); }
  host = host.replace(/^\[|\]$/g, '');
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) refuse(`DATABASE_URL host "${host}" is not local.`);
}
guard();
const { v4: uuid } = require('uuid');
const db = require('../database');
const { runMigrations } = require('../migration');
guard();

const RESET = process.argv.includes('--reset');
const ym = (d) => d.toISOString().slice(0, 7);
const iso = (d) => d.toISOString().slice(0, 10);
const addM = (d, n) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
const day = (d, n) => new Date(d.getTime() + n * 86400000);

// name, monthly fee in cents, first month index (months ago), behaviour of the latest invoice
const SHOP = [
  ['Harbour Grill', 12900, 11, 'paid'], ['Olive Table', 7900, 10, 'paid'], ['Corner Cafe', 4900, 9, 'overdue'],
  ['Night Owl Bar', 5900, 8, 'paid'], ['Sunrise Bakery', 3900, 6, 'overdue'], ['Pier 9', 8900, 5, 'paid'],
  ['Green Fork', 2900, 3, 'issued'], ['Stone Oven', 6900, 2, 'paid']
];

(async () => {
  await runMigrations();
  const q = (sql, p) => db.query(sql, p);
  await q(`DELETE FROM platform_invoices WHERE invoice_no LIKE 'DEMOFIN-%'`);
  await q(`DELETE FROM platform_expenses WHERE description LIKE '[demo] %'`);
  await q(`UPDATE restaurants SET monthly_fee_cents = NULL, billing_start_date = NULL WHERE restaurant_code LIKE 'demofin-%'`);
  if (RESET) {
    await q(`DELETE FROM restaurants WHERE restaurant_code LIKE 'demofin-%' AND NOT EXISTS (SELECT 1 FROM users u WHERE u.restaurant_id = restaurants.id)`);
    console.log('Demo finance data removed.'); await db.pool.end(); return;
  }
  const now = new Date(); const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let seq = 0, invCount = 0;
  for (const [name, fee, since, last] of SHOP) {
    const code = 'demofin-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    let r = (await q(`SELECT id FROM restaurants WHERE restaurant_code = $1`, [code])).rows[0];
    if (!r) { r = { id: uuid() }; await q(`INSERT INTO restaurants (id, name, restaurant_code, status) VALUES ($1,$2,$3,'active')`, [r.id, name, code]); }
    await q(`UPDATE restaurants SET monthly_fee_cents = $2, billing_start_date = $3, status = 'active' WHERE id = $1`, [r.id, fee, iso(addM(thisMonth, -since))]);
    for (let k = since; k >= 0; k--) {
      const m = addM(thisMonth, -k), issued = m, due = day(m, 14), isLast = k === 0, prevMonth = k === 1;
      let status = 'paid', paid = day(m, 5 + ((seq * 3) % 12));
      if (isLast && last === 'issued') { status = 'issued'; paid = null; }
      if ((isLast || prevMonth) && last === 'overdue' && (isLast || since % 2 === 0)) { status = 'issued'; paid = null; }
      if (status === 'paid' && paid > now) { status = 'issued'; paid = null; }
      seq++; invCount++;
      await q(`INSERT INTO platform_invoices (restaurant_id, period, invoice_no, amount_cents, status, issued_on, due_on, paid_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [r.id, ym(m), 'DEMOFIN-' + String(invCount).padStart(4, '0'), fee, status, iso(issued), iso(due), paid ? iso(paid) : null]);
    }
  }
  const start = (k, d = 3) => iso(day(addM(thisMonth, -k), d - 1));
  const E = [
    [start(11), 'hosting', '[demo] Hosting plan', 4900, 'monthly'], [start(11, 10), 'database', '[demo] Managed database', 2500, 'monthly'],
    [start(8, 15), 'domain', '[demo] Domain renewal', 1800, 'yearly'], [start(10, 20), 'tools', '[demo] Email and monitoring', 2700, 'quarterly'],
    [start(3, 12), 'other', '[demo] Accountant (one-off)', 12000, 'none'], [start(1, 8), 'tools', '[demo] Design licence (one-off)', 4500, 'none']
  ];
  // one yearly charge falling inside the next 30 days so "Upcoming expenses" has a row
  const soon = day(now, 9); soon.setUTCFullYear(soon.getUTCFullYear() - 1);
  E.push([iso(soon), 'domain', '[demo] Second domain renewal', 2400, 'yearly']);
  for (const [spent, cat, desc, cents, rec] of E) await q(`INSERT INTO platform_expenses (spent_on, category, description, amount_cents, recurring) VALUES ($1,$2,$3,$4,$5)`, [spent, cat, desc, cents, rec]);
  console.log(`Demo finance data created: ${SHOP.length} restaurants with fees, ${invCount} invoices, ${E.length} expenses.`);
  await db.pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
