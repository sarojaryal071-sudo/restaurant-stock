const { query, transaction } = require('../../database');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { applyRecipeSaleTx, stockUnitsFromServing, stockUnitsFromSalesServing } = require('../../recipes');

/**
 * Compute SHA-256 hash of a buffer.
 */
function computeFileHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Normalize a Flatpay sales name for matching only (never for display):
 * trim, collapse repeated spaces, lowercase, and drop the space between a
 * number and its unit ("16 cl" / "16cl" / "16   CL" all become "16cl").
 */
function normalizeSalesName(s) {
  return String(s || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(\d)\s+(cl|ml|dl|l)\b/gi, '$1$2')
    .toLowerCase();
}

/**
 * Save or update a product mapping.
 *
 * Accepts either itemId or recipeId, plus an optional unit (existing
 * Flatpay/wine variable-pour override). Serving configuration lives only
 * on items (serving_name/sales_volume/sales_volume_unit) - there is no
 * separate per-mapping serving override. This is the legacy/quick mapping
 * path (the Sales screen's own per-row "map this name" dropdown) - rows it
 * writes always have is_sales_name = FALSE and are untouched by the Edit
 * Item "Sales report names" feature below.
 */
async function saveProductMapping(restaurantId, sourceProductName, itemId = null, recipeId = null, unit = null, source = 'flatpay') {
  await query(
    `INSERT INTO sales_product_mappings
       (restaurant_id, source, source_product_name, item_id, recipe_id, unit)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (restaurant_id, source, source_product_name)
     DO UPDATE SET
       item_id = EXCLUDED.item_id,
       recipe_id = EXCLUDED.recipe_id,
       unit = EXCLUDED.unit,
       updated_at = NOW()`,
    [restaurantId, source, sourceProductName, itemId, recipeId, unit]
  );
}

/**
 * Get all mappings for a restaurant + source.
 *
 * Returns an object keyed by the NORMALIZED source_product_name (see
 * normalizeSalesName), so "R Quadis 16 cl" / "r quadis 16cl" both look up
 * the same row. Each value contains itemId, recipeId, unit, and - for a
 * row created via Edit Item's "Sales report names" (isSalesName true) -
 * salesVolume/salesVolumeUnit, the per-name override used instead of the
 * item's own Default Serving Size.
 */
async function getMappings(restaurantId, source = 'flatpay') {
  const res = await query(
    `SELECT source_product_name, item_id, recipe_id, unit, sales_volume, sales_volume_unit, is_sales_name
     FROM sales_product_mappings
     WHERE restaurant_id = $1 AND source = $2`,
    [restaurantId, source]
  );

  const map = {};

  for (const row of res.rows) {
    map[normalizeSalesName(row.source_product_name)] = {
      sourceProductName: row.source_product_name,
      itemId: row.item_id || null,
      recipeId: row.recipe_id || null,
      unit: row.unit || null,
      isSalesName: row.is_sales_name === true,
      salesVolume: row.sales_volume !== null && row.sales_volume !== undefined ? parseFloat(row.sales_volume) : null,
      salesVolumeUnit: row.sales_volume_unit || null
    };
  }

  return map;
}

/**
 * How many stock units one sale deducts, for a Flatpay sales name:
 *   - a sized/counted-unit row (mappingSalesVolume set): mappingSalesVolume
 *     x quantitySold, converted via the item's Volume/Volume Unit (or 1:1
 *     when mappingSalesVolumeUnit already equals the item's own stock
 *     unit - a "Bottle"/"Keg" counted-unit row).
 *   - a plain name (mappingSalesVolume null): the item's own Default
 *     Serving Size, if configured; otherwise N raw counted units.
 * Returns { stockReduction: null, error } - never 0, never rounded - when
 * a cl/ml/dl/l size can't be converted because the item has no Volume.
 */
function computeSaleDeduction(quantitySold, mappingSalesVolume, mappingSalesVolumeUnit, item) {
  const qty = parseFloat(quantitySold);
  if (isNaN(qty) || qty <= 0) {
    return { stockReduction: null, error: 'Each sales item must have a positive quantity.' };
  }

  let salesVolume = mappingSalesVolume;
  let salesVolumeUnit = mappingSalesVolumeUnit;

  if (salesVolume === null || salesVolume === undefined) {
    salesVolume = item.sales_volume !== null && item.sales_volume !== undefined ? parseFloat(item.sales_volume) : null;
    salesVolumeUnit = item.sales_volume_unit || null;
  }

  if (salesVolume === null || salesVolume === undefined) {
    return { stockReduction: qty, error: null };
  }

  const reduction = stockUnitsFromSalesServing(qty, salesVolume, salesVolumeUnit, item.volume, item.volume_unit, item.unit);

  if (reduction === null || isNaN(reduction)) {
    return {
      stockReduction: null,
      error: `"${item.name}" has no Volume set, so this sales name can't be converted to stock units. Set the item's Physical Volume, then try importing again.`
    };
  }

  return { stockReduction: reduction, error: null };
}

/**
 * The one calculation for a direct inventory-item sale line: how many stock
 * units one line takes off, and the unit it is shown in. Used by the importer
 * (deductLineTx) and by Sales records / Reports, so both always agree.
 * salesNameMatch = the item's "Sales report name" mapping row for this
 * product (or null). Never touches the database.
 * Returns { stockReduction, displayUnit, errorCode, error }.
 */
function computeInventoryLineReduction(dbItem, quantitySold, salesUnit, salesNameMatch) {
  const configuredServingName = dbItem.serving_name ? String(dbItem.serving_name).trim() : '';
  const isConfiguredServing = !!salesUnit && !!configuredServingName &&
    salesUnit.trim().toLowerCase() === configuredServingName.toLowerCase();

  let stockReduction = quantitySold;
  let displayUnit = salesUnit || dbItem.unit;

  if (salesNameMatch) {
    const mappingSalesVolume = salesNameMatch.sales_volume !== null && salesNameMatch.sales_volume !== undefined
      ? parseFloat(salesNameMatch.sales_volume)
      : null;
    const { stockReduction: computed, error } = computeSaleDeduction(
      quantitySold,
      mappingSalesVolume,
      salesNameMatch.sales_volume_unit,
      dbItem
    );
    if (computed === null) return { stockReduction: null, displayUnit, errorCode: 'ITEM_HAS_NO_VOLUME', error };
    stockReduction = computed;
    displayUnit = salesNameMatch.sales_volume_unit || dbItem.unit;
  } else if (isConfiguredServing) {
    const converted = stockUnitsFromSalesServing(
      quantitySold,
      dbItem.sales_volume,
      dbItem.sales_volume_unit,
      dbItem.volume,
      dbItem.volume_unit,
      dbItem.unit
    );
    if (converted === null || isNaN(converted)) {
      return {
        stockReduction: null,
        displayUnit,
        errorCode: 'SERVING_CONVERSION_FAILED',
        error: `Cannot convert the configured serving size for "${dbItem.name}" into stock units. Set the item's physical Volume and Volume Unit, then try importing again.`
      };
    }
    stockReduction = converted;
    displayUnit = configuredServingName;
  } else if (salesUnit && dbItem.volume != null && dbItem.volume_unit) {
    const converted = stockUnitsFromServing(quantitySold, salesUnit, dbItem.volume, dbItem.volume_unit);
    if (converted !== null && !isNaN(converted)) stockReduction = converted;
    displayUnit = salesUnit;
  }
  return { stockReduction, displayUnit, errorCode: null, error: null };
}

/**
 * All "Sales report names" (is_sales_name = TRUE) for one item, in the
 * order they were created - what Edit Item's own section lists/edits.
 */
async function listSalesNamesForItem(restaurantId, itemId, source = 'flatpay') {
  const res = await query(
    `SELECT id, source_product_name, sales_volume, sales_volume_unit
     FROM sales_product_mappings
     WHERE restaurant_id = $1 AND item_id = $2 AND source = $3 AND is_sales_name = TRUE
     ORDER BY created_at ASC`,
    [restaurantId, itemId, source]
  );

  return res.rows.map(row => ({
    id: row.id,
    sourceProductName: row.source_product_name,
    salesVolume: row.sales_volume !== null && row.sales_volume !== undefined ? parseFloat(row.sales_volume) : null,
    salesVolumeUnit: row.sales_volume_unit || null
  }));
}

/**
 * Bulk-load every item's "Sales report names" for a restaurant in one
 * query, grouped by item_id - avoids an N+1 when listing every item.
 */
async function listSalesNamesForRestaurant(restaurantId, source = 'flatpay') {
  const res = await query(
    `SELECT item_id, id, source_product_name, sales_volume, sales_volume_unit
     FROM sales_product_mappings
     WHERE restaurant_id = $1 AND source = $2 AND is_sales_name = TRUE AND item_id IS NOT NULL
     ORDER BY created_at ASC`,
    [restaurantId, source]
  );

  const byItemId = new Map();
  for (const row of res.rows) {
    if (!byItemId.has(row.item_id)) byItemId.set(row.item_id, []);
    byItemId.get(row.item_id).push({
      id: row.id,
      sourceProductName: row.source_product_name,
      salesVolume: row.sales_volume !== null && row.sales_volume !== undefined ? parseFloat(row.sales_volume) : null,
      salesVolumeUnit: row.sales_volume_unit || null
    });
  }
  return byItemId;
}

/**
 * Replace this item's whole "Sales report names" list in one go (Edit Item
 * always saves the full list, never a single row). Validation (duplicate
 * names, Volume requirements) is the caller's job (inventory.js) - this
 * just persists whatever it's given. Never touches rows with
 * is_sales_name = FALSE (the legacy/quick-mapping path) or other items'.
 */
async function saveSalesNamesForItem(restaurantId, itemId, salesNames, source = 'flatpay') {
  await query(
    `DELETE FROM sales_product_mappings WHERE restaurant_id = $1 AND item_id = $2 AND source = $3 AND is_sales_name = TRUE`,
    [restaurantId, itemId, source]
  );

  for (const sn of salesNames) {
    await query(
      `INSERT INTO sales_product_mappings
         (restaurant_id, source, source_product_name, item_id, sales_volume, sales_volume_unit, is_sales_name)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
      [restaurantId, source, sn.sourceProductName, itemId, sn.salesVolume, sn.salesVolumeUnit]
    );
  }
}

/**
 * Check if an import with the given file hash already exists.
 */
// Per-restaurant matching settings (Settings > Sales report). Neutral defaults; cached for a few seconds.
const matchSettingsCache = new Map();
async function getMatchSettings(restaurantId) {
  const c = matchSettingsCache.get(restaurantId);
  if (c && Date.now() - c.at < 10000) return c.v;
  let v = { ignoreWords: [], readSizeFromName: true };
  try {
    const sec = await require('../settings/settings.service').getSection(restaurantId, 'salesReport');
    v = { ignoreWords: Array.isArray(sec && sec.ignoreWords) ? sec.ignoreWords : [], readSizeFromName: !sec || sec.readSizeFromName !== false };
  } catch (e) { /* defaults */ }
  matchSettingsCache.set(restaurantId, { at: Date.now(), v });
  return v;
}

// Items (with their sales names) and drink recipes of one restaurant, for the matcher.
async function loadMatchCatalog(restaurantId) {
  const items = await query(
    `SELECT id, name, unit, sales_volume, sales_volume_unit FROM items WHERE restaurant_id = $1 AND is_deleted = FALSE`, [restaurantId]);
  const recipes = await query(`SELECT id, name FROM recipes WHERE restaurant_id = $1 AND kind = 'drink'`, [restaurantId]);
  const sn = await listSalesNamesForRestaurant(restaurantId);
  return {
    items: items.rows.map(i => {
      const names = sn.get(i.id) || [];
      const used = names.filter(n => n.salesVolume && n.salesVolumeUnit).map(n => ({ amount: n.salesVolume, unit: n.salesVolumeUnit }));
      if (i.sales_volume && i.sales_volume_unit) used.push({ amount: parseFloat(i.sales_volume), unit: i.sales_volume_unit });
      return { id: i.id, name: i.name, salesNames: names.map(n => ({ name: n.sourceProductName, salesVolume: n.salesVolume, salesVolumeUnit: n.salesVolumeUnit })), usedSizes: used };
    }),
    recipes: recipes.rows
  };
}

// ADD one sales name to an item (never removes or replaces existing names; an existing identical name is kept).
async function addSalesNameForItem(restaurantId, itemId, name, salesVolume, salesVolumeUnit, source = 'flatpay') {
  const own = await query(`SELECT 1 FROM items WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`, [itemId, restaurantId]);
  if (!own.rows.length) throw { code: 'ITEM_NOT_FOUND', error: 'Item not found.' };
  const r = await query(
    `INSERT INTO sales_product_mappings (restaurant_id, source, source_product_name, item_id, sales_volume, sales_volume_unit, is_sales_name)
     VALUES ($1, $2, $3, $4, $5, $6, TRUE) ON CONFLICT (restaurant_id, source, source_product_name) DO NOTHING RETURNING id`,
    [restaurantId, source, String(name).trim(), itemId, salesVolume || null, salesVolume ? salesVolumeUnit : null]);
  return r.rows.length > 0;
}

async function importExists(restaurantId, fileHash) {
  const res = await query(
    `SELECT id FROM sales_imports WHERE restaurant_id = $1 AND file_hash = $2`,
    [restaurantId, fileHash]
  );

  return res.rows.length > 0;
}

/**
 * Record sales import and apply stock deductions.
 *
 * Runs inside an existing transaction.
 *
 * items may contain:
 *   { type: 'inventory', itemId, sourceProductName, quantitySold, salesUnit? }
 *   { type: 'recipe', recipeId, sourceProductName, quantitySold }
 *
 * salesUnit is the single value shown/edited in the Sales "Unit" column.
 * Item Configuration (items.serving_name/sales_volume/sales_volume_unit)
 * is the only source of truth for what a configured serving means - Sales
 * never stores its own copy of that configuration. Resolution order for
 * an inventory item (reuses the same conversion engine for every case -
 * see recipes.js, no product names are ever hardcoded here):
 *   1. salesUnit matches this item's configured serving_name (case-
 *      insensitive) - quantitySold means "servings sold"; convert via the
 *      item's own sales_volume/sales_volume_unit. Always either converts
 *      or refuses (SERVING_CONVERSION_FAILED) - never silently falls
 *      through to a raw stock-unit deduction.
 *   2. otherwise, salesUnit is a raw physical unit and the item has a
 *      physical volume - existing Flatpay/wine variable-pour path,
 *      unchanged: quantitySold is already a volume expressed in salesUnit.
 *   3. otherwise - normal stock-unit sale; quantitySold is deducted
 *      directly against the item's stock unit.
 */
// [type, itemId, recipeId, name, servingAmount, servingUnit, servingName] for the pos_sales columns.
function frozenParams(f) {
  if (!f) return [null, null, null, null, null, null, null];
  return [f.type, f.itemId || null, f.recipeId || null, f.name || null, f.servingAmount !== undefined ? f.servingAmount : null, f.servingUnit || null, f.servingName || null];
}

async function applyImport(tx, importId, restaurantId, userId, items, fileHash, periodStart, periodEnd, fingerprint = null) {
  await tx(
    `INSERT INTO sales_imports (id, restaurant_id, imported_by, source, period_start, period_end, file_hash, sales_date_from, sales_date_to, content_fingerprint)
     VALUES ($1, $2, $3, 'flatpay', $4::date, $5::date, $6, $4::date, $5::date, $7)`,
    [importId, restaurantId, userId, periodStart, periodEnd, fileHash, fingerprint]
  );
  // A report covers a date range; each line is stamped with the range end
  // (noon UTC, so the calendar date is stable in every timezone).
  const soldAt = `${periodEnd}T12:00:00Z`;
  const summary = { applied: 0, waiting: 0, changes: [] };

  for (const item of items) {
    const productName = item.sourceProductName || 'Unknown';

    if (item.type === 'waiting') {
      // Not set up yet: kept on this import and date, no stock effect.
      await tx(
        `INSERT INTO pos_sales (restaurant_id, provider, product_name, quantity, sold_at, unit, sales_import_id, sales_date, status, waiting_reason)
         VALUES ($1, 'flatpay', $2, $3, $6, $4, $5, $7, 'waiting', $8)`,
        [restaurantId, productName, item.quantitySold, item.salesUnit || null, importId, soldAt, periodEnd, item.waitingReason || null]
      );
      summary.waiting += 1;
      continue;
    }

    const r = await deductLineTx(tx, importId, restaurantId, userId, item);
    await tx(
      `INSERT INTO pos_sales (restaurant_id, provider, product_name, quantity, sold_at, unit, sales_import_id, sales_date, status, stock_applied_at,
                              resolved_type, resolved_item_id, resolved_recipe_id, resolved_name, serving_amount, serving_unit, serving_name)
       VALUES ($1, 'flatpay', $2, $3, $6, $4, $5, $7, 'applied', NOW(), $8, $9, $10, $11, $12, $13, $14)`,
      [restaurantId, productName, item.quantitySold, r.displayUnit || null, importId, soldAt, periodEnd,
        ...frozenParams(r.frozen)]
    );
    summary.applied += 1;
    summary.changes.push(...r.changes);
  }
  return summary;
}

/**
 * The importer's one stock-deduction routine (serving size / sales names /
 * counted unit / recipe ingredients). Used by applyImport and, later, by
 * applying a waiting line. Records sales_import_effects against importId and
 * locks the stock rows it changes. Returns { displayUnit, changes }.
 */
async function deductLineTx(tx, importId, restaurantId, userId, item) {
    const productName = item.sourceProductName || 'Unknown';

    if (item.type === 'recipe') {
      const deductions = await applyRecipeSaleTx(
        tx,
        restaurantId,
        userId,
        item.recipeId,
        item.quantitySold,
        'CSV_RECIPE_SALE',
        `Recipe "${productName}" imported from CSV and sold x${item.quantitySold}`
      );

      for (const ded of deductions) {
        await tx(
          `INSERT INTO sales_import_effects (id, import_id, item_id, stock_reduction)
           VALUES (gen_random_uuid(), $1, $2, $3)`,
          [importId, ded.itemId, ded.deduction]
        );
      }

      const rn = await tx(`SELECT name FROM recipes WHERE id = $1 AND restaurant_id = $2`, [item.recipeId, restaurantId]);
      return { displayUnit: null,
        frozen: { type: 'recipe', recipeId: item.recipeId, name: (rn.rows[0] && rn.rows[0].name) || productName },
        changes: deductions.map(d => ({ itemId: d.itemId, name: d.name || null, delta: -d.deduction })) };
    }

    // Direct inventory item sale.
    const itemId = item.itemId;
    const quantitySold = item.quantitySold;
    const salesUnit = item.salesUnit || null;

    const itemRes = await tx(
      `SELECT id, name, unit, volume, volume_unit, sales_volume, sales_volume_unit, serving_name
       FROM items
       WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`,
      [itemId, restaurantId]
    );

    if (itemRes.rows.length === 0) {
      throw { code: 'ITEM_NOT_FOUND', error: `Item not found: ${itemId}` };
    }

    const dbItem = itemRes.rows[0];

    // Sales report names (Flatpay): an exact-name row saved from Edit
    // Item, matched ignoring case/spacing - see normalizeSalesName. Takes
    // priority over everything below, which is all legacy behaviour for
    // names that were never configured this way.
    const salesNameRows = await tx(
      `SELECT source_product_name, sales_volume, sales_volume_unit
       FROM sales_product_mappings
       WHERE restaurant_id = $1 AND item_id = $2 AND source = 'flatpay' AND is_sales_name = TRUE`,
      [restaurantId, itemId]
    );
    const normalizedIncoming = normalizeSalesName(productName);
    let salesNameMatch = salesNameRows.rows.find(
      r => normalizeSalesName(r.source_product_name) === normalizedIncoming
    );
    // Same name in another word order, or a size written in the name (per-restaurant matching settings).
    if (!salesNameMatch) {
      salesNameMatch = require('./nameMatcher').rowFor(productName, salesNameRows.rows, dbItem.name, await getMatchSettings(restaurantId)) || undefined;
    }

    const calc = computeInventoryLineReduction(dbItem, quantitySold, salesUnit, salesNameMatch);
    if (calc.errorCode) throw { code: calc.errorCode, error: calc.error };
    const stockReduction = calc.stockReduction;
    const displayUnit = calc.displayUnit;

    await tx(
      `INSERT INTO sales_import_items (id, import_id, item_id, source_product_name, quantity_sold)
       VALUES ($1, $2, $3, $4, $5)`,
      [uuidv4(), importId, itemId, productName, quantitySold]
    );

    // Record exact stock reduction so cancellation can reverse it later.
    await tx(
      `INSERT INTO sales_import_effects (id, import_id, item_id, stock_reduction)
       VALUES (gen_random_uuid(), $1, $2, $3)`,
      [importId, itemId, stockReduction]
    );

    const stockRes = await tx(
      `SELECT quantity FROM stocks WHERE item_id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [itemId, restaurantId]
    );

    const current = stockRes.rows.length > 0 ? parseFloat(stockRes.rows[0].quantity) : 0;
    const newQty = current - stockReduction;

    const negSetting = await tx(
      `SELECT value FROM settings WHERE key = 'negativeStockAllowed'`
    );

    const negativeAllowed = negSetting.rows.length > 0 ? negSetting.rows[0].value === 'true' : false;

    if (!negativeAllowed && newQty < 0) {
      throw { code: 'NEGATIVE_STOCK_NOT_ALLOWED', error: `Insufficient stock for item ${dbItem.name}.` };
    }

    if (stockRes.rows.length > 0) {
      await tx(
        `UPDATE stocks SET quantity = $1, updated_at = NOW() WHERE item_id = $2 AND restaurant_id = $3`,
        [Math.max(0, newQty), itemId, restaurantId]
      );
    } else {
      await tx(
        `INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at)
         VALUES ($1, $2, $3, $4, NOW())`,
        [uuidv4(), itemId, restaurantId, Math.max(0, newQty)]
      );
    }

    return {
      displayUnit,
      // What this line was applied to, kept on the line so later renames never change history.
      frozen: { type: 'inventory', itemId, name: dbItem.name,
        servingAmount: salesNameMatch && salesNameMatch.sales_volume !== null ? salesNameMatch.sales_volume : null,
        servingUnit: salesNameMatch && salesNameMatch.sales_volume !== null ? salesNameMatch.sales_volume_unit : null,
        servingName: dbItem.serving_name || null },
      changes: [{ itemId, name: dbItem.name, unit: dbItem.unit, before: current, after: Math.max(0, newQty), delta: -stockReduction }]
    };
}

async function cancelImport(tx, importId, restaurantId, userId) {
  const importRes = await tx(
    `SELECT id, status
     FROM sales_imports
     WHERE id = $1 AND restaurant_id = $2
     FOR UPDATE`,
    [importId, restaurantId]
  );

  if (importRes.rows.length === 0) {
    throw { code: 'NOT_FOUND', error: 'Sales import not found.' };
  }

  if (importRes.rows[0].status === 'cancelled') {
    throw { code: 'ALREADY_CANCELLED', error: 'Sales import is already cancelled.' };
  }

  const effects = await tx(
    `SELECT e.item_id, e.stock_reduction, i.name AS item_name, i.unit AS item_unit
     FROM sales_import_effects e
     LEFT JOIN items i ON i.id = e.item_id
     WHERE e.import_id = $1`,
    [importId]
  );

  for (const effect of effects.rows) {
    const stockReduction = parseFloat(effect.stock_reduction);

    await tx(
      `UPDATE stocks
       SET quantity = quantity + $1, updated_at = NOW()
       WHERE item_id = $2 AND restaurant_id = $3`,
      [stockReduction, effect.item_id, restaurantId]
    );
  }

  await tx(
    `UPDATE sales_imports
     SET status = 'cancelled',
         cancelled_at = NOW(),
         cancelled_by = $1
     WHERE id = $2 AND restaurant_id = $3`,
    [userId || null, importId, restaurantId]
  );

  // Lines still waiting on this import will never be applied now.
  await tx(
    `UPDATE pos_sales SET status = 'discarded', waiting_reason = 'Import cancelled'
     WHERE sales_import_id = $1 AND status = 'waiting'`,
    [importId]
  );

  // Do NOT delete pos_sales rows.
  // They remain for historical audit and are excluded from active sales summary
  // by filtering on sales_imports.status = 'active'.

  await tx(
    `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp, meta)
     VALUES (gen_random_uuid(), 'CANCEL_SALES_IMPORT', $1, $2, $3, NOW(), $4::jsonb)`,
    [`Sales import ${importId.slice(0, 8)} cancelled and stock reversed`, userId, restaurantId,
     JSON.stringify(require('../audit/audit.service').cleanMeta({
       entity: 'salesImport', entityId: importId,
       items: effects.rows.map(e => ({ name: e.item_name, unit: e.item_unit, delta: parseFloat(e.stock_reduction) }))
     }))]
  );
}

// pg returns DATE columns as local-midnight JS Dates; format without tz shift.
function ymd(d) {
  if (typeof d === 'string') return d.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ACTIVE imports that are the same report: same fingerprint or file, or - for older
// imports without a fingerprint - same period + line count + total quantity.
async function findDuplicateImport(db, restaurantId, { fingerprint, fileHash, from, to, count, totalQty }) {
  const res = await db(
    `SELECT si.id, si.created_at, si.sales_date_from, si.sales_date_to, u.name AS imported_by_name
     FROM sales_imports si
     LEFT JOIN users u ON u.id = si.imported_by
     WHERE si.restaurant_id = $1 AND si.status = 'active'
       AND ( si.content_fingerprint = $2
          OR ($3::text IS NOT NULL AND si.file_hash = $3 AND si.sales_date_from = $4::date AND si.sales_date_to = $5::date)
          OR (si.content_fingerprint IS NULL AND si.sales_date_from = $4::date AND si.sales_date_to = $5::date
              AND (SELECT COUNT(*) FROM pos_sales p WHERE p.sales_import_id = si.id) = $6
              AND ABS((SELECT COALESCE(SUM(p.quantity), 0) FROM pos_sales p WHERE p.sales_import_id = si.id) - $7::numeric) < 0.0001) )
     ORDER BY si.created_at DESC LIMIT 1`,
    [restaurantId, fingerprint, fileHash || null, from, to, count, totalQty]
  );
  const r = res.rows[0];
  if (!r) return null;
  return { importId: r.id, importedAt: r.created_at, dateFrom: ymd(r.sales_date_from), dateTo: ymd(r.sales_date_to), importedByName: r.imported_by_name || null };
}

async function findOverlappingImports(restaurantId, from, to, excludeId) {
  const res = await query(
    `SELECT si.id, si.created_at, si.sales_date_from, si.sales_date_to, u.name AS imported_by_name
     FROM sales_imports si
     LEFT JOIN users u ON u.id = si.imported_by
     WHERE si.restaurant_id = $1 AND si.status = 'active'
       AND si.sales_date_from IS NOT NULL
       AND si.sales_date_from <= $3::date AND si.sales_date_to >= $2::date
       AND ($4::uuid IS NULL OR si.id <> $4::uuid)
     ORDER BY si.sales_date_from`,
    [restaurantId, from, to, excludeId || null]
  );
  return res.rows.map(r => ({
    importId: r.id,
    importedAt: r.created_at,
    dateFrom: ymd(r.sales_date_from),
    dateTo: ymd(r.sales_date_to),
    importedByName: r.imported_by_name || null
  }));
}

async function updateImportPeriod(restaurantId, importId, from, to) {
  return require('../../database').transaction(async tx => {
    const cur = await tx(
      `SELECT sales_date_from, sales_date_to FROM sales_imports WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`,
      [importId, restaurantId]
    );
    if (!cur.rows.length) return null;
    await tx(
      `UPDATE sales_imports SET content_fingerprint = NULL, sales_date_from = $1::date, sales_date_to = $2::date, period_start = $1::date, period_end = $2::date
       WHERE id = $3 AND restaurant_id = $4`,
      [from, to, importId, restaurantId]
    );
    await tx(
      `UPDATE pos_sales SET sales_date = $1::date, sold_at = ($1::date + TIME '12:00') AT TIME ZONE 'UTC'
       WHERE sales_import_id = $2 AND restaurant_id = $3`,
      [to, importId, restaurantId]
    );
    const r = cur.rows[0];
    return {
      oldFrom: r.sales_date_from ? ymd(r.sales_date_from) : null,
      oldTo: r.sales_date_to ? ymd(r.sales_date_to) : null
    };
  });
}

// An import belongs to the day its sales started (sales_date_from), else the day it was entered (restaurant timezone).
const importDay = (tz) => `COALESCE(si.sales_date_from, ${require('../restaurantTime').dayOf('si.created_at', tz)})`;

async function summariseImports(restaurantId, period) {
  const IMPORT_DAY = importDay(await require('../restaurantTime').getTimezone(restaurantId));
  const { periodSql } = require('../period');
  const params = [restaurantId];
  const r = await query(
    `SELECT to_char(${IMPORT_DAY}, 'YYYY-MM') AS month, COUNT(*)::int AS imports,
            COUNT(*) FILTER (WHERE si.status = 'cancelled')::int AS cancelled
     FROM sales_imports si WHERE si.restaurant_id = $1${periodSql(IMPORT_DAY, period, params)}
     GROUP BY 1 ORDER BY 1 DESC`, params);
  return r.rows;
}

async function listImports(restaurantId, start, end, period) {
  const IMPORT_DAY = importDay(await require('../restaurantTime').getTimezone(restaurantId));
  let sql = `
    SELECT si.id,
           si.created_at,
           si.status,
           si.cancelled_at,
           ps.product_name,
           ps.quantity,
           ps.unit,
           ps.sold_at,
           si.sales_date_from,
           si.sales_date_to,
           u.name AS imported_by_name
    FROM sales_imports si
    LEFT JOIN users u ON u.id = si.imported_by
    LEFT JOIN pos_sales ps ON ps.sales_import_id = si.id
    WHERE si.restaurant_id = $1
  `;

  const params = [restaurantId];
  if (period) sql += require('../period').periodSql(IMPORT_DAY, period, params);

  if (start) {
    sql += ` AND si.created_at >= $${params.push(start)}`;
  }

  if (end) {
    sql += ` AND si.created_at <= $${params.push(end)}`;
  }

  sql += ` ORDER BY si.created_at DESC, ps.sold_at ASC`;

  const res = await query(sql, params);
  const map = new Map();

  for (const row of res.rows) {
    if (!map.has(row.id)) {
      map.set(row.id, {
        id: row.id,
        createdAt: row.created_at,
        status: row.status,
        cancelledAt: row.cancelled_at || null,
        salesDateFrom: row.sales_date_from ? ymd(row.sales_date_from) : null,
        salesDateTo: row.sales_date_to ? ymd(row.sales_date_to) : null,
        importedByName: row.imported_by_name || null,
        items: []
      });
    }

    if (row.product_name) {
      map.get(row.id).items.push({
        productName: row.product_name,
        quantity: parseFloat(row.quantity) || 0,
        unit: row.unit || null,
        soldAt: row.sold_at
      });
    }
  }

  return Array.from(map.values());
}

module.exports = {
  computeFileHash,
  normalizeSalesName,
  computeSaleDeduction,
  computeInventoryLineReduction,
  saveProductMapping,
  getMappings,
  listSalesNamesForItem,
  listSalesNamesForRestaurant,
  saveSalesNamesForItem,
  importExists,
  applyImport,
  deductLineTx,
  getMatchSettings,
  loadMatchCatalog,
  addSalesNameForItem,
  frozenParams,
  cancelImport,
  findOverlappingImports,
  findDuplicateImport,
  updateImportPeriod,
  ymd,
  listImports,
  summariseImports
};