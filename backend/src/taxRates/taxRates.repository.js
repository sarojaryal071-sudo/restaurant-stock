const { query } = require('../../database');
const { v4: uuidv4 } = require('uuid');

async function listTaxRates(restaurantId) {
  const res = await query(
    `SELECT t.id, t.name, t.percent,
            COUNT(c.id) FILTER (WHERE c.is_deleted = FALSE) AS category_count
     FROM tax_rates t
     LEFT JOIN categories c ON c.tax_rate_id = t.id
     WHERE t.restaurant_id = $1
     GROUP BY t.id
     ORDER BY t.name ASC`,
    [restaurantId]
  );
  return res.rows;
}

async function getTaxRateById(id, restaurantId) {
  const res = await query(
    `SELECT id, name, percent FROM tax_rates WHERE id = $1 AND restaurant_id = $2`,
    [id, restaurantId]
  );
  return res.rows[0] || null;
}

async function findByName(restaurantId, name, excludeId) {
  const res = await query(
    `SELECT id FROM tax_rates WHERE restaurant_id = $1 AND LOWER(name) = LOWER($2) AND id != COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [restaurantId, name, excludeId || null]
  );
  return res.rows[0] || null;
}

async function createTaxRate(restaurantId, name, percent) {
  const id = uuidv4();
  await query(
    `INSERT INTO tax_rates (id, restaurant_id, name, percent) VALUES ($1, $2, $3, $4)`,
    [id, restaurantId, name, percent]
  );
  return getTaxRateById(id, restaurantId);
}

async function updateTaxRate(id, restaurantId, fields) {
  const allowedFields = ['name', 'percent'];
  const sets = [];
  const values = [id, restaurantId];
  let idx = 3;
  for (const field of allowedFields) {
    if (fields[field] !== undefined) {
      sets.push(`${field} = $${idx++}`);
      values.push(fields[field]);
    }
  }
  if (sets.length === 0) return getTaxRateById(id, restaurantId);
  await query(
    `UPDATE tax_rates SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND restaurant_id = $2`,
    values
  );
  return getTaxRateById(id, restaurantId);
}

async function deleteTaxRate(id, restaurantId) {
  await query(`DELETE FROM tax_rates WHERE id = $1 AND restaurant_id = $2`, [id, restaurantId]);
}

async function listCategoriesUsingRate(id, restaurantId) {
  const res = await query(
    `SELECT id, name FROM categories WHERE tax_rate_id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`,
    [id, restaurantId]
  );
  return res.rows;
}

async function listCategoriesMissingRate(restaurantId) {
  const res = await query(
    `SELECT id, name FROM categories WHERE restaurant_id = $1 AND is_deleted = FALSE AND tax_rate_id IS NULL ORDER BY sort_order, name`,
    [restaurantId]
  );
  return res.rows;
}

module.exports = {
  listTaxRates,
  getTaxRateById,
  findByName,
  createTaxRate,
  updateTaxRate,
  deleteTaxRate,
  listCategoriesUsingRate,
  listCategoriesMissingRate
};
