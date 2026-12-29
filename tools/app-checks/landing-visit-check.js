'use strict';
/**
 * "What is Stock Counter?" button on the app login screen + the landing page's visit flag (lp_visit).
 * Serves frontend/ with Vercel-style clean URLs (/ = index.html, /app = app.html) on :5500 (the API allows that origin), so the redirects can be followed.
 * LOCAL ONLY: synthetic data, the local demo API on :3900 for the logged-in part. Each wait prints what it waited for; hard 120 s per profile.
 *   NODE_PATH=tools/landing-screenshots/node_modules node tools/app-checks/landing-visit-check.js
 */
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..', '..', 'frontend'), PORT = 5500, BASE = 'http://localhost:' + PORT;
const SHOTS = path.join(__dirname, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const CLEAN = { '/': 'index.html', '/app': 'app.html', '/privacy': 'privacy.html', '/terms': 'terms.html' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, BASE); let f = CLEAN[u.pathname] || u.pathname.slice(1);
  const full = path.join(ROOT, f);
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream' }); fs.createReadStream(full).pipe(res);
});
let fails = 0, total = 0, step = '';
const ok = (n, c, x) => { total++; if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const S = (s) => { step = s; };
const path_ = (p) => { const u = new URL(p.url()); return u.pathname + u.search + u.hash; };

async function ctxFor(browser, W, scheme, extra = {}) {
  const ctx = await browser.newContext({ viewport: { width: W, height: W < 768 ? 844 : 900 }, colorScheme: scheme, hasTouch: W < 768, isMobile: W < 768 });
  await ctx.route('**/js/state.js*', async (route) => { const r = await route.fetch(); route.fulfill({ response: r, body: (await r.text()).replace(/https:\/\/restaurant-stock[^'"]*\/api/, 'http://localhost:3900/api') }); });
  if (extra.leftover) await ctx.addInitScript(() => { try { localStorage.setItem('sc_theme', 'dark'); } catch (e) { } });   // what a logged-out returning user still has
  if (extra.standalone) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => (/display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  if (extra.flag) await ctx.addInitScript(() => { try { sessionStorage.setItem('lp_visit', '1'); } catch (e) { } });
  if (extra.killSwitch) await ctx.route('**/lp/config.js*', async (route) => { const r = await route.fetch(); route.fulfill({ response: r, body: (await r.text()).replace(/LANDING_ENABLED:\s*true/, 'LANDING_ENABLED: false') }); });
  return ctx;
}
const settle = async (p) => { await p.waitForLoadState('domcontentloaded'); await p.waitForTimeout(700); };
const flag = (p) => p.evaluate(() => { try { return sessionStorage.getItem('lp_visit'); } catch (e) { return 'ERR'; } });
const loginReady = (p) => p.waitForSelector('#usernameInput', { state: 'visible', timeout: 10000 });
const landingLogin = (p, W) => p.locator(W < 768 ? '.lp-hero-actions [data-lp-signin]' : '.lp-signin').first();

async function profile(browser, W, scheme) {
  const T = `${W} ${scheme}`;
  // (a) returning user with leftover keys: / -> /app
  S('a ' + T); let ctx = await ctxFor(browser, W, scheme, { leftover: true }); let p = await ctx.newPage();
  await p.goto(BASE + '/'); await settle(p); ok(`${T} (a): a returning user (saved keys) visiting / is redirected to /app`, new URL(p.url()).pathname === '/app', p.url());
  // (b) the button on the login screen opens the landing page and it stays there
  S('b ' + T); await loginReady(p);
  const b = await p.locator('#aboutBtn').boundingBox(), txt = await p.textContent('#aboutBtn');
  ok(`${T} (b): the button reads "What is Stock Counter?", is a real <button>, 44 px high, not wider than its text block`, txt.trim() === 'What is Stock Counter?' && (await p.locator('button#aboutBtn').count()) === 1 && b.height >= 44 && b.width < 300, JSON.stringify(b));
  ok(`${T} (b): no horizontal scroll on the login screen`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const styles = await p.evaluate(() => { const e = document.getElementById('aboutBtn'), c = getComputedStyle(e); return { bg: c.backgroundColor, border: c.borderTopWidth, fs: parseFloat(c.fontSize) }; });
  ok(`${T} (b): quiet text button (no fill, no border)`, /rgba\(0, 0, 0, 0\)|transparent/.test(styles.bg) && styles.border === '0px', JSON.stringify(styles));
  await p.evaluate(() => document.activeElement && document.activeElement.blur()); await p.waitForTimeout(500);   // the login screen focuses the username; show it at rest
  await p.screenshot({ path: path.join(SHOTS, `login-about-${W}-${scheme}.png`) });
  await p.focus('#aboutBtn'); await p.waitForTimeout(150);
  ok(`${T} (b): visible focus ring`, await p.evaluate(() => { const c = getComputedStyle(document.getElementById('aboutBtn')); return c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0; }));
  await p.click('#aboutBtn'); await p.waitForURL((u) => u.pathname === '/', { timeout: 8000 }); await settle(p);
  await p.waitForTimeout(800);
  ok(`${T} (b): clicking it opens / and the landing page stays (no bounce back)`, new URL(p.url()).pathname === '/' && (await p.locator('h1').first().isVisible()) && (await flag(p)) === '1', p.url());
  ok(`${T} (b): the landing page has the same Log in and Start free trial links`, (await p.locator('[data-lp-signin]').count()) >= 3 && (await p.locator('[data-lp-trial]').count()) >= 2);
  // (c) Log in on the landing page returns to /app and clears the flag; a later visit redirects again
  S('c ' + T); await landingLogin(p, W).click(); await p.waitForURL((u) => u.pathname === '/app', { timeout: 8000 }); await settle(p);
  ok(`${T} (c): Log in on the landing page returns to /app and removes lp_visit`, new URL(p.url()).pathname === '/app' && (await flag(p)) === null, 'flag=' + (await flag(p)));
  await p.goto(BASE + '/'); await settle(p); ok(`${T} (c): a later visit to / redirects again`, new URL(p.url()).pathname === '/app', p.url());
  // Start free trial also clears the flag
  await loginReady(p); await p.click('#aboutBtn'); await p.waitForURL((u) => u.pathname === '/'); await settle(p);
  await p.locator('.lp-hero-actions [data-lp-trial]').first().click(); await p.waitForURL((u) => u.pathname === '/app', { timeout: 8000 }); await settle(p);
  ok(`${T} (c): Start free trial clears the flag too (goes to /app?signup=1)`, /signup=1/.test(p.url()) && (await flag(p)) === null, p.url() + ' flag=' + (await flag(p)));
  // (d) no URL can bypass the redirect
  S('d ' + T);
  for (const u of ['/?lp_visit=1', '/#visit', '/?lp_visit=1#visit']) {
    await p.goto(BASE + '/'); await p.evaluate(() => sessionStorage.removeItem('lp_visit')); await p.goto(BASE + u); await settle(p);
    ok(`${T} (d): ${u} does NOT bypass the redirect`, new URL(p.url()).pathname === '/app', p.url());
  }
  await ctx.close();
  // (e) standalone (Home Screen): the button works once, then the default returns
  S('e ' + T); ctx = await ctxFor(browser, W, scheme, { standalone: true }); p = await ctx.newPage();
  await p.goto(BASE + '/'); await settle(p); ok(`${T} (e): standalone visiting / is redirected to /app`, new URL(p.url()).pathname === '/app', p.url());
  await loginReady(p); await p.click('#aboutBtn'); await p.waitForURL((u) => u.pathname === '/'); await settle(p); await p.waitForTimeout(600);
  ok(`${T} (e): in standalone the button still opens the landing page and it stays`, new URL(p.url()).pathname === '/' && (await p.locator('h1').first().isVisible()), p.url());
  await landingLogin(p, W).click(); await p.waitForURL((u) => u.pathname === '/app'); await settle(p);
  await p.goto(BASE + '/'); await settle(p); ok(`${T} (e): after Log in the standalone default returns (redirect again)`, new URL(p.url()).pathname === '/app', p.url());
  await ctx.close();
  // (f) the kill switch and the invite/reset/verify/signup links still redirect with the flag set
  S('f ' + T); ctx = await ctxFor(browser, W, scheme, { flag: true, killSwitch: true }); p = await ctx.newPage();
  await p.goto(BASE + '/'); await settle(p); ok(`${T} (f): kill switch (LANDING_ENABLED false) redirects even with lp_visit set`, new URL(p.url()).pathname === '/app', p.url());
  await ctx.close();
  ctx = await ctxFor(browser, W, scheme, { flag: true }); p = await ctx.newPage();
  await p.goto(BASE + '/'); await settle(p); ok(`${T} (f): control: flag set, no saved keys, no kill switch -> the landing page shows`, new URL(p.url()).pathname === '/', p.url());
  for (const q of ['?invite=abc', '?reset=abc', '?verify=abc', '?signup=1']) {
    await p.goto(BASE + '/' + q); await settle(p); ok(`${T} (f): /${q} redirects to /app even with lp_visit set`, new URL(p.url()).pathname === '/app', p.url());
    await p.evaluate(() => sessionStorage.setItem('lp_visit', '1'));
  }
  await ctx.close();
  // (g) the button exists nowhere after login, nor in the wizard
  S('g ' + T); ctx = await ctxFor(browser, W, scheme); p = await ctx.newPage();
  await p.goto(BASE + '/app'); await loginReady(p);
  await p.fill('#usernameInput', 'alex@demobar'); await p.fill('#pinInput', '4821'); await p.click('#loginBtn'); await p.waitForSelector('#app:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  const gone = async (label) => ok(`${T} (g): no visible "What is Stock Counter?" button on ${label}`, await p.evaluate(() => { const hits = [...document.querySelectorAll('button,a')].filter((e) => /What is Stock Counter/i.test(e.textContent) && e.offsetParent !== null); return hits.length === 0; }));
  await gone('the home/count screen');
  for (const pg of ['recipes', 'messages', 'settings']) { await p.evaluate((x) => switchPage(x), pg); await p.waitForTimeout(500); await gone(pg); }
  ok(`${T} (g): the login screen (and the button in it) is hidden while logged in`, await p.evaluate(() => document.getElementById('authScreen').classList.contains('hidden')));
  await ctx.close();
  ctx = await ctxFor(browser, W, scheme, { leftover: true }); p = await ctx.newPage();   // signed out, so the wizard can open
  await p.goto(BASE + '/app?signup=1'); await p.waitForSelector('#onboardingScreen:not(.hidden) .ob-form', { timeout: 10000 }); await gone('the registration wizard');
  await ctx.close();
}

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch();
  try {
    for (const [W, scheme] of [[390, 'dark'], [390, 'light'], [1440, 'dark'], [1440, 'light']]) {
      try { await Promise.race([profile(browser, W, scheme), new Promise((_, j) => setTimeout(() => j(new Error('TIMEOUT 120 s, last step: ' + step)), 120000))]); }
      catch (e) { ok(`${W} ${scheme}: profile completed`, false, e.message.split('\n')[0]); }
    }
  } finally { await browser.close(); server.close(); }
  console.log(`\n${total - fails}/${total} checks passed`); process.exit(fails ? 1 : 0);
})();
