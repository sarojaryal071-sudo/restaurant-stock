'use strict';
// Restaurant PIN storage. New and changed PINs are salted scrypt ("scrypt$<salt>$<key>", same format as the platform admin
// passwords). Rows written before this change hold an unsalted sha256 hex string; they still verify and are upgraded to scrypt
// the next time that person logs in, so no existing PIN stops working and no data migration is needed.
const crypto = require('crypto');
const { hashPassword, verifyPassword, DUMMY_HASH } = require('./platform/passwords');

const LEGACY_RE = /^[0-9a-f]{64}$/;
const legacySha = (pin) => crypto.createHash('sha256').update(String(pin)).digest('hex');
const isLegacy = (stored) => LEGACY_RE.test(String(stored || ''));
const hashPinSecure = (pin) => hashPassword(String(pin));

// true when `pin` matches the stored value (either format). Constant-time comparison in both branches.
async function verifyPin(pin, stored) {
  if (isLegacy(stored)) {
    const a = Buffer.from(legacySha(pin), 'hex'), b = Buffer.from(String(stored), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return verifyPassword(String(pin), stored);
}
// Burn the same time as a real verification (used when the username does not exist).
const verifyDummy = (pin) => verifyPassword(String(pin), DUMMY_HASH);

module.exports = { hashPinSecure, verifyPin, verifyDummy, isLegacy, legacySha };
