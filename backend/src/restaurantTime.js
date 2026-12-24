'use strict';
// Restaurant calendar time. Each restaurant has an IANA timezone (restaurants.timezone); when none is set the
// app's existing convention applies (UTC). Never the server's own local time.
const { query } = require('../database');
const cache = new Map();

function validTz(tz) {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return true; } catch (e) { return false; }
}

async function getTimezone(restaurantId) {
  const c = cache.get(restaurantId);
  if (c && Date.now() - c.at < 60000) return c.tz;
  let tz = 'UTC';
  try {
    const r = await query('SELECT timezone FROM restaurants WHERE id = $1', [restaurantId]);
    if (r.rows[0] && r.rows[0].timezone && validTz(r.rows[0].timezone)) tz = r.rows[0].timezone;
  } catch (e) { /* UTC */ }
  cache.set(restaurantId, { at: Date.now(), tz });
  return tz;
}

// 'YYYY-MM-DD' of "now" in that timezone (local midnight is the day boundary).
function todayYmd(tz, now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
}
function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function clearCache(restaurantId) { if (restaurantId) cache.delete(restaurantId); else cache.clear(); }

module.exports = { getTimezone, todayYmd, addDays, clearCache };
