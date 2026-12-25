# App browser checks (local throwaway database only)

Scripted Playwright checks for the restaurant app. They never touch production: `lib.js` rewrites the app's API address to
`http://localhost:3900/api` (a locally started backend on a throwaway Postgres database with the demo restaurant seeded) and the
frontend is served from `http://localhost:5500`.

    DATABASE_URL=postgresql://...localhost.../demobar PORT=3900 PLATFORM_ADMIN_ENABLED=true node backend/server.js
    python3 -m http.server 5500 --bind 127.0.0.1 --directory frontend
    NODE_PATH=tools/landing-screenshots/node_modules node tools/app-checks/messages-check.js
