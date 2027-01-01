'use strict';
// The film's "today": the latest Saturday on or before the real date whose day of month is 20 or later, so that
// "Today", "Last 7 days" and "This month" all hold clearly different amounts of sales. Override with DEMO_TODAY=YYYY-MM-DD.
function demoToday() {
  if (process.env.DEMO_TODAY) return process.env.DEMO_TODAY;
  const d = new Date(); d.setUTCHours(12, 0, 0, 0);
  while (d.getUTCDay() !== 6 || d.getUTCDate() < 20) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
module.exports = { demoToday, addDays };
