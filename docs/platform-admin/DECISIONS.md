# Decisions

1. Password hashing for platform admins uses Node's built-in `crypto.scrypt` (salted, per-user). The repo's only hash
   is unsalted SHA-256 for 4-digit style PINs, which is not acceptable for 12+ character admin passwords. No new package.
2. `server.js` now exports `app` and only auto-starts when run directly (`require.main === module`) so tests can
   mount the real app on an ephemeral port. Behaviour of `npm start` is unchanged.
3. Tests use Node's built-in `fetch` and `node:test`; no supertest dependency.
4. Platform and restaurant sessions live in different tables, so neither token type can validate in the other's middleware.
5. Login routing: a secret of 12+ characters can only be an admin password (restaurant PINs are 4-6 digits), so that path
   always runs one scrypt (real or dummy) and answers with the SAME generic failure text a restaurant PIN failure uses.
   Short credentials never touch the platform tables. Lockout: 5 failures in 15 minutes locks silently for 15 minutes
   (also an in-memory 30/15min limiter per IP and per username, so unknown names behave identically).
6. Admin usernames must not contain `@` (the CLI enforces it); restaurant usernames always do. The login screen uses that
   only to pick the PIN field's keyboard (numeric vs. full, 6 vs. 128 characters) - no visible hint.
7. Platform sessions: `platform_sessions` (token stored as SHA-256, 24 h max, idle expiry = the app's SESSION_IDLE_MINUTES).
   The browser keeps the token in sessionStorage only, so closing the tab signs the admin out; a reload returns to login.
8. Temporary owner PIN: 6 random digits, shown once, stored only as the app's usual hash; never written to the audit log.
   There is no forced-change flow in the app today, so the admin is told to ask the owner to change it.
9. "Unlock account" = switch the owner's login back on (`is_active`) because restaurant logins have no lockout.
10. Suspended restaurants: login answers code RESTAURANT_SUSPENDED with a clear message; suspending deletes the restaurant's
    session rows and clears this process's auth caches (another instance may keep a cached session up to 30 s).
11. The "restaurant timezone setting" did not exist; `restaurants.timezone` was added (nullable, UTC when empty) in section 2
    follow-up work and is set from the country preset when a restaurant is created.
12. 404 page: `frontend/404.html` for static hosts plus an in-place guard in `index.html` that renders the same page for
    any extension-less last path segment (for example /admin) without redirecting.
13. The Messages/Health/Errors/Dashboard tabs show "not available yet" until sections 3-4.
