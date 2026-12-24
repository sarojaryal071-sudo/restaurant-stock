'use strict';
const { query } = require('../../database');
const SECRET_KEY = /pin|hash|token|secret|password|passwd/i;

function scrub(v, depth = 0) {
  if (v === null || typeof v !== 'object') return typeof v === 'string' ? v.slice(0, 300) : v;
  if (depth > 3) return null;
  if (Array.isArray(v)) return v.slice(0, 50).map(x => scrub(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) if (!SECRET_KEY.test(k)) out[k] = scrub(val, depth + 1);
  return out;
}

// Every platform action writes one row. Secret-looking keys are dropped; failures never break the action.
async function audit(admin, action, restaurant, details, ip) {
  try {
    await query(
      `INSERT INTO platform_audit_log (admin_id, admin_username, action, restaurant_id, restaurant_name, details, ip)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [admin ? admin.id : null, admin ? admin.username : null, action, restaurant ? restaurant.id : null,
        restaurant ? restaurant.name : null, details ? JSON.stringify(scrub(details)) : null, ip || null]);
  } catch (e) { console.error('platform audit failed:', e.message); }
}
module.exports = { audit, scrub };
