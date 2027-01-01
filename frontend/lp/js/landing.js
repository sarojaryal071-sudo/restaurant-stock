/* Stock Counter landing page: config wiring, mobile menu, active nav link, scroll reveal. No dependencies, no storage, no network. */
(function () {
  'use strict';
  var C = window.LP_CONFIG || {};
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  // ---- config wiring ----
  // Leaving the landing page for the app ends the "visit on purpose" flag, so the next visit to / redirects as usual.
  function endVisit() { try { sessionStorage.removeItem('lp_visit'); } catch (e) { } }
  $$('[data-lp-signin], [data-lp-trial]').forEach(function (a) { a.addEventListener('click', endVisit); a.addEventListener('auxclick', endVisit); });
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

  // ---- walkthrough video: play button over the poster; without JavaScript the native controls work ----
  var vid = document.getElementById('lpVideo'), player = document.getElementById('lpPlayer');
  if (vid && player) {
    var src = vid.querySelector('source');   // the HTML already carries the real paths; only differing config values are applied (before any download: preload is none)
    if (C.WALKTHROUGH_POSTER && vid.getAttribute('poster') !== C.WALKTHROUGH_POSTER) vid.setAttribute('poster', C.WALKTHROUGH_POSTER);
    if (C.WALKTHROUGH_VIDEO && src && src.getAttribute('src') !== C.WALKTHROUGH_VIDEO) { src.setAttribute('src', C.WALKTHROUGH_VIDEO); vid.load(); }
    var pb = document.createElement('button');
    pb.type = 'button'; pb.className = 'lp-play'; pb.setAttribute('aria-label', 'Play the walkthrough video');
    pb.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z"/></svg>';
    player.insertBefore(pb, vid);   // first in tab order, drawn over the video
    pb.addEventListener('click', function () { var p = vid.play(); if (p && p.catch) p.catch(function () { pb.hidden = false; }); vid.focus({ preventScroll: true }); });
    vid.addEventListener('play', function () { pb.hidden = true; });
    vid.addEventListener('playing', function () { pb.hidden = true; });
    vid.addEventListener('ended', function () { pb.hidden = false; });
  }

  // ---- mobile menu: full-screen overlay, scroll lock without jump, focus trap, Escape ----
  var burger = document.getElementById('lpBurger'), menu = document.getElementById('lpMenu');
  var header = document.querySelector('.lp-nav'), main = document.getElementById('main');
  var reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var lockY = 0, isOpen = false;
  function lock() { lockY = window.pageYOffset || document.documentElement.scrollTop || 0; document.body.style.top = (-lockY) + 'px'; document.body.classList.add('lp-lock'); }
  function unlock() {
    document.body.classList.remove('lp-lock'); document.body.style.top = '';
    var h = document.documentElement, prev = h.style.scrollBehavior; h.style.scrollBehavior = 'auto';   // restore instantly, never animate back
    window.scrollTo(0, lockY); h.style.scrollBehavior = prev;
  }
  function setMenu(open, noFocus) {
    if (!burger || !menu || open === isOpen) return;
    isOpen = open;
    menu.classList.toggle('lp-open', open);
    if (header) header.classList.toggle('lp-nav-open', open);
    burger.setAttribute('aria-expanded', open ? 'true' : 'false');
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    if (main) { if (open) main.setAttribute('inert', ''); else main.removeAttribute('inert'); }
    var foot = document.querySelector('.lp-footer'); if (foot) { if (open) foot.setAttribute('inert', ''); else foot.removeAttribute('inert'); }
    if (open) { lock(); var f = menu.querySelector('a'); if (f) f.focus({ preventScroll: true }); }
    else { unlock(); if (!noFocus) burger.focus({ preventScroll: true }); }
  }
  if (burger && menu) {
    burger.addEventListener('click', function () { setMenu(!isOpen); });
    menu.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a'); if (!a) return;
      var href = a.getAttribute('href') || '', hashAt = href.indexOf('#');
      var samePage = hashAt === 0 || (hashAt > 0 && href.slice(0, hashAt) === location.pathname);
      setMenu(false, true);
      if (samePage && href.length > hashAt + 1) {
        var t = document.getElementById(href.slice(hashAt + 1));
        if (t) { e.preventDefault(); t.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }); try { history.replaceState(null, '', '#' + t.id); } catch (x) { /* ignore */ } }
      }
    });
    document.addEventListener('keydown', function (e) {
      if (!isOpen) return;
      if (e.key === 'Escape') { e.preventDefault(); setMenu(false); return; }
      if (e.key === 'Tab') {
        var items = [burger].concat($$('a', menu)), first = items[0], last = items[items.length - 1];
        if (items.indexOf(document.activeElement) < 0) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    window.addEventListener('resize', function () { if (window.innerWidth > 899 && isOpen) setMenu(false, true); });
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
  var reduce = reduceMotion;
  if (!reduce && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('lp-js');
    var ro = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('lp-in'); ro.unobserve(e.target); } }); }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    $$('.lp-reveal').forEach(function (el) { ro.observe(el); });
  }
})();
