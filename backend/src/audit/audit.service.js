'use strict';

const { query } = require('../../database');
const { v4: uuidv4 } = require('uuid');

// Single shared writer for the activity log (the existing `logs` table).
// A failed log write must never break the action being logged.
const SECRET_KEY = /pin|hash|token|secret|password|passwd/i;
const MAX_META_ITEMS = 200;

// Structured detail for the log: { entity, entityId, items:[{name,before,after,unit,delta}],
// changes:[{field,from,to}], reason, note, extra }. Lists are capped, secret-looking keys are dropped.
function cleanMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const scrub = (v, depth) => {
    if (v === null || typeof v !== 'object') return typeof v === 'string' ? v.slice(0, 500) : v;
    if (depth > 4) return null;
    if (Array.isArray(v)) return v.slice(0, MAX_META_ITEMS).map(x => scrub(x, depth + 1));
    const out = {};
    for (const [k, val] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = scrub(val, depth + 1);
    return out;
  };
  const out = scrub(meta, 0);
  for (const key of ['items', 'changes']) {
    if (Array.isArray(meta[key]) && meta[key].length > MAX_META_ITEMS) out[key + 'More'] = meta[key].length - MAX_META_ITEMS;
  }
  return out;
}

async function logActivity(restaurantId, userId, action, details, meta) {
  try {
    const m = cleanMeta(meta);
    await query(
      `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp, meta)
       VALUES ($1, $2, $3, $4, $5, NOW(), $6::jsonb)`,
      [uuidv4(), action, String(details || '').slice(0, 1000), userId || null, restaurantId || null, m ? JSON.stringify(m) : null]
    );
  } catch (e) {
    console.error('activity log failed:', e.message);
  }
}

const fmtVal = (v) => (v === null || v === undefined || v === '' ? '(none)' : String(v));

// "name: "A" -> "B"; unit: kg -> L" for every pair whose value changed.
function describeChanges(pairs) {
  return pairs
    .filter(([, a, b]) => fmtVal(a) !== fmtVal(b))
    .map(([label, a, b]) => `${label}: ${fmtVal(a)} -> ${fmtVal(b)}`)
    .join('; ');
}

// Same pairs as describeChanges, as structured rows.
function changesOf(pairs) {
  return pairs
    .filter(([, a, b]) => fmtVal(a) !== fmtVal(b))
    .map(([field, from, to]) => ({ field, from: from === undefined ? null : from, to: to === undefined ? null : to }));
}

const salesNameKey = (n) => String(n.sourceProductName || '').trim().toLowerCase();
const salesNameSize = (n) => (n.salesVolume ? `${n.salesVolume} ${n.salesVolumeUnit || ''}`.trim() : 'plain');

// Added / removed / changed sales report names between two lists.
function describeSalesNameChanges(oldList, newList) {
  const oldMap = new Map(oldList.map(n => [salesNameKey(n), n]));
  const newMap = new Map(newList.map(n => [salesNameKey(n), n]));
  const parts = [];
  for (const [k, n] of newMap) {
    if (!oldMap.has(k)) parts.push(`added "${n.sourceProductName}" (${salesNameSize(n)})`);
    else if (salesNameSize(oldMap.get(k)) !== salesNameSize(n)) {
      parts.push(`changed "${n.sourceProductName}" (${salesNameSize(oldMap.get(k))} -> ${salesNameSize(n)})`);
    }
  }
  for (const [k, n] of oldMap) if (!newMap.has(k)) parts.push(`removed "${n.sourceProductName}"`);
  return parts.join('; ');
}

// Same comparison as describeSalesNameChanges, as structured rows.
function salesNameChangesOf(oldList, newList) {
  const oldMap = new Map(oldList.map(n => [salesNameKey(n), n]));
  const newMap = new Map(newList.map(n => [salesNameKey(n), n]));
  const rows = [];
  for (const [k, n] of newMap) {
    if (!oldMap.has(k)) rows.push({ field: 'Sales name added', from: null, to: `${n.sourceProductName} (${salesNameSize(n)})` });
    else if (salesNameSize(oldMap.get(k)) !== salesNameSize(n)) rows.push({ field: `Sales name "${n.sourceProductName}"`, from: salesNameSize(oldMap.get(k)), to: salesNameSize(n) });
  }
  for (const [k, n] of oldMap) if (!newMap.has(k)) rows.push({ field: 'Sales name removed', from: n.sourceProductName, to: null });
  return rows;
}

module.exports = { logActivity, cleanMeta, describeChanges, changesOf, describeSalesNameChanges, salesNameChangesOf };
