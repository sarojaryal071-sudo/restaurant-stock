'use strict';
const express = require('express');
const svc = require('./restaurants.service');
const { requirePlatformAuth, logout } = require('./platformAuth');
const { audit } = require('./audit');
const support = require('../support/support.service');
const health = require('./health.service');
const series = require('./series.service');
const errors = require('./errors');
const hub = require('../support/hub');
const { limited } = require('./rateLimit');
const { requirePermission: need, listFor } = require('./permissions');

const router = express.Router();

// All platform routes need a platform session. Restaurant tokens never validate here.
router.use(requirePlatformAuth);

const h = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e && e.code) return res.json({ ok: false, code: e.code, error: e.error });
    console.error('platform route error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' });
  }
};
const A = (req) => ({ id: req.platform.id, username: req.platform.username });

router.get('/me', need('account.self'), (req, res) => res.json({ ok: true, admin: { username: req.platform.username, role: req.platform.role, permissions: listFor(req.platform.role) } }));
router.post('/logout', need('account.self'), (req, res, next) => { hub.disconnectToken(req.platform.token); next(); }, logout);
router.use((req, res, next) => { hub.bump(req.platform.token); next(); });

router.get('/restaurants', need('restaurants.view'), h(async (req, res) => res.json({ ok: true, restaurants: await svc.list(req.query) })));
router.get('/restaurants/:id', need('restaurants.view'), h(async (req, res) => res.json({ ok: true, restaurant: await svc.detail(req.params.id) })));
router.post('/restaurants', need('restaurants.manage'), h(async (req, res) => {
  const r = await svc.create(req.body || {});
  await audit(A(req), 'RESTAURANT_CREATED', { id: r.id, name: r.name }, { owner: r.username }, req.platform.ip);
  res.json({ ok: true, restaurant: r });
}));
router.patch('/restaurants/:id', need('restaurants.manage'), h(async (req, res) => {
  const r = await svc.update(req.params.id, req.body || {});
  const after = r.after || r;
  await audit(A(req), 'RESTAURANT_UPDATED', { id: after.id, name: after.name }, { fields: Object.keys(req.body || {}).filter(k => k !== 'token') }, req.platform.ip);
  res.json({ ok: true, restaurant: after });
}));
router.post('/restaurants/:id/suspend', need('restaurants.manage'), h(async (req, res) => {
  const r = await svc.suspend(req.params.id);
  await audit(A(req), 'RESTAURANT_SUSPENDED', { id: r.restaurant.id, name: r.restaurant.name }, { endedSessions: r.endedSessions }, req.platform.ip);
  res.json({ ok: true, endedSessions: r.endedSessions });
}));
router.post('/restaurants/:id/reactivate', need('restaurants.manage'), h(async (req, res) => {
  const r = await svc.reactivate(req.params.id);
  await audit(A(req), 'RESTAURANT_REACTIVATED', { id: r.restaurant.id, name: r.restaurant.name }, null, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/restaurants/:id/reset-owner-pin', need('restaurants.support'), h(async (req, res) => {
  const r = await svc.resetOwnerPin(req.params.id);
  await audit(A(req), 'OWNER_PIN_RESET', { id: r.restaurant.id, name: r.restaurant.name }, { owner: r.username }, req.platform.ip);
  res.json({ ok: true, username: r.username, temporaryPin: r.temporaryPin });   // shown once
}));
router.post('/restaurants/:id/unlock', need('restaurants.support'), h(async (req, res) => {
  const r = await svc.unlockOwner(req.params.id);
  await audit(A(req), 'OWNER_UNLOCKED', { id: r.restaurant.id, name: r.restaurant.name }, { owner: r.username }, req.platform.ip);
  res.json({ ok: true, username: r.username });
}));

router.get('/country-presets', need('restaurants.view'), h(async (req, res) => res.json({ ok: true, presets: await svc.listPresets() })));
router.put('/country-presets', need('settings.platform'), h(async (req, res) => {
  const r = await svc.savePreset(req.body || {});
  await audit(A(req), 'COUNTRY_PRESET_SAVED', null, { code: r.code }, req.platform.ip);
  res.json({ ok: true });
}));
router.delete('/country-presets/:code', need('settings.platform'), h(async (req, res) => {
  await svc.deletePreset(req.params.code);
  await audit(A(req), 'COUNTRY_PRESET_DELETED', null, { code: req.params.code }, req.platform.ip);
  res.json({ ok: true });
}));

router.get('/audit', need('audit.view'), h(async (req, res) => res.json({ ok: true, ...(await svc.auditList(req.query)) })));


// ---------------- Communication ----------------
router.get('/support/tickets', need('messages.use'), h(async (req, res) => res.json({ ok: true, tickets: await support.listForAdmin(req.query), unread: await support.unreadForAdmin() })));
router.get('/support/admins', need('messages.use'), h(async (req, res) => res.json({ ok: true, admins: await support.adminsList() })));
router.get('/support/unread', need('messages.use'), h(async (req, res) => res.json({ ok: true, unread: await support.unreadForAdmin() })));
router.get('/support/tickets/:id', need('messages.use'), h(async (req, res) => { const r = await support.threadForAdmin(req.params.id); res.json({ ok: true, ticket: r.ticket, messages: r.messages }); }));
router.post('/support/tickets/:id/messages', need('messages.use'), h(async (req, res) => {
  if (limited('support-admin:' + req.platform.id, 60, 60 * 1000)) return res.json({ ok: false, code: 'RATE_LIMITED', error: 'Too many messages. Please wait a minute.' });
  const b = req.body || {};
  const r = await support.adminReply(req.platform.id, req.params.id, b.text, b.internal ? 'internal_note' : 'admin');
  if (r.internal) hub.internalNote(r.ticketId, r.restaurantId); else hub.publicMessage(r.ticketId, r.restaurantId, 'admin');
  res.json({ ok: true });
}));
router.patch('/support/tickets/:id', need('messages.use'), h(async (req, res) => {
  const r = await support.updateTicket(req.params.id, req.body || {});
  if (r.restaurantId) {
    hub.ticketChanged(req.params.id, r.restaurantId, { from: 'admin' });
    await audit(A(req), 'SUPPORT_TICKET_UPDATED', { id: r.restaurantId, name: null }, { ticket: req.params.id, ...r.changes }, req.platform.ip);
  }
  res.json({ ok: true });
}));
router.get('/announcements', need('messages.use'), h(async (req, res) => res.json({ ok: true, announcements: await support.listAnnouncements() })));
router.post('/announcements', need('messages.use'), h(async (req, res) => {
  const a = await support.createAnnouncement(req.platform.id, req.body || {});
  await audit(A(req), 'ANNOUNCEMENT_CREATED', null, { level: a.level }, req.platform.ip);
  res.json({ ok: true, announcement: a });
}));
router.patch('/announcements/:id', need('messages.use'), h(async (req, res) => {
  const a = await support.updateAnnouncement(req.params.id, req.body || {});
  await audit(A(req), 'ANNOUNCEMENT_UPDATED', null, { id: a.id, active: a.active }, req.platform.ip);
  res.json({ ok: true, announcement: a });
}));
router.delete('/announcements/:id', need('messages.use'), h(async (req, res) => {
  await support.deleteAnnouncement(req.params.id);
  await audit(A(req), 'ANNOUNCEMENT_DELETED', null, { id: req.params.id }, req.platform.ip);
  res.json({ ok: true });
}));


// ---------------- Health, errors, dashboard (computed when the page opens; no background work) ----------------
router.get('/dashboard', need('dashboard.view'), h(async (req, res) => res.json({ ok: true, dashboard: await health.dashboard() })));
router.get('/health', need('health.view'), h(async (req, res) => res.json({ ok: true, restaurants: await health.overview(), thresholds: health.THRESHOLDS })));
router.get('/errors/series', need('errors.view'), h(async (req, res) => res.json({ ok: true, ...(await series.errorSeries(req.query.days)) })));
router.get('/dashboard/series', need('dashboard.view'), h(async (req, res) => res.json({ ok: true, ...(await series.dashboardSeries(req.query.days)) })));
router.get('/dashboard/extras', need('dashboard.view'), h(async (req, res) => res.json({ ok: true, ...(await series.dashboardExtras()) })));
router.get('/restaurants/:id/insights', need('restaurants.view'), h(async (req, res) => res.json({ ok: true, ...(await series.restaurantInsights(req.params.id, req.query.days)) })));
router.get('/errors', need('errors.view'), h(async (req, res) => res.json({ ok: true, keepDays: errors.KEEP_DAYS, errors: req.query.group === '0' ? await errors.listFlat(req.query) : await errors.listGrouped(req.query) })));
router.get('/errors/:fingerprint', need('errors.view'), h(async (req, res) => res.json({ ok: true, ...(await errors.occurrences(req.params.fingerprint)) })));

module.exports = router;
