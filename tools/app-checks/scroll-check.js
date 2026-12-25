'use strict';
/**
 * Independent scrolling in two-pane / list+detail screens, proven with measured scrollTop values.
 * Restaurant app: Settings (two-pane), Messages (list vs thread). Platform admin: Messages and the fill-height pages.
 * LOCAL THROWAWAY DATABASE ONLY, synthetic users. Needs the API on :3900, the static frontend on :5500, the demo restaurant
 * and a synthetic platform admin (see login-check.js).   Runs in well under 3 minutes.
 *   NODE_PATH=<playwright> DEMO_PIN=<throwaway pin> ADMIN_PASS=<synthetic> node tools/app-checks/scroll-check.js
 */
const { open, done } = require('./lib');
const PIN = process.env.DEMO_PIN, ADMIN = { user: process.env.ADMIN_USER || 'root', pass: process.env.ADMIN_PASS };
if (!PIN || !ADMIN.pass) { console.error('Set DEMO_PIN and ADMIN_PASS (synthetic values).'); process.exit(1); }
const results = []; let fails = 0;
const ok = (name, cond, extra) => { results.push(cond); if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
const top = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return e ? Math.round(e.scrollTop) : null; }, sel);
const pageY = (p) => p.evaluate(() => Math.round(window.scrollY + document.scrollingElement.scrollTop));
const pageOverflow = (p) => p.evaluate(() => document.scrollingElement.scrollHeight - innerHeight);
const room = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return e ? e.scrollHeight - e.clientHeight : -1; }, sel);
async function wheelOver(p, sel, dy, times = 1) {
  const b = await p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 200) }; }, sel);
  await p.mouse.move(b.x, b.y);
  for (let i = 0; i < times; i++) { await p.mouse.wheel(0, dy); await p.waitForTimeout(40); }
  await p.waitForTimeout(250);
}
// Wheel over pane A: A moves (when it can), B and the page do not. Then the reverse.
async function independent(p, tag, A, B, { aCanScroll = true } = {}) {
  const a0 = await top(p, A), b0 = await top(p, B), y0 = await pageY(p);
  await wheelOver(p, A, 300, 6);
  const a1 = await top(p, A), b1 = await top(p, B), y1 = await pageY(p);
  ok(`${tag}: wheel over ${A} moves only that pane`, (aCanScroll ? a1 > a0 : true) && b1 === b0 && y1 === y0, `A ${a0}->${a1}, B ${b0}->${b1}, page ${y0}->${y1}`);
  await wheelOver(p, A, 600, 14);                                   // keep going past the end: overscroll must not leak
  const a2 = await top(p, A), b2 = await top(p, B), y2 = await pageY(p);
  ok(`${tag}: reaching the end of ${A} does not scroll the other pane or the page`, b2 === b0 && y2 === y0, `B ${b0}->${b2}, page ${y0}->${y2}, A end ${a2}`);
}

(async () => {
  // ---------------- restaurant app, desktop windows
  for (const [W, H] of [[1440, 900], [1280, 720], [1024, 700], [1152, 720]]) for (const scheme of (W === 1440 ? ['dark', 'light'] : ['dark'])) {
    const T = `${W}x${H}${W === 1152 ? ' (=125% zoom of 1440x900)' : ''}/${scheme} settings`;
    const s = await open({ W, H, scheme }); const p = s.p;
    await s.go('settings'); await p.waitForSelector('#stNavScroll .st-row', { timeout: 8000 }); await p.waitForTimeout(600);
    ok(`${T}: the page itself does not scroll`, (await pageOverflow(p)) <= 0, 'overflow ' + await pageOverflow(p));
    await p.click('#stNavScroll .st-row[data-key="permissions"]').catch(() => {}); await p.waitForTimeout(900);
    const long = (await room(p, '#settingsDetailContent')) > 100, navRoom = await room(p, '#stNavScroll');
    ok(`${T}: right pane has long content and scrolls inside itself`, long, 'room ' + await room(p, '#settingsDetailContent'));
    await independent(p, T, '#settingsDetailContent', '#stNavScroll');
    if (navRoom > 20) { await p.evaluate(() => { document.getElementById('settingsDetailContent').scrollTop = 0; }); await independent(p, T + ' (reverse)', '#stNavScroll', '#settingsDetailContent'); }
    else ok(`${T}: left list fits the pane (no scroll needed; the reverse test is not applicable)`, true, 'room ' + navRoom);
    // title pinned while the content scrolls
    const hdr = await p.evaluate(() => { document.getElementById('settingsDetailContent').scrollTop = 400; const h = document.querySelector('.settings-detail-header').getBoundingClientRect(); return Math.round(h.top); });
    const hdr0 = await p.evaluate(() => { document.getElementById('settingsDetailContent').scrollTop = 0; return Math.round(document.querySelector('.settings-detail-header').getBoundingClientRect().top); });
    ok(`${T}: the section title stays pinned while the content scrolls`, hdr === hdr0, `${hdr0} -> ${hdr}`);
    // switching sections resets the right pane, keeps the left position
    await p.evaluate(() => { document.getElementById('settingsDetailContent').scrollTop = 300; const n = document.getElementById('stNavScroll'); n.scrollTop = Math.min(60, n.scrollHeight); });
    const leftBefore = await top(p, '#stNavScroll');
    await p.click('#stNavScroll .st-row[data-key="staff"]'); await p.waitForTimeout(800);
    ok(`${T}: switching section resets the right pane to the top and keeps the left position`, (await top(p, '#settingsDetailContent')) === 0 && Math.abs((await top(p, '#stNavScroll')) - leftBefore) <= 8, `right ${await top(p, '#settingsDetailContent')}, left ${leftBefore}->${await top(p, '#stNavScroll')}`);
    // keyboard: Tab to a control far down the right pane scrolls that pane only
    const tab = await p.evaluate(async () => {
      const body = document.getElementById('settingsDetailContent'); body.scrollTop = 0; const y0 = scrollY;
      const f = [...body.querySelectorAll('button, input, select, a[href], textarea')].filter((e) => e.offsetParent && !e.disabled); if (!f.length) return { n: 0 };
      const last = f[f.length - 1]; last.focus(); await new Promise((r) => setTimeout(r, 200));
      const r = last.getBoundingClientRect(), b = body.getBoundingClientRect();
      return { n: f.length, visible: r.top >= b.top - 1 && r.bottom <= b.bottom + 1, page: scrollY - y0, bodyTop: Math.round(body.scrollTop) };
    });
    ok(`${T}: focusing the last control scrolls it into view inside the right pane only`, tab.n === 0 || (tab.visible && tab.page === 0), JSON.stringify(tab));
    if (W === 1440 && scheme === 'dark') {
      await s.shot('scroll-settings-desktop');
      // wide / long sections must stay inside the pane
      for (const key of ['inventoryConfig', 'activityLog', 'reports', 'staff', 'permissions']) {
        await p.click(`#stNavScroll .st-row[data-key="${key}"]`).catch(() => {}); await p.waitForTimeout(1200);
        const m = await p.evaluate(() => ({ page: document.scrollingElement.scrollHeight - innerHeight, pageW: document.scrollingElement.scrollWidth - innerWidth }));
        ok(`${T}: section ${key} keeps the page still (no page scroll, no widening)`, m.page <= 0 && m.pageW <= 0, JSON.stringify(m));
      }
    }
    ok(`${T}: no console errors`, s.errs.length === 0, s.errs.join('|').slice(0, 150));
    await s.close();
  }
  // ---------------- Messages (list vs thread, composer pinned), desktop
  for (const [W, H] of [[1440, 900], [1280, 720]]) {
    const T = `${W}x${H} messages`; const s = await open({ W, H }); const p = s.p;
    await s.go('messages'); await p.waitForSelector('#msgItems .msg-item', { timeout: 8000 }); await p.click('#msgItems .msg-item >> nth=0'); await p.waitForSelector('#msgBody .th-scroll'); await p.waitForTimeout(900);
    // The demo list is short: add rows to the list (display only) so it overflows and can be tested.
    await p.evaluate(() => { const box = document.getElementById('msgItems'); const t = box.firstElementChild; for (let i = 0; i < 25; i++) { const c = t.cloneNode(true); c.removeAttribute('id'); box.appendChild(c); } });
    ok(`${T}: the page itself does not scroll`, (await pageOverflow(p)) <= 0);
    const listSel = '#msgItems';
    ok(`${T}: list and thread are separate scroll containers`, await p.evaluate(() => { const a = getComputedStyle(document.getElementById('msgItems').closest('.pane-scroll, .msg-items') || document.getElementById('msgItems')).overflowY, b = getComputedStyle(document.querySelector('#msgBody .th-scroll')).overflowY; return /auto|scroll/.test(a) && /auto|scroll/.test(b); }));
    const listScroller = await p.evaluate(() => { let e = document.getElementById('msgItems'); while (e && !/auto|scroll/.test(getComputedStyle(e).overflowY)) e = e.parentElement; if (!e) return null; e.id = e.id || 'msgListScroller'; return '#' + e.id; });
    await independent(p, T + ' list', listScroller, '#msgBody .th-scroll');
    await p.evaluate(() => { const t = document.querySelector('#msgBody .th-scroll'); t.scrollTop = 0; });
    const comp0 = await p.evaluate(() => Math.round(document.querySelector('#msgBody .th-composer').getBoundingClientRect().top));
    await p.evaluate(() => { const t = document.querySelector('#msgBody .th-scroll'); t.scrollTop = t.scrollHeight; });
    const comp1 = await p.evaluate(() => Math.round(document.querySelector('#msgBody .th-composer').getBoundingClientRect().top));
    ok(`${T}: the composer stays pinned while the thread scrolls`, comp0 === comp1, `${comp0} -> ${comp1}`);
    await s.shot(`scroll-messages-${W}`); await s.close();
  }
  // ---------------- phone: Settings list -> detail, title bar pinned, scroll reset
  {
    const T = '390 settings (phone)'; const s = await open({ W: 390, H: 800 }); const p = s.p;
    await s.go('settings'); await p.waitForSelector('#stNavScroll .st-row'); await p.waitForTimeout(700);
    ok(`${T}: list view scrolls with the page (as before)`, (await pageOverflow(p)) > 0);
    await p.evaluate(() => window.scrollTo(0, 300)); await p.click('#stNavScroll .st-row[data-key="permissions"]'); await p.waitForTimeout(900);
    ok(`${T}: opening a section starts at the top`, (await pageY(p)) === 0, 'scrollY ' + await pageY(p));
    const bar0 = await p.evaluate(() => Math.round(document.querySelector('.st-bar').getBoundingClientRect().top));
    await p.evaluate(() => window.scrollTo(0, 500)); await p.waitForTimeout(300);
    const bar1 = await p.evaluate(() => Math.round(document.querySelector('.st-bar').getBoundingClientRect().top));
    ok(`${T}: the detail title bar stays pinned while the content scrolls`, bar0 === bar1 || (bar1 >= 0 && bar1 <= 80), `${bar0} -> ${bar1}`);
    await s.shot('scroll-settings-phone-detail');
    await p.click('#settingsBackBtn'); await p.waitForTimeout(500);
    ok(`${T}: going back to the list resets the scroll to the top`, (await pageY(p)) === 0, 'scrollY ' + await pageY(p));
    await s.close();
  }
  // ---------------- overlays: scroll lock
  {
    const s = await open({ W: 1440, H: 700 }); const p = s.p; await s.go('settings'); await p.waitForTimeout(500);
    await p.evaluate(() => openConfirm('Title', '<p>' + 'Long text. '.repeat(400) + '</p>', () => {}, 'OK'));
    await p.waitForTimeout(400);
    const o = await p.evaluate(() => ({ bodyOverflow: getComputedStyle(document.body).overflow, card: (() => { const c = document.querySelector('#confirmOverlay .modal-card'); return { sh: c.scrollHeight, ch: c.clientHeight, fits: c.getBoundingClientRect().bottom <= innerHeight }; })() }));
    ok('overlay open: the page behind is locked and the card scrolls inside when taller than the screen', o.bodyOverflow === 'hidden' && o.card.fits && o.card.sh >= o.card.ch, JSON.stringify(o));
    await s.close();
  }
  // ---------------- platform admin: page does not scroll on fill-height screens; Messages list vs thread
  for (const [W, H] of [[1440, 900], [1280, 720], [1024, 700]]) {
    const s = await open({ W, H, login: false }); const p = s.p;
    await p.waitForSelector('#usernameInput', { state: 'visible' }); await p.fill('#usernameInput', ADMIN.user); await p.fill('#pinInput', ADMIN.pass); await p.click('#loginBtn'); await p.waitForSelector('#platformRoot:not(.hidden)'); await p.waitForTimeout(1000);
    const out = {};
    for (const pg of ['communication', 'restaurants', 'finance', 'audit', 'errors', 'health']) {
      await p.evaluate((x) => window.PlatformAdmin.go(x), pg); await p.waitForTimeout(1300);
      out[pg] = await pageOverflow(p);
    }
    ok(`admin ${W}x${H}: fill-height pages (Messages, Restaurants, Finance, Audit, Errors, Health) do not scroll the page`, Object.values(out).every((v) => v <= 0), JSON.stringify(out));
    if (W === 1440) {
      await p.evaluate(() => window.PlatformAdmin.go('communication')); await p.waitForTimeout(1000); await p.click('.pf-conv-row >> nth=0'); await p.waitForTimeout(1000);
      await p.evaluate(() => { const list = document.querySelector('.pf-conv-row').parentElement; for (let i = 0; i < 25; i++) list.appendChild(list.firstElementChild.cloneNode(true)); });
      const scr = await p.evaluate(() => { let e = document.querySelector('.pf-conv-row'); while (e && !/auto|scroll/.test(getComputedStyle(e).overflowY)) e = e.parentElement; if (!e) return null; e.id = e.id || 'pfListScroller'; return '#' + e.id; });
      ok('admin messages: the conversation list is its own scroll container', !!scr, scr);
      if (scr) await independent(p, 'admin messages', scr, '#commBody .th-scroll');
      const cc = await p.evaluate(() => { const c = document.querySelector('#commBody .th-composer').getBoundingClientRect().top; document.querySelector('#commBody .th-scroll').scrollTop = 0; return [Math.round(c), Math.round(document.querySelector('#commBody .th-composer').getBoundingClientRect().top)]; });
      ok('admin messages: composer stays pinned', cc[0] === cc[1], cc.join(' -> '));
    }
    await s.close();
  }
  await done();
  console.log(`\n${results.length - fails}/${results.length} checks passed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
