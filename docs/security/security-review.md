# Security review: Stock Counter

Scope: restaurant app, platform admin console, support chat, landing page, backend, scripts, repository.
Method: read the code, then attacked a **local** copy (throwaway local Postgres schema, local backend, local static server, synthetic restaurants "Alpha" and "Bravo", synthetic users and a synthetic platform admin). Nothing was sent to the live Render, Neon or Vercel services, and no value from `backend/.env` was read or printed. Secrets, hashes and tokens are not reproduced in this document.

Tools used (all offline): `node --test` with the project's own harness, `npm audit` (reads the advisory database only), `detect-secrets` (offline) plus a regex sweep over `git log -p`, Playwright/Chromium against the local build, `curl`-style requests from Node `fetch` to localhost. No scanner that phones home was installed. gitleaks, trufflehog, semgrep and eslint-plugin-security were **not** used (not installed in this environment).

## Result in numbers

| Severity | Found | Fixed in code | Needs the owner | Accepted / residual |
|---|---|---|---|---|
| Critical | 1 | 0 | 1 (F-01) | 0 |
| High | 4 | 4 | 0 | 0 |
| Medium | 9 | 8 | 0 | 1 (F-13) |
| Low | 6 | 4 | 0 | 2 (F-19, F-20) |

## Findings

| ID | Sev | Status | Where | What | Fix (commit) | Guarding test |
|---|---|---|---|---|---|---|
| F-01 | **Critical** | **Owner action** | git history, commit `1a32fd5` (`backend/.env`), repo is **public** | A real database connection string (Neon) was committed once and untracked later (`8cf5e9f`). Untracking does not remove it from history, and the repository is public. Anyone can read it from the history. | Cannot be fixed in code and history was not rewritten (rule). **Rotate the Neon password now** and update `DATABASE_URL` on Render (see "Owner actions"). | `securityRepo.test.js` SEC-E1/E2 keep it from coming back |
| F-02 | High | Fixed | `POST /api/login` | No brute-force protection on restaurant PIN login. PINs are 4 to 6 digits and usernames are guessable (`name@code`): 10^4 guesses is minutes. | New `src/loginGuard.js`: 5 failures / 15 min per user+IP, 30 / 30 min per user, 60 / 15 min per IP; 429 + `Retry-After`; locked keys are refused before the PIN is checked. Shared restaurant Wi-Fi only locks the person who mistyped (`1919870`) | `securityAuth` SEC-A1 to A3 |
| F-03 | High | Fixed | `users.password_hash` | PINs stored as unsalted SHA-256: identical PINs share a hash across every restaurant and a database leak is cracked instantly. Login compared hashes in SQL (not constant time). | Salted scrypt (same format as admin passwords), constant-time verify, dummy work for unknown users; old rows still log in and are upgraded on the next successful login, so no data migration (`1919870`) | SEC-A4 to A6 |
| F-04 | High | Fixed | `staff` routes / `staff.service.js` | Anyone whose role had the `staff` switches could reset the owner's PIN, create or promote Managers and delete Managers: full takeover of the restaurant. | Only a Manager may create, edit, delete or assign a Manager account (`1919870`) | SEC-F1 |
| F-05 | High (tool-rated Critical) | Fixed | dependency `proxy-addr` (via express) | Advisory: IP spoofing via IPv4-mapped IPv6 trust subnet. Practical impact is low here (no `trust proxy` list) but it was rated critical. | `npm audit fix` (`7302abe`) | `npm audit` |
| F-06 | Medium | Fixed | `changePin`, staff PIN reset | A changed or reset PIN did not end the person's other sessions: a stolen token outlived the reset. | Other sessions deleted on PIN change, reset, role change, deactivation (`1919870`) | SEC-A9, F2, A12 |
| F-07 | Medium | Fixed | `server.js` | No security headers on the API; localhost origins allowed in production CORS; a foreign origin produced a 500. | `src/middleware/security.js`: nosniff, no-store, frame deny, Referrer-Policy, HSTS (production), restricted CSP; CORS localhost only outside production; 403 for foreign origins (`1919870`) | SEC-D1, D2 |
| F-08 | Medium | Fixed | all controllers returning `err.message` | 500 responses echoed database/parser messages (table, column, path names). | Production 500s carry a generic message; real error stays in the server log (`1919870`) | SEC-D3 |
| F-09 | Medium | Fixed | many GET/POST routes | Hostile but valid-JSON input (`99999999999999999999`, NUL byte, bad dates, `null` array items) crashed the handler with a 500. No SQL injection was found (all values are parameterised), but it was a cheap error-flood and leaked text. | Central mapping: database "bad value" errors become 400 `VALIDATION_ERROR`; stock-intake rejects non-object items (`7302abe`) | `securityInput` SEC-C1 to C3 |
| F-10 | Medium | Fixed | `frontend/vercel.json`, `app.html` | No CSP or security headers on the frontend; Google Fonts loaded from third parties; two inline scripts and one inline handler made a strict CSP impossible. | CSP (`script-src 'self'` + the API origin, no inline, no eval, `frame-ancestors 'none'`), HSTS, nosniff, X-Frame-Options, Referrer-Policy, Permissions-Policy, COOP; inline scripts moved to `js/boot.js` and `lp/js/redirect.js`; fonts self-hosted (`574170f`) | `securityFrontend` SEC-D4, G1; browser run, 0 CSP violations |
| F-11 | Medium | Fixed (client) / residual (server) | `frontend/js/api.js` | The session token was sent in the URL query on every GET: it lands in access logs, browser history and Referer. | App sends `Authorization: Bearer`; server accepts it first (`574170f`, `1919870`). The server still accepts the legacy query/body token so a cached old frontend keeps working; remove that later. | SEC-A8, A10 |
| F-12 | Medium | Fixed | `escapeHtml` | Escaped `< > &` but not quotes: any value placed inside a quoted attribute could break out. No exploitable sink was found (see XSS evidence), this closes the class. | Also escapes `"` and `'` (`574170f`) | SEC-C8 |
| F-13 | Medium | **Accepted, mitigated** | `xlsx@0.18.5` (sales import) | Known prototype-pollution and ReDoS advisories; no fixed version exists on npm. | Mitigated: needs a signed-in user with the import permission, 1 MB upload cap, 20,000-row cap, errors are generic (`7302abe`). Recommended: replace with a maintained parser later. | SEC-C4 to C6 |
| F-14 | Medium | Fixed | `multer@1.x` | Several DoS advisories on multipart parsing (also in the root `package.json`). | multer 2.5 in `backend` and root (`7302abe`, final commit) | `npm audit` = clean for backend (except F-13/F-19) and root |
| F-15 | Low | Fixed | `POST /api/pos/testSale` | POS simulator existed in production for any user with `pos.sale`; could inject fake sales. | 404 in production unless `ALLOW_POS_SIMULATOR=true` (`7302abe`) | SEC-B5 |
| F-16 | Low | Fixed | CSV export | Text cells beginning with `-` were not neutralised (`=`, `+`, `@`, tab, CR already were). | `-` added, plain numbers untouched (`7302abe`) | SEC-C7 |
| F-17 | Low | Fixed | `clearAuth` | Shared tablet: `sc_cache_*` sessionStorage snapshots survived sign-out. | Cleared on sign-out (`574170f`) | SEC-G3 + browser run |
| F-18 | Low | Fixed | login | Failed logins were not audited. | `LOGIN_FAILED` row (username only, never the PIN) (`1919870`) | SEC-A7 |
| F-19 | Low | **Accepted** | `qs` (inside express 4.22), `minimatch` (nodemon, dev only), `sharp` (tools/landing-screenshots, dev only) | Moderate/high advisories with no safe fix available, or dev-only tools that only process our own files. | None. `qs` has no fixed express release yet; `sharp` upgrade is a breaking change for a local screenshot tool. | `npm audit` |
| F-20 | Low | Documented | `src/loginGuard.js`, platform rate limiter | Counters are in memory: they reset on restart and are per server instance. Fine for the single Render instance; with several instances the limit is per instance. | Documented only. | n/a |

## What was tested, with evidence (PASS / FIXED / NOT APPLICABLE)

**A. Authentication and sessions**
- PIN brute force per user and per IP, lockout, shared-IP isolation, spoofed `X-Forwarded-For`: FIXED (F-02), tests SEC-A1 to A3.
- User enumeration: PASS (identical body and status for unknown user and wrong PIN; dummy hash work so timing does not distinguish; SEC-A4). Response timing was designed for, not statistically measured.
- Token expiry (24 h absolute, idle limit), revocation on sign-out, PIN change, role change, deactivation, restaurant suspension: PASS/FIXED, SEC-A8, A9, A11, A12. "none"-algorithm and garbage tokens are refused (tokens are opaque random ids, not JWTs): PASS.
- Token in URL: FIXED client side (F-11). localStorage holds the token (XSS would expose it): mitigated by CSP + no sink found, residual inherent to the design.
- Platform admin: dormant when the flag is off (existing `platformDormant`, `platformTeam`): PASS. Restaurant tokens never open platform routes (SEC-B4) and admin tokens do not work on restaurant routes (existing `platformAdmin`): PASS. Lockout (SEC-A14), forced PIN change, invite single use, expiry, re-issue (existing `platformTeam`), invite accept race (SEC-A13), 12-character password policy, disabled admins rejected on the next request (existing): PASS.
- Hashing: scrypt N=16384 r=8 p=1 for admins and, after F-03, for PINs; comparisons use `timingSafeEqual`; no plaintext anywhere: PASS/FIXED.

**B. Authorization and tenant isolation** (`route-inventory.md` is the full table)
- 143 routes plus 31 dispatcher actions: every one refuses a request without a session (SEC-B1, B2), and a signed-in user with every switch off is refused everywhere except the documented any-signed-in routes (SEC-B3, which also proves the token stayed valid). PASS.
- Cross-restaurant read/change/delete/reference by id in path, query, body for every id-taking route (existing `tenantIsolation`, 3 suites): PASS. Tenant id is never taken from the client.
- Mass assignment: staff, role and settings updates build their column lists server-side; unknown body fields are ignored (SEC-C2 sends `__proto__` and column-named fields everywhere): PASS.
- Platform: every route declares `requirePermission` (existing test), support and finance roles are isolated (`platformRoles`), restaurant prices/sales/recipes/staff personal data are not returned (finance and support suites): PASS.
- Socket.io: unauthenticated, wrong-kind, oversize and injected tokens refused; a restaurant cannot join another restaurant's ticket room; an oversize message closes the socket; connects and joins are rate-limited (SEC-B6): PASS.

**C. Injection and input**
- SQL injection: PASS. Hostile values in every query parameter of every GET and every body field of every write route and action (SEC-C1, C2); dynamic ORDER BY/LIMIT are whitelisted or integer-clamped (reviewed in `salesRecords`, `finance.service`, `restaurants.service`, `audit.actions`).
- XSS (stored, reflected, DOM): PASS. Hostile names (`"'><i data-xss=1> " data-xss=1 x="`) were seeded in categories, items, recipes, recipe categories, tax rates, roles, staff, serving units, packages, sales lines, activity log, restaurant name, support ticket, announcements. The restaurant app (every main view) and the admin console (all 8 sections and detail views) rendered them as text; no element or attribute was injected. Browser run, not a repository test.
- CSV/POS import: size cap, garbage and spoofed content types, path-like names, inflated xlsx, formula injection (SEC-C4 to C7): PASS/FIXED. ReDoS in xlsx: mitigated only (F-13).
- JSON limits, prototype pollution, type confusion, negative/NaN/Infinity/overflow quantities: FIXED/PASS (SEC-C2, C3, A5; JSON body limit stays at the 100 KB default; larger bodies get a 413).
- Command injection / path traversal / SSRF: NOT APPLICABLE in the server (no shell, no file-path inputs, no outbound fetch of user URLs). Scripts take no network input.

**D. Web and transport**
- Headers: FIXED on API and frontend (F-07, F-10). Landing and app load with the policy and 0 CSP violations (Chromium, desktop and 390 px). The `ws://127.0.0.1` socket violation seen once was the local test harness, production uses the declared `wss://` origin.
- CORS exact origins, 403 for others: FIXED. CSRF: NOT APPLICABLE for the API (no cookies; token in a header, cross-site pages cannot attach it). Cookies: none are set.
- Open redirects: PASS. The landing redirect always goes to same-origin `/app` and only appends the original query string and hash; `/login` is a fixed redirect (routing matrix re-run after the change). Invite links are built from `FRONTEND_URL` or the Origin header (http/https only) and are shown to the admin, never emailed.
- Production errors: FIXED (F-08). Rate limiting is per user+IP, not IP alone: FIXED (F-02). Debug endpoints: `testSale` FIXED (F-15); `/api/health` returns no secrets.

**E. Secrets, repo, dependencies**
- Working tree: PASS (`detect-secrets` flags only test fixtures and placeholders). History: **F-01**. No other credential was found (private-key hits are `dotenv` README examples from an old committed `node_modules`; connection strings elsewhere are placeholders or local test users).
- `.gitignore` covers `.env` and dumps: PASS. `backend_dump.txt` was committed once in history (source concatenation, no credentials found); no longer tracked.
- `npm audit`: backend 5 remaining (F-13, F-19), root 0, landing-screenshots 1 dev-only (F-19). No typosquatted or abandoned packages were identified from the dependency list (express, pg, multer, socket.io, uuid, cors, dotenv, xlsx; `xlsx` itself is effectively unmaintained on npm).
- Logs contain no PINs, hashes, tokens or invite links (SEC-E3 is a static check; `DEBUG_SQL` logs query text only).
- Audit log: append-only through the API (no update/delete route); sensitive actions covered (logins, PIN, staff, roles, imports, reversals, platform actions). A database administrator could still edit rows: accepted.

**F. Business logic**
- Quantities: negative, NaN, Infinity, overflow refused (SEC-C3). Existing suites cover replay/idempotency of imports, opening-stock cut-off, reversals and finance rules (`saveStock*`, `pos*`, `platformFinance*`).
- Staff: self-edit and self-delete blocked, last Manager protected (existing), role escalation FIXED (F-04), cross-restaurant PIN reset impossible (tenant scoping + platform-only `reset-owner-pin`).
- Account recovery: there is no self-service reset (platform support resets the owner PIN, shown once, forced change): PASS.
- DoS: page sizes clamped, export capped at 5000 rows, upload 1 MB, JSON 100 KB, socket message 2 KB. Volumetric DoS and very long report ranges were **not** load-tested.

**G. Frontend and landing**
- No inline handlers, `javascript:` URLs or third-party scripts/fonts (SEC-G1); no service worker (SEC-G2); sign-out clears token, permissions, restaurant snapshot, caches (SEC-G3 + browser run: after sign-out only `sc_returning` remains and the old token is dead server-side); shared-tablet sign-in as another restaurant showed none of the previous data.
- Landing: mailto and config values are static; query parameters are never rendered.

## Not tested / limits of this review
- The live Render, Neon and Vercel deployments (by rule). `vercel.json` headers were checked with a local emulator of its rules, not on Vercel itself: confirm with `curl -I` after deploy.
- Statistical timing analysis, volumetric/DDoS load, multi-instance behaviour, TLS configuration, Render/Neon account settings, mobile OS behaviour of the installed web app.
- Semantic review of every one of the roughly 200 `innerHTML` sinks line by line: replaced by the seeded-payload browser run plus the quote-escape fix; an unseeded field could still hide a sink.

## Owner actions (cannot be done from code)
1. **Neon (urgent):** reset the database password for the role named in the old `.env` (Neon console, Roles, Reset password), then set the new `DATABASE_URL` on Render and redeploy. Treat the old string as public. Also review Neon's connection log for unknown IPs, and restrict access with Neon's IP allow-list if your plan has it.
2. **GitHub:** turn on Secret scanning and Push protection (Settings, Code security); protect `main` (require pull request or at least block force-push and deletion); turn on Dependabot alerts; enable 2FA on the GitHub account. Do not rewrite history unless you want to purge the old file; rotating the password is what actually protects you. If you do purge, use `git filter-repo` on `backend/.env` and `backend_dump.txt`, then force-push, and note that forks and caches keep copies.
3. **Render:** confirm `NODE_ENV=production`, `FRONTEND_URL` is exactly your Vercel domain, `PLATFORM_ADMIN_ENABLED` as intended, `DEBUG_SQL` unset; keep a single instance (the login limiter is in memory) or ask for a shared limiter first; enable 2FA on the account.
4. **Vercel:** after deploy check `curl -I https://<your-domain>/app` shows the CSP and HSTS headers; enable 2FA; keep the production domain only in `FRONTEND_URL`.
5. **Backups:** enable Neon point-in-time restore / scheduled backups and test one restore.
6. **Staff PINs:** existing PIN hashes upgrade to scrypt as each person next signs in. People who never sign in keep the old hash until they do. After a few weeks, ask idle accounts to sign in once or reset their PIN.
7. **Later hardening (optional):** remove the legacy `?token=` / body token support from `requireAuth` once all clients have updated; replace `xlsx`.

## Accepted risks
F-13 (xlsx, mitigated by caps and permissions), F-19 (dev-only and no-fix advisories), F-20 (in-memory limiter), localStorage token (design; mitigated by CSP), legacy query-token still accepted by the server, `style-src 'unsafe-inline'` (the app uses many inline `style=` attributes; scripts remain strict).

## Visible behaviour changes
- Five wrong PINs for the same name from the same address lock that name from that address for up to 15 minutes ("Too many failed attempts"). Other people on the same Wi-Fi are not affected.
- A non-Manager with staff permissions can no longer create, edit, delete or promote a Manager (message: "Only a Manager can change a Manager account").
- Changing or resetting a PIN signs that person out of their other devices.
- Over-large or malformed values now return a validation message instead of a server error.
- The POS simulator endpoint no longer exists in production.
- Fonts are served from the site itself (same look; no request to Google).

## How to rerun
```
cd backend
service postgresql start                      # local throwaway database only
npm test                                      # all suites (existing + security*.test.js)
node --test test/security*.test.js            # just the security suites
node scripts/route-inventory.js               # regenerates docs/security/route-inventory.md
npm audit                                     # dependency advisories (repeat in repo root and tools/landing-screenshots)
```
Browser checks (hostile names in every view, CSP errors, routing, shared tablet) used a throwaway backend started from `backend/test/helpers/tenants.js` and a static server applying `frontend/vercel.json`; they are not part of `npm test`.
