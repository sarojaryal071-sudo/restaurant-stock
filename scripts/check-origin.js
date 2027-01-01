#!/usr/bin/env node
'use strict';
// Fails if a static file uses an origin other than lp/config.js CANONICAL_ORIGIN, if a canonical / og / twitter / sitemap /
// robots / security.txt URL contains a placeholder ("example"), or if the og:image file is missing or not 1200x630.
const fs = require('fs');
const path = require('path');
const FE = path.resolve(__dirname, '../frontend');
const FILES = ['index.html', 'privacy.html', 'terms.html', 'sitemap.xml', 'robots.txt', '.well-known/security.txt'];
const problems = [];
const cfg = fs.readFileSync(path.join(FE, 'lp/config.js'), 'utf8');
const m = /CANONICAL_ORIGIN:\s*'([^']*)'/.exec(cfg);
const origin = m && m[1];
if (!origin || !/^https:\/\/[^/\s]+$/.test(origin)) problems.push('lp/config.js: CANONICAL_ORIGIN missing or not a bare https origin: ' + origin);
if (origin && /example|localhost|invalid/i.test(origin)) problems.push('lp/config.js: CANONICAL_ORIGIN looks like a placeholder: ' + origin);
let ogImage = null;
for (const f of FILES) {
  const s = fs.readFileSync(path.join(FE, f), 'utf8');
  s.split('\n').forEach((line, i) => {
    const isMeta = /rel=["']canonical["']|property=["']og:|name=["']twitter:|<loc>|^Sitemap:|^Canonical:/i.test(line);
    for (const u of line.match(/https?:\/\/[^\s"'<>)]+/g) || []) {
      const o = (/^https?:\/\/[^/]+/.exec(u) || [''])[0];
      if (/schema\.org|w3\.org|developers\.facebook/.test(o)) continue;
      if (isMeta && /example/i.test(u)) problems.push(`${f}:${i + 1}: placeholder in ${u}`);
      if (isMeta && origin && o !== origin) problems.push(`${f}:${i + 1}: origin ${o} differs from CANONICAL_ORIGIN ${origin}`);
      if (/property=["']og:image["']/i.test(line)) ogImage = u;
    }
  });
}
// JSON-LD blocks (structured data): must parse, and every absolute URL in them must use the canonical origin.
{
  const html = fs.readFileSync(path.join(FE, 'index.html'), 'utf8');
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  blocks.forEach((b, n) => {
    let data; try { data = JSON.parse(b[1]); } catch (e) { problems.push(`index.html: JSON-LD block ${n + 1} is not valid JSON`); return; }
    const walk = (v, key) => {
      if (typeof v === 'string') { if (/^https?:\/\//.test(v)) { const o = (/^https?:\/\/[^/]+/.exec(v) || [''])[0]; if (!/schema\.org$/.test(o) && origin && o !== origin) problems.push(`index.html: JSON-LD ${key} uses origin ${o}, expected ${origin}`); } }
      else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], k);
    };
    walk(data, '$');
  });
}
if (!ogImage) problems.push('index.html: no og:image');
else {
  const rel = ogImage.replace(origin || '', '').replace(/^\//, '');
  const p = path.join(FE, rel);
  if (!fs.existsSync(p)) problems.push('og:image file not found: frontend/' + rel);
  else {
    const b = fs.readFileSync(p);
    const png = b.length > 24 && b.toString('latin1', 1, 4) === 'PNG';
    const w = png ? b.readUInt32BE(16) : 0, h = png ? b.readUInt32BE(20) : 0;
    if (w !== 1200 || h !== 630) problems.push(`og:image is ${w}x${h}, expected 1200x630`);
    else console.log(`og:image ${ogImage} -> frontend/${rel} (${w}x${h}) ok`);
  }
}
if (problems.length) { console.error('Origin check FAILED:\n - ' + problems.join('\n - ')); process.exit(1); }
console.log(`Origin check passed: ${FILES.length} static files use ${origin}.`);
