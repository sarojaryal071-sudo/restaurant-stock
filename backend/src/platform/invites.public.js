'use strict';
// Public (no session) endpoints for accepting an admin invitation. Mounted only when PLATFORM_ADMIN_ENABLED=true.
const express = require('express');
const team = require('./team.service');
const { limited } = require('./rateLimit');
const { issueSession, ipOf } = require('./platformAuth');
const { audit } = require('./audit');
const { listFor } = require('./permissions');

const router = express.Router();
const WINDOW = 15 * 60 * 1000;
const guard = (req, res) => {
  if (limited('pi-ip:' + ipOf(req), 30, WINDOW)) { res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Too many attempts. Try again later.' }); return true; }
  return false;
};
const run = (fn) => async (req, res) => {
  try { if (guard(req, res)) return; await fn(req, res); }
  catch (e) { if (e && e.code) return res.json({ ok: false, code: e.code, error: e.error }); console.error('invite route error:', e.message); res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' }); }
};

router.post('/lookup', run(async (req, res) => res.json({ ok: true, ...(await team.lookupInvite((req.body || {}).token)) })));
router.post('/accept', run(async (req, res) => {
  const b = req.body || {};
  const a = await team.acceptInvite(b.token, b.password, ipOf(req));
  const token = await issueSession(a.id);
  await audit({ id: a.id, username: a.username }, 'ADMIN_INVITE_ACCEPTED', null, { username: a.username, role: a.role }, ipOf(req));
  res.json({ ok: true, kind: 'platform', token, admin: { id: a.id, username: a.username, role: a.role, permissions: listFor(a.role) } });
}));
module.exports = router;
