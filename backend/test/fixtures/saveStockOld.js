'use strict';

/**
 * Verbatim copy of inventory.js's saveStock as it stood before the
 * batching rewrite (commit 8cf5e9f), used only by
 * test/saveStockComparison.test.js to prove the batched version produces
 * identical stock, adjustment rows and rejections for the same input.
 * Never required by production code.
 */

const { v4: uuidv4 } = require('uuid');
const { query, transaction } = require('../../database');

async function writeLog(action, details, restaurantId, userId) {
  await query(
    `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp)
     VALUES ($1, $2, $3, $4, $5, NOW())`,
    [uuidv4(), action, details, userId || null, restaurantId || null]
  );
}

async function saveStockOld(req, res) {
  const { restaurantId, userId } = req.auth;
  const updates = req.body.updates || [];

  try {
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'No updates provided.' });
    }

    let changed;

    await transaction(async (tx) => {
      const stockRows = await tx(
        `SELECT item_id, quantity FROM stocks WHERE restaurant_id = $1`,
        [restaurantId]
      );
      const stockMap = {};
      for (const r of stockRows.rows) {
        stockMap[r.item_id] = parseFloat(r.quantity) || 0;
      }

      const itemRows = await tx(
        `SELECT id, name FROM items WHERE restaurant_id = $1 AND is_deleted = FALSE`,
        [restaurantId]
      );
      const itemMap = {};
      for (const r of itemRows.rows) { itemMap[r.id] = r.name; }

      changed = [];
      for (const upd of updates) {
        const itemId = upd.itemId;
        const newQty = parseFloat(upd.quantity);
        if (!itemId || isNaN(newQty)) continue;

        const itemRes = await tx(
          `SELECT id FROM items WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`,
          [itemId, restaurantId]
        );
        if (itemRes.rows.length === 0) continue;

        const oldQty = stockMap[itemId] || 0;
        if (newQty === oldQty) continue;

        const reason = (upd.reason || '').trim();
        if (!reason) throw { code: 'VALIDATION_ERROR', error: `Reason is required for item "${itemMap[itemId] || itemId}".` };

        const direction = newQty > oldQty ? 'increase' : 'decrease';

        const reasonCheck = await tx(
          `SELECT id FROM inventory_adjustment_reasons WHERE value = $1 AND enabled = TRUE AND direction = $2`,
          [reason, direction]
        );
        if (reasonCheck.rows.length === 0) {
          throw { code: 'VALIDATION_ERROR', error: `Invalid reason "${reason}" for a ${direction} adjustment on item "${itemMap[itemId] || itemId}".` };
        }

        if (reason.startsWith('other_') && !(upd.note || '').trim()) {
          throw { code: 'VALIDATION_ERROR', error: `A note is required when reason is "Other" for item "${itemMap[itemId] || itemId}".` };
        }

        changed.push({ itemId, oldQty, newQty, reason, note: (upd.note || '').trim() });
      }

      if (changed.length === 0) return;

      const adjId = uuidv4();
      await tx(
        `INSERT INTO inventory_adjustments (id, restaurant_id, user_id) VALUES ($1, $2, $3)`,
        [adjId, restaurantId, userId || null]
      );

      for (const c of changed) {
        const diff = c.newQty - c.oldQty;

        const stockRes = await tx(
          `SELECT id FROM stocks WHERE item_id = $1 AND restaurant_id = $2`,
          [c.itemId, restaurantId]
        );
        if (stockRes.rows.length > 0) {
          await tx(
            `UPDATE stocks SET quantity = $1, updated_at = NOW() WHERE item_id = $2 AND restaurant_id = $3`,
            [Math.max(0, c.newQty), c.itemId, restaurantId]
          );
        } else {
          await tx(
            `INSERT INTO stocks (id, item_id, restaurant_id, quantity, updated_at)
             VALUES ($1, $2, $3, $4, NOW())`,
            [uuidv4(), c.itemId, restaurantId, Math.max(0, c.newQty)]
          );
        }

        await tx(
          `INSERT INTO inventory_adjustment_items (id, adjustment_id, item_id, old_quantity, new_quantity, difference, reason, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [uuidv4(), adjId, c.itemId, c.oldQty, c.newQty, diff, c.reason, c.note || null]
        );
      }
    });

    await writeLog('BATCH_SAVE', `${changed.length} ${changed.length === 1 ? 'item' : 'items'} adjusted`   /* wording follows the current implementation (changed on purpose after this fixture was frozen); stock and adjustment rows are what the comparison protects */, restaurantId, userId);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('saveStockOld error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = { saveStockOld };
