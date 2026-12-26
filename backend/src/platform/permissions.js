'use strict';
// ONE permission map for the platform admin. Every route in routes.js goes through requirePermission(perm).
// The role is read from the database on every request (platformAuth joins platform_admins), so a role change or a
// disable takes effect on the very next request.
const ROLES = ['super_admin', 'support', 'finance'];
const ALL = '*';

const MAP = {
  super_admin: [ALL],
  support: ['account.self', 'dashboard.view', 'restaurants.view', 'restaurants.support', 'messages.use', 'health.view', 'errors.view'],
  finance: ['account.self', 'finance.view', 'finance.manage', 'restaurants.view']
};

// Every permission that exists (the super_admin list is derived from the routes' own declarations).
const KNOWN = ['account.self', 'dashboard.view', 'restaurants.view', 'restaurants.support', 'restaurants.manage', 'messages.use',
  'health.view', 'errors.view', 'audit.view', 'restaurants.transfer', 'restaurants.delete', 'finance.view', 'finance.manage', 'settings.team', 'settings.platform'];

const can = (role, perm) => { const p = MAP[role]; return !!p && (p.includes(ALL) || p.includes(perm)); };
const listFor = (role) => (MAP[role] ? (MAP[role].includes(ALL) ? KNOWN.slice() : MAP[role].slice()) : []);

function requirePermission(perm) {
  if (!KNOWN.includes(perm)) throw new Error('Unknown permission: ' + perm);
  const mw = (req, res, next) => {
    if (!req.platform || !can(req.platform.role, perm)) return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'You do not have access to this.' });
    next();
  };
  mw.perm = perm;       // lets a test prove that every route declares one
  return mw;
}

module.exports = { ROLES, MAP, KNOWN, can, listFor, requirePermission };
