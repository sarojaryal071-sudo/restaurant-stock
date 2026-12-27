# UI layout rules

## Two-pane and list + detail screens scroll independently

Applies to every screen that has a list/navigation pane next to a detail/content pane (restaurant app: Settings, Messages; platform admin: Messages, fill-height table pages).

1. On desktop (>= 900 px app, >= 768 px platform admin) the screen fills the height between the header and the bottom of the viewport. The **page itself does not scroll**.
   - Restaurant app: `switchPage()` sets `body.fill-page` for screens that follow this rule; the screen's root is sized with `100dvh` (with a `100vh` fallback) minus `--header-height`.
   - Platform admin: `.pf-body` is exactly one viewport high and `.pf-main` (the content under the header) is the scroller.
2. Each pane is its own scroll container: give it the `pane-scroll` class (thin themed scrollbar, `overflow-y: auto`, `overscroll-behavior: contain`, `min-height: 0`). In a flex or grid parent every ancestor between the screen root and the scroller needs `min-height: 0`.
3. Pane headers stay pinned (section title, search box, filters, pager, composer); only the content area inside scrolls. Put headers *outside* the `pane-scroll` element.
4. Wide tables scroll sideways inside their pane (`overflow-x: auto`) and never widen the page.
5. Selecting a row scrolls that row into view inside its own pane only (never `scrollIntoView` on the page); switching the detail resets the detail pane to the top and keeps the list position.
6. Phones keep the page-level scroll for list -> detail flows, with the detail title bar `position: sticky` and scroll reset to the top when switching list/detail.
7. Overlays (modal, sheet, popover) lock the page behind them (`body:has(.modal-overlay.open)` -> `overflow: hidden`; `html { scrollbar-gutter: stable }` avoids a layout jump) and scroll inside the card when taller than the screen.

Check with `tools/app-checks/scroll-check.js` (measures `scrollTop` of both panes and the page while using the mouse wheel, including past the end of a pane).

## Outer gap of full-height screens

Every full-height panel or two-pane screen has the same outer gap on all four sides (header, sidebar, viewport edge, bottom bar): the `--fill-gap` token (24 px on desktop, 14 px on phones; the platform admin uses 24 px from 768 px up). It is applied once at the container level: restaurant-app pages that fill the viewport carry the `fill-screen` class (`#pageMessages`, `#pageSettings`), the platform admin sets it on `.pf-main`. New screens inherit the gap by using that class / container, never by per-screen margins.

## On-screen keyboard

All keyboard behaviour goes through `frontend/js/keyboard.js` - it is the only place that decides "the keyboard is open". Do not
listen to `visualViewport`, guess from `focusin`, or call `window.scrollTo(0, 0)` anywhere else.

* It sets `kbd-open` on `<html>` and `#app` and publishes `--vvh` (visible height), `--vvtop`, `--kb-inset` (keyboard height) and
  `--kb-cover` (how much of the layout viewport's bottom edge is hidden). It also fires `keyboardchange` on `window` (`detail: { open, inset }`).
* It works when the layout viewport shrinks (Home Screen app, WebView, Android Chrome) and when only the visual viewport shrinks (iOS Safari).
  Size things from `--vvh`, never from both `100dvh` and `--vvh` (that shrinks twice).
* **Every new `position: fixed` bar at the bottom of the screen must hide on `kbd-open`**: add it to the first selector of the
  "On-screen keyboard" block at the end of `css/styles.css` (`display: none`, so it is not focusable or read out), and drop any bottom
  padding that was reserved for it.
* A sheet or modal with inputs gets its height from `--vvh` (already done for `.modal-overlay`, sheets and full-screen steps), so Save/Cancel stay above the keyboard.
* Check with `tools/app-checks/keyboard-check.js` (both viewport behaviours) and `backend/test/keyboard.test.js` (detection logic).
