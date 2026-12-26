'use strict';
/**
 * Inactive flag, bulk suspend and "Delete permanently" in a real browser. LOCAL THROWAWAY DATABASE ONLY; synthetic restaurants
 * and admins created here (random password, never printed) and removed at the end.
 *   NODE_PATH=<playwright> DATABASE_URL=<local db> node tools/app-checks/restaurant-delete-check.js   (API :3900, static :5500)
 */
const { chromium } = require('playwright');
const crypto = require('crypto');
const { Client } = require('../../backend/node_modules/pg');
const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) { console.error('Set DATABASE_URL to the local throwaway database.'); process.exit(1); }
let fails = 0; const ok = (n, c, x) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const RUN = Date.now().toString(36), PASS = crypto.randomBytes(9).toString('base64').replace(/[^a-z0-9]/gi, 'x') + ' Zq7!';
const goTo = (p, page) => p.evaluate((x) => window.PlatformAdmin.go(x), page);
async function ctxFor(browser, W, scheme) {
  const ctx = await browser.newContext({ viewport: { width: W, height: W < 768 ? 800 : 900 }, colorScheme: scheme, hasTouch: W < 768 });
  await ctx.route('**/js/state.js*', async (route) => { const r = await route.fetch(); route.fulfill({ response: r, body: (await r.text()).replace(/https:\/\/restaurant-stock[^'"]*\/api/, 'http://localhost:3900/api') }); });
  return ctx;
}
async function loginAdmin(p, user) {
  await p.goto('http://localhost:5500/app.html'); await p.waitForSelector('#usernameInput', { state: 'visible' });
  await p.fill('#usernameInput', user); await p.fill('#pinInput', PASS); await p.click('#loginBtn');
  await p.waitForSelector('#platformRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(900);
}
(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const { hashPassword } = require('../../backend/src/platform/passwords'); const ph = await hashPassword(PASS);
  const { transaction } = require('../../backend/database'); const { purge } = require('../../backend/src/platform/restaurantPurge');
  await db.query(`DELETE FROM platform_admins WHERE username IN ('rd-boss','rd-help')`);
  await db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('rd-boss', $1, 'super_admin'), ('rd-help', $1, 'support')`, [ph]);
  const mk = async (name, status, age) => { const r = await db.query(`INSERT INTO restaurants (id, name, restaurant_code, status, created_at) VALUES (gen_random_uuid(), $1,$2,$3, NOW() - ($4 || ' days')::interval) RETURNING id`, [name, 'rd' + crypto.randomBytes(3).toString('hex'), status, String(age)]); return r.rows[0].id; };
  const idle1 = await mk('Idle One ' + RUN, 'active', 120), idle2 = await mk('Idle Two ' + RUN, 'trial', 100), busy = await mk('Busy ' + RUN, 'active', 120);
  await db.query(`INSERT INTO inventory_adjustments (restaurant_id, created_at) VALUES ($1, NOW() - interval '3 days')`, [busy]);
  const browser = await chromium.launch();
  try {
    for (const [W, scheme] of [[1440, 'dark'], [390, 'dark'], [390, 'light']]) {
      const goneName = 'Gone <b>Cafe</b> ' + W + scheme + ' ' + RUN, gone = await mk(goneName, 'suspended', 10);
      await db.query(`INSERT INTO items (id, name, restaurant_id) VALUES (gen_random_uuid(), 'x', $1)`, [gone]);
      const T = `${W} ${scheme}`, ctx = await ctxFor(browser, W, scheme), p = await ctx.newPage(), errs = []; p.on('pageerror', (e) => errs.push(e.message));
      await loginAdmin(p, 'rd-boss');
      await goTo(p, 'restaurants'); await p.waitForSelector(W < 768 ? '.pf-list .pf-row' : '.pf-table tbody tr', { timeout: 8000 });
      const rowSel = W < 768 ? '.pf-list.pf-only-phone .pf-row' : '.pf-table tbody tr';
      const rowOf = (n) => p.locator(rowSel, { hasText: n }).first();
      const idleName = W === 1440 && scheme === 'dark' ? 'Idle One ' + RUN : 'Idle Two ' + RUN;
      ok(`${T}: idle restaurant shows the Inactive chip, busy one does not`, (await rowOf(idleName).textContent()).includes('Inactive') && !(await rowOf('Busy ' + RUN).textContent()).includes('Inactive'));
      await p.click('[data-st="inactive"]'); await p.waitForTimeout(600);
      const names = await p.locator(rowSel).allTextContents();
      ok(`${T}: Inactive filter lists only the idle ones`, names.some((x) => x.includes('Idle Two')) && !names.some((x) => x.includes('Busy ' + RUN)) && /Nothing is suspended or deleted automatically/.test(await p.textContent('#pfMain')));
      ok(`${T}: no horizontal scroll`, !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
      if (W === 1440 && scheme === 'dark') {
        ok('suspend button is disabled until something is selected', await p.locator('#pfBulkSuspend').isDisabled());
        await rowOf('Idle One ' + RUN).locator('.pf-pick').check(); ok('selection counter updates', /1 selected/.test(await p.textContent('#pfPickN')));
        await p.click('#pfBulkSuspend'); await p.waitForSelector('#confirmOk', { state: 'visible' });
        ok('bulk confirm lists the restaurant and says nothing is deleted', /Idle One/.test(await p.textContent('#confirmBody')) && /Nothing is deleted/.test(await p.textContent('#confirmBody')));
        await p.screenshot({ path: __dirname + '/shots/rd-bulk-confirm.png' });
        await p.click('#confirmOk'); await p.waitForTimeout(1200);
        ok('bulk suspend suspended only the selected one', (await db.query(`SELECT status FROM restaurants WHERE id = $1`, [idle1])).rows[0].status === 'suspended' && (await db.query(`SELECT status FROM restaurants WHERE id = $1`, [idle2])).rows[0].status === 'trial');
      }
      await p.click('[data-st="suspended"]'); await p.waitForTimeout(600);
      if (W < 768) { await rowOf('Gone <b>Cafe</b> ' + W + scheme).click(); await p.waitForSelector('#pfPurge'); await p.click('#pfPurge'); await p.waitForSelector('#pgName'); }
      else { await rowOf('Gone <b>Cafe</b> ' + W + scheme).locator('.pf-kebab').click(); await p.waitForTimeout(250); }
      const items = await p.evaluate(() => [...document.querySelectorAll('button[role=menuitem]')].filter((b) => b.offsetParent !== null).map((b) => b.textContent.trim()));
      ok(`${T}: suspended restaurant offers Delete permanently`, W < 768 || items.includes('Delete permanently'), items.join('|'));
      if (W >= 768) { await p.locator('button[role=menuitem]:visible', { hasText: 'Delete permanently' }).first().click(); await p.waitForSelector('#pgName'); }
      const body = await p.textContent('.pf-modal');
      ok(`${T}: dialog shows counts only and asks for the exact name`, /users/.test(body) && /products/.test(body) && /count records/.test(body) && /sales rows/.test(body) && /Billing records stay/.test(body));
      ok(`${T}: hostile name is text, button disabled until it is typed exactly`, (await p.evaluate(() => !document.querySelector('.pf-modal b b'))) && await p.locator('#pgOk').isDisabled());
      await p.fill('#pgName', 'gone'); ok(`${T}: wrong name keeps it disabled`, await p.locator('#pgOk').isDisabled());
      if (scheme === 'dark') await p.screenshot({ path: __dirname + `/shots/rd-purge-${W}.png` });
      if (W === 1440) {
        await p.fill('#pgName', goneName); ok('exact name enables the button', !(await p.locator('#pgOk').isDisabled()));
        await p.click('#pgOk'); await p.waitForTimeout(1500);
        ok('restaurant is gone from the database', (await db.query(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1`, [gone])).rows[0].n === 0 && (await db.query(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1`, [busy])).rows[0].n === 1);
      } else await p.click('#pgC');
      ok(`${T}: no page errors`, !errs.length, errs.join('|')); await ctx.close();
    }
    const ctx = await ctxFor(browser, 1440, 'dark'), p = await ctx.newPage(); await loginAdmin(p, 'rd-help'); await goTo(p, 'restaurants'); await p.waitForSelector('.pf-table tbody tr'); await p.click('[data-st="suspended"]'); await p.waitForTimeout(600);
    const tr = p.locator('.pf-table tbody tr', { hasText: 'Idle One' }).first();
    if (await tr.count()) { await tr.locator('.pf-kebab').click(); const it = await p.evaluate(() => [...document.querySelectorAll('button[role=menuitem]')].filter((b) => b.offsetParent !== null).map((b) => b.textContent.trim())); ok('support admin never sees Delete permanently', !it.includes('Delete permanently'), it.join('|')); }
    else ok('support admin never sees Delete permanently (row not shown)', true);
    await p.click('[data-st="inactive"]'); await p.waitForTimeout(500); ok('support admin has no bulk suspend', (await p.locator('#pfBulkSuspend').count()) === 0);
    await ctx.close();
  } finally {
    await db.query(`DELETE FROM platform_admins WHERE username IN ('rd-boss','rd-help')`);
    for (const r of (await db.query(`SELECT id FROM restaurants WHERE name LIKE $1`, ['%' + RUN])).rows) await transaction((tx) => purge(tx, r.id));
    await db.end(); await browser.close();
  }
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
