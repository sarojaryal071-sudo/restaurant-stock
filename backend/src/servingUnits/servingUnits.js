const { query } = require('../../database');
const { logActivity } = require('../audit/audit.service');

const VOL_UNITS = ['ml', 'cl', 'dl', 'l'];
// Neutral defaults, seeded once per restaurant when its list is empty. Editable and deletable.
const DEFAULTS = ['Glass', 'Bottle', 'Can', 'Shot', 'Piece'];

async function ensureSeeded(restaurantId) {
  const r = await query(`SELECT serving_units_seeded FROM restaurants WHERE id = $1`, [restaurantId]);
  if (!r.rows.length || r.rows[0].serving_units_seeded) return;
  const n = await query(`SELECT COUNT(*)::int AS n FROM serving_units WHERE restaurant_id = $1`, [restaurantId]);
  if (n.rows[0].n === 0) {
    for (let i = 0; i < DEFAULTS.length; i++) {
      await query(`INSERT INTO serving_units (restaurant_id, name, sort_order) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [restaurantId, DEFAULTS[i], i]);
    }
  }
  await query(`UPDATE restaurants SET serving_units_seeded = TRUE WHERE id = $1`, [restaurantId]);
}

const shape = (r) => ({ id: r.id, name: r.name, sizeAmount: r.size_amount === null ? null : Number(r.size_amount), sizeUnit: r.size_unit || null, sortOrder: r.sort_order });

async function listFor(restaurantId) {
  await ensureSeeded(restaurantId);
  const r = await query(`SELECT * FROM serving_units WHERE restaurant_id = $1 ORDER BY sort_order, lower(name)`, [restaurantId]);
  return r.rows.map(shape);
}

function clean(body) {
  const name = String(body.name || '').trim().slice(0, 40);
  if (!name) throw { code: 'VALIDATION_ERROR', error: 'Enter a name for the serving unit.' };
  let amount = null, unit = null;
  if (body.sizeAmount !== null && body.sizeAmount !== undefined && body.sizeAmount !== '') {
    amount = Number(body.sizeAmount);
    unit = String(body.sizeUnit || '').toLowerCase();
    if (!(amount > 0) || !VOL_UNITS.includes(unit)) throw { code: 'VALIDATION_ERROR', error: 'A size needs an amount above 0 and a unit (ml, cl, dl or l).' };
  }
  return { name, amount, unit };
}

// How many sales lines, items and sales names use this unit by name (this restaurant only).
async function usage(restaurantId, name) {
  const r = await query(
    `SELECT (SELECT COUNT(*) FROM pos_sales WHERE restaurant_id = $1 AND (lower(unit) = lower($2) OR lower(serving_name) = lower($2)))::int AS lines,
            (SELECT COUNT(*) FROM items WHERE restaurant_id = $1 AND is_deleted = FALSE AND lower(serving_name) = lower($2))::int AS items,
            (SELECT COUNT(*) FROM sales_product_mappings WHERE restaurant_id = $1 AND (lower(unit) = lower($2) OR lower(serving_name) = lower($2)))::int AS names`,
    [restaurantId, name]);
  return r.rows[0];
}

async function list(req, res) {
  try { res.json({ ok: true, units: await listFor(req.auth.restaurantId) }); }
  catch (e) { res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message }); }
}

async function create(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const c = clean(req.body || {});
    const dup = await query(`SELECT 1 FROM serving_units WHERE restaurant_id = $1 AND lower(name) = lower($2)`, [restaurantId, c.name]);
    if (dup.rows.length) throw { code: 'DUPLICATE', error: 'A serving unit with this name already exists.' };
    const mx = await query(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM serving_units WHERE restaurant_id = $1`, [restaurantId]);
    await ensureSeeded(restaurantId);
    const r = await query(`INSERT INTO serving_units (restaurant_id, name, size_amount, size_unit, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [restaurantId, c.name, c.amount, c.unit, mx.rows[0].n]);
    await logActivity(restaurantId, userId, 'CREATE_SERVING_UNIT', `Serving unit added: ${c.name}`, { entity: 'servingUnit', entityId: r.rows[0].id });
    res.json({ ok: true, unit: shape(r.rows[0]) });
  } catch (e) {
    if (e.code) return res.json({ ok: false, code: e.code, error: e.error });
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function update(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const c = clean(req.body || {});
    const cur = await query(`SELECT * FROM serving_units WHERE id = $1 AND restaurant_id = $2`, [req.params.id, restaurantId]);
    if (!cur.rows.length) throw { code: 'NOT_FOUND', error: 'Serving unit not found.' };
    const dup = await query(`SELECT 1 FROM serving_units WHERE restaurant_id = $1 AND lower(name) = lower($2) AND id <> $3`, [restaurantId, c.name, req.params.id]);
    if (dup.rows.length) throw { code: 'DUPLICATE', error: 'A serving unit with this name already exists.' };
    const sort = Number.isInteger(req.body.sortOrder) ? req.body.sortOrder : cur.rows[0].sort_order;
    const r = await query(`UPDATE serving_units SET name = $1, size_amount = $2, size_unit = $3, sort_order = $4 WHERE id = $5 AND restaurant_id = $6 RETURNING *`,
      [c.name, c.amount, c.unit, sort, req.params.id, restaurantId]);
    await logActivity(restaurantId, userId, 'UPDATE_SERVING_UNIT', `Serving unit updated: ${c.name}`, { entity: 'servingUnit', entityId: req.params.id });
    res.json({ ok: true, unit: shape(r.rows[0]) });
  } catch (e) {
    if (e.code) return res.json({ ok: false, code: e.code, error: e.error });
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function remove(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const cur = await query(`SELECT * FROM serving_units WHERE id = $1 AND restaurant_id = $2`, [req.params.id, restaurantId]);
    if (!cur.rows.length) throw { code: 'NOT_FOUND', error: 'Serving unit not found.' };
    const u = await usage(restaurantId, cur.rows[0].name);
    if (u.lines || u.items || u.names) {
      const parts = [];
      if (u.lines) parts.push(`${u.lines} sales line${u.lines === 1 ? '' : 's'}`);
      if (u.items) parts.push(`${u.items} item${u.items === 1 ? '' : 's'}`);
      if (u.names) parts.push(`${u.names} sales name${u.names === 1 ? '' : 's'}`);
      throw { code: 'IN_USE', error: `"${cur.rows[0].name}" is used by ${parts.join(', ')} and can't be deleted.` };
    }
    await query(`DELETE FROM serving_units WHERE id = $1 AND restaurant_id = $2`, [req.params.id, restaurantId]);
    await logActivity(restaurantId, userId, 'DELETE_SERVING_UNIT', `Serving unit deleted: ${cur.rows[0].name}`, { entity: 'servingUnit', entityId: req.params.id });
    res.json({ ok: true });
  } catch (e) {
    if (e.code) return res.json({ ok: false, code: e.code, error: e.error });
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

module.exports = { list, create, update, remove, listFor, usage, DEFAULTS };
