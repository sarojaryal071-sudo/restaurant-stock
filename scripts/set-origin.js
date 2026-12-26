#!/usr/bin/env node
'use strict';
// Rewrite the public origin of the landing / static files: node scripts/set-origin.js https://mydomain.com
// Safe to run twice. Verify afterwards with: node scripts/check-origin.js
const fs = require('fs');
const path = require('path');
const FE = path.resolve(__dirname, '../frontend');
const FILES = ['index.html', 'privacy.html', 'terms.html', 'sitemap.xml', 'robots.txt', '.well-known/security.txt'];
const CONFIG = 'lp/config.js';
const RE = /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/i;

function currentOrigin() {
  const m = /CANONICAL_ORIGIN:\s*'([^']*)'/.exec(fs.readFileSync(path.join(FE, CONFIG), 'utf8'));
  return m ? m[1] : null;
}
function main() {
  const next = process.argv[2];
  if (!next || process.argv.length > 3 || !RE.test(next)) {
    console.error('Usage: node scripts/set-origin.js https://mydomain.com\n(https only, no path, no trailing slash, no query)');
    process.exit(1);
  }
  const old = currentOrigin();
  if (!old) { console.error('CANONICAL_ORIGIN not found in frontend/' + CONFIG); process.exit(1); }
  let changed = 0;
  for (const f of [CONFIG, ...FILES]) {
    const p = path.join(FE, f), s = fs.readFileSync(p, 'utf8');
    const t = s.split(old).join(next);
    if (t !== s) { fs.writeFileSync(p, t); changed++; console.log('updated ' + path.join('frontend', f)); }
  }
  console.log(changed ? `Origin ${old} -> ${next} in ${changed} file(s).` : `Origin is already ${next}; nothing to do.`);
}
if (require.main === module) main();
