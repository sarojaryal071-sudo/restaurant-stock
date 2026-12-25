# Landing-page screenshots (dev tooling)

Creates a synthetic **Demo Bar** on a **throwaway local Postgres** and captures marketing screenshots of the
restaurant app. Nothing here is imported by the app or the backend, and nothing here touches production.

* No real data: venue "Demo Bar", staff Alex / Sam / Maya / Jon, generic product names, made-up numbers.
* The seed script **refuses to run** unless `DATABASE_URL` is `localhost` / `127.0.0.1` / `::1` **and** `NODE_ENV`
  is not `production`.
* Never commit database dumps, `.env` files or `node_modules`.

## 1. Throwaway Postgres + migrations

```bash
# any local Postgres works; Docker example:
docker run -d --name demobar-pg -e POSTGRES_PASSWORD=demo -e POSTGRES_DB=demobar -p 55432:5432 postgres:16
export DATABASE_URL=postgresql://postgres:demo@localhost:55432/demobar
```

The app's migration (`backend/migration.js`) cannot build a completely empty database (it alters some tables before
it creates them; the test harness has the same limitation). Give the empty database the table structure once by
copying it from any already-migrated local database, then let the migration finish:

```bash
pg_dump -s --no-owner --no-privileges "$SOME_MIGRATED_LOCAL_DB_URL" | psql "$DATABASE_URL"
cd backend && npm ci
node -e "require('./migration').runMigrations().then(()=>process.exit(0))"   # additive; the seed also runs it
```

## 2. Seed the demo restaurant

```bash
cd backend
DATABASE_URL=postgresql://postgres:demo@localhost:55432/demobar node scripts/seed-demo-restaurant.js
DATABASE_URL=... node scripts/seed-demo-restaurant.js --reset      # removes ONLY the demo restaurant
```

* Idempotent: a second run says "already exists" and duplicates nothing.
* Everything goes through the app's own routes/services (items, recipes, preps, staff, roles, stock intake, stock
  counts, sales import with name confirmations), then the history is moved back in time so it looks lived-in.
  Dates are relative to the day you run it (last 5 weeks of stock history, last 30 days of sales).
* Writes two synthetic POS reports to `tools/landing-screenshots/data/`:
  `demo-sales.csv` (imported by the seed: 60 lines, 10 "close" names that are confirmed during import, 2 unmatched
  lines that stay waiting) and `demo-sales-next.csv` (the previous 30 days; **not imported**, the capture tool
  previews it to show the first-import matching screen).
* Logins (throwaway values for the LOCAL demo database only): usernames `alex@demobar` (owner),
  `sam@demobar`, `maya@demobar`, `jon@demobar`; PIN `4821` (override with `DEMO_PIN`, 4-6 digits).

## 3. Run the app locally

```bash
# backend (CORS allows http://localhost:5173 and :5500; FRONTEND_URL adds another origin)
cd backend && DATABASE_URL=postgresql://postgres:demo@localhost:55432/demobar PORT=3000 FRONTEND_URL=http://localhost:5173 node server.js
# frontend (static files)
cd frontend && python3 -m http.server 5173
```

The frontend has the production API URL hard-coded in `frontend/js/state.js`. `capture.js` rewrites that one request
in the browser (Playwright route) so the page talks to your local backend; the file itself is never changed.

## 4. Capture the screenshots

```bash
cd tools/landing-screenshots
npm install                      # own package.json (playwright 1.63 + sharp); nothing is added to the app
node capture.js                  # all 10 shots x 2 themes -> docs/landing/screenshots/
ONLY=03,04 THEMES=dark node capture.js      # a subset;  OUT=/some/dir to write elsewhere
```

Needs the backend (`:3000`) and the static frontend (`:5173`) running against the seeded demo database (section 3).
Re-seed first (`--reset`, then seed) if you ran anything that wrote to the demo data.

* Logs in as `alex@demobar` through the normal login screen; theme is switched with the header toggle.
* 390x844 phone (mobile UA, touch) and 1440x900 desktop at deviceScaleFactor 2; a few tall list/detail shots use a
  taller desktop viewport (`height` in the shot list) so the whole list fits. Viewport shots only, no browser chrome.
* Fixed clock (`page.clock.setFixedTime`, today 18:30 Helsinki), animations/transitions, caret, scrollbars and toasts
  hidden; waits for fonts and network idle.
* Any request that is not to the local frontend/backend is aborted. The "Confirm" clicks on the matching screen are
  answered locally in the browser, so nothing is written to the database.
* Quality gate before each shot: aborts if the page text contains a real venue/brand name (e.g. "Klandestina",
  "Forno"), an error-looking message, or lacks the text that proves the right screen is showing.
* Output: `NN-slug-device-theme.png` (optimised, lossless), `web/*.webp` (max 1600 px wide, never upscaled),
  `overview.png` (contact sheet of the dark images) and `index.json` (file, route, viewport, theme).
