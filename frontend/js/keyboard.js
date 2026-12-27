// The ONLY place that decides "the on-screen keyboard is open" (phones and tablets, pointer: coarse). Nothing else may
// listen to visualViewport or guess from focus events; use the output below.
//
// Output
//   class  kbd-open on <html> and on #app
//   CSS    --vvh       visible height in px (visualViewport.height, else innerHeight)
//          --vvtop     visualViewport.offsetTop in px (iOS can scroll the visual viewport inside the layout viewport)
//          --kb-inset  px the keyboard takes from the screen (0 when closed)
//          --kb-cover  px of the LAYOUT viewport's bottom edge that are hidden (position:fixed bottom bars must clear this;
//                      0 when the layout viewport itself shrank, e.g. WebView / Home Screen app / Android Chrome)
//   event  'keyboardchange' on window, detail { open, inset }
//   API    window.ScreenKeyboard.isOpen(), .inset(), .on(fn) -> off()
//
// Signals
//   1. focusin on a text-entry element = open; focusout = closed after 120 ms unless focus moved to another text-entry element.
//   2. visual or layout viewport smaller than the baseline (largest height seen while no field had focus) by more than 120 px = open.
//   3. a field still has focus but the viewport is back at the baseline (Done button, no blur) = closed.
// Works when only the visual viewport shrinks (iOS Safari) and when the whole layout viewport shrinks (WebView, Home Screen app).
(function (root) {
  'use strict';

  var THRESHOLD = 120, CLOSE_DELAY = 120, SCROLL_DELAY = 250;
  var TEXT_TYPES = { '': 1, text: 1, search: 1, email: 1, tel: 1, url: 1, password: 1, number: 1, date: 1, time: 1, 'datetime-local': 1, month: 1, week: 1 };

  function isTextEntry(el) {
    if (!el || !el.tagName) return false;
    var tag = String(el.tagName).toUpperCase();
    if (el.disabled || el.readOnly) return false;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') return !!TEXT_TYPES[String(el.type || 'text').toLowerCase()];
    return el.isContentEditable === true;
  }

  // env is injected so the logic can be tested with mocked sizes (backend/test/keyboard.test.js).
  function create(env) {
    var focusOpen = false, open = false, inset = 0, sawShrink = false, closeTimer = null, scrollTimer = null;
    var baseInner = env.innerHeight(), baseVv = vvHeight(), lastWidth = env.innerWidth();
    var subs = [];

    function vvHeight() { return env.vv() ? env.vv().height : env.innerHeight(); }
    function vvTop() { return env.vv() ? (env.vv().offsetTop || 0) : 0; }
    function zoomed() { var v = env.vv(); return !!v && (v.scale || 1) > 1.01; }   // pinch zoom also changes the visual height: not a keyboard

    function resetBaseline() { baseInner = env.innerHeight(); baseVv = vvHeight(); lastWidth = env.innerWidth(); sawShrink = false; }

    function shrink() {
      if (zoomed()) return 0;
      return Math.max(baseInner - env.innerHeight(), baseVv - vvHeight(), 0);
    }

    function publish(nextOpen, nextInset) {
      var cover = Math.max(0, Math.round(env.innerHeight() - vvHeight() - vvTop()));
      env.setVar('--vvh', Math.round(vvHeight()) + 'px');
      env.setVar('--vvtop', Math.round(vvTop()) + 'px');
      env.setVar('--kb-inset', Math.round(nextInset) + 'px');
      env.setVar('--kb-cover', cover + 'px');
      env.setClass(nextOpen);
      var changed = nextOpen !== open || Math.round(nextInset) !== inset;
      var wasOpen = open;
      open = nextOpen; inset = Math.round(nextInset);
      if (wasOpen && !open) env.afterClose();
      if (changed) {
        var detail = { open: open, inset: inset };
        env.dispatch(detail);
        subs.slice().forEach(function (fn) { try { fn(detail); } catch (e) { /* a listener must not break the others */ } });
      }
    }

    function evaluate() {
      if (!env.coarse()) { publish(false, 0); return; }
      if (env.innerWidth() !== lastWidth) resetBaseline();   // rotation: the old baseline is meaningless
      var s = shrink(), viewportOpen = s > THRESHOLD;
      if (focusOpen && viewportOpen) sawShrink = true;
      // Done button: the keyboard went away without a blur, the viewport is back to normal.
      if (focusOpen && sawShrink && !viewportOpen) { focusOpen = false; sawShrink = false; }
      if (!focusOpen && !viewportOpen) { baseInner = Math.max(baseInner, env.innerHeight()); baseVv = Math.max(baseVv, vvHeight()); }
      publish(focusOpen || viewportOpen, viewportOpen ? s : 0);
    }

    function onFocusIn(e) {
      if (!isTextEntry(e.target)) return;
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
      if (!focusOpen) sawShrink = false;
      focusOpen = true;
      evaluate();
      if (scrollTimer) clearTimeout(scrollTimer);
      var el = e.target;
      scrollTimer = setTimeout(function () { scrollTimer = null; env.ensureVisible(el); }, SCROLL_DELAY);
    }

    function onFocusOut(e) {
      if (!isTextEntry(e.target)) return;
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(function () {
        closeTimer = null;
        if (isTextEntry(env.activeElement())) return;   // moving to the next field: no flicker
        focusOpen = false; sawShrink = false;
        evaluate();
      }, CLOSE_DELAY);
    }

    function onOrientation() { setTimeout(function () { resetBaseline(); evaluate(); }, 300); }

    // When the keyboard opens the focused field may need to move into view again (the viewport just got smaller).
    var offSelf = function () {};
    subs.push(function (d) { if (d.open && env.activeElement() && isTextEntry(env.activeElement())) { if (scrollTimer) clearTimeout(scrollTimer); var el = env.activeElement(); scrollTimer = setTimeout(function () { scrollTimer = null; env.ensureVisible(el); }, SCROLL_DELAY); } });

    var detachers = [];
    function attach() {
      detachers.push(env.listen('doc', 'focusin', onFocusIn, true), env.listen('doc', 'focusout', onFocusOut, true),
        env.listen('win', 'resize', evaluate), env.listen('win', 'orientationchange', onOrientation));
      if (env.vv()) detachers.push(env.listenVv('resize', evaluate), env.listenVv('scroll', evaluate));
      evaluate();
    }
    function detach() { detachers.forEach(function (f) { f(); }); detachers = []; offSelf(); }

    return {
      attach: attach, detach: detach, refresh: evaluate,
      isOpen: function () { return open; }, inset: function () { return inset; },
      on: function (fn) { subs.push(fn); return function () { var i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); }; },
      _state: function () { return { focusOpen: focusOpen, open: open, inset: inset, baseInner: baseInner, baseVv: baseVv }; }
    };
  }

  // ---- the real browser environment ----------------------------------------------------------------------------------
  function scrollParent(el) {
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      var oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && p.scrollHeight > p.clientHeight + 1) return p;
    }
    return null;
  }

  // Bring the focused field into the visible part of the screen, inside its OWN scroll container. The page body is only
  // scrolled as a fallback, when the field is outside the visible area and no container can take it.
  function ensureVisible(el) {
    if (!el || !el.isConnected) return;
    var vv = window.visualViewport, top = vv ? vv.offsetTop : 0, h = vv ? vv.height : window.innerHeight, pad = 12;
    var visTop = top + pad, visBot = top + h - pad;
    var r = el.getBoundingClientRect();
    var sc = scrollParent(el);
    if (sc) {
      var cr = sc.getBoundingClientRect(), t = Math.max(cr.top, visTop), b = Math.min(cr.bottom, visBot);
      var delta = (r.top + r.height / 2) - (t + (b - t) / 2);
      if (Math.abs(delta) > 2) sc.scrollTo({ top: sc.scrollTop + delta, behavior: 'smooth' });
    }
    setTimeout(function () {
      if (!el.isConnected) return;
      var r2 = el.getBoundingClientRect();
      if ((r2.top < visTop || r2.bottom > visBot) && document.documentElement.scrollHeight > window.innerHeight + 1) {
        window.scrollBy({ top: (r2.top + r2.height / 2) - (top + h / 2), behavior: 'smooth' });
      }
    }, sc ? 350 : 0);
  }

  function install() {
    if (root.ScreenKeyboard || typeof document === 'undefined') return;
    var coarse = window.matchMedia('(pointer: coarse)');
    var rootEl = document.documentElement;
    var env = {
      innerHeight: function () { return window.innerHeight; },
      innerWidth: function () { return window.innerWidth; },
      vv: function () { return window.visualViewport || null; },
      coarse: function () { return coarse.matches; },
      activeElement: function () { return document.activeElement; },
      setVar: function (k, v) { rootEl.style.setProperty(k, v); },
      setClass: function (on) { rootEl.classList.toggle('kbd-open', on); var a = document.getElementById('app'); if (a) a.classList.toggle('kbd-open', on); },
      // iOS can leave the visual viewport scrolled inside the layout viewport after the keyboard closes: put it back.
      afterClose: function () { setTimeout(function () { var v = window.visualViewport; if (v && v.offsetTop > 0 && !document.documentElement.scrollTop) window.scrollTo(0, 0); }, 60); },
      dispatch: function (detail) { window.dispatchEvent(new CustomEvent('keyboardchange', { detail: detail })); },
      ensureVisible: ensureVisible,
      listen: function (where, type, fn, capture) { var t = where === 'doc' ? document : window; t.addEventListener(type, fn, !!capture); return function () { t.removeEventListener(type, fn, !!capture); }; },
      listenVv: function (type, fn) { var v = window.visualViewport; v.addEventListener(type, fn); return function () { v.removeEventListener(type, fn); }; }
    };
    var k = create(env);
    k.attach();
    // #app is revealed after login: make sure it carries the class if the keyboard is already up.
    window.addEventListener('pageshow', k.refresh);
    root.ScreenKeyboard = k;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { create: create, isTextEntry: isTextEntry };
  else install();
})(typeof window !== 'undefined' ? window : this);
