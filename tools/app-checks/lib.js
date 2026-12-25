const { chromium, devices } = require('playwright');
const API = 'http://localhost:3900/api';
const OUT = (process.env.SHOTS || __dirname + '/shots') + '/'; require('fs').mkdirSync(OUT, { recursive: true });
let browser;
async function open({ W = 1440, H, scheme = 'dark', device, user = 'alex@demobar', pin = '4821', login = true } = {}) {
  browser = browser || await chromium.launch();
  const opt = device ? { ...devices[device], colorScheme: scheme } : { viewport: { width: W, height: H || (W < 768 ? 800 : 900) }, colorScheme: scheme, deviceScaleFactor: 1 };
  const ctx = await browser.newContext(opt);
  await ctx.route('**/js/state.js*', async (route) => { const r = await route.fetch(); route.fulfill({ response: r, body: (await r.text()).replace("'https://restaurant-stock-g97p.onrender.com/api'", `'${API}'`) }); });
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push('PAGEERR ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource.*(404|401)/i.test(m.text())) errs.push('CONSOLE ' + m.text()); });
  await p.goto('http://localhost:5500/app.html');
  if (login) {
    await p.waitForSelector('#usernameInput', { state: 'visible' });
    await p.fill('#usernameInput', user); await p.fill('#pinInput', pin); await p.click('#loginBtn');
    await p.waitForSelector('#app:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(800);
  }
  const shot = async (name) => { await p.waitForTimeout(300); await p.screenshot({ path: OUT + name + '.png' }); };
  const go = (page) => p.evaluate((x) => switchPage(x), page);
  return { p, ctx, errs, shot, go, close: () => ctx.close() };
}
module.exports = { open, OUT, done: async () => browser && browser.close(), API };
