'use strict';
// Cache-busting: appends ?v=<content hash> to every local css/js reference in
// frontend/index.html, so browsers (and static-host CDNs) fetch changed files.
// Run `node scripts/stamp-assets.js` after any frontend change.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..', 'frontend');
const indexPath = path.join(root, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');

html = html.replace(/(href|src)="((?:css|js)\/[^"?]+)(?:\?v=[^"]*)?"/g, (m, attr, file) => {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) return m;
  const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex').slice(0, 8);
  return `${attr}="${file}?v=${hash}"`;
});

fs.writeFileSync(indexPath, html);
console.log('Asset versions updated in frontend/index.html');
