'use strict';
/**
 * Show / hide eye on password-type fields: behaviour, layout (360 / 390 / 1440 px, dark and light), keyboard focus on phones.
 * LOCAL THROWAWAY DATABASE ONLY; synthetic users; the typed PIN in screenshots is the fake value 1357.
 * Needs the API on :3900, the static frontend on :5500 and the demo restaurant (see login-check.js).
 *   NODE_PATH=<playwright> DATABASE_URL=postgresql://...localhost.../demobar DEMO_PIN=<throwaway pin> ADMIN_PASS=<synthetic> node tools/app-checks/pweye-check.js
 */
const { Client } = require('../../backend/node_modules/pg');
const { open, done } = require('./lib');
if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(process.env.DATABASE_URL || '')) { console.error('Refusing: DATABASE_URL must be a local throwaway database.'); process.exit(1); }
const PIN = process.env.DEMO_PIN, ADMIN = { user: process.env.ADMIN_USER || 'root', pass: process.env.ADMIN_PASS };
if (!PIN || !ADMIN.pass) { console.error('Set DEMO_PIN and ADMIN_PASS (synthetic values).'); process.exit(1); }
const results = []; let fails = 0;
const ok = (name, cond, extra) => { results.push(cond); if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
const info = (p, sel) => p.evaluate((s) => { const i = document.querySelector(s); if (!i) return null; const w = i.closest('.pw-wrap'), b = w && w.querySelector('.pw-eye'); if (!b) return { eye: false }; const ib = i.getBoundingClientRect(), bb = b.getBoundingClientRect(); const cs = getComputedStyle(i); return { eye: true, type: i.type, label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), focused: document.activeElement === i, btnW: Math.round(bb.width), btnH: Math.round(bb.height), inside: bb.left >= ib.left && bb.right <= ib.right + 0.5 && Math.abs((bb.top + bb.bottom) / 2 - (ib.top + ib.bottom) / 2) < 1.5, padR: parseFloat(cs.paddingRight), selS: i.selectionStart, selE: i.selectionEnd, w: Math.round(ib.width), hscroll: document.documentElement.scrollWidth > innerWidth }; }, sel);
const eyeSel = (sel) => sel + ' ~ .pw-eye';
const SIZES = [['360', { W: 360, H: 740 }], ['390', { W: 390, H: 844 }], ['1440', { W: 1440, H: 900 }]];
const TOUCH = [['iphone', { device: 'iPhone 14' }], ['pixel', { device: 'Pixel 7' }]];   // real touch emulation: taps, on-screen keyboard behaviour

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); await db.end();
  for (const [sz, opt] of [...SIZES, ...TOUCH]) for (const scheme of (opt.device ? ['dark'] : ['dark', 'light'])) {
    const tag = `${sz}/${scheme}: `, touch = !!opt.device;
    const s = await open({ ...opt, scheme, login: false }); const p = s.p; 
    await p.waitForSelector('#usernameInput', { state: 'visible' });
    // ---- login form
    await p.fill('#usernameInput', 'maya@demobar'); await p.fill('#pinInput', '1357'); await p.focus('#pinInput');
    let a = await info(p, '#pinInput');
    ok(tag + 'login PIN: eye present, hidden by default, label "Show PIN", 44 px target inside the field', a.eye && a.type === 'password' && a.label === 'Show PIN' && a.pressed === 'false' && a.btnW >= 44 && a.btnH >= 44 && a.inside, JSON.stringify({ w: a.btnW, h: a.btnH, inside: a.inside }));
    ok(tag + 'login PIN: text never runs under the eye (right padding >= 44)', a.padR >= 44 && !a.hscroll, 'padR ' + a.padR);
    await p.evaluate(() => { const i = document.getElementById('pinInput'); i.setSelectionRange(2, 2); });
    await s.shot(`pweye-${sz}-${scheme}-hidden`);
    if (touch) await p.tap('#pinInput ~ .pw-eye'); else await p.click('#pinInput ~ .pw-eye');
    a = await info(p, '#pinInput');
    ok(tag + 'tap shows the PIN: type text, label "Hide PIN", aria-pressed true', a.type === 'text' && a.label === 'Hide PIN' && a.pressed === 'true');
    ok(tag + 'toggle keeps the value, the caret and the focus (keyboard stays open)', a.focused && a.selS === 2 && a.selE === 2 && await p.evaluate(() => document.getElementById('pinInput').value === '1357'), `caret ${a.selS}, focused ${a.focused}`);
    await s.shot(`pweye-${sz}-${scheme}-visible`);
    if (touch) await p.tap('#pinInput ~ .pw-eye'); else await p.click('#pinInput ~ .pw-eye');
    a = await info(p, '#pinInput'); ok(tag + 'toggling twice returns to hidden', a.type === 'password' && a.label === 'Show PIN' && a.focused);
    // keyboard operable: Tab to the button, Space toggles
    if (!touch) { await p.focus('#pinInput'); await p.keyboard.press('Tab'); await p.keyboard.press('Space'); a = await info(p, '#pinInput');
      ok(tag + 'keyboard: Tab to the eye and Space toggles it', a.type === 'text'); await p.keyboard.press('Space'); }
    // hides again after a failed submit and on showLogin()
    await p.click('#pinInput ~ .pw-eye').catch(() => {}); await p.fill('#pinInput', '0000'); await p.click('#loginBtn'); await p.waitForFunction(() => document.getElementById('authError').textContent);
    a = await info(p, '#pinInput'); ok(tag + 'hidden again after the form is submitted', a.type === 'password');
    await p.click('#pinInput ~ .pw-eye'); await p.evaluate(() => showLogin()); a = await info(p, '#pinInput');
    ok(tag + 'showLogin() puts the field back to hidden and empty', a.type === 'password' && await p.evaluate(() => document.getElementById('pinInput').value === ''));
    // blur for more than a few seconds
    await p.fill('#pinInput', '1357'); await p.click('#pinInput ~ .pw-eye'); await p.focus('#usernameInput'); await p.waitForTimeout(4800); a = await info(p, '#pinInput');
    ok(tag + 'hidden again after the field has lost focus for a few seconds', a.type === 'password');
    // platform admin password on the same field: label says password
    await p.fill('#usernameInput', ADMIN.user); a = await info(p, '#pinInput'); ok(tag + 'admin sign-in: same field says "Show password"', a.label === 'Show password', a.label);
    // authenticator code field is not masked and has no eye
    ok(tag + 'authenticator code field has no eye', await p.evaluate(() => !document.getElementById('codeInput').closest('.pw-wrap')));
    // ---- signed in as staff: change-PIN form, add/edit staff modals
    await p.fill('#usernameInput', 'alex@demobar'); await p.fill('#pinInput', PIN); await p.click('#loginBtn'); await p.waitForSelector('#app:not(.hidden)'); await p.waitForTimeout(800);
    await p.evaluate(() => switchPage('account')); await p.waitForTimeout(700);
    const acc = await p.evaluate(() => [...document.querySelectorAll('#pageAccount input[type="password"], #pageAccount input[data-pw-eye]')].map((i) => !!i.closest('.pw-wrap')));
    ok(tag + 'My account change-PIN: eye on every PIN field (' + acc.length + ')', acc.length === 3 && acc.every(Boolean));
    await p.evaluate(() => switchPage('settings')); await p.waitForTimeout(500);
    const stf = await p.evaluate(() => ['staffAddPin', 'staffEditPin'].map((id) => { const i = document.getElementById(id) || document.querySelector('#' + id); return i ? !!i.closest('.pw-wrap') : null; }));
    const addPin = await p.evaluate(() => [...document.querySelectorAll('#app input[type="password"], #app input[data-pw-eye]')].map((i) => !!i.closest('.pw-wrap')));
    ok(tag + 'every password input in the app has an eye (' + addPin.length + ' fields)', addPin.length >= 2 && addPin.every(Boolean), JSON.stringify(stf));
    await s.close();
  }
  // ---- forced PIN change screen and the platform admin forms (desktop and phone)
  for (const [sz, opt] of [['390', SIZES[1][1]], ['1440', SIZES[2][1]]]) {
    const s = await open({ ...opt, login: false }); const p = s.p;
    const dbc = new Client({ connectionString: process.env.DATABASE_URL }); await dbc.connect();
    const uid = (await dbc.query(`SELECT id FROM users WHERE username = 'jon@demobar'`)).rows[0].id;
    const alex = (await (await fetch('http://localhost:3900/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'alex@demobar', pin: PIN }) })).json()).token;
    await fetch('http://localhost:3900/api/staff/' + uid, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + alex }, body: JSON.stringify({ pin: '5821' }) });
    await dbc.end();
    await p.waitForSelector('#usernameInput', { state: 'visible' }); await p.fill('#usernameInput', 'jon@demobar'); await p.fill('#pinInput', '5821'); await p.click('#loginBtn'); await p.waitForSelector('.pin-screen'); await p.waitForTimeout(500);
    const cp = await p.evaluate(() => [...document.querySelectorAll('.pin-screen input')].map((i) => !!i.closest('.pw-wrap')));
    ok(`${sz}: "Choose a new PIN": eye on all fields (${cp.length})`, cp.length === 2 && cp.every(Boolean));
    await p.fill('#cpNew', '1357'); await p.click('#cpNew ~ .pw-eye'); await s.shot(`pweye-${sz}-newpin-visible`);
    ok(`${sz}: "Choose a new PIN": only the toggled field shows`, await p.evaluate(() => document.getElementById('cpNew').type === 'text' && document.getElementById('cpNew2').type === 'password'));
    // finish (so the demo user is usable again) with a different synthetic PIN, then restore the original
    await p.fill('#cpNew', '9137'); await p.fill('#cpNew2', '9137'); await p.click('#cpSave'); await p.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
    await s.close();
  }
  const dbr = new Client({ connectionString: process.env.DATABASE_URL }); await dbr.connect();
  await dbr.query(`UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE username = 'maya@demobar'), must_change_pin = FALSE WHERE username = 'jon@demobar'`); await dbr.end();   // same synthetic PIN as the other demo staff
  for (const [sz, opt] of [['390', SIZES[1][1]], ['1440', SIZES[2][1]]]) for (const scheme of ['dark', 'light']) {
    const s = await open({ ...opt, scheme, login: false }); const p = s.p;
    await p.waitForSelector('#usernameInput', { state: 'visible' }); await p.fill('#usernameInput', ADMIN.user); await p.fill('#pinInput', ADMIN.pass); await p.click('#loginBtn'); await p.waitForSelector('#platformRoot:not(.hidden)'); await p.waitForTimeout(1000);
    await p.evaluate(() => window.PlatformAdmin.go('settings')); await p.waitForTimeout(800);
    await p.evaluate(() => { const b = [...document.querySelectorAll('#platformRoot button')].find((e) => e.textContent.trim() === 'My account'); if (b) b.click(); }); await p.waitForTimeout(800);
    const f = await p.evaluate(() => ['pwCur', 'pwNew', 'pwNew2'].map((id) => { const i = document.getElementById(id); return i ? !!i.closest('.pw-wrap') : null; }));
    ok(`admin ${sz}/${scheme}: change password form: eye on all three fields`, f.every((x) => x === true), JSON.stringify(f));
    if (scheme === 'dark') { await p.fill('#pwNew', 'a fake new password'); await p.click('#pwNew ~ .pw-eye'); await s.shot(`pweye-admin-${sz}-visible`); }
    ok(`admin ${sz}/${scheme}: no horizontal scroll`, !(await info(p, '#pwNew')).hscroll);
    await s.close();
  }
  await done();
  console.log(`\n${results.length - fails}/${results.length} checks passed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
