'use strict';
// Platform-admin two-factor authentication (TOTP + single-use recovery codes). The secret is encrypted at rest, shown ONCE at setup
// and never returned again; recovery codes are shown once and stored as salted scrypt hashes.
const QRCode = require('qrcode');
const { query, transaction } = require('../../database');
const { hashPassword, verifyPassword, DUMMY_HASH } = require('./passwords');
const totp = require('./totp');
const lockout = require('./lockout');

const fail = (code, error) => { throw { code, error }; };
const RECOVERY_COUNT = 8;

const keyAvailable = () => totp.available();
// PLATFORM_REQUIRE_2FA=true makes it mandatory - but only enforceable when the key exists (otherwise nobody could enrol).
const required = () => process.env.PLATFORM_REQUIRE_2FA === 'true' && keyAvailable();
const misconfigured = () => process.env.PLATFORM_REQUIRE_2FA === 'true' && !keyAvailable();

const getAdmin = async (id) => (await query(`SELECT * FROM platform_admins WHERE id = $1`, [id])).rows[0] || null;

async function status(adminId) {
  const a = await getAdmin(adminId);
  const left = a && a.totp_enabled ? Number((await query(`SELECT COUNT(*)::int AS n FROM platform_recovery_codes WHERE admin_id = $1 AND used_at IS NULL`, [adminId])).rows[0].n) : 0;
  return { enabled: !!(a && a.totp_enabled), available: keyAvailable(), required: required(), misconfigured: misconfigured(), recoveryCodesLeft: left };
}

// Re-checks the password (and counts failures toward the same lockout as sign-in). Returns the admin row.
async function checkPassword(me, password, ip) {
  const a = await getAdmin(me.id);
  if (!a || a.disabled) fail('UNAUTHORIZED', 'Sign in again.');
  if (lockout.isLocked(a)) { await verifyPassword(String(password || ''), DUMMY_HASH); fail('WRONG_PASSWORD', 'The password is not correct.'); }
  if (!(await verifyPassword(String(password || ''), a.password_hash))) { await lockout.bump(a, ip); fail('WRONG_PASSWORD', 'The password is not correct.'); }
  return a;
}

// A TOTP code (never reusable) or a recovery code (single use). -> { ok, via }
async function verifyCode(a, code) {
  const raw = String(code || '').trim();
  if (!a || !a.totp_enabled || !a.totp_secret_enc || !keyAvailable()) return { ok: false };
  if (/^\s*\d[\d\s]*$/.test(raw)) {
    let secret; try { secret = totp.decrypt(a.totp_secret_enc); } catch (e) { return { ok: false }; }
    const step = totp.verify(secret, raw);
    if (step === null) return { ok: false };
    // Atomic replay guard: only a step newer than the last accepted one is taken.
    const r = await query(`UPDATE platform_admins SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id`, [a.id, step]);
    return r.rows.length ? { ok: true, via: 'totp' } : { ok: false, replay: true };
  }
  if (totp.looksLikeRecovery(raw)) {
    const norm = totp.normRecovery(raw);
    const rows = (await query(`SELECT id, code_hash FROM platform_recovery_codes WHERE admin_id = $1 AND used_at IS NULL`, [a.id])).rows;
    let hit = null;
    for (const r of rows) if (await verifyPassword(norm, r.code_hash) && !hit) hit = r;   // checks all (no early exit)
    if (!hit) return { ok: false };
    const u = await query(`UPDATE platform_recovery_codes SET used_at = NOW() WHERE id = $1 AND used_at IS NULL RETURNING id`, [hit.id]);
    return u.rows.length ? { ok: true, via: 'recovery' } : { ok: false };
  }
  return { ok: false };
}

async function begin(me, password, ip) {
  if (!keyAvailable()) fail('TWO_FACTOR_UNAVAILABLE', 'Two-factor sign-in cannot be turned on: the server has no PLATFORM_2FA_KEY (at least 32 characters). Ask the owner to set it.');
  const a = await checkPassword(me, password, ip);
  if (a.totp_enabled) fail('ALREADY_ENABLED', 'Two-factor sign-in is already on. Turn it off first to enrol a new phone.');
  const secret = totp.newSecret();
  await query(`UPDATE platform_admins SET totp_secret_enc = $2, totp_enabled = FALSE, totp_last_step = NULL WHERE id = $1`, [a.id, totp.encrypt(secret)]);
  const url = totp.otpauthUrl(secret, a.username);
  return { secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 240 }) };
}

async function newRecoverySet(q, adminId) {
  await q(`DELETE FROM platform_recovery_codes WHERE admin_id = $1`, [adminId]);
  const codes = [];
  for (let i = 0; i < RECOVERY_COUNT; i++) {
    const c = totp.newRecoveryCode(); codes.push(c);
    await q(`INSERT INTO platform_recovery_codes (admin_id, code_hash) VALUES ($1, $2)`, [adminId, await hashPassword(totp.normRecovery(c))]);
  }
  return codes;
}

async function enable(me, code, ip) {
  const a = await getAdmin(me.id);
  if (!a || a.disabled) fail('UNAUTHORIZED', 'Sign in again.');
  if (!keyAvailable()) fail('TWO_FACTOR_UNAVAILABLE', 'Two-factor sign-in is not available on this server.');
  if (a.totp_enabled) fail('ALREADY_ENABLED', 'Two-factor sign-in is already on.');
  if (!a.totp_secret_enc) fail('NOT_STARTED', 'Start the setup first.');
  if (lockout.isLocked(a)) fail('INVALID_CODE', 'That code is not correct.');
  let secret; try { secret = totp.decrypt(a.totp_secret_enc); } catch (e) { fail('NOT_STARTED', 'Start the setup again.'); }
  const step = totp.verify(secret, code);
  if (step === null) { await lockout.bump(a, ip); fail('INVALID_CODE', 'That code is not correct. Check the phone clock and try the next code.'); }
  const codes = await transaction(async (q) => {
    await q(`UPDATE platform_admins SET totp_enabled = TRUE, totp_last_step = $2, totp_enabled_at = NOW() WHERE id = $1`, [a.id, step]);
    return newRecoverySet(q, a.id);
  });
  return { recoveryCodes: codes };
}

async function disable(me, password, code, ip) {
  if (required()) fail('TWO_FACTOR_REQUIRED', 'Two-factor sign-in is required on this server and cannot be turned off.');
  const a = await checkPassword(me, password, ip);
  if (!a.totp_enabled) fail('NOT_ENABLED', 'Two-factor sign-in is not on.');
  const v = await verifyCode(a, code);
  if (!v.ok) { await lockout.bump(a, ip); fail('INVALID_CODE', 'That code is not correct.'); }
  await clear(a.id);
}

async function regenerate(me, password, code, ip) {
  const a = await checkPassword(me, password, ip);
  if (!a.totp_enabled) fail('NOT_ENABLED', 'Two-factor sign-in is not on.');
  const v = await verifyCode(a, code);
  if (!v.ok) { await lockout.bump(a, ip); fail('INVALID_CODE', 'That code is not correct.'); }
  return { recoveryCodes: await transaction((q) => newRecoverySet(q, a.id)) };
}

async function clear(adminId) {
  await query(`UPDATE platform_admins SET totp_secret_enc = NULL, totp_enabled = FALSE, totp_last_step = NULL, totp_enabled_at = NULL WHERE id = $1`, [adminId]);
  await query(`DELETE FROM platform_recovery_codes WHERE admin_id = $1`, [adminId]);
}

// A super admin resets ANOTHER admin's 2FA (lost phone and recovery codes). Their sessions are ended; with enforcement on they must re-enrol.
async function reset(actor, targetId) {
  if (actor.id === targetId) fail('USE_DISABLE', 'Use "Turn off" in My account for your own two-factor sign-in.');
  const t = await getAdmin(targetId);
  if (!t) fail('NOT_FOUND', 'Admin not found.');
  await clear(targetId);
  await query(`DELETE FROM platform_sessions WHERE admin_id = $1`, [targetId]);
  return { username: t.username };
}

module.exports = { status, begin, enable, disable, regenerate, reset, verifyCode, keyAvailable, required, misconfigured, RECOVERY_COUNT };
