# Stock Counter — Design Options (Draft)

**Status: draft for review only. Nothing in this file has been applied — the current look stays exactly as it is until the owner approves a Design Lock.** This is written as a draft `docs/design-lock.md` section structure, with two distinct directions filled in side by side so they can be compared before either is locked in.

## Current state, in brief (for contrast, not a recommendation)

`frontend/css/styles.css` (3,796 lines) already runs on a disciplined token system: 15 hex colors defined once in `:root` and redefined for dark mode (34 total unique hex strings in the file — the gap between those two numbers is a handful of raw literals used outside the token system, worth sweeping into tokens whichever direction is chosen). Three font-family tokens (`--font-display`: Fraunces, `--font-body`: Inter, `--font-mono`: SF Mono/Courier New), both loaded from Google Fonts with `display=swap`. Only 4 uses of `!important` and 17 inline `style=` attributes in `index.html` — low, not a mess. The actual duplication problem is at the *selector* level, not the token level: `.staff-table` is defined 10 separate times across the file, `.toggle-3d` 9 times, `.purchase-modal-item` and `.ingredient-editor-row` 7 times each, and several others 4-6 times — strong evidence of rules added by copy-paste over time rather than extended, the same pattern already visible in `backend/migration.js`'s duplicated blocks (see the main audit, P1-5). Whichever direction below is chosen, consolidating those repeated selectors is separate, mechanical cleanup work, not a redesign.

One concrete readability gap in the current palette, checked directly (not eyeballed): the light theme's `--warning` color (`--qty-low: #a8641a`) on the light background (`--charcoal-0: #f2ede3`) measures **4.00:1**, under the WCAG AA minimum of 4.5:1 for normal-size text — the primary text color clears 13.17:1 and the accent clears 5.27:1 on the same background, so this one token is the outlier. Both directions below are checked against this threshold from the start.

The current look is also **neomorphic** (soft dual-direction shadows simulating a pressed/raised surface — see `--shadow-card`, `--shadow-pop`, etc., `styles.css:42-48`). Neomorphism's low edge-contrast is a real risk for exactly this app's stated conditions (bright prep-area light washes out subtle shadows; dim bar light does the same from the other direction) — both directions below move away from relying on shadow-only boundaries for anything load-bearing (buttons, inputs, tap targets still get a visible border or fill, not just a shadow).

---

## Direction A — "Warm Service"

**One-line mood:** a well-worn bar ledger brought into daylight — same warmth and craft as today, but every boundary is a real line, not a shadow, so it still reads at a glance in full sun or a dark cellar.

This direction keeps the restaurant's existing warm/amber identity (it's already distinctive and on-brand for a bar) and fixes the two structural problems: neomorphic low-contrast edges, and the one under-AA warning color.

### Palette

*Light* (checked, WCAG contrast ratios against the page background `#f6f1e7`):

| Token | Hex | Use | Contrast vs bg |
|---|---|---|---|
| `--bg` | `#f6f1e7` | page background | — |
| `--surface` | `#efe8d8` | cards | — |
| `--text-primary` | `#241f14` | body text | **14.56:1** |
| `--text-secondary` | `#5c513c` | captions, labels | **6.92:1** |
| `--accent` (amber) | `#8a4b14` | links, primary actions | **6.02:1** |
| `--success` | `#1f5e35` | in-stock, confirmed | **6.88:1** |
| `--warning` | `#8a5200` | needs-attention (darkened from today's `#a8641a` to clear AA) | **5.82:1 → see Direction B companion value, reused here** |
| `--danger` | `#9c2f22` | zero stock, destructive | **6.56:1** |

*Dark:*

| Token | Hex | Use | Contrast vs bg `#17120b` |
|---|---|---|---|
| `--text-primary` | `#f3ead9` | body text | **15.59:1** |
| `--text-secondary` | `#b7a98c` | captions, labels | **8.04:1** |
| `--accent` (amber) | `#d99a3f` | links, primary actions | **7.66:1** |
| `--success` | `#4caf6f` | in-stock, confirmed | **6.80:1** |
| `--danger` | `#e2644f` | zero stock, destructive | **5.47:1** |

Every pairing above clears WCAG AA (4.5:1) for normal text; several clear AAA (7:1).

### Type

- **Display:** keep Fraunces (serif, already loaded, already distinctive) — but restrict it to headings/recipe names only, never body copy or numbers.
- **Body/UI:** keep Inter — already excellent for dense numeric UI at small sizes, already loaded.
- **Fallback stacks** (unchanged from today, they're correct): `'Fraunces', Georgia, 'Times New Roman', serif` / `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`.
- **File size:** *estimated, not measured* — no network access from this sandbox to fetch the actual Google Fonts CDN bytes. As a reference point, Inter's and Fraunces's per-weight Latin woff2 subsets are each typically in the 15–30KB range; the current `<link>` (`index.html:41`) requests 5 Inter weights/styles and 6 Fraunces weight/italic combinations across its optical-size axis, which — being a variable-axis request — the browser only downloads the specific weight instances actually used on the page, not the full axis range. Recommend actually measuring this (`curl -w` on the real CSS @font-face URLs, or the browser Network tab) before locking.
- **Type scale:** 1.2 ratio (minor third), base 16px: 12.8 / 16 / 19.2 / 23 / 27.6 / 33.2px — a gentle, dense scale matching the existing tight-list, many-rows-on-screen inventory layout rather than a spacious marketing scale.

### Spacing & radii

Keep today's fluid `clamp()`-based tokens (`--space-1` through `--space-5`, `--radius-sm/md/lg`) — they already scale sensibly from phone to tablet and there's no reason to change the rhythm, only the surfaces sitting inside it.

### Components

- **Inventory:** item rows keep today's layout (name, stepper, qty, remaining-volume hint) but each row gets a 1px `--line` border on all four sides (not just `border-top`) and the neomorphic shadow is dropped from the row itself — only cards/modals keep a (much lighter) elevation shadow, rows stay flat and bordered so they stay legible regardless of ambient light.
- **Purchase modal:** the existing `.purchase-row-grid` label-above-input pattern stays; input fields get a visible 1.5px border in `--line-strong` at all times (not just on focus) so a half-filled purchase form is scannable without tapping into each field first.
- **Settings:** unchanged structurally; section cards get the same flat-bordered treatment as Inventory rows for consistency.

---

## Direction B — "Night Shift"

**One-line mood:** a kitchen display system you'd trust during a Friday-night rush — dark-first, high-contrast, numerals-forward, built to be read in half a second under a hood light or a dim bar top.

This direction is a real departure: it drops the warm/amber bar identity in favor of a cooler, more utilitarian palette borrowed from kitchen-display-system (KDS) and industrial-dashboard conventions, optimized purely for fast glanceability under variable lighting, with a teal/cyan accent instead of amber (so "needs attention" amber/warning doesn't visually compete with the brand accent the way it currently can).

### Palette

*Dark (primary — this direction is designed dark-first, since most of this app's usage is in low-light bar/back-of-house conditions):*

| Token | Hex | Use | Contrast vs bg `#0b0f0e` |
|---|---|---|---|
| `--text-primary` | `#f5f7f6` | body text | **17.92:1** |
| `--text-secondary` | `#aab3b0` | captions, labels | **8.99:1** |
| `--accent` (teal/cyan) | `#35d7c4` | links, primary actions | **10.72:1** |
| `--success` | `#4fd07a` | in-stock, confirmed | **9.77:1** |
| `--warning` | `#ffb020` | needs-attention | **10.55:1** |
| `--danger` | `#ff5a52` | zero stock, destructive | **6.28:1** |

*Light companion (for bright prep areas / daytime deliveries):*

| Token | Hex | Use | Contrast vs bg `#f2f5f4` |
|---|---|---|---|
| `--text-primary` | `#0b0f0e` | body text | **17.58:1** |
| `--text-secondary` | `#4c5956` | captions, labels | **6.67:1** |
| `--accent` (teal) | `#0e7c6f` | links, primary actions | **4.63:1** |
| `--success` | `#0f7a3f` | in-stock, confirmed | **4.94:1** |
| `--warning` | `#8a5200` | needs-attention | **5.82:1** |
| `--danger` | `#c23b2e` | zero stock, destructive | **4.84:1** |

Every pairing clears WCAG AA (4.5:1); the dark palette clears AAA (7:1) across the board, which matters most here since dark is the primary mode.

### Type

- **Display:** a single grotesque sans across both display and body — e.g. **Space Grotesk** for headings (distinct enough from body Inter-style text to still signal hierarchy, but without a serif's softer edges, which read worse at a glance under glare) paired with a workhorse body face.
- **Body/UI:** **Inter** stays — no reason to replace an already-excellent, already-loaded dense-UI typeface; the departure here is dropping the serif display pairing, not the body text.
- **Numerals:** switch quantity displays to **tabular-nums** (a CSS feature, not a font change — `font-variant-numeric: tabular-nums`) so stepper counts don't visually jitter in width as digits change, which matters more here given the KDS-style numerals-forward mood.
- **Fallback stacks:** `'Space Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif` / Inter's existing stack unchanged.
- **File size:** *estimated, not measured*, same caveat as Direction A. Space Grotesk's woff2 per-weight Latin subsets are typically in a similar 15–25KB range to Inter's; dropping Fraunces entirely (a 6-combination variable-axis request) in favor of one additional static weight of an already-similar-weight sans is very likely a net reduction in font payload versus both today's setup and Direction A, but — again — should be confirmed by an actual measurement before locking, not assumed from this estimate.
- **Type scale:** 1.25 ratio (major third), base 16px: 12.8 / 16 / 20 / 25 / 31.25 / 39px — a slightly more assertive scale than Direction A, matching the bolder, more graphic mood.

### Spacing & radii

Tighter radii than today (`--radius-sm/md/lg` reduced roughly by a third, e.g. 4/8/14px fixed values instead of today's fluid clamps) — sharper corners read as more "instrument panel," less "soft card," reinforcing the KDS mood. Spacing scale kept close to today's values; the mood shift here is in color/type/radius, not density.

### Components

- **Inventory:** item rows go high-contrast flat (no shadow at all): a 1px hairline divider, bold tabular numerals for quantity, and the "remaining volume" hint rendered in `--text-secondary` monospace rather than the current softer presentation — optimized for a staff member scanning down a long list fast.
- **Purchase modal:** adopts a visibly "terminal-like" input style — monospace numeric fields with a persistent teal focus ring, reinforcing that this is a precise data-entry screen, not a casual form.
- **Settings:** least visually affected of the three (it's read occasionally, not scanned under time pressure); keeps the same structure as Inventory/Purchase but without the monospace/tabular treatment, since nothing there is a fast-glance number.

---

## Recommendation for the owner's review (not a decision)

Direction A is the lower-risk, lower-effort choice — it is a refinement of the existing brand, not a replacement, and most of the current component CSS can be adapted in place. Direction B is a bigger shift in character (and would be more disruptive to staff already used to the current look) but is the more purpose-built fit for the stated dim-bar/bright-prep-area usage pattern, and visually separates "warning/attention" color from "brand/accent" color, which today's single-amber-family palette does not. Both are offered as genuinely distinct options, not a recommended-vs-fallback pair — the choice is the owner's.
