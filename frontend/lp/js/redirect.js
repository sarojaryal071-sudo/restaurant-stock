'use strict';
/* Returning users, installed apps, invite links and the kill switch go straight to /app, before anything renders. See lp/README.md. */
(function () {
  try {
    var c = window.LP_CONFIG || {}, go = c.LANDING_ENABLED === false;
    if (!go && /[?&](invite|reset|verify|signup)(=|&|$)/.test(location.search)) go = true;
    // "What is Stock Counter?" on the app's login screen sets this for the current tab only. It skips the two soft redirects below
    // (installed app, saved keys) and nothing else: never the kill switch or the invite/reset/verify/signup links above. Only a value
    // written by that button counts; no URL parameter or hash can set it.
    var visit = false; try { visit = window.sessionStorage.getItem('lp_visit') === '1'; } catch (e) { }
    if (!go && !visit && ((window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true)) go = true;
    if (!go && !visit) { var ls = window.localStorage; for (var i = 0; i < ls.length; i++) { var k = ls.key(i); if (k === 'stock_counter_token' || k.indexOf('sc_') === 0 || k.indexOf('sc:') === 0) { go = true; break; } } }
    if (go) { document.documentElement.style.display = 'none'; location.replace('/app' + location.search + location.hash); }
  } catch (e) { }
})();
