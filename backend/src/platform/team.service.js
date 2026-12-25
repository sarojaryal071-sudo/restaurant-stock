'use strict';
// Platform admin team: list, invite, re-issue, cancel, role change, disable/enable, accept invite, change own password.
const crypto = require('crypto');
const { query, transaction } = require('../../database');
const { hashPassword, verifyPassword, DUMMY_HASH, MIN_LENGTH } = require('./passwords');
const { ROLES } = require('./permissions');

const USERNAME = /^[a-zA-Z0-9._-]{3,40}$/;
const INVITE_HOURS = 48;
const MAX_PASSWORD = 200;
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const fail = (code, error) => { const e = new Error(error); e.code = code; e.error = error; throw e; };
const INVALID_INVITE = () => fail('INVALID_INVITE', 'This invitation link is not valid. Ask for a new one.');   // same text for unknown, used, expired, revoked
const hub = () => require('../support/hub');

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_LENGTH) fail('PASSWORD_TOO_SHORT', 'The password must be at least ' + MIN_LENGTH + ' characters.');
  if (pw.length > MAX_PASSWORD) fail('PASSWORD_TOO_LONG', 'The password is too long.');
}

async function list() {
  const a = await query(`SELECT id, username, role, disabled, last_login_at, created_at, locked_until, totp_enabled FROM platform_admins ORDER BY lower(username)`);
  const i = await query(
    `SELECT i.id, i.username, i.role, i.created_at, i.expires_at FROM platform_admin_invites i
     WHERE i.used_at IS NULL AND i.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM platform_admins p WHERE lower(p.username) = lower(i.username))
     ORDER BY i.created_at DESC`);
  const seen = new Set();
  const invites = i.rows.filter(r => { const k = r.username.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  return [
    ...a.rows.map(r => ({ kind: 'admin', id: r.id, username: r.username, role: r.role, status: r.disabled ? 'disabled' : 'active', twoFactor: !!r.totp_enabled, lastLoginAt: r.last_login_at, createdAt: r.created_at })),
    ...invites.map(r => ({ kind: 'invite', id: r.id, username: r.username, role: r.role, status: 'invited', createdAt: r.created_at, expiresAt: r.expires_at, expired: new Date(r.expires_at) < new Date() }))
  ];
}

async function newInvite(run, actorId, username, role) {
  const token = crypto.randomBytes(32).toString('hex');
  await run(`UPDATE platform_admin_invites SET revoked_at = NOW() WHERE lower(username) = lower($1) AND used_at IS NULL AND revoked_at IS NULL`, [username]);
  const r = await run(
    `INSERT INTO platform_admin_invites (token_hash, username, role, created_by, expires_at) VALUES ($1, $2, $3, $4, NOW() + make_interval(hours => $5))
     RETURNING id, username, role, expires_at`, [sha(token), username, role, actorId, INVITE_HOURS]);
  const x = r.rows[0];
  return { token, invite: { id: x.id, username: x.username, role: x.role, expiresAt: x.expires_at } };
}

async function createInvite(actor, b) {
  const username = String((b && b.username) || '').trim();
  const role = String((b && b.role) || '');
  if (!USERNAME.test(username)) fail('BAD_USERNAME', 'Username: 3-40 characters, letters, digits and . _ - only (no @).');
  if (!ROLES.includes(role)) fail('BAD_ROLE', 'Choose a role.');
  const ex = await query(`SELECT 1 FROM platform_admins WHERE lower(username) = lower($1)`, [username]);
  if (ex.rows.length) fail('USERNAME_TAKEN', 'That username is already in use.');
  const open = await query(`SELECT 1 FROM platform_admin_invites WHERE lower(username) = lower($1) AND used_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()`, [username]);
  if (open.rows.length) fail('INVITE_EXISTS', 'There is already an open invitation for that username. Re-issue it instead.');
  return newInvite(query, actor.id, username, role);
}

async function reissue(actor, inviteId) {
  const r = await query(`SELECT id, username, role FROM platform_admin_invites WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL`, [inviteId]);
  if (!r.rows[0]) fail('NOT_FOUND', 'That invitation no longer exists.');
  const ex = await query(`SELECT 1 FROM platform_admins WHERE lower(username) = lower($1)`, [r.rows[0].username]);
  if (ex.rows.length) fail('USERNAME_TAKEN', 'That person already has an account.');
  return newInvite(query, actor.id, r.rows[0].username, r.rows[0].role);
}

async function cancelInvite(inviteId) {
  const r = await query(`UPDATE platform_admin_invites SET revoked_at = NOW() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL RETURNING username, role`, [inviteId]);
  if (!r.rows[0]) fail('NOT_FOUND', 'That invitation no longer exists.');
  return r.rows[0];
}

async function setRole(actor, adminId, role) {
  if (!ROLES.includes(role)) fail('BAD_ROLE', 'Choose a role.');
  if (adminId === actor.id) fail('SELF_ROLE', 'You cannot change your own role.');
  const cur = await query(`SELECT username, role FROM platform_admins WHERE id = $1`, [adminId]);
  if (!cur.rows[0]) fail('NOT_FOUND', 'Admin not found.');
  // One statement: a super admin may only lose the role if another ENABLED super admin remains.
  const r = await query(
    `UPDATE platform_admins SET role = $2 WHERE id = $1
       AND (role <> 'super_admin' OR $2 = 'super_admin' OR EXISTS (SELECT 1 FROM platform_admins o WHERE o.id <> $1 AND o.role = 'super_admin' AND o.disabled = FALSE))
     RETURNING username`, [adminId, role]);
  if (!r.rows[0]) fail('LAST_SUPER_ADMIN', 'There must always be at least one enabled super admin.');
  return { username: cur.rows[0].username, from: cur.rows[0].role, to: role };
}

async function setDisabled(actor, adminId, disabled) {
  const cur = await query(`SELECT username FROM platform_admins WHERE id = $1`, [adminId]);
  if (!cur.rows[0]) fail('NOT_FOUND', 'Admin not found.');
  const r = await query(
    `UPDATE platform_admins SET disabled = $2, failed_logins = 0, first_failed_at = NULL, locked_until = NULL WHERE id = $1
       AND ($2 = FALSE OR role <> 'super_admin' OR disabled = TRUE
            OR EXISTS (SELECT 1 FROM platform_admins o WHERE o.id <> $1 AND o.role = 'super_admin' AND o.disabled = FALSE))
     RETURNING username`, [adminId, !!disabled]);
  if (!r.rows[0]) fail('LAST_SUPER_ADMIN', 'There must always be at least one enabled super admin.');
  if (disabled) {                                   // sessions stop working on the very next request; live sockets are dropped
    await query(`DELETE FROM platform_sessions WHERE admin_id = $1`, [adminId]);
    try { hub().disconnectAdmin(adminId); } catch (e) { /* hub may not be attached */ }
  }
  return { username: cur.rows[0].username };
}

// ---- public: look up and accept an invite (all failures are the same generic error) ----
async function findOpenInvite(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  const r = await query(`SELECT * FROM platform_admin_invites WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()`, [sha(token)]);
  return r.rows[0] || null;
}
async function lookupInvite(token) {
  const inv = await findOpenInvite(token);
  if (!inv) INVALID_INVITE();
  return { username: inv.username, role: inv.role };
}
async function acceptInvite(token, password, ip) {
  checkPassword(password);
  const inv = await findOpenInvite(token);
  if (!inv) { await verifyPassword(String(password), DUMMY_HASH); INVALID_INVITE(); }
  const hash = await hashPassword(password);
  let admin;
  try {
    admin = await transaction(async (tx) => {
      // single use: only the request that flips used_at gets to create the account
      const u = await tx(`UPDATE platform_admin_invites SET used_at = NOW() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > NOW() RETURNING id`, [inv.id]);
      if (!u.rows[0]) return null;
      const c = await tx(`INSERT INTO platform_admins (username, password_hash, role, last_login_at) VALUES ($1, $2, $3, NOW()) RETURNING id, username, role`, [inv.username, hash, inv.role]);
      return c.rows[0];
    });
  } catch (e) { admin = null; }                     // e.g. the username was taken meanwhile: same generic error
  if (!admin) INVALID_INVITE();
  return admin;
}

// ---- my account ----
async function changePassword(me, current, next, ip) {
  const MAX_FAILS = 5, WINDOW_MS = 15 * 60 * 1000;
  const r = await query(`SELECT * FROM platform_admins WHERE id = $1`, [me.id]);
  const a = r.rows[0];
  if (!a || a.disabled) fail('UNAUTHORIZED', 'Sign in again.');
  const now = Date.now();
  if (a.locked_until && new Date(a.locked_until).getTime() > now) { await verifyPassword(String(current || ''), DUMMY_HASH); fail('WRONG_PASSWORD', 'The current password is not correct.'); }
  const ok = await verifyPassword(String(current || ''), a.password_hash);
  if (!ok) {
    const stale = !a.first_failed_at || now - new Date(a.first_failed_at).getTime() > WINDOW_MS;
    const count = stale ? 1 : a.failed_logins + 1;
    await query(`UPDATE platform_admins SET failed_logins = $2, first_failed_at = $3, locked_until = $4 WHERE id = $1`,
      [a.id, count, stale ? new Date(now) : a.first_failed_at, count >= MAX_FAILS ? new Date(now + WINDOW_MS) : null]);
    fail('WRONG_PASSWORD', 'The current password is not correct.');
  }
  checkPassword(next);
  if (next === current) fail('SAME_PASSWORD', 'The new password must be different from the current one.');
  const hash = await hashPassword(next);
  await query(`UPDATE platform_admins SET password_hash = $2, failed_logins = 0, first_failed_at = NULL, locked_until = NULL WHERE id = $1`, [a.id, hash]);
  const { sha: sessSha } = require('./platformAuth');
  await query(`DELETE FROM platform_sessions WHERE admin_id = $1 AND token_hash <> $2`, [a.id, sessSha(me.token)]);
  return { username: a.username };
}

module.exports = { list, createInvite, reissue, cancelInvite, setRole, setDisabled, lookupInvite, acceptInvite, changePassword, USERNAME, INVITE_HOURS };
