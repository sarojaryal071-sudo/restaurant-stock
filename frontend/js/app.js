'use strict';

function tick() {
  const n = new Date();
  document.getElementById('clockTime').textContent = fmtTime(n);
  document.getElementById('clockDate').textContent = fmtDate(n);
}

document.getElementById('statusRetryBtn').addEventListener('click', init);

async function init() {
  document.getElementById('loadingScreen').classList.remove('fade-out');
  appEl.classList.add('hidden');
  authSc.classList.add('hidden');
  document.getElementById('statusScreen').classList.add('hidden');
  const storedToken = getToken();
  if (!storedToken) {
    if (window.Onboarding && window.Onboarding.wantsSignup()) { window.Onboarding.openWizard(); return; }   // /app?signup=1 from the landing page
    showLogin();
    return;
  }
  authToken = storedToken;
  userPermissions = loadPermissions();
  document.getElementById('loadingText').textContent = 'Checking session…';
  try {
    const h = await api.health();
    if (h && h.onboarding) {                 // signed in but not approved yet: status screen only
      userPermissions = {};
      window.Onboarding.showStatus();
      return;
    }
    if (h && h.restaurant) {
      userPermissions = h.permissions || loadPermissions();
      savePermissions(userPermissions);
      if (typeof supportInit === 'function') supportInit(h);
      applyBranding(h.restaurant);
      if (h.user && h.user.name) document.getElementById('brandSub').textContent = h.user.name;
      // Bug A fix: a plain reload with a still-valid stored token lands
      // here, not in auth.js's login handler - the draft identity must
      // be set here too, or a reload can never find its own draft.
      setDraftIdentity(h.user && h.user.id, h.restaurant && h.restaurant.id);
      window.currentUserId = (h.user && h.user.id) || null;
      if (typeof accountApplyProfile === 'function') accountApplyProfile(h.user);
      if (h.mustChangePin) { document.getElementById('loadingScreen').classList.add('fade-out'); await requirePinChange(null); }
      document.getElementById('loadingText').textContent = 'Preparing your workspace…';
      try {
        await preloadWorkspace();
      } catch (e) {
        await loadInventory();
      }
      showApp();
      return;
    }
    clearAuth();
    showLogin();
  } catch (e) {
    clearAuth();
    showLogin();
  }
}

tick();
setInterval(tick, 60000);
init();

window.tick = tick;
window.init = init;
window.api = api;
window.can = can;
window.userPermissions = userPermissions;

// Desktop sidebar footer: restaurant name, signed-in user and Sign out. It only mirrors what the header already shows
// (brandName / brandSub) and Sign out simply triggers the existing header logout button, so there is one sign-out path.
(function () {
  const rest = document.getElementById('brandName'), user = document.getElementById('brandSub');
  const fRest = document.getElementById('sfRest'), fUser = document.getElementById('sfUser'), av = document.getElementById('sfAvatar'), out = document.getElementById('sfSignout');
  if (!rest || !user || !fRest || !fUser || !av || !out) return;
  const sync = () => {
    const r0 = rest.textContent.trim(), r = r0 === 'Loading…' ? '' : r0, u = user.textContent.trim();
    fRest.textContent = r; fRest.title = r; fUser.textContent = u;
    av.textContent = ((u && u !== 'Stock Counter' ? u : r) || '?').charAt(0).toUpperCase();
  };
  new MutationObserver(sync).observe(rest, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  new MutationObserver(sync).observe(user, { childList: true, characterData: true, subtree: true });
  sync();
  out.addEventListener('click', () => document.getElementById('logoutBtn').click());
})();
