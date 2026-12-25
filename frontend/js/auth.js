'use strict';

const authSc = document.getElementById('authScreen');
const appEl = document.getElementById('app');
const usernameEl = document.getElementById('usernameInput');
const pinEl = document.getElementById('pinInput');
const loginBtn = document.getElementById('loginBtn');
const authErr = document.getElementById('authError');
const codeGroupEl = document.getElementById('codeGroup');   // platform-admin two-factor step (hidden unless the server asks)
const codeEl = document.getElementById('codeInput');
function hideCodeStep() { codeGroupEl.classList.add('hidden'); codeEl.value = ''; }

function showLogin() {
  appEl.classList.add('hidden');
  authSc.classList.remove('hidden');
  document.getElementById('loadingScreen').classList.add('fade-out');
  document.getElementById('authRestaurantName').textContent = 'Stock Counter';
  document.getElementById('authLogoImg').src = GENERIC_LOGO;
  document.getElementById('brandSub').textContent = 'Stock Counter';
  hideAuthLoading();
  usernameEl.value = '';
  pinEl.value = '';
  hideCodeStep();
  authErr.textContent = '';
  usernameEl.focus();
}

function showApp() {
  if (typeof sessionStart === 'function') sessionStart();
  authSc.classList.add('hidden');
  appEl.classList.remove('hidden');
  document.getElementById('loadingScreen').classList.add('fade-out');
  applyUIPermissions();
  if (typeof msgStart === 'function') msgStart();
  if (typeof pageAllowed === 'function' && !pageAllowed(currentPage)) {
    const first = firstAllowedPage();
    switchPage(first || currentPage);
  }
}

function showAuthLoading() {
  document.querySelector('#authScreen .auth-form').classList.add('hidden');
  const subtitle = document.querySelector('#authScreen .auth-subtitle');
  if (subtitle) subtitle.classList.add('hidden');
  const ls = document.getElementById('authLoadingState');
  ls.classList.remove('hidden');
  const dotsEl = document.getElementById('authLoadingDots');
  let dots = 0;
  dotsEl.textContent = 'Preparing your workspace';
  authLoadingInterval = setInterval(() => {
    dots = (dots + 1) % 4;
    dotsEl.textContent = 'Preparing your workspace' + '.'.repeat(dots);
  }, 450);
}

function hideAuthLoading() {
  if (authLoadingInterval) {
    clearInterval(authLoadingInterval);
    authLoadingInterval = null;
  }
  const ls = document.getElementById('authLoadingState');
  if (ls) ls.classList.add('hidden');
  const af = document.querySelector('#authScreen .auth-form');
  if (af) af.classList.remove('hidden');
  const subtitle = document.querySelector('#authScreen .auth-subtitle');
  if (subtitle) subtitle.classList.remove('hidden');
}

async function preloadWorkspace() {
  if (typeof loadServingUnits === 'function') loadServingUnits().catch(() => {});
  const canManageSettings = can('settings', 'manage');
  const tasks = [
    can('inventory', 'view') ? api.loadStock() : Promise.resolve(null),
    can('recipes', 'view') ? api.listRecipes() : Promise.resolve(null),
    api.getInventoryConfig()
  ];
  if (canManageSettings) {
    tasks.push(api.getSettings(), api.getPermissions(), can('staff', 'view') ? api.listStaff() : Promise.resolve(null), api.getPosSales('today'));
  }

  // Recipe categories load separately: a failure must not break login.
  const catsPromise = can('recipes', 'view') ? api.listRecipeCategories().catch(() => null) : Promise.resolve(null);
  const [results, , catsRes] = await Promise.all([Promise.all(tasks), (can('intake', 'view') ? loadPurchaseRegister() : Promise.resolve()), catsPromise]);
  const stockRes = results[0];
  const recipesRes = results[1];
  const configRes = results[2];
  let settingsRes = null, permissionsRes = null, staffRes = null, posSalesRes = null;
  if (canManageSettings) {
    settingsRes = results[3];
    permissionsRes = results[4];
    staffRes = results[5];
    posSalesRes = results[6];
  }

  const arr = (stockRes && Array.isArray(stockRes.categories)) ? stockRes.categories : (Array.isArray(stockRes) ? stockRes : []);
        state.categories = arr.map(c => ({ id: c.id, name: c.name, icon: c.icon || 'default', items: (c.items || []).map(it => ({ id: it.id, name: it.name, qty: Number(it.qty) || 0, custom: !!it.custom, unit: it.unit || undefined, volume: it.volume !== undefined ? it.volume : undefined, volumeUnit: it.volumeUnit || undefined, salesVolume: it.salesVolume, salesVolumeUnit: it.salesVolumeUnit || null, servingName: it.servingName || null, prepRecipeId: it.prepRecipeId || null, remainingVolume: it.remainingVolume, remainingVolumeUnit: it.remainingVolumeUnit || null, containerVolume: it.containerVolume, editable: it.editable, locked: it.locked, salesNames: it.salesNames || [], lastConfirmedQty: Number(it.qty) || 0 })) }));
  saveCache();

  recipeState.recipes = (recipesRes && Array.isArray(recipesRes.recipes)) ? recipesRes.recipes : (recipesRes && Array.isArray(recipesRes) ? recipesRes : []);
  // Preload Cost data for every recipe as part of this same workspace
  // preload (same lifecycle as recipes/stock/config above), not gated
  // behind the user opening a recipe card and clicking the Cost tab.
  // Not awaited - recipe costing shouldn't slow down login.
  loadRecipeCostsFor(recipeState.recipes);
  if (catsRes && Array.isArray(catsRes.categories)) {
    recipeState.categories = catsRes.categories;
    if (typeof renderRecipeCategoryBar === 'function') renderRecipeCategoryBar();
  } else {
    recipeCategoriesLoadFailed();
  }

  appConfig.units = (configRes && configRes.inventory && Array.isArray(configRes.inventory.units)) ? configRes.inventory.units : [];
  appConfig.adjustmentReasons = (configRes && configRes.inventory && configRes.inventory.adjustmentReasons) ? configRes.inventory.adjustmentReasons : { increase: [], decrease: [] };

  if (canManageSettings) {
    settingsData = (settingsRes && settingsRes.settings) ? settingsRes.settings : settingsRes;
    cachedPermissionsData = permissionsRes;
    cachedStaffData = (staffRes && staffRes.staff) ? staffRes.staff : [];
    cachedPosSalesData = posSalesRes;
  } else {
    settingsData = null;
    cachedPermissionsData = null;
    cachedStaffData = null;
    cachedPosSalesData = null;
  }

  try {
    const r = localStorage.getItem(EXPANDED_KEY);
    expandedState = r ? JSON.parse(r) : {};
  } catch (e) { expandedState = {}; }
  if (!Object.keys(expandedState).length && state.categories[0]) expandedState[state.categories[0].id] = true;

  // Bug A fix: an unsaved-edit draft survives a reload/401/re-login in
  // localStorage (see inventory.js) - this is the one place a plain
  // reload-with-stored-token lands (via app.js's init()), so it must
  // restore here, not only in loadInventory()'s own refresh path.
  // markSessionBaselineEstablished (Bug B fix) marks this as the
  // page's first real server response, since this path never goes
  // through mergeServerInventory to set that itself.
  markSessionBaselineEstablished();
  // After an inactivity sign-out the user is asked before anything is restored.
  sessionRestorePending();
  const restoredCount = restoreDraftOnto(state.categories);

  render();
  setOnline(true);
  hideAuthLoading();
  if (restoredCount > 0) toast(`Restored ${restoredCount} unsaved count${restoredCount === 1 ? '' : 's'}.`);
  sessionPromptDraft();
}

loginBtn.addEventListener('click', async () => {
  const username = usernameEl.value.trim();
  if (!username) { authErr.textContent = 'Enter username'; return; }
  const pin = pinEl.value.trim();
  if (!pin) { authErr.textContent = 'Enter PIN'; return; }
  authErr.textContent = '';
  loginBtn.disabled = true;
  showAuthLoading();
  try {
    const r = await api.login(username, pin, codeGroupEl.classList.contains('hidden') ? '' : codeEl.value.trim());
    if (r && r.kind === 'platform' && r.token && window.PlatformAdmin) {
      hideAuthLoading();
      loginBtn.disabled = false;
      pinEl.value = '';
      hideCodeStep();
      window.PlatformAdmin.start(r);
      return;
    }
    if (r && r.token) {
      authToken = r.token;
      setToken(authToken);
      userPermissions = r.permissions || {};
      savePermissions(userPermissions);
      supportInit(r);
      if (typeof accountApplyProfile === 'function') accountApplyProfile(r.user);
      if (r.mustChangePin) { await requirePinChange(pin); authSc.classList.remove('hidden'); showAuthLoading(); }
      if (r.restaurant) applyBranding(r.restaurant);
      if (r.user && r.user.name) document.getElementById('brandSub').textContent = r.user.name;
      // Bug A fix: identify whose draft this device should read/write.
      setDraftIdentity(r.user && r.user.id, r.restaurant && r.restaurant.id);
      window.currentUserId = (r.user && r.user.id) || null;
      // Bug B fix: never let a previous session's (or a previous
      // restaurant's, on a shared device) cached inventory leak into
      // this one as a stale "changed elsewhere" baseline.
      clearSessionCache(CACHE_KEYS.inventory);
      clearCache();
      await preloadWorkspace();
      showApp();
    } else {
      hideAuthLoading();
      authErr.textContent = 'Invalid response from server.';
      loginBtn.disabled = false;
    }
  } catch (e) {
    hideAuthLoading();
    loginBtn.disabled = false;
    if (e.code === 'TOTP_REQUIRED' || e.code === 'INVALID_CODE') {      // platform admin, password accepted: ask for / retry the authenticator code (the password stays typed)
      codeGroupEl.classList.remove('hidden'); codeEl.value = ''; codeEl.focus();
      authErr.textContent = e.code === 'INVALID_CODE' ? e.message : 'Enter the code from your authenticator app.';
      return;
    }
    hideCodeStep();
    pinEl.value = '';
    authErr.textContent = e.message || 'Login failed';
  }
});
codeEl.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); loginBtn.click(); } });

// Staff PINs are 4-6 digits (numeric keypad); a username without "@" gets a full keyboard and a longer field.
usernameEl.addEventListener('input', () => {
  hideCodeStep();
  const v = usernameEl.value.trim();
  const staff = !v || v.indexOf('@') !== -1;
  pinEl.setAttribute('inputmode', staff ? 'numeric' : 'text');
  pinEl.maxLength = staff ? 6 : 128;
});

usernameEl.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    pinEl.focus();
  }
});

pinEl.addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    loginBtn.click();
  }
});

document.getElementById('logoutBtn').addEventListener('click', async () => {
  try { if (authToken) await api.logout(); } catch (e) { }
  clearAuth();
  showLogin();
});

function clearAuth() {
  if (typeof supportLeave === 'function') supportLeave();
  if (typeof msgStop === 'function') msgStop();
  window.currentIsOwner = false;
  // Bug A fix: a pending debounced draft write (scheduleDraftWrite's
  // 300ms timer) must not fire AFTER state.categories is wiped below -
  // it would then see no dirty rows and erase the very draft it was
  // about to persist. Flush synchronously first, from the still-intact
  // state.
  flushDraftWrite();
  authToken = null;
  restaurantData = null;
  delToken();
  delStoredRestaurant();
  userPermissions = {};
  clearPermissions();
  state.categories = [];
  const cr = document.getElementById('categoriesRoot');
  if (cr) cr.innerHTML = '';
  updateOverview();
  resetLogos();
  // Bug B fix: logout (and a 401, which also calls this) must not leave
  // a cached inventory snapshot around to seed the next login's
  // "changed elsewhere" baseline. The unsaved-edit draft is deliberately
  // left alone - a 401/expired session must not delete it; it is keyed
  // per user+restaurant anyway, so it never leaks to a different login.
  clearCache();
  clearSessionCache(CACHE_KEYS.inventory);
  // Shared tablet: nothing cached for the previous person (any sc_cache_* snapshot) may survive into the next sign-in.
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (k && k.indexOf('sc_cache_') === 0) sessionStorage.removeItem(k);
    }
  } catch (e) { /* storage unavailable */ }
}

window.showLogin = showLogin;
window.showApp = showApp;
window.showAuthLoading = showAuthLoading;
window.hideAuthLoading = hideAuthLoading;
window.preloadWorkspace = preloadWorkspace;
window.clearAuth = clearAuth;

// A temporary PIN (given out by the platform admin) must be replaced before the app opens.
// Resolves once the new PIN is saved; "Sign out" reloads to the login screen instead.
function requirePinChange(knownCurrent) {
  return new Promise((resolve) => {
    hideAuthLoading();
    document.getElementById('authScreen').classList.add('hidden');
    const o = document.createElement('div');
    o.className = 'pin-screen';
    o.innerHTML = `<div class="pin-card" role="dialog" aria-modal="true" aria-labelledby="cpTitle">
      <h1 class="page-title" id="cpTitle">Choose a new PIN</h1>
      <p class="field-help">You signed in with a temporary PIN. Choose your own PIN (4 to 6 digits) to continue. Not all the same digit, and not a straight run such as 1234.</p>
      ${knownCurrent ? '' : '<label class="field-label" for="cpCur">Temporary PIN</label><input class="field-input" id="cpCur" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password">'}
      <label class="field-label" for="cpNew">New PIN</label><input class="field-input" id="cpNew" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password">
      <label class="field-label" for="cpNew2">New PIN again</label><input class="field-input" id="cpNew2" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password">
      <div class="field-help" id="cpErr" role="alert" style="color:var(--danger);min-height:1.2em;"></div>
      <div class="modal-actions"><button class="btn btn-ghost" id="cpOut" type="button">Sign out</button><button class="btn btn-gold" id="cpSave" type="button">Save PIN</button></div></div>`;
    o.querySelectorAll('.field-input').forEach(i => { i.style.fontSize = '16px'; i.style.minHeight = 'var(--tap)'; });
    document.body.appendChild(o);
    const q = (id) => o.querySelector('#' + id);
    q('cpOut').addEventListener('click', () => { try { api.logout(); } catch (e) { /* ignore */ } clearAuth(); location.reload(); });
    q('cpSave').addEventListener('click', async () => {
      const cur = knownCurrent || (q('cpCur') ? q('cpCur').value : ''), a = q('cpNew').value, b = q('cpNew2').value;
      const err = q('cpErr'); err.textContent = '';
      if (!/^\d{4,6}$/.test(a)) { err.textContent = 'The PIN must be 4 to 6 digits.'; return; }
      if (a !== b) { err.textContent = 'The two PINs do not match.'; return; }
      q('cpSave').disabled = true;
      try {
        const r = await apiCall('POST', '/account/change-pin', { currentPin: cur, newPin: a });
        if (r && r.ok) { o.remove(); toast('PIN changed.'); resolve(); return; }
        err.textContent = (r && r.error) || 'Could not change the PIN.';
      } catch (e) { err.textContent = e.message; }
      q('cpSave').disabled = false;
    });
    (q('cpCur') || q('cpNew')).focus();
  });
}
