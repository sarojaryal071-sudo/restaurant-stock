'use strict';

// Sales page blocks: "Sales records" (server-side filtered, paged, sorted)
// and "Unmapped products". Import history lives in sales-import.js.

const srState = {
  dateFrom: '', dateTo: '', search: '', category: '', staffId: '', status: '',
  view: 'grouped', sort: 'quantity', dir: 'desc', page: 1, pageSize: 25, totalRows: 0
};
const srPeriod = periodNewState();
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
  const searching = !!srState.search;
  const hasDates = !searching && !!(srState.dateFrom || srState.dateTo);
  ['search', 'category', 'staffId', 'status'].forEach(k => { if (srState[k]) p.set(k, srState[k]); });
  if (hasDates) { ['dateFrom', 'dateTo'].forEach(k => { if (srState[k]) p.set(k, srState[k]); }); }
  else periodParams(srPeriod, searching, p);
  p.set('view', srState.view);
  p.set('sort', srState.sort);
  p.set('dir', srState.dir);
  Object.entries(extra || {}).forEach(([k, v]) => p.set(k, v));
  if (extra && extra.month) { p.delete('period'); p.delete('year'); p.delete('dateFrom'); p.delete('dateTo'); }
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

function srStatusChip(r) {
  if (!r.status || r.status === 'applied') return '';
  const label = r.status === 'waiting' ? 'Waiting' : r.status === 'skipped' ? 'Skipped' : r.status;
  return ` <span class="status-chip ${escapeHtml(r.status)}" title="${escapeHtml(r.waitingReason || '')}">${escapeHtml(label)}</span>`;
}

function renderSalesRecordsBlock() {
  const host = document.getElementById('salesRecordsBlock');
  if (!host) return;
  host.innerHTML = `
    ${srBlockHeader('Sales records', 'Every imported sales line, filtered by date, product, category or person.', 'srBadge')}
    <div class="sales-block-body">
      ${typeof can === 'function' && can('reports', 'view') ? '<button class="btn btn-ghost btn-small" id="srReportsLink" type="button" style="margin-bottom:var(--space-2);">Open reports</button>' : ''}
      <div class="filter-bar" id="srFilters">
        <div id="srPeriodBar"></div>
        <div class="filter-pair">
          <div class="filter-field" data-empty="Any date"><label class="field-label" for="srDateFrom">From</label><input type="date" class="field-input" id="srDateFrom"></div>
          <div class="filter-field" data-empty="Any date"><label class="field-label" for="srDateTo">To</label><input type="date" class="field-input" id="srDateTo"></div>
        </div>
        <input type="text" class="field-input" id="srSearch" placeholder="Search product name" aria-label="Search product" autocomplete="off">
        <div class="filter-pair stack-narrow">
          <div class="filter-field"><label class="field-label" for="srCategory">Category</label><select class="field-select" id="srCategory"><option value="">All categories</option></select></div>
          <div class="filter-field"><label class="field-label" for="srStaff">Person</label><select class="field-select" id="srStaff"><option value="">Everyone</option></select></div>
        </div>
        <div class="filter-field"><label class="field-label" for="srStatus">Status</label><select class="field-select" id="srStatus">
          <option value="">All</option><option value="applied">Applied</option><option value="waiting">Waiting</option><option value="skipped">Skipped</option></select></div>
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
      <div class="chip-row" id="srView" role="group" aria-label="View">
        <button class="chip" data-view="grouped" type="button">By product</button>
        <button class="chip" data-view="detailed" type="button">Detailed lines</button>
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
  const rl = $('srReportsLink');
  if (rl) rl.addEventListener('click', () => { switchPage('settings'); showSettingsDetail('reports'); });
  $('srView').querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => {
    if (srState.view === b.dataset.view) return;
    srState.view = b.dataset.view;
    // grouped view sorts by name or amount; detailed view by date, name or quantity
    srState.sort = srState.view === 'grouped' ? 'quantity' : 'date';
    srState.dir = 'desc';
    refresh();
  }));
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
  $('srStatus').addEventListener('change', (e) => { srState.status = e.target.value; refresh(); });
  $('srClear').addEventListener('click', () => {
    Object.assign(srState, { dateFrom: '', dateTo: '', search: '', category: '', staffId: '', status: '' });
    $('srDateFrom').value = ''; $('srDateTo').value = ''; $('srSearch').value = '';
    $('srCategory').value = ''; $('srStaff').value = ''; $('srStatus').value = '';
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
  if (srState.status) list.push(['status', { applied: 'Applied', waiting: 'Waiting', skipped: 'Skipped' }[srState.status]]);
  chips.innerHTML = list.map(([k, label]) =>
    `<button class="chip active" data-clear="${k}" type="button">${escapeHtml(label)} &times;</button>`).join('');
  chips.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.clear;
    if (k === 'dates') { srState.dateFrom = ''; srState.dateTo = ''; document.getElementById('srDateFrom').value = ''; document.getElementById('srDateTo').value = ''; srSyncDates(); }
    else { srState[k] = ''; const map = { search: 'srSearch', category: 'srCategory', staffId: 'srStaff', status: 'srStatus' }; document.getElementById(map[k]).value = ''; }
    srState.page = 1;
    reloadSalesRecords();
  }));
}

function srSortHeader(key, label, plain) {
  if (plain) return `<th>${label}</th>`;
  const arrow = srState.sort === key ? (srState.dir === 'asc' ? ' ▲' : ' ▼') : '';
  return `<th class="sr-sortable" data-sort="${key}" tabindex="0" role="button">${label}${arrow}</th>`;
}

// Tap a grouped row to see the lines behind it (date, Flatpay name, qty, status).
function wireSrGroupRows(wrap, rows, month) {
  wrap.querySelectorAll('tr.sr-group').forEach(tr => {
    const toggle = async () => {
      const open = tr.getAttribute('aria-expanded') === 'true';
      const next = tr.nextElementSibling;
      if (next && next.classList.contains('sr-lines')) next.remove();
      tr.setAttribute('aria-expanded', open ? 'false' : 'true');
      if (open) return;
      const r = rows[parseInt(tr.dataset.i, 10)];
      const row = document.createElement('tr');
      row.className = 'sr-lines';
      row.innerHTML = '<td colspan="3"><div class="wait-sub">Loading lines…</div></td>';
      tr.after(row);
      try {
        const p = new URLSearchParams(srQueryString(month ? { month } : {}));
        p.set('groupType', r.type);
        if (r.refId) p.set('groupId', r.refId); else p.set('groupName', r.name);
        const d = await apiCall('GET', '/pos/sales/records/group-lines?' + p.toString());
        row.firstElementChild.innerHTML = (d.rows || []).map(x =>
          `<div class="wait-sub" style="display:flex;justify-content:space-between;gap:var(--space-2);padding:2px 0;"><span>${escapeHtml(srShortRange(x.salesDateFrom, x.salesDateTo))} · ${escapeHtml(x.productName)}${srStatusChip(x)}</span><span class="sr-nowrap">× ${x.quantity}</span></div>`).join('') || '<div class="wait-sub">No lines.</div>';
      } catch (e) {
        row.firstElementChild.innerHTML = `<div class="wait-sub">Could not load lines. ${escapeHtml(e.message || '')}</div>`;
      }
    };
    tr.addEventListener('click', toggle);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  });
}

function srGroupedHtml(rows, plain) {
  return `<table class="sales-records-table"><thead><tr>
    ${srSortHeader('product', 'Product', plain)}${srSortHeader('quantity', 'Qty', plain)}<th>Lines</th>
  </tr></thead><tbody>${rows.map((r, i) => `<tr class="sr-group" data-i="${i}" tabindex="0" role="button" aria-expanded="false" style="cursor:pointer;min-height:var(--tap);">
    <td>${escapeHtml(r.name)}${r.notMatched ? ' <span class="status-chip">Not matched</span>' : ''}${r.breakdown ? `<div class="wait-sub">${escapeHtml(r.breakdown)}</div>` : ''}${r.note ? `<div class="wait-sub">${escapeHtml(r.note)}</div>` : ''}</td>
    <td class="sr-nowrap">${escapeHtml(r.qty)}${r.unit && r.unit !== '-' ? ' ' + escapeHtml(r.unit) : ''}${r.sub ? `<div class="wait-sub">${escapeHtml(r.sub)}</div>` : ''}</td>
    <td class="wait-sub">${r.lines}</td>
  </tr>`).join('')}</tbody></table>`;
}

// Detailed lines; day header rows when the list is sorted by date.
function srDetailHtml(rows, plain, byDay) {
  let last = null;
  const dayRow = (r) => {
    if (!byDay || r.salesDate === last) return '';
    last = r.salesDate;
    const n = rows.filter(x => x.salesDate === r.salesDate).length;
    return `<tr class="period-day-row"><td colspan="4"><div class="period-day"><span>${periodDayLabel(r.salesDate)}</span><span>${n} line${n === 1 ? '' : 's'}</span></div></td></tr>`;
  };
  return `<table class="sales-records-table"><thead><tr>
    ${srSortHeader('date', 'Date', plain)}${srSortHeader('product', 'Product', plain)}${srSortHeader('quantity', 'Qty', plain)}<th>Stock amount</th>
  </tr></thead><tbody>${rows.map(r => `${dayRow(r)}<tr>
    <td class="sr-nowrap">${escapeHtml(srShortRange(r.salesDateFrom, r.salesDateTo))}</td>
    <td>${escapeHtml(r.matchedName || r.productName)}${srStatusChip(r)}${r.matchedName && r.matchedName !== r.productName ? `<div class="wait-sub">${escapeHtml(r.productName)}</div>` : ''}</td>
    <td>${r.quantity}</td>
    <td>${escapeHtml(r.amountText || '—')}</td>
  </tr>`).join('')}</tbody></table>`;
}

function srUnitsText(byUnit) {
  return (byUnit || []).map(u => `${Math.round(u.amount * 10) / 10} ${u.unit}`).join(' - ');
}

// Year / All time / search: one collapsed row per month.
async function srLoadMonthList(wrap, seq, searching) {
  const data = await apiCall('GET', '/pos/sales/records?' + srQueryString({ summary: 'months' }));
  if (seq !== srRequestSeq) return;
  const months = data.months || [];
  const total = months.reduce((n, m) => n + m.lines, 0);
  document.getElementById('srBadge').textContent = total;
  document.getElementById('srTotals').textContent = '';
  const grouped = srState.view === 'grouped';
  renderMonthAccordion(wrap, months, srPeriod, {
    empty: 'No sales records match these filters.',
    summary: (m) => `<b>${m.lines}</b> line${m.lines === 1 ? '' : 's'}${srUnitsText(m.byUnit) ? ' · ' + escapeHtml(srUnitsText(m.byUnit)) : ''}`,
    loadBody: (month, el) => periodPagedBody(el,
      async (pg) => { const r = await apiCall('GET', '/pos/sales/records?' + srQueryString({ month, page: pg, pageSize: 25 })); return { rows: r.rows || [], total: r.totalRows || 0 }; },
      (rows) => (rows.length ? (grouped ? srGroupedHtml(rows, true) : srDetailHtml(rows, true, false)) : ''),
      (el2, rows) => { if (grouped) wireSrGroupRows(el2, rows, month); })
  });
}

async function reloadSalesRecords() {
  const wrap = document.getElementById('srTableWrap');
  if (!wrap) return;
  const seq = ++srRequestSeq;
  renderSalesRecordChips();
  const searching = !!srState.search;
  const hasDates = !searching && !!(srState.dateFrom || srState.dateTo);
  const barState = hasDates ? { ...srPeriod, mode: 'range', from: srState.dateFrom, to: srState.dateTo } : srPeriod;
  renderPeriodBar(document.getElementById('srPeriodBar'), barState, () => {
    // choosing a period replaces any custom From/To dates
    Object.assign(srState, { dateFrom: '', dateTo: '', page: 1 });
    ['srDateFrom', 'srDateTo'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    srSyncDates();
    Object.assign(srPeriod, barState === srPeriod ? {} : { mode: barState.mode, month: barState.month, year: barState.year });
    reloadSalesRecords();
  }, { searching, noRange: true });
  const monthList = !hasDates && periodIsMonthList(srPeriod, searching);
  const pagerBox = document.querySelector('#salesRecordsBlock .sr-footer');
  if (pagerBox) pagerBox.querySelector('.sr-pager').style.display = monthList ? 'none' : '';
  try {
    if (monthList) { await srLoadMonthList(wrap, seq, searching); srLoaded = true; return; }
    const data = await apiCall('GET', '/pos/sales/records?' + srQueryString({ page: srState.page, pageSize: srState.pageSize }));
    if (seq !== srRequestSeq) return;
    srState.totalRows = data.totalRows || 0;
    const pages = Math.max(1, Math.ceil(srState.totalRows / srState.pageSize));
    if (srState.page > pages) { srState.page = pages; return reloadSalesRecords(); }
    const rows = data.rows || [];
    let html = '';
    const grouped = srState.view === 'grouped';
    document.querySelectorAll('#srView .chip').forEach(c => {
      c.classList.toggle('active', c.dataset.view === srState.view);
      c.setAttribute('aria-pressed', c.dataset.view === srState.view ? 'true' : 'false');
    });
    if (!rows.length) {
      html = periodEmptyHtml(srPeriod);
    } else if (grouped) {
      html = srGroupedHtml(rows, false);
    } else {
      html = srDetailHtml(rows, false, srState.sort === 'date');
    }
    wrap.innerHTML = html;
    if (!rows.length) wirePeriodEmpty(wrap, srPeriod, () => { Object.assign(srState, { dateFrom: '', dateTo: '', page: 1 }); reloadSalesRecords(); });
    if (grouped) wireSrGroupRows(wrap, rows);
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
    const t = data.totals || {};
    if (grouped) {
      const per = (t.byUnit || []).map(u => `${Math.round(u.amount * 10) / 10} ${u.unit}`).join(' - ');
      document.getElementById('srTotals').textContent = `${t.products || 0} product${t.products === 1 ? '' : 's'}${per ? ' · ' + per : ''}`;
      document.getElementById('srBadge').textContent = t.lines || 0;
    } else {
      document.getElementById('srTotals').textContent = `${t.rows || 0} line${t.rows === 1 ? '' : 's'} · total quantity ${Math.round((t.quantity || 0) * 100) / 100}`;
      document.getElementById('srBadge').textContent = t.rows || 0;
    }
    srLoaded = true;
  } catch (e) {
    if (seq !== srRequestSeq) return;
    wrap.innerHTML = `<div class="sales-state-box">Could not load sales records. ${escapeHtml(e.message)}</div>`;
  }
}

// ---- Waiting sales -------------------------------------------------
let waitingData = { products: [], total: 0, ready: 0 };

function updateSalesNavBadge(ready) {
  const btn = document.getElementById('navSales');
  if (!btn) return;
  let b = btn.querySelector('.nav-badge');
  if (!ready) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('span'); b.className = 'nav-badge'; btn.appendChild(b); }
  b.textContent = ready > 99 ? '99+' : String(ready);
  b.setAttribute('aria-label', `${ready} waiting sales ready to apply`);
}

async function refreshWaitingBadge() {
  try {
    if (typeof can === 'function' && !can('settings', 'manage')) return;
    const d = await apiCall('GET', '/pos/sales/waiting');
    updateSalesNavBadge(d.ready || 0);
  } catch (e) { /* badge is optional */ }
}
window.refreshWaitingBadge = refreshWaitingBadge;

async function renderUnmappedBlock() {
  const host = document.getElementById('salesUnmappedBlock');
  if (!host) return;
  host.innerHTML = `
    ${srBlockHeader('Waiting sales', 'Products sold that are not set up yet. They don\'t change stock until you apply them.', 'umBadge')}
    <div class="sales-block-body" id="umBody"><div class="loading-spinner" style="margin:1rem auto;"></div></div>`;
  try {
    const data = await apiCall('GET', '/pos/sales/waiting');
    waitingData = data;
    const products = data.products || [];
    document.getElementById('umBadge').textContent = products.length;
    updateSalesNavBadge(data.ready || 0);
    host.classList.toggle('has-ready', (data.ready || 0) > 0);
    if (!products.length) {
      document.getElementById('umBody').innerHTML = '<div class="sales-state-box">Nothing is waiting. Every sold product has been applied.</div>';
      return;
    }
    const range = (p) => p.dateFrom === p.dateTo ? srShortDate(p.dateFrom) : `${srShortDate(p.dateFrom)} – ${srShortDate(p.dateTo)}`;
    document.getElementById('umBody').innerHTML = `
      ${data.ready ? `<div class="ready-banner">${data.ready} ready to apply</div>` : ''}
      <div class="wait-actions">
        <button class="btn btn-gold btn-small" id="waitApply" type="button">Apply to stock</button>
        <button class="btn btn-ghost btn-small" id="waitSkip" type="button">Skip</button>
        <button class="btn btn-ghost btn-small" id="waitDiscard" type="button">Discard</button>
      </div>
      <div class="field-help" style="margin-top:var(--space-2);">Set the product up as an item, recipe or "Sales report name", then apply it here.</div>
      <table class="sales-records-table sr-compact"><thead><tr><th><input type="checkbox" id="waitAll" aria-label="Select all"></th><th>Product</th><th>Qty</th><th>Status</th></tr></thead><tbody>
      ${products.map((p, i) => `<tr>
        <td><input type="checkbox" class="wait-check" data-i="${i}" aria-label="Select ${escapeHtml(p.productName)}"></td>
        <td>${escapeHtml(p.productName)}<div class="wait-sub">${escapeHtml(range(p))}${p.matchedName ? ' · ' + escapeHtml(p.matchedName) : ''}</div></td>
        <td class="sr-nowrap">${p.quantity}</td>
        <td><span class="status-chip ${p.ready ? 'ready' : 'waiting'}" title="${escapeHtml(p.reason || '')}">${p.ready ? 'Ready' : 'Still waiting'}</span>${p.ready ? '' : `<div class="wait-sub">${escapeHtml(p.reason || '')}</div>`}</td>
      </tr>`).join('')}
      </tbody></table>`;
    const checks = () => Array.from(document.querySelectorAll('.wait-check'));
    const selected = () => checks().filter(c => c.checked).map(c => products[parseInt(c.dataset.i, 10)]);
    document.getElementById('waitAll').addEventListener('change', (e) => checks().forEach(c => { c.checked = e.target.checked; }));
    const need = () => { const sel = selected(); if (!sel.length) toast('Select at least one product.', true); return sel; };
    document.getElementById('waitApply').addEventListener('click', () => { const sel = need(); if (sel.length) openWaitingApplyModal(sel); });
    const bulk = (action, verb, text) => () => {
      const sel = need(); if (!sel.length) return;
      openConfirm(`${verb} ${sel.length} product${sel.length === 1 ? '' : 's'}?`, text, async () => {
        try {
          const r = await apiCall('POST', '/pos/sales/waiting/apply', { decisions: sel.map(p => ({ name: p.productName, action })) });
          if (r && r.ok === false) throw new Error(r.error);
          toast(`${verb === 'Skip' ? 'Skipped' : 'Discarded'} ${sel.length} product${sel.length === 1 ? '' : 's'}.`);
          afterWaitingChange();
        } catch (e) { toast(e.message || 'Failed', true); }
      }, verb, 'Cancel');
    };
    document.getElementById('waitSkip').addEventListener('click', bulk('skip', 'Skip', 'Skipped sales stay in the sales records as sold but never change stock.'));
    document.getElementById('waitDiscard').addEventListener('click', bulk('discard', 'Discard', 'Use this for lines entered by mistake. They are removed from reports. This cannot be undone.'));
  } catch (e) {
    document.getElementById('umBody').innerHTML = `<div class="sales-state-box">Could not load waiting sales. ${escapeHtml(e.message)}</div>`;
  }
}

function afterWaitingChange() {
  renderUnmappedBlock();
  reloadSalesRecords();
  if (typeof loadSalesImportHistory === 'function') loadSalesImportHistory();
  if (typeof loadInventory === 'function') loadInventory();
}

function ensureWaitingModal() {
  let ov = document.getElementById('waitModalOverlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.className = 'modal-overlay';
  ov.id = 'waitModalOverlay';
  ov.setAttribute('data-no-dismiss', '');
  ov.innerHTML = `<div class="modal-card al-detail" style="max-width:560px;max-height:88vh;overflow:auto">
    <div class="modal-title">Apply waiting sales</div>
    <div id="waitModalBody"></div>
    <div class="modal-actions">
      <button class="btn btn-ghost" id="waitModalCancel" type="button">Cancel</button>
      <button class="btn btn-gold" id="waitModalOk" type="button">Confirm</button>
    </div></div>`;
  document.body.appendChild(ov);
  document.getElementById('waitModalCancel').addEventListener('click', () => requestBackGuardLeave());
  return ov;
}

async function openWaitingApplyModal(selected) {
  const ov = ensureWaitingModal();
  const body = document.getElementById('waitModalBody');
  const ok = document.getElementById('waitModalOk');
  body.innerHTML = '<div class="loading-spinner" style="margin:1rem auto;"></div>';
  ok.disabled = true;
  pushBackGuard({ isDirty: () => false, onLeave: () => closeModal(ov) });
  openModal(ov);
  let products;
  try {
    const r = await apiCall('POST', '/pos/sales/waiting/preview', { names: selected.map(p => p.productName) });
    if (r && r.ok === false) throw new Error(r.error);
    products = r.products || [];
  } catch (e) {
    body.innerHTML = `<div class="sales-state-box">${escapeHtml(e.message || 'Could not prepare the preview.')}</div>`;
    return;
  }
  const num = (v) => (v === null || v === undefined ? '—' : String(Math.round(Number(v) * 1000) / 1000));
  body.innerHTML = products.map((p, i) => {
    const warn = (p.warnings || []).length;
    const opts = p.ready
      ? `<option value="apply"${warn ? '' : ' selected'}>Apply</option><option value="skip"${warn ? ' selected' : ''}>Skip</option><option value="discard">Discard</option>`
      : '<option value="skip" selected>Skip</option><option value="discard">Discard</option>';
    return `<div class="wait-card">
      <div class="wait-card-head"><strong>${escapeHtml(p.productName)}</strong><span class="sr-nowrap">× ${num(p.quantity)}</span></div>
      ${p.ready
        ? `<div class="wait-sub">${escapeHtml(p.matchedName || '')}</div>
           <table class="al-wait-table"><thead><tr><th>Item</th><th>Stock now</th><th>After</th></tr></thead><tbody>${(p.items || []).map(it =>
             `<tr><td>${escapeHtml(it.name || '')}</td><td class="num">${num(it.before)} ${escapeHtml(it.unit || '')}</td><td class="num">${num(it.after)} ${escapeHtml(it.unit || '')}</td></tr>`).join('')}</tbody></table>`
        : `<div class="wait-sub">${escapeHtml(p.reason || 'Not set up yet')}</div>`}
      ${warn ? `<div class="warn-box">Stock was already counted or restocked after these sales (${(p.warnings || []).map(w => escapeHtml(w.item + ': ' + w.kind)).join('; ')}). Applying could count them twice, so Skip is preselected.</div>` : ''}
      <label class="field-label" for="waitAct_${i}">Action</label>
      <select class="field-select wait-act" id="waitAct_${i}" data-name="${escapeHtml(p.productName)}">${opts}</select>
    </div>`;
  }).join('');
  ok.disabled = false;
  ok.onclick = async () => {
    const decisions = Array.from(body.querySelectorAll('.wait-act')).map(s => ({ name: s.dataset.name, action: s.value }));
    ok.disabled = true;
    try {
      const r = await apiCall('POST', '/pos/sales/waiting/apply', { decisions });
      if (r && r.ok === false) throw new Error(r.error);
      toast(`Applied ${r.applied} line${r.applied === 1 ? '' : 's'}, skipped ${r.skipped}, discarded ${r.discarded}.`);
      leaveBackGuardSilently();
      afterWaitingChange();
    } catch (e) {
      toast(e.message || 'Could not apply.', true);
      ok.disabled = false;
    }
  };
}

window.reloadSalesRecords = reloadSalesRecords;
window.renderSalesRecordsBlock = renderSalesRecordsBlock;
window.renderUnmappedBlock = renderUnmappedBlock;
