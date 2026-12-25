'use strict';
// TOTP (RFC 6238, HMAC-SHA1, 30 s steps, 6 digits) plus the small crypto helpers the two-factor feature needs. No secrets are ever logged here.
const crypto = require('crypto');

const STEP = 30;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function unbase32(s) {
  let bits = '';
  for (const c of String(s).replace(/=+$/, '').toUpperCase()) { const i = B32.indexOf(c); if (i < 0) throw new Error('bad base32'); bits += i.toString(2).padStart(5, '0'); }
  const bytes = []; for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
const newSecret = () => base32(crypto.randomBytes(20));

function codeAt(secretB32, step, digits = 6) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secretB32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

// -> the matching time step (a number) or null. Accepts the current step and one either side (clock drift).
function verify(secretB32, code, now = Date.now(), window = 1) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const cur = Math.floor(now / 1000 / STEP);
  let hit = null;
  for (let d = -window; d <= window; d++) {                       // always checks every candidate (no early exit)
    const want = Buffer.from(codeAt(secretB32, cur + d));
    if (crypto.timingSafeEqual(want, Buffer.from(c)) && hit === null) hit = cur + d;
  }
  return hit;
}

const otpauthUrl = (secretB32, account, issuer = 'Stock Counter Admin') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;

// ---- secret at rest: AES-256-GCM, key from PLATFORM_2FA_KEY (min 32 chars). Without the key 2FA cannot be enabled. ----
function key() {
  const k = process.env.PLATFORM_2FA_KEY || '';
  if (k.length < 32) return null;
  return crypto.createHash('sha256').update('platform-2fa-v1|' + k).digest();
}
const available = () => !!key();
function encrypt(plain) {
  const k = key(); if (!k) throw new Error('PLATFORM_2FA_KEY missing');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}
function decrypt(blob) {
  const k = key(); if (!k) throw new Error('PLATFORM_2FA_KEY missing');
  const [v, iv, tag, ct] = String(blob || '').split(':');
  if (v !== 'v1' || !ct) throw new Error('bad blob');
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

// ---- recovery codes: XXXXX-XXXXX from a 32-letter alphabet (50 bits), shown once, stored as salted scrypt hashes ----
function newRecoveryCode() {
  const b = crypto.randomBytes(10); let s = '';
  for (const x of b) s += B32[x & 31];
  return s.slice(0, 5) + '-' + s.slice(5);
}
const normRecovery = (c) => String(c || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
const looksLikeRecovery = (c) => normRecovery(c).length === 10 && !/^\d{6}$/.test(String(c || '').replace(/\s+/g, ''));

module.exports = { STEP, newSecret, verify, codeAt, otpauthUrl, available, encrypt, decrypt, newRecoveryCode, normRecovery, looksLikeRecovery, base32, unbase32 };
