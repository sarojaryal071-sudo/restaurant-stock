'use strict';

// Read-only reports. Every endpoint is restaurant-scoped and returns plain rows;
// the page paginates and exports CSV from them. No stock is ever changed here.
const { query } = require('../../database');
const sales = require('../posSales/salesRecords');
const waitingSales = require('../posSales/waitingSales');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

async function period(q, restaurantId) {
  const rt = require('../restaurantTime');
  const today = rt.todayYmd(await rt.getTimezone(restaurantId));
  const to = isDate(q.dateTo) ? q.dateTo : today;
  const from = isDate(q.dateFrom) ? q.dateFrom : to;
  return { from, to, tz: await rt.getTimezone(restaurantId) };
}

function wrap(fn) {
  return async (req, res) => {
    try {
      res.json({ ok: true, ...(await fn(req.auth.restaurantId, req.query)) });
    } catch (e) {
      console.error('report error:', e);
      res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
    }
  };
}

// 1) Sales: per product, per category and stock used per item.
const salesReport = wrap(async (restaurantId, q) => {
  const { from, to, tz } = await period(q, restaurantId);
  const params = [restaurantId, from, to];
  let catSql = '';
  if (isUuid(q.categoryId)) { params.push(q.categoryId); catSql = ` AND it.category_id = $${params.length}`; }
  // Same grouping and stock amounts as Sales records (one shared calculation).
  const groups = await sales.groupSales(restaurantId, { dateFrom: from, dateTo: to, category: isUuid(q.categoryId) ? q.categoryId : '' });
  groups.sort((x, y) => String(x.name).toLowerCase().localeCompare(String(y.name).toLowerCase()));
  const rows = groups.map(g => ({
    productName: g.name, matchedName: g.notMatched ? null : g.name, unresolved: g.notMatched, categoryName: g.categoryName,
    quantity: g.qty, unit: g.unit, primary: g.primary, secondary: g.secondary, note: g.note || null, breakdown: g.breakdown || null,
    applied: g.applied, waiting: g.waiting, skipped: g.skipped, lines: g.lines, total: g.total
  }));
  const cat = new Map();
  for (const g of groups) {
    const c = cat.get(g.categoryName) || { categoryName: g.categoryName, applied: 0, waiting: 0, skipped: 0, lines: 0, rows: [] };
    c.applied += g.applied; c.waiting += g.waiting; c.skipped += g.skipped; c.lines += g.lines; c.rows.push(g);
    cat.set(g.categoryName, c);
  }
  const categories = Array.from(cat.values()).map(c => ({ categoryName: c.categoryName, applied: c.applied, waiting: c.waiting, skipped: c.skipped,
    lines: c.lines, byUnit: sales.unitTotals(c.rows) }));
  const used = await query(
    `SELECT i.name AS "itemName", i.unit, SUM(e.stock_reduction)::float AS "stockUsed"
     FROM sales_import_effects e
     JOIN sales_imports si ON si.id = e.import_id AND si.status = 'active' AND si.restaurant_id = $1
     JOIN items i ON i.id = e.item_id
     WHERE COALESCE(si.sales_date_to, ${require('../restaurantTime').dayOf('si.created_at', tz)}) BETWEEN $2::date AND $3::date
       ${isUuid(q.categoryId) ? 'AND i.category_id = $4' : ''}
     GROUP BY i.name, i.unit ORDER BY lower(i.name)`, params);
  return { from, to, products: rows, categories, byUnit: sales.unitTotals(groups), stockUsed: used.rows };
});

// 2) Stock decreases / increases by reason. Reversed originals, reversals and system reasons are left out.
function adjustments(direction) {
  return wrap(async (restaurantId, q) => {
    const { from, to, tz } = await period(q, restaurantId);
    const params = [restaurantId, from, to];
    let catSql = '';
    if (isUuid(q.categoryId)) { params.push(q.categoryId); catSql = ` AND i.category_id = $${params.length}`; }
    const r = await query(
      `SELECT COALESCE(rs.display_name, ai.reason) AS reason, i.name AS "itemName", i.unit,
              SUM(ABS(ai.difference))::float AS quantity, COUNT(*)::int AS entries,
              i.purchase_cost::float AS "unitCost"
       FROM inventory_adjustment_items ai
       JOIN inventory_adjustments a ON a.id = ai.adjustment_id AND a.restaurant_id = $1
       JOIN items i ON i.id = ai.item_id
       LEFT JOIN inventory_adjustment_reasons rs ON rs.value = ai.reason
       WHERE ${require('../restaurantTime').dayOf('a.created_at', tz)} BETWEEN $2::date AND $3::date
         AND a.reversed_at IS NULL AND a.reversal_of IS NULL AND COALESCE(rs.is_system, FALSE) = FALSE
         AND ai.difference ${direction === 'decrease' ? '< 0' : '> 0'}${catSql}
       GROUP BY COALESCE(rs.display_name, ai.reason), i.name, i.unit, i.purchase_cost
       ORDER BY lower(COALESCE(rs.display_name, ai.reason)), lower(i.name)`, params);
    const rows = r.rows.map(x => ({ ...x, value: x.unitCost === null ? null : Math.round(x.quantity * x.unitCost * 100) / 100 }));
    return { from, to, direction, rows };
  });
}

// 3) Stock movement per item, reconstructed backwards from the current stock.
const movement = wrap(async (restaurantId, q) => {
  const { from, to, tz } = await period(q, restaurantId);
  const params = [restaurantId, from, to];
  const rtm = require('../restaurantTime');
  const LO = `(($2::date)::timestamp AT TIME ZONE ${rtm.sqlTz(tz)})`, HI = `((($3::date + 1))::timestamp AT TIME ZONE ${rtm.sqlTz(tz)})`;
  let catSql = '';
  if (isUuid(q.categoryId)) { params.push(q.categoryId); catSql = ` AND i.category_id = $${params.length}`; }
  const direct = await query(
    `SELECT COUNT(*) FILTER (WHERE timestamp >= ${LO})::int AS "afterStart",
            COUNT(*) FILTER (WHERE timestamp >= ${HI})::int AS "afterEnd"
     FROM logs WHERE restaurant_id = $1 AND action = 'RECIPE_SALE'`, params.slice(0, 3));
  const unrec = direct.rows[0];
  const r = await query(
    `WITH mv AS (
       SELECT ii.item_id, s.created_at AS ts, 'received' AS kind, ii.quantity_added::float AS delta, NULL::text AS reason, FALSE AS excl
         FROM stock_intake_items ii JOIN stock_intakes s ON s.id = ii.intake_id WHERE s.restaurant_id = $1
       UNION ALL
       SELECT ii.item_id, s.cancelled_at, 'received', -ii.quantity_added::float, NULL, FALSE
         FROM stock_intake_items ii JOIN stock_intakes s ON s.id = ii.intake_id
         WHERE s.restaurant_id = $1 AND s.status = 'cancelled' AND s.cancelled_at IS NOT NULL
       UNION ALL
       SELECT e.item_id, si.created_at, 'sold', -e.stock_reduction::float, NULL, FALSE
         FROM sales_import_effects e JOIN sales_imports si ON si.id = e.import_id WHERE si.restaurant_id = $1
       UNION ALL
       SELECT e.item_id, si.cancelled_at, 'sold', e.stock_reduction::float, NULL, FALSE
         FROM sales_import_effects e JOIN sales_imports si ON si.id = e.import_id
         WHERE si.restaurant_id = $1 AND si.status = 'cancelled' AND si.cancelled_at IS NOT NULL
       UNION ALL
       SELECT al.new_inventory_item_id, al.resolved_at, 'sold', -al.quantity::float, NULL, FALSE
         FROM allocation_logs al JOIN pending_allocations pa ON pa.id = al.pending_allocation_id WHERE pa.restaurant_id = $1
       UNION ALL
       SELECT ai.item_id, a.created_at, 'adjust', ai.difference::float, ai.reason,
              (a.reversed_at IS NOT NULL OR a.reversal_of IS NOT NULL OR COALESCE(rs.is_system, FALSE))
         FROM inventory_adjustment_items ai JOIN inventory_adjustments a ON a.id = ai.adjustment_id
         LEFT JOIN inventory_adjustment_reasons rs ON rs.value = ai.reason
         WHERE a.restaurant_id = $1
     ),
     agg AS (
       SELECT item_id,
         COALESCE(SUM(delta) FILTER (WHERE ts >= ${HI}), 0) AS after_end,
         COALESCE(SUM(delta) FILTER (WHERE ts >= ${LO}), 0) AS after_start,
         COALESCE(SUM(delta) FILTER (WHERE kind = 'received' AND ts >= ${LO} AND ts < ${HI}), 0) AS received,
         COALESCE(-SUM(delta) FILTER (WHERE kind = 'sold' AND ts >= ${LO} AND ts < ${HI}), 0) AS sold,
         COALESCE(-SUM(delta) FILTER (WHERE kind = 'adjust' AND NOT excl AND delta < 0 AND reason NOT LIKE 'inventory_count_correction%' AND ts >= ${LO} AND ts < ${HI}), 0) AS decreases,
         COALESCE(SUM(delta) FILTER (WHERE kind = 'adjust' AND NOT excl AND delta > 0 AND reason NOT LIKE 'inventory_count_correction%' AND ts >= ${LO} AND ts < ${HI}), 0) AS increases,
         COALESCE(SUM(delta) FILTER (WHERE kind = 'adjust' AND NOT excl AND reason LIKE 'inventory_count_correction%' AND ts >= ${LO} AND ts < ${HI}), 0) AS corrections
       FROM mv WHERE ts IS NOT NULL GROUP BY item_id
     )
     SELECT i.id, i.name AS "itemName", i.unit, c.name AS "categoryName", i.created_at AS "createdAt", (i.created_at < ${LO}) AS "beforeStart",
            COALESCE(s.quantity, 0)::float AS current,
            COALESCE(a.after_end, 0)::float AS "afterEnd", COALESCE(a.after_start, 0)::float AS "afterStart",
            COALESCE(a.received, 0)::float AS received, COALESCE(a.sold, 0)::float AS sold,
            COALESCE(a.decreases, 0)::float AS decreases, COALESCE(a.increases, 0)::float AS increases,
            COALESCE(a.corrections, 0)::float AS corrections
     FROM items i
     LEFT JOIN categories c ON c.id = i.category_id
     LEFT JOIN stocks s ON s.item_id = i.id AND s.restaurant_id = i.restaurant_id
     LEFT JOIN agg a ON a.item_id = i.id
     WHERE i.restaurant_id = $1 AND i.is_deleted = FALSE AND i.created_at < ${HI}${catSql}
     ORDER BY lower(c.name) NULLS LAST, lower(i.name)`, params);
  const rnd = (v) => Math.round(v * 1000) / 1000;
  const rows = r.rows.map(x => {
    const closing = unrec.afterEnd > 0 ? null : rnd(x.current - x.afterEnd);
    const openingOk = unrec.afterStart === 0 && x.beforeStart === true;
    return {
      itemName: x.itemName, unit: x.unit, categoryName: x.categoryName,
      opening: openingOk ? rnd(x.current - x.afterStart) : null,
      received: rnd(x.received), sold: rnd(x.sold), decreases: rnd(x.decreases), increases: rnd(x.increases),
      corrections: rnd(x.corrections), closing
    };
  });
  const notes = [
    'Movements are dated by when they were recorded in the app. Count corrections are adjustments whose reason value starts with "inventory_count_correction".',
    'Reversed adjustments and their reversals are left out of the columns (they cancel out).'
  ];
  if (unrec.afterStart > 0) notes.push(`Opening is shown as "-" because ${unrec.afterStart} recipe sale(s) recorded directly in the app after the period start have no per-item record.`);
  if (unrec.afterEnd > 0) notes.push(`Closing is shown as "-" because ${unrec.afterEnd} recipe sale(s) recorded directly in the app after the period end have no per-item record.`);
  notes.push('Opening is "-" for items created after the period start (their starting quantity is not recorded separately).');
  return { from, to, rows, notes };
});

// 4) Waiting sales.
const waiting = wrap(async (restaurantId) => {
  const s = await waitingSales.summarise(restaurantId);
  return { products: s.products, total: s.total, ready: s.ready };
});

module.exports = { sales: salesReport, decreases: adjustments('decrease'), increases: adjustments('increase'), movement, waiting };
