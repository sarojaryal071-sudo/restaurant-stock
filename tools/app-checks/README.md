# App browser checks (local throwaway database only)

Scripted Playwright checks for the restaurant app. They never touch production: `lib.js` rewrites the app's API address to
`http://localhost:3900/api` (a locally started backend on a throwaway Postgres database with the demo restaurant seeded) and the
frontend is served from `http://localhost:5500`.

    DATABASE_URL=postgresql://...localhost.../demobar PORT=3900 PLATFORM_ADMIN_ENABLED=true node backend/server.js
    python3 -m http.server 5500 --bind 127.0.0.1 --directory frontend
    NODE_PATH=tools/landing-screenshots/node_modules node tools/app-checks/messages-check.js

## thread-check.js

Bottom-anchored chat checks (Team chat and the platform admin thread with internal notes): threads of 0, 1, 3 and 200 messages, receiving while at the bottom and while scrolled up (position kept, "New messages" pill), sending, loading older (the message being read does not move), keyboard open (visual viewport shrinks), on desktop, iPhone 14 and Pixel 7 (Chromium device profiles; WebKit is not installed here), dark and light.

    NODE_PATH=<path to a playwright install> DATABASE_URL=postgresql://...@localhost:5432/<demo db> \
    ADMIN_USER=<synthetic platform admin> ADMIN_PASS=<its password> node tools/app-checks/thread-check.js

It refuses any DATABASE_URL that is not localhost, and only rewrites the demo restaurant's team messages. Needs the API on :3900 with `PLATFORM_ADMIN_ENABLED=true` (socket hub), the static frontend on :5500 and the demo restaurant (`backend/scripts/seed-demo-restaurant.js`).

## count-field-check.js

The count field on the stock screen, desktop and phone: what is typed stays as typed (`4.5`, `12.75`, `1.05`, `0.5`), a point can be added in the middle of a number, plus and minus still update the field, and undo brings the count back. It never saves.
