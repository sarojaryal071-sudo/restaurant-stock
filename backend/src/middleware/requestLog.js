'use strict';
/**
 * One access-log line per API request: method, path WITHOUT the query string, status, duration, and a short non-reversible
 * id of the caller's IP. Never the Authorization header, cookies, request or response bodies, or the query string (which can carry
 * search text, dates and ids). Path parameters that look like ids are collapsed so the log has no per-record identifiers either.
 * Off by default outside production (REQUEST_LOG=on turns it on, REQUEST_LOG=off turns it off).
 */
const crypto = require('crypto');

const ID = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;
const LONG = /\/[A-Za-z0-9_-]{24,}(?=\/|$)/g;     // invite / reset style tokens that can appear in a path
const safePath = (url) => String(url || '').split('?')[0].split('#')[0].replace(ID, '/:id').replace(LONG, '/:token').slice(0, 200);
const who = (ip) => crypto.createHash('sha256').update('ip:' + String(ip || '')).digest('hex').slice(0, 8);

function enabled(env = process.env) {
  if (env.REQUEST_LOG === 'off') return false;
  return env.REQUEST_LOG === 'on' || env.NODE_ENV === 'production';
}

function create(write = (line) => console.log(line), isOn = enabled) {
  return function requestLog(req, res, next) {
    if (!isOn()) return next();
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number((process.hrtime.bigint() - start) / 1000000n);
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean).pop();
      write(`${req.method} ${safePath(req.originalUrl || req.url)} ${res.statusCode} ${ms}ms ip#${who(fwd || req.socket.remoteAddress)}`);
    });
    next();
  };
}

// For console.error on a 500: keep the class, code and a scrubbed first line + stack, never request data or secret-looking values.
function scrub(text) {
  return String(text == null ? '' : text)
    .replace(/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"`]+/gi, '[db-url]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(token|secret|password|passwd|pin|authorization|api[_-]?key|code)\b(\s*[=:]\s*)(\S+)/gi, '$1$2[redacted]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[uuid]')
    .replace(/\b[A-Za-z0-9+\/_-]{40,}\b/g, '[long-value]');
}
function describeError(err, req) {
  const e = err || {};
  const where = req ? `${req.method} ${safePath(req.originalUrl || req.url)}` : '';
  const stack = String(e.stack || '').split('\n').slice(0, 6).join('\n');
  return scrub(`${where} ${e.name || 'Error'}${e.code ? ' [' + e.code + ']' : ''}: ${stack || e.message || ''}`);
}

module.exports = { create, enabled, safePath, scrub, describeError, middleware: create() };
