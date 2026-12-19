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

module.exports = { logActivity };
