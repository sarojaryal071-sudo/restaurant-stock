# Timezones: which calendar day does a timestamp belong to?

**Rule.** Timestamps are stored in UTC (`timestamptz`). The *calendar day, month or period* a record belongs to is decided in the
**restaurant's timezone** (`restaurants.timezone`, an IANA name such as `Europe/Helsinki`). The server reads the zone from the
database (`src/restaurantTime.js getTimezone`, cached 60 s, cleared when the zone is edited). It never uses the server's, the
database session's or the browser's zone. A restaurant with no zone set keeps the old convention, **UTC**.

Helpers (one place each):

| Where | What |
|---|---|
| `backend/src/restaurantTime.js` | `getTimezone`, `todayYmd(tz)`, `addDays`, `sqlTz(tz)` (validated SQL literal, falls back to `'UTC'`), `dayOf(col, tz)`, `fillTz(sql, tz)` |
| `backend/src/period.js` | `parsePeriod(q, searching, tz)` (default month = current month **in tz**), `periodTsSql(col, p, params, tz)` (local midnight to local midnight) |
| `frontend/js/restaurant-time.js` | `RTime.today()`, `addDays`, `month`, `monthStart`, `monthEnd`: "today" in the restaurant zone; the server sends the zone in `restaurant.timezone` |

Days that a DST change makes 23 or 25 hours long are handled because every boundary is "local midnight converted to an instant",
never "UTC midnight plus 24 hours". Tests: `backend/test/timezones.test.js` (Helsinki, Los Angeles, Kolkata, Auckland; sales and
log entries at 23:30 and 00:30 local; the days the clocks change in 2026-27).

## Audit table

"Zone" = whether the spot now uses the restaurant timezone.

| File | Line (approx.) | What it does | Zone |
|---|---|---|---|
| `src/period.js` | 26 | default period = current month | **fixed**: month of "today" in tz (was UTC `toISOString`) |
| `src/period.js` | 41-47 | `periodTsSql`: from/to dates to timestamp bounds | **fixed**: local midnight in tz (was UTC midnight) |
| `src/period.js` | 15 | `monthRange`: last day of a month | pure calendar arithmetic (UTC `Date.UTC` only to count days) |
| `src/restaurantTime.js` | 29 | `addDays` on a `YYYY-MM-DD` string | pure calendar arithmetic |
| `src/posSales/salesRecords.js` | 14 (+7 queries) | `DATE_EXPR`: sales date = imported `sales_date`, else day of `sold_at` | **fixed**: `'__TZ__'` placeholder filled with the zone (was `'UTC'`) |
| `src/posSales/posSales.repository.js` | 14, 32 | sales summary grouped by day | **fixed**: `COALESCE(sales_date, day of sold_at in tz)` (was `sold_at::date` = database session zone) |
| `src/posSales/waitingSales.js` | 20, 94 | sales date of waiting lines | **fixed** |
| `src/posSales/waitingSales.js` | 113, 123 | "newer stock events" after the sales date (`created_at::date`) | **fixed** (was database session zone) |
| `src/posSales/posSales.service.js` | 10-15 | presets today / 7 days / 30 days | already used tz |
| `src/stockIntake/stockIntake.repository.js` | 30-54 | purchase day = `purchase_date`, else day entered | **fixed** (was UTC) |
| `src/stockIntake/stockIntake.service.js` | 154 | default purchase date for the activity text | **fixed** (was `toISOString().slice(0,10)`) |
| `src/stockIntake/stockIntake.service.js` | 188, 343 | day of a purchase when edited / cancelled | **fixed** |
| `src/stockIntake/stockIntake.actions.js` | 67 | period of the purchase list | **fixed** |
| `src/posSalesImport/posSalesImport.repository.js` | 651-666 | import day = `sales_date_from`, else day entered | **fixed** |
| `src/posSalesImport/posSalesImport.actions.js` | 117 | period of the import history | **fixed** |
| `src/posSalesImport/posSalesImport.service.js` | 889 | "sales dates cannot be in the future" (tomorrow limit) | **fixed**: tomorrow in tz (was UTC) |
| `src/posSalesImport/posSalesImport.service.js` | 111 | date cells of an uploaded sheet read with `getUTC*` | correct as is: the library returns the sheet's calendar date as UTC midnight; no zone is involved |
| `src/posSalesImport/salesPeriod.js` | 14 | validates `y-m-d` exists | pure calendar check |
| `src/posSalesImport/posSalesImport.repository.js` | 638 | imported lines get `sold_at` = noon UTC of their sales date | left on purpose: `sales_date` is what every query reads; `sold_at` is only an ordering marker for imported rows |
| `src/audit/audit.actions.js` | 14-45 | activity log period filter and the `day` shown per row | **fixed** |
| `adjustments.js` | 17-31 | stock-change history period and `day` | **fixed** |
| `src/reports/reports.actions.js` | 14-17 | default report range (today) | already used tz |
| `src/reports/reports.actions.js` | 58, 79 | "stock used" and decreases/increases filtered by day | **fixed** |
| `src/reports/reports.actions.js` | 94-133 | stock movement: opening/closing cut-offs `ts >= $2::date` (compared in the database session zone) | **fixed**: explicit local-midnight bounds |
| `src/reports/reports.actions.js` | 153 | "was the item created before the period start?" (opening stock cut-off) | **fixed**: decided in SQL against local midnight (was UTC midnight in JS) |
| `src/platform/health.service.js` | 41-44 | restaurant health: last 30 days of sales | already used tz |
| `src/platform/finance.service.js` | 11-29 | platform owner's own billing: "today" and months in UTC | **left on purpose**: platform finance is EUR and UTC by design, not restaurant data |
| `migration.js` | 604-605, 718 | one-off backfill of dates for old rows (UTC); an index expression in UTC | left: history written before zones existed; the index only speeds up UTC lookups, other zones use a sequential scan of the restaurant's rows |
| `src/support/*`, `auth.js` | various | session/message expiry, `starts_at` | instants compared with instants, no calendar day involved |
| `src/posAdapters/providers/flatpay.js`, `src/posIntegration/*`, `src/pos/*` | 44 / 94 / 8 | `last_sync` / `timestamp` stamped with `new Date().toISOString()` | an instant, stored as UTC |
| `scripts/seed-demo-restaurant.js` | 59 | demo data generator | development tool |
| `frontend/js/period.js` | 8-9, 76, 91-106 | period bar: this month, today / yesterday / 7 days, max date | **fixed**: `RTime` (was the browser's calendar) |
| `frontend/js/reports.js` | 27-35 | report presets (today, 7 days, month, last month) | **fixed**: `RTime` |
| `frontend/js/sales-records.js` | 16-30, 61 | presets, "show the year when not the current year" | **fixed**: `RTime` |
| `frontend/js/sales-import.js` | 24 | latest allowed sales date (tomorrow) | **fixed**: same rule as the server |
| `frontend/js/stock-intake.js` | 194 | default purchase date | **fixed**: today in the restaurant zone |
| `frontend/js/utils.js` (`fmtTime`, `fmtDate`), `app.js` header clock, `messages.js`, `thread.js`, `account.js`, `session.js`, `settings.js`, `onboarding.js` | | show an instant ("sent 14:05", idle timer, header clock) in the user's own device time | left on purpose: this is how a person reads a time on their phone; it never decides which business day a record belongs to |
| `frontend/js/platform-admin.js`, `platform-charts.js` | | platform admin pages | platform scope (UTC) |

## What could not be made fully safe

* **Restaurants without a zone** keep UTC. New registrations get a zone when approved (the approve dialog requires one), so this only
  affects restaurants created before zones existed. Set the zone in the platform admin (Restaurants) to switch one over.
* **Changing a zone later** re-labels the day of every timestamp-based record (activity, adjustments, purchases entered without a date,
  sales without an imported date). Records that carry their own date (`purchase_date`, `sales_date`, import dates) do not move. The
  admin edit dialog is the only place to change it.
* **The header clock** shows the device's time, not the restaurant's. If staff travel, "today" in the period bar (restaurant zone)
  can differ from the clock they see.
* **Imported sales lines** get `sold_at` = noon UTC of their sales date; only `sales_date` is used for the day.
