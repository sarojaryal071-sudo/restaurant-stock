const repository = require('./posSales.repository');

const restaurantTime = require('../restaurantTime');
const period = require('../period');

// A period as calendar dates in the RESTAURANT's timezone. Same query vocabulary as the records pages
// (month=YYYY-MM | year=YYYY | from/to | period=all); the old presets still work, counted from local midnight.
// With nothing given: this month. Returns { from, to } (either may be null for all time) and the tz.
async function resolveDateRange(restaurantId, q) {
  const tz = await restaurantTime.getTimezone(restaurantId);
  const today = restaurantTime.todayYmd(tz);
  q = q || {};
  if (q.period === 'today') return { tz, from: today, to: today };
  if (q.period === '7days') return { tz, from: restaurantTime.addDays(today, -6), to: today };
  if (q.period === '30days') return { tz, from: restaurantTime.addDays(today, -29), to: today };
  const given = q.period === 'all' || q.month || q.year || q.from || q.to;
  const p = period.parsePeriod(given ? q : { month: today.slice(0, 7) }, false);
  return { tz, from: p.from, to: p.to, all: p.mode === 'all' };
}

async function getSummary(restaurantId, q) {
  const r = await resolveDateRange(restaurantId, q);
  const summary = await repository.getSummary(restaurantId, r.from, r.to, r.tz);
  const rangeQ = r.all ? { period: 'all' } : { dateFrom: r.from, dateTo: r.to };
  const totals = await require('./salesRecords').overviewTotals(restaurantId, rangeQ);
  return { from: r.from, to: r.to, timezone: r.tz, summary, totals };
}

module.exports = { getSummary, resolveDateRange };
