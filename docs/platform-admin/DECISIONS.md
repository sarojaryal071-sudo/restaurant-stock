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
14. socket.io is the only new runtime dependency (`socket.io` 4.x); `socket.io-client` is a dev dependency used only by tests.
    The server serves the browser client itself (`/socket.io/socket.io.js`), loaded by the page only when Help (restaurant)
    or Messages (admin) opens, so nothing is added to the normal app load. Socket CORS reuses the app's allowed-origin list.
15. Sockets carry ids only (`ticket:message {ticketId}`, `ticket:changed`, `support:presence`, `support:unread`); text is always
    fetched over HTTP where permission checks apply. Internal notes are pushed only to the `admins` room, never a ticket room.
16. Socket auth happens once in the connect handshake (restaurant: session + `support.use` + restaurant not suspended; admin:
    platform session). Pings/heartbeats never touch the database; the only DB query after connect is one ownership check per
    `ticket:join`. Each socket has an in-memory idle timer (= SESSION_IDLE_MINUTES) that is reset by that token's HTTP requests
    to support routes; logout, suspension and idle expiry disconnect.
17. `support.use` is created DISABLED and switched on by the migration only when PLATFORM_ADMIN_ENABLED=true, so with the flag
    off the permission list, Manager role and UI are exactly as before. The system Manager (owner) role gets it automatically;
    custom roles do not. Help lives under Settings (as specified), so a user needs Settings access to reach it.
18. Restaurant rules: 4000-character messages, 20 writes/minute per user; admin 60/minute. Text is stored verbatim and always
    rendered with textContent/escaping. Replying to a resolved/waiting ticket reopens it; admin reply moves open/in progress to
    waiting; closed tickets accept no restaurant replies.
19. Announcements: the newest active, in-window one is returned inside the existing login and session-restore (`/api/health`)
    responses; dismissal is stored in sessionStorage per announcement id; no polling.
20. The unread dot is refreshed on page navigation (max once per 10 s) and when the Help list/thread loads; the admin Messages
    badge refreshes on each admin navigation and when a socket event arrives while Messages is open.

## Section 4 decisions

21. **Error log.** A response middleware (mounted only when the feature is on) records every response with status >= 500: restaurant
    (from the session, if any), route pattern (query string removed, uuids and numbers collapsed to `:id`), method, status, a
    sanitized message (<= 300 chars) and the first 4 stack lines. Never stored: bodies, headers, query strings, tokens, PINs
    (messages are scrubbed of `token=`/`pin:`/`password=` values, long hex/base64 strings, emails and database URLs). The
    global Express error handler hands the error to the middleware; 5xx answered directly by a route (no error object) are
    logged as "Server error (500)". Max 200 inserts/minute so an error flood cannot become a second outage. Rows older than
    30 days are deleted when the Errors screen opens and at most every 6 hours when a new error is logged (no scheduler).
    Grouping: sha1 of method + route pattern + message with ids/numbers collapsed.
22. **Health dot rules** (single place: `health.service.js` `evaluate`; thresholds in `THRESHOLDS`). Suspended is always red.
    - RED: 5 or more server errors in 24 h; 50 or more unmatched + unresolved sales lines (last 30 days); 10 or more items below zero stock.
    - AMBER: 1-4 server errors in 24 h; 10-49 unmatched + unresolved lines; 1-9 items below zero; no activity yet or none for 7 days;
      items exist but no stock count for 14 days (or never); 1 or more failed/duplicate import attempts in 7 days.
    - GREEN: none of the above. The dot's tap text lists every reason, worst first.
23. **Definitions.** Activity = any row in the restaurant's activity log. Count = a saved stock count (`inventory_adjustments`).
    Unmatched / unresolved sales lines = the exact numbers on the restaurant's Sales Overview (`overviewTotals`, last 30 days
    in the restaurant's timezone); computed only for restaurants that imported something in 30 days, 4 at a time.
    Duplicate import attempt = activity log `SALES_IMPORT_DUPLICATE`. Failed import attempt = a logged 5xx on a route containing
    `/import` (the app keeps no other record of failed imports, so this is only as complete as the error log).
24. **Dashboard** is computed in one request when opened. "High unmatched lines" uses the amber threshold (10+). "Silent for 7 days"
    ignores suspended restaurants; a restaurant never active counts once it is 7 days old. Open conversations = open, in progress, waiting.
25. **Admin UI escaping.** `esc()` in `platform-admin.js` escapes quotes as well as `<>&`, so values are safe inside attributes
    (found while building the dot buttons: JSON in a `data-` attribute broke on quotes).
26. **Roles** are a static map in code (super_admin, support, finance), enforced per route with `requirePermission`; a test fails for any route without a permission. Role is read from the database each request.
27. **Invites** instead of admin-set passwords: super admins never see another admin's password. Token = 32 random bytes, only its SHA-256 stored, 48 h, single use, one generic error for every invalid case. No email in v1; the link is shown once for the super admin to pass on (`inviteMailer.js` is the later plug-in point).
28. **Finance** is the platform owner's own books. Cents everywhere, EUR via one constant. Overdue is derived, never stored. MRR history is an estimate (no fee history table); per-restaurant margin uses an equal cost split and is labelled "estimate". Invoice numbers come from a per-year counter row updated with `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` inside the generating transaction.
