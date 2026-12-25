'use strict';
// /api/team: the restaurant's own team chat. Every route needs a signed-in, active member; there is no permission switch
// (everyone can read and write) and no platform access. Restaurant and user come from the session only.
const express = require('express');
const svc = require('./team.service');
const auth = require('../../auth');
const { logActivity } = require('../audit/audit.service');
const { limited } = require('../platform/rateLimit');

const router = express.Router();
router.use(auth.requireAuth);
router.use((req, res, next) => {
  if (!req.auth || !req.auth.userId) return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Not available.' });
  next();
});
const h = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e && e.code) return res.status(e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 400).json({ ok: false, code: e.code, error: e.error });
    console.error('team route error:', require('../middleware/requestLog').describeError(e, req));
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' });
  }
};
const hub = () => { try { return require('../support/hub'); } catch (e) { return null; } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.get('/members', h(async (req, res) => res.json({ ok: true, members: await svc.memberList(req.auth.restaurantId, req.auth.userId) })));

router.get('/messages', h(async (req, res) => {
  const before = req.query.before;
  if (before !== undefined && !(typeof before === 'string' && UUID.test(before))) return res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', error: 'Bad cursor.' });
  res.json({ ok: true, ...(await svc.list(req.auth.restaurantId, req.auth.userId, before)) });
}));

router.post('/messages', h(async (req, res) => {
  if (limited('team-write:' + req.auth.userId, 20, 60 * 1000)) return res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Too many messages. Please wait a moment.' });
  const m = await svc.post(req.auth.restaurantId, req.auth.userId, (req.body || {}).body);
  const t = hub(); if (t && t.teamEvent) t.teamEvent(req.auth.restaurantId, 'team:message', { id: m.id });
  res.json({ ok: true, message: m });
}));

router.delete('/messages/:id', h(async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'Message not found.' });
  const r = await svc.remove(req.auth.restaurantId, req.auth.userId, req.auth.isOwner === true, req.params.id);
  // Audit the removal only (who removed whose message), never the text.
  await logActivity(req.auth.restaurantId, req.auth.userId, 'TEAM_MESSAGE_REMOVED', r.authorId === req.auth.userId ? 'Removed own team message' : 'Removed a team message (owner)', { entity: 'team_message', entityId: r.id });
  const t = hub(); if (t && t.teamEvent) t.teamEvent(req.auth.restaurantId, 'team:deleted', { id: r.id });
  res.json({ ok: true });
}));

router.post('/read', h(async (req, res) => { await svc.markRead(req.auth.restaurantId, req.auth.userId); res.json({ ok: true }); }));
router.get('/unread', h(async (req, res) => res.json({ ok: true, unread: await svc.unread(req.auth.restaurantId, req.auth.userId) })));
router.get('/summary', h(async (req, res) => res.json({ ok: true, ...(await svc.summary(req.auth.restaurantId, req.auth.userId)) })));

module.exports = router;
