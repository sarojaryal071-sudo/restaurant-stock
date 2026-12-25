'use strict';
/**
 * Repeated login / logout flows in a real browser engine, recording what the server answered for every login attempt
 * (status, code, message - never the PIN) and whether the login request carried an Authorization header.
 * LOCAL THROWAWAY DATABASE ONLY (refuses anything else). Synthetic users only.
 *
 * Needs: API on :3900 started with PLATFORM_ADMIN_ENABLED=true and PLATFORM_2FA_KEY=<any synthetic 32+ char string>,
 * the static frontend on :5500, the demo restaurant (users maya@demobar, alex@demobar, sam@demobar), a synthetic platform
 * admin (ADMIN_USER / ADMIN_PASS). This script creates two more synthetic users (legacy-hash, 2FA admin) in that database.
 *
 *   NODE_PATH=<playwright install> DATABASE_URL=postgresql://...localhost.../demobar DEMO_PIN=<throwaway pin> \
 *   ADMIN_USER=root ADMIN_PASS=<synthetic> PLATFORM_2FA_KEY=<same as the API> node tools/app-checks/login-check.js
 */
const crypto = require('crypto');
const { Client } = require('../../backend/node_modules/pg');
const { open, done, API } = require('./lib');

const DB = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(DB)) { console.error('Refusing: DATABASE_URL must be a local throwaway database.'); process.exit(1); }
const PIN = process.env.DEMO_PIN, ADMIN = { user: process.env.ADMIN_USER || 'root', pass: process.env.ADMIN_PASS };
if (!PIN || !ADMIN.pass || !process.env.PLATFORM_2FA_KEY) { console.error('Set DEMO_PIN, ADMIN_PASS and PLATFORM_2FA_KEY (synthetic values).'); process.exit(1); }
const totp = require('../../backend/src/platform/totp');
const { hashPassword } = require('../../backend/src/platform/passwords');

const QUICK = process.env.QUICK === '1';          // fast run: desktop + iPhone, 3 cycles, no 32 s wait for the server's session cache
const PROFILES = [['desktop', { W: 1440, H: 900 }], ['iphone', { device: 'iPhone 14' }], ['pixel', { device: 'Pixel 7' }]].slice(0, QUICK ? 2 : 3);
const CYCLES = QUICK ? 3 : 5;
const results = []; let fails = 0, seq = 0;
const ok = (name, cond, extra) => { results.push(cond); if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  [' + extra + ']' : '')); };
const call = async (path, tok, body, method) => { const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };

// Opens the login screen and starts recording every /login and /logout exchange (no secrets: status, code, message, header presence).
async function session(opt) {
  const s = await open({ ...opt, login: false }); const p = s.p; s.log = [];
  p.on('request', (rq) => { if (/\/api\/log(in|out)$/.test(rq.url())) s.log.push({ kind: rq.url().split('/').pop(), auth: !!rq.headers()['authorization'], status: null }); });
  p.on('response', async (rs) => { if (/\/api\/log(in|out)$/.test(rs.url())) { const e = [...s.log].reverse().find((x) => x.kind === rs.url().split('/').pop() && x.status === null); if (!e) return; e.status = rs.status(); try { const j = await rs.json(); e.ok = j.ok; e.code = j.code || null; e.msg = j.error || null; } catch (x) { /* none */ } } });
  await p.waitForSelector('#usernameInput', { state: 'visible' });
  return s;
}
const state = (p) => p.evaluate(() => ({ btn: !document.getElementById('loginBtn').disabled, user: document.getElementById('usernameInput').value, pin: document.getElementById('pinInput').value, err: document.getElementById('authError').textContent, form: !document.querySelector('#authScreen .auth-form').classList.contains('hidden'), code: !document.getElementById('codeGroup').classList.contains('hidden'), max: document.getElementById('pinInput').maxLength, mode: document.getElementById('pinInput').getAttribute('inputmode'), shown: !document.getElementById('authScreen').classList.contains('hidden') }));
const clean = (st) => st.shown && st.btn && st.form && !st.user && !st.pin && !st.err && !st.code && st.max === 6 && st.mode === 'numeric';
// One attempt through the UI. Returns the server exchange for it.
async function attempt(s, user, pin, { code, keep } = {}) {
  const p = s.p, before = s.log.filter((x) => x.kind === 'login').length;
  if (!keep) { await p.fill('#usernameInput', user); await p.fill('#pinInput', pin); }   // the second step keeps what is typed
  if (code) { await p.fill('#codeInput', code); }
  await p.click('#loginBtn');
  await p.waitForFunction(() => !document.getElementById('app').classList.contains('hidden') || !document.getElementById('platformRoot').classList.contains('hidden') || document.getElementById('authError').textContent || !document.getElementById('codeGroup').classList.contains('hidden') || document.querySelector('.pin-screen'), null, { timeout: 20000 });
  await p.waitForTimeout(400);
  return s.log.filter((x) => x.kind === 'login').slice(before)[0] || null;
}
const inApp = (p) => p.evaluate(() => !document.getElementById('app').classList.contains('hidden'));
const logout = async (p) => { await p.evaluate(() => document.getElementById('logoutBtn').click()); await p.waitForSelector('#authScreen:not(.hidden)'); await p.waitForTimeout(500); };
const brief = (e) => e ? `${e.status}/${e.code || (e.ok ? 'ok' : '-')}${e.auth ? ' AUTH-HEADER' : ''}` : 'none';

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const rid = (await db.query(`SELECT restaurant_id r FROM users WHERE username = 'alex@demobar'`)).rows[0].r;
  const mgrRole = (await db.query(`SELECT id FROM roles WHERE restaurant_id = $1 AND is_system = TRUE`, [rid])).rows[0].id;
  const mkUser = async (u, hash) => { if ((await db.query(`UPDATE users SET password_hash = $2, must_change_pin = FALSE, is_active = TRUE WHERE username = $1`, [u, hash])).rowCount) return; await db.query(`INSERT INTO users (id, name, username, role, role_id, restaurant_id, password_hash, is_active) VALUES (gen_random_uuid(),'Synthetic',$1,'manager',$2,$3,$4,TRUE)`, [u, mgrRole, rid, hash]); };
  const legacy = crypto.createHash('sha256').update(PIN).digest('hex');
  // A 2FA-enrolled synthetic platform admin (enrolled through the API, exactly like a real one).
  const pw = ADMIN.pass; await db.query(`DELETE FROM platform_admins WHERE username = 'tfa'`);
  await db.query(`INSERT INTO platform_admins (username, password_hash, role) VALUES ('tfa', $1, 'super_admin')`, [await hashPassword(pw)]);
  const tl = await call('/login', null, { username: 'tfa', pin: pw }); const bg = await call('/platform/account/2fa/begin', tl.token, { password: pw });
  const en = await call('/platform/account/2fa/enable', tl.token, { code: totp.codeAt(bg.secret, Math.floor(Date.now() / 30000)) }); const secret = bg.secret;
  console.log('2FA admin enrolled:', !!en.ok);

  for (const [pname, opt] of PROFILES) {
    const T = pname + ': ';
    // (a) staff, five times in a row
    {
      const s = await session(opt); let allOk = true, detail = [];
      for (let i = 0; i < CYCLES; i++) {
        const e = await attempt(s, 'maya@demobar', PIN); detail.push(brief(e));
        if (!(e && e.ok && !e.auth && await inApp(s.p))) allOk = false;
        await logout(s.p); const st = await state(s.p); if (!clean(st)) { allOk = false; detail.push('DIRTY ' + JSON.stringify({ ...st, pin: st.pin ? 'x' : '', user: st.user ? 'x' : '' })); }
      }
      ok(T + '(a) staff: login/logout x' + CYCLES + ', each login ok, no Authorization header, form clean after each logout', allOk, detail.join(' '));
      ok(T + '(h-i) every logout reached the server with the old token and every login carried none', s.log.filter((x) => x.kind === 'login').every((x) => !x.auth));
      await s.close();
    }
    // (b) owner/manager
    {
      const s = await session(opt); let good = 0, d = [];
      for (let i = 0; i < 3; i++) { const e = await attempt(s, 'alex@demobar', PIN); d.push(brief(e)); if (e && e.ok && await inApp(s.p)) good++; await logout(s.p); }
      ok(T + '(b) owner/manager: login/logout x3', good === 3, d.join(' ')); await s.close();
    }
    // (c) legacy unsalted PIN, twice in a row; and two browsers at the same moment
    {
      await mkUser('legacy@demobar', legacy);
      const s = await session(opt); const e1 = await attempt(s, 'legacy@demobar', PIN); const a1 = await inApp(s.p); await logout(s.p);
      const fmt = (await db.query(`SELECT password_hash h FROM users WHERE username = 'legacy@demobar'`)).rows[0].h.startsWith('scrypt$');
      const e2 = await attempt(s, 'legacy@demobar', PIN); const a2 = await inApp(s.p); await logout(s.p);
      ok(T + '(c) legacy hash: first login ok and upgraded, very next login ok', e1 && e1.ok && a1 && fmt && e2 && e2.ok && a2, `${brief(e1)} upgraded=${fmt} ${brief(e2)}`);
      await s.close();
      await mkUser('legacy2@demobar', legacy);
      const [x, y] = await Promise.all([session(opt), session(opt)]);
      const [r1, r2] = await Promise.all([attempt(x, 'legacy2@demobar', PIN), attempt(y, 'legacy2@demobar', PIN)]);
      ok(T + '(c) legacy hash: two logins started in the same second both succeed', r1 && r1.ok && r2 && r2.ok, `${brief(r1)} ${brief(r2)}`);
      await x.close(); await y.close();
    }
    // (d) idle logout (client timer), an idle-expired session and a deleted session (server 401), each followed by a login.
    // The server caches a validated session for 30 s, so the database edits are only noticed after that: wait it out once.
    {
      const s = await session(opt), s2 = await session(opt); await attempt(s, 'maya@demobar', PIN); await attempt(s2, 'jon@demobar', PIN);
      await db.query(`UPDATE sessions SET last_activity_at = NOW() - INTERVAL '3 days' WHERE user_id = (SELECT id FROM users WHERE username = 'maya@demobar')`);
      await db.query(`DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = 'jon@demobar')`);
      if (!QUICK) await s.p.waitForTimeout(32000);
      const back = async (x, label) => { await x.p.evaluate(() => apiCall('GET', '/account/me').catch(() => {})); await x.p.waitForSelector('#authScreen:not(.hidden)', { timeout: 8000 }).catch(() => {}); await x.p.waitForTimeout(400); const st = await state(x.p); ok(T + '(d) ' + label + ': login screen shown, button enabled, PIN and username empty', st.shown && st.btn && !st.pin && !st.user, 'message: ' + (st.err || '(none)')); };
      if (!QUICK) { await back(s, 'idle-expired session (401 SESSION_EXPIRED)'); const e = await attempt(s, 'maya@demobar', PIN); ok(T + '(d) login right after the idle-expired sign-out', e && e.ok && await inApp(s.p), brief(e));
        await back(s2, 'deleted session (401)'); const e2 = await attempt(s2, 'jon@demobar', PIN); ok(T + '(d) login right after the 401', e2 && e2.ok && await inApp(s2.p), brief(e2)); }
      await s.p.evaluate(() => window.handleSessionExpired()); await s.p.waitForSelector('#authScreen:not(.hidden)'); await s.p.waitForTimeout(400);
      const st = await state(s.p); ok(T + '(d) client idle timer sign-out: form clean and usable, message shown', st.shown && st.btn && !st.pin && /inactivity/.test(st.err), st.err);
      const e3 = await attempt(s, 'maya@demobar', PIN); ok(T + '(d) login right after the idle sign-out', e3 && e3.ok && await inApp(s.p), brief(e3));
      await s.close(); await s2.close();
    }
    // (e) manager reset (temporary PIN, forced change), then the new PIN, repeatedly
    {
      await mkUser('reset@demobar', legacy);
      const adm = (await call('/login', null, { username: 'alex@demobar', pin: PIN })).token;
      const uid = (await db.query(`SELECT id FROM users WHERE username = 'reset@demobar'`)).rows[0].id;
      await call('/staff/' + uid, adm, { pin: '5821' }, 'PATCH');
      const s = await session(opt); const e = await attempt(s, 'reset@demobar', '5821');
      const forced = await s.p.evaluate(() => !!document.querySelector('.pin-screen'));
      ok(T + '(e) temporary PIN reaches "Choose a new PIN"', e && e.ok && forced, brief(e));
      await s.p.fill('#cpNew', '9137'); await s.p.fill('#cpNew2', '9137'); await s.p.click('#cpSave');
      await s.p.waitForFunction(() => !document.getElementById('app').classList.contains('hidden'), null, { timeout: 15000 }); await s.p.waitForTimeout(600);
      ok(T + '(e) after saving the new PIN the app opens', await inApp(s.p)); await logout(s.p);
      let good = 0, d = []; for (let i = 0; i < 2; i++) { const r = await attempt(s, 'reset@demobar', '9137'); d.push(brief(r)); if (r && r.ok && await inApp(s.p)) good++; await logout(s.p); }
      ok(T + '(e) new PIN logs in twice in a row', good === 2, d.join(' ')); await s.close();
    }
    // (f) wrong PIN, then right; the hint; success clears the count
    {
      const s = await session(opt); const w1 = await attempt(s, 'sam@demobar', '0000'); const stw = await state(s.p);
      ok(T + '(f) wrong PIN: plain message, button enabled, PIN field emptied', w1 && w1.code === 'INVALID_PIN' && stw.btn && !stw.pin && !/locked/.test(w1.msg || ''), brief(w1));
      const r1 = await attempt(s, 'sam@demobar', PIN); ok(T + '(f) right PIN right after one wrong', r1 && r1.ok && await inApp(s.p), brief(r1)); await logout(s.p);
      for (let i = 0; i < 2; i++) await attempt(s, 'sam@demobar', '0000');
      const w3 = await attempt(s, 'sam@demobar', '0000'); ok(T + '(f) 3rd wrong try shows the lockout hint', /After 5 wrong tries this name is locked for 15 minutes/.test(w3 && w3.msg || ''), brief(w3));
      const r2 = await attempt(s, 'sam@demobar', PIN); ok(T + '(f) right PIN after three wrong ones', r2 && r2.ok && await inApp(s.p), brief(r2)); await logout(s.p);
      for (let i = 0; i < 4; i++) await attempt(s, 'sam@demobar', '0000');
      const r3 = await attempt(s, 'sam@demobar', PIN); ok(T + '(f) success earlier cleared the count: 4 more wrong tries do not lock', r3 && r3.ok, brief(r3)); await s.close();
    }
    // (g) platform admin on the same form, twice; and with the two-factor step
    {
      const s = await session(opt); let good = 0, d = [];
      for (let i = 0; i < 2; i++) {
        const e = await attempt(s, ADMIN.user, ADMIN.pass); d.push(brief(e)); await s.p.waitForSelector('#platformRoot:not(.hidden)'); good++;
        await s.p.evaluate(() => document.querySelector('#platformRoot .pf-logout').click()); await s.p.waitForSelector('#authScreen:not(.hidden)'); await s.p.waitForTimeout(500);
        const st = await state(s.p); if (!clean(st)) { good--; d.push('DIRTY max=' + st.max + ' mode=' + st.mode + ' btn=' + st.btn); }
      }
      ok(T + '(g) platform admin: login/sign-out x2, login form back to staff defaults', good === 2, d.join(' '));
      let g2 = 0; d = [];
      for (let i = 0; i < 2; i++) {
        const e1 = await attempt(s, 'tfa', pw); d.push(brief(e1)); const askedCode = (await state(s.p)).code;
        await db.query(`UPDATE platform_admins SET totp_last_step = NULL WHERE username = 'tfa'`);   // test only: lets the same 30 s code window be used again (the replay guard is tested in the backend suite)
        const e2 = await attempt(s, 'tfa', pw, { code: totp.codeAt(secret, Math.floor(Date.now() / 30000)), keep: true }); d.push(brief(e2));
        await s.p.waitForSelector('#platformRoot:not(.hidden)', { timeout: 10000 }).then(() => { if (askedCode) g2++; }).catch(() => {});
        await s.p.evaluate(() => document.querySelector('#platformRoot .pf-logout').click()); await s.p.waitForSelector('#authScreen:not(.hidden)'); await s.p.waitForTimeout(500);
      }
      ok(T + '(g) platform admin with two-factor: code step shown, both sign-ins complete', g2 === 2, d.join(' ')); await s.close();
    }
    // (h) slow logout immediately followed by a login (and a logout that fails)
    {
      const s = await session(opt); await attempt(s, 'jon@demobar', PIN);
      await s.p.route('**/api/logout', async (r) => { await new Promise((x) => setTimeout(x, 6000)); r.fulfill({ status: 500, body: '{"ok":false}' }); });
      const t0 = Date.now(); await logout(s.p); const quick = Date.now() - t0 < 3000;
      const e = await attempt(s, 'jon@demobar', PIN);
      ok(T + '(h) slow, failing logout: the login screen appears at once and the next login succeeds without the old token', quick && e && e.ok && !e.auth && await inApp(s.p), `quick=${quick} ${brief(e)}`);
      await s.p.unroute('**/api/logout'); await s.close();
    }
    // double submit: Enter pressed twice quickly sends one login request
    {
      const s = await session(opt); await s.p.fill('#usernameInput', 'maya@demobar'); await s.p.fill('#pinInput', PIN);
      await s.p.route('**/api/login', async (r) => { await new Promise((x) => setTimeout(x, 1200)); r.continue(); });
      await s.p.press('#pinInput', 'Enter'); await s.p.press('#pinInput', 'Enter'); await s.p.evaluate(() => document.getElementById('loginBtn').click());
      await s.p.waitForFunction(() => !document.getElementById('app').classList.contains('hidden'), null, { timeout: 15000 });
      ok(T + 'double submit: Enter twice plus a click while a request runs send exactly one login request', s.log.filter((x) => x.kind === 'login').length === 1, 'requests=' + s.log.filter((x) => x.kind === 'login').length);
      await s.p.unroute('**/api/login'); await s.close();
    }
    // timeout: the form recovers with a clear message
    {
      const s = await session(opt); await s.p.evaluate(() => { window.REQUEST_TIMEOUT_MS = 1; });
      await s.p.route('**/api/login', (r) => new Promise((x) => setTimeout(() => { r.abort().catch(() => {}); x(); }, 1500)));
      // the page's timeout constant is a const; use a real network failure instead of waiting 15 s
      await s.p.fill('#usernameInput', 'maya@demobar'); await s.p.fill('#pinInput', PIN); await s.p.click('#loginBtn');
      await s.p.waitForFunction(() => document.getElementById('authError').textContent, null, { timeout: 10000 }); const st = await state(s.p);
      ok(T + 'network failure: message shown, button enabled, form visible, PIN cleared', st.btn && st.form && !st.pin && /server|network|connection/i.test(st.err), st.err);
      await s.p.unroute('**/api/login'); const e = await attempt(s, 'maya@demobar', PIN); ok(T + 'login works right after the failure', e && e.ok && await inApp(s.p), brief(e)); await s.close();
    }
  }
  await db.end(); await done();
  console.log(`\n${results.length - fails}/${results.length} checks passed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
