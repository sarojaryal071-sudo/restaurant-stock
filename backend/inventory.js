const { v4: uuidv4 } = require('uuid');
const { query, transaction } = require('./database');

// -------------------------------------------------------------------
// Helper: write log entry
// -------------------------------------------------------------------
async function writeLog(action, details, restaurantId, userId, meta) {
  await require('./src/audit/audit.service').logActivity(restaurantId, userId, action, details, meta);
}

// -------------------------------------------------------------------
// Helper: validate reason / unit against database
// -------------------------------------------------------------------
async function isValidReason(reason) {
  if (!reason) return false;
  const res = await query(
    `SELECT id FROM inventory_adjustment_reasons WHERE value = $1 AND enabled = TRUE AND COALESCE(is_system, FALSE) = FALSE`,
    [reason]
  );
  return res.rows.length > 0;
}

async function isValidUnit(unit) {
  if (!unit) return true;
  const res = await query(
    `SELECT id FROM inventory_units WHERE value = $1 AND enabled = TRUE`,
    [unit]
  );
  return res.rows.length > 0;
}

// -------------------------------------------------------------------
// loadStock – returns nested categories → items with quantities
// -------------------------------------------------------------------
async function loadStock(req, res) {
  const { restaurantId } = req.auth;

  try {
    // Categories (active, ordered)
    const catRes = await query(
      `SELECT c.id, c.name, tr.id AS tax_rate_id, tr.name AS tax_rate_name, tr.percent AS tax_rate_percent
       FROM categories c
       LEFT JOIN tax_rates tr ON tr.id = c.tax_rate_id
       WHERE c.restaurant_id = $1 AND c.is_deleted = FALSE
       ORDER BY c.sort_order ASC`,
      [restaurantId]
    );

    const categories = [];

    // Bulk-fetch every item's "Sales report names" once, instead of a
    // per-item query inside the loop below.
    const { listSalesNamesForRestaurant } = require('./src/posSalesImport/posSalesImport.repository');
    const salesNamesByItemId = await listSalesNamesForRestaurant(restaurantId);

    for (const cat of catRes.rows) {
      // Items in this category (active)
      const itemRes = await query(
        `SELECT i.id, i.name, i.unit, i.volume, i.volume_unit, i.prep_recipe_id,
                i.sales_volume, i.sales_volume_unit, i.serving_name, i.show_sales_as,
                COALESCE(s.quantity, 0) AS qty
         FROM items i
         LEFT JOIN stocks s ON i.id = s.item_id AND s.restaurant_id = $1
         WHERE i.category_id = $2 AND i.is_deleted = FALSE AND i.restaurant_id = $1
         ORDER BY i.name ASC`,
        [restaurantId, cat.id]
      );

      const items = itemRes.rows.map(item => {
        const qty = parseFloat(item.qty) || 0;
        const volume = item.volume !== null && item.volume !== undefined ? parseFloat(item.volume) : null;
        const volumeUnit = item.volume_unit || null;

        let remainingVolume = null;
        let remainingVolumeUnit = null;

        if (volume !== null && volumeUnit) {
          const wholeUnits = Math.floor(Math.abs(qty) + Number.EPSILON) * (qty < 0 ? -1 : 1);
          const fractionalUnits = qty - wholeUnits;
          const rawRemainingVolume = fractionalUnits * volume;

          remainingVolumeUnit = volumeUnit;
          remainingVolume = Number(rawRemainingVolume.toFixed(3));
        }

        return {
          id: item.id,
          name: item.name,
          unit: item.unit || undefined,
          volume,
          volumeUnit,
          salesVolume: item.sales_volume !== null && item.sales_volume !== undefined
            ? parseFloat(item.sales_volume)
            : null,
          salesVolumeUnit: item.sales_volume_unit || null,
          servingName: item.serving_name || null,
          showSalesAs: item.show_sales_as || 'auto',
          prepRecipeId: item.prep_recipe_id || null,
          salesNames: (salesNamesByItemId.get(item.id) || []).map(sn => ({
            id: sn.id,
            sourceProductName: sn.sourceProductName,
            salesVolume: sn.salesVolume,
            salesVolumeUnit: sn.salesVolumeUnit
          })),
          qty,
          remainingVolume,
          remainingVolumeUnit
        };
      });

      categories.push({
        id: cat.id,
        name: cat.name,
        icon: 'default',
        taxRateId: cat.tax_rate_id || null,
        taxRateName: cat.tax_rate_name || null,
        taxRatePercent: cat.tax_rate_percent !== null && cat.tax_rate_percent !== undefined ? parseFloat(cat.tax_rate_percent) : null,
        items
      });
    }

    res.json({ ok: true, categories });
  } catch (err) {
    console.error('loadStock error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// saveStock – requires reason for every change, records adjustments
// -------------------------------------------------------------------
async function saveStock(req, res) {
  const { restaurantId, userId } = req.auth;
  const updates = req.body.updates || [];   // array of { itemId, quantity, reason?, note? }

  try {
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'No updates provided.' });
    }

    let changed;   // <--- declared here, before the transaction

    // Only the items actually in this batch are needed - scope the
    // stock/item lookups to them with = ANY($1) instead of pulling
    // every item the restaurant has (which could be hundreds, for a
    // save that touches 20).
    const requestedItemIds = [...new Set(
      updates.map(u => u.itemId).filter(id => typeof id === 'string' && id)
    )];

    await transaction(async (tx) => {
      // 1. Load current stock, item names and valid reasons for the
      // items in this batch up front - everything the per-item loop
      // below needs is already in memory, so it validates without any
      // further round trips per item.
      const stockRows = await tx(
        `SELECT item_id, quantity FROM stocks WHERE restaurant_id = $1 AND item_id = ANY($2)`,
        [restaurantId, requestedItemIds]
      );
      const stockMap = new Map();
      for (const r of stockRows.rows) {
        stockMap.set(r.item_id, parseFloat(r.quantity) || 0);
      }

      const itemRows = await tx(
        `SELECT id, name, unit FROM items WHERE restaurant_id = $1 AND is_deleted = FALSE AND id = ANY($2)`,
        [restaurantId, requestedItemIds]
      );
      const itemMap = new Map();
      const unitMap = new Map();
      for (const r of itemRows.rows) { itemMap.set(r.id, r.name); unitMap.set(r.id, r.unit); }

      const reasonRows = await tx(
        `SELECT value, direction, requires_note, display_name FROM inventory_adjustment_reasons WHERE enabled = TRUE AND COALESCE(is_system, FALSE) = FALSE`
      );
      const validReasons = new Set(reasonRows.rows.map(r => `${r.value}|${r.direction}`));
      const reasonInfoByValue = new Map(reasonRows.rows.map(r => [r.value, r]));

      // 2. Collect only items whose quantity actually changes, validate reasons
      changed = [];   // <--- initialized here
      for (const upd of updates) {
        const itemId = upd.itemId;
        const newQty = parseFloat(upd.quantity);
        if (!itemId || isNaN(newQty)) continue;

        // Verify item exists and is not deleted
        if (!itemMap.has(itemId)) continue;

        const oldQty = stockMap.has(itemId) ? stockMap.get(itemId) : 0;
        if (newQty === oldQty) continue;   // no change → skip

        // Reason required for every change
        const reason = (upd.reason || '').trim();
        if (!reason) throw { code: 'VALIDATION_ERROR', error: `Reason is required for item "${itemMap.get(itemId) || itemId}".` };

        // Determine direction from quantity change
        const direction = newQty > oldQty ? 'increase' : 'decrease';

        // Validate reason – must exist, be enabled, and have the correct direction
        if (!validReasons.has(`${reason}|${direction}`)) {
          throw { code: 'VALIDATION_ERROR', error: `Invalid reason "${reason}" for a ${direction} adjustment on item "${itemMap.get(itemId) || itemId}".` };
        }

        // Note required – generalized via requires_note (falls back to
        // the old 'other_' string match if the reason row predates the
        // column, which it never does once migrated, but is harmless).
        const reasonInfo = reasonInfoByValue.get(reason);
        const requiresNote = reasonInfo ? reasonInfo.requires_note : reason.startsWith('other_');
        if (requiresNote && !(upd.note || '').trim()) {
          const label = reasonInfo ? reasonInfo.display_name : 'Other';
          throw { code: 'VALIDATION_ERROR', error: `A note is required when reason is "${label}" for item "${itemMap.get(itemId) || itemId}".` };
        }

        changed.push({ itemId, oldQty, newQty, reason, note: (upd.note || '').trim() });
      }

      // 3. If nothing changed, exit early (still OK)
      if (changed.length === 0) return;

      // 4. Create adjustment header
      const adjId = uuidv4();
      await tx(
        `INSERT INTO inventory_adjustments (id, restaurant_id, user_id) VALUES ($1, $2, $3)`,
        [adjId, restaurantId, userId || null]
      );

      // 5. Upsert stocks (set absolute quantity) in two batched
      // statements - one for items that already have a stocks row
      // (UPDATE), one for items that don't (INSERT) - instead of a
      // per-item existence check + per-item write.
      const toUpdate = changed.filter(c => stockMap.has(c.itemId));
      const toInsert = changed.filter(c => !stockMap.has(c.itemId));

      if (toUpdate.length > 0) {
        const rowsSql = [];
        const params = [restaurantId];
        let i = 2;
        for (const c of toUpdate) {
          rowsSql.push(`($${i++}::uuid, $${i++}::numeric)`);
          params.push(c.itemId, Math.max(0, c.newQty));
        }
        await tx(
          `UPDATE stocks AS s SET quantity = v.quantity, updated_at = NOW()
           FROM (VALUES ${rowsSql.join(', ')}) AS v(item_id, quantity)
           WHERE s.item_id = v.item_id AND s.restaurant_id = $1`,
          params
        );
      }

      if (toInsert.length > 0) {
        const rowsSql = [];
        const params = [];
        let i = 1;
        for (const c of toInsert) {
          rowsSql.push(`($${i++}, $${i++}, $${i++}, $${i++}, NOW())`);
          params.push(uuidv4(), c.itemId, restaurantId, Math.max(0, c.newQty));
        }
        await tx(
          `INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at)
           VALUES ${rowsSql.join(', ')}`,
          params
        );
      }

      // 6. Record every adjustment item in one batched insert.
      {
        const rowsSql = [];
        const params = [];
        let i = 1;
        for (const c of changed) {
          const diff = c.newQty - c.oldQty;
          rowsSql.push(`($${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++})`);
          params.push(uuidv4(), adjId, c.itemId, c.oldQty, c.newQty, diff, c.reason, c.note || null);
        }
        await tx(
          `INSERT INTO inventory_adjustment_items (id, adjustment_id, item_id, old_quantity, new_quantity, difference, reason, note)
           VALUES ${rowsSql.join(', ')}`,
          params
        );
      }

      // 7. Log entry is part of the same transaction now, instead of a
      // separate call after commit - the log row and the stock change
      // either both happen or neither does.
      const adjMeta = require('./src/audit/audit.service').cleanMeta({
        entity: 'stock', entityId: adjId,
        items: changed.map(c => ({
          name: itemMap.get(c.itemId), unit: unitMap.get(c.itemId) || null,
          before: c.oldQty, after: c.newQty, delta: Math.round((c.newQty - c.oldQty) * 1e6) / 1e6,
          reason: c.reason, note: c.note || null
        }))
      });
      await tx(
        `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp, meta)
         VALUES ($1, 'BATCH_SAVE', $2, $3, $4, NOW(), $5::jsonb)`,
        [uuidv4(), `${changed.length} ${changed.length === 1 ? 'item' : 'items'} adjusted`, userId || null, restaurantId || null, JSON.stringify(adjMeta)]
      );
    });

    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('saveStock error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// addCustomItem (with unit validation)
// -------------------------------------------------------------------
// A category id coming from the client must belong to the caller's restaurant (tenant isolation).
async function categoryInRestaurant(categoryId, restaurantId) {
  const r = await query(`SELECT 1 FROM categories WHERE id::text = $1 AND restaurant_id = $2`, [String(categoryId), restaurantId]);
  return r.rows.length > 0;
}

async function addCustomItem(req, res) {
  const { restaurantId, userId } = req.auth;
  const {
    categoryId,
    name,
    quantity,
    unit,
    volume,
    volumeUnit,
    salesVolume,
    salesVolumeUnit,
    servingName
  } = req.body;

  if (!categoryId || !name) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing categoryId or name' });
  }
  if (!(await categoryInRestaurant(categoryId, restaurantId))) {
    return res.json({ ok: false, code: 'NOT_FOUND', error: 'Category not found' });
  }

  const newUnit = (unit || '').trim();
  if (newUnit && !(await isValidUnit(newUnit))) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: `Invalid unit: ${newUnit}` });
  }

  const parsedVolume = volume !== undefined && volume !== null && volume !== '' ? parseFloat(volume) : null;
  const newVolumeUnit = (volumeUnit || '').trim() || null;

  if (parsedVolume !== null && (isNaN(parsedVolume) || parsedVolume <= 0)) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Volume must be a positive number.' });
  }

  if (parsedVolume !== null && !['ml', 'cl', 'L'].includes(newVolumeUnit)) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Volume unit must be ml, cl, or L.' });
  }

  const parsedSalesVolume = salesVolume !== undefined && salesVolume !== null && salesVolume !== ''
    ? parseFloat(salesVolume)
    : null;
  const newSalesVolumeUnit = (salesVolumeUnit || '').trim() || null;

  if (parsedSalesVolume !== null && (isNaN(parsedSalesVolume) || parsedSalesVolume <= 0)) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Sales volume must be a positive number.' });
  }

  if (parsedSalesVolume !== null && newSalesVolumeUnit && !(await isValidUnit(newSalesVolumeUnit))) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: `Invalid sales volume unit: ${newSalesVolumeUnit}` });
  }

  // Guard against the "silent fallback" risk: a configured serving size in a
  // unit different from the stock unit can only be converted into stock
  // units if the item's physical Volume/Volume Unit are also known
  // (stockUnitsFromSalesServing requires them). Without this, an import
  // could silently treat "6 shots" as "6 bottles". Refuse to save that
  // combination up front rather than letting it reach the deduction path.
  if (parsedSalesVolume !== null && newSalesVolumeUnit) {
    const salesUnitNorm = newSalesVolumeUnit.trim().toLowerCase();
    const stockUnitNorm = newUnit.trim().toLowerCase();
    if (salesUnitNorm !== stockUnitNorm && (parsedVolume === null || !newVolumeUnit)) {
      return res.json({
        ok: false,
        code: 'VALIDATION_ERROR',
        error: 'A serving size in a different unit than "Counted in" requires Volume and Volume Unit to be set first.'
      });
    }
  }

  const newServingName = (servingName || '').trim() || null;

  try {
    const itemId = uuidv4();
    const qty = parseFloat(quantity) || 0;

    await transaction(async (tx) => {
      await tx(
        `INSERT INTO items (id, name, category_id, unit, default_quantity, restaurant_id, is_default, is_deleted, container_volume, volume, volume_unit, sales_volume, sales_volume_unit, serving_name, created_at)
         VALUES ($1, $2, $3, $4, 0, $5, FALSE, FALSE, NULL, $6, $7, $8, $9, $10, NOW())`,
        [itemId, name, categoryId, newUnit, restaurantId, parsedVolume, newVolumeUnit, parsedSalesVolume, newSalesVolumeUnit, newServingName]
      );
      await tx(
        `INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at)
         VALUES ($1, $2, $3, $4, NOW())`,
        [uuidv4(), itemId, restaurantId, qty]
      );
    });

    await writeLog('ADD_CUSTOM_ITEM', `Item "${name}" added`, restaurantId, userId);
    res.json({ ok: true, item: { id: itemId, name, qty, custom: true, servingName: newServingName } });
  } catch (err) {
    console.error('addCustomItem error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// resolveServingName - the serving_name to save for an updateItem call.
//
// `servingName` is optional/nullable: omitted from the request means
// "leave it as-is", while an empty string or an explicit `null` means
// "the user cleared it". Those must never be handled with `String(x)` -
// in JavaScript, String(null) is the literal text "null", not an empty
// string, so a naive `String(servingName).trim() || null` would save the
// actual word "null" into the database the moment someone cleared the
// field. `(servingName || '').trim() || null` treats null/undefined/''
// identically as "no value", which is the only correct behavior here.
// -------------------------------------------------------------------
function resolveServingName(servingName, existingServingName) {
  return servingName !== undefined
    ? ((servingName || '').trim() || null)
    : (existingServingName || null);
}

// -------------------------------------------------------------------
// updateItem
// -------------------------------------------------------------------
/**
 * Validate and normalize the "Sales report names (Flatpay)" rows sent by
 * Edit Item. Each row is either a plain name (salesVolume omitted/null -
 * deducts via the item's own Default Serving Size, or a raw counted unit
 * if it has none) or a sized/counted-unit row (salesVolume > 0, with
 * salesVolumeUnit one of ml/cl/dl/l or this item's own "Counted in" unit).
 * Throws a plain { code, error } on the first problem found - never
 * partially saves. Names are compared ignoring case/spacing (see
 * normalizeSalesName) for the per-restaurant uniqueness check only; the
 * original text is what's stored and matched against sales reports later.
 */
async function validateSalesNames(restaurantId, itemId, itemUnit, itemVolume, itemVolumeUnit, salesNames) {
  const { normalizeSalesName } = require('./src/posSalesImport/posSalesImport.repository');

  const seen = new Map();
  const result = [];

  for (const raw of salesNames) {
    const sourceProductName = String((raw && raw.sourceProductName) || '').trim();
    if (!sourceProductName) {
      throw { code: 'VALIDATION_ERROR', error: 'Every sales name must have text.' };
    }

    const normalized = normalizeSalesName(sourceProductName);
    if (seen.has(normalized)) {
      throw { code: 'VALIDATION_ERROR', error: `"${sourceProductName}" is listed more than once.` };
    }
    seen.set(normalized, sourceProductName);

    let salesVolume = null;
    let salesVolumeUnit = null;

    if (raw && raw.salesVolume !== undefined && raw.salesVolume !== null && raw.salesVolume !== '') {
      salesVolume = parseFloat(raw.salesVolume);
      if (isNaN(salesVolume) || salesVolume <= 0) {
        throw { code: 'VALIDATION_ERROR', error: `"${sourceProductName}": volume must be a positive number.` };
      }

      salesVolumeUnit = String((raw.salesVolumeUnit || '')).trim();
      const isCountedUnit = itemUnit && salesVolumeUnit.toLowerCase() === String(itemUnit).trim().toLowerCase();
      const isPhysicalUnit = ['ml', 'cl', 'dl', 'l'].includes(salesVolumeUnit.toLowerCase());

      if (!isCountedUnit && !isPhysicalUnit) {
        throw { code: 'VALIDATION_ERROR', error: `"${sourceProductName}": unit must be ml, cl, dl, l, or "${itemUnit || 'the item\'s counted unit'}".` };
      }

      if (isPhysicalUnit && !isCountedUnit && (itemVolume === null || itemVolume === undefined || !itemVolumeUnit)) {
        throw { code: 'VALIDATION_ERROR', error: `"${sourceProductName}": this item has no Physical Volume set, so a ${salesVolumeUnit} size can't be converted to stock units.` };
      }

      // Store a counted-unit row in the item's own exact casing (never the
      // caller's), so the Edit Item unit dropdown - whose only counted-unit
      // option is the item's own unit string - always finds a match.
      if (isCountedUnit) salesVolumeUnit = itemUnit;
    }

    result.push({ sourceProductName, salesVolume, salesVolumeUnit });
  }

  if (result.length === 0) return result;

  // Cross-item uniqueness: a normalized name already used by a DIFFERENT
  // item in this restaurant is rejected with a clear, specific error.
  const { query: dbQuery } = require('./database');
  const existing = await dbQuery(
    `SELECT source_product_name, item_id, i.name AS item_name
     FROM sales_product_mappings m
     JOIN items i ON i.id = m.item_id
     WHERE m.restaurant_id = $1 AND m.source = 'flatpay' AND m.is_sales_name = TRUE AND m.item_id != $2`,
    [restaurantId, itemId]
  );

  for (const row of existing.rows) {
    const normalized = normalizeSalesName(row.source_product_name);
    if (seen.has(normalized)) {
      throw {
        code: 'DUPLICATE_SALES_NAME',
        error: `"${seen.get(normalized)}" is already used by "${row.item_name}".`
      };
    }
  }

  return result;
}

async function updateItem(req, res) {
  const { restaurantId, userId } = req.auth;
  const {
    itemId,
    name,
    unit,
    defaultQuantity,
    categoryId,
    containerVolume,
    volume,
    volumeUnit,
    salesVolume,
    salesVolumeUnit,
    servingName,
    showSalesAs,
    purchaseCost,
    salesNames
  } = req.body;

  if (!itemId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing itemId' });

  try {
    // Fetch existing item
    const existing = await query(
      `SELECT * FROM items WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`,
      [itemId, restaurantId]
    );
    if (existing.rows.length === 0) {
      return res.json({ ok: false, code: 'NOT_FOUND', error: 'Item not found' });
    }

    // Guard against the same null->"null" bug fixed in resolveServingName:
    // `name || ''` before String() so an explicit null never survives as
    // the literal text "null" (which would also slip past the "cannot be
    // empty" check below, since a non-empty string is truthy).
    const newName = name !== undefined ? String(name || '').trim() : existing.rows[0].name;
    const newUnit = unit !== undefined ? unit : existing.rows[0].unit;
    const newDefaultQty = defaultQuantity !== undefined ? parseFloat(defaultQuantity) || 0 : parseFloat(existing.rows[0].default_quantity) || 0;
    const newCategoryId = categoryId || existing.rows[0].category_id;
    if (categoryId && categoryId !== existing.rows[0].category_id && !(await categoryInRestaurant(categoryId, restaurantId))) {
      return res.json({ ok: false, code: 'NOT_FOUND', error: 'Category not found' });
    }
    const newContainerVolume = containerVolume !== undefined ? parseInt(containerVolume, 10) || null : existing.rows[0].container_volume;

    let newVolume;
    let newVolumeUnit;

    if (volume !== undefined && volume !== null && volume !== '') {
      newVolume = parseFloat(volume);
      if (isNaN(newVolume) || newVolume <= 0) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Volume must be a positive number.' });
      }
      newVolumeUnit = (volumeUnit || '').trim() || null;
      if (!['ml', 'cl', 'L'].includes(newVolumeUnit)) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Volume unit must be ml, cl, or L.' });
      }
    } else {
      newVolume = null;
      newVolumeUnit = null;
    }

    let newSalesVolume;
    let newSalesVolumeUnit;

    if (salesVolume !== undefined && salesVolume !== null && salesVolume !== '') {
      newSalesVolume = parseFloat(salesVolume);
      if (isNaN(newSalesVolume) || newSalesVolume <= 0) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Sales volume must be a positive number.' });
      }
      newSalesVolumeUnit = (salesVolumeUnit || '').trim() || null;
      if (newSalesVolumeUnit && !(await isValidUnit(newSalesVolumeUnit))) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: `Invalid sales volume unit: ${newSalesVolumeUnit}` });
      }
    } else {
      newSalesVolume = null;
      newSalesVolumeUnit = null;
    }

    // Guard against the "silent fallback" risk: a configured serving size in
    // a unit different from the stock unit can only be converted into stock
    // units if the item's physical Volume/Volume Unit are also known
    // (stockUnitsFromSalesServing requires them). Without this, an import
    // could silently treat "6 shots" as "6 bottles". Refuse to save that
    // combination up front rather than letting it reach the deduction path.
    if (newSalesVolume !== null && newSalesVolumeUnit) {
      const salesUnitNorm = newSalesVolumeUnit.trim().toLowerCase();
      const stockUnitNorm = (newUnit || '').trim().toLowerCase();
      if (salesUnitNorm !== stockUnitNorm && (newVolume === null || !newVolumeUnit)) {
        return res.json({
          ok: false,
          code: 'VALIDATION_ERROR',
          error: 'A serving size in a different unit than "Counted in" requires Volume and Volume Unit to be set first.'
        });
      }
    }

    const newServingName = resolveServingName(servingName, existing.rows[0].serving_name);

    if (!newName) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Item name cannot be empty' });

    // Duplicate name check (within same category)
    const dupCheck = await query(
      `SELECT id FROM items WHERE LOWER(name) = LOWER($1) AND category_id = $2 AND restaurant_id = $3 AND id != $4 AND is_deleted = FALSE`,
      [newName, newCategoryId, restaurantId, itemId]
    );
    if (dupCheck.rows.length > 0) {
      return res.json({ ok: false, code: 'DUPLICATE_NAME', error: 'An item with that name already exists in this category' });
    }

        // Validate unit (if provided and non-empty)
    if (newUnit && !(await isValidUnit(newUnit))) {
      return res.json({ ok: false, code: 'VALIDATION_ERROR', error: `Invalid unit: ${newUnit}` });
    }

    // Purchase cost (Recipe Cost feature): price of ONE physical stock
    // unit of this item (same unit as `unit` above). Preserved if
    // omitted (same "not sent = unchanged" pattern as containerVolume/
    // defaultQuantity, since not every caller of updateItem knows about
    // this field - e.g. the item-edit modal doesn't send it). Explicit
    // null/'' clears it back to "not configured". 0 is a valid,
    // distinct value (a free/zero-cost item) and must never be confused
    // with "not configured" (null) - so it is never defaulted to 0.
    let newPurchaseCost;
    const existingPurchaseCost = existing.rows[0].purchase_cost !== null && existing.rows[0].purchase_cost !== undefined
      ? parseFloat(existing.rows[0].purchase_cost)
      : null;
    if (purchaseCost === undefined) {
      newPurchaseCost = existingPurchaseCost;
    } else if (purchaseCost === null || purchaseCost === '') {
      newPurchaseCost = null;
    } else {
      newPurchaseCost = parseFloat(purchaseCost);
      if (isNaN(newPurchaseCost) || newPurchaseCost < 0) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Purchase cost must be a non-negative number.' });
      }
    }

    // "Sales report names" (Flatpay) - validated up front (never partially
    // saved) against this save's own new unit/volume, so Physical Volume
    // and a sized row can be set together in one Save. Saving other item
    // fields without sending salesNames (undefined) leaves the existing
    // list untouched - same "not sent = unchanged" convention as
    // containerVolume/purchaseCost above.
    let validatedSalesNames = null;
    if (salesNames !== undefined) {
      if (!Array.isArray(salesNames)) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'salesNames must be an array.' });
      }
      try {
        validatedSalesNames = await validateSalesNames(restaurantId, itemId, newUnit, newVolume, newVolumeUnit, salesNames);
      } catch (err) {
        return res.json({ ok: false, code: err.code || 'VALIDATION_ERROR', error: err.error || 'Invalid sales name.' });
      }
    }

    const audit = require('./src/audit/audit.service');
    const oldItem = existing.rows[0];
    let oldSalesNames = [];
    if (validatedSalesNames !== null) {
      oldSalesNames = await require('./src/posSalesImport/posSalesImport.repository').listSalesNamesForItem(restaurantId, itemId);
    }
    let categoryChange = [];
    if (newCategoryId !== oldItem.category_id) {
      const cn = await query(`SELECT id, name FROM categories WHERE id = ANY($1::uuid[])`, [[oldItem.category_id, newCategoryId].filter(Boolean)]);
      const nameOf = (id) => (cn.rows.find(r => r.id === id) || {}).name;
      categoryChange = [['category', nameOf(oldItem.category_id), nameOf(newCategoryId)]];
    }
    const vol = (v, u) => (v !== null && v !== undefined ? `${parseFloat(v)} ${u || ''}`.trim() : null);
    const serving = (n, v, u) => [n, v !== null && v !== undefined ? `${parseFloat(v)} ${u || ''}`.trim() : null].filter(Boolean).join(' ') || null;
    const changePairs = [
      ['name', oldItem.name, newName],
      ...categoryChange,
      ['unit', oldItem.unit, newUnit],
      ['volume', vol(oldItem.volume, oldItem.volume_unit), vol(newVolume, newVolumeUnit)],
      ['serving', serving(oldItem.serving_name, oldItem.sales_volume, oldItem.sales_volume_unit), serving(newServingName, newSalesVolume, newSalesVolumeUnit)]
    ];
    const changeText = audit.describeChanges(changePairs);

    await query(
      `UPDATE items SET name = $1, category_id = $2, unit = $3, default_quantity = $4, container_volume = $5, volume = $6, volume_unit = $7, sales_volume = $8, sales_volume_unit = $9, serving_name = $10, purchase_cost = $11
       WHERE id = $12 AND restaurant_id = $13`,
      [newName, newCategoryId, newUnit, newDefaultQty, newContainerVolume, newVolume, newVolumeUnit, newSalesVolume, newSalesVolumeUnit, newServingName, newPurchaseCost, itemId, restaurantId]
    );

    if (['auto', 'servings', 'amount'].includes(showSalesAs)) {
      await query(`UPDATE items SET show_sales_as = $1 WHERE id = $2 AND restaurant_id = $3`, [showSalesAs, itemId, restaurantId]);
    }

    if (validatedSalesNames !== null) {
      const { saveSalesNamesForItem } = require('./src/posSalesImport/posSalesImport.repository');
      await saveSalesNamesForItem(restaurantId, itemId, validatedSalesNames);
      const snChange = audit.describeSalesNameChanges(oldSalesNames, validatedSalesNames);
      if (snChange) await writeLog('SALES_NAMES_CHANGED', `Item "${newName}": ${snChange}`, restaurantId, userId, { entity: 'item', entityId: itemId, itemName: newName, changes: audit.salesNameChangesOf(oldSalesNames, validatedSalesNames) });
    }

    await writeLog('UPDATE_ITEM', `Item "${newName}" updated${changeText ? ': ' + changeText : ''}`, restaurantId, userId, { entity: 'item', entityId: itemId, itemName: newName, changes: audit.changesOf(changePairs) });
    res.json({ ok: true, item: { id: itemId, name: newName, unit: newUnit, defaultQuantity: newDefaultQty, categoryId: newCategoryId, containerVolume: newContainerVolume, volume: newVolume, volumeUnit: newVolumeUnit, salesVolume: newSalesVolume, salesVolumeUnit: newSalesVolumeUnit, servingName: newServingName, purchaseCost: newPurchaseCost, salesNames: validatedSalesNames !== null ? validatedSalesNames : undefined } });
  } catch (err) {
    console.error('updateItem error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// deleteItem – permanent deletion
// -------------------------------------------------------------------
// -------------------------------------------------------------------
// deleteItemTx - the actual dependency-check + cleanup + delete logic,
// factored out to take `tx` as a parameter (same pattern already used by
// posSalesImport.repository.js:applyImport) so it can be exercised with
// a mock transaction in tests, without a live database connection.
// -------------------------------------------------------------------
async function deleteItemTx(tx, itemId, restaurantId) {
  const prepCheck = await tx(`SELECT prep_recipe_id FROM items WHERE id = $1 AND restaurant_id = $2`, [itemId, restaurantId]);
  if (prepCheck.rows[0] && prepCheck.rows[0].prep_recipe_id) {
    throw { code: 'PREP_ITEM', error: 'This item is made in-house. Delete the prep in Recipes instead.' };
  }
  // Check if item is referenced in any recipe; if so, block deletion.
  const refCheck = await tx(
    `SELECT id FROM recipe_ingredients WHERE inventory_item_id = $1 LIMIT 1`,
    [itemId]
  );
  if (refCheck.rows.length > 0) {
    throw { code: 'ITEM_IN_USE', error: 'Item is used in one or more recipes. Remove it from recipes first.' };
  }

  // Check every other table with a foreign key on items.id for
  // historical/operational records that must never be silently lost.
  // A single round trip - this is a rare, interactive action, not a
  // hot path, so clarity matters more than shaving a query here.
  // NOTE: inventory_adjustments is only the batch/header row (id,
  // restaurant_id, user_id, created_at) - it has no item_id column.
  // The actual per-item foreign key lives on inventory_adjustment_items.
  const depCheck = await tx(
    `SELECT
       EXISTS(SELECT 1 FROM sales_import_items WHERE item_id = $1) AS has_sales_import_items,
       EXISTS(SELECT 1 FROM sales_import_effects WHERE item_id = $1) AS has_sales_import_effects,
       EXISTS(SELECT 1 FROM stock_intake_items WHERE item_id = $1) AS has_stock_intake,
       EXISTS(SELECT 1 FROM inventory_adjustment_items WHERE item_id = $1) AS has_adjustment_items,
       EXISTS(SELECT 1 FROM pending_allocation_details WHERE inventory_item_id = $1) AS has_pending_allocations,
       EXISTS(SELECT 1 FROM allocation_logs WHERE old_inventory_item_id = $1 OR new_inventory_item_id = $1) AS has_allocation_logs,
       EXISTS(SELECT 1 FROM product_barcodes WHERE inventory_item_id = $1) AS has_barcodes`,
    [itemId]
  );

  const dep = depCheck.rows[0];
  const reasons = [];
  if (dep.has_sales_import_items || dep.has_sales_import_effects) reasons.push('historical sales records');
  if (dep.has_stock_intake) reasons.push('historical stock intake (purchase) records');
  if (dep.has_adjustment_items) reasons.push('historical inventory adjustment records');
  if (dep.has_pending_allocations || dep.has_allocation_logs) reasons.push('pending or resolved stock allocation records');
  if (dep.has_barcodes) reasons.push('a saved barcode association');

  if (reasons.length > 0) {
    throw {
      code: 'ITEM_IN_USE',
      error: `This item cannot be deleted because it is already used in existing records (${reasons.join(', ')}). Remove those references first, or stop using this item going forward instead of deleting it.`
    };
  }

  // Current-state stock, not historical: a stocks row simply records
  // "how much is on hand right now". A positive quantity means real
  // inventory would be silently discarded, so that still blocks
  // deletion - but a zero quantity is nothing but bookkeeping and is
  // safe to clear as part of removing the item (Case D).
  const stockRes = await tx(
    `SELECT COALESCE(SUM(quantity), 0) AS total_quantity FROM stocks WHERE item_id = $1 AND restaurant_id = $2`,
    [itemId, restaurantId]
  );
  const totalQuantity = parseFloat(stockRes.rows[0].total_quantity) || 0;

  if (totalQuantity > 0) {
    throw {
      code: 'ITEM_HAS_STOCK',
      error: `This item still has ${totalQuantity} in stock and cannot be deleted while stock remains. Reduce the stock to zero first, or keep the item instead of deleting it.`
    };
  }

  // A saved Sales product mapping is a routing pointer ("this POS
  // product name resolves to this item"), not a record of anything
  // that happened - safe to clean up as part of deleting its target,
  // unlike the historical tables checked above. Removed in the same
  // transaction as the item delete, so a failure below rolls it back
  // too - no partially-cleaned state.
  await tx(`DELETE FROM sales_product_mappings WHERE item_id = $1`, [itemId]);

  // The stocks row(s) are confirmed zero-quantity at this point (also
  // covered by ON DELETE CASCADE, kept explicit for clarity).
  await tx(`DELETE FROM stocks WHERE item_id = $1 AND restaurant_id = $2`, [itemId, restaurantId]);
  // Delete the item.
  await tx(`DELETE FROM items WHERE id = $1 AND restaurant_id = $2`, [itemId, restaurantId]);
}

// -------------------------------------------------------------------
// mapDeleteError - turns a caught error from deleteItemTx into the
// { status, code, error } response shape. Factored out so the mapping
// itself (including the raw-PostgreSQL-error fallback) can be tested
// directly with plain error objects, no HTTP or DB involved.
// -------------------------------------------------------------------
function mapDeleteError(err) {
  // An error this module threw itself always carries both a semantic
  // `.code` (e.g. 'ITEM_IN_USE') and a real `.error` message - safe to
  // forward as-is, with a normal 200-with-ok:false response (it's an
  // expected, handled outcome, not a server fault).
  if (err.code && err.error) {
    return { status: 200, code: err.code, error: err.error };
  }

  // A raw PostgreSQL error has a `.code` that is a SQLSTATE (e.g.
  // '23503' for a foreign-key violation) and its message is on
  // `.message`, not `.error` - never read `.error` off one of these,
  // it doesn't exist there. 23503 specifically means some dependency
  // this function's checks didn't anticipate still exists - handle it
  // the same way as a known dependency instead of leaking a SQLSTATE.
  if (err.code === '23503') {
    return {
      status: 200,
      code: 'ITEM_IN_USE',
      error: 'This item cannot be deleted because it is already used in existing records. Remove those references first, or stop using this item going forward instead of deleting it.'
    };
  }

  // Genuinely unexpected error - a real HTTP 500, but still with a
  // usable message in the body (the frontend now reads it - see
  // frontend/js/api.js) instead of only a bare status code.
  return { status: 500, code: 'SERVER_ERROR', error: err.message || 'Failed to delete item.' };
}

async function deleteItem(req, res) {
  const { restaurantId, userId } = req.auth;
  const { itemId } = req.body;
  if (!itemId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing itemId' });

  try {
    const item = await query(
      `SELECT id, name FROM items WHERE id = $1 AND restaurant_id = $2`,
      [itemId, restaurantId]
    );
    if (item.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Item not found' });

    await transaction(tx => deleteItemTx(tx, itemId, restaurantId));

    await writeLog('DELETE_ITEM', `Item "${item.rows[0].name}" permanently deleted`, restaurantId, userId);
    res.json({ ok: true });
  } catch (err) {
    console.error('deleteItem error:', err);
    const mapped = mapDeleteError(err);
    res.status(mapped.status).json({ ok: false, code: mapped.code, error: mapped.error });
  }
}
// -------------------------------------------------------------------
// restoreItem – not supported (permanent delete), stub for compatibility
// -------------------------------------------------------------------
async function restoreItem(req, res) {
  return res.json({ ok: false, code: 'NOT_FOUND', error: 'Restore not available; items are permanently deleted.' });
}

// -------------------------------------------------------------------
// addCategory
// -------------------------------------------------------------------
// Validates that a tax rate id belongs to this restaurant and returns its
// row (or null for an empty/absent id). Returns `undefined` on failure
// after already sending the error response, so callers should check for
// that and return immediately.
async function resolveTaxRateForCategory(restaurantId, taxRateId, res) {
  if (taxRateId === undefined || taxRateId === null || taxRateId === '') return null;
  const rateRes = await query(
    `SELECT id, name, percent FROM tax_rates WHERE id = $1 AND restaurant_id = $2`,
    [taxRateId, restaurantId]
  );
  if (rateRes.rows.length === 0) {
    res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Tax rate not found.' });
    return undefined;
  }
  return rateRes.rows[0];
}

async function addCategory(req, res) {
  const { restaurantId, userId } = req.auth;
  const { name, taxRateId } = req.body;
  if (!name || !String(name).trim()) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Category name is required' });
  }
  const trimmedName = String(name).trim();

  try {
    const taxRate = await resolveTaxRateForCategory(restaurantId, taxRateId, res);
    if (taxRate === undefined) return;

    // Duplicate check
    const dup = await query(
      `SELECT id FROM categories WHERE LOWER(name) = LOWER($1) AND restaurant_id = $2 AND is_deleted = FALSE`,
      [trimmedName, restaurantId]
    );
    if (dup.rows.length > 0) {
      return res.json({ ok: false, code: 'DUPLICATE_CATEGORY', error: 'A category with this name already exists' });
    }

    // Compute next sort order
    const maxOrder = await query(
      `SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM categories WHERE restaurant_id = $1 AND is_deleted = FALSE`,
      [restaurantId]
    );
    const sortOrder = parseInt(maxOrder.rows[0].max_order) + 1;

    const categoryId = uuidv4();
    await query(
      `INSERT INTO categories (id, name, restaurant_id, sort_order, is_deleted, created_at, tax_rate_id)
       VALUES ($1, $2, $3, $4, FALSE, NOW(), $5)`,
      [categoryId, trimmedName, restaurantId, sortOrder, taxRate ? taxRate.id : null]
    );

    await writeLog('ADD_CATEGORY', `Category "${trimmedName}" added${taxRate ? ` (tax rate ${taxRate.name} ${parseFloat(taxRate.percent)}%)` : ''}`, restaurantId, userId);
    res.json({
      ok: true,
      category: {
        id: categoryId, name: trimmedName, restaurantId, sortOrder, isDeleted: false,
        taxRateId: taxRate ? taxRate.id : null,
        taxRateName: taxRate ? taxRate.name : null,
        taxRatePercent: taxRate ? parseFloat(taxRate.percent) : null
      }
    });
  } catch (err) {
    console.error('addCategory error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// updateCategory
// -------------------------------------------------------------------
async function updateCategory(req, res) {
  const { restaurantId, userId } = req.auth;
  const { categoryId, name, sortOrder, taxRateId } = req.body;
  if (!categoryId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing categoryId' });

  try {
    const existing = await query(
      `SELECT * FROM categories WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`,
      [categoryId, restaurantId]
    );
    if (existing.rows.length === 0) {
      return res.json({ ok: false, code: 'NOT_FOUND', error: 'Category not found' });
    }

    // Same null->"null" guard as updateItem's resolveServingName.
    const newName = name !== undefined ? String(name || '').trim() : existing.rows[0].name;
    const newSortOrder = sortOrder !== undefined ? parseInt(sortOrder, 10) : existing.rows[0].sort_order;

    if (!newName) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Category name cannot be empty' });

    // taxRateId omitted -> leave unchanged; null/'' -> explicitly clear;
    // otherwise -> set (validated below).
    let newTaxRateId = existing.rows[0].tax_rate_id;
    let taxRate = null;
    if (taxRateId !== undefined) {
      taxRate = await resolveTaxRateForCategory(restaurantId, taxRateId, res);
      if (taxRate === undefined) return;
      newTaxRateId = taxRate ? taxRate.id : null;
    } else if (newTaxRateId) {
      const rateRes = await query(`SELECT id, name, percent FROM tax_rates WHERE id = $1`, [newTaxRateId]);
      taxRate = rateRes.rows[0] || null;
    }

    // Duplicate name check (exclude self)
    const dup = await query(
      `SELECT id FROM categories WHERE LOWER(name) = LOWER($1) AND restaurant_id = $2 AND id != $3 AND is_deleted = FALSE`,
      [newName, restaurantId, categoryId]
    );
    if (dup.rows.length > 0) {
      return res.json({ ok: false, code: 'DUPLICATE_CATEGORY', error: 'A category with this name already exists' });
    }

    await query(
      `UPDATE categories SET name = $1, sort_order = $2, tax_rate_id = $3 WHERE id = $4 AND restaurant_id = $5`,
      [newName, newSortOrder, newTaxRateId, categoryId, restaurantId]
    );

    const oldTax = existing.rows[0].tax_rate_id
      ? (await query(`SELECT name, percent FROM tax_rates WHERE id = $1`, [existing.rows[0].tax_rate_id])).rows[0]
      : null;
    const taxLabel = (r) => (r ? `${r.name} ${parseFloat(r.percent)}%` : null);
    const catPairs = [
      ['name', existing.rows[0].name, newName],
      ['tax rate', taxLabel(oldTax), taxLabel(taxRate)]
    ];
    const catChanges = require('./src/audit/audit.service').describeChanges(catPairs);
    await writeLog('UPDATE_CATEGORY', `Category "${newName}" updated${catChanges ? ': ' + catChanges : ''}`, restaurantId, userId, { entity: 'category', entityId: categoryId, changes: require('./src/audit/audit.service').changesOf(catPairs) });
    res.json({
      ok: true,
      category: {
        id: categoryId, name: newName, restaurantId, sortOrder: newSortOrder, isDeleted: false,
        taxRateId: newTaxRateId || null,
        taxRateName: taxRate ? taxRate.name : null,
        taxRatePercent: taxRate ? parseFloat(taxRate.percent) : null
      }
    });
  } catch (err) {
    console.error('updateCategory error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// deleteCategory – permanent deletion (must be empty)
// -------------------------------------------------------------------
async function deleteCategory(req, res) {
  const { restaurantId, userId } = req.auth;
  const { categoryId } = req.body;
  if (!categoryId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing categoryId' });

  try {
    const existing = await query(
      `SELECT * FROM categories WHERE id = $1 AND restaurant_id = $2`,
      [categoryId, restaurantId]
    );
    if (existing.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Category not found' });

    // Same rule as the category card count: only live (not deleted/archived) items block deletion.
    const items = await query(
      `SELECT id FROM items WHERE category_id = $1 AND restaurant_id = $2 AND is_deleted = FALSE LIMIT 1`,
      [categoryId, restaurantId]
    );
    if (items.rows.length > 0) {
      return res.json({ ok: false, code: 'CATEGORY_NOT_EMPTY', error: 'Category still contains items. Delete or move them first.' });
    }
    // Archived items keep their history (movements, sales, logs); they are only detached from the category.
    await query(`UPDATE items SET category_id = NULL WHERE category_id = $1 AND restaurant_id = $2 AND is_deleted = TRUE`, [categoryId, restaurantId]);

    await query(`DELETE FROM categories WHERE id = $1 AND restaurant_id = $2`, [categoryId, restaurantId]);

    await writeLog('DELETE_CATEGORY', `Category "${existing.rows[0].name}" permanently deleted`, restaurantId, userId);
    res.json({ ok: true });
  } catch (err) {
    console.error('deleteCategory error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// restoreCategory – stub (permanent deletion)
// -------------------------------------------------------------------
async function restoreCategory(req, res) {
  return res.json({ ok: false, code: 'NOT_FOUND', error: 'Restore not available; categories are permanently deleted.' });
}

module.exports = {
  loadStock,
  saveStock,
  addCustomItem,
  updateItem,
  deleteItem,
  restoreItem,
  addCategory,
  updateCategory,
  deleteCategory,
  restoreCategory,
  writeLog,
  // Exported for testing without a live DB - see backend/test/deleteItemSafety.test.js
  deleteItemTx,
  mapDeleteError,
  // Exported for testing - see backend/test/servingNameNullBug.test.js
  resolveServingName
};