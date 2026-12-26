'use strict';
/**
 * Platform admin "Onboarding" section in a real browser. LOCAL THROWAWAY DATABASE ONLY; synthetic applicants and synthetic admins with
 * random passwords created here (never printed) and removed at the end.
 *   NODE_PATH=<playwright> DATABASE_URL=<local db> node tools/app-checks/onboarding-admin-check.js      (API :3900 with PLATFORM_ADMIN_ENABLED=true, static :5500)
 */
const { chromium } = require('playwright');
const crypto = require('crypto');
const { Client } = require('../../backend/node_modules/pg');
const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) { console.error('Set DATABASE_URL to the local throwaway database.'); process.exit(1); }
let fails = 0;
const ok = (n, c, x) => { LAST = n; if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const RUN = Date.now().toString(36), PASS = crypto.randomBytes(9).toString('base64').replace(/[^a-z0-9]/gi, 'x') + ' Zq7!';
const HOSTILE = 'Hostile <img src=x onerror=window.__pwn=1> Bar';

async function register(i, over) {
  const r = await fetch('http://localhost:3900/api/onboarding/register', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.77.${i}.${RUN.length}${i}` },
    body: JSON.stringify({ fullName: 'Applicant ' + i, email: `adm${RUN}${i}@example.test`, venueName: 'Venue ' + RUN + i, country: 'FI', city: 'Oulu', posSystem: 'Square', venueType: 'bar', username: `a${i}@adm${RUN}${i}`, password: PASS, acceptTerms: true, note: 'Hi ' + i, ...(over || {}) }) });
  const j = await r.json(); if (!j.ok) throw new Error('register failed: ' + j.error); return j;
}
let LAST = 'start';
setTimeout(() => { console.log('WATCHDOG 90s: last finished step = ' + LAST); process.exit(2); }, 90000).unref();
async function ctxFor(browser, W, scheme) {
  const ctx = await browser.newContext({ viewport: { width: W, height: W < 768 ? 800 : 900 }, colorScheme: scheme, hasTouch: W < 768 });
  await ctx.route('**/js/state.js*', async (route) => { const r = await route.fetch(); route.fulfill({ response: r, body: (await r.text()).replace(/https:\/\/restaurant-stock[^'"]*\/api/, 'http://localhost:3900/api') }); });
  ctx.setDefaultTimeout(10000);
  return ctx;
}
async function loginAdmin(p, user) {
  await p.goto('http://localhost:5500/app.html'); await p.waitForSelector('#usernameInput', { state: 'visible' });
  await p.fill('#usernameInput', user); await p.fill('#pinInput', PASS); await p.click('#loginBtn');
  await p.waitForSelector('#platformRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(900);
}
const goTo = (p, page) => p.evaluate((x) => window.PlatformAdmin.go(x), page);

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const { hashPassword } = require('../../backend/src/platform/passwords'); const ph = await hashPassword(PASS);
  await db.query(`DELETE FROM platform_admins WHERE username IN ('ob-boss','ob-helper')`);
  await db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('ob-boss', $1, 'super_admin'), ('ob-helper', $1, 'support')`, [ph]);
  const browser = await chromium.launch();
  try {
    await register(1, { venueName: HOSTILE }); await register(2); await register(3); await register(4); await register(5);
    const ids = {}; for (const r of (await db.query(`SELECT id, email, restaurant_id FROM onboarding_requests WHERE email LIKE 'adm${RUN}%'`)).rows) ids[r.email.replace(/@.*/, '').slice(-1)] = r;
    for (const [W, scheme] of [[1440, 'dark'], [390, 'dark'], [390, 'light']]) {
      const T = `${W} ${scheme}`; const ctx = await ctxFor(browser, W, scheme); const p = await ctx.newPage(); const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await loginAdmin(p, 'ob-boss');
      if (W < 768) { const more = p.locator('#pfMore'); if (await more.count()) { /* Onboarding may live in More on phones */ } }
      const navBtn = await p.evaluate(() => { const b = document.querySelector('#platformRoot [data-p="onboarding"]'); return !!b; });
      ok(`${T}: sidebar/bar has an Onboarding item`, navBtn);
      const badge = await p.evaluate(() => { const b = document.querySelector('#platformRoot [data-p="onboarding"] .pf-badge'); return b ? Number(b.textContent) : 0; });
      ok(`${T}: count badge shows requests needing action`, badge >= (W === 1440 && scheme === 'dark' ? 3 : 1), String(badge));
      await goTo(p, 'dashboard'); await p.waitForSelector('#pfAttn, .pf-allclear', { timeout: 8000 }); if (await p.locator('#pfAttnAll').count()) await p.click('#pfAttnAll');
      ok(`${T}: Home "Needs attention" has the registrations line`, /registrations? (is|are) waiting for review/.test(await p.textContent('#platformRoot')));
      await goTo(p, 'onboarding'); await p.waitForSelector(W < 768 ? '.pf-list.pf-only-phone .pf-row' : '.pf-table tbody tr', { timeout: 8000 }); await p.waitForTimeout(400);
      const rowSel = W < 768 ? '.pf-list .pf-row' : '.pf-table tbody tr';
      ok(`${T}: list shows the applicants, newest first`, (await p.locator(rowSel).count()) >= 3 && (await p.locator(rowSel).first().textContent()).includes('Venue ' + RUN + '5'));
      ok(`${T}: hostile venue name is shown as text, not run`, (await p.evaluate(() => !window.__pwn)) && (await p.textContent('#pfMain')).includes('<img src=x'));
      const hs = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); ok(`${T}: no horizontal scroll`, !hs);
      ok(`${T}: ONE three-dot menu per row`, (await p.locator(rowSel + ' .pf-kebab').count()) === (await p.locator(rowSel).count()));
      // search + chips
      await p.fill('#pfSearch', 'Venue ' + RUN + '3'); await p.waitForTimeout(900); ok(`${T}: search narrows the list`, (await p.locator(rowSel).count()) === 1);
      await p.fill('#pfSearch', ''); await p.waitForTimeout(900);
      await p.click('[data-st="new"]'); await p.waitForTimeout(500); ok(`${T}: status filter`, (await p.locator(rowSel).count()) >= 1);
      await p.click('[data-st=""]'); await p.waitForTimeout(400);
      // menu content for a new request
      const row5 = p.locator(rowSel, { hasText: 'Venue ' + RUN + '5' }).first();
      await row5.locator('.pf-kebab').click(); await p.waitForTimeout(250);
      const items = await p.evaluate(() => [...document.querySelectorAll('button[role=menuitem]')].filter((b) => b.offsetParent !== null).map((b) => b.textContent.trim()));
      ok(`${T}: menu has View details, Ask, Approve, Decline, Add note (no Delete for a waiting request)`, ['View details', 'Ask for more information', 'Approve', 'Decline', 'Add note'].every((x) => items.includes(x)) && !items.includes('Delete'), items.join('|'));
      await p.keyboard.press('Escape');
      // details overlay
      await row5.click(); await p.waitForSelector('.pf-modal .pf-ob-h'); const dt = await p.textContent('.pf-modal');
      ok(`${T}: details overlay shows answers, history, never a password`, dt.includes('Applicant 5') && dt.includes('Request submitted') && dt.includes('never visible') && !dt.includes(PASS));
      ok(`${T}: details overlay has no horizontal scroll`, await p.evaluate(() => { const c = document.querySelector('.pf-modal'); return c.scrollWidth <= c.clientWidth + 1; }));
      if (scheme === 'dark') await p.screenshot({ path: __dirname + `/shots/ob-admin-detail-${W}.png` });
      await p.click('#dtC'); await p.waitForTimeout(300);
      if (W === 1440 && scheme === 'dark') {
        // ask for information
        await p.locator(rowSel, { hasText: 'Venue ' + RUN + '4' }).first().locator('.pf-kebab').click(); await p.locator('button[role=menuitem]:visible', { hasText: 'Ask for more information' }).first().click();
        await p.waitForSelector('#obT'); await p.click('#obOk'); ok('ask: empty question refused', /Write something/.test(await p.textContent('#pfErr')));
        await p.fill('#obT', 'How many venues do you run?'); await p.click('#obOk'); await p.waitForTimeout(1200);
        ok('ask: status becomes Info requested', (await db.query(`SELECT status FROM onboarding_requests WHERE id = $1`, [ids['4'].id])).rows[0].status === 'info_requested');
        // approve
        await p.locator(rowSel, { hasText: 'Venue ' + RUN + '3' }).first().locator('.pf-kebab').click(); await p.locator('button[role=menuitem]:visible', { hasText: 'Approve' }).first().click();
        await p.waitForSelector('#apName'); const bt = await p.textContent('.pf-modal');
        ok('approve dialog: currency field present with a 3-letter default and the help text', /^[A-Z]{3}$/.test(await p.inputValue('#apCur')) && /Three-letter code/.test(bt));
        await p.selectOption('#apCountry', 'US'); ok('approve dialog: choosing the US country fills USD', (await p.inputValue('#apCur')) === 'USD');
        await p.selectOption('#apCountry', 'FI'); ok('approve dialog: back to Finland fills EUR', (await p.inputValue('#apCur')) === 'EUR');
        ok('approve dialog shows name, country, timezone, status trial and says no credentials are created', /trial/.test(bt) && (await p.inputValue('#apName')).includes('Venue') && /no credentials/.test(bt));
        await p.fill('#apName', 'Approved Venue ' + RUN); await p.selectOption('#apCountry', 'FI'); await p.click('#apOk'); await p.waitForSelector('#cdOpen', { timeout: 10000 });
        const ap = (await db.query(`SELECT r.status, r.name FROM restaurants r WHERE r.id = $1`, [ids['3'].restaurant_id])).rows[0];
        ok('approve: confirmation shown, restaurant is now trial with the edited name', ap.status === 'trial' && ap.name === 'Approved Venue ' + RUN && /trial restaurant/.test(await p.textContent('.pf-modal')));
        await p.screenshot({ path: __dirname + '/shots/ob-admin-approved-1440.png' });
        await p.click('#cdClose'); await p.waitForTimeout(600);
        // decline
        await p.locator(rowSel, { hasText: 'Venue ' + RUN + '2' }).first().locator('.pf-kebab').click(); await p.locator('button[role=menuitem]:visible', { hasText: 'Decline' }).first().click();
        await p.waitForSelector('#dcR'); await p.click('#dcOk'); ok('decline: internal reason required', /internal reason/i.test(await p.textContent('#pfErr')));
        await p.fill('#dcR', 'Not a venue'); await p.fill('#dcM', 'Sorry, not for us.'); await p.click('#dcOk'); await p.waitForTimeout(1200);
        const dq = (await db.query(`SELECT status, delete_after > NOW() + interval '89 days' AS far FROM onboarding_requests WHERE id = $1`, [ids['2'].id])).rows[0];
        ok('decline: declined, deletes in 90 days', dq.status === 'declined' && dq.far);
        // delete (declined only)
        await p.locator(rowSel, { hasText: 'Venue ' + RUN + '2' }).first().locator('.pf-kebab').click();
        ok('Delete appears for the declined request', (await p.locator('button[role=menuitem]:visible', { hasText: 'Delete' }).count()) >= 1);
        await p.locator('button[role=menuitem]:visible', { hasText: 'Delete' }).first().click(); await p.waitForSelector('#confirmOk', { state: 'visible' }); await p.click('#confirmOk'); await p.waitForTimeout(1200);
        ok('delete: record and restaurant are gone', (await db.query(`SELECT COUNT(*)::int n FROM restaurants WHERE id = $1`, [ids['2'].restaurant_id])).rows[0].n === 0);
        ok('badge went down after the actions', await p.evaluate(() => { const b = document.querySelector('#platformRoot [data-p="onboarding"] .pf-badge'); return !b || Number(b.textContent) < 5; }));
      }
      ok(`${T}: no page errors`, !errs.length, errs.join('|'));
      await ctx.close();
    }
    // support role: read only
    const ctx = await ctxFor(browser, 1440, 'dark'); const p = await ctx.newPage(); await loginAdmin(p, 'ob-helper'); await goTo(p, 'onboarding'); await p.waitForSelector('.pf-table tbody tr', { timeout: 8000 });
    await p.locator('.pf-table tbody tr').first().locator('.pf-kebab').click(); await p.waitForTimeout(250);
    const it = await p.evaluate(() => [...document.querySelectorAll('button[role=menuitem]')].filter((b) => b.offsetParent !== null).map((b) => b.textContent.trim()));
    ok('support admin sees only View details in the menu', it.length === 1 && it[0] === 'View details', it.join('|'));
    ok('support admin has no "Delete expired now"', (await p.locator('#pfObClean').count()) === 0);
    await ctx.close();
  } finally {
    await db.query(`DELETE FROM platform_admins WHERE username IN ('ob-boss','ob-helper')`);
    const { transaction } = require('../../backend/database'); const { purge } = require('../../backend/src/platform/restaurantPurge');
    for (const r of (await db.query(`SELECT restaurant_id FROM onboarding_requests WHERE email LIKE 'adm${RUN}%'`)).rows) await transaction((tx) => purge(tx, r.restaurant_id));
    const ap = await db.query(`SELECT id FROM restaurants WHERE name = $1`, ['Approved Venue ' + RUN]); for (const r of ap.rows) await transaction((tx) => purge(tx, r.id));
    await db.end(); await browser.close();
  }
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
