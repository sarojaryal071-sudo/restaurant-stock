'use strict';
// Cache-busting: appends ?v=<content hash> to every local css/js reference in
// frontend/app.html (and the landing page), so browsers (and static-host CDNs) fetch changed files.
// Run `node scripts/stamp-assets.js` after any frontend change.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..', 'frontend');
// app.html: css/ and js/ files. index.html (public landing page): lp/css, lp/js and lp/config.js.
const targets = [
  { file: 'app.html', re: /(href|src)="((?:css|js)\/[^"?]+)(?:\?v=[^"]*)?"/g },
  { file: 'index.html', re: /(href|src)="((?:\/)?lp\/(?:css|js)\/[^"?]+|(?:\/)?lp\/config\.js)(?:\?v=[^"]*)?"/g },
  { file: 'privacy.html', re: /(href|src)="((?:\/)?lp\/(?:css|js)\/[^"?]+|(?:\/)?lp\/config\.js)(?:\?v=[^"]*)?"/g },
  { file: 'terms.html', re: /(href|src)="((?:\/)?lp\/(?:css|js)\/[^"?]+|(?:\/)?lp\/config\.js)(?:\?v=[^"]*)?"/g }
];
for (const t of targets) {
  const pagePath = path.join(root, t.file);
  if (!fs.existsSync(pagePath)) continue;
  let html = fs.readFileSync(pagePath, 'utf8');
  html = html.replace(t.re, (m, attr, file) => {
    const full = path.join(root, file.replace(/^\//, ''));
    if (!fs.existsSync(full)) return m;
    const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex').slice(0, 8);
    return `${attr}="${file}?v=${hash}"`;
  });
  fs.writeFileSync(pagePath, html);
  console.log(`Asset versions updated in frontend/${t.file}`);
}

// Landing page domain: CANONICAL_ORIGIN in frontend/lp/config.js is copied into the canonical and og tags, sitemap.xml and robots.txt.
const cfgMatch = fs.readFileSync(path.join(root, 'lp', 'config.js'), 'utf8').match(/CANONICAL_ORIGIN:\s*'([^']*)'/);
if (cfgMatch && cfgMatch[1]) {
  const origin = cfgMatch[1].replace(/\/$/, '');
  const swap = (file, fn) => { const f = path.join(root, file); if (!fs.existsSync(f)) return; const a = fs.readFileSync(f, 'utf8'), b = fn(a); if (a !== b) fs.writeFileSync(f, b); };
  swap('index.html', h => h.replace(/(rel="canonical" href=")[^"]*/, `$1${origin}/`).replace(/(property="og:url" content=")[^"]*/, `$1${origin}/`).replace(/(property="og:image" content=")[^"]*/, `$1${origin}/lp/img/og-image.png`).replace(/(name="twitter:image" content=")[^"]*/, `$1${origin}/lp/img/og-image.png`));
  for (const pg of ['privacy', 'terms']) swap(pg + '.html', h => h.replace(/(rel="canonical" href=")[^"]*/, `$1${origin}/${pg}`));
  swap('sitemap.xml', x => x.replace(/<loc>[^<]*<\/loc>/, `<loc>${origin}/</loc>`));
  swap('robots.txt', x => x.replace(/Sitemap:.*/, `Sitemap: ${origin}/sitemap.xml`));
}
