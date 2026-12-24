'use strict';
const crypto = require('crypto');
const { query } = require('../../database');
const { verifyPassword, DUMMY_HASH, MIN_LENGTH } = require('./passwords');
const { limited } = require('./rateLimit');
const { audit } = require('./audit');
const { listFor } = require('./permissions');

const GENERIC = { ok: false, code: 'INVALID_PIN', error: 'The PIN you entered is incorrect.' };   // same text as a restaurant login failure
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const SESSION_HOURS = 24;

const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
// The LAST x-forwarded-for entry is the one our own proxy appended; the first is client-controlled and spoofable.
const ipOf = (req) => String((req.headers['x-forwarded-for'] || req.ip || '')).split(',').pop().trim();

// Login for credentials that can only be a platform admin password (>= 12 chars; restaurant PINs are 4-6 digits).
// ALWAYS answers (success or the same generic failure) and ALWAYS spends one scrypt, whether or not the username exists.
async function tryLogin(req, res) {
  const { username, pin } = req.body;
  const password = String(pin);
  const name = String(username || '').trim().toLowerCase();
  const ip = ipOf(req);
  const ipLimited = limited('pl-ip:' + ip, 30, WINDOW_MS);
  const nameLimited = limited('pl-user:' + name, 30, WINDOW_MS);   // also covers unknown names, so lockout is not an oracle
  const r = await query(`SELECT * FROM platform_admins WHERE lower(username) = $1`, [name]);
  const admin = r.rows[0] || null;
  const now = Date.now();
  const locked = !!(admin && admin.locked_until && new Date(admin.locked_until).getTime() > now);
  const ok = await verifyPassword(password, admin ? admin.password_hash : DUMMY_HASH);   // constant work

  if (!admin || admin.disabled || locked || ipLimited || nameLimited || !ok) {
    if (admin && !locked && !admin.disabled) {
      const stale = !admin.first_failed_at || now - new Date(admin.first_failed_at).getTime() > WINDOW_MS;
      const count = stale ? 1 : admin.failed_logins + 1;
      await query(
        `UPDATE platform_admins SET failed_logins = $2, first_failed_at = $3, locked_until = $4 WHERE id = $1`,
        [admin.id, count, stale ? new Date(now) : admin.first_failed_at, count >= MAX_FAILS ? new Date(now + WINDOW_MS) : null]);
      if (count >= MAX_FAILS) await audit(admin, 'ADMIN_LOCKED', null, { reason: 'too many failed logins' }, ip);
    }
    return res.json(GENERIC);
  }
  await query(`UPDATE platform_admins SET failed_logins = 0, first_failed_at = NULL, locked_until = NULL, last_login_at = NOW() WHERE id = $1`, [admin.id]);
  const token = crypto.randomBytes(32).toString('hex');
  await query(
    `INSERT INTO platform_sessions (admin_id, token_hash, expires_at) VALUES ($1, $2, NOW() + make_interval(hours => $3))`,
    [admin.id, sha(token), SESSION_HOURS]);
  query(`DELETE FROM platform_sessions WHERE last_activity_at < NOW() - INTERVAL '8 days' OR expires_at < NOW() - INTERVAL '1 day'`).catch(() => {});
  await audit(admin, 'ADMIN_LOGIN', null, null, ip);
  return res.json({ ok: true, kind: 'platform', token, admin: { id: admin.id, username: admin.username, role: admin.role, permissions: listFor(admin.role) } });
}

// Middleware for /api/platform/*: accepts ONLY platform_sessions tokens (a restaurant token is simply "not found").
function tokenOf(req) {
  const h = String(req.headers.authorization || '');
  if (h.startsWith('Bearer ')) return h.slice(7).trim();
  return (req.body && req.body.token) || req.query.token || '';
}
async function requirePlatformAuth(req, res, next) {
  try {
    const token = tokenOf(req);
    if (!token || typeof token !== 'string') return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Sign in again.' });
    const { sessionIdleMinutes } = require('../../auth');
    const r = await query(
      `SELECT s.id AS sid, s.last_activity_at, s.expires_at, a.id, a.username, a.role, a.disabled
       FROM platform_sessions s JOIN platform_admins a ON a.id = s.admin_id WHERE s.token_hash = $1`, [sha(token)]);
    const row = r.rows[0];
    if (!row || row.disabled || new Date(row.expires_at) < new Date()) return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Sign in again.' });
    if (Date.now() - new Date(row.last_activity_at).getTime() > sessionIdleMinutes * 60 * 1000) {
      await query(`DELETE FROM platform_sessions WHERE id = $1`, [row.sid]);
      return res.status(401).json({ ok: false, code: 'SESSION_EXPIRED', error: 'Signed out after ' + sessionIdleMinutes + ' minutes of inactivity.' });
    }
    if (String(req.headers['x-background'] || '') !== '1') query(`UPDATE platform_sessions SET last_activity_at = NOW() WHERE id = $1`, [row.sid]).catch(() => {});
    req.platform = { sessionId: row.sid, id: row.id, username: row.username, role: row.role, token, ip: ipOf(req) };
    next();
  } catch (e) { next(e); }
}

// Creates a platform session for an admin and returns the raw token (only its hash is stored).
async function issueSession(adminId) {
  const token = crypto.randomBytes(32).toString('hex');
  await query(`INSERT INTO platform_sessions (admin_id, token_hash, expires_at) VALUES ($1, $2, NOW() + make_interval(hours => $3))`, [adminId, sha(token), SESSION_HOURS]);
  return token;
}

async function logout(req, res) {
  await query(`DELETE FROM platform_sessions WHERE id = $1`, [req.platform.sessionId]);
  res.json({ ok: true });
}

module.exports = { tryLogin, requirePlatformAuth, logout, issueSession, sha, ipOf, MIN_LENGTH };
