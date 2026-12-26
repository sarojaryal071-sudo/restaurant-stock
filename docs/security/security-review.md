# Security review: Stock Counter

Scope: restaurant app, platform admin console, support chat, landing page, backend, scripts, repository.
Method: read the code, then attacked a **local** copy (throwaway local Postgres schema, local backend, local static server, synthetic restaurants "Alpha" and "Bravo", synthetic users and a synthetic platform admin). Nothing was sent to the live Render, Neon or Vercel services, and no value from `backend/.env` was read or printed. Secrets, hashes and tokens are not reproduced in this document.

Tools used (all offline): `node --test` with the project's own harness, `npm audit` (reads the advisory database only), `detect-secrets` (offline) plus a regex sweep over `git log -p`, Playwright/Chromium against the local build, `curl`-style requests from Node `fetch` to localhost. No scanner that phones home was installed. gitleaks, trufflehog, semgrep and eslint-plugin-security were **not** used (not installed in this environment).

## Result in numbers

| Severity | Found | Fixed in code | Needs the owner | Accepted / residual |
|---|---|---|---|---|
| Critical | 1 | 0 | 1 (F-01) | 0 |
| High | 4 | 4 | 0 | 0 |
| Medium | 9 | 9 (F-11 and F-13 closed in round 2) | 0 | 0 |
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
| F-11 | Medium | Fixed | `frontend/js/api.js` | The session token was sent in the URL query on every GET: it lands in access logs, browser history and Referer. | App sends `Authorization: Bearer`; server accepts it first (`574170f`, `1919870`). Round 2 (`5a32349`): the legacy query/body token support is removed on HTTP and socket.io; the token is accepted only in the `Authorization: Bearer` header. | SEC-A8, A10, A15, A16 |
| F-12 | Medium | Fixed | `escapeHtml` | Escaped `< > &` but not quotes: any value placed inside a quoted attribute could break out. No exploitable sink was found (see XSS evidence), this closes the class. | Also escapes `"` and `'` (`574170f`) | SEC-C8 |
| F-13 | Medium | Fixed (round 2) | `xlsx@0.18.5` (sales import) | Known prototype-pollution and ReDoS advisories; no fixed version existed on npm. | Package removed (`5f357c1`). Workbooks are read with `read-excel-file` after a zip pre-check (`fflate`) that refuses macro, OLE, ActiveX and external-link parts, more than 300 parts or more than 30 MB declared unpacked. The 1 MB upload and 20,000-row caps stay, plus 100 columns and 1,000 characters per cell. | SEC-C4 to C6f |
| F-14 | Medium | Fixed | `multer@1.x` | Several DoS advisories on multipart parsing (also in the root `package.json`). | multer 2.5 in `backend` and root (`7302abe`, final commit) | `npm audit` = clean for backend (except F-13/F-19) and root |
| F-15 | Low | Fixed | `POST /api/pos/testSale` | POS simulator existed in production for any user with `pos.sale`; could inject fake sales. | 404 in production unless `ALLOW_POS_SIMULATOR=true` (`7302abe`) | SEC-B5 |
| F-16 | Low | Fixed | CSV export | Text cells beginning with `-` were not neutralised (`=`, `+`, `@`, tab, CR already were). | `-` added, plain numbers untouched (`7302abe`) | SEC-C7 |
| F-17 | Low | Fixed | `clearAuth` | Shared tablet: `sc_cache_*` sessionStorage snapshots survived sign-out. | Cleared on sign-out (`574170f`) | SEC-G3 + browser run |
| F-18 | Low | Fixed | login | Failed logins were not audited. | `LOGIN_FAILED` row (username only, never the PIN) (`1919870`) | SEC-A7 |
| F-19 | Low | **Accepted (dev only)** | `minimatch` inside `nodemon` (backend devDependency) | Two moderate ReDoS advisories (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4) in a tool used only for local `npm run dev`; never installed or run in production. | None needed now; Dependabot proposes the update. `sharp` in the screenshot tool was upgraded (0 advisories). CI (`scripts/audit-gate.js`) fails on any new high or critical advisory. | `npm audit`, GD-5 |
| F-20 | Low | Documented (residual) | `src/loginGuard.js`, platform rate limiter | Counters are in memory: they reset on restart and are per server instance. Fine for the single Render instance; with several instances the limit is per instance. | Round 2 added a global limiter (`src/rateStore.js`, `src/middleware/rateLimit.js`, one module holds all counters). It is still in memory and per instance. | RL-1..RL-7 |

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

## Owner, team chat and My account (change set, part B)

| Area | Rule | Tests |
|---|---|---|
| Owner | `users.is_owner`, exactly one per restaurant (partial unique index). Backfill picks the earliest-created active Manager. Nobody inside the restaurant can edit, demote, deactivate, reset the PIN of or delete the owner (`OWNER_PROTECTED`); the owner changes their own PIN in My account. Ownership moves only through the platform admin's "Transfer ownership" (`restaurants.transfer`, super_admin only, audited `OWNER_TRANSFERRED`, sessions kept). | OWN-1 to OWN-3 |
| Support | Creating tickets, replying, listing, unread counts and the support socket rooms are owner-only, decided by `users.is_owner` on the server. The old `support.use` switch is hidden from the permission UI and ignored (stored role data stays valid). | OWN-4, support tests |
| Team chat | `/api/team/*`: any signed-in active member of the restaurant; tenant and user from the session only; text stored verbatim (control characters stripped), 2000 characters, 20 messages a minute per user, soft delete (author or owner) with the text blanked, audit of deletes without content, socket room `team:<restaurantId>` joined only after a validated restaurant session (platform sockets never join), events carry ids only. No platform route, export or audit payload reads these tables. | TEAM-1 to TEAM-9 |
| My account | `/api/account/*`: own account only (no id parameters). Change PIN with stronger rules (no repeats, no runs, not the current PIN), sessions listed by device label only (the raw user agent is never stored or shown), sign out other devices, last 30 own audit entries, access summary, per-user theme. | ACC-1 to ACC-6 |
| Manager tools | A PIN set by someone else is temporary (`must_change_pin`): until the person chooses their own, every route except change-PIN, reading the profile and sign-out answers `PIN_CHANGE_REQUIRED`. `POST /api/staff/:id/unlock` clears the sign-in lock (`staff.edit`, audited); the owner account only by the owner or the platform admin. | MGR-1 to MGR-3 |

New data: `users.is_owner`, `users.theme`, `sessions.device_label`, tables `team_messages` and `team_reads` (all additive). No new environment variables.

## Round 2 (residual risks closed)

| # | Change | Commit | Tests |
|---|---|---|---|
| 1 | Session token accepted only in the `Authorization: Bearer` header (HTTP and socket.io); query/body tokens rejected | `5a32349` | SEC-A15, A16 |
| 2 | `xlsx` removed; `read-excel-file` plus zip pre-check; same 1 MB / 20,000-row caps | `5f357c1` | SEC-C6 to C6f |
| 3 | Global rate limiting per user and per IP, strict limits on expensive routes, 429 + Retry-After; one small store module | `5f40eaf` | RL-1 to RL-7 |
| 4 | Platform admin TOTP two-factor: encrypted secret, 8 hashed single-use recovery codes, replay guard, lockout, audited reset, `PLATFORM_REQUIRE_2FA` | `8bd8cdd` | 2FA-1 to 2FA-12 |
| 5 | innerHTML guard: static check that fails on a new interpolation not escaped through the helper; 36 more values escaped | `fcb173b` | IH-1 to IH-4 |
| 6 | CI (Postgres, tests, audit gate, secret scan), Dependabot, `SECURITY.md`, stronger `.gitignore`, `sharp` upgraded | `a8c46a9` | GD-1 to GD-7 |
| 7 | Access log without query, ids, headers or bodies; scrubbed 500 log; `security.txt`; hygiene tests | `d035eca` | HG-1 to HG-6 |

Decided not to do: HttpOnly-cookie sessions (needs a CSRF design, larger change); a shared (Redis) limiter store (a new service; the app runs as one instance); blocking sockets of unenrolled admins under `PLATFORM_REQUIRE_2FA` (HTTP routes are blocked, which makes the socket useless, and a socket cut would add a lockout path); making every 401 message identical (the "expired" wording helps the client sign in again and reveals no record).

## Public registration and the approval gate (round 3)

New public routes (all in `docs/security/route-inventory.md`, regenerated with `node backend/scripts/route-inventory.js`): `GET /api/onboarding/countries`, `POST /api/onboarding/suggest`, `POST /api/onboarding/username-available`, `POST /api/onboarding/register`. They are rate limited per IP (`reg:try` 30/h on every attempt, `reg:ip` 3/h on valid submissions, `reg:look` 60/min on lookups; in memory, so they reset when the API restarts), reject input over fixed length limits, carry a honeypot field, and answer duplicates with the same generic text. They never return a token: the applicant signs in afterwards.

* **The gate.** A registration creates a restaurant in status `pending`. `requireAuth` reads `restaurants.status` from the database on every request and answers `403 ONBOARDING_NOT_APPROVED` for `pending` and `declined` restaurants on every route except a short allow-list (status, reply, logout, own account, change password, theme, session touch). Socket connections for these restaurants are refused. Test `onboardingGate.test.js` (OB-1 to OB-10) sweeps every restaurant-session route in the inventory and every dispatcher action; the proof line printed by the test: 86 routes refused, 9 allow-listed, 75 platform/public rows checked, 31 of 31 dispatcher actions refused.
* **Database trigger.** Migration section `onboarding_status_guard` adds a trigger that refuses to move a restaurant out of `pending`/`declined`, and refuses moving a live restaurant into them, unless the transaction set `app.onboarding_transition` (`approve` or `decline`). Only `onboarding.service.js` does that, inside its transaction, so a bug elsewhere cannot approve a restaurant.
* **Approval.** One transaction: restaurant to `trial`, request to `approved`, audit entry (ids and names, never message text). No credential is created or shown: the applicant keeps the password they chose.
* **What the platform admin sees.** What the applicant typed, never their password (stored only as a hash), never restaurant data or Team chat. Decline reasons are internal; the applicant only sees the optional message and the deletion date.
* **Retention.** Declined requests are deleted 90 days after declining (record, restaurant row and users) by an hourly in-process check and a manual "Delete expired now" action. Pending and info-requested requests are never deleted automatically. Tests ON-7 and ON-8.
* **Owner passwords.** Owners may use a free password of 10 to 128 characters (common ones rejected); staff keep PINs. Login decides the account type by who owns the name, not by the length of the secret. Trade-off: a name that belongs only to a platform admin keeps the admin path's own silent lockout instead of the visible 429 throttle, so an attacker who tries one name more than 5 times could tell admin names from restaurant names by the missing 429.
* **Restaurant delete and inactivity.** Delete is `super_admin` only (`restaurants.delete`), suspended restaurants only, and needs the exact name typed; the dialog shows counts, never contents. One transaction, every delete scoped by `restaurant_id`, discovered from the schema so a new table cannot be forgotten; invoices keep a plain-text restaurant name. Audit has id and name only. The inactivity flag (60 days without login, stock count or import) is display only: nothing is suspended or deleted automatically; bulk suspend needs a confirmation. Tests RD-1 to RD-7.
* **Not tested here.** Browsers other than Chromium, the real mail path (no email is sent by this feature), behaviour behind the live proxy (the per-IP limits use the client address the proxy reports), several API instances (limits and the retention timer run per process).

## International readiness (round 4)
* **Registration inputs.** The time zone must be one of the chosen country's zones (list from `src/data/countries.json`, checked server-side) and the currency a real ISO 4217 code (`Intl.supportedValuesOf('currency')`); anything else is refused and nothing is created. The POS answer is a fixed choice plus a length-limited text; every value is escaped on output.
* **Zones in SQL.** Period filters put the restaurant's zone into SQL as a literal, never from request data: `restaurantTime.sqlTz()` accepts only `[A-Za-z0-9_+-/]` names that `Intl` knows, otherwise `'UTC'`. Tested with an injection string.
* **Currency change.** Only a platform admin with `restaurants.manage` can change a live restaurant's currency, only with an explicit `confirmCurrencyChange`, and the audit entry records old and new. Restaurant users have no route that touches it.
* **Skipped tests.** The 18 tests that were skipped need two disposable databases (see `backend/README.md`); they now run and pass. Running them found a real defect: migrations could not build a brand-new database (two tables were altered before they were created). Fixed in `migration.js`.

## Not tested / limits of this review
- The live Render, Neon and Vercel deployments (by rule). `vercel.json` headers were checked with a local emulator of its rules, not on Vercel itself: confirm with `curl -I` after deploy.
- Statistical timing analysis, volumetric/DDoS load, multi-instance behaviour, TLS configuration, Render/Neon account settings, mobile OS behaviour of the installed web app.
- `innerHTML` sinks (223 found): every interpolation is now checked by a static script (`scripts/check-innerhtml.js`, test IH-1..IH-4); 1,250 of 1,529 are provably escaped, constant or numeric and the other 212 distinct expressions are listed with a written reason in `scripts/innerhtml-baseline.json`. That is a static check of how values are interpolated, not proof that no sink is exploitable: the baseline reasons were written by reading the code and a wrong reason would hide a problem.
- Not checked: GitHub Actions and Dependabot only run once the owner enables them on GitHub; the workflow file was not executed on GitHub, only its pieces locally. `security.txt` and the `vercel.json` header for it were checked in files, not on Vercel.

## Owner actions (cannot be done from code)
1. **Neon (urgent):** reset the database password for the role named in the old `.env` (Neon console, Roles, Reset password), then set the new `DATABASE_URL` on Render and redeploy. Treat the old string as public. Also review Neon's connection log for unknown IPs, and restrict access with Neon's IP allow-list if your plan has it.
2. **GitHub:** turn on Secret scanning and Push protection (Settings, Code security); enable Dependabot alerts and Dependabot security updates (the weekly version updates come from `.github/dependabot.yml` once the repository is on GitHub); make sure Actions are enabled so `.github/workflows/ci.yml` runs on every push and pull request; protect `main` (require pull request and the CI checks, block force-push and deletion); enable 2FA on the GitHub account. Do not rewrite history unless you want to purge the old file; rotating the password is what actually protects you. If you do purge, use `git filter-repo` on `backend/.env` and `backend_dump.txt`.
3. **Render:** confirm `NODE_ENV=production`, `FRONTEND_URL` is exactly your Vercel domain, `PLATFORM_ADMIN_ENABLED` as intended, `DEBUG_SQL` unset; keep a single instance (login limiter and global limiter are in memory); enable 2FA on the account. New variables from round 2 (names only): `PLATFORM_2FA_KEY` (at least 32 random characters; without it two-factor cannot be enabled and an account that has it enabled cannot sign in), `PLATFORM_REQUIRE_2FA` (set to `true` once every admin has enrolled), `REQUEST_LOG` (optional: `on` or `off`; the access log is on in production by default).
4. **Platform admin two-factor enrolment:** set `PLATFORM_2FA_KEY` on Render and redeploy; each admin signs in, opens My account, Two-factor sign-in, Set up, scans the QR code (or types the key), enters the 6-digit code and stores the 8 recovery codes (shown once). Only then set `PLATFORM_REQUIRE_2FA=true`. If an admin loses the phone and the codes, a super admin uses Team, Reset two-factor (audited). Sockets of an admin who has not enrolled are not blocked by the enforcement flag, only the HTTP routes.
5. **Vercel:** after deploy check `curl -I https://<your-domain>/app` shows the CSP and HSTS headers and `curl https://<your-domain>/.well-known/security.txt` returns the file; enable 2FA; keep the production domain only in `FRONTEND_URL`.
6. **Placeholders to replace before launch:** the contact in `SECURITY.md` and `frontend/.well-known/security.txt` (`security@example.invalid`), the canonical host in `security.txt` (set with `node scripts/set-origin.js`), and its `Expires` date (renew within a year).
7. **Backups:** enable Neon point-in-time restore / scheduled backups and test one restore.
8. **Staff PINs:** existing PIN hashes upgrade to scrypt as each person next signs in. People who never sign in keep the old hash until they do. After a few weeks, ask idle accounts to sign in once or reset their PIN.
9. **Old browser tabs:** after this release a browser still running an old cached copy of the app is asked to sign in again (the old `?token=` form is gone and sessions last at most 24 hours anyway). No action needed beyond telling staff to reload.

## Accepted risks
Open, with the reason each one stays:
- **F-19** `nodemon` / `minimatch`, two moderate advisories, development tool only.
- **F-20** limiters (login, global, platform) are in memory and per instance; fine for the single Render instance, would need a shared store for several.
- **Session token in `localStorage`** (design; mitigated by the strict script CSP and the innerHTML guard). A token in an HttpOnly cookie would need a CSRF design and is not planned.
- **`style-src 'unsafe-inline'`** (the app uses many inline `style=` attributes; scripts remain strict).
- **F-01** is not a code risk but stays open until the owner rotates the Neon password.
- **innerHTML baseline**: 212 reviewed interpolation expressions are accepted by written reason, not by escaping; see the limits section.

Closed in round 2 and removed from this list: legacy query/body token (F-11), `xlsx` (F-13), no global rate limiting, no second factor for the platform admin, unreviewed `innerHTML` interpolations (now a failing test), `sharp` advisory, no CI / Dependabot / secret scan.

## Visible behaviour changes
- Five wrong PINs for the same name from the same address lock that name from that address for up to 15 minutes ("Too many failed attempts"). Other people on the same Wi-Fi are not affected.
- A non-Manager with staff permissions can no longer create, edit, delete or promote a Manager (message: "Only a Manager can change a Manager account").
- Changing or resetting a PIN signs that person out of their other devices.
- Over-large or malformed values now return a validation message instead of a server error.
- The POS simulator endpoint no longer exists in production.
- Fonts are served from the site itself (same look; no request to Google).
- Round 2: a signed-in browser from before this release is asked to sign in again; heavy use of one route returns "Too many requests" (429 with Retry-After) instead of slowing the server; platform admins with two-factor enabled are asked for a 6-digit code (or a recovery code) after the password.

## How to rerun
```
cd backend
service postgresql start                      # local throwaway database only
npm test                                      # all suites (existing + security*.test.js)
node --test test/security*.test.js            # just the security suites
node scripts/route-inventory.js               # regenerates docs/security/route-inventory.md
node ../scripts/check-innerhtml.js            # frontend innerHTML guard (also test IH-1)
node ../scripts/audit-gate.js                 # npm audit gate (fails on high/critical not in .github/audit-allowlist.json)
node ../scripts/scan-secrets.js --all         # secret scan of every tracked file (CI scans only what a change adds)
npm audit                                     # dependency advisories (repeat in repo root and tools/landing-screenshots)
```
Browser checks (hostile names in every view, CSP errors, routing, shared tablet) used a throwaway backend started from `backend/test/helpers/tenants.js` and a static server applying `frontend/vercel.json`; they are not part of `npm test`.
