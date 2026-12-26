'use strict';
const express = require('express');
const svc = require('./restaurants.service');
const { requirePlatformAuth, logout } = require('./platformAuth');
const team = require('./team.service');
const fin = require('./finance.service');
const { CURRENCY } = require('./finance.constants');
const { audit } = require('./audit');
const support = require('../support/support.service');
const health = require('./health.service');
const series = require('./series.service');
const errors = require('./errors');
const hub = require('../support/hub');
const { limited } = require('./rateLimit');
const { requirePermission: need, listFor } = require('./permissions');
const tf = require('./twofactor.service');

const onb = require('./onboarding.service');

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

router.get('/me', need('account.self'), h(async (req, res) => res.json({ ok: true, admin: { username: req.platform.username, role: req.platform.role, permissions: listFor(req.platform.role), twoFactor: await tf.status(req.platform.id) } })));
router.post('/logout', need('account.self'), (req, res, next) => { hub.disconnectToken(req.platform.token); next(); }, logout);
router.use((req, res, next) => { hub.bump(req.platform.token); next(); });

// ---- Onboarding (public registrations awaiting review). Read: restaurants.view; every action: restaurants.manage. Audit entries carry ids and names only, never message text.
router.get('/onboarding', need('restaurants.view'), h(async (req, res) => res.json({ ok: true, ...(await onb.list(req.query)) })));
router.get('/onboarding/summary', need('restaurants.view'), h(async (req, res) => res.json({ ok: true, counts: await onb.counts() })));
router.get('/onboarding/:id', need('restaurants.view'), h(async (req, res) => res.json({ ok: true, request: await onb.detail(req.params.id) })));
router.post('/onboarding/cleanup', need('restaurants.manage'), h(async (req, res) => {
  const r = await onb.cleanupExpired();
  await audit(A(req), 'ONBOARDING_CLEANUP', null, { deleted: r.deleted }, req.platform.ip);
  res.json({ ok: true, ...r });
}));
router.post('/onboarding/:id/ask', need('restaurants.manage'), h(async (req, res) => {
  const r = await onb.askInfo(req.params.id, req.body && req.body.text, A(req));
  await audit(A(req), 'ONBOARDING_INFO_REQUESTED', { id: r.restaurantId, name: r.name }, { requestId: r.id }, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/onboarding/:id/approve', need('restaurants.manage'), h(async (req, res) => {
  const r = await onb.approve(req.params.id, req.body || {}, A(req));
  await audit(A(req), 'ONBOARDING_APPROVED', { id: r.restaurantId, name: r.name }, { requestId: r.id, country: r.country, timezone: r.timezone, edited: r.changed }, req.platform.ip);
  res.json({ ok: true, restaurantId: r.restaurantId, name: r.name, status: 'trial' });
}));
router.post('/onboarding/:id/decline', need('restaurants.manage'), h(async (req, res) => {
  const r = await onb.decline(req.params.id, req.body || {}, A(req));
  await audit(A(req), 'ONBOARDING_DECLINED', { id: r.restaurantId, name: r.name }, { requestId: r.id }, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/onboarding/:id/note', need('restaurants.manage'), h(async (req, res) => {
  const r = await onb.addNote(req.params.id, req.body && req.body.text, A(req));
  await audit(A(req), 'ONBOARDING_NOTE_ADDED', { id: r.restaurantId, name: r.name }, { requestId: r.id }, req.platform.ip);
  res.json({ ok: true });
}));
router.delete('/onboarding/:id', need('restaurants.manage'), h(async (req, res) => {
  const r = await onb.remove(req.params.id);
  await audit(A(req), 'ONBOARDING_DELETED', { id: null, name: r.name }, { requestId: r.id }, req.platform.ip);
  res.json({ ok: true });
}));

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
  await audit(A(req), 'RESTAURANT_UPDATED', { id: after.id, name: after.name }, { fields: Object.keys(req.body || {}).filter(k => k !== 'token' && k !== 'confirmCurrencyChange'),
    ...(r.before && r.before.currency !== after.currency ? { currencyFrom: r.before.currency || null, currencyTo: after.currency || null } : {}) }, req.platform.ip);
  res.json({ ok: true, restaurant: after });
}));
router.post('/restaurants/bulk-suspend', need('restaurants.manage'), h(async (req, res) => {
  const done = await svc.suspendMany(req.body && req.body.ids);
  for (const d of done) await audit(A(req), 'RESTAURANT_SUSPENDED', { id: d.id, name: d.name }, { endedSessions: d.endedSessions, bulk: true, reason: 'inactive' }, req.platform.ip);
  res.json({ ok: true, suspended: done.length });
}));
router.get('/restaurants/:id/delete-preview', need('restaurants.delete'), h(async (req, res) => res.json({ ok: true, preview: await svc.deletePreview(req.params.id) })));
router.delete('/restaurants/:id', need('restaurants.delete'), h(async (req, res) => {
  const r = await svc.deleteRestaurant(req.params.id, req.body && req.body.confirmName);
  await audit(A(req), 'RESTAURANT_DELETED', { id: r.id, name: r.name }, null, req.platform.ip);   // id and name only; the counts shown in the dialog are not stored
  res.json({ ok: true });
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
  require('../loginGuard').clearUser(r.username);
  await audit(A(req), 'OWNER_UNLOCKED', { id: r.restaurant.id, name: r.restaurant.name }, { owner: r.username }, req.platform.ip);
  res.json({ ok: true, username: r.username });
}));

router.get('/restaurants/:id/managers', need('restaurants.transfer'), h(async (req, res) => res.json({ ok: true, managers: await svc.managersOf(req.params.id) })));
router.post('/restaurants/:id/transfer-ownership', need('restaurants.transfer'), h(async (req, res) => {
  const r = await svc.transferOwnership(req.params.id, (req.body || {}).userId);
  await audit(A(req), 'OWNER_TRANSFERRED', { id: r.restaurant.id, name: r.restaurant.name }, { from: r.from, to: r.to }, req.platform.ip);
  res.json({ ok: true, owner: r.to });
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


// ---------------- Admin team, my account, platform info ----------------
// The link base is FRONTEND_URL if set, otherwise the request's Origin (http/https only). Never emailed; shown once.
function inviteUrl(req, token) {
  let base = process.env.FRONTEND_URL || req.headers.origin || '';
  try { const u = new URL(base); if (!/^https?:$/.test(u.protocol)) base = ''; else base = u.origin + (u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '')); } catch (e) { base = ''; }
  return base ? `${base}/?invite=${token}` : null;
}
const invitePayload = (req, r) => ({ ok: true, invite: r.invite, inviteUrl: inviteUrl(req, r.token), invitePath: `/?invite=${r.token}` });
router.get('/team', need('settings.team'), h(async (req, res) => res.json({ ok: true, team: await team.list(), you: req.platform.id })));
router.post('/team/invites', need('settings.team'), h(async (req, res) => {
  const r = await team.createInvite(A(req), req.body || {});
  await audit(A(req), 'ADMIN_INVITED', null, { username: r.invite.username, role: r.invite.role }, req.platform.ip);
  res.json(invitePayload(req, r));
}));
router.post('/team/invites/:id/reissue', need('settings.team'), h(async (req, res) => {
  const r = await team.reissue(A(req), req.params.id);
  await audit(A(req), 'ADMIN_INVITE_REISSUED', null, { username: r.invite.username, role: r.invite.role }, req.platform.ip);
  res.json(invitePayload(req, r));
}));
router.delete('/team/invites/:id', need('settings.team'), h(async (req, res) => {
  const r = await team.cancelInvite(req.params.id);
  await audit(A(req), 'ADMIN_INVITE_CANCELLED', null, { username: r.username, role: r.role }, req.platform.ip);
  res.json({ ok: true });
}));
router.patch('/team/admins/:id', need('settings.team'), h(async (req, res) => {
  const r = await team.setRole(A(req), req.params.id, String((req.body || {}).role || ''));
  await audit(A(req), 'ADMIN_ROLE_CHANGED', null, { username: r.username, from: r.from, to: r.to }, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/team/admins/:id/disable', need('settings.team'), h(async (req, res) => {
  const r = await team.setDisabled(A(req), req.params.id, true);
  await audit(A(req), 'ADMIN_DISABLED', null, { username: r.username }, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/team/admins/:id/enable', need('settings.team'), h(async (req, res) => {
  const r = await team.setDisabled(A(req), req.params.id, false);
  await audit(A(req), 'ADMIN_ENABLED', null, { username: r.username }, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/account/password', need('account.self'), h(async (req, res) => {
  const b = req.body || {};
  const r = await team.changePassword(req.platform, b.current, b.next, req.platform.ip);
  await audit(A(req), 'ADMIN_PASSWORD_CHANGED', null, { username: r.username }, req.platform.ip);
  try { hub.disconnectAdmin(req.platform.id); } catch (e) { /* ignore */ }
  res.json({ ok: true });
}));
// ---- Two-factor sign-in (TOTP). The secret and recovery codes are returned ONCE (begin / enable / recovery-codes), never again. ----
router.get('/account/2fa', need('account.self'), h(async (req, res) => res.json({ ok: true, twoFactor: await tf.status(req.platform.id) })));
router.post('/account/2fa/begin', need('account.self'), h(async (req, res) => {
  const r = await tf.begin(req.platform, (req.body || {}).password, req.platform.ip);
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, ...r });
}));
router.post('/account/2fa/enable', need('account.self'), h(async (req, res) => {
  const r = await tf.enable(req.platform, (req.body || {}).code, req.platform.ip);
  await audit(A(req), 'ADMIN_2FA_ENABLED', null, { username: req.platform.username }, req.platform.ip);
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, ...r });
}));
router.post('/account/2fa/disable', need('account.self'), h(async (req, res) => {
  const b = req.body || {};
  await tf.disable(req.platform, b.password, b.code, req.platform.ip);
  await audit(A(req), 'ADMIN_2FA_DISABLED', null, { username: req.platform.username }, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/account/2fa/recovery-codes', need('account.self'), h(async (req, res) => {
  const b = req.body || {};
  const r = await tf.regenerate(req.platform, b.password, b.code, req.platform.ip);
  await audit(A(req), 'ADMIN_2FA_RECOVERY_REGENERATED', null, { username: req.platform.username }, req.platform.ip);
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, ...r });
}));
router.post('/team/admins/:id/2fa/reset', need('settings.team'), h(async (req, res) => {
  const r = await tf.reset(A(req), req.params.id);
  await audit(A(req), 'ADMIN_2FA_RESET', null, { username: r.username }, req.platform.ip);
  try { hub.disconnectAdmin(req.params.id); } catch (e) { /* ignore */ }
  res.json({ ok: true });
}));
router.get('/platform-info', need('settings.platform'), h(async (req, res) => res.json({ ok: true, finance: { currency: CURRENCY }, inviteHours: team.INVITE_HOURS, frontendUrlSet: !!process.env.FRONTEND_URL })));

// ---------------- Finance (the platform owner's own billing; no restaurant sales data) ----------------
const money = (n) => ({ amountCents: n });
router.get('/finance/overview', need('finance.view'), h(async (req, res) => res.json({ ok: true, ...(await fin.overview(req.query.month, req.query.basis)) })));
router.get('/finance/summary-lite', need('finance.view'), h(async (req, res) => res.json({ ok: true, ...(await fin.summaryLite()) })));
router.get('/finance/summary', need('finance.view'), h(async (req, res) => res.json({ ok: true, ...(await fin.summary(req.query.month, req.query.basis)) })));
router.get('/finance/trend', need('finance.view'), h(async (req, res) => res.json({ ok: true, ...(await fin.trend(req.query.months, req.query.end, req.query.basis)) })));
router.get('/finance/restaurants', need('finance.view'), h(async (req, res) => res.json({ ok: true, ...(await fin.restaurantsTable(req.query.month, req.query.basis)) })));
router.patch('/finance/restaurants/:id/fee', need('finance.manage'), h(async (req, res) => {
  const r = await fin.setFee(req.params.id, req.body || {});
  await audit(A(req), 'FEE_CHANGED', r.restaurant, { from: r.from, to: r.to }, req.platform.ip);
  res.json({ ok: true });
}));
router.get('/finance/invoices', need('finance.view'), h(async (req, res) => res.json({ ok: true, ...(await fin.listInvoices(req.query)) })));
router.post('/finance/invoices/generate', need('finance.manage'), h(async (req, res) => {
  const r = await fin.generate(A(req), (req.body || {}).period);
  await audit(A(req), 'INVOICES_GENERATED', null, { period: r.period, created: r.createdCount, skipped: r.skippedCount, invoices: r.created.slice(0, 100).map(x => ({ id: x.id, invoiceNo: x.invoiceNo, amountCents: x.amountCents })) }, req.platform.ip);
  res.json({ ok: true, period: r.period, createdCount: r.createdCount, skippedCount: r.skippedCount });
}));
router.post('/finance/invoices/:id/pay', need('finance.manage'), h(async (req, res) => {
  const r = await fin.markPaid(req.params.id, (req.body || {}).paidOn);
  await audit(A(req), 'INVOICE_PAID', { id: r.invoice.restaurantId, name: r.invoice.restaurant }, { id: r.invoice.id, invoiceNo: r.invoice.invoiceNo, period: r.invoice.period, amountCents: r.invoice.amountCents, paidOn: r.paidOn }, req.platform.ip);
  res.json({ ok: true });
}));
router.post('/finance/invoices/:id/void', need('finance.manage'), h(async (req, res) => {
  const r = await fin.voidInvoice(req.params.id);
  await audit(A(req), 'INVOICE_VOIDED', { id: r.invoice.restaurantId, name: r.invoice.restaurant }, { id: r.invoice.id, invoiceNo: r.invoice.invoiceNo, period: r.invoice.period, amountCents: r.invoice.amountCents }, req.platform.ip);
  res.json({ ok: true });
}));
router.patch('/finance/invoices/:id', need('finance.manage'), h(async (req, res) => {
  const r = await fin.setNote(req.params.id, (req.body || {}).note);
  await audit(A(req), 'INVOICE_NOTE_CHANGED', { id: r.invoice.restaurantId, name: r.invoice.restaurant }, { id: r.invoice.id, invoiceNo: r.invoice.invoiceNo }, req.platform.ip);
  res.json({ ok: true });
}));
router.get('/finance/expenses', need('finance.view'), h(async (req, res) => res.json({ ok: true, ...(await fin.listExpenses(req.query.month, req.query.basis)) })));
router.post('/finance/expenses', need('finance.manage'), h(async (req, res) => {
  const e = await fin.createExpense(A(req), req.body || {});
  await audit(A(req), 'EXPENSE_CREATED', null, { id: e.id, category: e.category, amountCents: e.amountCents, spentOn: e.spentOn, recurring: e.recurring }, req.platform.ip);
  res.json({ ok: true, expense: e });
}));
router.patch('/finance/expenses/:id', need('finance.manage'), h(async (req, res) => {
  const e = await fin.updateExpense(req.params.id, req.body || {});
  await audit(A(req), 'EXPENSE_UPDATED', null, { id: e.id, category: e.category, amountCents: e.amountCents, spentOn: e.spentOn, recurring: e.recurring }, req.platform.ip);
  res.json({ ok: true, expense: e });
}));
router.delete('/finance/expenses/:id', need('finance.manage'), h(async (req, res) => {
  const e = await fin.deleteExpense(req.params.id);
  await audit(A(req), 'EXPENSE_DELETED', null, e, req.platform.ip);
  res.json({ ok: true });
}));

module.exports = router;
