'use strict';
// Owner passwords: free text, 10 to 128 characters, spaces allowed, not a very common password.
// Staff keep 4-6 digit PINs (src/pin.js). The secret is stored with the same salted scrypt as PINs (src/pinHash.js).
const MIN = 10, MAX = 128;
// A short list of very common passwords of 10+ characters (shorter ones fail the length rule anyway).
const COMMON = new Set(['1234567890', '0123456789', '12345678910', '1234567891', '123456789012', '1111111111', '0000000000', 'qwertyuiop', 'qwertyuiop123', 'qwerty1234', 'qwerty12345', 'qwerty123456',
  'asdfghjkl1', 'asdfghjklqwerty', 'zxcvbnm123', 'abcdefghij', 'abcdefg123', 'abcd123456', 'password12', 'password123', 'password1234', 'password12345', 'passw0rd123', 'p@ssword123', 'p@ssw0rd123',
  'letmein123', 'letmein1234', 'welcome123', 'welcome1234', 'welcome12345', 'iloveyou12', 'iloveyou123', 'iloveyou1234', 'administrator', 'admin12345', 'admin123456', 'adminadmin', 'changeme123',
  'changemenow', 'trustno1234', 'trustno1111', 'monkey1234', 'dragon1234', 'football123', 'baseball123', 'superman123', 'princess123', 'sunshine123', 'whatever123', 'internet123', 'starwars123',
  'restaurant', 'restaurant1', 'restaurant12', 'restaurant123', 'stockcounter', 'stockcounter1', 'stockcounter123', 'barowner123', 'bartender123', 'passwordpassword', 'correcthorse', '1q2w3e4r5t', '1q2w3e4r5t6y',
  '1qaz2wsx3edc', 'qazwsxedc123', 'q1w2e3r4t5', 'a1b2c3d4e5', 'abc1234567', 'abcabcabcabc', 'aaaaaaaaaa', 'password!1', 'password1!', 'welcome123!', 'qwerty123!', 'letmein!123', 'iloveyou!!']);
const compact = (p) => String(p).toLowerCase().replace(/\s+/g, '');

function assertPassword(pw) {
  if (typeof pw !== 'string') throw { code: 'VALIDATION_ERROR', error: 'Enter a password.' };
  const len = [...pw].length;
  if (len < MIN) throw { code: 'WEAK_PASSWORD', error: `Use at least ${MIN} characters. Spaces are fine, so a short sentence works well.` };
  if (len > MAX) throw { code: 'VALIDATION_ERROR', error: `Use at most ${MAX} characters.` };
  if (pw.trim() === '') throw { code: 'WEAK_PASSWORD', error: 'A password cannot be only spaces.' };
  const c = compact(pw);
  if (COMMON.has(c) || /^(.)\1+$/.test(c) || new Set(c).size < 4) throw { code: 'WEAK_PASSWORD', error: 'That password is too common or too simple. Choose something less guessable.' };
  return pw;
}
module.exports = { assertPassword, MIN, MAX, COMMON };
