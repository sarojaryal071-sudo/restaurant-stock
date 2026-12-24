'use strict';
// Platform error log. A middleware watches every response; a 5xx is recorded (restaurant, route pattern, method, status,
// sanitized message, short stack, time). NEVER stored: request/response bodies, headers, query strings, tokens, PINs.
const crypto = require('crypto');
const { query } = require('../../database');

const KEEP_DAYS = 30;
const MAX_PER_MINUTE = 200;
let windowStart = 0, inWindow = 0, lastPurge = 0;

function scrub(text, max) {
  let t = String(text == null ? '' : text);
  t = t.replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [redacted]')
       .replace(/\b(token|pin|password|passwd|secret|authorization|api[_-]?key)\b(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2[redacted]')
       .replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]')
       .replace(/\b[A-Za-z0-9+\/_-]{40,}={0,2}/g, '[redacted]')
       .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
       .replace(/postgres(ql)?:\/\/\S+/gi, 'postgres://[redacted]');
  return t.slice(0, max);
}
// '/api/recipes/3f2a...-uuid/cost?x=1' -> '/api/recipes/:id/cost'  (no query string, ids collapsed so repeats group)
function routeOf(req) {
  const raw = String(req.originalUrl || req.url || '').split('?')[0];
  return raw.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id').replace(/\/\d+(?=\/|$)/g, '/:id').slice(0, 200);
}
function shortStack(err) {
  const lines = String((err && err.stack) || '').split('\n').slice(1, 6).map(l => l.trim().replace(/\(?\/[^)\s]*\/(?=[^/]+:\d+:\d+\)?$)/, '('));
  return scrub(lines.join('\n'), 800);
}
const fingerprint = (method, route, message) =>
  crypto.createHash('sha1').update(method + ' ' + route + ' ' + String(message).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, 'N').replace(/\d+/g, 'N').slice(0, 120)).digest('hex');

async function record(req, res) {
  const now = Date.now();
  if (now - windowStart > 60000) { windowStart = now; inWindow = 0; }
  if (++inWindow > MAX_PER_MINUTE) return;                      // a flood must not become a second outage
  const err = res.locals && res.locals.platformError;
  const route = routeOf(req);
  const message = scrub(err && err.message ? err.message : 'Server error (' + res.statusCode + ')', 300);
  const rid = req.auth && req.auth.restaurantId ? req.auth.restaurantId : null;
  await query(
    `INSERT INTO platform_errors (restaurant_id, route, method, status, message, stack, fingerprint) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [rid, route, String(req.method).slice(0, 8), res.statusCode, message, err ? shortStack(err) : null, fingerprint(req.method, route, message)]);
  if (now - lastPurge > 6 * 3600 * 1000) purge().catch(() => {});
}
function capture(req, res, next) {
  res.on('finish', () => { if (res.statusCode >= 500) record(req, res).catch(() => {}); });
  next();
}
async function purge() {
  lastPurge = Date.now();
  const r = await query(`DELETE FROM platform_errors WHERE created_at < NOW() - make_interval(days => $1)`, [KEEP_DAYS]);
  return r.rowCount;
}

const isUuid = (s) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
function where(q, params) {
  const w = [];
  if (isUuid(q.restaurantId)) w.push(`e.restaurant_id = $${params.push(q.restaurantId)}`);
  if (/^\d{3}$/.test(String(q.status || ''))) w.push(`e.status = $${params.push(Number(q.status))}`);
  if (q.route) w.push(`e.route ILIKE $${params.push('%' + String(q.route).replace(/[\\%_]/g, '\\$&') + '%')}`);
  if (isDate(q.from)) w.push(`e.created_at >= $${params.push(q.from)}::date`);
  if (isDate(q.to)) w.push(`e.created_at < ($${params.push(q.to)}::date + 1)`);
  return w.length ? 'WHERE ' + w.join(' AND ') : '';
}
// Repeated errors are grouped by fingerprint (same method, route pattern and message shape).
async function listGrouped(q = {}) {
  await purge().catch(() => {});
  const params = [];
  const r = await query(
    `SELECT e.fingerprint, COUNT(*)::int AS count, MIN(e.created_at) AS first_seen, MAX(e.created_at) AS last_seen,
            COUNT(DISTINCT e.restaurant_id)::int AS restaurants, MAX(e.route) AS route, MAX(e.method) AS method, MAX(e.status) AS status,
            (ARRAY_AGG(e.message ORDER BY e.created_at DESC))[1] AS message
     FROM platform_errors e ${where(q, params)} GROUP BY e.fingerprint ORDER BY MAX(e.created_at) DESC LIMIT 200`, params);
  return r.rows.map(x => ({ fingerprint: x.fingerprint, count: x.count, firstSeen: x.first_seen, lastSeen: x.last_seen, restaurants: x.restaurants, route: x.route, method: x.method, status: x.status, message: x.message }));
}
async function listFlat(q = {}) {
  await purge().catch(() => {});
  const params = [];
  const r = await query(
    `SELECT e.id, e.created_at, e.route, e.method, e.status, e.message, e.fingerprint, rest.name AS restaurant
     FROM platform_errors e LEFT JOIN restaurants rest ON rest.id = e.restaurant_id ${where(q, params)} ORDER BY e.created_at DESC LIMIT 200`, params);
  return r.rows.map(x => ({ id: x.id, at: x.created_at, route: x.route, method: x.method, status: x.status, message: x.message, fingerprint: x.fingerprint, restaurant: x.restaurant }));
}
async function occurrences(fp) {
  if (!/^[0-9a-f]{40}$/.test(String(fp))) return { occurrences: [] };
  const r = await query(
    `SELECT e.id, e.created_at, e.route, e.method, e.status, e.message, e.stack, rest.name AS restaurant
     FROM platform_errors e LEFT JOIN restaurants rest ON rest.id = e.restaurant_id WHERE e.fingerprint = $1 ORDER BY e.created_at DESC LIMIT 50`, [fp]);
  return { occurrences: r.rows.map(x => ({ id: x.id, at: x.created_at, route: x.route, method: x.method, status: x.status, message: x.message, stack: x.stack, restaurant: x.restaurant })) };
}

module.exports = { capture, record, purge, listGrouped, listFlat, occurrences, scrub, routeOf, KEEP_DAYS };
