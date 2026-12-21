const { query } = require('../../database');

async function listStaff(restaurantId) {
  const res = await query(
    `SELECT u.id, u.name, u.username, u.role, u.role_id, r.name AS role_name,
            COALESCE(r.is_system, FALSE) AS role_is_system, u.is_active, u.created_at
     FROM users u LEFT JOIN roles r ON r.id = u.role_id
     WHERE u.restaurant_id = $1
     ORDER BY u.name ASC`,
    [restaurantId]
  );
  return res.rows;
}

async function getStaffById(userId, restaurantId) {
  const res = await query(
    `SELECT u.*, r.name AS role_name, COALESCE(r.is_system, FALSE) AS role_is_system
     FROM users u LEFT JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1 AND u.restaurant_id = $2`,
    [userId, restaurantId]
  );
  return res.rows[0] || null;
}

async function createStaff(restaurantId, name, passwordHash, username, role) {
  const { v4: uuidv4 } = require('uuid');
  const id = uuidv4();
  await query(
    `INSERT INTO users (id, name, username, role, role_id, restaurant_id, password_hash, is_active, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NOW())`,
    [id, name, username, role.is_system ? 'manager' : 'staff', role.id, restaurantId, passwordHash]
  );
  return { id, name, username, role: role.is_system ? 'manager' : 'staff', role_id: role.id, role_name: role.name, is_active: true, created_at: new Date().toISOString() };
}

async function updateStaff(userId, restaurantId, fields) {
  const sets = [];
  const values = [userId, restaurantId];
  let idx = 3;
  if (fields.name !== undefined) {
    sets.push(`name = $${idx++}`);
    values.push(fields.name);
  }
  if (fields.password_hash !== undefined) {
    sets.push(`password_hash = $${idx++}`);
    values.push(fields.password_hash);
  }
  if (fields.role_id !== undefined) {
    sets.push(`role_id = $${idx++}`);
    values.push(fields.role_id);
    sets.push(`role = $${idx++}`);
    values.push(fields.legacy_role);
  }
  if (fields.is_active !== undefined) {
    sets.push(`is_active = $${idx++}`);
    values.push(fields.is_active);
  }
  if (sets.length === 0) return getStaffById(userId, restaurantId);

  await query(
    `UPDATE users SET ${sets.join(', ')} WHERE id = $1 AND restaurant_id = $2`,
    values
  );
  return getStaffById(userId, restaurantId);
}

async function countOtherActiveManagers(restaurantId, excludeUserId) {
  const res = await query(
    `SELECT COUNT(*)::int AS n FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.restaurant_id = $1 AND r.is_system = TRUE AND u.is_active = TRUE AND u.id <> $2`,
    [restaurantId, excludeUserId]
  );
  return res.rows[0].n;
}

module.exports = { countOtherActiveManagers, listStaff, getStaffById, createStaff, updateStaff };