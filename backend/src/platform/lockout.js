'use strict';
// Failed-attempt counter shared by every platform-admin credential check (password, 2FA code, recovery code):
// 5 failures inside 15 minutes lock the account for 15 minutes.
const { query } = require('../../database');
const { audit } = require('./audit');
const MAX_FAILS = 5;
const WINDOW_MS = 15 * 60 * 1000;

const isLocked = (a, now = Date.now()) => !!(a && a.locked_until && new Date(a.locked_until).getTime() > now);

async function bump(a, ip, now = Date.now()) {
  const stale = !a.first_failed_at || now - new Date(a.first_failed_at).getTime() > WINDOW_MS;
  const count = stale ? 1 : a.failed_logins + 1;
  await query(`UPDATE platform_admins SET failed_logins = $2, first_failed_at = $3, locked_until = $4 WHERE id = $1`,
    [a.id, count, stale ? new Date(now) : a.first_failed_at, count >= MAX_FAILS ? new Date(now + WINDOW_MS) : null]);
  if (count >= MAX_FAILS) await audit(a, 'ADMIN_LOCKED', null, { reason: 'too many failed logins' }, ip);
  return count;
}
module.exports = { bump, isLocked, MAX_FAILS, WINDOW_MS };
