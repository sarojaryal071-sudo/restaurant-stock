'use strict';
// Per-restaurant health. One set of metrics feeds the list dot, the three detail cards and the dashboard, and the dot
// rules live in ONE place (RULES / evaluate) so the numbers shown and the colour can never disagree.
// Everything is computed when a page asks: no background jobs, no polling. Only counts, dates and statuses are returned.
const { query } = require('../../database');

const T = {                       // thresholds (also written up in docs/platform-admin/DECISIONS.md)
  errorsAmber: 1, errorsRed: 5,   // 5xx responses in the last 24 h
  silentDays: 7,                  // no activity for this many days
  countDays: 14,                  // no stock count for this many days (only if the restaurant has items)
  unmatchedAmber: 10, unmatchedRed: 50,   // unmatched + unresolved sales lines, last 30 days
  negativeAmber: 1, negativeRed: 10,      // items below zero stock
  failedImportsAmber: 1           // failed or duplicate import attempts in 7 days
};
const DAY = 86400000;

const METRICS_SQL = `
  SELECT r.id, r.status, r.created_at,
    (SELECT MAX(l.timestamp) FROM logs l WHERE l.restaurant_id = r.id) AS last_activity,
    (SELECT COUNT(*)::int FROM items i WHERE i.restaurant_id = r.id AND i.is_deleted = FALSE) AS items,
    (SELECT COUNT(*)::int FROM sales_imports si WHERE si.restaurant_id = r.id AND si.created_at > NOW() - INTERVAL '7 days') AS imports7,
    (SELECT COUNT(*)::int FROM sales_imports si WHERE si.restaurant_id = r.id AND si.created_at > NOW() - INTERVAL '30 days') AS imports30,
    (SELECT COUNT(*)::int FROM inventory_adjustments a WHERE a.restaurant_id = r.id AND a.created_at > NOW() - INTERVAL '7 days') AS counts7,
    (SELECT MAX(a.created_at) FROM inventory_adjustments a WHERE a.restaurant_id = r.id) AS last_count,
    (SELECT COUNT(*)::int FROM (SELECT s.item_id FROM stocks s JOIN items i ON i.id = s.item_id AND i.is_deleted = FALSE
        WHERE s.restaurant_id = r.id GROUP BY s.item_id HAVING SUM(s.quantity) < 0) n) AS negative_items,
    (SELECT COUNT(*)::int FROM logs l WHERE l.restaurant_id = r.id AND l.action = 'SALES_IMPORT_DUPLICATE' AND l.timestamp > NOW() - INTERVAL '7 days') AS duplicate_imports7,
    (SELECT COUNT(*)::int FROM platform_errors e WHERE e.restaurant_id = r.id AND e.route ILIKE '%/import%' AND e.created_at > NOW() - INTERVAL '7 days') AS failed_imports7,
    (SELECT COUNT(*)::int FROM platform_errors e WHERE e.restaurant_id = r.id AND e.created_at > NOW() - INTERVAL '24 hours') AS errors24
  FROM restaurants r`;

async function mapLimited(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

// unmatched + unresolved sales lines for the last 30 days: the SAME numbers the restaurant sees on Sales Overview.
async function salesLines(restaurantId) {
  try {
    const restaurantTime = require('../restaurantTime');
    const tz = await restaurantTime.getTimezone(restaurantId);
    const today = restaurantTime.todayYmd(tz);
    const t = await require('../posSales/salesRecords').overviewTotals(restaurantId, { dateFrom: restaurantTime.addDays(today, -29), dateTo: today });
    return { unmatched: t.unmatched || 0, unresolved: t.unresolved || 0 };
  } catch (e) { return { unmatched: 0, unresolved: 0 }; }
}

// ids = array of restaurant ids, or null for all. Returns Map(id -> metrics)
async function metricsFor(ids) {
  // pending / declined applicants are not customers yet: never part of health, counts or Home numbers
  const res = ids ? await query(`${METRICS_SQL} WHERE r.id = ANY($1::uuid[]) AND r.status NOT IN ('pending','declined')`, [ids]) : await query(`${METRICS_SQL} WHERE r.status NOT IN ('pending','declined')`);
  const rows = res.rows;
  const lines = await mapLimited(rows, 4, (r) => (r.imports30 > 0 ? salesLines(r.id) : { unmatched: 0, unresolved: 0 }));
  const map = new Map();
  rows.forEach((r, i) => map.set(r.id, {
    id: r.id, status: r.status, createdAt: r.created_at, lastActivity: r.last_activity, items: r.items,
    imports7: r.imports7, counts7: r.counts7, lastCount: r.last_count, negativeItems: r.negative_items,
    duplicateImports7: r.duplicate_imports7, failedImports7: r.failed_imports7, errors24: r.errors24,
    unmatched: lines[i].unmatched, unresolved: lines[i].unresolved,
    daysSinceCount: r.last_count ? Math.floor((Date.now() - new Date(r.last_count).getTime()) / DAY) : null,
    daysSilent: r.last_activity ? Math.floor((Date.now() - new Date(r.last_activity).getTime()) / DAY) : null
  }));
  return map;
}

// ---- THE dot rules. Returns { dot: 'green'|'amber'|'red', reasons: [text...] } (worst first).
function evaluate(m) {
  const red = [], amber = [], signals = [];       // signals: the same rules as structured data (type, severity, count), for the dashboard list
  if (m.status === 'suspended') return { dot: 'red', reasons: ['Suspended'], signals };
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  if (m.errors24 >= T.errorsRed) { red.push(plural(m.errors24, 'server error') + ' in the last 24 hours'); signals.push({ type: 'errors', severity: 'red', count: m.errors24 }); }
  else if (m.errors24 >= T.errorsAmber) { amber.push(plural(m.errors24, 'server error') + ' in the last 24 hours'); signals.push({ type: 'errors', severity: 'amber', count: m.errors24 }); }
  const lines = m.unmatched + m.unresolved;
  if (lines >= T.unmatchedRed) { red.push(plural(lines, 'unmatched or unresolved sales line') + ' (30 days)'); signals.push({ type: 'unmatched', severity: 'red', count: lines }); }
  else if (lines >= T.unmatchedAmber) { amber.push(plural(lines, 'unmatched or unresolved sales line') + ' (30 days)'); signals.push({ type: 'unmatched', severity: 'amber', count: lines }); }
  if (m.negativeItems >= T.negativeRed) { red.push(plural(m.negativeItems, 'item') + ' below zero stock'); signals.push({ type: 'negative', severity: 'red', count: m.negativeItems }); }
  else if (m.negativeItems >= T.negativeAmber) { amber.push(plural(m.negativeItems, 'item') + ' below zero stock'); signals.push({ type: 'negative', severity: 'amber', count: m.negativeItems }); }
  if (m.lastActivity == null) { amber.push('No activity yet'); signals.push({ type: 'no_activity', severity: 'amber', count: 0 }); }
  else if (m.daysSilent >= T.silentDays) { amber.push('No activity for ' + plural(m.daysSilent, 'day')); signals.push({ type: 'silent', severity: 'amber', count: m.daysSilent }); }
  if (m.items > 0 && (m.lastCount == null || m.daysSinceCount >= T.countDays)) {
    amber.push(m.lastCount == null ? 'Stock has never been counted' : 'No stock count for ' + plural(m.daysSinceCount, 'day'));
    signals.push(m.lastCount == null ? { type: 'never_counted', severity: 'amber', count: 0 } : { type: 'stale_count', severity: 'amber', count: m.daysSinceCount });
  }
  if (m.failedImports7 + m.duplicateImports7 >= T.failedImportsAmber) { amber.push(plural(m.failedImports7 + m.duplicateImports7, 'failed or duplicate import attempt') + ' this week'); signals.push({ type: 'failed_imports', severity: 'amber', count: m.failedImports7 + m.duplicateImports7 }); }
  if (red.length) return { dot: 'red', reasons: red.concat(amber), signals };
  if (amber.length) return { dot: 'amber', reasons: amber, signals };
  return { dot: 'green', reasons: ['Healthy'], signals };
}

// The three cards. Dates and counts only.
function cards(m) {
  return {
    activity: { lastActivity: m.lastActivity, importsLast7Days: m.imports7, countsLast7Days: m.counts7 },
    dataQuality: {
      unmatchedSalesLines: m.unmatched, unresolvedSalesLines: m.unresolved, failedImportAttempts7Days: m.failedImports7,
      duplicateImportAttempts7Days: m.duplicateImports7, daysSinceLastCount: m.daysSinceCount, itemsBelowZero: m.negativeItems
    },
    errors: { serverErrors24Hours: m.errors24 }
  };
}

async function forRestaurant(id) {
  const m = (await metricsFor([id])).get(id);
  if (!m) return null;
  const e = evaluate(m);
  return { dot: e.dot, reason: e.reasons[0], reasons: e.reasons, cards: cards(m) };
}

// All restaurants, worst first (red, amber, green), for the Health screen.
async function overview() {
  const names = await query(`SELECT id, name, display_name FROM restaurants WHERE status NOT IN ('pending','declined')`);
  const metrics = await metricsFor(null);
  const rank = { red: 0, amber: 1, green: 2 };
  return names.rows.map(r => { const m = metrics.get(r.id); const e = evaluate(m); return { id: r.id, name: r.display_name || r.name, status: m.status, dot: e.dot, reason: e.reasons[0], reasons: e.reasons, cards: cards(m) }; })
    .sort((a, b) => rank[a.dot] - rank[b.dot] || a.name.localeCompare(b.name));
}

async function dashboard() {
  const st = await query(
    `SELECT COUNT(*) FILTER (WHERE status = 'active')::int AS active, COUNT(*) FILTER (WHERE status = 'trial')::int AS trial,
            COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended,
            COUNT(*) FILTER (WHERE created_at >= date_trunc('month', NOW()))::int AS new_this_month FROM restaurants WHERE status NOT IN ('pending','declined')`);
  const metrics = [...(await metricsFor(null)).values()];
  const names = new Map((await query(`SELECT id, COALESCE(display_name, name) AS name FROM restaurants`)).rows.map(r => [r.id, r.name]));
  const live = metrics.filter(m => m.status !== 'suspended');
  const pick = (fn) => live.filter(fn).map(m => ({ id: m.id, name: names.get(m.id) }));
  const week = await query(
    `SELECT (SELECT COUNT(DISTINCT l.restaurant_id)::int FROM logs l JOIN restaurants lr ON lr.id = l.restaurant_id AND lr.status NOT IN ('pending','declined') WHERE l.timestamp > NOW() - INTERVAL '7 days') AS active_week,
            (SELECT COUNT(*)::int FROM sales_imports WHERE created_at > NOW() - INTERVAL '7 days') AS imports,
            (SELECT COUNT(*)::int FROM inventory_adjustments WHERE created_at > NOW() - INTERVAL '7 days') AS counts,
            (SELECT COUNT(*)::int FROM support_tickets WHERE status IN ('open','in_progress','waiting')) AS open_tickets`);
  const erroring = pick(m => m.errors24 > 0), silent = pick(m => m.lastActivity != null ? m.daysSilent >= T.silentDays : (Date.now() - new Date(m.createdAt).getTime()) / DAY >= T.silentDays),
    unmatched = pick(m => m.unmatched + m.unresolved >= T.unmatchedAmber);
  const s = st.rows[0], w = week.rows[0];
  return {
    restaurants: { active: s.active, trial: s.trial, suspended: s.suspended, newThisMonth: s.new_this_month },
    activity: { activeThisWeek: w.active_week, importsThisWeek: w.imports, countsThisWeek: w.counts },
    needsAttention: {
      openTickets: w.open_tickets,
      withErrors24h: { count: erroring.length, restaurants: erroring },
      silent7Days: { count: silent.length, restaurants: silent },
      highUnmatched: { count: unmatched.length, restaurants: unmatched }
    }
  };
}

module.exports = { metricsFor, evaluate, cards, forRestaurant, overview, dashboard, THRESHOLDS: T };
