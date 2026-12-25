const crypto = require('crypto');
const { query } = require('../../database');
const repository = require('./staff.repository');
const rolesService = require('../roles/roles.service');
const { clearSessionsForUser } = require('../../auth');

const hashPin = (pin) => require('../pinHash').hashPinSecure(pin);   // salted scrypt (async)

function validateName(name) {
  if (!name || !String(name).trim()) throw { code: 'VALIDATION_ERROR', error: 'Name is required.' };
  return String(name).trim();
}

function validatePin(pin) {
  return require('../pin').assertPin(pin);
}

/**
 * Generate a unique username from the staff name and restaurant.
 * Format: sanitizedName@restaurantCode (e.g., johnsmith@forno).
 * Uniqueness is scoped to the given restaurant only.
 */
async function generateUsername(name, restaurantId) {
  const baseName = name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';

  // Get the restaurant code
  const codeRes = await query(`SELECT restaurant_code FROM restaurants WHERE id = $1`, [restaurantId]);
  const code = codeRes.rows[0]?.restaurant_code || 'unknown';
  const base = baseName + '@' + code;

  let username = base;
  let counter = 1;
  while (true) {
    // Check uniqueness only within the same restaurant
    const res = await query(
      `SELECT id FROM users WHERE username = $1 AND restaurant_id = $2 LIMIT 1`,
      [username, restaurantId]
    );
    if (res.rows.length === 0) break;
    username = baseName + (counter++) + '@' + code;
  }
  return username;
}

async function listStaff(restaurantId) {
  return repository.listStaff(restaurantId);
}

// Read-only preview of the username createStaff would generate for this name.
async function previewUsername(restaurantId, name) {
  return generateUsername(String(name || '').trim(), restaurantId);
}

// Only a Manager (the system role) may create, change, remove or assign Managers. Otherwise anyone who was given the "staff" switches
// could reset the owner's PIN or promote an accomplice, which is a full takeover of the restaurant account.
// The owner account is untouchable from inside the restaurant: no edit, deactivation, demotion, PIN reset or deletion by anyone else.
// (Ownership moves only through the platform admin's "Transfer ownership"; the owner changes their own PIN in My account.)
const OWNER_PROTECTED = { code: 'OWNER_PROTECTED', error: 'This is the owner account and cannot be changed here.' };
const NOT_MANAGER = { code: 'FORBIDDEN', error: 'Only a Manager can change a Manager account.' };

async function createStaff(restaurantId, name, pin, roleId, actorIsManager = false) {
  const role = await rolesService.resolveRoleForStaff(restaurantId, roleId);
  if (role.is_system && !actorIsManager) throw NOT_MANAGER;
  const cleanedName = validateName(name);
  const cleanedPin = validatePin(pin);
  const hash = await hashPin(cleanedPin);
  if (await archivedUsernameClash(restaurantId, cleanedName)) {
    throw { code: 'ARCHIVED_LOGIN', error: 'That login belongs to a removed person. Use a different name.' };
  }
  const username = await generateUsername(cleanedName, restaurantId);
  return repository.createStaff(restaurantId, cleanedName, hash, username, role);
}

async function updateStaff(restaurantId, userId, updates, currentUserId, actorIsManager = false) {
  const staff = await repository.getStaffById(userId, restaurantId);
  if (!staff) throw { code: 'NOT_FOUND', error: 'Staff member not found.' };

  if (staff.is_owner) throw OWNER_PROTECTED;
  if (userId === currentUserId) {
    throw { code: 'FORBIDDEN', error: 'You cannot edit your own account.' };
  }
  if (staff.role_is_system && !actorIsManager) throw NOT_MANAGER;

  const fields = {};
  let roleChange = null;

  if (updates.roleId !== undefined && updates.roleId !== staff.role_id) {
    const role = await rolesService.resolveRoleForStaff(restaurantId, updates.roleId);
    if (role.is_system && !actorIsManager) throw NOT_MANAGER;
    if (staff.role_is_system && !role.is_system) {
      if ((await repository.countOtherActiveManagers(restaurantId, userId)) === 0) {
        throw { code: 'LAST_MANAGER', error: 'This is the last active Manager. Make someone else a Manager first.' };
      }
    }
    fields.role_id = role.id;
    fields.legacy_role = role.is_system ? 'manager' : 'staff';
    roleChange = { from: staff.role_name || null, to: role.name };
  }

  if (updates.name !== undefined) {
    fields.name = validateName(updates.name);
  }

  if (updates.pin !== undefined) {
    const cleanedPin = validatePin(updates.pin);
    fields.password_hash = await hashPin(cleanedPin);
    fields.must_change_pin = true;   // a PIN set by someone else is temporary: the person chooses their own at next sign-in
  }

  if (updates.is_active !== undefined) {
    if (typeof updates.is_active !== 'boolean') throw { code: 'VALIDATION_ERROR', error: 'is_active must be a boolean.' };
    if (updates.is_active === false && staff.role_is_system && staff.is_active &&
        (await repository.countOtherActiveManagers(restaurantId, userId)) === 0) {
      throw { code: 'LAST_MANAGER', error: 'This is the last active Manager and cannot be deactivated.' };
    }
    fields.is_active = updates.is_active;
  }

  const user = await repository.updateStaff(userId, restaurantId, fields);
  // A reset PIN, a role change or a deactivation ends that person's existing sessions (a stolen token must not outlive them).
  if (fields.password_hash !== undefined || fields.role_id !== undefined || fields.is_active !== undefined) {
    await query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
    clearSessionsForUser(userId);
  }
  if (user) user.roleChange = roleChange;
  return user;
}

async function deleteStaff(restaurantId, userId, currentUserId, actorIsManager = false) {
  const { transaction } = require('../../database');
  return transaction(async (tx) => {
    const found = await tx(
      `SELECT u.id, u.name, u.is_active, u.is_deleted, u.is_owner, r.name AS role_name, COALESCE(r.is_system, FALSE) AS role_is_system
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1 AND u.restaurant_id = $2 FOR UPDATE OF u`,
      [userId, restaurantId]
    );
    const u = found.rows[0];
    if (!u || u.is_deleted) throw { code: 'NOT_FOUND', error: 'Staff member not found.' };
    if (u.is_owner) throw OWNER_PROTECTED;
    if (userId === currentUserId) throw { code: 'FORBIDDEN', error: 'You cannot delete your own account.' };
    if (u.role_is_system && !actorIsManager) throw NOT_MANAGER;
    if (u.role_is_system && u.is_active) {
      const others = await tx(
        `SELECT COUNT(*)::int AS n FROM users x JOIN roles r ON r.id = x.role_id
         WHERE x.restaurant_id = $1 AND r.is_system = TRUE AND x.is_active = TRUE AND x.id <> $2`,
        [restaurantId, userId]
      );
      if (others.rows[0].n === 0) throw { code: 'LAST_MANAGER', error: 'This is the last active Manager and cannot be deleted.' };
    }
    const history = await repository.hasHistory(tx, userId);
    await tx(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
    if (history) {
      await tx(`UPDATE users SET is_active = FALSE, is_deleted = TRUE, deleted_at = NOW() WHERE id = $1`, [userId]);
    } else {
      await tx(`DELETE FROM users WHERE id = $1`, [userId]);
    }
    return { id: userId, name: u.name, roleName: u.role_name, archived: history };
  }).then((r) => { clearSessionsForUser(userId); return r; });
}

// Does this name's username belong to a removed (archived) person?
async function archivedUsernameClash(restaurantId, name) {
  const base = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';
  const res = await query(
    `SELECT 1 FROM users WHERE restaurant_id = $1 AND is_deleted = TRUE AND username LIKE $2 LIMIT 1`,
    [restaurantId, base + '@%']
  );
  return res.rows.length > 0;
}

module.exports = { listStaff, createStaff, updateStaff, previewUsername, deleteStaff, archivedUsernameClash };