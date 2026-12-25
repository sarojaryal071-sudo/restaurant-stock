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
    const { name, pin, roleId } = req.body;
    const user = await service.createStaff(req.auth.restaurantId, name, pin, roleId, req.auth.role === 'manager');
    await logActivity(req.auth.restaurantId, req.auth.userId, 'CREATE_USER', `User "${user.name || name}" created`,
      { entity: 'user', entityId: user.id, changes: [{ field: 'name', from: null, to: user.name || name }, { field: 'role', from: null, to: user.role_name }] });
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
    const user = await service.updateStaff(req.auth.restaurantId, userId, updates, req.auth.userId, req.auth.role === 'manager');
    const changed = [];
    if (updates.name !== undefined) changed.push('name');
    if (updates.pin !== undefined) changed.push('PIN changed');
    if (user && user.roleChange) changed.push('role');
    if (updates.is_active !== undefined) changed.push(updates.is_active ? 'activated' : 'deactivated');
    await logActivity(req.auth.restaurantId, req.auth.userId, updates.is_active === false ? 'DEACTIVATE_USER' : 'UPDATE_USER',
      `User "${(user && user.name) || userId}": ${changed.join(', ') || 'updated'}`,
      { entity: 'user', entityId: userId, changes: changed.map(c => (c === 'role' && user.roleChange ? { field: 'role', from: user.roleChange.from, to: user.roleChange.to } : { field: c, from: null, to: null })) });
    res.json({ ok: true, user });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('staff update error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// POST /api/staff/:id/unlock (staff.edit): clears the sign-in lockout for that username. The owner account can be unlocked by the owner only
// (or by the platform admin through its own route).
async function unlock(req, res) {
  try {
    const r = await query(`SELECT id, name, username, is_owner FROM users WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`, [req.params.id, req.auth.restaurantId]);
    const u = r.rows[0];
    if (!u) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Staff member not found.' });
    if (u.is_owner && req.auth.isOwner !== true) return res.status(403).json({ ok: false, code: 'OWNER_PROTECTED', error: 'Only the owner can unlock the owner account.' });
    require('../loginGuard').clearUser(u.username);
    await logActivity(req.auth.restaurantId, req.auth.userId, 'STAFF_UNLOCKED', `Sign-in lock cleared for "${u.name}"`, { entity: 'user', entityId: u.id });
    res.json({ ok: true });
  } catch (err) {
    console.error('staff unlock error:', err.message);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' });
  }
}

async function usernamePreview(req, res) {
  try {
    const username = await service.previewUsername(req.auth.restaurantId, req.query.name);
    const archivedClash = await service.archivedUsernameClash(req.auth.restaurantId, req.query.name);
    res.json({ ok: true, username, archivedClash });
  } catch (err) {
    console.error('username preview error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

async function remove(req, res) {
  try {
    const r = await service.deleteStaff(req.auth.restaurantId, req.params.id, req.auth.userId, req.auth.role === 'manager');
    await logActivity(req.auth.restaurantId, req.auth.userId, r.archived ? 'STAFF_ARCHIVED' : 'STAFF_DELETED',
      `Staff ${r.archived ? 'archived' : 'deleted'}: "${r.name}" (${r.roleName || 'no role'}), ${r.archived ? 'had recorded history' : 'no history'}`,
      { entity: 'user', entityId: r.id, changes: [{ field: 'status', from: 'active', to: r.archived ? 'archived' : 'deleted' }] });
    res.json({ ok: true, archived: r.archived });
  } catch (err) {
    if (err.code) return res.json({ ok: false, code: err.code, error: err.error });
    console.error('staff delete error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

// Does this staff member have recorded history? (decides the confirm wording)
async function historyCheck(req, res) {
  try {
    const { query } = require('../../database');
    const r = await query(`SELECT id FROM users WHERE id = $1 AND restaurant_id = $2 AND is_deleted = FALSE`, [req.params.id, req.auth.restaurantId]);
    if (!r.rows.length) return res.json({ ok: false, code: 'NOT_FOUND', error: 'Staff member not found.' });
    const repo = require('./staff.repository');
    const { transaction } = require('../../database');
    const has = await transaction((tx) => repo.hasHistory(tx, req.params.id));
    res.json({ ok: true, hasHistory: has });
  } catch (err) {
    console.error('staff history error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
}

module.exports = { list, create, update, unlock, usernamePreview, remove, historyCheck };