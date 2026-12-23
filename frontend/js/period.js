'use strict';

// Shared period browsing for record lists: a period bar (< month >, picker, chips),
// day grouping and a month accordion for Year / All time. Period state lives in
// memory only (a reload goes back to This month).

function periodNewState() {
  const d = new Date();
  const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return { mode: 'month', month: ym, year: String(d.getFullYear()), from: '', to: '', preset: '', openMonth: '' };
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
  if (state.mode === 'range') return periodRangeLabel(state.from, state.to);
  return 'All time';
}
// "22 Dec 2026" for one day, "18 Dec - 22 Dec 2026" for a range (years shown when they differ).
function periodDayShort(ymd, withYear) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}
function periodRangeLabel(from, to) {
  if (!from && !to) return 'Custom';
  if (from && to && from === to) return periodDayShort(from, true);
  if (from && to) {
    const same = from.slice(0, 4) === to.slice(0, 4);
    return `${periodDayShort(from, !same)} - ${periodDayShort(to, true)}`;
  }
  return from ? `From ${periodDayShort(from, true)}` : `Until ${periodDayShort(to, true)}`;
}
// Query params for the selected period. `searching` => all time.
function periodParams(state, searching, p) {
  p = p || new URLSearchParams();
  if (searching || state.mode === 'all') { p.set('period', 'all'); return p; }
  if (state.mode === 'month') p.set('month', state.month);
  else if (state.mode === 'year') p.set('year', state.year);
  else if (state.from || state.to) { if (state.from) p.set('from', state.from); if (state.to) p.set('to', state.to); }
  else p.set('period', 'all');
  return p;
}
// Year, all-time and search show one collapsed row per month.
function periodIsMonthList(state, searching) { return searching || state.mode === 'year' || state.mode === 'all'; }

const periodYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function periodActiveChip(state, thisYm, searching) {
  if (searching) return 'all';
  if (state.customOpen) return 'custom';
  if (state.mode === 'month') return state.month === thisYm ? 'this' : (state.month === periodAddMonth(thisYm, -1) ? 'last' : '');
  if (state.mode === 'year') return 'year';
  if (state.mode === 'all') return 'all';
  if (state.customOpen) return 'custom';
  return ['today', 'yesterday', '7days'].includes(state.preset) ? state.preset : 'custom';
}

// Period part of the filter toolbar: stepper row, ONE scrollable chip row, and a
// From/To row only while "Custom" is active. Safe to re-render on every load (it holds
// no search field). opts.searching => All time + note.
function renderPeriodBar(host, state, onChange, opts) {
  opts = opts || {};
  const searching = !!opts.searching;
  const d = new Date();
  const thisYm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const active = periodActiveChip(state, thisYm, searching);
  const stepOff = state.mode !== 'month' || searching;
  const atNow = state.mode === 'month' && state.month >= thisYm;   // never step into the future
  const chip = (k, label) => `<button class="chip${active === k ? ' active' : ''}" data-p="${k}" type="button" aria-pressed="${active === k}">${label}</button>`;
  host.innerHTML = `<div class="ft-stepper">
      <button class="btn btn-ghost period-prev" type="button" aria-label="Previous month"${stepOff ? ' disabled' : ''}>&lsaquo;</button>
      ${!stepOff
        ? `<input type="month" class="field-input period-month" value="${state.month}" max="${thisYm}" aria-label="Month and year">`
        : `<span class="period-label">${periodLabel(state, searching)}</span>`}
      <button class="btn btn-ghost period-next" type="button" aria-label="Next month"${stepOff || atNow ? ' disabled' : ''}>&rsaquo;</button>
    </div>
    <div class="chip-row ft-chips" role="group" aria-label="Period">
      ${chip('today', 'Today')}${chip('yesterday', 'Yesterday')}${chip('7days', 'Last 7 days')}${chip('this', 'This month')}${chip('last', 'Last month')}${chip('year', 'This year')}${chip('all', 'All time')}${chip('custom', 'Custom')}
    </div>
    ${active === 'custom' && !searching ? `<div class="ft-custom-wrap"><div class="filter-pair ft-custom">
      <div class="filter-field" data-empty="Any date"><input type="date" class="field-input period-from" value="${state.customOpen ? '' : state.from}" max="${periodYmd(d)}" aria-label="From date"></div>
      <div class="filter-field" data-empty="Any date"><input type="date" class="field-input period-to" value="${state.customOpen ? '' : state.to}" max="${periodYmd(d)}" aria-label="To date"></div>
      <button class="btn btn-gold period-apply" type="button" disabled>Apply</button>
    </div><div class="field-help ft-hint" aria-live="polite"></div></div>` : ''}
    ${searching ? '<div class="field-help">Searching all time</div>' : ''}`;
  const set = (patch) => { Object.assign(state, { preset: '', openMonth: '', customOpen: false }, patch); onChange(); };
  const q = (s2) => host.querySelector(s2);
  q('.period-prev').addEventListener('click', () => set({ month: periodAddMonth(state.month, -1) }));
  q('.period-next').addEventListener('click', () => { if (!atNow) set({ month: periodAddMonth(state.month, 1) }); });
  const mi = q('.period-month');
  if (mi) mi.addEventListener('change', () => { if (/^\d{4}-\d{2}$/.test(mi.value)) set({ mode: 'month', month: mi.value > thisYm ? thisYm : mi.value, from: '', to: '' }); });
  host.querySelectorAll('[data-p]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.p;
    const day = (off) => periodYmd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + off));
    if (k === 'today') set({ mode: 'range', preset: 'today', from: day(0), to: day(0) });
    else if (k === 'yesterday') set({ mode: 'range', preset: 'yesterday', from: day(-1), to: day(-1) });
    else if (k === '7days') set({ mode: 'range', preset: '7days', from: day(-6), to: day(0) });
    else if (k === 'this') set({ mode: 'month', month: thisYm, from: '', to: '' });
    else if (k === 'last') set({ mode: 'month', month: periodAddMonth(thisYm, -1), from: '', to: '' });
    else if (k === 'year') set({ mode: 'year', year: String(d.getFullYear()), from: '', to: '' });
    else if (k === 'all') set({ mode: 'all', from: '', to: '' });
    else if (active !== 'custom') { state.customOpen = true; renderPeriodBar(host, state, onChange, opts); }   // opens empty; nothing is filtered until Apply
  }));
  const f = q('.period-from'), t = q('.period-to');
  if (f) {
    initFilterDates(host);
    const apply = q('.period-apply'), hint = q('.ft-hint');
    // Pending values only: nothing is applied on focus, input, change or blur.
    const check = () => {
      const ok = !!f.value && !!t.value && f.value <= t.value;
      apply.disabled = !ok;
      hint.textContent = (f.value && t.value && f.value > t.value) ? 'From must be on or before To.'
        : (!f.value || !t.value) ? 'Pick both dates, then press Apply.' : '';
    };
    f.addEventListener('input', check); t.addEventListener('input', check);
    f.addEventListener('change', check); t.addEventListener('change', check);
    apply.addEventListener('click', () => { if (!apply.disabled) set({ mode: 'range', preset: 'custom', from: f.value, to: t.value }); });
    check();
    if (!state.customOpen) { f.value = state.from; t.value = state.to; f.syncEmpty && f.syncEmpty(); t.syncEmpty && t.syncEmpty(); check(); }
  }
}

// The whole filter toolbar, built ONCE per page (so typing in search keeps focus):
//   row 1-2 period stepper + chips (re-rendered by the page through api.periodHost),
//   row 3 search, row 4 inline dropdowns + "More (n)" sheet, then active-filter chips.
// cfg: { onChange(), search?:{placeholder,get(),set(v)}, inline:[field], more:[field], moreTitle }
// field: { key, label, options:[{v,l}], get(), set(v) }  (set only stores; the toolbar calls onChange)
function buildFilterToolbar(host, cfg) {
  host.classList.add('filter-bar', 'ft');
  const inline = cfg.inline || [], more = cfg.more || [];
  const all = inline.concat(more);
  host.innerHTML = `<div class="ft-period"></div>
    ${cfg.search ? `<input type="search" class="field-input ft-search" placeholder="${escapeHtml(cfg.search.placeholder || 'Search')}" aria-label="${escapeHtml(cfg.search.placeholder || 'Search')}" autocomplete="off">` : ''}
    ${inline.length || more.length ? '<div class="ft-row"></div>' : ''}
    <div class="chip-row ft-active"></div>`;
  const periodHost = host.querySelector('.ft-period');
  const row = host.querySelector('.ft-row');
  const activeHost = host.querySelector('.ft-active');
  const optHtml = (f) => `<option value="">${escapeHtml(f.allLabel || 'All')}</option>` + (f.options || []).map(o => `<option value="${escapeHtml(o.v)}">${escapeHtml(o.l)}</option>`).join('');
  let timer = null;
  const change = () => { cfg.onChange(); };
  const fireSoon = () => { clearTimeout(timer); timer = setTimeout(change, 300); };

  const si = host.querySelector('.ft-search');
  if (si) si.addEventListener('input', () => { cfg.search.set(si.value.trim()); fireSoon(); });

  const moreBtn = document.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'btn btn-ghost ft-more';
  const selects = {};
  if (row) {
    inline.forEach(f => {
      const sel = document.createElement('select');
      sel.className = 'field-select';
      sel.setAttribute('aria-label', f.label);
      sel.addEventListener('change', () => { f.set(sel.value); change(); });
      selects[f.key] = sel;
      row.appendChild(sel);
    });
    if (more.length) row.appendChild(moreBtn);
  }

  const labelOf = (f, v) => { const o = (f.options || []).find(x => String(x.v) === String(v)); return o ? o.l : v; };
  const moreCount = () => more.filter(f => f.get()).length;

  function refresh() {
    inline.forEach(f => { const sel = selects[f.key]; sel.innerHTML = optHtml(f); sel.value = f.get() || ''; });
    moreBtn.textContent = more.length ? `More${moreCount() ? ` (${moreCount()})` : ''}` : '';
    if (si && document.activeElement !== si) si.value = cfg.search.get() || '';
    const chips = all.filter(f => f.get()).map(f => ({ label: `${f.label}: ${labelOf(f, f.get())}`, clear: () => f.set('') }));
    activeHost.innerHTML = chips.map((c, i) => `<button class="chip active" data-i="${i}" type="button">${escapeHtml(c.label)} &times;</button>`).join('') +
      (chips.length || (cfg.search && cfg.search.get()) ? '<button class="filter-clear" type="button" data-all>Clear filters</button>' : '');
    activeHost.style.display = activeHost.innerHTML ? '' : 'none';
    activeHost.querySelectorAll('[data-i]').forEach(b => b.addEventListener('click', () => { chips[parseInt(b.dataset.i, 10)].clear(); change(); }));
    const ca = activeHost.querySelector('[data-all]');
    if (ca) ca.addEventListener('click', () => { all.forEach(f => f.set('')); if (cfg.search) { cfg.search.set(''); if (si) si.value = ''; } change(); });
  }

  // "More" sheet: the app's centred modal pattern with the back-button guard.
  function openSheet() {
    let ov = document.getElementById('ftSheetOverlay');
    if (!ov) {
      ov = document.createElement('div');
      ov.className = 'modal-overlay ft-sheet-overlay';
      ov.id = 'ftSheetOverlay';
      ov.setAttribute('data-no-dismiss', '');
      document.body.appendChild(ov);
    }
    ov.innerHTML = `<div class="modal-card ft-sheet filter-bar" style="max-width:420px;">
      <div class="modal-title">${escapeHtml(cfg.moreTitle || 'More filters')}</div>
      ${more.map((f, i) => `<div class="filter-field"><label class="field-label" for="ftm_${i}">${escapeHtml(f.label)}</label>
        <select class="field-select" id="ftm_${i}">${optHtml(f)}</select></div>`).join('')}
      <div class="modal-actions"><button class="btn btn-ghost" id="ftClear" type="button">Clear</button><button class="btn btn-gold" id="ftApply" type="button">Apply</button></div></div>`;
    more.forEach((f, i) => { ov.querySelector('#ftm_' + i).value = f.get() || ''; });
    pushBackGuard({ isDirty: () => false, onLeave: () => closeModal(ov) });
    openModal(ov);
    const done = (clear) => {
      more.forEach((f, i) => f.set(clear ? '' : ov.querySelector('#ftm_' + i).value));
      leaveBackGuardSilently();
      closeModal(ov);
      change();
    };
    ov.querySelector('#ftApply').onclick = () => done(false);
    ov.querySelector('#ftClear').onclick = () => done(true);
  }
  moreBtn.addEventListener('click', openSheet);
  refresh();
  return { periodHost, refresh, setOptions: (key, options) => { const f = all.find(x => x.key === key); if (f) { f.options = options; refresh(); } } };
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
  return `<div class="sales-state-box">No records in ${periodLabel(state, false)}.</div>`;
}
// A failed list load: visible reason + Retry (the toolbar above is untouched).
// SESSION_EXPIRED never reaches here: apiCall already signs the user out.
function periodShowError(host, what, e, action, retry) {
  if (!host) return;
  const forbidden = e && e.code === 'FORBIDDEN';
  const reason = forbidden ? "You don't have permission to view this" : ((e && e.message) || 'Something went wrong');
  try { console.error('[load failed]', action || what, (e && e.code) || '', (e && e.message) || ''); } catch (x) { /* ignore */ }
  host.innerHTML = `<div class="warn-box load-error" role="alert"><b>Couldn't load ${escapeHtml(what)}: ${escapeHtml(reason)}</b>
    ${forbidden ? '' : '<div style="margin-top:var(--space-2);"><button class="btn btn-ghost btn-small period-retry" type="button">Retry</button></div>'}</div>`;
  const b = host.querySelector('.period-retry');
  if (b && retry) b.addEventListener('click', retry);
}
// Counters show "-" while loading or after a failure, never a fake 0.
function periodSetBadge(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = (value === null || value === undefined) ? '-' : value;
}
function wirePeriodEmpty() { /* empty states are text only; the period changes through the stepper and pills */ }

// Toolbar with only the period part (pages with no search or other filters).
function renderSimpleToolbar(host, state, onChange, opts) {
  const tb = buildFilterToolbar(host, { onChange: function () {} });
  renderPeriodBar(tb.periodHost, state, onChange, opts);
  return tb;
}
