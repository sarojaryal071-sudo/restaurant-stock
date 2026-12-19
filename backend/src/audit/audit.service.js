'use strict';

const { query } = require('../../database');
const { v4: uuidv4 } = require('uuid');

// Single shared writer for the activity log (the existing `logs` table).
// A failed log write must never break the action being logged.
async function logActivity(restaurantId, userId, action, details) {
  try {
    await query(
      `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp)
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      [uuidv4(), action, String(details || '').slice(0, 1000), userId || null, restaurantId || null]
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

module.exports = { logActivity, describeChanges, describeSalesNameChanges };
