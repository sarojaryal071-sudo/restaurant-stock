'use strict';
/**
 * Finance Overview + Home "Business" panel in a real browser (platform admin). LOCAL THROWAWAY DATABASE ONLY.
 * Needs API :3900 (PLATFORM_ADMIN_ENABLED=true), static frontend :5500, the demo finance seed
 * (backend/scripts/seed-demo-finance.js) and a synthetic super admin (ADMIN_USER / ADMIN_PASS). A synthetic support admin is
 * created here to prove the Business panel is hidden without the finance permission.
 *   NODE_PATH=<playwright> DATABASE_URL=<local db> ADMIN_PASS=<synthetic> node tools/app-checks/finance-overview-check.js
 */
const { open, done } = require('./lib');
const { Client } = require('../../backend/node_modules/pg');
const { execFileSync } = require('child_process');
const path = require('path');
const DB = process.env.DATABASE_URL, ADMIN = { user: process.env.ADMIN_USER || 'root', pass: process.env.ADMIN_PASS };
if (!DB || !ADMIN.pass) { console.error('Set DATABASE_URL (local) and ADMIN_PASS (synthetic).'); process.exit(1); }
let fails = 0, total = 0;
const ok = (n, c, x) => { total++; if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const SEED = path.resolve(__dirname, '../../backend/scripts/seed-demo-finance.js');
const seed = (...a) => execFileSync('node', [SEED, ...a], { env: { ...process.env, NODE_ENV: 'development' }, stdio: 'pipe' });
const eur = (c) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'EUR' }).format(c / 100);

async function login(p, user, pass) {
  await p.waitForSelector('#usernameInput', { state: 'visible' }); await p.fill('#usernameInput', user); await p.fill('#pinInput', pass); await p.click('#loginBtn');
  await p.waitForSelector('#platformRoot:not(.hidden)', { timeout: 15000 }); await p.waitForTimeout(900);
}
const go = (p, page) => p.evaluate((x) => window.PlatformAdmin.go(x), page);
const tiles = (p) => p.evaluate(() => [...document.querySelectorAll('.pf-kpis-ov .pf-kpi')].map((t) => ({ title: t.querySelector('.pf-cardtitle').textContent.replace(/(Spread|When paid)$/, '').trim(), value: t.querySelector('.pf-kpi-n').textContent.trim(), sub: [...t.querySelectorAll('.pf-kpi-d')].map((x) => x.textContent.trim()) })));

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const { hashPassword } = require('../../backend/src/platform/passwords');
  const ph = await hashPassword(ADMIN.pass);
  await db.query(`DELETE FROM platform_admins WHERE username = 'fin-helper'`);
  await db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('fin-helper', $1, 'support')`, [ph]);
  seed();
  try {
    // ---- independent numbers straight from the database (not through the API) for the current month, spread basis
    const ymNow = new Date().toISOString().slice(0, 7);
    const q1 = async (sql, p) => (await db.query(sql, p)).rows[0];
    const mrr = (await q1(`SELECT COALESCE(SUM(monthly_fee_cents),0)::int AS v, COUNT(*)::int AS n FROM restaurants WHERE status='active' AND monthly_fee_cents > 0`));
    const collected = (await q1(`SELECT COALESCE(SUM(amount_cents),0)::int AS v FROM platform_invoices WHERE status='paid' AND to_char(paid_on,'YYYY-MM') = $1`, [ymNow])).v;
    const outst = await q1(`SELECT COALESCE(SUM(amount_cents),0)::int AS v, COALESCE(SUM(amount_cents) FILTER (WHERE due_on < CURRENT_DATE),0)::int AS od FROM platform_invoices WHERE status='issued'`);
    const active = (await q1(`SELECT COUNT(*)::int AS n FROM restaurants WHERE status='active'`)).n;
    // costs this month, spread: one-off in its month; monthly full; quarterly 1/3 per active month; yearly 1/12 (+ remainder cents on the first cycle months) -> compute with the same rule in plain JS
    const exps = (await db.query(`SELECT amount_cents, recurring, spent_on::text AS s FROM platform_expenses`)).rows;
    const [Y, M0] = [+ymNow.slice(0, 4), +ymNow.slice(5, 7) - 1];
    let costs = 0;
    for (const e of exps) {
      const [sy, sm] = [+e.s.slice(0, 4), +e.s.slice(5, 7) - 1], k = (Y * 12 + M0) - (sy * 12 + sm);
      const N = { none: 0, monthly: 1, quarterly: 3, yearly: 12 }[e.recurring];
      if (e.recurring === 'none') { if (k === 0) costs += e.amount_cents; continue; }
      if (k < 0) continue;
      costs += Math.floor(e.amount_cents / N) + ((k % N) < (e.amount_cents % N) ? 1 : 0);
    }
    const expectNow = { MRR: eur(mrr.v), 'Collected this month': eur(collected), Outstanding: eur(outst.v), 'Expenses this month': eur(costs), 'Net margin': eur(collected - costs) };

    const profiles = [[1440, 900, 'dark'], [1440, 900, 'light'], [390, 800, 'dark'], [390, 800, 'light'], [1024, 700, 'dark']];
    for (const [W, H, scheme] of profiles) {
      const T = `${W}/${scheme}`;
      const s = await open({ W, H, scheme, login: false }); const p = s.p;
      await login(p, ADMIN.user, ADMIN.pass);
      // ---------------- Home with the finance permission
      await go(p, 'dashboard'); await p.waitForTimeout(1500);
      const home = await p.evaluate(() => { const c = [...document.querySelectorAll('.pf-card')].find((x) => /Business/.test((x.querySelector('.pf-cardtitle') || {}).textContent || '')); const att = [...document.querySelectorAll('.pf-card')].find((x) => /Needs attention/.test((x.querySelector('.pf-cardtitle') || {}).textContent || '')); if (!c) return null;
        return { tiles: [...c.querySelectorAll('.pf-biz-t')].map((t) => [t.querySelector('.pf-biz-l').textContent, t.querySelector('.pf-biz-v').textContent]), spark: !!c.querySelector('svg'), link: !!c.querySelector('#pfBizOpen'), bizTop: Math.round(c.getBoundingClientRect().top), attTop: Math.round(att.getBoundingClientRect().top), bizLeft: Math.round(c.getBoundingClientRect().left), attLeft: Math.round(att.getBoundingClientRect().left), overflowX: document.scrollingElement.scrollWidth - innerWidth }; });
      ok(`${T}: Home shows the Business panel (4 tiles, sparkline, Open Finance link)`, !!home && home.tiles.length === 4 && home.spark && home.link, JSON.stringify(home && home.tiles));
      if (home) {
        const hv = Object.fromEntries(home.tiles);
        ok(`${T}: Home numbers match the database (MRR, collected, outstanding, margin)`, hv.MRR === expectNow.MRR && hv['Collected this month'] === expectNow['Collected this month'] && hv.Outstanding === expectNow.Outstanding && hv['Net margin'] === expectNow['Net margin'], JSON.stringify(hv) + ' vs ' + JSON.stringify(expectNow));
        ok(`${T}: the Business panel does not push "Needs attention" down on desktop (it sits beside it, or below when the screen is narrow; never above it)`, home.attTop <= home.bizTop || home.bizLeft > home.attLeft, `biz top ${home.bizTop}, attn top ${home.attTop} (Needs attention stays first)`);
        ok(`${T}: Home does not scroll sideways`, home.overflowX <= 0, 'overflowX ' + home.overflowX);
      }
      await s.shot(`fin-home-${W}-${scheme}`);
      // ---------------- Finance > Overview (default tab)
      await go(p, 'finance'); await p.waitForSelector('.pf-kpis-ov .pf-kpi', { timeout: 8000 }); await p.waitForTimeout(1200);
      const tab = await p.evaluate(() => (document.querySelector('.pf-tabs [aria-selected="true"]') || {}).textContent);
      ok(`${T}: Overview is the first and default tab`, tab === 'Overview' && (await p.evaluate(() => document.querySelector('.pf-tabs button').textContent)) === 'Overview');
      const t = await tiles(p);
      ok(`${T}: six KPI tiles`, t.length === 6, t.map((x) => x.title).join(' | '));
      for (const [title, exp] of Object.entries(expectNow)) { const x = t.find((y) => y.title === title); ok(`${T}: tile "${title}" equals the database figure ${exp}`, !!x && x.value === exp, x && x.value); }
      const pay = t.find((x) => x.title === 'Paying restaurants');
      ok(`${T}: Paying restaurants shows n of m`, pay && pay.value.replace(/\s+/g, ' ') === `${mrr.n} of ${active}`, pay && pay.value);
      ok(`${T}: Outstanding shows the overdue part in a warning colour`, await p.evaluate((od) => { const e = document.querySelector('.pf-kpi-warn .pf-overdue'); return !!e && e.textContent.includes(od); }, eur(outst.od)), eur(outst.od));
      ok(`${T}: tiles show change vs last month as arrow + percent`, t.some((x) => x.sub.some((s2) => /[\u25B2\u25BC]\s*[\d.]+%/.test(s2))), t.map((x) => x.sub.join('/')).join(' ; ').slice(0, 160));
      const lay = await p.evaluate(() => { const ts = [...document.querySelectorAll('.pf-kpis-ov .pf-kpi')].map((e) => Math.round(e.getBoundingClientRect().width)); return { ts, chart: !!document.querySelector('#pfOvChart svg'), bars: document.querySelectorAll('#pfOvChart rect.pf-bar-fill').length, lines: document.querySelectorAll('#pfOvChart polyline.pf-line').length, legend: document.querySelectorAll('#pfOvChart .pf-legend-i').length, hits: document.querySelectorAll('#pfOvChart .pf-hit').length, hbars: document.querySelectorAll('.pf-hbar').length, od: document.querySelectorAll('.pf-card .pf-minilist')[0] ? document.querySelectorAll('.pf-card .pf-minilist')[0].children.length : 0, up: document.querySelectorAll('.pf-card .pf-minilist').length, overflowX: document.scrollingElement.scrollWidth - innerWidth, pageY: document.scrollingElement.scrollHeight - innerHeight }; });
      ok(`${T}: tiles are content-sized, not stretched`, W < 768 || Math.max(...lay.ts) <= 320, lay.ts.join(','));
      ok(`${T}: chart has bars (collected), lines (expenses, margin), legend (3) and tooltips (12)`, lay.chart && lay.bars >= 6 && lay.lines === 2 && lay.legend === 3 && lay.hits === 12, JSON.stringify(lay));
      ok(`${T}: income by restaurant bars, overdue list (max 5) and upcoming list present`, lay.hbars >= 3 && lay.od >= 1 && lay.od <= 5 && lay.up === 2, `hbars ${lay.hbars}, overdue ${lay.od}`);
      ok(`${T}: no sideways scroll; on desktop the page itself does not scroll (content scrolls in its area)`, lay.overflowX <= 0 && (W < 768 || lay.pageY <= 0), `x ${lay.overflowX}, y ${lay.pageY}`);
      await s.shot(`fin-overview-${W}-${scheme}`);
      if (W === 1440 && scheme === 'dark') {
        // tooltip on a month
        await p.hover('#pfOvChart .pf-hit >> nth=11'); await p.waitForTimeout(250);
        ok(`${T}: tooltip appears on hover with the month's figures`, await p.evaluate(() => { const t = document.querySelector('.pf-tip'); return !!t && !t.hidden && /Collected: .*Expenses: .*Net margin:/.test(t.textContent); }));
        // spread vs when paid changes costs, never income; month selector re-renders the whole tab
        const before = await tiles(p);
        await p.click('#fmBasis button[data-v="cash"]'); await p.waitForTimeout(1200);
        const cash = await tiles(p);
        ok(`${T}: "When paid" changes the expenses tile but not income`, cash.find((x) => x.title === 'Collected this month').value === before.find((x) => x.title === 'Collected this month').value && cash.find((x) => x.title === 'Expenses this month').value !== before.find((x) => x.title === 'Expenses this month').value, cash.find((x) => x.title === 'Expenses this month').value + ' vs ' + before.find((x) => x.title === 'Expenses this month').value);
        await p.click('#fmBasis button[data-v="spread"]'); await p.waitForTimeout(1000);
        const prevMonth = await p.evaluate(() => { const o = [...document.querySelectorAll('#fmMonth option')].map((x) => x.value); return o[o.indexOf(document.getElementById('fmMonth').value) + 1]; });
        await p.selectOption('#fmMonth', prevMonth); await p.waitForTimeout(1300);
        ok(`${T}: month selector applies to the whole Overview`, (await p.evaluate(() => document.querySelector('.pf-kpis-ov').getAttribute('aria-label'))).length > 10 && (await tiles(p)).length === 6);
        await p.selectOption('#fmMonth', await p.evaluate(() => [...document.querySelectorAll('#fmMonth option')].map((x) => x.value).find((v) => v === new Date().toISOString().slice(0, 7))));
        await p.waitForTimeout(900);
        // existing tabs still work
        for (const [name, sel] of [['Restaurants', '#pfFinBody table, #pfFinBody .pf-row'], ['Invoices', '#pfFinBody table, #pfFinBody .pf-row'], ['Expenses', '#pfFinBody table, #pfFinBody .pf-row, #pfFinBody .pf-empty']]) {
          await p.click(`.pf-tabs button:has-text("${name}")`); await p.waitForTimeout(1100);
          ok(`${T}: the ${name} tab still works`, (await p.locator(sel).count()) > 0);
        }
        ok(`${T}: "Generate invoices" and "Add expense" actions are still there`, (await p.locator('#pfFinGen').count()) === 1 && (await p.locator('#pfFinAddExp').count()) === 1);
      }
      ok(`${T}: no console errors`, s.errs.length === 0, s.errs.join('|').slice(0, 200));
      await s.close();
    }

    // ---------------- support admin: no finance permission
    for (const [W, H] of [[1440, 900], [390, 800]]) {
      const s = await open({ W, H, login: false }); const p = s.p; await login(p, 'fin-helper', ADMIN.pass);
      await go(p, 'dashboard'); await p.waitForTimeout(1500);
      const has = await p.evaluate(() => [...document.querySelectorAll('.pf-card .pf-cardtitle')].some((x) => /Business/.test(x.textContent)));
      ok(`support ${W}: Home has no Business panel`, !has);
      const r = await p.evaluate(async () => { const tk = (window.PlatformAdmin && window.PlatformAdmin.token) || null; return tk; });
      await s.shot(`fin-home-support-${W}`); await s.close();
    }

    // ---------------- no fees set (and nothing else recorded): slim notice, tiles at zero, calm chart
    seed('--reset');
    await db.query(`UPDATE restaurants SET monthly_fee_cents = NULL, billing_start_date = NULL`); await db.query(`DELETE FROM platform_invoices`); await db.query(`DELETE FROM platform_expenses`);
    for (const [W, H, scheme] of [[1440, 900, 'dark'], [1440, 900, 'light'], [390, 800, 'dark']]) {
      const T = `${W}/${scheme} no fees`; const s = await open({ W, H, scheme, login: false }); const p = s.p; await login(p, ADMIN.user, ADMIN.pass);
      await go(p, 'finance'); await p.waitForSelector('.pf-kpis-ov .pf-kpi', { timeout: 8000 }); await p.waitForTimeout(1000);
      const t = await tiles(p);
      const d = await p.evaluate(() => ({ notice: (document.querySelector('.pf-notice') || {}).textContent || '', bigEmpty: !!document.querySelector('.pf-empty strong'), note: [...document.querySelectorAll('.pf-chart-note')].map((x) => x.textContent) }));
      ok(`${T}: slim notice strip "Set a monthly fee for each restaurant to see income" with a link`, /Set a monthly fee for each restaurant to see income\./.test(d.notice) && /Set monthly fees/.test(d.notice), d.notice.trim());
      ok(`${T}: no large empty card; tiles at zero; calm chart message`, !d.bigEmpty && t.length === 6 && t.filter((x) => x.title !== 'Paying restaurants').every((x) => x.value === eur(0)) && d.note.length >= 2, JSON.stringify(t.map((x) => x.value)));
      ok(`${T}: no console errors`, s.errs.length === 0, s.errs.join('|').slice(0, 200));
      await s.shot(`fin-overview-nofees-${W}-${scheme}`); await s.close();
    }
  } finally {
    seed(); await db.query(`DELETE FROM platform_admins WHERE username = 'fin-helper'`).catch(() => {}); await db.end(); await done();
  }
  console.log(`\n${total - fails}/${total} checks passed`); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
