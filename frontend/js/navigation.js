'use strict';

const pgInv = document.getElementById('pageInventory');
const pgRec = document.getElementById('pageRecipes');
const pgSet = document.getElementById('pageSettings');
const pgSI = document.getElementById('pageStockIntake');
const pgSales = document.getElementById('pageSales');
const pgItem = document.getElementById('pageItem');
const navInv = document.getElementById('navInventory');
const navRec = document.getElementById('navRecipes');
const navSet = document.getElementById('navSettings');
const navSI = document.getElementById('navStockIntake');
const navSales = document.getElementById('navSales');
const fab = document.getElementById('fabAction');
const fabLbl = document.getElementById('fabActionLabel');
const svBtn = document.getElementById('saveBtn');

const pgMsg = document.getElementById('pageMessages');
const pgAcc = document.getElementById('pageAccount');
const navMsg = document.getElementById('navMessages');
const navMore = document.getElementById('navMore');

const pgNoAccess = document.getElementById('pageNoAccess');

// Each main page needs its View permission (Sales, Stock Intake and
// Settings are manager-level screens gated by settings.manage).
function pageAllowed(p) {
  if (p === 'messages' || p === 'account') return true;   // every signed-in person
  if (p === 'inventory') return can('inventory', 'view');
  if (p === 'recipes') return can('recipes', 'view');
  if (p === 'stockintake') return can('intake', 'view');
  if (p === 'sales') return can('sales', 'view');
  return can('settings', 'manage');
}

function firstAllowedPage() {
  return ['inventory', 'recipes', 'sales', 'stockintake', 'settings'].find(pageAllowed) || null;
}

function switchPage(p) {
  if (p !== 'messages' && typeof msgLeave === 'function') msgLeave();
  if (typeof msgRefreshUnread === 'function') msgRefreshUnread();
  if (!pageAllowed(p)) {
    currentPage = p;
    document.body.classList.remove('fill-page');
    [pgInv, pgRec, pgSet, pgSI, pgSales, pgItem, pgMsg, pgAcc].forEach(el => el.classList.add('hidden'));
    [navInv, navRec, navSet, navSI, navSales, navMsg, navMore].forEach(el => el.classList.remove('active'));
    fab.classList.add('hidden');
    svBtn.classList.add('hidden');
    pgNoAccess.classList.remove('hidden');
    return;
  }
  pgNoAccess.classList.add('hidden');
  currentPage = p;
  // Two-pane screens fill the viewport: the page itself does not scroll (css: body.fill-page), each pane does.
  document.body.classList.toggle('fill-page', p === 'settings' || p === 'messages');
  pgInv.classList.add('hidden');
  pgRec.classList.add('hidden');
  pgSet.classList.add('hidden');
  pgSI.classList.add('hidden');
  pgSales.classList.add('hidden');
  pgItem.classList.add('hidden');
  pgMsg.classList.add('hidden');
  pgAcc.classList.add('hidden');
  navMsg.classList.remove('active');
  navMore.classList.remove('active');
  navInv.classList.remove('active');
  navRec.classList.remove('active');
  navSet.classList.remove('active');
  navSI.classList.remove('active');
  navSales.classList.remove('active');
  fab.classList.add('hidden');
  svBtn.classList.add('hidden');

  if (p === 'inventory') {
    pgInv.classList.remove('hidden');
    navInv.classList.add('active');
    fabLbl.textContent = 'Actions';
    if (isDirty) svBtn.classList.remove('hidden');
    // The floating Actions button is retired on Inventory - it competed
    // with the dirty bar for the same screen space and could swallow
    // taps meant for Discard/Save. Owners add items/categories from
    // Settings > Inventory Configuration instead.
    fab.classList.add('hidden');
  } else if (p === 'recipes') {
    pgRec.classList.remove('hidden');
    navRec.classList.add('active');
    fabLbl.textContent = 'Add Recipe';
    updateRecipesFab();
    if (recipeState.recipes.length === 0) loadRecipes();
    else renderRecipes();
    if (typeof ensureRecipeCategories === 'function') ensureRecipeCategories();
    if (can('allocations', 'list')) loadPendingAllocations();
  } else if (p === 'stockintake') {
    pgSI.classList.remove('hidden');
    navSI.classList.add('active');
    fab.classList.add('hidden');
    showStockIntakePage();
  } else if (p === 'sales') {
    pgSales.classList.remove('hidden');
    navSales.classList.add('active');
    fab.classList.add('hidden');
    showSalesDetail();
  } else if (p === 'messages') {
    pgMsg.classList.remove('hidden');
    navMsg.classList.add('active');
    navMore.classList.add('active');
    fab.classList.add('hidden');
    msgOpen();
  } else if (p === 'account') {
    pgAcc.classList.remove('hidden');
    navMore.classList.add('active');
    fab.classList.add('hidden');
    accountOpen();
  } else if (p === 'settings') {
    pgSet.classList.remove('hidden');
    navSet.classList.add('active');
    navMore.classList.add('active');
    fab.classList.add('hidden');
    if (!settingsData) loadSettings();
    else showSettingsMenu();
  }
  applyUIPermissions();
}

// The floating "Add Recipe" button belongs to the Recipes list and the Ingredients tab only. It is removed from layout
// (display: none, so not focusable and not read out) while any open recipe card shows its Cost tab. recipes.js calls
// this after a tab switch, a card opening or closing and a re-render; nothing else decides its visibility.
function updateRecipesFab() {
  if (currentPage !== 'recipes') return;
  const costOpen = !!document.querySelector('#recipesRoot .cat-card.expanded .recipe-tab-pane[data-pane="cost"]:not([hidden])');
  const show = can('recipes', 'create') && !costOpen;
  fab.classList.toggle('hidden', !show);
  fab.setAttribute('aria-hidden', show ? 'false' : 'true');
  fab.tabIndex = show ? 0 : -1;
}
window.updateRecipesFab = updateRecipesFab;

function applyUIPermissions() {
  const exportBtn = document.getElementById('exportBtn');
  if (exportBtn) exportBtn.classList.toggle('hidden', !can('inventory', 'view'));

  if (currentPage === 'inventory') {
    fab.classList.add('hidden');
  } else if (currentPage === 'recipes') {
    updateRecipesFab();
  } else {
    fab.classList.add('hidden');
  }
  navInv.classList.toggle('hidden', !can('inventory', 'view'));
  navRec.classList.toggle('hidden', !can('recipes', 'view'));
  navSet.classList.toggle('hidden', !can('settings', 'manage'));
  navSI.classList.toggle('hidden', !can('intake', 'view'));
  navSales.classList.toggle('hidden', !can('sales', 'view'));
  if (can('sales', 'view') && typeof refreshWaitingBadge === 'function') refreshWaitingBadge();
}

// Reveal a top-level page without re-running its own load/render logic
// - unlike switchPage(), which always reloads/rebuilds a page's content
// (e.g. Settings always resets to its top-level menu, Sales always
// rebuilds its upload/preview screen from scratch). Used only when
// returning from the Item page, so whatever was on screen before it
// opened (a Sales import mid-review, an expanded Settings sub-page, a
// scrolled Inventory list) is exactly as the user left it.
function showPageRaw(p) {
  currentPage = p;
  pgInv.classList.toggle('hidden', p !== 'inventory');
  pgRec.classList.toggle('hidden', p !== 'recipes');
  pgSI.classList.toggle('hidden', p !== 'stockintake');
  pgSales.classList.toggle('hidden', p !== 'sales');
  pgSet.classList.toggle('hidden', p !== 'settings');
  pgMsg.classList.toggle('hidden', p !== 'messages');
  pgAcc.classList.toggle('hidden', p !== 'account');
  pgItem.classList.add('hidden');
  navInv.classList.toggle('active', p === 'inventory');
  navRec.classList.toggle('active', p === 'recipes');
  navSI.classList.toggle('active', p === 'stockintake');
  navSales.classList.toggle('active', p === 'sales');
  navSet.classList.toggle('active', p === 'settings');
  navMsg.classList.toggle('active', p === 'messages');
  navMore.classList.toggle('active', p === 'messages' || p === 'settings' || p === 'account');
  fab.classList.add('hidden');
  svBtn.classList.toggle('hidden', !(p === 'inventory' && isDirty));
  applyUIPermissions();
}

navInv.addEventListener('click', () => switchPage('inventory'));
navRec.addEventListener('click', () => switchPage('recipes'));
navSI.addEventListener('click', () => switchPage('stockintake'));
navSales.addEventListener('click', () => switchPage('sales'));
navMsg.addEventListener('click', () => switchPage('messages'));
navSet.addEventListener('click', () => switchPage('settings'));

fab.addEventListener('click', () => {
  if (currentPage === 'inventory') {
    if (!can('inventory', 'add')) {
      toast('You do not have permission to add items.', true);
      return;
    }
    if (!state.categories.length) {
      toast('No categories loaded.', true);
      return;
    }
    document.getElementById('actionAddCategory').classList.toggle('hidden', !can('categories', 'add'));
    openModal(document.getElementById('actionSheetOverlay'));
  } else {
    if (!can('recipes', 'create')) {
      toast('You do not have permission to create recipes.', true);
      return;
    }
    openRecipeModal(null);
  }
});

document.getElementById('actionSheetCancel').addEventListener('click', () => {
  closeModal(document.getElementById('actionSheetOverlay'));
});

document.getElementById('actionAddItem').addEventListener('click', () => {
  closeModal(document.getElementById('actionSheetOverlay'));
  if (!state.categories.length) {
    toast('No categories loaded.', true);
    return;
  }
  openItemPage('add');
});

document.getElementById('actionAddCategory').addEventListener('click', () => {
  closeModal(document.getElementById('actionSheetOverlay'));
  openCatDialog('add');
});

window.pgInv = pgInv;
window.pgRec = pgRec;
window.pgSet = pgSet;
window.pgSI = pgSI;
window.pgSales = pgSales;
window.pgItem = pgItem;
window.navInv = navInv;
window.navRec = navRec;
window.navSet = navSet;
window.navSI = navSI;
window.navSales = navSales;
window.pgMsg = pgMsg;
window.pgAcc = pgAcc;
window.navMsg = navMsg;
window.navMore = navMore;
window.fab = fab;
window.fabLbl = fabLbl;
window.svBtn = svBtn;
window.switchPage = switchPage;
window.showPageRaw = showPageRaw;
window.applyUIPermissions = applyUIPermissions;