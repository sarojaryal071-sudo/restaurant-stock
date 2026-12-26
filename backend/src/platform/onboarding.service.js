'use strict';
// Platform side of public registration: review, ask for information, approve, decline, notes, retention.
// The platform admin sees what the applicant typed (never a password/PIN) and never any restaurant data or Team chat.
// The restaurant's status moves ONLY inside these transactions, which set app.onboarding_transition for the database trigger.
const { query, transaction } = require('../../database');
const rest = require('./restaurants.service');
const { purge } = require('./restaurantPurge');
const { RETENTION_DAYS } = require('../onboarding/service');

const fail = (code, error) => { throw { code, error }; };
const clean = rest.clean;
const STATUSES = ['new', 'info_requested', 'approved', 'declined'];
const LEN = { question: 1000, note: 2000, reason: 1000, message: 1000 };
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

const rowShape = (r) => ({
  id: r.id, status: r.status, fullName: r.full_name, email: r.email, venueName: r.venue_name, country: r.country, city: r.city,
  posSystem: r.pos_system, venueType: r.venue_type, createdAt: r.created_at, updatedAt: r.updated_at, deleteAfter: r.delete_after,
  username: r.username || null
});

async function list(q = {}) {
  const where = []; const params = [];
  if (STATUSES.includes(q.status)) where.push(`o.status = $${params.push(q.status)}`);
  if (q.search) {
    const like = '%' + String(q.search).slice(0, 80).replace(/[\\%_]/g, '\\$&') + '%';
    where.push(`(o.full_name ILIKE $${params.push(like)} OR o.email ILIKE $${params.length} OR o.venue_name ILIKE $${params.length} OR o.city ILIKE $${params.length})`);
  }
  const res = await query(
    `SELECT o.*, u.username FROM onboarding_requests o LEFT JOIN users u ON u.id = o.owner_user_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.created_at DESC, o.id LIMIT 500`, params);
  return { requests: res.rows.map(rowShape), counts: await counts() };
}
async function counts() {
  const r = await query(`SELECT COUNT(*) FILTER (WHERE status = 'new')::int AS n_new, COUNT(*) FILTER (WHERE status = 'info_requested')::int AS n_info,
      COUNT(*) FILTER (WHERE status = 'approved')::int AS n_approved, COUNT(*) FILTER (WHERE status = 'declined')::int AS n_declined FROM onboarding_requests`);
  const x = r.rows[0];
  return { new: x.n_new, infoRequested: x.n_info, approved: x.n_approved, declined: x.n_declined, needsAction: x.n_new };   // "needs action" = waiting for a first look or a reply
}

async function getReq(id) {
  if (!isUuid(id)) fail('NOT_FOUND', 'Request not found.');
  const r = await query(`SELECT o.*, u.username, rs.timezone, rs.currency, rs.status AS restaurant_status, rs.name AS restaurant_name
    FROM onboarding_requests o LEFT JOIN users u ON u.id = o.owner_user_id LEFT JOIN restaurants rs ON rs.id = o.restaurant_id WHERE o.id = $1`, [id]);
  if (!r.rows[0]) fail('NOT_FOUND', 'Request not found.');
  return r.rows[0];
}

async function detail(id) {
  const o = await getReq(id);
  const [msgs, notes, events, presets] = await Promise.all([
    query(`SELECT direction, body, author, created_at FROM onboarding_messages WHERE request_id = $1 ORDER BY created_at, id`, [o.id]),
    query(`SELECT id, body, author, created_at FROM onboarding_notes WHERE request_id = $1 ORDER BY created_at DESC, id`, [o.id]),
    query(`SELECT kind, actor, created_at FROM onboarding_events WHERE request_id = $1 ORDER BY created_at, id`, [o.id]),
    query(`SELECT code, name, timezone, currency FROM country_presets ORDER BY name`)
  ]);
  return {
    ...rowShape(o), businessId: o.business_id, staffCount: o.staff_count, applicantNote: o.applicant_note, timezone: o.timezone, currency: o.currency, restaurantName: o.restaurant_name,
    termsAcceptedAt: o.terms_accepted_at, decidedAt: o.decided_at, decidedBy: o.decided_by, declineReason: o.decline_reason, declineMessage: o.decline_message, declinedAt: o.declined_at,
    messages: msgs.rows.map((m) => ({ from: m.direction, body: m.body, author: m.author, at: m.created_at })),
    notes: notes.rows.map((n) => ({ id: n.id, body: n.body, author: n.author, at: n.created_at })),
    timeline: events.rows.map((e) => ({ kind: e.kind, actor: e.actor, at: e.created_at })),
    countries: presets.rows
  };
}

const ev = (tx, id, kind, actor) => tx(`INSERT INTO onboarding_events (request_id, kind, actor) VALUES ($1,$2,$3)`, [id, kind, actor]);

async function askInfo(id, text, admin) {
  const body = String(text == null ? '' : text).trim().slice(0, LEN.question);
  if (!body) fail('VALIDATION_ERROR', 'Write your question first.');
  const o = await getReq(id);
  if (!['new', 'info_requested'].includes(o.status)) fail('NOT_ALLOWED', 'This request is already ' + o.status.replace('_', ' ') + '.');
  await transaction(async (tx) => {
    await tx(`INSERT INTO onboarding_messages (request_id, direction, body, author) VALUES ($1,'admin',$2,$3)`, [o.id, body, admin.username]);
    await tx(`UPDATE onboarding_requests SET status = 'info_requested', updated_at = NOW() WHERE id = $1`, [o.id]);
    await ev(tx, o.id, 'info_requested', admin.username);
  });
  return { id: o.id, restaurantId: o.restaurant_id, name: o.venue_name };
}

// The ONLY code path that moves a restaurant from 'pending' to 'trial'. The trigger in the database refuses it anywhere else.
async function approve(id, b, admin) {
  b = b || {};
  const o = await getReq(id);
  if (!['new', 'info_requested'].includes(o.status)) fail('NOT_ALLOWED', 'Only a request that is waiting can be approved.');
  const name = clean(b.name, 80) || o.venue_name;
  const country = String(b.country || o.country || '').toUpperCase();
  const timezone = clean(b.timezone, 60) || o.timezone || 'UTC';
  if (!country) fail('VALIDATION_ERROR', 'Choose a country.');
  const cp = await query(`SELECT currency FROM country_presets WHERE code = $1`, [country]);
  if (!cp.rows.length) fail('VALIDATION_ERROR', 'Unknown country preset.');
  const currency = clean(b.currency, 8).toUpperCase() || (country !== o.country ? cp.rows[0].currency : o.currency) || cp.rows[0].currency || null;
  if (currency && !require('../onboarding/service').validCurrency(currency)) fail('VALIDATION_ERROR', 'That currency is not valid.');
  if (!rest.validTz(timezone)) fail('VALIDATION_ERROR', 'That timezone is not valid.');
  const changed = [];
  if (name !== o.restaurant_name) changed.push('name'); if (country !== o.country) changed.push('country'); if (timezone !== o.timezone) changed.push('timezone'); if (currency !== (o.currency || null)) changed.push('currency');
  await transaction(async (tx) => {
    await tx(`SELECT set_config('app.onboarding_transition', 'approve', true)`);   // transaction-local flag: gone at COMMIT/ROLLBACK
    const u = await tx(`UPDATE restaurants SET status = 'trial', name = $2, display_name = $2, country = $3, timezone = $4, currency = $5, updated_at = NOW() WHERE id = $1 AND status = 'pending'`, [o.restaurant_id, name, country, timezone, currency]);
    if (!u.rowCount) throw { code: 'NOT_ALLOWED', error: 'This restaurant is no longer pending.' };
    await tx(`UPDATE onboarding_requests SET status = 'approved', decided_at = NOW(), decided_by = $2, updated_at = NOW() WHERE id = $1`, [o.id, admin.username]);
    await ev(tx, o.id, 'approved', admin.username);
  });
  require('../restaurantTime').clearCache && require('../restaurantTime').clearCache(o.restaurant_id);
  return { id: o.id, restaurantId: o.restaurant_id, name, country, timezone, currency, changed };
}

async function decline(id, b, admin) {
  b = b || {};
  const reason = String(b.reason == null ? '' : b.reason).trim().slice(0, LEN.reason);
  const message = String(b.message == null ? '' : b.message).trim().slice(0, LEN.message);
  if (!reason) fail('VALIDATION_ERROR', 'Write the internal reason (the applicant never sees it).');
  const o = await getReq(id);
  if (!['new', 'info_requested'].includes(o.status)) fail('NOT_ALLOWED', 'Only a request that is waiting can be declined.');
  await transaction(async (tx) => {
    await tx(`SELECT set_config('app.onboarding_transition', 'decline', true)`);
    const u = await tx(`UPDATE restaurants SET status = 'declined', updated_at = NOW() WHERE id = $1 AND status = 'pending'`, [o.restaurant_id]);
    if (!u.rowCount) throw { code: 'NOT_ALLOWED', error: 'This restaurant is no longer pending.' };
    await tx(`UPDATE onboarding_requests SET status = 'declined', decline_reason = $2, decline_message = $3, declined_at = NOW(), delete_after = NOW() + make_interval(days => $4),
              decided_at = NOW(), decided_by = $5, updated_at = NOW() WHERE id = $1`, [o.id, reason, message || null, RETENTION_DAYS, admin.username]);
    await ev(tx, o.id, 'declined', admin.username);
  });
  return { id: o.id, restaurantId: o.restaurant_id, name: o.venue_name };
}

async function addNote(id, text, admin) {
  const body = String(text == null ? '' : text).trim().slice(0, LEN.note);
  if (!body) fail('VALIDATION_ERROR', 'Write the note first.');
  const o = await getReq(id);
  await transaction(async (tx) => {
    await tx(`INSERT INTO onboarding_notes (request_id, body, author) VALUES ($1,$2,$3)`, [o.id, body, admin.username]);
    await ev(tx, o.id, 'note_added', admin.username);
  });
  return { id: o.id, restaurantId: o.restaurant_id, name: o.venue_name };
}

// Declined requests only: the record, the restaurant row and its user rows go (same routine as the retention cleanup).
async function remove(id) {
  const o = await getReq(id);
  if (o.status !== 'declined' || o.restaurant_status !== 'declined') fail('NOT_ALLOWED', 'Only a declined request can be deleted.');
  await transaction((tx) => purge(tx, o.restaurant_id));
  return { id: o.id, name: o.venue_name };
}

// Declined AND past their deletion date. Pending / information-requested requests are never touched here.
async function cleanupExpired() {
  const r = await query(`SELECT o.restaurant_id FROM onboarding_requests o JOIN restaurants rs ON rs.id = o.restaurant_id
    WHERE o.status = 'declined' AND rs.status = 'declined' AND o.delete_after IS NOT NULL AND o.delete_after <= NOW() ORDER BY o.delete_after LIMIT 200`);
  let n = 0;
  for (const row of r.rows) { await transaction((tx) => purge(tx, row.restaurant_id)); n++; }
  return { deleted: n };
}
let timer = null;
function startRetention() {
  if (timer) return;
  const run = () => cleanupExpired().then((x) => { if (x.deleted) console.log('onboarding retention: removed ' + x.deleted + ' expired declined request(s)'); }).catch((e) => console.error('onboarding retention failed:', e.message));
  timer = setInterval(run, 60 * 60 * 1000); if (timer.unref) timer.unref();
  setTimeout(run, 30 * 1000).unref();
}

module.exports = { list, counts, detail, askInfo, approve, decline, addNote, remove, cleanupExpired, startRetention, STATUSES };
