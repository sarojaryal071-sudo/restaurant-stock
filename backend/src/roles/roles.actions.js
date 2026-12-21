const { logActivity } = require('../audit/audit.service');
const service = require('./roles.service');

function handler(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err && err.code) return res.json({ ok: false, code: err.code, error: err.error });
      console.error('roles error:', err);
      res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
    }
  };
}

const list = handler(async (req, res) => {
  res.json({ ok: true, roles: await service.listRoles(req.auth.restaurantId) });
});

const create = handler(async (req, res) => {
  const { name, copyFromRoleId } = req.body || {};
  const role = await service.createRole(req.auth.restaurantId, name, copyFromRoleId);
  await logActivity(req.auth.restaurantId, req.auth.userId, 'ROLE_CREATED',
    `Role "${role.name}" created${role.copiedFrom ? ` (copied from ${role.copiedFrom})` : ''}`,
    { entity: 'role', entityId: role.id, changes: [{ field: 'name', from: null, to: role.name }] });
  res.json({ ok: true, role });
});

const rename = handler(async (req, res) => {
  const r = await service.renameRole(req.auth.restaurantId, req.params.id, (req.body || {}).name);
  await logActivity(req.auth.restaurantId, req.auth.userId, 'ROLE_RENAMED',
    `Role "${r.oldName}" renamed to "${r.name}"`,
    { entity: 'role', entityId: r.id, changes: [{ field: 'name', from: r.oldName, to: r.name }] });
  res.json({ ok: true, role: { id: r.id, name: r.name } });
});

const remove = handler(async (req, res) => {
  const r = await service.deleteRole(req.auth.restaurantId, req.params.id);
  await logActivity(req.auth.restaurantId, req.auth.userId, 'ROLE_DELETED', `Role "${r.name}" deleted`,
    { entity: 'role', entityId: r.id, changes: [{ field: 'name', from: r.name, to: null }] });
  res.json({ ok: true });
});

const getPermissions = handler(async (req, res) => {
  res.json({ ok: true, ...(await service.getRolePermissions(req.auth.restaurantId, req.params.id)) });
});

const savePermissions = handler(async (req, res) => {
  const r = await service.saveRolePermissions(req.auth.restaurantId, req.params.id, (req.body || {}).permissions);
  if (r.changes.length) {
    await logActivity(req.auth.restaurantId, req.auth.userId, 'UPDATE_PERMISSIONS',
      `Role ${r.role.name}: ${r.changes.slice(0, 12).map(c => `${c.field} ${c.to === 'on' ? 'granted' : 'revoked'}`).join(', ')}${r.changes.length > 12 ? ` (+${r.changes.length - 12} more)` : ''}`,
      { entity: 'permissions', entityId: r.role.id, extra: { role: r.role.name }, changes: r.changes });
  }
  res.json({ ok: true, permissions: r.permissions });
});

module.exports = { list, create, rename, remove, getPermissions, savePermissions };
