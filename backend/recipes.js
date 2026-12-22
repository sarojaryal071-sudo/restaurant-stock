const { v4: uuidv4 } = require('uuid');
const { query, transaction } = require('./database');
const { writeLog } = require('./inventory');
const recipeCategories = require('./src/recipeCategories/recipeCategories.actions');
const preps = require('./src/preps/preps.service');

const VOLUME_UNITS = ['ml', 'cl', 'dl', 'l'];
function normKind(k) { return k === 'prep' ? 'prep' : 'drink'; }

// -------------------------------------------------------------------
// Volume conversion helpers
// -------------------------------------------------------------------
function amountToMl(amount, unit) {
  const value = parseFloat(amount);
  if (isNaN(value)) return null;

  const normalizedUnit = String(unit || '').trim().toLowerCase();

  if (normalizedUnit === 'ml') return value;
  if (normalizedUnit === 'cl') return value * 10;
  if (normalizedUnit === 'dl') return value * 100;
  if (normalizedUnit === 'l') return value * 1000;

  return null;
}

function stockUnitsFromServing(amount, unit, itemVolume, itemVolumeUnit) {
  const servingMl = amountToMl(amount, unit);
  if (servingMl === null) return null;

  const itemVolumeMl = amountToMl(itemVolume, itemVolumeUnit);
  if (itemVolumeMl === null || itemVolumeMl <= 0) return null;

  return servingMl / itemVolumeMl;
}

/**
 * Convert a number of sales servings into stock units.
 *
 * Example:
 * quantitySold = 4 glasses
 * salesVolume = 0.4 L per glass
 * item volume = 30 L per keg
 * => (4 * 0.4) / 30 = 0.053333 keg
 *
 * If the sales volume unit equals the stock unit, the sales volume is
 * already expressed in stock units.
 */
function stockUnitsFromSalesServing(quantitySold, salesVolume, salesVolumeUnit, itemVolume, itemVolumeUnit, stockUnit) {
  const qty = parseFloat(quantitySold);
  const sv = parseFloat(salesVolume);

  if (isNaN(qty) || isNaN(sv) || qty <= 0 || sv <= 0) return null;

  const normalizedSalesUnit = String(salesVolumeUnit || '').trim().toLowerCase();
  const normalizedStockUnit = String(stockUnit || '').trim().toLowerCase();

  if (
    normalizedSalesUnit &&
    normalizedStockUnit &&
    normalizedSalesUnit === normalizedStockUnit
  ) {
    return qty * sv;
  }

  const totalServingMl = amountToMl(sv, salesVolumeUnit);
  const itemVolumeMl = amountToMl(itemVolume, itemVolumeUnit);

  if (totalServingMl === null || itemVolumeMl === null || itemVolumeMl <= 0) {
    return null;
  }

  return (qty * totalServingMl) / itemVolumeMl;
}

// -------------------------------------------------------------------
// Helper: fetch item name by ID
// -------------------------------------------------------------------
async function getItemName(itemId) {
  if (!itemId) return null;
  const res = await query(`SELECT name FROM items WHERE id = $1`, [itemId]);
  return res.rows.length > 0 ? res.rows[0].name : null;
}

// -------------------------------------------------------------------
// Helper: enrich ingredients
// -------------------------------------------------------------------
async function enrichIngredients(ingredients) {
  const enriched = [];

  for (const ing of ingredients) {
    const enrichedIng = {
      id: ing.id,
      recipeId: ing.recipe_id,
      inventoryItemId: ing.inventory_item_id || null,
      inventoryItemName: null,
      customName: null,
      amount: parseFloat(ing.amount),
      unit: ing.unit
    };

    if (ing.inventory_item_id) {
      enrichedIng.inventoryItemName = await getItemName(ing.inventory_item_id);
    } else {
      enrichedIng.customName = ing.ingredient_name;
    }

    enriched.push(enrichedIng);
  }

  return enriched;
}

async function categoryNameOf(categoryId) {
  if (!categoryId) return null;
  const r = await query(`SELECT name FROM recipe_categories WHERE id = $1`, [categoryId]);
  return r.rows.length ? r.rows[0].name : null;
}

// -------------------------------------------------------------------
// createRecipe
// -------------------------------------------------------------------
async function createRecipe(req, res) {
  const { restaurantId, userId } = req.auth;
  const { name, description, glass, method, garnish, ingredients, categoryId } = req.body;
  const kind = normKind(req.body.kind);
  const yieldAmount = req.body.yieldAmount !== undefined && req.body.yieldAmount !== '' ? parseFloat(req.body.yieldAmount) : null;
  const yieldUnit = req.body.yieldUnit ? String(req.body.yieldUnit).toLowerCase() : null;

  if (!name || !String(name).trim()) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Recipe name is required' });
  }
  if (kind === 'prep' && !(yieldAmount > 0 && VOLUME_UNITS.includes(yieldUnit))) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'A prep needs a yield amount and a unit (ml, cl, dl or l).' });
  }
  if (!(await recipeCategories.categoryBelongsToRestaurant(categoryId, restaurantId))) {
    return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Recipe category not found' });
  }

  const recipeId = uuidv4();

  try {
    await transaction(async (tx) => {
      await tx(
        `INSERT INTO recipes (id, restaurant_id, name, description, glass, method, garnish, is_active, created_at, updated_at, category_id, kind, yield_amount, yield_unit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NOW(), NOW(), $8, $9, $10, $11)`,
        [recipeId, restaurantId, String(name).trim(), description || '', glass || '', method || '', garnish || '', categoryId || null,
         kind, kind === 'prep' ? yieldAmount : null, kind === 'prep' ? yieldUnit : null]
      );
      if (kind === 'prep') {
        await preps.ensurePrepItem(tx, restaurantId, recipeId, String(name).trim());
        await preps.assertNoCycle(tx, recipeId, (ingredients || []).map(i => i.inventoryItemId).filter(Boolean), String(name).trim());
      }

      if (Array.isArray(ingredients)) {
        for (const ing of ingredients) {
          const invItemId = ing.inventoryItemId || null;
          const customName = ing.customName || null;

          const ingredientName = invItemId ? (await getItemName(invItemId)) : (customName || '');

          if (invItemId) {
            const itemCheck = await tx(`SELECT id FROM items WHERE id = $1 AND restaurant_id = $2`, [invItemId, restaurantId]);
            if (itemCheck.rows.length === 0) {
              throw { code: 'NOT_FOUND', error: `Inventory item not found: ${invItemId}` };
            }
          }

          await tx(
            `INSERT INTO recipe_ingredients (id, recipe_id, inventory_item_id, ingredient_name, amount, unit)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              uuidv4(),
              recipeId,
              invItemId,
              ingredientName,
              parseFloat(ing.amount) || 0,
              ing.unit || 'ml'
            ]
          );
        }
      }
    });

    await writeLog(kind === 'prep' ? 'PREP_CREATED' : 'CREATE_RECIPE', kind === 'prep' ? `Prep "${name}" created` : `Recipe "${name}" created`, restaurantId, userId);
    res.json({ ok: true, recipe: { id: recipeId, name: String(name).trim(), kind } });
  } catch (err) {
    console.error('createRecipe error:', err);
    if (err.code) {
      return res.json({ ok: false, code: err.code, error: err.error });
    }
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// updateRecipe
// -------------------------------------------------------------------
async function updateRecipe(req, res) {
  const { restaurantId, userId } = req.auth;
  const { recipeId, name, description, glass, method, garnish, isActive, ingredients, categoryId } = req.body;

  if (!recipeId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing recipeId' });

  try {
    const existing = await query(`SELECT id, name, category_id, kind, yield_amount, yield_unit FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
    if (existing.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Recipe not found' });
    if (!(await recipeCategories.categoryBelongsToRestaurant(categoryId, restaurantId))) {
      return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Recipe category not found' });
    }

    const oldKind = existing.rows[0].kind || 'drink';
    const newKind = req.body.kind === undefined ? oldKind : normKind(req.body.kind);
    const yieldAmount = req.body.yieldAmount === undefined ? existing.rows[0].yield_amount : (req.body.yieldAmount === '' ? null : parseFloat(req.body.yieldAmount));
    const yieldUnit = req.body.yieldUnit === undefined ? existing.rows[0].yield_unit : (req.body.yieldUnit ? String(req.body.yieldUnit).toLowerCase() : null);
    if (newKind === 'prep' && !(parseFloat(yieldAmount) > 0 && VOLUME_UNITS.includes(String(yieldUnit)))) {
      return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'A prep needs a yield amount and a unit (ml, cl, dl or l).' });
    }
    const finalName = name ? String(name).trim() : existing.rows[0].name;

    await transaction(async (tx) => {
      if (newKind !== oldKind) {
        await preps.assertTypeChangeAllowed(tx, restaurantId, { id: recipeId, name: existing.rows[0].name, kind: oldKind }, newKind);
        if (newKind === 'drink') await preps.removePrepItem(tx, recipeId);
      }
      await tx(`UPDATE recipes SET kind = $1, yield_amount = $2, yield_unit = $3 WHERE id = $4`,
        [newKind, newKind === 'prep' ? yieldAmount : null, newKind === 'prep' ? yieldUnit : null, recipeId]);
      if (newKind === 'prep') {
        await preps.ensurePrepItem(tx, restaurantId, recipeId, finalName);
        const ids = Array.isArray(ingredients)
          ? ingredients.map(i => i.inventoryItemId).filter(Boolean)
          : (await tx(`SELECT inventory_item_id FROM recipe_ingredients WHERE recipe_id = $1 AND inventory_item_id IS NOT NULL`, [recipeId])).rows.map(r => r.inventory_item_id);
        await preps.assertNoCycle(tx, recipeId, ids, finalName);
      }
      await tx(
        `UPDATE recipes SET
           category_id = CASE WHEN $9::boolean THEN $10::uuid ELSE category_id END,
           name = COALESCE($1, name),
           description = COALESCE($2, description),
           glass = COALESCE($3, glass),
           method = COALESCE($4, method),
           garnish = COALESCE($5, garnish),
           is_active = COALESCE($6, is_active),
           updated_at = NOW()
         WHERE id = $7 AND restaurant_id = $8`,
        [
          name ? String(name).trim() : null,
          description !== undefined ? description : null,
          glass !== undefined ? glass : null,
          method !== undefined ? method : null,
          garnish !== undefined ? garnish : null,
          isActive !== undefined ? !!isActive : null,
          recipeId,
          restaurantId,
          categoryId !== undefined,
          categoryId || null
        ]
      );

      if (Array.isArray(ingredients)) {
        await tx(`DELETE FROM recipe_ingredients WHERE recipe_id = $1`, [recipeId]);

        for (const ing of ingredients) {
          const invItemId = ing.inventoryItemId || null;
          const customName = ing.customName || null;
          const ingredientName = invItemId ? (await getItemName(invItemId)) : (customName || '');

          if (invItemId) {
            const itemCheck = await tx(`SELECT id FROM items WHERE id = $1 AND restaurant_id = $2`, [invItemId, restaurantId]);
            if (itemCheck.rows.length === 0) {
              throw { code: 'NOT_FOUND', error: `Inventory item not found: ${invItemId}` };
            }
          }

          await tx(
            `INSERT INTO recipe_ingredients (id, recipe_id, inventory_item_id, ingredient_name, amount, unit)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              uuidv4(),
              recipeId,
              invItemId,
              ingredientName,
              parseFloat(ing.amount) || 0,
              ing.unit || 'ml'
            ]
          );
        }
      }
    });

    if (newKind !== oldKind) {
      await writeLog('RECIPE_TYPE_CHANGED', `"${finalName}": ${oldKind} -> ${newKind}`, restaurantId, userId,
        { entity: 'recipe', entityId: recipeId, changes: [{ field: 'type', from: oldKind, to: newKind }] });
    }
    await writeLog(newKind === 'prep' ? 'PREP_UPDATED' : 'UPDATE_RECIPE', `${newKind === 'prep' ? 'Prep' : 'Recipe'} "${name || existing.rows[0].name}" updated`, restaurantId, userId,
      { entity: 'recipe', entityId: recipeId, changes: (name && name !== existing.rows[0].name) ? [{ field: 'name', from: existing.rows[0].name, to: name }] : [] });
    if (categoryId !== undefined && (categoryId || null) !== (existing.rows[0].category_id || null)) {
      await writeLog('RECIPE_CATEGORY_CHANGED', `Recipe "${name || existing.rows[0].name}": category ${(await categoryNameOf(existing.rows[0].category_id)) || '(none)'} -> ${(await categoryNameOf(categoryId)) || '(none)'}`, restaurantId, userId,
        { entity: 'recipe', entityId: recipeId, changes: [{ field: 'category', from: (await categoryNameOf(existing.rows[0].category_id)) || null, to: (await categoryNameOf(categoryId)) || null }] });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('updateRecipe error:', err);
    if (err.code) {
      return res.json({ ok: false, code: err.code, error: err.error });
    }
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// deleteRecipe
// -------------------------------------------------------------------
async function deleteRecipe(req, res) {
  const { restaurantId, userId } = req.auth;
  const { recipeId } = req.body;

  if (!recipeId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing recipeId' });

  try {
    const existing = await query(`SELECT id, name, kind FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
    if (existing.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Recipe not found' });
    const isPrep = existing.rows[0].kind === 'prep';

    await transaction(async (tx) => {
      if (isPrep) {
        const item = await tx(`SELECT id FROM items WHERE prep_recipe_id = $1`, [recipeId]);
        if (item.rows.length) {
          const used = await preps.recipesUsingItem(tx, item.rows[0].id, recipeId);
          if (used.length) throw { code: 'PREP_IN_USE', error: `"${existing.rows[0].name}" is used in ${used.join(', ')}. Remove it from those first.` };
        }
        const b = await tx(`SELECT 1 FROM prep_batches WHERE recipe_id = $1 LIMIT 1`, [recipeId]);
        if (b.rows.length) throw { code: 'PREP_HAS_BATCHES', error: `Batches of "${existing.rows[0].name}" were made, so it can't be deleted.` };
        await preps.removePrepItem(tx, recipeId);
      }
      await tx(`DELETE FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
    });

    await writeLog(isPrep ? 'PREP_DELETED' : 'DELETE_RECIPE', `${isPrep ? 'Prep' : 'Recipe'} "${existing.rows[0].name}" deleted`, restaurantId, userId);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('deleteRecipe error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// getRecipe
// -------------------------------------------------------------------
async function getRecipe(req, res) {
  const { restaurantId } = req.auth;
  const recipeId = req.body.recipeId || req.query.recipeId;

  if (!recipeId) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Missing recipeId' });

  try {
    const recipe = await query(`SELECT * FROM recipes WHERE id = $1 AND restaurant_id = $2`, [recipeId, restaurantId]);
    if (recipe.rows.length === 0) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Recipe not found' });

    const ingRows = await query(
      `SELECT id, recipe_id, inventory_item_id, ingredient_name, amount, unit
       FROM recipe_ingredients WHERE recipe_id = $1`,
      [recipeId]
    );

    const ingredients = await enrichIngredients(ingRows.rows);

    res.json({
      ok: true,
      recipe: {
        id: recipe.rows[0].id,
        name: recipe.rows[0].name,
        description: recipe.rows[0].description,
        glass: recipe.rows[0].glass,
        method: recipe.rows[0].method,
        garnish: recipe.rows[0].garnish,
        isActive: recipe.rows[0].is_active,
        categoryId: recipe.rows[0].category_id || null,
        categoryName: await categoryNameOf(recipe.rows[0].category_id),
        kind: recipe.rows[0].kind || 'drink',
        yieldAmount: recipe.rows[0].yield_amount !== null ? parseFloat(recipe.rows[0].yield_amount) : null,
        yieldUnit: recipe.rows[0].yield_unit || null,
        createdAt: recipe.rows[0].created_at,
        updatedAt: recipe.rows[0].updated_at,
        ingredients
      }
    });
  } catch (err) {
    console.error('getRecipe error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// listRecipes
// -------------------------------------------------------------------
async function listRecipes(req, res) {
  const { restaurantId } = req.auth;

  try {
    const recipeRows = await query(
      `SELECT r.id, r.name, r.description, r.glass, r.method, r.garnish, r.is_active AS "isActive",
              r.created_at AS "createdAt", r.updated_at AS "updatedAt",
              r.category_id AS "categoryId", rc.name AS "categoryName",
              r.kind, r.yield_amount AS "yieldAmount", r.yield_unit AS "yieldUnit",
              (SELECT i.id FROM items i WHERE i.prep_recipe_id = r.id) AS "prepItemId",
              (SELECT COALESCE(s.quantity, 0) FROM items i LEFT JOIN stocks s ON s.item_id = i.id WHERE i.prep_recipe_id = r.id) AS "prepStock"
       FROM recipes r LEFT JOIN recipe_categories rc ON rc.id = r.category_id
       WHERE r.restaurant_id = $1 ORDER BY r.name ASC`,
      [restaurantId]
    );

    const recipes = [];

    for (const rec of recipeRows.rows) {
      const ingRows = await query(
        `SELECT id, recipe_id, inventory_item_id, ingredient_name, amount, unit
         FROM recipe_ingredients WHERE recipe_id = $1`,
        [rec.id]
      );

      const ingredients = await enrichIngredients(ingRows.rows);

      recipes.push({
        ...rec,
        ingredients
      });
    }

    res.json({ ok: true, recipes });
  } catch (err) {
    console.error('listRecipes error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// -------------------------------------------------------------------
// applyRecipeSaleTx
//
// Reusable transaction-aware recipe sale logic.
// This is the ONLY authoritative recipe ingredient deduction path.
// -------------------------------------------------------------------
async function applyRecipeSaleTx(tx, restaurantId, userId, recipeId, quantity, logAction = 'RECIPE_SALE', logDetails = null) {
  const quantitySold = parseInt(quantity, 10);

  if (!recipeId || isNaN(quantitySold) || quantitySold <= 0) {
    throw { code: 'VALIDATION_ERROR', error: 'recipeId and positive quantity are required' };
  }

  const recipe = await tx(
    `SELECT id, name, kind FROM recipes WHERE id = $1 AND restaurant_id = $2`,
    [recipeId, restaurantId]
  );

  if (recipe.rows.length === 0) {
    throw { code: 'NOT_FOUND', error: 'Recipe not found' };
  }
  if (recipe.rows[0].kind === 'prep') {
    throw { code: 'NOT_SELLABLE', error: `"${recipe.rows[0].name}" is a house-made prep and cannot be sold.` };
  }

  const ingredients = await tx(
    `SELECT ri.inventory_item_id, ri.amount, ri.unit AS recipe_unit,
            i.name AS item_name,
            i.container_volume,
            i.volume,
            i.volume_unit
     FROM recipe_ingredients ri
     JOIN items i ON ri.inventory_item_id = i.id
     WHERE ri.recipe_id = $1 AND ri.inventory_item_id IS NOT NULL AND i.restaurant_id = $2`,
    [recipeId, restaurantId]
  );

  const deductions = [];

  for (const ing of ingredients.rows) {
    const itemId = ing.inventory_item_id;

    const stock = await tx(
      `SELECT quantity FROM stocks WHERE item_id = $1 AND restaurant_id = $2`,
      [itemId, restaurantId]
    );

    const currentStock = stock.rows.length > 0 ? parseFloat(stock.rows[0].quantity) : 0;

    let deductStockUnits = null;

    // 1. Preferred: new volume model.
    if (ing.volume != null && ing.volume_unit) {
      const converted = stockUnitsFromServing(ing.amount, ing.recipe_unit, ing.volume, ing.volume_unit);
      if (converted !== null && !isNaN(converted)) {
        deductStockUnits = converted * quantitySold;
      }
    }

    // 2. Fallback: old container_volume model.
    if (deductStockUnits === null) {
      const containerVolume = ing.container_volume || 0;

      if (containerVolume > 0) {
        deductStockUnits = (parseFloat(ing.amount) * quantitySold) / containerVolume;
      } else {
        deductStockUnits = parseFloat(ing.amount) * quantitySold;
      }
    }

    if (currentStock < deductStockUnits) {
      throw {
        code: 'INSUFFICIENT_STOCK',
        error: `Not enough stock for "${ing.item_name}". Required: ${deductStockUnits.toFixed(2)}, have: ${currentStock.toFixed(2)}`
      };
    }

    deductions.push({
      itemId,
      newStock: currentStock - deductStockUnits,
      deduction: deductStockUnits
    });
  }

  for (const ded of deductions) {
    await tx(
      `UPDATE stocks SET quantity = $1, updated_at = NOW() WHERE item_id = $2 AND restaurant_id = $3`,
      [ded.newStock, ded.itemId, restaurantId]
    );
  }

  const details = logDetails || `Recipe "${recipe.rows[0].name}" sold x${quantitySold}`;

  await tx(
    `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp)
     VALUES ($1, $2, $3, $4, $5, NOW())`,
    [uuidv4(), logAction, details, userId, restaurantId]
  );

  return deductions;
}

// -------------------------------------------------------------------
// recordSale
// -------------------------------------------------------------------
async function recordSale(req, res) {
  const { restaurantId, userId } = req.auth;
  const { recipeId, quantity } = req.body;

  try {
    await transaction(async (tx) => {
      await applyRecipeSaleTx(tx, restaurantId, userId, recipeId, quantity);
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('recordSale error:', err);
    if (err.code) {
      return res.json({ ok: false, code: err.code, error: err.error });
    }
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = {
  createRecipe,
  updateRecipe,
  deleteRecipe,
  getRecipe,
  listRecipes,
  recordSale,
  applyRecipeSaleTx,
  stockUnitsFromServing,
  stockUnitsFromSalesServing,
  amountToMl
};