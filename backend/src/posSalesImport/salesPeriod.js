'use strict';

// Detects the reporting period (dates only, never times) from the metadata
// rows of a sales report, honouring the restaurant's configured date format.

const DATE_FORMATS = ['auto', 'dmy', 'mdy', 'ymd'];
const DATE_RE = /(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4})/g;

function pad(n) { return String(n).padStart(2, '0'); }

function validYmd(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

function fullYear(y) { return y < 100 ? 2000 + y : y; }

// Parse one matched triple with a concrete format. Returns 'YYYY-MM-DD' or null.
function parseWith(format, a, b, c) {
  if (format === 'ymd') return validYmd(a, b, c);
  if (format === 'dmy') return validYmd(fullYear(c), b, a);
  return validYmd(fullYear(c), a, b); // mdy
}

// Returns [{ unambiguous: 'YYYY-MM-DD'|null, dmy, mdy }] for each date found in text.
function extractDates(text) {
  const out = [];
  let m;
  DATE_RE.lastIndex = 0;
  while ((m = DATE_RE.exec(String(text || ''))) !== null) {
    const a = parseInt(m[1], 10), b = parseInt(m[2], 10), c = parseInt(m[3], 10);
    if (m[1].length === 4) {
      const v = validYmd(a, b, c);
      if (v) out.push({ ymd: v, dmy: v, mdy: v });
      continue;
    }
    out.push({ ymd: null, dmy: parseWith('dmy', a, b, c), mdy: parseWith('mdy', a, b, c) });
  }
  return out;
}

function ordered(dates) {
  const sorted = dates.slice().sort();
  return { from: sorted[0], to: sorted[sorted.length - 1] };
}

/**
 * metaTexts: strings from metadata rows (period/date lines).
 * Returns { from, to, ambiguous, source, candidates? }
 */
function detectPeriod(metaTexts, format = 'auto') {
  if (!DATE_FORMATS.includes(format)) format = 'auto';
  const found = [];
  for (const t of metaTexts) found.push(...extractDates(t));
  if (!found.length) return { from: null, to: null, ambiguous: false, source: null };

  const resolveAll = (fmt) => {
    const vals = found.map(d => d.ymd || d[fmt]);
    return vals.every(Boolean) ? ordered(vals) : null;
  };

  if (format !== 'auto') {
    const r = resolveAll(format === 'ymd' ? 'dmy' : format);
    return r ? { ...r, ambiguous: false, source: 'report' } : { from: null, to: null, ambiguous: false, source: null };
  }

  // Auto: a date is unambiguous if year-first, or dmy and mdy agree / only one is valid.
  const allSettled = found.every(d => d.ymd || (d.dmy && !d.mdy) || (!d.dmy && d.mdy) || d.dmy === d.mdy);
  if (allSettled) {
    const vals = found.map(d => d.ymd || d.dmy || d.mdy);
    return { ...ordered(vals), ambiguous: false, source: 'report' };
  }
  // A day > 12 anywhere in the report fixes the order for the whole report.
  const dmy = resolveAll('dmy');
  const mdy = resolveAll('mdy');
  if (dmy && !mdy) return { ...dmy, ambiguous: false, source: 'report' };
  if (mdy && !dmy) return { ...mdy, ambiguous: false, source: 'report' };
  return { from: null, to: null, ambiguous: true, source: 'report', candidates: { dmy, mdy } };
}

function isValidDateString(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  return validYmd(y, m, d) === s;
}

module.exports = { detectPeriod, isValidDateString, DATE_FORMATS };
