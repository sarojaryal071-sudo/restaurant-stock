'use strict';
// Public registration routes (no session) and the applicant's status routes (session; the gate allow-lists exactly these two).
const express = require('express');
const svc = require('./service');
const store = require('../rateStore');
const { ipOf } = require('../loginGuard');
const { requireAuth } = require('../../auth');

const pub = express.Router();
const me = express.Router();
const h = (fn) => async (req, res) => {
  try { await fn(req, res); }
  catch (e) {
    if (e && e.code && typeof e.code === 'string' && e.error) return res.status(e.code === 'RATE_LIMITED' ? 429 : 200).json({ ok: false, code: e.code, error: e.error });
    console.error('onboarding route error:', e && e.code ? e.code : 'error');
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' });
  }
};
const light = (req, res, next) => {   // availability / suggestion lookups: cheap but guessable, so limited per IP
  const r = store.hit('reg:look:' + ipOf(req), 60, 60 * 1000);
  if (!r.allowed) { res.set('Retry-After', String(r.retryAfterSec)); return res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Too many requests. Wait a moment.' }); }
  next();
};

pub.get('/countries', light, h(async (req, res) => res.json({ ok: true, countries: await svc.countries(), venueTypes: svc.VENUE_TYPES })));
pub.post('/suggest', light, h(async (req, res) => res.json({ ok: true, username: await svc.suggestUsername(req.body && req.body.fullName, req.body && req.body.venueName) })));
pub.post('/username-available', light, h(async (req, res) => res.json({ ok: true, ...(await svc.usernameAvailable(req.body && req.body.username)) })));
pub.post('/register', h(async (req, res) => res.json({ ok: true, ...(await svc.register(req.body, req)), message: 'Request received.' })));

me.use(requireAuth);
me.get('/status', h(async (req, res) => res.json({ ok: true, ...(await svc.statusFor(req.auth.restaurantId)) })));
me.post('/reply', h(async (req, res) => res.json({ ok: true, ...(await svc.reply(req.auth.restaurantId, req.auth.userId, req.body && req.body.text)) })));

module.exports = { pub, me };
