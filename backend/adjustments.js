'use strict';

// Stock adjustment history and reversal.
const { query, transaction } = require('./database');
const { logActivity } = require('./src/audit/audit.service');
const { parsePeriod, periodTsSql } = require('./src/period');
const rt = require('./src/restaurantTime');

const num = (v) => Math.round(parseFloat(v) * 1e6) / 1e6;

// GET /api/inventory/adjustments?page=&pageSize=
async function list(req, res) {
  try {
    const { restaurantId } = req.auth;
    const pageSize = [10, 25, 50].includes(parseInt(req.query.pageSize, 10)) ? parseInt(req.query.pageSize, 10) : 25;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const tz = await rt.getTimezone(restaurantId);
    const period = parsePeriod(req.query, false, tz);
    const params = [restaurantId];
    const periodWhere = periodTsSql('a.created_at', period, params, tz);
    if (req.query.summary === 'months') {
      const m = await query(
        `SELECT to_char(a.created_at AT TIME ZONE ${rt.sqlTz(tz)}, 'YYYY-MM') AS month, COUNT(*)::int AS changes,
                COUNT(*) FILTER (WHERE a.reversal_of IS NOT NULL)::int AS reversals,
                COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM inventory_adjustment_items x WHERE x.adjustment_id = a.id AND x.reason LIKE 'inventory_count_correction%'))::int AS corrections
         FROM inventory_adjustments a WHERE a.restaurant_id = $1${periodWhere} GROUP BY 1 ORDER BY 1 DESC`, params);
      return res.json({ ok: true, months: m.rows });
    }
    const total = await query(`SELECT COUNT(*)::int AS n FROM inventory_adjustments a WHERE a.restaurant_id = $1${periodWhere}`, params);
    const heads = await query(
      `SELECT a.id, a.created_at AS "createdAt", to_char(a.created_at AT TIME ZONE ${rt.sqlTz(tz)}, 'YYYY-MM-DD') AS day, u.name AS "userName", a.reversed_at AS "reversedAt", ru.name AS "reversedByName",
              a.reversal_note AS "reversalNote", a.reversal_of AS "reversalOf",
              o.created_at AS "originalCreatedAt", ou.name AS "originalUserName"
       FROM inventory_adjustments a
       LEFT JOIN users u ON u.id = a.user_id
       LEFT JOIN users ru ON ru.id = a.reversed_by
       LEFT JOIN inventory_adjustments o ON o.id = a.reversal_of
       LEFT JOIN users ou ON ou.id = o.user_id
       WHERE a.restaurant_id = $1${periodWhere}
       ORDER BY a.created_at DESC, a.id
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params
    );
    const ids = heads.rows.map(h => h.id);
    const items = ids.length ? await query(
      `SELECT ai.adjustment_id AS "adjustmentId", i.name, i.unit, ai.old_quantity::float AS before, ai.new_quantity::float AS after,
              ai.difference::float AS delta, COALESCE(r.display_name, ai.reason) AS reason, ai.note
       FROM inventory_adjustment_items ai
       JOIN items i ON i.id = ai.item_id
       LEFT JOIN inventory_adjustment_reasons r ON r.value = ai.reason
       WHERE ai.adjustment_id = ANY($1::uuid[])
       ORDER BY lower(i.name)`, [ids]) : { rows: [] };
    const by = new Map();
    items.rows.forEach(r => { if (!by.has(r.adjustmentId)) by.set(r.adjustmentId, []); by.get(r.adjustmentId).push(r); });
    res.json({ ok: true, total: total.rows[0].n, page, pageSize,
      adjustments: heads.rows.map(h => ({ ...h, items: by.get(h.id) || [] })) });
  } catch (e) {
    console.error('list adjustments error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// POST /api/inventory/adjustments/:id/reverse { note }
async function reverse(req, res) {
  const { restaurantId, userId } = req.auth;
  const adjId = req.params.id;
  const note = String((req.body && req.body.note) || '').trim();
  try {
    if (note.length < 3) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'A note of at least 3 characters is required.' });
    const warnings = [];
    let logItems;
    let newId;

    await transaction(async (tx) => {
      const head = await tx(`SELECT id, reversed_at, reversal_of FROM inventory_adjustments WHERE id = $1 AND restaurant_id = $2 FOR UPDATE`, [adjId, restaurantId]);
      if (!head.rows.length) throw { code: 'NOT_FOUND', error: 'Adjustment not found.' };
      if (head.rows[0].reversal_of) throw { code: 'IS_REVERSAL', error: 'A reversal cannot be reversed.' };
      if (head.rows[0].reversed_at) throw { code: 'ALREADY_REVERSED', error: 'This adjustment has already been reversed.' };

      const reason = await tx(`SELECT 1 FROM inventory_adjustment_reasons WHERE value = 'reversal' AND is_system = TRUE`);
      if (!reason.rows.length) throw { code: 'SERVER_ERROR', error: 'Reversal reason is not configured.' };

      const items = await tx(
        `SELECT ai.item_id, ai.old_quantity, ai.new_quantity, i.name, i.unit
         FROM inventory_adjustment_items ai JOIN items i ON i.id = ai.item_id
         WHERE ai.adjustment_id = $1 ORDER BY ai.item_id`, [adjId]);
      const ids = items.rows.map(r => r.item_id);
      const stocks = await tx(`SELECT item_id, quantity FROM stocks WHERE restaurant_id = $1 AND item_id = ANY($2::uuid[]) ORDER BY item_id FOR UPDATE`, [restaurantId, ids]);
      const cur = new Map(stocks.rows.map(r => [r.item_id, parseFloat(r.quantity)]));

      newId = require('uuid').v4();
      await tx(`INSERT INTO inventory_adjustments (id, restaurant_id, user_id, reversal_of) VALUES ($1, $2, $3, $4)`, [newId, restaurantId, userId || null, adjId]);

      logItems = [];
      for (const it of items.rows) {
        const opposite = -(parseFloat(it.new_quantity) - parseFloat(it.old_quantity)); // undo by difference, keep later changes
        const before = cur.has(it.item_id) ? cur.get(it.item_id) : 0;
        let after = num(before + opposite);
        if (after < 0) { warnings.push(`${it.name} would be negative (${after}); stock set to 0.`); after = 0; }
        if (cur.has(it.item_id)) {
          await tx(`UPDATE stocks SET quantity = $1, updated_at = NOW() WHERE item_id = $2 AND restaurant_id = $3`, [after, it.item_id, restaurantId]);
        } else {
          await tx(`INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at) VALUES (gen_random_uuid(), $1, $2, $3, NOW())`, [it.item_id, restaurantId, after]);
        }
        await tx(
          `INSERT INTO inventory_adjustment_items (id, adjustment_id, item_id, old_quantity, new_quantity, difference, reason, note)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'reversal', $6)`,
          [newId, it.item_id, before, after, num(after - before), note]);
        logItems.push({ name: it.name, unit: it.unit, before, after, delta: num(after - before) });
      }
      await tx(`UPDATE inventory_adjustments SET reversed_at = NOW(), reversed_by = $2, reversal_note = $3 WHERE id = $1`, [adjId, userId || null, note]);
    });

    await logActivity(restaurantId, userId, 'ADJUSTMENT_REVERSED',
      `Stock adjustment reversed: ${logItems.length} ${logItems.length === 1 ? 'item' : 'items'}`,
      { entity: 'adjustment', entityId: newId, items: logItems, reason: 'reversal', note, extra: { originalAdjustment: adjId, warnings: warnings.join(' ') || undefined } });
    res.json({ ok: true, reversalId: newId, items: logItems, warnings });
  } catch (e) {
    if (e && e.code) return res.json({ ok: false, code: e.code, error: e.error });
    console.error('reverse adjustment error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

module.exports = { list, reverse };
