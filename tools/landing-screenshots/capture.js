#!/usr/bin/env node
'use strict';
/**
 * Landing-page screenshot capture - DEV TOOLING ONLY.
 *
 * Starts nothing itself: the LOCAL backend (default http://localhost:3000) and a static server for `frontend/`
 * (default http://localhost:5173) must already be running, and the demo restaurant must be seeded
 * (backend/scripts/seed-demo-restaurant.js). It logs in as the demo Owner through the normal login screen.
 *
 *   node capture.js                 # every shot, both themes
 *   ONLY=03,04 THEMES=dark node capture.js
 *   OUT=/some/dir node capture.js   # default: <repo>/docs/landing/screenshots
 *
 * The frontend has the production API URL hard-coded, so the browser rewrites that one script request (Playwright
 * route) to the local backend. The app's files are never modified and production is never contacted: any request
 * that is not to the local frontend/backend is aborted.
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const sharp = require('sharp');

const FRONTEND = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');
const API = (process.env.API_URL || 'http://localhost:3000/api').replace(/\/$/, '');
const USERNAME = process.env.DEMO_USER || 'alex@demobar';
const PIN = process.env.DEMO_PIN || '4821';
const OUT = path.resolve(process.env.OUT || path.join(__dirname, '../../docs/landing/screenshots'));
const DATA = path.join(__dirname, 'data');
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
const THEMES = (process.env.THEMES || 'dark,light').split(',');
const PNG_MODE = process.env.PNG_MODE || 'lossless';   // lossless | palette

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' },
  desktop: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 2 }
};

// Quality gate: nothing from a real venue / brand may ever appear in a screenshot.
const BANNED = ['Klandestina', 'Forno', 'onrender', 'Aperol', 'Campari', 'Absolut', 'Jack Daniel', 'Heineken', 'Corona', 'Hendrick', 'Bacardi', 'Smirnoff', 'Jameson', 'Guinness'];
const ERROR_RE = /(something went wrong|could not (load|save)|failed to|unable to|network error|server error|session expired|undefined|\[object)/i;

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function helsinkiToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// ------------------------------------------------------------------------------------------------------------------
// Browser plumbing
// ------------------------------------------------------------------------------------------------------------------
async function newContext(browser, deviceKey, theme) {
  const d = DEVICES[deviceKey];
  const ctx = await browser.newContext({ ...d, colorScheme: theme, locale: 'en-US', timezoneId: 'Europe/Helsinki', serviceWorkers: 'block' });
  const apiOrigin = new URL(API).origin;
  // Never talk to anything but the local frontend/backend.
  await ctx.route('**/*', async (route) => {
    const u = route.request().url();
    if (u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
    const origin = new URL(u).origin;
    if (origin === FRONTEND || origin === apiOrigin) return route.fallback();
    if (/fonts\.(googleapis|gstatic)\.com$/.test(new URL(u).hostname)) return route.fallback();   // webfonts only
    log('  blocked non-local request:', u.slice(0, 80));
    return route.abort();
  });
  // Point the hard-coded production API URL at the local backend (served file on disk is untouched).
  await ctx.route('**/js/state.js*', async (route) => {
    const r = await route.fetch();
    const body = (await r.text()).replace(/'https:\/\/restaurant-stock-[^']*\/api'/, `'${API}'`);
    if (!body.includes(API)) throw new Error('Could not redirect the API URL in state.js - the app changed?');
    await route.fulfill({ response: r, body });
  });
  return ctx;
}

const HIDE_CSS = `
  .toast-stack, .toast, [role="tooltip"], .tooltip { display: none !important; }
  *, *::before, *::after { caret-color: transparent !important; transition: none !important; animation: none !important; scroll-behavior: auto !important; }
  ::-webkit-scrollbar { display: none !important; } html { scrollbar-width: none !important; }
`;

async function openApp(page, theme) {
  // A fixed clock (Date.now/new Date only; timers keep running): today, 18:30 Helsinki time.
  const iso = `${helsinkiToday()}T18:30:00`;
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Helsinki', timeZoneName: 'shortOffset' }).format(new Date()).match(/GMT([+-]\d+)/);
  const hh = String(Math.abs(parseInt(offset ? offset[1] : '+2', 10))).padStart(2, '0');
  await page.clock.setFixedTime(new Date(`${iso}${offset && parseInt(offset[1], 10) < 0 ? '-' : '+'}${hh}:00`));
  await page.goto(FRONTEND + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.addStyleTag({ content: HIDE_CSS });
  await page.waitForSelector('#usernameInput', { state: 'visible' });
  await page.fill('#usernameInput', USERNAME);
  await page.fill('#pinInput', PIN);
  await page.click('#loginBtn');
  await page.waitForSelector('#navInventory', { state: 'visible', timeout: 20000 });
  await setTheme(page, theme);
  await settle(page);
}

// Set the theme the way a user does: the header toggle button.
async function setTheme(page, theme) {
  const cur = () => page.evaluate(() => document.documentElement.getAttribute('data-theme') || 'dark');
  if ((await cur()) === theme) return;
  const btn = page.locator('#themeToggleBtn');
  if (await btn.isVisible().catch(() => false)) await btn.click();
  else await page.evaluate(() => window.toggleTheme && window.toggleTheme());
  await page.waitForFunction((t) => (document.documentElement.getAttribute('data-theme') || 'dark') === t, theme, { timeout: 5000 });
}

async function settle(page) {
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.spinner, .loading, .skeleton, [aria-busy="true"]') &&
    !/(^|\s)Loading(…|\.\.\.)/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => {});
  await sleep(500);
}

async function goTab(page, id) {
  await page.evaluate((i) => document.getElementById(i).click(), id);
  await settle(page);
}

async function gate(page, label, expect = []) {
  const text = await page.evaluate(() => document.body.innerText);
  for (const w of BANNED) if (text.toLowerCase().includes(w.toLowerCase())) throw new Error(`QUALITY GATE: "${w}" found on screen "${label}"`);
  const bad = text.match(ERROR_RE);
  if (bad) throw new Error(`QUALITY GATE: error-looking text "${bad[0]}" on screen "${label}"`);
  for (const e of expect) if (!text.includes(e)) throw new Error(`QUALITY GATE: expected text "${e}" missing on screen "${label}"`);
}

async function optimise(buf) {
  const img = sharp(buf);
  return PNG_MODE === 'palette'
    ? img.png({ palette: true, quality: 92, effort: 10, colours: 256, dither: 1 }).toBuffer()
    : img.png({ compressionLevel: 9, effort: 10, adaptiveFiltering: true }).toBuffer();
}

// ------------------------------------------------------------------------------------------------------------------
// Shots
// ------------------------------------------------------------------------------------------------------------------
async function scrollTo(page, selectorOrFn, offset = 12) {
  await page.evaluate(({ sel, off }) => {
    const el = typeof sel === 'string' ? document.querySelector(sel) : null;
    const scroller = document.scrollingElement;
    if (el) scroller.scrollTop = el.getBoundingClientRect().top + scroller.scrollTop - off;
  }, { sel: selectorOrFn, off: offset });
  await sleep(250);
}
async function toTop(page) { await page.evaluate(() => { document.scrollingElement.scrollTop = 0; document.querySelectorAll('main, .main, .content').forEach(e => { e.scrollTop = 0; }); }); await sleep(150); }
async function settingsCard(page, title) {
  await goTab(page, 'navSettings');
  await page.locator('.settings-menu-card').filter({ has: page.getByText(title, { exact: true }) }).first().click();
  await settle(page);
}

const SHOTS = [
  { n: '01', keepScroll: true, slug: 'counting-list', device: 'phone', route: 'Inventory > Spirits (counting list)', expect: ['Spirits', 'Mezcal'],
    run: async (page) => {
      await goTab(page, 'navInventory');
      await scrollTo(page, '.cat-card', 69);
    } },
  { n: '02', keepScroll: true, slug: 'counting-entry', device: 'phone', route: 'Inventory > Spirits (quantity entry, unsaved)', expect: ['Spirits'],
    run: async (page) => {
      await goTab(page, 'navInventory');
      const row = (name) => page.locator('.item-row', { hasText: name }).first();
      await row('Mezcal').locator('.qty-btn.plus').click();
      await row('Mezcal').locator('.qty-btn.plus').click();
      await row('Blanco tequila').locator('.qty-btn.plus').click();
      await scrollTo(page, '.cat-card', 69);
    } },
  { n: '03', keepScroll: true, slug: 'sales-import-matching', device: 'desktop', route: 'Sales > upload report (first-import name matching)', expect: ['Confirm'], height: 1100,
    run: async (page) => {
      await goTab(page, 'navSales');
      await page.setInputFiles('#salesCsvFile', path.join(DATA, 'demo-sales-next.csv'));
      await page.waitForSelector('.sales-confirm-btn', { timeout: 20000 });
      await settle(page);
      for (let i = 0; i < 4; i++) { await page.locator('.sales-confirm-btn').first().click(); await sleep(500); }   // some confirmed, the rest pending
      await scrollTo(page, '#salesConfirmAll', 80);
    } },
  { n: '04', keepScroll: true, slug: 'sales-overview', device: 'desktop', route: 'Sales > Sales Overview', expect: ['Products sold'], height: 1000,
    run: async (page) => {
      await goTab(page, 'navSales');
      await page.getByRole('button', { name: /this year/i }).first().click();
      await settle(page);
      await scrollTo(page, '#salesOverviewPeriod', 140);
    } },
  { n: '05', slug: 'recipe-detail', device: 'desktop', route: 'Recipes > Spicy Pineapple Margarita', expect: ['Spicy Pineapple Margarita', 'cl'], height: 1000,
    run: async (page) => {
      await goTab(page, 'navRecipes');
      await page.locator('input[placeholder*="Search recipes"]').fill('Spicy');
      await sleep(400);
      await page.getByText('Spicy Pineapple Margarita', { exact: true }).first().click();
      await settle(page);
    } },
  { n: '06', slug: 'recipes-list', device: 'desktop', route: 'Recipes (all)', expect: ['Gin and Tonic', 'Spritz'], height: 1250,
    run: async (page) => { await goTab(page, 'navRecipes'); } },
  { n: '07', slug: 'inventory-overview', device: 'desktop', route: 'Inventory overview (low and out highlighted)', expect: ['IN STOCK'], height: 1250,
    run: async (page) => { await goTab(page, 'navInventory'); } },
  { n: '08', slug: 'reports', device: 'desktop', route: 'Settings > Reports', expect: ['Reports'],
    run: async (page) => { await settingsCard(page, 'Reports'); } },
  { n: '09', slug: 'staff-roles', device: 'desktop', route: 'Settings > Staff Management', expect: ['Maya'],
    run: async (page) => { await settingsCard(page, 'Staff Management'); } },
  { n: '10', slug: 'activity-log', device: 'desktop', route: 'Settings > Activity Log (stock counts)', expect: ['Maya'],
    run: async (page) => {
      await settingsCard(page, 'Activity Log');
      // Show the staff-made stock counts (sign-ins from the capture run itself are not content).
      const sel = page.locator('select').filter({ has: page.locator('option', { hasText: 'All actions' }) }).first();
      const vals = await sel.locator('option').evaluateAll(o => o.map(x => ({ v: x.value, t: x.textContent })));
      const want = vals.find(o => /BATCH_SAVE/.test(o.v)) || vals.find(o => /stock|count|adjust/i.test(o.t));
      if (!want) throw new Error('Activity log: no stock action filter found: ' + JSON.stringify(vals.slice(0, 12)));
      await sel.selectOption(want.v);
      await settle(page);
    } }
];

// ------------------------------------------------------------------------------------------------------------------
async function main() {
  const shots = SHOTS.filter(s => !ONLY.length || ONLY.includes(s.n));
  fs.mkdirSync(path.join(OUT, 'web'), { recursive: true });
  const browser = await chromium.launch();
  const index = [];
  try {
    for (const theme of THEMES) {
      for (const deviceKey of Object.keys(DEVICES)) {
        const list = shots.filter(s => s.device === deviceKey);
        if (!list.length) continue;
        log(`\n== ${deviceKey} / ${theme} ==`);
        for (const s of list) {            // a fresh context per shot keeps every shot independent (no leftover UI state)
          const ctx = await newContext(browser, deviceKey, theme);
          await ctx.route(/\/pos\/sales\/import\/confirm-names/, async (route) => {      // never persist confirmations during capture
            const body = JSON.parse(route.request().postData() || '{}');
            if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
            await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
              body: JSON.stringify({ ok: true, saved: (body.confirmations || []).length, skipped: 0 }) });
          });
          const page = await ctx.newPage();
          page.on('pageerror', e => log('  page error:', e.message));
          try {
            await openApp(page, theme);
            if (s.height) await page.setViewportSize({ width: DEVICES[deviceKey].viewport.width, height: s.height });
            await s.run(page);
            if (!s.keepScroll) await toTop(page);
            await settle(page);
            await gate(page, `${s.n} ${s.slug}`, s.expect);
            const file = `${s.n}-${s.slug}-${deviceKey}-${theme}.png`;
            const raw = await page.screenshot({ type: 'png' });
            const png = await optimise(raw);
            fs.writeFileSync(path.join(OUT, file), png);
            const meta = await sharp(png).metadata();
            const w = Math.min(1600, meta.width);
            await sharp(png).resize({ width: w }).webp({ quality: 88, effort: 6 }).toFile(path.join(OUT, 'web', file.replace('.png', '.webp')));
            index.push({ file, route: s.route, viewport: `${DEVICES[deviceKey].viewport.width}x${s.height || DEVICES[deviceKey].viewport.height}@2x`, device: deviceKey, theme });
            log(`  ok  ${file}  ${(png.length / 1024) | 0} KB`);
          } catch (e) {
            log(`  FAIL ${s.n} ${s.slug} ${deviceKey}/${theme}: ${e.message.split('\n')[0]}`);
            await page.screenshot({ path: path.join(OUT, `_failed-${s.n}-${deviceKey}-${theme}.png`) }).catch(() => {});
            if (/QUALITY GATE/.test(e.message) && /found on screen/.test(e.message)) { await browser.close(); process.exit(2); }   // real names: abort everything
            index.push({ file: null, failed: `${s.n}-${s.slug}`, error: e.message.split('\n')[0], device: deviceKey, theme });
          }
          await ctx.close();
        }
      }
    }
  } finally { await browser.close(); }

  // index.json + overview contact sheet (dark images only)
  const prev = fs.existsSync(path.join(OUT, 'index.json')) && ONLY.length ? JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8')).filter(x => x.file && !index.some(n => n.file === x.file)) : [];
  const all = [...prev, ...index.filter(x => x.file)].sort((a, b) => a.file.localeCompare(b.file));
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(all, null, 2) + '\n');
  const dark = all.filter(x => x.theme === 'dark');
  if (dark.length) {
    const CELL_W = 460, CELL_H = 340, COLS = 4, PAD = 16;
    const rows = Math.ceil(dark.length / COLS);
    const cells = await Promise.all(dark.map(async (x, i) => ({
      input: await sharp(path.join(OUT, x.file)).resize({ width: CELL_W, height: CELL_H, fit: 'contain', background: '#101010' }).png().toBuffer(),
      left: PAD + (i % COLS) * (CELL_W + PAD), top: PAD + Math.floor(i / COLS) * (CELL_H + PAD)
    })));
    await sharp({ create: { width: PAD + COLS * (CELL_W + PAD), height: PAD + rows * (CELL_H + PAD), channels: 3, background: '#000' } })
      .composite(cells).png({ compressionLevel: 9 }).toFile(path.join(OUT, 'overview.png'));
  }
  const failed = index.filter(x => !x.file);
  log(`\nDone: ${index.length - failed.length} images, ${failed.length} failed.`);
  failed.forEach(f => log(`  FAILED ${f.failed} ${f.device}/${f.theme}: ${f.error}`));
  process.exit(failed.length ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
