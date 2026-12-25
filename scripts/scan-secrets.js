#!/usr/bin/env node
'use strict';
/**
 * Small secret scanner for CI and pre-commit use. Looks only at what a change ADDS (or at every tracked file with --all):
 *   - files that must never be committed (.env, private keys, database dumps, node_modules)
 *   - database connection strings with a password, private-key blocks, cloud/GitHub/Slack tokens
 *   - long random-looking values assigned to secret/token/password/key names
 * Findings are printed redacted. A line containing "secret-scan:allow" is skipped (use for synthetic test values).
 *
 *   node scripts/scan-secrets.js --range <base>..<head>   what a push / pull request adds
 *   node scripts/scan-secrets.js --staged                 what is staged
 *   node scripts/scan-secrets.js --all                    every tracked file as it is now
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

const BAD_FILE = [
  /(^|\/)\.env($|\.(?!example$))/, /\.env$/, /\.(pem|p12|pfx|jks|keystore)$/, /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /\.(dump|pgdump|sqlite|sqlite3)$/, /\.sql\.(gz|zip|bz2)$/, /(^|\/)node_modules\//, /(^|\/)credentials\.json$/, /(^|\/)backend_dump\./
];
const RULES = [
  { name: 'database URL with a password', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:@\/'"`]+:([^\s@\/'"`]+)@[^\s'"`]+/i, ok: (m) => isPlaceholder(m[1]) || /@(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(m[0]) },   // a throwaway local database is not a secret
  { name: 'private key block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{50,}\b/ },
  { name: 'Slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Stripe / API secret key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/ },
  { name: 'long random value assigned to a secret-like name', re: /\b[\w.-]*(?:secret|token|passwd|password|api[_-]?key|private[_-]?key|auth)[\w.-]*['"]?\s*[:=]\s*['"`]([A-Za-z0-9+\/=_\-]{32,})['"`]/i, ok: (m) => entropy(m[1]) < 3.6 || isPlaceholder(m[1]) }
];
const PLACEHOLDER = /^(?:password|pass|pw|secret|changeme|change[-_]?me|example|your[-_ ]?\w*|xxx+|\*+|<.*>|\$\{.*\}|\{\{.*\}\}|stockrules_pw|x{4,}|0+|\.\.\.+)$/i;
function isPlaceholder(v) { return PLACEHOLDER.test(v) || /^[<\[{$%]/.test(v) || /example|placeholder|dummy|synthetic/i.test(v); }
function entropy(s) { const f = {}; for (const c of s) f[c] = (f[c] || 0) + 1; return -Object.values(f).reduce((a, n) => a + (n / s.length) * Math.log2(n / s.length), 0); }
const redact = (s) => (s.length <= 8 ? '****' : s.slice(0, 3) + '****' + s.slice(-1) + ` (${s.length} chars)`);

function scanText(file, text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    if (line.includes('secret-scan:allow') || line.length > 4000) return;
    for (const r of RULES) {
      const m = r.re.exec(line); if (!m || (r.ok && r.ok(m))) continue;
      out.push({ file, line: i + 1, rule: r.name, sample: redact(m[1] || m[0]) });
    }
  });
  return out;
}
const badName = (f) => BAD_FILE.some((re) => re.test(f)) && !/\.env\.example$/.test(f);

function git(args) { const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); if (r.status !== 0) throw new Error('git ' + args.join(' ') + ': ' + r.stderr); return r.stdout; }

function scanDiff(diffText) {                          // unified diff -> findings for ADDED lines only
  const out = []; let file = null, ln = 0;
  for (const raw of diffText.split('\n')) {
    if (raw.startsWith('+++ ')) { file = raw.slice(4).replace(/^b\//, ''); if (file === '/dev/null') file = null; continue; }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw); if (h) { ln = Number(h[1]) - 1; continue; }
    if (raw.startsWith('+') && !raw.startsWith('+++')) { ln++; if (file) for (const f of scanText(file, raw.slice(1))) out.push({ ...f, line: ln }); }
    else if (!raw.startsWith('-')) ln++;
  }
  return out;
}
module.exports = { scanText, scanDiff, badName, redact };

if (require.main === module) {
  const mode = process.argv[2]; let findings = [];
  try {
    if (mode === '--all') {
      for (const f of git(['ls-files', '-z']).split('\0').filter(Boolean)) {
        if (badName(f)) { findings.push({ file: f, line: 0, rule: 'file that must not be committed', sample: path.basename(f) }); continue; }
        if (/\.(png|jpe?g|webp|gif|ico|woff2?|ttf|pdf|zip|gz|svg)$/i.test(f) || f.endsWith('package-lock.json')) continue;
        let t; try { t = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { continue; } findings.push(...scanText(f, t));
      }
    } else {
      const names = mode === '--staged' ? git(['diff', '--cached', '--name-only', '--diff-filter=AM', '-z']) : git(['diff', '--name-only', '--diff-filter=AM', '-z', process.argv[3] || 'HEAD~1..HEAD']);
      for (const f of names.split('\0').filter(Boolean)) if (badName(f)) findings.push({ file: f, line: 0, rule: 'file that must not be committed', sample: path.basename(f) });
      const diff = mode === '--staged' ? git(['diff', '--cached', '-U0']) : git(['diff', '-U0', process.argv[3] || 'HEAD~1..HEAD']);
      findings.push(...scanDiff(diff));
    }
  } catch (e) { console.error('scan could not run: ' + e.message); process.exit(2); }
  if (findings.length) { console.error('Possible secrets found (values redacted):'); for (const f of findings) console.error(`  ${f.file}${f.line ? ':' + f.line : ''}  ${f.rule}  ${f.sample}`); process.exit(1); }
  console.log('secret scan: nothing found');
}
