const repository = require('./taxRates.repository');

function validateName(name) {
  if (!name || !String(name).trim()) throw { code: 'VALIDATION_ERROR', error: 'Name is required.' };
  if (String(name).trim().length > 60) throw { code: 'VALIDATION_ERROR', error: 'Name must be 60 characters or fewer.' };
  return String(name).trim();
}

function validatePercent(percent) {
  const n = parseFloat(percent);
  if (percent === undefined || percent === null || percent === '' || Number.isNaN(n)) {
    throw { code: 'VALIDATION_ERROR', error: 'Percent is required.' };
  }
  if (n < 0 || n > 100) throw { code: 'VALIDATION_ERROR', error: 'Percent must be between 0 and 100.' };
  return Math.round(n * 100) / 100;
}

async function listTaxRates(restaurantId) {
  const rates = await repository.listTaxRates(restaurantId);
  const missing = await repository.listCategoriesMissingRate(restaurantId);
  return {
    rates: rates.map(r => ({
      id: r.id,
      name: r.name,
      percent: parseFloat(r.percent),
      categoryCount: parseInt(r.category_count, 10) || 0
    })),
    categoriesMissingRate: missing.map(c => ({ id: c.id, name: c.name }))
  };
}

async function createTaxRate(restaurantId, name, percent) {
  const cleanName = validateName(name);
  const cleanPercent = validatePercent(percent);
  const dup = await repository.findByName(restaurantId, cleanName);
  if (dup) throw { code: 'DUPLICATE_NAME', error: 'A tax rate with this name already exists.' };
  const rate = await repository.createTaxRate(restaurantId, cleanName, cleanPercent);
  return { id: rate.id, name: rate.name, percent: parseFloat(rate.percent) };
}

async function updateTaxRate(restaurantId, id, { name, percent }) {
  const existing = await repository.getTaxRateById(id, restaurantId);
  if (!existing) throw { code: 'NOT_FOUND', error: 'Tax rate not found.' };
  const fields = {};
  if (name !== undefined) {
    fields.name = validateName(name);
    const dup = await repository.findByName(restaurantId, fields.name, id);
    if (dup) throw { code: 'DUPLICATE_NAME', error: 'A tax rate with this name already exists.' };
  }
  if (percent !== undefined) {
    fields.percent = validatePercent(percent);
  }
  const updated = await repository.updateTaxRate(id, restaurantId, fields);
  return { id: updated.id, name: updated.name, percent: parseFloat(updated.percent) };
}

async function deleteTaxRate(restaurantId, id) {
  const existing = await repository.getTaxRateById(id, restaurantId);
  if (!existing) throw { code: 'NOT_FOUND', error: 'Tax rate not found.' };
  const usedBy = await repository.listCategoriesUsingRate(id, restaurantId);
  if (usedBy.length > 0) {
    const names = usedBy.map(c => c.name).join(', ');
    throw { code: 'TAX_RATE_IN_USE', error: `This rate is used by: ${names}. Choose a different rate for them first.` };
  }
  await repository.deleteTaxRate(id, restaurantId);
}

module.exports = { listTaxRates, createTaxRate, updateTaxRate, deleteTaxRate };
