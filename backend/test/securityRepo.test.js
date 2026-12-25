'use strict';
/**
 * Security: repository hygiene (working tree only; history is covered in docs/security/security-review.md).
 *   node --test test/securityRepo.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const tracked = () => execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

test('SEC-E1 no env files, dumps, keys or node_modules are tracked; .gitignore covers .env', () => {
  const bad = tracked().filter((f) => (/(^|\/)\.env(\.|$)/.test(f) && !/\.env\.example$/.test(f)) || /dump|\.pem$|\.key$|(^|\/)node_modules\//.test(f));
  assert.deepStrictEqual(bad, []);
  assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^\.env$/m);
});

test('SEC-E2 no real-looking credentials in tracked files (connection strings with passwords, private keys, API tokens)', () => {
  const PLACEHOLDER = /:\/\/(user|someuser|DBuser|stockrules|stockspeed|postgres|username)\b|localhost|127\.0\.0\.1|@host\b|@DBHost|@somehost|<[^>]*>/i;
  const hits = [];
  for (const f of tracked().filter((x) => !/\.(png|webp|jpg|ico|woff2|lock)$|package-lock/.test(x))) {
    let txt; try { txt = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { continue; }
    for (const m of txt.matchAll(/postgres(?:ql)?:\/\/[^\s'"`]+:[^\s'"`@]{4,}@[^\s'"`/]+/g)) if (!PLACEHOLDER.test(m[0])) hits.push(f + ' DB url');
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(txt)) hits.push(f + ' private key');
    if (/\b(ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{30,}|npg_[A-Za-z0-9]{10,})\b/.test(txt)) hits.push(f + ' token');
  }
  assert.deepStrictEqual(hits, []);
});

test('SEC-E3 the server never logs request bodies, tokens or PIN hashes', () => {
  const bad = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (!/node_modules|test|scripts/.test(e.name)) walk(p); } else if (/\.js$/.test(e.name)) {
      fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => { if (/console\.(log|error|warn|info)\(.*(req\.body|req\.headers|authorization|password_hash|\btoken\b\s*[,)]|inviteUrl|\.pin\b)/i.test(l)) bad.push(path.relative(ROOT, p) + ':' + (i + 1)); });
    }
  });
  walk(path.join(ROOT, 'backend'));
  assert.deepStrictEqual(bad, []);
});
