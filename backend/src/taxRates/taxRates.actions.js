const { logActivity, describeChanges } = require('../audit/audit.service');
const taxRepo = require('./taxRates.repository');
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
    await logActivity(req.auth.restaurantId, req.auth.userId, 'CREATE_TAX_RATE', `Tax rate "${rate.name}" created (${rate.percent}%)`,
      { entity: 'taxRate', changes: [{ field: 'name', from: null, to: rate.name }, { field: 'percent', from: null, to: rate.percent }] });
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
    const before = await taxRepo.getTaxRateById(id, req.auth.restaurantId);
    const rate = await service.updateTaxRate(req.auth.restaurantId, id, { name, percent });
    const pairs = [['name', before && before.name, rate.name], ['percent', before && parseFloat(before.percent), rate.percent]];
    const diff = describeChanges(pairs);
    await logActivity(req.auth.restaurantId, req.auth.userId, 'UPDATE_TAX_RATE', `Tax rate "${rate.name}" updated${diff ? ': ' + diff : ''}`,
      { entity: 'taxRate', entityId: id, changes: require('../audit/audit.service').changesOf(pairs) });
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
    const before = await taxRepo.getTaxRateById(id, req.auth.restaurantId);
    await service.deleteTaxRate(req.auth.restaurantId, id);
    await logActivity(req.auth.restaurantId, req.auth.userId, 'DELETE_TAX_RATE', before ? `Tax rate "${before.name}" (${parseFloat(before.percent)}%) deleted` : 'Tax rate deleted',
      before ? { entity: 'taxRate', entityId: id, changes: [{ field: 'name', from: before.name, to: null }, { field: 'percent', from: parseFloat(before.percent), to: null }] } : null);
    res.json({ ok: true });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('delete tax rate error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = { list, create, update, remove };
