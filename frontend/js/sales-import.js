'use strict';

let salesDetected = null;
let salesOverlaps = [];
let salesDuplicate = null;      // same report already imported (active)
let salesProbe = null;          // report fingerprint inputs from the preview
let salesDupConfirmed = false;  // only the checkbox sets this

// Sales dates are plain calendar dates (YYYY-MM-DD), shown in the browser's locale.
function formatSalesDate(ymd, withYear) {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  const opts = withYear === false ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat(undefined, opts).format(new Date(y, m - 1, d));
}

function formatSalesRange(from, to) {
  if (!from) return '';
  if (!to || from === to) return formatSalesDate(from);
  return `${formatSalesDate(from, false)} - ${formatSalesDate(to)}`;
}

function salesTodayPlusOne() {
  const d = new Date(Date.now() + 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function salesPeriodValid() {
  return !!salesPeriodStart && !!salesPeriodEnd
    && /^\d{4}-\d{2}-\d{2}$/.test(salesPeriodStart) && /^\d{4}-\d{2}-\d{2}$/.test(salesPeriodEnd)
    && salesPeriodStart <= salesPeriodEnd && salesPeriodEnd <= salesTodayPlusOne();
}

function salesCanApply() {
  return salesPeriodValid() && (!salesDuplicate || salesDupConfirmed);
}
function updateApplyButtonState() {
  const btn = document.getElementById('applySalesBtn');
  if (btn) btn.disabled = !salesCanApply();
}
function salesWhen(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${formatSalesDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)} at ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

function renderSalesOverlapNotice() {
  const box = document.getElementById('salesOverlapNotice');
  if (!box) return;
  let html = '';
  if (salesDuplicate) {
    const d = salesDuplicate;
    html += `<div class="dup-box" role="alert">
      <b>This exact report was already imported on ${escapeHtml(salesWhen(d.importedAt))}${d.importedByName ? ' by ' + escapeHtml(d.importedByName) : ''} (period ${escapeHtml(formatSalesRange(d.dateFrom, d.dateTo))}).</b>
      <label class="dup-confirm"><input type="checkbox" id="salesDupConfirm" ${salesDupConfirmed ? 'checked' : ''}> <span>Import anyway, I understand stock will be deducted again</span></label>
      <button class="btn btn-ghost btn-small" type="button" id="salesDupHistory">Open Import history</button>
    </div>`;
  }
  html += salesOverlaps.map(o =>
    `<div class="warn-box overlap-box">Another active import with different content covers ${escapeHtml(formatSalesRange(o.dateFrom, o.dateTo))}${o.importedByName ? ', imported by ' + escapeHtml(o.importedByName) : ''}${o.importedAt ? ' on ' + escapeHtml(salesWhen(o.importedAt)) : ''}. You can still import this report.</div>`
  ).join('');
  box.innerHTML = html;
  const cb = document.getElementById('salesDupConfirm');
  if (cb) cb.addEventListener('change', () => { salesDupConfirmed = cb.checked; updateApplyButtonState(); });
  const hb = document.getElementById('salesDupHistory');
  if (hb) hb.addEventListener('click', () => {
    const sec = document.getElementById('salesImportBatchesSection');
    if (sec) { sec.open = true; sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
}

let salesOverlapTimer = null;
function refreshSalesOverlaps() {
  clearTimeout(salesOverlapTimer);
  salesOverlapTimer = setTimeout(async () => {
    if (!salesPeriodValid()) { salesOverlaps = []; salesDuplicate = null; renderSalesOverlapNotice(); updateApplyButtonState(); return; }
    try {
      const r = await api.getSalesImportOverlaps(salesPeriodStart, salesPeriodEnd, salesProbe);
      salesOverlaps = (r && r.overlaps) || [];
      salesDuplicate = (r && r.duplicate) || null;
    } catch (e) { salesOverlaps = []; salesDuplicate = null; }
    if (!salesDuplicate) salesDupConfirmed = false;
    renderSalesOverlapNotice();
    updateApplyButtonState();
  }, 250);
}

function buildSalesPeriodHtml() {
  const det = salesDetected || {};
  let note;
  if (det.ambiguous) note = 'The report\'s dates could be read two ways. Choose the correct one or enter the dates.';
  else if (salesPeriodStart && det.source === 'report') note = 'Detected from the report';
  else note = 'Not found, enter the dates';
  let pick = '';
  if (det.ambiguous && det.candidates) {
    const opts = ['dmy', 'mdy'].filter(k => det.candidates[k]).map(k => {
      const c = det.candidates[k];
      return `<option value="${k}">${escapeHtml(formatSalesRange(c.from, c.to))}</option>`;
    }).join('');
    pick = `<select class="field-select" id="salesPeriodPick"><option value="">Choose...</option>${opts}</select>`;
  }
  return `<div class="sales-period-box">
    <div class="sales-period-row">
      <div><label class="field-label" for="salesDateFrom">Sales from</label><input type="date" class="field-input" id="salesDateFrom" value="${salesPeriodStart || ''}" max="${salesTodayPlusOne()}"></div>
      <div><label class="field-label" for="salesDateTo">Sales to</label><input type="date" class="field-input" id="salesDateTo" value="${salesPeriodEnd || ''}" max="${salesTodayPlusOne()}"></div>
    </div>
    ${pick}
    <div class="field-help" id="salesPeriodNote">${escapeHtml(note)}</div>
    <div id="salesOverlapNotice"></div>
  </div>`;
}

function wireSalesPeriodInputs() {
  const from = document.getElementById('salesDateFrom');
  const to = document.getElementById('salesDateTo');
  if (!from || !to) return;
  const onChange = () => {
    salesPeriodStart = from.value || null;
    salesPeriodEnd = to.value || null;
    updateApplyButtonState();
    refreshSalesOverlaps();
  };
  from.addEventListener('input', onChange);
  to.addEventListener('input', onChange);
  const pick = document.getElementById('salesPeriodPick');
  if (pick) pick.addEventListener('change', () => {
    const c = salesDetected && salesDetected.candidates && salesDetected.candidates[pick.value];
    if (!c) return;
    from.value = salesPeriodStart = c.from;
    to.value = salesPeriodEnd = c.to;
    updateApplyButtonState();
    refreshSalesOverlaps();
  });
  renderSalesOverlapNotice();
}

function showSalesDetail() {
  // Wake the backend (no database) before the user uploads anything.
  try { fetch(API_BASE + '/ping').catch(() => {}); } catch (e) { /* optional */ }
  const content = document.getElementById('salesContainer');
  if (!content) return;
  content.innerHTML = `
    <div class="purchase-register-toolbar">
      <div>
        <div class="purchase-register-title">Sales</div>
        <div class="purchase-register-subtitle">Import POS reports and track sales</div>
      </div>
    </div>

    <div id="salesUploadSection" class="sales-summary-card ${can('settings', 'manage') ? '' : 'hidden'}" style="margin-top:0;">
      <div class="sales-summary-header">
        <div class="sales-summary-title">Upload Sales CSV</div>
        <div class="sales-summary-desc">Import a CSV or XLSX sales report from your POS.</div>
      </div>
      <label class="file-upload-wrap" for="salesCsvFile">
        <span class="file-upload-btn">Choose CSV or XLSX File</span>
        <span class="file-upload-filename" id="salesCsvFileName">No file selected</span>
      </label>
      <input type="file" id="salesCsvFile" accept=".csv,.xlsx" class="file-upload-input">
      <div id="salesImportPreview"></div>
    </div>

    <div class="sales-summary-card">
      <div class="sales-summary-header">
        <div class="sales-summary-title">Sales Summary</div>
        <div class="sales-summary-desc">Track sales, recipes, inventory deductions, and imported sales reports.</div>
      </div>
      <div class="segmented-control" id="salesPeriodControl">
        <button class="segmented-btn active" data-period="today">Today</button>
        <button class="segmented-btn" data-period="7days">Last 7 days</button>
        <button class="segmented-btn" data-period="30days">Last 30 days</button>
        <button class="segmented-btn" data-period="month">This Month</button>
      </div>
    </div>

    <div id="salesOverviewSection" class="sales-summary-card">
      <div class="sales-summary-header">
        <div class="sales-summary-title">Sales Overview</div>
      </div>
      <div id="salesOverviewContent"></div>
    </div>

    <details class="sales-block" id="salesImportBatchesSection">
      <summary class="sales-block-summary">
        <span class="sales-block-text">
          <span class="sales-block-title">Import history</span>
          <span class="sales-block-desc">Sales reports imported so far, with their dates. Edit a date or cancel an import here.</span>
        </span>
        <span class="sales-block-badge" id="importHistoryBadge">-</span>
      </summary>
      <div class="sales-block-body" id="salesImportBatchesContent"></div>
    </details>

    <details class="sales-block" id="salesRecordsBlock" open></details>

    <details class="sales-block" id="salesUnmappedBlock"></details>
  `;

  document.getElementById('salesCsvFile').addEventListener('change', handleSalesFileSelect);

  document.querySelectorAll('#salesPeriodControl .segmented-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#salesPeriodControl .segmented-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      loadSalesSummary(btn.dataset.period);
    });
  });

  loadSalesSummary('today');
  loadSalesImportHistory();
  renderSalesRecordsBlock();
  renderUnmappedBlock();
}

async function handleSalesFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;
  const nameEl = document.getElementById('salesCsvFileName');
  if (nameEl) nameEl.textContent = file.name;
  const formData = new FormData();
  formData.append('file', file);
  const status = ensureSalesUploadStatus();
  status.innerHTML = '<span class="loading-spinner" style="display:inline-block;width:16px;height:16px;vertical-align:middle;margin-right:8px;"></span>Reading the report...';
  const slowTimer = setTimeout(() => {
    status.innerHTML = '<span class="loading-spinner" style="display:inline-block;width:16px;height:16px;vertical-align:middle;margin-right:8px;"></span>The server is waking up, this can take up to a minute.';
  }, 8000);
  try {
    // Preview only reads: safe to repeat once automatically.
    const data = await apiUpload('/pos/sales/import/preview', formData, { retryOnce: true });
    status.innerHTML = '';
    salesFileHash = data.fileHash;
    salesPeriodStart = data.periodStart;
    salesPeriodEnd = data.periodEnd;
    salesDetected = data.detectedPeriod || null;
    salesOverlaps = data.overlaps || [];
    salesDuplicate = data.duplicate || null;
    salesProbe = data.probe || null;
    salesDupConfirmed = false;
    salesItems = data.items;
    renderSalesPreview();
  } catch (err) {
    status.innerHTML = `<div class="warn-box">${escapeHtml(err.transient ? 'The server did not respond. It may still be waking up.' : (err.message || 'Could not read the report.'))}
      <div style="margin-top:var(--space-2);"><button class="btn btn-ghost btn-small" id="salesUploadRetry" type="button">Retry</button></div></div>`;
    document.getElementById('salesUploadRetry').addEventListener('click', () => handleSalesFileSelect({ target: { files: [file] } }));
  } finally {
    clearTimeout(slowTimer);
  }
}

function ensureSalesUploadStatus() {
  let el = document.getElementById('salesUploadStatus');
  if (!el) {
    el = document.createElement('div');
    el.id = 'salesUploadStatus';
    el.className = 'field-help';
    const anchor = document.getElementById('salesImportPreview');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor);
  }
  return el;
}

function buildMappingOptionsHtml(item) {
  let html = '<option value="">-- Select --</option>';

  // Duplicate item names can exist (e.g. the same product entered twice).
  // Left unlabeled, two identically-named options are impossible to tell
  // apart when mapping a POS product by hand. Disambiguate only when a
  // duplicate actually has a configured serving, by naming that serving -
  // never with any "not configured" text: an item with no serving
  // configuration is always shown as plain its stock name, exactly like
  // any other (non-duplicate) item. Display-only, no effect on how
  // mappings are resolved or which item ID is stored.
  const nameCounts = new Map();
  state.categories.forEach(cat => {
    cat.items.forEach(it => {
      if (it.prepRecipeId) return;
      const key = (it.name || '').trim().toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
    });
  });

  function disambiguatedLabel(it) {
    if (!it.servingName) return it.name;
    const key = (it.name || '').trim().toLowerCase();
    if ((nameCounts.get(key) || 0) < 2) return it.name;
    const hint = `${it.servingName} ${it.salesVolume != null ? it.salesVolume : ''}${it.salesVolumeUnit || ''}`.trim();
    return `${it.name} — ${hint}`;
  }

  // Inventory items grouped by category
  state.categories.forEach(cat => {
    const group = document.createElement('optgroup');
    group.label = cat.name || 'Uncategorised';
    cat.items.forEach(it => {
      if (it.prepRecipeId) return;
      const selected = item.matched && item.type === 'inventory' && item.itemId === it.id ? ' selected' : '';
      group.innerHTML += `<option value="${it.id}" data-mapping-type="inventory"${selected}>${escapeHtml(disambiguatedLabel(it))}</option>`;
    });
    if (group.children.length) {
      html += group.outerHTML;
    }
  });

  // Recipe group
  const recipes = (recipeState && Array.isArray(recipeState.recipes)) ? recipeState.recipes.filter(r => r.kind !== 'prep') : [];
  if (recipes.length) {
    const recipeGroup = document.createElement('optgroup');
    recipeGroup.label = 'Recipes';
    recipes.forEach(r => {
      const selected = item.matched && item.type === 'recipe' && item.recipeId === r.id ? ' selected' : '';
      recipeGroup.innerHTML += `<option value="${r.id}" data-mapping-type="recipe"${selected}>${escapeHtml(r.name || 'Unnamed Recipe')}</option>`;
    });
    html += recipeGroup.outerHTML;
  }

  return html;
}

function buildUnitOptionsHtml(selectedUnit) {
  let html = '<option value="">-- Select unit --</option>';
  // Volume units (ml, cl, dl, L) + the restaurant's own serving units (Settings > Serving units).
  const opts = (appConfig.units || []).filter(u => ['ml', 'cl', 'dl', 'l'].includes(String(u.value).toLowerCase())).map(u => ({ value: u.value, label: u.label }))
    .concat((window.servingUnits || []).map(s => ({ value: s.name, label: s.name })));
  const sel = String(selectedUnit || '').toLowerCase();
  const knownValues = new Set(opts.map(u => String(u.value).toLowerCase()));
  opts.forEach(u => {
    const selected = String(u.value).toLowerCase() === sel ? ' selected' : '';
    html += `<option value="${escapeHtml(u.value)}"${selected}>${escapeHtml(u.label)}</option>`;
  });
  // A configured serving name (Item Configuration's "Serving as" field,
  // e.g. "Shot", "Glass" - any restaurant-defined name) is free text and
  // may not be part of the app's general unit vocabulary. Make sure it
  // can still be shown/selected as the default in this same Unit control.
  if (selectedUnit && !knownValues.has(sel)) {
    html += `<option value="${escapeHtml(selectedUnit)}" selected>${escapeHtml(selectedUnit)}</option>`;
  }
  return html;
}

function getSalesPreviewBadge(item) {
  if (item.type === 'inventory' && item.matched) {
    return '<span class="badge-active">📦 Inventory · ✓ Found</span>';
  }
  if (item.type === 'recipe' && item.matched) {
    return '<span class="badge-active">🥃 Recipe · ✓ Found</span>';
  }
  if (item.type === 'needs_attention') {
    return '<span class="badge-inactive">⚠ Needs attention</span>';
  }
  if (item.type === 'unresolved') {
    return '<span class="badge-inactive">⚠ Unresolved · Needs mapping</span>';
  }
  if (item.type === 'ambiguous') {
    return '<span class="badge-inactive">⚠ Ambiguous · Needs review</span>';
  }
  return item.matched
    ? '<span class="badge-active">✓ Matched</span>'
    : '<span class="badge-inactive">Needs mapping</span>';
}

/**
 * "R Quadis 16 cl x3 -> 48 cl -> 0.64 bottle" - what a "Sales report
 * names" row (Edit Item) read from this line. Only called for a row that
 * came from such a match (see 'stockReduction' in item below) - display
 * only, the backend always recalculates for real when Apply is clicked.
 */
function formatSalesNameBreakdown(item) {
  if (item.type === 'needs_attention') {
    return `<span style="color:var(--danger);">⚠ ${escapeHtml(item.error || "This item's Physical Volume isn't set.")}</span>`;
  }
  if (item.stockReduction === undefined || item.stockReduction === null) return '';

  const found = findItem(item.itemId);
  const stockUnit = (found && found.item && found.item.unit) || '';
  const qty = item.quantitySold;
  const svUnit = item.unit || '';
  const reduction = Number(item.stockReduction.toFixed(4));

  if (item.salesVolume !== null && item.salesVolume !== undefined) {
    if (stockUnit && svUnit.toLowerCase() === stockUnit.toLowerCase()) {
      return `x${qty} &rarr; ${reduction} ${escapeHtml(stockUnit)}`;
    }
    const total = qty * item.salesVolume;
    const totalStr = Number.isInteger(total) ? total : Number(total.toFixed(2));
    return `x${qty} &rarr; ${totalStr} ${escapeHtml(svUnit)} &rarr; ${reduction} ${escapeHtml(stockUnit)}`;
  }

  return `x${qty} &rarr; ${reduction} ${escapeHtml(stockUnit)}`;
}

// ---- Name suggestions (never applied without a click) ----
function salesSizeText(s) { return s ? `${s.amount} ${s.unit}` : ''; }

function salesAutoNote(item) {
  if (!item.autoMatched) return '';
  const size = item.parsedSize ? ` &middot; ${escapeHtml(salesSizeText(item.parsedSize))}` : '';
  return `<div class="wait-sub">Matched by words${size}${item.newSize ? ' &middot; <b>new serving size</b>' : ''}</div>`;
}

// One clear top candidate: a single suggestion, or only the first one has all its words in the POS name.
function salesClearTop(it) {
  if (it.matched || !it.suggestions || !it.suggestions.length) return false;
  const [a, b] = it.suggestions;
  return a.contained && (!b || !b.contained);
}

function salesSuggestionHtml(item, idx) {
  const list = (item.suggestions && item.suggestions.length) ? item.suggestions
    : (item.candidates || []).map(c => ({ ...c, size: item.parsedSize }));
  if (!list.length) return '';
  const size = item.parsedSize ? `<div class="wait-sub">Serving size read from the name: ${escapeHtml(salesSizeText(item.parsedSize))}</div>` : '';
  return `<div class="sales-suggest" data-idx="${idx}" style="margin-bottom:6px;">
    <div class="wait-sub">${item.type === 'ambiguous' ? 'Several match - choose one:' : 'Suggested:'}</div>
    <select class="field-select sales-suggest-select" id="suggestSelect_${idx}" style="width:auto;min-width:160px;display:inline-block;padding:8px 10px;font-size:0.82rem;">
      ${list.map((c, i) => `<option value="${i}">${escapeHtml(c.name)}${c.type === 'recipe' ? ' (recipe)' : ''}</option>`).join('')}</select>
    ${size}
    <button class="btn btn-gold btn-small sales-confirm-btn" data-idx="${idx}" type="button" style="min-height:44px;margin-top:4px;">Confirm</button></div>`;
}

const salesConfirmHistory = [];   // words added by confirmed names, for the "ignore this word" offer

function salesWordsOf(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\d+(?:[.,]\d+)?\s*(ml|cl|dl|l|oz)(?![a-z0-9])/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
}

async function salesConfirm(entries) {
  // entries: [{ idx, choice }]
  const confirmations = entries.map(({ idx, choice }) => {
    const it = salesItems[idx], sz = it.parsedSize;
    return choice.type === 'recipe'
      ? { name: it.sourceProductName, recipeId: choice.id }
      : { name: it.sourceProductName, itemId: choice.id, salesVolume: sz ? sz.amount : null, salesVolumeUnit: sz ? sz.unit : null };
  });
  try {
    await api.confirmSalesNames(confirmations);
  } catch (e) { toast(e.message || 'Could not save the names', true); return; }
  entries.forEach(({ idx, choice }) => {
    const it = salesItems[idx], sz = it.parsedSize;
    const posWords = salesWordsOf(it.sourceProductName), nameWords = new Set(salesWordsOf(choice.name));
    salesConfirmHistory.push(posWords.filter(w => !nameWords.has(w)));
    Object.assign(it, { matched: true, suggestions: null, candidates: null, autoMatched: false });
    if (choice.type === 'recipe') Object.assign(it, { type: 'recipe', recipeId: choice.id, recipeName: choice.name, itemId: null, itemName: null });
    else Object.assign(it, { type: 'inventory', itemId: choice.id, itemName: choice.name, recipeId: null, recipeName: null, unit: sz ? sz.unit : it.unit });
  });
  toast(entries.length === 1 ? 'Name saved - it will be remembered.' : `${entries.length} names saved - they will be remembered.`);
  renderSalesPreview();
  salesOfferIgnoreWord();
}

function wireSalesSuggestions(root) {
  root.querySelectorAll('.sales-confirm-btn').forEach(btn => btn.addEventListener('click', () => {
    const idx = parseInt(btn.dataset.idx, 10), it = salesItems[idx];
    const list = (it.suggestions && it.suggestions.length) ? it.suggestions : (it.candidates || []);
    const choice = list[parseInt(document.getElementById('suggestSelect_' + idx).value, 10)];
    if (choice) salesConfirm([{ idx, choice }]);
  }));
  const all = document.getElementById('salesConfirmAll');
  if (all) all.addEventListener('click', () => {
    const entries = [];
    salesItems.forEach((it, idx) => { if (salesClearTop(it)) entries.push({ idx, choice: it.suggestions[0] }); });
    if (entries.length) salesConfirm(entries);
  });
}

// After 3 confirmed names share the same extra word: offer once to ignore it from now on.
function salesOfferIgnoreWord() {
  const counts = new Map();
  salesConfirmHistory.slice(-30).forEach(ws => new Set(ws).forEach(w => counts.set(w, (counts.get(w) || 0) + 1)));
  const itemWords = new Set((state.categories || []).flatMap(c => c.items.flatMap(i => salesWordsOf(i.name))));
  let offered = [];
  try { offered = JSON.parse(localStorage.getItem('sc:ignoreOffered') || '[]'); } catch (e) { offered = []; }
  const cur = (settingsData && settingsData.salesReport && settingsData.salesReport.ignoreWords) || [];
  const word = Array.from(counts.entries()).find(([w, n]) => n >= 3 && w.length > 0 && !itemWords.has(w) && !offered.includes(w) && !cur.map(x => x.toLowerCase()).includes(w));
  if (!word) return;
  const w = word[0];
  try { offered.push(w); localStorage.setItem('sc:ignoreOffered', JSON.stringify(offered.slice(-100))); } catch (e) { /* ignore */ }
  openConfirm('Ignore this word?', `Ignore "<b>${escapeHtml(w)}</b>" when matching from now on? Your product names stay as they are.`, async () => {
    try {
      const base = (settingsData && settingsData.salesReport) || { dateFormat: 'auto', readSizeFromName: true };
      const payload = { ...base, ignoreWords: cur.concat([w]) };
      await api.updateSettings('salesReport', payload);
      if (settingsData) settingsData.salesReport = payload;
      toast(`"${w}" will be ignored when matching.`);
    } catch (e) { toast(e.message || 'Could not save', true); }
  }, 'Ignore it', 'Not now');
}

function renderSalesPreview() {
  const previewDiv = document.getElementById('salesImportPreview');
  if (!previewDiv) return;
  if (!salesItems.length) {
    previewDiv.innerHTML = '<p style="font-size:0.82rem;color:var(--paper-faint);">No items to preview.</p>';
    return;
  }

  let html = buildSalesPeriodHtml();
  const waitingItems = salesItems.filter(it => !it.matched);
  const confirmable = salesItems.filter(salesClearTop);
  if (waitingItems.length * 2 > salesItems.length && waitingItems.some(it => (it.suggestions || []).length)) {
    html += `<div class="warn-box"><b>First time or new names?</b> Confirm each name once - it will be remembered.
      ${confirmable.length ? `<div style="margin-top:var(--space-2);"><button class="btn btn-gold btn-small" id="salesConfirmAll" type="button">Confirm all suggestions (${confirmable.length})</button></div>` : ''}</div>`;
  } else if (confirmable.length) {
    html += `<div style="margin-top:var(--space-2);"><button class="btn btn-ghost btn-small" id="salesConfirmAll" type="button">Confirm all suggestions (${confirmable.length})</button></div>`;
  }
  const readyCount = salesItems.length - waitingItems.length;
  html += `<div class="ready-banner" style="margin-top:var(--space-2);">Ready: ${readyCount} line${readyCount === 1 ? '' : 's'}</div>`;
  if (waitingItems.length) {
    html += `<div class="warn-box">Waiting: ${waitingItems.length} product${waitingItems.length === 1 ? '' : 's'} - these will not change stock until they are set up.
      <div class="wait-sub">${waitingItems.map(it => `${escapeHtml(it.sourceProductName)} (${it.quantitySold})`).join(', ')}</div></div>`;
  }
  html += `<table class="staff-table" style="margin-top:var(--space-2);">
    <thead><tr><th>POS Product</th><th>Resolved To</th><th>Qty Sold</th><th>Unit</th><th>Status</th></tr></thead><tbody>`;

  salesItems.forEach((item, idx) => {
    const badge = getSalesPreviewBadge(item);
    const isSalesNameRow = 'stockReduction' in item;
    let resolvedTo = '';
    let unitControl = '—';
    let needsAttention = item.type === 'needs_attention' || item.type === 'unresolved' || item.type === 'ambiguous';

    if (isSalesNameRow) {
      // A "Sales report names" row (Edit Item) already resolved this
      // line exactly - show what it read instead of a manual picker.
      resolvedTo = `<div>${escapeHtml(item.itemName || '—')}</div>
        <div style="font-size:0.72rem;color:var(--paper-faint);margin-top:2px;">${formatSalesNameBreakdown(item)}</div>`;
      unitControl = escapeHtml(item.unit || '—');
    } else if (item.matched && item.type === 'inventory') {
      resolvedTo = escapeHtml(item.itemName || '—') + salesAutoNote(item);
    } else if (item.matched && item.type === 'recipe') {
      resolvedTo = escapeHtml(item.recipeName || '—') + salesAutoNote(item);
    } else {
      resolvedTo = salesSuggestionHtml(item, idx);
      resolvedTo += `<select class="field-select sales-map-select" id="mapSelect_${idx}" style="width:auto;min-width:160px;display:inline-block;padding:8px 10px;font-size:0.82rem;">${buildMappingOptionsHtml(item)}</select>`;
      if (needsAttention) {
        resolvedTo += `<button class="btn btn-ghost btn-small sales-map-btn" data-idx="${idx}" type="button" style="margin-top:6px;min-height:44px;">Map…</button>`;
      }
    }

    if (!isSalesNameRow && item.type === 'inventory') {
      let defaultUnit = item.unit || '';

      // If no explicit CSV/mapping unit was provided, default to this
      // item's configured serving name (Item Configuration is the source
      // of truth for what a serving is - "Shot"/"Glass" are only examples).
      // Falls back to the item's stock unit when no serving is configured.
      if (!defaultUnit && item.matched && item.itemId) {
        const resolvedItem = findItem(item.itemId);
        if (resolvedItem && resolvedItem.item) {
          defaultUnit = resolvedItem.item.servingName || resolvedItem.item.unit || '';
          item.unit = defaultUnit || null; // keep for apply payload
        }
      }

      unitControl = `<select class="field-select sales-unit-select" id="unitSelect_${idx}" style="width:auto;min-width:100px;display:inline-block;padding:8px 10px;font-size:0.82rem;">${buildUnitOptionsHtml(defaultUnit)}</select>`;
    }

    html += `<tr${needsAttention ? ' style="background:rgba(224,80,63,0.06);"' : ''}>
      <td>${escapeHtml(item.sourceProductName)}</td>
      <td>${resolvedTo}</td>
      <td>${item.quantitySold}</td>
      <td>${unitControl}</td>
      <td>${badge}</td>
    </tr>`;
  });

  html += '</tbody></table>';
  html += `<button id="applySalesBtn" class="btn btn-gold btn-small" style="margin-top:var(--space-2);" ${!salesCanApply() ? 'disabled' : ''}>Import</button>`;
  previewDiv.innerHTML = html;
  wireSalesPeriodInputs();
  wireSalesSuggestions(previewDiv);

  salesItems.forEach((item, idx) => {
    const mapSelect = document.getElementById(`mapSelect_${idx}`);
    if (mapSelect) {
      mapSelect.addEventListener('change', async (e) => {
        const selectedOption = e.target.selectedOptions[0];
        const value = e.target.value;
        const mappingType = selectedOption ? selectedOption.dataset.mappingType : null;
        if (!value || !mappingType) {
          // If cleared, set unmatched but keep type from backend?
          item.matched = false;
          renderSalesPreview();
          return;
        }

        try {
          if (mappingType === 'recipe') {
            await api.saveSalesMapping(item.sourceProductName, null, value);
            item.itemId = null;
            item.itemName = null;
            item.recipeId = value;
            item.recipeName = selectedOption.textContent;
            item.type = 'recipe';
          } else {
            await api.saveSalesMapping(item.sourceProductName, value, null);
            item.itemId = value;
            item.itemName = selectedOption.textContent;
            item.recipeId = null;
            item.recipeName = null;
            item.type = 'inventory';
          }

          // Clear any unit carried over from the previous mapping so the
          // next render recomputes the right default (configured serving,
          // else stock unit) for whatever is now selected.
          item.unit = null;

          item.matched = true;
          renderSalesPreview();
          toast('Mapping saved.');
        } catch (err) {
          toast(err.message || 'Failed to save mapping', true);
        }
      });
    }

    const unitSelect = document.getElementById(`unitSelect_${idx}`);
    if (unitSelect) {
      unitSelect.addEventListener('change', (e) => {
        item.unit = e.target.value || null;
      });
    }

    const mapBtn = previewDiv.querySelector(`.sales-map-btn[data-idx="${idx}"]`);
    if (mapBtn) {
      mapBtn.addEventListener('click', () => {
        const select = document.getElementById(`mapSelect_${idx}`);
        const selectedOption = select ? select.selectedOptions[0] : null;
        const mappingType = selectedOption ? selectedOption.dataset.mappingType : null;
        if (!select || !select.value || mappingType !== 'inventory') {
          toast('Select an inventory item above first.', true);
          return;
        }
        const found = findItem(select.value);
        if (!found || !found.item) {
          toast('Item not found.', true);
          return;
        }
        window.eiSalesNamePrefill = item.sourceProductName;
        openEditItem(found.item);
      });
    }
  });

  const applyBtn = document.getElementById('applySalesBtn');
  if (applyBtn) {
    applyBtn.addEventListener('click', async () => {
      if (!salesCanApply()) return;

      applyBtn.disabled = true;
      applyBtn.textContent = 'Applying…';

      try {
        const applyRes = await api.applySalesImport(
          salesFileHash,
          salesPeriodStart,
          salesPeriodEnd,
          salesItems.map(it => ({
            itemId: it.itemId || undefined,
            recipeId: it.recipeId || undefined,
            sourceProductName: it.sourceProductName,
            quantitySold: it.quantitySold,
            unit: it.type === 'inventory' ? (it.unit || null) : null,
            reportUnit: it.reportUnit || null
          })),
          salesDuplicate && salesDupConfirmed
        );

        toast(applyRes && applyRes.waiting
          ? `Imported: ${applyRes.applied} applied, ${applyRes.waiting} waiting (no stock change until set up).`
          : 'Sales imported successfully. Inventory has been updated.');

        salesFileHash = null;
        salesPeriodStart = null;
        salesPeriodEnd = null;
        salesDetected = null;
        salesOverlaps = [];
        salesDuplicate = null;
        salesProbe = null;
        salesDupConfirmed = false;
        salesItems = [];
        document.getElementById('salesCsvFile').value = '';
        renderSalesPreview();
        loadInventory();
        loadSalesSummary('today');
        loadSalesImportHistory();
        reloadSalesRecords();
        renderUnmappedBlock();
      } catch (err) {
        if (err.code === 'SALES_IMPORT_ALREADY_EXISTS') {
          toast('This sales report has already been imported.', true);
        } else {
          toast(err.message || 'Failed to apply sales', true);
        }
      } finally {
        applyBtn.disabled = false;
        applyBtn.textContent = 'Import';
      }
    });
  }
}
async function loadSalesSummary(period) {
  const overviewDiv = document.getElementById('salesOverviewContent');
  if (!overviewDiv) return;

  const cacheKey = CACHE_KEYS.salesSummary + ':v2:' + period;
  const cached = getSessionCache(cacheKey);
  if (cached) {
    renderSalesOverview(cached);
    return;
  }

  overviewDiv.innerHTML = '<div class="loading-spinner" style="margin:1rem auto;"></div>';

  try {
    const data = await api.getSalesSummary(period);
    const totals = (data && data.totals) || null;
    if (!totals) throw new Error('no totals');
    setSessionCache(cacheKey, totals);
    renderSalesOverview(totals);
  } catch (err) {
    overviewDiv.innerHTML = '<div class="sales-state-box">Failed to load sales data. <button class="btn btn-ghost btn-small" id="ovRetry" type="button">Retry</button></div>';
    const rb = document.getElementById('ovRetry'); if (rb) rb.addEventListener('click', () => loadSalesSummary(period));
  }
}

function renderSalesOverview(t) {
  const overviewDiv = document.getElementById('salesOverviewContent');
  if (!overviewDiv) return;
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const tile = (num, label, sub, warn, tap) => `<${tap ? 'button type="button" data-tap="1"' : 'div'} class="sales-overview-card${warn && num > 0 ? ' warn' : ''}${num === 0 ? ' zero' : ''}" style="${num === 0 ? 'opacity:.75;' : ''}${warn && num > 0 ? 'border-color:var(--warn,#c9892b);' : ''}${tap ? 'text-align:left;font:inherit;color:inherit;cursor:pointer;' : ''}">
      <div class="sales-overview-num"${warn && num > 0 ? ' style="color:var(--warn,#c9892b);"' : ''}>${num}</div>
      <div class="sales-overview-label">${label}</div>
      <div class="wait-sub">${sub}</div></${tap ? 'button' : 'div'}>`;
  const items = Math.round(n(t.items) * 10) / 10;
  overviewDiv.innerHTML = `<div class="sales-overview-grid" style="grid-template-columns:1fr 1fr;">
    ${tile(n(t.products), 'Products sold', 'Different products', false, false)}
    ${tile(items, 'Items sold', 'Sales counted' + (n(t.itemsExcludedLines) ? ` (${n(t.itemsExcludedLines)} line${n(t.itemsExcludedLines) === 1 ? '' : 's'} without a serving size left out)` : ''), false, false)}
    ${tile(n(t.unresolved), 'Unresolved', 'Waiting lines, stock not deducted', true, true)}
    ${tile(n(t.unmatched), 'Unmatched', 'Products with no item or recipe', true, false)}
  </div>`;
  const w = overviewDiv.querySelector('[data-tap]');
  if (w) w.addEventListener('click', () => {
    const blk = document.getElementById('salesUnmappedBlock');
    if (blk) { blk.open = true; blk.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
}

const importPeriod = periodNewState();

async function loadSalesImportHistory() {
  const container = document.getElementById('salesImportBatchesContent');
  if (!container) return;
  const reload = () => loadSalesImportHistory();
  try {
    let bar = document.getElementById('impPeriodBar');
    if (!bar) {
      container.innerHTML = '<div id="impPeriodBar"></div><div id="impList"><div class="loading-spinner" style="margin:1rem auto;"></div></div>';
      bar = document.getElementById('impPeriodBar');
    }
    renderSimpleToolbar(bar, importPeriod, reload);
    const list = document.getElementById('impList');
    if (periodIsMonthList(importPeriod, false)) {
      const d = await apiCall('GET', '/pos/sales/import/history?' + periodParams(importPeriod, false, new URLSearchParams({ summary: 'months' })));
      const months = d.months || [];
      const badge = document.getElementById('importHistoryBadge');
      if (badge) badge.textContent = months.reduce((n, m) => n + m.imports, 0);
      renderMonthAccordion(list, months, importPeriod, {
        empty: 'No sales imports recorded yet.',
        summary: (m) => `<b>${m.imports}</b> import${m.imports === 1 ? '' : 's'}${m.cancelled ? ` · ${m.cancelled} cancelled` : ''}`,
        loadBody: async (month, el) => {
          el.innerHTML = '<div class="loading-spinner" style="margin:1rem auto;"></div>';
          try {
            const r = await apiCall('GET', '/pos/sales/import/history?month=' + month);
            renderSalesImportHistory(r.imports || [], el);
          } catch (e) { periodShowError(el, 'sales imports', e, 'GET /pos/sales/import/history?month', () => loadSalesImportHistory()); }
        }
      });
      return;
    }
    const data = await apiCall('GET', '/pos/sales/import/history?' + periodParams(importPeriod, false));
    const imports = (data && Array.isArray(data.imports)) ? data.imports : [];
    renderSalesImportHistory(imports, list);
    if (!imports.length) { list.innerHTML = periodEmptyHtml(importPeriod); wirePeriodEmpty(list, importPeriod, reload); }
  } catch (err) {
    periodSetBadge('importHistoryBadge', null);
    periodShowError(document.getElementById('impList') || container, 'sales imports', err, 'GET /pos/sales/import/history', reload);
  }
}

function renderSalesImportHistory(imports, target) {
  const container = target || document.getElementById('salesImportBatchesContent');
  if (!container) return;

  const badge = document.getElementById('importHistoryBadge');
  if (badge && !(target && target.closest('.cat-card'))) badge.textContent = imports.length;
  if (!imports.length) {
    container.innerHTML = '<div class="sales-state-box">No sales imports recorded yet.</div>';
    return;
  }

  let html = '';
  imports.forEach(imp => {
    const created = imp.createdAt ? new Date(imp.createdAt) : null;
    const dateLabel = created && !isNaN(created) ? fmtDate(created) : '';
    const timeLabel = created && !isNaN(created) ? fmtTime(created) : '';
    const statusBadge = imp.status === 'cancelled'
      ? '<span class="badge-inactive">CANCELLED</span>'
      : '<span class="badge-active">ACTIVE</span>';
    const products = imp.items || [];
    const productCount = products.length;
    const totalSales = products.reduce((sum, p) => sum + (parseFloat(p.quantity) || 0), 0);

    html += `
      <div class="sales-import-batch" data-import-id="${imp.id}">
        <div class="sales-import-batch-header">
          <span class="sales-import-batch-time">${imp.salesDateFrom ? escapeHtml(formatSalesRange(imp.salesDateFrom, imp.salesDateTo)) : escapeHtml(dateLabel)}</span>
          ${statusBadge}
          <button class="sales-import-context-btn" data-import-id="${imp.id}" aria-label="Import actions">•••</button>
        </div>
        <div class="sales-import-batch-meta">${productCount} product${productCount === 1 ? '' : 's'} · ${totalSales} sales · imported ${escapeHtml(dateLabel)}${timeLabel ? ' ' + escapeHtml(timeLabel) : ''}${imp.importedByName ? ' by ' + escapeHtml(imp.importedByName) : ''}</div>
        ${imp.status === 'cancelled' ? '<div style="color:var(--paper-faint);font-size:0.74rem;margin-top:6px;">Stock deductions reversed</div>' : ''}
      </div>
    `;
  });

  container.innerHTML = html;

  container.querySelectorAll('.sales-import-context-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const importId = btn.dataset.importId;
      const importData = imports.find(i => i.id === importId);
      if (!importData) return;

      const menuItems = [
        {
          label: 'View import details',
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
          action: () => openSalesImportDetails(importData)
        }
      ];

      menuItems.push({
        label: 'Edit date',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
        action: () => openEditImportDate(importData)
      });

      if (importData.status !== 'cancelled') {
        menuItems.push({
          label: 'Cancel import',
          icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
          danger: true,
          action: () => confirmCancelSalesImport(importData.id)
        });
      }

      openCtx(btn, menuItems);
    });
  });
}

function openEditImportDate(imp) {
  const max = salesTodayPlusOne();
  openConfirm(
    'Edit sales dates',
    `<div class="sales-period-row">
      <div><label class="field-label" for="editImpFrom">Sales from</label><input type="date" class="field-input" id="editImpFrom" value="${imp.salesDateFrom || ''}" max="${max}"></div>
      <div><label class="field-label" for="editImpTo">Sales to</label><input type="date" class="field-input" id="editImpTo" value="${imp.salesDateTo || ''}" max="${max}"></div>
    </div>`,
    async () => {
      const from = document.getElementById('editImpFrom').value;
      const to = document.getElementById('editImpTo').value;
      try {
        await api.updateSalesImportPeriod(imp.id, from, to);
        clearSessionCache(CACHE_KEYS.salesImports);
        clearSessionCache(CACHE_KEYS.salesSummary);
        toast('Sales dates updated.');
        await loadSalesImportHistory();
        if (typeof reloadSalesRecords === 'function') reloadSalesRecords();
      } catch (err) {
        toast(err.message || 'Failed to update dates', true);
      }
    },
    'Save',
    'Cancel'
  );
}

function confirmCancelSalesImport(importId) {
  openConfirm(
    'Cancel Sales Import?',
    'This will reverse the stock deductions created by this sales import.<br>This action cannot be undone.',
    async () => {
      try {
        clearSessionCache(CACHE_KEYS.salesSummary);
        clearSessionCache(CACHE_KEYS.salesImports);
        clearSessionCache(CACHE_KEYS.inventory);

        await api.cancelSalesImport(importId);
        toast('Sales import cancelled and stock restored.');
        await loadSalesImportHistory();
        await loadSalesSummary('today');
        reloadSalesRecords();
        renderUnmappedBlock();
        await loadInventory();
      } catch (err) {
        toast(err.message || 'Failed to cancel sales import.', true);
      }
    },
    'Cancel Import'
  );
}

async function fillImportDetailLines(importId, box) {
  try {
    const d = await apiCall('GET', '/pos/sales/records/import-lines?importId=' + encodeURIComponent(importId));
    const rows = d.rows || [];
    box.innerHTML = rows.map(r => `
      <div class="sales-import-detail-item">
        <span class="sales-import-detail-name">${escapeHtml(r.name)}${r.notMatched ? ' <span class="status-chip">Not matched</span>' : ''}${r.flatpay ? `<div class="wait-sub">${escapeHtml(r.flatpay)}</div>` : ''}</span>
        <span class="sales-import-detail-qty">${soldHtml(r.primary, r.secondary)}</span>
      </div>`).join('') || '<div class="wait-sub">No lines.</div>';
  } catch (e) {
    box.innerHTML = `<div class="wait-sub">Couldn't load the lines: ${escapeHtml(e.message || '')}</div>`;
  }
}

function openSalesImportDetails(importData) {
  const modal = document.getElementById('salesImportDetailsModalOverlay');
  const content = document.getElementById('salesImportDetailsContent');
  const cancelBtn = document.getElementById('salesImportDetailsCancelBtn');
  if (!modal || !content) return;

  const created = importData.createdAt ? new Date(importData.createdAt) : null;
  const dateLabel = created && !isNaN(created) ? fmtDate(created) : '';
  const timeLabel = created && !isNaN(created) ? fmtTime(created) : '';
  const products = importData.items || [];
  const productCount = products.length;
  const totalSales = products.reduce((sum, p) => sum + (parseFloat(p.quantity) || 0), 0);

  let html = `
    <div style="margin-bottom:var(--space-2);color:var(--paper-dim);font-size:0.85rem;">
      ${escapeHtml(dateLabel)}${timeLabel ? ' · ' + escapeHtml(timeLabel) : ''}
      <br>Import #${escapeHtml(importData.id ? importData.id.slice(0, 8) : '')}
    </div>
    <div style="margin-bottom:var(--space-2);color:var(--paper-faint);font-size:0.78rem;">
      ${productCount} product${productCount === 1 ? '' : 's'} · ${totalSales} sales
    </div>
    <div style="border-top:1px solid var(--line);margin-top:var(--space-2);padding-top:var(--space-2);">
  `;

  html += '<div id="importDetailLines"><div class="loading-spinner" style="margin:1rem auto;"></div></div></div>';
  content.innerHTML = html;
  fillImportDetailLines(importData.id, document.getElementById('importDetailLines'));

  if (importData.status !== 'cancelled') {
    cancelBtn.classList.remove('hidden');
    cancelBtn.onclick = () => {
      closeModal(modal);
      confirmCancelSalesImport(importData.id);
    };
  } else {
    cancelBtn.classList.add('hidden');
    cancelBtn.onclick = null;
  }

  openModal(modal);
}

document.getElementById('salesImportDetailsCloseBtn').addEventListener('click', () => {
  closeModal(document.getElementById('salesImportDetailsModalOverlay'));
});

window.showSalesDetail = showSalesDetail;
window.handleSalesFileSelect = handleSalesFileSelect;
window.renderSalesPreview = renderSalesPreview;
window.loadSalesSummary = loadSalesSummary;
window.loadSalesImportHistory = loadSalesImportHistory;
window.openSalesImportDetails = openSalesImportDetails;