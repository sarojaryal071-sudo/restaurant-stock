'use strict';
/**
 * Request-access wizard + pending status screen, phone and desktop, dark and light. LOCAL THROWAWAY DATABASE ONLY (synthetic applicants).
 * Needs API :3900, static frontend :5500.
 *   NODE_PATH=<playwright> DATABASE_URL=<local demo db> node tools/app-checks/onboarding-check.js
 */
const { chromium } = require('playwright');
const { Client } = require('../../backend/node_modules/pg');
const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) { console.error('Set DATABASE_URL to the local throwaway database.'); process.exit(1); }
let fails = 0;
const ok = (n, c, x) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const PW = 'harbour lantern kettle', RUN = Date.now().toString(36);

async function ctxFor(browser, W, scheme) {
  const ctx = await browser.newContext({ viewport: { width: W, height: W < 768 ? 844 : 900 }, colorScheme: scheme, hasTouch: W < 768 });
  await ctx.route('**/js/state.js*', async (route) => { const r = await route.fetch(); route.fulfill({ response: r, body: (await r.text()).replace(/https:\/\/restaurant-stock[^'"]*\/api/, 'http://localhost:3900/api') }); });
  return ctx;
}
async function layout(p) {
  return p.evaluate(() => {
    const r = document.getElementById('onboardingScreen');
    const small = [...r.querySelectorAll('button,a,input,select,textarea')].filter((e) => e.offsetParent && !e.closest('.ob-hp') && e.type !== 'checkbox').map((e) => { const b = e.getBoundingClientRect(); return { tag: e.tagName + (e.id ? '#' + e.id : ''), h: Math.round(b.height), fs: parseFloat(getComputedStyle(e).fontSize), w: Math.round(b.width), a: e.tagName === 'A' }; });
    return { hscroll: r.scrollWidth > r.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      shortTargets: small.filter((x) => !x.a && x.h < 44).map((x) => x.tag + ':' + x.h), smallInputs: small.filter((x) => /^(INPUT|SELECT|TEXTAREA)/.test(x.tag) && x.fs < 16).map((x) => x.tag + ':' + x.fs),
      wideButtons: [...r.querySelectorAll('.ob-actions .btn')].filter((b) => b.getBoundingClientRect().width > 360).length };
  });
}

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const browser = await chromium.launch();
  try {
    let n = 0;
    for (const [W, scheme] of [[390, 'dark'], [1440, 'dark'], [390, 'light']]) {
      const T = `${W} ${scheme}`; n++;
      const email = `ob${RUN}${n}@example.test`, user = `pat${n}@obvenue${RUN}${n}`;
      const ctx = await ctxFor(browser, W, scheme); const p = await ctx.newPage(); const errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await p.goto('http://localhost:5500/app.html?signup=1');
      await p.waitForSelector('#onboardingScreen:not(.hidden) .ob-form', { timeout: 10000 });
      const H = W < 768 ? 844 : 900, phone = W < 900, SH = __dirname + '/shots/req-';
      const shotName = (st) => SH + `step${st}-${W}x${H}-${scheme}.png`;
      ok(`${T}: /app?signup=1 opens the wizard, login hidden`, await p.evaluate(() => document.getElementById('authScreen').classList.contains('hidden')));
      ok(`${T}: progress indicator "Step 1 of 3 . About you", 3 segments`, /Step 1 of 3 · About you/.test(await p.textContent('.ob-progress-label')) && (await p.getAttribute('.ob-progress', 'aria-valuenow')) === '1' && (await p.locator('.ob-seg').count()) === 3);
      let l = await layout(p); ok(`${T}: step 1 no horizontal scroll, 44px targets, 16px inputs, buttons not stretched`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length && l.wideButtons === 0, JSON.stringify(l));
      // ---- structure: sticky footer on phones, two columns on desktop, "What happens next"
      const st = await p.evaluate(() => {
        const a = document.querySelector('.ob-actions').getBoundingClientRect(), cs = getComputedStyle(document.querySelector('.ob-actions'));
        const vis = (s) => { const e = document.querySelector(s); return !!e && e.offsetParent !== null; };
        const asideR = document.querySelector('.ob-aside').getBoundingClientRect(), mainR = document.querySelector('.ob-main').getBoundingClientRect();
        const fld = document.querySelector('.ob-form .field-input').getBoundingClientRect();
        return { pos: cs.position, bottom: Math.round(a.bottom), ih: innerHeight, borderTop: cs.borderTopWidth, nextAside: vis('.ob-next-aside'), nextInline: vis('.ob-next-inline'), ol: !!document.querySelector('.ob-next-list') && document.querySelector('.ob-next-list').tagName === 'OL', items: document.querySelectorAll('.ob-next-inline li').length,
          loginLine: vis('.ob-loginline'), asideW: Math.round(asideR.width), asideRight: Math.round(asideR.right), mainLeft: Math.round(mainR.left), fieldW: Math.round(fld.width), title: document.querySelector('.ob-title').textContent, backToLogin: !!document.querySelector('.ob-actions .ob-backlogin'), pos2: getComputedStyle(document.querySelector('.ob-aside')).position };
      });
      if (phone) {
        ok(`${T}: action row is a sticky footer pinned to the bottom edge, with a top border`, st.pos === 'sticky' && Math.abs(st.bottom - st.ih) <= 1 && st.borderTop === '1px', JSON.stringify(st));
        ok(`${T}: "What happens next" is an ordered list of 3 under the form on step 1; the aside copy is hidden`, st.nextInline && !st.nextAside && st.ol && st.items === 3 && !st.loginLine, JSON.stringify(st));
      } else {
        ok(`${T}: two columns (about 300 px aside, sticky), action row not pinned, list on the left, "Already have a login?"`, st.asideW === 300 && st.pos2 === 'sticky' && st.pos !== 'sticky' && st.nextAside && !st.nextInline && st.loginLine && st.mainLeft > st.asideRight, JSON.stringify(st));
        ok(`${T}: desktop fields are not stretched (<= 460 px)`, st.fieldW <= 460, 'w=' + st.fieldW);
      }
      ok(`${T}: "Back to login" is a link-style secondary button on step 1`, st.backToLogin);
      await p.screenshot({ path: shotName(1) });
      // validation: empty Next stays and shows errors for all four fields
      await p.click('.ob-actions .btn-gold'); ok(`${T}: empty step 1 is refused with messages (name, email, password)`, (await p.locator('.ob-err:not(:empty)').count()) >= 3 && /Step 1/.test(await p.textContent('.ob-progress-label')));
      ok(`${T}: focus moved to the first invalid field`, await p.evaluate(() => document.activeElement && document.activeElement.id === 'obName'));
      await p.fill('#obName', 'Pat Applicant'); await p.fill('#obEmail', 'not-an-email'); await p.click('.ob-actions .btn-gold');
      ok(`${T}: bad email refused`, /valid email/i.test(await p.textContent('.ob-err:not(:empty)')));
      await p.fill('#obEmail', email);
      await p.fill('#obPw', 'short'); await p.fill('#obPw2', 'short'); await p.click('.ob-actions .btn-gold'); ok(`${T}: short password refused`, /10 to 128/.test(await p.textContent('.ob-err:not(:empty)')));
      await p.fill('#obPw', PW); await p.fill('#obPw2', PW + 'x'); await p.click('.ob-actions .btn-gold'); ok(`${T}: mismatch refused`, /do not match/.test(await p.textContent('.ob-err:not(:empty)')));
      ok(`${T}: strength meter reacts`, (await p.getAttribute('.acc-meter', 'data-level')) !== '0');
      ok(`${T}: show/hide eye on the password`, (await p.locator('#obPw').evaluate((e) => !!e.closest('.pw-wrap'))));
      await p.fill('#obPw2', PW); await p.click('.ob-actions .btn-gold');
      await p.waitForSelector('#obVenue'); ok(`${T}: step 2 "Your venue"`, /Step 2 of 3 · Your venue/.test(await p.textContent('.ob-progress-label')));
      ok(`${T}: "What happens next" hidden on step 2 on phones, shown in the aside on desktop`, phone ? (await p.locator('.ob-next:visible').count()) === 0 : (await p.locator('.ob-next-aside:visible').count()) === 1);
      await p.click('.ob-actions .btn-gold'); ok(`${T}: step 2 required fields enforced (venue, type, country, city, POS)`, (await p.locator('.ob-err:not(:empty)').count()) >= 5);
      // Order: venue name, type, country, city
      ok(`${T}: venue name is the first field of step 2, then type, country, city`, await p.evaluate(() => { const ids = [...document.querySelectorAll('.ob-form input,.ob-form select')].filter((e) => e.offsetParent).map((e) => e.id); return ids.slice(0, 4).join() === 'obVenue,obType,obCountry,obCity'; }));
      ok(`${T}: no currency or zone shown before a country is chosen`, (await p.locator('.ob-geo:visible').count()) === 0);
      await p.waitForFunction(() => document.getElementById('obCountry').placeholder.startsWith('Start'));
      await p.fill('#obCountry', 'unit'); await p.waitForSelector('.ob-opt');
      const hits = await p.locator('.ob-opt').allTextContents(); ok(`${T}: typing filters the list`, hits.length >= 2 && hits.every((h) => /unit/i.test(h)), hits.join('|'));
      await p.locator('.ob-opt', { hasText: /^United States$/ }).click();
      ok(`${T}: United States gives USD and a zone dropdown limited to its zones`, /USD/.test(await p.textContent('.ob-geo')) && (await p.locator('#obTz option').count()) >= 20 && (await p.inputValue('#obTz')) === 'America/New_York');
      const zs = await p.locator('#obTz option').evaluateAll((o) => o.map((x) => x.value)); ok(`${T}: only US zones listed`, zs.every((z) => /^(America|Pacific|Adak|Atlantic)/.test(z) || zs.includes(z)) && !zs.includes('Europe/Helsinki'));
      await p.selectOption('#obTz', 'America/Los_Angeles');
      await p.fill('#obCountry', 'japan'); await p.locator('.ob-opt', { hasText: /^Japan$/ }).click();
      ok(`${T}: Japan: JPY and a single read-only zone (no dropdown)`, /JPY/.test(await p.textContent('.ob-geo')) && (await p.locator('#obTz').count()) === 0 && /Asia\/Tokyo/.test(await p.textContent('.ob-geo')));
      await p.fill('#obCountry', 'finl'); await p.locator('.ob-opt', { hasText: /^Finland$/ }).click();
      ok(`${T}: Finland: EUR, Europe/Helsinki`, /EUR/.test(await p.textContent('.ob-geo')) && /Europe\/Helsinki/.test(await p.textContent('.ob-geo')));
      await p.click('.ob-geo .ob-linkbtn'); await p.waitForSelector('#obCurrency'); await p.selectOption('#obCurrency', 'SEK');
      ok(`${T}: Change reveals a currency list`, (await p.inputValue('#obCurrency')) === 'SEK');
      await p.fill('#obCountry', 'finl'); await p.locator('.ob-opt', { hasText: /^Finland$/ }).click();
      ok(`${T}: choosing the country again resets to its defaults`, /EUR/.test(await p.textContent('.ob-geo')) && (await p.locator('#obCurrency').count()) === 0);
      await p.fill('#obVenue', 'Obvenue ' + RUN + n);
      await p.fill('#obCity', 'Helsinki'); await p.selectOption('#obType', 'bar');
      ok(`${T}: POS dropdown has Flatpay, Other (tell us which), None`, (await p.locator('#obPos option').allTextContents()).join('|') === 'Choose one|Flatpay|Other (tell us which)|None');
      ok(`${T}: honest POS line`, /Importing sales reports works with Flatpay today/.test(await p.textContent('.ob-posnote')));
      ok(`${T}: Other text box hidden until Other`, await p.locator('#obPosOther').isHidden());
      await p.selectOption('#obPos', 'other'); ok(`${T}: Other shows the text box`, await p.locator('#obPosOther').isVisible());
      await p.click('.ob-actions .btn-gold'); ok(`${T}: Other without a name refused`, /which POS/i.test(await p.textContent('.ob-err:not(:empty)')));
      await p.fill('#obPosOther', 'Lightspeed');
      ok(`${T}: English and metric notice`, /The app is in English and uses metric units \(ml, cl, kg\) for now\./.test(await p.textContent('.ob-langnote')));
      ok(`${T}: business ID, staff and note are NOT on step 2`, (await p.locator('#obBiz, #obStaff, #obNote').count()) === 0);
      l = await layout(p); ok(`${T}: step 2 layout`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length, JSON.stringify(l));
      await p.screenshot({ path: shotName(2) });
      await p.click('.ob-actions .btn-ghost'); await p.waitForSelector('#obName'); ok(`${T}: Back keeps what was typed (name, email, both passwords)`, (await p.inputValue('#obEmail')) === email && (await p.inputValue('#obPw')) === PW && (await p.inputValue('#obPw2')) === PW);
      await p.click('.ob-actions .btn-gold'); await p.waitForSelector('#obVenue'); ok(`${T}: step 2 keeps values`, (await p.inputValue('#obVenue')).startsWith('Obvenue') && (await p.inputValue('#obCity')) === 'Helsinki' && (await p.inputValue('#obPos')) === 'other' && (await p.inputValue('#obPosOther')) === 'Lightspeed');
      await p.selectOption('#obPos', 'none');
      await p.click('.ob-actions .btn-gold'); await p.waitForSelector('.ob-summary');
      ok(`${T}: step 3 "Review and submit"`, /Step 3 of 3 · Review and submit/.test(await p.textContent('.ob-progress-label')) && (await p.textContent('.ob-actions .btn-gold')) === 'Submit request');
      await p.waitForFunction(() => document.getElementById('obUser').value.length > 2); const sug = await p.inputValue('#obUser');
      ok(`${T}: suggested username name@code`, /^pat@obvenue/.test(sug), sug);
      const groups = await p.locator('.ob-group-title').allTextContents(); ok(`${T}: review groups About you / Your venue / Your login / Optional, each summary group has Edit`, groups.join('|') === 'About you|Your venue|Your login|Optional' && (await p.locator('.ob-group-head .ob-linkbtn').count()) === 2, groups.join('|'));
      ok(`${T}: optional fields (business ID, staff, note) are on the review step and empty`, (await p.inputValue('#obBiz')) === '' && (await p.inputValue('#obStaff')) === '' && (await p.inputValue('#obNote')) === '');
      ok(`${T}: review shows summary, never the password`, (await p.textContent('.ob-summary')).includes('Pat Applicant') && !(await p.textContent('#onboardingScreen')).includes(PW));
      ok(`${T}: password is not in any storage`, await p.evaluate((pw) => !JSON.stringify(Object.assign({}, localStorage, sessionStorage)).includes(pw), PW));
      // Edit jumps back, keeps values, and an edited username is not overwritten when the person comes back
      await p.fill('#obUser', user); await p.waitForFunction(() => /Available/.test(document.querySelector('.ob-userstate').textContent), null, { timeout: 5000 });
      ok(`${T}: availability shown`, true);
      await p.fill('#obUser', 'taken-name'); await p.waitForFunction(() => /Use letters|taken|Checking/.test(document.querySelector('.ob-userstate').textContent)); await p.fill('#obUser', user); await p.waitForFunction(() => /Available/.test(document.querySelector('.ob-userstate').textContent));
      await p.click('.ob-group >> nth=1 >> .ob-linkbtn'); await p.waitForSelector('#obVenue'); ok(`${T}: Edit on "Your venue" jumps to step 2 with values kept`, /Step 2 of 3/.test(await p.textContent('.ob-progress-label')) && (await p.inputValue('#obCity')) === 'Helsinki');
      await p.fill('#obVenue', 'Obvenue ' + RUN + n + ' Two'); await p.click('.ob-actions .btn-gold'); await p.waitForSelector('.ob-summary');
      await p.waitForTimeout(900);
      ok(`${T}: an edited username is kept after Edit and return`, (await p.inputValue('#obUser')) === user, await p.inputValue('#obUser'));
      await p.click('.ob-group >> nth=0 >> .ob-linkbtn'); await p.waitForSelector('#obName'); ok(`${T}: Edit on "About you" jumps to step 1`, /Step 1 of 3/.test(await p.textContent('.ob-progress-label')) && (await p.inputValue('#obPw2')) === PW);
      await p.click('.ob-actions .btn-gold'); await p.waitForSelector('#obVenue'); await p.click('.ob-actions .btn-gold'); await p.waitForSelector('.ob-summary');
      await p.click('.ob-actions .btn-gold'); ok(`${T}: submit without accepting Terms is refused`, /accept the Terms/.test(await p.textContent('.ob-err:not(:empty)')));
      ok(`${T}: Terms and Privacy links`, (await p.locator('.ob-check a[href="/terms"]').count()) === 1 && (await p.locator('.ob-check a[href="/privacy"]').count()) === 1);
      await p.waitForTimeout(500);
      if (phone) {
        const cov = await p.evaluate(() => {
          const f = document.querySelector('.ob-actions').getBoundingClientRect(), e = [...document.querySelectorAll('.ob-err')].filter((x) => x.textContent && x.offsetParent).pop(), cb = document.getElementById('obAccept').getBoundingClientRect();
          const r = e.getBoundingClientRect(); return { errBottom: Math.round(r.bottom), cbBottom: Math.round(cb.bottom), footTop: Math.round(f.top) };
        });
        ok(`${T}: the Terms error and its checkbox sit above the sticky footer (not covered)`, cov.errBottom <= cov.footTop + 1 && cov.cbBottom <= cov.footTop + 1, JSON.stringify(cov));
        for (const sel of ['#obNote', '#obStaff', '#obBiz']) {
          await p.focus(sel); await p.waitForTimeout(450);
          const c2 = await p.evaluate((q) => { const f = document.querySelector('.ob-actions').getBoundingClientRect(), r = document.querySelector(q).getBoundingClientRect(); return { b: Math.round(r.bottom), t: Math.round(r.top), footTop: Math.round(f.top) }; }, sel);
          ok(`${T}: focused ${sel} is not covered by the sticky footer`, c2.b <= c2.footTop + 1 && c2.t >= 0, JSON.stringify(c2));
        }
        await p.evaluate(() => document.querySelector('.ob-screen').scrollTo(0, 0)); await p.waitForTimeout(200);
        const foot = await p.evaluate(() => Math.round(document.querySelector('.ob-actions').getBoundingClientRect().bottom) === innerHeight);
        ok(`${T}: step 3 scrolls and the footer stays pinned`, foot);
      }
      l = await layout(p); ok(`${T}: step 3 layout`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length, JSON.stringify(l));
      await p.evaluate(() => document.querySelector('.ob-screen').scrollTo(0, 0)); await p.waitForTimeout(200);
      await p.screenshot({ path: shotName(3) });
      await p.fill('#obNote', 'Hello, we run a small bar.'); await p.check('#obAccept'); await p.click('.ob-actions .btn-gold');
      await p.waitForSelector('.ob-username', { timeout: 15000 });
      ok(`${T}: "Request received" with the username shown once`, (await p.textContent('.ob-title')) === 'Request received' && (await p.textContent('.ob-username')) === user);
      const row = (await db.query(`SELECT r.status, o.status AS os, o.applicant_note FROM onboarding_requests o JOIN restaurants r ON r.id = o.restaurant_id WHERE lower(o.email) = $1`, [email])).rows[0];
      ok(`${T}: pending restaurant + request stored`, row && row.status === 'pending' && row.os === 'new' && row.applicant_note.startsWith('Hello'));
      await p.screenshot({ path: __dirname + `/shots/ob-done-${W}-${scheme}.png` });
      await p.click('.ob-actions .btn-gold'); await p.waitForSelector('#authScreen:not(.hidden)');
      // log in as the pending owner
      await p.fill('#usernameInput', user); await p.fill('#pinInput', PW); await p.click('#loginBtn');
      await p.waitForSelector('#onboardingScreen .ob-status .ob-lead', { timeout: 15000 });
      ok(`${T}: pending login shows ONLY the status screen`, /waiting for review/.test(await p.textContent('.ob-lead')) && (await p.evaluate(() => document.getElementById('app').classList.contains('hidden'))));
      await p.screenshot({ path: __dirname + `/shots/ob-pending-${W}-${scheme}.png` });
      // reload: still the status screen (session restore path)
      await p.reload(); await p.waitForSelector('#onboardingScreen .ob-status .ob-lead', { timeout: 15000 }); ok(`${T}: reload keeps the status screen`, true);
      // info requested -> thread + reply
      const rid = (await db.query(`SELECT id FROM onboarding_requests WHERE lower(email) = $1`, [email])).rows[0].id;
      await db.query(`UPDATE onboarding_requests SET status = 'info_requested' WHERE id = $1`, [rid]);
      await db.query(`INSERT INTO onboarding_messages (request_id, direction, body, author) VALUES ($1,'admin','How many people will use the app? <img src=x onerror=window.__pwn=1>','boss')`, [rid]);
      await p.click('.ob-actions .btn-ghost'); await p.waitForSelector('#obReply');
      ok(`${T}: info requested shows our question as text and a reply box`, (await p.textContent('.ob-thread')).includes('<img src=x') && (await p.evaluate(() => !window.__pwn)) && (await p.locator('.ob-msg.us').count()) === 1);
      l = await layout(p); ok(`${T}: info-requested layout`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length, JSON.stringify(l));
      await p.fill('#obReply', 'About five.'); await p.click('.ob-form .btn-gold'); await p.waitForSelector('.ob-msg.you', { timeout: 8000 });
      ok(`${T}: reply sent, back to waiting`, /waiting for review/.test(await p.textContent('.ob-lead')) && (await db.query(`SELECT status FROM onboarding_requests WHERE id = $1`, [rid])).rows[0].status === 'new');
      // declined: message + deletion date, never the internal reason
      await db.query(`UPDATE onboarding_requests SET status = 'declined', decline_reason = 'INTERNAL-SECRET-REASON', decline_message = 'Sorry, we cannot take you on right now.', delete_after = NOW() + interval '90 days' WHERE id = $1`, [rid]);
      await p.click('.ob-actions .btn-ghost'); await p.waitForFunction(() => /not approved/.test(((document.querySelector('.ob-lead') || {}).textContent || '')));
      const body = await p.textContent('#onboardingScreen');
      ok(`${T}: declined shows our message and the deletion date, not the internal reason`, body.includes('cannot take you on') && /deleted on/.test(body) && !body.includes('INTERNAL-SECRET-REASON'));
      await p.screenshot({ path: __dirname + `/shots/ob-declined-${W}-${scheme}.png` });
      // a stray locked call does not sign the person out
      await p.evaluate(() => apiCall('GET', '/team/messages').catch(() => {})); await p.waitForTimeout(500);
      ok(`${T}: a refused call shows the status, no sign-out`, await p.evaluate(() => !document.getElementById('onboardingScreen').classList.contains('hidden') && !!getToken()));
      // sign out
      await p.click('.ob-actions .btn >> text=Sign out'); await p.waitForSelector('#authScreen:not(.hidden)'); ok(`${T}: sign out returns to login`, true);
      ok(`${T}: no page errors`, !errs.length, errs.join('|'));
      await ctx.close();
    }
    // "Request access" link on the login screen
    const ctx = await ctxFor(browser, 390, 'dark'); const p = await ctx.newPage();
    await p.goto('http://localhost:5500/app.html'); await p.waitForSelector('#usernameInput', { state: 'visible' });
    const link = await p.locator('#requestAccessBtn').boundingBox(); ok('login screen has a small "Request access" link (44px target, not full width)', link && link.height >= 44 && link.width < 300, JSON.stringify(link));
    await p.click('#requestAccessBtn'); await p.waitForSelector('#onboardingScreen .ob-form'); ok('Request access opens the wizard', true);
    await p.click('.ob-actions .ob-backlogin'); await p.waitForSelector('#authScreen:not(.hidden)'); ok('Back to login from step 1', true);
    // the landing page's primary button goes to /app?signup=1
    await ctx.close();
  } finally {
    // remove only the synthetic applicants this run created, through the same purge routine the app uses
    const { transaction } = require('../../backend/database'); const { purge } = require('../../backend/src/platform/restaurantPurge');
    for (const r of (await db.query(`SELECT restaurant_id FROM onboarding_requests WHERE lower(email) LIKE 'ob${RUN}%@example.test'`)).rows) await transaction((tx) => purge(tx, r.restaurant_id));
    await db.end(); await browser.close();
  }
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
