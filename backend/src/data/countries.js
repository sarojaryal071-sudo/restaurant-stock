'use strict';
// Static, reviewed ISO 3166 country data (see scripts/generate-countries.py). No network, no dependency.
const list = require('./countries.json');
const byCode = new Map(list.map((c) => [c.code, c]));
module.exports = { list, byCode, zonesOf: (code) => (byCode.get(String(code || '').toUpperCase()) || { zones: [] }).zones };
