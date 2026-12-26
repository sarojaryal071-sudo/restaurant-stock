'use strict';
// "Today" and calendar-day maths in the RESTAURANT's timezone (restaurantData.timezone, sent by the server), never the
// browser's. The server uses the same zone for every period filter, so the day a screen asks for is the day it gets.
var RTime = (() => {
  const zone = () => {
    const tz = (typeof restaurantData !== 'undefined' && restaurantData && restaurantData.timezone) || RTime.override || 'UTC';
    try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return tz; } catch (e) { return 'UTC'; }
  };
  const ymdOf = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: zone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const addDays = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
  return {
    zone,
    // 'YYYY-MM-DD' of now (or of the given instant) in the restaurant's zone.
    today(now) { return ymdOf(now || new Date()); },
    addDays,
    // [year, month(1-12), day] of today there.
    parts(now) { return ymdOf(now || new Date()).split('-').map(Number); },
    month(now) { return ymdOf(now || new Date()).slice(0, 7); },
    monthStart(now) { return ymdOf(now || new Date()).slice(0, 8) + '01'; },
    // Last day of a 'YYYY-MM' (pure calendar arithmetic).
    monthEnd(ym) { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; }
  };
})();
if (typeof window !== 'undefined') window.RTime = RTime;
if (typeof module !== 'undefined' && module.exports) module.exports = RTime;
