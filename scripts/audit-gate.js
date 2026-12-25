#!/usr/bin/env node
'use strict';
// CI gate: run `npm audit` in each package and fail on any HIGH or CRITICAL advisory that is not in .github/audit-allowlist.json.
// Usage: node scripts/audit-gate.js [dir ...]   (default: backend, repo root, tools/landing-screenshots)
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ALLOW = path.join(ROOT, '.github', 'audit-allowlist.json');

function allowedIds() {
  const j = JSON.parse(fs.readFileSync(ALLOW, 'utf8'));
  for (const a of j.accepted || []) if (!a.id || !a.package || !a.reason || !a.review) throw new Error('allowlist entry needs id, package, reason and review: ' + JSON.stringify(a));
  const now = new Date().toISOString().slice(0, 10);
  const expired = (j.accepted || []).filter((a) => a.review < now);
  return { ids: new Set((j.accepted || []).map((a) => a.id)), expired };
}
// Pure function (tested): which advisories fail the gate for an `npm audit --json` report.
function failing(report, ids) {
  const out = [];
  for (const [name, v] of Object.entries((report && report.vulnerabilities) || {})) {
    if (v.severity !== 'high' && v.severity !== 'critical') continue;
    const advisories = (v.via || []).filter((x) => typeof x === 'object');
    const urls = advisories.map((x) => String(x.url || '')); const gh = urls.map((u) => (u.match(/GHSA-[\w-]+/) || [])[0]).filter(Boolean);
    if (gh.length && gh.every((g) => ids.has(g))) continue;
    out.push({ name, severity: v.severity, ids: gh });
  }
  return out;
}
module.exports = { failing };

if (require.main === module) {
  const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ['backend', '.', 'tools/landing-screenshots'];
  const { ids, expired } = allowedIds();
  let bad = 0;
  for (const e of expired) { console.error(`allowlist entry ${e.id} (${e.package}) passed its review date ${e.review}`); bad++; }
  for (const d of dirs) {
    const cwd = path.join(ROOT, d);
    if (!fs.existsSync(path.join(cwd, 'package-lock.json'))) { console.log(`${d}: no lockfile, skipped`); continue; }
    const r = spawnSync('npm', ['audit', '--json'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    let report; try { report = JSON.parse(r.stdout); } catch (e) { console.error(`${d}: could not read npm audit output`); bad++; continue; }
    const f = failing(report, ids); const m = (report.metadata || {}).vulnerabilities || {};
    console.log(`${d}: critical ${m.critical || 0}, high ${m.high || 0}, moderate ${m.moderate || 0}, low ${m.low || 0}`);
    for (const x of f) { console.error(`  FAIL ${x.name} (${x.severity}) ${x.ids.join(', ')}`); bad++; }
  }
  if (bad) { console.error('npm audit gate failed'); process.exit(1); }
  console.log('npm audit gate passed (no high/critical advisories outside the allowlist)');
}
