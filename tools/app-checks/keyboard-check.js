'use strict';
/**
 * On-screen keyboard (js/keyboard.js) on a 390px touch phone profile, BOTH browser behaviours:
 *   layout  - the whole layout viewport shrinks by 330px (WebView, Home Screen app, Android Chrome): page.setViewportSize
 *   visual  - only the visual viewport shrinks, innerHeight stays (iOS Safari): window.visualViewport is mocked and 'resize' fired
 * For each screen it checks: bottom nav / FABs / dirty bar are display:none, the focused field is inside the visible height, the
 * composer / Save buttons are above the simulated keyboard, and after blur everything comes back (nav visible, no gap, no leftover
 * inline styles). LOCAL THROWAWAY DATABASE ONLY (demo restaurant, synthetic users). Needs API :3900, static frontend :5500.
 *   NODE_PATH=tools/landing-screenshots/node_modules node tools/app-checks/keyboard-check.js [webkit]
 * Every wait prints what it was waiting for; each scenario has a hard 90 s limit.
 */
const { open, done } = require('./lib');
const pw = require('playwright');
const ENGINE = process.argv[2] === 'webkit' ? pw.webkit : pw.chromium;
const KB = 330, W = 390, H = 800;
let fails = 0, total = 0, step = '';
const ok = (n, c, x) => { total++; if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const withLimit = (name, fn) => Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error(`TIMEOUT (90 s) in "${name}", last step: ${step}`)), 90000))]);
const S = (s) => { step = s; };

async function setKeyboard(p, mode, on) {
  if (mode === 'layout') await p.setViewportSize({ width: W, height: on ? H - KB : H });
  else await p.evaluate((px) => window.__setKb(px), on ? KB : 0);
  await p.waitForTimeout(250);
}
const visibleH = (p) => p.evaluate(() => (window.visualViewport ? window.visualViewport.height : window.innerHeight));
const box = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { t: r.top, b: r.bottom, l: r.left, r: r.right, h: r.height }; }, sel);
const disp = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return e ? getComputedStyle(e).display : 'absent'; }, sel);

async function scenario(label, mode, setup) {
  const T = `${label} / ${mode}`;
  await withLimit(T, async () => {
    S('open ' + T);
    const s = await setup.open(mode);
    const p = s.p;
    try {
      S('settle ' + T); await setup.ready(s);
      S(`focus ${setup.field} (${T})`); await p.focus(setup.field);
      await p.waitForTimeout(120);
      S('keyboard on ' + T); await setKeyboard(p, mode, true);
      await p.waitForTimeout(950);   // 250 ms scroll delay + smooth scroll
      const vh = await visibleH(p);
      const open = await p.evaluate(() => document.documentElement.classList.contains('kbd-open') && (!document.getElementById('app') || document.getElementById('app').classList.contains('kbd-open')));
      ok(`${T}: kbd-open set on <html> and #app`, open);
      const vars = await p.evaluate(() => { const c = getComputedStyle(document.documentElement); return { vvh: parseFloat(c.getPropertyValue('--vvh')), inset: parseFloat(c.getPropertyValue('--kb-inset')) }; });
      ok(`${T}: --vvh matches the visible height, --kb-inset about ${KB}`, Math.abs(vars.vvh - vh) <= 1 && Math.abs(vars.inset - KB) <= 3, JSON.stringify(vars) + ' vh=' + vh);
      for (const sel of ['.bottom-nav', '.fab', '.dirty-bar']) {
        const d = await disp(p, sel); ok(`${T}: ${sel} is display:none`, d === 'none' || d === 'absent', d);
      }
      const f = await box(p, setup.field);
      ok(`${T}: the focused field is inside the visible height`, f && f.t >= -1 && f.b <= vh + 1, JSON.stringify(f) + ' vh=' + vh);
      for (const sel of setup.above || []) {
        const b = await box(p, sel); ok(`${T}: ${sel} is above the keyboard`, b && b.b <= vh + 1 && b.t >= -1, JSON.stringify(b) + ' vh=' + vh);
      }
      for (const sel of setup.reachable || []) {
        const b = await p.evaluate(({ q, h }) => { const e = document.querySelector(q); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { t: r.top, b: r.bottom, h }; }, { q: sel, h: vh });
        ok(`${T}: ${sel} can be scrolled above the keyboard`, b.b <= vh + 1 && b.t >= -1, JSON.stringify(b));
      }
      const noHScroll = await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1); ok(`${T}: no horizontal scroll`, noHScroll);
      await s.shot(`keyboard-${label.replace(/\W+/g, '-').toLowerCase()}-${mode}${ENGINE === pw.webkit ? '-webkit' : ''}`);
      S('blur ' + T); await p.evaluate(() => document.activeElement && document.activeElement.blur());
      await setKeyboard(p, mode, false);
      await p.waitForTimeout(700);
      const after = await p.evaluate((q) => {
        const nav = document.querySelector('.bottom-nav'); const pm = document.querySelector('#pageMessages');
        const inl = ['#app', 'body', '#pageMessages', '#pageInventory', '.bottom-nav'].map((x) => { const e = document.querySelector(x); return e && e.getAttribute('style') ? x + ':' + e.getAttribute('style') : null; }).filter(Boolean);
        return { cls: document.documentElement.classList.contains('kbd-open') || (document.getElementById('app') || document.body).classList.contains('kbd-open'),
          nav: nav ? getComputedStyle(nav).display : 'absent', navTop: nav ? Math.round(nav.getBoundingClientRect().bottom) : null, ih: innerHeight,
          pmBottom: pm && pm.offsetParent ? Math.round(pm.getBoundingClientRect().bottom) : null, navH: nav ? Math.round(nav.getBoundingClientRect().height) : 0,
          scrollY: Math.round(window.scrollY), vvTop: window.visualViewport ? Math.round(window.visualViewport.offsetTop) : 0, inl };
      });
      ok(`${T}: after blur the class is gone`, !after.cls);
      if (setup.hasNav) ok(`${T}: after blur the bottom nav is back, at the bottom edge`, after.nav !== 'none' && Math.abs(after.navTop - after.ih) <= 1, JSON.stringify({ nav: after.nav, navTop: after.navTop, ih: after.ih }));
      if (setup.fillsPage && after.pmBottom !== null) ok(`${T}: after blur no gap between the page and the nav`, Math.abs(after.pmBottom - (after.ih - after.navH)) <= 2, JSON.stringify({ pmBottom: after.pmBottom, expect: after.ih - after.navH }));
      ok(`${T}: after blur no page offset left (scrollY 0 / visual offset 0)`, after.vvTop === 0 && (setup.allowScroll || after.scrollY === 0), JSON.stringify({ scrollY: after.scrollY, vvTop: after.vvTop }));
      ok(`${T}: after blur no leftover inline styles on the page containers`, after.inl.length === 0, after.inl.join(' | '));
      ok(`${T}: no console errors`, s.errs.length === 0, s.errs.join('|').slice(0, 160));
    } finally { await s.close(); }
  });
}

const mk = (opts) => (mode) => open({ W, H, touch: true, vvMock: mode === 'visual', engine: ENGINE, ...opts });
const SCREENS = [
  { label: 'messages team', open: mk({}), hasNav: true, fillsPage: true, field: '.th-input', above: ['.th-composer'],
    ready: async (s) => { await s.go('messages'); await s.p.waitForSelector('#msgItems .msg-item', { timeout: 8000 }); await s.p.click('#msgItems .msg-item >> nth=0'); await s.p.waitForSelector('.th-input', { state: 'visible', timeout: 8000 }); await s.p.waitForTimeout(500); } },
  { label: 'inventory counts', open: mk({}), hasNav: true, allowScroll: true, field: '.qty-value.qty-input', above: [],
    ready: async (s) => { await s.p.waitForSelector('.qty-value.qty-input', { state: 'visible', timeout: 8000 }); } },
  { label: 'login', open: mk({ login: false }), field: '#usernameInput', reachable: ['#loginBtn'],
    ready: async (s) => { await s.p.waitForSelector('#usernameInput', { state: 'visible', timeout: 8000 }); } },
  { label: 'modal with input', open: mk({}), hasNav: true, allowScroll: true, field: '#categoryDialogName', above: ['#categoryDialogConfirm', '#categoryDialogCancel'],
    ready: async (s) => { await s.p.waitForSelector('#pageInventory', { timeout: 8000 }); await s.p.evaluate(() => openModal(document.getElementById('categoryDialogOverlay'))); await s.p.waitForTimeout(500); } },
  { label: 'registration step 1', open: async (mode) => { const s = await open({ W, H, touch: true, vvMock: mode === 'visual', engine: ENGINE, login: false }); return s; }, field: '#obName', reachable: ['.ob-actions .btn-gold'],
    ready: async (s) => { await s.p.goto('http://localhost:5500/app.html?signup=1'); await s.p.waitForSelector('#onboardingScreen:not(.hidden) .ob-form', { timeout: 10000 }); } }
];

(async () => {
  try {
    for (const mode of ['layout', 'visual']) for (const sc of SCREENS) {
      try { await scenario(sc.label, mode, sc); } catch (e) { ok(`${sc.label} / ${mode}: scenario completed`, false, e.message.split('\n')[0]); }
    }
    // moving between two fields keeps the state (no flicker): login username -> PIN
    await withLimit('field to field', async () => {
      S('open field-to-field'); const s = await open({ W, H, touch: true, login: false, engine: ENGINE }); const p = s.p;
      try {
        await p.waitForSelector('#usernameInput', { state: 'visible' });
        await p.evaluate(() => { window.__ev = []; window.addEventListener('keyboardchange', (e) => window.__ev.push(e.detail.open)); });
        await p.focus('#usernameInput'); await p.setViewportSize({ width: W, height: H - KB }); await p.waitForTimeout(300);
        await p.focus('#pinInput'); await p.waitForTimeout(400);
        const st = await p.evaluate(() => ({ open: document.documentElement.classList.contains('kbd-open'), ev: window.__ev }));
        ok('login: moving from username to PIN keeps the keyboard state open without a close event', st.open && !st.ev.includes(false), JSON.stringify(st));
      } finally { await s.close(); }
    });
    // desktop: nothing changes
    await withLimit('desktop', async () => {
      S('open desktop'); const s = await open({ W: 1440, H: 900, engine: ENGINE }); const p = s.p;
      try {
        await p.focus('.qty-value.qty-input'); await p.setViewportSize({ width: 1440, height: 560 }); await p.waitForTimeout(500);
        ok('desktop 1440: kbd-open is never set and the nav stays', await p.evaluate(() => !document.documentElement.classList.contains('kbd-open') && getComputedStyle(document.querySelector('.bottom-nav') || document.body).display !== 'none'));
      } finally { await s.close(); }
    });
  } catch (e) { ok('check ran to the end', false, e.message); }
  await done();
  console.log(`\n${total - fails}/${total} checks passed (${ENGINE === pw.webkit ? 'webkit' : 'chromium'})`); process.exit(fails ? 1 : 0);
})();
