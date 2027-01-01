#!/usr/bin/env node
'use strict';
/**
 * Records every clip of clips.js from the real app, one frame at a time.
 *   node record.js [clip ...]      (default: all; JOBS=4 in parallel)
 * The page clock is stepped 1/30 s per frame (timers, rAF and Date), CSS transitions and animations are paused and moved
 * to the same clock, network answers are awaited between frames. So a slow machine never drops a frame.
 * Output: work/clips/<id>/NNNNN.png (changed frames only) and clip.json (frame map, taps, keys, accents, camera).
 */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const playwright = (() => { try { return require('playwright'); } catch (e) { return require(path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'playwright')); } })();
const stack = require('./stack'), { clips } = require('./clips'), { demoToday } = require('./demo-date'), C = require('./config.json');
const T = require('./work/timeline.json'), OUT = path.join(__dirname, 'work', 'clips'), FPS = C.fps;
const BANNED = ['klandestina', 'forno', 'flatpay', 'onrender', 'angostura', 'aperol', 'campari', 'absolut', 'heineken', 'corona', 'hendrick', 'bacardi', 'smirnoff', 'jameson', 'guinness'];

// In the page: smooth scrolling on the stepped clock, CSS animations on the stepped clock, a "did anything change" flag.
const INIT = () => {
  const ease = (x) => x * x * x * (x * (6 * x - 15) + 10);
  const jobs = new Map();
  const glide = (el, to, ms) => { const from = el.scrollTop, t0 = Date.now(); const id = {}; jobs.set(el, id);
    const step = () => { if (jobs.get(el) !== id) return; const k = Math.min(1, (Date.now() - t0) / ms); el.scrollTop = from + (to - from) * ease(k); if (k < 1) requestAnimationFrame(step); else jobs.delete(el); }; requestAnimationFrame(step); };
  const root = () => document.scrollingElement;
  const st = window.scrollTo.bind(window);
  window.scrollTo = (a, b) => { if (a && typeof a === 'object') { if (a.behavior === 'smooth') glide(root(), Math.max(0, Math.min(a.top || 0, root().scrollHeight - innerHeight)), 520); else st(0, a.top || 0); } else st(a, b); };
  const sv = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (o) { return sv.call(this, o && typeof o === 'object' ? { ...o, behavior: 'auto' } : o); };
  const F = window.__film = { dirty: true, seen: new WeakMap(), glide,
    tick(now) { let busy = jobs.size > 0;
      for (const a of document.getAnimations({ subtree: true })) { let s = F.seen.get(a);
        if (s === undefined) { s = now; F.seen.set(a, s); a.pause(); }
        const end = a.effect ? a.effect.getComputedTiming().endTime : 0, t = now - s;
        if (Number.isFinite(end) && t >= end) a.finish(); else a.currentTime = t; if (Number.isFinite(end) || !a.effect.target.closest('.fade-out, .hidden')) busy = true; }
      const d = F.dirty || busy; F.dirty = false; return d; } };
  new MutationObserver(() => { F.dirty = true; }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  for (const e of ['input', 'change', 'scroll', 'focusin', 'focusout']) document.addEventListener(e, () => { F.dirty = true; }, true);
};
const CSS = `*{caret-color:transparent!important;scroll-behavior:auto!important} ::-webkit-scrollbar{display:none!important} html{scrollbar-width:none!important} #siteNotice{display:none} .modal-overlay:not(.open){backdrop-filter:none!important}`;   // closed dialogs are invisible but still blur the whole page: pixel-identical without, and 4.5 times faster

async function record(browser, front, clip) {
  const scene = T.scenes[clip.scene - 1], cue = (k, x = 0) => { const l = scene.lines[k]; return l.start + (l.end - l.start) * x; };
  cue.end = scene.dur;
  const t0 = clip.from ? clip.from(cue) : 0, t1 = clip.to ? clip.to(cue) : scene.dur, frames = Math.ceil((t1 - t0) * FPS) + 1;
  const dir = path.join(OUT, clip.id); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const be = await stack.backend(clip.id, clip.db || 'film_a', front.origin);
  const d = clip.device, touch = d.kind !== 'laptop';
  const ctx = await browser.newContext({ viewport: { width: d.w, height: d.h }, deviceScaleFactor: d.s, isMobile: touch, hasTouch: touch, colorScheme: 'dark', locale: 'en-GB', timezoneId: 'Europe/Helsinki', serviceWorkers: 'block' });
  ctx.setDefaultTimeout(8000);
  try {
    await ctx.route('**/*', (r) => { const u = new URL(r.request().url()); return ['localhost', '127.0.0.1'].includes(u.hostname) || /^(data|blob):/.test(u.protocol) ? r.fallback() : r.abort(); });
    await ctx.route('**/js/state.js*', async (r) => { const x = await r.fetch(); const body = (await x.text()).replace(/'https:\/\/[^']*\/api'/, `'${be.api}'`); if (!body.includes(be.api)) throw new Error('state.js changed'); await r.fulfill({ response: x, body }); });
    // The brief asks for no emoji: the two pictograms in the import badges are left out while filming. Nothing else is altered.
    await ctx.route('**/js/sales-import.js*', async (r) => { const x = await r.fetch(); await r.fulfill({ response: x, body: (await x.text()).replace(/(>)(?:\u{1F4E6}|\u{1F943}) /gu, '$1') }); });
    await ctx.addInitScript(INIT);
    const p = await ctx.newPage(), cdp = await ctx.newCDPSession(p);
    // A screenshot is only as dense as the metrics known to its own DevTools session, so they are repeated here.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: d.w, height: d.h, deviceScaleFactor: d.s, mobile: touch, screenWidth: d.w, screenHeight: d.h });
    const errors = []; p.on('pageerror', (e) => errors.push(e.message));
    let inflight = 0; const quiet = (r) => /\/socket\.io\/|\/api\/ping/.test(r.url());   // never awaited: the live channel and a wake-up ping whose body nobody reads
    p.on('request', (r) => { if (!quiet(r)) inflight++; }); const dec = (r) => { if (!quiet(r)) inflight--; }; p.on('requestfinished', dec); p.on('requestfailed', dec);
    const flush = () => p.evaluate(() => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); }));
    const settle = async () => { for (let calm = 0, i = 0; calm < 2 && i < 400; i++) { if (inflight > 0) { calm = 0; await new Promise((r) => setTimeout(r, 4)); } else { await flush(); calm = inflight > 0 ? 0 : calm + 1; } } };
    const start = new Date(`${demoToday()}T17:42:10+02:00`);
    await p.clock.install({ time: start });
    await p.goto(front.origin + '/app.html'); await p.addStyleTag({ content: CSS });
    // --- helpers shared by the prelude (real time) and the filmed part (stepped)
    const log = { taps: [], keys: [], accents: [], cam: [], marks: [] }; let now = t0, filming = false;
    const sel = (s) => (typeof s === 'string' ? { css: s } : s);
    const rect = (s, pad = 0) => p.evaluate(({ q, pad }) => {
      let els = [...document.querySelectorAll(q.css)]; if (q.text) els = els.filter((e) => e.textContent.trim() === q.text || (q.loose && e.textContent.includes(q.text)));
      els = els.filter((e) => e.getClientRects().length); let e = els[q.nth === -1 ? els.length - 1 : q.nth || 0]; if (e && q.up) e = e.closest(q.up); if (e && q.in) e = e.querySelector(q.in);
      if (!e) return null; const r = e.getBoundingClientRect(); return [r.left - pad, r.top - pad, r.width + 2 * pad, r.height + 2 * pad]; }, { q: sel(s), pad });
    const need = async (s, pad) => { const r = await rect(s, pad); if (!r) throw new Error(`[${clip.id}] not on screen at ${now.toFixed(2)}: ${JSON.stringify(s)}`); return r; };
    const api = {
      p, be, rect, settle,
      wait: (ms) => (filming ? null : p.waitForTimeout(ms)),
      async login() { await p.fill('#usernameInput', 'alex@demobar'); await p.fill('#pinInput', '4821'); await p.click('#loginBtn'); await p.waitForSelector('#app:not(.hidden)'); await p.waitForTimeout(700); await settle(); },
      async tap(s, o = {}) { const r = await need(s), x = r[0] + r[2] * (o.fx ?? 0.5), y = r[1] + r[3] * (o.fy ?? 0.5);
        if (filming) log.taps.push({ t: now, x, y, quiet: !!o.quiet });
        if (o.dry) return; if (touch) await p.touchscreen.tap(x, y); else await p.mouse.click(x, y); },
      async key(k) { if (filming) log.keys.push({ t: now, k }); await p.keyboard.press(k); },
      // A native select: the pointer clicks it, the option is set the way a user's choice would be.
      async choose(s, label) { const r = await need(s); if (filming) log.taps.push({ t: now, x: r[0] + r[2] * 0.6, y: r[1] + r[3] / 2 });
        await p.evaluate(({ q, label }) => { let els = [...document.querySelectorAll(q.css)].filter((e) => e.getClientRects().length); const e = els[q.nth === -1 ? els.length - 1 : q.nth || 0]; const o = [...e.options].find((x) => x.textContent.trim() === label); if (!o) throw new Error('no option ' + label + ' in ' + [...e.options].map((x) => x.textContent)); e.value = o.value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, { q: sel(s), label }); },
      async scroll(s, top, ms = 700, box = null) { await p.evaluate(({ q, top, ms, box }) => { let els = [...document.querySelectorAll(q.css)]; if (q.text) els = els.filter((e) => e.textContent.trim() === q.text); const e = els[q.nth === -1 ? els.length - 1 : q.nth || 0], b = box ? document.querySelector(box) : document.scrollingElement; const y = b.scrollTop + e.getBoundingClientRect().top - (box ? b.getBoundingClientRect().top : 0) - top; const to = Math.max(0, Math.min(y, b.scrollHeight - b.clientHeight)); if (ms) __film.glide(b, to, ms); else b.scrollTop = to; }, { q: sel(s), top, ms, box }); },
      async mark(kind, s) { log.marks.push({ t: now, kind, rect: await need(s) }); },
      accent(kind = 'chime') { log.accents.push({ t: now, kind }); },
      async post(who, body) { await api.as(who, 'POST', '/team/messages', { body });   // a colleague writes from another session; it arrives by the app's own live channel
        const there = () => p.evaluate((b) => document.getElementById('msgBody').textContent.includes(b), body);
        for (let i = 0; i < 40 && !(await there()); i++) await new Promise((r) => setTimeout(r, 25));
        if (!(await there())) { await p.evaluate(() => msgReloadTeam()); await settle(); } },
      async as(who, method, url, body) { const r0 = await fetch(be.api + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: who + '@demobar', pin: '4821' }) }).then((x) => x.json()); const tk = r0.token || (r0.data && r0.data.token); if (!tk) throw new Error('login as ' + who + ': ' + JSON.stringify(r0).slice(0, 200));
        const form = body instanceof FormData; const r = await fetch(be.api + url, { method, headers: { Authorization: 'Bearer ' + tk, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : JSON.stringify(body) }).then((x) => x.json()); if (!r || r.ok === false) throw new Error(url + ' ' + JSON.stringify(r).slice(0, 200)); return r.data !== undefined ? r.data : r; }
    };
    await clip.prelude(api); await settle();
    await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(700); await settle();
    // --- script: at(time, action), cam(time, seconds, target, zoom, { blur })
    const plan = [];
    const at = (t, fn) => plan.push({ t, fn });
    const typing = (t, text, gap = 0.1) => [...text].forEach((c, i) => at(t + i * gap, () => api.key(c)));
    // The target is measured when the camera ARRIVES, so it is right even if the page scrolls or redraws on the way.
    const cam = (t, dur, target, zoom, o = {}) => plan.push({ t: Math.min(t + dur, t1 - 1 / FPS), late: true, fn: async () => {
      const list = target ? (Array.isArray(target) ? target : [target]) : []; const rs = []; for (const x of list) rs.push(Array.isArray(x) ? x : await need(x));
      if (o.join && rs.length > 1) { const x = Math.min(...rs.map((r) => r[0])), y = Math.min(...rs.map((r) => r[1])); rs.splice(0, rs.length, [x, y, Math.max(...rs.map((r) => r[0] + r[2])) - x, Math.max(...rs.map((r) => r[1] + r[3])) - y]); }   // one focus area around them all
      log.cam.push({ t, dur, rects: rs, zoom, blur: o.blur || 0, dx: o.dx || 0, dy: o.dy || 0, pad: o.pad ?? 18 }); } });
    clip.script({ at, typing, cam, cue, a: api, t0, t1 });
    plan.sort((x, y) => x.t - y.t || (x.late ? 1 : 0) - (y.late ? 1 : 0));
    await p.clock.pauseAt(new Date(start.getTime() + 60000)); filming = true;
    let base = null, map = [], saved = -1, hot = 4, i = 0;
    for (let f = 0; f < frames; f++) {
      now = t0 + f / FPS; const ms = Math.round(((f + 1) * 1000) / FPS) - Math.round((f * 1000) / FPS);
      while (i < plan.length && plan[i].t <= now + 1e-6) { await plan[i++].fn(); hot = 4; await settle(); }
      await p.clock.runFor(ms); await settle();
      const n = await p.evaluate(() => Date.now()); base = base ?? n;
      if (await p.evaluate((x) => __film.tick(x), n)) hot = Math.max(hot, 3);
      if (hot-- > 0 || saved < 0) { const s = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, captureBeyondViewport: false });
        const png = Buffer.from(s.data, 'base64'), size = [png.readUInt32BE(16), png.readUInt32BE(20)]; if (size[0] !== d.w * d.s || size[1] !== d.h * d.s) throw new Error(`[${clip.id}] frame is ${size}, expected ${[d.w * d.s, d.h * d.s]}`);
        fs.writeFileSync(path.join(dir, String(f).padStart(5, '0') + '.png'), png); saved = f; }
      map.push(saved);
      if (f % 15 === 0) { const text = (await p.evaluate(() => document.body.innerText)).toLowerCase(); const bad = BANNED.find((w) => text.includes(w)) || (text.match(/something went wrong|could not|failed to|network error|\bundefined\b|\[object/) || [])[0]; if (bad) throw new Error(`[${clip.id}] "${bad}" on screen at ${now.toFixed(2)}`); const th = await p.evaluate(() => document.documentElement.getAttribute('data-theme') || 'dark'); if (th !== 'dark') throw new Error('wrong theme'); }
    }
    for (; i < plan.length; i++) throw new Error(`[${clip.id}] action at ${plan[i].t.toFixed(2)} is outside the clip (${t0.toFixed(2)}-${t1.toFixed(2)})`);
    if (errors.length) throw new Error(`[${clip.id}] page errors: ${errors.join(' | ')}`);
    fs.writeFileSync(path.join(dir, 'clip.json'), JSON.stringify({ id: clip.id, scene: clip.scene, t0, t1, fade: clip.fade || 0, device: d, frames: map, label: clip.label || null, ...log }));
    console.log(`  ${clip.id.padEnd(12)} ${(t1 - t0).toFixed(2)} s  ${new Set(map).size}/${frames} frames`);
  } finally { await ctx.close(); be.stop(); }
}

(async () => {
  const want = process.argv.slice(2), list = clips.filter((c) => !want.length || want.includes(c.id)); if (!list.length) throw new Error('no such clip');
  const front = await stack.frontend();
  const launch = () => playwright.chromium.launch({ args: ['--lang=en-GB', '--hide-scrollbars', '--force-color-profile=srgb'], env: { ...process.env, LANG: 'en_GB.UTF-8', LANGUAGE: 'en_GB' } });
  const queue = [...list].sort((a, b) => (b.weight || 1) - (a.weight || 1)); let failed = 0;
  await Promise.all(Array.from({ length: +(process.env.JOBS || 4) }, async () => { for (let c; (c = queue.shift());) { const browser = await launch(); try { await record(browser, front, c); } catch (e) { failed++; console.error('  FAILED ' + c.id + ': ' + e.message.split('\n').slice(0, 3).join(' ')); } finally { await browser.close().catch(() => {}); } } }));
  front.stop(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
