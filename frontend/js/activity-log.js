'use strict';

// Settings > Activity Log: read-only, filtered, paged view of the logs table.

const alState = { dateFrom: '', dateTo: '', userId: '', action: '', search: '', page: 1, pageSize: 25, total: 0 };
let alTimer = null;
let alSeq = 0;

// Readable names for known actions; anything else is title-cased from its key.
const AL_ACTION_NAMES = {
  LOGIN: 'Signed in', LOGOUT: 'Signed out',
  SAVE_STOCK: 'Stock counted', ADD_CUSTOM_ITEM: 'Item created', UPDATE_ITEM: 'Item updated',
  DELETE_ITEM: 'Item deleted', SALES_NAMES_CHANGED: 'Sales names changed',
  ADD_CATEGORY: 'Category created', UPDATE_CATEGORY: 'Category updated', DELETE_CATEGORY: 'Category deleted',
  CREATE_TAX_RATE: 'Tax rate created', UPDATE_TAX_RATE: 'Tax rate updated', DELETE_TAX_RATE: 'Tax rate deleted',
  SAVE_PRODUCT_MAPPING: 'Product mapping saved',
  SALES_IMPORT_APPLIED: 'Sales import applied', CANCEL_SALES_IMPORT: 'Sales import cancelled',
  SALES_IMPORT_DATE_EDITED: 'Sales import date edited',
  CREATE_PURCHASE: 'Purchase recorded', EDIT_PURCHASE: 'Purchase edited', CANCEL_PURCHASE: 'Purchase cancelled',
  CREATE_RECIPE: 'Recipe created', UPDATE_RECIPE: 'Recipe updated', DELETE_RECIPE: 'Recipe deleted',
  RECIPE_CATEGORY_CHANGED: 'Recipe category changed',
  CREATE_RECIPE_CATEGORY: 'Recipe category created', RENAME_RECIPE_CATEGORY: 'Recipe category renamed',
  DELETE_RECIPE_CATEGORY: 'Recipe category deleted',
  CREATE_USER: 'User created', UPDATE_USER: 'User updated', DEACTIVATE_USER: 'User deactivated',
  UPDATE_PERMISSIONS: 'Permissions changed', UPDATE_SETTINGS: 'Settings changed',
  RESOLVE_ALLOCATION: 'Allocation resolved'
};

function alActionName(a) {
  if (AL_ACTION_NAMES[a]) return AL_ACTION_NAMES[a];
  const t = String(a || '').toLowerCase().replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function showActivityLogDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  content.innerHTML = `
    <div class="filter-bar" id="alFilters">
      <div class="filter-pair">
        <div class="filter-field" data-empty="Any date"><label class="field-label" for="alDateFrom">From</label><input type="date" class="field-input" id="alDateFrom"></div>
        <div class="filter-field" data-empty="Any date"><label class="field-label" for="alDateTo">To</label><input type="date" class="field-input" id="alDateTo"></div>
      </div>
      <input type="text" class="field-input" id="alSearch" placeholder="Search details" aria-label="Search details" autocomplete="off">
      <div class="filter-pair stack-narrow">
        <div class="filter-field"><label class="field-label" for="alUser">Person</label><select class="field-select" id="alUser"><option value="">Everyone</option></select></div>
        <div class="filter-field"><label class="field-label" for="alAction">Action</label><select class="field-select" id="alAction"><option value="">All actions</option></select></div>
      </div>
      <div class="filter-actions"><button class="filter-clear" id="alClear" type="button">Clear filters</button></div>
    </div>
    <div class="sr-table-wrap" id="alTableWrap"></div>
    <div class="sr-footer">
      <div class="sr-totals" id="alTotals"></div>
      <div class="sr-pager">
        <div class="sr-pager-nav">
          <button class="btn btn-ghost btn-small" id="alPrev" type="button">Previous</button>
          <span class="sr-page-info" id="alPageInfo"></span>
          <button class="btn btn-ghost btn-small" id="alNext" type="button">Next</button>
        </div>
        <div class="sr-pager-extra">
          <select class="field-select" id="alPageSize" aria-label="Rows per page">
            <option value="25">25 / page</option><option value="50">50 / page</option>
          </select>
        </div>
      </div>
    </div>`;
  const $ = (id) => document.getElementById(id);
  const refresh = () => { alState.page = 1; loadActivityLog(); };
  initFilterDates($('alFilters'));
  $('alDateFrom').addEventListener('change', (e) => { alState.dateFrom = e.target.value; refresh(); });
  $('alDateTo').addEventListener('change', (e) => { alState.dateTo = e.target.value; refresh(); });
  $('alUser').addEventListener('change', (e) => { alState.userId = e.target.value; refresh(); });
  $('alAction').addEventListener('change', (e) => { alState.action = e.target.value; refresh(); });
  $('alSearch').addEventListener('input', (e) => {
    clearTimeout(alTimer);
    alTimer = setTimeout(() => { alState.search = e.target.value.trim(); refresh(); }, 300);
  });
  $('alClear').addEventListener('click', () => {
    Object.assign(alState, { dateFrom: '', dateTo: '', userId: '', action: '', search: '' });
    ['alDateFrom', 'alDateTo', 'alSearch', 'alUser', 'alAction'].forEach(id => { $(id).value = ''; });
    $('alFilters').querySelectorAll('input[type="date"]').forEach(i => i.syncEmpty && i.syncEmpty());
    refresh();
  });
  $('alPrev').addEventListener('click', () => { if (alState.page > 1) { alState.page--; loadActivityLog(); } });
  $('alNext').addEventListener('click', () => {
    if (alState.page < Math.max(1, Math.ceil(alState.total / alState.pageSize))) { alState.page++; loadActivityLog(); }
  });
  $('alPageSize').addEventListener('change', (e) => { alState.pageSize = parseInt(e.target.value, 10); refresh(); });
  loadActivityLogOptions();
  loadActivityLog();
}

async function loadActivityLogOptions() {
  try {
    const [staff, actions] = await Promise.all([
      apiCall('GET', '/pos/sales/records/staff'),
      apiCall('GET', '/audit/actions')
    ]);
    const user = document.getElementById('alUser');
    const act = document.getElementById('alAction');
    if (user) user.innerHTML = '<option value="">Everyone</option>' + (staff.staff || []).map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)}</option>`).join('');
    if (act) act.innerHTML = '<option value="">All actions</option>' + (actions.actions || []).map(a => `<option value="${escapeHtml(a)}">${escapeHtml(alActionName(a))}</option>`).join('');
  } catch (e) { /* filters still work by date and search */ }
}

async function loadActivityLog() {
  const wrap = document.getElementById('alTableWrap');
  if (!wrap) return;
  const seq = ++alSeq;
  const p = new URLSearchParams({ page: alState.page, pageSize: alState.pageSize });
  ['dateFrom', 'dateTo', 'userId', 'action', 'search'].forEach(k => { if (alState[k]) p.set(k, alState[k]); });
  try {
    const data = await apiCall('GET', '/audit/logs?' + p.toString());
    if (seq !== alSeq) return;
    alState.total = data.total || 0;
    const pages = Math.max(1, Math.ceil(alState.total / alState.pageSize));
    if (alState.page > pages) { alState.page = pages; return loadActivityLog(); }
    const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const rows = data.rows || [];
    wrap.innerHTML = rows.length
      ? `<table class="sales-records-table"><thead><tr><th>Time</th><th>Person</th><th>Action</th><th>Details</th></tr></thead><tbody>
         ${rows.map(r => `<tr><td>${escapeHtml(fmt.format(new Date(r.timestamp)))}</td><td>${escapeHtml(r.userName || '—')}</td><td>${escapeHtml(alActionName(r.action))}</td><td>${escapeHtml(r.details || '')}</td></tr>`).join('')}
         </tbody></table>`
      : '<div class="sales-state-box">No activity matches these filters.</div>';
    document.getElementById('alPageInfo').textContent = `Page ${alState.page} of ${pages}`;
    document.getElementById('alPrev').disabled = alState.page <= 1;
    document.getElementById('alNext').disabled = alState.page >= pages;
    document.getElementById('alTotals').textContent = `${alState.total} entr${alState.total === 1 ? 'y' : 'ies'}`;
  } catch (e) {
    if (seq !== alSeq) return;
    wrap.innerHTML = `<div class="sales-state-box">Could not load the activity log. ${escapeHtml(e.message)}</div>`;
  }
}

window.showActivityLogDetail = showActivityLogDetail;
