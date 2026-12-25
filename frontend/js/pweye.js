'use strict';
// Show / hide ("eye") button for password-type inputs. One shared helper, no dependencies, no inline handlers (CSP-safe).
//
//   PwEye.attach(input [, { word: 'PIN' | 'password' }])   wrap one input
//   PwEye.auto(root)                                        wrap every <input type="password"> inside root (also done for
//                                                           inputs added later, so modals and rendered forms are covered)
//   PwEye.reset(root)                                       hide every revealed field inside root
//   PwEye.hideAll()                                         hide every revealed field
//
// Default hidden. Returns to hidden: when the form is submitted or any other button is pressed, after 30 seconds, when the
// field has been out of focus for 4 seconds, and from showLogin() via reset(). The value and the caret stay where they were,
// and pressing the eye never takes focus away from the field (so a phone keyboard stays open).
(function () {
  const SHOW_MS = 30000, BLUR_MS = 4000;
  const SVG = (inner) => '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + inner + '</svg>';
  const EYE = SVG('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>');
  const EYE_OFF = SVG('<path d="M17.94 17.94A10.4 10.4 0 0 1 12 19C5.6 19 2 12 2 12a18.5 18.5 0 0 1 4.06-5.06"/><path d="M9.9 5.24A9.7 9.7 0 0 1 12 5c6.4 0 10 7 10 7a18.6 18.6 0 0 1-2.16 3.19"/><path d="M14.12 14.12A3 3 0 1 1 9.88 9.88"/><path d="M1 1l22 22"/>');
  const live = new Set();            // controllers of every attached field

  function attach(input, opts) {
    if (!input || input.dataset.pwEye || input.type !== 'password') return null;
    input.dataset.pwEye = '1';
    const wrap = document.createElement('span');
    wrap.className = 'pw-wrap';
    const had = document.activeElement === input;
    const s0 = had ? input.selectionStart : null, e0 = had ? input.selectionEnd : null;
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'pw-eye'; btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = EYE;
    wrap.appendChild(btn);
    input.classList.add('pw-has-eye');
    if (had) { input.focus(); try { input.setSelectionRange(s0, e0); } catch (e) { /* ignore */ } }

    let shown = false, tShow = null, tBlur = null;
    const word = () => (opts && opts.word) || (input.getAttribute('inputmode') === 'numeric' ? 'PIN' : 'password');
    const paint = () => {
      btn.innerHTML = shown ? EYE_OFF : EYE;
      btn.setAttribute('aria-pressed', String(shown));
      const l = (shown ? 'Hide ' : 'Show ') + word();
      btn.setAttribute('aria-label', l); btn.title = l;
      wrap.classList.toggle('pw-shown', shown);
    };
    const set = (v) => {
      if (v === shown) return;
      const focused = document.activeElement === input;
      const a = input.selectionStart, b = input.selectionEnd;
      shown = v; input.type = v ? 'text' : 'password';
      if (v) { input.setAttribute('autocapitalize', 'off'); input.setAttribute('autocorrect', 'off'); input.spellcheck = false; }
      clearTimeout(tShow); if (v) tShow = setTimeout(() => ctl.hide(), SHOW_MS);
      paint();
      if (focused) { input.focus(); try { input.setSelectionRange(a, b); } catch (e) { /* ignore */ } }
    };
    const ctl = { input, wrap, hide: () => set(false), isShown: () => shown, refresh: paint };
    // Keep focus (and the phone keyboard) on the field: the press itself must not move focus.
    btn.addEventListener('pointerdown', (e) => e.preventDefault());
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => set(!shown));
    input.addEventListener('blur', () => { clearTimeout(tBlur); if (shown) tBlur = setTimeout(() => { if (document.activeElement !== input) ctl.hide(); }, BLUR_MS); });
    input.addEventListener('focus', () => clearTimeout(tBlur));
    if (input.form) input.form.addEventListener('submit', () => ctl.hide(), true);
    if (window.MutationObserver) new MutationObserver(paint).observe(input, { attributes: true, attributeFilter: ['inputmode'] });
    paint(); live.add(ctl);
    return ctl;
  }

  function auto(root) {
    (root || document).querySelectorAll('input[type="password"]').forEach((i) => { if (!i.hasAttribute('data-no-eye')) attach(i); });
  }
  function reset(root) {
    for (const c of [...live]) { if (!c.input.isConnected) { live.delete(c); continue; } if (!root || root.contains(c.input)) c.hide(); }
  }
  const hideAll = () => reset(null);
  function refresh(input) { for (const c of live) if (c.input === input) c.refresh(); }

  // Pressing any other button (Save, Sign in, Change PIN ...) puts every field back to hidden, whether or not it sits in a <form>.
  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('button'); if (b && !b.classList.contains('pw-eye')) hideAll(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target && e.target.dataset && e.target.dataset.pwEye) setTimeout(hideAll, 0); }, true);

  function start() {
    auto(document);
    if (window.MutationObserver) new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches && n.matches('input[type="password"]')) { if (!n.hasAttribute('data-no-eye')) attach(n); } else if (n.querySelector) auto(n);
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  window.PwEye = { attach, auto, reset, hideAll, refresh };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
