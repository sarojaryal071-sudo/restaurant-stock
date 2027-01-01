'use strict';
/**
 * Repository guards: nothing sensitive can be committed, the secret scanner and the audit gate behave, and the CI / Dependabot
 * configuration keeps its safety properties.   node --test test/securityGuards.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const scanner = require('../../scripts/scan-secrets.js');
const gate = require('../../scripts/audit-gate.js');
const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' });
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('GD-1 .gitignore refuses env files, keys, dumps and node_modules at any depth (but keeps .env.example)', () => {
  const ignored = ['.env', 'backend/.env', '.env.local', '.env.production', 'prod.env', 'backend/staging.env', 'server.pem', 'a/b/private.key', 'db.dump', 'x/backup.pgdump', 'data.sql.gz',
    'dump-2026.sql', 'prod_dump.sql', 'backup-1.sql', 'node_modules/x/index.js', 'tools/landing-screenshots/node_modules/y.js', 'app.sqlite'];
  for (const f of ignored) assert.strictEqual(git('check-ignore', '-q', f).status, 0, f + ' is NOT ignored');
  for (const f of ['.env.example', 'backend/.env.example', 'backend/server.js', 'docs/security/security-review.md']) assert.notStrictEqual(git('check-ignore', '-q', f).status, 0, f + ' must not be ignored');
});

test('GD-2 nothing sensitive is tracked right now (env files, keys, dumps, node_modules, huge binaries)', () => {
  const files = git('ls-files', '-z').stdout.split('\0').filter(Boolean);
  const bad = files.filter((f) => scanner.badName(f));
  assert.deepStrictEqual(bad, []);
  // One named exception: the landing page walkthrough video (web copy, own cap of 10 MB). Nothing else may pass 2 MB.
  const VIDEO = 'frontend/lp/video/stock-counter-walkthrough.mp4';
  const big = files.filter((f) => f !== VIDEO && fs.statSync(path.join(ROOT, f)).size > 2 * 1024 * 1024);
  assert.deepStrictEqual(big, [], 'files over 2 MB are tracked: ' + big.join(', '));
  if (files.includes(VIDEO)) assert.ok(fs.statSync(path.join(ROOT, VIDEO)).size <= 10e6, 'the walkthrough video must stay <= 10 MB');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'scan-secrets.js'), '--all'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('GD-3 secret scanner: finds connection strings, keys, tokens and long random values (redacted); ignores placeholders and local throwaway DBs', () => {
  const hit = (t) => scanner.scanText('x.js', t).length;
  assert.strictEqual(hit('const u = "post' + 'gresql://app_user:Xk29sLq8vZpw3Rt@db.example-host.net/prod";'), 1);   // secret-scan:allow (synthetic test value)
  assert.strictEqual(hit('-----BEGIN RSA ' + 'PRIVATE KEY-----'), 1);   // secret-scan:allow (synthetic test value)
  assert.strictEqual(hit('const k = "AKIA' + 'ABCDEFGHIJKLMNOP";'), 1);   // secret-scan:allow (synthetic test value)
  assert.ok(hit('token: "ghp_' + 'a1B2c3D4e5'.repeat(4) + '"') >= 1);
  assert.strictEqual(hit('const apiKey = "' + 'q9Zr3KfX8vLm2PwT7yNb5HcJ4sD6gA1e' + '";'), 1);
  assert.strictEqual(hit('DATABASE_URL=postgresql://user:password@host:5432/db'), 0, 'placeholder');
  assert.strictEqual(hit('DATABASE_URL=postgresql://postgres:demo@localhost:55432/demobar'), 0, 'local throwaway');
  assert.strictEqual(hit('const password = "' + 'a'.repeat(40) + '";'), 0, 'low entropy filler');
  assert.strictEqual(hit('const x = "post' + 'gresql://u:Xk29sLq8vZpw3Rt@h/db"; // secret-scan:allow'), 0, 'explicit allow marker');
  const out = scanner.scanText('x.js', 'const u = "post' + 'gresql://app_user:Xk29sLq8vZpw3Rt@db.example-host.net/prod";')[0];   // secret-scan:allow (synthetic test value)
  assert.ok(!JSON.stringify(out).includes('Xk29sLq8vZpw3Rt'), 'the finding must be redacted');
});

test('GD-4 secret scanner on a diff looks at added lines and added file names only', () => {
  const diff = ['diff --git a/backend/.env b/backend/.env', '--- /dev/null', '+++ b/backend/.env', '@@ -0,0 +1,2 @@', '+DATABASE_URL=post' + 'gresql://neon_owner:Xk29sLq8vZpw3Rt@ep-cool-name.example-cloud.net/db', '+X=1',   // secret-scan:allow (synthetic test value)
    'diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -1,2 +1,2 @@', '-const old = "post' + 'gresql://u:Xk29sLq8vZpw3Rt@h.example.net/db";', '+const fine = 1;'].join('\n');   // secret-scan:allow (synthetic test value)
  const f = scanner.scanDiff(diff);
  assert.strictEqual(f.length, 1); assert.strictEqual(f[0].file, 'backend/.env'); assert.strictEqual(f[0].line, 1);
  assert.strictEqual(scanner.badName('backend/.env'), true); assert.strictEqual(scanner.badName('backend/.env.example'), false); assert.strictEqual(scanner.badName('x/prod.env'), true);
  assert.strictEqual(scanner.badName('db/backup.dump'), true); assert.strictEqual(scanner.badName('node_modules/a/b.js'), true); assert.strictEqual(scanner.badName('src/app.js'), false);
});

test('GD-5 audit gate fails on high/critical advisories that are not allowlisted, passes allowlisted and moderate ones', () => {
  const report = { vulnerabilities: {
    a: { severity: 'high', via: [{ url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc' }] },
    b: { severity: 'critical', via: [{ url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' }] },
    c: { severity: 'moderate', via: [{ url: 'https://github.com/advisories/GHSA-gggg-hhhh-iiii' }] },
    d: { severity: 'high', via: ['a'] } } };
  assert.deepStrictEqual(gate.failing(report, new Set()).map((x) => x.name).sort(), ['a', 'b', 'd']);
  assert.deepStrictEqual(gate.failing(report, new Set(['GHSA-aaaa-bbbb-cccc'])).map((x) => x.name).sort(), ['b', 'd']);
  const allow = JSON.parse(read('.github/audit-allowlist.json'));
  for (const a of allow.accepted) assert.ok(a.id && a.package && a.reason && a.review, 'allowlist entry needs id, package, reason, review');
});

test('GD-6 CI workflow: Postgres service, backend tests, audit gate, secret scan, least privilege, no repository secrets', () => {
  const y = read('.github/workflows/ci.yml');
  assert.match(y, /on:\s*\n\s+push:\s*\n\s+pull_request:/);
  assert.match(y, /image: postgres:\d+/); assert.match(y, /npm test/); assert.match(y, /scripts\/audit-gate\.js/); assert.match(y, /scripts\/scan-secrets\.js --range/);
  assert.match(y, /permissions:\s*\n\s+contents: read/);
  assert.ok(!/\$\{\{\s*secrets\./.test(y), 'the workflow must not use repository secrets');
  assert.ok(!/pull_request_target/.test(y), 'pull_request_target would run untrusted code with privileges');
});

test('GD-7 Dependabot covers backend, root and the screenshot tool weekly; SECURITY.md has a contact placeholder and a disclosure policy', () => {
  const d = read('.github/dependabot.yml');
  for (const dir of ['/backend', '/', '/tools/landing-screenshots']) assert.match(d, new RegExp('package-ecosystem: "npm"\\s*\\n\\s+directory: "' + dir.replace(/\//g, '\\/') + '"'));
  assert.strictEqual((d.match(/interval: "weekly"/g) || []).length >= 3, true);
  const s = read('SECURITY.md');
  assert.match(s, /security@example\.invalid/); assert.match(s, /placeholder/i); assert.match(s, /Reporting a vulnerability/); assert.match(s, /90 days/);
});
