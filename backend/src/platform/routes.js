'use strict';
const express = require('express');
const svc = require('./restaurants.service');
const { requirePlatformAuth, logout } = require('./platformAuth');
const { audit } = require('./audit');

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

router.get('/me', (req, res) => res.json({ ok: true, admin: { username: req.platform.username, role: req.platform.role } }));
router.post('/logout', logout);

router.get('/restaurants', h(async (req, res) => res.json({ ok: true, restaurants: await svc.list(req.query) })));
router.get('/restaurants/:id', h(async (req, res) => res.json({ ok: true, restaurant: await svc.detail(req.params.id) })));
router.post('/restaurants', h(async (req, res) => {
  const r = await svc.create(req.body || {});
  await audit(A(req), 'RESTAURANT_CREATED', { id: r.id, name: r.name }, { owner: r.username }, req.platform.ip);
  res.json({ ok: true, restaurant: r });
}));
router.patch('/restaurants/:id', h(async (req, res) => {
  const r = await svc.update(req.params.id, req.body || {});
  const after = r.after || r;
  await audit(A(req), 'RESTAURANT_UPDATED', { id: after.id, name: after.name }, { fields: Object.keys(req.body || {}).filter(k => k !== 'token') }, req.platform.ip);
  res.json({ ok: true, restaurant: after });
}));
router.post('/restaurants/:id/suspend', h(async (req, res) => {
  const r = await svc.suspend(req.params.id);
  await audit(A(req), 'RESTAURANT_SUSPENDED', { id: r.restaurant.id, name: r.restaurant.name }, { endedSessions: r.endedSessions }, req.platform.ip);
  res.json({ ok: true, endedSessions: r.endedSessions });
}));
router.post('/restaurants/:id/reactivate', h(async (req, res) => {
  const r = await svc.reactivate(req.params.id);
  await audit(A(req), 'RESTAURANT_REACTIVATED', { id: r.restaurant.id, name: r.restaurant.name }, null, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/restaurants/:id/reset-owner-pin', h(async (req, res) => {
  const r = await svc.resetOwnerPin(req.params.id);
  await audit(A(req), 'OWNER_PIN_RESET', { id: r.restaurant.id, name: r.restaurant.name }, { owner: r.username }, req.platform.ip);
  res.json({ ok: true, username: r.username, temporaryPin: r.temporaryPin });   // shown once
}));
router.post('/restaurants/:id/unlock', h(async (req, res) => {
  const r = await svc.unlockOwner(req.params.id);
  await audit(A(req), 'OWNER_UNLOCKED', { id: r.restaurant.id, name: r.restaurant.name }, { owner: r.username }, req.platform.ip);
  res.json({ ok: true, username: r.username });
}));

router.get('/country-presets', h(async (req, res) => res.json({ ok: true, presets: await svc.listPresets() })));
router.put('/country-presets', h(async (req, res) => {
  const r = await svc.savePreset(req.body || {});
  await audit(A(req), 'COUNTRY_PRESET_SAVED', null, { code: r.code }, req.platform.ip);
  res.json({ ok: true });
}));
router.delete('/country-presets/:code', h(async (req, res) => {
  await svc.deletePreset(req.params.code);
  await audit(A(req), 'COUNTRY_PRESET_DELETED', null, { code: req.params.code }, req.platform.ip);
  res.json({ ok: true });
}));

router.get('/audit', h(async (req, res) => res.json({ ok: true, ...(await svc.auditList(req.query)) })));

module.exports = router;
