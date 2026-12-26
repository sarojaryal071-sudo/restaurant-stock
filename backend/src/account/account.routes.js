'use strict';
// "My account": every signed-in person, own account only. The user and restaurant always come from the session, never from the request.
const express = require('express');
const crypto = require('crypto');
const { query } = require('../../database');
const auth = require('../../auth');
const { logActivity } = require('../audit/audit.service');

const router = express.Router();
router.use(auth.requireAuth);
router.use((req, res, next) => {
  if (!req.auth || !req.auth.userId) return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Not available.' });
  next();
});
const h = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e && e.code) return res.json({ ok: false, code: e.code, error: e.error });
    console.error('account route error:', require('../middleware/requestLog').describeError(e, req));
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' });
  }
};

router.get('/me', h(async (req, res) => {
  const r = await query(`SELECT u.name, u.username, u.is_owner, u.theme, u.must_change_pin, u.credential_type, ro.name AS role_name
    FROM users u LEFT JOIN roles ro ON ro.id = u.role_id WHERE u.id = $1 AND u.restaurant_id = $2`, [req.auth.userId, req.auth.restaurantId]);
  const u = r.rows[0]; if (!u) return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'Not found.' });
  res.json({ ok: true, profile: { name: u.name, username: u.username, roleName: u.role_name || (req.auth.role === 'manager' ? 'Manager' : 'Staff'), isOwner: u.is_owner === true, theme: u.theme || null, mustChangePin: u.must_change_pin === true, credentialType: u.credential_type || 'pin' } });
}));

// Same handler as /api/change-pin (current PIN required, login throttling, other devices signed out), with the stronger PIN rules.
router.post('/change-pin', auth.changePin);

router.get('/sessions', h(async (req, res) => {
  const r = await query(`SELECT token, created_at, last_activity_at, device_label FROM sessions
    WHERE user_id = $1 AND restaurant_id = $2 AND expires_at > NOW() ORDER BY last_activity_at DESC NULLS LAST LIMIT 50`, [req.auth.userId, req.auth.restaurantId]);
  res.json({ ok: true, sessions: r.rows
    .filter((s) => !auth.isIdleExpired(s.last_activity_at ? new Date(s.last_activity_at).getTime() : Date.now(), Date.now()))
    .map((s) => ({ device: s.device_label || 'Unknown device', createdAt: s.created_at, lastUsedAt: s.last_activity_at, current: s.token === req.sessionToken })) });
}));

router.post('/sign-out-others', h(async (req, res) => {
  const r = await query(`DELETE FROM sessions WHERE user_id = $1 AND token <> $2 RETURNING token`, [req.auth.userId, req.sessionToken]);
  auth.clearSessionsForUser(req.auth.userId);
  if (process.env.PLATFORM_ADMIN_ENABLED === 'true') { const hub = require('../support/hub'); r.rows.forEach((x) => hub.disconnectToken(x.token)); }
  await logActivity(req.auth.restaurantId, req.auth.userId, 'SESSIONS_SIGNED_OUT', 'Signed out other devices', { entity: 'user', entityId: req.auth.userId });
  res.json({ ok: true, signedOut: r.rowCount });
}));

router.get('/activity', h(async (req, res) => {
  const limit = 30;
  const r = await query(`SELECT action, details, timestamp FROM logs WHERE user_id = $1 AND restaurant_id = $2 AND action NOT IN ('LOGIN_FAILED') ORDER BY timestamp DESC LIMIT ${limit}`, [req.auth.userId, req.auth.restaurantId]);
  res.json({ ok: true, entries: r.rows.map((e) => ({ action: e.action, details: e.details, at: e.timestamp })) });
}));

const MODULE_LABEL = { inventory: 'Inventory', recipes: 'Recipes', sales: 'Sales', settings: 'Settings', staff: 'Staff', reports: 'Reports', activity: 'Activity log', intake: 'Stock intake', preps: 'Preps', roles: 'Roles', pos: 'POS integration' };
router.get('/access', h(async (req, res) => {
  const defs = await query(`SELECT module, permission, label FROM permission_definitions WHERE enabled = TRUE ORDER BY sort_order, module, permission`);
  const perms = req.auth.permissions || {};
  const byMod = new Map();
  for (const d of defs.rows) {
    if (!perms[d.module] || perms[d.module][d.permission] !== true) continue;
    if (!byMod.has(d.module)) byMod.set(d.module, []);
    byMod.get(d.module).push(d.label);
  }
  const areas = [...byMod.entries()].map(([m, abilities]) => ({ area: MODULE_LABEL[m] || (m.charAt(0).toUpperCase() + m.slice(1)), abilities }));
  res.json({ ok: true, roleName: req.auth.roleName || (req.auth.role === 'manager' ? 'Manager' : 'Staff'), isOwner: req.auth.isOwner === true, areas });
}));

router.get('/theme', h(async (req, res) => {
  const r = await query(`SELECT theme FROM users WHERE id = $1`, [req.auth.userId]);
  res.json({ ok: true, theme: (r.rows[0] && r.rows[0].theme) || null });
}));
router.put('/theme', h(async (req, res) => {
  const t = (req.body || {}).theme;
  if (t !== null && t !== 'dark' && t !== 'light') return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'Theme must be dark, light or null.' });
  await query(`UPDATE users SET theme = $1 WHERE id = $2 AND restaurant_id = $3`, [t, req.auth.userId, req.auth.restaurantId]);
  res.json({ ok: true, theme: t });
}));

module.exports = router;
