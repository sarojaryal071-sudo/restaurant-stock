const crypto = require('crypto');
const { query } = require('../../database');
const repository = require('./staff.repository');
const rolesService = require('../roles/roles.service');
const { clearSessionsForUser } = require('../../auth');

function hashPin(pin) {
  return crypto.createHash('sha256').update(pin).digest('hex');
}

function validateName(name) {
  if (!name || !String(name).trim()) throw { code: 'VALIDATION_ERROR', error: 'Name is required.' };
  return String(name).trim();
}

function validatePin(pin) {
  if (!pin || !/^\d{4,6}$/.test(String(pin))) throw { code: 'VALIDATION_ERROR', error: 'PIN must be 4–6 digits.' };
  return String(pin);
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

async function createStaff(restaurantId, name, pin, roleId) {
  const role = await rolesService.resolveRoleForStaff(restaurantId, roleId);
  const cleanedName = validateName(name);
  const cleanedPin = validatePin(pin);
  const hash = hashPin(cleanedPin);
  const username = await generateUsername(cleanedName, restaurantId);
  return repository.createStaff(restaurantId, cleanedName, hash, username, role);
}

async function updateStaff(restaurantId, userId, updates, currentUserId) {
  const staff = await repository.getStaffById(userId, restaurantId);
  if (!staff) throw { code: 'NOT_FOUND', error: 'Staff member not found.' };

  if (userId === currentUserId) {
    throw { code: 'FORBIDDEN', error: 'You cannot edit your own account.' };
  }

  const fields = {};
  let roleChange = null;

  if (updates.roleId !== undefined && updates.roleId !== staff.role_id) {
    const role = await rolesService.resolveRoleForStaff(restaurantId, updates.roleId);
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
    fields.password_hash = hashPin(cleanedPin);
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
  if (fields.role_id !== undefined || fields.is_active !== undefined) clearSessionsForUser(userId);
  if (user) user.roleChange = roleChange;
  return user;
}

module.exports = { listStaff, createStaff, updateStaff, previewUsername };