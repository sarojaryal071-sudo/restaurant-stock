# Stock Counter backend

Node/Express, PostgreSQL, socket.io. Local throwaway databases only for development and tests.

## Tests
```
service postgresql start        # local throwaway Postgres
cd backend && npm test          # whole suite
```
Most suites build their own throwaway schema in the `stockrules` database (`TEST_DATABASE_URL` to change it) and skip with
"no Postgres" if it is unreachable, so check `pg_isready -h localhost` first.

Two suites need a **dedicated, disposable database** because they `DROP SCHEMA public CASCADE` and migrate from nothing:
`test/authCache.test.js` (`TEST_AUTH_DATABASE_URL`, default `postgresql://stockspeed:stockspeed@localhost:5432/stockspeed_auth`) and
`test/saveStockComparison.test.js` (`TEST_STOCK_DATABASE_URL`, default `.../stockspeed_stock`). Create them once, locally:
```
su postgres -c "psql -c \"CREATE ROLE stockspeed LOGIN PASSWORD 'stockspeed'\" -c 'CREATE DATABASE stockspeed_auth OWNER stockspeed' -c 'CREATE DATABASE stockspeed_stock OWNER stockspeed'"
```
Without them those 18 tests are skipped, never failed. Never point them at a real database.

## International use
* **Countries** - `src/data/countries.json` (every ISO 3166 country: default currency, default zone, valid zones; regenerate with
  `scripts/generate-countries.py`, see its header). The migration `countries_international` adds them to `country_presets` without
  touching existing rows. `GET /api/onboarding/countries` returns code, name, currency, default zone and zone list, sorted by name.
* **Currency** - `restaurants.currency`, else the country preset, else EUR; sent to the app at login (`restaurant.currency`) and
  formatted by `frontend/js/money.js` (`Intl.NumberFormat`, zero-decimal currencies such as JPY work). Display and input only: stored
  values are never converted. Platform finance (the platform owner's own billing) stays EUR.
* **Time zones** - the calendar day of a timestamp is decided in `restaurants.timezone`; see `docs/timezones.md`.
* **Registration** - the applicant picks the country, then a zone from that country's list and (optionally) another currency; the
  server re-validates both. Changing the currency of a live restaurant is a platform-admin action that must be confirmed
  (`confirmCurrencyChange`) and is audited with the old and new value.
