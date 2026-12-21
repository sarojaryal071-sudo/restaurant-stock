const repository = require('./permissions.repository');

// -------------------------------------------------------------------
// In-memory caches, per server process.
//
// - definitionsCache: the enabled permission_definitions list, global
//   (not restaurant-scoped). TTL 30s, and cleared outright whenever a
//   definition's enabled flag is changed (updateDefinitionEnabledBulk)
//   since that changes which permissions exist for every restaurant
//   and role.
// - rolePermissionsCache: the merged effective-permissions object for
//   one (restaurantId, role) pair - this is what requireAuth asks for
//   on every authenticated request. TTL 30s, and cleared for that one
//   pair the instant it's saved (updateRolePermissions), or entirely
//   when definitions change.
//
// Both are shared across every session/token that resolves to the
// same restaurant+role, so after the first request for a given role
// (per server process, per process restart), permission resolution
// costs 0 DB queries until something invalidates it.
// -------------------------------------------------------------------
const CACHE_TTL_MS = 30 * 1000;
let definitionsCache = null; // { value, cachedAt }
const rolePermissionsCache = new Map(); // `${restaurantId}|${role}` -> { value, cachedAt }

function clearDefinitionsCache() {
  definitionsCache = null;
}

function clearRolePermissionsCache(restaurantId, role) {
  if (restaurantId === undefined || role === undefined) {
    rolePermissionsCache.clear();
    return;
  }
  rolePermissionsCache.delete(`${restaurantId}|${role}`);
}

function clearRoleIdCache(restaurantId, roleId) {
  rolePermissionsCache.delete(`${restaurantId}|id:${roleId}`);
}

function clearAllPermissionCaches() {
  clearDefinitionsCache();
  rolePermissionsCache.clear();
}

async function getCachedEnabledDefinitions() {
  const now = Date.now();
  if (definitionsCache && (now - definitionsCache.cachedAt) < CACHE_TTL_MS) {
    return definitionsCache.value;
  }
  const defs = await repository.getAllDefinitions(false);
  definitionsCache = { value: defs, cachedAt: now };
  return defs;
}

/**
 * Get effective permissions for a role.
 * Only enabled definitions are considered.
 */
async function getEffectivePermissions(restaurantId, role) {
  // Named roles ('manager' / 'staff') resolve through the roles table.
  if (restaurantId && (role === 'manager' || role === 'staff')) {
    const { query } = require('../../database');
    const r = await query(`SELECT id, is_system FROM roles WHERE restaurant_id = $1 AND lower(name) = $2`, [restaurantId, role]);
    if (r.rows.length) return getPermissionsByRoleId(restaurantId, r.rows[0].id, r.rows[0].is_system);
  }
  const key = `${restaurantId}|${role}`;
  const now = Date.now();
  const cached = rolePermissionsCache.get(key);
  if (cached && (now - cached.cachedAt) < CACHE_TTL_MS) {
    return cached.value;
  }

  const defs = await getCachedEnabledDefinitions();
  const enabledModules = new Map();
  for (const def of defs) {
    if (!enabledModules.has(def.module)) {
      enabledModules.set(def.module, new Set());
    }
    enabledModules.get(def.module).add(def.permission);
  }

  const rows = await repository.getRolePermissions(restaurantId, role);
  const perms = {};
  for (const row of rows) {
    // Ignore rows for disabled definitions
    if (!enabledModules.has(row.module) || !enabledModules.get(row.module).has(row.permission)) {
      continue;
    }
    if (!perms[row.module]) perms[row.module] = {};
    perms[row.module][row.permission] = row.allowed;
  }

  // Also fill in any enabled definitions that don't have a role_permission row (default false)
  for (const def of defs) {
    if (!perms[def.module]) perms[def.module] = {};
    if (perms[def.module][def.permission] === undefined) {
      perms[def.module][def.permission] = false;
    }
  }

  rolePermissionsCache.set(key, { value: perms, cachedAt: now });
  return perms;
}

/**
 * Effective permissions for a custom/system role by id.
 * The system Manager is COMPUTED: every enabled definition is allowed
 * (nothing is stored for it). Other roles read role_permissions rows
 * keyed by role_id; anything missing is false.
 */
async function getPermissionsByRoleId(restaurantId, roleId, isSystem) {
  const key = `${restaurantId}|id:${roleId}`;
  const now = Date.now();
  const cached = rolePermissionsCache.get(key);
  if (cached && (now - cached.cachedAt) < CACHE_TTL_MS) return cached.value;

  const defs = await getCachedEnabledDefinitions();
  const perms = {};
  if (isSystem) {
    for (const def of defs) {
      if (!perms[def.module]) perms[def.module] = {};
      perms[def.module][def.permission] = true;
    }
  } else {
    const rows = await repository.getRolePermissionsByRoleId(roleId);
    const allowed = new Map(rows.map(r => [`${r.module}.${r.permission}`, r.allowed === true]));
    for (const def of defs) {
      if (!perms[def.module]) perms[def.module] = {};
      perms[def.module][def.permission] = allowed.get(`${def.module}.${def.permission}`) === true;
    }
  }
  rolePermissionsCache.set(key, { value: perms, cachedAt: now });
  return perms;
}

/**
 * Save one role's switches (bulk, one transaction) and invalidate its cache.
 */
async function updatePermissionsByRoleId(restaurantId, roleId, permissionsObject) {
  await repository.bulkUpdatePermissionsByRoleId(restaurantId, roleId, permissionsObject);
  clearRoleIdCache(restaurantId, roleId);
  return getPermissionsByRoleId(restaurantId, roleId, false);
}

/**
 * Get definitions (all, including disabled for management).
 * Not cached - only used by the management UI, not the hot requireAuth path.
 */
async function getDefinitions() {
  return repository.getAllDefinitions(true);
}

/**
 * Get full permissions for both manager and staff.
 */
async function getAllRolePermissions(restaurantId) {
  const { query } = require('../../database');
  const r = await query(`SELECT id, lower(name) AS n, is_system FROM roles WHERE restaurant_id = $1 AND lower(name) IN ('manager','staff')`, [restaurantId]);
  const out = { manager: {}, staff: {} };
  for (const row of r.rows) out[row.n] = await getPermissionsByRoleId(restaurantId, row.id, row.is_system);
  return out;
}

/**
 * Legacy by-name update (transition only): maps 'staff' to the Staff role.
 */
async function updateRolePermissions(restaurantId, role, permissionsObject) {
  const { query } = require('../../database');
  const r = await query(`SELECT id FROM roles WHERE restaurant_id = $1 AND lower(name) = $2 AND is_system = FALSE`, [restaurantId, String(role)]);
  if (!r.rows.length) return getEffectivePermissions(restaurantId, role);
  return updatePermissionsByRoleId(restaurantId, r.rows[0].id, permissionsObject);
}

/**
 * Update definition enabled flags in bulk. Enabling/disabling a
 * definition changes which permissions are considered at all, for
 * every restaurant and role, so this clears both caches entirely
 * rather than trying to target just the affected rows.
 */
async function updateDefinitionEnabledBulk(updates) {
  for (const update of updates) {
    await repository.updateDefinitionEnabled(update.definitionId, update.enabled);
  }
  clearAllPermissionCaches();
}

module.exports = {
  getEffectivePermissions,
  getPermissionsByRoleId,
  updatePermissionsByRoleId,
  clearRoleIdCache,
  getDefinitions,
  getAllRolePermissions,
  updateRolePermissions,
  updateDefinitionEnabledBulk,
  clearRolePermissionsCache,
  clearAllPermissionCaches
};
