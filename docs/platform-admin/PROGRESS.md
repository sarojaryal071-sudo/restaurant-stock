# Progress

| Section | Status | Tests | Blockers |
|---|---|---|---|
| 1 Tenant isolation | done | `node --test test/tenantIsolation.test.js` 6/6 pass (3 attack checks failed before the 2 fixes) | - |
| 2 Foundation + Restaurants | done (UI checked at 360px with Playwright: no horizontal scroll, 404 page renders) | platformAdmin 8/8, platformDormant 2/2, tenantIsolation 6/6 | - |
| 3 Communication | done | support 13/13, platformDormant 3/3; browser check at 360px (two live browsers: reply arrives without reload, note never shown, HTML shown literally) | - |
| 4 Health / Errors / Dashboard | done | platformHealth 8/8; browser check at 360px (dashboard, dot reason on tap, health cards, errors + occurrences, no horizontal scroll) | - |
| 5 Hardening + hand-over | done | full `npm test`: 175 tests, 146 pass, 11 fail (same 11 as main), 18 skipped; platform/tenant files 38/38 | - |


Note: `npm test` on `main` already has 11 failing tests (deleteItemSafety x9, salesImportPerformance structural x1, +1), unrelated to this work; they fail identically on main.


## Section 5 self-review (security) - findings and fixes
- FIXED: per-IP login/socket rate limits used the first `x-forwarded-for` entry (client-spoofable); now the last entry (added by our proxy).
- FIXED earlier: admin UI `esc()` did not escape quotes (attribute injection via names/notes); now it does.
- Checked OK: every support/ticket query is scoped by `restaurant_id` (restaurant routes) or behind a platform session; internal notes
  are filtered in SQL for restaurants and pushed only to the `admins` room; sockets authenticate once and verify ownership on join;
  platform vs restaurant tokens are looked up in different tables; message text, announcements and errors are rendered with
  textContent/escaping; no PIN/password/token is written to the audit or error log (tests assert this); admin login answers and
  timing are identical for unknown user / wrong password / locked.
- Residual (documented in README): `requireAuth` setting, per-process limiters, 30 s cache on other instances, token accepted in
  query/body for platform routes (the UI uses the Authorization header).

## Final report
| Section | Commit | Tests | Not verified in a real browser/phone |
|---|---|---|---|
| 1 Isolation | 689763e | tenantIsolation 6/6 | n/a (backend) |
| 2 Foundation + restaurants | a872fa7 + polish | platformAdmin 8/8, dormant | headless 360px only |
| 3 Communication | e7c4729 | support 13/13 | WebSocket through the real host |
| 4 Health/errors/dashboard | 75fab74 | platformHealth 8/8 | headless 360px only |
| 5 Hardening | see git log | full suite as above | - |

Switch on: see README.md ("Create the first admin", "Switch on / off", deploy checklist).
