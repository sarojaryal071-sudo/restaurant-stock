'use strict';

// Uploads and imports can wait for a sleeping server: a longer, separate limit.
const UPLOAD_TIMEOUT_MS = 60000;

// 401: SESSION_EXPIRED signs out with the inactivity message; anything else is the usual logout.
async function apiHandleUnauthorized(res) {
  let code = null;
  try { const d = await res.json(); code = d && d.code; } catch (e) { /* no body */ }
  if (!authToken) return;   // already signed out: no loop
  if (code === 'ONBOARDING_NOT_APPROVED' && window.Onboarding) { window.Onboarding.showStatus(); return; }   // not approved yet: show the status, do not sign out
  if (code === 'SESSION_EXPIRED' && typeof handleSessionExpired === 'function') { handleSessionExpired(); return; }
  clearAuth();
  showLogin();
}

async function apiCall(method, path, body = null, responseType = 'json', timeoutMs = REQUEST_TIMEOUT_MS, background = false) {
  if (!API_BASE) throw new Error('API_BASE is not configured.');
  // The session token travels in the Authorization header, never in the URL (URLs end up in logs, history and Referer).
  const url = API_BASE + path;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const opts = { method, signal: ctrl.signal, headers: {} };
  if (authToken) opts.headers['Authorization'] = 'Bearer ' + authToken;
  // Timer-driven polls say so, and the server then does not extend the session.
  if (background) opts.headers['X-Background'] = '1';
  if (body) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  } else if (method === 'POST' && authToken) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = '{}';
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    clearTimeout(t);
    if (e.name === 'AbortError') throw new Error('Request timed out');
    throw new Error('Network error — unable to reach server.');
  }
  clearTimeout(t);
  if (res.status === 401 || res.status === 403) {
    await apiHandleUnauthorized(res);
    throw new Error('Session expired. Please log in again.');
  }
  if (!res.ok) {
    // The backend still sends a structured { ok:false, code, error } body
    // on an unexpected-error (e.g. HTTP 500) response - read it instead
    // of discarding it, so a real backend message reaches the user
    // rather than always falling back to the generic HTTP-status text.
    let data = null;
    try { data = await res.json(); } catch (e) { /* body wasn't JSON - fall through */ }
    if (data && data.error) {
      const e = new Error(data.error);
      e.code = data.code || null;
      throw e;
    }
    throw new Error('Server error (HTTP ' + res.status + ')');
  }
  if (responseType === 'blob') return await res.blob();
  if (responseType === 'text') return await res.text();
  let data;
  try { data = await res.json(); } catch (e) { throw new Error('Unexpected response from server.'); }
  if (data && data.ok === false) {
    if (data.code === 'UNAUTHORIZED') {
      clearAuth();
      showLogin();
      throw new Error(data.error || 'Session expired.');
    }
    const e = new Error(data.error || 'Request failed');
    e.code = data.code || null;
    throw e;
  }
  return data && data.data !== undefined ? data.data : data;
}

// options.retryOnce: repeat the request one time after an abort/network failure (only for read-only calls).
async function apiUpload(path, formData, options = {}) {
  try {
    return await apiUploadOnce(path, formData);
  } catch (e) {
    if (options.retryOnce && e && e.transient) return apiUploadOnce(path, formData);
    throw e;
  }
}

async function apiUploadOnce(path, formData) {
  if (!API_BASE) throw new Error('API_BASE is not configured.');
  const url = API_BASE + path;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
  try {
    let res;
    try {
      res = await fetch(url, { method: 'POST', signal: ctrl.signal, body: formData, headers: authToken ? { Authorization: 'Bearer ' + authToken } : {} });
    } catch (fe) {
      const err = new Error(fe.name === 'AbortError' ? 'The server did not answer in time.' : 'Could not reach the server.');
      err.transient = true;
      throw err;
    }
    clearTimeout(t);
    if (res.status === 401 || res.status === 403) {
      await apiHandleUnauthorized(res);
      throw new Error('Session expired. Please log in again.');
    }
    if (!res.ok) throw new Error('Server error (HTTP ' + res.status + ')');
    let data = await res.json();
    if (data && data.ok === false) {
      if (data.code === 'UNAUTHORIZED') {
        clearAuth();
        showLogin();
        throw new Error(data.error || 'Session expired.');
      }
      const e = new Error(data.error || 'Request failed');
      e.code = data.code || null;
      throw e;
    }
    return data && data.data !== undefined ? data.data : data;
  } catch (e) {
    clearTimeout(t);
    throw e;
  }
}

const api = {
  health: () => apiCall('GET', '/health'),
  login: (username, pin, code) => apiCall('POST', '/login', code ? { username, pin, code } : { username, pin }),
  logout: () => apiCall('POST', '/logout', {}),
  loadStock: () => apiCall('GET', '/?action=loadStock'),
  confirmSalesNames: (confirmations) => apiCall('POST', '/pos/sales/import/confirm-names', { confirmations }),
  listServingUnits: () => apiCall('GET', '/serving-units'),
  createServingUnit: (b) => apiCall('POST', '/serving-units', b),
  updateServingUnit: (id, b) => apiCall('PUT', '/serving-units/' + id, b),
  deleteServingUnit: (id) => apiCall('DELETE', '/serving-units/' + id, {}),
  loadStockBackground: () => apiCall('GET', '/?action=loadStock', null, 'json', REQUEST_TIMEOUT_MS, true),
  saveStock: (updates) => apiCall('POST', '/', { action: 'saveStock', updates }),
  addCustomItem: (categoryId, name, quantity, extra) => apiCall('POST', '/', { action: 'addCustomItem', categoryId, name, quantity, ...(extra || {}) }),
  updateItem: (itemId, data) => apiCall('POST', '/', { action: 'updateItem', itemId, ...data }),
  deleteItem: (itemId) => apiCall('POST', '/', { action: 'deleteItem', itemId }),
  restoreItem: (itemId) => apiCall('POST', '/', { action: 'restoreItem', itemId }),
  addCategory: (name, taxRateId) => apiCall('POST', '/', { action: 'addCategory', name, taxRateId }),
  updateCategory: (categoryId, name, taxRateId) => apiCall('POST', '/', { action: 'updateCategory', categoryId, name, taxRateId }),
  deleteCategory: (categoryId) => apiCall('POST', '/', { action: 'deleteCategory', categoryId }),
  restoreCategory: (categoryId) => apiCall('POST', '/', { action: 'restoreCategory', categoryId }),
  listRecipes: () => apiCall('GET', '/?action=listRecipes'),
  getRecipe: (recipeId) => apiCall('GET', '/?action=getRecipe&recipeId=' + encodeURIComponent(recipeId)),
  listRecipeCategories: () => apiCall('GET', '/?action=listRecipeCategories'),
  createRecipeCategory: (name) => apiCall('POST', '/', { action: 'createRecipeCategory', name }),
  renameRecipeCategory: (categoryId, name) => apiCall('POST', '/', { action: 'renameRecipeCategory', categoryId, name }),
  deleteRecipeCategory: (categoryId) => apiCall('POST', '/', { action: 'deleteRecipeCategory', categoryId }),
  makePrepBatch: (id, batches, madeAmount) => apiCall('POST', `/recipes/${id}/batch`, { batches, madeAmount }),
  listPrepBatches: (id) => apiCall('GET', `/recipes/${id}/batches?pageSize=5`),
  reversePrepBatch: (id) => apiCall('POST', `/prep-batches/${id}/reverse`, {}),
  createRecipe: (data) => apiCall('POST', '/', { action: 'createRecipe', ...data }),
  updateRecipe: (recipeId, data) => apiCall('POST', '/', { action: 'updateRecipe', recipeId, ...data }),
  deleteRecipe: (recipeId) => apiCall('POST', '/', { action: 'deleteRecipe', recipeId }),
  recordSale: (recipeId, quantity) => apiCall('POST', '/', { action: 'recordSale', recipeId, quantity }),
  getRecipeCost: (recipeId) => apiCall('GET', '/?action=getRecipeCost&recipeId=' + encodeURIComponent(recipeId)),
  saveRecipeCosting: (recipeId, data) => apiCall('POST', '/', { action: 'saveRecipeCosting', recipeId, ...data }),
  setIngredientCost: (recipeId, ingredientId, manualCost) => apiCall('POST', '/', { action: 'setIngredientCost', recipeId, ingredientId, manualCost }),
  getConfig: () => apiCall('GET', '/?action=getConfig'),
  getInventoryConfig: () => apiCall('GET', '/config'),
  exportInventory: () => apiCall('GET', '/?action=exportInventory', null, 'blob'),
  resetStock: () => apiCall('POST', '/', { action: 'resetStock' }),
  getSettings: () => apiCall('GET', '/settings'),
  updateSettings: (section, data) => apiCall('PATCH', `/settings/${section}`, data),
  getPermissions: () => apiCall('GET', '/permissions'),
  connectPos: (provider) => apiCall('POST', '/pos/connect', { provider }),
  disconnectPos: () => apiCall('POST', '/pos/disconnect'),
  syncPos: () => apiCall('POST', '/pos/sync'),
  getPosSales: (period, start, end) => {
    let q = '/pos/sales?period=' + encodeURIComponent(period || 'today');
    if (period === 'custom' && start && end) {
      q += '&start=' + encodeURIComponent(start) + '&end=' + encodeURIComponent(end);
    }
    return apiCall('GET', q);
  },
  getStockIntake: (start, end) => {
    let q = '/stock-intake';
    const params = [];
    if (start) params.push('start=' + encodeURIComponent(start));
    if (end) params.push('end=' + encodeURIComponent(end));
    if (params.length) q += '?' + params.join('&');
    return apiCall('GET', q);
  },
  createStockIntake: (items, purchaseDate) => apiCall('POST', '/stock-intake', purchaseDate ? { items, purchaseDate } : { items }),
  previewStockIntake: (itemId, packageId, quantityPurchased) => apiCall('POST', '/stock-intake/preview', { itemId, packageId, quantityPurchased }),
  updateStockIntake: (id, items, purchaseDate) => apiCall('PATCH', `/stock-intake/${id}`, purchaseDate ? { items, purchaseDate } : { items }),
  cancelStockIntake: (id) => apiCall('POST', `/stock-intake/${id}/cancel`, {}),
  getPackages: () => apiCall('GET', '/packages'),
  createPackage: (itemId, packageUnit, unitsPerPackage, sortOrder) => apiCall('POST', '/packages', { itemId, packageUnit, unitsPerPackage, sortOrder }),
  updatePackage: (id, data) => apiCall('PATCH', `/packages/${id}`, data),
  deletePackage: (id) => apiCall('DELETE', `/packages/${id}`),
  listTaxRates: () => apiCall('GET', '/tax-rates'),
  createTaxRate: (name, percent) => apiCall('POST', '/tax-rates', { name, percent }),
  updateTaxRate: (id, data) => apiCall('PATCH', `/tax-rates/${id}`, data),
  deleteTaxRate: (id) => apiCall('DELETE', `/tax-rates/${id}`),
  listPendingAllocations: () => apiCall('GET', '/?action=listPendingAllocations'),
  getPendingAllocationDetails: (allocationId) => apiCall('GET', '/?action=getPendingAllocationDetails&allocationId=' + encodeURIComponent(allocationId)),
  resolvePendingAllocation: (allocationId, mappings) => apiCall('POST', '/', { action: 'resolvePendingAllocation', allocationId, mappings }),
  listStaff: () => apiCall('GET', '/staff'),
  createStaff: (name, pin, roleId) => apiCall('POST', '/staff', { name, pin, roleId }),
  staffUsernamePreview: (name) => apiCall('GET', '/staff/username-preview?name=' + encodeURIComponent(name)),
  deleteStaff: (id) => apiCall('DELETE', `/staff/${id}`),
  staffHistory: (id) => apiCall('GET', `/staff/${id}/history`),
  listRoles: () => apiCall('GET', '/roles'),
  createRole: (name, copyFromRoleId) => apiCall('POST', '/roles', { name, copyFromRoleId }),
  renameRole: (id, name) => apiCall('PATCH', `/roles/${id}`, { name }),
  deleteRole: (id) => apiCall('DELETE', `/roles/${id}`),
  getRolePermissions: (id) => apiCall('GET', `/roles/${id}/permissions`),
  saveRolePermissions: (id, permissions) => apiCall('PUT', `/roles/${id}/permissions`, { permissions }),
  updateStaff: (id, data) => apiCall('PATCH', `/staff/${id}`, data),
        getSalesSummary: (qs) => apiCall('GET', '/pos/sales?' + qs),
        saveSalesMapping: (sourceProductName, itemId, recipeId) => {
          const payload = { sourceProductName };
          if (itemId) payload.itemId = itemId;
          if (recipeId) payload.recipeId = recipeId;
          return apiCall('POST', '/pos/sales/mappings', payload);
        },
        applySalesImport: (fileHash, periodStart, periodEnd, items, confirmDuplicate) => apiCall('POST', '/pos/sales/import/apply', { fileHash, periodStart, periodEnd, items, confirmDuplicate: confirmDuplicate === true }, 'json', UPLOAD_TIMEOUT_MS),
        getSalesImportHistory: () => apiCall('GET', '/pos/sales/import/history'),
        getSalesImportOverlaps: (from, to, probe) => apiCall('GET', `/pos/sales/import/overlaps?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` + (probe ? `&lineHash=${encodeURIComponent(probe.lineHash)}&fileHash=${encodeURIComponent(probe.fileHash || '')}&count=${probe.count}&totalQty=${probe.totalQty}` : '')),
        updateSalesImportPeriod: (id, from, to) => apiCall('POST', `/pos/sales/import/${id}/period`, { from, to }),
        cancelSalesImport: (id) => apiCall('POST', `/pos/sales/import/${id}/cancel`, {})};

window.apiCall = apiCall;
window.apiUpload = apiUpload;
window.UPLOAD_TIMEOUT_MS = UPLOAD_TIMEOUT_MS;
window.api = api;