const { query, transaction } = require('../../database');
const { v4: uuidv4 } = require('uuid');
const { periodSql } = require('../period');

async function createIntake(restaurantId, userId, items, purchaseDate = null) {
  const intakeId = uuidv4();
  await transaction(async (tx) => {
    await tx(
      `INSERT INTO stock_intakes (id, restaurant_id, user_id, purchase_date)
       VALUES ($1, $2, $3, $4)`,
      [intakeId, restaurantId, userId || null, purchaseDate || null]
    );
    for (const item of items) {
      await tx(
        `INSERT INTO stock_intake_items (id, intake_id, item_id, quantity_added, package_id, quantity_purchased, units_per_package_at_time)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [uuidv4(), intakeId, item.itemId, item.quantityAdded, item.packageId || null, item.quantityPurchased, item.unitsPerPackageAtTime]
      );
      await tx(
        `UPDATE stocks SET quantity = quantity + $1, updated_at = NOW() WHERE item_id = $2 AND restaurant_id = $3`,
        [item.quantityAdded, item.itemId, restaurantId]
      );
    }
  });
  return intakeId;
}

// A purchase belongs to the day it was made (purchase_date), else the day it was entered (restaurant timezone).
const rt = require('../restaurantTime');
const intakeDay = (tz) => `COALESCE(si.purchase_date, ${rt.dayOf('si.created_at', tz)})`;

// One row per month: number of purchases (cancelled ones counted separately).
async function summariseIntakes(restaurantId, period) {
  const INTAKE_DAY = intakeDay(await rt.getTimezone(restaurantId));
  const params = [restaurantId];
  const r = await query(
    `SELECT to_char(${INTAKE_DAY}, 'YYYY-MM') AS month, COUNT(*)::int AS purchases,
            COUNT(*) FILTER (WHERE si.status = 'cancelled')::int AS cancelled
     FROM stock_intakes si WHERE si.restaurant_id = $1${periodSql(INTAKE_DAY, period, params)}
     GROUP BY 1 ORDER BY 1 DESC`, params);
  return r.rows;
}

async function listIntakes(restaurantId, start, end, period) {
  const INTAKE_DAY = intakeDay(await rt.getTimezone(restaurantId));
  let sql =     `SELECT si.id, si.intake_type, si.created_at, to_char(si.purchase_date, 'YYYY-MM-DD') AS purchase_date,
            si.status, si.cancelled_at,
            sii.item_id, i.name AS item_name, sii.quantity_added,
            sii.package_id, sii.quantity_purchased, sii.units_per_package_at_time,
            ip.package_unit
     FROM stock_intakes si
     JOIN stock_intake_items sii ON si.id = sii.intake_id
     JOIN items i ON sii.item_id = i.id
     LEFT JOIN item_packages ip ON sii.package_id = ip.id
     WHERE si.restaurant_id = $1`;
  const params = [restaurantId];
  if (period) sql += periodSql(INTAKE_DAY, period, params);
  if (start) { sql += ` AND si.created_at >= $${params.push(start)}`; }
  if (end)   { sql += ` AND si.created_at <= $${params.push(end)}`; }
  sql += ` ORDER BY si.created_at DESC`;
  const res = await query(sql, params);
  // Group by intake
  const map = new Map();
  for (const row of res.rows) {
    if (!map.has(row.id)) {
      map.set(row.id, {
        id: row.id,
        intakeType: row.intake_type,
        createdAt: row.created_at,
        purchaseDate: row.purchase_date || null,
        status: row.status || 'active',
        cancelledAt: row.cancelled_at || null,
        items: []
      });
    }
    map.get(row.id).items.push({
      itemId: row.item_id,
      itemName: row.item_name,
      quantityAdded: parseFloat(row.quantity_added),
      packageId: row.package_id,
      packageUnit: row.package_unit || null,
      quantityPurchased: row.quantity_purchased ? parseFloat(row.quantity_purchased) : null,
      unitsPerPackageAtTime: row.units_per_package_at_time ? parseFloat(row.units_per_package_at_time) : null
    });
  }
  return Array.from(map.values());
}

module.exports = { createIntake, listIntakes, summariseIntakes };