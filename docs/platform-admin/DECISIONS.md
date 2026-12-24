# Decisions

1. Password hashing for platform admins uses Node's built-in `crypto.scrypt` (salted, per-user). The repo's only hash
   is unsalted SHA-256 for 4-digit style PINs, which is not acceptable for 12+ character admin passwords. No new package.
2. `server.js` now exports `app` and only auto-starts when run directly (`require.main === module`) so tests can
   mount the real app on an ephemeral port. Behaviour of `npm start` is unchanged.
3. Tests use Node's built-in `fetch` and `node:test`; no supertest dependency.
4. Platform and restaurant sessions live in different tables, so neither token type can validate in the other's middleware.
