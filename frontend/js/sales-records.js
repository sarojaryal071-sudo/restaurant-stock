'use strict';

// Sales page blocks: "Sales records" (server-side filtered, paged, sorted)
// and "Unmapped products". Import history lives in sales-import.js.

const srState = {
  dateFrom: '', dateTo: '', search: '', category: '', staffId: '',
  sort: 'date', dir: 'desc', page: 1, pageSize: 25, totalRows: 0
};
let srLoaded = false;
let srSearchTimer = null;
let srRequestSeq = 0;

function srYmd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function srPresetRange(key) {
  const now = new Date();
  const day = (offset) => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset); return srYmd(d); };
  if (key === 'today') return [day(0), day(0)];
  if (key === 'yesterday') return [day(-1), day(-1)];
  if (key === '7days') return [day(-6), day(0)];
  if (key === 'month') return [srYmd(new Date(now.getFullYear(), now.getMonth(), 1)), day(0)];
  return ['', ''];
}

function srQueryString(extra) {
  const p = new URLSearchParams();
  ['dateFrom', 'dateTo', 'search', 'category', 'staffId'].forEach(k => { if (srState[k]) p.set(k, srState[k]); });
  p.set('sort', srState.sort);
  p.set('dir', srState.dir);
  Object.entries(extra || {}).forEach(([k, v]) => p.set(k, v));
  return p.toString();
}

function srBlockHeader(title, desc, badgeId) {
  return `<summary class="sales-block-summary">
    <span class="sales-block-text">
      <span class="sales-block-title">${title}</span>
      <span class="sales-block-desc">${desc}</span>
    </span>
    <span class="sales-block-badge" id="${badgeId}">0</span>
  </summary>`;
}

// Compact dates for narrow tables: "19 Dec", with the year only when it is not the current one.
function srShortDate(ymd) {
  if (!ymd) return '—';
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  const opts = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (y !== new Date().getFullYear()) opts.year = '2-digit';
  return new Intl.DateTimeFormat(undefined, opts).format(dt);
}
function srShortRange(from, to) {
  return !to || from === to ? srShortDate(from) : `${srShortDate(from)} – ${srShortDate(to)}`;
}

function renderSalesRecordsBlock() {
  const host = document.getElementById('salesRecordsBlock');
  if (!host) return;
  host.innerHTML = `
    ${srBlockHeader('Sales records', 'Every imported sales line, filtered by date, product, category or person.', 'srBadge')}
    <div class="sales-block-body">
      <div class="filter-bar" id="srFilters">
        <div class="filter-pair">
          <div class="filter-field" data-empty="Any date"><label class="field-label" for="srDateFrom">From</label><input type="date" class="field-input" id="srDateFrom"></div>
          <div class="filter-field" data-empty="Any date"><label class="field-label" for="srDateTo">To</label><input type="date" class="field-input" id="srDateTo"></div>
        </div>
        <input type="text" class="field-input" id="srSearch" placeholder="Search product name" aria-label="Search product" autocomplete="off">
        <div class="filter-pair stack-narrow">
          <div class="filter-field"><label class="field-label" for="srCategory">Category</label><select class="field-select" id="srCategory"><option value="">All categories</option></select></div>
          <div class="filter-field"><label class="field-label" for="srStaff">Person</label><select class="field-select" id="srStaff"><option value="">Everyone</option></select></div>
        </div>
        <div class="filter-actions">
          <div class="chip-row" id="srPresets">
            <button class="chip" data-preset="today" type="button">Today</button>
            <button class="chip" data-preset="yesterday" type="button">Yesterday</button>
            <button class="chip" data-preset="7days" type="button">Last 7 days</button>
            <button class="chip" data-preset="month" type="button">This month</button>
          </div>
          <button class="filter-clear" id="srClear" type="button">Clear filters</button>
        </div>
      </div>
      <div class="chip-row" id="srChips"></div>
      <div class="sr-table-wrap" id="srTableWrap"></div>
      <div class="sr-footer">
        <div class="sr-totals" id="srTotals"></div>
        <div class="sr-pager">
          <div class="sr-pager-nav">
            <button class="btn btn-ghost btn-small" id="srPrev" type="button">Previous</button>
            <span class="sr-page-info" id="srPageInfo"></span>
            <button class="btn btn-ghost btn-small" id="srNext" type="button">Next</button>
          </div>
          <div class="sr-pager-extra">
            <select class="field-select" id="srPageSize" aria-label="Rows per page">
              <option value="10">10 / page</option><option value="25" selected>25 / page</option><option value="50">50 / page</option>
            </select>
            <button class="btn btn-ghost btn-small" id="srExport" type="button">Export CSV</button>
          </div>
        </div>
      </div>
    </div>`;
  wireSalesRecords();
  loadSalesRecordOptions();
  reloadSalesRecords();
}

async function loadSalesRecordOptions() {
  try {
    const [cats, staff] = await Promise.all([
      apiCall('GET', '/pos/sales/records/categories'),
      apiCall('GET', '/pos/sales/records/staff')
    ]);
    const opt = (v, n) => `<option value="${escapeHtml(v)}">${escapeHtml(n)}</option>`;
    const sel = document.getElementById('srCategory');
    if (sel) {
      sel.innerHTML = '<option value="">All categories</option>' +
        `<optgroup label="Inventory categories">${(cats.inventoryCategories || []).map(c => opt(c.id, c.name)).join('')}</optgroup>` +
        `<optgroup label="Recipe categories">${(cats.recipeCategories || []).map(c => opt(c.id, c.name)).join('')}` +
        `${opt('recipes-uncategorised', 'Uncategorised recipes')}</optgroup>` +
        `<optgroup label="Other">${opt('unmapped', 'Unmapped products')}</optgroup>`;
      sel.value = srState.category;
    }
    const st = document.getElementById('srStaff');
    if (st) {
      st.innerHTML = '<option value="">Everyone</option>' + (staff.staff || []).map(u => opt(u.id, u.name)).join('');
      st.value = srState.staffId;
    }
  } catch (e) { /* filters still work without the option lists */ }
}

function srSyncDates() {
  document.querySelectorAll('#srFilters input[type="date"]').forEach(i => i.syncEmpty && i.syncEmpty());
}

function wireSalesRecords() {
  const $ = (id) => document.getElementById(id);
  const refresh = () => { srState.page = 1; reloadSalesRecords(); };
  initFilterDates($('srFilters'));
  $('srPresets').querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => {
    [srState.dateFrom, srState.dateTo] = srPresetRange(b.dataset.preset);
    $('srDateFrom').value = srState.dateFrom;
    $('srDateTo').value = srState.dateTo;
    srSyncDates();
    refresh();
  }));
  $('srDateFrom').addEventListener('change', (e) => { srState.dateFrom = e.target.value; refresh(); });
  $('srDateTo').addEventListener('change', (e) => { srState.dateTo = e.target.value; refresh(); });
  $('srSearch').addEventListener('input', (e) => {
    clearTimeout(srSearchTimer);
    srSearchTimer = setTimeout(() => { srState.search = e.target.value.trim(); refresh(); }, 300);
  });
  $('srCategory').addEventListener('change', (e) => { srState.category = e.target.value; refresh(); });
  $('srStaff').addEventListener('change', (e) => { srState.staffId = e.target.value; refresh(); });
  $('srClear').addEventListener('click', () => {
    Object.assign(srState, { dateFrom: '', dateTo: '', search: '', category: '', staffId: '' });
    $('srDateFrom').value = ''; $('srDateTo').value = ''; $('srSearch').value = '';
    $('srCategory').value = ''; $('srStaff').value = '';
    srSyncDates();
    refresh();
  });
  $('srPrev').addEventListener('click', () => { if (srState.page > 1) { srState.page--; reloadSalesRecords(); } });
  $('srNext').addEventListener('click', () => {
    if (srState.page < Math.max(1, Math.ceil(srState.totalRows / srState.pageSize))) { srState.page++; reloadSalesRecords(); }
  });
  $('srPageSize').addEventListener('change', (e) => { srState.pageSize = parseInt(e.target.value, 10); refresh(); });
  $('srExport').addEventListener('click', async () => {
    try {
      const blob = await apiCall('GET', '/pos/sales/records/export?' + srQueryString(), null, 'blob');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sales-records.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (e) {
      toast(e.message || 'Export failed', true);
    }
  });
}

function renderSalesRecordChips() {
  const chips = document.getElementById('srChips');
  if (!chips) return;
  const list = [];
  if (srState.dateFrom || srState.dateTo) list.push(['dates', `${srState.dateFrom ? formatSalesDate(srState.dateFrom) : '...'} - ${srState.dateTo ? formatSalesDate(srState.dateTo) : '...'}`]);
  if (srState.search) list.push(['search', `"${srState.search}"`]);
  if (srState.category) {
    const sel = document.getElementById('srCategory');
    list.push(['category', sel && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : 'Category']);
  }
  if (srState.staffId) {
    const sel = document.getElementById('srStaff');
    list.push(['staffId', sel && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : 'Person']);
  }
  chips.innerHTML = list.map(([k, label]) =>
    `<button class="chip active" data-clear="${k}" type="button">${escapeHtml(label)} &times;</button>`).join('');
  chips.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.clear;
    if (k === 'dates') { srState.dateFrom = ''; srState.dateTo = ''; document.getElementById('srDateFrom').value = ''; document.getElementById('srDateTo').value = ''; srSyncDates(); }
    else { srState[k] = ''; const map = { search: 'srSearch', category: 'srCategory', staffId: 'srStaff' }; document.getElementById(map[k]).value = ''; }
    srState.page = 1;
    reloadSalesRecords();
  }));
}

function srSortHeader(key, label) {
  const arrow = srState.sort === key ? (srState.dir === 'asc' ? ' ▲' : ' ▼') : '';
  return `<th class="sr-sortable" data-sort="${key}" tabindex="0" role="button">${label}${arrow}</th>`;
}

async function reloadSalesRecords() {
  const wrap = document.getElementById('srTableWrap');
  if (!wrap) return;
  const seq = ++srRequestSeq;
  renderSalesRecordChips();
  try {
    const data = await apiCall('GET', '/pos/sales/records?' + srQueryString({ page: srState.page, pageSize: srState.pageSize }));
    if (seq !== srRequestSeq) return;
    srState.totalRows = data.totalRows || 0;
    const pages = Math.max(1, Math.ceil(srState.totalRows / srState.pageSize));
    if (srState.page > pages) { srState.page = pages; return reloadSalesRecords(); }
    const rows = data.rows || [];
    let html = '';
    if (!rows.length) {
      html = '<div class="sales-state-box">No sales records match these filters.</div>';
    } else {
      html = `<table class="sales-records-table"><thead><tr>
        ${srSortHeader('date', 'Date')}${srSortHeader('product', 'Product')}${srSortHeader('quantity', 'Quantity')}<th>Unit</th>
      </tr></thead><tbody>${rows.map(r => `<tr>
        <td class="sr-nowrap">${escapeHtml(srShortRange(r.salesDateFrom, r.salesDateTo))}</td>
        <td>${escapeHtml(r.productName)}</td>
        <td>${r.quantity}</td>
        <td>${escapeHtml(r.unit || '—')}</td>
      </tr>`).join('')}</tbody></table>`;
    }
    wrap.innerHTML = html;
    wrap.querySelectorAll('.sr-sortable').forEach(th => {
      const go = () => {
        const k = th.dataset.sort;
        if (srState.sort === k) srState.dir = srState.dir === 'asc' ? 'desc' : 'asc';
        else { srState.sort = k; srState.dir = k === 'product' ? 'asc' : 'desc'; }
        srState.page = 1;
        reloadSalesRecords();
      };
      th.addEventListener('click', go);
      th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    document.getElementById('srPageInfo').textContent = `Page ${srState.page} of ${pages}`;
    document.getElementById('srPrev').disabled = srState.page <= 1;
    document.getElementById('srNext').disabled = srState.page >= pages;
    const t = data.totals || { rows: 0, quantity: 0 };
    document.getElementById('srTotals').textContent = `${t.rows} line${t.rows === 1 ? '' : 's'} · total quantity ${Math.round(t.quantity * 100) / 100}`;
    document.getElementById('srBadge').textContent = t.rows;
    srLoaded = true;
  } catch (e) {
    if (seq !== srRequestSeq) return;
    wrap.innerHTML = `<div class="sales-state-box">Could not load sales records. ${escapeHtml(e.message)}</div>`;
  }
}

async function renderUnmappedBlock() {
  const host = document.getElementById('salesUnmappedBlock');
  if (!host) return;
  host.innerHTML = `
    ${srBlockHeader('Unmapped products', 'Sold products that are not linked to an item or recipe yet.', 'umBadge')}
    <div class="sales-block-body" id="umBody"><div class="loading-spinner" style="margin:1rem auto;"></div></div>`;
  try {
    const data = await apiCall('GET', '/pos/sales/records/unmapped');
    const products = data.products || [];
    document.getElementById('umBadge').textContent = products.length;
    document.getElementById('umBody').innerHTML = products.length
      ? `<div class="field-help" style="margin-top:0;">Add these names under "Sales report names" on the matching item, or map them when importing.</div>
         <table class="sales-records-table sr-compact"><thead><tr><th>Product</th><th>Lines</th><th>Qty</th><th>Last sold</th></tr></thead><tbody>
         ${products.map(p => `<tr><td>${escapeHtml(p.productName)}</td><td class="sr-nowrap">${p.lines}</td><td class="sr-nowrap">${p.quantity}</td><td class="sr-nowrap">${escapeHtml(srShortDate(p.lastSalesDate))}</td></tr>`).join('')}
         </tbody></table>`
      : '<div class="sales-state-box">Every sold product is mapped.</div>';
  } catch (e) {
    document.getElementById('umBody').innerHTML = `<div class="sales-state-box">Could not load unmapped products. ${escapeHtml(e.message)}</div>`;
  }
}

window.reloadSalesRecords = reloadSalesRecords;
window.renderSalesRecordsBlock = renderSalesRecordsBlock;
window.renderUnmappedBlock = renderUnmappedBlock;
