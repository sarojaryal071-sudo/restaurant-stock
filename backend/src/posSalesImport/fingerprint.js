const crypto = require('crypto');

// Content fingerprint of a sales report: restaurant + period + the sorted
// lines (normalised product name, quantity, report unit). Same report => same hash.
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const lineKey = (l) => `${norm(l.name)}|${(Number(l.quantity) || 0).toFixed(4)}|${norm(l.unit)}`;

// Period-independent part, so the preview can re-check when the user edits the period.
function lineHash(lines) {
  return crypto.createHash('sha256').update(lines.map(lineKey).sort().join('\n')).digest('hex');
}
function fingerprint(restaurantId, from, to, lineHashHex) {
  return crypto.createHash('sha256').update(`${restaurantId}|${from}|${to}|${lineHashHex}`).digest('hex');
}
function summary(lines) {
  return { count: lines.length, totalQty: Math.round(lines.reduce((a, l) => a + (Number(l.quantity) || 0), 0) * 10000) / 10000 };
}
module.exports = { lineHash, fingerprint, summary };
