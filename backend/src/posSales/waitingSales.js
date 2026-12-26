'use strict';

// Waiting sales: sold lines whose product is not set up yet. They never touch
// stock until applied here, through the importer's own deduction routine.

const { query, transaction } = require('../../database');
const importService = require('../posSalesImport/posSalesImport.service');
const importRepo = require('../posSalesImport/posSalesImport.repository');
const { logActivity } = require('../audit/audit.service');
const rt = require('../restaurantTime');

const normName = (n) => importRepo.normalizeSalesName(n);
const isReady = (r) => r.type === 'inventory' || r.type === 'recipe';
const ROLLBACK = { rollbackPreview: true };

async function loadWaitingLines(restaurantId) {
  const tz = await rt.getTimezone(restaurantId);
  const r = await query(
    `SELECT ps.id, ps.product_name, ps.quantity::float AS quantity, ps.unit, ps.waiting_reason, ps.sales_import_id,
            to_char(COALESCE(ps.sales_date, (ps.sold_at AT TIME ZONE ${rt.sqlTz(tz)})::date), 'YYYY-MM-DD') AS sales_date
     FROM pos_sales ps
     JOIN sales_imports si ON si.id = ps.sales_import_id AND si.status = 'active'
     WHERE ps.restaurant_id = $1 AND ps.status = 'waiting'
     ORDER BY ps.sold_at, ps.id`,
    [restaurantId]
  );
  return r.rows;
}

function groupLines(lines) {
  const groups = new Map();
  for (const l of lines) {
    const key = normName(l.product_name);
    if (!groups.has(key)) groups.set(key, { key, productName: l.product_name, lines: [], quantity: 0, units: new Set(), dates: [], importIds: new Set(), reason: l.waiting_reason });
    const g = groups.get(key);
    g.lines.push(l);
    g.quantity += l.quantity;
    if (l.unit) g.units.add(l.unit);
    g.dates.push(l.sales_date);
    g.importIds.add(l.sales_import_id);
  }
  return Array.from(groups.values());
}

async function summarise(restaurantId) {
  const groups = groupLines(await loadWaitingLines(restaurantId));
  const resolved = groups.length
    ? await importService.resolveProductsNow(restaurantId, groups.map(g => ({ name: g.productName, quantity: g.quantity, unit: null })))
    : [];
  const products = groups.map((g, i) => {
    const r = resolved[i];
    const dates = g.dates.filter(Boolean).sort();
    return {
      key: g.key,
      productName: g.productName,
      lines: g.lines.length,
      quantity: Math.round(g.quantity * 1000) / 1000,
      units: Array.from(g.units),
      dateFrom: dates[0] || null,
      dateTo: dates[dates.length - 1] || null,
      importIds: Array.from(g.importIds),
      ready: isReady(r),
      matchedType: isReady(r) ? r.type : null,
      matchedName: isReady(r) ? (r.itemName || r.recipeName) : null,
      reason: isReady(r) ? null : (r.type === 'ambiguous' ? 'Several items or recipes share this name' : 'No item or recipe with this name')
    };
  });
  return { products, total: products.length, ready: products.filter(p => p.ready).length };
}

async function list(req, res) {
  try {
    const s = await summarise(req.auth.restaurantId);
    res.json({ ok: true, ...s });
  } catch (e) {
    console.error('waiting sales error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

// Build the importer-style line for a waiting row from a fresh resolution.
function toImportItem(line, resolution) {
  return resolution.type === 'recipe'
    ? { type: 'recipe', recipeId: resolution.recipeId, sourceProductName: line.product_name, quantitySold: line.quantity }
    : { type: 'inventory', itemId: resolution.itemId, sourceProductName: line.product_name, quantitySold: line.quantity, salesUnit: line.unit || null };
}

// Names -> groups (waiting lines, locked when `lock`) inside a tx.
async function groupsFor(tx, restaurantId, names, lock) {
  const tz = await rt.getTimezone(restaurantId);
  const keys = names.map(normName);
  const rows = await tx(
    `SELECT ps.id, ps.product_name, ps.quantity::float AS quantity, ps.unit, ps.sales_import_id,
            to_char(COALESCE(ps.sales_date, (ps.sold_at AT TIME ZONE ${rt.sqlTz(tz)})::date), 'YYYY-MM-DD') AS sales_date
     FROM pos_sales ps
     JOIN sales_imports si ON si.id = ps.sales_import_id AND si.status = 'active'
     WHERE ps.restaurant_id = $1 AND ps.status = 'waiting'
     ORDER BY ps.sold_at, ps.id
     ${lock ? 'FOR UPDATE OF ps' : ''}`,
    [restaurantId]
  );
  return groupLines(rows.rows.filter(r => keys.includes(normName(r.product_name))));
}

async function newerStockEvents(tx, restaurantId, itemIds, sinceDate) {
  if (!itemIds.length || !sinceDate) return [];
  const tz = await rt.getTimezone(restaurantId);
  const out = [];
  const adj = await tx(
    `SELECT DISTINCT i.name FROM inventory_adjustment_items ai
     JOIN inventory_adjustments a ON a.id = ai.adjustment_id
     JOIN items i ON i.id = ai.item_id
     WHERE a.restaurant_id = $1 AND ai.item_id = ANY($2::uuid[]) AND ${rt.dayOf('a.created_at', tz)} > $3::date
       AND a.reversed_at IS NULL AND a.reversal_of IS NULL`,
    [restaurantId, itemIds, sinceDate]
  );
  adj.rows.forEach(r => out.push({ item: r.name, kind: 'stock count or adjustment' }));
  const intake = await tx(
    `SELECT DISTINCT i.name FROM stock_intake_items ii
     JOIN stock_intakes s ON s.id = ii.intake_id
     JOIN items i ON i.id = ii.item_id
     WHERE s.restaurant_id = $1 AND ii.item_id = ANY($2::uuid[]) AND s.status = 'active'
       AND COALESCE(s.purchase_date, ${rt.dayOf('s.created_at', tz)}) > $3::date`,
    [restaurantId, itemIds, sinceDate]
  );
  intake.rows.forEach(r => out.push({ item: r.name, kind: 'purchase' }));
  return out;
}

// Deduct every line of the groups the importer's way; returns per-product detail.
async function runDeductions(tx, restaurantId, userId, groups, resolutions) {
  const details = [];
  for (const g of groups) {
    const r = resolutions.get(g.key);
    const per = new Map();
    for (const line of g.lines) {
      const out = await importRepo.deductLineTx(tx, line.sales_import_id, restaurantId, userId, toImportItem(line, r));
      line.displayUnit = out.displayUnit;
      line.frozen = out.frozen;
      for (const c of out.changes) {
        const cur = per.get(c.itemId) || { itemId: c.itemId, name: c.name || null, unit: c.unit || null, before: c.before, after: c.after, delta: 0 };
        if (cur.before === undefined) cur.before = c.before;
        cur.after = c.after !== undefined ? c.after : cur.after;
        cur.delta += c.delta;
        per.set(c.itemId, cur);
      }
    }
    details.push({ group: g, resolution: r, items: Array.from(per.values()) });
  }
  // Recipe ingredient changes have no before/after: fill names and stock from the DB.
  const ids = [...new Set(details.flatMap(d => d.items.map(i => i.itemId)))];
  if (ids.length) {
    const rows = await tx(`SELECT i.id, i.name, i.unit, COALESCE(s.quantity, 0)::float AS qty FROM items i LEFT JOIN stocks s ON s.item_id = i.id AND s.restaurant_id = i.restaurant_id WHERE i.id = ANY($1::uuid[])`, [ids]);
    const byId = new Map(rows.rows.map(r => [r.id, r]));
    for (const d of details) for (const i of d.items) {
      const row = byId.get(i.itemId) || {};
      i.name = i.name || row.name; i.unit = i.unit || row.unit;
      if (i.after === undefined) { i.after = row.qty; i.before = row.qty - i.delta; }
    }
  }
  return details;
}

async function resolveGroups(restaurantId, groups) {
  const res = await importService.resolveProductsNow(restaurantId, groups.map(g => ({ name: g.productName, quantity: g.quantity, unit: null })));
  const map = new Map();
  groups.forEach((g, i) => map.set(g.key, res[i]));
  return map;
}

async function preview(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const names = Array.isArray(req.body.names) ? req.body.names.map(String) : [];
    if (!names.length) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Select at least one product.' });
    const products = [];
    try {
      await transaction(async (tx) => {
        const groups = await groupsFor(tx, restaurantId, names, false);
        groups.forEach(g => { g.quantity = g.lines.reduce((a, l) => a + l.quantity, 0); });
        const resolutions = await resolveGroups(restaurantId, groups);
        const ready = groups.filter(g => isReady(resolutions.get(g.key)));
        const details = await runDeductions(tx, restaurantId, userId, ready, resolutions);
        for (const g of groups) {
          const d = details.find(x => x.group === g);
          const r = resolutions.get(g.key);
          const dates = g.dates.filter(Boolean).sort();
          let warnings = [];
          if (d) warnings = await newerStockEvents(tx, restaurantId, d.items.map(i => i.itemId), dates[0]);
          products.push({
            key: g.key, productName: g.productName, quantity: g.quantity, lines: g.lines.length,
            dateFrom: dates[0] || null, dateTo: dates[dates.length - 1] || null,
            ready: !!d, matchedType: d ? r.type : null, matchedName: d ? (r.itemName || r.recipeName) : null,
            reason: d ? null : (r.type === 'ambiguous' ? 'Several items or recipes share this name' : 'No item or recipe with this name'),
            items: d ? d.items.map(i => ({ name: i.name, unit: i.unit, before: i.before, after: i.after, delta: i.delta })) : [],
            warnings
          });
        }
        throw ROLLBACK; // preview only: never keep the deductions
      });
    } catch (e) { if (e !== ROLLBACK) throw e; }
    res.json({ ok: true, products });
  } catch (e) {
    if (e && e.code) return res.json({ ok: false, code: e.code, error: e.error });
    console.error('waiting preview error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

async function apply(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const decisions = Array.isArray(req.body.decisions) ? req.body.decisions : [];
    const valid = decisions.filter(d => d && typeof d.name === 'string' && ['apply', 'skip', 'discard'].includes(d.action));
    if (!valid.length) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Nothing selected.' });
    const logs = [];
    const result = { applied: 0, skipped: 0, discarded: 0, lines: 0 };

    await transaction(async (tx) => {
      const groups = await groupsFor(tx, restaurantId, valid.map(d => d.name), true); // rows locked, status re-checked
      const actionOf = new Map(valid.map(d => [normName(d.name), d.action]));
      for (const g of groups) g.quantity = g.lines.reduce((a, l) => a + l.quantity, 0);
      const toApply = groups.filter(g => actionOf.get(g.key) === 'apply');
      const resolutions = toApply.length ? await resolveGroups(restaurantId, toApply) : new Map();
      for (const g of toApply) {
        if (!isReady(resolutions.get(g.key))) {
          throw { code: 'NOT_READY', error: `"${g.productName}" is not set up yet, so it cannot be applied.` };
        }
      }
      const details = await runDeductions(tx, restaurantId, userId, toApply, resolutions);
      for (const d of details) {
        for (const line of d.group.lines) {
          // The line is frozen at this moment: what it was applied to is stored on it for good.
          await tx(`UPDATE pos_sales SET status = 'applied', stock_applied_at = NOW(), resolved_by = $2, unit = COALESCE($3, unit), waiting_reason = NULL,
                           resolved_type = $4, resolved_item_id = $5, resolved_recipe_id = $6, resolved_name = $7, serving_amount = $8, serving_unit = $9, serving_name = $10
                    WHERE id = $1 AND status = 'waiting'`, [line.id, userId, line.displayUnit || null, ...importRepo.frozenParams(line.frozen)]);
        }
        result.applied += d.group.lines.length;
        logs.push({ action: 'WAITING_SALES_APPLIED', text: `Waiting sales applied: "${d.group.productName}" x${d.group.quantity}`,
          meta: { entity: 'waitingSales', items: d.items.map(i => ({ name: i.name, unit: i.unit, before: i.before, after: i.after, delta: i.delta })), extra: { product: d.group.productName, quantity: d.group.quantity, lines: d.group.lines.length } } });
      }
      for (const g of groups) {
        const a = actionOf.get(g.key);
        if (a !== 'skip' && a !== 'discard') continue;
        const status = a === 'skip' ? 'skipped' : 'discarded';
        for (const line of g.lines) {
          await tx(`UPDATE pos_sales SET status = $2, resolved_by = $3 WHERE id = $1 AND status = 'waiting'`, [line.id, status, userId]);
        }
        result[status] += g.lines.length;
        logs.push({ action: a === 'skip' ? 'WAITING_SALES_SKIPPED' : 'WAITING_SALES_DISCARDED',
          text: `Waiting sales ${status}: "${g.productName}" x${g.quantity}`,
          meta: { entity: 'waitingSales', extra: { product: g.productName, quantity: g.quantity, lines: g.lines.length } } });
      }
      result.lines = result.applied + result.skipped + result.discarded;
    });

    for (const l of logs) await logActivity(restaurantId, userId, l.action, l.text, l.meta);
    res.json({ ok: true, ...result });
  } catch (e) {
    if (e && e.code) return res.json({ ok: false, code: e.code, error: e.error });
    console.error('waiting apply error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
  }
}

module.exports = { list, preview, apply, summarise };
