'use strict';
// Restaurant PINs are 4-6 digits, everywhere. Anything longer is reserved for the platform-admin login path
// (12+ characters), so no PIN creation or change may ever produce one.
const crypto = require('crypto');
const PIN_RE = /^\d{4,6}$/;
const isValidPin = (pin) => (typeof pin === 'string' || typeof pin === 'number') && PIN_RE.test(String(pin));
function assertPin(pin) {
  if (!isValidPin(pin)) throw { code: 'VALIDATION_ERROR', error: 'PIN must be 4–6 digits.' };
  return String(pin);
}
const randomPin = () => String(crypto.randomInt(100000, 1000000));   // always exactly 6 digits
module.exports = { PIN_RE, isValidPin, assertPin, randomPin };
