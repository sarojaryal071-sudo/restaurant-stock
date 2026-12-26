/* The only file the owner edits for the public landing page (see lp/README.md). Plain script, no build step. */
window.LP_CONFIG = {
  LANDING_ENABLED: true,          // false = "/" immediately redirects to /app (kill switch)
  PRODUCT_NAME: 'Stock Counter',
  SIGNUP_URL: '/app?signup=1',    // "Start free trial" opens the request-access wizard. If empty, the buttons open an email to CONTACT_EMAIL instead
  SIGNIN_URL: '/app',
  CONTACT_EMAIL: 'hello@example.com', // PLACEHOLDER - replace with the real address before launch
  CANONICAL_ORIGIN: 'https://restaurant-stock-azure.vercel.app' // the public origin; change it with: node scripts/set-origin.js https://yourdomain.com
};
