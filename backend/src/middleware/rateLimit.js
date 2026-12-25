'use strict';
// Request-rate limits for the API. Generous globally (a busy restaurant on one Wi-Fi never notices), stricter on expensive routes.
// Counters live in ../rateStore (swap that module for a shared store later). Limits are per minute.
const crypto = require('crypto');
const store = require('../rateStore');
const { ipOf } = require('../loginGuard');

const MIN = 60 * 1000;
const LIMITS = {
  ip: 3000,          // all callers behind one address (a whole restaurant on its Wi-Fi: ~10 devices x 60 calls/min = 600)
  user: 600,         // one signed-in session
  reports: 90,       // report screens fire several queries per view
  export: 20,        // CSV / inventory exports
  import: 12,        // sales-file preview/apply (parsing a workbook is CPU heavy)
  message: 30,       // support chat messages sent
  finance: 150,      // platform finance screens
  invoiceGenerate: 10
};

// Which strict class (if any) a request belongs to.
function classOf(req) {
  const method = req.method;
  const p = String(req.path || '').replace(/\/+$/, '');
  const url = '/api' + p;                      // this middleware is mounted on /api
  if (p === '' && method !== 'GET') {          // the action dispatcher
    const a = String((req.body && req.body.action) || '');
    if (/^export/i.test(a)) return 'export';
    return null;
  }
  if (/\/export(\/|$)/.test(url) || /\/export[A-Za-z]*$/.test(url)) return 'export';
  if (method === 'POST' && /^\/api\/pos\/sales\/import\/(preview|apply|confirm-names)$/.test(url)) return 'import';
  if (method === 'POST' && /\/messages$/.test(url) && /^\/api\/(support|platform\/support)\//.test(url)) return 'message';
  if (method === 'POST' && url === '/api/platform/finance/invoices/generate') return 'invoiceGenerate';
  if (/^\/api\/platform\/finance(\/|$)/.test(url)) return 'finance';
  if (method === 'GET' && /^\/api\/reports\//.test(url)) return 'reports';
  return null;
}

const tokenKey = (req) => {
  const h = String((req.headers && req.headers.authorization) || '');
  const m = /^Bearer\s+(\S{1,200})$/i.exec(h.trim());
  return m ? crypto.createHash('sha1').update(m[1]).digest('hex').slice(0, 20) : null;
};

function refuse(res, wait, what) {
  res.set('Retry-After', String(wait));
  return res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: `Too many ${what} requests. Please wait ${wait} second${wait === 1 ? '' : 's'} and try again.` });
}

function middleware(req, res, next) {
  if (req.method === 'OPTIONS' || req.path === '/ping') return next();
  const ip = ipOf(req);
  const tk = tokenKey(req);
  let r = store.hit('g:ip:' + ip, LIMITS.ip, MIN);
  if (!r.allowed) return refuse(res, r.retryAfterSec, 'network');
  if (tk) { r = store.hit('g:u:' + tk, LIMITS.user, MIN); if (!r.allowed) return refuse(res, r.retryAfterSec, 'account'); }
  const cls = classOf(req);
  if (cls) {
    r = store.hit('c:' + cls + ':' + (tk || ip), LIMITS[cls], MIN);
    if (!r.allowed) return refuse(res, r.retryAfterSec, cls === 'invoiceGenerate' ? 'invoice' : cls);
  }
  next();
}

module.exports = { middleware, classOf, LIMITS };
