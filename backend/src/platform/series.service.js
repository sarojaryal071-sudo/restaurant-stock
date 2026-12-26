'use strict';
// Read-only chart data for the platform admin. COUNTS, DATES AND STATUSES ONLY: no prices, no sales amounts, no recipe
// contents, no staff details. Days are PLATFORM (UTC) days; per-restaurant time zones are not applied (stated in every response).
// Nothing is stored: every call computes from existing tables when the page opens.
const { query } = require('../../database');
const health = require('./health.service');

const TZ_NOTE = 'Days are UTC days (platform time), not each restaurant\'s local day.';
const DAY = 86400000;

// 7 / 30 / 90, anything else becomes 30
const daysParam = (v) => { const n = parseInt(v, 10); return [7, 30, 90].includes(n) ? n : 30; };

// ['2026-12-01', ...] oldest -> newest, ending today (UTC)
function dayLabels(days, end = new Date()) {
  const base = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  return Array.from({ length: days }, (_, i) => new Date(base - (days - 1 - i) * DAY).toISOString().slice(0, 10));
}
const startOf = (labels) => labels[0];
const fill = (labels, rows) => { const m = new Map(rows.map(r => [r.day, r.n])); return labels.map(l => m.get(l) || 0); };
// created_at >= start-of-first-day (UTC)
const FROM = `($1::date::timestamp AT TIME ZONE 'UTC')`;
const UDAY = (col) => `(${col} AT TIME ZONE 'UTC')::date::text`;

async function dashboardSeries(daysIn) {
  const days = daysParam(daysIn), labels = dayLabels(days);
  const r = await query(
    `SELECT kind, day, n FROM (
       SELECT 'imports' AS kind, ${UDAY('created_at')} AS day, COUNT(*)::int AS n FROM sales_imports WHERE created_at >= ${FROM} GROUP BY 2
       UNION ALL SELECT 'counts', ${UDAY('created_at')}, COUNT(*)::int FROM inventory_adjustments WHERE created_at >= ${FROM} GROUP BY 2
       UNION ALL SELECT 'errors', ${UDAY('created_at')}, COUNT(*)::int FROM platform_errors WHERE created_at >= ${FROM} GROUP BY 2
       UNION ALL SELECT 'conversations', ${UDAY('created_at')}, COUNT(*)::int FROM support_tickets WHERE created_at >= ${FROM} GROUP BY 2
     ) x`, [startOf(labels)]);
  const by = (k) => fill(labels, r.rows.filter(x => x.kind === k));
  return { days, timezone: 'UTC', note: TZ_NOTE, labels, imports: by('imports'), counts: by('counts'), errors: by('errors'), conversations: by('conversations') };
}

async function errorSeries(daysIn) {
  const days = daysParam(daysIn), labels = dayLabels(days);
  const r = await query(`SELECT ${UDAY('created_at')} AS day, COUNT(*)::int AS n FROM platform_errors WHERE created_at >= ${FROM} GROUP BY 1`, [startOf(labels)]);
  const values = fill(labels, r.rows);
  return { days, timezone: 'UTC', note: TZ_NOTE, labels, values, total: values.reduce((a, b) => a + b, 0) };
}

// Everything the dashboard shows besides the per-day series.
async function dashboardExtras() {
  // active restaurants per week (distinct restaurants with any logged activity), last 8 UTC weeks, oldest first
  const wk = await query(
    `SELECT (date_trunc('week', timestamp AT TIME ZONE 'UTC'))::date::text AS week, COUNT(DISTINCT restaurant_id)::int AS n
       FROM logs WHERE restaurant_id IS NOT NULL AND timestamp >= (date_trunc('week', NOW() AT TIME ZONE 'UTC') - INTERVAL '7 weeks') AT TIME ZONE 'UTC' GROUP BY 1`);
  const thisWeek = await query(`SELECT (date_trunc('week', NOW() AT TIME ZONE 'UTC'))::date AS w`);
  const w0 = Date.UTC(thisWeek.rows[0].w.getFullYear(), thisWeek.rows[0].w.getMonth(), thisWeek.rows[0].w.getDate());
  const weekLabels = Array.from({ length: 8 }, (_, i) => new Date(w0 - (7 - i) * 7 * DAY).toISOString().slice(0, 10));
  const activeWeekly = fill(weekLabels, wk.rows.map(r => ({ day: r.week, n: r.n })));

  const stat = await query(`SELECT status, COUNT(*)::int AS n FROM support_tickets GROUP BY status`);
  const byStatus = { open: 0, in_progress: 0, waiting: 0, resolved: 0, closed: 0 };
  stat.rows.forEach(r => { byStatus[r.status] = r.n; });

  // previous-period comparisons for the three KPIs (this 7 days vs the 7 before)
  const cmp = await query(
    `SELECT (SELECT COUNT(*)::int FROM sales_imports WHERE created_at > NOW() - INTERVAL '7 days') AS imports_now,
            (SELECT COUNT(*)::int FROM sales_imports WHERE created_at <= NOW() - INTERVAL '7 days' AND created_at > NOW() - INTERVAL '14 days') AS imports_prev,
            (SELECT COUNT(*)::int FROM inventory_adjustments WHERE created_at > NOW() - INTERVAL '7 days') AS counts_now,
            (SELECT COUNT(*)::int FROM inventory_adjustments WHERE created_at <= NOW() - INTERVAL '7 days' AND created_at > NOW() - INTERVAL '14 days') AS counts_prev,
            (SELECT COUNT(DISTINCT restaurant_id)::int FROM logs WHERE restaurant_id IS NOT NULL AND timestamp > NOW() - INTERVAL '7 days') AS active_now,
            (SELECT COUNT(DISTINCT restaurant_id)::int FROM logs WHERE restaurant_id IS NOT NULL AND timestamp <= NOW() - INTERVAL '7 days' AND timestamp > NOW() - INTERVAL '14 days') AS active_prev`);
  const c = cmp.rows[0];

  return {
    timezone: 'UTC', note: TZ_NOTE,
    kpis: {
      activeRestaurants: { value: c.active_now, previous: c.active_prev },
      imports: { value: c.imports_now, previous: c.imports_prev },
      counts: { value: c.counts_now, previous: c.counts_prev }
    },
    activeRestaurantsWeekly: { labels: weekLabels, values: activeWeekly },
    conversationsByStatus: byStatus,
    needsAttention: await attention()
  };
}

// Structured "needs attention" rows. Restaurant rows come from health.evaluate (the SAME rules as the dots);
// "awaiting reply" is an open conversation whose last message is from the restaurant.
async function attention() {
  const names = new Map((await query(`SELECT id, COALESCE(display_name, name) AS name FROM restaurants WHERE status NOT IN ('pending','declined')`)).rows.map(r => [r.id, r.name]));
  const metrics = await health.metricsFor(null);
  const WANT = ['errors', 'unmatched', 'silent', 'no_activity', 'never_counted', 'stale_count'];
  const items = [];
  for (const m of metrics.values()) {
    for (const sg of health.evaluate(m).signals) if (WANT.includes(sg.type)) items.push({ type: sg.type, severity: sg.severity, restaurantId: m.id, restaurantName: names.get(m.id), count: sg.count });
  }
  const aw = await query(
    `SELECT restaurant_id, COUNT(*)::int AS n FROM support_tickets
      WHERE status NOT IN ('resolved','closed') AND last_restaurant_message_at IS NOT NULL
        AND (last_admin_message_at IS NULL OR last_admin_message_at < last_restaurant_message_at) GROUP BY restaurant_id`);
  aw.rows.forEach(r => items.push({ type: 'awaiting_reply', severity: 'info', restaurantId: r.restaurant_id, restaurantName: names.get(r.restaurant_id), count: r.n }));
  const ina = await query(`SELECT COUNT(*)::int AS n FROM restaurants r WHERE r.status IN ('active','trial')
    AND GREATEST(COALESCE((SELECT MAX(u.last_login_at) FROM users u WHERE u.restaurant_id = r.id), 'epoch'), COALESCE((SELECT MAX(s.last_activity_at) FROM sessions s WHERE s.restaurant_id = r.id), 'epoch'), COALESCE((SELECT MAX(a.created_at) FROM inventory_adjustments a WHERE a.restaurant_id = r.id), 'epoch'),
      COALESCE((SELECT MAX(si.created_at) FROM sales_imports si WHERE si.restaurant_id = r.id), 'epoch'), r.created_at) < NOW() - make_interval(days => $1)`, [require('./restaurants.service').INACTIVE_DAYS]);
  if (ina.rows[0].n) items.push({ type: 'inactive', severity: 'info', restaurantId: null, restaurantName: 'Inactive', count: ina.rows[0].n });
  const ob = await query(`SELECT COUNT(*)::int AS n FROM onboarding_requests WHERE status = 'new'`);
  if (ob.rows[0].n) items.push({ type: 'onboarding', severity: 'amber', restaurantId: null, restaurantName: 'Onboarding', count: ob.rows[0].n });
  const rank = { red: 0, amber: 1, info: 2 };
  return items.sort((a, b) => rank[a.severity] - rank[b.severity] || String(a.restaurantName).localeCompare(String(b.restaurantName)));
}

// 14-day activity (imports + counts per day) for a set of restaurants in ONE grouped query. Returns Map(id -> number[days]).
async function activityFor(ids, daysIn = 14) {
  const labels = dayLabels(daysIn), out = new Map();
  (ids || []).forEach(id => out.set(id, labels.map(() => 0)));
  if (!ids || !ids.length) return { labels, map: out };
  const r = await query(
    `SELECT restaurant_id, day, SUM(n)::int AS n FROM (
       SELECT restaurant_id, ${UDAY('created_at')} AS day, COUNT(*)::int AS n FROM sales_imports WHERE restaurant_id = ANY($2::uuid[]) AND created_at >= ${FROM} GROUP BY 1, 2
       UNION ALL
       SELECT restaurant_id, ${UDAY('created_at')}, COUNT(*)::int FROM inventory_adjustments WHERE restaurant_id = ANY($2::uuid[]) AND created_at >= ${FROM} GROUP BY 1, 2
     ) x GROUP BY 1, 2`, [startOf(labels), ids]);
  const idx = new Map(labels.map((l, i) => [l, i]));
  r.rows.forEach(row => { const a = out.get(row.restaurant_id); const i = idx.get(row.day); if (a && i != null) a[i] = row.n; });
  return { labels, map: out };
}

// Restaurant detail extras: 30-day series, plain counts, the five health signals with values, the last 10 events.
async function restaurantInsights(id, daysIn) {
  const days = daysParam(daysIn), labels = dayLabels(days);
  const ex = await query(`SELECT id, status FROM restaurants WHERE id::text = $1`, [String(id)]);
  if (!ex.rows[0]) throw { code: 'NOT_FOUND', error: 'Restaurant not found.' };
  const rid = ex.rows[0].id;
  const ser = await query(
    `SELECT kind, day, n FROM (
       SELECT 'imports' AS kind, ${UDAY('created_at')} AS day, COUNT(*)::int AS n FROM sales_imports WHERE restaurant_id = $2 AND created_at >= ${FROM} GROUP BY 2
       UNION ALL SELECT 'counts', ${UDAY('created_at')}, COUNT(*)::int FROM inventory_adjustments WHERE restaurant_id = $2 AND created_at >= ${FROM} GROUP BY 2
     ) x`, [startOf(labels), rid]);
  const imports = fill(labels, ser.rows.filter(x => x.kind === 'imports')), counts = fill(labels, ser.rows.filter(x => x.kind === 'counts'));
  const num = await query(
    `SELECT (SELECT COUNT(*)::int FROM users WHERE restaurant_id = $1 AND is_deleted = FALSE) AS users,
            (SELECT COUNT(*)::int FROM items WHERE restaurant_id = $1 AND is_deleted = FALSE) AS items,
            (SELECT COUNT(*)::int FROM recipes WHERE restaurant_id = $1) AS recipes`, [rid]);
  const m = (await health.metricsFor([rid])).get(rid), T = health.THRESHOLDS;
  const lines = m.unmatched + m.unresolved;
  const sig = (key, dot, value, sentence) => ({ key, dot, value, sentence });
  const signals = [
    sig('imports7', 'grey', m.imports7, 'Imports in last 7 days'),
    sig('counts7', 'grey', m.counts7, 'Counts in last 7 days'),
    sig('unmatched', lines >= T.unmatchedRed ? 'red' : lines >= T.unmatchedAmber ? 'amber' : 'green', lines, 'Unmatched or unresolved sales lines (30 days)'),
    sig('negative', m.negativeItems >= T.negativeRed ? 'red' : m.negativeItems >= T.negativeAmber ? 'amber' : 'green', m.negativeItems, 'Items below zero stock'),
    sig('errors24', m.errors24 >= T.errorsRed ? 'red' : m.errors24 >= T.errorsAmber ? 'amber' : 'green', m.errors24, 'Errors in last 24 hours')
  ];
  // Events: only sources that already exist and carry no personal detail. Sign-ins are listed WITHOUT who signed in.
  const ev = await query(
    `SELECT type, at FROM (
       (SELECT 'import' AS type, created_at AS at FROM sales_imports WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT 10)
       UNION ALL (SELECT 'count', created_at FROM inventory_adjustments WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT 10)
       UNION ALL (SELECT 'signin', timestamp FROM logs WHERE restaurant_id = $1 AND action = 'LOGIN' ORDER BY timestamp DESC LIMIT 10)
       UNION ALL (SELECT 'platform:' || action, created_at FROM platform_audit_log WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT 10)
     ) e ORDER BY at DESC LIMIT 10`, [rid]);
  return {
    days, timezone: 'UTC', note: TZ_NOTE,
    series: { labels, imports, counts },
    totals: { imports: imports.reduce((a, b) => a + b, 0), counts: counts.reduce((a, b) => a + b, 0) },
    usage: { users: num.rows[0].users, items: num.rows[0].items, recipes: num.rows[0].recipes },
    signals,
    events: ev.rows.map(e => ({ type: e.type, at: e.at }))
  };
}

module.exports = { dashboardSeries, errorSeries, dashboardExtras, attention, activityFor, restaurantInsights, daysParam, dayLabels };
