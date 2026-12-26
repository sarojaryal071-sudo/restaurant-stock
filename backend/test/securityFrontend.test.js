'use strict';
/**
 * Security: static checks on the shipped frontend (app, admin console, landing). Fast, no database.
 *   node --test test/securityFrontend.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FE = path.join(__dirname, '..', '..', 'frontend');
const read = (f) => fs.readFileSync(path.join(FE, f), 'utf8');
const pages = ['app.html', 'index.html', 'privacy.html', 'terms.html', '404.html'];

test('SEC-D4 vercel.json sends the security headers on every path, with a CSP that allows no inline or eval scripts', () => {
  const cfg = JSON.parse(read('vercel.json'));
  const all = cfg.headers.find((h) => h.source === '/(.*)');
  assert.ok(all, 'catch-all header block');
  const get = (k) => (all.headers.find((h) => h.key === k) || {}).value || '';
  const csp = get('Content-Security-Policy');
  const script = (csp.match(/script-src([^;]*)/) || [])[1] || '';
  assert.ok(script, 'script-src present');
  assert.ok(!/unsafe-inline|unsafe-eval|\*|https?:\/\/(?!restaurant-stock-)/.test(script), 'script-src is strict: ' + script);
  for (const d of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "object-src 'none'", "form-action 'self'"]) assert.ok(csp.includes(d), d);
  assert.match(get('Strict-Transport-Security'), /max-age=\d{7,}/);
  assert.strictEqual(get('X-Content-Type-Options'), 'nosniff');
  assert.strictEqual(get('X-Frame-Options'), 'DENY');
  assert.ok(get('Referrer-Policy'));
  assert.ok(get('Permissions-Policy'));
});

test('SEC-G1 no inline scripts, inline event handlers or javascript: URLs in any page; no third-party resources', () => {
  for (const f of pages) {
    const html = read(f);
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/type="application\/ld\+json"/.test(m[1]));
    assert.strictEqual(inline.length, 0, f + ' has an inline script');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html.replace(/<script[\s\S]*?<\/script>/gi, '')), f + ' has an inline event handler');
    assert.ok(!/javascript:/i.test(html), f + ' has a javascript: URL');
    const ext = [...html.matchAll(/(?:src|href)=["'](https?:)?\/\/([^"'/]+)/gi)].map((m) => m[2]).filter((h) => !/^restaurant-stock-azure\.vercel\.app$/.test(h));
    assert.deepStrictEqual(ext, [], f + ' loads from a third party: ' + ext.join(','));
  }
  for (const f of ['css/styles.css', 'css/platform-admin.css', 'lp/css/landing.css']) {
    assert.ok(!/url\(\s*["']?https?:/i.test(read(f)) && !/@import\s+url\(\s*["']?https?:/i.test(read(f)), f + ' pulls a remote font/image');
  }
});

test('SEC-C8 escapeHtml neutralises tags AND both quote types (safe inside attributes)', () => {
  const src = read('js/utils.js');
  const fn = src.slice(src.indexOf('function escapeHtml'), src.indexOf('function cssEscape'));
  const el = { set textContent(v) { this._t = String(v); }, get innerHTML() { return this._t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); } };
  const ctx = { document: { createElement: () => Object.create(el) } };
  vm.runInNewContext(fn + ';this.escapeHtml = escapeHtml', ctx);
  const out = ctx.escapeHtml(`"'><img src=x onerror=1>&`);
  assert.ok(!/["'<>]/.test(out.replace(/&quot;|&#39;|&lt;|&gt;|&amp;/g, '')), out);
});

test('SEC-A10 the app sends the session token in the Authorization header, never in the URL', () => {
  const api = read('js/api.js');
  assert.ok(!/['"]token=/.test(api) && !/\?token/.test(api), 'token must not be put in a URL');
  assert.match(api, /Authorization['"]?\]?\s*[:=]\s*['"]Bearer/);
});

test('SEC-G2 there is no service worker that could cache authenticated API answers', () => {
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else files.push(p); });
  walk(FE);
  for (const f of files.filter((x) => /\.(js|html)$/.test(x))) assert.ok(!/serviceWorker\.register|navigator\.serviceWorker/.test(fs.readFileSync(f, 'utf8')), f);
});

test('SEC-G3 sign-out clears the token, permissions, restaurant snapshot and cached session data', () => {
  const auth = read('js/auth.js');
  const clear = auth.slice(auth.indexOf('function clearAuth'), auth.indexOf('window.showLogin'));
  for (const needle of ['delToken()', 'delStoredRestaurant()', 'clearPermissions()', "sc_cache_"]) assert.ok(clear.includes(needle), needle);
});
