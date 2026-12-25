'use strict';
// Shared security middleware for the API: response headers, CORS origin check, and one place that keeps internal error
// details (SQL text, file paths, parser messages) out of responses in production.
const isProd = () => process.env.NODE_ENV === 'production';

// The API only serves JSON: lock everything else down and never let a browser or proxy cache an authenticated answer.
function securityHeaders(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cache-Control': 'no-store',
    'X-Permitted-Cross-Domain-Policies': 'none'
  });
  res.removeHeader('X-Powered-By');
  if (isProd()) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// Origins allowed to call the API from a browser. The localhost entries are for development only.
function allowedOrigins() {
  const list = [process.env.FRONTEND_URL];
  if (!isProd()) list.push('http://localhost:3000', 'http://localhost:5173', 'http://127.0.0.1:5500', 'http://localhost:5500');
  return list.filter(Boolean).map((o) => String(o).replace(/\/$/, ''));
}

// In production a 500 never carries err.message (it can contain SQL, table names or paths); the real error stays in the server log.
// Postgres complaining about the SHAPE of a client value (not a server fault): bad number/date/text for a column.
const BAD_INPUT = /bigint out of range|integer out of range|numeric field overflow|value out of range|invalid input syntax|invalid byte sequence|date\/time field value out of range|out of range for type|invalid input value for enum|malformed array literal|cannot be cast|null value in column|violates (check|not-null) constraint/i;
const GENERIC_500 = 'Something went wrong. Please try again.';
function hideServerErrors(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 500 && body && typeof body === 'object' && typeof body.error === 'string' && BAD_INPUT.test(body.error)) {
      res.status(400);
      body = { ok: false, code: 'VALIDATION_ERROR', error: 'One of the values you sent is not valid.' };
    }
    if (isProd() && res.statusCode >= 500 && body && typeof body === 'object' && !Array.isArray(body) && body.error) {
      if (res.locals.platformError === undefined) res.locals.platformError = new Error(String(body.error));
      body = { ...body, error: GENERIC_500 };
    }
    return json(body);
  };
  next();
}

// Final error handler: parse errors are the client's fault (400/413), CORS refusals are 403, the rest is a 500.
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.too.large') return res.status(413).json({ ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'That request is too large.' });
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) return res.status(400).json({ ok: false, code: 'BAD_REQUEST', error: 'The request could not be read.' });
  if (err && err.message === 'Not allowed by CORS') return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Origin not allowed.' });
  if (err && typeof err.message === 'string' && BAD_INPUT.test(err.message)) return res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', error: 'One of the values you sent is not valid.' });
  console.error(require('./requestLog').describeError(err, req));   // class, code, scrubbed stack: never the request body, headers or query string
  res.locals.platformError = err;
  res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: isProd() ? GENERIC_500 : ((err && err.message) || 'Internal server error') });
}

module.exports = { securityHeaders, allowedOrigins, hideServerErrors, errorHandler, GENERIC_500 };
