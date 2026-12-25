'use strict';
// Restaurant side of Help and feedback. Mounted at /api/support only when PLATFORM_ADMIN_ENABLED=true.
const express = require('express');
const svc = require('./support.service');
const hub = require('./hub');
const { limited } = require('../platform/rateLimit');
const { requireAuth } = require('../../auth');

const router = express.Router();
// Contacting platform support is owner-only: decided by users.is_owner on the server, never by a permission switch.
router.use(requireAuth, (req, res, next) => {
  if (!req.auth || !req.auth.userId || req.auth.isOwner !== true) return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Only the restaurant owner can contact platform support.' });
  next();
});
router.use((req, res, next) => { if (req.sessionToken) hub.bump(req.sessionToken); next(); });

const h = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e && e.code) return res.json({ ok: false, code: e.code, error: e.error });
    console.error('support route error:', e);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' });
  }
};
const who = (req) => 'u:' + (req.auth.userId || req.auth.restaurantId);
const slow = (req, res) => {
  if (limited('support-write:' + who(req), 20, 60 * 1000)) { res.json({ ok: false, code: 'RATE_LIMITED', error: 'Too many messages. Please wait a minute.' }); return true; }
  return false;
};

router.get('/tickets', h(async (req, res) => res.json({ ok: true, tickets: await svc.listForRestaurant(req.auth.restaurantId), supportOnline: hub.adminOnline() })));
router.get('/unread', h(async (req, res) => res.json({ ok: true, unread: await svc.unreadForRestaurant(req.auth.restaurantId) })));
router.post('/tickets', h(async (req, res) => {
  if (slow(req, res)) return;
  const r = await svc.createTicket(req.auth.restaurantId, req.auth.userId, req.body || {});
  hub.publicMessage(r.ticket.id, req.auth.restaurantId, 'restaurant');
  res.json({ ok: true, ticket: r.ticket, supportOnline: hub.adminOnline() });
}));
router.get('/tickets/:id', h(async (req, res) => res.json({ ok: true, ...(await svc.threadForRestaurant(req.auth.restaurantId, req.params.id)), supportOnline: hub.adminOnline() })));
router.post('/tickets/:id/messages', h(async (req, res) => {
  if (slow(req, res)) return;
  const r = await svc.restaurantReply(req.auth.restaurantId, req.auth.userId, req.params.id, (req.body || {}).text);
  hub.publicMessage(r.ticketId, req.auth.restaurantId, 'restaurant');
  res.json({ ok: true });
}));

module.exports = router;
