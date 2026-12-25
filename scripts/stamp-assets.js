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
  { file: 'index.html', re: /(href|src)="((?:\/)?lp\/(?:css|js)\/[^"?]+|(?:\/)?lp\/config\.js)(?:\?v=[^"]*)?"/g }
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
