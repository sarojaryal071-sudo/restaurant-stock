'use strict';
// Salted scrypt for platform admin passwords (Node built-in; no new dependency).
const crypto = require('crypto');
const scrypt = (pw, salt) => new Promise((resolve, reject) =>
  crypto.scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (err, key) => (err ? reject(err) : resolve(key))));

const MIN_LENGTH = 12;

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(pw), salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(pw, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const key = await scrypt(String(pw), Buffer.from(parts[1], 'hex'));
  const want = Buffer.from(parts[2], 'hex');
  return want.length === key.length && crypto.timingSafeEqual(want, key);
}

// Used for unknown usernames, so they cost the same time as a wrong password.
const DUMMY_HASH = `scrypt$${'00'.repeat(16)}$${'00'.repeat(32)}`;

module.exports = { hashPassword, verifyPassword, DUMMY_HASH, MIN_LENGTH };
