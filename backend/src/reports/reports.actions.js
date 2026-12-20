'use strict';

// Read-only reports. Every endpoint is restaurant-scoped and returns plain rows;
// the page paginates and exports CSV from them. No stock is ever changed here.
const { query } = require('../../database');
const sales = require('../posSales/salesRecords');
const waitingSales = require('../posSales/waitingSales');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

function period(q) {
  const today = new Date().toISOString().slice(0, 10);
  const to = isDate(q.dateTo) ? q.dateTo : today;
  const from = isDate(q.dateFrom) ? q.dateFrom : to;
  return { from, to };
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
  const { from, to } = period(q);
  const params = [restaurantId, from, to];
  let catSql = '';
  if (isUuid(q.categoryId)) { params.push(q.categoryId); catSql = ` AND it.category_id = $${params.length}`; }
  const base = `${sales.FROM_SQL} WHERE ps.restaurant_id = $1 AND (si.id IS NULL OR si.status = 'active') AND ps.status <> 'discarded'
    AND ${sales.DATE_EXPR} BETWEEN $2::date AND $3::date${catSql}`;
  const products = await query(
    `SELECT ps.product_name AS "productName",
            SUM(ps.quantity)::float AS quantity,
            COUNT(*) FILTER (WHERE ps.status = 'applied')::int AS applied,
            COUNT(*) FILTER (WHERE ps.status = 'waiting')::int AS waiting,
            COUNT(*) FILTER (WHERE ps.status = 'skipped')::int AS skipped,
            CASE WHEN BOOL_AND(ps.status = 'applied') THEN MAX(COALESCE(it.name, rc.name)) END AS "matchedName",
            CASE WHEN BOOL_AND(ps.status = 'applied') THEN MAX(CASE WHEN e.item_id IS NOT NULL THEN COALESCE(ic.name, 'Uncategorised')
                                   WHEN e.recipe_id IS NOT NULL THEN COALESCE(rcc.name, 'Uncategorised recipe') END) END AS "categoryName"
     ${base} GROUP BY ps.product_name ORDER BY lower(ps.product_name)`, params);
  const rows = products.rows.map(r => ({ ...r, categoryName: r.categoryName || 'Unresolved', unresolved: !r.matchedName }));
  const cat = new Map();
  for (const r of rows) {
    const c = cat.get(r.categoryName) || { categoryName: r.categoryName, quantity: 0, applied: 0, waiting: 0, skipped: 0 };
    c.quantity += r.quantity; c.applied += r.applied; c.waiting += r.waiting; c.skipped += r.skipped;
    cat.set(r.categoryName, c);
  }
  const used = await query(
    `SELECT i.name AS "itemName", i.unit, SUM(e.stock_reduction)::float AS "stockUsed"
     FROM sales_import_effects e
     JOIN sales_imports si ON si.id = e.import_id AND si.status = 'active' AND si.restaurant_id = $1
     JOIN items i ON i.id = e.item_id
     WHERE COALESCE(si.sales_date_to, (si.created_at AT TIME ZONE 'UTC')::date) BETWEEN $2::date AND $3::date
       ${isUuid(q.categoryId) ? 'AND i.category_id = $4' : ''}
     GROUP BY i.name, i.unit ORDER BY lower(i.name)`, params);
  return { from, to, products: rows, categories: Array.from(cat.values()), stockUsed: used.rows };
});

// 2) Stock decreases / increases by reason. Reversed originals, reversals and system reasons are left out.
function adjustments(direction) {
  return wrap(async (restaurantId, q) => {
    const { from, to } = period(q);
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
       WHERE (a.created_at AT TIME ZONE 'UTC')::date BETWEEN $2::date AND $3::date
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
  const { from, to } = period(q);
  const params = [restaurantId, from, to];
  let catSql = '';
  if (isUuid(q.categoryId)) { params.push(q.categoryId); catSql = ` AND i.category_id = $${params.length}`; }
  const direct = await query(
    `SELECT COUNT(*) FILTER (WHERE timestamp >= $2::date)::int AS "afterStart",
            COUNT(*) FILTER (WHERE timestamp >= ($3::date + 1))::int AS "afterEnd"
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
         COALESCE(SUM(delta) FILTER (WHERE ts >= ($3::date + 1)), 0) AS after_end,
         COALESCE(SUM(delta) FILTER (WHERE ts >= $2::date), 0) AS after_start,
         COALESCE(SUM(delta) FILTER (WHERE kind = 'received' AND ts >= $2::date AND ts < ($3::date + 1)), 0) AS received,
         COALESCE(-SUM(delta) FILTER (WHERE kind = 'sold' AND ts >= $2::date AND ts < ($3::date + 1)), 0) AS sold,
         COALESCE(-SUM(delta) FILTER (WHERE kind = 'adjust' AND NOT excl AND delta < 0 AND reason NOT LIKE 'inventory_count_correction%' AND ts >= $2::date AND ts < ($3::date + 1)), 0) AS decreases,
         COALESCE(SUM(delta) FILTER (WHERE kind = 'adjust' AND NOT excl AND delta > 0 AND reason NOT LIKE 'inventory_count_correction%' AND ts >= $2::date AND ts < ($3::date + 1)), 0) AS increases,
         COALESCE(SUM(delta) FILTER (WHERE kind = 'adjust' AND NOT excl AND reason LIKE 'inventory_count_correction%' AND ts >= $2::date AND ts < ($3::date + 1)), 0) AS corrections
       FROM mv WHERE ts IS NOT NULL GROUP BY item_id
     )
     SELECT i.id, i.name AS "itemName", i.unit, c.name AS "categoryName", i.created_at AS "createdAt",
            COALESCE(s.quantity, 0)::float AS current,
            COALESCE(a.after_end, 0)::float AS "afterEnd", COALESCE(a.after_start, 0)::float AS "afterStart",
            COALESCE(a.received, 0)::float AS received, COALESCE(a.sold, 0)::float AS sold,
            COALESCE(a.decreases, 0)::float AS decreases, COALESCE(a.increases, 0)::float AS increases,
            COALESCE(a.corrections, 0)::float AS corrections
     FROM items i
     LEFT JOIN categories c ON c.id = i.category_id
     LEFT JOIN stocks s ON s.item_id = i.id AND s.restaurant_id = i.restaurant_id
     LEFT JOIN agg a ON a.item_id = i.id
     WHERE i.restaurant_id = $1 AND i.is_deleted = FALSE AND i.created_at < ($3::date + 1)${catSql}
     ORDER BY lower(c.name) NULLS LAST, lower(i.name)`, params);
  const rnd = (v) => Math.round(v * 1000) / 1000;
  const rows = r.rows.map(x => {
    const closing = unrec.afterEnd > 0 ? null : rnd(x.current - x.afterEnd);
    const openingOk = unrec.afterStart === 0 && new Date(x.createdAt) < new Date(from + 'T00:00:00Z');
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
