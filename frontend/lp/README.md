# Public landing page (`/`)

Plain static HTML, CSS and one small JS file. No framework, no build step, no third-party requests (fonts and images are self-hosted).
The landing page does **not** load the app's `styles.css` or scripts.

## Address map (Vercel static hosting, `frontend/vercel.json`, `cleanUrls` on)

| Address | Served from |
| --- | --- |
| `/` | `index.html` (landing page) |
| `/app` | `app.html` (**the Stock Counter app; it moved here from `/`**) |
| `/login` | redirect to `/app` |
| `/privacy`, `/terms` | `privacy.html`, `terms.html` (Draft banner, `noindex`) |
| `/admin` and any unknown path | `404.html` |

The app itself is unchanged apart from the move. Sign-out and idle logout stay on `/app` (the login view); nothing sends people back to `/`.
Invitation links created by the admin console look like `/?invite=TOKEN`; the landing page forwards them to `/app` with the full query, so they keep working.
The manifest `start_url` is `/app` (scope `/`). The repo has no service worker, so none was changed.

## Returning users go straight to the app

The first thing in the landing page `<head>` is a tiny inline script. It runs `location.replace('/app' + location.search + location.hash)`
(and hides the page first, so there is no flash) when any of these is true:

1. the page is running as an installed app (`display-mode: standalone` or `navigator.standalone`);
2. a saved session exists: localStorage `stock_counter_token`;
3. the browser holds any trace of earlier app use: any localStorage key starting with `sc_` or `sc:` (for example `sc_theme`, `sc_restaurant`, `sc_permissions`, `sc_returning`, `sc:draftPrompt`);
4. the query string has `invite`, `reset`, `verify` or `signup`.

The app also sets `sc_returning=1` on load as an extra hint. New visitors and search crawlers have none of these and see the landing page. The landing page never writes to storage.

## Opening the landing page on purpose ("What is Stock Counter?")

The app's login screen has one quiet text button, "What is Stock Counter?". It sets `sessionStorage.lp_visit = '1'` (this tab only) and goes to `/`.
It exists only on the login screen: not in the platform admin login, the registration wizard, the status screens, or anywhere after login.

Two rules in `lp/js/redirect.js`:

1. **While `lp_visit` is `'1'`, the two soft redirects are skipped**: the saved-keys redirect (`stock_counter_token`, `sc_*`, `sc:*`) and the installed-app (standalone) redirect. Everything else still applies: the `LANDING_ENABLED: false` kill switch and the `invite`, `reset`, `verify` and `signup` links always redirect.
2. **Only the button can set it.** Nothing in the URL (query, hash, `/?lp_visit=1`, `/#visit`) is read, so a plain visit to `/` by a returning user redirects exactly as before.

The flag is removed when someone clicks any "Log in" or "Start free trial" link on the landing page (`lp/js/landing.js`), and it disappears when the tab closes. The landing page sets no cookie, loads no script from elsewhere and sends no analytics.
Check: `NODE_PATH=tools/landing-screenshots/node_modules node tools/app-checks/landing-visit-check.js` (390 and 1440 px, dark and light).

## Replacing the walkthrough video

The "See how it works" section (`#how-it-works` in `index.html`) plays a self-hosted video: `lp/video/stock-counter-walkthrough.mp4`, poster `lp/img/walkthrough-poster.webp`. No YouTube or other embed; it loads only when the visitor presses play (`preload="none"`), so the page itself never downloads it.

**Rules**
- The web copy must be **10 MB or less**. The repository guard test allows exactly this one file above 2 MB.
- The master (about 100 MB) is **never committed**, nor the SRT, audio or extracted frames. Only the compressed mp4 and the poster are.
- Captions are burned into the video, so there is no `<track>`. Do not add one (captions would show twice).
- Commit the mp4 in exactly one commit: every replaced version stays in git history forever. Decide the settings first.

**Making the web copy** (from the master, in a temp folder outside the repo):

```
ffmpeg -i MASTER.mp4 -map 0:v:0 -map 0:a:0 -vf fps=30 -c:v libx264 -profile:v high -preset slow -crf 27 \
  -pix_fmt yuv420p -c:a aac -b:a 96k -movflags +faststart stock-counter-walkthrough.mp4
ffmpeg -i stock-counter-poster.png -vf scale=1280:720:flags=lanczos -c:v libwebp -quality 85 -preset text walkthrough-poster.webp
```

CRF 27 gave 8.9 MB at 1920x1080 (CRF 26 was 10.26 MB, too big). If a new master is longer, raise the CRF or drop to 1280x720. Loudness is not re-normalised. Check with `ffprobe` (H.264 + AAC, duration) and that the poster is 70 KB or less.

**Three places to edit when the file changes**
1. `lp/video/stock-counter-walkthrough.mp4` and `lp/img/walkthrough-poster.webp` (same names keep everything working).
2. If a name changes: `src` and `poster` in `index.html` (the page must work without JavaScript) and `WALKTHROUGH_VIDEO` / `WALKTHROUGH_POSTER` in `lp/config.js`. `landing.js` applies the config values only when they differ from the HTML, before anything is downloaded.
3. The `width`/`height` on the `<video>` (real size of the file) and the transcript `<details>` in `index.html`.

**Structured data.** `index.html` has one `<script type="application/ld+json">` `VideoObject` block in the head (name, description, `thumbnailUrl`, `contentUrl`, `uploadDate`, `duration`, `inLanguage`, `transcript`). It must describe only what is on the page and in the video: no ratings, reviews, prices, publisher logo or offers. When the video is replaced, update in that block: `duration` (ISO 8601 from `ffprobe`, for example `PT1M5S`), `uploadDate`, `description` and `transcript`. The transcript is the visible "Read the transcript" text joined with single spaces (no hidden text). The URLs are absolute and follow the origin (see "Moving to a custom domain").

**When sign-up changes**: only the last scene ("Request access") has to be re-made. Update the transcript text in the page to match the new voiceover (`tools/walkthrough-video/voiceover.json` is the source; the page has one paragraph per scene, word for word).

Check: `NODE_PATH=tools/landing-screenshots/node_modules node tools/app-checks/landing-video-check.js`.

## Kill switch and rollback

* Set `LANDING_ENABLED: false` in `lp/config.js`: `/` immediately redirects everyone to `/app`.
* Or revert the commits: the app at `/app` keeps working either way (the old address `/` then serves whatever `index.html` is; to restore the old app-at-root layout, move `app.html` back to `index.html` and drop `vercel.json`).

## Owner settings (`lp/config.js` only)

* `SIGNUP_URL`: `/app?signup=1`. Every "Start free trial" button opens the request-access wizard in the app (public registration, reviewed by a platform admin before anything is usable). If you empty it, the buttons fall back to an email to `CONTACT_EMAIL` with the subject "Early access request"; if that is empty too, they scroll to Pricing.
* `CONTACT_EMAIL`: `test.service816@gmail.com`. **Fallback only**: used by the trial buttons when `SIGNUP_URL` is empty, plus the footer Contact link and the legal pages. The HTML contains the same address as the no-JavaScript fallback: search for it in `index.html`, `privacy.html`, `terms.html` when you change it.
* `CANONICAL_ORIGIN`: the public origin, currently `https://restaurant-stock-azure.vercel.app`. Never edit it by hand: see "Moving to a custom domain" below.
* `SIGNIN_URL` (`/app`), `PRODUCT_NAME`.

Run `node scripts/stamp-assets.js` before every frontend commit (it also adds `?v=hash` cache-busting to the css/js files of the app and the landing pages).

## Moving to a custom domain

1. Run `node scripts/set-origin.js https://mydomain.com` (https, no path, no trailing slash). It rewrites the origin in `lp/config.js` (`CANONICAL_ORIGIN`), `index.html` (canonical, `og:url`, `og:image`, `twitter:image`), `privacy.html`, `terms.html`, `sitemap.xml`, `robots.txt` and `.well-known/security.txt`. Running it twice is harmless.
2. Run `node scripts/check-origin.js` (CI runs it too) and `node scripts/stamp-assets.js`, then commit and push.
3. Re-scrape the link in the Facebook Sharing Debugger (https://developers.facebook.com/tools/debug/) so Messenger and Facebook drop the cached preview of the old domain.

The `VideoObject` JSON-LD block in `index.html` head (`thumbnailUrl`, `contentUrl`) is rewritten by `set-origin.js` too, and `check-origin.js` fails if it is not valid JSON or any URL in it uses another origin.

`scripts/check-origin.js` fails if any static file uses an origin different from `CANONICAL_ORIGIN`, if a canonical/og/sitemap/robots URL contains "example", or if `og-image.png` is missing or not 1200x630.

## Removing the Draft banner and `noindex` (Privacy and Terms)

After a legal review: in `privacy.html` and `terms.html` delete the `<meta name="robots" content="noindex">` line and the `<div class="lp-draft">...</div>` banner, and add the two pages to `sitemap.xml` if wanted.

## Screenshots

Only demo screenshots from `docs/landing/screenshots/web/` are used (never edited; cropped with CSS). `python3 tools/landing-images.py` copies them into `lp/img/` (original = 2x, half-width copy = 1x). To replace a screenshot, overwrite the file with the same name in `docs/landing/screenshots/web/` and rerun the script. `lp/img/og-image.png` (1200x630) was composed from the hero screenshots.
