'use strict';
const crypto = require('crypto');
const { query } = require('../../database');
const { verifyPassword, DUMMY_HASH, MIN_LENGTH } = require('./passwords');
const { limited, refund } = require('./rateLimit');
const { audit } = require('./audit');
const { listFor } = require('./permissions');
const lockout = require('./lockout');
const tf = require('./twofactor.service');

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
    if (admin && !locked && !admin.disabled) await lockout.bump(admin, ip, now);
    return res.json(GENERIC);
  }
  refund('pl-ip:' + ip); refund('pl-user:' + name);   // the password was right: not a guess (a wrong code below still counts through the lockout)
  if (admin.totp_enabled) {
    // Second step: a 6-digit authenticator code or a single-use recovery code. A missing code is a prompt, not a failure; a wrong one counts toward the lockout.
    if (!tf.keyAvailable()) { console.error('platform 2FA is enabled for an account but PLATFORM_2FA_KEY is not set: sign-in refused'); return res.json(GENERIC); }
    const code = String(req.body.code == null ? '' : req.body.code).trim().slice(0, 40);
    if (!code) return res.json({ ok: false, code: 'TOTP_REQUIRED', error: 'Enter the 6-digit code from your authenticator app, or a recovery code.' });
    const v = await tf.verifyCode(admin, code);
    if (!v.ok) { await lockout.bump(admin, ip, now); return res.json({ ok: false, code: 'INVALID_CODE', error: 'That code is not correct.' }); }
    if (v.via === 'recovery') await audit(admin, 'ADMIN_2FA_RECOVERY_USED', null, null, ip);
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
function tokenOf(req) { return require('../../auth').bearerOf(req.headers); }   // header only; a token in the URL or body is ignored
async function requirePlatformAuth(req, res, next) {
  try {
    const token = tokenOf(req);
    if (!token || typeof token !== 'string') return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Sign in again.' });
    const { sessionIdleMinutes } = require('../../auth');
    const r = await query(
      `SELECT s.id AS sid, s.last_activity_at, s.expires_at, a.id, a.username, a.role, a.disabled, a.totp_enabled
       FROM platform_sessions s JOIN platform_admins a ON a.id = s.admin_id WHERE s.token_hash = $1`, [sha(token)]);
    const row = r.rows[0];
    if (!row || row.disabled || new Date(row.expires_at) < new Date()) return res.status(401).json({ ok: false, code: 'UNAUTHORIZED', error: 'Sign in again.' });
    if (Date.now() - new Date(row.last_activity_at).getTime() > sessionIdleMinutes * 60 * 1000) {
      await query(`DELETE FROM platform_sessions WHERE id = $1`, [row.sid]);
      return res.status(401).json({ ok: false, code: 'SESSION_EXPIRED', error: 'Signed out after ' + sessionIdleMinutes + ' minutes of inactivity.' });
    }
    if (String(req.headers['x-background'] || '') !== '1') query(`UPDATE platform_sessions SET last_activity_at = NOW() WHERE id = $1`, [row.sid]).catch(() => {});
    req.platform = { sessionId: row.sid, id: row.id, username: row.username, role: row.role, token, ip: ipOf(req), twoFactor: !!row.totp_enabled };
    // PLATFORM_REQUIRE_2FA=true: until the admin has enrolled, only the enrolment calls (and sign-out) are open.
    if (tf.required() && !row.totp_enabled && !/^\/(me|logout|account\/2fa(\/(begin|enable))?)\/?$/.test(req.path)) {
      return res.status(403).json({ ok: false, code: 'TWO_FACTOR_REQUIRED', error: 'Set up two-factor sign-in (My account) before using the console.' });
    }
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
