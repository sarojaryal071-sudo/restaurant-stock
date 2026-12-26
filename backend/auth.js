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
// requireAuth caches (per server process - a second server instance,
// or a restart, starts cold and rebuilds these from the database; they
// are never shared or persisted).
//
// - settingCache: the global 'requireAuth' setting. TTL 30s.
// - sessionCache: token -> { userId, restaurantId, role }, TTL 30s.
//   Permissions themselves are NOT stored here - they're resolved via
//   permissionsService.getEffectivePermissions(restaurantId, role),
//   which has its own cache shared across every token that resolves
//   to the same restaurant+role (see permissions.service.js).
//
// On a cache hit, requireAuth still confirms with one small indexed
// lookup that the account is still active, because that's the one
// piece of state that can change without any hook this module can
// reach: staff deactivation lives in backend/src/staff/*, which is
// outside this task's scope, so there's no in-scope place to call
// clearSessionCache(token) from the instant someone is deactivated.
// That one query is the deliberate exception to "0 queries on a
// cache hit" - without it, "deactivated user rejected on the very
// next request" could only be guaranteed after the cache's TTL
// expires. The clean fix is a one-line call to clearSessionCache
// (or clearAllSessionCaches) from staff.service.js's updateStaff.
//
// PIN changes need no invalidation at all: the PIN itself is never
// part of a cached entry. "Role change" has no invalidation hook for
// the same reason as deactivation, but it's moot today - nothing in
// this codebase changes a user's role after creation.
// -------------------------------------------------------------------
const CACHE_TTL_MS = 30 * 1000;

// -------------------------------------------------------------------
// Idle expiry. One setting for the whole app (override with the
// SESSION_IDLE_MINUTES environment variable). A session is expired when
// now - last_activity_at > sessionIdleMinutes. Only user-driven requests
// refresh it; requests sent with X-Background: 1 never do. The write is
// throttled to once per TOUCH_WRITE_MS per session.
// -------------------------------------------------------------------
const sessionIdleMinutes = Number(process.env.SESSION_IDLE_MINUTES) > 0 ? Number(process.env.SESSION_IDLE_MINUTES) : 15;
const TOUCH_WRITE_MS = 60 * 1000;
const EXPIRED_KEEP_DAYS = 7;

function isIdleExpired(lastActivityMs, nowMs, idleMinutes = sessionIdleMinutes) {
  return nowMs - lastActivityMs > idleMinutes * 60 * 1000;
}
function shouldWriteTouch(lastWriteMs, nowMs) {
  return nowMs - lastWriteMs >= TOUCH_WRITE_MS;
}
const isBackgroundRequest = (req) => String(req.headers['x-background'] || '') === '1';
const sessionCache = new Map();
let settingCache = { value: null, cachedAt: 0 };

function clearSessionCache(token) {
  sessionCache.delete(token);
}

// Drop every cached session of one user (role change / deactivation).
function clearSessionsForUser(userId) {
  for (const [token, entry] of sessionCache) {
    if (entry.userId === userId) sessionCache.delete(token);
  }
}

// Resolve effective permissions for a user's role (by role_id; the system
// Manager role is computed, never stored). Falls back to the legacy string
// role for rows that predate roles.
async function resolvePermissions(restaurantId, roleId, isSystem, legacyRole) {
  if (roleId) return permissionsService.getPermissionsByRoleId(restaurantId, roleId, !!isSystem);
  return permissionsService.getEffectivePermissions(restaurantId, legacyRole || 'staff');
}

function clearRequireAuthSettingCache() {
  settingCache = { value: null, cachedAt: 0 };
}

function clearAllAuthCaches() {
  sessionCache.clear();
  clearRequireAuthSettingCache();
  permissionsService.clearAllPermissionCaches();
}

const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of sessionCache) {
    if (now - entry.cachedAt > CACHE_TTL_MS) sessionCache.delete(token);
  }
}, 60 * 1000);
if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

// -------------------------------------------------------------------
// Session helpers
// -------------------------------------------------------------------
async function createSession(userId, restaurantId, userAgent) {
  const token = uuidv4();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await query(
    `INSERT INTO sessions (id, user_id, restaurant_id, token, created_at, expires_at, last_activity_at, device_label)
     VALUES ($1, $2, $3, $4, NOW(), $5, NOW(), $6)`,
    [uuidv4(), userId, restaurantId, token, expiresAt, userAgent === undefined ? null : require('./src/account/device').label(userAgent)]
  );
  query(`UPDATE users SET last_login_at = NOW() WHERE id = $1`, [userId]).catch(() => {});   // a timestamp only: feeds the inactivity flag
  return token;
}

// Refresh last_activity_at (at most once a minute unless forced). Fire and forget.
const lastWrite = new Map();   // token -> ms of the last write by this process
function touchSession(token, knownLastMs, force = false) {
  const now = Date.now();
  const seen = Math.max(lastWrite.get(token) || 0, knownLastMs || 0);
  if (!force && !shouldWriteTouch(seen, now)) return false;
  lastWrite.set(token, now);
  const c = sessionCache.get(token);
  if (c) c.lastActivityMs = now;
  query(`UPDATE sessions SET last_activity_at = NOW() WHERE token = $1`, [token]).catch(() => {});
  return true;
}

async function validateSession(token, background = false) {
  const res = await query(
    `SELECT s.user_id, s.restaurant_id, s.expires_at, s.last_activity_at, u.is_active, u.is_owner, u.restaurant_id AS user_restaurant_id, rs.status AS restaurant_status
     FROM sessions s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN restaurants rs ON rs.id = s.restaurant_id WHERE s.token = $1`,
    [token]
  );
  if (res.rows.length === 0) return null;
  const session = res.rows[0];
  if (new Date(session.expires_at) < new Date()) return null;
  const last = session.last_activity_at ? new Date(session.last_activity_at).getTime() : Date.now();
  if (isIdleExpired(last, Date.now())) return null;
  if (!background) touchSession(token, last);
  // The user's and the restaurant's current state come from the same query (live, never cached), so the socket check needs no second round trip.
  return { userId: session.user_id, restaurantId: session.restaurant_id, isActive: session.is_active === true, isOwner: session.is_owner === true,
    userRestaurantId: session.user_restaurant_id || null, status: session.restaurant_status || null };
}

async function deleteSession(token) {
  await query(`DELETE FROM sessions WHERE token = $1`, [token]);
  lastWrite.delete(token);
  clearSessionCache(token);
}

// -------------------------------------------------------------------
// Helper: get a restaurant object by ID
// -------------------------------------------------------------------
async function getRestaurant(restaurantId) {
  if (!restaurantId) return null;
  const res = await query(
    `SELECT r.*, cp.currency AS preset_currency, cp.timezone AS preset_timezone FROM restaurants r
       LEFT JOIN country_presets cp ON cp.code = r.country WHERE r.id = $1`, [restaurantId]);
  if (res.rows.length === 0) return null;
  const r = res.rows[0];
  return {
    id: r.id,
    name: r.name,
    displayName: r.display_name || r.name,
    logoUrl: r.logo_url || '',
    themeColor: r.theme_color || '',
    country: r.country || null,
    // Display and input only: the restaurant's own currency, else its country's default, else EUR (as before).
    currency: String(r.currency || r.preset_currency || 'EUR').toUpperCase(),
    // Same zone every server-side period filter uses (restaurants.timezone, else UTC): the browser asks for days in it.
    timezone: r.timezone || 'UTC'
  };
}

// -------------------------------------------------------------------
// Login handler
// -------------------------------------------------------------------
// LOGIN_FAILED audit entry with a reason code (unknown_user | bad_pin | locked). Never contains the PIN.
// 'locked' is written at most once a minute per name so a locked-out guesser cannot flood the log.
const lockedLogged = new Map();
function auditLoginFailure(username, restaurantId, reason, ip) {
  const name = String(username).replace(/[^\w@.\- ]/g, '?').slice(0, 60);
  if (reason === 'locked') {
    const k = name.toLowerCase() + '|' + ip, now = Date.now();
    if (lockedLogged.get(k) > now - 60000) return;
    lockedLogged.set(k, now);
    if (lockedLogged.size > 5000) for (const [kk, v] of lockedLogged) if (v < now - 60000) lockedLogged.delete(kk);
  }
  query(`INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp) VALUES ($1, 'LOGIN_FAILED', $2, NULL, $3, NOW())`,
    [uuidv4(), 'Failed login for "' + name + '" (reason: ' + reason + ')', restaurantId]).catch(() => {});
}

async function login(req, res) {
  const { username, pin } = req.body || {};
  if (!username || !pin) return res.json({ ok: false, code: 'INVALID_PIN', error: 'Username and PIN are required.' });

  // Type confusion: only strings (a PIN may arrive as a number from older clients). Owner passwords can be up to 128 characters.
  if (typeof username !== 'string' || !(typeof pin === 'string' || typeof pin === 'number') || username.length > 100 || String(pin).length > 128) {
    return res.json({ ok: false, code: 'INVALID_PIN', error: 'The PIN you entered is incorrect.' });
  }
  const guard = require('./src/loginGuard');
  const { verifyPin, verifyDummy, isLegacy, hashPinSecure } = require('./src/pinHash');
  const ip = guard.ipOf(req);
  const failBody = () => {
    // Same wording whether or not the name exists. From the 3rd wrong try on, say what the limit is.
    const hint = guard.failuresFor(username, ip) >= 3 ? ' After 5 wrong tries this name is locked for 15 minutes.' : '';
    return { ok: false, code: 'INVALID_PIN', error: 'The PIN you entered is incorrect.' + hint };
  };

  // Account type is decided by WHO the name belongs to (restaurant user or platform admin), never by the length or shape of the secret.
  const candidates = await query(
      `SELECT u.id, u.name, u.username, u.role, u.restaurant_id, u.role_id, u.must_change_pin, u.password_hash, u.is_owner, u.theme,
              r.name AS role_name, COALESCE(r.is_system, FALSE) AS role_is_system
       FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
       WHERE u.username = $1 AND u.is_active = TRUE`,
          [username]
  );
  let adminExists = false;
  if (process.env.PLATFORM_ADMIN_ENABLED === 'true') {
    adminExists = (await query(`SELECT 1 FROM platform_admins WHERE lower(username) = $1`, [username.trim().toLowerCase()])).rows.length > 0;
  }
  // Platform administrator: their own password check, throttling, lockout and 2FA run exactly as before.
  const viaAdmin = () => {
    const proxy = { json: (body) => {
      return res.json(body);
    } };
    return require('./src/platform/platformAuth').tryLogin(req, proxy);
  };

  // A name that belongs only to a platform admin keeps its own silent lockout and limiter, exactly as before.
  // Every other name (restaurant user or unknown) gets the same visible throttle, so those two cannot be told apart.
  if (adminExists && !candidates.rows.length) return viaAdmin();
  const wait = guard.blockedFor(username, ip);
  if (wait > 0) {
    res.set('Retry-After', String(wait));
    auditLoginFailure(username, null, 'locked', ip);
    return res.status(429).json({ ok: false, code: 'TOO_MANY_ATTEMPTS', error: 'Too many failed attempts. Try again in ' + Math.max(1, Math.ceil(wait / 60)) + ' minute(s).' });
  }
  // Same work whether or not the username exists, so response time does not reveal which usernames are real.
  // A secret made only of digits and spaces may have been typed with spaces ("12 34 56"): retry once without them.
  let matched = null;
  if (!candidates.rows.length) await verifyDummy(pin);
  const raw = String(pin), stripped = raw.replace(/\s+/g, '');
  for (const row of candidates.rows) {
    if (matched) continue;
    if (await verifyPin(raw, row.password_hash)) matched = row;
    else if (stripped !== raw && /^[\d\s]+$/.test(raw) && stripped && await verifyPin(stripped, row.password_hash)) matched = row;
  }
  const userRes = { rows: matched ? [matched] : [] };

  if (userRes.rows.length === 0) {
    if (adminExists) return viaAdmin();   // a name that is both a restaurant user and an admin: the admin password may be the one typed
    guard.recordFailure(username, ip);
    auditLoginFailure(username, candidates.rows[0] ? candidates.rows[0].restaurant_id : null, candidates.rows.length ? 'bad_pin' : 'unknown_user', ip);
    return res.json(failBody());
  }
  guard.clearUser(username);   // a correct PIN clears every wrong-try counter for this name
  guard.recordSuccess(username, ip);
  if (isLegacy(matched.password_hash)) {
    // Upgrade the old unsalted hash to salted scrypt now that the PIN is known to be right.
    hashPinSecure(pin).then((h) => query(`UPDATE users SET password_hash = $1 WHERE id = $2 AND password_hash = $3`, [h, matched.id, matched.password_hash])).catch(() => {});
  }

  const user = userRes.rows[0];
  let restStatus = 'active';
  {
    const st = await query(`SELECT status FROM restaurants WHERE id = $1`, [user.restaurant_id]);
    restStatus = st.rows[0] ? st.rows[0].status : 'active';
    if (process.env.PLATFORM_ADMIN_ENABLED === 'true' && st.rows[0] && st.rows[0].status === 'suspended') {
      return res.json({ ok: false, code: 'RESTAURANT_SUSPENDED', error: 'This restaurant account is suspended. Please contact support.' });
    }
  }
  const role = (user.role_id ? user.role_is_system === true : user.role === 'manager') ? 'manager' : 'staff';
  const roleName = user.role_name || (role === 'manager' ? 'Manager' : 'Staff');

  // Restaurant lookup and permission resolution don't depend on each
  // other - run them together instead of one after the other. Session
  // creation needs user.id/restaurant_id, which are already in hand,
  // so it joins the same Promise.all rather than waiting on either.
  const [restaurant, permissions, token] = await Promise.all([
    getRestaurant(user.restaurant_id),
    resolvePermissions(user.restaurant_id, user.role_id, user.role_is_system, role),
    createSession(user.id, user.restaurant_id, req.headers['user-agent'])
  ]);
  if (!restaurant) return res.json({ ok: false, code: 'SERVER_ERROR', error: 'Restaurant not found.' });

  // Housekeeping without cron: drop sessions expired for more than a week.
  query(`DELETE FROM sessions WHERE last_activity_at < NOW() - make_interval(mins => $1)`,
    [sessionIdleMinutes + EXPIRED_KEEP_DAYS * 24 * 60]).catch(() => {});

  // The LOGIN log entry is a record of what happened, not something
  // the login response depends on - don't make the user wait on it.
  query(
    `INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp)
     VALUES ($1, 'LOGIN', $2, $3, $4, NOW())`,
    [uuidv4(), `User "${user.name}" logged in`, user.id, user.restaurant_id]
  ).catch(err => console.error('Failed to write LOGIN log:', err));

  return res.json({
    ok: true,
    token,
          user: { id: user.id, name: user.name, username: user.username, role, roleId: user.role_id || null, roleName, isOwner: user.is_owner === true, theme: user.theme || null },
    permissions: NOT_APPROVED.has(restStatus) ? {} : permissions,
    restaurant,
    ...(NOT_APPROVED.has(restStatus) ? { onboarding: { status: restStatus } } : {}),
    ...(user.must_change_pin ? { mustChangePin: true } : {}),
    ...(NOT_APPROVED.has(restStatus) ? {} : await require('./src/support/extras').forSession(user.restaurant_id, user.is_owner === true))
  });
}

// -------------------------------------------------------------------
// Logout handler
// -------------------------------------------------------------------
async function logout(req, res) {
  const token = tokenOf(req);
  if (token) {
    if (process.env.PLATFORM_ADMIN_ENABLED === 'true') require('./src/support/hub').disconnectToken(token);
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
// The session token is accepted ONLY as `Authorization: Bearer <token>`: a token in a URL, query string or body is ignored,
// so it can never end up in access logs, browser history or Referer headers.
function bearerOf(headers) {
  const h = String((headers && headers.authorization) || '');
  return /^Bearer\s+\S+$/i.test(h.trim()) ? h.trim().replace(/^Bearer\s+/i, '') : '';
}
function tokenOf(req) { return bearerOf(req.headers); }

async function getRequireAuthSetting() {
  // Fail CLOSED in production: whatever the stored value is (missing, 'false', garbage), a token is required.
  if (process.env.NODE_ENV === 'production') return 'true';
  const now = Date.now();
  if (settingCache.value !== null && (now - settingCache.cachedAt) < CACHE_TTL_MS) {
    return settingCache.value;
  }
  const settingRes = await query(`SELECT value FROM settings WHERE key = 'requireAuth'`);
  const value = settingRes.rows.length > 0 ? settingRes.rows[0].value : 'false';
  settingCache = { value, cachedAt: now };
  return value;
}

// While a temporary PIN is active only these calls work: choosing a new PIN, reading who I am, signing out.
const PIN_CHANGE_OK = new Set(['/api/change-pin', '/api/account/change-pin', '/api/account/me', '/api/logout']);

// Restaurant statuses that have not been approved by the platform owner.
const NOT_APPROVED = new Set(['pending', 'declined']);
// The ONLY calls a non-approved account may make: read its status, answer a question, sign out, and a few "my account" basics.
const GATE_ALLOW = new Set(['GET /api/onboarding/status', 'POST /api/onboarding/reply', 'POST /api/logout', 'GET /api/account/me',
  'POST /api/account/change-pin', 'POST /api/change-pin', 'GET /api/account/theme', 'PUT /api/account/theme', 'POST /api/session/touch']);
function gateAllows(req) {
  const path = String(req.originalUrl || '').split('?')[0].replace(/\/+$/, '');
  return GATE_ALLOW.has(String(req.method).toUpperCase() + ' ' + path);
}

async function requireAuth(req, res, next) {
  const requireAuthSetting = await getRequireAuthSetting();

  if (requireAuthSetting !== 'true') {
    try {
      const restRes = await query(`SELECT id FROM restaurants ORDER BY created_at LIMIT 1`);
      const restaurantId = restRes.rows.length > 0 ? restRes.rows[0].id : null;
      const permissions = await permissionsService.getEffectivePermissions(restaurantId, 'staff');
      req.auth = { restaurantId, userId: null, role: 'staff', permissions };
      return next();
    } catch (err) {
      req.auth = { restaurantId: null, userId: null, role: 'staff', permissions: {} };
      return next();
    }
  }

  const token = tokenOf(req);
  if (!token) {
    return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Missing authentication token.' });
  }

  const now = Date.now();
  const expired = (res) => res.status(401).json({ ok: false, code: 'SESSION_EXPIRED', error: 'Signed out after ' + sessionIdleMinutes + ' minutes of inactivity.' });
  let session = sessionCache.get(token);
  let mustChangePin = false;
  let rStatus;   // the restaurant's status as read from the DATABASE by this request's own query (undefined until read; never cached)

  // A cached entry that looks idle-expired may just be stale (another
  // instance refreshed it): re-read the database before deciding.
  if (session && isIdleExpired(session.lastActivityMs, now)) { sessionCache.delete(token); session = null; }

  if (session && (now - session.cachedAt) < CACHE_TTL_MS) {
    // ONE query: the user's liveness AND the restaurant's current status (a left join, so a missing restaurant reads as null and is refused below).
    const liveRes = await query(
      `SELECT u.is_active, u.role_id, u.must_change_pin, u.is_owner, rs.status AS restaurant_status
       FROM users u LEFT JOIN restaurants rs ON rs.id = $2 WHERE u.id = $1`, [session.userId, session.restaurantId]);
    if (liveRes.rows.length === 0 || !liveRes.rows[0].is_active) {
      sessionCache.delete(token);
      return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
    }
    mustChangePin = liveRes.rows[0].must_change_pin === true;
    rStatus = liveRes.rows[0].restaurant_status || null;
    session.isOwner = liveRes.rows[0].is_owner === true;   // ownership transfers apply immediately
    // A role change made on another server instance is picked up here.
    if ((liveRes.rows[0].role_id || null) !== (session.roleId || null)) {
      sessionCache.delete(token);
      session = null; rStatus = undefined;
    }
  }
  if (!session || (now - session.cachedAt) >= CACHE_TTL_MS) {
    const result = await query(
      `SELECT s.user_id, s.restaurant_id, s.expires_at, s.last_activity_at, u.role, u.is_active, u.role_id, u.must_change_pin, u.is_owner,
              r.name AS role_name, COALESCE(r.is_system, FALSE) AS role_is_system, rs.status AS restaurant_status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN restaurants rs ON rs.id = s.restaurant_id
       WHERE s.token = $1`,
      [token]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
    }
    const row = result.rows[0];
    if (new Date(row.expires_at) < new Date() || !row.is_active) {
      sessionCache.delete(token);
      return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
    }
    mustChangePin = row.must_change_pin === true;
    rStatus = row.restaurant_status || null;
    const lastMs = row.last_activity_at ? new Date(row.last_activity_at).getTime() : now;
    if (isIdleExpired(lastMs, now)) { sessionCache.delete(token); return expired(res); }
    const isMgr = row.role_id ? row.role_is_system === true : row.role === 'manager';
    session = {
      userId: row.user_id, restaurantId: row.restaurant_id,
      role: isMgr ? 'manager' : 'staff',
      roleId: row.role_id || null, roleName: row.role_name || (isMgr ? 'Manager' : 'Staff'),
      roleIsSystem: isMgr, isOwner: row.is_owner === true, cachedAt: now, lastActivityMs: lastMs
    };
    sessionCache.set(token, session);
  }
  if (isIdleExpired(session.lastActivityMs, now)) { sessionCache.delete(token); return expired(res); }

  // A temporary PIN (set by the platform admin) must be replaced before anything else works.
  if (mustChangePin && !PIN_CHANGE_OK.has(String(req.originalUrl || '').split('?')[0])) {
    return res.json({ ok: false, code: 'PIN_CHANGE_REQUIRED', error: 'Choose a new PIN to continue.' });
  }


  // ---- ONBOARDING GATE (deny by default) -------------------------------------------------------------------------
  // The restaurant's status is read from the DATABASE on every request: never from the token, the session cache or the client.
  // A restaurant that is not approved ('pending' or 'declined') may use ONLY the allow-list below; every route, action, socket
  // event and the team chat that is added later is refused automatically.
  // It arrives in the SAME query that checked the session/user above (no separate round trip), so it is exactly as live as before.
  if (!rStatus) return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
  if (NOT_APPROVED.has(rStatus) && !gateAllows(req)) {
    return res.status(403).json({ ok: false, code: 'ONBOARDING_NOT_APPROVED', error: 'Your request has not been approved yet.' });
  }

  // The single place a session is refreshed: user-driven requests only.
  if (!isBackgroundRequest(req)) touchSession(token, session.lastActivityMs);
  req.sessionToken = token;

  const permissions = await resolvePermissions(session.restaurantId, session.roleId, session.roleIsSystem, session.role);
  req.auth = {
    restaurantStatus: rStatus,
    restaurantId: session.restaurantId,
    userId: session.userId,
    role: session.role,
    roleId: session.roleId,
    roleName: session.roleName,
    isOwner: session.isOwner === true,
    permissions
  };
  next();
}

// POST /api/change-pin  { currentPin, newPin }  (requireAuth; also the only call allowed while a PIN change is required)
async function changePin(req, res) {
  const { currentPin, newPin, newPassword } = req.body || {};
  if (!req.auth.userId) return res.json({ ok: false, code: 'FORBIDDEN', error: 'Not available.' });
  const { verifyPin, hashPinSecure } = require('./src/pinHash');
  const cur = await query(`SELECT password_hash, is_owner, credential_type FROM users WHERE id = $1 AND is_active = TRUE`, [req.auth.userId]);
  const me = cur.rows[0];
  let secret, type;
  try {
    if (newPassword !== undefined && newPassword !== null && newPassword !== '') {
      // Only owners may choose a free password; staff keep 4-6 digit PINs (managers create those for them).
      if (!me || me.is_owner !== true) return res.json({ ok: false, code: 'FORBIDDEN', error: 'Only the owner can use a password. Staff use a 4-6 digit PIN.' });
      secret = require('./src/credential').assertPassword(newPassword); type = 'password';
    } else {
      if (me && me.credential_type === 'password') return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'This account uses a password. Enter a new password.' });
      secret = require('./src/pin').assertStrongPin(newPin); type = 'pin';
    }
  } catch (e) { return res.json({ ok: false, ...e }); }
  if (secret === String(currentPin)) return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Choose a ' + (type === 'password' ? 'password' : 'PIN') + ' different from the current one.' });
  const ip = require('./src/loginGuard').ipOf(req), gk = 'chg:' + req.auth.userId;
  const guard = require('./src/loginGuard');
  if (guard.blockedFor(gk, ip) > 0) return res.status(429).json({ ok: false, code: 'TOO_MANY_ATTEMPTS', error: 'Too many failed attempts. Try again later.' });
  if (!me || !(await verifyPin(currentPin == null ? '' : currentPin, me.password_hash))) {
    guard.recordFailure(gk, ip);
    return res.json({ ok: false, code: 'INVALID_PIN', error: 'The current ' + (me && me.credential_type === 'password' ? 'password' : 'PIN') + ' you entered is incorrect.' });
  }
  await query(`UPDATE users SET password_hash = $1, credential_type = $2, must_change_pin = FALSE WHERE id = $3`, [await hashPinSecure(secret), type, req.auth.userId]);
  // Every other signed-in device of this person is signed out; this one stays.
  await query(`DELETE FROM sessions WHERE user_id = $1 AND token <> $2`, [req.auth.userId, req.sessionToken]);
  clearSessionsForUser(req.auth.userId);
  clearSessionCache(req.sessionToken);
  await query(`INSERT INTO logs (id, action, details, user_id, restaurant_id, timestamp) VALUES ($1, $2, $3, $4, $5, NOW())`,
    [uuidv4(), type === 'password' ? 'PASSWORD_CHANGED' : 'PIN_CHANGED', type === 'password' ? 'Owner set a password' : 'User changed their PIN', req.auth.userId, req.auth.restaurantId]).catch(() => {});
  res.json({ ok: true, credentialType: type });
}

module.exports = {
  tokenOf,
  bearerOf,
  changePin,
  sessionIdleMinutes,
  isIdleExpired,
  shouldWriteTouch,
  touchSession,
  hashPin,
  createSession,
  validateSession,
  deleteSession,
  login,
  logout,
  requireAuth,
  getRestaurant,
  clearSessionCache,
  clearSessionsForUser,
  resolvePermissions,
  clearRequireAuthSettingCache,
  clearAllAuthCaches,
  NOT_APPROVED
};
