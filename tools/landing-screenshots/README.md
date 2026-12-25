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
