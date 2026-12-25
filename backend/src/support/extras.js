'use strict';
// Extra fields for the app's existing startup responses (login and the session-restore health call): the active
// announcement banner and the unread-reply count. Nothing is returned (and nothing is queried) when the feature is off.
const { enabled } = require('../platform/enabled');
async function forSession(restaurantId, isOwner) {
  if (!enabled()) return {};
  const svc = require('./support.service');
  const canUse = isOwner === true;   // contacting platform support is owner-only
  const [announcement, unread] = await Promise.all([svc.activeAnnouncement().catch(() => null), canUse ? svc.unreadForRestaurant(restaurantId).catch(() => 0) : 0]);
  return { announcement, support: { enabled: canUse, unread } };
}
module.exports = { forSession };
