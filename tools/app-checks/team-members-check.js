'use strict';
/**
 * Team members list: header button, side sheet (desktop) / bottom sheet (phone), per-role behaviour, hostile names as text.
 * LOCAL THROWAWAY DATABASE ONLY (demo restaurant, synthetic users). Needs API :3900, static frontend :5500.
 *   NODE_PATH=<playwright> DATABASE_URL=<local demo db> DEMO_PIN=<throwaway pin> node tools/app-checks/team-members-check.js
 */
const { open, done } = require('./lib');
const { Client } = require('../../backend/node_modules/pg');
const PIN = process.env.DEMO_PIN, DB = process.env.DATABASE_URL;
if (!PIN || !DB) { console.error('Set DEMO_PIN and DATABASE_URL (local throwaway database).'); process.exit(1); }
let fails = 0, total = 0;
const ok = (n, c, x) => { total++; if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const HOSTILE = '<img src=x onerror=window.__pwn=1> <script>window.__pwn=1</script> "Q\'';

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const orig = (await db.query(`SELECT id, name FROM users WHERE username = 'jon@demobar'`)).rows[0];
  await db.query(`UPDATE users SET name = $1 WHERE id = $2`, [HOSTILE, orig.id]);
  try {
    const profiles = [
      ['owner', 'alex@demobar', { W: 1440, H: 900 }], ['owner', 'alex@demobar', { W: 390, H: 800 }],
      ['manager', 'sam@demobar', { W: 1440, H: 900 }], ['manager', 'sam@demobar', { W: 390, H: 800 }],
      ['bartender', 'maya@demobar', { W: 1440, H: 900 }], ['bartender', 'maya@demobar', { W: 390, H: 800 }],
      ['owner', 'alex@demobar', { W: 1440, H: 900, scheme: 'light' }], ['owner', 'alex@demobar', { W: 390, H: 800, scheme: 'light' }],
    ];
    for (const [role, user, vp] of profiles) {
      const T = `${role} ${vp.W}${vp.scheme === 'light' ? ' light' : ''}`;
      const s = await open({ ...vp, user, pin: PIN }); const p = s.p;
      await s.go('messages'); await p.waitForSelector('#msgItems .msg-item', { timeout: 8000 });
      const row = await p.evaluate(() => { const r = document.querySelector('#msgItems .msg-item'); return { count: (r.querySelector('.msg-item-count') || {}).textContent || null }; });
      ok(`${T}: the Team row in the list shows the member count`, /^\d+ members?$/.test(row.count || ''), row.count);
      await p.click('#msgItems .msg-item >> nth=0'); await p.waitForSelector('#msgHead .msg-head-members'); await p.waitForTimeout(500);
      const btn = await p.evaluate(() => { const b = document.querySelector('#msgHead .msg-head-members'); const r = b.getBoundingClientRect(); return { tag: b.tagName, text: b.textContent.trim(), h: Math.round(r.height), chev: !!b.querySelector('svg') }; });
      ok(`${T}: the header is a button with a chevron`, btn.tag === 'BUTTON' && btn.chev, JSON.stringify(btn));
      await p.click('#msgHead .msg-head-members'); await p.waitForSelector('#teamMembersOverlay.open .team-row'); await p.waitForTimeout(450);
      const d = await p.evaluate(() => {
        const o = document.getElementById('teamMembersOverlay'), sh = o.querySelector('.team-sheet'), r = sh.getBoundingClientRect();
        const rows = [...o.querySelectorAll('.team-row')].map((x) => ({ name: x.querySelector('.team-name').textContent, role: x.querySelector('.team-role').textContent, tags: [...x.querySelectorAll('.team-badge')].map((b) => b.textContent) }));
        return { title: o.querySelector('.team-sheet-title').textContent, rows, rect: { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, vw: document.documentElement.clientWidth, vh: innerHeight, note: o.querySelector('.team-note').textContent, manage: !!o.querySelector('.team-manage, .team-sheet-foot button, .team-sheet-foot a'), sheetText: o.textContent, listScrolls: ['auto','scroll'].includes(getComputedStyle(o.querySelector('.team-list')).overflowY), footClickable: !!o.querySelector('.team-note').closest('button, a'), focusInside: o.contains(document.activeElement), imgs: o.querySelectorAll('img, script').length, pwn: window.__pwn === 1, bodyLocked: getComputedStyle(document.body).overflow === 'hidden', dlg: o.querySelector('.team-sheet').getAttribute('role') };
      });
      ok(`${T}: title shows the count and matches the rows`, d.title === `Team members (${d.rows.length})` && d.rows.length >= 5, d.title);
      ok(`${T}: owner first, with Owner badge; exactly one "You"`, d.rows[0].tags.includes('Owner') && d.rows.filter((x) => x.tags.includes('You')).length === 1, JSON.stringify(d.rows.slice(0, 2)));
      ok(`${T}: quiet line says everyone can read the Team chat, platform support cannot`, /Everyone listed here can read the Team chat\. Platform support cannot read it\.$/.test(d.note.trim()));
      ok(`${T}: no "Manage staff" link in the sheet (${role})`, d.manage === false && !/manage staff/i.test(d.sheetText || ''), 'manage=' + d.manage);
      ok(`${T}: hostile name rendered as text (no element, no script run)`, d.imgs === 0 && !d.pwn && d.rows.some((x) => x.name === HOSTILE), 'imgs=' + d.imgs);
      ok(`${T}: ${vp.W > 899 ? 'side sheet at the right edge' : 'bottom sheet at the bottom edge'}`, vp.W > 899 ? (d.rect.l + d.rect.w >= d.vw - 1 && d.rect.h >= d.vh - 2) : (Math.abs(d.rect.t + d.rect.h - d.vh) <= 2 && d.rect.w === d.vw), JSON.stringify(d.rect));
      ok(`${T}: dialog role, focus inside, page behind locked`, d.dlg === 'dialog' && d.focusInside && d.bodyLocked);
      // focus trap: Tab many times stays inside; Escape closes and returns focus to the header button
      for (let i = 0; i < 8; i++) await p.keyboard.press('Tab');
      ok(`${T}: Tab keeps the focus inside the sheet`, await p.evaluate(() => document.getElementById('teamMembersOverlay').contains(document.activeElement)));
      await s.shot(`team-members-${role}-${vp.W}${vp.scheme === 'light' ? '-light' : ''}`);
      await p.keyboard.press('Escape'); await p.waitForTimeout(350);
      const after = await p.evaluate(() => ({ open: document.getElementById('teamMembersOverlay').classList.contains('open'), onBtn: document.activeElement && document.activeElement.classList.contains('msg-head-members') }));
      ok(`${T}: Escape closes the sheet and returns focus to the header button`, !after.open && after.onBtn, JSON.stringify(after));
      ok(`${T}: list scrolls inside the sheet, footer is plain text`, d.listScrolls && !d.footClickable);
      await p.click('#msgHead .msg-head-members'); await p.waitForSelector('#teamMembersOverlay.open .team-row'); await p.waitForTimeout(450);
      await p.mouse.click(5, 5); await p.waitForTimeout(400);
      ok(`${T}: tapping outside closes the sheet`, await p.evaluate(() => !document.getElementById('teamMembersOverlay').classList.contains('open')));
      await p.click('#msgHead .msg-head-members'); await p.waitForSelector('#teamMembersOverlay.open .team-row'); await p.waitForTimeout(450);
      await p.click('#teamMembersOverlay .team-sheet-close'); await p.waitForTimeout(400);
      ok(`${T}: the X closes the sheet`, await p.evaluate(() => !document.getElementById('teamMembersOverlay').classList.contains('open')));
      ok(`${T}: no console errors`, s.errs.length === 0, s.errs.join('|').slice(0, 150));
      await s.close();
    }
    // the list refreshes every time the sheet opens
    const s = await open({ W: 1440, H: 900, user: 'alex@demobar', pin: PIN }); const p = s.p;
    await s.go('messages'); await p.waitForSelector('#msgItems .msg-item'); await p.click('#msgItems .msg-item >> nth=0'); await p.waitForSelector('#msgHead .msg-head-members');
    await p.click('#msgHead .msg-head-members'); await p.waitForSelector('#teamMembersOverlay.open .team-row'); const n1 = await p.evaluate(() => document.querySelectorAll('.team-row').length); await p.keyboard.press('Escape');
    await db.query(`UPDATE users SET is_active = FALSE WHERE username = 'jon@demobar'`);
    await p.waitForTimeout(400); await p.evaluate(() => window.__x = 1);
    await p.click('#msgHead .msg-head-members'); await p.waitForTimeout(1200); const n2 = await p.evaluate(() => document.querySelectorAll('.team-row').length);
    await db.query(`UPDATE users SET is_active = TRUE WHERE username = 'jon@demobar'`);
    ok('list refreshes when the sheet opens (a deactivated member disappears)', n2 === n1 - 1, `${n1} -> ${n2}`);
    await s.close();
  } finally {
    await db.query(`UPDATE users SET name = $1, is_active = TRUE WHERE id = $2`, [orig.name, orig.id]); await db.end(); await done();
  }
  console.log(`\n${total - fails}/${total} checks passed`); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
