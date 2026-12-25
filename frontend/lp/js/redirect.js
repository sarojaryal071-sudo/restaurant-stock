'use strict';
/* Returning users, installed apps, invite links and the kill switch go straight to /app, before anything renders. See lp/README.md. */
(function () {
  try {
    var c = window.LP_CONFIG || {}, go = c.LANDING_ENABLED === false;
    if (!go && /[?&](invite|reset|verify|signup)(=|&|$)/.test(location.search)) go = true;
    if (!go && ((window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true)) go = true;
    if (!go) { var ls = window.localStorage; for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (k === 'stock_counter_token' || k.indexOf('sc_') === 0 || k.indexOf('sc:') === 0) { go = true; break; } } }
    if (go) { document.documentElement.style.display = 'none'; location.replace('/app' + location.search + location.hash); }
  } catch (e) { }
})();
