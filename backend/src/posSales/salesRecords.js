'use strict';

const { query } = require('../../database');
const { parsePeriod, periodSql } = require('../period');
const sold = require('./soldFormat');

// Mirrors normalizeSalesName() in posSalesImport.repository.js so a sales
// line finds the same mapping the importer would.
const NORM = (col) =>
  `lower(regexp_replace(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'), '(\\d)\\s+(cl|ml|dl|l)\\y', '\\1\\2', 'gi'))`;

const rt = require('../restaurantTime');
// A sale belongs to its imported sales date, else to the calendar day of sold_at in the RESTAURANT's zone ('__TZ__' is filled per query).
const DATE_EXPR = `COALESCE(ps.sales_date, (ps.sold_at AT TIME ZONE '__TZ__')::date)`;

const FROM_SQL = `
  FROM pos_sales ps
  LEFT JOIN sales_imports si ON si.id = ps.sales_import_id
  LEFT JOIN users u ON u.id = si.imported_by
  LEFT JOIN LATERAL (
    SELECT m.item_id, m.recipe_id, m.is_sales_name, m.sales_volume, m.sales_volume_unit
    FROM sales_product_mappings m
    WHERE m.restaurant_id = ps.restaurant_id AND ps.resolved_type IS NULL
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
    WHERE m.item_id IS NULL AND m.recipe_id IS NULL AND ps.resolved_type IS NULL
  ) n ON TRUE
  LEFT JOIN LATERAL (
    -- Same rules as the importer: a mapping first, then a single item with
    -- that name, then a single recipe; 2+ matches (or item AND recipe) = unresolved.
    -- A line that was applied is FROZEN: its stored item/recipe wins and today's names are never consulted.
    SELECT COALESCE(ps.resolved_item_id, m.item_id, CASE WHEN n.ic = 1 AND n.rc = 0 THEN n.iid END) AS item_id,
           COALESCE(ps.resolved_recipe_id, m.recipe_id, CASE WHEN n.rc = 1 AND n.ic = 0 THEN n.rid END) AS recipe_id
  ) e ON TRUE
  LEFT JOIN items it ON it.id = e.item_id
  LEFT JOIN categories ic ON ic.id = it.category_id
  LEFT JOIN recipes rc ON rc.id = e.recipe_id
  LEFT JOIN recipe_categories rcc ON rcc.id = rc.category_id
`;

// Serving size of a line: the one stored when it was applied, else (unapplied lines only) today's mapping.
const MAP_IS = `(CASE WHEN ps.resolved_type IS NOT NULL THEN ps.serving_amount IS NOT NULL
                      ELSE (m.is_sales_name IS TRUE AND m.item_id IS NOT NULL AND m.item_id = e.item_id) END)`;
const MAP_VOL = `COALESCE(ps.serving_amount, m.sales_volume)::float`;
const MAP_VOL_UNIT = `COALESCE(ps.serving_unit, m.sales_volume_unit)`;

const SORTS = {
  date: DATE_EXPR,
  product: 'lower(ps.product_name)',
  quantity: 'ps.quantity'
};

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

async function buildWhere(restaurantId, q) {
  const where = [`ps.restaurant_id = $1`, q._includeCancelled === true ? `TRUE` : `(si.id IS NULL OR si.status = 'active')`, `ps.status <> 'discarded'`];
  const params = [restaurantId];
  const add = (v) => `$${params.push(v)}`;

  // Period: a search text ignores it (all time) unless a month row was opened (explicit month).
  // Explicit dateFrom/dateTo (custom range, also used by Reports) win over the default month.
  const monthGiven = /^\d{4}-\d{2}$/.test(String(q.month || ''));
  const searching = !!(q.search && String(q.search).trim()) && !monthGiven;
  const hasRange = isDate(q.dateFrom) || isDate(q.dateTo);
  const tz = await rt.getTimezone(restaurantId);
  const period = searching ? { mode: 'all' }
    : (hasRange && !monthGiven) ? { mode: 'range', from: isDate(q.dateFrom) ? q.dateFrom : null, to: isDate(q.dateTo) ? q.dateTo : null }
    : parsePeriod(q, false, tz);
  const pw = rt.fillTz(periodSql(DATE_EXPR, period, params), tz);
  if (pw) where.push(pw.replace(/^ AND /, ''));
  if (q.search && String(q.search).trim()) {
    const term = String(q.search).trim().replace(/[\\%_]/g, '\\$&');
    where.push(`ps.product_name ILIKE ${add('%' + term + '%')}`);
  }
  if (isUuid(q.staffId)) where.push(`si.imported_by = ${add(q.staffId)}`);
  if (isUuid(q.importId)) where.push(`ps.sales_import_id = ${add(q.importId)}`);

  if (['applied', 'waiting', 'skipped'].includes(q.status)) where.push(`ps.status = ${add(q.status)}`);

  const cat = q.category;
  if (cat === 'unmapped') {
    where.push(`e.item_id IS NULL AND e.recipe_id IS NULL AND ps.resolved_type IS NULL`);
  } else if (cat === 'recipes-uncategorised') {
    where.push(`e.recipe_id IS NOT NULL AND rc.category_id IS NULL`);
  } else if (isUuid(cat)) {
    const inv = await query(`SELECT 1 FROM categories WHERE id = $1 AND restaurant_id = $2`, [cat, restaurantId]);
    if (inv.rows.length) where.push(`it.category_id = ${add(cat)}`);
    else where.push(`rc.category_id = ${add(cat)}`);
  }
  return { sql: where.join(' AND '), params, tz };
}

// Item/mapping columns the shared stock calculation needs (see lineStock).
const ITEM_COLS = `e.item_id AS "itemId", e.recipe_id AS "recipeId", it.name AS "itemName", rc.name AS "recipeName",
         it.unit AS "itemUnit", it.volume::float AS "itemVolume", it.volume_unit AS "itemVolumeUnit",
         it.sales_volume::float AS "itemSalesVolume", it.sales_volume_unit AS "itemSalesVolumeUnit", it.serving_name AS "servingName", it.show_sales_as AS "showSalesAs",
         ${MAP_IS} AS "mapSalesName",
         ${MAP_VOL} AS "mapSalesVolume", ${MAP_VOL_UNIT} AS "mapSalesVolumeUnit"`;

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
         CASE WHEN ps.status <> 'applied' THEN 'unmapped' WHEN e.item_id IS NOT NULL THEN 'inventory' WHEN e.recipe_id IS NOT NULL THEN 'recipe'
              WHEN ps.resolved_type IS NOT NULL THEN ps.resolved_type ELSE 'unmapped' END AS "matchedType",
         CASE WHEN ps.status = 'applied' THEN COALESCE(it.name, rc.name, ps.resolved_name) END AS "matchedName",
         ps.resolved_name AS "snapName",
         (ps.resolved_type IS NOT NULL) AS frozen,
         CASE WHEN ps.status <> 'applied' THEN 'Unmapped'
              WHEN e.item_id IS NOT NULL THEN COALESCE(ic.name, 'Uncategorised')
              WHEN e.recipe_id IS NOT NULL THEN COALESCE(rcc.name, 'Uncategorised recipe')
              ELSE 'Unmapped' END AS "categoryName",
         ${ITEM_COLS}
`;

function orderBy(q) {
  const col = SORTS[q.sort] || SORTS.date;
  const dir = String(q.dir || q.order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  return `ORDER BY ${col} ${dir}, lower(ps.product_name) ASC, ps.id`;
}


// ---- Stock amounts (shared calculation) ---------------------------------
const VOL_CL = { ml: 0.1, cl: 1, dl: 10, l: 100 };
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const fmt = (v) => String(Math.round(num(v) * 100) / 100);
// The one amount formatter: trims trailing zeros, max 1 decimal (used for every volume/count shown or exported).
const fmt1 = (v) => String(Math.round(num(v) * 10) / 10);
const isVolUnit = (u) => !!VOL_CL[String(u || '').toLowerCase()];
// Display unit of an item = the unit defined for sales (the same fields the importer uses:
// the item's sales unit, or a Sales report name's unit), else its own volume unit.
function displayUnitFor(row, volUnit) {
  if (isVolUnit(row.itemSalesVolumeUnit)) return String(row.itemSalesVolumeUnit).toLowerCase();
  if (row.mapSalesName && isVolUnit(row.mapSalesVolumeUnit)) return String(row.mapSalesVolumeUnit).toLowerCase();
  return volUnit;
}
const toUnit = (amount, from, to) => amount * VOL_CL[from] / VOL_CL[to];

// Stock amount of ONE resolved inventory line (or pre-summed group of lines),
// using the importer's own computeInventoryLineReduction. Never reads the
// Flatpay name text.
function lineStock(row, qty) {
  const vol = num(row.itemVolume);
  const vu = String(row.itemVolumeUnit || '').toLowerCase();
  if (!(vol > 0) || !VOL_CL[vu]) return { hasVol: false, unit: row.unit || row.itemUnit || '', qty };
  const repo = require('../posSalesImport/posSalesImport.repository');
  const c = repo.computeInventoryLineReduction(
    { name: row.itemName, unit: row.itemUnit, volume: row.itemVolume, volume_unit: row.itemVolumeUnit,
      sales_volume: row.itemSalesVolume, sales_volume_unit: row.itemSalesVolumeUnit, serving_name: row.servingName },
    qty, row.unit || null,
    row.mapSalesName ? { sales_volume: row.mapSalesVolume, sales_volume_unit: row.mapSalesVolumeUnit } : null);
  let units = c.errorCode ? qty : num(c.stockReduction);
  // The amount stored when the import was applied wins, when it can be tied to
  // exactly these lines (same import + item, one stored row per line).
  if (row.effSum !== null && row.effSum !== undefined && row.effN === row.n && row.n > 0) units = num(row.effSum);
  return { hasVol: true, units, vol: units * vol, volUnit: vu, itemUnit: row.itemUnit || 'unit',
           whole: Math.abs(units - qty) < 1e-9, perUnit: qty > 0 ? (units * vol) / qty : 0 };
}

// One detailed line through the shared formatter: { primary, secondary } per the item's "Show sales as".
function lineSold(row) {
  const qty = num(row.quantity);
  if (row.status !== 'applied') return { primary: sold.soldText(qty), secondary: '' };
  if (!row.itemId) return { primary: row.recipeId ? sold.soldText(qty) : (row.frozen ? sold.soldText(qty) : ''), secondary: '' };
  const st = lineStock(row, qty);
  const own = row.unit && String(row.unit).trim();
  const counted = own && !isVolUnit(own) && !(row.mapSalesName && isVolUnit(row.mapSalesVolumeUnit));
  if (counted && !st.hasVol) return { primary: `${fmt1(qty)} ${own}`, secondary: '' };
  if (!st.hasVol) return { primary: `${fmt1(qty)} ${st.unit}`.trim(), secondary: '' };
  const du = displayUnitFor(row, st.volUnit);
  const amount = `${fmt1(toUnit(st.vol, st.volUnit, du))} ${du}`;
  const label = own && !isVolUnit(own) ? own : '';
  const servings = label ? `${fmt1(qty)} ${label}` : (st.whole ? `${fmt1(qty)} ${st.itemUnit}` : (isVolUnit(own) ? '' : `${fmt1(qty)} x ${fmt1(toUnit(st.perUnit, st.volUnit, du))} ${du}`));
  return sold.pick(row.showSalesAs, servings, amount, !st.whole);
}
function lineAmountText(row) { return lineSold(row).primary; }

async function groupSales(restaurantId, q, opts = {}) {
  const { sql: where, params, tz } = await buildWhere(restaurantId, q);
  const pre = await query(rt.fillTz(
    `SELECT e.item_id AS "itemId", e.recipe_id AS "recipeId", ps.product_name AS "productName", ps.unit, ps.status,
            SUM(ps.quantity)::float AS qty, COUNT(*)::int AS n,
            to_char(MIN(${DATE_EXPR}), 'YYYY-MM-DD') AS "firstDate",
            ${opts.byMonth ? `to_char(${DATE_EXPR}, 'YYYY-MM') AS month,` : ''}
            it.name AS "itemName", it.unit AS "itemUnit", it.volume::float AS "itemVolume", it.volume_unit AS "itemVolumeUnit",
            it.sales_volume::float AS "itemSalesVolume", it.sales_volume_unit AS "itemSalesVolumeUnit", it.serving_name AS "servingName", it.show_sales_as AS "showSalesAs",
            ${MAP_IS} AS "mapSalesName",
            ${MAP_VOL} AS "mapSalesVolume", ${MAP_VOL_UNIT} AS "mapSalesVolumeUnit",
            ps.resolved_name AS "snapName", (ps.resolved_type IS NOT NULL) AS frozen,
            rc.name AS "recipeName", COALESCE(ic.name, 'Uncategorised') AS "itemCategory", COALESCE(rcc.name, 'Uncategorised recipe') AS "recipeCategory",
            (SELECT SUM(ef.stock_reduction)::float FROM sales_import_effects ef WHERE ef.import_id = ps.sales_import_id AND ef.item_id = e.item_id) AS "effSum",
            (SELECT COUNT(*)::int FROM sales_import_effects ef WHERE ef.import_id = ps.sales_import_id AND ef.item_id = e.item_id) AS "effN"
     ${FROM_SQL} WHERE ${where}
     GROUP BY e.item_id, e.recipe_id, ps.product_name, ps.unit, ps.status, ps.sales_import_id, it.id, it.show_sales_as, rc.id, ic.id, rcc.id,
              m.is_sales_name, m.item_id, m.sales_volume, m.sales_volume_unit, ps.resolved_type, ps.resolved_name, ps.serving_amount, ps.serving_unit${opts.byMonth ? `, to_char(${DATE_EXPR}, 'YYYY-MM')` : ''}`, tz), params);
  if (opts.byMonth) {
    const by = new Map();
    pre.rows.forEach(r => { if (!by.has(r.month)) by.set(r.month, []); by.get(r.month).push(r); });
    return Array.from(by.entries()).sort((x, y) => y[0].localeCompare(x[0])).map(([month, rs]) => {
      const g = aggregateGroups(rs);
      return { month, lines: rs.reduce((n, r) => n + r.n, 0), products: g.length, byUnit: unitTotals(g) };
    });
  }
  return aggregateGroups(pre.rows);
}

function aggregateGroups(preRows) {
  // The unit a product is SOLD in is the unit stored on its sales lines (ps.unit, what the import
  // preview shows), or the unit of its "Sales report name" size. An item with a volume that has any
  // volume-sold lines (cl/ml/dl/l) is shown as ONE volume row in its most used selling unit;
  // otherwise each counted selling unit (glass, can, bottle ...) gets its own row, unconverted.
  const lineVolUnit = (r) => (isVolUnit(r.unit) ? String(r.unit).toLowerCase()
    : (r.mapSalesName && isVolUnit(r.mapSalesVolumeUnit) ? String(r.mapSalesVolumeUnit).toLowerCase() : null));
  const itemDisp = new Map();
  const usage = new Map();
  for (const r of preRows) {
    if (!r.itemId || r.status !== 'applied') continue;
    const iv = String(r.itemVolumeUnit || '').toLowerCase();
    if (!(num(r.itemVolume) > 0) || !isVolUnit(iv)) continue;
    const u = lineVolUnit(r);
    if (!u) continue;
    const m = usage.get(r.itemId) || new Map();
    m.set(u, (m.get(u) || 0) + num(r.qty));
    usage.set(r.itemId, m);
  }
  usage.forEach((m, id) => { itemDisp.set(id, Array.from(m.entries()).sort((x, y) => y[1] - x[1])[0][0]); });
  const groups = new Map();
  const get = (key, init) => { let g = groups.get(key); if (!g) { g = { key, lines: 0, applied: 0, waiting: 0, skipped: 0, ...init }; groups.set(key, g); } return g; };
  for (const r of preRows) {
    const resolved = r.status === 'applied' && (r.itemId || r.recipeId);
    let g;
    if (!resolved && r.status === 'applied' && r.frozen && r.snapName) {
      // Applied to an item/recipe that has since been deleted: keep showing the stored name.
      g = get('s:' + String(r.snapName).toLowerCase(), { type: 'name', refId: null, name: r.snapName, notMatched: false, categoryName: 'Deleted item', qty: 0 });
      g.qty += r.qty;
    } else if (!resolved) {
      g = get('n:' + String(r.productName).toLowerCase().trim(), { type: 'name', refId: null, name: r.productName, notMatched: true, categoryName: 'Unresolved', qty: 0 });
      g.qty += r.qty;
    } else if (r.recipeId) {
      g = get('r:' + r.recipeId, { type: 'recipe', refId: r.recipeId, name: r.recipeName, categoryName: r.recipeCategory, qty: 0 });
      g.qty += r.qty;
    } else {
      const st = lineStock(r, r.qty);
      if (st.hasVol && itemDisp.has(r.itemId)) {
        const du = itemDisp.get(r.itemId);
        g = get('i:' + r.itemId, { type: 'item', refId: r.itemId, name: r.itemName, categoryName: r.itemCategory, hasVol: true, vol: 0, units: 0, volUnit: du, itemUnit: st.itemUnit, serving: r.servingName || '', portions: 0, ways: new Map(), setting: r.showSalesAs });
        const vol = toUnit(st.vol, st.volUnit, du);
        g.vol += vol; g.units += st.units;
        if (!st.whole) g.portions += r.qty;
        const wholeUnit = r.unit && !isVolUnit(r.unit) ? r.unit : st.itemUnit;
        const label = st.whole ? wholeUnit : fmt1(toUnit(st.perUnit, st.volUnit, du)) + ' ' + du;
        const nm = !st.whole && r.unit && !isVolUnit(r.unit) ? String(r.unit).toLowerCase() : '';
        const w = g.ways.get(label) || { whole: st.whole, count: 0, vol: 0, label, nm };
        w.count += r.qty; w.vol += vol; g.ways.set(label, w);
      } else {
        // Counted selling unit: the line's own unit, no ml/cl conversion. The item's stock unit is
        // only a last fallback when the line carries no selling unit at all.
        const own = r.unit && String(r.unit).trim() ? String(r.unit).trim() : '';
        const unit = own || r.itemUnit || '';
        g = get('i:' + r.itemId + ':' + unit.toLowerCase(), { type: 'item', refId: r.itemId, name: r.itemName, categoryName: r.itemCategory, hasVol: false, noVolume: !st.hasVol, qty: 0, countUnit: unit, fallback: !own });
        g.qty += r.qty;
      }
    }
    g.lines += r.n;
    g[r.status] = (g[r.status] || 0) + r.n;
  }
  // Items that appear in several non-convertible units get a "set the size" note.
  const unitsPerItem = new Map();
  groups.forEach(g => { if (g.type === 'item' && !g.hasVol && g.noVolume) unitsPerItem.set(g.refId, (unitsPerItem.get(g.refId) || 0) + 1); });
  const rows = Array.from(groups.values()).map(g => {
    const o = { key: g.key, type: g.type, refId: g.refId, name: g.name, notMatched: !!g.notMatched, categoryName: g.categoryName,
                lines: g.lines, applied: g.applied, waiting: g.waiting, skipped: g.skipped };
    let shown = null;
    if (g.type === 'item' && g.hasVol) {
      o.qty = fmt1(g.vol); o.unit = g.volUnit;
      o.sortValue = g.vol * VOL_CL[g.volUnit]; o.total = { unit: g.volUnit, amount: g.vol };
      o.sub = `${fmt(g.units)} ${g.itemUnit}` + (g.portions > 0 ? ` - ${fmt1(g.portions)} ${g.serving ? g.serving.toLowerCase() : (num(g.portions) === 1 ? 'portion' : 'portions')}` : '');
      if (g.ways.size > 1) o.breakdown = Array.from(g.ways.values()).map(w =>
        `${fmt1(w.count)} x ${w.label}`).join(' - ');
      // Shared formatter: servings (by name) and amount, ordered by the item's "Show sales as".
      const ways = Array.from(g.ways.values());
      const servings = ways.map(w => w.nm ? `${fmt1(w.count)} ${w.nm}` : (w.whole ? `${fmt1(w.count)} ${w.label}` : `${fmt1(w.count)} x ${w.label}`)).join(', ');
      const amountPref = ways.length > 1 || (ways.length === 1 && !ways[0].whole);
      shown = sold.pick(g.setting, servings, `${fmt1(g.vol)} ${g.volUnit}`, amountPref);
    } else if (g.type === 'item') {
      o.qty = fmt1(g.qty); o.unit = g.countUnit; o.sortValue = g.qty; o.total = g.countUnit ? { unit: g.countUnit, amount: g.qty } : null;
      shown = { primary: `${fmt1(g.qty)} ${g.countUnit || ''}`.trim(), secondary: '' };
      if (unitsPerItem.get(g.refId) > 1) o.note = `Set the size on ${g.name} to combine`;
    } else if (g.type === 'recipe') {
      o.qty = fmt1(g.qty); o.unit = '-'; o.sortValue = g.qty; o.total = null;
      shown = { primary: sold.soldText(g.qty), secondary: '' };
    } else {
      o.qty = fmt1(g.qty); o.unit = ''; o.sortValue = g.qty; o.total = null;
      shown = { primary: sold.soldText(g.qty), secondary: '' };
    }
    o.primary = shown.primary; o.secondary = shown.secondary;
    return o;
  });
  return rows;
}

// "212 cl - 11 bottle" style totals: one entry per unit, units never mixed.
function unitTotals(rows) {
  const t = new Map();
  rows.forEach(r => { if (r.total) t.set(r.total.unit, (t.get(r.total.unit) || 0) + r.total.amount); });
  return Array.from(t.entries()).map(([unit, amount]) => ({ unit, amount: Math.round(amount * 100) / 100 }));
}

function sortGroups(rows, q) {
  const dir = String(q.dir || 'desc').toLowerCase() === 'asc' ? 1 : -1;
  const byName = q.sort === 'product';
  rows.sort((a, b) => {
    const c = byName ? String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase()) : a.sortValue - b.sortValue;
    return (c * dir) || String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase());
  });
  return rows;
}

// Lines behind one grouped row (tap to expand).
async function groupLines(req, res) {
  try {
    const { restaurantId } = req.auth;
    const { sql: where, params, tz } = await buildWhere(restaurantId, req.query);
    const t = req.query.groupType, id = req.query.groupId, name = req.query.groupName;
    let extra = '';
    if (t === 'item' && isUuid(id)) { params.push(id); extra = ` AND ps.status = 'applied' AND e.item_id = $${params.length}`; }
    else if (t === 'recipe' && isUuid(id)) { params.push(id); extra = ` AND ps.status = 'applied' AND e.recipe_id = $${params.length}`; }
    else if (t === 'name' && name) {
      params.push(String(name));
      extra = ` AND ps.product_name = $${params.length} AND NOT (ps.status = 'applied' AND (e.item_id IS NOT NULL OR e.recipe_id IS NOT NULL))`;
    } else return res.status(400).json({ ok: false, code: 'BAD_REQUEST', error: 'Unknown group.' });
    const r = await query(rt.fillTz(`${SELECT_SQL} ${FROM_SQL} WHERE ${where}${extra} ORDER BY ${DATE_EXPR} DESC, ps.id LIMIT 200`, tz), params);
    res.json({ ok: true, rows: r.rows.map(x => { const l = lineSold(x); return { ...x, amountText: l.primary, amountSecondary: l.secondary }; }) });
  } catch (e) {
    console.error('sales group lines error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function list(req, res) {
  try {
    const { restaurantId } = req.auth;
    const q = req.query;
    const pageSize = [10, 25, 50].includes(parseInt(q.pageSize, 10)) ? parseInt(q.pageSize, 10) : 25;
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    if (q.summary === 'months') {
      return res.json({ ok: true, months: await groupSales(restaurantId, q, { byMonth: true }) });
    }
    if (q.view === 'grouped') {
      const all = sortGroups(await groupSales(restaurantId, q), q);
      const start = (page - 1) * pageSize;
      return res.json({ ok: true, view: 'grouped', rows: all.slice(start, start + pageSize), totalRows: all.length, page, pageSize,
        totals: { products: all.length, lines: all.reduce((a, r) => a + r.lines, 0), byUnit: unitTotals(all) } });
    }
    const { sql: where, params, tz } = await buildWhere(restaurantId, q);

    const totals = await query(
      `SELECT COUNT(*)::int AS rows, COALESCE(SUM(ps.quantity), 0)::float AS quantity ${FROM_SQL} WHERE ${where}`,
      params
    );
    const rows = await query(
      rt.fillTz(`${SELECT_SQL} ${FROM_SQL} WHERE ${where} ${orderBy(q)} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, tz),
      params
    );
    const t = totals.rows[0];
    rows.rows.forEach(x => { const l = lineSold(x); x.amountText = l.primary; x.amountSecondary = l.secondary; });
    res.json({ ok: true, rows: rows.rows, totalRows: t.rows, page, pageSize, totals: { rows: t.rows, quantity: t.quantity } });
  } catch (e) {
    console.error('sales records error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// Cells starting with = + @ are prefixed so spreadsheets never run them as formulas.
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  // Text starting with = + - @ tab or CR would run as a formula in a spreadsheet; plain numbers (including negatives) are left alone.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function exportCsv(req, res) {
  try {
    const { restaurantId } = req.auth;
    const lines = [];
    if (req.query.view === 'grouped') {
      const rows = sortGroups(await groupSales(restaurantId, req.query), req.query);
      lines.push(['Product', 'Qty', 'Unit', 'Shown as', 'Also', 'Lines', 'Matched', 'Breakdown'].join(','));
      // Qty is a plain number and Unit is separate, so spreadsheets can sum it.
      for (const x of rows) {
        lines.push([x.name, x.qty, x.unit, x.primary, x.secondary, x.lines, x.notMatched ? 'Not matched' : '', x.breakdown || x.note || ''].map(csvCell).join(','));
      }
    } else {
      const { sql: where, params, tz } = await buildWhere(restaurantId, req.query);
      const r = await query(rt.fillTz(`${SELECT_SQL} ${FROM_SQL} WHERE ${where} ${orderBy(req.query)} LIMIT 5000`, tz), params);
      lines.push(['Date from', 'Date to', 'Stock name', 'Flatpay name', 'Quantity', 'Stock amount', 'Unit', 'Status', 'Category', 'Imported by'].join(','));
      for (const x of r.rows) {
        const t = lineAmountText(x);
        const m = /^(\S+)\s+(.*)$/.exec(t);
        lines.push([x.salesDateFrom, x.salesDateTo, x.matchedName || x.productName, x.productName, x.quantity,
          m ? m[1] : (t || ''), m ? m[2] : (x.unit || ''), x.status, x.categoryName, x.importedByName].map(csvCell).join(','));
      }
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

// Everything one import contains, grouped by product, through the shared formatter (cancelled imports included).
async function importLines(req, res) {
  try {
    if (!isUuid(req.query.importId)) return res.status(400).json({ ok: false, code: 'BAD_REQUEST', error: 'importId is required.' });
    const { sql: where, params, tz } = await buildWhere(req.auth.restaurantId, { importId: req.query.importId, period: 'all', _includeCancelled: true });
    const r = await query(rt.fillTz(`${SELECT_SQL} ${FROM_SQL} WHERE ${where} ORDER BY lower(ps.product_name), ps.id LIMIT 2000`, tz), params);
    res.json({ ok: true, rows: r.rows.map(x => {
      const l = lineSold(x);
      const matched = x.status === 'applied' && !!x.matchedName;
      return { name: matched ? x.matchedName : x.productName, flatpay: matched && x.matchedName !== x.productName ? x.productName : '',
        notMatched: !matched, status: x.status, primary: l.primary, secondary: l.secondary };
    }) });
  } catch (e) {
    console.error('import lines error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// Distinct sold product names that match no item or recipe mapping.
async function unmapped(req, res) {
  try {
    const { sql: where, params, tz } = await buildWhere(req.auth.restaurantId, { category: 'unmapped', period: 'all' });
    const r = await query(
      rt.fillTz(`SELECT ps.product_name AS "productName", COUNT(*)::int AS lines, SUM(ps.quantity)::float AS quantity,
              to_char(MAX(${DATE_EXPR}), 'YYYY-MM-DD') AS "lastSalesDate"
       ${FROM_SQL} WHERE ${where}
       GROUP BY ps.product_name ORDER BY lower(ps.product_name)`, tz),
      params
    );
    res.json({ ok: true, products: r.rows });
  } catch (e) {
    console.error('unmapped sales products error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// The four Sales Overview tiles, for one date range, from the SAME lines and grouping as the By product view.
// products  = distinct products (same merge and same count as the footer); items = sale count (never adds cl/ml);
// unresolved = lines waiting; unmatched = distinct POS names with no item/recipe that are not waiting.
async function overviewTotals(restaurantId, q) {
  const products = (await groupSales(restaurantId, q)).length;
  const { sql: where, params, tz } = await buildWhere(restaurantId, q);
  const r = await query(
    `SELECT ps.status, ps.product_name AS "productName", ps.unit, e.item_id AS "itemId", e.recipe_id AS "recipeId",
            (ps.resolved_type IS NOT NULL) AS frozen, SUM(ps.quantity)::float AS qty, COUNT(*)::int AS n,
            ${MAP_VOL} AS "svol", ${MAP_VOL_UNIT} AS "sunit",
            it.sales_volume::float AS "itemSv", it.sales_volume_unit AS "itemSvUnit"
     ${FROM_SQL} WHERE ${where}
     GROUP BY ps.status, ps.product_name, ps.unit, e.item_id, e.recipe_id, ps.resolved_type, ps.serving_amount, ps.serving_unit,
              m.sales_volume, m.sales_volume_unit, it.sales_volume, it.sales_volume_unit`, params);
  let items = 0, noSize = 0, unresolved = 0;
  const unmatched = new Set();
  for (const x of r.rows) {
    if (x.status === 'waiting') unresolved += x.n;
    else if (!x.itemId && !x.recipeId && !x.frozen) unmatched.add(String(x.productName).toLowerCase().trim());
    // Sale count of this group of lines: a counted unit (or a stored serving size) means qty already counts sales;
    // a bare volume amount is divided by the serving size when one is known, otherwise it cannot be counted.
    const volLine = isVolUnit(x.unit);
    if (!volLine || num(x.svol) > 0) items += x.qty;
    else if (num(x.itemSv) > 0 && isVolUnit(x.itemSvUnit)) items += (x.qty * VOL_CL[String(x.unit).toLowerCase()]) / (x.itemSv * VOL_CL[String(x.itemSvUnit).toLowerCase()]);
    else noSize += x.n;
  }
  return { products, items: Math.round(items * 100) / 100, unresolved, unmatched: unmatched.size, itemsExcludedLines: noSize };
}

module.exports = { overviewTotals, list, exportCsv, groupLines, staff, categories, unmapped, importLines, lineSold, FROM_SQL, DATE_EXPR, groupSales, unitTotals, lineStock, aggregateGroups };
