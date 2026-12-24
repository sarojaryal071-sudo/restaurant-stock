'use strict';
// Matches POS product names to items / recipes. Pure functions: no database, nothing restaurant-specific.
// A name = its WORD SET (order, case, accents and punctuation ignored) + an optional SIZE (e.g. 12 cl).
// Matching is exact on both; anything fuzzier is only ever a SUGGESTION the user must confirm.

const TO_ML = { ml: 1, cl: 10, dl: 100, l: 1000, oz: 29.5735 };
const SIZE_RE = /(?<![0-9.,])(\d+(?:[.,]\d+)?)\s*(ml|cl|dl|l|oz)(?![\p{L}\p{N}])/giu;

const clean = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// A size in the units the app stores for serving sizes: ml, cl or L (dl and oz are converted).
function toStoredSize(amount, unit) {
  const ml = amount * TO_ML[unit];
  if (unit === 'ml' || unit === 'oz') return { amount: Math.round(ml * 100) / 100, unit: 'ml', ml };
  if (unit === 'l') return { amount, unit: 'L', ml };
  return { amount: Math.round(ml / 10 * 100) / 100, unit: 'cl', ml };   // cl, dl
}

function normalise(name, opts = {}) {
  const ignore = new Set((opts.ignoreWords || []).map(w => clean(w).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter(Boolean));
  let text = clean(name);
  let size = null;
  text = text.replace(SIZE_RE, (m, num, unit) => {
    if (!size) size = toStoredSize(parseFloat(num.replace(',', '.')), unit);
    return ' ';
  });
  const words = Array.from(new Set(text.replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(w => w && !ignore.has(w)))).sort();
  return { words, size };
}

const sameWords = (a, b) => a.length === b.length && a.every((w, i) => w === b[i]);
const sameSize = (a, b) => (!a && !b) || (!!a && !!b && Math.abs(a.ml - b.ml) < 0.01);
const sizeOfVolume = (v, u) => {
  const unit = String(u || '').toLowerCase();
  return v > 0 && TO_ML[unit] ? toStoredSize(Number(v), unit) : null;
};

// catalog: { items: [{ id, name, salesNames: [{ name, salesVolume, salesVolumeUnit }], usedSizes?: [size] }],
//            recipes: [{ id, name }] }
// opts:    { ignoreWords: [], readSizeFromName: true }
function match(posName, catalog, opts = {}) {
  const readSize = opts.readSizeFromName !== false;
  const pos = normalise(posName, opts);
  const out = { status: 'none', size: pos.size ? { amount: pos.size.amount, unit: pos.size.unit } : null, suggestions: [] };
  if (!pos.words.length) return out;

  const tiers = [
    // 1) the item's saved sales names
    () => (catalog.items || []).flatMap(it => (it.salesNames || []).filter(sn => {
      const n = normalise(sn.name, opts);
      const eff = n.size || sizeOfVolume(sn.salesVolume, sn.salesVolumeUnit);
      return sameWords(n.words, pos.words) && sameSize(pos.size, eff);
    }).map(sn => ({ type: 'item', id: it.id, name: it.name, via: 'salesName', sn }))),
    // 2) the item name (a size in the POS name is read as the serving size when the item name has none)
    () => (catalog.items || []).filter(it => {
      const n = normalise(it.name, opts);
      if (!sameWords(n.words, pos.words)) return false;
      return sameSize(pos.size, n.size) || (readSize && !!pos.size && !n.size);
    }).map(it => ({ type: 'item', id: it.id, name: it.name, via: pos.size && !normalise(it.name, opts).size ? 'sizeFromName' : 'itemName', it })),
    // 3) the recipe name
    () => (catalog.recipes || []).filter(r => {
      const n = normalise(r.name, opts);
      return sameWords(n.words, pos.words) && sameSize(pos.size, n.size);
    }).map(r => ({ type: 'recipe', id: r.id, name: r.name, via: 'recipeName' }))
  ];

  for (const tier of tiers) {
    const hits = tier();
    const ids = new Set(hits.map(h => h.type + ':' + h.id));
    if (ids.size === 1) {
      const h = hits[0];
      out.status = 'matched'; out.via = h.via; out.type = h.type;
      if (h.type === 'item') out.itemId = h.id; else out.recipeId = h.id;
      out.name = h.name;
      if (h.via === 'salesName') {
        out.servingSize = h.sn.salesVolume ? { amount: Number(h.sn.salesVolume), unit: h.sn.salesVolumeUnit } : (pos.size ? out.size : null);
      } else if (h.via === 'sizeFromName') {
        out.servingSize = out.size;
        const known = (h.it.usedSizes || []).some(s => sameSize(pos.size, sizeOfVolume(s.amount, s.unit)));
        out.newSize = !known;
      }
      return out;
    }
    if (ids.size > 1) {
      out.status = 'ambiguous';
      out.candidates = Array.from(ids).map(k => hits.find(h => h.type + ':' + h.id === k)).map(h => ({ type: h.type, id: h.id, name: h.name }));
      return out;
    }
  }
  out.suggestions = suggest(pos, catalog, opts);
  return out;
}

// Up to 3 candidates (never applied automatically): names whose words are all inside the POS words first, then by overlap.
function suggest(pos, catalog, opts = {}) {
  const cands = [];
  const consider = (type, c) => {
    const n = normalise(c.name, opts);
    if (!n.words.length) return;
    const common = n.words.filter(w => pos.words.includes(w)).length;
    if (!common) return;
    cands.push({ type, id: c.id, name: c.name, contained: common === n.words.length, score: common / n.words.length, common, extra: pos.words.length - common });
  };
  (catalog.items || []).forEach(it => consider('item', it));
  (catalog.recipes || []).forEach(r => consider('recipe', r));
  cands.sort((a, b) => (b.contained - a.contained) || (b.contained ? (b.common - a.common) || (a.extra - b.extra) : (b.score - a.score) || (b.common - a.common)) || a.name.localeCompare(b.name));
  return cands.slice(0, 3).map(c => ({ type: c.type, id: c.id, name: c.name, contained: c.contained, size: pos.size ? { amount: pos.size.amount, unit: pos.size.unit } : null }));
}

// For the importer's deduction: which of an item's "Sales report name" rows (rows: { source_product_name,
// sales_volume, sales_volume_unit }) a POS name refers to, word-order insensitive. With readSizeFromName, a
// size in the POS name on an item whose name words equal the POS words is used as the serving size.
function rowFor(posName, rows, itemName, opts = {}) {
  const pos = normalise(posName, opts);
  if (!pos.words.length) return null;
  const hit = (rows || []).find(r => {
    const n = normalise(r.source_product_name, opts);
    const eff = n.size || sizeOfVolume(Number(r.sales_volume), r.sales_volume_unit);
    return sameWords(n.words, pos.words) && sameSize(pos.size, eff);
  });
  if (hit) return hit;
  if (opts.readSizeFromName !== false && pos.size) {
    const n = normalise(itemName, opts);
    if (!n.size && sameWords(n.words, pos.words)) return { sales_volume: pos.size.amount, sales_volume_unit: pos.size.unit };
  }
  return null;
}

module.exports = { normalise, match, suggest, rowFor, sameWords, sameSize };
