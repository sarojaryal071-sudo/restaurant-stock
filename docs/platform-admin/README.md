# Platform admin: hand-over

Everything here is **dormant** unless `PLATFORM_ADMIN_ENABLED=true`. With it unset or false: no `/api/platform` or `/api/support`
route exists (same 404 as any unknown path), no socket endpoint exists, a long secret at login is just a failed restaurant
login, no banner/Help/permission appears, and the 5xx log is not written. (Tables and columns are still created by the migration.)

## Environment variables
| Variable | Purpose |
|---|---|
| `PLATFORM_ADMIN_ENABLED` | `true` switches the whole feature on. Anything else = off. |
| `PLATFORM_ADMIN_PASSWORD` | Used only by the CLI below to set an admin password. **Remove it from the environment afterwards.** |
| `SESSION_IDLE_MINUTES` | Existing; also the idle expiry for platform sessions and sockets (default 15). |
| `NODE_ENV` | Must be `production` in deployment (makes `requireAuth` fail closed). |
| `FRONTEND_URL` | Existing; also the allowed origin for the socket connection, and the base of invite links (`<FRONTEND_URL>/?invite=<token>`). If unset, the request's `Origin` header is used (http/https only). Set it in production so links never depend on the browser. |

## Create the first admin
```
cd backend
PLATFORM_ADMIN_PASSWORD='a long passphrase of 12+ characters' node scripts/create-platform-admin.js <username>
```
Username: 3-40 characters of letters, digits `.` `_` `-` (no `@`). Without the variable the CLI asks for the password with hidden
input. Running it again for the same username resets that password. Then unset `PLATFORM_ADMIN_PASSWORD`. Sign in on the normal
login screen with the username and password; the platform shell opens instead of the restaurant app.

## Switch on / off
- On: set `PLATFORM_ADMIN_ENABLED=true`, redeploy (the migration runs at start-up and enables the `support.use` permission).
- Off: unset it (or set `false`) and redeploy. Data is kept; the UI and routes disappear; `support.use` is hidden again.

## Migrations (all additive, `IF NOT EXISTS`, run by `runMigrations()` at start-up)
- `restaurants`: `country`, `status` (default `active`), `internal_note`, `currency`, `pos_type`
- new tables: `platform_admins`, `platform_sessions`, `platform_audit_log`, `country_presets` (Finland seeded without VAT),
  `platform_errors`, `support_tickets`, `support_messages`, `platform_announcements`
- Team and finance (additive): table `platform_admin_invites`; `restaurants.monthly_fee_cents`, `restaurants.billing_start_date` (nullable); tables `platform_invoices`, `platform_invoice_seq`, `platform_expenses`.
- `permission_definitions`: row `support.use` (enabled only while the feature is on)
- Code changes outside new files: `auth.js` (login delegation, suspension check, startup extras), `server.js` (mounting, error
  capture, socket attach), `inventory.js` (two cross-tenant category checks), `restaurantTime.js` (`clearCache`).
- New dependency: `socket.io` (runtime); `socket.io-client` (dev, tests only).

## Rollback
1. Fast: unset `PLATFORM_ADMIN_ENABLED` and redeploy. The app behaves as before.
2. Code: redeploy the previous commit. New tables/columns are unused by old code and can stay.
3. Full removal (only if wanted): `DROP TABLE support_messages, support_tickets, platform_announcements, platform_errors,
   platform_audit_log, platform_sessions, platform_admins, country_presets;` then `ALTER TABLE restaurants DROP COLUMN country,
   DROP COLUMN status, DROP COLUMN internal_note, DROP COLUMN currency, DROP COLUMN pos_type;` and
   `DELETE FROM permission_definitions WHERE module='support';`. Take a backup first.

## Deploy checklist
- [ ] Branch `platform-admin` reviewed; CI/`npm test` result compared with main (11 known failures on main, see PROGRESS.md).
- [ ] Database backup taken before the first deploy that runs the new migration.
- [ ] Deploy with the flag OFF first; confirm normal login, sales import and stock count still work.
- [ ] Set `FRONTEND_URL`; confirm the host allows WebSocket upgrades on the API service.
- [ ] Set `PLATFORM_ADMIN_ENABLED=true`, redeploy, create the first admin with the CLI, **remove `PLATFORM_ADMIN_PASSWORD`**.
- [ ] Sign in as the admin on a phone; create a test restaurant; check the one-time PIN, suspend/reactivate, audit log.
- [ ] Sign in as a restaurant owner: Settings > Help and feedback; send a message; reply from Messages; confirm it arrives live.
- [ ] Make sure `requireAuth` is `true` in the global settings (see risks).
- [ ] Watch Errors and Health for the first day.

## Known risks and limits
- The global `requireAuth` setting (table `settings`, key `requireAuth`, seeded `false`) now fails closed: with `NODE_ENV=production`
  a token is always required, whatever the stored value. Deployments MUST set `NODE_ENV=production`. Without it the legacy
  no-token mode still applies when the setting is not `true`.
- A temporary owner PIN (create / reset by the platform admin) must be replaced at first login (`users.must_change_pin`,
  `POST /api/change-pin`); every other restaurant call answers `PIN_CHANGE_REQUIRED` until then.
- A suspended restaurant's cached sessions can survive up to 30 s on *other* server instances (this instance clears at once).
- Rate limits and login lockout counters (in-memory limiters) are per process; the account lockout itself is stored in the database.
- Restaurant PINs remain the app's unsalted SHA-256 (existing); only platform passwords use salted scrypt.
- The admin token lives in `sessionStorage`: a reload requires signing in again.

## Not done / not verified
- Roles other than `super_admin` are not implemented (the column exists).
- Admin account management has no UI (CLI only); no password change screen; no forced PIN change for the temporary owner PIN.
- Not tested on a real phone or with a real reverse proxy / WebSocket host; screens were checked with headless Chromium at 360 px.
- No accessibility audit tool run; basics (labels, 44px targets, 16px inputs, roles on alerts) checked by hand only. Contrast of the
  existing colours was not re-measured and nothing was changed.
- Health "failed import" counts rely on the 5xx log (no other failed-import record exists).
- The 11 tests that failed on main are fixed (stale mocks/assertions); full suite is green.

## Roles and permissions
Defined in one place: `backend/src/platform/permissions.js`. Every route declares a permission (a test fails if one does not). Role and disabled state are read from the database on every request, so a role change or disable applies on the next request.

| Role | Can do |
|---|---|
| `super_admin` | Everything, including Settings (admin team, platform info), audit log and country presets. |
| `support` | Dashboard, restaurants (view), owner PIN reset and unlock, messages and announcements, health, errors. No finance, audit or settings. |
| `finance` | Finance (view and manage), restaurants (view, to set fees). Nothing else. |

Rules: the last enabled super admin cannot be disabled or demoted; nobody changes their own role; disabling an admin deletes their sessions and closes their socket.

## Admin team and invites (Settings, super admin only)
1. Settings > Admin team > Add admin: pick a username and role. The server returns a one-time invite link `<FRONTEND_URL>/?invite=<token>`. It is shown once; only a hash of the token is stored. Valid 48 hours, single use. Re-issuing invalidates older unused invites.
2. Send the link to the person yourself (the platform sends no email).
3. The invitee opens the link, sets a password (12+ characters) and is signed in. Unknown, used, expired, cancelled and re-issued tokens all give the same generic error.
4. "My account" lets any admin change their own password (revokes their other sessions).

Plugging in email later: `backend/src/platform/inviteMailer.js` is an interface-only stub (`sendInvite({ to, username, role, inviteUrl, expiresAt })`). Implement it with a provider and call it from the two invite routes in `routes.js`; nothing else changes. Audit details never contain tokens, passwords or hashes.

## Finance (the platform owner's own billing, not restaurant sales)
- Money is integer cents; one currency constant (`finance.constants.js`, EUR). The finance endpoints never return restaurant sales, prices, recipes or staff data (a test checks the payload keys).
- A restaurant's `monthly_fee_cents` (+ optional `billing_start_date`) is set by finance.manage. Only ACTIVE restaurants with a fee are billed and counted in MRR (trial and suspended count 0).
- Invoices: `INV-<year>-<nnnn>` numbers from a per-year counter updated atomically. "Generate for month" creates one issued invoice per billable restaurant, due in 14 days, skips existing, so it is safe to repeat. Statuses stored: issued, paid, void. **Overdue is derived** (issued and due date passed), never stored. Only issued invoices can be voided; a void invoice frees the month for a new one.
- Expenses: category, amount, one-off or monthly (counted every month from the start date until the optional end date; no rows are generated). Deleting is a hard delete, audited.
- Reports: summary for a month (MRR, paying restaurants, billed, collected by payment date, outstanding, overdue, costs, margin = collected - costs), 12-month trend, per-restaurant table. Per-restaurant cost share is an ESTIMATE (month costs split equally across active restaurants, parts sum exactly). The past-months MRR line uses today's fees and statuses because no fee history is kept. Months and "today" are UTC.
- Audit actions: FEE_CHANGED, INVOICES_GENERATED, INVOICE_PAID, INVOICE_VOIDED, INVOICE_NOTE_CHANGED, EXPENSE_CREATED/UPDATED/DELETED (ids, amounts, periods only).
