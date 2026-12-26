'use strict';
// Public registration with admin approval. The applicant gets a real restaurant row (status 'pending'), its default roles,
// and an owner login with the secret they chose, plus an onboarding_requests record. Until approval the server gate in
// auth.js (requireAuth) lets them reach ONLY the status screen. Passwords/PINs are never stored in clear, logged or returned.
const { query, transaction } = require('../../database');
const store = require('../rateStore');
const { ipOf } = require('../loginGuard');
const rest = require('../platform/restaurants.service');

const fail = (code, error) => { throw { code, error }; };
const clean = rest.clean;
const RETENTION_DAYS = 90;                 // a declined request (record, restaurant, users) is deleted this long after declining
const REG_PER_HOUR = 3;                    // successful registrations per IP per hour
const LIMITS = { name: 80, email: 160, venue: 80, city: 80, pos: 60, type: 40, bizId: 40, note: 600, reply: 1000, username: 60 };
const VENUE_TYPES = ['restaurant', 'bar', 'cafe', 'hotel', 'club', 'catering', 'other'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_RE = /^[a-z0-9._@-]{3,60}$/;
const GENERIC_DUP = 'We could not accept this request with these details. If you already applied, sign in with the username you were given, or contact us.';

const slug = rest.slug;
async function countries() {
  const r = await query(`SELECT code, name, currency, timezone FROM country_presets ORDER BY lower(name), code`);
  const { zonesOf } = require('../data/countries');
  return r.rows.map((x) => {
    const zones = zonesOf(x.code);
    return { code: x.code, name: x.name, currency: x.currency || null, timezone: x.timezone, zones: zones.length ? (zones.includes(x.timezone) ? zones : [x.timezone, ...zones]) : [x.timezone] };
  });
}
async function suggestUsername(fullName, venueName) {
  const first = slug(String(fullName || '').trim().split(/\s+/)[0]) || 'owner';
  const base = slug(venueName).slice(0, 20) || 'restaurant';
  let code = base, n = 1;
  for (;;) {
    const u = (first + '@' + code).slice(0, LIMITS.username);
    const r = await query(`SELECT 1 FROM users WHERE lower(username) = $1`, [u]);
    const c = await query(`SELECT 1 FROM restaurants WHERE restaurant_code = $1`, [code]);
    if (!r.rows.length && !c.rows.length) return u;
    code = base + (++n);
  }
}
async function usernameAvailable(u) {
  const name = String(u || '').trim().toLowerCase();
  if (!USERNAME_RE.test(name) || !name.includes('@')) return { available: false, reason: 'Use letters, digits and . _ @ - (3-60 characters) and include an @, for example name@venue.' };
  const r = await query(`SELECT 1 FROM users WHERE lower(username) = $1`, [name]);
  const a = await query(`SELECT 1 FROM platform_admins WHERE lower(username) = $1`, [name]).catch(() => ({ rows: [] }));
  return r.rows.length || a.rows.length ? { available: false, reason: 'That username is taken.' } : { available: true };
}

// POS answer: the form sends 'flatpay' | 'none' | 'other' (+ posOther). Older callers may still send free text, which is kept as typed.
function posLabel(b) {
  const raw = clean(b.posSystem, LIMITS.pos);
  const key = raw.toLowerCase();
  if (key === 'flatpay') return 'Flatpay';
  if (key === 'none') return 'None';
  if (key === 'other') {
    const o = clean(b.posOther, LIMITS.pos - 7);
    return o ? 'Other: ' + o : '';
  }
  return raw;
}
const validCurrency = (c) => /^[A-Z]{3}$/.test(c) && Intl.supportedValuesOf('currency').includes(c);

function validate(b) {
  const v = {
    fullName: clean(b.fullName, LIMITS.name), email: clean(b.email, LIMITS.email).toLowerCase(), venueName: clean(b.venueName, LIMITS.venue),
    country: String(b.country || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3), city: clean(b.city, LIMITS.city), posSystem: posLabel(b),
    timezone: clean(b.timezone, 60), currency: clean(b.currency, 8).toUpperCase(),
    venueType: clean(b.venueType, LIMITS.type).toLowerCase(), businessId: clean(b.businessId, LIMITS.bizId), note: String(b.note == null ? '' : b.note).trim().slice(0, LIMITS.note),
    username: String(b.username || '').trim().toLowerCase().slice(0, LIMITS.username)
  };
  if (!v.fullName) fail('VALIDATION_ERROR', 'Enter your full name.');
  if (!EMAIL_RE.test(v.email)) fail('VALIDATION_ERROR', 'Enter a valid email address.');
  if (!v.venueName) fail('VALIDATION_ERROR', 'Enter the name of your venue.');
  if (!v.country) fail('VALIDATION_ERROR', 'Choose a country.');
  if (!v.city) fail('VALIDATION_ERROR', 'Enter the city.');
  if (!v.posSystem) fail('VALIDATION_ERROR', 'Choose your POS system, or tell us which one it is.');
  if (!VENUE_TYPES.includes(v.venueType)) fail('VALIDATION_ERROR', 'Choose the type of venue.');
  if (b.staffCount !== undefined && b.staffCount !== null && b.staffCount !== '') {
    const n = Number(b.staffCount);
    if (!Number.isInteger(n) || n < 0 || n > 100000) fail('VALIDATION_ERROR', 'The number of staff must be a whole number.');
    v.staffCount = n;
  } else v.staffCount = null;
  if (!USERNAME_RE.test(v.username) || !v.username.includes('@')) fail('VALIDATION_ERROR', 'Choose a username with an @, for example name@venue.');
  if (b.acceptTerms !== true) fail('VALIDATION_ERROR', 'Please accept the Terms and the Privacy page to continue.');
  return v;
}

// Public: create the pending restaurant + owner + request. Returns { username } (shown once to the person).
async function register(body, req) {
  const b = body && typeof body === 'object' ? body : {};
  const ip = ipOf(req);
  // Honeypot: a real person never sees this field. Bots get a convincing success and nothing is created.
  if (String(b.website || b.company_url || '').trim() !== '') return { username: String(b.username || '').slice(0, LIMITS.username), fake: true };
  if (!store.hit('reg:try:' + ip, 30, 3600000).allowed) fail('RATE_LIMITED', 'Too many attempts from this network. Please try again later.');
  const v = validate(b);
  const { assertPassword } = require('../credential');
  try { assertPassword(b.password); } catch (e) { throw e; }
  const dupe = await query(`SELECT 1 FROM onboarding_requests WHERE lower(email) = $1`, [v.email]);
  if (dupe.rows.length) fail('CANNOT_REGISTER', GENERIC_DUP);
  const avail = await usernameAvailable(v.username);
  if (!avail.available) fail('USERNAME_TAKEN', avail.reason);
  const cp = await query(`SELECT code, timezone, currency FROM country_presets WHERE code = $1`, [v.country]);
  if (!cp.rows.length) fail('VALIDATION_ERROR', 'Choose a country from the list.');
  // Time zone and currency default to the country's. A different zone must be one of THAT country's zones; a different currency must be a real ISO 4217 code.
  const { zonesOf } = require('../data/countries');
  const zones = zonesOf(v.country);
  const timezone = v.timezone || cp.rows[0].timezone;
  if (v.timezone && ![cp.rows[0].timezone, ...zones].includes(v.timezone)) fail('VALIDATION_ERROR', 'Choose a time zone from the list for that country.');
  const currency = v.currency || cp.rows[0].currency || null;
  if (currency && !validCurrency(currency)) fail('VALIDATION_ERROR', 'Choose a valid currency.');
  // Only valid, otherwise-acceptable submissions use up the hourly allowance of 3.
  const lim = store.hit('reg:ip:' + ip, REG_PER_HOUR, 3600000);
  if (!lim.allowed) fail('RATE_LIMITED', 'Too many requests from this network. Please try again in about ' + Math.max(1, Math.ceil(lim.retryAfterSec / 60)) + ' minutes.');
  const hash = await require('../pinHash').hashPinSecure(String(b.password));
  let out;
  try {
    out = await rest.create({ name: v.venueName, ownerName: v.fullName, ownerUsername: v.username, country: v.country, timezone, currency },
      {
        pending: true, credential: { hash, type: 'password' }, email: v.email,
        extra: async (tx, ctx) => {
          const r = await tx(
            `INSERT INTO onboarding_requests (restaurant_id, owner_user_id, full_name, email, venue_name, country, city, pos_system, venue_type, business_id, staff_count, applicant_note, terms_accepted_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW()) RETURNING id`,
            [ctx.rid, ctx.uid, v.fullName, v.email, v.venueName, v.country, v.city, v.posSystem, v.venueType, v.businessId || null, v.staffCount, v.note || null]);
          await tx(`INSERT INTO onboarding_events (request_id, kind, actor) VALUES ($1,'submitted','applicant')`, [r.rows[0].id]);
        }
      });
  } catch (e) {
    if (e && e.code === '23505') fail('CANNOT_REGISTER', GENERIC_DUP);   // lost a race on email / username
    throw e;
  }
  return { username: out.username };
}

// ---- the applicant's own view (authenticated, allow-listed through the gate) ----
async function requestOf(restaurantId) {
  const r = await query(`SELECT * FROM onboarding_requests WHERE restaurant_id = $1`, [restaurantId]);
  return r.rows[0] || null;
}
async function statusFor(restaurantId) {
  const q = await requestOf(restaurantId);
  if (!q) return { status: 'approved' };
  const out = { status: q.status, venueName: q.venue_name, submittedAt: q.created_at };
  if (q.status === 'info_requested' || q.status === 'new' || q.status === 'declined') {
    const m = await query(`SELECT direction, body, created_at FROM onboarding_messages WHERE request_id = $1 ORDER BY created_at, id`, [q.id]);
    out.thread = m.rows.map((x) => ({ from: x.direction === 'admin' ? 'us' : 'you', body: x.body, at: x.created_at }));
  }
  if (q.status === 'declined') { out.declineMessage = q.decline_message || ''; out.deleteOn = q.delete_after; }   // the internal reason is never returned
  return out;
}
async function reply(restaurantId, userId, text) {
  const body = String(text == null ? '' : text).trim().slice(0, LIMITS.reply);
  if (!body) fail('VALIDATION_ERROR', 'Write a reply first.');
  const q = await requestOf(restaurantId);
  if (!q || q.status !== 'info_requested') fail('NOT_ALLOWED', 'There is no open question to answer.');
  await transaction(async (tx) => {
    await tx(`INSERT INTO onboarding_messages (request_id, direction, body, author) VALUES ($1,'applicant',$2,'applicant')`, [q.id, body]);
    await tx(`UPDATE onboarding_requests SET status = 'new', updated_at = NOW() WHERE id = $1`, [q.id]);
    await tx(`INSERT INTO onboarding_events (request_id, kind, actor) VALUES ($1,'replied','applicant')`, [q.id]);
  });
  return statusFor(restaurantId);
}

module.exports = { validCurrency, countries, suggestUsername, usernameAvailable, register, statusFor, reply, requestOf, RETENTION_DAYS, VENUE_TYPES, LIMITS, REG_PER_HOUR };
