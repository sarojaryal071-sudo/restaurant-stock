const { logActivity } = require('../audit/audit.service');
const service = require('./staff.service');
const { query } = require('../../database');

async function list(req, res) {
  try {
    const staff = await service.listStaff(req.auth.restaurantId);
    res.json({ ok: true, staff });
  } catch (err) {
    console.error('staff list error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function create(req, res) {
  try {
    const { name, pin } = req.body;
    const user = await service.createStaff(req.auth.restaurantId, name, pin);
    await logActivity(req.auth.restaurantId, req.auth.userId, 'CREATE_USER', `User "${user.name || name}" created`,
      { entity: 'user', changes: [{ field: 'name', from: null, to: user.name || name }] });
    res.json({ ok: true, user });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('staff create error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function update(req, res) {
  try {
    const userId = req.params.id;
    const updates = req.body;
    const user = await service.updateStaff(req.auth.restaurantId, userId, updates, req.auth.userId);
    const changed = [];
    if (updates.name !== undefined) changed.push('name');
    if (updates.pin !== undefined) changed.push('PIN changed');
    if (updates.is_active !== undefined) changed.push(updates.is_active ? 'activated' : 'deactivated');
    await logActivity(req.auth.restaurantId, req.auth.userId, updates.is_active === false ? 'DEACTIVATE_USER' : 'UPDATE_USER',
      `User "${(user && user.name) || userId}": ${changed.join(', ') || 'updated'}`,
      { entity: 'user', entityId: userId, changes: changed.map(c => ({ field: c, from: null, to: null })) });
    res.json({ ok: true, user });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('staff update error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = { list, create, update };