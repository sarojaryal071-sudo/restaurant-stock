const { query } = require('./database');
const { amountToMl } = require('./recipes');

// -------------------------------------------------------------------
// computeIngredientCost
// -------------------------------------------------------------------
// Pure function: cost of a single recipe ingredient line, given the
// recipe amount/unit and the linked item's costing/volume info.
//
// item is either null (no linked inventory item / custom ingredient) or
// { unit, volume, volumeUnit, purchaseCost }, where purchaseCost is the
// price of ONE physical stock unit of `item.unit` (e.g. one bottle).
//
// manualCost applies only when item is null: a custom/unlinked
// ingredient has no items row, so there is nothing to derive a per-unit
// cost from and nothing to "reuse across recipes" (it's specific to this
// one recipe line already) - a directly entered line cost is the only
// option, stored on recipe_ingredients.manual_cost. It is ignored
// whenever item is present (an inventory-linked ingredient always costs
// from the linked item, never a manual override).
//
// Reuses amountToMl (backend/recipes.js) for the same-unit-else-volume
// conversion shape already established by stockUnitsFromServing /
// stockUnitsFromSalesServing - no second conversion system.
//
// Returns { cost, status }:
//   status 'ok'              -> cost is a number (from the item, or from
//                                manualCost when there is no item)
//   status 'not_linked'      -> custom/unlinked ingredient with no
//                                manualCost entered yet
//   status 'missing_cost'    -> item exists but purchaseCost is NULL
//                                (distinct from a legitimate 0)
//   status 'not_convertible' -> units are incompatible / item has no
//                                usable volume info
//   status 'invalid_amount'  -> the recipe amount itself is not a valid
//                                non-negative number
// cost is null whenever status !== 'ok'. Never silently returns a wrong
// number.
// -------------------------------------------------------------------
function computeIngredientCost(amount, unit, item, manualCost) {
  const amt = parseFloat(amount);
  if (isNaN(amt) || amt < 0) {
    return { cost: null, status: 'invalid_amount' };
  }

  if (!item) {
    if (manualCost === null || manualCost === undefined) {
      return { cost: null, status: 'not_linked' };
    }
    return { cost: manualCost, status: 'ok' };
  }

  // Distinguish "not configured" (null/undefined) from a legitimate 0.
  const purchaseCost = item.purchaseCost;
  if (purchaseCost === null || purchaseCost === undefined) {
    return { cost: null, status: 'missing_cost' };
  }

  const normRecipeUnit = String(unit || '').trim().toLowerCase();
  const normItemUnit = String(item.unit || '').trim().toLowerCase();

  // Same-unit direct costing: the recipe uses whole stock units of this
  // item (e.g. "1 bottle"), so the purchase cost applies directly - no
  // volume conversion needed or possible (a bottle isn't a ml amount).
  if (normRecipeUnit && normItemUnit && normRecipeUnit === normItemUnit) {
    return { cost: purchaseCost * amt, status: 'ok' };
  }

  // Otherwise, cost via the item's physical volume, mirroring
  // stockUnitsFromServing's same shape: amountToMl the recipe usage and
  // the item's container volume, take cost-per-ml, multiply.
  const recipeMl = amountToMl(amt, unit);
  const itemVolumeMl = amountToMl(item.volume, item.volumeUnit);
  if (recipeMl === null || itemVolumeMl === null || itemVolumeMl <= 0) {
    return { cost: null, status: 'not_convertible' };
  }

  const costPerMl = purchaseCost / itemVolumeMl;
  return { cost: costPerMl * recipeMl, status: 'ok' };
}

// -------------------------------------------------------------------
// computePricing
// -------------------------------------------------------------------
// Pure function. Derives every non-persisted value from the persisted
// raw inputs. Never derives sellingPrice from targetMargin here - that
// conversion only happens as the direct, explicit effect of a user
// editing Target Margin (handled by the frontend / by the caller of
// saveRecipeCosting, never silently on read).
//
// vatPercent is the actual percentage number (14 means 14%), not a
// fraction - Customer Price = sellingPrice * (1 + vatPercent / 100).
// targetMargin remains a fraction (0.70 = 70%) - it is only used here
// for validation context, not to compute sellingPrice.
// -------------------------------------------------------------------
function computePricing({ ingredientCost, wastageCost, garnishCost, otherCost, sellingPrice, vatPercent }) {
  const otherCostsTotal = (wastageCost || 0) + (garnishCost || 0) + (otherCost || 0);
  const totalCost = (ingredientCost || 0) + otherCostsTotal;

  const hasSellingPrice = sellingPrice !== null && sellingPrice !== undefined;
  const grossProfit = hasSellingPrice ? sellingPrice - totalCost : null;
  const grossMargin = (hasSellingPrice && sellingPrice > 0) ? grossProfit / sellingPrice : null;
  const customerPrice = hasSellingPrice ? sellingPrice * (1 + ((vatPercent || 0) / 100)) : null;

  return { otherCostsTotal, totalCost, grossProfit, grossMargin, customerPrice };
}

// -------------------------------------------------------------------
// sellingPriceFromTargetMargin
// -------------------------------------------------------------------
// Selling Price = Total Cost / (1 - Target Margin). Only ever invoked as
// the direct result of an explicit Target Margin save - never on plain
// read. Returns null if the margin is out of the valid [0, 1) range
// (division would be undefined or negative at/above 100%).
// -------------------------------------------------------------------
function sellingPriceFromTargetMargin(totalCost, targetMargin) {
  if (targetMargin === null || targetMargin === undefined) return null;
  if (isNaN(targetMargin) || targetMargin < 0 || targetMargin >= 1) return null;
  return totalCost / (1 - targetMargin);
}

// -------------------------------------------------------------------
// computeEffectiveVat
// -------------------------------------------------------------------
// Pure function. A recipe's VAT is no longer typed by hand - it is
// derived from the tax rates on the categories of its inventory-item
// ingredients, highest wins. ingredientRows is one entry per recipe
// ingredient: { inventoryItemId, categoryName, taxRatePercent,
// taxRateName }. An ingredient with no inventory item is ignored
// entirely (never contributes a rate, never counts as "missing" one).
// An ingredient whose category has no rate is also ignored for the
// winning rate, but its category name is collected so the UI can tell
// the user which category still needs one.
//
// If no ingredient category has a rate, falls back to storedVatPercent
// (recipe_costs.vat_percent as last persisted) with vatSource:'stored'.
// Otherwise vatSource:'category' and the missing-categories list is
// empty, since a rate was found and nothing is blocking pricing.
// -------------------------------------------------------------------
function computeEffectiveVat(ingredientRows, storedVatPercent) {
  let best = null;
  const missingCategories = new Set();

  for (const row of ingredientRows || []) {
    if (!row.inventoryItemId) continue;
    if (row.taxRatePercent === null || row.taxRatePercent === undefined) {
      if (row.categoryName) missingCategories.add(row.categoryName);
      continue;
    }
    const percent = parseFloat(row.taxRatePercent);
    if (best === null || percent > best.percent) {
      best = { percent, name: row.taxRateName };
    }
  }

  if (best) {
    return { vatPercent: best.percent, vatSource: 'category', vatRateName: best.name, vatMissingCategories: [] };
  }
  return {
    vatPercent: storedVatPercent || 0,
    vatSource: 'stored',
    vatRateName: null,
    vatMissingCategories: Array.from(missingCategories)
  };
}

// -------------------------------------------------------------------
// getRecipeCost
// -------------------------------------------------------------------
async function getRecipeCost(req, res) {
  const { restaurantId } = req.auth;
  const recipeId = req.body.recipeId || req.query.recipeId;

  if (!recipeId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing recipeId' });

  try {
    const recipe = await query(`SELECT id FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
    if (recipe.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Recipe not found' });

    const ingRows = await query(
      `SELECT ri.id, ri.inventory_item_id, ri.ingredient_name, ri.amount, ri.unit, ri.manual_cost,
              i.name AS item_name, i.unit AS item_unit, i.volume, i.volume_unit, i.purchase_cost,
              i.prep_recipe_id, c.name AS category_name, tr.percent AS tax_rate_percent, tr.name AS tax_rate_name
       FROM recipe_ingredients ri
       LEFT JOIN items i ON i.id = ri.inventory_item_id
       LEFT JOIN categories c ON c.id = i.category_id
       LEFT JOIN tax_rates tr ON tr.id = c.tax_rate_id
       WHERE ri.recipe_id = $1`,
      [recipeId]
    );

    // A house-made prep costs through its own ingredients; its tax comes from them too (transitive).
    const prepTaxRows = [];
    for (const row of ingRows.rows) {
      if (!row.prep_recipe_id) continue;
      const info = await require('./src/preps/preps.service').prepCostInfo(restaurantId, row.prep_recipe_id);
      row.purchase_cost = info.unitCost;
      row._isPrep = true;
      prepTaxRows.push(...info.taxRows);
    }

    let ingredientCost = 0;
    const ingredients = ingRows.rows.map(row => {
      const amount = parseFloat(row.amount);
      const item = row.inventory_item_id ? {
        unit: row.item_unit,
        volume: row.volume !== null ? parseFloat(row.volume) : null,
        volumeUnit: row.volume_unit,
        purchaseCost: row.purchase_cost !== null && row.purchase_cost !== undefined ? parseFloat(row.purchase_cost) : null
      } : null;
      const manualCost = (!row.inventory_item_id && row.manual_cost !== null && row.manual_cost !== undefined)
        ? parseFloat(row.manual_cost)
        : null;

      const { cost, status } = computeIngredientCost(amount, row.unit, item, manualCost);
      if (status === 'ok') ingredientCost += cost;

      return {
        id: row.id,
        inventoryItemId: row.inventory_item_id || null,
        name: row.inventory_item_id ? row.item_name : row.ingredient_name,
        amount,
        unit: row.unit,
        cost,
        status,
        manualCost,
        // Already-fetched cost-basis fields (no new query, no new
        // calculation) - purely so the UI can display "€25.00 / 70 cl"
        // style basis text without recomputing it client-side.
        itemUnit: item ? item.unit : null,
        itemVolume: item ? item.volume : null,
        itemVolumeUnit: item ? item.volumeUnit : null,
        purchaseCost: item ? item.purchaseCost : null,
        isPrep: !!row._isPrep    // house-made prep: costed from its own ingredients, never edited here
      };
    });

    const costRow = await query(`SELECT * FROM recipe_costs WHERE recipe_id = $1`, [recipeId]);
    const cfg = costRow.rows.length > 0 ? costRow.rows[0] : null;

    const wastageCost = cfg ? parseFloat(cfg.wastage_cost) : 0;
    const garnishCost = cfg ? parseFloat(cfg.garnish_cost) : 0;
    const otherCost = cfg ? parseFloat(cfg.other_cost) : 0;
    const targetMargin = cfg && cfg.target_margin !== null ? parseFloat(cfg.target_margin) : null;
    const sellingPrice = cfg && cfg.selling_price !== null ? parseFloat(cfg.selling_price) : null;
    const storedVatPercent = cfg ? parseFloat(cfg.vat_percent) : 0;

    const vatRows = ingRows.rows.filter(row => !row._isPrep).map(row => ({
      inventoryItemId: row.inventory_item_id,
      categoryName: row.category_name,
      taxRatePercent: row.tax_rate_percent !== null && row.tax_rate_percent !== undefined ? parseFloat(row.tax_rate_percent) : null,
      taxRateName: row.tax_rate_name
    }));
    vatRows.push(...prepTaxRows);
    const vatResult = computeEffectiveVat(vatRows, storedVatPercent);
    const vatPercent = vatResult.vatPercent;

    const derived = computePricing({ ingredientCost, wastageCost, garnishCost, otherCost, sellingPrice, vatPercent });

    res.json({
      ok: true,
      recipeId,
      ingredients,
      ingredientCost,
      wastageCost,
      garnishCost,
      otherCost,
      otherCostsTotal: derived.otherCostsTotal,
      totalCost: derived.totalCost,
      targetMargin,
      sellingPrice,
      vatPercent,
      vatSource: vatResult.vatSource,
      vatRateName: vatResult.vatRateName,
      vatMissingCategories: vatResult.vatMissingCategories,
      grossProfit: derived.grossProfit,
      grossMargin: derived.grossMargin,
      customerPrice: derived.customerPrice
    });
  } catch (err) {
    console.error('getRecipeCost error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// saveRecipeCosting
// -------------------------------------------------------------------
// Persists only raw inputs. If targetMargin is provided, sellingPrice is
// expected to be supplied alongside it by the caller (the frontend
// computes Selling Price = Total Cost / (1 - Target Margin) at the
// moment the user edits Target Margin, and saves both together) - this
// handler does not itself recompute sellingPrice from targetMargin, so
// a cost change on a later save never silently moves a previously
// saved sellingPrice.
// -------------------------------------------------------------------
async function saveRecipeCosting(req, res) {
  const { restaurantId } = req.auth;
  // vatPercent is intentionally not read from req.body: VAT is derived
  // server-side from the ingredients' category tax rates (see
  // computeEffectiveVat below), never accepted from the client.
  const {
    recipeId,
    wastageCost,
    garnishCost,
    otherCost,
    targetMargin,
    sellingPrice
  } = req.body;

  if (!recipeId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing recipeId' });

  try {
    const recipe = await query(`SELECT id FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
    if (recipe.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Recipe not found' });

    function toNonNegative(value, fieldLabel) {
      if (value === undefined || value === null || value === '') return 0;
      const n = parseFloat(value);
      if (isNaN(n) || n < 0) throw { code: 'VALIDATION_ERROR', error: `${fieldLabel} must be a non-negative number.` };
      return n;
    }

    const newWastageCost = toNonNegative(wastageCost, 'Wastage');
    const newGarnishCost = toNonNegative(garnishCost, 'Garnish');
    const newOtherCost = toNonNegative(otherCost, 'Other cost');

    let newTargetMargin = null;
    if (targetMargin !== undefined && targetMargin !== null && targetMargin !== '') {
      newTargetMargin = parseFloat(targetMargin);
      if (isNaN(newTargetMargin) || newTargetMargin < 0 || newTargetMargin >= 1) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Target Margin must be between 0% and 100% (exclusive).' });
      }
    }

    let newSellingPrice = null;
    if (sellingPrice !== undefined && sellingPrice !== null && sellingPrice !== '') {
      newSellingPrice = parseFloat(sellingPrice);
      if (isNaN(newSellingPrice) || newSellingPrice <= 0) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Selling Price must be greater than 0.' });
      }
    }

    // Effective VAT: same derivation as getRecipeCost, computed fresh
    // here rather than trusting any value the client sent. The
    // previously-stored vat_percent (0 if this recipe has never been
    // saved before) is the fallback for the "no ingredient category has
    // a rate" case, matching getRecipeCost's "stored" semantics.
    const existingCostRow = await query(`SELECT vat_percent FROM recipe_costs WHERE recipe_id = $1`, [recipeId]);
    const storedVatPercent = existingCostRow.rows.length > 0 ? parseFloat(existingCostRow.rows[0].vat_percent) : 0;

    const vatIngRows = await query(
      `SELECT ri.inventory_item_id, c.name AS category_name, tr.percent AS tax_rate_percent, tr.name AS tax_rate_name
       FROM recipe_ingredients ri
       LEFT JOIN items i ON i.id = ri.inventory_item_id
       LEFT JOIN categories c ON c.id = i.category_id
       LEFT JOIN tax_rates tr ON tr.id = c.tax_rate_id
       WHERE ri.recipe_id = $1`,
      [recipeId]
    );
    const vatRows = vatIngRows.rows.map(row => ({
      inventoryItemId: row.inventory_item_id,
      categoryName: row.category_name,
      taxRatePercent: row.tax_rate_percent !== null && row.tax_rate_percent !== undefined ? parseFloat(row.tax_rate_percent) : null,
      taxRateName: row.tax_rate_name
    }));
    const newVatPercent = computeEffectiveVat(vatRows, storedVatPercent).vatPercent;

    await query(
      `INSERT INTO recipe_costs (recipe_id, wastage_cost, garnish_cost, other_cost, target_margin, selling_price, vat_percent, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (recipe_id) DO UPDATE SET
         wastage_cost = EXCLUDED.wastage_cost,
         garnish_cost = EXCLUDED.garnish_cost,
         other_cost = EXCLUDED.other_cost,
         target_margin = EXCLUDED.target_margin,
         selling_price = EXCLUDED.selling_price,
         vat_percent = EXCLUDED.vat_percent,
         updated_at = NOW()`,
      [recipeId, newWastageCost, newGarnishCost, newOtherCost, newTargetMargin, newSellingPrice, newVatPercent]
    );

    // Re-derive and return the full costing view, same shape as getRecipeCost,
    // so the frontend can re-render from this single response.
    req.body.recipeId = recipeId;
    return getRecipeCost(req, res);
  } catch (err) {
    if (err && err.code === 'VALIDATION_ERROR') {
      return res.json({ ok: false, code: err.code, error: err.error });
    }
    console.error('saveRecipeCosting error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// setIngredientCost
// -------------------------------------------------------------------
// Sets the manual cost override for one custom/unlinked recipe
// ingredient line (recipe_ingredients.manual_cost). Only valid for
// ingredients with no inventory_item_id - an inventory-linked
// ingredient's cost always comes from the linked item's purchase_cost,
// never a manual override, so this rejects that case rather than
// silently creating a second, conflicting cost source for it.
// -------------------------------------------------------------------
async function setIngredientCost(req, res) {
  const { restaurantId } = req.auth;
  const { recipeId, ingredientId, manualCost } = req.body;

  if (!recipeId || !ingredientId) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing recipeId or ingredientId' });
  }

  try {
    const recipe = await query(`SELECT id FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
    if (recipe.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Recipe not found' });

    const ing = await query(
      `SELECT id, inventory_item_id FROM recipe_ingredients WHERE id = $1 AND recipe_id = $2`,
      [ingredientId, recipeId]
    );
    if (ing.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Ingredient not found' });
    if (ing.rows[0].inventory_item_id) {
      return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'This ingredient is linked to an inventory item; set its cost from Inventory instead.' });
    }

    let newManualCost = null;
    if (manualCost !== undefined && manualCost !== null && manualCost !== '') {
      newManualCost = parseFloat(manualCost);
      if (isNaN(newManualCost) || newManualCost < 0) {
        return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Cost must be a non-negative number.' });
      }
    }

    await query(`UPDATE recipe_ingredients SET manual_cost = $1 WHERE id = $2`, [newManualCost, ingredientId]);

    // Re-derive and return the full costing view, same shape as
    // getRecipeCost, so the frontend can re-render from this response.
    req.body.recipeId = recipeId;
    return getRecipeCost(req, res);
  } catch (err) {
    console.error('setIngredientCost error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = {
  computeIngredientCost,
  computePricing,
  sellingPriceFromTargetMargin,
  computeEffectiveVat,
  getRecipeCost,
  saveRecipeCosting,
  setIngredientCost
};
