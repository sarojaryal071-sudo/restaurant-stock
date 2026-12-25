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
// Extra rules for a PIN a person chooses for themselves: not all the same digit, not a straight run up or down (1234, 9876).
function assertStrongPin(pin) {
  const p = assertPin(pin);
  const d = p.split('').map(Number);
  const allSame = d.every((x) => x === d[0]);
  const up = d.every((x, i) => i === 0 || x === d[i - 1] + 1), down = d.every((x, i) => i === 0 || x === d[i - 1] - 1);
  if (allSame || up || down) throw { code: 'WEAK_PIN', error: 'Choose a PIN that is not all the same digit or a simple run like 1234.' };
  return p;
}
const randomPin = () => String(crypto.randomInt(100000, 1000000));   // always exactly 6 digits
module.exports = { PIN_RE, isValidPin, assertPin, assertStrongPin, randomPin };
