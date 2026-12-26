const service = require('./stockIntake.service');

async function create(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const { items, purchaseDate } = req.body;
    await service.createIntake(restaurantId, userId, items, purchaseDate || null);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('stockIntake create error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function preview(req, res) {
  try {
    const { restaurantId } = req.auth;
    const { itemId, packageId, quantityPurchased } = req.body;
    const calculation = await service.previewIntake(
      restaurantId,
      itemId,
      packageId,
      quantityPurchased
    );
    res.json({ ok: true, calculation });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('stockIntake preview error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function update(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const intakeId = req.params.id;
    const { purchaseDate, items } = req.body;
    const result = await service.updateIntake(restaurantId, userId, intakeId, purchaseDate || null, items);
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('stockIntake update error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function cancel(req, res) {
  try {
    const { restaurantId, userId } = req.auth;
    const intakeId = req.params.id;
    const result = await service.cancelIntake(restaurantId, userId, intakeId);
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('stockIntake cancel error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

const { parsePeriod } = require('../period');

async function list(req, res) {
  try {
    const { restaurantId } = req.auth;
    const { start, end } = req.query;
    const period = parsePeriod(req.query, false, await require('../restaurantTime').getTimezone(restaurantId));
    if (req.query.summary === 'months') {
      return res.json({ ok: true, months: await service.summariseIntakes(restaurantId, period) });
    }
    const intakes = await service.listIntakes(restaurantId, start, end, period);
    res.json({ ok: true, intakes, period: { mode: period.mode, from: period.from, to: period.to } });
  } catch (err) {
    console.error('stockIntake list error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = { create, preview, update, cancel, list };