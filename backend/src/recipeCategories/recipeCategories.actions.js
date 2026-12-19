'use strict';

const { query } = require('../../database');
const { logActivity } = require('../audit/audit.service');

const err = (res, code, error) => res.json({ ok: false, code, error });

async function list(req, res) {
  try {
    const r = await query(
      `SELECT c.id, c.name, c.sort_order AS "sortOrder",
              (SELECT COUNT(*)::int FROM recipes r WHERE r.category_id = c.id) AS "recipeCount"
       FROM recipe_categories c
       WHERE c.restaurant_id = $1
       ORDER BY c.sort_order, lower(c.name)`,
      [req.auth.restaurantId]
    );
    res.json({ ok: true, categories: r.rows });
  } catch (e) {
    console.error('listRecipeCategories error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function create(req, res) {
  const { restaurantId, userId } = req.auth;
  const name = String(req.body.name || '').trim();
  if (!name) return err(res, 'VALIDATION_ERROR', 'Category name is required');
  try {
    const dup = await query(
      `SELECT 1 FROM recipe_categories WHERE restaurant_id = $1 AND lower(name) = lower($2)`,
      [restaurantId, name]
    );
    if (dup.rows.length) return err(res, 'DUPLICATE', 'A recipe category with this name already exists');
    const r = await query(
      `INSERT INTO recipe_categories (restaurant_id, name, sort_order)
       VALUES ($1, $2, COALESCE((SELECT MAX(sort_order) + 1 FROM recipe_categories WHERE restaurant_id = $1), 0))
       RETURNING id, name`,
      [restaurantId, name]
    );
    await logActivity(restaurantId, userId, 'CREATE_RECIPE_CATEGORY', `Recipe category "${name}" created`, { entity: 'recipeCategory', changes: [{ field: 'name', from: null, to: name }] });
    res.json({ ok: true, category: { ...r.rows[0], recipeCount: 0 } });
  } catch (e) {
    console.error('createRecipeCategory error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function rename(req, res) {
  const { restaurantId, userId } = req.auth;
  const { categoryId } = req.body;
  const name = String(req.body.name || '').trim();
  if (!categoryId) return err(res, 'VALIDATION_ERROR', 'Missing categoryId');
  if (!name) return err(res, 'VALIDATION_ERROR', 'Category name is required');
  try {
    const cur = await query(`SELECT name FROM recipe_categories WHERE id = $1 AND restaurant_id = $2`, [categoryId, restaurantId]);
    if (!cur.rows.length) return err(res, 'NOT_FOUND', 'Recipe category not found');
    const dup = await query(
      `SELECT 1 FROM recipe_categories WHERE restaurant_id = $1 AND lower(name) = lower($2) AND id <> $3`,
      [restaurantId, name, categoryId]
    );
    if (dup.rows.length) return err(res, 'DUPLICATE', 'A recipe category with this name already exists');
    await query(`UPDATE recipe_categories SET name = $1 WHERE id = $2 AND restaurant_id = $3`, [name, categoryId, restaurantId]);
    await logActivity(restaurantId, userId, 'RENAME_RECIPE_CATEGORY', `Recipe category renamed: "${cur.rows[0].name}" -> "${name}"`, { entity: 'recipeCategory', changes: [{ field: 'name', from: cur.rows[0].name, to: name }] });
    res.json({ ok: true });
  } catch (e) {
    console.error('renameRecipeCategory error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function remove(req, res) {
  const { restaurantId, userId } = req.auth;
  const { categoryId } = req.body;
  if (!categoryId) return err(res, 'VALIDATION_ERROR', 'Missing categoryId');
  try {
    const cur = await query(
      `SELECT c.name, (SELECT COUNT(*)::int FROM recipes r WHERE r.category_id = c.id) AS n
       FROM recipe_categories c WHERE c.id = $1 AND c.restaurant_id = $2`,
      [categoryId, restaurantId]
    );
    if (!cur.rows.length) return err(res, 'NOT_FOUND', 'Recipe category not found');
    const { name, n } = cur.rows[0];
    if (n > 0) {
      return err(res, 'CATEGORY_IN_USE', `"${name}" is used by ${n} recipe${n === 1 ? '' : 's'}. Move or change those recipes first.`);
    }
    await query(`DELETE FROM recipe_categories WHERE id = $1 AND restaurant_id = $2`, [categoryId, restaurantId]);
    await logActivity(restaurantId, userId, 'DELETE_RECIPE_CATEGORY', `Recipe category "${name}" deleted`, { entity: 'recipeCategory', changes: [{ field: 'name', from: name, to: null }] });
    res.json({ ok: true });
  } catch (e) {
    console.error('deleteRecipeCategory error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// Returns true when categoryId is empty or belongs to this restaurant.
async function categoryBelongsToRestaurant(categoryId, restaurantId) {
  if (!categoryId) return true;
  const r = await query(`SELECT 1 FROM recipe_categories WHERE id = $1 AND restaurant_id = $2`, [categoryId, restaurantId]);
  return r.rows.length > 0;
}

module.exports = { list, create, rename, remove, categoryBelongsToRestaurant };
