const { logActivity } = require('../audit/audit.service');
const service = require('./posSalesImport.service');
const multer = require('multer');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024 }
}).single('file');

async function preview(req, res) {
  upload(req, res, async (err) => {
    if (err) return res.json({ ok: false, code: 'INVALID_FILE', error: err.message });
    if (!req.file) return res.json({ ok: false, code: 'INVALID_FILE', error: 'No file uploaded.' });

    try {
      const result = await service.previewSales(req.auth.restaurantId, {
        buffer: req.file.buffer,
        originalname: req.file.originalname,
        mimetype: req.file.mimetype
      });

      res.json({ ok: true, ...result });
    } catch (e) {
      if (e.code) return res.json({ ok: false, code: e.code, error: e.error });
      console.error('preview error:', e);
      res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: e.message });
    }
  });
}

async function saveMapping(req, res) {
  try {
    const {
      sourceProductName,
      itemId = null,
      recipeId = null,
      unit = null
    } = req.body;

    if (!sourceProductName) {
      return res.json({
        ok: false,
        code: 'VALIDATION_ERROR',
        error: 'sourceProductName is required.'
      });
    }

    await service.saveProductMapping(
      req.auth.restaurantId,
      sourceProductName,
      itemId || null,
      recipeId || null,
      unit || null
    );
    await logActivity(req.auth.restaurantId, req.auth.userId, 'SAVE_PRODUCT_MAPPING',
      `Sales product "${String(sourceProductName).trim()}" mapped to ${itemId ? 'an inventory item' : 'a recipe'}`,
      { entity: 'mapping', changes: [{ field: 'Sales product', from: null, to: `${String(sourceProductName).trim()} -> ${itemId ? 'inventory item' : 'recipe'}` }] });

    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('mapping error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function apply(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const { fileHash, periodStart, periodEnd, items, confirmDuplicate } = req.body;

    if (!fileHash || !Array.isArray(items) || items.length === 0) {
      return res.json({
        ok: false,
        code: 'VALIDATION_ERROR',
        error: 'fileHash and items array are required.'
      });
    }

    const result = await service.applySalesImport(
      restaurantId,
      userId,
      fileHash,
      periodStart,
      periodEnd,
      items,
      confirmDuplicate === true
    );

    res.json({ ok: true, applied: result.applied, waiting: result.waiting });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('apply error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function cancel(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const importId = req.params.id;

    await service.cancelSalesImport(restaurantId, userId, importId);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('cancel sales import error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function history(req, res) {
  try {
    const { restaurantId } = req.auth;
    const { start, end } = req.query;

    const period = require('../period').parsePeriod(req.query, false, await require('../restaurantTime').getTimezone(restaurantId));
    if (req.query.summary === 'months') return res.json({ ok: true, months: await service.summariseSalesImports(restaurantId, period) });
    const imports = await service.listSalesImports(restaurantId, start, end, period);
    res.json({ ok: true, imports });
  } catch (err) {
    console.error('sales import history error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function confirmNames(req, res) {
  try {
    const r = await service.confirmNames(req.auth.restaurantId, req.auth.userId, req.body.confirmations);
    res.json({ ok: true, saved: r.saved, skipped: r.skipped });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function overlaps(req, res) {
  try {
    const { from, to, excludeId } = req.query;
    if (req.query.lineHash) {   // preview re-check after the period was edited
      const probe = { lineHash: String(req.query.lineHash), fileHash: req.query.fileHash || null, count: parseInt(req.query.count, 10) || 0, totalQty: Number(req.query.totalQty) || 0 };
      const r = await service.findOverlapsAndDuplicate(req.auth.restaurantId, from, to, probe);
      return res.json({ ok: true, overlaps: r.overlaps, duplicate: r.duplicate });
    }
    const list = await service.findOverlaps(req.auth.restaurantId, from, to, excludeId || null);
    res.json({ ok: true, overlaps: list });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function updatePeriod(req, res) {
  try {
    const { from, to } = req.body;
    await service.updateImportPeriod(req.auth.restaurantId, req.auth.userId, req.params.id, from, to);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('update import period error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = {
  overlaps,
  confirmNames,
  updatePeriod,
  preview,
  saveMapping,
  apply,
  cancel,
  history
};