'use strict';

// Shared period handling for record lists (purchases, adjustments, activity log,
// sales records ...). Dates are calendar dates: a DATE column is used as is, a
// timestamp is read as a calendar date in the RESTAURANT's timezone (restaurants.timezone,
// passed in as `tz`; UTC when the restaurant has none). Nothing here shifts dates through JS Date
// local time; month ends are worked out with UTC arithmetic only.
const rt = require('./restaurantTime');

const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const isYear = (s) => typeof s === 'string' && /^\d{4}$/.test(s);

function monthRange(m) {
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}` };
}

// q: query params. Supported: period=all | month=YYYY-MM | year=YYYY | from/to (YYYY-MM-DD).
// Default (nothing given) = the current month in the restaurant's timezone (`tz`). `searching` forces all time.
function parsePeriod(q, searching, tz) {
  if (searching || q.period === 'all') return { mode: 'all', from: null, to: null };
  if (isYmd(q.from) || isYmd(q.to)) return { mode: 'range', from: isYmd(q.from) ? q.from : null, to: isYmd(q.to) ? q.to : null };
  if (isYear(q.year)) return { mode: 'year', year: q.year, from: `${q.year}-01-01`, to: `${q.year}-12-31` };
  const month = isMonth(q.month) ? q.month : rt.todayYmd(tz || 'UTC').slice(0, 7);
  return { mode: 'month', month, ...monthRange(month) };
}

// " AND <dateExpr> >= $n::date AND <dateExpr> <= $m::date" (pushes into params).
function periodSql(dateExpr, p, params) {
  let sql = '';
  if (p.from) sql += ` AND ${dateExpr} >= $${params.push(p.from)}::date`;
  if (p.to) sql += ` AND ${dateExpr} <= $${params.push(p.to)}::date`;
  return sql;
}

// Same, for a timestamptz column, written so an index on the column can be used:
// local midnight (restaurant zone) of `from` up to (not including) local midnight after `to`.
function periodTsSql(tsCol, p, params, tz) {
  const z = rt.sqlTz(tz);
  let sql = '';
  if (p.from) sql += ` AND ${tsCol} >= ($${params.push(p.from)}::date)::timestamp AT TIME ZONE ${z}`;
  if (p.to) sql += ` AND ${tsCol} < ($${params.push(p.to)}::date + 1)::timestamp AT TIME ZONE ${z}`;
  return sql;
}

const monthKey = (dateExpr) => `to_char(${dateExpr}, 'YYYY-MM')`;
const dayKey = (dateExpr) => `to_char(${dateExpr}, 'YYYY-MM-DD')`;

module.exports = { parsePeriod, periodSql, periodTsSql, monthKey, dayKey, monthRange, isYmd, isMonth, isYear };
