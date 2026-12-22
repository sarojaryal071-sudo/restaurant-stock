'use strict';

// Settings > Reports: read-only sales and stock reports with the shared filter bar.
const rpState = { dateFrom: '', dateTo: '', categoryId: '' };
const rpTables = {};     // table id -> { cols, rows, page, name }
const RP_PAGE = 25;
let rpSeq = 0;

const rpNum = (v) => (v === null || v === undefined ? '-' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 3 }));
const rpDate = (ymd) => srShortDate(ymd);

function rpPreset(key) {
  const now = new Date();
  const d = (y, m, day) => srYmd(new Date(y, m, day));
  const Y = now.getFullYear(), M = now.getMonth(), D = now.getDate();
  if (key === 'today') return [d(Y, M, D), d(Y, M, D)];
  if (key === 'yesterday') return [d(Y, M, D - 1), d(Y, M, D - 1)];
  if (key === '7days') return [d(Y, M, D - 6), d(Y, M, D)];
  if (key === 'month') return [d(Y, M, 1), d(Y, M, D)];
  if (key === 'lastmonth') return [d(Y, M - 1, 1), d(Y, M, 0)];
  return ['', ''];
}

function rpQs() {
  const p = new URLSearchParams();
  if (rpState.dateFrom) p.set('dateFrom', rpState.dateFrom);
  if (rpState.dateTo) p.set('dateTo', rpState.dateTo);
  if (rpState.categoryId) p.set('categoryId', rpState.categoryId);
  return p.toString();
}

function showReportsDetail() {
  const content = document.getElementById('settingsDetailContent');
  if (!content) return;
  const [f, t] = rpPreset('7days');
  rpState.dateFrom = rpState.dateFrom || f;
  rpState.dateTo = rpState.dateTo || t;
  const block = (key, title, desc, open) => `<details class="sales-block" id="rp_${key}" ${open ? 'open' : ''}>
    <summary class="sales-block-summary"><span class="sales-block-text"><span class="sales-block-title">${title}</span><span class="sales-block-desc">${desc}</span></span>
    <span class="sales-block-badge" id="rpBadge_${key}">·</span></summary><div class="sales-block-body" id="rpBody_${key}"></div></details>`;
  content.innerHTML = `
    <div class="filter-bar" id="rpFilters">
      <div class="filter-pair">
        <div class="filter-field" data-empty="Any date"><label class="field-label" for="rpFrom">From</label><input type="date" class="field-input" id="rpFrom" value="${rpState.dateFrom}"></div>
        <div class="filter-field" data-empty="Any date"><label class="field-label" for="rpTo">To</label><input type="date" class="field-input" id="rpTo" value="${rpState.dateTo}"></div>
      </div>
      <div class="filter-field"><label class="field-label" for="rpCat">Category</label><select class="field-select" id="rpCat"><option value="">All categories</option></select></div>
      <div class="filter-actions"><div class="chip-row" id="rpPresets">
        <button class="chip" data-p="today" type="button">Today</button><button class="chip" data-p="yesterday" type="button">Yesterday</button>
        <button class="chip" data-p="7days" type="button">Last 7 days</button><button class="chip" data-p="month" type="button">This month</button>
        <button class="chip" data-p="lastmonth" type="button">Last month</button></div></div>
    </div>
    ${block('sales', 'Sales', 'What was sold, by product and category, and the stock it used.', true)}
    ${block('decreases', 'Stock decreases', 'Stock taken out by reason, per item.', false)}
    ${block('increases', 'Stock increases', 'Stock added by reason, per item.', false)}
    ${block('movement', 'Stock movement', 'Opening, received, sold, adjustments and closing per item.', false)}
    ${block('waiting', 'Waiting sales', 'Products sold but not set up yet.', false)}`;
  initFilterDates(document.getElementById('rpFilters'));
  const sync = () => document.querySelectorAll('#rpFilters input[type="date"]').forEach(i => i.syncEmpty && i.syncEmpty());
  document.getElementById('rpFrom').addEventListener('change', (e) => { rpState.dateFrom = e.target.value; rpReload(); });
  document.getElementById('rpTo').addEventListener('change', (e) => { rpState.dateTo = e.target.value; rpReload(); });
  document.getElementById('rpCat').addEventListener('change', (e) => { rpState.categoryId = e.target.value; rpReload(); });
  document.querySelectorAll('#rpPresets .chip').forEach(b => b.addEventListener('click', () => {
    [rpState.dateFrom, rpState.dateTo] = rpPreset(b.dataset.p);
    document.getElementById('rpFrom').value = rpState.dateFrom;
    document.getElementById('rpTo').value = rpState.dateTo;
    sync(); rpReload();
  }));
  ['sales', 'decreases', 'increases', 'movement', 'waiting'].forEach(k =>
    document.getElementById('rp_' + k).addEventListener('toggle', (e) => { if (e.target.open) rpLoad(k); }));
  apiCall('GET', '/pos/sales/records/categories').then(c => {
    document.getElementById('rpCat').innerHTML = '<option value="">All categories</option>' +
      (c.inventoryCategories || []).map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.name)}</option>`).join('');
  }).catch(() => {});
  rpReload();
}

function rpReload() {
  ['sales', 'decreases', 'increases', 'movement', 'waiting'].forEach(k => {
    const d = document.getElementById('rp_' + k);
    if (d && d.open) rpLoad(k);
  });
}

function rpTable(id, name, cols, rows, opts) {
  rpTables[id] = { cols, rows, page: 1, name, opts: opts || {} };
  return `<div class="rp-table" id="rpt_${id}"></div>`;
}

function rpPaint(id) {
  const t = rpTables[id];
  const host = document.getElementById('rpt_' + id);
  if (!t || !host) return;
  const pages = Math.max(1, Math.ceil(t.rows.length / RP_PAGE));
  t.page = Math.min(t.page, pages);
  const slice = t.rows.slice((t.page - 1) * RP_PAGE, t.page * RP_PAGE);
  const tot = t.opts.totals ? t.opts.totals(t.rows) : null;
  host.innerHTML = `
    <div class="sr-table-wrap${t.opts.wide ? ' rp-wide' : ''}" style="height:${t.opts.height || '18rem'}">
      <table class="sales-records-table sr-compact"><thead><tr>${t.cols.map(c => `<th${c.num ? ' class="num"' : ''}>${escapeHtml(c.h)}</th>`).join('')}</tr></thead><tbody>
      ${slice.map(r => `<tr>${t.cols.map(c => `<td class="${c.num ? 'num ' : ''}${c.nowrap ? 'sr-nowrap' : ''}">${escapeHtml(String(c.show ? c.show(r) : (r[c.k] ?? '')))}</td>`).join('')}</tr>`).join('')}
      ${tot ? `<tr class="rp-total">${t.cols.map((c, i) => `<td class="${c.num ? 'num ' : ''}sr-nowrap"><strong>${i === 0 ? 'Total' : escapeHtml(String(tot[c.k] ?? ''))}</strong></td>`).join('')}</tr>` : ''}
      </tbody></table></div>
    <div class="sr-pager" style="margin-top:var(--space-2);"><div class="sr-pager-nav">
      <button class="btn btn-ghost btn-small" data-pg="-1" type="button">Previous</button>
      <span class="sr-page-info">${t.rows.length} row${t.rows.length === 1 ? '' : 's'} · page ${t.page} of ${pages}</span>
      <button class="btn btn-ghost btn-small" data-pg="1" type="button">Next</button></div>
      <div class="sr-pager-extra"><span></span><button class="btn btn-ghost btn-small" data-csv type="button">Export CSV</button></div></div>`;
  host.querySelector('[data-pg="-1"]').disabled = t.page <= 1;
  host.querySelector('[data-pg="1"]').disabled = t.page >= pages;
  host.querySelectorAll('[data-pg]').forEach(b => b.addEventListener('click', () => { t.page += parseInt(b.dataset.pg, 10); rpPaint(id); }));
  host.querySelector('[data-csv]').addEventListener('click', () => rpCsv(id));
}

function rpCsv(id) {
  const t = rpTables[id];
  const cell = (v) => { let s = v === null || v === undefined ? '' : String(v); if (/^[=+@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const raw = (c, r) => (c.csv ? c.csv(r) : (r[c.k] === null || r[c.k] === undefined ? '' : r[c.k]));
  const lines = [t.cols.map(c => cell(c.h)).join(',')].concat(t.rows.map(r => t.cols.map(c => cell(raw(c, r))).join(',')));
  const blob = new Blob(['\uFEFF' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `${t.name}-${rpState.dateFrom || 'all'}-${rpState.dateTo || 'all'}.csv`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function rpLoad(key) {
  const body = document.getElementById('rpBody_' + key);
  if (!body) return;
  const seq = ++rpSeq;
  body.innerHTML = '<div class="loading-spinner" style="margin:1rem auto;"></div>';
  try {
    const d = await apiCall('GET', `/reports/${key}?${rpQs()}`);
    if (d && d.ok === false) throw new Error(d.error);
    const badge = document.getElementById('rpBadge_' + key);
    const ids = [];
    let html = '';
    const sumOf = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    if (key === 'sales') {
      badge.textContent = d.products.length;
      const unitsText = (bu) => (bu || []).map(u => `${Math.round(u.amount * 10) / 10} ${u.unit}`).join(' - ') || '-';
      html += `<div class="field-label">By product</div>` + rpTable('salesProducts', 'sales-by-product', [
        { h: 'Product', k: 'productName', show: r => r.productName + (r.unresolved ? ' (Not matched)' : '') },
        { h: 'Qty', k: 'quantity', num: true },
        { h: 'Unit', k: 'unit', show: r => (r.unit === '-' ? '' : r.unit) + (r.note ? ' - ' + r.note : '') },
        { h: 'Applied', k: 'applied', num: true }, { h: 'Waiting', k: 'waiting', num: true }, { h: 'Skipped', k: 'skipped', num: true }
      ], d.products, { totals: rows => ({ unit: unitsText(d.byUnit), applied: sumOf(rows, 'applied'), waiting: sumOf(rows, 'waiting'), skipped: sumOf(rows, 'skipped') }) });
      html += `<div class="field-label" style="margin-top:var(--space-3);">By category</div>` + rpTable('salesCats', 'sales-by-category', [
        { h: 'Category', k: 'categoryName' }, { h: 'Qty per unit', k: 'byUnit', show: r => unitsText(r.byUnit), csv: r => unitsText(r.byUnit) },
        { h: 'Applied', k: 'applied', num: true }, { h: 'Waiting', k: 'waiting', num: true }, { h: 'Skipped', k: 'skipped', num: true }
      ], d.categories, { height: '12rem' });
      html += `<div class="field-label" style="margin-top:var(--space-3);">Stock used by item</div>` + rpTable('salesUsed', 'stock-used', [
        { h: 'Item', k: 'itemName' }, { h: 'Stock used', k: 'stockUsed', num: true, show: r => `${rpNum(r.stockUsed)} ${r.unit || ''}`.trim(), csv: r => r.stockUsed }
      ], d.stockUsed, { height: '14rem' });
      ids.push('salesProducts', 'salesCats', 'salesUsed');
    } else if (key === 'decreases' || key === 'increases') {
      badge.textContent = d.rows.length;
      const hasValue = d.rows.some(r => r.value !== null);
      html += rpTable(key, 'stock-' + key, [
        { h: 'Reason', k: 'reason' }, { h: 'Item', k: 'itemName' },
        { h: 'Qty', k: 'quantity', num: true, show: r => `${rpNum(r.quantity)} ${r.unit || ''}`.trim(), csv: r => r.quantity },
        ...(hasValue ? [{ h: 'Value', k: 'value', num: true, show: r => (r.value === null ? '-' : rpNum(r.value)) }] : [])
      ], d.rows, hasValue ? { totals: rows => ({ value: rpNum(sumOf(rows, 'value')) }) } : {});
      html += '<div class="field-help">Reversed adjustments and their reversals are not counted. Value uses the item\'s purchase cost when set.</div>';
      ids.push(key);
    } else if (key === 'movement') {
      badge.textContent = d.rows.length;
      const nc = (h, k) => ({ h, k, num: true, show: r => rpNum(r[k]) });
      html += rpTable('movement', 'stock-movement', [
        { h: 'Item', k: 'itemName' }, nc('Opening', 'opening'), nc('Received', 'received'), nc('Sold', 'sold'),
        nc('Decr.', 'decreases'), nc('Incr.', 'increases'), nc('Count corr.', 'corrections'), nc('Closing', 'closing')
      ], d.rows, { wide: true, height: '24rem' });
      html += d.notes.map(n => `<div class="field-help">${escapeHtml(n)}</div>`).join('');
      ids.push('movement');
    } else {
      badge.textContent = d.total;
      html += d.products.length ? rpTable('waiting', 'waiting-sales', [
        { h: 'Product', k: 'productName' }, { h: 'Qty', k: 'quantity', num: true, show: r => rpNum(r.quantity) },
        { h: 'Dates', k: 'dateFrom', nowrap: true, show: r => (r.dateFrom === r.dateTo ? rpDate(r.dateFrom) : `${rpDate(r.dateFrom)} – ${rpDate(r.dateTo)}`), csv: r => `${r.dateFrom}..${r.dateTo}` },
        { h: 'Status', k: 'ready', show: r => (r.ready ? 'Ready' : (r.reason || 'Waiting')) }
      ], d.products, { height: '16rem' }) : '<div class="sales-state-box">Nothing is waiting.</div>';
      if (d.products.length) ids.push('waiting');
    }
    if (seq > 0) { body.innerHTML = html; ids.forEach(rpPaint); }
  } catch (e) {
    body.innerHTML = `<div class="sales-state-box">Could not load this report. ${escapeHtml(e.message)}</div>`;
  }
}

window.showReportsDetail = showReportsDetail;
