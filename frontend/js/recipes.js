'use strict';

let recipeCatWarned = false;
function recipeCategoriesLoadFailed() {
  if (recipeCatWarned) return;
  recipeCatWarned = true;
  toast('Could not load recipe categories', true);
}

async function loadRecipes() {
  try {
    const [d, cats] = await Promise.all([
      api.listRecipes(),
      api.listRecipeCategories().catch(() => { recipeCategoriesLoadFailed(); return null; })
    ]);
    if (cats && Array.isArray(cats.categories)) recipeState.categories = cats.categories;
    recipeState.recipes = (d && Array.isArray(d.recipes)) ? d.recipes : (d && Array.isArray(d) ? d : []);
    renderRecipes();
    // Preload costing for every recipe as part of this same load, same
    // as auth.js's preloadWorkspace() does on login/session restore -
    // not awaited, so the Ingredients view above never waits on it.
    loadRecipeCostsFor(recipeState.recipes);
  } catch (e) {
    toast('Could not load recipes.', true);
  }
}

// Fetches getRecipeCost for each given recipe in parallel and caches the
// results in recipeState.costs, keyed by recipe id. This is the single
// place both entry points that populate recipeState.recipes (this file's
// loadRecipes, and auth.js's preloadWorkspace on login/session restore)
// trigger a costing preload from, so Cost data is initialized as part of
// the normal recipe lifecycle instead of a separate per-tab-click fetch.
// Failures are left uncached rather than surfaced - the Cost tab falls
// back to fetching that one recipe on demand if it's opened before this
// resolves (see fetchRecipeCostPane).
async function loadRecipeCostsFor(recipes) {
  const list = Array.isArray(recipes) ? recipes : [];
  await Promise.allSettled(list.map(async r => {
    try {
      recipeState.costs[r.id] = await api.getRecipeCost(r.id);
    } catch (e) { /* left uncached; on-demand fallback covers this */ }
  }));
}

function renderRecipes() {
  const root = document.getElementById('recipesRoot');
  root.innerHTML = '';
  const sorted = [...recipeState.recipes].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  sorted.forEach(r => {
    const card = renderRecipeCard(r);
    card.dataset.categoryId = r.categoryId || '';
    root.appendChild(card);
  });
  renderRecipeCategoryBar();
  document.getElementById('recipesEmptyHero').classList.toggle('show', recipeState.recipes.length === 0);
  applyRecipeSearch();
  if (typeof updateRecipesFab === 'function') updateRecipesFab();
}

function renderRecipeCard(r) {
  const card = document.createElement('div');
  card.className = 'cat-card';
  card.dataset.recipeId = r.id;
  card.dataset.recipeName = (r.name || '').toLowerCase();
  card.dataset.kind = r.kind === 'prep' ? 'prep' : 'drink';
  const h = document.createElement('button');
  h.className = 'cat-header';
  h.setAttribute('aria-expanded', 'false');
  const ic = (r.ingredients || []).length;
  h.innerHTML = `<div class="cat-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3h8l1 6a4 4 0 0 1-8 0L8 3z"/><path d="M12 13v5"/><path d="M8 21h8"/></svg></div><div class="cat-title-wrap"><div class="cat-name">${escapeHtml(r.name || 'Unnamed')}${r.kind === 'prep' ? ' <span class="status-chip">Prep</span>' : ''}</div><div class="cat-count"><b>${ic}</b> ingredient${ic === 1 ? '' : 's'}</div></div><svg class="cat-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>`;
  h.addEventListener('click', () => {
    const searching = !!document.getElementById('recipeSearchInput').value.trim();
    accordionToggle(document.getElementById('recipesRoot'), card, h, !card.classList.contains('expanded'), { multi: searching });
    if (typeof updateRecipesFab === 'function') updateRecipesFab();
  });
  const body = document.createElement('div');
  body.className = 'cat-body';
  const bi = document.createElement('div');
  bi.className = 'cat-body-inner';

  let dh = '';
  if (r.glass) dh += `<div class="recipe-detail"><strong>Glass</strong><br>${escapeHtml(r.glass)}</div>`;
  if (r.method) dh += `<div class="recipe-detail"><strong>Method</strong><br>${escapeHtml(r.method).replace(/\n/g, '<br>')}</div>`;
  if (r.garnish) dh += `<div class="recipe-detail"><strong>Garnish</strong><br>${escapeHtml(r.garnish)}</div>`;
  if (r.ingredients && r.ingredients.length > 0) {
    dh += '<div class="recipe-detail"><strong>Ingredients</strong>';
    r.ingredients.forEach(ing => {
      const nm = ing.inventoryItemName || ing.customName || 'Unknown';
      dh += `<div class="ingredient-row"><span>${escapeHtml(nm)}</span> ${escapeHtml(ing.amount || '')} ${escapeHtml(ing.unit || '')}</div>`;
    });
    dh += '</div>';
  }
  if (r.kind === 'prep') dh += '<div class="prep-section" data-prep-id="' + escapeHtml(r.id) + '"></div>';
  const editAllowed = can('recipes', 'edit');
  const deleteAllowed = can('recipes', 'delete');
  if (editAllowed || deleteAllowed) {
    dh += '<div class="recipe-card-actions">';
    if (editAllowed) dh += '<button class="btn btn-gold btn-small edit-recipe-btn">Edit</button>';
    if (deleteAllowed) dh += '<button class="btn btn-danger btn-small delete-recipe-btn">Delete</button>';
    dh += '</div>';
  }

  // [Ingredients] [Cost] tabs. The Ingredients pane above is completely
  // unchanged; Cost is a sibling pane, lazy-loaded on first open.
  bi.innerHTML = `
    <div class="segmented-control recipe-tab-control">
      <button type="button" class="segmented-btn active" data-tab="ingredients">Ingredients</button>
      <button type="button" class="segmented-btn" data-tab="cost">Cost</button>
    </div>
    <div class="recipe-tab-pane" data-pane="ingredients">${dh}</div>
    <div class="recipe-tab-pane" data-pane="cost" hidden></div>
  `;
  body.appendChild(bi);
  const prepHost = bi.querySelector('.prep-section');
  if (prepHost && typeof renderPrepSection === 'function') renderPrepSection(prepHost, r);
  bi.querySelector('.edit-recipe-btn')?.addEventListener('click', ev => { ev.stopPropagation(); openRecipeModal(r); });
  bi.querySelector('.delete-recipe-btn')?.addEventListener('click', ev => { ev.stopPropagation(); delRecipe(r); });

  const tabBtns = bi.querySelectorAll('.recipe-tab-control .segmented-btn');
  const ingPane = bi.querySelector('.recipe-tab-pane[data-pane="ingredients"]');
  const costPane = bi.querySelector('.recipe-tab-pane[data-pane="cost"]');

  // Costing data is preloaded as part of the normal recipe load lifecycle
  // (see loadRecipeCostsFor) rather than fetched when the tab is opened.
  // If it's already in recipeState.costs, render it now so the pane is
  // ready before the user ever clicks "Cost" - the click handler below
  // only has to fall back to an on-demand fetch on a cache miss (e.g. a
  // recipe created after the preload ran, or a slow/failed preload).
  if (recipeState.costs[r.id]) {
    renderRecipeCostPane(costPane, r.id, recipeState.costs[r.id]);
  }

  tabBtns.forEach(btn => {
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      tabBtns.forEach(b => b.classList.toggle('active', b === btn));
      const tab = btn.dataset.tab;
      ingPane.hidden = tab !== 'ingredients';
      costPane.hidden = tab !== 'cost';
      if (tab === 'cost' && !costPane.dataset.rendered) {
        fetchRecipeCostPane(r.id, costPane);
      }
      if (typeof updateRecipesFab === 'function') updateRecipesFab();
    });
  });

  card.appendChild(h);
  card.appendChild(body);
  return card;
}

// -------------------------------------------------------------------
// Recipe Cost tab
// -------------------------------------------------------------------
// Costing data lives in recipeState.costs (recipe id -> last-loaded
// getRecipeCost() response) - the same state object/lifecycle Recipe
// ingredients already use (recipeState.recipes), populated by
// loadRecipeCostsFor() as part of the normal recipe-load flow rather
// than a separate cache fetched only when the Cost tab is opened.

function fmtMoney(n) {
  return Money.format(n);
}

function fmtPercent(fraction) {
  return (fraction === null || fraction === undefined || isNaN(fraction)) ? '—' : (fraction * 100).toFixed(1) + '%';
}

const ING_STATUS_LABEL = {
  missing_cost: 'Cost not set',
  not_convertible: 'Needs item Volume set',
  invalid_amount: 'Invalid amount'
};

// Formats the "25.00 / 70 cl" (in the restaurant's currency) (or "25.00 / bottle") cost-basis text
// from the already-fetched, already-computed fields getRecipeCost
// returns per ingredient - no extra request, no recomputation.
function ingredientBasisText(ing) {
  if (ing.purchaseCost === null || ing.purchaseCost === undefined) return '';
  const priceStr = fmtMoney(ing.purchaseCost);
  const recipeUnitNorm = String(ing.unit || '').trim().toLowerCase();
  const itemUnitNorm = String(ing.itemUnit || '').trim().toLowerCase();
  if (recipeUnitNorm && itemUnitNorm && recipeUnitNorm === itemUnitNorm) {
    return `${priceStr} / ${ing.itemUnit}`;
  }
  if (ing.itemVolume !== null && ing.itemVolume !== undefined && ing.itemVolumeUnit) {
    return `${priceStr} / ${ing.itemVolume} ${ing.itemVolumeUnit}`;
  }
  return '';
}

// On-demand fallback fetch: only reached when a recipe's cost wasn't
// already preloaded (recipeState.costs cache miss) - e.g. a recipe
// created after the initial load, or the background preload hasn't
// resolved yet. Normal tab switches never reach this.
async function fetchRecipeCostPane(recipeId, paneEl) {
  paneEl.innerHTML = '<div class="recipe-cost-loading">Loading…</div>';
  try {
    const data = await api.getRecipeCost(recipeId);
    recipeState.costs[recipeId] = data;
    renderRecipeCostPane(paneEl, recipeId, data);
  } catch (e) {
    paneEl.innerHTML = `<div class="recipe-cost-loading">${escapeHtml(e.message || 'Could not load costing.')}</div>`;
  }
}

// Re-fetches and re-renders one recipe's costing (used after an action
// that changes it outside of the Save Costing button, e.g. setting an
// item's purchase cost inline).
async function refreshRecipeCostPane(recipeId, paneEl) {
  try {
    const data = await api.getRecipeCost(recipeId);
    recipeState.costs[recipeId] = data;
    renderRecipeCostPane(paneEl, recipeId, data);
  } catch (e) {
    toast(e.message || 'Could not refresh costing.', true);
  }
}

function hasSavedCost(ing) {
  const v = ing.inventoryItemId ? ing.purchaseCost : ing.manualCost;
  return v !== null && v !== undefined;
}

// Content of one ingredient's cost slot. editing=false shows the "Edit cost" button for a saved cost, or the
// open "Set cost" editor when nothing is saved; editing=true shows the prefilled editor with Save / Cancel.
function costSlotHtml(ing, editing) {
  const saved = hasSavedCost(ing);
  if (saved && !editing) {
    return `<button type="button" class="btn btn-ghost btn-small ing-edit-cost-btn">Edit cost</button>`;
  }
  const linked = !!ing.inventoryItemId;
  const cur = saved ? Money.input(linked ? ing.purchaseCost : ing.manualCost) : '';
  let label, note = '';
  if (linked) {
    const vol = (ing.itemVolume !== null && ing.itemVolume !== undefined && ing.itemVolumeUnit) ? `${ing.itemVolume} ${ing.itemVolumeUnit}` : (ing.itemUnit || 'unit');
    label = (saved ? 'Purchase cost per ' : 'Set cost: purchase cost per ') + vol;
    note = `<span class="recipe-cost-edit-note">Changes this item's cost in Inventory and in every recipe that uses it.</span>`;
  } else {
    const q = `${ing.amount ?? ''} ${ing.unit || ''}`.trim();
    label = (saved ? 'Cost for ' : 'Set cost: cost for ') + (q || 'this ingredient');
    note = `<span class="recipe-cost-edit-note">Entered for this recipe line only.</span>`;
  }
  const cancel = saved ? '<button type="button" class="btn btn-ghost btn-small ing-cost-cancel">Cancel</button>' : '';
  const remove = (saved && !linked) ? '<button type="button" class="btn btn-ghost btn-small ing-cost-remove">Remove cost</button>' : '';
  return `<div class="recipe-cost-editor"><label class="field-label">${escapeHtml(label)}</label><div class="recipe-cost-set-cost"><div class="field-input-group has-prefix"><span class="field-affix">${escapeHtml(Money.symbol())}</span><input type="number" inputmode="decimal" min="0" step="${Money.step()}" class="field-input ing-cost-input" placeholder="${Money.placeholder()}" value="${cur}"></div><button type="button" class="btn btn-gold btn-small ing-cost-save">Save</button>${cancel}${remove}</div>${note}</div>`;
}

function renderRecipeCostPane(paneEl, recipeId, data) {
  const editAllowed = can('recipes', 'edit');
  const itemEditAllowed = can('inventory', 'edit');

  // The server returns ingredients in no fixed order, and a saved cost can change it. Keep the order the user first saw so
  // rows never jump after a save.
  window.__ingOrder = window.__ingOrder || {};
  const ord = window.__ingOrder[recipeId] = window.__ingOrder[recipeId] || [];
  (data.ingredients || []).forEach(i => { if (!ord.includes(i.id)) ord.push(i.id); });
  const stable = [...(data.ingredients || [])].sort((x, y) => ord.indexOf(x.id) - ord.indexOf(y.id));
  let ingHtml = '<div class="recipe-detail recipe-cost-section"><strong>Ingredient Cost</strong><div class="recipe-cost-ing-list">';
  stable.forEach(ing => {
    const isCustom = !ing.inventoryItemId;
    const basis = ing.status === 'ok' ? ingredientBasisText(ing) : '';

    // Row + its optional inline "set cost" editor are grouped in one
    // container so the editor visually belongs to this ingredient, not
    // a stray row between it and the next one.
    ingHtml += '<div class="recipe-cost-ing-item">';
    ingHtml += '<div class="recipe-cost-ing-row" data-ing-id="' + escapeHtml(ing.id) + '">';
    ingHtml += '<div class="recipe-cost-ing-info">';
    ingHtml += `<span><span class="recipe-cost-ing-name">${escapeHtml(ing.name || 'Unknown')}</span> <span class="recipe-cost-ing-qty">${escapeHtml(ing.amount ?? '')} ${escapeHtml(ing.unit || '')}</span></span>`;
    if (basis) ingHtml += `<span class="recipe-cost-ing-basis">${escapeHtml(basis)}</span>`;
    ingHtml += '</div>';
    ingHtml += '<div class="recipe-cost-ing-right">';
    if (ing.status === 'ok') {
      ingHtml += `<span class="recipe-cost-ing-value">${fmtMoney(ing.cost)}</span>`;
    } else if (ing.status !== 'not_linked') {
      const label = ING_STATUS_LABEL[ing.status] || 'Unavailable';
      ingHtml += `<span class="recipe-cost-badge recipe-cost-badge-warning">${escapeHtml(label)}</span>`;
    }
    // "Not in inventory" is informational, not a warning - shown
    // whenever the ingredient is custom/unlinked, whether or not a
    // manual cost has been entered for it yet.
    if (isCustom) {
      ingHtml += `<span class="recipe-cost-badge recipe-cost-badge-neutral">Not in inventory</span>`;
    }
    ingHtml += '</div></div>';

    // Three states per ingredient: no cost yet (editor open, "Set cost"), saved (read-only + "Edit cost"
    // when this user may change it), editing (the same slot, swapped in place by the click handlers).
    const canEditCost = ing.isPrep ? false : isCustom ? editAllowed : (itemEditAllowed && !!ing.inventoryItemId);
    if (ing.isPrep) {
      ingHtml += '<div class="recipe-cost-edit-note recipe-cost-prep-note">Made in house. Its cost comes from the prep\'s own ingredients.</div>';
    }
    if (canEditCost) {
      ingHtml += `<div class="recipe-cost-edit-slot" data-ingredient-id="${escapeHtml(ing.id)}">${costSlotHtml(ing, false)}</div>`;
    }
    ingHtml += '</div>';
  });
  ingHtml += `</div><div class="recipe-cost-total-row"><span>Ingredient Cost</span><span>${fmtMoney(data.ingredientCost)}</span></div></div>`;

  let otherHtml = '<div class="recipe-detail recipe-cost-section"><strong>Other Costs</strong><div class="recipe-cost-field-grid">';
  otherHtml += costFieldHtml('Wastage', 'wastage', data.wastageCost, editAllowed, Money.symbol(), 'prefix', Money.decimals());
  otherHtml += costFieldHtml('Garnish', 'garnish', data.garnishCost, editAllowed, Money.symbol(), 'prefix', Money.decimals());
  otherHtml += costFieldHtml('Other', 'other', data.otherCost, editAllowed, Money.symbol(), 'prefix', Money.decimals());
  otherHtml += `</div><div class="recipe-cost-total-row"><span>Other Costs</span><span class="recipe-cost-other-total">${fmtMoney(data.otherCostsTotal)}</span></div></div>`;

  const totalHtml = `<div class="recipe-cost-grand-total"><span class="recipe-cost-grand-total-label">Total Cost</span><span class="recipe-cost-grand-total-value recipe-cost-total-value">${fmtMoney(data.totalCost)}</span></div>`;

  const targetMarginPct = data.targetMargin !== null && data.targetMargin !== undefined ? (data.targetMargin * 100) : '';
  let pricingHtml = '<div class="recipe-detail recipe-cost-section"><strong>Pricing</strong><div class="recipe-cost-field-grid">';
  pricingHtml += costFieldHtml('Target Margin', 'targetMargin', targetMarginPct, editAllowed, '%', 'suffix', 1);
  pricingHtml += costFieldHtml('Selling Price', 'sellingPrice', data.sellingPrice, editAllowed, Money.symbol(), 'prefix', Money.decimals());
  pricingHtml += vatFieldHtml(data);
  pricingHtml += '</div><div class="recipe-cost-readout-grid">';
  pricingHtml += `<div class="recipe-cost-readout"><span class="field-label">Customer Price</span><span class="recipe-cost-customer-price recipe-cost-readout-value">${fmtMoney(data.customerPrice)}</span></div>`;
  pricingHtml += `<div class="recipe-cost-readout"><span class="field-label">Gross Profit</span><span class="recipe-cost-gross-profit recipe-cost-readout-value">${fmtMoney(data.grossProfit)}</span></div>`;
  pricingHtml += `<div class="recipe-cost-readout"><span class="field-label">Gross Margin</span><span class="recipe-cost-gross-margin recipe-cost-readout-value">${fmtPercent(data.grossMargin)}</span></div>`;
  pricingHtml += '</div></div>';

  const saveHtml = editAllowed
    ? '<div class="recipe-card-actions"><button type="button" class="btn btn-gold btn-small recipe-cost-save-btn">Save Costing</button></div>'
    : '';

  paneEl.innerHTML = ingHtml + otherHtml + totalHtml + pricingHtml + saveHtml;
  paneEl.dataset.ingredientCost = String(data.ingredientCost || 0);
  paneEl.dataset.vatPercent = String(data.vatPercent || 0);
  paneEl.dataset.rendered = '1';

  wireRecipeCostPaneEvents(paneEl, recipeId);
}

// Builds one labeled field: an editable .field-input with a currency/
// percent affix when the user can edit it, or a plain read-only value
// otherwise (matching .field-input:disabled's muted, non-interactive
// look without being an actual disabled input).
function costFieldHtml(label, key, value, editable, affix, affixSide, decimals) {
  let displayVal = (value === null || value === undefined || value === '') ? '' : value;
  const isMoney = affix === Money.symbol();
  if (editable && isMoney && displayVal !== '' && !isNaN(Number(displayVal))) displayVal = Number(displayVal).toFixed(decimals);
  if (!editable) {
    const shown = displayVal === '' ? '—' : Number(displayVal).toFixed(decimals);
    const text = displayVal === '' ? '—' : (affixSide === 'prefix' ? affix + shown : shown + affix);
    return `<div class="recipe-cost-field"><span class="field-label">${escapeHtml(label)}</span><span class="recipe-cost-readout-value">${escapeHtml(text)}</span></div>`;
  }
  const affixHtml = `<span class="field-affix">${escapeHtml(affix)}</span>`;
  const inputHtml = `<input type="number" min="0" step="${isMoney ? Money.step() : '0.01'}" class="field-input recipe-cost-input" data-key="${key}" value="${escapeHtml(displayVal)}">`;
  const inner = affixSide === 'prefix' ? affixHtml + inputHtml : inputHtml + affixHtml;
  return `<div class="recipe-cost-field"><label class="field-label">${escapeHtml(label)}</label><div class="field-input-group has-${affixSide}">${inner}</div></div>`;
}

// VAT is always read-only: it is derived server-side from the tax
// rates on the categories of this recipe's inventory-item ingredients
// (highest wins), never typed in directly. Shows which rate it came
// from, or which categories still need one chosen when there is no
// rate to derive from yet (falling back to the last-saved value).
function vatFieldHtml(data) {
  const value = data.vatPercent;
  const shown = (value === null || value === undefined || value === '') ? '—' : Number(value).toFixed(1) + '%';
  let note = '';
  if (data.vatSource === 'category' && data.vatRateName) {
    note = `From ${data.vatRateName}`;
  } else if (data.vatSource === 'stored' && data.vatMissingCategories && data.vatMissingCategories.length > 0) {
    note = data.vatMissingCategories.length === 1
      ? `Choose a tax rate on category ${data.vatMissingCategories[0]}`
      : `Choose a tax rate on categories ${data.vatMissingCategories.join(', ')}`;
  }
  const noteHtml = note ? `<span class="recipe-cost-vat-note">${escapeHtml(note)}</span>` : '';
  return `<div class="recipe-cost-field"><span class="field-label">VAT</span><span class="recipe-cost-readout-value">${escapeHtml(shown)}</span>${noteHtml}</div>`;
}

function wireRecipeCostPaneEvents(paneEl, recipeId) {
  const ingredientCost = parseFloat(paneEl.dataset.ingredientCost) || 0;
  // VAT is read-only (derived server-side), so there is no input to read
  // it back from - the value from the last render is used as-is for any
  // live recalculation triggered by the other fields.
  const vatPercent = parseFloat(paneEl.dataset.vatPercent) || 0;

  function fieldVal(key) {
    const el = paneEl.querySelector(`.recipe-cost-input[data-key="${key}"]`);
    if (!el) return null;
    const v = parseFloat(el.value);
    return isNaN(v) ? null : v;
  }
  function setFieldVal(key, v) {
    const el = paneEl.querySelector(`.recipe-cost-input[data-key="${key}"]`);
    if (el) el.value = v;
  }

  function currentTotalCost() {
    const wastage = fieldVal('wastage') || 0;
    const garnish = fieldVal('garnish') || 0;
    const other = fieldVal('other') || 0;
    const otherTotal = wastage + garnish + other;
    return ingredientCost + otherTotal;
  }

  // Recompute Other Costs total + Total Cost display, and (per the
  // locked pricing rule) Gross Profit/Margin/Customer Price from
  // whatever Selling Price is currently in the field — Selling Price
  // and Target Margin are never touched by a cost change.
  function recalcFromCosts() {
    const wastage = fieldVal('wastage') || 0;
    const garnish = fieldVal('garnish') || 0;
    const other = fieldVal('other') || 0;
    const otherTotal = wastage + garnish + other;
    const totalCost = ingredientCost + otherTotal;
    const otherTotalEl = paneEl.querySelector('.recipe-cost-other-total');
    if (otherTotalEl) otherTotalEl.textContent = fmtMoney(otherTotal);
    const totalEl = paneEl.querySelector('.recipe-cost-total-value');
    if (totalEl) totalEl.textContent = fmtMoney(totalCost);
    recalcDerivedFromSellingPrice(totalCost);
  }

  // Gross Profit/Margin/Customer Price from the Selling Price field as-is.
  function recalcDerivedFromSellingPrice(totalCost) {
    const sellingPrice = fieldVal('sellingPrice');
    const gpEl = paneEl.querySelector('.recipe-cost-gross-profit');
    const gmEl = paneEl.querySelector('.recipe-cost-gross-margin');
    const cpEl = paneEl.querySelector('.recipe-cost-customer-price');
    if (sellingPrice === null) {
      if (gpEl) gpEl.textContent = '—';
      if (gmEl) gmEl.textContent = '—';
      if (cpEl) cpEl.textContent = '—';
      return;
    }
    const grossProfit = sellingPrice - totalCost;
    const grossMargin = sellingPrice > 0 ? grossProfit / sellingPrice : null;
    const customerPrice = sellingPrice * (1 + vatPercent / 100);
    if (gpEl) gpEl.textContent = fmtMoney(grossProfit);
    if (gmEl) gmEl.textContent = fmtPercent(grossMargin);
    if (cpEl) cpEl.textContent = fmtMoney(customerPrice);
  }

  paneEl.querySelectorAll('.recipe-cost-input[data-key="wastage"], .recipe-cost-input[data-key="garnish"], .recipe-cost-input[data-key="other"]').forEach(el => {
    el.addEventListener('input', recalcFromCosts);
  });

  const sellingPriceEl = paneEl.querySelector('.recipe-cost-input[data-key="sellingPrice"]');
  if (sellingPriceEl) {
    // Direct Selling Price edit: recompute Gross Profit/Margin/Customer
    // Price only. Target Margin is never changed/cleared/recalculated.
    sellingPriceEl.addEventListener('input', () => recalcDerivedFromSellingPrice(currentTotalCost()));
  }

  const targetMarginEl = paneEl.querySelector('.recipe-cost-input[data-key="targetMargin"]');
  if (targetMarginEl) {
    // Explicit Target Margin edit: compute Selling Price = Total Cost /
    // (1 - Target Margin) and write it in via a plain .value assignment
    // (does not fire 'input', so it cannot re-trigger the Selling Price
    // handler above — this is what keeps the two fields from looping).
    // Then recompute Gross Profit/Margin/Customer Price from that.
    targetMarginEl.addEventListener('input', () => {
      const pct = fieldVal('targetMargin');
      const totalCost = currentTotalCost();
      if (pct === null || pct < 0 || pct >= 100) {
        // Invalid/undefined margin — leave Selling Price untouched, just
        // clear the derived outputs to avoid showing a stale/wrong value.
        recalcDerivedFromSellingPrice(totalCost);
        return;
      }
      const sellingPrice = totalCost / (1 - pct / 100);
      setFieldVal('sellingPrice', sellingPrice.toFixed(Money.decimals()));
      recalcDerivedFromSellingPrice(totalCost);
    });
  }

  // Money inputs on this screen show two decimals once the user leaves the field.
  const fmt2 = (el) => { const v = parseFloat(el.value); if (!isNaN(v) && v >= 0) el.value = v.toFixed(Money.decimals()); };
  paneEl.querySelectorAll('.recipe-cost-input').forEach(el => {
    if (el.dataset.key !== 'targetMargin') el.addEventListener('blur', () => fmt2(el));
  });

  // Per-ingredient cost editing. One handler set per slot; the slot is swapped in place so the list does not shift.
  const ingOf = (id) => ((recipeState.costs[recipeId] || {}).ingredients || []).find(i => i.id === id);
  paneEl.querySelectorAll('.recipe-cost-edit-slot').forEach(slot => {
    const ing = ingOf(slot.dataset.ingredientId);
    if (!ing) return;
    const show = (editing) => { slot.innerHTML = costSlotHtml(ing, editing); bind(); if (editing) focusInput(); };
    const focusInput = () => { const i = slot.querySelector('.ing-cost-input'); if (i) { i.focus(); i.select(); } };
    const busy = (on) => slot.querySelectorAll('button, input').forEach(el => { el.disabled = on; });
    async function save(remove) {
      const input = slot.querySelector('.ing-cost-input');
      const saveBtn = slot.querySelector('.ing-cost-save');
      let val = null;
      if (!remove) {
        val = parseFloat(input.value);
        if (isNaN(val) || val < 0) { toast('Enter a valid, non-negative cost.', true); input.focus(); return; }
      }
      const label = saveBtn.textContent;
      busy(true); saveBtn.textContent = 'Saving…';
      try {
        if (ing.inventoryItemId) {
          const item = findItemById(ing.inventoryItemId);
          if (!item) throw new Error('Item not found.');
          // Full current field set plus purchaseCost: updateItem clears volume/salesVolume when they are omitted,
          // so a partial {itemId, purchaseCost} call would silently wipe them.
          await api.updateItem(ing.inventoryItemId, {
            name: item.name, categoryId: item.categoryId, unit: item.unit, volume: item.volume, volumeUnit: item.volumeUnit,
            salesVolume: item.salesVolume, salesVolumeUnit: item.salesVolumeUnit, servingName: item.servingName, purchaseCost: val
          });
          for (const cat of state.categories) { const it = cat.items.find(i => i.id === ing.inventoryItemId); if (it) it.purchaseCost = val; }
          invalidateOtherRecipeCosts(recipeId);
          toast('Item cost saved.');
        } else {
          await api.setIngredientCost(recipeId, ing.id, val);
          toast(remove ? 'Cost removed.' : 'Cost saved.');
        }
        await refreshRecipeCostPane(recipeId, paneEl);
      } catch (e) {
        toast(e.message || 'Failed to save cost.', true);   // the editor stays open
        if (slot.isConnected) { busy(false); saveBtn.textContent = label; }
      }
    }
    function bind() {
      slot.querySelector('.ing-edit-cost-btn')?.addEventListener('click', () => show(true));
      slot.querySelector('.ing-cost-cancel')?.addEventListener('click', () => show(false));
      slot.querySelector('.ing-cost-save')?.addEventListener('click', () => save(false));
      slot.querySelector('.ing-cost-remove')?.addEventListener('click', () => save(true));
      const input = slot.querySelector('.ing-cost-input');
      if (input) {
        input.addEventListener('blur', () => fmt2(input));
        input.addEventListener('keydown', ev => {
          if (ev.key === 'Enter') { ev.preventDefault(); save(false); }
          else if (ev.key === 'Escape' && hasSavedCost(ing)) { ev.preventDefault(); ev.stopPropagation(); show(false); }
        });
      }
    }
    bind();
  });

  const saveBtn = paneEl.querySelector('.recipe-cost-save-btn');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const targetMarginPct = fieldVal('targetMargin');
      // vatPercent is deliberately not sent - the server derives it from
      // the ingredients' category tax rates and ignores any client value.
      const payload = {
        wastageCost: fieldVal('wastage') || 0,
        garnishCost: fieldVal('garnish') || 0,
        otherCost: fieldVal('other') || 0,
        targetMargin: targetMarginPct === null ? null : targetMarginPct / 100,
        sellingPrice: fieldVal('sellingPrice')
      };
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
      try {
        const data = await api.saveRecipeCosting(recipeId, payload);
        recipeState.costs[recipeId] = data;
        renderRecipeCostPane(paneEl, recipeId, data);
        toast('Costing saved.');
      } catch (e) {
        toast(e.message || 'Failed to save costing.', true);
      } finally {
        if (saveBtn.isConnected) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Costing';
        }
      }
    });
  }
}

// A shared inventory item's cost changed: other recipes' cached costing is stale. Drop it and re-render any
// that are showing their Cost tab; the rest refetch the next time their Cost tab opens.
function invalidateOtherRecipeCosts(exceptId) {
  Object.keys(recipeState.costs).forEach(id => { if (id !== exceptId) delete recipeState.costs[id]; });
  document.querySelectorAll('#recipesRoot .cat-card').forEach(card => {
    if (card.dataset.recipeId === exceptId) return;
    const pane = card.querySelector('.recipe-tab-pane[data-pane="cost"]');
    if (!pane) return;
    delete pane.dataset.rendered;
    if (!pane.hidden) fetchRecipeCostPane(card.dataset.recipeId, pane);
  });
}

// Finds an item's current full record (as loaded via loadStock) across
// all categories, used to build a non-destructive updateItem payload
// when saving purchase cost from the Cost tab.
function findItemById(itemId) {
  for (const cat of state.categories) {
    const it = cat.items.find(i => i.id === itemId);
    if (it) return { ...it, categoryId: cat.id };
  }
  return null;
}

const rsInput = document.getElementById('recipeSearchInput');
rsInput.addEventListener('input', applyRecipeSearch);

function applyRecipeSearch() {
  const q = rsInput.value.trim().toLowerCase();
  const root = document.getElementById('recipesRoot');
  let any = false;
  const f = recipeState.filter;
  root.querySelectorAll('.cat-card').forEach(card => {
    const nm = card.dataset.recipeName || '';
    const cid = card.dataset.categoryId || '';
    const isPrep = card.dataset.kind === 'prep';
    const inCat = f === 'all' || (f === 'preps' ? isPrep : (!isPrep && (f === 'none' ? !cid : cid === f)));
    const m = inCat && (!q || nm.includes(q));
    card.classList.toggle('is-empty-search', !m);
    if (m) any = true;
  });
  document.getElementById('recipeEmptyState').classList.toggle('show', !!(q || recipeState.filter !== 'all') && !any && recipeState.recipes.length > 0);
}

function delRecipe(r) {
  openConfirm(r.kind === 'prep' ? 'Delete Prep' : 'Delete Recipe', r.kind === 'prep' ? 'Delete "<b>' + escapeHtml(r.name) + '</b>"?<br>Its stock item is removed too. A prep that is used in a recipe or has batches cannot be deleted.' : 'Delete "<b>' + escapeHtml(r.name) + '</b>"?<br>This will only remove the recipe.<br>Your inventory stock will not be affected.', async () => {
    try {
      await api.deleteRecipe(r.id);
      recipeState.recipes = recipeState.recipes.filter(x => x.id !== r.id);
      delete recipeState.costs[r.id];
      renderRecipes();
      toast(r.kind === 'prep' ? 'Prep deleted.' : 'Recipe deleted.');
      if (r.kind === 'prep' && typeof window.refreshInventory === 'function') window.refreshInventory(false);
    } catch (e) {
      toast(e.message || 'Failed to delete recipe.', true);
    }
  }, 'Delete');
}

const rmo = document.getElementById('recipeModalOverlay');
const rmt = document.getElementById('recipeModalTitle');
const rn = document.getElementById('recipeName');
const rg = document.getElementById('recipeGlass');
const rm = document.getElementById('recipeMethod');
const rgr = document.getElementById('recipeGarnish');
const ril = document.getElementById('recipeIngredientsList');
const rmf = document.getElementById('recipeModalConfirm');

function prepItemsList(excludeItemId) {
  const out = [];
  state.categories.forEach(c => c.items.forEach(it => {
    if (it.prepRecipeId && it.id !== excludeItemId) out.push(it);
  }));
  return out;
}

function buildIngRow(ing = null) {
  const row = document.createElement('div');
  row.className = 'ingredient-editor-row';
  row.style.flexWrap = 'wrap';
  row.style.alignItems = 'flex-start';

  // ONE type dropdown replaces the old two buttons.
  const typeSel = document.createElement('select');
  typeSel.className = 'ing-type-select';
  typeSel.setAttribute('aria-label', 'Ingredient type');
  typeSel.style.flex = '1 1 100%';
  typeSel.innerHTML = '<option value="inventory">Inventory item</option><option value="prep">House-made prep</option><option value="free">Free text</option>';

  const catSel = document.createElement('select');
  catSel.className = 'ing-cat-select';
  catSel.style.minWidth = '120px';
  catSel.style.flex = '1';
  catSel.innerHTML = '<option value="">-- Category --</option>';
  state.categories.forEach(c => {
    if (!c.items.some(it => !it.prepRecipeId)) return;
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = c.name;
    catSel.appendChild(o);
  });

  const itemSel = document.createElement('select');
  itemSel.className = 'ing-item-select';
  itemSel.style.minWidth = '120px';
  itemSel.style.flex = '2';
  itemSel.innerHTML = '<option value="">-- Select item --</option>';

  function populateItemSel(catId, selectedItemId = null) {
    itemSel.innerHTML = '<option value="">-- Select item --</option>';
    if (!catId) return;
    const cat = state.categories.find(c => c.id === catId);
    if (!cat) return;
    cat.items.forEach(it => {
      if (it.prepRecipeId) return;
      const o = document.createElement('option');
      o.value = it.id;
      o.textContent = it.name;
      if (selectedItemId && it.id === selectedItemId) o.selected = true;
      itemSel.appendChild(o);
    });
  }
  catSel.addEventListener('change', () => populateItemSel(catSel.value));

  // Prep dropdown: existing preps only (never the prep being edited).
  const prepSel = document.createElement('select');
  prepSel.className = 'ing-prep-select';
  prepSel.style.minWidth = '120px';
  prepSel.style.flex = '3';
  function populatePrepSel(selectedItemId) {
    prepSel.innerHTML = '<option value="">-- Select prep --</option>';
    prepItemsList(typeof editingPrepItemId !== 'undefined' ? editingPrepItemId : null).forEach(it => {
      const o = document.createElement('option');
      o.value = it.id;
      o.textContent = it.name;
      if (selectedItemId && it.id === selectedItemId) o.selected = true;
      prepSel.appendChild(o);
    });
  }
  populatePrepSel(null);

  const customInput = document.createElement('input');
  customInput.type = 'text';
  customInput.className = 'ing-custom-name';
  customInput.placeholder = 'Ingredient name';
  customInput.style.flex = '2';

  const ai = document.createElement('input');
  ai.type = 'number';
  ai.min = '0';
  ai.step = 'any';
  ai.placeholder = 'Amt';
  ai.className = 'ing-amount';
  ai.style.width = '65px';
  ai.style.flex = 'none';
  const us = document.createElement('select');
  us.className = 'unit-select';
  us.style.width = '80px';
  us.style.flex = 'none';
  appConfig.units.forEach(u => {
    const o = document.createElement('option');
    o.value = u.value;
    o.textContent = u.label;
    us.appendChild(o);
  });

  const db = document.createElement('button');
  db.className = 'ingredient-delete-btn';
  db.setAttribute('aria-label', 'Remove ingredient');
  db.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
  db.addEventListener('click', () => row.remove());

  const convertBtn = document.createElement('button');
  convertBtn.type = 'button';
  convertBtn.className = 'btn btn-ghost btn-small';
  convertBtn.textContent = 'Convert to Inventory';
  convertBtn.style.display = 'none';
  convertBtn.style.fontSize = '0.7rem';
  convertBtn.addEventListener('click', () => { typeSel.value = 'inventory'; applyType(); });

  function applyType() {
    const t = typeSel.value;
    catSel.style.display = t === 'inventory' ? 'inline-block' : 'none';
    itemSel.style.display = t === 'inventory' ? 'inline-block' : 'none';
    prepSel.style.display = t === 'prep' ? 'inline-block' : 'none';
    customInput.style.display = t === 'free' ? 'inline-block' : 'none';
    convertBtn.style.display = 'none';
  }
  typeSel.addEventListener('change', applyType);

  if (ing) {
    const found = ing.inventoryItemId ? findItemById(ing.inventoryItemId) : null;
    if (found && found.prepRecipeId) {
      typeSel.value = 'prep';
      populatePrepSel(ing.inventoryItemId);
    } else if (ing.inventoryItemId && !ing.customName) {
      typeSel.value = 'inventory';
      const cat = state.categories.find(c => c.items.some(it => it.id === ing.inventoryItemId));
      if (cat) {
        catSel.value = cat.id;
        populateItemSel(cat.id, ing.inventoryItemId);
      }
    } else {
      typeSel.value = 'free';
      customInput.value = ing.customName || '';
    }
    applyType();
    if (typeSel.value === 'free') convertBtn.style.display = 'inline-block';
    ai.value = ing.amount || '';
    us.value = ing.unit || 'ml';
  } else {
    applyType();
  }

  row.appendChild(typeSel);
  row.appendChild(catSel);
  row.appendChild(itemSel);
  row.appendChild(prepSel);
  row.appendChild(customInput);
  row.appendChild(ai);
  row.appendChild(us);
  row.appendChild(db);
  row.appendChild(convertBtn);
  return row;
}

function resetIngList(ings = []) {
  ril.innerHTML = '';
  if (ings.length === 0) ril.appendChild(buildIngRow());
  else ings.forEach(ing => ril.appendChild(buildIngRow(ing)));
}

document.getElementById('addIngredientBtn').addEventListener('click', () => ril.appendChild(buildIngRow()));

let editingPrepItemId = null;
const rkSel = document.getElementById('recipeKindSelect');
function applyKindUI() {
  const prep = rkSel.value === 'prep';
  document.getElementById('recipeDrinkOnlyTop').classList.toggle('hidden', prep);
  document.getElementById('recipeDrinkOnlyBottom').classList.toggle('hidden', prep);
  document.getElementById('recipePrepOnly').classList.toggle('hidden', !prep);
  document.getElementById('recipeMethodLabel').textContent = prep ? 'Instructions' : 'Method';
  rmt.textContent = (editingRecipeId ? 'Edit ' : 'Add ') + (prep ? 'prep' : 'recipe');
}
rkSel.addEventListener('change', applyKindUI);

function openRecipeModal(recipe = null) {
  editingRecipeId = recipe ? recipe.id : null;
  editingPrepItemId = recipe && recipe.kind === 'prep' ? (recipe.prepItemId || null) : null;
  rkSel.value = recipe && recipe.kind === 'prep' ? 'prep' : 'drink';
  document.getElementById('recipeYieldAmount').value = recipe && recipe.yieldAmount ? recipe.yieldAmount : '';
  document.getElementById('recipeYieldUnit').value = (recipe && recipe.yieldUnit) || 'l';
  fillRecipeCategorySelect(recipe ? recipe.categoryId || '' : '');
  rn.value = recipe ? recipe.name || '' : '';
  rg.value = recipe ? recipe.glass || '' : '';
  rm.value = recipe ? recipe.method || '' : '';
  rgr.value = recipe ? recipe.garnish || '' : '';
  resetIngList(recipe ? recipe.ingredients || [] : []);
  applyKindUI();
  openModal(rmo);
  setTimeout(() => rn.focus(), 250);
}

document.getElementById('recipeModalCancel').addEventListener('click', () => {
  closeModal(rmo);
  editingRecipeId = null;
});

rmf.addEventListener('click', async () => {
  const name = rn.value.trim();
  if (!name) { rn.focus(); return; }
  const ings = [];
  ril.querySelectorAll('.ingredient-editor-row').forEach(row => {
    const type = row.querySelector('.ing-type-select')?.value || 'inventory';
    const ai = row.querySelector('input.ing-amount');
    const us = row.querySelector('.unit-select');
    const amount = parseFloat(ai?.value) || 0;
    const unit = us?.value || 'ml';
    if (type === 'inventory' || type === 'prep') {
      const iid = (type === 'prep' ? row.querySelector('.ing-prep-select') : row.querySelector('.ing-item-select'))?.value || null;
      if (iid) ings.push({ inventoryItemId: iid, amount, unit });
    } else {
      const cn = row.querySelector('input.ing-custom-name')?.value?.trim() || null;
      if (cn) ings.push({ customName: cn, amount, unit });
    }
  });
  if (ings.length === 0) { toast('Add at least one ingredient.', true); return; }
  const isPrep = rkSel.value === 'prep';
  const payload = { name, kind: rkSel.value, glass: isPrep ? '' : rg.value.trim(), method: rm.value.trim(), garnish: isPrep ? '' : rgr.value.trim(), ingredients: ings, categoryId: isPrep ? null : (document.getElementById('recipeCategorySelect').value || null) };
  if (isPrep) {
    const ya = parseFloat(document.getElementById('recipeYieldAmount').value);
    if (!(ya > 0)) { toast('Enter how much this prep makes.', true); return; }
    payload.yieldAmount = ya;
    payload.yieldUnit = document.getElementById('recipeYieldUnit').value;
  }
  rmf.disabled = true;
  rmf.textContent = 'Saving…';
  try {
    if (editingRecipeId) {
      await api.updateRecipe(editingRecipeId, payload);
      toast(isPrep ? 'Prep updated.' : 'Recipe updated.');
    } else {
      await api.createRecipe(payload);
      toast(isPrep ? 'Prep created.' : 'Recipe created.');
    }
    closeModal(rmo);
    editingRecipeId = null;
    await loadRecipes();
    if (typeof window.refreshInventory === 'function') window.refreshInventory(false);
  } catch (e) {
    toast(e.message || 'Failed to save recipe.', true);
  } finally {
    rmf.disabled = false;
    rmf.textContent = 'Save Recipe';
  }
});

// ---------------------------------------------------------------
// Recipe categories (user-managed): filter chips, select, modals
// ---------------------------------------------------------------
function renderRecipeCategoryBar() {
  const bar = document.getElementById('recipeCategoryBar');
  if (!bar) return;
  const cats = recipeState.categories;
  const drinks = recipeState.recipes.filter(r => r.kind !== 'prep');
  const prepCount = recipeState.recipes.length - drinks.length;
  const uncategorised = drinks.filter(r => !r.categoryId).length;
  if (!cats.length && !prepCount && !can('recipes', 'create')) { bar.innerHTML = ''; return; }
  if (recipeState.filter !== 'all' && recipeState.filter !== 'none' && !(recipeState.filter === 'preps' && prepCount) && !cats.some(c => c.id === recipeState.filter)) {
    recipeState.filter = 'all';
  }
  const chip = (key, label, n) =>
    `<button class="chip${recipeState.filter === key ? ' active' : ''}" data-filter="${escapeHtml(key)}" type="button">${escapeHtml(label)} <span class="chip-count">${n}</span></button>`;
  let html = chip('all', 'All', recipeState.recipes.length);
  cats.forEach(c => { html += chip(c.id, c.name, drinks.filter(r => r.categoryId === c.id).length); });
  if (cats.length && uncategorised) html += chip('none', 'Uncategorised', uncategorised);
  if (prepCount) html += chip('preps', 'Preps', prepCount);
  if (can('recipes', 'edit') || can('recipes', 'create')) {
    html += '<button class="btn btn-ghost btn-small" id="recipeManageCategoriesBtn" type="button">Manage categories</button>';
  }
  bar.innerHTML = html;
  bar.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => {
    recipeState.filter = b.dataset.filter;
    renderRecipeCategoryBar();
    applyRecipeSearch();
  }));
  const mb = document.getElementById('recipeManageCategoriesBtn');
  if (mb) mb.addEventListener('click', openManageRecipeCategories);
}

function fillRecipeCategorySelect(selectedId) {
  const sel = document.getElementById('recipeCategorySelect');
  sel.innerHTML = '<option value="">Uncategorised</option>' +
    recipeState.categories.map(c => `<option value="${escapeHtml(c.id)}"${c.id === selectedId ? ' selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
}

// One small centred modal for both "new category" and "rename".
function ensureCategoryNameModal() {
  let ov = document.getElementById('recipeCatNameOverlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.className = 'modal-overlay';
  ov.id = 'recipeCatNameOverlay';
  ov.setAttribute('data-no-dismiss', '');
  ov.innerHTML = `<div class="modal-card" style="max-width:380px">
    <div class="modal-title" id="recipeCatNameTitle">New category</div>
    <label class="field-label" for="recipeCatNameInput">Name</label>
    <input class="field-input" id="recipeCatNameInput" type="text" maxlength="60" autocomplete="off">
    <div class="modal-actions" style="margin-top:var(--space-4)">
      <button class="btn btn-ghost" id="recipeCatNameCancel" type="button">Cancel</button>
      <button class="btn btn-gold" id="recipeCatNameSave" type="button">Save</button>
    </div></div>`;
  document.body.appendChild(ov);
  return ov;
}

// onSaved(result) runs after a successful save; existing = category being renamed.
function openCategoryNameModal(existing, onSaved) {
  const ov = ensureCategoryNameModal();
  const input = document.getElementById('recipeCatNameInput');
  const save = document.getElementById('recipeCatNameSave');
  const cancel = document.getElementById('recipeCatNameCancel');
  const initial = existing ? existing.name : '';
  document.getElementById('recipeCatNameTitle').textContent = existing ? 'Rename category' : 'New category';
  input.value = initial;
  const close = () => closeModal(ov);
  cancel.onclick = () => {
    if (input.value.trim() !== initial.trim()) {
      openConfirm('Discard changes?', 'The category name has not been saved.', close, 'Discard', 'Keep editing');
    } else close();
  };
  save.onclick = async () => {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    save.disabled = true;
    try {
      const r = existing
        ? await api.renameRecipeCategory(existing.id, name)
        : await api.createRecipeCategory(name);
      close();
      await onSaved(r);
    } catch (e) {
      toast(e.message || 'Could not save category.', true);
    } finally {
      save.disabled = false;
    }
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') save.click(); };
  openModal(ov);
  setTimeout(() => input.focus(), 250);
}

async function reloadRecipeCategories() {
  try {
    const cats = await api.listRecipeCategories();
    recipeState.categories = (cats && cats.categories) || [];
  } catch (e) {
    recipeCategoriesLoadFailed();
  }
}

// Opening the Recipes page: show the preloaded categories, and fetch them once if recipes exist but categories don't.
let recipeCatBackgroundTried = false;
async function ensureRecipeCategories() {
  renderRecipeCategoryBar();
  if (recipeState.categories.length || !recipeState.recipes.length || recipeCatBackgroundTried) return;
  recipeCatBackgroundTried = true;
  await reloadRecipeCategories();
  renderRecipeCategoryBar();
}

document.getElementById('recipeNewCategoryBtn').addEventListener('click', () => {
  openCategoryNameModal(null, async (r) => {
    await reloadRecipeCategories();
    const id = r && r.category ? r.category.id : '';
    fillRecipeCategorySelect(id);
    renderRecipeCategoryBar();
    toast('Category added.');
  });
});

function openManageRecipeCategories() {
  let ov = document.getElementById('recipeCatManageOverlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.className = 'modal-overlay';
    ov.id = 'recipeCatManageOverlay';
    ov.innerHTML = `<div class="modal-card" style="max-width:420px">
      <div class="modal-title">Recipe categories</div>
      <div id="recipeCatManageList"></div>
      <div class="modal-actions" style="margin-top:var(--space-4)">
        <button class="btn btn-ghost" id="recipeCatManageAdd" type="button">+ New category</button>
        <button class="btn btn-gold" id="recipeCatManageClose" type="button">Done</button>
      </div></div>`;
    document.body.appendChild(ov);
    document.getElementById('recipeCatManageClose').addEventListener('click', () => closeModal(ov));
    document.getElementById('recipeCatManageAdd').addEventListener('click', () => {
      openCategoryNameModal(null, async () => { await reloadRecipeCategories(); renderManageList(); renderRecipeCategoryBar(); });
    });
  }
  const renderManageList = () => {
    const list = document.getElementById('recipeCatManageList');
    if (!recipeState.categories.length) {
      list.innerHTML = '<div class="field-help">No categories yet.</div>';
      return;
    }
    list.innerHTML = recipeState.categories.map(c => `
      <div class="recipe-cat-manage-row" data-id="${escapeHtml(c.id)}">
        <div class="recipe-cat-manage-name">${escapeHtml(c.name)} <span class="chip-count">${c.recipeCount}</span></div>
        <button class="btn btn-ghost btn-small rc-rename" type="button">Rename</button>
        <button class="btn btn-ghost btn-small rc-delete" type="button">Delete</button>
      </div>`).join('');
    list.querySelectorAll('.recipe-cat-manage-row').forEach(row => {
      const cat = recipeState.categories.find(c => c.id === row.dataset.id);
      row.querySelector('.rc-rename').addEventListener('click', () => {
        openCategoryNameModal(cat, async () => { await reloadRecipeCategories(); await loadRecipes(); renderManageList(); });
      });
      row.querySelector('.rc-delete').addEventListener('click', () => {
        openConfirm('Delete category?', `Delete "${escapeHtml(cat.name)}"? Recipes are not deleted.`, async () => {
          try {
            await api.deleteRecipeCategory(cat.id);
            await reloadRecipeCategories();
            renderManageList();
            renderRecipeCategoryBar();
          } catch (e) {
            toast(e.message || 'Could not delete category.', true);
          }
        }, 'Delete');
      });
    });
  };
  renderManageList();
  openModal(ov);
}

window.loadRecipes = loadRecipes;
window.loadRecipeCostsFor = loadRecipeCostsFor;
window.renderRecipes = renderRecipes;
window.renderRecipeCard = renderRecipeCard;
window.applyRecipeSearch = applyRecipeSearch;
window.delRecipe = delRecipe;
window.buildIngRow = buildIngRow;
window.resetIngList = resetIngList;
window.openRecipeModal = openRecipeModal;