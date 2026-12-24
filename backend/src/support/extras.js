'use strict';
// Extra fields for the app's existing startup responses (login and the session-restore health call): the active
// announcement banner and the unread-reply count. Nothing is returned (and nothing is queried) when the feature is off.
const { enabled } = require('../platform/enabled');
async function forSession(restaurantId, permissions) {
  if (!enabled()) return {};
  const svc = require('./support.service');
  const canUse = !!(permissions && permissions.support && permissions.support.use);
  const [announcement, unread] = await Promise.all([svc.activeAnnouncement().catch(() => null), canUse ? svc.unreadForRestaurant(restaurantId).catch(() => 0) : 0]);
  return { announcement, support: { enabled: true, unread } };
}
module.exports = { forSession };
