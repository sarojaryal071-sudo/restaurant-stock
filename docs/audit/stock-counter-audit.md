# Stock Counter — Pre-Launch Audit

Read-only audit. No application code, config, schema or style was changed. Branch: `audit/stock-counter`. Measurements were taken against a throwaway local PostgreSQL 16 instance seeded with synthetic data (10 categories × 20 items) — never against any real or production database, and no `backend/.env` values were read or copied.

## 1. Go/no-go for tomorrow

**No-go until P0 #1 and #2 below are fixed (both are S effort, hours not days).** Everything that is live right now (today's deployed commit) keeps working for existing users, but the app cannot survive a fresh database: running the migration script against an empty Postgres crashes the server on boot (verified by actually doing it). A committed `backend/.env` with real `DATABASE_URL`/`PORT` is sitting in git history because `.gitignore` is corrupted (UTF-16, so git silently ignores nothing in it) — rotate the DB credential regardless of whether the repo is public. Everything else below (P1/P2) is real and worth fixing this week, but none of it stops tomorrow's launch on the existing database.

## 2. Fix list

### P0 — blocks go-live

**P0-1. Fresh-database boot crash — migration statements reference a table before it exists**
- Finding: `runMigrations()` is one giant transaction run on every server start (`backend/server.js:482-491`, before `app.listen`). Inside it, `backend/migration.js:485-491` runs `ALTER TABLE sales_imports ...` and creates `sales_import_effects` with a foreign key to `sales_imports(id)` — but `sales_imports` itself is not created until `backend/migration.js:618-629`, further down the same function.
- Evidence: reproduced directly. Running `runMigrations()` against a genuinely empty PostgreSQL 16 database throws `error: relation "sales_imports" does not exist` at `migration.js:485`, the transaction rolls back, and `server.js`'s `catch` block (`server.js:488-491`) calls `process.exit(1)` — the server never starts. It only "works" today because the live database already has `sales_imports` from some earlier, differently-ordered version of this script; a brand-new environment (disaster recovery, staging, a provider migration) gets a dead server.
- Fix: move the `CREATE TABLE sales_imports` block (`migration.js:618-629`) to before line 485, or move the three `ALTER TABLE sales_imports`/`sales_import_effects` statements (`migration.js:485-500`) to after line 629.
- Effort: S. Data risk: none (pure reordering, no data touched; `IF NOT EXISTS` guards mean this is safe to reorder).
- Expected gain: the app can actually be stood up on a new database. Without this fix, "go live tomorrow" is a single-point-of-failure on the current database never being lost or needing to be recreated.

**P0-2. `backend/.env` is committed to git, and `.gitignore` cannot stop it**
- Finding: `backend/.env` (containing the real `DATABASE_URL` and `PORT` — not reproduced here) is tracked in git history (`git log --oneline -- backend/.env` shows a commit). `.gitignore` at the repo root does list `.env` and `backend/.env`, but the file itself is UTF-16LE with a BOM and CRLF line endings (`file .gitignore` → `Unicode text, UTF-16, little-endian`), not the plain UTF-8 git expects. Git silently treats every line in it as a no-op pattern, so nothing it lists has ever actually been excluded.
- Evidence: `git ls-files | grep -E '(^|/)\.env'` returns both `backend/.env` and `backend/.env.example`; `iconv -f UTF-16LE -t UTF-8 .gitignore` is needed to read the file's real content.
- Fix: rewrite `.gitignore` as plain UTF-8 (same content), `git rm --cached backend/.env`, and rotate the database credential (changing `.gitignore` does not erase it from history). Also add `node_modules/` and `backend/node_modules/` to the rewritten file (see P2-13).
- Effort: S (the encoding fix and removal); credential rotation is a few minutes with the DB provider.
- Expected gain: stops the one real secret this repo has from being one `git clone` away from anyone with read access, and makes `.gitignore` actually function going forward.

**P0-3. A recipe sale that runs short of stock never creates a Pending Allocation — the whole feature is a dead end**
- Finding: `applyRecipeSaleTx` (`backend/recipes.js:356-447`, documented in its own comment as "the ONLY authoritative recipe ingredient deduction path") throws `INSUFFICIENT_STOCK` and rolls back (`recipes.js:417-422`) when stock is short — it never writes a row to `pending_allocations`. Confirmed by searching the entire backend for `INSERT INTO pending_allocations`: there is no match anywhere in the codebase. `backend/allocations.js` only lists, details, and resolves pending allocations — nothing creates them.
- Evidence: `grep -rln "INSERT INTO pending_allocations" backend --include="*.js"` → no results. `backend/recipes.js:417-422` (the only place a shortage is detected) throws and returns, nothing else.
- Impact: the Pending Allocations panel (frontend), its badge, and the whole manager "resolve by substituting another item" flow (`allocations.js:104-197`, fully implemented and correct) are unreachable in practice — nothing will ever populate them. A shortfall at the point of sale is just a hard failure for staff with no queued fix path for a manager. This is one of the three bugs named in the task brief; it is **still present**.
- Fix: in the `catch` around `applyRecipeSaleTx`'s `INSUFFICIENT_STOCK` error (in `recordSale`, `recipes.js:452-469`, and the POS sale-recording paths that also call `applyRecipeSaleTx`), on that specific error, instead of (or in addition to) failing the sale, insert a `pending_allocations` row (+ `pending_allocation_details` per shortfall ingredient) using the shape `allocations.js`'s read endpoints already expect.
- Effort: M (needs product decision on whether the sale should still fail, or complete with a flagged shortfall — see Q3 in Section 6 — plus the write logic and a test).
- Data risk: touches data (new rows), but only on the already-rare insufficient-stock path; no existing data is modified.
- Expected gain: makes an already-built, already-tested UI flow actually usable; removes a hard dead-end for staff at the worst possible moment (mid-sale).

**P0-4. No brute-force protection on PIN login**
- Finding: `login()` (`backend/auth.js:64-101`) has no rate limiting, no attempt counter, no lockout, and no delay. The PIN is hashed with a single round of SHA-256 (`auth.js:9-11`) — fast by design, which is exactly wrong for a short numeric PIN. No rate-limiting package is installed (`backend/package.json` dependencies: cors, dotenv, express, multer, pg, uuid, xlsx — no `express-rate-limit` or equivalent).
- Evidence: `backend/server.js:108` (`app.post('/api/login', login)`) has no middleware in front of it besides CORS/JSON parsing.
- Fix: add `express-rate-limit` (or equivalent) on `/api/login`, keyed by IP + username, e.g. 5 attempts / 15 minutes. Longer-term, move to a slow hash (bcrypt/scrypt) for the PIN — bigger change, not required for tomorrow.
- Effort: S for rate limiting (one new dependency, a few lines).
- Data risk: none.
- Expected gain: closes an open brute-force path on a login endpoint that is reachable from the public internet.

### P1 — severe performance/reliability, fix this week

**P1-1. `saveStock` makes ~5× more database round trips than it needs to**
- Finding: `saveStock` (`backend/inventory.js:118-236`) already loads the full current stock map and item map up front (`inventory.js:131-145`), but then, inside the loop over each update, re-queries per item: an existence check (`inventory.js:155-158`) that duplicates what `itemMap` already answers, and a reason-validity check (`inventory.js:172-175`, necessarily per-item since the reason differs per row). Then, for every *changed* item, it does a second redundant existence check — a stock-row lookup (`inventory.js:203-206`) to decide INSERT vs UPDATE, when `stockMap` (built at `inventory.js:131-138`) already has that answer — followed by the upsert itself and an adjustment-item insert (`inventory.js:208-225`).
- Evidence (measured directly against the real handler, seeded with 200 items / 20 changed): **106 real DB round trips to save a 20-item count**, 31ms on localhost with no network latency. Of those, roughly 40 are the two provably-redundant per-item checks (`inventory.js:155-158` and `inventory.js:203-206`) that duplicate data already sitting in `itemMap`/`stockMap`.
- Fix: replace `inventory.js:154-159`'s per-item `SELECT` with a lookup against the already-loaded `itemMap`; replace `inventory.js:203-206`'s per-item `SELECT` with a lookup against the already-loaded `stockMap` to decide INSERT vs UPDATE. No query shape changes, no schema changes — just stop re-fetching what's already in memory.
- Effort: S.
- Data risk: none (read-only queries removed; the writes that follow are unchanged).
- Expected gain: cuts ~40 of the 106 round trips immediately (≈38%) with a small, low-risk diff. A further, larger rewrite (single bulk UPSERT with `unnest()` instead of one UPDATE/INSERT per item) would cut the rest but is M/L effort and not needed for tomorrow.

**P1-2. Every authenticated API call pays 5 database round trips just to resolve "who is this and what can they do" — with zero caching**
- Finding: `requireAuth` (`backend/auth.js:122-160`) does a `settings` lookup, a session lookup, a user-role lookup, then calls `permissionsService.getEffectivePermissions` (`backend/src/permissions/permissions.service.js:7-37`), which itself always does 2 more queries (`getAllDefinitions` + `getRolePermissions`), on **every single request**, with no caching at any level (no in-memory cache, no per-token cache, nothing stored in the session row itself).
- Evidence (measured directly): one authenticated request through `requireAuth` = **5 DB round trips**, 7ms on localhost. `preloadWorkspace()` (`frontend/js/auth.js:59-76`) fires ~7 parallel API calls immediately after login for a manager (loadStock, listRecipes, getInventoryConfig, getSettings, getPermissions, listStaff, getPosSales) — each one independently re-pays this same 5-round-trip tax, i.e. roughly 35 near-identical permission queries fired in the first second after every login, none of them sharing a result with any other.
- Fix: cache `getEffectivePermissions(restaurantId, role)` in-process for a short TTL (e.g. 30–60s) or invalidate on the specific permission-write endpoints (`PATCH /api/permissions`); that alone removes ~4 of every 5 round trips this function makes under concurrent requests. A deeper fix (put role/permissions in the session row at login so `requireAuth` needs 1 query instead of 3-5) is more invasive and can follow later.
- Effort: S for an in-process TTL cache; M for the deeper session-embedding version.
- Data risk: none, as long as the cache is invalidated on permission writes (`settingsController`/`permissionsController` paths).
- Expected gain: this is the single biggest lever on "slow from login to first usable screen" — it is paid by literally every request, multiplied by however many requests any one screen fires.

**P1-3. `loadStock` and `listRecipes` both do one query per row instead of one JOIN**
- Finding: `loadStock` (`backend/inventory.js:39-113`) queries categories once, then items once *per category* inside a `for` loop (`inventory.js:53-64`). `listRecipes` (`backend/recipes.js:316-348`) does the identical shape: recipes once, then ingredients once *per recipe* (`recipes.js:328-334`).
- Evidence (measured): loadStock for 10 categories / 200 items = **11 round trips** (1 + 1 per category), 16ms on localhost.
- Fix: replace both with a single query using a JOIN (categories↔items↔stocks for loadStock; recipes↔recipe_ingredients↔items for listRecipes) and group the rows in application code. Existing indexes already support this (`idx_items_category_restaurant`, `idx_recipe_ingredients_recipe`).
- Effort: M (query rewrite + result-shaping code, needs a test pass).
- Data risk: none (read-only).
- Expected gain: turns `1 + N` round trips into 1 for both of the two most-loaded screens in the app (Inventory and Recipes).

**P1-4. Recipe Cost preload is one HTTP request per recipe, each paying the full auth tax again**
- Finding: `loadRecipeCostsFor` (`frontend/js/recipes.js:26-33`) fires `api.getRecipeCost(r.id)` for every recipe in parallel, right after login (`frontend/js/auth.js:87`) and on every Recipes-page load with an empty cache. Each of those requests independently re-runs the full `requireAuth` tax from P1-2 on top of its own ingredient-JOIN query in `backend/recipeCost.js:getRecipeCost`.
- Evidence: this is the exact "one costing request per recipe" N+1 the task brief named as something to look for; confirmed present by reading `recipes.js:26-33` and `auth.js:87` together.
- Fix: add a `getRecipeCostsBulk(recipeIds)` endpoint that computes costing for all recipes in one request (same ingredient-JOIN query, just not filtered to one `recipe_id`), and call that once from `loadRecipeCostsFor` instead of fanning out per recipe.
- Effort: M.
- Data risk: none (read-only, additive new endpoint; nothing existing changes).
- Expected gain: for a restaurant with, say, 30 recipes, removes 29 of 30 HTTP round trips (and their auth tax) fired in the first second after login.

**P1-5. Migrations run 134 sequential statements, inside one transaction, on every server start, forever — and some of them are exact duplicates**
- Finding: `runMigrations()` has no schema-version tracking; it is a single 907-line function with `IF NOT EXISTS` guards, re-executed statement-by-statement on every boot (`server.js:484`, before `app.listen`). It contains two verbatim-duplicated blocks: the `inventory_units` seed (`migration.js:565-590` and again `migration.js:698-718`), and the adjustment-reasons "migrate direction, delete old generic reasons, reseed directional reasons" sequence (`migration.js:720-755` and again, near-identically, `migration.js:818-855`).
- Evidence (measured against a fully-migrated local database, i.e. the steady state this runs in forever): **134 statements, 67ms on localhost** with zero network latency, zero connection-pool contention, and a database on the same machine. Fresh/cold: 131ms.
- Fix immediately: delete the two duplicated blocks (pure dead weight, no behavior change since both pairs are idempotent no-ops on a database that already ran the first copy). Fix longer-term: track a schema version (e.g. a one-row table with the last-applied migration number) and skip the whole script once it's current, running only new statements added after that version.
- Effort: S for deleting the duplicates; M for real version tracking.
- Data risk: none (both are reorderings/removals of idempotent, already-redundant statements).
- Expected gain: the duplicate removal alone cuts the per-boot statement count by dozens for free. The real win is on a networked managed Postgres (not localhost): 134 sequential round trips at a realistic 15–50ms each is **2–7 seconds added to every single deploy or restart**, which this measurement — taken with zero network latency — cannot show directly (see Section 3).

**P1-6. "Save Changes" always triggers a full inventory reload instead of trusting what it just saved**
- Finding: after a successful save, `frontend/js/inventory.js:486-491` clears the session cache and calls `loadInventory()`, which re-runs the full `loadStock` N+1 (P1-3) from scratch — even though the save request body already contains the exact new quantities that were just confirmed as correct by the server (`{ ok: true }`).
- Fix: on success, set `it.lastConfirmedQty = it.qty` locally for every item in the `changed` list and re-render from existing state; only fall back to a real reload if the save response ever needs to carry server-computed values (it currently doesn't).
- Effort: S.
- Data risk: none (purely removes an unnecessary refetch; server remains the source of truth on the next real load).
- Expected gain: removes one full network round trip + the N+1 `loadStock` cost from the critical path of every single save — the most frequent action in the app.

**P1-7. One failed preload call silently drops the rest of the workspace**
- Finding: `preloadWorkspace()` uses `Promise.all(tasks)` (`frontend/js/auth.js:61-76`) across ~7 independent calls. `Promise.all` rejects as soon as *any one* of them rejects. `app.js:31-34`'s catch for this just falls back to `loadInventory()` alone — so if, say, `getPosSales('today')` times out, the user silently loses recipes/settings/staff/permissions preload for that session, with no error shown (contrast with `loadRecipeCostsFor`, `recipes.js:26-33`, which correctly uses `Promise.allSettled` for exactly this reason).
- Fix: change `Promise.all(tasks)` to `Promise.allSettled(tasks)` in `auth.js:66` and handle each result independently (same pattern already used correctly elsewhere in this codebase).
- Effort: S.
- Data risk: none.
- Expected gain: one slow/flaky non-critical endpoint (e.g. POS sales summary) can no longer take down the entire post-login data load.

**P1-8. No response compression**
- Finding: no `compression` middleware is installed or used in `backend/server.js`. Measured `loadStock` JSON for 200 items is 46,307 bytes uncompressed; JSON gzips very well (typically 80%+ reduction), so this is being sent roughly 5× larger than it needs to be, on every load, for every restaurant.
- Fix: `app.use(compression())` in `server.js`, after `app.use(express.json())`.
- Effort: S.
- Data risk: none.
- Expected gain: meaningfully smaller payloads on slow/metered connections (the explicit "bad Wi-Fi" scenario in Section 4) for near-zero cost.

### P2 — smaller issues, fix when convenient

**P2-1. Two different multer versions pinned across the repo**
- Finding: root `package.json` pins `multer ^2.2.0` (not required by any code — `grep` for `require('multer')` across the whole repo finds only `backend/src/posSalesImport/posSalesImport.actions.js:2`, which resolves to `backend/node_modules/multer` at `1.4.5-lts.2`, from `backend/package.json`'s `^1.4.5-lts.1`). The root manifest is an orphaned, unused duplicate.
- Fix: delete the dependency from the root `package.json` (or the file, if nothing else in the repo root needs it).
- Effort: S. Data risk: none.
- Expected gain: removes a confusing, unused duplicate that risks installing the wrong major version if any future deploy step runs `npm install` at the repo root.

**P2-2. Both `node_modules` trees and a 171KB stale source dump are committed**
- Finding: `backend/node_modules` (1,580 tracked files) and the repo-root `node_modules` (132 tracked files) are both in git — there is no `node_modules` entry in `.gitignore` at all (separate from the UTF-16 problem in P0-2, this one was simply never added). `backend_dump.txt` (171KB, 4,661 lines) is a full concatenated dump of every backend source file as of some earlier point — it only contains the placeholder `.env.example`, not real secrets, but it is a stale, drifting duplicate of the real source tree.
- Fix: `git rm -r --cached node_modules backend/node_modules backend_dump.txt`, add `node_modules/` to the (fixed) `.gitignore`.
- Effort: S. Data risk: none.
- Expected gain: much smaller/faster clones and CI checkouts; one less place for stale code to be mistaken for current code.

**P2-3. "Today" sales are computed in server-local time, not restaurant-local time**
- Finding: `resolveDateRange` (`backend/src/posSales/posSales.service.js:10-14`) builds "today"'s start/end with `new Date(now.getFullYear(), now.getMonth(), now.getDate())` — the Node process's own local timezone — then converts to ISO/UTC for the query. For a bar/restaurant that trades past midnight local time, and a server process running in UTC (typical default for most hosting), sales made in the last hour or two of trading can be attributed to the wrong calendar day on the Sales "Today" view.
- Fix: accept/derive the restaurant's configured timezone (there is a `restaurant_settings` table already) and compute day boundaries in that timezone rather than the server's.
- Effort: M (needs a timezone setting to exist and be read; the date-math itself is small).
- Data risk: none (display/filter logic only; no stored data changes).

**P2-4. A no-op save still writes a misleading audit log entry**
- Finding: in `saveStock`, if every submitted update is a no-change (`changed.length === 0`), the transaction returns early (`inventory.js:189`) without creating an adjustment header — but the code after the transaction (`inventory.js:229`) still calls `writeLog('BATCH_SAVE', 'Adjustment recorded for 0 items', ...)`, a log line that implies something happened when nothing did.
- Fix: skip the `writeLog` call when `changed.length === 0`.
- Effort: S. Data risk: none.

**P2-5. No unique constraint backing the stocks upsert**
- Finding: `stocks` has a non-unique index on `(item_id, restaurant_id)` (`idx_stocks_item_restaurant`, `migration.js:91`) but no `UNIQUE` constraint, so the check-then-insert pattern in `saveStock` (`inventory.js:203-218`) is the only thing preventing duplicate stock rows for the same item under concurrent saves.
- Fix: add `UNIQUE(item_id, restaurant_id)` to `stocks` and switch the upsert to `INSERT ... ON CONFLICT (item_id, restaurant_id) DO UPDATE`.
- Effort: M (schema change + verifying no existing duplicates first). Data risk: touches data (migration must check for/resolve any existing duplicate rows before adding the constraint).

**P2-6. Warning-colored text fails WCAG AA contrast in the light theme**
- Finding: `--warning` resolves to `--qty-low: #a8641a` (`styles.css:21`, `:root`), used for "needs configuring" states (e.g. the Recipe Cost tab's `recipe-cost-badge-warning`, `styles.css`). Computed contrast of `#a8641a` against the light-theme background `--charcoal-0: #f2ede3` is **4.00:1** — under the WCAG AA minimum of 4.5:1 for normal-size text. (For comparison, the primary text color `--paper` on the same background is 13.17:1, and the accent `--gold-bright` is 5.27:1 — both comfortably pass.)
- Fix: darken `--qty-low` slightly in the light theme (a few percent is enough to clear 4.5:1) or reserve it for larger/bold text and icons only, which have a lower AA threshold (3:1).
- Effort: S. Data risk: none.

**P2-7. `xlsx` is pinned at 0.18.5, the last version published to npm**
- Finding: `backend/src/posSalesImport/posSalesImport.service.js` parses manager-uploaded CSV/XLSX sales reports with the `xlsx` package, pinned at `^0.18.5` and installed as exactly `0.18.5`. SheetJS stopped publishing newer versions to npm after this release (they moved to their own CDN); 0.18.5 is the most current version obtainable through a normal `npm install`. Not an active, exploitable issue found here (upload is manager-only, 1MB limit, `multer.memoryStorage()`), but worth knowing there is no newer npm-distributed patch to move to without changing install source.

## 3. Measurements

Taken against a throwaway local PostgreSQL 16 instance (same machine as this audit, so **zero network latency** — real numbers over a network to a managed Postgres would be higher, not lower), seeded with synthetic data only. Query counts are exact (every real round trip to Postgres was counted by instrumenting `pg`'s `Client.prototype.query`); millisecond timings are indicative, not production numbers.

| What | Result | Notes |
|---|---|---|
| `runMigrations()`, cold (empty DB) | 131 ms, 134 statements | One giant transaction, sequential |
| `runMigrations()`, warm (already migrated, steady state — runs this way on every boot forever) | 67 ms, 134 statements | No schema-version check exists to skip this |
| `requireAuth` for one authenticated request | 7 ms, **5 DB round trips** | Paid again, independently, by every API call |
| `loadStock`, 10 categories × 20 items (200 items) | 16 ms, **11 DB round trips** | 1 + 1-per-category |
| `loadStock` JSON response size, 200 items | **46,307 bytes** uncompressed | No compression middleware in `server.js` |
| `saveStock`, 20 items changed in one batch | 31 ms, **106 DB round trips** | ~40 of these are provably redundant (P1-1) |
| Backend test suite (`cd backend && npm test`) | **79/79 passing**, ~0.26s | All pure-function unit tests; no DB required or used |

**Not measured, and why:**
- End-to-end login→first-usable-screen wall-clock time against the real production frontend+backend+database: out of scope to touch the live deployment, and the sandbox has no route to it. The per-call round-trip counts above (P1-2, P1-3, P1-4) combine additively on that path; a realistic estimate for a manager login with 30 recipes and a managed Postgres at ~20ms RTT per round trip would be in the single-digit seconds, but this is an estimate, not a measurement.
- Real network latency to the actual managed Postgres instance used in production: not reachable from this sandbox, and the task explicitly disallows connecting to it. All DB timings above are therefore floor/best-case numbers (same machine, no network hop) — real numbers will be higher, likely by an order of magnitude for anything involving many sequential round trips (saveStock's 106, migration's 134).
- Browser-level Lighthouse/Web Vitals numbers for the frontend (first paint, TTI) on a real device: no live deployment access in scope for this audit; Section 4 instead reasons from the CSS/JS directly (tap target sizes, DOM work per render, etc.).
- Font file sizes for Fraunces/Inter as actually served by Google Fonts (variable font, subset by browser/script at request time): not fetchable from this sandbox; see Section design-options for how this is handled there.

## 4. Value and ease-of-use recommendations

Walking the counting flow (staff, 390px phone) from the code in `frontend/js/inventory.js` and `frontend/css/styles.css`:

**What's already good, confirmed in code (no change needed):**
- Tap targets are 44px (`--tap: 44px`, `styles.css:40`), meeting the usual minimum.
- Both a stepper (`±` buttons) and direct typing (`qe.type='number'`) are available per item (`inventory.js:74-102`) — not stepper-only.
- Search (`inventory.js:386-410`) and category collapse/expand with persisted state (`inventory.js:45-51`, `localStorage`) both already exist.
- CSV export already exists (`exportBtn`, `inventory.js:531-546`) — "quick export" is not missing, it's already there.
- `beforeunload` warns on unsaved changes (`inventory.js:515-520`), and Ctrl/Cmd+S saves (`inventory.js:509-514`) — good small touches already in place.

**What slows counting down, ranked by value for effort:**

1. **(High value, Low effort) The reason dialog interrupts every single save, for every item, every time.** `saveStock` requires a reason for every changed item with no exception (`backend/inventory.js:164-166`), and the frontend's `openAdjustReasonModal` (`inventory.js:417-453`) makes staff pick a reason (and sometimes type a note) for each one before any save can go through — for a routine 20-item nightly count, that's 20 forced reason selections before the count is even recorded. Recommend: a one-tap "Inventory Count" reason that applies to the whole batch at once when the save is a routine recount (as opposed to a single manual adjustment outside the counting flow), reserving the per-item reason picker for edits made outside a counting session.
2. **(High value, Low effort) No "low stock" view.** Staff counting 100+ items to find the handful that are actually low has to scan everything; a simple filter/sort by "below par" (if a par level exists, or just "qty = 0" otherwise) would directly serve the stated goal of making the app worth using daily.
3. **(Medium value, Low effort) No counted-item progress during a session.** Nothing currently shows "14 of 20 items touched" — `isDirty`/`dirtyUpdates()` (`inventory.js:216-231`) already track exactly this in memory; surfacing a simple counter in the header costs very little and gives staff a sense of being done.
4. **(Medium value, Low effort) No "last counted" timestamp per item.** `stocks.updated_at` already exists in the schema (`migration.js:88`) and is already set on every save (`inventory.js:209`, `216`) — it is simply never sent to or shown in the frontend. Surfacing it (even just on the item's expanded/active state) tells staff whether an item hasn't been counted in a worryingly long time.
5. **(Lower value, Medium effort) No offline/poor-Wi-Fi handling beyond a generic error.** `apiCall` (`frontend/js/api.js:3-63`) has a request timeout and a generic "Network error" message, but a failed `saveStock` on a bad connection loses the typed-in counts entirely unless the user notices the toast and retries before navigating away — there is no local draft persistence of in-progress (unsaved) counts across a failed save/reload. Given the explicit "bad Wi-Fi" scenario in the brief, persisting dirty (uncommitted) quantities to `localStorage` as they're typed, and restoring them on next load if a save never confirmed, would directly address this. This is bigger than the others because it touches the save/retry lifecycle, not just a new read-only view.

## 5. Security notes

- `backend/.env` is tracked in git (see P0-2). The `.gitignore` meant to stop this is UTF-16-encoded and has never actually excluded anything. **Never printed or copied here.**
- No rate limiting on `/api/login` (see P0-4); PIN hashed with a single round of SHA-256, not a slow/salted password hash.
- CORS (`server.js:27-46`) allows any request with no `Origin` header through unconditionally (`if (!origin) return callback(null, true);`) — standard for non-browser clients, but means CORS provides no real protection here; the actual security boundary is the session token, which is the correct thing to rely on. The hardcoded dev origins (`localhost:3000`, `localhost:5173`, `127.0.0.1:5500`, `localhost:5500`) ship into production harmlessly (loopback-only) but are dead config worth removing for clarity.
- No SQL built from string concatenation was found anywhere in `backend/*.js` or `backend/src/**/*.js` — every query reviewed uses parameterized `$1, $2, ...` placeholders.
- File upload limits: the one multer upload found (`posSalesImport.actions.js:4-7`, CSV/XLSX sales report import) has a 1MB `fileSize` limit and uses `memoryStorage()`, gated behind `settings:manage` (manager-only). No unbounded-upload endpoints were found.
- Two multer versions pinned across the repo (root vs. `backend/`) — see P2-1; the one actually used (`backend/node_modules`, `1.4.5-lts.2`) has the real size limit; the root one is unused.
- Required environment variables, by name only (no values read): `DATABASE_URL`, `PORT`, `FRONTEND_URL`, `POS_PROVIDER`. `.env.example` documents only the first two — `FRONTEND_URL` (used for CORS, `server.js:28`) and `POS_PROVIDER` are undocumented for anyone setting up a new environment.
- A `GET /api/health` endpoint exists (`server.js:53-83`) and doubles as a session-restore check; no separate lightweight liveness probe exists, but this one works for that purpose.
- HTTPS/TLS termination is not configured anywhere in this code (expected — that's normally the hosting platform's job, not the app's); confirm with whichever platform serves the backend that TLS is actually terminated there before go-live.
- Database backups: nothing in this repo manages them (expected — that's the Postgres provider's responsibility); see Q5 in Section 6.
- Permission checks are enforced server-side on every sensitive route via `requirePermission(module, action)` (`backend/src/middleware/requirePermission.js`, applied consistently across `server.js`'s route table) — they are **not** frontend-only. The frontend's `can()` checks (used to hide/show UI) are a convenience layer on top of this, not a replacement for it.

## 6. Questions for the owner

1. **P0-3 (Pending Allocations never created):** when a sale runs short of stock, should it still fail immediately for the staff member (current behavior, just also logging a pending allocation for a manager to fix later), or should it succeed and let the manager resolve the shortfall after the fact? This changes what P0-3's fix actually does at the point of sale.
2. Is the backend's production database hosted with automatic backups by its provider? This repo has no backup logic of its own (expected), but it wasn't possible to confirm backups exist without accessing production, which was out of scope for this audit.
3. Is there a real deployment target/process doc anywhere (which platform runs the Express backend day-to-day, separate from the Vercel-hosted frontend)? `server.js` uses a traditional `app.listen()` long-running process, not a serverless handler, so confirming where and how it's actually kept running would help prioritize P1-5 (migration cost per boot) correctly — it matters far more if this process restarts often than if it runs for weeks at a time.
4. Can `backend/.env`'s committed database credential be rotated before launch, independent of whether the repo itself is ever made public? It is in git history now regardless of future `.gitignore` fixes.
5. Would a per-restaurant timezone setting (for P2-3's "Today" sales boundary fix) conflict with anything else already assuming UTC or server-local time elsewhere in the app? A quick scan found no other timezone-sensitive logic besides `posSales.service.js`, but this is worth the owner's own confirmation given how central "today's sales" is to daily use.
