'use strict';

// Settings > Activity Log: read-only, filtered, paged view of the logs table.

const alPeriod = periodNewState();
const alState = { userId: '', action: '', search: '', page: 1, pageSize: 25, total: 0 };
let alTimer = null;
let alSeq = 0;

// Readable names for known actions; anything else is title-cased from its key.
const AL_ACTION_NAMES = {
  LOGIN: 'Signed in', LOGOUT: 'Signed out',
  STAFF_DELETED: 'Staff deleted', STAFF_ARCHIVED: 'Staff archived', PREP_CREATED: 'Prep created', PREP_UPDATED: 'Prep updated', PREP_DELETED: 'Prep deleted', PREP_BATCH_MADE: 'Batch made', PREP_BATCH_REVERSED: 'Batch reversed', RECIPE_TYPE_CHANGED: 'Recipe type changed', ROLE_CREATED: 'Role created', ROLE_RENAMED: 'Role renamed', ROLE_DELETED: 'Role deleted',
  SAVE_STOCK: 'Stock count saved', BATCH_SAVE: 'Stock count saved', RECIPE_SALE: 'Recipe sold', CSV_RECIPE_SALE: 'Recipe sold (import)', ADD_CUSTOM_ITEM: 'Item created', UPDATE_ITEM: 'Item updated',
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
  ADJUSTMENT_REVERSED: 'Stock adjustment reversed', reversal: 'Reversal',
  WAITING_SALES_APPLIED: 'Waiting sales applied', WAITING_SALES_SKIPPED: 'Waiting sales skipped', WAITING_SALES_DISCARDED: 'Waiting sales discarded',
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
      <div id="alPeriodBar"></div>
      <input type="text" class="field-input" id="alSearch" placeholder="Search details" aria-label="Search details" autocomplete="off">
      <div class="filter-pair stack-narrow">
        <div class="filter-field"><label class="field-label" for="alUser">Person</label><select class="field-select" id="alUser"><option value="">Everyone</option></select></div>
        <div class="filter-field"><label class="field-label" for="alAction">Action</label><select class="field-select" id="alAction"><option value="">All actions</option></select></div>
      </div>
      <div class="filter-actions"><button class="filter-clear" id="alClear" type="button">Clear filters</button></div>
    </div>
    <div class="sr-table-wrap" id="alTableWrap"></div>
    <div class="sr-footer" id="alFooter">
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
  $('alUser').addEventListener('change', (e) => { alState.userId = e.target.value; refresh(); });
  $('alAction').addEventListener('change', (e) => { alState.action = e.target.value; refresh(); });
  $('alSearch').addEventListener('input', (e) => {
    clearTimeout(alTimer);
    alTimer = setTimeout(() => { alState.search = e.target.value.trim(); refresh(); }, 300);
  });
  $('alClear').addEventListener('click', () => {
    Object.assign(alState, { userId: '', action: '', search: '' });
    ['alSearch', 'alUser', 'alAction'].forEach(id => { $(id).value = ''; });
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

// "1 items" -> "1 item" for entries written before the grammar was fixed at the source.
function alFixPlural(t) {
  return String(t || '').replace(/\b1 items\b/g, '1 item').replace(/\b1 lines\b/g, '1 line');
}

const alShortFmt = () => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const alFullFmt = () => new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'medium' });
let alRows = [];

function alRowsHtml(rows) {
  const fmt = alShortFmt();
  const chev = '<span class="al-chevron" aria-hidden="true">&rsaquo;</span>';
  const items = rows.map((r, i) => ({ r, i }));
  const day = (x) => x.r.day;
  const sum = (g) => `${g.length} action${g.length === 1 ? '' : 's'}`;
  return `<table class="sales-records-table al-table al-table-only"><thead><tr><th>Time</th><th>Person</th><th>Action</th><th>Details</th></tr></thead><tbody>
    ${(() => { let last = null; return items.map(({ r, i }) => (r.day !== last ? (last = r.day, `<tr class="period-day-row"><td colspan="4"><div class="period-day"><span>${periodDayLabel(r.day)}</span><span>${sum(items.filter(x => x.r.day === r.day))}</span></div></td></tr>`) : '') +
      `<tr data-i="${i}" tabindex="0" role="button"><td class="sr-nowrap">${escapeHtml(fmt.format(new Date(r.timestamp)))}</td><td>${escapeHtml(r.userName || '—')}</td><td>${escapeHtml(alActionName(r.action))}</td><td>${escapeHtml(alFixPlural(r.details))}</td></tr>`).join(''); })()}
    </tbody></table>
    <div class="al-list">${periodDayGroups(items, day, ({ r, i }) => `<div class="al-item" data-i="${i}" tabindex="0" role="button">
      <div class="al-item-main">
        <div class="al-item-top"><span class="al-item-action">${escapeHtml(alActionName(r.action))}</span><span class="al-item-time">${escapeHtml(fmt.format(new Date(r.timestamp)))}</span></div>
        <div class="al-item-sub">${escapeHtml(r.userName || '—')} · ${escapeHtml(alFixPlural(r.details))}</div>
      </div>${chev}</div>`, sum)}</div>`;
}
function alWire(root, rows) {
  root.querySelectorAll('[data-i]').forEach(el => {
    const open = () => openActivityDetail(rows[parseInt(el.dataset.i, 10)]);
    el.addEventListener('click', open);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}
function alFilterParams(p) {
  ['userId', 'action', 'search'].forEach(k => { if (alState[k]) p.set(k, alState[k]); });
  return p;
}

async function loadActivityLog() {
  const wrap = document.getElementById('alTableWrap');
  if (!wrap) return;
  const seq = ++alSeq;
  const searching = !!alState.search;
  const reload = () => { alState.page = 1; loadActivityLog(); };
  renderPeriodBar(document.getElementById('alPeriodBar'), alPeriod, reload, { searching });
  const monthList = periodIsMonthList(alPeriod, searching);
  document.getElementById('alFooter').style.display = monthList ? 'none' : '';
  try {
    if (monthList) {
      const p = alFilterParams(periodParams(alPeriod, searching, new URLSearchParams({ summary: 'months' })));
      const data = await apiCall('GET', '/audit/logs?' + p.toString());
      if (seq !== alSeq) return;
      renderMonthAccordion(wrap, data.months || [], alPeriod, {
        empty: 'No activity matches these filters.',
        summary: (m) => `<b>${m.actions}</b> action${m.actions === 1 ? '' : 's'}`,
        loadBody: (month, el) => periodPagedBody(el, async (pg) => {
          const q = alFilterParams(new URLSearchParams({ page: pg, pageSize: 50 }));
          q.set('month', month);
          const r = await apiCall('GET', '/audit/logs?' + q.toString());
          return { rows: r.rows || [], total: r.total || 0 };
        }, alRowsHtml, alWire)
      });
      return;
    }
    const p = alFilterParams(periodParams(alPeriod, searching, new URLSearchParams({ page: alState.page, pageSize: alState.pageSize })));
    const data = await apiCall('GET', '/audit/logs?' + p.toString());
    if (seq !== alSeq) return;
    alState.total = data.total || 0;
    const pages = Math.max(1, Math.ceil(alState.total / alState.pageSize));
    if (alState.page > pages) { alState.page = pages; return loadActivityLog(); }
    alRows = data.rows || [];
    if (!alRows.length) {
      wrap.innerHTML = periodEmptyHtml(alPeriod);
      wirePeriodEmpty(wrap, alPeriod, reload);
    } else {
      wrap.innerHTML = alRowsHtml(alRows);
      alWire(wrap, alRows);
    }
    document.getElementById('alPageInfo').textContent = `Page ${alState.page} of ${pages}`;
    document.getElementById('alPrev').disabled = alState.page <= 1;
    document.getElementById('alNext').disabled = alState.page >= pages;
    document.getElementById('alTotals').textContent = `${alState.total} entr${alState.total === 1 ? 'y' : 'ies'}`;
  } catch (e) {
    if (seq !== alSeq) return;
    wrap.innerHTML = `<div class="sales-state-box">Could not load the activity log. ${escapeHtml(e.message)}</div>`;
  }
}

// ---- Detail modal --------------------------------------------------
const alVal = (v) => (v === null || v === undefined || v === '' ? '—' : escapeHtml(String(v)));
const alNum = (v) => (v === null || v === undefined || isNaN(Number(v)) ? '—' : String(Math.round(Number(v) * 1000) / 1000));

function alStructured(meta) {
  let html = '';
  if (Array.isArray(meta.items) && meta.items.length) {
    const hasBA = meta.items.some(i => i.before !== undefined || i.after !== undefined);
    const hasReason = meta.items.some(i => i.reason || i.note);
    html += '<div class="field-label">Items</div><div style="overflow-x:auto"><table><thead><tr><th>Item</th>' +
      (hasBA ? '<th>Before</th><th>After</th>' : '') + '<th>Change</th>' + (hasReason ? '<th>Reason</th>' : '') + '</tr></thead><tbody>' +
      meta.items.map(i => {
        const delta = i.delta !== undefined ? i.delta : (i.after - i.before);
        const sign = Number(delta) > 0 ? '+' : '';
        const unit = i.unit ? ' ' + escapeHtml(i.unit) : '';
        return `<tr><td>${alVal(i.name)}</td>` +
          (hasBA ? `<td class="num">${alNum(i.before)}${unit}</td><td class="num">${alNum(i.after)}${unit}</td>` : '') +
          `<td class="num">${sign}${alNum(delta)}${unit}</td>` +
          (hasReason ? `<td>${alVal(alActionName(i.reason || ''))}${i.note ? '<br>' + escapeHtml(i.note) : ''}</td>` : '') + '</tr>';
      }).join('') + '</tbody></table></div>';
    if (meta.itemsMore) html += `<div class="field-help">and ${meta.itemsMore} more</div>`;
  }
  if (Array.isArray(meta.changes) && meta.changes.length) {
    html += '<div class="field-label">Changes</div><dl>' + meta.changes.map(c =>
      `<dt>${escapeHtml(c.field)}</dt><dd>${c.from === null || c.from === undefined ? '' : escapeHtml(String(c.from)) + ' &rarr; '}${alVal(c.to)}</dd>`).join('') + '</dl>';
    if (meta.changesMore) html += `<div class="field-help">and ${meta.changesMore} more</div>`;
  }
  if (meta.reason) html += `<dl><dt>Reason</dt><dd>${escapeHtml(meta.reason)}</dd></dl>`;
  if (meta.note) html += `<dl><dt>Note</dt><dd>${escapeHtml(meta.note)}</dd></dl>`;
  if (meta.extra && typeof meta.extra === 'object') {
    html += '<dl>' + Object.entries(meta.extra).map(([k, v]) =>
      `<dt>${escapeHtml(k.replace(/([A-Z])/g, ' $1').toLowerCase())}</dt><dd>${alVal(Array.isArray(v) ? v.join(', ') : v)}</dd>`).join('') + '</dl>';
  }
  return html;
}

function ensureActivityDetailModal() {
  let ov = document.getElementById('alDetailOverlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.className = 'modal-overlay';
  ov.id = 'alDetailOverlay';
  ov.setAttribute('data-no-dismiss', '');
  ov.innerHTML = `<div class="modal-card al-detail" style="max-width:520px;max-height:85vh;overflow:auto">
    <div class="modal-title" id="alDetailTitle"></div>
    <div id="alDetailBody"></div>
    <div class="modal-actions"><button class="btn btn-gold" id="alDetailClose" type="button">Close</button></div></div>`;
  document.body.appendChild(ov);
  ov.addEventListener('click', (e) => { if (e.target === ov) requestBackGuardLeave(); });
  document.getElementById('alDetailClose').addEventListener('click', () => requestBackGuardLeave());
  return ov;
}

function openActivityDetail(r) {
  if (!r) return;
  const ov = ensureActivityDetailModal();
  document.getElementById('alDetailTitle').textContent = alActionName(r.action);
  const meta = r.meta && typeof r.meta === 'object' ? r.meta : null;
  const person = r.userName ? r.userName + (r.userRole ? ` (${r.userRole})` : '') : '—';
  let body = `<dl><dt>Action</dt><dd>${escapeHtml(alActionName(r.action))}</dd>
    <dt>Date and time</dt><dd>${escapeHtml(alFullFmt().format(new Date(r.timestamp)))}</dd>
    <dt>Person</dt><dd>${escapeHtml(person)}</dd>
    <dt>Summary</dt><dd>${escapeHtml(alFixPlural(r.details)) || '—'}</dd></dl>`;
  const structured = meta ? alStructured(meta) : '';
  body += structured || '<div class="field-help">No further details were recorded for this older entry.</div>';
  document.getElementById('alDetailBody').innerHTML = body;
  pushBackGuard({ isDirty: () => false, onLeave: () => closeModal(ov) });
  openModal(ov);
}

window.showActivityLogDetail = showActivityLogDetail;
