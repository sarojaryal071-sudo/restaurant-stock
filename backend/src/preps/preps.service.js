const { v4: uuidv4 } = require('uuid');
const { transaction, query } = require('../../database');

// House-made preps: a prep is a recipe (kind = 'prep') that owns exactly one
// stock item (items.prep_recipe_id). The item is counted in litres (1 unit =
// 1 L, volume 1 L), so the existing sale conversion (cl/ml -> stock units)
// deducts it with no special case. A cocktail ingredient pointing at that
// item is an ordinary inventory-item ingredient.

function fail(code, error) { throw { code, error }; }
const round2 = (n) => Math.round(n * 100) / 100;
const recipes = () => require('../../recipes');

function yieldInUnits(recipe) {
  const ml = recipes().amountToMl(recipe.yield_amount, recipe.yield_unit);
  return ml === null ? null : ml / 1000;
}

async function negativeAllowed(tx, restaurantId) {
  const res = await tx(`SELECT value FROM restaurant_settings WHERE restaurant_id = $1 AND key = 'inventoryBehaviour'`, [restaurantId]);
  if (!res.rows.length) return false;
  let v = res.rows[0].value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return false; } }
  return !!(v && v.negativeStockAllowed);
}

// The prep's category: where earlier preps already live (users may rename or
// move it), else a find-or-create "House preps" category.
async function prepCategoryId(tx, restaurantId) {
  const existing = await tx(
    `SELECT i.category_id FROM items i JOIN categories c ON c.id = i.category_id
     WHERE i.restaurant_id = $1 AND i.prep_recipe_id IS NOT NULL AND i.is_deleted = FALSE AND c.is_deleted = FALSE
     ORDER BY i.created_at DESC LIMIT 1`, [restaurantId]);
  if (existing.rows.length) return existing.rows[0].category_id;
  const byName = await tx(
    `SELECT id FROM categories WHERE restaurant_id = $1 AND is_deleted = FALSE AND lower(name) = 'house preps' LIMIT 1`, [restaurantId]);
  if (byName.rows.length) return byName.rows[0].id;
  const id = uuidv4();
  const so = await tx(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM categories WHERE restaurant_id = $1`, [restaurantId]);
  await tx(`INSERT INTO categories (id, name, restaurant_id, sort_order, is_deleted, created_at) VALUES ($1, 'House preps', $2, $3, FALSE, NOW())`,
    [id, restaurantId, so.rows[0].n]);
  return id;
}

async function ensurePrepItem(tx, restaurantId, recipeId, name) {
  const ex = await tx(`SELECT id FROM items WHERE prep_recipe_id = $1`, [recipeId]);
  if (ex.rows.length) {
    await tx(`UPDATE items SET name = $1, is_deleted = FALSE WHERE id = $2`, [name, ex.rows[0].id]);
    return ex.rows[0].id;
  }
  const catId = await prepCategoryId(tx, restaurantId);
  const dup = await tx(`SELECT 1 FROM items WHERE restaurant_id = $1 AND category_id = $2 AND is_deleted = FALSE AND lower(name) = lower($3)`, [restaurantId, catId, name]);
  if (dup.rows.length) fail('DUPLICATE', `An item named "${name}" already exists in the preps category.`);
  const itemId = uuidv4();
  await tx(
    `INSERT INTO items (id, name, category_id, unit, default_quantity, restaurant_id, is_default, is_deleted, container_volume, volume, volume_unit, prep_recipe_id, created_at)
     VALUES ($1, $2, $3, 'L', 0, $4, FALSE, FALSE, 1000, 1, 'L', $5, NOW())`,
    [itemId, name, catId, restaurantId, recipeId]);
  await tx(`INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at) VALUES ($1, $2, $3, 0, NOW())`, [uuidv4(), itemId, restaurantId]);
  return itemId;
}

// Names of recipes whose ingredient list uses this item.
async function recipesUsingItem(tx, itemId, excludeRecipeId) {
  const r = await tx(
    `SELECT DISTINCT r.name FROM recipe_ingredients ri JOIN recipes r ON r.id = ri.recipe_id
     WHERE ri.inventory_item_id = $1 AND ($2::uuid IS NULL OR r.id <> $2) ORDER BY r.name`, [itemId, excludeRecipeId || null]);
  return r.rows.map(x => x.name);
}

// A prep may not contain itself, directly or through other preps.
async function assertNoCycle(tx, recipeId, ingredientItemIds, recipeName) {
  const start = [];
  for (const itemId of ingredientItemIds) {
    const r = await tx(`SELECT prep_recipe_id, name FROM items WHERE id = $1`, [itemId]);
    if (r.rows[0] && r.rows[0].prep_recipe_id) start.push({ prepId: r.rows[0].prep_recipe_id, name: r.rows[0].name });
  }
  for (const s of start) {
    if (s.prepId === recipeId) fail('PREP_CYCLE', `"${recipeName}" cannot contain itself.`);
    const seen = new Set([s.prepId]);
    const stack = [s.prepId];
    while (stack.length) {
      const cur = stack.pop();
      const subs = await tx(
        `SELECT i.prep_recipe_id FROM recipe_ingredients ri JOIN items i ON i.id = ri.inventory_item_id
         WHERE ri.recipe_id = $1 AND i.prep_recipe_id IS NOT NULL`, [cur]);
      for (const row of subs.rows) {
        if (row.prep_recipe_id === recipeId) fail('PREP_CYCLE', `"${recipeName}" cannot contain "${s.name}", because "${s.name}" already uses "${recipeName}".`);
        if (!seen.has(row.prep_recipe_id)) { seen.add(row.prep_recipe_id); stack.push(row.prep_recipe_id); }
      }
    }
  }
}

async function recipeWasSold(tx, restaurantId, recipeId, name) {
  const r = await tx(
    `SELECT
       EXISTS(SELECT 1 FROM logs WHERE restaurant_id = $1 AND action IN ('RECIPE_SALE','CSV_RECIPE_SALE') AND details LIKE $2) AS sold,
       EXISTS(SELECT 1 FROM sales_product_mappings WHERE recipe_id = $3) AS mapped,
       EXISTS(SELECT 1 FROM pending_allocations WHERE recipe_id = $3) AS pending`,
    [restaurantId, '%"' + String(name).replace(/[%_\\]/g, '\\$&') + '"%', recipeId]);
  return r.rows[0].sold || r.rows[0].mapped || r.rows[0].pending;
}

// Throws a plain-language refusal when kind can't change safely.
async function assertTypeChangeAllowed(tx, restaurantId, recipe, newKind) {
  if (recipe.kind === newKind) return;
  if (newKind === 'prep') {
    if (await recipeWasSold(tx, restaurantId, recipe.id, recipe.name)) {
      fail('TYPE_CHANGE_BLOCKED', `"${recipe.name}" has been sold, so it can't become a prep.`);
    }
    return;
  }
  const item = await tx(`SELECT id FROM items WHERE prep_recipe_id = $1`, [recipe.id]);
  const batches = await tx(`SELECT 1 FROM prep_batches WHERE recipe_id = $1 LIMIT 1`, [recipe.id]);
  if (batches.rows.length) fail('TYPE_CHANGE_BLOCKED', `Batches of "${recipe.name}" were made, so it can't become a drink.`);
  if (item.rows.length) {
    const itemId = item.rows[0].id;
    const used = await recipesUsingItem(tx, itemId, recipe.id);
    if (used.length) fail('TYPE_CHANGE_BLOCKED', `"${recipe.name}" is used in ${used.join(', ')}, so it can't become a drink.`);
    const mv = await tx(`SELECT 1 FROM inventory_adjustment_items WHERE item_id = $1 LIMIT 1`, [itemId]);
    const si = await tx(`SELECT 1 FROM stock_intake_items WHERE item_id = $1 LIMIT 1`, [itemId]);
    const st = await tx(`SELECT quantity FROM stocks WHERE item_id = $1`, [itemId]);
    if (mv.rows.length || si.rows.length || (st.rows[0] && parseFloat(st.rows[0].quantity) !== 0)) {
      fail('TYPE_CHANGE_BLOCKED', `"${recipe.name}" has stock movements, so it can't become a drink.`);
    }
  }
}

async function removePrepItem(tx, recipeId) {
  const item = await tx(`SELECT id FROM items WHERE prep_recipe_id = $1`, [recipeId]);
  if (!item.rows.length) return;
  await tx(`DELETE FROM stocks WHERE item_id = $1`, [item.rows[0].id]);
  await tx(`UPDATE items SET is_deleted = TRUE, prep_recipe_id = NULL WHERE id = $1`, [item.rows[0].id]);
}

// Stock units one batch of this ingredient uses; clear message when the item size is unknown.
function ingredientUnits(ing) {
  const { amountToMl, stockUnitsFromServing } = recipes();
  const amount = parseFloat(ing.amount);
  const ml = amountToMl(amount, ing.unit);
  if (ml === null) return amount; // counted in whole stock units (bottle, pcs ...)
  if (ing.volume != null && ing.volume_unit) {
    const u = stockUnitsFromServing(amount, ing.unit, ing.volume, ing.volume_unit);
    if (u !== null && !isNaN(u)) return u;
  }
  if (ing.container_volume > 0) return ml / ing.container_volume;
  fail('MISSING_VOLUME', `Set the size on ${ing.name}`);
}

async function makeBatch(restaurantId, userId, recipeId, batchesRaw, madeRaw) {
  const batches = batchesRaw === undefined || batchesRaw === null || batchesRaw === '' ? 1 : parseFloat(batchesRaw);
  if (!(batches > 0)) fail('VALIDATION_ERROR', 'Batches must be greater than zero.');
  return transaction(async (tx) => {
    const rec = await tx(`SELECT * FROM recipes WHERE id = $1 AND restaurant_id = $2 AND kind = 'prep' FOR UPDATE`, [recipeId, restaurantId]);
    if (!rec.rows.length) fail('NOT_FOUND', 'Prep not found.');
    const recipe = rec.rows[0];
    if (!(parseFloat(recipe.yield_amount) > 0)) fail('VALIDATION_ERROR', 'Set the yield on this prep first.');
    const prepItem = await tx(`SELECT id, name FROM items WHERE prep_recipe_id = $1 AND is_deleted = FALSE`, [recipeId]);
    if (!prepItem.rows.length) fail('NOT_FOUND', 'The stock item for this prep is missing.');
    const madeAmount = madeRaw === undefined || madeRaw === null || madeRaw === '' ? parseFloat(recipe.yield_amount) * batches : parseFloat(madeRaw);
    if (!(madeAmount > 0)) fail('VALIDATION_ERROR', 'The made amount must be greater than zero.');
    const madeUnits = recipes().amountToMl(madeAmount, recipe.yield_unit) / 1000;

    const ings = await tx(
      `SELECT ri.inventory_item_id, ri.amount, ri.unit, i.name, i.volume, i.volume_unit, i.container_volume
       FROM recipe_ingredients ri JOIN items i ON i.id = ri.inventory_item_id
       WHERE ri.recipe_id = $1 AND ri.inventory_item_id IS NOT NULL AND i.restaurant_id = $2`, [recipeId, restaurantId]);
    const deltas = new Map(); // itemId -> { name, delta }
    for (const ing of ings.rows) {
      const units = ingredientUnits(ing) * batches;
      const cur = deltas.get(ing.inventory_item_id) || { name: ing.name, delta: 0 };
      cur.delta -= units;
      deltas.set(ing.inventory_item_id, cur);
    }
    const pd = deltas.get(prepItem.rows[0].id) || { name: prepItem.rows[0].name, delta: 0 };
    pd.delta += madeUnits;
    deltas.set(prepItem.rows[0].id, pd);

    const ids = Array.from(deltas.keys()).sort();
    const stocks = await tx(`SELECT item_id, quantity FROM stocks WHERE restaurant_id = $1 AND item_id = ANY($2::uuid[]) ORDER BY item_id FOR UPDATE`, [restaurantId, ids]);
    const cur = new Map(stocks.rows.map(r => [r.item_id, parseFloat(r.quantity)]));
    const allowNeg = await negativeAllowed(tx, restaurantId);
    const plan = [];
    for (const id of ids) {
      const d = deltas.get(id);
      const before = cur.has(id) ? cur.get(id) : 0;
      const after = round2(before + d.delta);
      if (!allowNeg && after < 0 && d.delta < 0) {
        fail('INSUFFICIENT_STOCK', `Not enough ${d.name} to make ${batches} batch${batches === 1 ? '' : 'es'}`);
      }
      plan.push({ id, name: d.name, before, after, hasRow: cur.has(id) });
    }

    const batchId = uuidv4();
    await tx(`INSERT INTO prep_batches (id, restaurant_id, recipe_id, batches, made_amount, made_unit, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [batchId, restaurantId, recipeId, batches, madeAmount, recipe.yield_unit, userId || null]);
    const adjId = uuidv4();
    await tx(`INSERT INTO inventory_adjustments (id, restaurant_id, user_id, prep_batch_id) VALUES ($1, $2, $3, $4)`, [adjId, restaurantId, userId || null, batchId]);
    for (const p of plan) {
      if (p.hasRow) await tx(`UPDATE stocks SET quantity = $1, updated_at = NOW() WHERE item_id = $2 AND restaurant_id = $3`, [p.after, p.id, restaurantId]);
      else await tx(`INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, NOW())`, [p.id, restaurantId, p.after]);
      await tx(
        `INSERT INTO inventory_adjustment_items (id, adjustment_id, item_id, old_quantity, new_quantity, difference, reason, note)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'batch', $6)`,
        [adjId, p.id, p.before, p.after, round2(p.after - p.before), `Batch of ${recipe.name}`]);
    }
    return { batchId, recipeName: recipe.name, batches, madeAmount, madeUnit: recipe.yield_unit, items: plan };
  });
}

async function reverseBatch(restaurantId, userId, batchId) {
  return transaction(async (tx) => {
    const b = await tx(`SELECT b.*, r.name AS recipe_name FROM prep_batches b JOIN recipes r ON r.id = b.recipe_id
                        WHERE b.id = $1 AND b.restaurant_id = $2 FOR UPDATE OF b`, [batchId, restaurantId]);
    if (!b.rows.length) fail('NOT_FOUND', 'Batch not found.');
    if (b.rows[0].reversed_at) fail('ALREADY_REVERSED', 'This batch has already been reversed.');
    const adj = await tx(`SELECT id FROM inventory_adjustments WHERE prep_batch_id = $1 AND reversal_of IS NULL`, [batchId]);
    if (!adj.rows.length) fail('NOT_FOUND', 'The stock movements of this batch were not found.');
    const adjId = adj.rows[0].id;
    const items = await tx(
      `SELECT ai.item_id, ai.difference, i.name FROM inventory_adjustment_items ai JOIN items i ON i.id = ai.item_id
       WHERE ai.adjustment_id = $1 ORDER BY ai.item_id`, [adjId]);
    const ids = items.rows.map(r => r.item_id);
    const stocks = await tx(`SELECT item_id, quantity FROM stocks WHERE restaurant_id = $1 AND item_id = ANY($2::uuid[]) ORDER BY item_id FOR UPDATE`, [restaurantId, ids]);
    const cur = new Map(stocks.rows.map(r => [r.item_id, parseFloat(r.quantity)]));
    const allowNeg = await negativeAllowed(tx, restaurantId);
    const plan = [];
    for (const it of items.rows) {
      const before = cur.has(it.item_id) ? cur.get(it.item_id) : 0;
      const after = round2(before - parseFloat(it.difference));
      if (!allowNeg && after < 0 && parseFloat(it.difference) > 0) {
        fail('INSUFFICIENT_STOCK', `Not enough ${it.name} left to undo this batch: it would go below zero.`);
      }
      plan.push({ id: it.item_id, name: it.name, before, after, hasRow: cur.has(it.item_id) });
    }
    const revId = uuidv4();
    await tx(`INSERT INTO inventory_adjustments (id, restaurant_id, user_id, reversal_of) VALUES ($1, $2, $3, $4)`, [revId, restaurantId, userId || null, adjId]);
    for (const p of plan) {
      if (p.hasRow) await tx(`UPDATE stocks SET quantity = $1, updated_at = NOW() WHERE item_id = $2 AND restaurant_id = $3`, [p.after, p.id, restaurantId]);
      else await tx(`INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, NOW())`, [p.id, restaurantId, p.after]);
      await tx(
        `INSERT INTO inventory_adjustment_items (id, adjustment_id, item_id, old_quantity, new_quantity, difference, reason, note)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'reversal', $6)`,
        [revId, p.id, p.before, p.after, round2(p.after - p.before), `Reversal of batch of ${b.rows[0].recipe_name}`]);
    }
    await tx(`UPDATE inventory_adjustments SET reversed_at = NOW(), reversed_by = $2, reversal_note = 'Batch reversed' WHERE id = $1`, [adjId, userId || null]);
    await tx(`UPDATE prep_batches SET reversed_at = NOW(), reversed_by = $2 WHERE id = $1`, [batchId, userId || null]);
    return { recipeName: b.rows[0].recipe_name, batches: b.rows[0].batches, madeAmount: b.rows[0].made_amount, madeUnit: b.rows[0].made_unit };
  });
}

async function listBatches(restaurantId, recipeId, page, pageSize) {
  const size = Math.min(Math.max(parseInt(pageSize, 10) || 10, 1), 50);
  const pg = Math.max(parseInt(page, 10) || 1, 1);
  const total = await query(`SELECT COUNT(*)::int AS n FROM prep_batches WHERE restaurant_id = $1 AND recipe_id = $2`, [restaurantId, recipeId]);
  const rows = await query(
    `SELECT b.id, b.batches, b.made_amount AS "madeAmount", b.made_unit AS "madeUnit", b.created_at AS "createdAt",
            b.reversed_at AS "reversedAt", u.name AS "userName"
     FROM prep_batches b LEFT JOIN users u ON u.id = b.user_id
     WHERE b.restaurant_id = $1 AND b.recipe_id = $2 ORDER BY b.created_at DESC LIMIT $3 OFFSET $4`,
    [restaurantId, recipeId, size, (pg - 1) * size]);
  return { total: total.rows[0].n, page: pg, pageSize: size, batches: rows.rows };
}

// Cost per stock unit (1 L) and the tax rows of a prep, through its own ingredients (transitive).
async function prepCostInfo(restaurantId, recipeId, seen = new Set()) {
  const { computeIngredientCost } = require('../../recipeCost');
  if (seen.has(recipeId)) return { unitCost: null, taxRows: [] };
  seen.add(recipeId);
  const rec = await query(`SELECT yield_amount, yield_unit FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
  const ings = await query(
    `SELECT ri.inventory_item_id, ri.amount, ri.unit, ri.manual_cost, i.unit AS item_unit, i.volume, i.volume_unit, i.purchase_cost, i.prep_recipe_id,
            c.name AS category_name, tr.percent AS tax_rate_percent, tr.name AS tax_rate_name
     FROM recipe_ingredients ri LEFT JOIN items i ON i.id = ri.inventory_item_id
     LEFT JOIN categories c ON c.id = i.category_id LEFT JOIN tax_rates tr ON tr.id = c.tax_rate_id
     WHERE ri.recipe_id = $1`, [recipeId]);
  let total = 0;
  const taxRows = [];
  for (const r of ings.rows) {
    let purchaseCost = r.purchase_cost !== null && r.purchase_cost !== undefined ? parseFloat(r.purchase_cost) : null;
    if (r.prep_recipe_id) {
      const sub = await prepCostInfo(restaurantId, r.prep_recipe_id, seen);
      purchaseCost = sub.unitCost;
      taxRows.push(...sub.taxRows);
    } else if (r.inventory_item_id) {
      taxRows.push({ inventoryItemId: r.inventory_item_id, categoryName: r.category_name,
        taxRatePercent: r.tax_rate_percent !== null && r.tax_rate_percent !== undefined ? parseFloat(r.tax_rate_percent) : null, taxRateName: r.tax_rate_name });
    }
    const item = r.inventory_item_id ? { unit: r.item_unit, volume: r.volume !== null ? parseFloat(r.volume) : null, volumeUnit: r.volume_unit, purchaseCost } : null;
    const manual = (!r.inventory_item_id && r.manual_cost !== null && r.manual_cost !== undefined) ? parseFloat(r.manual_cost) : null;
    const { cost, status } = computeIngredientCost(parseFloat(r.amount), r.unit, item, manual);
    if (status === 'ok') total += cost;
  }
  seen.delete(recipeId);
  const litres = rec.rows[0] ? yieldInUnits(rec.rows[0]) : null;
  return { unitCost: litres && litres > 0 ? total / litres : null, taxRows };
}

module.exports = {
  ensurePrepItem, recipesUsingItem, assertNoCycle, assertTypeChangeAllowed, removePrepItem,
  makeBatch, reverseBatch, listBatches, prepCostInfo, yieldInUnits
};
