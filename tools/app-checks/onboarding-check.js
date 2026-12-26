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
  const ctx = await browser.newContext({ viewport: { width: W, height: W < 768 ? 800 : 900 }, colorScheme: scheme, hasTouch: W < 768 });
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
      ok(`${T}: /app?signup=1 opens the wizard, login hidden`, await p.evaluate(() => document.getElementById('authScreen').classList.contains('hidden')));
      ok(`${T}: progress indicator "Step 1 of 4"`, /Step 1 of 4/.test(await p.textContent('.ob-progress-label')) && (await p.getAttribute('.ob-progress', 'aria-valuenow')) === '1');
      let l = await layout(p); ok(`${T}: step 1 no horizontal scroll, 44px targets, 16px inputs, buttons not stretched`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length && l.wideButtons === 0, JSON.stringify(l));
      // validation: empty Next stays and shows errors
      await p.click('.ob-actions .btn-gold'); ok(`${T}: empty step 1 is refused with messages`, (await p.locator('.ob-err:not(:empty)').count()) >= 2 && /Step 1/.test(await p.textContent('.ob-progress-label')));
      await p.fill('#obName', 'Pat Applicant'); await p.fill('#obEmail', 'not-an-email'); await p.click('.ob-actions .btn-gold');
      ok(`${T}: bad email refused`, /valid email/i.test(await p.textContent('.ob-err:not(:empty)')));
      await p.fill('#obEmail', email); await p.click('.ob-actions .btn-gold');
      await p.waitForSelector('#obVenue'); ok(`${T}: step 2`, /Step 2 of 4/.test(await p.textContent('.ob-progress-label')));
      await p.click('.ob-actions .btn-gold'); ok(`${T}: step 2 required fields enforced`, (await p.locator('.ob-err:not(:empty)').count()) >= 4);
      // Country first, searchable; currency and zone follow as read-only defaults.
      ok(`${T}: country is the first field of step 2`, (await p.locator('#obCountry').evaluate((e) => e.closest('form').querySelector('input,select') === e)));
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
      await p.fill('#obPosOther', 'Lightspeed'); await p.selectOption('#obPos', 'none');
      ok(`${T}: business ID field renamed`, /Business or tax ID \(optional\)/.test(await p.textContent('label[for=obBiz]')));
      ok(`${T}: English and metric notice`, /The app is in English and uses metric units \(ml, cl, kg\) for now\./.test(await p.textContent('.ob-langnote')));
      l = await layout(p); ok(`${T}: step 2 layout`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length, JSON.stringify(l));
      await p.screenshot({ path: __dirname + '/shots/intl-step2-' + W + '-' + scheme + '.png', fullPage: false });
      await p.click('.ob-actions .btn-ghost'); await p.waitForSelector('#obName'); ok(`${T}: Back keeps what was typed`, (await p.inputValue('#obEmail')) === email);
      await p.click('.ob-actions .btn-gold'); await p.waitForSelector('#obVenue'); ok(`${T}: step 2 keeps values`, (await p.inputValue('#obVenue')).startsWith('Obvenue'));
      await p.click('.ob-actions .btn-gold'); await p.waitForSelector('#obUser');
      await p.waitForFunction(() => document.getElementById('obUser').value.length > 2); const sug = await p.inputValue('#obUser');
      ok(`${T}: suggested username name@code`, /^pat@obvenue/.test(sug), sug);
      await p.fill('#obUser', user); await p.waitForFunction(() => /Available/.test(document.querySelector('.ob-userstate').textContent), null, { timeout: 5000 });
      ok(`${T}: availability shown`, true);
      await p.fill('#obPw', 'short'); await p.fill('#obPw2', 'short'); await p.click('.ob-actions .btn-gold'); ok(`${T}: short password refused`, /10 to 128/.test(await p.textContent('.ob-err:not(:empty)')));
      await p.fill('#obPw', PW); await p.fill('#obPw2', PW + 'x'); await p.click('.ob-actions .btn-gold'); ok(`${T}: mismatch refused`, /do not match/.test(await p.textContent('.ob-err:not(:empty)')));
      ok(`${T}: strength meter reacts`, (await p.getAttribute('.acc-meter', 'data-level')) !== '0');
      ok(`${T}: show/hide eye on the password`, (await p.locator('#obPw').evaluate((e) => !!e.closest('.pw-wrap'))));
      await p.fill('#obPw2', PW); l = await layout(p); ok(`${T}: step 3 layout`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length, JSON.stringify(l));
      await p.click('.ob-actions .btn-gold'); await p.waitForSelector('.ob-summary');
      ok(`${T}: review shows summary, never the password`, (await p.textContent('.ob-summary')).includes('Pat Applicant') && !(await p.textContent('#onboardingScreen')).includes(PW));
      ok(`${T}: password is not in any storage`, await p.evaluate((pw) => !JSON.stringify(Object.assign({}, localStorage, sessionStorage)).includes(pw), PW));
      await p.click('.ob-actions .btn-gold'); ok(`${T}: submit without accepting Terms is refused`, /accept the Terms/.test(await p.textContent('.ob-err:not(:empty)')));
      ok(`${T}: Terms and Privacy links`, (await p.locator('.ob-check a[href="/terms"]').count()) === 1 && (await p.locator('.ob-check a[href="/privacy"]').count()) === 1);
      l = await layout(p); ok(`${T}: step 4 layout`, !l.hscroll && !l.shortTargets.length && !l.smallInputs.length, JSON.stringify(l));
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
    await p.click('.ob-actions .btn-ghost'); await p.waitForSelector('#authScreen:not(.hidden)'); ok('Back to login from step 1', true);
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
