const { query, transaction } = require('../../database');
const permissionsService = require('../permissions/permissions.service');

function fail(code, error) { throw { code, error }; }

function cleanName(name) {
  const n = String(name == null ? '' : name).trim().replace(/\s+/g, ' ');
  if (!n) fail('VALIDATION_ERROR', 'Role name is required.');
  if (n.length > 40) fail('VALIDATION_ERROR', 'Role name must be 40 characters or fewer.');
  return n;
}

async function getRole(restaurantId, roleId) {
  const res = await query(
    `SELECT id, name, description, is_system FROM roles WHERE id::text = $1 AND restaurant_id = $2`,
    [String(roleId || ''), restaurantId]
  );
  return res.rows[0] || null;
}

async function requireRole(restaurantId, roleId) {
  const role = await getRole(restaurantId, roleId);
  if (!role) fail('NOT_FOUND', 'Role not found.');
  return role;
}

async function listRoles(restaurantId) {
  const res = await query(
    `SELECT r.id, r.name, r.description, r.is_system AS "isSystem",
            (SELECT COUNT(*)::int FROM users u WHERE u.role_id = r.id AND u.is_deleted = FALSE) AS "memberCount"
     FROM roles r WHERE r.restaurant_id = $1
     ORDER BY r.is_system DESC, lower(r.name) ASC`,
    [restaurantId]
  );
  return res.rows;
}

async function createRole(restaurantId, name, copyFromRoleId) {
  const clean = cleanName(name);
  let source = null;
  if (copyFromRoleId) source = await requireRole(restaurantId, copyFromRoleId);
  const dup = await query(`SELECT 1 FROM roles WHERE restaurant_id = $1 AND lower(name) = lower($2)`, [restaurantId, clean]);
  if (dup.rows.length) fail('DUPLICATE', 'A role with this name already exists.');
  let id;
  try {
    const ins = await query(
      `INSERT INTO roles (restaurant_id, name, is_system) VALUES ($1, $2, FALSE) RETURNING id`,
      [restaurantId, clean]
    );
    id = ins.rows[0].id;
  } catch (err) {
    if (err.code === '23505') fail('DUPLICATE', 'A role with this name already exists.');
    throw err;
  }
  // New roles start with every switch OFF unless copied.
  if (source) {
    const perms = await permissionsService.getPermissionsByRoleId(restaurantId, source.id, source.is_system);
    await permissionsService.updatePermissionsByRoleId(restaurantId, id, perms);
  }
  return { id, name: clean, isSystem: false, memberCount: 0, copiedFrom: source ? source.name : null };
}

async function renameRole(restaurantId, roleId, name) {
  const role = await requireRole(restaurantId, roleId);
  if (role.is_system) fail('FORBIDDEN', 'The Manager role cannot be renamed.');
  const clean = cleanName(name);
  const dup = await query(
    `SELECT 1 FROM roles WHERE restaurant_id = $1 AND lower(name) = lower($2) AND id <> $3`,
    [restaurantId, clean, role.id]
  );
  if (dup.rows.length) fail('DUPLICATE', 'A role with this name already exists.');
  await query(`UPDATE roles SET name = $1, updated_at = NOW() WHERE id = $2`, [clean, role.id]);
  return { id: role.id, oldName: role.name, name: clean };
}

async function deleteRole(restaurantId, roleId) {
  const role = await requireRole(restaurantId, roleId);
  if (role.is_system) fail('FORBIDDEN', 'The Manager role cannot be deleted.');
  const cnt = await query(`SELECT COUNT(*)::int AS n FROM users WHERE role_id = $1 AND is_deleted = FALSE`, [role.id]);
  if (cnt.rows[0].n > 0) {
    fail('ROLE_IN_USE', `${cnt.rows[0].n} staff ${cnt.rows[0].n === 1 ? 'member has' : 'members have'} this role. Move them to another role first.`);
  }
  await transaction(async (tx) => {
    await tx(`DELETE FROM role_permissions WHERE role_id = $1`, [role.id]);
    await tx(`DELETE FROM roles WHERE id = $1`, [role.id]);
  });
  permissionsService.clearRoleIdCache(restaurantId, role.id);
  return { id: role.id, name: role.name };
}

async function getRolePermissions(restaurantId, roleId) {
  const role = await requireRole(restaurantId, roleId);
  const permissions = await permissionsService.getPermissionsByRoleId(restaurantId, role.id, role.is_system);
  return { role: { id: role.id, name: role.name, isSystem: role.is_system }, permissions };
}

async function saveRolePermissions(restaurantId, roleId, permissions) {
  const role = await requireRole(restaurantId, roleId);
  if (role.is_system) fail('FORBIDDEN', 'The Manager role always has every permission.');
  if (!permissions || typeof permissions !== 'object') fail('VALIDATION_ERROR', 'permissions object is required.');
  const before = await permissionsService.getPermissionsByRoleId(restaurantId, role.id, false);
  const after = await permissionsService.updatePermissionsByRoleId(restaurantId, role.id, permissions);
  const changes = [];
  for (const mod of Object.keys(after)) {
    for (const perm of Object.keys(after[mod])) {
      const was = !!(before[mod] && before[mod][perm]);
      if (was !== !!after[mod][perm]) changes.push({ field: `${mod}.${perm}`, from: was ? 'on' : 'off', to: after[mod][perm] ? 'on' : 'off' });
    }
  }
  return { role: { id: role.id, name: role.name }, permissions: after, changes };
}

// Resolve a role for staff create/update; must belong to the restaurant.
async function resolveRoleForStaff(restaurantId, roleId) {
  if (!roleId) fail('VALIDATION_ERROR', 'Role is required.');
  return requireRole(restaurantId, roleId);
}

module.exports = {
  getRole, listRoles, createRole, renameRole, deleteRole,
  getRolePermissions, saveRolePermissions, resolveRoleForStaff
};
