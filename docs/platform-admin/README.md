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
| `FRONTEND_URL` | Existing; also the allowed origin for the socket connection. |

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
