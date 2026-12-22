const { logActivity } = require('../audit/audit.service');
const service = require('./preps.service');

function wrap(fn) {
  return async (req, res) => {
    try { await fn(req, res); } catch (err) {
      if (err && err.code) return res.json({ ok: false, code: err.code, error: err.error });
      console.error('preps error:', err);
      res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
    }
  };
}

const makeBatch = wrap(async (req, res) => {
  const { restaurantId, userId } = req.auth;
  const b = req.body || {};
  const r = await service.makeBatch(restaurantId, userId, req.params.id, b.batches, b.madeAmount);
  await logActivity(restaurantId, userId, 'PREP_BATCH_MADE',
    `Batch made: ${r.recipeName} x${r.batches} (${r.madeAmount} ${r.madeUnit})`,
    { entity: 'prep_batch', entityId: r.batchId, items: r.items.map(i => ({ name: i.name, before: i.before, after: i.after, delta: Math.round((i.after - i.before) * 100) / 100 })), reason: 'batch' });
  res.json({ ok: true, batchId: r.batchId });
});

const reverseBatch = wrap(async (req, res) => {
  const { restaurantId, userId } = req.auth;
  const r = await service.reverseBatch(restaurantId, userId, req.params.id);
  await logActivity(restaurantId, userId, 'PREP_BATCH_REVERSED',
    `Batch reversed: ${r.recipeName} x${r.batches} (${r.madeAmount} ${r.madeUnit})`,
    { entity: 'prep_batch', entityId: req.params.id });
  res.json({ ok: true });
});

const listBatches = wrap(async (req, res) => {
  const r = await service.listBatches(req.auth.restaurantId, req.params.id, req.query.page, req.query.pageSize);
  res.json({ ok: true, ...r });
});

module.exports = { makeBatch, reverseBatch, listBatches };
