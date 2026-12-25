'use strict';
// Lists every route the Express app registers (method + full path), for the authorization sweep tests and the inventory.
function listRoutes(app) {
  const out = [];
  const walk = (stack, prefix) => {
    for (const l of stack) {
      if (l.route) {
        for (const m of Object.keys(l.route.methods)) {
          if (/^(get|post|put|patch|delete)$/.test(m)) out.push({ method: m.toUpperCase(), path: prefix + l.route.path });
        }
      } else if (l.name === 'router' && l.handle.stack) {
        const mm = l.regexp.source.match(/^\^\\\/(.*?)\\\/\?\(\?=\\\/\|\$\)/);
        walk(l.handle.stack, prefix + (mm ? '/' + mm[1].replace(/\\\//g, '/') : ''));
      }
    }
  };
  walk(app._router.stack, '');
  return out;
}
const fill = (p) => p.replace(/:(\w+)/g, (m, n) => (n === 'code' ? 'XX' : '00000000-0000-4000-8000-000000000000'));
module.exports = { listRoutes, fill };
