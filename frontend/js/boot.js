'use strict';
// Runs first, from its own file (the Content-Security-Policy allows no inline scripts).
    // Unknown paths (for example /admin) show the 404 page in place: no redirect, nothing about what exists.
    (function () {
      var seg = location.pathname.split('/').pop();
      if (seg && seg !== 'app' && seg !== 'index.html' && seg !== 'app.html' && seg.indexOf('.') === -1) {
        var home = location.pathname.replace(/[^\/]*$/, '') || '/';
        document.open();
        document.write('<!DOCTYPE html><html lang="en" data-theme="dark"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex"><title>Page not found</title><link rel="stylesheet" href="' + home + 'css/styles.css"></head><body><main class="pf-notfound"><h1>404 - Page not found</h1><p>The page you are looking for does not exist or may have moved.</p><a class="btn btn-gold" href="/app">Go to Stock Counter</a></main></body></html>');
        document.close();
      }
    })();

    // Resolve and stamp the theme before first paint, so there is no
    // flash of the wrong theme. Stored preference wins; otherwise the
    // OS preference decides. Never touches the backend.
    (function () {
      try {
        var stored = localStorage.getItem('sc_theme');
        var theme = (stored === 'light' || stored === 'dark')
          ? stored
          : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        document.documentElement.setAttribute('data-theme', theme);
      } catch (e) { }
      // Hint for the public landing page ("/"): this browser has used the app, so send it straight to /app.
      try { localStorage.setItem('sc_returning', '1'); } catch (e) { }
    })();
