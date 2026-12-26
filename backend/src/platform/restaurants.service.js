'use strict';
const crypto = require('crypto');
const { v4: uuid } = require('uuid');
const { query, transaction } = require('../../database');
const auth = require('../../auth');

const fail = (code, error) => { throw { code, error }; };
const clean = (s, max = 120) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').slice(0, max);
const validTz = (tz) => { try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return true; } catch (e) { return false; } };
const DATE_FORMATS = ['auto', 'dmy', 'mdy', 'ymd'];
const STATUSES = ['trial', 'active', 'suspended'];
const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');

const health = require('./health.service');

const LIST_SQL = `
  SELECT r.id, r.name, r.display_name, r.country, r.timezone, r.status, r.created_at, r.restaurant_code,
    (SELECT MAX(l.timestamp) FROM logs l WHERE l.restaurant_id = r.id) AS last_activity,
    (SELECT COUNT(*)::int FROM users u WHERE u.restaurant_id = r.id AND u.is_deleted = FALSE) AS users,
    (SELECT COUNT(*)::int FROM items i WHERE i.restaurant_id = r.id AND i.is_deleted = FALSE) AS items,
    (SELECT MAX(si.created_at) FROM sales_imports si WHERE si.restaurant_id = r.id) AS last_import,
    (SELECT MAX(a.created_at) FROM inventory_adjustments a WHERE a.restaurant_id = r.id) AS last_count,
    GREATEST((SELECT MAX(u.last_login_at) FROM users u WHERE u.restaurant_id = r.id), (SELECT MAX(s.last_activity_at) FROM sessions s WHERE s.restaurant_id = r.id)) AS last_login
  FROM restaurants r`;

// Inactivity: no login, stock count or import for this many days (timestamps only; nothing is suspended or deleted automatically).
const INACTIVE_DAYS = 60;
const DAY_MS = 86400000;
function activityOf(r) {
  const t = [r.last_login, r.last_count, r.last_import].filter(Boolean).map((x) => new Date(x).getTime());
  const lastSeen = t.length ? new Date(Math.max(...t)) : null;
  const since = lastSeen || new Date(r.created_at);            // never active: counted from the day it was created
  const days = Math.floor((Date.now() - since.getTime()) / DAY_MS);
  return { lastSeen, inactiveDays: days, inactive: ['active', 'trial'].includes(r.status) && days >= INACTIVE_DAYS };
}

const shape = (r) => ({
  id: r.id, name: r.name, displayName: r.display_name || r.name, code: r.restaurant_code, country: r.country, timezone: r.timezone,
  status: r.status, createdAt: r.created_at, lastActivity: r.last_activity, users: r.users, items: r.items,
  lastImport: r.last_import, lastCount: r.last_count, lastLogin: r.last_login, ...(() => { const a = activityOf(r); return { lastSeen: a.lastSeen, inactiveDays: a.inactiveDays, inactive: a.inactive, inactiveAfterDays: INACTIVE_DAYS }; })(), dot: 'green', reason: ''
});
const withDot = (o, m) => { const e = health.evaluate(m); o.dot = e.dot; o.reason = e.reasons[0]; o.reasons = e.reasons; return o; };

async function list(q = {}) {
  const where = [`r.status NOT IN ('pending','declined')`]; const params = [];
  if (q.status && STATUSES.includes(q.status)) where.push(`r.status = $${params.push(q.status)}`);
  if (q.search) where.push(`(r.name ILIKE $${params.push('%' + String(q.search).replace(/[\\%_]/g, '\\$&') + '%')} OR r.display_name ILIKE $${params.length})`);
  const res = await query(`${LIST_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY lower(r.name) LIMIT 500`, params);
  const metrics = await health.metricsFor(res.rows.map(r => r.id));
  const act = await require('./series.service').activityFor(res.rows.map(r => r.id), 14);   // ONE grouped query for all rows
  return res.rows.map(r => ({ ...withDot(shape(r), metrics.get(r.id)), activity: act.map.get(r.id) }));
}

async function getRow(id) {
  const res = await query(`${LIST_SQL} WHERE r.id::text = $1 AND r.status NOT IN ('pending','declined')`, [String(id)]);
  return res.rows[0] || null;
}

// Counts, dates and statuses only. POS credentials/statistics are stripped from the settings view.
async function detail(id) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  const full = await query(`SELECT currency, pos_type, internal_note, phone, address FROM restaurants WHERE id = $1`, [row.id]);
  const owner = await query(
    `SELECT u.username, u.is_active, ro.name AS role_name FROM users u JOIN roles ro ON ro.id = u.role_id
     WHERE u.restaurant_id = $1 AND ro.is_system = TRUE AND u.is_deleted = FALSE ORDER BY u.is_owner DESC, u.created_at LIMIT 1`, [row.id]);
  const au = await query(`SELECT COUNT(*)::int AS n FROM users WHERE restaurant_id = $1 AND is_active = TRUE AND is_deleted = FALSE`, [row.id]);
  const settings = await require('../settings/settings.service').getAllSettings(row.id);
  if (settings.posIntegration) settings.posIntegration = { provider: settings.posIntegration.provider, status: settings.posIntegration.status };
  const counts = await query(
    `SELECT (SELECT COUNT(*)::int FROM recipes WHERE restaurant_id = $1) AS recipes,
            (SELECT COUNT(*)::int FROM categories WHERE restaurant_id = $1 AND is_deleted = FALSE) AS categories,
            (SELECT COUNT(*)::int FROM sales_imports WHERE restaurant_id = $1) AS imports,
            (SELECT COUNT(*)::int FROM pos_sales WHERE restaurant_id = $1) AS sales_lines`, [row.id]);
  const units = await query(`SELECT COUNT(*)::int AS n FROM serving_units WHERE restaurant_id = $1`, [row.id]);
  const hm = await health.forRestaurant(row.id);
  return {
    ...shape(row), dot: hm.dot, reason: hm.reason, reasons: hm.reasons, health: hm.cards, currency: full.rows[0].currency, posType: full.rows[0].pos_type, internalNote: full.rows[0].internal_note,
    owner: owner.rows[0] ? { username: owner.rows[0].username, active: owner.rows[0].is_active, roleLabel: owner.rows[0].role_name || 'Manager' } : null,
    activeUsers: au.rows[0].n,
    counts: { recipes: counts.rows[0].recipes, categories: counts.rows[0].categories, imports: counts.rows[0].imports, salesLines: counts.rows[0].sales_lines, servingUnits: units.rows[0].n },
    settings
  };
}

const { randomPin, assertPin } = require('../pin');
const pinHash = (pin) => require('../pinHash').hashPinSecure(assertPin(pin));   // salted scrypt (async)

async function uniqueCode(tx, name) {
  const base = slug(name).slice(0, 20) || 'restaurant';
  let code = base, n = 1;
  for (;;) {
    const r = await tx(`SELECT 1 FROM restaurants WHERE restaurant_code = $1`, [code]);
    if (!r.rows.length) return code;
    code = base + (++n);
  }
}

// opts (used by public registration only): { pending: true, credential: { hash, type }, extra: async (tx, ctx) => {} }
// With opts.pending the restaurant starts as 'pending' and the owner keeps the secret they chose (no temporary PIN).
const CURRENCY_WARNING = 'Existing costs and prices will be shown in the new currency without conversion. Confirm to change the currency.';
async function create(b, opts = {}) {
  const name = clean(b.name, 80);
  if (!name) fail('VALIDATION_ERROR', 'Enter the restaurant name.');
  const ownerName = clean(b.ownerName, 60);
  if (!ownerName) fail('VALIDATION_ERROR', 'Enter the owner\'s name.');
  let preset = null;
  if (b.country) {
    const p = await query(`SELECT * FROM country_presets WHERE code = $1`, [String(b.country).toUpperCase()]);
    preset = p.rows[0] || null;
    if (!preset) fail('VALIDATION_ERROR', 'Unknown country preset.');
  }
  const timezone = clean(b.timezone, 60) || (preset && preset.timezone) || 'UTC';
  if (!validTz(timezone)) fail('VALIDATION_ERROR', 'That timezone is not valid.');
  const status = opts.pending ? 'pending' : (STATUSES.includes(b.status) && b.status !== 'suspended' ? b.status : 'active');
  const pin = opts.credential ? null : randomPin();
  const rid = uuid(), uid = uuid();
  let username;
  await transaction(async (tx) => {
    const code = await uniqueCode(tx, name);
    username = clean(b.ownerUsername, 60).toLowerCase() || (slug(ownerName) || 'owner') + '@' + code;
    if (!/^[a-z0-9._@-]{3,60}$/.test(username)) fail('VALIDATION_ERROR', 'Username may use letters, digits and . _ @ - (3-60 characters).');
    if (!username.includes('@')) fail('VALIDATION_ERROR', 'Owner usernames contain @ (for example name@code).');
    const taken = await tx(`SELECT 1 FROM users WHERE lower(username) = $1`, [username]);
    if (taken.rows.length) fail('DUPLICATE', 'That username is already in use.');
    await tx(
      `INSERT INTO restaurants (id, name, display_name, restaurant_code, country, status, timezone, currency, pos_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [rid, name, clean(b.displayName, 80) || name, code, preset ? preset.code : null, status, timezone,
        clean(b.currency, 8) || (preset && preset.currency) || null, clean(b.posType, 40) || null]);
    const mgr = (await tx(`INSERT INTO roles (restaurant_id, name, is_system) VALUES ($1,'Manager',TRUE) RETURNING id`, [rid])).rows[0].id;
    const staff = (await tx(`INSERT INTO roles (restaurant_id, name, is_system) VALUES ($1,'Staff',FALSE) RETURNING id`, [rid])).rows[0].id;
    // Staff starts with the app's standard counting permissions; everything else is off until the owner changes it.
    const base = require('../../permissions');
    for (const [mod, perms] of Object.entries(base.staff)) {
      for (const p of perms) {
        await tx(`INSERT INTO role_permissions (restaurant_id, role, role_id, module, permission, allowed) VALUES ($1, NULL, $2, $3, $4, TRUE) ON CONFLICT DO NOTHING`, [rid, staff, mod, p]);
      }
    }
    await tx(
      `INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active, role_id, must_change_pin, is_owner, credential_type, email) VALUES ($1,$2,$3,'manager',$4,$5,TRUE,$6,$7,TRUE,$8,$9)`,
      [uid, ownerName, username, rid, opts.credential ? opts.credential.hash : await pinHash(pin), mgr, !opts.credential, opts.credential ? opts.credential.type : 'pin', opts.email ? String(opts.email).slice(0, 200) : null]);
    if (preset && preset.date_format && preset.date_format !== 'auto') {
      await tx(`INSERT INTO restaurant_settings (id, restaurant_id, key, value) VALUES (gen_random_uuid(), $1, 'salesReport', $2::jsonb)`,
        [rid, JSON.stringify({ dateFormat: preset.date_format, ignoreWords: [], readSizeFromName: true })]);
    }
    for (const v of (preset && Array.isArray(preset.vat_rates) ? preset.vat_rates : [])) {
      const nm = clean(v.name, 40), pct = Number(v.percent);
      if (nm && Number.isFinite(pct) && pct >= 0 && pct <= 100) {
        await tx(`INSERT INTO tax_rates (id, restaurant_id, name, percent) VALUES (gen_random_uuid(), $1, $2, $3) ON CONFLICT DO NOTHING`, [rid, nm, pct]);
      }
    }
    if (opts.extra) await opts.extra(tx, { rid, uid, username, name });
  });
  await require('../servingUnits/servingUnits').listFor(rid);   // seeds the default serving units
  if (opts.credential) return { id: rid, uid, name, username };
  return { id: rid, name, username, temporaryPin: pin };       // the PIN is returned ONCE and is not stored anywhere in clear
}

async function update(id, b) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  const oldCur = ((await query(`SELECT currency FROM restaurants WHERE id = $1`, [row.id])).rows[0] || {}).currency || null;
  const sets = []; const params = [row.id];
  const add = (col, val) => { sets.push(`${col} = $${params.push(val)}`); };
  if (b.name !== undefined) { const v = clean(b.name, 80); if (!v) fail('VALIDATION_ERROR', 'Name cannot be empty.'); add('name', v); }
  if (b.displayName !== undefined) add('display_name', clean(b.displayName, 80) || null);
  if (b.country !== undefined) {
    const c = b.country ? String(b.country).toUpperCase() : null;
    if (c) { const p = await query(`SELECT 1 FROM country_presets WHERE code = $1`, [c]); if (!p.rows.length) fail('VALIDATION_ERROR', 'Unknown country preset.'); }
    add('country', c);
  }
  if (b.timezone !== undefined) { const tz = clean(b.timezone, 60); if (!tz || !validTz(tz)) fail('VALIDATION_ERROR', 'That timezone is not valid.'); add('timezone', tz); }
  if (b.currency !== undefined) {
    const cur = clean(b.currency, 8).toUpperCase() || null;
    if (cur && !(/^[A-Z]{3}$/.test(cur) && Intl.supportedValuesOf('currency').includes(cur))) fail('VALIDATION_ERROR', 'That currency is not valid.');
    // Changing it on a live restaurant re-labels every cost and price without converting a cent, so it must be confirmed on purpose.
    if (cur !== oldCur && b.confirmCurrencyChange !== true) {
      fail('CONFIRM_REQUIRED', CURRENCY_WARNING);
    }
    add('currency', cur);
  }
  if (b.posType !== undefined) add('pos_type', clean(b.posType, 40) || null);
  if (b.internalNote !== undefined) add('internal_note', String(b.internalNote || '').slice(0, 2000) || null);
  if (b.status !== undefined) {
    if (!['trial', 'active'].includes(b.status)) fail('VALIDATION_ERROR', 'Use Suspend / Reactivate to change a suspended state.');
    if (row.status === 'suspended') fail('VALIDATION_ERROR', 'Reactivate the restaurant first.');
    add('status', b.status);
  }
  if (!sets.length) return detail(row.id);
  await query(`UPDATE restaurants SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1`, params);
  require('../restaurantTime').clearCache && require('../restaurantTime').clearCache(row.id);
  return { before: { ...shape(row), currency: oldCur }, after: await detail(row.id) };
}

async function suspend(id) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  await query(`UPDATE restaurants SET status = 'suspended', updated_at = NOW() WHERE id = $1`, [row.id]);
  const ended = await query(`DELETE FROM sessions WHERE restaurant_id = $1`, [row.id]);   // existing sessions end now
  auth.clearAllAuthCaches();
  require('../support/hub').disconnectRestaurant(row.id);
  return { restaurant: row, endedSessions: ended.rowCount };
}
// Several at once, one transaction-free pass each so one bad id never blocks the rest. Only restaurants that are live (not already suspended).
async function suspendMany(ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, 100);
  if (!list.length) fail('VALIDATION_ERROR', 'Select at least one restaurant.');
  const done = [];
  for (const id of list) {
    const row = await getRow(id).catch(() => null);
    if (!row || row.status === 'suspended') continue;
    const r = await suspend(row.id);
    done.push({ id: row.id, name: row.name, endedSessions: r.endedSessions });
  }
  return done;
}

// Deleting is for suspended restaurants only. The dialog shows counts, never contents.
async function deletePreview(id) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  const counts = await require('./restaurantPurge').countsFor(query, row.id);
  return { id: row.id, name: row.name, status: row.status, canDelete: row.status === 'suspended', counts };
}
async function deleteRestaurant(id, confirmName) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  if (row.status !== 'suspended') fail('NOT_ALLOWED', 'Suspend the restaurant first. Only a suspended restaurant can be deleted.');
  if (String(confirmName == null ? '' : confirmName) !== row.name) fail('CONFIRM_MISMATCH', 'Type the restaurant name exactly as shown to confirm.');
  const counts = await require('./restaurantPurge').countsFor(query, row.id);
  const { purge } = require('./restaurantPurge');
  await transaction((tx) => purge(tx, row.id));              // every delete is scoped by this restaurant_id; the whole thing is one transaction
  auth.clearAllAuthCaches();
  require('../support/hub').disconnectRestaurant(row.id);
  return { id: row.id, name: row.name, counts };
}
async function reactivate(id) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  await query(`UPDATE restaurants SET status = 'active', updated_at = NOW() WHERE id = $1`, [row.id]);
  return { restaurant: row };
}

async function ownerOf(rid) {
  const r = await query(
    `SELECT u.id, u.username FROM users u JOIN roles ro ON ro.id = u.role_id
     WHERE u.restaurant_id = $1 AND ro.is_system = TRUE AND u.is_deleted = FALSE ORDER BY u.is_owner DESC, u.created_at LIMIT 1`, [rid]);
  return r.rows[0] || null;
}
async function resetOwnerPin(id) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  const owner = await ownerOf(row.id);
  if (!owner) fail('NOT_FOUND', 'This restaurant has no owner account.');
  const pin = randomPin();
  await query(`UPDATE users SET password_hash = $1, credential_type = 'pin', is_active = TRUE, must_change_pin = TRUE WHERE id = $2 AND restaurant_id = $3`, [await pinHash(pin), owner.id, row.id]);
  await query(`DELETE FROM sessions WHERE user_id = $1`, [owner.id]);
  auth.clearSessionsForUser(owner.id);
  return { restaurant: row, username: owner.username, temporaryPin: pin };
}
// "Unlock account" = switch the owner login back on if it was deactivated (restaurant logins have no other lock).
async function unlockOwner(id) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  const owner = await ownerOf(row.id);
  if (!owner) fail('NOT_FOUND', 'This restaurant has no owner account.');
  await query(`UPDATE users SET is_active = TRUE WHERE id = $1 AND restaurant_id = $2`, [owner.id, row.id]);
  return { restaurant: row, username: owner.username };
}

// Transfer ownership to another ACTIVE Manager of the same restaurant. Only flags change: nobody is signed out, no PIN changes.
async function managersOf(id) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  const r = await query(
    `SELECT u.id, u.name, u.username, u.is_owner FROM users u JOIN roles ro ON ro.id = u.role_id
     WHERE u.restaurant_id = $1 AND ro.is_system = TRUE AND u.is_active = TRUE AND u.is_deleted = FALSE ORDER BY u.is_owner DESC, u.name`, [row.id]);
  return r.rows.map((u) => ({ id: u.id, name: u.name, username: u.username, isOwner: u.is_owner === true }));
}
async function transferOwnership(id, newOwnerId) {
  const row = await getRow(id);
  if (!row) fail('NOT_FOUND', 'Restaurant not found.');
  if (typeof newOwnerId !== 'string' || !/^[0-9a-f-]{36}$/i.test(newOwnerId)) fail('VALIDATION_ERROR', 'Choose an active Manager.');
  return transaction(async (tx) => {
    const t = await tx(
      `SELECT u.id, u.username, u.is_owner FROM users u JOIN roles ro ON ro.id = u.role_id
       WHERE u.id = $1 AND u.restaurant_id = $2 AND ro.is_system = TRUE AND u.is_active = TRUE AND u.is_deleted = FALSE FOR UPDATE OF u`, [newOwnerId, row.id]);
    if (!t.rows[0]) fail('VALIDATION_ERROR', 'Choose an active Manager of this restaurant.');
    if (t.rows[0].is_owner) fail('VALIDATION_ERROR', 'That person is already the owner.');
    const prev = await tx(`SELECT id, username FROM users WHERE restaurant_id = $1 AND is_owner = TRUE FOR UPDATE`, [row.id]);
    await tx(`UPDATE users SET is_owner = FALSE WHERE restaurant_id = $1 AND is_owner = TRUE`, [row.id]);
    await tx(`UPDATE users SET is_owner = TRUE WHERE id = $1`, [t.rows[0].id]);
    return { restaurant: row, from: prev.rows[0] ? prev.rows[0].username : null, to: t.rows[0].username, ids: [t.rows[0].id].concat(prev.rows.map((p) => p.id)) };
  }).then((r) => { r.ids.forEach((u) => auth.clearSessionsForUser(u)); return r; });
}

// ---- country presets
async function listPresets() {
  const r = await query(`SELECT code, name, timezone, currency, date_format, vat_rates FROM country_presets ORDER BY name`);
  return r.rows.map(p => ({ code: p.code, name: p.name, timezone: p.timezone, currency: p.currency, dateFormat: p.date_format, vatRates: p.vat_rates }));
}
async function savePreset(b) {
  const code = String(b.code || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) fail('VALIDATION_ERROR', 'Country code is two letters (for example FI).');
  const name = clean(b.name, 60);
  if (!name) fail('VALIDATION_ERROR', 'Enter the country name.');
  const tz = clean(b.timezone, 60);
  if (!tz || !validTz(tz)) fail('VALIDATION_ERROR', 'That timezone is not valid.');
  const df = DATE_FORMATS.includes(b.dateFormat) ? b.dateFormat : 'auto';
  const vat = (Array.isArray(b.vatRates) ? b.vatRates : []).slice(0, 12).map(v => ({ name: clean(v.name, 40), percent: Number(v.percent) }))
    .filter(v => v.name && Number.isFinite(v.percent) && v.percent >= 0 && v.percent <= 100);
  await query(
    `INSERT INTO country_presets (code, name, timezone, currency, date_format, vat_rates) VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT (code) DO UPDATE SET name = $2, timezone = $3, currency = $4, date_format = $5, vat_rates = $6::jsonb, updated_at = NOW()`,
    [code, name, tz, clean(b.currency, 8) || null, df, JSON.stringify(vat)]);
  return { code, name };
}
async function deletePreset(code) {
  const used = await query(`SELECT COUNT(*)::int AS n FROM restaurants WHERE country = $1`, [String(code).toUpperCase()]);
  if (used.rows[0].n) fail('IN_USE', `${used.rows[0].n} restaurant(s) use this country. Change them first.`);
  await query(`DELETE FROM country_presets WHERE code = $1`, [String(code).toUpperCase()]);
}

async function auditList(q = {}) {
  const where = []; const params = [];
  if (q.action) where.push(`action = $${params.push(String(q.action))}`);
  if (q.restaurantId && /^[0-9a-f-]{36}$/i.test(q.restaurantId)) where.push(`restaurant_id = $${params.push(q.restaurantId)}`);
  if (q.admin) where.push(`admin_username ILIKE $${params.push('%' + String(q.admin).replace(/[\\%_]/g, '\\$&') + '%')}`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.from || '')) where.push(`created_at >= $${params.push(q.from)}::date`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.to || '')) where.push(`created_at < ($${params.push(q.to)}::date + 1)`);
  const lim = Math.min(200, Math.max(1, parseInt(q.limit, 10) || 100));
  const r = await query(
    `SELECT id, admin_username, action, restaurant_id, restaurant_name, details, created_at FROM platform_audit_log
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, id DESC LIMIT ${lim}`, params);
  const actions = await query(`SELECT DISTINCT action FROM platform_audit_log ORDER BY 1`);
  return { rows: r.rows, actions: actions.rows.map(x => x.action) };
}

module.exports = { INACTIVE_DAYS, suspendMany, deletePreview, deleteRestaurant, slug, uniqueCode, validTz, clean, list, detail, create, update, suspend, reactivate, resetOwnerPin, unlockOwner, managersOf, transferOwnership, listPresets, savePreset, deletePreset, auditList, getRow, shape };
