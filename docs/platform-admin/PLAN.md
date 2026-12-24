# Platform admin - plan

Branch: `platform-admin` (never merged or deployed by this work). Everything is additive and dormant unless
`PLATFORM_ADMIN_ENABLED=true`.

## Architecture in one page
- Separate identity: `platform_admins` + `platform_sessions` tables. A platform token is never in `sessions`, so the
  restaurant `requireAuth` cannot accept it; `/api/platform/*` uses its own `requirePlatformAuth`, which only reads
  `platform_sessions`, so a restaurant token cannot reach it.
- Same login endpoint (`POST /api/login`). When the feature is on and the username belongs to a platform admin, the
  platform login path runs (password >= 12 chars, scrypt hash, lockout, equal timing/response for unknown users).
  When the feature is off nothing changes for restaurants.
- Frontend: one extra script (`platform-admin.js`) loaded always but inert; it only mounts when login returns
  `kind: 'platform'`. Unknown paths show a styled 404 page (no mention of admin).
- Live layer: socket.io, push only, authenticated once on connect from the existing token kinds; content over HTTP.

## Sections (each = one commit on the branch, tests first for 1-4)
1. Tenant isolation audit + cross-tenant test suite (`npm test`), fixes only for leaks found.
2. Platform foundation + Restaurants (tables, auth, CLI, shell, restaurants CRUD, presets, audit log, 404 page).
3. Communication: tickets, messages, announcements, socket.io rooms, `support.use` permission.
4. Health, errors (5xx capture), dashboard.
5. Hardening, self review, README / deploy checklist, final report.

## Ground rules followed
Throwaway local Postgres only; no secrets in logs; existing CSS tokens only; 44 px targets; no polling;
decisions in DECISIONS.md, status in PROGRESS.md.
