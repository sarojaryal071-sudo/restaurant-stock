'use strict';
// Deletes ONE restaurant and every row that belongs to it, in a single transaction, scoped strictly by restaurant_id.
// Used by the declined-request retention cleanup and by "Delete permanently". It discovers the tables itself (every table
// with a restaurant_id column in the current schema), so a table added later is covered without touching this file.
// Platform billing records are never deleted: platform_invoices keeps the restaurant's NAME as plain text (see keepBilling).
const KEEP = new Set(['restaurants', 'platform_invoices', 'platform_expenses', 'platform_audit_log']);

async function tablesWithRestaurantId(tx) {
  const r = await tx(`SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = current_schema() AND c.column_name = 'restaurant_id' ORDER BY c.table_name`);
  return r.rows.map((x) => x.table_name).filter((n) => !KEEP.has(n));
}

// Billing history survives: keep the rows, remember the name, and let go of the foreign key.
async function keepBilling(tx, rid, name) {
  const cols = await tx(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'platform_invoices' AND column_name IN ('restaurant_id','restaurant_name')`);
  const have = new Set(cols.rows.map((c) => c.column_name));
  if (!have.has('restaurant_id')) return 0;
  if (have.has('restaurant_name')) {
    const u = await tx(`UPDATE platform_invoices SET restaurant_name = COALESCE(restaurant_name, $2) WHERE restaurant_id = $1`, [rid, name]);
    await tx(`UPDATE platform_invoices SET restaurant_id = NULL WHERE restaurant_id = $1`, [rid]);
    return u.rowCount;
  }
  return 0;
}

// Counts only (never contents): what the confirm dialog shows and what the audit log can say.
async function countsFor(q, rid) {
  const one = async (sql) => { try { return (await q(sql, [rid])).rows[0].n; } catch (e) { return 0; } };
  return {
    users: await one(`SELECT COUNT(*)::int AS n FROM users WHERE restaurant_id = $1`),
    products: await one(`SELECT COUNT(*)::int AS n FROM items WHERE restaurant_id = $1 AND is_deleted = FALSE`),
    countRecords: await one(`SELECT COUNT(*)::int AS n FROM inventory_adjustments WHERE restaurant_id = $1`),
    salesRows: await one(`SELECT COUNT(*)::int AS n FROM pos_sales WHERE restaurant_id = $1`)
  };
}

// tx(sql, params) from database.transaction(). Returns { deleted: { table: rows }, name }.
async function purge(tx, rid) {
  const rest = await tx(`SELECT id, name FROM restaurants WHERE id = $1`, [rid]);
  if (!rest.rows.length) return { deleted: {}, name: null, missing: true };
  const name = rest.rows[0].name;
  const billing = await keepBilling(tx, rid, name);
  let pending = await tablesWithRestaurantId(tx);
  const deleted = {};
  // A table may be referenced by another one (items <- stocks): try, and retry what hit a foreign key after its children are gone.
  for (let pass = 0; pass < 12 && pending.length; pass++) {
    const next = [];
    for (const t of pending) {
      await tx('SAVEPOINT purge_try');
      try {
        const r = await tx(`DELETE FROM "${t}" WHERE restaurant_id = $1`, [rid]);
        await tx('RELEASE SAVEPOINT purge_try');
        if (r.rowCount) deleted[t] = (deleted[t] || 0) + r.rowCount;
      } catch (e) {
        await tx('ROLLBACK TO SAVEPOINT purge_try');
        if (e.code !== '23503') throw e;
        next.push(t);
      }
    }
    if (next.length === pending.length) { pending = next; break; }   // no progress: something outside restaurant_id still points at these rows
    pending = next;
  }
  if (pending.length) throw new Error('purge could not remove rows still referenced elsewhere: ' + pending.join(', '));
  const r = await tx(`DELETE FROM restaurants WHERE id = $1`, [rid]);
  deleted.restaurants = r.rowCount;
  return { deleted, name, billingKept: billing };
}
module.exports = { purge, countsFor, tablesWithRestaurantId, KEEP };
