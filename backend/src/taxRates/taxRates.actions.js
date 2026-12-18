const service = require('./taxRates.service');

async function list(req, res) {
  try {
    const data = await service.listTaxRates(req.auth.restaurantId);
    res.json({ ok: true, rates: data.rates, categoriesMissingRate: data.categoriesMissingRate });
  } catch (err) {
    console.error('list tax rates error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function create(req, res) {
  try {
    const { name, percent } = req.body;
    const rate = await service.createTaxRate(req.auth.restaurantId, name, percent);
    res.json({ ok: true, rate });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('create tax rate error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function update(req, res) {
  try {
    const id = req.params.id;
    const { name, percent } = req.body;
    const rate = await service.updateTaxRate(req.auth.restaurantId, id, { name, percent });
    res.json({ ok: true, rate });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('update tax rate error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function remove(req, res) {
  try {
    const id = req.params.id;
    await service.deleteTaxRate(req.auth.restaurantId, id);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('delete tax rate error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = { list, create, update, remove };
