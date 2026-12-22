'use strict';

const { query } = require('../../database');

// Mirrors normalizeSalesName() in posSalesImport.repository.js so a sales
// line finds the same mapping the importer would.
const NORM = (col) =>
  `lower(regexp_replace(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'), '(\\d)\\s+(cl|ml|dl|l)\\y', '\\1\\2', 'gi'))`;

const DATE_EXPR = `COALESCE(ps.sales_date, (ps.sold_at AT TIME ZONE 'UTC')::date)`;

const FROM_SQL = `
  FROM pos_sales ps
  LEFT JOIN sales_imports si ON si.id = ps.sales_import_id
  LEFT JOIN users u ON u.id = si.imported_by
  LEFT JOIN LATERAL (
    SELECT m.item_id, m.recipe_id
    FROM sales_product_mappings m
    WHERE m.restaurant_id = ps.restaurant_id
      AND (m.item_id IS NOT NULL OR m.recipe_id IS NOT NULL)
      AND ${NORM('m.source_product_name')} = ${NORM('ps.product_name')}
    ORDER BY m.is_sales_name DESC, m.updated_at DESC
    LIMIT 1
  ) m ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      (SELECT COUNT(*) FROM items x WHERE x.restaurant_id = ps.restaurant_id AND x.is_deleted = FALSE
         AND ${NORM('x.name')} = ${NORM('ps.product_name')}) AS ic,
      (SELECT x.id FROM items x WHERE x.restaurant_id = ps.restaurant_id AND x.is_deleted = FALSE
         AND ${NORM('x.name')} = ${NORM('ps.product_name')} LIMIT 1) AS iid,
      (SELECT COUNT(*) FROM recipes x WHERE x.restaurant_id = ps.restaurant_id AND x.kind = 'drink'
         AND ${NORM('x.name')} = ${NORM('ps.product_name')}) AS rc,
      (SELECT x.id FROM recipes x WHERE x.restaurant_id = ps.restaurant_id AND x.kind = 'drink'
         AND ${NORM('x.name')} = ${NORM('ps.product_name')} LIMIT 1) AS rid
    WHERE m.item_id IS NULL AND m.recipe_id IS NULL
  ) n ON TRUE
  LEFT JOIN LATERAL (
    -- Same rules as the importer: a mapping first, then a single item with
    -- that name, then a single recipe; 2+ matches (or item AND recipe) = unresolved.
    SELECT COALESCE(m.item_id, CASE WHEN n.ic = 1 AND n.rc = 0 THEN n.iid END) AS item_id,
           COALESCE(m.recipe_id, CASE WHEN n.rc = 1 AND n.ic = 0 THEN n.rid END) AS recipe_id
  ) e ON TRUE
  LEFT JOIN items it ON it.id = e.item_id
  LEFT JOIN categories ic ON ic.id = it.category_id
  LEFT JOIN recipes rc ON rc.id = e.recipe_id
  LEFT JOIN recipe_categories rcc ON rcc.id = rc.category_id
`;

const SORTS = {
  date: DATE_EXPR,
  product: 'lower(ps.product_name)',
  quantity: 'ps.quantity'
};

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

async function buildWhere(restaurantId, q) {
  const where = [`ps.restaurant_id = $1`, `(si.id IS NULL OR si.status = 'active')`, `ps.status <> 'discarded'`];
  const params = [restaurantId];
  const add = (v) => `$${params.push(v)}`;

  if (isDate(q.dateFrom)) where.push(`${DATE_EXPR} >= ${add(q.dateFrom)}::date`);
  if (isDate(q.dateTo)) where.push(`${DATE_EXPR} <= ${add(q.dateTo)}::date`);
  if (q.search && String(q.search).trim()) {
    const term = String(q.search).trim().replace(/[\\%_]/g, '\\$&');
    where.push(`ps.product_name ILIKE ${add('%' + term + '%')}`);
  }
  if (isUuid(q.staffId)) where.push(`si.imported_by = ${add(q.staffId)}`);
  if (isUuid(q.importId)) where.push(`ps.sales_import_id = ${add(q.importId)}`);

  if (['applied', 'waiting', 'skipped'].includes(q.status)) where.push(`ps.status = ${add(q.status)}`);

  const cat = q.category;
  if (cat === 'unmapped') {
    where.push(`e.item_id IS NULL AND e.recipe_id IS NULL`);
  } else if (cat === 'recipes-uncategorised') {
    where.push(`e.recipe_id IS NOT NULL AND rc.category_id IS NULL`);
  } else if (isUuid(cat)) {
    const inv = await query(`SELECT 1 FROM categories WHERE id = $1 AND restaurant_id = $2`, [cat, restaurantId]);
    if (inv.rows.length) where.push(`it.category_id = ${add(cat)}`);
    else where.push(`rc.category_id = ${add(cat)}`);
  }
  return { sql: where.join(' AND '), params };
}

const SELECT_SQL = `
  SELECT to_char(${DATE_EXPR}, 'YYYY-MM-DD') AS "salesDate",
         to_char(COALESCE(si.sales_date_from, ${DATE_EXPR}), 'YYYY-MM-DD') AS "salesDateFrom",
         to_char(COALESCE(si.sales_date_to, ${DATE_EXPR}), 'YYYY-MM-DD') AS "salesDateTo",
         ps.product_name AS "productName",
         ps.quantity::float AS quantity,
         ps.unit,
         ps.status,
         ps.waiting_reason AS "waitingReason",
         ps.sales_import_id AS "importId",
         u.name AS "importedByName",
         CASE WHEN ps.status <> 'applied' THEN 'unmapped' WHEN e.item_id IS NOT NULL THEN 'inventory' WHEN e.recipe_id IS NOT NULL THEN 'recipe' ELSE 'unmapped' END AS "matchedType",
         CASE WHEN ps.status = 'applied' THEN COALESCE(it.name, rc.name) END AS "matchedName",
         CASE WHEN ps.status <> 'applied' THEN 'Unmapped'
              WHEN e.item_id IS NOT NULL THEN COALESCE(ic.name, 'Uncategorised')
              WHEN e.recipe_id IS NOT NULL THEN COALESCE(rcc.name, 'Uncategorised recipe')
              ELSE 'Unmapped' END AS "categoryName"
`;

function orderBy(q) {
  const col = SORTS[q.sort] || SORTS.date;
  const dir = String(q.dir || q.order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return `ORDER BY ${col} ${dir}, lower(ps.product_name) ASC, ps.id`;
}

async function list(req, res) {
  try {
    const { restaurantId } = req.auth;
    const q = req.query;
    const pageSize = [10, 25, 50].includes(parseInt(q.pageSize, 10)) ? parseInt(q.pageSize, 10) : 25;
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    const { sql: where, params } = await buildWhere(restaurantId, q);

    const totals = await query(
      `SELECT COUNT(*)::int AS rows, COALESCE(SUM(ps.quantity), 0)::float AS quantity ${FROM_SQL} WHERE ${where}`,
      params
    );
    const rows = await query(
      `${SELECT_SQL} ${FROM_SQL} WHERE ${where} ${orderBy(q)} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params
    );
    const t = totals.rows[0];
    res.json({ ok: true, rows: rows.rows, totalRows: t.rows, page, pageSize, totals: { rows: t.rows, quantity: t.quantity } });
  } catch (e) {
    console.error('sales records error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// Cells starting with = + @ are prefixed so spreadsheets never run them as formulas.
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function exportCsv(req, res) {
  try {
    const { restaurantId } = req.auth;
    const { sql: where, params } = await buildWhere(restaurantId, req.query);
    const r = await query(`${SELECT_SQL} ${FROM_SQL} WHERE ${where} ${orderBy(req.query)} LIMIT 5000`, params);
    const header = ['Date from', 'Date to', 'Product', 'Quantity', 'Unit', 'Category', 'Matched to', 'Imported by'];
    const lines = [header.join(',')];
    for (const x of r.rows) {
      lines.push([x.salesDateFrom, x.salesDateTo, x.productName, x.quantity, x.unit, x.categoryName, x.matchedName, x.importedByName]
        .map(csvCell).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sales-records.csv"');
    res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
  } catch (e) {
    console.error('sales records export error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function staff(req, res) {
  try {
    // Archived people stay selectable (labelled) only if they still appear in history.
    const r = await query(
      `SELECT id, CASE WHEN is_deleted THEN name || ' (removed)' ELSE name END AS name
       FROM users u
       WHERE restaurant_id = $1
         AND (is_deleted = FALSE
              OR EXISTS (SELECT 1 FROM logs l WHERE l.user_id = u.id)
              OR EXISTS (SELECT 1 FROM sales_imports si WHERE si.imported_by = u.id))
       ORDER BY lower(name)`, [req.auth.restaurantId]);
    res.json({ ok: true, staff: r.rows });
  } catch (e) {
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function categories(req, res) {
  try {
    const { restaurantId } = req.auth;
    const inv = await query(
      `SELECT id, name FROM categories WHERE restaurant_id = $1 AND COALESCE(is_deleted, FALSE) = FALSE ORDER BY sort_order, lower(name)`,
      [restaurantId]
    );
    const rec = await query(`SELECT id, name FROM recipe_categories WHERE restaurant_id = $1 ORDER BY sort_order, lower(name)`, [restaurantId]);
    res.json({ ok: true, inventoryCategories: inv.rows, recipeCategories: rec.rows });
  } catch (e) {
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// Distinct sold product names that match no item or recipe mapping.
async function unmapped(req, res) {
  try {
    const { sql: where, params } = await buildWhere(req.auth.restaurantId, { category: 'unmapped' });
    const r = await query(
      `SELECT ps.product_name AS "productName", COUNT(*)::int AS lines, SUM(ps.quantity)::float AS quantity,
              to_char(MAX(${DATE_EXPR}), 'YYYY-MM-DD') AS "lastSalesDate"
       ${FROM_SQL} WHERE ${where}
       GROUP BY ps.product_name ORDER BY lower(ps.product_name)`,
      params
    );
    res.json({ ok: true, products: r.rows });
  } catch (e) {
    console.error('unmapped sales products error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

module.exports = { list, exportCsv, staff, categories, unmapped, FROM_SQL, DATE_EXPR };
