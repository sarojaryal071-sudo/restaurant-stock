/* Stock Counter landing page: config wiring, mobile menu, active nav link, scroll reveal. No dependencies, no storage, no network. */
(function () {
  'use strict';
  var C = window.LP_CONFIG || {};
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  // ---- config wiring ----
  $$('[data-lp-signin]').forEach(function (a) { if (C.SIGNIN_URL) a.setAttribute('href', C.SIGNIN_URL); });
  var mail = C.CONTACT_EMAIL || '';
  $$('[data-lp-contact]').forEach(function (a) {
    if (mail) { a.setAttribute('href', 'mailto:' + mail); if (a.textContent.indexOf('@') > -1) a.textContent = mail; }
  });
  $$('[data-lp-trial]').forEach(function (a) {
    if (C.SIGNUP_URL) a.setAttribute('href', C.SIGNUP_URL);
    else if (mail) a.setAttribute('href', 'mailto:' + mail + '?subject=' + encodeURIComponent('Early access request') +
      '&body=' + encodeURIComponent('Hi,\n\nI would like to try Stock Counter.\n\nVenue name:\nCity:\nPOS system:\n\nThanks'));
    else a.setAttribute('href', '#pricing');
  });
  if (C.CANONICAL_ORIGIN) {
    var cn = document.querySelector('link[rel=canonical]');
    if (cn) cn.setAttribute('href', C.CANONICAL_ORIGIN.replace(/\/$/, '') + (location.pathname === '/' ? '/' : location.pathname));
  }

  // ---- mobile menu: toggle, focus trap, Escape ----
  var burger = document.getElementById('lpBurger'), menu = document.getElementById('lpMenu');
  function setMenu(open, noFocus) {
    if (!burger || !menu) return;
    menu.classList.toggle('lp-open', open);
    burger.setAttribute('aria-expanded', open ? 'true' : 'false');
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) { var f = menu.querySelector('a'); if (f) f.focus(); } else if (!noFocus) burger.focus();
  }
  if (burger && menu) {
    burger.addEventListener('click', function () { setMenu(!menu.classList.contains('lp-open')); });
    menu.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('a')) setMenu(false, true); });
    document.addEventListener('keydown', function (e) {
      if (!menu.classList.contains('lp-open')) return;
      if (e.key === 'Escape') { e.preventDefault(); setMenu(false); return; }
      if (e.key === 'Tab') {
        var items = [burger].concat($$('a', menu)), first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    window.addEventListener('resize', function () { if (window.innerWidth >= 900 && menu.classList.contains('lp-open')) setMenu(false, true); });
  }

  // ---- active link while scrolling ----
  var ids = ['how-it-works', 'features', 'pricing', 'faq'], links = $$('.lp-nav-links a, .lp-menu a[href^="#"]');
  function setActive(id) { links.forEach(function (a) { a.classList.toggle('lp-active', a.getAttribute('href') === '#' + id); }); }
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) setActive(e.target.id); }); }, { rootMargin: '-45% 0px -50% 0px' });
    ids.map(function (i) { return document.getElementById(i); }).filter(Boolean).forEach(function (s) { io.observe(s); });
    window.addEventListener('scroll', function () { if (window.scrollY < 200) setActive(''); }, { passive: true });
  }

  // ---- reveal on scroll (skipped for reduced motion) ----
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('lp-js');
    var ro = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('lp-in'); ro.unobserve(e.target); } }); }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    $$('.lp-reveal').forEach(function (el) { ro.observe(el); });
  }
})();
