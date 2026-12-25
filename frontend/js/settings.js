'use strict';

async function loadSettings() {
  try {
    const data = await api.getSettings();
    settingsData = (data && data.settings) ? data.settings : data;
    showSettingsMenu();
  } catch (e) {
    toast('Could not load settings.', true);
  }
}

function showSettingsMenu() {
  if (typeof supportLeave === 'function') supportLeave();
  settingsSubPage = 'menu';
  const container = document.getElementById('settingsContainer');
  if (!container) return;
  container.innerHTML = '';

  const sections = [
    { key: 'inventoryConfig', title: 'Inventory Configuration', icon: '🗂️', desc: 'Categories, items, and purchase packages' },
    { key: 'inventory', title: 'Inventory Behaviour', icon: '📦', desc: 'Negative stock rules & warnings' },
    { key: 'salesReport', title: 'Sales Report Dates', icon: '📅', desc: 'How dates in imported sales reports are read' },
    { key: 'servingUnits', title: 'Serving units', icon: '🥃', desc: 'Glass, bottle, can... and their sizes' },
    { key: 'taxRates', title: 'Tax Rates', icon: '🧾', desc: 'Tax rates for categories and recipe VAT' },
    { key: 'staff', title: 'Staff Management', icon: '👥', desc: 'Manage staff accounts' },
    { key: 'permissions', title: 'Staff Permissions', icon: '🔐', desc: 'Control staff access' }
  ];

  if (!can('staff', 'view')) {
    const i = sections.findIndex(x => x.key === 'staff');
    if (i >= 0) sections.splice(i, 1);
  }

  if (can('audit', 'view')) {
    sections.push({ key: 'activityLog', title: 'Activity Log', icon: '📜', desc: 'Who changed what, and when' });
  }

  if (supportState.enabled   /* owner only: the server sets support.enabled for the owner */) {
    sections.push({ key: 'support', title: 'Help and feedback', icon: '💬', desc: 'Contact support and read replies' });
  }

  if (can('reports', 'view')) {
    sections.push({ key: 'reports', title: 'Reports', icon: '📊', desc: 'Sales, stock movement and waste' });
  }

  sections.forEach(sec => {
    const card = document.createElement('div');
    card.className = 'settings-menu-card';
    card.innerHTML = `
      <button class="cat-header">
        <div class="settings-menu-icon">${sec.icon}</div>
        <div class="cat-title-wrap" style="flex:1; text-align:left;">
          <div class="cat-name">${escapeHtml(sec.title)}${sec.key === 'support' ? ' <span class="sup-dot sup-menu-dot' + (supportState.unread > 0 ? '' : ' hidden') + '" aria-label="New reply"></span>' : ''}</div>
          <div class="settings-menu-desc">${escapeHtml(sec.desc)}</div>
        </div>
        <svg class="cat-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;"><path d="M9 18l6-6-6-6"/></svg>
      </button>
    `;
    card.querySelector('.cat-header').addEventListener('click', () => showSettingsDetail(sec.key));
    container.appendChild(card);
  });
}

function showSettingsDetail(sectionKey) {
  if (sectionKey !== 'support' && typeof supportLeave === 'function') supportLeave();
  settingsSubPage = sectionKey;
  const container = document.getElementById('settingsContainer');
  if (!container) return;
  const titles = {
    inventoryConfig: 'Inventory Configuration',
    inventory: 'Inventory Behaviour',
    salesReport: 'Sales Report Dates',
    activityLog: 'Activity Log',
    reports: 'Reports',
    taxRates: 'Tax Rates',
    servingUnits: 'Serving units',
    staff: 'Staff Management',
    permissions: 'Staff Permissions',
    support: 'Help and feedback'
  };
  const title = titles[sectionKey] || sectionKey;
  const descriptions = {
    inventoryConfig: 'Manage categories, items, and purchase packages.',
    inventory: 'Control how negative stock is handled and warned about.',
    salesReport: 'Choose how dates written in a sales report are interpreted.',
    activityLog: 'A read-only record of changes made in the app.',
    reports: 'Read-only sales and stock reports for a period.',
    taxRates: 'Manage tax rates and assign them to categories.',
    servingUnits: 'The units sales are counted in. Used in the import preview and on items.',
    staff: 'Create and manage staff accounts and their active status.',
    permissions: 'Control what staff members are allowed to do.',
    support: 'Send feedback, report a problem or ask a question. Replies appear here.'
  };
  container.innerHTML = `
    <button class="btn btn-ghost btn-small" id="settingsBackBtn" style="margin-bottom:var(--space-3);">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;"><path d="M15 18l-6-6 6-6"/></svg> Back
    </button>
    <div class="settings-detail-header">
      <div class="settings-detail-title">${escapeHtml(title)}</div>
      <div class="settings-detail-desc">${escapeHtml(descriptions[sectionKey] || '')}</div>
    </div>
    <div id="settingsDetailContent"></div>
  `;
  document.getElementById('settingsBackBtn').addEventListener('click', () => {
    if (typeof settingsLeaveGuard === 'function' && !settingsLeaveGuard(showSettingsMenu)) return;
    showSettingsMenu();
  });

  if (sectionKey === 'inventoryConfig') {
    showInventoryConfigDetail();
  } else if (sectionKey === 'inventory') {
    showInventoryBehaviourDetail();
  } else if (sectionKey === 'reports') {
    showReportsDetail();
  } else if (sectionKey === 'activityLog') {
    showActivityLogDetail();
  } else if (sectionKey === 'salesReport') {
    showSalesReportDetail();
  } else if (sectionKey === 'servingUnits') {
    showServingUnitsDetail();
  } else if (sectionKey === 'taxRates') {
    showTaxRatesDetail();
  } else if (sectionKey === 'staff') {
    showStaffManagementDetail();
  } else if (sectionKey === 'permissions') {
    showPermissionsDetail();
  } else if (sectionKey === 'support') {
    showSupportDetail();
  }
}

async function showInventoryConfigDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  content.innerHTML = '<div class="loading-spinner" style="margin:2rem auto;"></div>';
  try {
    await loadPackagesIfNeeded();
  } catch (e) {
    content.innerHTML = `<div class="empty-state show"><div>Could not load package data. ${escapeHtml(e.message)}</div></div>`;
    return;
  }
  renderInventoryConfig();
}

function renderInventoryConfig() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  let html = `<div class="staff-toolbar"><button class="btn btn-gold btn-small" id="icAddCategoryBtn">+ Add Category</button><button class="btn btn-ghost btn-small" id="icAddItemBtn">+ Add Item</button></div>`;
  if (!state.categories.length) {
    html += '<div class="empty-state show"><div>No categories yet.</div></div>';
  } else {
    state.categories.forEach(cat => {
        html += `<div class="settings-card${expandedState[cat.id] ? ' expanded' : ''}" style="margin-bottom:var(--space-3);" data-cat-id="${cat.id}">        <button class="settings-header ic-cat-header" type="button">
          <span class="section-title">${escapeHtml(cat.name)}</span>
          <span style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:0.72rem;color:var(--paper-faint);">${cat.items.length} item${cat.items.length === 1 ? '' : 's'}</span>
            <svg class="cat-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;width:18px;height:18px;"><path d="M6 9l6 6 6-6"/></svg>
          </span>
        </button>
        <div class="settings-body"><div style="padding-bottom:var(--space-2);">`;
      if (!cat.items.length) {
        html += `<div style="font-size:0.8rem;color:var(--paper-faint);padding:8px 0;">No items in this category.</div>`;
      } else {
        cat.items.forEach(it => {
                const volLabel = it.volume ? `${it.volume}${it.volumeUnit ? ' ' + it.volumeUnit : ''}` : '—';
                const salesLabel = it.salesVolume !== null && it.salesVolume !== undefined && it.salesVolumeUnit
                  ? `${it.salesVolume} ${it.salesVolumeUnit}`
                  : '—';
          const pkgs = packagesForItem(it.id);
          html += `<div style="border-top:1px solid var(--line);padding:10px 0;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <div>
                <div style="font-weight:700;font-size:0.9rem;color:var(--paper);">${escapeHtml(it.name)}</div>
                      <div style="font-size:0.72rem;color:var(--paper-faint);">Counted in: ${escapeHtml(it.unit || '—')} · Volume: ${escapeHtml(volLabel)} · Default serving: ${escapeHtml(salesLabel)}</div>
              </div>
              <div style="display:flex;gap:6px;">
                <button class="btn btn-ghost btn-small ic-edit-item-btn" data-item-id="${it.id}">Edit</button>
                <button class="btn btn-ghost btn-small ic-packages-btn" data-item-id="${it.id}">Packages</button>
              </div>
            </div>
            <div style="margin-top:6px;font-size:0.76rem;color:var(--paper-dim);">
              ${pkgs.length ? pkgs.map(p => `1 ${escapeHtml(p.package_unit)} = ${p.units_per_package} ${escapeHtml(pluralizeUnit(p.units_per_package, it.unit || 'units'))}${p.enabled ? '' : ' (disabled)'}`).join(' · ') : 'No packages configured yet.'}
            </div>
          </div>`;
        });
      }
      html += `</div></div></div>`;
    });
  }
  content.innerHTML = html;

        content.querySelectorAll('.ic-cat-header').forEach(h => {
          h.addEventListener('click', () => {
            const card = h.closest('.settings-card');
            const catId = card.dataset.catId;
            expandedState[catId] = !expandedState[catId];
            card.classList.toggle('expanded', expandedState[catId]);
            try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(expandedState)); } catch (e) { }
          });
        });
  const addCatBtn = document.getElementById('icAddCategoryBtn');
  if (addCatBtn) addCatBtn.addEventListener('click', () => openCatDialog('add'));
  const addItemBtn = document.getElementById('icAddItemBtn');
  if (addItemBtn) addItemBtn.addEventListener('click', () => {
    if (!state.categories.length) { toast('Add a category first.', true); return; }
    openItemPage('add');
  });
  content.querySelectorAll('.ic-edit-item-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const f = findItem(btn.dataset.itemId);
      if (f) openEditItem(f.item);
    });
  });
  content.querySelectorAll('.ic-packages-btn').forEach(btn => {
    btn.addEventListener('click', () => openPackageManager(btn.dataset.itemId));
  });
}

function showInventoryBehaviourDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  const ib = settingsData && settingsData.inventoryBehaviour ? settingsData.inventoryBehaviour : { negativeStockAllowed: false, showNegativeWarning: true };
  content.innerHTML = `
    <div class="toggle-row">
      <div class="toggle-row-text">
        <div class="toggle-row-title">Allow Negative Stock</div>
        <div class="toggle-row-desc">Lets item quantities go below zero when sales exceed available stock.</div>
      </div>
      <div class="toggle-3d">
        <input type="checkbox" id="ibNegativeStockAllowed" ${ib.negativeStockAllowed ? 'checked' : ''}>
        <label for="ibNegativeStockAllowed"><span class="thumb"></span></label>
        <div class="lights"><span class="light-off"></span><span class="light-on"></span></div>
      </div>
    </div>
    <div class="toggle-row">
      <div class="toggle-row-text">
        <div class="toggle-row-title">Show Negative Warning</div>
        <div class="toggle-row-desc">Displays an on-screen warning whenever an item's stock goes negative.</div>
      </div>
      <div class="toggle-3d">
        <input type="checkbox" id="ibShowNegativeWarning" ${ib.showNegativeWarning ? 'checked' : ''}>
        <label for="ibShowNegativeWarning"><span class="thumb"></span></label>
        <div class="lights"><span class="light-off"></span><span class="light-on"></span></div>
      </div>
    </div>
  `;
  const btn = document.createElement('button');
  btn.className = 'btn-save-premium';
  btn.textContent = 'Save Changes';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const payload = {
        negativeStockAllowed: document.getElementById('ibNegativeStockAllowed').checked,
        showNegativeWarning: document.getElementById('ibShowNegativeWarning').checked
      };
      await api.updateSettings('inventoryBehaviour', payload);
      toast('Inventory behaviour saved.');
    } catch (err) {
      toast(err.message || 'Save failed', true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  });
  content.appendChild(btn);
}

function showSalesReportDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  const cur = (settingsData && settingsData.salesReport && settingsData.salesReport.dateFormat) || 'auto';
  const opts = [
    ['auto', 'Auto (detect when unambiguous)'],
    ['dmy', 'Day / Month / Year'],
    ['mdy', 'Month / Day / Year'],
    ['ymd', 'Year - Month - Day']
  ];
  content.innerHTML = `
    <label class="field-label" for="srDateFormat">Sales report date format</label>
    <select class="field-select" id="srDateFormat">${opts.map(o => `<option value="${o[0]}"${o[0] === cur ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
    <div class="field-help">In Auto, a date that cannot be misread (such as 25/12/2025) is read directly; an ambiguous one (such as 05/06/2026) asks you to choose when you import.</div>
    <div class="field-label" style="margin-top:var(--space-4);">Ignore these words when matching</div>
    <div class="chip-row" id="srIgnoreChips" style="flex-wrap:wrap;"></div>
    <div style="display:flex;gap:var(--space-2);margin-top:var(--space-2);">
      <input class="field-input" id="srIgnoreInput" type="text" maxlength="30" placeholder="Add a word" autocomplete="off" style="flex:1;min-width:0;">
      <button class="btn btn-ghost" id="srIgnoreAdd" type="button" style="min-height:var(--tap);">Add</button>
    </div>
    <div class="field-help">Words left out of both the sales report name and your item names before they are compared, such as a prefix your POS adds. Matching still needs all other words to be the same.</div>
    <label class="dup-confirm" style="margin-top:var(--space-3);"><input type="checkbox" id="srReadSize" ${(settingsData && settingsData.salesReport && settingsData.salesReport.readSizeFromName === false) ? '' : 'checked'}>
      <span>Read serving size from product names</span></label>
    <div class="field-help">A size written in the name, such as "12 cl" or "0,33 l", is used as the serving size, so one item can cover several sizes.</div>
  `;
  let ignoreWords = ((settingsData && settingsData.salesReport && settingsData.salesReport.ignoreWords) || []).slice();
  const drawIgnore = () => {
    const box = document.getElementById('srIgnoreChips');
    box.innerHTML = ignoreWords.map((w, i) => `<button type="button" class="chip" data-i="${i}" aria-label="Remove ${escapeHtml(w)}">${escapeHtml(w)} &times;</button>`).join('') || '<span class="wait-sub">None</span>';
    box.querySelectorAll('.chip[data-i]').forEach(b => b.addEventListener('click', () => { ignoreWords.splice(parseInt(b.dataset.i, 10), 1); drawIgnore(); }));
  };
  const addIgnore = () => {
    const inp = document.getElementById('srIgnoreInput');
    const w = inp.value.trim();
    if (w && !ignoreWords.some(x => x.toLowerCase() === w.toLowerCase()) && ignoreWords.length < 50) ignoreWords.push(w);
    inp.value = ''; drawIgnore();
  };
  document.getElementById('srIgnoreAdd').addEventListener('click', addIgnore);
  document.getElementById('srIgnoreInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addIgnore(); } });
  drawIgnore();
  const btn = document.createElement('button');
  btn.className = 'btn-save-premium';
  btn.textContent = 'Save Changes';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      const pending = document.getElementById('srIgnoreInput').value.trim();
      if (pending && !ignoreWords.some(x => x.toLowerCase() === pending.toLowerCase())) ignoreWords.push(pending);
      const payload = { dateFormat: document.getElementById('srDateFormat').value, ignoreWords, readSizeFromName: document.getElementById('srReadSize').checked };
      await api.updateSettings('salesReport', payload);
      if (settingsData) settingsData.salesReport = payload;
      toast('Sales report settings saved.');
    } catch (err) {
      toast(err.message || 'Save failed', true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  });
  content.appendChild(btn);
}

async function showTaxRatesDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;

  const cached = getSessionCache(CACHE_KEYS.taxRates) || cachedTaxRatesData;
  if (cached) {
    cachedTaxRatesData = cached;
    renderTaxRatesList(cached);
    return;
  }

  content.innerHTML = '<div class="loading-spinner" style="margin:2rem auto;"></div>';
  try {
    const data = await api.listTaxRates();
    const payload = { rates: data.rates || [], categoriesMissingRate: data.categoriesMissingRate || [] };
    cachedTaxRatesData = payload;
    setSessionCache(CACHE_KEYS.taxRates, payload);
    renderTaxRatesList(payload);
  } catch (e) {
    content.innerHTML = `<div class="empty-state show"><div>Could not load tax rates. ${escapeHtml(e.message)}</div></div>`;
  }
}

function reloadTaxRatesDetail() {
  cachedTaxRatesData = null;
  clearSessionCache(CACHE_KEYS.taxRates);
  showTaxRatesDetail();
}

function renderTaxRatesList(data) {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  const rates = data.rates || [];
  const missing = data.categoriesMissingRate || [];

  let html = `<div class="staff-toolbar"><button class="btn btn-gold btn-small" id="addTaxRateBtn">+ Add Tax Rate</button></div>`;

  if (missing.length > 0) {
    const names = missing.map(c => escapeHtml(c.name)).join(', ');
    html += `<div class="empty-state show" style="text-align:left;"><div>${missing.length} categor${missing.length === 1 ? 'y has' : 'ies have'} no tax rate: ${names}</div></div>`;
  }

  if (rates.length === 0) {
    html += '<div class="empty-state show"><div>Add your tax rates (for example one for alcohol and one for food and soft drinks), then choose one on each category.</div></div>';
  } else {
    html += `<table class="staff-table"><thead><tr><th>Name</th><th>Percent</th><th>Categories</th><th></th></tr></thead><tbody>`;
    rates.forEach(r => {
      html += `<tr>
        <td data-label="Name">${escapeHtml(r.name)}</td>
        <td data-label="Percent">${r.percent}%</td>
        <td data-label="Categories">${r.categoryCount}</td>
        <td data-label="">
          <button class="btn btn-ghost btn-small edit-tax-rate-btn" data-id="${r.id}" data-name="${escapeHtml(r.name)}" data-percent="${r.percent}">Edit</button>
          <button class="btn btn-ghost btn-small delete-tax-rate-btn" data-id="${r.id}" data-name="${escapeHtml(r.name)}">Delete</button>
        </td>
      </tr>`;
    });
    html += '</tbody></table>';
  }

  html += `
    <div class="modal-overlay" id="taxRateFormOverlay" data-no-dismiss>
      <div class="modal-card">
        <div class="modal-title" id="taxRateFormTitle">Add Tax Rate</div>
        <label class="field-label" for="taxRateFormName">Name</label>
        <input class="field-input" id="taxRateFormName" type="text" maxlength="60" placeholder="e.g. Alcohol">
        <label class="field-label" for="taxRateFormPercent">Percent</label>
        <input class="field-input" id="taxRateFormPercent" type="number" min="0" max="100" step="0.01" placeholder="e.g. 21">
        <div class="modal-actions">
          <button class="btn btn-ghost" id="taxRateFormCancel">Cancel</button>
          <button class="btn btn-gold" id="taxRateFormConfirm">Save</button>
        </div>
      </div>
    </div>
  `;

  content.innerHTML = html;

  const openTaxRateForm = (mode, id, name, percent) => {
    editingTaxRateId = mode === 'edit' ? id : null;
    document.getElementById('taxRateFormTitle').textContent = mode === 'edit' ? 'Edit Tax Rate' : 'Add Tax Rate';
    document.getElementById('taxRateFormName').value = mode === 'edit' ? name : '';
    document.getElementById('taxRateFormPercent').value = mode === 'edit' ? percent : '';
    openModal(document.getElementById('taxRateFormOverlay'));
    setTimeout(() => document.getElementById('taxRateFormName').focus(), 250);
  };

  document.getElementById('addTaxRateBtn').addEventListener('click', () => openTaxRateForm('add'));
  content.querySelectorAll('.edit-tax-rate-btn').forEach(btn => {
    btn.addEventListener('click', () => openTaxRateForm('edit', btn.dataset.id, btn.dataset.name, btn.dataset.percent));
  });
  content.querySelectorAll('.delete-tax-rate-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const name = btn.dataset.name;
      openConfirm(
        'Delete Tax Rate',
        `Delete "${escapeHtml(name)}"? This cannot be undone.`,
        async () => {
          try {
            await api.deleteTaxRate(id);
            toast('Tax rate deleted.');
            reloadTaxRatesDetail();
          } catch (e) {
            toast(e.message || 'Failed to delete tax rate.', true);
          }
        },
        'Delete'
      );
    });
  });

  document.getElementById('taxRateFormCancel').addEventListener('click', () => {
    closeModal(document.getElementById('taxRateFormOverlay'));
    editingTaxRateId = null;
  });
  document.getElementById('taxRateFormConfirm').addEventListener('click', async () => {
    const name = document.getElementById('taxRateFormName').value.trim();
    const percent = document.getElementById('taxRateFormPercent').value;
    if (!name) { toast('Name is required.', true); return; }
    if (percent === '' || isNaN(parseFloat(percent)) || parseFloat(percent) < 0 || parseFloat(percent) > 100) {
      toast('Percent must be between 0 and 100.', true);
      return;
    }
    const btn = document.getElementById('taxRateFormConfirm');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      if (editingTaxRateId) {
        await api.updateTaxRate(editingTaxRateId, { name, percent: parseFloat(percent) });
        toast('Tax rate updated.');
      } else {
        await api.createTaxRate(name, parseFloat(percent));
        toast('Tax rate created.');
      }
      closeModal(document.getElementById('taxRateFormOverlay'));
      editingTaxRateId = null;
      reloadTaxRatesDetail();
    } catch (e) {
      toast(e.message || 'Failed to save tax rate.', true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save';
    }
  });
}

let editingStaffId = null;

async function showStaffManagementDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  if (!can('staff', 'view')) {
    content.innerHTML = '<div class="empty-state show"><div>You do not have permission to manage staff.</div></div>';
    return;
  }

  const cached = getSessionCache(CACHE_KEYS.staff) || cachedStaffData;
  if (cached) {
    cachedStaffData = cached;
    renderStaffList(cached);
    return;
  }

  content.innerHTML = '<div class="loading-spinner" style="margin:2rem auto;"></div>';
  try {
    const data = await api.listStaff();
    const staff = data.staff || [];
    cachedStaffData = staff;
    setSessionCache(CACHE_KEYS.staff, staff);
    renderStaffList(staff);
  } catch (e) {
    content.innerHTML = `<div class="empty-state show"><div>Could not load staff list. ${escapeHtml(e.message)}</div></div>`;
  }
}

function renderStaffList(staffArray) {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  const canCreate = can('staff', 'create');
  const canEdit = can('staff', 'edit');
  let html = '';
  if (canCreate) {
    html += `<div class="staff-toolbar"><button class="btn btn-gold btn-small" id="addStaffBtn">+ Add Staff</button></div>`;
  }
  if (!staffArray || staffArray.length === 0) {
    html += '<div class="empty-state show"><div>No staff members yet.</div></div>';
  } else {
    html += `<table class="staff-table"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th>Created</th>${canEdit ? '<th></th>' : ''}</tr></thead><tbody>`;
    staffArray.forEach(s => {
      const created = s.created_at ? new Date(s.created_at).toLocaleDateString() : '—';
      const statusBadge = s.is_active ? '<span class="badge-active">Active</span>' : '<span class="badge-inactive">Inactive</span>';
      const initial = escapeHtml((s.name || '?').trim().charAt(0).toUpperCase());
      html += `<tr>
        <td data-label="Name"><span class="staff-name-cell"><span class="staff-avatar">${initial}</span>${escapeHtml(s.name)}</span></td>
        <td data-label="Username">${escapeHtml(s.username || '—')}</td>
        <td data-label="Role"><span class="status-chip">${escapeHtml(s.role_name || (s.role === 'manager' ? 'Manager' : 'Staff'))}</span></td>
        <td data-label="Status">${statusBadge}</td>
        <td data-label="Created">${escapeHtml(created)}</td>
        ${canEdit ? `<td data-label="">${s.id === window.currentUserId ? '' : `<button class="btn btn-ghost btn-small edit-staff-btn" data-id="${s.id}" data-name="${escapeHtml(s.name)}" data-active="${s.is_active}" data-role="${escapeHtml(s.role_id || '')}">Edit</button>`}</td>` : ''}
      </tr>`;
    });
    html += '</tbody></table>';
  }
  content.innerHTML = html;

  if (canCreate) {
    document.getElementById('addStaffBtn').addEventListener('click', () => openStaffAddModal());
  }
  if (canEdit) {
    content.querySelectorAll('.edit-staff-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        openStaffEditModal(btn.dataset.id, btn.dataset.name, btn.dataset.active === 'true', btn.dataset.role);
      });
    });
  }
}

window.loadSettings = loadSettings;
window.showSettingsMenu = showSettingsMenu;
window.showSettingsDetail = showSettingsDetail;
window.showInventoryConfigDetail = showInventoryConfigDetail;
window.renderInventoryConfig = renderInventoryConfig;
window.showInventoryBehaviourDetail = showInventoryBehaviourDetail;
window.showTaxRatesDetail = showTaxRatesDetail;
window.renderTaxRatesList = renderTaxRatesList;
window.loadTaxRates = async function (force) {
  if (!force) {
    const cached = getSessionCache(CACHE_KEYS.taxRates) || cachedTaxRatesData;
    if (cached) { cachedTaxRatesData = cached; return cached; }
  }
  const data = await api.listTaxRates();
  const payload = { rates: data.rates || [], categoriesMissingRate: data.categoriesMissingRate || [] };
  cachedTaxRatesData = payload;
  setSessionCache(CACHE_KEYS.taxRates, payload);
  return payload;
};
window.showPermissionsDetail = showPermissionsDetail;
window.showStaffManagementDetail = showStaffManagementDetail;
window.renderStaffList = renderStaffList;
window.openStaffAddModal = openStaffAddModal;
window.openStaffEditModal = openStaffEditModal;

// ---- Serving units (Settings): add / rename / set size / reorder / delete ----
window.servingUnits = window.servingUnits || [];
async function loadServingUnits() {
  const d = await api.listServingUnits();
  window.servingUnits = d.units || [];
  return window.servingUnits;
}

async function showServingUnitsDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  content.innerHTML = '<div class="loading-spinner" style="margin:2rem auto;"></div>';
  try { await loadServingUnits(); } catch (e) {
    periodShowError(content, 'serving units', e, 'GET /serving-units', showServingUnitsDetail);
    return;
  }
  const list = window.servingUnits;
  const size = (u) => (u.sizeAmount ? `${u.sizeAmount} ${u.sizeUnit}` : 'No size');
  content.innerHTML = `<button class="btn btn-gold btn-small" id="suAdd" type="button">+ Add serving unit</button>
    <div class="su-list" style="margin-top:var(--space-3);display:grid;gap:var(--space-2);">${list.map((u, i) => `
      <div class="wait-card su-row" data-i="${i}" style="display:flex;align-items:center;gap:var(--space-2);">
        <div style="flex:1;min-width:0;overflow-wrap:anywhere;"><strong>${escapeHtml(u.name)}</strong><div class="wait-sub">${escapeHtml(size(u))}</div></div>
        <button class="btn btn-ghost btn-small su-up" type="button" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>&uarr;</button>
        <button class="btn btn-ghost btn-small su-down" type="button" aria-label="Move down" ${i === list.length - 1 ? 'disabled' : ''}>&darr;</button>
        <button class="btn btn-ghost btn-small su-edit" type="button">Edit</button>
      </div>`).join('') || '<div class="wait-sub">No serving units yet.</div>'}</div>`;
  document.getElementById('suAdd').addEventListener('click', () => openServingUnitModal(null));
  content.querySelectorAll('.su-row').forEach(row => {
    const i = parseInt(row.dataset.i, 10), u = list[i];
    row.querySelector('.su-edit').addEventListener('click', () => openServingUnitModal(u));
    const move = async (d) => {
      const o = list[i + d]; if (!o) return;
      try {
        await api.updateServingUnit(u.id, { name: u.name, sizeAmount: u.sizeAmount, sizeUnit: u.sizeUnit, sortOrder: o.sortOrder });
        await api.updateServingUnit(o.id, { name: o.name, sizeAmount: o.sizeAmount, sizeUnit: o.sizeUnit, sortOrder: u.sortOrder });
        showServingUnitsDetail();
      } catch (e) { toast(e.message || 'Could not reorder', true); }
    };
    row.querySelector('.su-up').addEventListener('click', () => move(-1));
    row.querySelector('.su-down').addEventListener('click', () => move(1));
  });
}

function openServingUnitModal(u) {
  const o = document.createElement('div');
  o.className = 'modal-overlay';
  o.setAttribute('data-no-dismiss', '');
  o.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true">
    <div class="modal-title">${u ? 'Edit serving unit' : 'New serving unit'}</div>
    <label class="field-label" for="suName">Name</label>
    <input class="field-input" id="suName" type="text" maxlength="40" autocomplete="off" value="${escapeHtml(u ? u.name : '')}">
    <div class="config-row">
      <div><label class="field-label" for="suSize">Size (optional)</label><input class="field-input" id="suSize" type="number" min="0" step="0.01" inputmode="decimal" value="${escapeHtml(u && u.sizeAmount ? u.sizeAmount : '')}"></div>
      <div><label class="field-label" for="suUnit">Unit</label><select class="field-select" id="suUnit">${['ml', 'cl', 'dl', 'l'].map(x => `<option value="${x}"${u && u.sizeUnit === x ? ' selected' : ''}>${x}</option>`).join('')}</select></div>
    </div>
    <div class="field-help" id="suErr" style="color:var(--danger);"></div>
    <div class="modal-actions">
      ${u ? '<button class="btn btn-danger" id="suDelete" type="button">Delete</button>' : ''}
      <button class="btn btn-ghost" id="suCancel" type="button">Cancel</button>
      <button class="btn btn-gold" id="suSave" type="button">Save</button>
    </div></div>`;
  document.body.appendChild(o);
  const close = () => { closeModal(o); o.remove(); if (typeof leaveBackGuardSilently === 'function') leaveBackGuardSilently(); };
  const err = (m) => { o.querySelector('#suErr').textContent = m || ''; };
  o.querySelector('#suCancel').addEventListener('click', close);
  o.querySelector('#suSave').addEventListener('click', async () => {
    const size = o.querySelector('#suSize').value;
    const body = { name: o.querySelector('#suName').value, sizeAmount: size === '' ? null : Number(size), sizeUnit: size === '' ? null : o.querySelector('#suUnit').value };
    try {
      if (u) await api.updateServingUnit(u.id, { ...body, sortOrder: u.sortOrder }); else await api.createServingUnit(body);
      close(); showServingUnitsDetail();
    } catch (e) { err(e.message || 'Could not save'); }
  });
  const del = o.querySelector('#suDelete');
  if (del) del.addEventListener('click', async () => {
    try { await api.deleteServingUnit(u.id); close(); showServingUnitsDetail(); }
    catch (e) { err(e.message || 'Could not delete'); }   // e.g. "... is used by 12 sales lines and can't be deleted."
  });
  pushBackGuard({ isDirty: () => false, onLeave: () => { closeModal(o); o.remove(); } });
  openModal(o);
}
window.showServingUnitsDetail = showServingUnitsDetail;
window.loadServingUnits = loadServingUnits;
