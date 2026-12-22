'use strict';

// Shared period browsing for record lists: a period bar (< month >, picker, chips),
// day grouping and a month accordion for Year / All time. Period state lives in
// memory only (a reload goes back to This month).

function periodNewState() {
  const d = new Date();
  const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return { mode: 'month', month: ym, year: String(d.getFullYear()), from: '', to: '', openMonth: '' };
}
function periodYm(state) { return state.month; }
function periodAddMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + delta;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
function periodMonthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15)));
}
function periodDayLabel(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}
function periodLabel(state, searching) {
  if (searching) return 'All time';
  if (state.mode === 'month') return periodMonthLabel(state.month);
  if (state.mode === 'year') return state.year;
  if (state.mode === 'range') return `${state.from || '...'} - ${state.to || '...'}`;
  return 'All time';
}
// Query params for the selected period. `searching` => all time.
function periodParams(state, searching, p) {
  p = p || new URLSearchParams();
  if (searching || state.mode === 'all') { p.set('period', 'all'); return p; }
  if (state.mode === 'month') p.set('month', state.month);
  else if (state.mode === 'year') p.set('year', state.year);
  else { if (state.from) p.set('from', state.from); if (state.to) p.set('to', state.to); }
  return p;
}
// Year, all-time and search show one collapsed row per month.
function periodIsMonthList(state, searching) { return searching || state.mode === 'year' || state.mode === 'all'; }

// Renders the bar into host. opts.noRange hides the custom range fields.
function renderPeriodBar(host, state, onChange, opts) {
  opts = opts || {};
  const searching = !!opts.searching;
  const on = (m) => (!searching && state.mode === m ? ' active' : '');
  const d = new Date();
  const thisYm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  host.innerHTML = `<div class="period-bar">
      <div class="period-nav">
        <button class="btn btn-ghost btn-small period-prev" type="button" aria-label="Previous month"${state.mode !== 'month' || searching ? ' disabled' : ''}>&lsaquo;</button>
        ${state.mode === 'month' && !searching
          ? `<input type="month" class="field-input period-month" value="${state.month}" aria-label="Month">`
          : `<span class="period-label">${periodLabel(state, searching)}</span>`}
        <button class="btn btn-ghost btn-small period-next" type="button" aria-label="Next month"${state.mode !== 'month' || searching ? ' disabled' : ''}>&rsaquo;</button>
      </div>
      <div class="chip-row period-chips">
        <button class="chip${state.mode === 'month' && state.month === thisYm && !searching ? ' active' : ''}" data-p="this" type="button">This month</button>
        <button class="chip" data-p="last" type="button">Last month</button>
        <button class="chip${on('year')}" data-p="year" type="button">This year</button>
        <button class="chip${on('all')}" data-p="all" type="button">All time</button>
      </div>
      ${opts.noRange ? '' : `<div class="filter-pair"><div class="filter-field"><label class="field-label">From</label><input type="date" class="field-input period-from" value="${state.from}"></div>
        <div class="filter-field"><label class="field-label">To</label><input type="date" class="field-input period-to" value="${state.to}"></div></div>`}
      ${searching ? '<div class="field-help">Searching all time</div>' : ''}
    </div>`;
  const set = (patch) => { Object.assign(state, patch, { openMonth: '' }); onChange(); };
  const q = (s) => host.querySelector(s);
  q('.period-prev').addEventListener('click', () => set({ month: periodAddMonth(state.month, -1) }));
  q('.period-next').addEventListener('click', () => set({ month: periodAddMonth(state.month, 1) }));
  const mi = q('.period-month');
  if (mi) mi.addEventListener('change', () => { if (/^\d{4}-\d{2}$/.test(mi.value)) set({ mode: 'month', month: mi.value }); });
  host.querySelectorAll('[data-p]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.p;
    if (k === 'this') set({ mode: 'month', month: thisYm, from: '', to: '' });
    else if (k === 'last') set({ mode: 'month', month: periodAddMonth(thisYm, -1), from: '', to: '' });
    else if (k === 'year') set({ mode: 'year', year: String(d.getFullYear()), from: '', to: '' });
    else set({ mode: 'all', from: '', to: '' });
  }));
  const f = q('.period-from'), t = q('.period-to');
  const range = () => { if (f.value || t.value) set({ mode: 'range', from: f.value, to: t.value }); else set({ mode: 'month', month: thisYm, from: '', to: '' }); };
  if (f) { f.addEventListener('change', range); t.addEventListener('change', range); }
}

// rows -> day-grouped html. getDay(row) => 'YYYY-MM-DD'; rowHtml(row) => html;
// daySummary(rowsOfDay) => short text.
function periodDayGroups(rows, getDay, rowHtml, daySummary) {
  const order = [], by = {};
  rows.forEach(r => { const k = getDay(r) || 'unknown'; if (!by[k]) { by[k] = []; order.push(k); } by[k].push(r); });
  return order.map(k => `<div class="period-day"><span>${k === 'unknown' ? 'Undated' : periodDayLabel(k)}</span><span>${daySummary ? daySummary(by[k]) : ''}</span></div>${by[k].map(rowHtml).join('')}`).join('');
}

// Collapsed month rows (Year / All time / search). months: [{month, ...}];
// cfg.summary(m) => text; cfg.loadBody(month, bodyEl) fills the opened month.
// One month open at a time; state.openMonth survives re-renders and refreshes.
function renderMonthAccordion(host, months, state, cfg) {
  if (!months.length) { host.innerHTML = `<div class="sales-state-box">${cfg.empty || 'No records.'}</div>`; return; }
  host.innerHTML = '';
  months.forEach(m => {
    const card = document.createElement('div');
    card.className = 'cat-card' + (state.openMonth === m.month ? ' expanded' : '');
    const h = document.createElement('button');
    h.type = 'button';
    h.className = 'cat-header';
    h.setAttribute('aria-expanded', state.openMonth === m.month ? 'true' : 'false');
    h.innerHTML = `<div class="cat-title-wrap"><div class="cat-name">${periodMonthLabel(m.month)}</div><div class="cat-count">${cfg.summary(m)}</div></div><svg class="cat-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>`;
    const body = document.createElement('div');
    body.className = 'cat-body';
    const inner = document.createElement('div');
    inner.className = 'cat-body-inner';
    body.appendChild(inner);
    card.append(h, body);
    host.appendChild(card);
    if (state.openMonth === m.month) cfg.loadBody(m.month, inner);
    h.addEventListener('click', () => {
      const open = !card.classList.contains('expanded');
      state.openMonth = open ? m.month : '';
      accordionToggle(host, card, h, open);
      if (open && !inner.dataset.loaded) { inner.dataset.loaded = '1'; cfg.loadBody(m.month, inner); }
    });
    if (state.openMonth === m.month) inner.dataset.loaded = '1';
  });
}

// Opened month in a month list: first page plus "Show more". fetchPage(page) =>
// { rows, total }; renderRows(allRows) => html; wire(el, allRows) attaches handlers.
async function periodPagedBody(el, fetchPage, renderRows, wire) {
  let page = 1, all = [], total = 0;
  const draw = () => {
    el.innerHTML = (renderRows(all) || '<div class="sales-state-box">No records.</div>') +
      (all.length < total ? '<div style="text-align:center;margin:var(--space-2) 0;"><button class="btn btn-ghost btn-small period-more" type="button">Show more</button></div>' : '');
    wire(el, all);
    const more = el.querySelector('.period-more');
    if (more) more.addEventListener('click', async () => { more.disabled = true; page++; await load(); });
  };
  const load = async () => {
    try {
      const d = await fetchPage(page);
      all = all.concat(d.rows || []); total = d.total || 0;
      draw();
    } catch (e) { el.innerHTML = `<div class="sales-state-box">Could not load. ${escapeHtml(e.message || '')}</div>`; }
  };
  el.innerHTML = '<div class="loading-spinner" style="margin:1rem auto;"></div>';
  await load();
}

// "No records in <Month Year>" with a Show all time link.
function periodEmptyHtml(state) {
  const what = state.mode === 'month' ? periodMonthLabel(state.month) : periodLabel(state, false);
  return `<div class="sales-state-box">No records in ${what}. <button class="btn btn-ghost btn-small period-all-link" type="button">Show all time</button></div>`;
}
function wirePeriodEmpty(root, state, onChange) {
  const b = root.querySelector('.period-all-link');
  if (b) b.addEventListener('click', () => { Object.assign(state, { mode: 'all', from: '', to: '', openMonth: '' }); onChange(); });
}
