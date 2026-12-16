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
  const [managerPerms, staffPerms] = await Promise.all([
    getEffectivePermissions(restaurantId, 'manager'),
    getEffectivePermissions(restaurantId, 'staff')
  ]);
  return { manager: managerPerms, staff: staffPerms };
}

/**
 * Update permissions for a role. Clears the cache for this
 * (restaurantId, role) pair before resolving the fresh value, so the
 * very next requireAuth call for this role sees the change.
 */
async function updateRolePermissions(restaurantId, role, permissionsObject) {
  await repository.bulkUpdatePermissions(restaurantId, role, permissionsObject);
  clearRolePermissionsCache(restaurantId, role);
  return getEffectivePermissions(restaurantId, role);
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
  getDefinitions,
  getAllRolePermissions,
  updateRolePermissions,
  updateDefinitionEnabledBulk,
  clearRolePermissionsCache,
  clearAllPermissionCaches
};
