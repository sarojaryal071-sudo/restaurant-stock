const repository = require('./posSalesImport.repository');
const salesResolver = require('../sales/salesResolver.service');
const { v4: uuidv4 } = require('uuid');
const { query, transaction } = require('../../database');
const { readSheet } = require('read-excel-file/node');
const { unzipSync } = require('fflate');
const path = require('path');
const { detectPeriod, isValidDateString } = require('./salesPeriod');
const { logActivity } = require('../audit/audit.service');
const settingsService = require('../settings/settings.service');
const fp = require('./fingerprint');
const nameMatcher = require('./nameMatcher');

/**
 * Normalize a header value for safe column-name matching.
 */
function normalizeHeader(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Find the first matching column index for a set of accepted header names.
 */
function findColumnIndex(header, candidates) {
  for (let i = 0; i < header.length; i++) {
    const normalized = normalizeHeader(header[i]);

    if (candidates.includes(normalized)) {
      return i;
    }
  }

  return -1;
}

/**
 * Validate and map one row of sales-file data.
 */
function readRow(row, productIdx, saleIdx) {
  const rawProduct = String(row[productIdx] || '').trim();
  const rawSale = String(row[saleIdx] || '').trim();

  if (!rawProduct && !rawSale) {
    return null;
  }

  if (!rawProduct) {
    return null;
  }

  const quantity = parseFloat(rawSale);

  if (isNaN(quantity) || quantity <= 0) {
    throw {
      code: 'INVALID_SALES_FILE',
      error: `Sale must be a valid positive number for product "${rawProduct}".`
    };
  }

  return {
    productName: rawProduct,
    quantity
  };
}

/**
 * Parse CSV content into row arrays.
 */
function parseCSVContent(buffer) {
  const text = buffer.toString('utf-8').trim();

  if (!text) {
    throw { code: 'INVALID_SALES_FILE', error: 'Sales file is empty.' };
  }

  return text.split(/\r?\n/).map(line => line.split(','));
}

const XLSX_MAX_ROWS = 20000, XLSX_MAX_COLS = 100, XLSX_MAX_UNPACKED = 30 * 1024 * 1024, XLSX_MAX_PARTS = 300;
const invalidXlsx = (msg) => ({ code: 'INVALID_SALES_FILE', error: msg || 'This Excel file could not be read. Export it again as .xlsx or use CSV.' });

// Look inside the zip WITHOUT inflating anything: refuse macro/binary parts, absurd part counts and declared sizes.
function guardWorkbook(buffer) {
  let total = 0, count = 0, bad = null;
  try {
    unzipSync(buffer, { filter: (f) => { count++; total += f.originalSize; if (/(^|\/)vbaProject\.bin$|\.(exe|dll|bin|ocx)$|oleObject|activeX|externalLinks/i.test(f.name)) bad = f.name; return false; } });
  } catch (e) { throw invalidXlsx(); }
  if (bad) throw invalidXlsx('This workbook contains macros or embedded objects, which are not accepted. Save a plain .xlsx or use CSV.');
  if (count > XLSX_MAX_PARTS || total > XLSX_MAX_UNPACKED) throw invalidXlsx('This Excel file is too large when unpacked.');
}

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Parse XLSX content into row arrays (first sheet only). Cells become text; date cells also record their real calendar day.
 */
async function parseXlsxContent(buffer) {
  guardWorkbook(buffer);
  let data;
  try { data = await readSheet(buffer); } catch (e) { throw invalidXlsx(); }
  if (!Array.isArray(data)) throw invalidXlsx();
  if (data.length > XLSX_MAX_ROWS) throw invalidXlsx(`This file has more than ${XLSX_MAX_ROWS} rows. Split it into smaller files.`);
  const dateCells = new Map();
  const rows = data.map((row, r) => (Array.isArray(row) ? row : []).slice(0, XLSX_MAX_COLS).map((v, c) => {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) {
      if (isNaN(v.getTime())) return '';
      const y = v.getUTCFullYear(), m = v.getUTCMonth() + 1, d = v.getUTCDate();
      if (!dateCells.has(r)) dateCells.set(r, []);
      dateCells.get(r).push({ col: c, iso: `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}` });
      return `${m}/${d}/${y}`;
    }
    return String(v).slice(0, 1000);
  }));
  if (!rows.length) throw { code: 'INVALID_SALES_FILE', error: 'Sales file does not contain any sheets.' };
  rows.dateCells = dateCells;
  return rows;
}

/**
 * The period's start/end from the date cells under the "Period:" columns,
 * never the "Generated" column. Returns { from, to } or null.
 */
function periodFromDateCells(headerRow, cells) {
  if (!headerRow || !cells || !cells.length) return null;
  const norm = (c) => normalizeHeader(String(c == null ? '' : c));
  const periodCol = headerRow.findIndex(c => norm(c).startsWith('period'));
  const generatedCol = headerRow.findIndex(c => norm(c).startsWith('generated'));
  let usable = cells.slice().sort((a, b) => a.col - b.col);
  if (periodCol !== -1) usable = usable.filter(x => x.col >= periodCol);
  if (generatedCol !== -1) usable = usable.filter(x => x.col < generatedCol);
  usable = usable.slice(0, 2); // never the third or later date cell
  if (!usable.length) return null;
  const days = usable.map(x => x.iso).sort();
  return { from: days[0], to: days[days.length - 1] };
}

/**
 * Parse the uploaded sales file into normalized sales rows.
 */
async function parseSalesFile(file) {
  const { buffer, originalname = '', mimetype = '' } = file || {};

  if (!buffer) {
    throw { code: 'INVALID_SALES_FILE', error: 'Sales file is empty.' };
  }

  const extension = path.extname(originalname).toLowerCase();
  const isCsv = extension === '.csv' || mimetype === 'text/csv';
  const isXlsx =
    extension === '.xlsx' ||
    mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  if (!isCsv && !isXlsx) {
    throw {
      code: 'UNSUPPORTED_FILE_TYPE',
      error: 'Only CSV and XLSX sales reports are supported.'
    };
  }

  const rows = isXlsx ? await parseXlsxContent(buffer) : parseCSVContent(buffer);

  if (!rows.length) {
    throw { code: 'INVALID_SALES_FILE', error: 'Sales file is empty.' };
  }

  const header = rows[0].map(normalizeHeader);

  const productIdx = findColumnIndex(header, ['product name', 'product']);
  const saleIdx = findColumnIndex(header, ['sale', 'quantity']);
  const unitIdx = findColumnIndex(header, ['unit']);

  if (productIdx === -1 || saleIdx === -1) {
    throw {
      code: 'INVALID_SALES_FILE',
      error: 'Sales file must contain Product Name and Sale columns.'
    };
  }

  const sales = [];
  const metaTexts = [];
  let periodHeaderRow = null;
  let xlsxPeriod = null;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const product = String(row[productIdx] || '').trim();
    const saleText = String(row[saleIdx] || '').trim();

    if (!product && !saleText) continue;
    if (!product) continue;

    const normalizedProduct = normalizeHeader(product);
    const dateLike = /^\d{1,2}\/\d{1,2}\/\d{2,4}( \d{1,2}:\d{2})?$/.test(product.trim());

    const isMetadata =
      normalizedProduct === 'total' ||
      normalizedProduct === 'grand total' ||
      normalizedProduct === 'period:' ||
      normalizedProduct.startsWith('period:') ||
      normalizedProduct.startsWith('generated') ||
      normalizedProduct.startsWith('date:') ||
      normalizedProduct.startsWith('page') ||
      normalizedProduct === 'report' ||
      dateLike;

    if (isMetadata) {
      if (normalizedProduct.startsWith('period')) periodHeaderRow = row;
      // xlsx: the row after "Period:" holds real date cells; read those directly.
      if (isXlsx && dateLike && !xlsxPeriod && rows.dateCells) {
        const p = periodFromDateCells(periodHeaderRow, rows.dateCells.get(i));
        if (p) { xlsxPeriod = p; continue; }
      }
      // Period/date lines carry the report's dates ("Generated" is when the
      // file was exported, not what it covers, so it is not used).
      if (!normalizedProduct.startsWith('generated') && !normalizedProduct.startsWith('page')) {
        metaTexts.push(row.map(c => String(c == null ? '' : c)).join(' '));
      }
      continue;
    }

    const quantity = parseFloat(saleText);

    if (isNaN(quantity) || quantity <= 0) {
      throw {
        code: 'INVALID_SALES_FILE',
        error: `Sale must be a valid positive number for product "${product}".`
      };
    }

    const unit = unitIdx !== -1 && row[unitIdx]
      ? String(row[unitIdx]).trim()
      : undefined;

    sales.push({
      productName: product,
      quantity,
      unit: unit || undefined
    });
  }

  if (sales.length === 0) {
    throw { code: 'INVALID_SALES_FILE', error: 'No valid sales rows found.' };
  }

  // Aggregate duplicate product names, preserving any unit when consistent.
  const aggregated = new Map();

  for (const sale of sales) {
    const key = `${sale.productName}||${sale.unit || ''}`;

    if (!aggregated.has(key)) {
      aggregated.set(key, {
        productName: sale.productName,
        quantity: 0,
        unit: sale.unit
      });
    }

    aggregated.get(key).quantity += sale.quantity;
  }

  const result = Array.from(aggregated.values());
  result.metaTexts = metaTexts;
  result.xlsxPeriod = xlsxPeriod;
  return result;
}

async function getItemDetails(restaurantId, itemId) {
  const res = await query(
    `SELECT id, name
     FROM items
     WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`,
    [itemId, restaurantId]
  );

  return res.rows[0] || null;
}

async function getRecipeDetails(restaurantId, recipeId) {
  const res = await query(
    `SELECT id, name
     FROM recipes
     WHERE id = $1 AND restaurant_id = $2 AND kind = 'drink'`,
    [recipeId, restaurantId]
  );

  return res.rows[0] || null;
}

/**
 * Bulk-load every item/recipe a set of POS product names could resolve
 * to, in a small constant number of queries, instead of the previous
 * per-row `getItemDetails`/`getRecipeDetails`/`resolveSalesProduct` calls
 * (an N+1 pattern: 1-3 sequential DB round trips per unique product name
 * in the report). Returns Maps so resolution can happen entirely in
 * memory afterwards. Reproduces salesResolver.resolveSalesProduct's exact
 * ambiguity semantics (2+ items or recipes sharing a name -> ambiguous)
 * without re-querying per name - duplicate item names are handled the
 * same way, just resolved from an already-fetched result set instead of
 * a fresh query.
 */
async function bulkResolveSalesProducts(restaurantId, mappings, productNames) {
  const mappedItemIds = new Set();
  const mappedRecipeIds = new Set();
  const unmappedNames = new Set();

  for (const name of productNames) {
    const mapping = mappings[repository.normalizeSalesName(name)] || null;
    if (mapping && mapping.itemId) {
      mappedItemIds.add(mapping.itemId);
    } else if (mapping && mapping.recipeId) {
      mappedRecipeIds.add(mapping.recipeId);
    } else {
      // No mapping, or a mapping with neither itemId nor recipeId set -
      // both fall through to name-based resolution, same as before.
      unmappedNames.add(salesResolver.normalizeName(name));
    }
  }

  const itemsById = new Map();
  const recipesById = new Map();
  const itemsByName = new Map();
  const recipesByName = new Map();

  if (mappedItemIds.size > 0) {
    const res = await query(
      `SELECT id, name, unit, volume, volume_unit, sales_volume, sales_volume_unit FROM items
       WHERE restaurant_id = $1 AND is_deleted = FALSE AND id = ANY($2::uuid[])`,
      [restaurantId, Array.from(mappedItemIds)]
    );
    for (const row of res.rows) itemsById.set(row.id, row);
  }

  if (mappedRecipeIds.size > 0) {
    const res = await query(
      `SELECT id, name FROM recipes
       WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
      [restaurantId, Array.from(mappedRecipeIds)]
    );
    for (const row of res.rows) recipesById.set(row.id, row);
  }

  if (unmappedNames.size > 0) {
    const names = Array.from(unmappedNames);

    const itemRes = await query(
      `SELECT id, name FROM items
       WHERE restaurant_id = $1 AND is_deleted = FALSE AND LOWER(name) = ANY($2::text[])`,
      [restaurantId, names]
    );
    for (const row of itemRes.rows) {
      const key = salesResolver.normalizeName(row.name);
      if (!itemsByName.has(key)) itemsByName.set(key, []);
      itemsByName.get(key).push(row);
    }

    const recipeRes = await query(
      `SELECT id, name FROM recipes
       WHERE restaurant_id = $1 AND kind = 'drink' AND LOWER(name) = ANY($2::text[])`,
      [restaurantId, names]
    );
    for (const row of recipeRes.rows) {
      const key = salesResolver.normalizeName(row.name);
      if (!recipesByName.has(key)) recipesByName.set(key, []);
      recipesByName.get(key).push(row);
    }
  }

  return { itemsById, recipesById, itemsByName, recipesByName };
}

/**
 * Resolve one already-parsed sale (in memory, no DB access) using the
 * Maps built by bulkResolveSalesProducts. Mirrors the per-row branching
 * previewSales used to do inline, just without any awaited query.
 */
function resolveSaleFromMaps(sourceProductName, quantitySold, salesUnit, mapping, maps) {
  if (mapping) {
    const mappedUnit = salesUnit || mapping.unit || null;

    if (mapping.itemId) {
      const item = maps.itemsById.get(mapping.itemId) || null;

      // A "Sales report names" row (Edit Item) - this preview estimate
      // mirrors applyImport's own computeSaleDeduction exactly, but is
      // display-only; the apply step always re-derives it itself from
      // the database, never from this preview.
      if (item && mapping.isSalesName) {
        const { stockReduction, error } = repository.computeSaleDeduction(
          quantitySold,
          mapping.salesVolume,
          mapping.salesVolumeUnit,
          item
        );

        return {
          sourceProductName,
          itemId: item.id,
          itemName: item.name,
          recipeId: null,
          recipeName: null,
          quantitySold,
          unit: mapping.salesVolumeUnit || item.unit,
          salesVolume: mapping.salesVolume,
          stockReduction,
          type: stockReduction !== null ? 'inventory' : 'needs_attention',
          matched: stockReduction !== null,
          error: error || null
        };
      }

      return {
        sourceProductName,
        itemId: item ? item.id : null,
        itemName: item ? item.name : null,
        recipeId: null,
        recipeName: null,
        quantitySold,
        unit: item ? mappedUnit : null,
        type: item ? 'inventory' : 'unresolved',
        matched: !!item
      };
    }

    if (mapping.recipeId) {
      const recipe = maps.recipesById.get(mapping.recipeId) || null;
      return {
        sourceProductName,
        itemId: null,
        itemName: null,
        recipeId: mapping.recipeId,
        recipeName: recipe ? recipe.name : null,
        quantitySold,
        unit: null,
        type: recipe ? 'recipe' : 'unresolved',
        matched: !!recipe
      };
    }

    // If mapping exists but has neither itemId nor recipeId, fall through
    // to normal name resolution.
  }

  const key = salesResolver.normalizeName(sourceProductName);
  const itemMatches = maps.itemsByName.get(key) || [];
  const recipeMatches = maps.recipesByName.get(key) || [];

  if (itemMatches.length > 1 || recipeMatches.length > 1 || (itemMatches.length && recipeMatches.length)) {
    return {
      sourceProductName,
      itemId: null,
      itemName: null,
      recipeId: null,
      recipeName: null,
      quantitySold,
      unit: salesUnit,
      type: 'ambiguous',
      matched: false
    };
  }

  if (itemMatches.length === 1) {
    return {
      sourceProductName,
      itemId: itemMatches[0].id,
      itemName: itemMatches[0].name,
      recipeId: null,
      recipeName: null,
      quantitySold,
      unit: salesUnit,
      type: 'inventory',
      matched: true
    };
  }

  if (recipeMatches.length === 1) {
    return {
      sourceProductName,
      itemId: null,
      itemName: null,
      recipeId: recipeMatches[0].id,
      recipeName: recipeMatches[0].name,
      quantitySold,
      unit: null,
      type: 'recipe',
      matched: true
    };
  }

  return {
    sourceProductName,
    itemId: null,
    itemName: null,
    recipeId: null,
    recipeName: null,
    quantitySold,
    unit: salesUnit,
    type: 'unresolved',
    matched: false
  };
}

/**
 * Build preview items by resolving Product Name against inventory/recipes.
 * This function is read-only and has NO side effects.
 *
 * Resolution is bulk-loaded once for every unique product name in the
 * file (see bulkResolveSalesProducts), then applied in memory per row -
 * a small constant number of DB queries regardless of file size, instead
 * of the previous 1-3 sequential queries per unique product name.
 */
// One log line per request: total ms and the slowest step (no content, no secrets).
function makeTimer(label) {
  const t0 = Date.now();
  const steps = [];
  return {
    async step(name, fn) {
      const s = Date.now();
      try { return await fn(); } finally { steps.push([name, Date.now() - s]); }
    },
    done() {
      const slow = steps.slice().sort((a, b) => b[1] - a[1])[0];
      console.log(`[timing] ${label} total=${Date.now() - t0}ms slowest=${slow ? slow[0] + ':' + slow[1] + 'ms' : 'n/a'}`);
    }
  };
}

// Second chance for names the exact lookup could not place: same words in another order, a size written in
// the name, or suggestions for the user to confirm. Mutates the resolutions in place.
async function applyNameMatcher(restaurantId, resolutions) {
  const todo = resolutions.filter(r => !r.matched && (r.type === 'unresolved' || r.type === 'ambiguous'));
  if (!todo.length) return resolutions;
  const [catalog, opts] = await Promise.all([repository.loadMatchCatalog(restaurantId), repository.getMatchSettings(restaurantId)]);
  for (const r of todo) {
    const m = nameMatcher.match(r.sourceProductName, catalog, opts);
    r.parsedSize = m.size;
    if (m.status === 'matched') {
      Object.assign(r, { matched: true, autoMatched: true, matchedVia: m.via, newSize: !!m.newSize, type: m.type === 'item' ? 'inventory' : 'recipe' });
      if (m.type === 'item') {
        Object.assign(r, { itemId: m.itemId, itemName: m.name, recipeId: null, recipeName: null });
        if (m.servingSize) { r.unit = m.servingSize.unit; r.salesVolume = m.servingSize.amount; }
      } else {
        Object.assign(r, { recipeId: m.recipeId, recipeName: m.name, itemId: null, itemName: null, unit: null });
      }
    } else if (m.status === 'ambiguous') {
      r.type = 'ambiguous'; r.candidates = m.candidates;
    } else {
      r.suggestions = m.suggestions;
    }
  }
  return resolutions;
}

async function previewSales(restaurantId, file) {
  const tm = makeTimer('sales-preview');
  try {
    return await previewSalesTimed(restaurantId, file, tm);
  } finally {
    tm.done();
  }
}

async function previewSalesTimed(restaurantId, file, tm) {
  const parsed = await tm.step('parse', async () => await parseSalesFile(file));
  const fileHash = repository.computeFileHash(file.buffer);
  const mappings = await tm.step('getMappings', () => repository.getMappings(restaurantId));

  const productNames = Array.from(new Set(parsed.map(sale => sale.productName)));
  const maps = await tm.step('bulkResolve', () => bulkResolveSalesProducts(restaurantId, mappings, productNames));

  const items = parsed.map(sale => resolveSaleFromMaps(
    sale.productName,
    sale.quantity,
    sale.unit || null,
    mappings[repository.normalizeSalesName(sale.productName)] || null,
    maps
  ));
  await tm.step('nameMatcher', () => applyNameMatcher(restaurantId, items));

  const section = await tm.step('settings', () => settingsService.getSection(restaurantId, 'salesReport'));
  const detectedPeriod = parsed.xlsxPeriod
    ? { from: parsed.xlsxPeriod.from, to: parsed.xlsxPeriod.to, ambiguous: false, source: 'xlsx-cells' }
    : detectPeriod(parsed.metaTexts || [], (section && section.dateFormat) || 'auto');
  items.forEach((it, i) => { it.reportUnit = parsed[i].unit || null; });
  const probe = {
    lineHash: fp.lineHash(parsed.map(p => ({ name: p.productName, quantity: p.quantity, unit: p.unit }))),
    ...fp.summary(parsed.map(p => ({ quantity: p.quantity }))),
    fileHash
  };
  const found = detectedPeriod.from && detectedPeriod.to
    ? await tm.step('overlaps', () => checkImport(restaurantId, detectedPeriod.from, detectedPeriod.to, probe))
    : { duplicate: null, overlaps: [] };
  const overlaps = found.overlaps;

  return {
    fileHash,
    periodStart: detectedPeriod.from,
    periodEnd: detectedPeriod.to,
    detectedPeriod,
    overlaps,
    duplicate: found.duplicate,
    probe,
    items
  };
}

// Exact duplicate (same report already imported) and, separately, other imports
// overlapping the dates. Cancelled imports never count.
async function checkImport(restaurantId, from, to, probe, db = query) {
  const duplicate = probe ? await repository.findDuplicateImport(db, restaurantId, {
    fingerprint: fp.fingerprint(restaurantId, from, to, probe.lineHash),
    fileHash: probe.fileHash, from, to, count: probe.count, totalQty: probe.totalQty
  }) : null;
  const overlaps = (await repository.findOverlappingImports(restaurantId, from, to))
    .filter(o => !duplicate || o.importId !== duplicate.importId);
  return { duplicate, overlaps };
}

/**
 * Apply a sales import atomically.
 *
 * The backend resolves every product again and never trusts:
 * - itemId
 * - recipeId
 * - quantityAdded
 * - ingredient quantities
 * - calculated stock deductions
 *
 * unless the product was explicitly mapped/verified by this backend.
 */
async function applySalesImport(
  restaurantId,
  userId,
  fileHash,
  periodStart,
  periodEnd,
  items,
  confirmDuplicate = false
) {
  const tm = makeTimer('sales-apply');
  if (!Array.isArray(items) || items.length === 0) {
    throw { code: 'VALIDATION_ERROR', error: 'items array is required.' };
  }
  await validatePeriod(restaurantId, periodStart, periodEnd);

  // Content fingerprint from what the request actually carries (never trusted from the client).
  const fpLines = items.map(it => ({
    name: it.sourceProductName || it.productName || it.product_name || '',
    quantity: parseFloat(it.quantitySold || it.quantity),
    unit: it.reportUnit
  }));
  const fingerprintHex = fp.fingerprint(restaurantId, periodStart, periodEnd, fp.lineHash(fpLines));
  const sum = fp.summary(fpLines);
  let duplicateOverridden = null;

  const resolvedItems = [];

  for (const it of items) {
    const qty = parseFloat(it.quantitySold || it.quantity);

    if (isNaN(qty) || qty <= 0) {
      throw {
        code: 'VALIDATION_ERROR',
        error: 'Each sales item must have a positive quantity.'
      };
    }

    const productName = (
      it.sourceProductName ||
      it.productName ||
      it.product_name ||
      ''
    ).trim();

    const salesUnit = it.unit || null;

    if (it.itemId) {
      const item = await getItemDetails(restaurantId, it.itemId);

      if (!item) {
        throw { code: 'ITEM_NOT_FOUND', error: `Item not found: ${it.itemId}` };
      }

      resolvedItems.push({
        type: 'inventory',
        itemId: item.id,
        sourceProductName: productName || item.name,
        quantitySold: qty,
        salesUnit
      });

      continue;
    }

    if (it.recipeId) {
      resolvedItems.push({
        type: 'recipe',
        recipeId: it.recipeId,
        sourceProductName: productName || 'Recipe',
        quantitySold: qty
      });

      continue;
    }

    if (!productName) {
      throw {
        code: 'VALIDATION_ERROR',
        error: 'Each item must have itemId, recipeId, or productName.'
      };
    }

    // No explicit item/recipe: resolve exactly as the preview does
    // (mapping row, else exact item name, else exact recipe name).
    const resolvedLine = (await resolveProductsNow(restaurantId, [{ name: productName, quantity: qty, unit: salesUnit }]))[0];

    if (resolvedLine.type === 'inventory') {
      resolvedItems.push({
        type: 'inventory',
        itemId: resolvedLine.itemId,
        sourceProductName: productName,
        quantitySold: qty,
        salesUnit
      });
    } else if (resolvedLine.type === 'recipe') {
      resolvedItems.push({
        type: 'recipe',
        recipeId: resolvedLine.recipeId,
        sourceProductName: productName,
        quantitySold: qty
      });
    } else {
      // Not set up yet: kept as a waiting line, no stock effect.
      resolvedItems.push({
        type: 'waiting',
        sourceProductName: productName,
        quantitySold: qty,
        salesUnit,
        waitingReason: resolvedLine.type === 'ambiguous' ? WAIT_AMBIGUOUS : WAIT_NONE
      });
    }
  }

  const importId = uuidv4();
  let summary = { applied: 0, waiting: 0, changes: [] };

  await transaction(async tx => {
    // Serialise concurrent imports of the same report, then re-check inside the transaction.
    await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [restaurantId + ':' + fingerprintHex]);
    const dup = await repository.findDuplicateImport(tx, restaurantId, {
      fingerprint: fingerprintHex, fileHash, from: periodStart, to: periodEnd, count: sum.count, totalQty: sum.totalQty
    });
    if (dup && confirmDuplicate !== true) {
      throw {
        code: 'SALES_IMPORT_ALREADY_EXISTS',
        error: 'This exact report was already imported' + (dup.importedByName ? ' by ' + dup.importedByName : '') + ' (' + dup.dateFrom + ' to ' + dup.dateTo + '). Nothing was changed.'
      };
    }
    duplicateOverridden = dup;

    summary = await tm.step('applyImport', () => repository.applyImport(
      tx,
      importId,
      restaurantId,
      userId,
      resolvedItems,
      fileHash,
      periodStart,
      periodEnd,
      fingerprintHex
    ));
  });
  tm.done();

  if (duplicateOverridden) {
    await logActivity(restaurantId, userId, 'SALES_IMPORT_DUPLICATE',
      `Imported a duplicate report for ${periodStart} - ${periodEnd}`,
      { entity: 'salesImport', entityId: importId, extra: { periodFrom: periodStart, periodTo: periodEnd, duplicateOf: duplicateOverridden.importId } });
  }

  await logActivity(restaurantId, userId, 'SALES_IMPORT_APPLIED',
    `Sales import applied: ${resolvedItems.length} ${resolvedItems.length === 1 ? 'line' : 'lines'}, period ${periodStart} - ${periodEnd}`,
    { entity: 'salesImport', entityId: importId,
      extra: { periodFrom: periodStart, periodTo: periodEnd, linesApplied: summary.applied, linesWaiting: summary.waiting },
      items: resolvedItems.map(r => ({ name: r.sourceProductName, delta: r.quantitySold, unit: r.salesUnit || null, reason: r.type === 'waiting' ? 'waiting' : undefined })) });
  return { importId, applied: summary.applied, waiting: summary.waiting };
}

const WAIT_NONE = 'No item or recipe with this name';
const WAIT_AMBIGUOUS = 'Several items or recipes share this name';

/**
 * Resolve product names with the importer's own rules (mapping row, else a
 * single item with that name, else a single recipe; 2+ = ambiguous).
 * Returns one resolution per input, same shape as the preview items.
 */
async function resolveProductsNow(restaurantId, products) {
  const mappings = await repository.getMappings(restaurantId);
  const names = Array.from(new Set(products.map(p => p.name)));
  const maps = await bulkResolveSalesProducts(restaurantId, mappings, names);
  const out = products.map(p => resolveSaleFromMaps(p.name, p.quantity, p.unit || null,
    mappings[repository.normalizeSalesName(p.name)] || null, maps));
  return applyNameMatcher(restaurantId, out);
}

/**
 * Save or update a product mapping after validating:
 * - one of itemId or recipeId is provided, never both
 * - item/recipe belongs to the authenticated restaurant
 */
// Confirm suggestions: each POS name is ADDED as a sales name on the chosen item (with its serving size),
// or mapped to a recipe. Existing names are never removed or replaced. Nothing is learned without this call.
async function confirmNames(restaurantId, userId, confirmations) {
  if (!Array.isArray(confirmations) || !confirmations.length || confirmations.length > 500) {
    throw { code: 'VALIDATION_ERROR', error: 'Nothing to confirm.' };
  }
  let saved = 0, skipped = 0;
  for (const c of confirmations) {
    const name = String(c.name || '').trim();
    if (!name) { skipped++; continue; }
    if (c.recipeId) {
      const rec = await query(`SELECT 1 FROM recipes WHERE id = $1 AND restaurant_id = $2`, [c.recipeId, restaurantId]);
      if (!rec.rows.length) { skipped++; continue; }
      await repository.saveProductMapping(restaurantId, name, null, c.recipeId, null);
      saved++;
    } else if (c.itemId) {
      const vol = Number(c.salesVolume) > 0 && ['ml', 'cl', 'L'].includes(c.salesVolumeUnit) ? Number(c.salesVolume) : null;
      (await repository.addSalesNameForItem(restaurantId, c.itemId, name, vol, c.salesVolumeUnit)) ? saved++ : skipped++;
    } else skipped++;
  }
  await logActivity(restaurantId, userId, 'SALES_NAMES_CONFIRMED', `Sales names confirmed: ${saved} saved${skipped ? ', ' + skipped + ' already known' : ''}`,
    { entity: 'salesMapping', extra: { saved, skipped } });
  return { saved, skipped };
}

async function saveProductMapping(restaurantId, sourceProductName, itemId = null, recipeId = null, unit = null) {
  if (!sourceProductName || !String(sourceProductName).trim()) {
    throw { code: 'VALIDATION_ERROR', error: 'sourceProductName is required.' };
  }

  if ((itemId && recipeId) || (!itemId && !recipeId)) {
    throw {
      code: 'VALIDATION_ERROR',
      error: 'Provide either itemId or recipeId, but not both.'
    };
  }

  if (itemId) {
    const item = await getItemDetails(restaurantId, itemId);

    if (!item) {
      throw { code: 'ITEM_NOT_FOUND', error: `Item not found: ${itemId}` };
    }
  }

  if (recipeId) {
    const recipe = await getRecipeDetails(restaurantId, recipeId);

    if (!recipe) {
      throw { code: 'RECIPE_NOT_FOUND', error: `Recipe not found: ${recipeId}` };
    }
  }

  await repository.saveProductMapping(
    restaurantId,
    String(sourceProductName).trim(),
    itemId || null,
    recipeId || null,
    unit || null
  );
}

/**
 * Cancel a sales import by reversing its exact historical stock effects.
 */
async function validatePeriod(restaurantId, from, to) {
  if (!isValidDateString(from) || !isValidDateString(to)) {
    throw { code: 'INVALID_PERIOD', error: 'Enter valid sales dates (from and to).' };
  }
  if (from > to) {
    throw { code: 'INVALID_PERIOD', error: 'The "from" date must not be after the "to" date.' };
  }
  // Tomorrow in the restaurant's own timezone (a restaurant ahead of UTC can already be on the next calendar day).
  const rtm = require('../restaurantTime');
  const limit = rtm.addDays(rtm.todayYmd(await rtm.getTimezone(restaurantId)), 1);
  if (to > limit) {
    throw { code: 'INVALID_PERIOD', error: 'Sales dates cannot be in the future.' };
  }
}

async function findOverlapsAndDuplicate(restaurantId, from, to, probe) {
  await validatePeriod(restaurantId, from, to);
  return checkImport(restaurantId, from, to, probe);
}

async function findOverlaps(restaurantId, from, to, excludeId) {
  await validatePeriod(restaurantId, from, to);
  return repository.findOverlappingImports(restaurantId, from, to, excludeId);
}

async function updateImportPeriod(restaurantId, userId, importId, from, to) {
  await validatePeriod(restaurantId, from, to);
  const info = await repository.updateImportPeriod(restaurantId, importId, from, to);
  if (!info) throw { code: 'NOT_FOUND', error: 'Sales import not found.' };
  await logActivity(restaurantId, userId, 'SALES_IMPORT_DATE_EDITED',
    `Sales import ${importId.slice(0, 8)} dates changed: ${info.oldFrom || '?'} - ${info.oldTo || '?'} -> ${from} - ${to}`,
    { entity: 'salesImport', entityId: importId, changes: [{ field: 'Sales period', from: `${info.oldFrom || '?'} - ${info.oldTo || '?'}`, to: `${from} - ${to}` }] });
  return info;
}

async function cancelSalesImport(restaurantId, userId, importId) {
  await transaction(async tx => {
    await repository.cancelImport(tx, importId, restaurantId, userId);
  });
}

/**
 * List sales import history for the authenticated restaurant.
 */
async function listSalesImports(restaurantId, start, end, period) {
  return repository.listImports(restaurantId, start, end, period);
}

async function summariseSalesImports(restaurantId, period) {
  return repository.summariseImports(restaurantId, period);
}

module.exports = {
  previewSales,
  parseSalesFile,
  applySalesImport,
  cancelSalesImport,
  listSalesImports,
  summariseSalesImports,
  findOverlaps,
  findOverlapsAndDuplicate,
  checkImport,
  updateImportPeriod,
  saveProductMapping,
  resolveProductsNow,
  confirmNames,
  // Exported for testing the bulk-resolution logic without a live DB
  // (resolveSaleFromMaps is a pure function once the Maps are built).
  resolveSaleFromMaps,
  bulkResolveSalesProducts
};