'use strict';
/**
 * Bottom-anchored chat thread checks (restaurant Team chat + platform admin thread with internal notes).
 * LOCAL THROWAWAY DATABASE ONLY. Needs: API on :3900 (PLATFORM_ADMIN_ENABLED=true so the socket hub is attached),
 * static server for frontend/ on :5500, the demo restaurant (seed-demo-restaurant.js) and a synthetic platform admin.
 *
 *   DATABASE_URL=postgresql://...localhost.../demobar ADMIN_USER=root ADMIN_PASS=... node tools/app-checks/thread-check.js
 *
 * It resets ONLY the demo restaurant's team_messages table rows. The page's API base is rewritten to the local API by lib.js.
 * Threads of 0, 1, 3 and 200 messages; receiving while at the bottom and while scrolled up; sending; loading older (offset kept);
 * keyboard open (visual viewport shrinks); admin thread with an internal note. Desktop plus iPhone 14 and Pixel 7 profiles.
 */
const { Client } = require('../../backend/node_modules/pg');
const { open, done, API } = require('./lib');

const DB = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(DB)) { console.error('Refusing: DATABASE_URL must be a local throwaway database.'); process.exit(1); }
const ADMIN = { user: process.env.ADMIN_USER || 'root', pass: process.env.ADMIN_PASS || '' };
const PIN = process.env.DEMO_PIN || '4821';
const PROFILES = [['desktop', { W: 1440, H: 900 }], ['iphone', { device: 'iPhone 14' }], ['pixel', { device: 'Pixel 7' }]];
const results = []; let fails = 0;
const ok = (name, cond, extra) => { results.push([cond, name, extra]); if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };

const call = async (path, tok, body) => (await fetch(API + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined })).json();

async function seed(db, rid, n) {
  await db.query('DELETE FROM team_reads WHERE user_id IN (SELECT id FROM users WHERE restaurant_id = $1)', [rid]);
  await db.query('DELETE FROM team_messages WHERE restaurant_id = $1', [rid]);
  const us = (await db.query(`SELECT id, name FROM users WHERE restaurant_id = $1 AND is_active ORDER BY username`, [rid])).rows;
  const words = ['Delivery is in.', 'Can someone check the tonic count?', 'On it.', 'Counted the bar fridge twice, numbers match.', 'We are short on limes for tonight.', 'Added to tomorrow\'s order.'];
  for (let i = 0; i < n; i++) {
    const at = new Date(Date.now() - (n - i) * 45 * 60 * 1000);                    // oldest first, spread over days for 200
    await db.query(`INSERT INTO team_messages (restaurant_id, user_id, body, created_at) VALUES ($1,$2,$3,$4)`, [rid, us[i % us.length].id, `#${i + 1} ${words[i % words.length]}`, at]);
  }
}
// The thread's scroll metrics, read from the page.
const metrics = (p) => p.evaluate(() => {
  const sc = document.querySelector('#msgBody .th-scroll'); if (!sc) return null;
  const inner = sc.querySelector('.th-inner'), comp = document.querySelector('#msgBody .th-composer');
  const rows = [...sc.querySelectorAll('.th-row')]; const last = rows[rows.length - 1], first = rows[0];
  const sb = sc.getBoundingClientRect();
  return { top: sc.scrollTop, h: sc.clientHeight, sh: sc.scrollHeight, atBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight, rows: rows.length,
    lastBottom: last ? Math.round(last.getBoundingClientRect().bottom) : null, scBottom: Math.round(sb.bottom), compTop: comp ? Math.round(comp.getBoundingClientRect().top) : null,
    firstTopInScroll: first ? Math.round(first.getBoundingClientRect().top - sb.top) : null, innerTop: inner ? Math.round(inner.getBoundingClientRect().top - sb.top) : null,
    pill: !!document.querySelector('#msgBody .th-pill:not(.hidden)'), empty: !!document.querySelector('#msgBody .th-empty'),
    emptyBottomGap: (() => { const e = document.querySelector('#msgBody .th-empty'); return e ? Math.round(sb.bottom - e.getBoundingClientRect().bottom) : null; })(),
    hscroll: document.documentElement.scrollWidth > innerWidth };
});
const openTeam = async (s) => { await s.go('messages'); await s.p.waitForSelector('#msgItems .msg-item', { timeout: 8000 }); await s.p.click('#msgItems .msg-item >> nth=0'); await s.p.waitForSelector('#msgBody .th-scroll', { timeout: 8000 }); await s.p.waitForTimeout(700); };

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const rid = (await db.query(`SELECT restaurant_id AS r FROM users WHERE username = 'alex@demobar'`)).rows[0].r;
  const sam = (await call('/login', null, { username: 'sam@demobar', pin: PIN })).token;

  for (const [pname, opt] of PROFILES) for (const scheme of ['dark', 'light']) {
    if (scheme === 'light' && pname === 'pixel') continue;
    const tag = `${pname}/${scheme}`;
    for (const n of [0, 1, 3, 200]) {
      await seed(db, rid, n);
      const s = await open({ ...opt, scheme }); const p = s.p;
      await openTeam(s);
      const m = await metrics(p);
      ok(`${tag} n=${n}: opens at the bottom (instant)`, m && m.atBottom <= 2, m && 'gap ' + m.atBottom);
      if (n > 0) ok(`${tag} n=${n}: newest message sits directly above the composer`, m.compTop - m.lastBottom >= 0 && m.compTop - m.lastBottom <= 48, 'gap ' + (m.compTop - m.lastBottom));
      if (n <= 3) {
        if (n > 0) ok(`${tag} n=${n}: short conversation is bottom-anchored with free space above`, (n === 1 ? m.firstTopInScroll > m.h * 0.35 : m.innerTop > 0), 'first row ' + m.firstTopInScroll + ' of ' + m.h + ', inner offset ' + m.innerTop);
        else ok(`${tag} n=0: empty-state placeholder is bottom-anchored`, m.empty && m.emptyBottomGap <= 24, 'gap ' + m.emptyBottomGap);
      }
      ok(`${tag} n=${n}: no horizontal scroll`, !m.hscroll);
      await s.shot(`thread-${pname}-${scheme}-n${n}`);

      if (n === 3) {
        // receive while at the bottom: follows the new message, no pill
        await call('/team/messages', sam, { body: 'Incoming while you are at the bottom' }); await p.waitForTimeout(2500);
        let a = await metrics(p); ok(`${tag} receive at bottom: follows, no pill`, a.rows === 4 && a.atBottom <= 2 && !a.pill, `rows ${a.rows} gap ${a.atBottom} pill ${a.pill}`);
        // send: always scrolls to the bottom
        await p.fill('#msgBody .th-input', 'My own message'); await p.click('#msgBody .th-send'); await p.waitForTimeout(1200);
        a = await metrics(p); ok(`${tag} send: scrolled to bottom`, a.rows === 5 && a.atBottom <= 2, `rows ${a.rows}`);
        // composer grows (multi-line): newest message stays visible
        await p.fill('#msgBody .th-input', 'one\ntwo\nthree\nfour'); await p.waitForTimeout(400);
        a = await metrics(p); ok(`${tag} composer grows: newest message still visible`, a.lastBottom <= a.compTop + 1 && a.atBottom <= 2, `gap ${a.compTop - a.lastBottom}`);
        await p.fill('#msgBody .th-input', '');
      }
      if (n === 200) {
        const before = await metrics(p); ok(`${tag} n=200: first page is a subset`, before.rows < 200 && before.rows >= 20, 'rows ' + before.rows);
        // receive while scrolled up: position kept, pill shown, pill jumps to bottom
        await p.evaluate(() => { const sc = document.querySelector('#msgBody .th-scroll'); sc.scrollTop = sc.scrollTop - 700; }); await p.waitForTimeout(500);
        const up = await metrics(p);
        await call('/team/messages', sam, { body: 'Incoming while you read older messages' }); await p.waitForTimeout(2500);
        const a = await metrics(p); ok(`${tag} receive while scrolled up: not moved, pill shown`, Math.abs(a.top - up.top) <= 2 && a.pill, `moved ${a.top - up.top} pill ${a.pill}`);
        await s.shot(`thread-${pname}-${scheme}-pill`);
        await p.click('#msgBody .th-pill'); await p.waitForTimeout(900);
        const b = await metrics(p); ok(`${tag} pill jumps to the newest message`, b.atBottom <= 2 && !b.pill, 'gap ' + b.atBottom);
        // load older: scroll to the top, anchor element must not move on screen
        const anchor = await p.evaluate(() => { const sc = document.querySelector('#msgBody .th-scroll'); sc.scrollTop = 0; const sb = sc.getBoundingClientRect(); const r = [...sc.querySelectorAll('.th-row')].find(x => x.getBoundingClientRect().top >= sb.top); window.__anchorText = r.textContent; return Math.round(r.getBoundingClientRect().top - sb.top); });
        const rowsBefore = 51; await p.waitForFunction((r) => document.querySelectorAll('#msgBody .th-row').length > r, rowsBefore, { timeout: 5000 }).catch(() => {}); await p.waitForTimeout(500);
        const after = await p.evaluate(() => { const sc = document.querySelector('#msgBody .th-scroll'); const sb = sc.getBoundingClientRect(); const r = [...sc.querySelectorAll('.th-row')].find(x => x.textContent === window.__anchorText); return { rows: sc.querySelectorAll('.th-row').length, pos: r ? Math.round(r.getBoundingClientRect().top - sb.top) : null }; });
        ok(`${tag} load older: more rows`, after.rows > rowsBefore, `${rowsBefore} -> ${after.rows}`);
        ok(`${tag} load older: the message being read does not move`, after.pos !== null && Math.abs(after.pos - anchor) <= 3, `anchor ${anchor} -> ${after.pos}`);
        // keep paging to the very start: quiet "Start of conversation"
        for (let i = 0; i < 12; i++) { await p.evaluate(() => { document.querySelector('#msgBody .th-scroll').scrollTop = 0; }); await p.waitForTimeout(700); }
        ok(`${tag} start of conversation line after the oldest page`, await p.evaluate(() => /Start of conversation/.test(document.querySelector('#msgBody .th-inner').textContent)));
        await p.evaluate(() => { const sc = document.querySelector('#msgBody .th-scroll'); sc.scrollTop = sc.scrollHeight; }); await p.waitForTimeout(500);
        // keyboard open on phones: viewport height shrinks, newest stays visible above the composer
        if (opt.device) {
          await p.focus('#msgBody .th-input');
          const vp = p.viewportSize(); await p.setViewportSize({ width: vp.width, height: Math.round(vp.height * 0.55) }); await p.waitForTimeout(700);
          const k = await metrics(p); ok(`${tag} keyboard open: newest message stays visible`, k.atBottom <= 2 && k.lastBottom <= k.compTop + 1 && k.compTop <= Math.round(vp.height * 0.55), `gap ${k.compTop - k.lastBottom} comp ${k.compTop}`);
          await s.shot(`thread-${pname}-${scheme}-keyboard`);
          await p.setViewportSize(vp);
        }
        await s.shot(`thread-${pname}-${scheme}-long-bottom`);
      }
      ok(`${tag} n=${n}: no console errors`, s.errs.length === 0, s.errs.join(' | ').slice(0, 200));
      await s.close();
    }
  }

  // Admin thread with an internal note (needs a synthetic platform admin).
  if (ADMIN.pass) {
    for (const [pname, opt] of PROFILES.slice(0, 2)) for (const scheme of ['dark', 'light']) {
      const s = await open({ ...opt, scheme, login: false }); const p = s.p;
      await p.waitForSelector('#usernameInput', { state: 'visible' }); await p.fill('#usernameInput', ADMIN.user); await p.fill('#pinInput', ADMIN.pass); await p.click('#loginBtn');
      await p.waitForSelector('#platformRoot:not(.hidden)'); await p.waitForTimeout(900);
      await p.evaluate(() => document.querySelector('[data-p="communication"]').click()); await p.waitForTimeout(1000);
      await p.click('.pf-conv-row >> nth=0'); await p.waitForTimeout(1200);
      const tag = `admin ${pname}/${scheme}`;
      const q = () => p.evaluate(() => { const sc = document.querySelector('#commBody .th-scroll'); return sc && { atBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight, notes: document.querySelectorAll('#commBody .th-internal').length, label: (document.querySelector('#commBody .th-internal-label') || {}).textContent, h: document.documentElement.scrollWidth > innerWidth }; });
      let m = await q();
      ok(`${tag}: thread opens at the bottom, internal note shown with its label`, m && m.atBottom <= 2 && m.notes >= 1 && /not visible to the restaurant/.test(m.label || ''), JSON.stringify(m));
      ok(`${tag}: no horizontal scroll`, m && !m.h);
      await p.click('#commBody .th-mode >> nth=1'); await p.fill('#commBody .th-input', 'Check the account log tomorrow'); await p.click('#commBody .th-send'); await p.waitForTimeout(1300);
      m = await q(); ok(`${tag}: sending an internal note adds a note and stays at the bottom`, m.notes >= 2 && m.atBottom <= 2, JSON.stringify(m));
      await s.shot(`thread-${tag.replace(/[ /]/g, '-')}`);
      ok(`${tag}: no console errors`, s.errs.length === 0, s.errs.join(' | ').slice(0, 200));
      await s.close();
    }
  } else console.log('SKIP admin thread checks (set ADMIN_USER / ADMIN_PASS for the synthetic platform admin)');

  await db.end(); await done();
  console.log(`\n${results.length - fails}/${results.length} checks passed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
