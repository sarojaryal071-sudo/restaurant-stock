const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { query } = require('./database');
const permissionsService = require('./src/permissions/permissions.service');

// -------------------------------------------------------------------
// PIN Hashing
// -------------------------------------------------------------------
function hashPin(pin) {
  return crypto.createHash('sha256').update(String(pin)).digest('hex');
}

// -------------------------------------------------------------------
// requireAuth cache
//
// Keyed by session token. Caches the resolved role + permissions for up
// to CACHE_TTL_MS so a repeat request skips the permission-definitions
// join entirely. Every request still confirms, with one small indexed
// lookup, that the account is still active and that role_permissions
// hasn't changed since the entry was cached - so a deactivation or a
// permission save takes effect on the very next request rather than
// waiting out the TTL.
// -------------------------------------------------------------------
const CACHE_TTL_MS = 30 * 1000;
const authCache = new Map();
let settingCache = { value: null, cachedAt: 0 };

function clearAuthCache(token) {
  authCache.delete(token);
}

function clearAllAuthCaches() {
  authCache.clear();
  settingCache = { value: null, cachedAt: 0 };
}

const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of authCache) {
    if (now - entry.cachedAt > CACHE_TTL_MS) authCache.delete(token);
  }
}, 60 * 1000);
if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

function buildPermissions(rows) {
  const permissions = {};
  for (const row of rows) {
    if (!row.module) continue;
    if (!permissions[row.module]) permissions[row.module] = {};
    permissions[row.module][row.permission] = row.allowed;
  }
  return permissions;
}

// -------------------------------------------------------------------
// Session helpers
// -------------------------------------------------------------------
async function createSession(userId, restaurantId) {
  const token = uuidv4();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await query(
    `INSERT INTO sessions (id, user_id, restaurant_id, token, created_at, expires_at)
     VALUES ($1, $2, $3, $4, NOW(), $5)`,
    [uuidv4(), userId, restaurantId, token, expiresAt]
  );
  return token;
}

async function validateSession(token) {
  const res = await query(
    `SELECT user_id, restaurant_id, expires_at FROM sessions WHERE token = $1`,
    [token]
  );
  if (res.rows.length === 0) return null;
  const session = res.rows[0];
  if (new Date(session.expires_at) < new Date()) return null;
  return { userId: session.user_id, restaurantId: session.restaurant_id };
}

async function deleteSession(token) {
  await query(`DELETE FROM sessions WHERE token = $1`, [token]);
  clearAuthCache(token);
}



// -------------------------------------------------------------------
// Helper: get a restaurant object by ID
// -------------------------------------------------------------------
async function getRestaurant(restaurantId) {
  if (!restaurantId) return null;
  const res = await query(`SELECT * FROM restaurants WHERE id = $1`, [restaurantId]);
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    id: r.id,
    name: r.name,
    displayName: r.display_name || r.name,
    logoUrl: r.logo_url || '',
    themeColor: r.theme_color || ''
  };
}

// -------------------------------------------------------------------
// Login handler
// -------------------------------------------------------------------
async function login(req, res) {
  const { username, pin } = req.body;
  if (!username || !pin) return res.json({ ok: false, code: 'INVALID_PIN', error: 'Username and PIN are required.' });

  const hash = hashPin(pin);
  const userRes = await query(
      `SELECT u.id, u.name, u.username, u.role, u.restaurant_id
       FROM users u
       WHERE u.username = $1 AND u.password_hash = $2 AND u.is_active = TRUE`,
          [req.body.username, hash]
  );

  if (userRes.rows.length === 0) {
    return res.json({ ok: false, code: 'INVALID_PIN', error: 'The PIN you entered is incorrect.' });
  }

  const user = userRes.rows[0];
  const role = user.role || 'staff';
  const restaurant = await getRestaurant(user.restaurant_id);
  if (!restaurant) return res.json({ ok: false, code: 'SERVER_ERROR', error: 'Restaurant not found.' });

  const token = await createSession(user.id, user.restaurant_id);
  const permissions = await permissionsService.getEffectivePermissions(user.restaurant_id, role);

  await query(
    `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp)
     VALUES ($1, 'LOGIN', $2, $3, $4, NOW())`,
    [uuidv4(), `User "${user.name}" logged in`, user.id, user.restaurant_id]
  );

  return res.json({
    ok: true,
    token,
          user: { id: user.id, name: user.name, username: user.username, role },
    permissions,
    restaurant
  });
}

// -------------------------------------------------------------------
// Logout handler
// -------------------------------------------------------------------
async function logout(req, res) {
  const token = req.body.token || req.query.token;
  if (token) {
    await deleteSession(token);
    await query(
      `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp)
       VALUES ($1, 'LOGOUT', 'User logged out', NULL, NULL, NOW())`,
      [uuidv4()]
    );
  }
  return res.json({ ok: true });
}

// -------------------------------------------------------------------
// Middleware: requireAuth
// -------------------------------------------------------------------
async function getRequireAuthSetting() {
  const now = Date.now();
  if (settingCache.value !== null && (now - settingCache.cachedAt) < CACHE_TTL_MS) {
    return settingCache.value;
  }
  const settingRes = await query(`SELECT value FROM settings WHERE key = 'requireAuth'`);
  const value = settingRes.rows.length > 0 ? settingRes.rows[0].value : 'false';
  settingCache = { value, cachedAt: now };
  return value;
}

async function requireAuth(req, res, next) {
  const requireAuthSetting = await getRequireAuthSetting();

  if (requireAuthSetting !== 'true') {
    try {
      const legacyRes = await query(`
        WITH r AS (SELECT id FROM restaurants ORDER BY created_at LIMIT 1)
        SELECT (SELECT id FROM r) AS restaurant_id, pd.module, pd.permission,
               COALESCE(rp.allowed, FALSE) AS allowed
        FROM permission_definitions pd
        LEFT JOIN role_permissions rp
          ON rp.module = pd.module AND rp.permission = pd.permission
          AND rp.restaurant_id = (SELECT id FROM r) AND rp.role = 'staff'
        WHERE pd.enabled = TRUE
        ORDER BY pd.sort_order ASC
      `);
      const restaurantId = legacyRes.rows.length > 0 ? legacyRes.rows[0].restaurant_id : null;
      const permissions = buildPermissions(legacyRes.rows);
      req.auth = { restaurantId, userId: null, role: 'staff', permissions };
      return next();
    } catch (err) {
      req.auth = { restaurantId: null, userId: null, role: 'staff', permissions: {} };
      return next();
    }
  }

  const token = req.body.token || req.query.token;
  if (!token) {
    return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Missing authentication token.' });
  }

  const now = Date.now();
  const cached = authCache.get(token);

  if (cached && (now - cached.cachedAt) < CACHE_TTL_MS) {
    const liveRes = await query(
      `SELECT u.is_active,
              (SELECT MAX(rp.updated_at) FROM role_permissions rp
               WHERE rp.restaurant_id = $1 AND rp.role = $2) AS perms_updated_at
       FROM users u WHERE u.id = $3`,
      [cached.restaurantId, cached.role, cached.userId]
    );
    const live = liveRes.rows[0];
    if (!live || !live.is_active) {
      authCache.delete(token);
      return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
    }
    const livePermsUpdatedAt = live.perms_updated_at ? new Date(live.perms_updated_at).getTime() : null;
    if (livePermsUpdatedAt === cached.permsUpdatedAt) {
      req.auth = {
        restaurantId: cached.restaurantId,
        userId: cached.userId,
        role: cached.role,
        permissions: cached.permissions
      };
      return next();
    }
    authCache.delete(token);
  }

  const result = await query(
    `WITH ctx AS (
       SELECT s.user_id, s.restaurant_id, s.expires_at, u.role, u.is_active
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = $1
     )
     SELECT ctx.user_id, ctx.restaurant_id, ctx.expires_at, ctx.role, ctx.is_active,
            (SELECT MAX(rp2.updated_at) FROM role_permissions rp2
             WHERE rp2.restaurant_id = ctx.restaurant_id AND rp2.role = ctx.role) AS perms_updated_at,
            pd.module, pd.permission, COALESCE(rp.allowed, FALSE) AS allowed
     FROM ctx
     LEFT JOIN permission_definitions pd ON pd.enabled = TRUE
     LEFT JOIN role_permissions rp
       ON rp.module = pd.module AND rp.permission = pd.permission
       AND rp.restaurant_id = ctx.restaurant_id AND rp.role = ctx.role
     ORDER BY pd.sort_order ASC`,
    [token]
  );

  if (result.rows.length === 0) {
    return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
  }

  const first = result.rows[0];
  if (new Date(first.expires_at) < new Date() || !first.is_active) {
    authCache.delete(token);
    return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
  }

  const role = first.role || 'staff';
  const permissions = buildPermissions(result.rows);
  const permsUpdatedAt = first.perms_updated_at ? new Date(first.perms_updated_at).getTime() : null;

  authCache.set(token, {
    restaurantId: first.restaurant_id,
    userId: first.user_id,
    role,
    permissions,
    permsUpdatedAt,
    cachedAt: now
  });

  req.auth = { restaurantId: first.restaurant_id, userId: first.user_id, role, permissions };
  next();
}

module.exports = {
  hashPin,
  createSession,
  validateSession,
  deleteSession,
  login,
  logout,
  requireAuth,
  getRestaurant,
  clearAuthCache,
  clearAllAuthCaches
};
