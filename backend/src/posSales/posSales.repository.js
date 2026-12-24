const { query } = require('../../database');

async function recordSale(restaurantId, provider, productName, quantity, soldAt, externalSaleId) {
  await query(
    `INSERT INTO pos_sales (restaurant_id, provider, product_name, quantity, sold_at, external_sale_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [restaurantId, provider, productName, quantity, soldAt, externalSaleId || null]
  );
}

async function getSummary(restaurantId, fromYmd, toYmd, tz) {
  let sql = `
    SELECT ps.sold_at::date AS sale_date,
           ps.product_name,
           ps.unit,
           SUM(ps.quantity)::numeric AS total_quantity
    FROM pos_sales ps
    LEFT JOIN sales_imports si
      ON si.id = ps.sales_import_id
    WHERE ps.restaurant_id = $1
      AND (si.id IS NULL OR si.status = 'active')
  `;
  const params = [restaurantId];

  // Local midnight of the restaurant's timezone: from the start of `from` up to (not including) the day after `to`.
  const tzp = `$${params.push(tz || 'UTC')}`;
  if (fromYmd) sql += ` AND ps.sold_at >= (($${params.push(fromYmd)}::date)::timestamp AT TIME ZONE ${tzp})`;
  if (toYmd) sql += ` AND ps.sold_at < (($${params.push(toYmd)}::date + 1)::timestamp AT TIME ZONE ${tzp})`;

  sql += `
    GROUP BY ps.sold_at::date, ps.product_name, ps.unit
    ORDER BY sale_date DESC, total_quantity DESC
  `;

  const res = await query(sql, params);

  return res.rows.map(r => ({
    date: r.sale_date,
    product: r.product_name,
    quantity: parseFloat(r.total_quantity),
    unit: r.unit || null
  }));
}

module.exports = { recordSale, getSummary };