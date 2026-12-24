'use strict';

const ein = document.getElementById('editItemName');
const eic = document.getElementById('editItemCategory');
const eiq = document.getElementById('editItemQty');
const eiu = document.getElementById('editItemUnit');
const itemPageBackBtn = document.getElementById('itemPageBackBtn');
const itemPageCancelBtn = document.getElementById('itemPageCancelBtn');
const itemPageSaveBtn = document.getElementById('itemPageSaveBtn');
const itemPageTitle = document.getElementById('itemPageTitle');
const itemPageQtyGroup = document.getElementById('itemPageQtyGroup');
const itemPagePackagesGroup = document.getElementById('itemPagePackagesGroup');
const itemPagePackagesNote = document.getElementById('itemPagePackagesNote');
const eiVol = document.getElementById('editItemVolume'), eiVolUnit = document.getElementById('editItemVolumeUnit');
const eiSalesVol = document.getElementById('editItemSalesVolume'), eiSalesVolUnit = document.getElementById('editItemSalesVolumeUnit');
const eiServingName = document.getElementById('editItemServingName');
const eiShowSalesAs = document.getElementById('editItemShowSalesAs');
const eiSalesNameSized = document.getElementById('editItemSalesNameSized');

// "Sales report names" - the item page's own list of exact
// sales-report names that deduct from this item. [{sourceProductName,
// salesVolume, salesVolumeUnit}] - salesVolume/salesVolumeUnit null means
// a plain name (deducts via Default Serving Size above, or 1 counted
// unit if that isn't set either). Reset from the item's own data every
// time the page opens - see openItemPage.
let eiSalesNames = [];
let eiSalesSizedMode = false;

// One full-screen page for both Add Item and Edit Item (see openItemPage
// below). itemPageOrigin is the page to return to on Cancel/Save/back;
// the back-guard in modals.js (pushBackGuard/requestBackGuardLeave)
// handles the phone's back gesture and the "Discard changes?" prompt.
let itemPageMode = null; // 'add' | 'edit'
let itemPageOrigin = 'inventory';
let itemPageInitialSnapshot = null;

/**
 * Same conversion math as backend/recipes.js (amountToMl /
 * stockUnitsFromSalesServing) - duplicated here only for this live
 * preview line; the backend always recalculates for real at import time,
 * this never drives a stock change itself.
 */
function eiAmountToMl(amount, unit) {
  const v = parseFloat(amount);
  if (isNaN(v)) return null;
  const u = String(unit || '').trim().toLowerCase();
  if (u === 'ml') return v;
  if (u === 'cl') return v * 10;
  if (u === 'dl') return v * 100;
  if (u === 'l') return v * 1000;
  return null;
}

function eiPreviewDeduction(qty, salesVolume, salesVolumeUnit, itemVolume, itemVolumeUnit, itemUnit) {
  const sv = parseFloat(salesVolume);
  if (isNaN(sv) || sv <= 0) return null;
  const su = String(salesVolumeUnit || '').trim().toLowerCase();
  const iu = String(itemUnit || '').trim().toLowerCase();
  if (su && iu && su === iu) return qty * sv;
  const totalMl = eiAmountToMl(sv, salesVolumeUnit);
  const itemMl = eiAmountToMl(itemVolume, itemVolumeUnit);
  if (totalMl === null || itemMl === null || itemMl <= 0) return null;
  return (qty * totalMl) / itemMl;
}

function eiRound4(n) {
  return Math.round(n * 10000) / 10000;
}

function eiItemUnitLabel() {
  return eiu.value || '';
}

function eiBuildVolumeUnitOptionsHtml(selected) {
  const itemUnit = eiItemUnitLabel();
  let html = '<option value="">--</option>';
  ['ml', 'cl', 'dl', 'l'].forEach(u => {
    html += `<option value="${u}"${selected === u ? ' selected' : ''}>${u}</option>`;
  });
  if (itemUnit && !['ml', 'cl', 'dl', 'l'].includes(itemUnit.toLowerCase())) {
    html += `<option value="${escapeHtml(itemUnit)}"${selected === itemUnit ? ' selected' : ''}>${escapeHtml(itemUnit)}</option>`;
  }
  return html;
}

// Example texts use the item's own name as typed, never a built-in product.
function eiExampleName() {
  return ein.value.trim() || 'Product name';
}

function eiPosProviderLabel() {
  const p = typeof settingsData !== 'undefined' && settingsData && settingsData.posIntegration && settingsData.posIntegration.provider;
  return p && p !== 'None' ? p : '';
}

function eiRefreshExampleTexts() {
  const n = eiExampleName();
  document.querySelectorAll('.ei-ex-sized').forEach(el => { el.textContent = `${n} 16 cl`; });
  document.querySelectorAll('.ei-ex-plain').forEach(el => { el.textContent = n; });
  document.querySelectorAll('.sn-name').forEach(el => {
    el.placeholder = el.closest('.sales-name-row--sized') ? `e.g. ${n} 16 cl` : `e.g. ${n} Bottle`;
  });
  const title = document.getElementById('eiSalesNamesTitle');
  if (title) {
    const prov = eiPosProviderLabel();
    title.textContent = prov ? `Sales report names (${prov})` : 'Sales report names';
  }
}
ein.addEventListener('input', eiRefreshExampleTexts);

function eiRowExampleHtml(row) {
  const itemVol = eiVol.value ? parseFloat(eiVol.value) : null;
  const itemVolUnit = eiVolUnit.value || null;
  const itemUnit = eiItemUnitLabel();
  const name = (row.sourceProductName || '').trim() || '…';

  if (eiSalesSizedMode) {
    const sv = row.salesVolume !== null && row.salesVolume !== undefined && row.salesVolume !== '' ? parseFloat(row.salesVolume) : null;
    const svu = row.salesVolumeUnit || '';

    if (sv === null || isNaN(sv) || sv <= 0) {
      return `<span style="color:var(--paper-faint);">Enter a volume to see the example.</span>`;
    }
    if (!svu) {
      return `<span style="color:var(--paper-faint);">Select a unit to see the example.</span>`;
    }
    if (itemUnit && svu.toLowerCase() === itemUnit.toLowerCase()) {
      return `${escapeHtml(name)} x1 &rarr; ${sv} ${escapeHtml(itemUnit)}`;
    }

    const reduction = eiPreviewDeduction(1, sv, svu, itemVol, itemVolUnit, itemUnit);
    if (reduction === null) {
      return `<span style="color:var(--danger);">⚠ Set this item's Physical Volume to calculate this size.</span>`;
    }
    return `${escapeHtml(name)} x1 &rarr; ${sv} ${escapeHtml(svu)} &rarr; ${eiRound4(reduction)} ${escapeHtml(itemUnit)}`;
  }

  const servingQty = eiSalesVol.value ? parseFloat(eiSalesVol.value) : null;
  const servingUnit = eiSalesVolUnit.value || null;

  if (servingQty && servingUnit) {
    const reduction = eiPreviewDeduction(1, servingQty, servingUnit, itemVol, itemVolUnit, itemUnit);
    if (reduction === null) {
      return `<span style="color:var(--danger);">⚠ Set this item's Physical Volume to calculate the Default Serving Size.</span>`;
    }
    return `${escapeHtml(name)} x1 &rarr; ${servingQty} ${escapeHtml(servingUnit)} &rarr; ${eiRound4(reduction)} ${escapeHtml(itemUnit)}`;
  }

  return `1 sale = 1 ${escapeHtml(itemUnit || 'counted unit')}`;
}

function eiUpdateAllSalesNameExamples() {
  eiSalesNames.forEach((row, idx) => {
    const el = document.querySelector(`.sn-example[data-idx="${idx}"]`);
    if (el) el.innerHTML = eiRowExampleHtml(row);
  });
}

function renderEditItemSalesNames() {
  const list = document.getElementById('editItemSalesNamesList');
  if (!list) return;

  // Never show a bare "no names yet" message with no row to fill in -
  // whenever there's nothing to render, pad with one ready empty row
  // instead (plain or sized, matching the current toggle state). This
  // runs before any snapshot is taken in openItemPage, so an untouched
  // auto-added row never itself counts as an unsaved change.
  if (!eiSalesNames.length) {
    eiSalesNames.push({ sourceProductName: '', salesVolume: null, salesVolumeUnit: null });
  }

  list.innerHTML = eiSalesNames.map((row, idx) => {
    const rowHtml = eiSalesSizedMode
      ? `<div class="sales-name-row sales-name-row--sized">
          <div class="sn-volume-field"><label class="field-label">Volume</label><input class="field-input sn-volume" data-idx="${idx}" type="number" min="0" step="0.01" placeholder="e.g. 16" value="${row.salesVolume !== null && row.salesVolume !== undefined ? row.salesVolume : ''}"></div>
          <div class="sn-unit-field"><label class="field-label">Unit</label><select class="field-select sn-unit" data-idx="${idx}">${eiBuildVolumeUnitOptionsHtml(row.salesVolumeUnit)}</select></div>
          <div class="sn-name-field"><label class="field-label">Sales name</label><input class="field-input sn-name" data-idx="${idx}" type="text" maxlength="80" placeholder="e.g. ${escapeHtml(eiExampleName())} 16 cl" value="${escapeHtml(row.sourceProductName || '')}"></div>
          <button class="btn btn-ghost sn-remove" data-idx="${idx}" type="button" aria-label="Remove">✕</button>
        </div>`
      : `<div class="sales-name-row sales-name-row--plain">
          <div class="sn-name-field"><label class="field-label">Sales name</label><input class="field-input sn-name" data-idx="${idx}" type="text" maxlength="80" placeholder="e.g. ${escapeHtml(eiExampleName())} Bottle" value="${escapeHtml(row.sourceProductName || '')}"></div>
          <button class="btn btn-ghost sn-remove" data-idx="${idx}" type="button" aria-label="Remove">✕</button>
        </div>`;

    return `${rowHtml}<div class="field-help sn-example" data-idx="${idx}" style="margin-top:4px;">${eiRowExampleHtml(row)}</div>`;
  }).join('');

  eiRefreshExampleTexts();

  list.querySelectorAll('.sn-name').forEach(inp => {
    inp.addEventListener('input', (e) => {
      const idx = parseInt(e.target.dataset.idx, 10);
      eiSalesNames[idx].sourceProductName = e.target.value;
      const el = document.querySelector(`.sn-example[data-idx="${idx}"]`);
      if (el) el.innerHTML = eiRowExampleHtml(eiSalesNames[idx]);
    });
  });
  list.querySelectorAll('.sn-volume').forEach(inp => {
    inp.addEventListener('input', (e) => {
      const idx = parseInt(e.target.dataset.idx, 10);
      const v = e.target.value;
      eiSalesNames[idx].salesVolume = v === '' ? null : parseFloat(v);
      const el = document.querySelector(`.sn-example[data-idx="${idx}"]`);
      if (el) el.innerHTML = eiRowExampleHtml(eiSalesNames[idx]);
    });
  });
  list.querySelectorAll('.sn-unit').forEach(sel => {
    sel.addEventListener('change', (e) => {
      const idx = parseInt(e.target.dataset.idx, 10);
      eiSalesNames[idx].salesVolumeUnit = e.target.value || null;
      const el = document.querySelector(`.sn-example[data-idx="${idx}"]`);
      if (el) el.innerHTML = eiRowExampleHtml(eiSalesNames[idx]);
    });
  });
  list.querySelectorAll('.sn-remove').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const idx = parseInt(e.currentTarget.dataset.idx, 10);
      eiSalesNames.splice(idx, 1);
      renderEditItemSalesNames();
    });
  });
}

document.getElementById('editItemSalesNameSized').addEventListener('change', (e) => {
  eiSalesSizedMode = e.target.checked;
  if (!eiSalesSizedMode) {
    eiSalesNames.forEach(row => { row.salesVolume = null; row.salesVolumeUnit = null; });
  }
  renderEditItemSalesNames();
  // Only a user-driven toggle flip should steal focus - not the initial
  // render when the item page opens, and not removing the last row.
  const list = document.getElementById('editItemSalesNamesList');
  const firstField = list.querySelector(eiSalesSizedMode ? '.sn-volume[data-idx="0"]' : '.sn-name[data-idx="0"]');
  if (firstField) firstField.focus();
});

document.getElementById('editItemSalesNamesAddBtn').addEventListener('click', () => {
  eiSalesNames.push({ sourceProductName: '', salesVolume: null, salesVolumeUnit: null });
  renderEditItemSalesNames();
});

// The live example lines depend on this item's own Counted-in unit,
// Physical Volume and Default Serving Size fields elsewhere in the same
// modal - keep them in sync without rebuilding the sales-name inputs
// themselves (which would drop focus/cursor position mid-edit).
[eiVol, eiVolUnit, eiSalesVol, eiSalesVolUnit].forEach(el => {
  el.addEventListener('input', eiUpdateAllSalesNameExamples);
  el.addEventListener('change', eiUpdateAllSalesNameExamples);
});
// Counted-in unit also changes the sized-mode Unit dropdown's own
// counted-unit option, so it needs a full re-render, not just the
// example text.
eiu.addEventListener('change', () => renderEditItemSalesNames());

/**
 * Populate the shared "Serving as" <datalist> from serving names already
 * present on loaded items. Pure suggestion list — no dedicated table, no
 * backend call; free typing is always allowed regardless of what's here.
 */
function refreshServingNameSuggestions() {
  const list = document.getElementById('servingNameSuggestions');
  if (!list) return;
  const names = Array.from(new Set(
    state.categories.flatMap(c => c.items.map(i => i.servingName)).filter(Boolean).concat((window.servingUnits || []).map(s => s.name))
  )).sort((a, b) => a.localeCompare(b));
  list.innerHTML = names.map(n => `<option value="${escapeHtml(n)}"></option>`).join('');
}

function popEditCat(sel) {
  eic.innerHTML = '';
  state.categories.forEach(c => {
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = c.name;
    if (c.id === sel) o.selected = true;
    eic.appendChild(o);
  });
}

// Dirty-check snapshot - a string covering every field the page can save,
// so Cancel/back/the phone's back gesture only prompt when something was
// actually touched.
function itemPageSnapshot() {
  return JSON.stringify({
    name: ein.value, categoryId: eic.value, qty: eiq.value, unit: eiu.value,
    volume: eiVol.value, volumeUnit: eiVolUnit.value, servingName: eiServingName.value, showSalesAs: eiShowSalesAs.value,
    salesVolume: eiSalesVol.value, salesVolumeUnit: eiSalesVolUnit.value,
    salesNames: eiSalesNames, salesSizedMode: eiSalesSizedMode
  });
}

// Only this - hiding the page and un-hiding wherever the user came from -
// should ever run as the back-guard's onLeave. Queue work for after it
// (e.g. auto-opening Package Manager for a new item) via itemPageAfterLeave
// so it never races the history pop that triggers this.
let itemPageAfterLeave = null;
function closeItemPage() {
  pgItem.classList.add('hidden');
  document.getElementById('sidebar').classList.remove('hidden');
  showPageRaw(itemPageOrigin);
  editingItemId = null;
  itemPageMode = null;
  if (itemPageAfterLeave) {
    const fn = itemPageAfterLeave;
    itemPageAfterLeave = null;
    fn();
  }
}

function openItemPage(mode, it) {
  itemPageMode = mode;
  itemPageOrigin = currentPage;
  editingItemId = mode === 'edit' && it ? it.id : null;

  ein.value = mode === 'edit' && it ? it.name : '';
  const houseNote = document.getElementById('itemPageHouseNote');
  if (houseNote) houseNote.classList.toggle('hidden', !(mode === 'edit' && it && it.prepRecipeId));
  itemPageTitle.textContent = mode === 'edit' && it ? it.name : 'New item';
  itemPageSaveBtn.textContent = mode === 'edit' ? 'Save Changes' : 'Add Item';
  itemPageQtyGroup.classList.toggle('hidden', mode !== 'add');
  const eiSalesNamesGroup = document.getElementById('editItemSalesNamesGroup');
  eiSalesNamesGroup.classList.toggle('hidden', mode !== 'edit');
  itemPagePackagesGroup.classList.toggle('hidden', mode !== 'edit');
  itemPagePackagesNote.classList.toggle('hidden', mode !== 'add');

  const f = mode === 'edit' && it ? findItem(it.id) : null;
  popEditCat(f ? f.cat.id : '');
  eiu.innerHTML = '<option value="">--</option>';
  (appConfig.units || []).forEach(u => {
    const opt = document.createElement('option');
    opt.value = u.value;
    opt.textContent = u.label;
    if (mode === 'edit' && it && u.value === (it.unit || '')) opt.selected = true;
    eiu.appendChild(opt);
  });

  eiq.value = 0;

  eiVol.value = mode === 'edit' && it && it.volume !== undefined ? it.volume : '';
  eiVolUnit.innerHTML = '<option value="">--</option>';
  (appConfig.units || []).filter(u => ['ml', 'cl', 'L'].includes(u.value)).forEach(u => {
    const opt = document.createElement('option');
    opt.value = u.value;
    opt.textContent = u.label;
    if (mode === 'edit' && it && u.value === (it.volumeUnit || '')) opt.selected = true;
    eiVolUnit.appendChild(opt);
  });

  eiSalesVol.value = mode === 'edit' && it && it.salesVolume !== undefined && it.salesVolume !== null ? it.salesVolume : '';
  popSalesVolumeUnitSel(eiSalesVolUnit);
  // If this item's existing sales-volume unit predates the ml/cl/L
  // filter, keep it selectable rather than silently dropping it —
  // saving the form without touching this field must never change a
  // value the user didn't ask to change.
  if (mode === 'edit' && it && it.salesVolumeUnit && !Array.from(eiSalesVolUnit.options).some(o => o.value === it.salesVolumeUnit)) {
    const extra = document.createElement('option');
    extra.value = it.salesVolumeUnit;
    extra.textContent = it.salesVolumeUnit;
    eiSalesVolUnit.appendChild(extra);
  }
  eiSalesVolUnit.value = mode === 'edit' && it ? (it.salesVolumeUnit || '') : '';
  eiServingName.value = mode === 'edit' && it ? (it.servingName || '') : '';
  eiShowSalesAs.value = mode === 'edit' && it ? (it.showSalesAs || 'auto') : 'auto';
  refreshServingNameSuggestions();

  eiSalesNames = mode === 'edit' && it ? (it.salesNames || []).map(sn => ({
    sourceProductName: sn.sourceProductName,
    salesVolume: sn.salesVolume !== undefined ? sn.salesVolume : null,
    salesVolumeUnit: sn.salesVolumeUnit || null
  })) : [];
  eiSalesSizedMode = eiSalesNames.some(sn => sn.salesVolume !== null && sn.salesVolume !== undefined);
  eiSalesNameSized.checked = eiSalesSizedMode;
  if (mode === 'edit' && window.eiSalesNamePrefill) {
    eiSalesNames.push({ sourceProductName: window.eiSalesNamePrefill, salesVolume: null, salesVolumeUnit: null });
    window.eiSalesNamePrefill = null;
  }
  // Decide openness from the real data, before render() pads an empty
  // list with a placeholder row - a data-less section stays closed by
  // default even though its content is already there, ready to show
  // the moment the user opens it themselves.
  const hadSalesNames = eiSalesNames.length > 0;
  renderEditItemSalesNames();
  eiSalesNamesGroup.open = hadSalesNames;

  document.getElementById('itemPageBasicsGroup').open = true;
  document.getElementById('editItemVolumeGroup').open = mode === 'edit' && !!(it && it.volume);

  if (mode === 'edit') {
    (async () => {
      try { await loadPackagesIfNeeded(); } catch (e) { }
      renderEditItemPackageSummary(it.id);
      itemPagePackagesGroup.open = packagesForItem(it.id).length > 0;
    })();
  }
  syncServingVisibility();
  document.getElementById('editItemServingGroup').open = mode === 'edit' && !!(it && (it.servingName || it.salesVolume));

  pgInv.classList.add('hidden');
  pgRec.classList.add('hidden');
  pgSet.classList.add('hidden');
  pgSI.classList.add('hidden');
  pgSales.classList.add('hidden');
  pgItem.classList.remove('hidden');
  document.getElementById('sidebar').classList.add('hidden');
  currentPage = 'item';
  applyUIPermissions();

  itemPageInitialSnapshot = itemPageSnapshot();
  pushBackGuard({
    isDirty: () => itemPageSnapshot() !== itemPageInitialSnapshot,
    onLeave: closeItemPage,
    discardBody: 'You have unsaved changes to this item.'
  });

  setTimeout(() => ein.focus(), 250);
}

function openEditItem(it) {
  openItemPage('edit', it);
}

itemPageBackBtn.addEventListener('click', () => requestBackGuardLeave());
itemPageCancelBtn.addEventListener('click', () => requestBackGuardLeave());

document.getElementById('editItemPackagesBtn').addEventListener('click', () => {
  if (!editingItemId) return;
  openPackageManager(editingItemId);
});

itemPageSaveBtn.addEventListener('click', async () => {
  const name = ein.value.trim();
  if (!name) { ein.focus(); return; }
  const cid = eic.value;
  const unit = eiu.value || undefined;
  const volRaw = eiVol.value;
  const vol = volRaw ? parseFloat(volRaw) : undefined;
  const volUnit = eiVolUnit.value || undefined;
  const salesVolRaw = eiSalesVol.value;
  const salesVol = salesVolRaw ? parseFloat(salesVolRaw) : null;
  const salesVolUnit = salesVol ? (eiSalesVolUnit.value || null) : null;
  const servingName = eiServingName.value.trim() || null;
  if (vol !== undefined && (isNaN(vol) || vol <= 0)) {
    toast('Volume must be greater than 0.', true);
    return;
  }
  if (vol !== undefined && !volUnit) {
    toast('Select a volume unit.', true);
    return;
  }

  if (itemPageMode === 'edit') {
    if (!editingItemId) return;
    const f = findItem(editingItemId);
    if (!f) return;
    const { item, cat } = f;
    const oid = cat.id;

    // Drop any row left completely blank (e.g. "+ Add name" clicked then
    // abandoned) rather than rejecting the save over it.
    const salesNamesToSend = eiSalesNames
      .filter(row => (row.sourceProductName || '').trim())
      .map(row => ({
        sourceProductName: row.sourceProductName.trim(),
        salesVolume: row.salesVolume,
        salesVolumeUnit: row.salesVolumeUnit
      }));

    itemPageSaveBtn.disabled = true;
    itemPageSaveBtn.textContent = 'Saving…';
    try {
      const r = await api.updateItem(editingItemId, { name, categoryId: cid, unit, volume: vol, volumeUnit: volUnit, salesVolume: salesVol, salesVolumeUnit: salesVolUnit, servingName, showSalesAs: eiShowSalesAs.value, salesNames: salesNamesToSend });
      item.name = name;
      item.unit = unit;
      item.volume = vol;
      item.volumeUnit = volUnit;
      item.salesVolume = salesVol;
      item.salesVolumeUnit = salesVolUnit;
      item.servingName = servingName;
      item.showSalesAs = eiShowSalesAs.value;
      item.salesNames = (r && r.item && r.item.salesNames) || salesNamesToSend;
      if (cid !== oid) moveItem(editingItemId, oid, cid);
      else refreshItem(editingItemId);
      updateOverview();
      updateDirty();
      toast('Item updated.');
      if (settingsSubPage === 'inventoryConfig') renderInventoryConfig();
      leaveBackGuardSilently();
    } catch (e) {
      toast(e.message || 'Failed to update item', true);
    } finally {
      itemPageSaveBtn.disabled = false;
      itemPageSaveBtn.textContent = 'Save Changes';
    }
  } else {
    let q = parseInt(eiq.value, 10);
    if (isNaN(q) || q < 0) q = 0;
    const c = state.categories.find(x => x.id === cid);
    if (!c) return;

    itemPageSaveBtn.disabled = true;
    itemPageSaveBtn.textContent = 'Adding…';
    try {
      const r = await api.addCustomItem(cid, name, q, { unit, volume: vol, volumeUnit: volUnit, salesVolume: salesVol, salesVolumeUnit: salesVolUnit, servingName });
      const ni = (r && r.item) ? r.item : { id: uid(), name, q, custom: true };
      ni.custom = true;
      ni.lastConfirmedQty = ni.qty;
      ni.unit = unit;
      ni.volume = vol;
      ni.volumeUnit = volUnit;
      ni.salesVolume = salesVol;
      ni.salesVolumeUnit = salesVolUnit;
      ni.servingName = servingName;
      appendItem(cid, ni);
      toast('Added "' + name + '"');
      if (settingsSubPage === 'inventoryConfig') renderInventoryConfig();
      itemPageAfterLeave = () => openPackageManager(ni.id);
      leaveBackGuardSilently();
    } catch (e) {
      toast(e.message || 'Could not add item', true);
    } finally {
      itemPageSaveBtn.disabled = false;
      itemPageSaveBtn.textContent = 'Add Item';
    }
  }
});

function delItem(it) {
  openConfirm('Delete Item', 'Delete "<b>' + escapeHtml(it.name) + '</b>"?<br>This will permanently delete the item.', async () => {
    try {
      await api.deleteItem(it.id);
      removeItem(it.id);
      toast('Item deleted.');
    } catch (e) {
      toast(e.message || 'Failed to delete item', true);
    }
  }, 'Delete');
}

const cdo = document.getElementById('categoryDialogOverlay');
const cdt = document.getElementById('categoryDialogTitle');
const cdn = document.getElementById('categoryDialogName');
const cdr = document.getElementById('categoryDialogTaxRate');
const cdc = document.getElementById('categoryDialogConfirm');
let cdInitialValue = '';
let cdTaxRateInitialValue = '';

async function openCatDialog(mode, cat = null) {
  editingCategoryId = mode === 'rename' && cat ? cat.id : null;
  cdt.textContent = mode === 'rename' ? 'Rename Category' : 'Add Category';
  cdn.value = mode === 'rename' && cat ? cat.name : '';
  cdInitialValue = cdn.value;
  cdc.textContent = mode === 'rename' ? 'Save' : 'Add Category';

  const currentTaxRateId = (mode === 'rename' && cat && cat.taxRateId) ? cat.taxRateId : '';
  cdr.innerHTML = '<option value="">None</option>';
  try {
    const data = await loadTaxRates();
    (data.rates || []).forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = `${r.name} (${r.percent}%)`;
      cdr.appendChild(opt);
    });
  } catch (e) {
    // Non-fatal: the dropdown just stays at "None" if rates fail to load.
  }
  cdr.value = currentTaxRateId;
  cdTaxRateInitialValue = cdr.value;

  openModal(cdo);
  pushBackGuard({
    isDirty: () => cdn.value.trim() !== cdInitialValue.trim() || cdr.value !== cdTaxRateInitialValue,
    onLeave: () => { closeModal(cdo); editingCategoryId = null; },
    discardBody: 'You have unsaved changes to this category.'
  });
  setTimeout(() => cdn.focus(), 250);
}

document.getElementById('categoryDialogCancel').addEventListener('click', () => requestBackGuardLeave());

// categoryDialogOverlay carries data-no-dismiss, so modals.js's generic
// backdrop handler skips it - wire the backdrop to the same discard-aware
// leave as Cancel/the back gesture instead of leaving it a no-op.
cdo.addEventListener('click', e => {
  if (e.target === cdo) requestBackGuardLeave();
});

cdc.addEventListener('click', async () => {
  const name = cdn.value.trim();
  if (!name) { cdn.focus(); return; }
  const taxRateId = cdr.value || null;
  cdc.disabled = true;
  cdc.textContent = 'Saving…';
  try {
    if (editingCategoryId) {
      const r = await api.updateCategory(editingCategoryId, name, taxRateId);
      const cat = (r && r.category) || {};
      const c = findCat(editingCategoryId);
      if (c) {
        c.name = name;
        c.taxRateId = cat.taxRateId || null;
        c.taxRateName = cat.taxRateName || null;
        c.taxRatePercent = cat.taxRatePercent !== undefined ? cat.taxRatePercent : null;
        const card = document.querySelector(`.cat-card[data-cat-id="${cssEscape(editingCategoryId)}"]`);
        if (card) {
          const ne = card.querySelector('.cat-name');
          if (ne) ne.textContent = name;
        }
        updateCatSelects();
      }
      toast('Category renamed.');
    } else {
      const r = await api.addCategory(name, taxRateId);
      const cat = (r && r.category) || {};
      const nc = {
        id: cat.id || uid(), name, icon: 'default', items: [],
        taxRateId: cat.taxRateId || null,
        taxRateName: cat.taxRateName || null,
        taxRatePercent: cat.taxRatePercent !== undefined ? cat.taxRatePercent : null
      };
      state.categories.push(nc);
      appendCat(nc);
      toast('Category added.');
    }
    leaveBackGuardSilently();
  } catch (e) {
    toast(e.message || 'Operation failed', true);
  } finally {
    cdc.disabled = false;
    cdc.textContent = editingCategoryId ? 'Save' : 'Add Category';
  }
});

function updateCatSelects() {
  const cv = document.getElementById('editItemCategory').value;
  popEditCat(cv);
}

function delCat(c) {
  openConfirm('Delete Category', 'Delete "<b>' + escapeHtml(c.name) + '</b>"?<br>This will permanently delete the category and all its items.', async () => {
    try {
      await api.deleteCategory(c.id);
      const idx = state.categories.findIndex(x => x.id === c.id);
      if (idx !== -1) state.categories.splice(idx, 1);
      removeCat(c.id);
      toast('Category deleted.');
    } catch (e) {
      toast(e.message || 'Failed to delete category', true);
    }
  }, 'Delete');
}

const aso = document.getElementById('actionSheetOverlay');
document.getElementById('actionSheetCancel').addEventListener('click', () => closeModal(aso));

function popSalesVolumeUnitSel(selectEl) { selectEl.innerHTML = '<option value="">--</option>'; (appConfig.units || []).filter(u => ['ml', 'cl', 'L'].includes(u.value)).forEach(u => { const o = document.createElement('option'); o.value = u.value; o.textContent = u.label; selectEl.appendChild(o); }); }

// Progressive disclosure: the "Default serving size" group only becomes
// relevant once a physical Volume has been set.
function syncServingVisibility() {
  const eiGroup = document.getElementById('editItemServingGroup');
  if (eiGroup) eiGroup.classList.toggle('hidden', !(eiVol.value !== '' && parseFloat(eiVol.value) > 0));
}
eiVol.addEventListener('input', syncServingVisibility);

window.openEditItem = openEditItem;
window.openItemPage = openItemPage;
window.delItem = delItem;
window.openCatDialog = openCatDialog;
window.delCat = delCat;
window.popSalesVolumeUnitSel = popSalesVolumeUnitSel;
window.syncServingVisibility = syncServingVisibility;
window.refreshServingNameSuggestions = refreshServingNameSuggestions;
window.updateCatSelects = updateCatSelects;