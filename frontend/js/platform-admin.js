'use strict';

// Platform admin shell. Inert unless the login endpoint answers { kind: 'platform' }, which the server only does
// when PLATFORM_ADMIN_ENABLED=true and the credential is a platform admin's. Uses the app's existing tokens/classes.
(function () {
  const KEY = 'sc_platform_token';           // sessionStorage only: closing the tab signs the admin out
  let token = null, admin = null, page = 'restaurants', navBusy = false;
  const root = () => document.getElementById('platformRoot');
  const main = () => document.getElementById('pfMain');
  // Escapes quotes too, so the value is safe both as text and inside an HTML attribute.
  const esc = (s) => escapeHtml(String(s == null ? '' : s)).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const date = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'never');
  const when = (iso) => (iso ? date(iso) + ' ' + new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '-');

  async function pf(method, path, body) {
    const opts = { method, headers: { Authorization: 'Bearer ' + token } };
    if (body !== undefined && method !== 'GET') { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    let res;
    try { res = await fetch(API_BASE + '/platform' + path, opts); } catch (e) { throw new Error('Network error - unable to reach the server.'); }
    let d = null; try { d = await res.json(); } catch (e) { /* not json */ }
    if (res.status === 401) { signOut(d && d.error); throw new Error((d && d.error) || 'Signed out.'); }
    if (!d || d.ok === false) throw new Error((d && d.error) || 'Something went wrong.');
    return d;
  }

  // While the admin is shown, the restaurant app's hidden dialogs must not take keyboard focus.
  function isolate(on) {
    const keep = ['platformRoot', 'confirmOverlay', 'toastStack'];
    const co = document.getElementById('confirmOverlay');   // shared confirm dialog: focusable only while open
    if (confirmObs) { confirmObs.disconnect(); confirmObs = null; }
    if (co) { if (on) { const sync = () => { co.inert = !co.classList.contains('open'); }; sync(); confirmObs = new MutationObserver(sync); confirmObs.observe(co, { attributes: true, attributeFilter: ['class'] }); } else co.inert = false; }
    [...document.body.children].forEach(el => {
      if (on) { if (!keep.includes(el.id) && !/^(SCRIPT|STYLE|LINK)$/.test(el.tagName) && !el.inert) { el.inert = true; el.setAttribute('data-pf-inert', ''); } }
      else if (el.hasAttribute('data-pf-inert')) { el.inert = false; el.removeAttribute('data-pf-inert'); }
    });
  }
  let confirmObs = null;
  // Browser chrome (iOS status bar, address bar) follows the admin's base colour in either theme; restored for the restaurant app on sign-out.
  let metaOrig = null, themeObs = null;
  function chromeColour(on) {
    const m = document.querySelector('meta[name="theme-color"]'); if (!m) return;
    if (themeObs) { themeObs.disconnect(); themeObs = null; }
    if (!on) { if (metaOrig != null) m.setAttribute('content', metaOrig); metaOrig = null; return; }
    if (metaOrig == null) metaOrig = m.getAttribute('content');
    const sync = () => { const v = getComputedStyle(document.documentElement).getPropertyValue('--charcoal-0').trim(); if (v) m.setAttribute('content', v); };
    sync(); themeObs = new MutationObserver(sync); themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', sync);
  }
  // ---------- Admin theme: own preference (pf-theme), follows the system until the admin chooses; the restaurant app's theme is restored on sign-out ----------
  const PF_THEME = 'pf-theme';
  let themePrev = null;
  const sysTheme = () => (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const themePref = () => { let v = null; try { v = localStorage.getItem(PF_THEME); } catch (e) { /* ignore */ } return v === 'light' || v === 'dark' ? v : 'system'; };
  function themeApply() {
    const p = themePref(); document.documentElement.setAttribute('data-theme', p === 'system' ? sysTheme() : p);
    const cur = document.documentElement.getAttribute('data-theme');
    root().querySelectorAll('.pf-themebtn').forEach(b => { b.setAttribute('aria-label', cur === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'); b.title = b.getAttribute('aria-label'); });
    root().querySelectorAll('.pf-theme-seg [data-v]').forEach(b => { const on = b.dataset.v === p; b.setAttribute('aria-pressed', String(on)); });
  }
  function themeSet(v) { try { if (v === 'system') localStorage.removeItem(PF_THEME); else localStorage.setItem(PF_THEME, v); } catch (e) { /* ignore */ } themeApply(); }
  function themeBegin() { themePrev = document.documentElement.getAttribute('data-theme'); themeApply(); if (window.matchMedia) window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (admin && themePref() === 'system') themeApply(); }); }
  function themeEnd() {
    let v = null; try { v = localStorage.getItem('sc_theme'); } catch (e) { /* ignore */ }
    document.documentElement.setAttribute('data-theme', v === 'light' || v === 'dark' ? v : (themePrev || sysTheme()));
  }
  const themeBtn = () => `<button class="pf-themebtn" type="button" aria-label="Switch theme"><svg class="pf-ic-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg><svg class="pf-ic-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg></button>`;
  function signOut(msg) {
    closeLive(); token = null; admin = null;
    try { sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    root().classList.add('hidden'); root().innerHTML = ''; isolate(false); chromeColour(false); themeEnd();
    if (typeof showLogin === 'function') showLogin();
    if (msg) document.getElementById('authError').textContent = msg;
  }

  const ALL_GROUPS = [
    ['Operate', [
      ['dashboard', 'Home', '<path d="M3 12l9-9 9 9"/><path d="M5 10v10h14V10"/>', 'dashboard.view'],
      ['restaurants', 'Restaurants', '<path d="M7 3v8a2 2 0 0 0 2 2v8"/><path d="M5 3v6M9 3v6"/><path d="M17 21V3c-2 2-3 5-3 8h3"/>', 'restaurants.view'],
      ['onboarding', 'Onboarding', '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>', 'restaurants.view'],
      ['communication', 'Messages', '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>', 'messages.use']]],
    ['Monitor', [
      ['health', 'Health', '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>', 'health.view'],
      ['errors', 'Errors', '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>', 'errors.view'],
      ['audit', 'Audit', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>', 'audit.view']]],
    ['Admin', [
      ['settings', 'Settings', '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>']]],
    ['Business', [
      ['finance', 'Finance', '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>', 'finance.view']]]
  ];
  let GROUPS = ALL_GROUPS, NAV = [].concat.apply([], ALL_GROUPS.map(g => g[1]));
  const has = (perm) => !!(admin && admin.permissions && admin.permissions.includes(perm));
  // Menus and screens are built from the permission list the server sent. The server enforces it as well.
  function applyPerms() {
    GROUPS = ALL_GROUPS.map(g => [g[0], g[1].filter(n => !n[3] || has(n[3]))]).filter(g => g[1].length);
    NAV = [].concat.apply([], GROUPS.map(g => g[1]));
  }
  const firstPage = () => (admin && admin.role === 'finance' && has('finance.view') ? 'finance' : (NAV[0] ? NAV[0][0] : 'restaurants'));
  const ICON = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>', chev: '<path d="M6 9l6 6 6-6"/>', cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>', pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', pause: '<path d="M8 5v14M16 5v14"/>', warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
    chat: '<path d="M4 5h10a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H9l-3 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="M18 9h2a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1v2.5L16 18h-4a2 2 0 0 1-1.6-.8"/>',
    rest: '<path d="M7 3v8a2 2 0 0 0 2 2v8"/><path d="M5 3v6M9 3v6"/><path d="M17 21V3c-2 2-3 5-3 8h3"/>', mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
    trend: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>', check: '<path d="M5 12l5 5 9-10"/>'
  };
  const ic = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;

  // ---------- small shared components ----------
  const pill = (text, kind, big) => `<span class="pf-pill pf-pill-${kind || 'muted'}${big ? ' pf-pill-lg' : ''}">${esc(text)}</span>`;
  const STATUS_KIND = { active: 'good', trial: 'low', suspended: 'zero' };
  const statusPill = (st, big) => pill(st, STATUS_KIND[st] || 'muted', big);
  const HEALTH_WORD = { green: 'Healthy', amber: 'Needs attention', red: 'At risk' };
  const healthPill = (d) => `<span class="pf-pill pf-pill-${d === 'green' ? 'good' : d === 'amber' ? 'low' : 'zero'} pf-pill-lg"><span class="pf-dot pf-dot-${d}"></span>${esc(HEALTH_WORD[d] || d)}</span>`;
  const card = (title, body, action, icon) => `<section class="pf-card"><div class="pf-card-h"><h2 class="pf-cardtitle">${icon ? ic(icon) : ''}${esc(title)}</h2>${action || ''}</div>${body}</section>`;
  // Designed empty state for a pane: soft circle with a thin line icon, serif title, one sentence, optional action / extra line.
  const paneEmpty = (icon, title, hint, extraHtml) => `<div class="pf-pane-empty"><span class="pf-pane-ic">${ic(icon)}</span><h2 class="pf-pane-t">${esc(title)}</h2>${hint ? `<p>${esc(hint)}</p>` : ''}${extraHtml || ''}</div>`;
  const emptyState = (title, hint, actionHtml) => `<div class="pf-empty"><strong>${esc(title)}</strong>${hint ? `<span>${esc(hint)}</span>` : ''}${actionHtml ? `<div>${actionHtml}</div>` : ''}</div>`;
  const seg = (id, opts, cur, label) => `<div class="pf-seg" role="group" aria-label="${esc(label || 'Period')}" id="${id}">${opts.map(o => `<button type="button" data-v="${esc(o[0])}" aria-pressed="${String(cur) === String(o[0])}">${esc(o[1])}</button>`).join('')}</div>`;
  const rel = (iso) => {                                   // "2 hours ago"
    if (!iso) return 'never';
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; const h = Math.round(m / 60); if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
    const d = Math.round(h / 24); return d < 31 ? d + (d === 1 ? ' day ago' : ' days ago') : date(iso);
  };
  const initial = () => esc(((admin && admin.username) || '?').charAt(0).toUpperCase());

  // ---------- date-range control (presets + custom popover) ----------
  const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const RANGE_LABEL = { '': 'Any date', today: 'Today', '7': 'Last 7 days', '30': 'Last 30 days' };
  const rangeText = (st) => st.preset === 'custom' ? ((st.from || '...') + ' to ' + (st.to || '...')) : RANGE_LABEL[st.preset || ''];
  const rangeCtl = (id, st) => `<div class="pf-range" id="${id}"><button type="button" class="pf-range-btn" aria-haspopup="true" aria-expanded="false" aria-label="Date range: ${esc(rangeText(st))}"><span>${esc(rangeText(st))}</span>${ic('cal')}</button>
    <div class="pf-pop" hidden role="menu">${['', 'today', '7', '30'].map(k => `<button type="button" class="pf-opt" role="menuitemradio" data-k="${k}" aria-checked="${(st.preset || '') === k}">${RANGE_LABEL[k]}</button>`).join('')}
      <button type="button" class="pf-opt" role="menuitemradio" data-k="custom" aria-checked="${st.preset === 'custom'}">Custom</button>
      <div class="pf-custom" ${st.preset === 'custom' ? '' : 'hidden'}><input class="field-input" type="date" data-r="from" aria-label="From" value="${esc(st.from || '')}"><input class="field-input" type="date" data-r="to" aria-label="To" value="${esc(st.to || '')}"><button type="button" class="btn btn-gold btn-small" data-apply style="grid-column:1/-1;">Apply</button></div></div></div>`;
  function wireRange(id, st, onChange) {
    const box = document.getElementById(id); if (!box) return;
    const btn = box.querySelector('.pf-range-btn'), pop = box.querySelector('.pf-pop'), cust = box.querySelector('.pf-custom');
    btn.addEventListener('click', (e) => { e.stopPropagation(); Ov.toggle(btn, pop, { align: 'start' }); });
    btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); Ov.open(btn, pop, { align: 'start' }); } });
    pop.querySelectorAll('.pf-opt').forEach(o => o.addEventListener('click', () => {
      const k = o.dataset.k;
      if (k === 'custom') { cust.hidden = false; Ov.place(); return; }
      const now = new Date(), from = new Date(now); st.preset = k;
      if (k === '') { st.from = ''; st.to = ''; } else { from.setDate(from.getDate() - (k === 'today' ? 0 : Number(k) - 1)); st.from = ymd(from); st.to = ymd(now); }
      onChange();
    }));
    box.querySelector('[data-apply]').addEventListener('click', () => { st.preset = 'custom'; st.from = box.querySelector('[data-r="from"]').value; st.to = box.querySelector('[data-r="to"]').value; onChange(); });
  }
  // ---------- ONE overlay helper: menus, popovers and result lists never render inside a card ----------
  // The element is moved into a fixed layer at the end of #platformRoot, placed from the trigger's rectangle (flips above when there is
  // no room below, shifts sideways to stay on screen, scrolls inside itself when taller than the space) and moved back when it closes.
  const Ov = (() => {
    let cur = null, wired = false;
    const GAP = 6, EDGE = 8;
    const layer = () => { let l = document.getElementById('pfLayer'); if (!l || !root().contains(l)) { l = document.createElement('div'); l.id = 'pfLayer'; l.className = 'pf-layer'; root().appendChild(l); } return l; };
    const items = (el) => [...el.querySelectorAll('[role^="menuitem"]:not([disabled]), .pf-opt:not([disabled])')].filter(e => e.offsetParent !== null);
    function place() {
      if (!cur) return;
      const { trigger, el, align } = cur;
      const r = trigger.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight;
      el.style.maxHeight = ''; el.style.visibility = 'hidden'; el.style.left = '0px'; el.style.top = '0px';
      const w = Math.min(el.offsetWidth, vw - 2 * EDGE), h = el.scrollHeight + (el.offsetHeight - el.clientHeight);
      let left = align === 'start' ? r.left : r.right - w;
      left = Math.max(EDGE, Math.min(left, vw - w - EDGE));
      const below = vh - r.bottom - GAP - EDGE, above = r.top - GAP - EDGE;
      let top, room;
      if (h <= below) { top = r.bottom + GAP; room = below; }
      else if (above > below) { room = above; top = r.top - GAP - Math.min(h, above); }
      else { top = r.bottom + GAP; room = below; }
      el.style.maxHeight = Math.max(120, Math.floor(room)) + 'px';
      el.style.left = Math.round(left) + 'px'; el.style.top = Math.round(Math.max(EDGE, top)) + 'px'; el.style.visibility = '';
    }
    function close(restoreFocus) {
      if (!cur) return;
      const { trigger, el, home, next } = cur; cur = null;
      el.hidden = true; ['left', 'top', 'maxHeight', 'visibility', 'position'].forEach(k => { el.style[k] = ''; });
      el.classList.remove('pf-in-layer');
      if (home && home.isConnected) home.insertBefore(el, next && next.parentNode === home ? next : null); else el.remove();
      if (trigger && trigger.isConnected) { trigger.setAttribute('aria-expanded', 'false'); if (restoreFocus) trigger.focus(); }
    }
    function open(trigger, el, o) {
      o = o || {};
      if (cur && cur.el === el) close(false);
      close(false);
      wire();
      const prev = document.getElementById('pfResults'); if (prev) prev.hidden = true;
      cur = { trigger, el, align: o.align || 'end', home: el.parentNode, next: el.nextSibling };
      el.querySelectorAll('.pf-menu > button, .pf-menu > a').forEach(b => { if (!b.getAttribute('role')) b.setAttribute('role', 'menuitem'); });
      if (el.classList.contains('pf-menu') && !el.getAttribute('role')) el.setAttribute('role', 'menu');
      el.classList.add('pf-in-layer'); layer().appendChild(el); el.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      place();
      const f = items(el); const pick = o.focus === 'last' ? f[f.length - 1] : f[0];
      if (pick && o.focus !== 'none') pick.focus(); else if (o.focus !== 'none') { el.tabIndex = -1; el.focus(); }
    }
    function toggle(trigger, el, o) { if (cur && cur.el === el) close(false); else open(trigger, el, o); }
    function wire() {
      if (wired) return; wired = true;
      document.addEventListener('pointerdown', (e) => { if (cur && !cur.el.contains(e.target) && !cur.trigger.contains(e.target)) close(false); }, true);
      document.addEventListener('keydown', (e) => {
        if (!cur) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
        if (e.key === 'Tab') { close(true); return; }
        if (!cur.el.contains(document.activeElement)) return;
        const f = items(cur.el); if (!f.length) return; const i = f.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); f[(i + 1) % f.length].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); f[(i - 1 + f.length) % f.length].focus(); }
        else if (e.key === 'Home') { e.preventDefault(); f[0].focus(); }
        else if (e.key === 'End') { e.preventDefault(); f[f.length - 1].focus(); }
      }, true);
      window.addEventListener('scroll', (e) => { if (cur && !(e.target instanceof Node && cur.el.contains(e.target))) close(false); }, true);
      window.addEventListener('resize', () => close(false));
    }
    return { open, close, toggle, place, isOpen: () => !!cur };
  })();
  function closePops() { Ov.close(false); const r = document.getElementById('pfResults'); if (r) r.hidden = true; }
  // Three-dot row menus (Restaurants, Admin team, Invoices): the menu is the next sibling of the button.
  function wireKebabs(scope) {
    scope.querySelectorAll('.pf-kebab').forEach(b => {
      const m = b.nextElementSibling; if (!m || !m.classList.contains('pf-menu')) return;
      b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', (e) => { e.stopPropagation(); Ov.toggle(b, m, { align: 'end' }); });
      b.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); Ov.open(b, m, { align: 'end', focus: e.key === 'ArrowUp' ? 'last' : 'first' }); } });
    });
    scope.querySelectorAll('.pf-menu').forEach(m => m.addEventListener('click', (e) => e.stopPropagation()));
  }

  // ---------- paging: every table and list gets the same footer ("Showing 1-10 of 24", Previous / Next, rows per page) ----------
  // Client-side paging of the rows already loaded, except Finance invoices (server-side, the endpoint pages). On desktop the data card
  // fills the content area and "Auto" shows as many rows as fit; the page is kept after a row action and reset when a filter changes.
  const Pg = (() => {
    const st = {}, live = new Set();
    const isDesk = () => window.matchMedia('(min-width: 768px)').matches;
    const keyOf = (k) => [page, page === 'settings' ? setTab : '', page === 'finance' ? fm.tab : '', page === 'communication' ? commTab : '', lastArg || '', k].join('|');
    const sigOf = (scope) => {
      const r = scope.closest('#pfMain') || scope.closest('.pf-modal') || scope;
      return [...r.querySelectorAll('input:not([type=hidden]), select')].filter(e => !e.closest('.pf-dc-foot')).map(e => e.type === 'checkbox' ? e.checked : e.value).join('|') + '#' +
        [...r.querySelectorAll('[aria-pressed="true"], [aria-selected="true"]')].map(e => e.textContent.trim()).join('|');
    };
    const foot = (o) => `<span class="pf-dc-info" aria-live="polite">${o && o.info ? esc(o.info) : ''}</span><span class="pf-dc-ctl">${o && o.noSize ? '' : '<label class="pf-dc-size"><span>Rows</span><select class="field-select pf-pgsize" aria-label="Rows per page"><option value="0">Auto</option><option value="10">10</option><option value="25">25</option><option value="50">50</option></select></label>'}<button class="btn btn-ghost btn-small${o && o.prevCls ? ' ' + o.prevCls : ''}" data-pgp type="button"${o && o.prevOff ? ' disabled' : ''}>Previous</button><button class="btn btn-ghost btn-small${o && o.nextCls ? ' ' + o.nextCls : ''}" data-pgn type="button"${o && o.nextOff ? ' disabled' : ''}>Next</button></span>`;
    const serverFoot = (o, phone) => `<div class="pf-dc-foot${phone ? ' pf-only-phone' : ''}">${foot(Object.assign({ noSize: true }, o))}</div>`;
    function render(c) {
      if (!c.foot.isConnected) { live.delete(c); return; }
      if (!c.foot.offsetParent) return;                          // the twin that the current screen size hides
      const groups = c.groups(), n = groups.length;
      groups.forEach(g => g.forEach(e => e.classList.remove('pf-pg-off')));
      let size = c.s.size;
      if (!size) {
        size = 10;
        if (c.fill && isDesk() && c.view && n) {
          const head = c.view.querySelector('thead'), hh = head ? head.offsetHeight : 0;
          let rh = 0; groups.slice(0, 12).forEach(g => { rh = Math.max(rh, g[0].getBoundingClientRect().height); });
          if (rh) size = Math.max(5, Math.floor((c.view.clientHeight - hh - 2) / rh));
        }
      }
      const pages = Math.max(1, Math.ceil(n / size)); c.s.page = Math.min(Math.max(1, c.s.page), pages);
      const from = (c.s.page - 1) * size;
      groups.forEach((g, i) => { const off = i < from || i >= from + size; g.forEach(e => e.classList.toggle('pf-pg-off', off)); });
      c.info.textContent = n ? `Showing ${from + 1}-${Math.min(n, from + size)} of ${n}` : 'Nothing to show';
      c.prev.disabled = c.s.page <= 1; c.next.disabled = c.s.page >= pages;
    }
    function attach(o) {                    // o: { key, foot, groups: () => [[el, ...], ...], view, fill }
      const s = st[o.key] || (st[o.key] = { page: 1, size: 0, sig: null });
      const sg = sigOf(o.foot); if (s.sig !== null && s.sig !== sg) s.page = 1; s.sig = sg;
      const c = Object.assign({ s }, o);
      o.foot.innerHTML = foot();
      c.info = o.foot.querySelector('.pf-dc-info'); c.prev = o.foot.querySelector('[data-pgp]'); c.next = o.foot.querySelector('[data-pgn]');
      const sel = o.foot.querySelector('.pf-pgsize'); sel.value = String(s.size);
      c.prev.addEventListener('click', () => { s.page--; render(c); if (c.view) c.view.scrollTop = 0; });
      c.next.addEventListener('click', () => { s.page++; render(c); if (c.view) c.view.scrollTop = 0; });
      sel.addEventListener('change', () => { s.size = Number(sel.value); s.page = 1; render(c); });
      live.add(c); render(c); return c;
    }
    function scan(scope) {
      let di = 0, mi = 0;
      scope.querySelectorAll('.pf-tablecard.pf-only-desktop:not([data-server]), .pf-list.pf-only-phone:not([data-server])').forEach(el => {
        const desk = el.classList.contains('pf-tablecard'), k = desk ? 'd' + di++ : 'm' + mi++;
        if (el.dataset.pg) return;
        if (desk) {
          const view = el.querySelector('.pf-table-wrap'), table = view && view.querySelector('table'); if (!table || !table.tBodies[0]) return;
          el.dataset.pg = '1'; const old = el.querySelector('.pf-tablefoot'); if (old) old.remove();
          const f = document.createElement('div'); f.className = 'pf-dc-foot'; el.appendChild(f);
          attach({ key: keyOf(k), foot: f, view, fill: el.classList.contains('pf-fillcard'), groups: () => { const out = []; [...table.tBodies[0].rows].forEach(r => { if (r.classList.contains('pf-expand') && out.length) out[out.length - 1].push(r); else out.push([r]); }); return out; } });
        } else {
          if (!el.children.length || el.querySelector(':scope > .pf-empty')) return;
          el.dataset.pg = '1';
          const f = document.createElement('div'); f.className = 'pf-dc-foot pf-only-phone'; el.after(f);
          attach({ key: keyOf(k), foot: f, view: null, fill: false, groups: () => [...el.children].map(e => [e]) });
        }
      });
    }
    let t = null;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => live.forEach(render), 120); });
    return { key: keyOf, scan, attach, render, serverFoot, relayout: () => live.forEach(render) };
  })();
  // Pages whose main data card fills the content area on desktop (no inner scrollbar for a few rows).
  const fillPage = () => (page === 'restaurants' && !lastArg) || page === 'onboarding' || page === 'health' || page === 'errors' || page === 'audit' || page === 'communication' || (page === 'settings' && setTab === 'team');
  function layoutFill() {
    const m = main(); if (!m) return;
    m.querySelectorAll('.pf-fillbox, .pf-fillcard, .pf-fillgrid').forEach(e => e.classList.remove('pf-fillbox', 'pf-fillcard', 'pf-fillgrid'));
    const msgs = page === 'communication' ? m.querySelector('#pfMsgs') : null;
    const c = msgs || (fillPage() ? m.querySelector('.pf-tablecard') : null);
    m.classList.toggle('pf-fill', !!c);
    if (!c) return;
    c.classList.add(msgs ? 'pf-fillgrid' : 'pf-fillcard');
    for (let e = c.parentElement; e && e !== m; e = e.parentElement) e.classList.add('pf-fillbox');
  }
  // Row heights are only final once the web fonts are in and the layout has settled: measure again then.
  let settleT = null;
  function settleLater() { clearTimeout(settleT); settleT = setTimeout(() => Pg.relayout(), 200); if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => Pg.relayout()); }
  let pgObs = null, pgPending = false;
  function watchPaging() {
    if (pgObs) pgObs.disconnect();
    pgObs = new MutationObserver((recs) => {
      if (pgPending || recs.every(r => (r.target.nodeType === 1 ? r.target : r.target.parentElement).closest('.pf-dc-foot'))) return; pgPending = true;
      Promise.resolve().then(() => { pgPending = false; if (!main()) return; layoutFill(); Pg.scan(main()); pgObs.takeRecords(); settleLater(); });
    });
    pgObs.observe(main(), { childList: true, subtree: true });
  }

  // ---------- top bar: breadcrumb, restaurant-name search, online dot, account menu ----------
  function setCrumbs(list) {              // list = [[label, pageKey?, arg?], ...]; the last one is the current page
    const el = document.getElementById('pfCrumbs'); if (!el) return;
    el.innerHTML = list.map((c, i) => i === list.length - 1 ? `<span class="pf-crumb-now" aria-current="page">${esc(c[0])}</span>` : `<button type="button" data-cp="${c[1]}"${c[2] ? ` data-ca="${esc(c[2])}"` : ''}>${esc(c[0])}</button><span class="pf-crumb-sep" aria-hidden="true">&rsaquo;</span>`).join('');
    el.querySelectorAll('[data-cp]').forEach(b => b.addEventListener('click', () => go(b.dataset.cp, b.dataset.ca)));
  }
  function wireTopbar() {
    const inp = document.getElementById('pfSearchBox'), res = document.getElementById('pfResults');
    const show = () => {
      const q = inp.value.trim().toLowerCase(); if (!q) { res.hidden = true; return; }
      const hits = Object.keys(names.byId).filter(id => names.byId[id].toLowerCase().includes(q)).slice(0, 6);
      res.innerHTML = hits.length ? hits.map(id => `<button type="button" data-open="${id}">${ic('rest')}<span>${esc(names.byId[id])}</span></button>`).join('') : '<div class="pf-noresult">No restaurant with that name.</div>';
      res.hidden = false;
      res.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => { inp.value = ''; res.hidden = true; go('restaurants', b.dataset.open); }));
    };
    inp.addEventListener('input', show);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Escape') { res.hidden = true; } if (e.key === 'Enter') { const f = res.querySelector('[data-open]'); if (f) f.click(); } });
    const av = document.getElementById('pfAvatar'), menu = document.getElementById('pfAcct');
    av.addEventListener('click', (e) => { e.stopPropagation(); Ov.toggle(av, menu, { align: 'end' }); });
    av.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); Ov.open(av, menu, { align: 'end' }); } });
    if (!wireTopbar.done) { wireTopbar.done = true; document.addEventListener('click', (e) => { if (!root() || root().classList.contains('hidden')) return; if (!e.target.closest('.pf-topsearch')) { const r = document.getElementById('pfResults'); if (r) r.hidden = true; } }); }
  }
  let isOnline = false;
  const setOnline = (on) => { isOnline = !!on; ['pfOnline', 'pfOnline2'].forEach(id => { const o = document.getElementById(id); if (o) o.hidden = !on; }); };

  // Phone bottom bar: the first 4 allowed items of the priority list, the rest under "More". Up to 5 allowed items = show them all.
  const BAR_PRIORITY = ['dashboard', 'restaurants', 'communication', 'finance'];
  function barModel() {
    if (NAV.length <= 5) return { primary: NAV, more: [] };
    const prim = BAR_PRIORITY.map(k => NAV.find(n => n[0] === k)).filter(Boolean).slice(0, 4);
    if (prim.length < 4) NAV.forEach(n => { if (prim.length < 4 && !prim.includes(n)) prim.push(n); });
    return { primary: NAV.filter(n => prim.includes(n)), more: NAV.filter(n => !prim.includes(n)) };
  }
  let moreKeys = [], sheetOpen = false;
  function sheetFocusables() { return [...document.querySelectorAll('#pfSheet button')].filter(b => !b.disabled); }
  function openSheet() {
    const ov = document.getElementById('pfSheetOv'); if (!ov) return;
    sheetOpen = true; ov.hidden = false; document.getElementById('pfMore').setAttribute('aria-expanded', 'true');
    const sh = document.getElementById('pfSheet'); sh.scrollTop = 0;
    root().querySelectorAll('.pf-sheet-item[data-p]').forEach(b => { const cur = b.dataset.p === page; b.classList.toggle('active', cur); if (cur) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    const first = sh.querySelector('.pf-sheet-item.active') || sh.querySelector('.pf-sheet-item'); if (first) first.focus({ preventScroll: true });
  }
  function closeSheet(returnFocus) {
    const ov = document.getElementById('pfSheetOv'); if (!ov || ov.hidden) return;
    sheetOpen = false; ov.hidden = true;
    const m = document.getElementById('pfMore'); if (m) { m.setAttribute('aria-expanded', 'false'); if (returnFocus) m.focus({ preventScroll: true }); }
  }
  function wireSheet() {
    const m = document.getElementById('pfMore'); if (!m) { moreKeys = []; return; }
    moreKeys = [...document.querySelectorAll('.pf-sheet-item[data-p]')].map(b => b.dataset.p);
    m.addEventListener('click', () => (sheetOpen ? closeSheet(true) : openSheet()));
    const ov = document.getElementById('pfSheetOv');
    ov.addEventListener('click', (e) => { if (e.target === ov) closeSheet(true); });
    root().querySelectorAll('.pf-sheet-item').forEach(b => b.addEventListener('click', () => closeSheet(false)));
    ov.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeSheet(true); return; }
      if (e.key !== 'Tab') return;
      const f = sheetFocusables(); if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    window.addEventListener('resize', () => { if (sheetOpen && window.innerWidth >= 768) closeSheet(false); });
  }
  function shell() {
    // Phone (< 768 px): header + bottom bar. Desktop: sidebar + top bar. Both are in the DOM; CSS picks one.
    const bar = barModel();
    const barBtn = (n) => `<button class="bottom-nav-btn" data-p="${n[0]}" type="button">${ic1(n[2])}<span>${n[1]}</span></button>`;
    const sideBtn = (n) => `<button class="pf-side-btn" data-p="${n[0]}" type="button" aria-label="${n[1]}" title="${n[1]}">${ic1(n[2])}<span>${n[1]}</span></button>`;
    root().innerHTML = `
      <aside class="pf-sidebar" aria-label="Platform admin">
        <div class="pf-brand-mini" aria-hidden="true">S</div>
        <div class="pf-brand"><div class="pf-wordmark">Stock Counter</div><div class="pf-sublabel">Platform admin</div></div>
        <nav class="pf-side-nav" id="pfSide" aria-label="Sections">${GROUPS.map(g => `<div class="pf-group"><div class="pf-grouphead">${esc(g[0])}</div>${g[1].map(sideBtn).join('')}</div>`).join('')}</nav>
        <div class="pf-sidefoot"><div class="pf-who">${ic('user')}<span>${esc(admin.username)}</span></div>
          <button class="pf-side-btn pf-logout" type="button" aria-label="Sign out" title="Sign out">${ic1(ICON.out)}<span>Sign out</span></button></div>
      </aside>
      <div class="pf-body">
        <header class="pf-topbar"><div class="pf-crumbs" id="pfCrumbs" aria-label="Breadcrumb"></div>
          <div class="pf-topright">
            <div class="pf-topsearch">${ic('search')}<input class="field-input" id="pfSearchBox" type="search" placeholder="Search restaurants" aria-label="Search restaurants by name" autocomplete="off"><div class="pf-results" id="pfResults" hidden></div></div>
            <span class="pf-online" id="pfOnline" hidden><i></i>Online</span>${themeBtn()}
            <div class="pf-acct pf-menu-wrap"><button class="pf-avatar" id="pfAvatar" type="button" aria-haspopup="true" aria-expanded="false" aria-label="Account menu">${initial()}</button>
              <div class="pf-menu" id="pfAcct" hidden><div class="pf-eyebrow" style="padding:8px 12px 4px;">${esc(admin.username)}</div><button type="button" class="pf-logout">Sign out</button></div></div>
          </div></header>
        <header class="app-header pf-phone-header"><div class="header-row">
          <div class="brand-block"><div class="brand-name">Stock Counter <span class="pf-label">Platform admin</span></div>
            <div class="brand-sub">${esc(admin.username)}</div></div>
          ${themeBtn()}<button class="logout-btn pf-logout" title="Sign out" aria-label="Sign out">${ic('out')}</button>
        </div></header>
        <div class="container pf-main" id="pfMain"></div>
      </div>
      <nav class="bottom-nav" id="pfNav" aria-label="Sections">${bar.primary.map(barBtn).join('')}${bar.more.length ? `<button class="bottom-nav-btn" id="pfMore" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="pfSheet">${ic1('<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>')}<span>More</span></button>` : ''}</nav>
      ${bar.more.length ? `<div class="pf-sheet-ov" id="pfSheetOv" hidden><div class="pf-sheet" id="pfSheet" role="dialog" aria-modal="true" aria-label="More sections" tabindex="-1">
        <div class="pf-sheet-grab" aria-hidden="true"></div>
        <div class="pf-sheet-list">${bar.more.map(n => `<button class="pf-sheet-item" data-p="${n[0]}" type="button">${ic1(n[2])}<span>${n[1]}</span><i class="pf-sheet-dot" hidden></i></button>`).join('')}</div>
        <div class="pf-sheet-foot"><div class="pf-who">${ic('user')}<span>${esc(admin.username)}</span></div><button class="pf-sheet-item pf-logout" type="button">${ic1(ICON.out)}<span>Sign out</span></button></div></div></div>` : ''}`;
    root().querySelectorAll('.pf-logout').forEach(b => b.addEventListener('click', async () => { try { await pf('POST', '/logout', {}); } catch (e) { /* signed out anyway */ } signOut(); }));
    root().querySelectorAll('[data-p]').forEach(b => b.addEventListener('click', () => go(b.dataset.p)));
    wireTopbar();
    wireSheet();
    watchPaging();
  }
  // icon from a raw path string (nav) or from the ICON table
  function ic1(path) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`; }

  const PAGES = { finance: renderFinance, dashboard: renderDashboard, restaurants: renderRestaurants, onboarding: renderOnboarding, settings: renderSettings, communication: renderCommunication, health: renderHealth, errors: renderErrors, audit: renderAudit };
  // Screen change = new page, new item on the same page (restaurant, conversation) or a tab switch: start at the top and put focus on the title.
  // A refresh, a filter or a modal closing calls go() with the same page/arg and no tab flag, so it keeps the scroll position.
  let lastArg, forceTop = false;
  const wantTop = () => { forceTop = true; };
  function toTop() {
    window.scrollTo(0, 0);
    [document.scrollingElement, document.documentElement, document.body, root(), main(), main() && main().parentElement].forEach(e => { if (e) e.scrollTop = 0; });
  }
  function focusTitle() {
    const h = main() && main().querySelector('.pf-h1'); if (!h) return;
    h.setAttribute('tabindex', '-1'); try { h.focus({ preventScroll: true }); } catch (e) { h.focus(); }
  }
  function go(p, arg) {
    const top = p !== page || arg !== lastArg || forceTop; forceTop = false; lastArg = arg;
    if (top) toTop();
    const keepY = top ? 0 : window.scrollY;     // the skeleton shrinks the page for a moment; put the reader back where they were
    if (window.PfCharts) PfCharts.hideTip();
    Ov.close(false);
    page = p;
    if (p !== 'communication') leaveLive();
    refreshBadge(); refreshOnbBadge();
    root().querySelectorAll('[data-p]').forEach(b => b.classList.toggle('active', b.dataset.p === p));
    const mb = document.getElementById('pfMore'); if (mb) mb.classList.toggle('active', moreKeys.includes(p));
    setCrumbs(p === 'dashboard' ? [['Home', 'dashboard'], ['Dashboard']] : [['Home', 'dashboard'], [(NAV.find(n => n[0] === p) || [0, p])[1]]]);
    main().innerHTML = '<div class="pf-skel" aria-busy="true"><i></i><i></i><i></i></div>';
    (PAGES[p] || renderSoon)(arg).then(() => { if (page !== p) return; if (top) { toTop(); focusTitle(); } else if (keepY) window.scrollTo(0, keepY); }).catch(e => { main().innerHTML = errorBox(e.message, () => go(p, arg)); wireRetry(); });
  }
  let retryFn = null;
  const errorBox = (m, fn) => { retryFn = fn; return `<div class="sales-state-box">${esc(m)} <button class="btn btn-ghost btn-small" id="pfRetry" type="button">Retry</button></div>`; };
  const wireRetry = () => { const b = document.getElementById('pfRetry'); if (b) b.addEventListener('click', () => retryFn && retryFn()); };
  // Page header: title (and small subtitle) on the left, actions in ONE row on the right (wrap on phones).
  const pagehead = (t, sub, actions) => `<div class="pf-pagehead"><div class="pf-pagehead-t"><h1 class="pf-h1">${esc(t)}</h1>${sub ? `<div class="pf-sub">${esc(sub)}</div>` : ''}</div>${actions ? `<div class="pf-headactions">${actions}</div>` : ''}</div>`;
  const heading = (t, sub) => pagehead(t, sub);
  const emptyBox = (m, hint, actionHtml) => emptyState(m, hint, actionHtml);
  // Desktop table (hidden on phones) next to the card list (hidden on desktop).
  const tbl = (cols, rows, cls, footHtml) => `<div class="pf-tablecard pf-only-desktop"${footHtml ? ' data-server="1"' : ''}><div class="pf-table-wrap"><table class="pf-table ${cls || ''}"><thead><tr>${cols.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>${footHtml || ''}</div>`;
  function rowClicks(scope, sel, fn) {
    scope.querySelectorAll(sel).forEach(r => { r.addEventListener('click', () => fn(r)); r.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === r) fn(r); }); });
  }
  // One display name everywhere: the restaurant's display name (internal name only as a fallback or on the detail page).
  let names = { byId: {}, byInternal: {} };
  async function loadNames() {
    try {
      const d = await pf('GET', '/restaurants'); names = { byId: {}, byInternal: {} };
      d.restaurants.forEach(r => { names.byId[r.id] = r.displayName || r.name; names.byInternal[r.name] = r.displayName || r.name; });
    } catch (e) { /* keep what we had */ }
  }
  const dn = (id, internal) => (id && names.byId[id]) || (internal && names.byInternal[internal]) || internal || '';



  async function renderSoon() {
    main().innerHTML = heading(NAV.find(n => n[0] === page)[1]) + '<div class="sales-state-box">This area is not available yet.</div>';
  }
  // ---------------- Finance (the platform owner's own billing; money is integer cents) ----------------
  const fm = { basis: 'spread', expSort: 'recent', month: '', tab: 'overview', months: 12, inv: { status: '', restaurantId: '', from: '', to: '', page: 1 } };
  let CUR = 'EUR';
  const eur = (c) => (c == null ? '-' : new Intl.NumberFormat(undefined, { style: 'currency', currency: CUR }).format(c / 100));
  const eurShort = (c) => new Intl.NumberFormat(undefined, { style: 'currency', currency: CUR, notation: 'compact', maximumFractionDigits: 1 }).format(c / 100);
  const toCents = (txt) => { const t = String(txt == null ? '' : txt).trim().replace(/\s/g, '').replace(',', '.'); if (t === '') return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : NaN; };
  const centsToInput = (c) => (c == null ? '' : (c / 100).toFixed(2));
  const dday = (ymd) => (ymd ? new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '-');
  const mlabel = (ym) => new Date(ym + '-01T00:00:00Z').toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const mshort = (ym) => { const d = new Date(ym + '-01T00:00:00Z'); const m = d.toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }); return ym.slice(5) === '01' ? m + " '" + ym.slice(2, 4) : m; };
  const curMonth = () => new Date().toISOString().slice(0, 7);
  const monthOpts = (cur, withAny) => { const out = []; const [y, m] = curMonth().split('-').map(Number); for (let k = 1; k >= -23; k--) { const t = y * 12 + (m - 1) + k; out.push(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`); } return (withAny ? `<option value="">Any</option>` : '') + out.map(v => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(mlabel(v))}</option>`).join(''); };
  const INV_KIND = { issued: 'low', paid: 'good', overdue: 'zero', void: 'muted' };
  const INV_LABEL = { issued: 'Issued', paid: 'Paid', overdue: 'Overdue', void: 'Void' };
  const CAT_LABEL = { hosting: 'Hosting', database: 'Database', domain: 'Domain', tools: 'Tools', other: 'Other' };
  const kdelta = (now, prev) => { const d = now - prev; if (!d || (!now && !prev)) return '<span class="pf-kpi-d pf-flat">no change</span>'; return `<span class="pf-kpi-d ${d > 0 ? 'pf-up' : 'pf-down'}">${d > 0 ? '&#9650;' : '&#9660;'} ${eurShort(Math.abs(d))} vs last month</span>`; };

  const finActions = (manage) => `<label class="pf-sr" for="fmMonth">Month</label><select class="field-select pf-monthsel" id="fmMonth">${monthOpts(fm.month)}</select>` +
      `<div class="pf-basis"><span class="pf-basis-l" id="fmBasisL">Costs</span>${seg('fmBasis', [['spread', 'Spread'], ['cash', 'When paid']], fm.basis, 'Costs basis')}<span class="pf-basis-help" id="fmBasisH" tabindex="0" role="note" aria-label="${esc(BASIS_HELP)}" title="${esc(BASIS_HELP)}">?</span></div>` +
      (manage ? `<button class="btn btn-gold btn-small" id="pfFinGen" type="button">Generate invoices for ${esc(mlabel(fm.month))}</button><button class="btn btn-ghost btn-small" id="pfFinAddExp" type="button">+ Add expense</button>` : '');
  const FIN_TABS = [['overview', 'Overview'], ['restaurants', 'Restaurants'], ['invoices', 'Invoices'], ['expenses', 'Expenses']];
  const finTabsHtml = () => `<div class="pf-tabs pf-tabs-top" role="tablist" aria-label="Finance">${FIN_TABS.map(t => `<button type="button" role="tab" data-ft="${t[0]}" aria-selected="${fm.tab === t[0]}">${t[1]}</button>`).join('')}</div>`;
  // Month, basis, tabs, "Generate invoices" and "Add expense": the same controls on every Finance tab.
  function wireFinHead() {
    document.getElementById('fmBasis').addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (!b || b.dataset.v === fm.basis) return; fm.basis = b.dataset.v; go('finance'); });
    document.getElementById('fmMonth').addEventListener('change', (e) => { fm.month = e.target.value; fm.inv.page = 1; go('finance'); });
    main().querySelectorAll('[data-ft]').forEach(b => b.addEventListener('click', () => { fm.tab = b.dataset.ft; wantTop(); go('finance'); }));
    const st = document.getElementById('pfFinStart'); if (st) st.addEventListener('click', () => { fm.tab = 'restaurants'; wantTop(); go('finance'); });
    const gen = document.getElementById('pfFinGen');
    if (gen) gen.addEventListener('click', () => openConfirm('Generate invoices?', `Creates one invoice for ${esc(mlabel(fm.month))} for every <b>active</b> restaurant that has a monthly fee. Invoices that already exist are skipped. Due in 14 days.`, async () => {
      try { const r = await pf('POST', '/finance/invoices/generate', { period: fm.month }); toast(`Created ${r.createdCount}, skipped ${r.skippedCount}.`); fm.tab = 'invoices'; fm.inv.page = 1; go('finance'); } catch (e) { toast(e.message, true); }
    }, 'Generate', 'Cancel'));
    const add = document.getElementById('pfFinAddExp'); if (add) add.addEventListener('click', () => openExpense(null));
  }
  const BASIS_HELP = 'Spread: a yearly or quarterly cost is split evenly over its months. When paid: the full amount counts in the month it is charged.';
  async function renderFinance() {
    if (!fm.month) fm.month = curMonth();
    if (fm.tab === 'overview') return renderFinOverview();
    const [sm, tr] = await Promise.all([pf('GET', `/finance/summary?month=${fm.month}&basis=${fm.basis}`), pf('GET', `/finance/trend?months=12&end=${fm.month}&basis=${fm.basis}`)]);
    CUR = sm.currency;
    const manage = has('finance.manage');
    const firstRun = !sm.has.fees && !sm.has.invoices && !sm.has.expenses;
    const last = (a) => a[a.length - 1] || 0, before = (a) => a[a.length - 2] || 0;
    const sp = (a) => PfCharts.spark(a.slice(-12), { w: 96, h: 28, label: 'Last 12 months' });
    const BASIS_TAG = { spread: 'Spread', cash: 'When paid' };
    const tag = `<span class="pf-basis-tag">${BASIS_TAG[sm.basis]}</span>`;
    const kpi = (title, val, sub, spark, cls, withTag) => `<div class="pf-kpi pf-kpi-money${cls ? ' ' + cls : ''}"><h2 class="pf-cardtitle">${esc(title)}${withTag ? tag : ''}</h2><div><span class="pf-kpi-n">${val}</span>${sub}</div>${spark || ''}</div>`;
    const overdue = sm.overdueCents ? `<span class="pf-kpi-d pf-overdue">${esc(eur(sm.overdueCents))} overdue (${sm.overdueCount})</span>` : `<span class="pf-kpi-d pf-flat">${sm.outstandingCount ? sm.outstandingCount + ' open, none overdue' : 'nothing open'}</span>`;
    const kpis = firstRun ? '' : `<div class="pf-kpis pf-kpis-fin">
      ${kpi('MRR', esc(eur(sm.mrrCents)), `<span class="pf-kpi-d pf-flat">monthly fees, active restaurants</span>`, sp(tr.mrrCents))}
      ${kpi('Paying restaurants', String(sm.payingRestaurants), `<span class="pf-kpi-d pf-flat">active with a fee</span>`, '')}
      ${kpi('Collected', esc(eur(sm.collectedCents)), kdelta(last(tr.collectedCents), before(tr.collectedCents)), sp(tr.collectedCents))}
      ${kpi('Outstanding', esc(eur(sm.outstandingCents)), overdue, '', sm.overdueCents ? 'pf-kpi-warn' : '')}
      ${kpi('Costs', esc(eur(sm.costsCents)), kdelta(last(tr.costsCents), before(tr.costsCents)), sp(tr.costsCents), '', true)}
      ${kpi('Margin', esc(eur(sm.marginCents)), '<span class="pf-kpi-d pf-flat">collected minus costs</span>', sp(tr.marginCents), sm.marginCents < 0 ? 'pf-kpi-neg' : '', true)}</div>`;
    const charts = firstRun ? '' : `<div class="pf-grid-21">
      ${card('Revenue vs costs (' + BASIS_TAG[sm.basis] + ')', `<div class="pf-cardsub"><div id="fmMonthsWrap">${seg('fmMonths', [[3, '3 months'], [6, '6 months'], [12, '12 months']], fm.months)}</div></div><div class="pf-chartbox" id="pfFinChart"></div>`, '', 'trend')}
      ${card('MRR trend', '<div class="pf-chartbox" id="pfMrrChart"></div><p class="pf-muted pf-note-sm">' + esc(tr.mrrNote) + '</p>', '', 'trend')}</div>`;
    const empty = firstRun ? `<section class="pf-card">${emptyState('Set a monthly fee for each restaurant to start', 'Invoices, collected money and margin appear here once fees are set. Nothing is shown until then.', '<button class="btn btn-gold btn-small" id="pfFinStart" type="button">Set monthly fees</button>')}</section>` : '';
    main().innerHTML = pagehead('Finance', null, finActions(manage)) +
      empty + kpis + charts +
      finTabsHtml() + `<div id="pfFinBody"></div>`;
    wireFinHead();
    const drawChart = () => {
      const k = fm.months, cut = (a) => a.slice(-k), labels = cut(tr.labels);
      PfCharts.mount(document.getElementById('pfFinChart'), (w) => PfCharts.area({ labels, height: 230, ml: 52, xw: 64, unit: 'months', fmt: eurShort, xfmt: mshort, empty: 'No invoices paid and no costs in this period yet.',
        series: [{ name: 'Collected', values: cut(tr.collectedCents) }, { name: 'Costs', values: cut(tr.costsCents), cls: 'pf-c-low', fill: false }, { name: 'Margin', values: cut(tr.marginCents), cls: 'pf-c-good pf-quiet', fill: false }] }, w));
    };
    if (!firstRun) {
      drawChart();
      PfCharts.mount(document.getElementById('pfMrrChart'), (w) => PfCharts.area({ labels: tr.labels, height: 150, ml: 52, xw: 80, unit: 'months', fmt: eurShort, xfmt: mshort, empty: 'No monthly fees set yet.', series: [{ name: 'MRR', values: tr.mrrCents }] }, w));
      document.getElementById('fmMonths').addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (!b) return; fm.months = +b.dataset.v; document.querySelectorAll('#fmMonths button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); drawChart(); });
    }
    const body = document.getElementById('pfFinBody');
    if (fm.tab === 'invoices') return finInvoices(body); if (fm.tab === 'expenses') return finExpenses(body);
    return finRestaurants(body);
  }

  // ---------------- Finance > Overview (default tab): KPI tiles, 12-month chart, income by restaurant, overdue + upcoming ----------------
  const finDelta = (d, goodWhenUp) => {
    if (!d || d.changePct == null) return '<span class="pf-kpi-d pf-flat">no previous data</span>';
    if (d.changeCents === 0) return '<span class="pf-kpi-d pf-flat">no change vs last month</span>';
    const up = d.changeCents > 0;
    return `<span class="pf-kpi-d ${up === goodWhenUp ? 'pf-up' : 'pf-down'}"><span aria-hidden="true">${up ? '&#9650;' : '&#9660;'}</span> ${esc(Math.abs(d.changePct).toFixed(1))}% <span class="pf-vs">vs last month</span></span>`;
  };
  async function renderFinOverview() {
    const o = await pf('GET', `/finance/overview?month=${fm.month}&basis=${fm.basis}`);
    CUR = o.currency;
    const manage = has('finance.manage');
    const BASIS_TAG = { spread: 'Spread', cash: 'When paid' };
    const tag = `<span class="pf-basis-tag">${BASIS_TAG[o.basis]}</span>`;
    const tile = (title, val, subs, cls, withTag) => `<div class="pf-kpi pf-kpi-money pf-kpi-ov${cls ? ' ' + cls : ''}"><h2 class="pf-cardtitle">${esc(title)}${withTag ? tag : ''}</h2><div><span class="pf-kpi-n">${val}</span></div>${subs}</div>`;
    const overdueLine = o.overdueCents
      ? `<span class="pf-kpi-d pf-overdue">${esc(eur(o.overdueCents))} overdue${o.oldestOverdueDays != null ? ` (oldest ${o.oldestOverdueDays} day${o.oldestOverdueDays === 1 ? '' : 's'})` : ''}</span>`
      : `<span class="pf-kpi-d pf-flat">${o.outstandingCount ? o.outstandingCount + ' open, none overdue' : 'nothing open'}</span>`;
    const notice = o.hasFees ? '' : `<div class="pf-notice" role="status"><span>Set a monthly fee for each restaurant to see income.</span> <button class="pf-link" id="pfFinStart" type="button">Set monthly fees</button></div>`;
    const tiles = `<div class="pf-kpis-ov" aria-label="Key figures for ${esc(mlabel(o.month))}">
      ${tile('MRR', esc(eur(o.mrrCents)), finDelta(o.deltas.mrr, true))}
      ${tile('Collected this month', esc(eur(o.collectedCents)), finDelta(o.deltas.collected, true))}
      ${tile('Outstanding', esc(eur(o.outstandingCents)), overdueLine + '<span class="pf-kpi-d pf-flat">no previous data</span>', o.overdueCents ? 'pf-kpi-warn' : '')}
      ${tile('Expenses this month', esc(eur(o.expensesCents)), finDelta(o.deltas.expenses, false), '', true)}
      ${tile('Net margin', esc(eur(o.marginCents)), finDelta(o.deltas.margin, true), o.marginCents < 0 ? 'pf-kpi-neg' : '', true)}
      ${tile('Paying restaurants', `${o.payingRestaurants} <span class="pf-kpi-of">of ${o.activeRestaurants}</span>`, '<span class="pf-kpi-d pf-flat">no previous data</span>')}</div>`;
    const odRows = o.overdueInvoices.length
      ? `<ul class="pf-minilist">${o.overdueInvoices.map(i => `<li><span class="pf-ml-main"><strong>${esc(i.restaurant)}</strong><span class="pf-muted">${esc(i.invoiceNo)} &middot; ${i.daysOverdue} day${i.daysOverdue === 1 ? '' : 's'} overdue</span></span><span class="pf-overdue pf-num">${esc(eur(i.amountCents))}</span></li>`).join('')}</ul>`
      : '<p class="pf-chart-note">No overdue invoices.</p>';
    const upRows = o.upcomingExpenses.length
      ? `<ul class="pf-minilist">${o.upcomingExpenses.map(x => `<li><span class="pf-ml-main"><strong>${esc(x.description || CAT_LABEL[x.category] || x.category)}</strong><span class="pf-muted">${esc(CAT_LABEL[x.category] || x.category)} &middot; ${esc(dday(x.dueOn))} &middot; ${esc(x.recurring)}</span></span><span class="pf-num">${esc(eur(x.amountCents))}</span></li>`).join('')}</ul>`
      : '<p class="pf-chart-note">No recurring expenses due in the next 30 days.</p>';
    main().innerHTML = pagehead('Finance', null, finActions(manage)) + finTabsHtml() + notice + tiles +
      `<div class="pf-grid-21">
        ${card('Last 12 months (' + BASIS_TAG[o.basis] + ' costs)', '<div class="pf-chartbox" id="pfOvChart"></div>', '', 'trend')}
        ${card('Income by restaurant', '<p class="pf-muted pf-note-sm">Collected, last 12 months.</p><div id="pfOvRest"></div>', '', 'rest')}</div>
       <div class="pf-grid-2">
        ${card('Overdue invoices', odRows, o.overdueInvoices.length ? '<button class="pf-link" id="pfOvAllInv" type="button">View invoices &rarr;</button>' : '', 'warn')}
        ${card('Upcoming expenses (30 days)', upRows, '', 'trend')}</div>`;
    wireFinHead();
    const S = o.series;
    PfCharts.mount(document.getElementById('pfOvChart'), (w) => PfCharts.combo({ labels: S.labels, height: 250, ml: 54, xw: 44, unit: 'months', fmt: eurShort, xfmt: mshort, empty: 'No invoices paid and no expenses in these months yet.',
      series: [{ name: 'Collected', type: 'bar', values: S.collectedCents, cls: 'pf-c-gold' }, { name: 'Expenses', values: S.expensesCents, cls: 'pf-c-low' }, { name: 'Net margin', values: S.marginCents, cls: 'pf-c-good' }] }, w));
    document.getElementById('pfOvRest').innerHTML = PfCharts.hbars(o.incomeByRestaurant.map(x => ({ name: x.name, value: x.cents, muted: !!x.others })), { fmt: eur, empty: 'No invoices paid in the last 12 months.', label: 'Income by restaurant' });
    const all = document.getElementById('pfOvAllInv'); if (all) all.addEventListener('click', () => { fm.tab = 'invoices'; fm.inv.status = 'overdue'; fm.inv.page = 1; wantTop(); go('finance'); });
  }


  async function finRestaurants(body) {
    const d = await pf('GET', `/finance/restaurants?month=${fm.month}&basis=${fm.basis}`);
    const manage = has('finance.manage');
    const li = (r) => r.lastInvoice ? `${esc(r.lastInvoice.period)} ${pill(INV_LABEL[r.lastInvoice.status] || r.lastInvoice.status, INV_KIND[r.lastInvoice.status])}` : '<span class="pf-faint">none</span>';
    const feeCell = (r) => `<span class="pf-fee" data-fee="${r.id}">${r.monthlyFeeCents == null ? '<span class="pf-faint">Not set</span>' : esc(eur(r.monthlyFeeCents))}${r.billingStartDate ? `<small class="pf-faint"> from ${esc(dday(r.billingStartDate))}</small>` : ''}${manage ? ` <button class="pf-link" type="button" data-editfee="${r.id}" aria-label="Edit monthly fee for ${esc(r.name)}">${r.monthlyFeeCents == null ? 'Set' : 'Edit'}</button>` : ''}</span>`;
    const est = (r) => r.status !== 'active' ? '<span class="pf-faint">-</span>' : `<span class="${r.estMarginCents < 0 ? 'pf-neg' : ''}">${esc(eur(r.estMarginCents))}</span> <small class="pf-estimate">estimate</small>`;
    const rows = d.restaurants.map(r => `<tr class="pf-tr" data-rid="${r.id}"><td class="pf-name">${esc(r.name)}</td><td>${statusPill(r.status)}</td><td>${feeCell(r)}</td><td>${li(r)}</td><td class="pf-num">${esc(eur(r.outstandingCents))}</td><td class="pf-num">${esc(eur(r.collected12mCents))}</td><td class="pf-num">${est(r)}</td></tr>`).join('');
    body.innerHTML = (d.restaurants.length ? tbl(['Restaurant', 'Status', 'Monthly fee', 'Last invoice', 'Outstanding', 'Collected, 12 months', 'Margin'], rows) : emptyBox('No restaurants yet.', 'Create a restaurant first.')) +
      `<div class="pf-list pf-only-phone">${d.restaurants.map(r => `<div class="pf-row" style="cursor:default;" data-rid="${r.id}"><div class="pf-row-top"><strong>${esc(r.name)}</strong>${statusPill(r.status)}</div>
        <div>Fee: ${feeCell(r)}</div><div class="pf-muted">Last invoice: ${li(r)}</div><div class="pf-muted">Outstanding ${esc(eur(r.outstandingCents))} - collected 12 months ${esc(eur(r.collected12mCents))}</div><div class="pf-muted">Margin: ${est(r)}</div></div>`).join('')}</div>` +
      (d.restaurants.length ? `<p class="pf-muted pf-note-sm">${esc(d.estimateNote)} Margin is this month's collected money minus that share.</p>` : '');
    body.querySelectorAll('[data-editfee]').forEach(b => b.addEventListener('click', () => {
      const r = d.restaurants.find(x => x.id === b.dataset.editfee);
      const m = modal('Monthly fee: ' + r.name, `<label class="field-label" for="fFee">Monthly fee (${esc(CUR)})</label><input class="field-input" id="fFee" inputmode="decimal" autocomplete="off" value="${esc(centsToInput(r.monthlyFeeCents))}" placeholder="e.g. 49.00">
        <div class="field-help">Leave empty to clear the fee. Only active restaurants with a fee are billed.</div><label class="field-label" for="fStart">Billing starts (optional)</label><input class="field-input" id="fStart" type="date" value="${esc(r.billingStartDate || '')}">`,
        '<button class="btn btn-ghost" id="fCancel" type="button">Cancel</button><button class="btn btn-gold" id="fSave" type="button">Save</button>', { guard: true });
      m.q('#fCancel').addEventListener('click', m.close);
      m.q('#fSave').addEventListener('click', async () => {
        const c = toCents(m.q('#fFee').value); if (Number.isNaN(c)) { m.err('Enter an amount like 49.00.'); return; }
        try { await pf('PATCH', `/finance/restaurants/${r.id}/fee`, { monthlyFeeCents: c, billingStartDate: m.q('#fStart').value || null }); m.done(); toast('Saved.'); go('finance'); } catch (e) { m.err(e.message); }
      });
    }));
  }

  async function finInvoices(body) {
    const f = fm.inv;
    const qs = new URLSearchParams({ page: f.page, pageSize: 20 }); ['status', 'restaurantId', 'from', 'to'].forEach(k => { if (f[k]) qs.set(k, f[k]); });
    const [d, rs] = await Promise.all([pf('GET', '/finance/invoices?' + qs), pf('GET', `/finance/restaurants?month=${fm.month}`)]);
    const manage = has('finance.manage');
    const menu = (i) => !manage || (i.status !== 'issued' && i.status !== 'overdue' && i.status === 'void') ? '' : `<span class="pf-menu-wrap"><button class="pf-kebab" type="button" aria-haspopup="true" aria-label="Actions for ${esc(i.invoiceNo)}">&#8943;</button><div class="pf-menu" hidden role="menu">
      ${i.status === 'issued' || i.status === 'overdue' ? `<button type="button" data-ia="pay" data-id="${i.id}">Mark paid</button>` : ''}<button type="button" data-ia="note" data-id="${i.id}">Edit note</button>${i.status === 'issued' || i.status === 'overdue' ? `<button type="button" class="pf-menu-danger" data-ia="void" data-id="${i.id}">Void</button>` : ''}</div></span>`;
    const rows = d.invoices.map(i => `<tr class="pf-tr"><td class="pf-name">${esc(i.invoiceNo)}${i.note ? `<small title="${esc(i.note)}">${esc(i.note.slice(0, 40))}</small>` : ''}</td><td>${esc(i.restaurant)}</td><td>${esc(i.period)}</td><td class="pf-num">${esc(eur(i.amountCents))}</td><td>${esc(dday(i.issuedOn))}</td><td>${esc(dday(i.dueOn))}</td><td>${pill(INV_LABEL[i.status], INV_KIND[i.status])}</td><td class="pf-num">${menu(i)}</td></tr>`).join('');
    const pages = Math.max(1, Math.ceil(d.total / d.pageSize));
    const ivInfo = d.total ? `Showing ${(d.page - 1) * d.pageSize + 1}-${Math.min(d.page * d.pageSize, d.total)} of ${d.total} (${eur(d.totalCents)} in total)` : '';
    const ivFoot = (phone) => d.total ? Pg.serverFoot({ info: ivInfo, prevOff: d.page <= 1, nextOff: d.page >= pages, prevCls: 'ivPrev', nextCls: 'ivNext' }, phone) : '';
    body.innerHTML = `<div class="pf-toolbar">
        <select class="field-select" id="ivStatus" aria-label="Status">${[['', 'All statuses'], ['issued', 'Issued'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void']].map(o => `<option value="${esc(o[0])}"${f.status === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
        <select class="field-select" id="ivRest" aria-label="Restaurant"><option value="">All restaurants</option>${rs.restaurants.map(r => `<option value="${r.id}"${f.restaurantId === r.id ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
        <label class="pf-inl">From <select class="field-select" id="ivFrom" aria-label="From month">${monthOpts(f.from, true)}</select></label>
        <label class="pf-inl">To <select class="field-select" id="ivTo" aria-label="To month">${monthOpts(f.to, true)}</select></label></div>` +
      (d.invoices.length ? tbl(['Invoice', 'Restaurant', 'Period', 'Amount', 'Issued', 'Due', 'Status', ''], rows, 'pf-inv-t', ivFoot(false)) : emptyBox('No invoices match.', 'Use "Generate invoices" above to create this month\'s invoices.')) +
      `<div class="pf-list pf-only-phone" data-server="1">${d.invoices.map(i => `<div class="pf-row" style="cursor:default;"><div class="pf-row-top"><strong>${esc(i.invoiceNo)}</strong>${pill(INV_LABEL[i.status], INV_KIND[i.status])}${menu(i)}</div>
        <div>${esc(i.restaurant)} - ${esc(i.period)}</div><div><b>${esc(eur(i.amountCents))}</b> <span class="pf-muted">due ${esc(dday(i.dueOn))}</span></div>${i.paidOn ? `<div class="pf-muted">Paid ${esc(dday(i.paidOn))}</div>` : ''}${i.note ? `<div class="pf-faint">${esc(i.note)}</div>` : ''}</div>`).join('')}</div>` +
      ivFoot(true);
    const re = () => go('finance');
    [['ivStatus', 'status'], ['ivRest', 'restaurantId'], ['ivFrom', 'from'], ['ivTo', 'to']].forEach(([id, k]) => document.getElementById(id).addEventListener('change', (e) => { f[k] = e.target.value; f.page = 1; re(); }));
    body.querySelectorAll('.ivPrev').forEach(b => b.addEventListener('click', () => { f.page--; re(); }));
    body.querySelectorAll('.ivNext').forEach(b => b.addEventListener('click', () => { f.page++; re(); }));
    wireKebabs(body);
    body.querySelectorAll('[data-ia]').forEach(b => b.addEventListener('click', () => {
      closePops(); const inv = d.invoices.find(x => x.id === b.dataset.id), a = b.dataset.ia;
      if (a === 'pay') openPaid(inv, re);
      else if (a === 'void') openConfirm('Void this invoice?', `<b>${esc(inv.invoiceNo)}</b> (${esc(eur(inv.amountCents))}, ${esc(inv.restaurant)}) is cancelled. A new one can be generated for the month.`, async () => { try { await pf('POST', `/finance/invoices/${inv.id}/void`); toast('Voided.'); re(); } catch (e) { toast(e.message, true); } }, 'Void invoice', 'Keep');
      else openNote(inv, re);
    }));
  }
  function openPaid(inv, again) {
    const today = new Date().toISOString().slice(0, 10);
    const m = modal('Mark as paid', `<p><b>${esc(inv.invoiceNo)}</b> - ${esc(inv.restaurant)}<br>${esc(eur(inv.amountCents))}</p><label class="field-label" for="pdDate">Payment received on</label><input class="field-input" id="pdDate" type="date" value="${today}" max="${today}">`,
      '<button class="btn btn-ghost" id="pdCancel" type="button">Cancel</button><button class="btn btn-gold" id="pdSave" type="button">Mark paid</button>', { guard: true });
    m.q('#pdCancel').addEventListener('click', m.close);
    m.q('#pdSave').addEventListener('click', async () => { try { await pf('POST', `/finance/invoices/${inv.id}/pay`, { paidOn: m.q('#pdDate').value || today }); m.done(); toast('Marked as paid.'); again(); } catch (e) { m.err(e.message); } });
  }
  function openNote(inv, again) {
    const m = modal('Invoice note', `<p><b>${esc(inv.invoiceNo)}</b></p><label class="field-label" for="inNote">Note (only you see it)</label><textarea class="field-input" id="inNote" rows="3" maxlength="500">${esc(inv.note || '')}</textarea>`,
      '<button class="btn btn-ghost" id="inCancel" type="button">Cancel</button><button class="btn btn-gold" id="inSave" type="button">Save</button>', { guard: true });
    m.q('#inCancel').addEventListener('click', m.close);
    m.q('#inSave').addEventListener('click', async () => { try { await pf('PATCH', '/finance/invoices/' + inv.id, { note: m.q('#inNote').value }); m.done(); again(); } catch (e) { m.err(e.message); } });
  }

  let expCache = [];
  async function finExpenses(body) {
    const d = await pf('GET', `/finance/expenses?month=${fm.month}&basis=${fm.basis}`);
    expCache = d.expenses; const manage = has('finance.manage');
    const REC_LABEL = { monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' };
    const rec = (e) => e.recurring === 'none' ? '<span class="pf-faint">One-off</span>' : `<span class="pf-pill pf-pill-gold">${REC_LABEL[e.recurring]}</span>${e.endOn ? `<small class="pf-faint"> until ${esc(dday(e.endOn))}</small>` : ''}`;
    const due = (e) => e.recurring === 'none' ? '<span class="pf-faint">-</span>' : (e.nextDueOn ? esc(dday(e.nextDueOn)) : '<span class="pf-faint">Ended</span>');
    const per = (e) => e.monthlyEquivalentCents == null ? '<span class="pf-faint">-</span>' : esc(eur(e.monthlyEquivalentCents)) + ' <small class="pf-faint">/ month</small>';
    const act = (e) => manage ? `<button class="pf-link" type="button" data-ee="${e.id}">Edit</button> <button class="pf-link pf-link-danger" type="button" data-ed="${e.id}">Delete</button>` : '';
    const list = d.expenses.slice();
    if (fm.expSort === 'due') list.sort((x, y) => (x.nextDueOn || '9999') < (y.nextDueOn || '9999') ? -1 : (x.nextDueOn || '9999') > (y.nextDueOn || '9999') ? 1 : 0);
    const rows = list.map(e => `<tr class="pf-tr"><td>${esc(dday(e.spentOn))}</td><td>${pill(CAT_LABEL[e.category] || e.category, 'muted')}</td><td class="pf-name">${esc(e.description || '-')}</td><td>${rec(e)}</td><td>${due(e)}</td><td class="pf-num">${esc(eur(e.amountCents))}</td><td class="pf-num">${per(e)}</td><td class="pf-num">${esc(eur(e.countedCents))}</td><td class="pf-num">${act(e)}</td></tr>`).join('');
    const sortSel = `<label class="pf-inl">Sort <select class="field-select" id="exSort" aria-label="Sort expenses"><option value="recent"${fm.expSort === 'recent' ? ' selected' : ''}>Newest first</option><option value="due"${fm.expSort === 'due' ? ' selected' : ''}>Next due</option></select></label>`;
    body.innerHTML = `<div class="pf-expsum"><span class="pf-muted">Costs in ${esc(mlabel(fm.month))}</span> <b class="pf-expsum-n">${esc(eur(d.monthTotalCents))}</b><span class="pf-basis-tag">${d.basis === 'cash' ? 'When paid' : 'Spread'}</span>${d.expenses.length ? sortSel : ''}</div>` +
      (d.expenses.length ? tbl(['Date', 'Category', 'Description', 'Recurring', 'Next due', 'Amount', 'Per month', 'Counted this month', ''], rows) : emptyBox('No costs in ' + mlabel(fm.month) + '.', manage ? 'Add hosting, database and other running costs with "Add expense".' : 'Nothing recorded for this month.')) +
      `<div class="pf-list pf-only-phone">${list.map(e => `<div class="pf-row" style="cursor:default;"><div class="pf-row-top"><strong>${esc(e.description || CAT_LABEL[e.category])}</strong>${pill(CAT_LABEL[e.category] || e.category, 'muted')}</div>
        <div><b>${esc(eur(e.amountCents))}</b> <span class="pf-muted">${esc(dday(e.spentOn))}</span></div><div>${rec(e)}</div>${e.recurring !== 'none' ? `<div class="pf-muted">Next due: ${due(e)} - ${per(e)}</div>` : ''}<div class="pf-muted">Counted this month: ${esc(eur(e.countedCents))}</div><div class="pf-headactions">${act(e)}</div></div>`).join('')}</div>`;
    const so = document.getElementById('exSort'); if (so) so.addEventListener('change', (ev) => { fm.expSort = ev.target.value; go('finance'); });
    body.querySelectorAll('[data-ee]').forEach(b => b.addEventListener('click', () => openExpense(expCache.find(x => x.id === b.dataset.ee))));
    body.querySelectorAll('[data-ed]').forEach(b => b.addEventListener('click', () => { const e = expCache.find(x => x.id === b.dataset.ed); openConfirm('Delete this expense?', `${esc(CAT_LABEL[e.category])}, ${esc(eur(e.amountCents))}${e.recurring !== 'none' ? ' (recurring: it disappears from every month)' : ''}.`, async () => { try { await pf('DELETE', '/finance/expenses/' + e.id); toast('Deleted.'); go('finance'); } catch (x) { toast(x.message, true); } }, 'Delete'); }));
  }
  function openExpense(e) {
    const today = new Date().toISOString().slice(0, 10);
    const m = modal(e ? 'Edit expense' : 'Add expense', `<label class="field-label" for="xDate">Date</label><input class="field-input" id="xDate" type="date" value="${esc(e ? e.spentOn : today)}">
      <label class="field-label" for="xCat">Category</label><select class="field-select" id="xCat">${Object.keys(CAT_LABEL).map(k => `<option value="${k}"${e && e.category === k ? ' selected' : ''}>${CAT_LABEL[k]}</option>`).join('')}</select>
      <label class="field-label" for="xDesc">Description</label><input class="field-input" id="xDesc" maxlength="200" value="${esc(e ? e.description : '')}" autocomplete="off">
      <label class="field-label" for="xAmt">Amount (${esc(CUR)})</label><input class="field-input" id="xAmt" inputmode="decimal" value="${esc(e ? centsToInput(e.amountCents) : '')}" placeholder="e.g. 25.00" autocomplete="off">
      <label class="field-label" for="xRec">Recurring</label><select class="field-select" id="xRec">${[['none', 'One-off'], ['monthly', 'Every month'], ['quarterly', 'Every 3 months'], ['yearly', 'Every year']].map(o => `<option value="${esc(o[0])}"${(e ? e.recurring : 'none') === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
      <div class="field-help" id="xHelp" aria-live="polite"></div>
      <div id="xEndWrap"${e && e.recurring !== 'none' ? '' : ' hidden'}><label class="field-label" for="xEnd">Stops after (optional)</label><input class="field-input" id="xEnd" type="date" value="${esc(e && e.endOn ? e.endOn : '')}"><div class="field-help">The last month counted is the one that contains this date.</div></div>`,
      '<button class="btn btn-ghost" id="xCancel" type="button">Cancel</button><button class="btn btn-gold" id="xSave" type="button">Save</button>', { guard: true });
    const PN = { monthly: 1, quarterly: 3, yearly: 12 };
    const help = () => {
      const r = m.q('#xRec').value, c = toCents(m.q('#xAmt').value), n = PN[r];
      m.q('#xEndWrap').hidden = r === 'none';
      m.q('#xHelp').textContent = r === 'none' ? 'Counted once, in the month of the date above.' : (c == null || Number.isNaN(c) || c < 1) ? 'Enter an amount to see how it is counted.' : `Counted as ${eur(Math.round(c / n))} per month in your margin` + (n > 1 ? ` (${eur(c)} every ${n === 3 ? '3 months' : 'year'}).` : '.');
    };
    m.q('#xRec').addEventListener('change', help); m.q('#xAmt').addEventListener('input', help); help();
    m.q('#xCancel').addEventListener('click', m.close);
    m.q('#xSave').addEventListener('click', async () => {
      const c = toCents(m.q('#xAmt').value); if (c == null || Number.isNaN(c) || c < 1) { m.err('Enter an amount above zero, like 25.00.'); return; }
      const rec = m.q('#xRec').value;
      const b = { spentOn: m.q('#xDate').value, category: m.q('#xCat').value, description: m.q('#xDesc').value, amountCents: c, recurring: rec, endOn: rec !== 'none' ? (m.q('#xEnd').value || null) : null };
      try { await pf(e ? 'PATCH' : 'POST', '/finance/expenses' + (e ? '/' + e.id : ''), b); m.done(); toast('Saved.'); fm.tab = 'expenses'; go('finance'); } catch (x) { m.err(x.message); }
    });
  }

  // ---------------- Restaurants ----------------
  const filt = { search: '', status: '' };
  const dot = (d, why) => `<span class="pf-dot pf-dot-${d}" role="img" aria-label="${esc(why)}" title="${esc(why)}"></span>`;
  // Tap the dot to read why it has that colour (a real button: 44px target, keyboard and screen-reader friendly).
  const dotBtn = (d, reasons) => `<button class="pf-dotbtn" type="button" aria-expanded="false" aria-label="${esc('Health ' + d + ': ' + reasons[0])}" data-reasons="${esc(JSON.stringify(reasons))}">${dot(d, reasons[0])}</button>`;
  function wireDots(scope) {
    scope.querySelectorAll('.pf-dotbtn').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const host = b.closest('.pf-dotwrap') || b.parentElement.parentElement;
      let box = host.querySelector('.pf-reason');
      if (box) { box.remove(); b.setAttribute('aria-expanded', 'false'); return; }
      box = document.createElement('ul'); box.className = 'pf-reason'; box.setAttribute('role', 'status');
      JSON.parse(b.dataset.reasons).forEach(r => { const li = document.createElement('li'); li.textContent = r; box.appendChild(li); });
      host.appendChild(box); b.setAttribute('aria-expanded', 'true');
    }));
  }
  const healthCards = (h) => `
    <div class="pf-card"><div class="field-label">Activity</div>
      <div class="pf-kv"><span class="wait-sub">Last activity</span><span>${esc(when(h.activity.lastActivity))}</span></div>
      <div class="pf-kv"><span class="wait-sub">Imports, last 7 days</span><span>${h.activity.importsLast7Days}</span></div>
      <div class="pf-kv"><span class="wait-sub">Counts, last 7 days</span><span>${h.activity.countsLast7Days}</span></div></div>
    <div class="pf-card"><div class="field-label">Data quality</div>
      <div class="pf-kv"><span class="wait-sub">Unmatched sales lines</span><span>${h.dataQuality.unmatchedSalesLines}</span></div>
      <div class="pf-kv"><span class="wait-sub">Unresolved sales lines</span><span>${h.dataQuality.unresolvedSalesLines}</span></div>
      <div class="pf-kv"><span class="wait-sub">Failed imports, 7 days</span><span>${h.dataQuality.failedImportAttempts7Days}</span></div>
      <div class="pf-kv"><span class="wait-sub">Duplicate imports, 7 days</span><span>${h.dataQuality.duplicateImportAttempts7Days}</span></div>
      <div class="pf-kv"><span class="wait-sub">Days since last count</span><span>${h.dataQuality.daysSinceLastCount == null ? 'never' : h.dataQuality.daysSinceLastCount}</span></div>
      <div class="pf-kv"><span class="wait-sub">Items below zero</span><span>${h.dataQuality.itemsBelowZero}</span></div></div>
    <div class="pf-card"><div class="field-label">Errors</div>
      <div class="pf-kv"><span class="wait-sub">Server errors, 24 hours</span><span>${h.errors.serverErrors24Hours}</span></div></div>`;
  // ---- row/detail actions, shared by the list menu and the detail toolbar ----
  const actSuspend = (id, name, reload) => openConfirm('Suspend this restaurant?', `<b>${esc(name)}</b> can no longer sign in and everyone currently signed in is signed out.`,
    async () => { try { await pf('POST', `/restaurants/${id}/suspend`, {}); toast('Restaurant suspended.'); } catch (e) { toast(e.message, true); } reload(); }, 'Suspend');
  const actReactivate = async (id, reload) => { try { await pf('POST', `/restaurants/${id}/reactivate`, {}); toast('Restaurant reactivated.'); } catch (e) { toast(e.message, true); } reload(); };
  const actReset = (id) => openConfirm('Reset the owner PIN?', 'A new temporary PIN is created and shown once. The old PIN stops working.',
    async () => { try { const r = await pf('POST', `/restaurants/${id}/reset-owner-pin`, {}); showPin('New temporary PIN', r.username, r.temporaryPin); } catch (e) { toast(e.message, true); } }, 'Reset PIN');
  const actUnlock = async (id, reload) => { try { await pf('POST', `/restaurants/${id}/unlock`, {}); toast('Owner login is on.'); } catch (e) { toast(e.message, true); } reload(); };
  const actEdit = async (id, reload) => { try { openEdit((await pf('GET', '/restaurants/' + id)).restaurant, reload); } catch (e) { toast(e.message, true); } };
  const HEALTH_ORDER = { red: 0, amber: 1, green: 2 };

  async function renderRestaurants(id) {
    if (id) return renderDetail(id);
    const qs = new URLSearchParams(); if (filt.search) qs.set('search', filt.search); if (filt.status && filt.status !== 'inactive') qs.set('status', filt.status);
    const d = await pf('GET', '/restaurants?' + qs), all = d.restaurants, nInactive = all.filter(r => r.inactive).length;
    const list = filt.status === 'inactive' ? all.filter(r => r.inactive) : all, bulk = filt.status === 'inactive' && has('restaurants.manage') && list.length > 0;
    const days = (all[0] && all[0].inactiveAfterDays) || 60;
    const n = { green: 0, amber: 0, red: 0 }; list.forEach(r => { n[r.dot] = (n[r.dot] || 0) + 1; });
    const reload = () => go('restaurants');
    const countryCell = (r) => r.country ? esc(r.country) : !has('restaurants.manage') ? '<span class="pf-faint">No country</span>' : `<button class="pf-link" type="button" data-edit="${r.id}">Set country</button>`;
    const menu = (r) => `<span class="pf-menu-wrap"><button class="pf-kebab" type="button" aria-haspopup="true" aria-label="Actions for ${esc(r.displayName)}">&#8943;</button>
      <div class="pf-menu" hidden role="menu"><button type="button" data-act="open" data-id="${r.id}">Open</button>${has('restaurants.manage') ? `<button type="button" data-act="edit" data-id="${r.id}">Edit profile</button>
        ${r.status === 'suspended' ? `<button type="button" data-act="reactivate" data-id="${r.id}">Reactivate</button>` : `<button type="button" class="pf-menu-danger" data-act="suspend" data-id="${r.id}" data-name="${esc(r.displayName)}">Suspend</button>`}` : ''}
        ${has('restaurants.support') ? `<button type="button" data-act="reset" data-id="${r.id}">Reset owner PIN</button><button type="button" data-act="unlock" data-id="${r.id}">Unlock owner login</button>` : ''}
        ${r.status === 'suspended' && has('restaurants.delete') ? `<button type="button" class="pf-menu-danger" data-act="purge" data-id="${r.id}" data-name="${esc(r.name)}">Delete permanently</button>` : ''}</div></span>`;
    const inactChip = (r) => r.inactive ? `<span class="pf-pill pf-pill-low" title="No login, count or import for ${esc(r.inactiveDays)} days">Inactive</span>` : '';
    const pick = (r) => bulk ? `<td class="pf-check"><input type="checkbox" class="pf-pick" data-pick="${r.id}" aria-label="Select ${esc(r.displayName)}"></td>` : '';
    const rows = list.map(r => `<tr class="pf-tr" data-id="${r.id}" tabindex="0">
        ${pick(r)}<td>${dot(r.dot, r.reason)}</td><td class="pf-name">${esc(r.displayName)}<small>${countryCell(r)}</small></td><td><span class="pf-statuscell">${statusPill(r.status)}${inactChip(r)}</span></td>
        <td>${esc(rel(r.lastActivity))}</td><td class="pf-num">${esc(r.users)}</td><td class="pf-num">${esc(r.items)}</td><td class="pf-t-hide-md">${esc(r.lastImport ? when(r.lastImport) : 'never')}</td><td class="pf-t-hide-md">${esc(r.lastCount ? when(r.lastCount) : 'never')}</td>
        <td class="pf-t-hide-md">${PfCharts.spark(r.activity, { w: 96, h: 28, label: 'Imports and counts per day, last 14 days' })}</td><td class="pf-num">${menu(r)}</td></tr>`).join('');
    const chip = (v, label) => `<button class="pf-chip" type="button" data-st="${v}" aria-pressed="${filt.status === v}">${esc(label)}</button>`;
    main().innerHTML = pagehead('Restaurants', null,
        (has('restaurants.manage') ? '<button class="btn btn-gold btn-small" id="pfNew" type="button">+ New restaurant</button>' : '') ) + `
      <div class="pf-toolbar">
        <div class="pf-searchbox">${ic('search')}<input class="field-input" id="pfSearch" type="search" placeholder="Search restaurants..." aria-label="Search restaurants" value="${esc(filt.search)}" autocomplete="off"></div>
        <div class="pf-chips" role="group" aria-label="Status">${chip('', 'All')}${chip('active', 'Active')}${chip('trial', 'Trial')}${chip('suspended', 'Suspended')}${chip('inactive', 'Inactive' + (nInactive ? ' ' + nInactive : ''))}</div>
      </div>
      ${filt.status === 'inactive' ? `<p class="pf-muted pf-inact-note">No login, stock count or import for ${esc(days)} days or more. Nothing is suspended or deleted automatically.</p>` : ''}
      ${bulk ? `<div class="pf-bulkbar"><label class="pf-bulkall"><input type="checkbox" id="pfPickAll"> Select all</label><span class="pf-muted" id="pfPickN" aria-live="polite">0 selected</span><button class="btn btn-ghost btn-small" id="pfBulkSuspend" type="button" disabled>Suspend selected</button></div>` : ''}
      <p class="pf-summary" aria-live="polite"><b>${list.length} restaurant${list.length === 1 ? '' : 's'}</b>${list.length ? ` <span class="pf-faint">-</span> <span class="pf-up">${n.green} healthy</span> <span class="pf-faint">-</span> <span class="pf-down">${n.amber} needs attention</span> <span class="pf-faint">-</span> <span class="pf-risk">${n.red} at risk</span>` : ''}</p>
      ${list.length ? `<div class="pf-tablecard pf-only-desktop"><div class="pf-table-wrap"><table class="pf-table pf-health"><thead><tr>${bulk ? '<th scope="col"><span class="pf-sr">Select</span></th>' : ''}<th scope="col">Health</th><th scope="col">Restaurant</th><th scope="col">Status</th><th scope="col">Last activity</th><th scope="col" class="pf-num">Users</th><th scope="col" class="pf-num">Items</th><th scope="col" class="pf-t-hide-md">Last import</th><th scope="col" class="pf-t-hide-md">Last count</th><th scope="col" class="pf-t-hide-md">Activity (14d)</th><th scope="col"><span class="pf-sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="pf-tablefoot">Showing ${list.length} of ${list.length} restaurant${list.length === 1 ? '' : 's'}</div></div>` : ''}
      <div class="pf-list pf-only-phone">${list.map(r => `
        <div class="pf-row pf-dotwrap" data-id="${r.id}" role="button" tabindex="0">
          <div class="pf-row-top">${bulk ? `<input type="checkbox" class="pf-pick" data-pick="${r.id}" aria-label="Select ${esc(r.displayName)}">` : ''}${dotBtn(r.dot, r.reasons)}<strong>${esc(r.displayName)}</strong>${statusPill(r.status)}${inactChip(r)}</div>
          <div class="pf-muted">${esc([r.country, r.timezone].filter(Boolean).join(' - ') || 'No country set')}</div>
          <div class="pf-muted">Last activity ${esc(rel(r.lastActivity))} - ${esc(r.users)} users - ${esc(r.items)} items</div>
          <div class="pf-muted">Last import ${esc(date(r.lastImport))} - last count ${esc(date(r.lastCount))}</div>
        </div>`).join('')}</div>${list.length ? '' : emptyBox(filt.search || filt.status ? 'No restaurants match.' : 'No restaurants yet.', filt.search || filt.status ? 'Clear the search or choose All.' : 'Create the first restaurant to get started.', has('restaurants.manage') ? '<button class="btn btn-gold btn-small" id="pfEmptyNew" type="button">+ New restaurant</button>' : '')}`;
    const s = document.getElementById('pfSearch'); let timer = null;
    s.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { filt.search = s.value.trim(); go('restaurants'); }, 350); });
    main().querySelectorAll('[data-st]').forEach(b => b.addEventListener('click', () => { filt.status = b.dataset.st; go('restaurants'); }));
    const pn = document.getElementById('pfNew'); if (pn) pn.addEventListener('click', openCreate);
    const en = document.getElementById('pfEmptyNew'); if (en) en.addEventListener('click', openCreate);
    rowClicks(main(), '[data-id]:not([data-act])', (r) => go('restaurants', r.dataset.id));
    wireKebabs(main());
    main().querySelectorAll('[data-edit]').forEach(m => m.addEventListener('click', (e) => e.stopPropagation()));
    main().querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => actEdit(b.dataset.edit, reload)));
    main().querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
      const a = b.dataset.act, rid = b.dataset.id; closePops();
      if (a === 'open') go('restaurants', rid); else if (a === 'edit') actEdit(rid, reload); else if (a === 'suspend') actSuspend(rid, b.dataset.name, reload);
      else if (a === 'purge') openPurge(rid, b.dataset.name, reload); else if (a === 'reactivate') actReactivate(rid, reload); else if (a === 'reset') actReset(rid); else if (a === 'unlock') actUnlock(rid, reload);
    }));
    wireDots(main());
    if (bulk) {
      const picks = () => [...main().querySelectorAll('input.pf-pick')];
      const sync = () => { const sel = picks().filter(c => c.checked).map(c => c.dataset.pick); const uniq = [...new Set(sel)];
        document.getElementById('pfPickN').textContent = uniq.length + ' selected'; document.getElementById('pfBulkSuspend').disabled = !uniq.length; return uniq; };
      main().querySelectorAll('input.pf-pick').forEach(c => { c.addEventListener('click', (e) => e.stopPropagation()); c.addEventListener('change', () => { picks().filter(x => x.dataset.pick === c.dataset.pick).forEach(x => { x.checked = c.checked; }); sync(); }); });
      document.getElementById('pfPickAll').addEventListener('change', (e) => { picks().forEach(c => { c.checked = e.target.checked; }); sync(); });
      document.getElementById('pfBulkSuspend').addEventListener('click', () => {
        const ids = sync(), names = list.filter(r => ids.includes(r.id)).map(r => r.displayName);
        openConfirm('Suspend ' + ids.length + ' restaurant' + (ids.length === 1 ? '' : 's') + '?',
          `<p>Everyone signed in to these restaurants is signed out and cannot sign in until you reactivate them. Nothing is deleted.</p><ul class="pf-confirm-list">${names.slice(0, 12).map(x => '<li>' + esc(x) + '</li>').join('')}</ul>${names.length > 12 ? '<p class="pf-muted">and ' + esc(names.length - 12) + ' more</p>' : ''}`,
          async () => { try { const r = await pf('POST', '/restaurants/bulk-suspend', { ids }); toast(r.suspended + ' restaurant' + (r.suspended === 1 ? '' : 's') + ' suspended.'); } catch (e) { toast(e.message, true); } reload(); }, 'Suspend');
      });
    }
  }
  // Permanent delete: suspended only, super admin only. The dialog shows COUNTS and asks for the exact name.
  async function openPurge(id, name, reload) {
    let pv; try { pv = (await pf('GET', `/restaurants/${id}/delete-preview`)).preview; } catch (e) { toast(e.message, true); return; }
    const c = pv.counts, line = (n, w) => `<li><b>${esc(n)}</b> ${esc(w)}</li>`;
    const m = modal('Delete ' + pv.name + ' permanently?', `
      <p>This removes the restaurant and everything in it for good. It cannot be undone. Billing records stay, with the restaurant name as plain text.</p>
      <ul class="pf-confirm-list">${line(c.users, 'users')}${line(c.products, 'products')}${line(c.countRecords, 'count records')}${line(c.salesRows, 'sales rows')}</ul>
      <label class="field-label" for="pgName">Type the restaurant name <b>${esc(pv.name)}</b> to confirm</label>
      <input class="field-input" id="pgName" autocomplete="off" autocapitalize="off" spellcheck="false">`,
      '<button class="btn btn-ghost" id="pgC" type="button">Cancel</button><button class="btn btn-danger" id="pgOk" type="button" disabled>Delete permanently</button>');
    m.q('#pgC').addEventListener('click', m.close);
    m.q('#pgName').addEventListener('input', (e) => { m.q('#pgOk').disabled = e.target.value !== pv.name; });
    m.q('#pgOk').addEventListener('click', async () => {
      m.q('#pgOk').disabled = true;
      try { await pf('DELETE', '/restaurants/' + id, { confirmName: m.q('#pgName').value }); m.done(); await loadNames(); toast('Restaurant deleted.'); reload(); }
      catch (e) { m.err(e.message); m.q('#pgOk').disabled = false; }
    });
  }

  // ---------------- Onboarding: public registrations waiting for review ----------------
  const OB_LABEL = { new: 'New', info_requested: 'Info requested', approved: 'Approved', declined: 'Declined' };
  const OB_KIND = { new: 'low', info_requested: 'muted', approved: 'good', declined: 'zero' };
  const obPill = (st) => pill(OB_LABEL[st] || st, OB_KIND[st] || 'muted');
  const OB_EVENT = { submitted: 'Request submitted', replied: 'Applicant replied', info_requested: 'More information requested', approved: 'Approved', declined: 'Declined', note_added: 'Private note added' };
  let obFilt = { status: '', search: '' };
  async function refreshOnbBadge() {
    if (!has('restaurants.view')) return;
    try {
      const r = await pf('GET', '/onboarding/summary'), n = r.counts.needsAction;
      root().querySelectorAll('[data-p="onboarding"]').forEach(b => {
        let badge = b.querySelector('.pf-badge');
        if (n > 0) { if (!badge) { badge = document.createElement('span'); badge.className = 'pf-badge'; b.appendChild(badge); } badge.textContent = n > 99 ? '99+' : String(n); badge.setAttribute('aria-label', n + ' waiting for review'); }
        else if (badge) badge.remove();
      });
      const mb = document.getElementById('pfMore'); if (mb && moreKeys.includes('onboarding') && n > 0) mb.classList.add('has-dot');
    } catch (e) { /* badge is optional */ }
  }
  async function renderOnboarding() {
    const qs = new URLSearchParams(); if (obFilt.search) qs.set('search', obFilt.search); if (obFilt.status) qs.set('status', obFilt.status);
    const d = await pf('GET', '/onboarding?' + qs), list = d.requests, c = d.counts, mg = has('restaurants.manage');
    const reload = () => { refreshOnbBadge(); go('onboarding'); };
    const waiting = (r) => r.status === 'new' || r.status === 'info_requested';
    const menu = (r) => `<span class="pf-menu-wrap"><button class="pf-kebab" type="button" aria-haspopup="true" aria-label="Actions for ${esc(r.venueName)}">&#8943;</button>
      <div class="pf-menu" hidden role="menu"><button type="button" data-act="view" data-id="${r.id}">View details</button>${mg ? `
        ${waiting(r) ? `<button type="button" data-act="ask" data-id="${r.id}">Ask for more information</button><button type="button" data-act="approve" data-id="${r.id}">Approve</button><button type="button" class="pf-menu-danger" data-act="decline" data-id="${r.id}">Decline</button>` : ''}
        <button type="button" data-act="note" data-id="${r.id}">Add note</button>
        ${r.status === 'declined' ? `<button type="button" class="pf-menu-danger" data-act="delete" data-id="${r.id}" data-name="${esc(r.venueName)}">Delete</button>` : ''}` : ''}</div></span>`;
    const place = (r) => [r.city, r.country].filter(Boolean).join(', ');
    const rows = list.map(r => `<tr class="pf-tr" data-id="${r.id}" tabindex="0"><td class="pf-name">${esc(r.fullName)}<small>${esc(r.email)}</small></td><td class="pf-name">${esc(r.venueName)}<small>${esc(place(r))}</small></td>
      <td class="pf-t-hide-md">${esc(r.posSystem || '-')}</td><td>${obPill(r.status)}</td><td>${esc(rel(r.createdAt))}</td><td class="pf-num">${menu(r)}</td></tr>`).join('');
    const chip = (v, label, n) => `<button class="pf-chip" type="button" data-st="${v}" aria-pressed="${obFilt.status === v}">${esc(label)}${n != null ? ` <span class="pf-faint">${n}</span>` : ''}</button>`;
    const filtered = obFilt.search || obFilt.status;
    main().innerHTML = pagehead('Onboarding', 'People who asked for access', mg ? `<button class="btn btn-ghost btn-small" id="pfObClean" type="button">Delete expired now</button>` : '') + `
      <div class="pf-toolbar">
        <div class="pf-searchbox">${ic('search')}<input class="field-input" id="pfSearch" type="search" placeholder="Search name, email, venue..." aria-label="Search requests" value="${esc(obFilt.search)}" autocomplete="off"></div>
        <div class="pf-chips" role="group" aria-label="Status">${chip('', 'All')}${chip('new', 'New', c.new)}${chip('info_requested', 'Info requested', c.infoRequested)}${chip('approved', 'Approved', c.approved)}${chip('declined', 'Declined', c.declined)}</div>
      </div>
      ${list.length ? `<div class="pf-tablecard pf-only-desktop"><div class="pf-table-wrap"><table class="pf-table"><thead><tr><th scope="col">Applicant</th><th scope="col">Venue</th><th scope="col" class="pf-t-hide-md">POS</th><th scope="col">Status</th><th scope="col">Submitted</th><th scope="col"><span class="pf-sr">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div></div>
      <div class="pf-list pf-only-phone">${list.map(r => `<div class="pf-row" data-id="${r.id}" role="button" tabindex="0"><div class="pf-row-top"><strong>${esc(r.venueName)}</strong>${obPill(r.status)}<span class="pf-row-end">${menu(r)}</span></div>
          <div class="pf-muted">${esc(r.fullName)} - ${esc(r.email)}</div><div class="pf-muted">${esc(place(r) || '')}${r.posSystem ? ' - ' + esc(r.posSystem) : ''} - ${esc(rel(r.createdAt))}</div></div>`).join('')}</div>`
        : emptyBox(filtered ? 'No requests match.' : 'No registrations yet.', filtered ? 'Clear the search or choose All.' : 'When someone requests access it shows up here.')}`;
    const s = document.getElementById('pfSearch'); let timer = null;
    s.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { obFilt.search = s.value.trim(); go('onboarding'); }, 350); });
    main().querySelectorAll('[data-st]').forEach(b => b.addEventListener('click', () => { obFilt.status = b.dataset.st; go('onboarding'); }));
    rowClicks(main(), '[data-id]:not([data-act])', (r) => openOnbDetail(r.dataset.id, reload));
    wireKebabs(main());
    main().querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
      const a = b.dataset.act, id = b.dataset.id; closePops();
      if (a === 'view') openOnbDetail(id, reload);
      else if (a === 'delete') openConfirm('Delete this request?', `The request from <b>${esc(b.dataset.name)}</b>, its sign-in and its data are removed for good.`,
        async () => { try { await pf('DELETE', '/onboarding/' + id); toast('Request deleted.'); } catch (e) { toast(e.message, true); } reload(); }, 'Delete');
      else onbAction(a, id, reload);
    }));
    const cl = document.getElementById('pfObClean');
    if (cl) cl.addEventListener('click', () => openConfirm('Delete expired requests?', 'Declined requests older than their 90-day retention are removed for good. Requests that are waiting are never deleted.',
      async () => { try { const r = await pf('POST', '/onboarding/cleanup', {}); toast(r.deleted ? r.deleted + ' expired request' + (r.deleted === 1 ? '' : 's') + ' deleted.' : 'Nothing has expired.'); } catch (e) { toast(e.message, true); } reload(); }, 'Delete expired'));
  }
  async function onbAction(a, id, reload) {
    let d; try { d = (await pf('GET', '/onboarding/' + id)).request; } catch (e) { toast(e.message, true); return; }
    if (a === 'ask') openOnbText('Ask for more information', 'Your question', 'The applicant sees it after signing in and can reply.', 'Send question', 'ask', d, reload);
    else if (a === 'note') openOnbText('Add a private note', 'Note', 'Only platform admins see notes. The applicant never does.', 'Save note', 'note', d, reload);
    else if (a === 'approve') openOnbApprove(d, reload);
    else if (a === 'decline') openOnbDecline(d, reload);
  }
  function openOnbText(title, label, help, okLabel, path, d, reload) {
    const m = modal(title, `<p class="pf-muted"><b>${esc(d.venueName)}</b> - ${esc(d.fullName)}</p>
      <label class="field-label" for="obT">${esc(label)}</label><textarea class="field-input" id="obT" rows="4" maxlength="${path === 'note' ? 2000 : 1000}"></textarea><div class="field-help">${esc(help)}</div>`,
      `<button class="btn btn-ghost" id="obC" type="button">Cancel</button><button class="btn btn-gold" id="obOk" type="button">${esc(okLabel)}</button>`, { guard: true });
    m.q('#obC').addEventListener('click', m.close);
    m.q('#obOk').addEventListener('click', async () => {
      const text = m.q('#obT').value.trim(); if (!text) { m.err('Write something first.'); return; }
      m.q('#obOk').disabled = true;
      try { await pf('POST', `/onboarding/${d.id}/${path}`, { text }); m.done(); toast(path === 'ask' ? 'Question sent.' : 'Note saved.'); reload(); }
      catch (e) { m.err(e.message); m.q('#obOk').disabled = false; }
    });
  }
  function openOnbApprove(d, reload) {
    const opts = (d.countries || []).map(c => `<option value="${esc(c.code)}" data-tz="${esc(c.timezone)}" data-cur="${esc(c.currency || '')}"${c.code === d.country ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
    const m = modal('Approve this registration?', `
      <p class="pf-muted">The restaurant becomes a trial restaurant and the applicant stays its owner. They keep the login they chose; no credentials are created or shown here.</p>
      <label class="field-label" for="apName">Restaurant name</label><input class="field-input" id="apName" maxlength="80" value="${esc(d.venueName)}" autocomplete="off">
      <label class="field-label" for="apCountry">Country</label><select class="field-select" id="apCountry">${opts}</select>
      <label class="field-label" for="apTz">Timezone</label><input class="field-input" id="apTz" value="${esc(d.timezone || '')}" autocomplete="off">
      <label class="field-label" for="apCur">Currency</label><input class="field-input" id="apCur" maxlength="3" value="${esc(d.currency || '')}" autocomplete="off" autocapitalize="characters">
      <div class="field-help">Three-letter code, for example EUR, USD, GBP, JPY. Costs and prices are shown in it.</div>
      <div class="pf-kv"><span class="wait-sub">Status after approval</span><span>${pill('trial', 'low')}</span></div>`,
      `<button class="btn btn-ghost" id="apC" type="button">Cancel</button><button class="btn btn-gold" id="apOk" type="button">Approve</button>`, { guard: true });
    m.q('#apC').addEventListener('click', m.close);
    m.q('#apCountry').addEventListener('change', (e) => { const o = e.target.selectedOptions[0]; if (o && o.dataset.tz) m.q('#apTz').value = o.dataset.tz; if (o) m.q('#apCur').value = o.dataset.cur || ''; });
    m.q('#apOk').addEventListener('click', async () => {
      m.q('#apOk').disabled = true;
      try {
        const r = await pf('POST', `/onboarding/${d.id}/approve`, { name: m.q('#apName').value, country: m.q('#apCountry').value, timezone: m.q('#apTz').value, currency: m.q('#apCur').value });
        m.done(); await loadNames(); reload();
        const c = modal('Approved', `<p><b>${esc(r.name)}</b> is now a trial restaurant.</p><p class="pf-muted">${esc(d.fullName)} can use the app the next time they open it or reload; they do not need a new login.</p>`,
          '<button class="btn btn-ghost" id="cdClose" type="button">Close</button><button class="btn btn-gold" id="cdOpen" type="button">Open restaurant</button>');
        c.q('#cdClose').addEventListener('click', c.close); c.q('#cdOpen').addEventListener('click', () => { c.done(); go('restaurants', r.restaurantId); });
      } catch (e) { m.err(e.message); m.q('#apOk').disabled = false; }
    });
  }
  function openOnbDecline(d, reload) {
    const m = modal('Decline this registration?', `<p class="pf-muted"><b>${esc(d.venueName)}</b> - ${esc(d.fullName)}. The request and sign-in are deleted automatically after 90 days; the applicant sees that date.</p>
      <label class="field-label" for="dcR">Internal reason (never shown to the applicant)</label><textarea class="field-input" id="dcR" rows="3" maxlength="1000"></textarea>
      <label class="field-label" for="dcM">Message to the applicant (optional)</label><textarea class="field-input" id="dcM" rows="3" maxlength="1000"></textarea>`,
      `<button class="btn btn-ghost" id="dcC" type="button">Cancel</button><button class="btn btn-danger" id="dcOk" type="button">Decline</button>`, { guard: true });
    m.q('#dcC').addEventListener('click', m.close);
    m.q('#dcOk').addEventListener('click', async () => {
      if (!m.q('#dcR').value.trim()) { m.err('Write the internal reason.'); return; }
      m.q('#dcOk').disabled = true;
      try { await pf('POST', `/onboarding/${d.id}/decline`, { reason: m.q('#dcR').value, message: m.q('#dcM').value }); m.done(); toast('Registration declined.'); reload(); }
      catch (e) { m.err(e.message); m.q('#dcOk').disabled = false; }
    });
  }
  async function openOnbDetail(id, reload) {
    let d; try { d = (await pf('GET', '/onboarding/' + id)).request; } catch (e) { toast(e.message, true); return; }
    const mg = has('restaurants.manage'), waitingNow = d.status === 'new' || d.status === 'info_requested';
    const kv = (k, v) => v == null || v === '' ? '' : `<div class="pf-kv"><span class="wait-sub">${esc(k)}</span><span>${esc(v)}</span></div>`;
    const cname = ((d.countries || []).find(c => c.code === d.country) || {}).name || d.country;
    const thread = d.messages.length ? `<div class="pf-ob-thread">${d.messages.map(x => `<div class="pf-ob-msg ${x.from === 'admin' ? 'us' : 'them'}"><div class="pf-muted">${esc(x.from === 'admin' ? (x.author || 'Us') : 'Applicant')} - ${esc(when(x.at))}</div><div>${esc(x.body)}</div></div>`).join('')}</div>` : '<div class="pf-muted">No messages yet.</div>';
    const notes = d.notes.length ? d.notes.map(n => `<div class="pf-ob-note"><div class="pf-muted">${esc(n.author || 'Admin')} - ${esc(when(n.at))}</div><div>${esc(n.body)}</div></div>`).join('') : '<div class="pf-muted">No notes.</div>';
    const m = modal(d.venueName, `<div class="pf-ob-head">${obPill(d.status)}<span class="pf-muted">Submitted ${esc(when(d.createdAt))}</span></div>
      <h3 class="pf-ob-h">Applicant</h3>${kv('Name', d.fullName)}${kv('Email', d.email)}${kv('Username', d.username)}<div class="pf-kv"><span class="wait-sub">Password</span><span class="pf-muted">Chosen by the applicant, never visible</span></div>
      <h3 class="pf-ob-h">Venue</h3>${kv('Name', d.venueName)}${kv('Country', cname)}${kv('City', d.city)}${kv('POS system', d.posSystem)}${kv('Type', d.venueType)}${kv('Business or tax ID', d.businessId)}${kv('Time zone', d.timezone)}${kv('Currency', d.currency)}${kv('Staff', d.staffCount)}${kv('Terms accepted', d.termsAcceptedAt ? when(d.termsAcceptedAt) : '')}
      ${d.applicantNote ? `<h3 class="pf-ob-h">Their note</h3><div class="pf-ob-msg them">${esc(d.applicantNote)}</div>` : ''}
      <h3 class="pf-ob-h">Conversation</h3>${thread}
      ${d.status === 'declined' ? `<h3 class="pf-ob-h">Decision</h3>${kv('Internal reason', d.declineReason)}${kv('Message to applicant', d.declineMessage)}${kv('Deleted on', d.deleteAfter ? date(d.deleteAfter) : '')}` : ''}
      <h3 class="pf-ob-h">History</h3><ul class="pf-ob-tl">${d.timeline.map(e => `<li><span>${esc(OB_EVENT[e.kind] || e.kind)}${e.actor && e.actor !== 'applicant' ? ' by ' + esc(e.actor) : ''}</span><span class="pf-muted">${esc(when(e.at))}</span></li>`).join('')}</ul>
      <h3 class="pf-ob-h">Private notes</h3>${notes}`,
      `<button class="btn btn-ghost" id="dtC" type="button">Close</button>${mg ? `<button class="btn btn-ghost" id="dtN" type="button">Add note</button>${waitingNow ? '<button class="btn btn-ghost" id="dtA" type="button">Ask</button><button class="btn btn-danger" id="dtD" type="button">Decline</button><button class="btn btn-gold" id="dtOk" type="button">Approve</button>' : ''}` : ''}`, { wide: true });
    m.q('#dtC').addEventListener('click', m.close);
    const chain = (fn) => () => { m.done(); fn(); };
    if (mg) {
      m.q('#dtN').addEventListener('click', chain(() => openOnbText('Add a private note', 'Note', 'Only platform admins see notes. The applicant never does.', 'Save note', 'note', d, reload)));
      if (waitingNow) {
        m.q('#dtA').addEventListener('click', chain(() => openOnbText('Ask for more information', 'Your question', 'The applicant sees it after signing in and can reply.', 'Send question', 'ask', d, reload)));
        m.q('#dtD').addEventListener('click', chain(() => openOnbDecline(d, reload)));
        m.q('#dtOk').addEventListener('click', chain(() => openOnbApprove(d, reload)));
      }
    }
  }

  const AUDIT_LABEL = {
    FEE_CHANGED: 'Monthly fee changed', INVOICES_GENERATED: 'Invoices generated', INVOICE_PAID: 'Invoice marked paid', INVOICE_VOIDED: 'Invoice voided', INVOICE_NOTE_CHANGED: 'Invoice note changed',
    EXPENSE_CREATED: 'Expense added', EXPENSE_UPDATED: 'Expense changed', EXPENSE_DELETED: 'Expense deleted',
    ADMIN_LOGIN: 'Admin sign-in', RESTAURANT_CREATED: 'Restaurant created', RESTAURANT_UPDATED: 'Profile updated', RESTAURANT_SUSPENDED: 'Restaurant suspended',
    RESTAURANT_REACTIVATED: 'Restaurant reactivated', OWNER_PIN_RESET: 'Owner PIN reset', OWNER_UNLOCKED: 'Owner login unlocked', COUNTRY_PRESET_SAVED: 'Country preset saved',
    COUNTRY_PRESET_DELETED: 'Country preset deleted', SUPPORT_TICKET_UPDATED: 'Conversation updated', ANNOUNCEMENT_CREATED: 'Announcement published',
    ANNOUNCEMENT_UPDATED: 'Announcement changed', ANNOUNCEMENT_DELETED: 'Announcement deleted',
    ADMIN_INVITED: 'Admin invited', ADMIN_INVITE_REISSUED: 'Invite re-issued', ADMIN_INVITE_CANCELLED: 'Invite cancelled', ADMIN_INVITE_ACCEPTED: 'Invite accepted',
    RESTAURANT_DELETED: 'Restaurant deleted',
    ONBOARDING_APPROVED: 'Registration approved', ONBOARDING_DECLINED: 'Registration declined', ONBOARDING_INFO_REQUESTED: 'More information requested', ONBOARDING_NOTE_ADDED: 'Registration note added',
    ONBOARDING_DELETED: 'Registration deleted', ONBOARDING_CLEANUP: 'Expired registrations deleted',
    ADMIN_ROLE_CHANGED: 'Admin role changed', ADMIN_DISABLED: 'Admin disabled', ADMIN_ENABLED: 'Admin enabled', ADMIN_PASSWORD_CHANGED: 'Password changed', ADMIN_2FA_ENABLED: 'Two-factor turned on', ADMIN_2FA_DISABLED: 'Two-factor turned off', ADMIN_2FA_RESET: 'Two-factor reset by an admin', ADMIN_2FA_RECOVERY_USED: 'Recovery code used', ADMIN_2FA_RECOVERY_REGENERATED: 'Recovery codes replaced'
  };
  const auditLabel = (c) => AUDIT_LABEL[c] || String(c || '').toLowerCase().replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase());
  const EVENT_LABEL = { import: 'Import completed', count: 'Stock counted', signin: 'User signed in' };
  const eventLabel = (t) => t.indexOf('platform:') === 0 ? auditLabel(t.slice(9)) : (EVENT_LABEL[t] || t);
  let pendingThread = null;

  async function renderDetail(id) {
    const [dd, ins, tk] = await Promise.all([pf('GET', '/restaurants/' + id), pf('GET', `/restaurants/${id}/insights?days=30`), pf('GET', '/support/tickets?restaurantId=' + id).catch(() => ({ tickets: [] }))]);
    const d = dd.restaurant, title = d.displayName || d.name;
    setCrumbs([['Home', 'dashboard'], ['Restaurants', 'restaurants'], [title]]);
    const kv = (k, v) => `<div class="pf-kv"><span>${esc(k)}</span><span>${esc(v == null || v === '' ? '-' : v)}</span></div>`;
    const st = d.settings || {};
    const locked = d.owner && !d.owner.active;
    const activeDays = ins.series.labels.filter((l, i) => ins.series.imports[i] + ins.series.counts[i] > 0).length;
    const toolbar = `${has('restaurants.manage') ? `<button class="btn pf-btn-ghost btn-small" id="pfEdit" type="button">${ic('pencil')}Edit profile</button>` : ''}
      ${has('restaurants.support') ? `<button class="btn pf-btn-ghost btn-small" id="pfReset" type="button">${ic('lock')}Reset owner PIN</button>` : ''}
      ${has('restaurants.support') && locked ? `<button class="btn pf-btn-ghost btn-small" id="pfUnlock" type="button">Unlock owner login</button>` : ''}
      ${!has('restaurants.manage') ? '' : d.status === 'suspended' ? '<button class="btn btn-gold btn-small" id="pfReact" type="button">Reactivate</button>' + (has('restaurants.delete') ? '<button class="btn pf-btn-danger btn-small" id="pfPurge" type="button">Delete permanently</button>' : '') : `<button class="btn pf-btn-danger btn-small" id="pfSuspend" type="button">${ic('pause')}Suspend</button>`}`;
    const profile = card('Profile', `${kv('Country', d.country)}${kv('Timezone', d.timezone)}${kv('Currency', d.currency)}${kv('POS', d.posType)}${kv('Code', d.code)}${kv('Created', date(d.createdAt))}<div class="pf-kv pf-ownline"><span>Ownership</span><span>${esc(d.owner ? d.owner.roleLabel + ' (owner)' : '-')}${has('restaurants.transfer') ? ' <button class="pf-link" id="pfTransfer" type="button">Transfer ownership</button>' : ''}</span></div>${kv('Owner login', d.owner ? d.owner.username + (d.owner.active ? ' (on)' : ' (off)') : 'none')}
      <div class="pf-kv" style="display:block;"><span class="pf-muted">Internal note</span><div class="pf-note">${d.internalNote ? esc(d.internalNote) : '<i class="pf-faint">No note available.</i>'}</div></div>`,
      has('restaurants.manage') ? '<button class="pf-link" id="pfEdit2" type="button">Edit</button>' : '');
    const activity = card('Activity, last 30 days', `<div class="pf-fig3"><div><b>${ins.totals.imports}</b><span>Imports</span></div><div><b>${ins.totals.counts}</b><span>Counts</span></div><div><b>${activeDays}</b><span>Active days</span></div></div><div class="pf-chartbox" id="pfDetChart"></div><p class="pf-faint" style="font-size:var(--fs-sm);margin:6px 0 0;">UTC days.</p>`);
    const usage = card('Usage', `<div class="pf-usage">${[['Users', ins.usage.users], ['Items', ins.usage.items], ['Recipes', ins.usage.recipes]].map(u => `<div class="pf-usage-h"><span>${u[0]}</span><b>${u[1]}</b></div>`).join('')}</div>`);
    const sigCard = card('Health signals', `<ul class="pf-sigs">${ins.signals.map(sg => `<li><span class="pf-dot pf-dot-${esc(sg.dot)}"></span><span>${esc(sg.sentence)}</span><b>${esc(sg.value)}</b></li>`).join('')}</ul>`);
    const evCard = card('Recent events', ins.events.length ? `<ul class="pf-timeline" id="pfEvList">${ins.events.slice(0, 8).map(e => `<li><time datetime="${esc(e.at)}">${esc(when(e.at))}</time><span>${esc(eventLabel(e.type))}</span></li>`).join('')}</ul>` : emptyState('Nothing has happened yet.', 'Imports, counts and sign-ins show up here.'), ins.events.length > 8 ? `<button class="pf-link" id="pfEvAll" type="button">Show all (${ins.events.length})</button>` : '');
    const convCard = card('Conversations', tk.tickets.length ? `<ul class="pf-sigs pf-convs">${tk.tickets.slice(0, 5).map(t => `<li class="pf-conv" data-t="${t.id}" tabindex="0" role="button"><span>${t.unread ? '<span class="sup-dot" aria-label="Unread"></span>' : ic('mail')}</span><span>${esc(t.subject)}<br><small class="pf-faint">${esc(rel(t.lastMessageAt))}</small></span>${pill(STATUS_LABEL[t.status], t.status === 'open' ? 'low' : t.status === 'resolved' || t.status === 'closed' ? 'good' : 'muted')}</li>`).join('')}</ul>` : emptyState('No conversations yet.', 'Messages from this restaurant appear here.'), tk.tickets.length > 5 ? `<button class="pf-link" id="pfConvAll" type="button">View all (${tk.tickets.length}) &rarr;</button>` : '');
    const settings = card('Settings (read only)', `${kv('Sales report date format', st.salesReport && st.salesReport.dateFormat)}${kv('Ignored words', (st.salesReport && st.salesReport.ignoreWords || []).join(', '))}${kv('Read size from names', st.salesReport && st.salesReport.readSizeFromName === false ? 'off' : 'on')}${kv('Negative stock allowed', st.inventoryBehaviour && st.inventoryBehaviour.negativeStockAllowed ? 'yes' : 'no')}${kv('POS integration', st.posIntegration && (st.posIntegration.provider + ' - ' + st.posIntegration.status))}`);
    main().innerHTML = `<div class="pf-mobilecrumb"><button class="pf-link" id="pfBack" type="button">&larr; Restaurants</button></div>
      <div class="pf-pagehead pf-detailhead">
        <div class="pf-pagehead-t"><div class="pf-pagehead-row"><h1 class="pf-h1">${esc(title)}</h1>${statusPill(d.status, true)}${healthPill(d.dot)}</div>
          ${d.name !== title ? `<div class="pf-sub">Internal name: ${esc(d.name)}</div>` : ''}${d.dot !== 'green' ? `<div class="pf-sub">${esc(d.reasons.join('; '))}</div>` : ''}</div>
        <div class="pf-headactions">${toolbar}</div>
      </div>
      <div class="pf-detail-top">${profile}${activity}${usage}</div>
      <div class="pf-grid-111">${sigCard}${evCard}${convCard}</div>
      ${settings}`;
    PfCharts.mount(document.getElementById('pfDetChart'), (w) => PfCharts.area({ labels: ins.series.labels, series: [{ name: 'Imports', values: ins.series.imports }, { name: 'Counts', values: ins.series.counts }], height: 190 }, w));
    const reload = () => go('restaurants', id);
    const evAll = document.getElementById('pfEvAll'); if (evAll) evAll.addEventListener('click', () => { document.getElementById('pfEvList').innerHTML = ins.events.map(e => `<li><time datetime="${esc(e.at)}">${esc(when(e.at))}</time><span>${esc(eventLabel(e.type))}</span></li>`).join(''); evAll.remove(); });
    const cvAll = document.getElementById('pfConvAll'); if (cvAll) cvAll.addEventListener('click', () => { cf.restaurantId = id; cf.status = ''; cf.department = ''; cf.search = ''; commTab = 'conversations'; go('communication'); });
    document.getElementById('pfBack').addEventListener('click', () => go('restaurants'));
    const edit = () => openEdit(d, reload);
    ['pfEdit', 'pfEdit2'].forEach(i => { const b = document.getElementById(i); if (b) b.addEventListener('click', edit); });
    const sus = document.getElementById('pfSuspend'), rea = document.getElementById('pfReact'), unl = document.getElementById('pfUnlock');
    if (sus) sus.addEventListener('click', () => actSuspend(id, title, reload));
    if (rea) rea.addEventListener('click', () => actReactivate(id, reload));
    const pg = document.getElementById('pfPurge'); if (pg) pg.addEventListener('click', () => openPurge(id, title, () => go('restaurants')));
    if (unl) unl.addEventListener('click', () => actUnlock(id, reload));
    const rs0 = document.getElementById('pfReset'); if (rs0) rs0.addEventListener('click', () => actReset(id));
    const tr0 = document.getElementById('pfTransfer'); if (tr0) tr0.addEventListener('click', () => actTransfer(id, reload));
    rowClicks(main(), '.pf-conv', (r) => { pendingThread = r.dataset.t; cf.restaurantId = ''; cf.status = ''; commTab = 'conversations'; wantTop(); go('communication'); });
  }

  // ---------------- modals (existing .modal-overlay / .modal-card pattern) ----------------
  // opts.guard: the phone's back gesture / Cancel / backdrop ask "Discard changes?" when something was typed (existing back-guard).
  function modal(title, body, actionsHtml, opts) {
    const o = document.createElement('div');
    o.className = 'modal-overlay'; o.setAttribute('data-no-dismiss', '');
    o.innerHTML = `<div class="modal-card pf-modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-title">${esc(title)}</div>${body}<div class="field-help pf-err" id="pfErr" role="alert"></div><div class="modal-actions">${actionsHtml}</div></div>`;
    root().appendChild(o);                                   // inside #platformRoot so the admin-scoped styles apply
    if (opts && opts.wide) o.firstElementChild.classList.add('pf-modal-wide');
    const opener = document.activeElement;
    const remove = () => { o.removeEventListener('keydown', onKey); closeModal(o); setTimeout(() => o.remove(), 200); if (opener && opener.isConnected && opener.focus) opener.focus(); };
    const focusables = () => [...o.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(e => !e.disabled && e.offsetParent !== null);
    function onKey(e) {                                      // keep Tab inside the dialog; Esc closes (not for one-time secrets)
      if (e.key === 'Escape' && !(opts && opts.noEsc)) { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const f = focusables(); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (!o.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    o.addEventListener('keydown', onKey);
    openModal(o);
    let close = remove, done = remove;
    setTimeout(() => { const f = focusables(); const pick = o.querySelector('input:not([type=hidden]), select, textarea') || f[0]; if (pick) pick.focus(); }, 30);
    if (opts && opts.guard && typeof pushBackGuard === 'function') {
      const snap = () => JSON.stringify([...o.querySelectorAll('input,select,textarea')].map(e => (e.type === 'checkbox' ? e.checked : e.value)));
      const initial = snap();
      const g = pushBackGuard({ isDirty: () => snap() !== initial, onLeave: remove, discardBody: 'You have unsaved changes.' });
      close = () => requestBackGuardLeave();
      done = () => { if (currentBackGuard === g) leaveBackGuardSilently(); else remove(); };
      o.addEventListener('click', (e) => { if (e.target === o) close(); });
    }
    return { o, close, done, err: (m) => { o.querySelector('#pfErr').textContent = m || ''; }, q: (s) => o.querySelector(s) };
  }
  // Ownership moves only here (super_admin). The server checks the target is an active Manager of THIS restaurant and audits OWNER_TRANSFERRED.
  async function actTransfer(id, reload) {
    let r; try { r = await pf('GET', `/restaurants/${id}/managers`); } catch (e) { toast(e.message, true); return; }
    const cands = (r.managers || []).filter(m => !m.isOwner);
    if (!cands.length) { toast('There is no other active Manager in this restaurant to hand ownership to.', true); return; }
    const m = modal('Transfer ownership', `<p class="pf-muted">The owner is the only person who can contact platform support, and nobody else in the restaurant can edit, demote or remove them. Choose an active Manager to become the owner. Nobody is signed out.</p>
      <label class="field-label" for="trTo">New owner</label>
      <select class="field-select" id="trTo">${cands.map(c => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(c.username)})</option>`).join('')}</select>
      <div class="field-help pf-warnbox">The previous owner becomes an ordinary Manager and loses access to platform support.</div>`,
      '<button class="btn btn-ghost" id="trNo" type="button">Cancel</button><button class="btn btn-gold" id="trGo" type="button">Transfer ownership</button>');
    m.q('#trNo').addEventListener('click', m.close);
    m.q('#trGo').addEventListener('click', async () => {
      const b = m.q('#trGo'); b.disabled = true; m.err('');
      try { await pf('POST', `/restaurants/${id}/transfer-ownership`, { userId: m.q('#trTo').value }); m.done(); toast('Ownership transferred.'); reload(); }
      catch (x) { m.err(x.message || 'Could not transfer ownership.'); b.disabled = false; }
    });
  }
  function showPin(title, username, pin) {
    const m = modal(title, `<p>Username: <b>${esc(username)}</b></p><p>Temporary PIN: <b class="pf-pin" id="pfPinVal">${esc(pin)}</b></p>
      <div class="field-help pf-warnbox">Shown only once and not stored. Give it to the owner; they must choose a new PIN when they sign in.</div>`,
      '<button class="btn btn-ghost" id="pfCopy" type="button">Copy PIN</button><button class="btn btn-gold" id="pfOk" type="button">Done</button>', { noEsc: true });
    m.q('#pfOk').addEventListener('click', m.close);
    m.q('#pfCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(pin); toast('PIN copied.'); } catch (e) { toast('Could not copy. Select the PIN and copy it.', true); } });
  }

  let presetCache = [];
  async function loadPresets() { presetCache = (await pf('GET', '/country-presets')).presets; return presetCache; }
  const presetOptions = (sel) => '<option value="">No country</option>' + presetCache.map(p => `<option value="${esc(p.code)}"${sel === p.code ? ' selected' : ''}>${esc(p.name)}</option>`).join('');

  async function openCreate() {
    await loadPresets();
    const m = modal('New restaurant', `
      <label class="field-label" for="nName">Restaurant name</label><input class="field-input" id="nName" maxlength="80" autocomplete="off">
      <label class="field-label" for="nDisp">Display name (shown everywhere, optional)</label><input class="field-input" id="nDisp" maxlength="80" autocomplete="off">
      <label class="field-label" for="nCountry">Country</label><select class="field-select" id="nCountry">${presetOptions('')}</select>
      <label class="field-label" for="nTz">Timezone</label><input class="field-input" id="nTz" placeholder="From the country" autocomplete="off">
      <label class="field-label" for="nCur">Currency</label><input class="field-input" id="nCur" maxlength="8" placeholder="From the country" autocomplete="off">
      <label class="field-label" for="nPos">POS type</label><input class="field-input" id="nPos" maxlength="40" autocomplete="off">
      <label class="field-label" for="nOwner">Owner name</label><input class="field-input" id="nOwner" maxlength="60" autocomplete="off">
      <label class="field-label" for="nUser">Owner username (optional)</label><input class="field-input" id="nUser" maxlength="60" placeholder="name@code, made for you if empty" autocomplete="off" autocapitalize="off">`,
      '<button class="btn btn-ghost" id="nCancel" type="button">Cancel</button><button class="btn btn-gold" id="nSave" type="button">Create</button>', { guard: true });
    m.q('#nCancel').addEventListener('click', m.close);
    m.q('#nCountry').addEventListener('change', (e) => {
      const p = presetCache.find(x => x.code === e.target.value);
      if (p) { m.q('#nTz').value = p.timezone; m.q('#nCur').value = p.currency || ''; }
    });
    m.q('#nSave').addEventListener('click', async () => {
      const b = { name: m.q('#nName').value, displayName: m.q('#nDisp').value, country: m.q('#nCountry').value || null, timezone: m.q('#nTz').value, currency: m.q('#nCur').value, posType: m.q('#nPos').value, ownerName: m.q('#nOwner').value, ownerUsername: m.q('#nUser').value };
      m.q('#nSave').disabled = true;
      try { const r = await pf('POST', '/restaurants', b); m.done(); await loadNames(); go('restaurants'); showPin('Restaurant created', r.restaurant.username, r.restaurant.temporaryPin); }
      catch (e) { m.err(e.message); m.q('#nSave').disabled = false; }
    });
  }

  async function openEdit(d, done) {
    await loadPresets();
    const m = modal('Edit profile', `
      <label class="field-label" for="eName">Restaurant name (internal)</label><input class="field-input" id="eName" maxlength="80" value="${esc(d.name)}">
      <label class="field-label" for="eDisp">Display name (shown everywhere)</label><input class="field-input" id="eDisp" maxlength="80" value="${esc(d.displayName || d.name)}">
      <label class="field-label" for="eCountry">Country</label><select class="field-select" id="eCountry">${presetOptions(d.country)}</select>
      <label class="field-label" for="eTz">Timezone</label><input class="field-input" id="eTz" value="${esc(d.timezone || '')}" autocomplete="off">
      <label class="field-label" for="eCur">Currency</label><input class="field-input" id="eCur" maxlength="3" value="${esc(d.currency || '')}" autocomplete="off" autocapitalize="characters">
      <div class="field-help">Changing it later is allowed for platform admins only. Existing costs and prices will be shown in the new currency without conversion.</div>
      <label class="field-label" for="ePos">POS type</label><input class="field-input" id="ePos" maxlength="40" value="${esc(d.posType || '')}" autocomplete="off">
      ${d.status === 'suspended' ? '' : `<label class="field-label" for="eStatus">Status</label><select class="field-select" id="eStatus"><option value="active"${d.status === 'active' ? ' selected' : ''}>active</option><option value="trial"${d.status === 'trial' ? ' selected' : ''}>trial</option></select>`}
      <label class="field-label" for="eNote">Internal note</label><textarea class="field-input" id="eNote" rows="3" maxlength="2000">${esc(d.internalNote || '')}</textarea>`,
      '<button class="btn btn-ghost" id="eCancel" type="button">Cancel</button><button class="btn btn-gold" id="eSave" type="button">Save</button>', { guard: true });
    m.q('#eCancel').addEventListener('click', m.close);
    m.q('#eCountry').addEventListener('change', (e) => { const p = presetCache.find(x => x.code === e.target.value); if (p) { m.q('#eTz').value = p.timezone; m.q('#eCur').value = p.currency || ''; } });
    m.q('#eSave').addEventListener('click', async () => {
      const b = { name: m.q('#eName').value, displayName: m.q('#eDisp').value, country: m.q('#eCountry').value || null, timezone: m.q('#eTz').value, currency: m.q('#eCur').value, posType: m.q('#ePos').value, internalNote: m.q('#eNote').value };
      const st = m.q('#eStatus'); if (st) b.status = st.value;
      const save = async (confirmed) => {
        if (confirmed) b.confirmCurrencyChange = true;
        m.q('#eSave').disabled = true;
        try { await pf('PATCH', '/restaurants/' + d.id, b); m.done(); await loadNames(); toast('Saved.'); done(); }
        catch (e) { m.err(e.message); m.q('#eSave').disabled = false; }
      };
      const was = String(d.currency || '').toUpperCase(), now = String(b.currency || '').trim().toUpperCase();
      if (now !== was) openConfirm('Change the currency?', `<b>${esc(d.displayName || d.name)}</b>: ${esc(was || 'none')} to ${esc(now || 'none')}.<br>Existing costs and prices will be shown in the new currency without conversion.`, () => save(true), 'Change currency');
      else save(false);
    });
  }

  async function openPresets() {
    await loadPresets();
    const draw = () => {
      const rows = presetCache.map(p => `<tr class="pf-tr pf-click" data-c="${esc(p.code)}" tabindex="0"><td class="pf-name">${esc(p.name)}</td><td>${esc(p.code)}</td><td>${esc(p.timezone)}</td><td>${esc(p.currency || '-')}</td><td>${esc(p.dateFormat)}</td><td class="pf-num">${p.vatRates.length}</td></tr>`).join('');
      m.q('#pList').innerHTML = presetCache.length ? `<div class="pf-tablecard pf-only-desktop"><div class="pf-table-wrap"><table class="pf-table pf-compact"><thead><tr><th scope="col">Country</th><th scope="col">Code</th><th scope="col">Timezone</th><th scope="col">Currency</th><th scope="col">Date format</th><th scope="col" class="pf-num">VAT rates</th></tr></thead><tbody>${rows}</tbody></table></div></div>
        <div class="pf-list pf-only-phone">${presetCache.map(p => `<button class="pf-row" data-c="${esc(p.code)}" type="button"><strong>${esc(p.name)}</strong> <span class="pf-muted">${esc(p.code)} - ${esc(p.timezone)} - ${esc(p.currency || '')} - ${esc(p.dateFormat)} - ${p.vatRates.length} VAT rate${p.vatRates.length === 1 ? '' : 's'}</span></button>`).join('')}</div>`
        : emptyState('No country presets yet.', 'Add one so new restaurants get the right timezone and currency.');
      rowClicks(m.o, '[data-c]', (r) => editPreset(presetCache.find(p => p.code === r.dataset.c)));
      Pg.scan(m.q('#pList'));
    };
    const m = modal('Country presets', '<div class="pf-list" id="pList"></div>', '<button class="btn btn-ghost" id="pAdd" type="button">+ Add country</button><button class="btn btn-gold" id="pClose" type="button">Close</button>', { wide: true });
    m.q('#pClose').addEventListener('click', m.close);
    m.q('#pAdd').addEventListener('click', () => editPreset(null));
    draw();
    async function editPreset(p) {
      const e = modal(p ? 'Edit ' + p.name : 'New country', `
        <label class="field-label" for="cCode">Country code (2 letters)</label><input class="field-input" id="cCode" maxlength="2" value="${esc(p ? p.code : '')}" ${p ? 'disabled' : ''} autocapitalize="characters">
        <label class="field-label" for="cName">Name</label><input class="field-input" id="cName" maxlength="60" value="${esc(p ? p.name : '')}">
        <label class="field-label" for="cTz">Timezone</label><input class="field-input" id="cTz" value="${esc(p ? p.timezone : '')}" placeholder="Europe/Helsinki">
        <label class="field-label" for="cCur">Currency</label><input class="field-input" id="cCur" maxlength="8" value="${esc(p ? p.currency || '' : '')}">
        <label class="field-label" for="cDf">Date format</label><select class="field-select" id="cDf">${[['auto', 'Auto'], ['dmy', 'Day / Month / Year'], ['mdy', 'Month / Day / Year'], ['ymd', 'Year - Month - Day']].map(o => `<option value="${esc(o[0])}"${p && p.dateFormat === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
        <label class="field-label" for="cVat">VAT rates (one per line: name, percent)</label><textarea class="field-input" id="cVat" rows="4" placeholder="Standard, 25.5">${esc((p ? p.vatRates : []).map(v => v.name + ', ' + v.percent).join('\n'))}</textarea>`,
        (p ? '<button class="btn btn-danger" id="cDel" type="button">Delete</button>' : '') + '<button class="btn btn-ghost" id="cCancel" type="button">Cancel</button><button class="btn btn-gold" id="cSave" type="button">Save</button>');
      e.q('#cCancel').addEventListener('click', e.close);
      e.q('#cSave').addEventListener('click', async () => {
        const vat = e.q('#cVat').value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const i = l.lastIndexOf(','); return { name: l.slice(0, i).trim(), percent: Number(l.slice(i + 1)) }; });
        try { await pf('PUT', '/country-presets', { code: e.q('#cCode').value, name: e.q('#cName').value, timezone: e.q('#cTz').value, currency: e.q('#cCur').value, dateFormat: e.q('#cDf').value, vatRates: vat }); await loadPresets(); e.close(); draw(); }
        catch (x) { e.err(x.message); }
      });
      const del = e.q('#cDel');
      if (del) del.addEventListener('click', async () => { try { await pf('DELETE', '/country-presets/' + p.code); await loadPresets(); e.close(); draw(); } catch (x) { e.err(x.message); } });
    }
  }


  // ---------------- Dashboard ----------------
  let dashDays = 30;
  const ATTN = {
    errors: (n) => n + ' server error' + (n === 1 ? '' : 's') + ' in the last 24 hours',
    unmatched: (n) => n + ' unmatched or unresolved sales line' + (n === 1 ? '' : 's'),
    silent: (n) => 'No activity for ' + n + ' day' + (n === 1 ? '' : 's'),
    no_activity: () => 'No activity yet',
    never_counted: () => 'Stock has never been counted',
    stale_count: (n) => 'No stock count for ' + n + ' days',
    inactive: (n) => n + (n === 1 ? ' restaurant has' : ' restaurants have') + ' been inactive for 60 days or more',
    onboarding: (n) => n + (n === 1 ? ' registration is' : ' registrations are') + ' waiting for review',
    awaiting_reply: (n) => n + (n === 1 ? ' conversation is' : ' conversations are') + ' waiting for your reply'
  };
  const delta = (now, prev, unit) => {
    const diff = now - prev;
    if (diff === 0) return '<span class="pf-kpi-d pf-flat">no change</span>';
    const pct = prev > 0 && unit !== 'abs' ? Math.round((diff / prev) * 100) : null;
    const txt = pct != null ? (diff > 0 ? '+' : '') + pct + '%' : (diff > 0 ? '+' : '') + diff;
    return `<span class="pf-kpi-d ${diff > 0 ? 'pf-up' : 'pf-down'}">${diff > 0 ? '&#9650;' : '&#9660;'} ${txt}</span>`;
  };
  async function renderDashboard() {
    const [ser, ex, rl, biz] = await Promise.all([pf('GET', '/dashboard/series?days=' + dashDays), pf('GET', '/dashboard/extras'), pf('GET', '/restaurants'),
      has('finance.view') ? pf('GET', '/finance/summary-lite').catch(() => null) : Promise.resolve(null)]);
    const k = ex.kpis, last = (a, n) => a.slice(-n);
    const kpi = (title, now, prev, sparkSvg, unit) => `<div class="pf-kpi"><h2 class="pf-cardtitle">${esc(title)}</h2><div><span class="pf-kpi-n">${now}</span>${delta(now, prev, unit)}</div>${sparkSvg}</div>`;
    const kpis = `<div class="pf-kpis">
      ${kpi('Active restaurants', k.activeRestaurants.value, k.activeRestaurants.previous, PfCharts.spark(ex.activeRestaurantsWeekly.values, { w: 120, h: 36, label: 'Active restaurants per week, last 8 weeks' }), 'abs')}
      ${kpi('Imports this week', k.imports.value, k.imports.previous, PfCharts.spark(last(ser.imports, 14), { w: 120, h: 36, label: 'Imports per day, last 14 days' }))}
      ${kpi('Counts this week', k.counts.value, k.counts.previous, PfCharts.spark(last(ser.counts, 14), { w: 120, h: 36, label: 'Counts per day, last 14 days' }))}</div>`;
    const items = ex.needsAttention;
    const attnRow = (i) => `<li><span class="pf-dot pf-dot-${i.severity === 'red' ? 'red' : i.severity === 'amber' ? 'amber' : 'grey'}"></span><span>${esc(ATTN[i.type](i.count))}</span><button class="pf-link" type="button" data-attn="${esc(i.type)}" data-r="${i.restaurantId}">Open</button><span class="pf-attn-r">${esc(i.restaurantName)}</span></li>`;
    const attnBody = items.length ? `<ul class="pf-attn" id="pfAttn">${items.slice(0, 6).map(attnRow).join('')}</ul>`
      : `<div class="pf-allclear">${ic('check')}<span>All clear</span></div><div class="pf-muted" style="padding-bottom:10px;">No restaurant needs attention right now.</div>`;
    const attn = card('Needs attention', attnBody, items.length > 6 ? `<button class="pf-link" id="pfAttnAll" type="button">View all (${items.length}) &rarr;</button>` : '', 'warn');
    const rests = rl.restaurants;
    const restBody = rests.length ? rests.slice(0, 8).map(r => `<button class="pf-rest-row" type="button" data-open="${r.id}"><span class="pf-name">${esc(r.displayName)}</span><span class="pf-row-top">${dot(r.dot, r.reason)}${statusPill(r.status)}</span>${PfCharts.miniBars(r.activity, { w: 84, h: 26, label: 'Imports and counts per day, last 14 days' })}</button>`).join('')
      : emptyState('No restaurants yet.', 'Create the first restaurant to start.', has('restaurants.manage') ? '<button class="btn btn-gold btn-small" id="pfDashNew" type="button">+ New restaurant</button>' : '');
    const restCard = card('Restaurants', restBody, rests.length > 8 ? '<button class="pf-link" id="pfRestAll" type="button">View all &rarr;</button>' : '', 'rest');
    // "Business" summary: only for admins with finance.view (the endpoint refuses everyone else). Sits above Restaurants, beside Needs attention.
    let bizCard = '';
    if (biz && biz.ok !== false) {
      CUR = biz.currency;
      const bt = (t, v, cls) => `<div class="pf-biz-t${cls ? ' ' + cls : ''}"><span class="pf-biz-l">${esc(t)}</span><span class="pf-biz-v">${esc(eur(v))}</span></div>`;
      bizCard = card('Business', `<div class="pf-biz"><div class="pf-biz-grid">${bt('MRR', biz.mrrCents)}${bt('Collected this month', biz.collectedCents)}${bt('Outstanding', biz.outstandingCents)}${bt('Net margin', biz.marginCents, biz.marginCents < 0 ? 'pf-neg' : '')}</div>
        <div class="pf-biz-spark">${PfCharts.spark(biz.series.collectedCents, { w: 140, h: 36, label: 'Collected per month, last 6 months' })}<span class="pf-muted">Collected, last 6 months</span></div></div>`,
        '<button class="pf-link" id="pfBizOpen" type="button">Open Finance &rarr;</button>', 'trend');
    }
    const cs = ex.conversationsByStatus, csSeg = [
      { name: 'Open', value: cs.open + cs.in_progress, cls: 'pf-c-low' }, { name: 'Waiting', value: cs.waiting, cls: 'pf-c-blue' }, { name: 'Resolved', value: cs.resolved + cs.closed, cls: 'pf-c-good' }];
    const donutCard = card('Conversations by status', `<div class="pf-donutrow">${PfCharts.donut(csSeg, { centreLabel: 'Total', size: 112 })}<ul class="pf-donutlegend">${csSeg.map(x => `<li><span class="pf-sw pf-c-${x.cls.slice(5)}"></span>${esc(x.name)}<b>${esc(x.value)}</b></li>`).join('')}</ul></div>`);
    const errTotal = last(ser.errors, 7).reduce((a, b) => a + b, 0);
    main().innerHTML = pagehead('Dashboard', new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })) + kpis +
      `<div class="pf-grid-21">${attn}<div class="pf-stack">${bizCard}${restCard}</div></div>
       <div class="pf-grid-3">
         ${card('Activity, last ' + dashDays + ' days', '<div class="pf-chartbox" id="pfActChart"></div>', seg('pfPeriod', [[7, '7D'], [30, '30D'], [90, '90D']], dashDays), 'trend')}
         ${card('Errors per day', `<p class="pf-muted" style="margin:10px 0 0;">${errTotal} error${errTotal === 1 ? '' : 's'} this week</p><div class="pf-chartbox" id="pfErrChart"></div>`, '', 'warn')}
         ${donutCard}
       </div>`;
    PfCharts.mount(document.getElementById('pfActChart'), (w) => PfCharts.area({ labels: ser.labels, series: [{ name: 'Imports', values: ser.imports }, { name: 'Counts', values: ser.counts }], height: 210 }, w));
    PfCharts.mount(document.getElementById('pfErrChart'), (w) => PfCharts.bars({ labels: last(ser.labels, 7), values: last(ser.errors, 7), valueWord: 'error', title: 'Errors per day', cls: 'pf-bar-err', height: 170 }, w));
    document.querySelectorAll('#pfPeriod button').forEach(b => b.addEventListener('click', () => { dashDays = Number(b.dataset.v); go('dashboard'); }));
    const openAttn = (b) => { if (b.dataset.attn === 'inactive') { filt.status = 'inactive'; go('restaurants'); } else if (b.dataset.attn === 'onboarding') { obFilt.status = 'new'; go('onboarding'); } else if (b.dataset.attn === 'awaiting_reply') { cf.restaurantId = b.dataset.r; cf.status = 'active'; commTab = 'conversations'; go('communication'); } else go('restaurants', b.dataset.r); };
    const wireAttn = () => main().querySelectorAll('[data-attn]').forEach(b => b.addEventListener('click', () => openAttn(b)));
    wireAttn();
    const all = document.getElementById('pfAttnAll'); if (all) all.addEventListener('click', () => { document.getElementById('pfAttn').innerHTML = items.map(attnRow).join(''); all.remove(); wireAttn(); });
    const bo = document.getElementById('pfBizOpen'); if (bo) bo.addEventListener('click', () => { fm.tab = 'overview'; go('finance'); });
    const ra = document.getElementById('pfRestAll'); if (ra) ra.addEventListener('click', () => go('restaurants'));
    const dn2 = document.getElementById('pfDashNew'); if (dn2) dn2.addEventListener('click', () => go('restaurants'));
    main().querySelectorAll('.pf-rest-row[data-open]').forEach(b => b.addEventListener('click', () => go('restaurants', b.dataset.open)));
  }

  // ---------------- Health ----------------
  const openSet = new Set();
  async function renderHealth() {
    const [d, rl] = await Promise.all([pf('GET', '/health'), pf('GET', '/restaurants')]);
    const act = new Map(rl.restaurants.map(r => [r.id, r.activity]));
    const cols = 11;
    const rows = d.restaurants.map(r => { const q = r.cards.dataQuality, a = r.cards.activity, open = openSet.has(r.id);
      return `<tr class="pf-tr pf-click" data-hid="${r.id}" tabindex="0" aria-expanded="${open}"><td>${dot(r.dot, r.reason)}</td>
        <td class="pf-name"><span class="pf-chev${open ? ' open' : ''}" aria-hidden="true">${ic('chev')}</span>${esc(r.name)}</td><td>${statusPill(r.status)}</td>
        <td class="pf-why">${esc(r.reasons.join('; '))}</td><td class="pf-t-hide-md">${esc(rel(a.lastActivity))}</td><td class="pf-num pf-t-hide-md">${a.importsLast7Days}</td><td class="pf-num pf-t-hide-md">${a.countsLast7Days}</td>
        <td class="pf-num pf-t-hide-md">${q.unmatchedSalesLines + q.unresolvedSalesLines}</td><td class="pf-num pf-t-hide-md">${q.itemsBelowZero}</td><td class="pf-num pf-t-hide-md">${r.cards.errors.serverErrors24Hours}</td>
        <td>${PfCharts.spark(act.get(r.id), { w: 90, h: 26, label: 'Imports and counts per day, last 14 days' })}</td></tr>
        <tr class="pf-expand" ${open ? '' : 'hidden'}><td colspan="${cols}"><div class="pf-expand-grid">${healthCards(r.cards)}</div><button class="btn pf-btn-ghost btn-small" data-det="${r.id}" type="button">Open restaurant</button></td></tr>`; }).join('');
    main().innerHTML = heading('Health', 'Worst first. Imports and counts are for the last 7 days, errors for the last 24 hours. Select a row for the details.') +
      (d.restaurants.length ? `<div class="pf-tablecard pf-only-desktop"><div class="pf-table-wrap"><table class="pf-table pf-health"><thead><tr><th scope="col">Health</th><th scope="col">Restaurant</th><th scope="col">Status</th><th scope="col">Why</th><th scope="col" class="pf-t-hide-md">Last activity</th><th scope="col" class="pf-num pf-t-hide-md">Imports</th><th scope="col" class="pf-num pf-t-hide-md">Counts</th><th scope="col" class="pf-num pf-t-hide-md">Unmatched</th><th scope="col" class="pf-num pf-t-hide-md">Below 0</th><th scope="col" class="pf-num pf-t-hide-md">Errors</th><th scope="col">14 days</th></tr></thead><tbody>${rows}</tbody></table></div></div>` : '') +
      `<div class="pf-list pf-only-phone">${d.restaurants.map(r => `<div class="pf-row pf-dotwrap" style="cursor:default;" data-hid2="${r.id}">
        <div class="pf-row-top">${dotBtn(r.dot, r.reasons)}<button class="pf-namebtn" type="button" data-hopen="${r.id}">${esc(r.name)}</button>${statusPill(r.status)}</div>
        <div class="pf-muted">${esc(r.reason)}</div><div class="pf-hcards hidden"></div></div>`).join('')}</div>${d.restaurants.length ? '' : emptyBox('No restaurants yet.', 'Create the first one from the Restaurants page.')}`;
    wireDots(main());
    const toggle = (tr) => { const id = tr.dataset.hid, ex = tr.nextElementSibling; const open = ex.hidden; ex.hidden = !open; tr.setAttribute('aria-expanded', String(open)); tr.querySelector('.pf-chev').classList.toggle('open', open); if (open) openSet.add(id); else openSet.delete(id); };
    rowClicks(main(), 'tr[data-hid]', toggle);
    main().querySelectorAll('[data-det]').forEach(b => b.addEventListener('click', () => go('restaurants', b.dataset.det)));
    main().querySelectorAll('[data-hopen]').forEach(b => b.addEventListener('click', () => {
      const r = d.restaurants.find(x => x.id === b.dataset.hopen); const box = b.closest('.pf-row').querySelector('.pf-hcards');
      if (box.classList.contains('hidden')) { box.innerHTML = healthCards(r.cards) + `<button class="btn btn-ghost btn-small" data-det2="${r.id}" type="button">Open restaurant</button>`; box.classList.remove('hidden'); box.querySelector('[data-det2]').addEventListener('click', () => go('restaurants', r.id)); }
      else box.classList.add('hidden');
    }));
  }

  // ---------------- Errors ----------------
  const ef = { restaurantId: '', route: '', status: '', from: '', to: '', preset: '', group: true };
  async function renderErrors() {
    const qs = new URLSearchParams(); ['restaurantId', 'route', 'status', 'from', 'to'].forEach(k => { if (ef[k]) qs.set(k, ef[k]); }); if (!ef.group) qs.set('group', '0');
    const days = ef.preset === '7' || ef.preset === 'today' ? 7 : 30;
    const [d, rs, sr] = await Promise.all([pf('GET', '/errors?' + qs), pf('GET', '/restaurants'), pf('GET', '/errors/series?days=' + days)]);
    const rname = (x) => dn(null, x.restaurant) || 'No restaurant';
    const rows = d.errors.map(x => ef.group
      ? `<tr class="pf-tr pf-click" data-fp="${esc(x.fingerprint)}" tabindex="0"><td class="pf-name">${esc(x.method)} ${esc(x.route)}</td><td>${esc(x.message)}</td><td class="pf-num">${x.count}</td><td class="pf-num">${esc(x.restaurants)}</td><td>${esc(when(x.lastSeen))}</td></tr>`
      : `<tr class="pf-tr"><td>${esc(when(x.at))}</td><td>${esc(rname(x))}</td><td class="pf-name">${esc(x.method)} ${esc(x.route)}</td><td class="pf-num">${esc(x.status)}</td><td>${esc(x.message)}</td></tr>`).join('');
    main().innerHTML = heading('Errors', 'Server errors (5xx) only, kept for ' + d.keepDays + ' days. No request data is stored.') +
      card('Errors per day', `<p class="pf-muted" style="margin:10px 0 0;">${sr.total} error${sr.total === 1 ? '' : 's'} in the last ${days} days (UTC days)</p><div class="pf-chartbox" id="pfErrDay"></div>`, '', 'warn') + `
      <div class="pf-toolbar">
        <select class="field-select" id="eRest" aria-label="Restaurant"><option value="">All restaurants</option>${rs.restaurants.map(r => `<option value="${r.id}"${ef.restaurantId === r.id ? ' selected' : ''}>${esc(r.displayName || r.name)}</option>`).join('')}</select>
        <div class="pf-searchbox pf-sm">${ic('search')}<input class="field-input" id="eRoute" placeholder="Route contains" aria-label="Route contains" value="${esc(ef.route)}" autocomplete="off"></div>
        <select class="field-select" id="eStatus" aria-label="Status code"><option value="">Any status</option>${[500, 502, 503, 504].map(c => `<option${String(ef.status) === String(c) ? ' selected' : ''}>${c}</option>`).join('')}</select>
        ${rangeCtl('eRange', ef)}
        <label class="pf-check"><input type="checkbox" id="eGroup"${ef.group ? ' checked' : ''}> Group repeated errors</label>
      </div>
      ${d.errors.length ? tbl(ef.group ? ['Route', 'Message', 'Count', 'Restaurants', 'Last seen'] : ['When', 'Restaurant', 'Route', 'Status', 'Message'], rows) : ''}
      <div class="pf-list pf-only-phone">${d.errors.map(x => ef.group
        ? `<button class="pf-row" data-fp="${esc(x.fingerprint)}" type="button"><div class="pf-row-top"><strong>${esc(x.method)} ${esc(x.route)}</strong>${pill(x.count + ' x', 'gold')}</div>
            <div class="pf-muted" style="overflow-wrap:anywhere;">${esc(x.message)}</div><div class="pf-muted">${esc(x.restaurants)} restaurant${x.restaurants === 1 ? '' : 's'} - last ${esc(when(x.lastSeen))}</div></button>`
        : `<div class="pf-row" style="cursor:default;"><div class="pf-row-top"><strong>${esc(x.method)} ${esc(x.route)}</strong>${pill(x.status, 'zero')}</div>
            <div class="pf-muted" style="overflow-wrap:anywhere;">${esc(x.message)}</div><div class="pf-muted">${esc(rname(x))} - ${esc(when(x.at))}</div></div>`).join('')}</div>${d.errors.length ? '' : emptyBox('No errors in this period.', 'Server errors (5xx) appear here as they happen.')}`;
    PfCharts.mount(document.getElementById('pfErrDay'), (w) => PfCharts.bars({ labels: sr.labels, values: sr.values, valueWord: 'error', title: 'Errors per day', cls: 'pf-bar-err', height: 170 }, w));
    const bind = (id, k, ev) => document.getElementById(id).addEventListener(ev || 'change', (e) => { ef[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim(); go('errors'); });
    bind('eRest', 'restaurantId'); bind('eRoute', 'route'); bind('eStatus', 'status'); bind('eGroup', 'group'); wireRange('eRange', ef, () => go('errors'));
    rowClicks(main(), '[data-fp]', async (b) => {
      try {
        const o = (await pf('GET', '/errors/' + b.dataset.fp)).occurrences;
        const m = modal('Occurrences', `<div class="pf-list">${o.map(x => `<div class="pf-row" style="cursor:default;"><div class="pf-muted">${esc(dn(null, x.restaurant) || 'No restaurant')} - ${esc(when(x.at))} - ${esc(x.status)}</div><pre class="pf-stack">${esc(x.stack || x.message)}</pre></div>`).join('')}</div>`, '<button class="btn btn-gold" id="oClose" type="button">Close</button>');
        m.q('#oClose').addEventListener('click', m.close);
      } catch (e) { toast(e.message, true); }
    });
  }

  // ---------------- Audit log ----------------
  const af = { action: '', admin: '', from: '', to: '', preset: '' };
  async function renderAudit() {
    const qs = new URLSearchParams(); ['action', 'admin', 'from', 'to'].forEach(k => { if (af[k]) qs.set(k, af[k]); });
    const d = await pf('GET', '/audit?' + qs);
    const rname = (r) => dn(r.restaurant_id, r.restaurant_name);
    const chipFor = (c) => `<span class="pf-chip-sm" title="${esc(c)}">${esc(auditLabel(c))}</span>`;
    const det = (r) => r.details ? esc(JSON.stringify(r.details)) : '';
    const rows = d.rows.map(r => `<tr class="pf-tr"><td class="pf-nowrap">${esc(when(r.created_at))}</td><td>${esc(r.admin_username || 'system')}</td><td>${chipFor(r.action)}</td><td>${esc(rname(r) || '-')}</td><td class="pf-faint pf-details">${det(r)}</td></tr>`).join('');
    main().innerHTML = heading('Audit log', 'Every platform action. Nothing secret is stored here.') + `
      <div class="pf-toolbar">
        <select class="field-select" id="aAction" aria-label="Action"><option value="">All actions</option>${d.actions.map(a => `<option value="${esc(a)}"${af.action === a ? ' selected' : ''}>${esc(auditLabel(a))}</option>`).join('')}</select>
        <div class="pf-searchbox pf-sm">${ic('search')}<input class="field-input" id="aAdmin" placeholder="Admin" aria-label="Admin" value="${esc(af.admin)}" autocomplete="off"></div>
        ${rangeCtl('aRange', af)}
      </div>
      ${d.rows.length ? tbl(['When', 'Admin', 'Action', 'Restaurant', 'Details'], rows, 'pf-compact') : ''}
      <div class="pf-list pf-only-phone">${d.rows.map(r => `<div class="pf-row" style="cursor:default;"><div class="pf-row-top">${chipFor(r.action)}${rname(r) ? `<strong>${esc(rname(r))}</strong>` : ''}</div>
        <div class="pf-muted">${esc(when(r.created_at))} - ${esc(r.admin_username || 'system')}</div>${r.details ? `<div class="pf-faint" style="overflow-wrap:anywhere;">${det(r)}</div>` : ''}</div>`).join('')}</div>${d.rows.length ? '' : emptyBox('No entries match.', 'Try a wider date range or clear the action filter.')}`;
    const bind = (id, k, ev) => document.getElementById(id).addEventListener(ev || 'change', (e) => { af[k] = e.target.value.trim(); go('audit'); });
    bind('aAction', 'action'); bind('aAdmin', 'admin'); wireRange('aRange', af, () => go('audit'));
  }

  // ---------------- Communication ----------------
  let sock = null, sockLoading = null, openTicket = null, commTab = 'conversations';
  const cf = { status: 'active', department: '', restaurantId: '', search: '' };
  const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting', resolved: 'Resolved', closed: 'Closed' };
  function leaveLive() { openTicket = null; }
  function closeLive() { openTicket = null; setOnline(false); if (sock) { try { sock.disconnect(); } catch (e) { /* ignore */ } sock = null; } }
  function liveChange() { if (page !== 'communication' || commTab !== 'conversations') return; renderTicketList().catch(() => {}); if (openTicket) renderThread(openTicket, true).catch(() => {}); }
  async function refreshBadge() {
    if (!has('messages.use')) return;
    try {
      const r = await pf('GET', '/support/unread');
      root().querySelectorAll('[data-p="communication"]').forEach(b => {
        let badge = b.querySelector('.pf-badge');
        if (r.unread > 0) {
          if (!badge) { badge = document.createElement('span'); badge.className = 'pf-badge'; b.appendChild(badge); }
          badge.textContent = r.unread > 99 ? '99+' : String(r.unread);
          badge.setAttribute('aria-label', r.unread + ' unread');
        } else if (badge) badge.remove();
      });
      const mb = document.getElementById('pfMore');   // unread count hidden inside More: show a dot on the button instead
      if (mb) mb.classList.toggle('has-dot', r.unread > 0 && moreKeys.includes('communication'));
    } catch (e) { /* badge is optional */ }
  }
  function loadClient() {
    if (window.io) return Promise.resolve();
    if (sockLoading) return sockLoading;
    sockLoading = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = API_BASE.replace(/\/api\/?$/, '') + '/socket.io/socket.io.js';
      el.onload = resolve; el.onerror = () => { sockLoading = null; reject(new Error('live updates unavailable')); };
      document.head.appendChild(el);
    });
    return sockLoading;
  }
  async function connectLive() {
    try { await loadClient(); } catch (e) { return; }
    if (sock || !token) return;
    sock = window.io(API_BASE.replace(/\/api\/?$/, ''), { auth: { kind: 'platform' }, extraHeaders: { Authorization: 'Bearer ' + token }, reconnectionAttempts: 3 });
    sock.on('connect', () => setOnline(true)); sock.on('disconnect', () => setOnline(false)); sock.on('connect_error', () => setOnline(false));
    sock.on('ticket:changed', (d) => { refreshBadge(); liveChange(d); });
  }

  const DEPTS = ['technical', 'finance', 'general'];
  async function renderCommunication() {
    main().innerHTML = pagehead('Messages', null, `<span class="pf-online" id="pfOnline2" ${isOnline ? '' : 'hidden'}><i></i>You are online</span>`) + `
      <div class="pf-msgs" id="pfMsgs">
        <section class="pf-card pf-msglist" id="commList" aria-label="Conversations">
          <div class="pf-tabs" role="tablist"><button type="button" role="tab" id="cTabC" aria-selected="${commTab === 'conversations'}">Conversations</button><button type="button" role="tab" id="cTabA" aria-selected="${commTab === 'announcements'}">Announcements</button></div>
          <div id="commListBody"></div>
        </section>
        <section class="pf-card pf-msgthread" id="commBody" aria-live="polite"></section>
      </div>`;
    document.getElementById('cTabC').addEventListener('click', () => { commTab = 'conversations'; go('communication'); });
    document.getElementById('cTabA').addEventListener('click', () => { commTab = 'announcements'; wantTop(); go('communication'); });
    if (commTab === 'announcements') { openTicket = null; document.getElementById('pfMsgs').classList.add('pf-announce-mode'); return renderAnnouncements(); }
    placeholderThread();
    return renderTicketList();
  }
  const msgStats = { open: 0, waiting: 0 };
  const statsText = () => `${msgStats.open} open - ${msgStats.waiting} waiting`;
  const placeholderThread = () => {
    const b = document.getElementById('commBody'); if (!b) return;
    b.classList.add('pf-thread-empty');
    b.innerHTML = paneEmpty('chat', 'Select a conversation', 'Choose a conversation from the list to read it and reply. New messages from restaurants appear here live.', `<div class="pf-pane-stats" id="pfMsgStats">${esc(statsText())}</div>`);
  };

  async function renderTicketList() {
    const qs = new URLSearchParams(); Object.keys(cf).forEach(k => { if (cf[k]) qs.set(k, cf[k]); });
    const hasFilter = !!(qs.toString());
    const [d, rs, all] = await Promise.all([pf('GET', '/support/tickets?' + qs), pf('GET', '/restaurants'), hasFilter ? pf('GET', '/support/tickets') : null]);
    const body = document.getElementById('commListBody'); if (!body) return;
    const everyone = (all || d).tickets;
    msgStats.open = everyone.filter(t => t.status === 'open' || t.status === 'in_progress').length; msgStats.waiting = everyone.filter(t => t.status === 'waiting').length;
    const stEl = document.getElementById('pfMsgStats'); if (stEl) stEl.textContent = statsText();
    const hadFocus = document.activeElement && document.activeElement.id === 'cSearch';
    const sch = (v, label) => `<button class="pf-chip" type="button" data-cs="${v}" aria-pressed="${cf.status === v}">${esc(label)}</button>`;
    const row = (t) => `<button class="pf-conv-row" type="button" data-id="${t.id}"${openTicket === t.id ? ' aria-current="true"' : ''}>
        <span class="pf-conv-dot">${t.unread ? '<span class="sup-dot" aria-label="Unread"></span>' : ''}</span>
        <span class="pf-conv-main"><span class="pf-conv-top"><strong>${esc(dn(t.restaurantId, t.restaurant))}</strong><time class="pf-faint">${esc(rel(t.lastMessageAt))}</time></span>
          <span class="pf-conv-subj">${esc(t.subject)}</span>
          <span class="pf-conv-meta"><span class="pf-chip-sm">${esc(t.department)}</span>${pill(STATUS_LABEL[t.status], t.status === 'open' ? 'low' : t.status === 'resolved' || t.status === 'closed' ? 'good' : 'muted')}${t.priority !== 'normal' ? pill(t.priority, t.priority === 'urgent' || t.priority === 'high' ? 'zero' : 'muted') : ''}</span></span></button>`;
    body.innerHTML = `
      <div class="pf-searchbox">${ic('search')}<input class="field-input" id="cSearch" type="search" placeholder="Search conversations..." aria-label="Search conversations" value="${esc(cf.search)}" autocomplete="off"></div>
      <div class="pf-chips" role="group" aria-label="Status">${sch('active', 'Active')}${sch('waiting', 'Waiting')}${sch('resolved', 'Resolved')}${sch('', 'All')}</div>
      <div class="pf-msgfilters">
        <select class="field-select" id="cDept" aria-label="Department"><option value="">All departments</option>${DEPTS.map(x => `<option${cf.department === x ? ' selected' : ''}>${x}</option>`).join('')}</select>
        <select class="field-select" id="cRest" aria-label="Restaurant"><option value="">All restaurants</option>${rs.restaurants.map(r => `<option value="${r.id}"${cf.restaurantId === r.id ? ' selected' : ''}>${esc(r.displayName || r.name)}</option>`).join('')}</select>
      </div>
      <div class="pf-convs-list">${d.tickets.map(row).join('') || (everyone.length
        ? paneEmpty('search', 'No conversations match', 'Nothing fits the current search and filters.', '<button class="btn btn-ghost btn-small" id="cClear" type="button">Clear filters</button>')
        : paneEmpty('chat', 'No conversations yet', 'When a restaurant asks for help or sends feedback, it shows up here.'))}</div>
      ${d.tickets.length ? '<div class="pf-dc-foot"></div>' : ''}`;
    const clr = document.getElementById('cClear'); if (clr) clr.addEventListener('click', () => { cf.status = ''; cf.department = ''; cf.restaurantId = ''; cf.search = ''; renderTicketList().catch(() => {}); });
    if (d.tickets.length) { const list = body.querySelector('.pf-convs-list'); Pg.attach({ key: Pg.key('conv'), foot: body.querySelector('.pf-dc-foot'), view: list, fill: true, groups: () => [...list.querySelectorAll('.pf-conv-row')].map(e => [e]) }); }
    if (hadFocus) { const si = document.getElementById('cSearch'); si.focus(); si.setSelectionRange(si.value.length, si.value.length); }
    let timer = null; const sIn = document.getElementById('cSearch');
    sIn.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { cf.search = sIn.value.trim(); renderTicketList().catch(() => {}); }, 350); });
    body.querySelectorAll('[data-cs]').forEach(b => b.addEventListener('click', () => { cf.status = b.dataset.cs; renderTicketList().catch(() => {}); }));
    [['cDept', 'department'], ['cRest', 'restaurantId']].forEach(([id, k]) => document.getElementById(id).addEventListener('change', (e) => { cf[k] = e.target.value; renderTicketList().catch(() => {}); }));
    body.querySelectorAll('.pf-conv-row').forEach(b => b.addEventListener('click', () => renderThread(b.dataset.id)));
    connectLive();
    if (pendingThread) { const t0 = pendingThread; pendingThread = null; renderThread(t0).catch(e => toast(e.message, true)); }
  }

  let thCtl = null, thId = null, thUnbind = null;
  const thDestroy = () => { if (thCtl) { thCtl.destroy(); thCtl = null; } if (thUnbind) { thUnbind(); thUnbind = null; } };
  const TYPE_LABEL = { question: 'Question', problem: 'Problem', feedback: 'Feedback', account: 'Account or login', billing: 'Billing', export: 'Export' };
  const deviceLine = (c) => { if (!c) return ''; const dv = String(c.device || ''); const dev = /Mozilla|AppleWebKit|\//.test(dv) ? AccountDevice.label(dv) : dv; return [c.page ? 'Page: ' + c.page : '', dev, c.viewport || ''].filter(Boolean).join(' - '); };

  async function renderThread(id, quiet) {
    const r = await pf('GET', '/support/tickets/' + id);
    const t = r.ticket; openTicket = id;
    const body = document.getElementById('commBody'); if (!body) return;
    const rname = dn(t.restaurantId, t.restaurant);
    const mapMsg = (m) => m.from === 'internal_note' ? { id: m.id, note: true, body: m.body, at: m.at, name: m.author || '' }
      : m.from === 'admin' ? { id: m.id, mine: true, name: 'Support', userId: 'admin', body: m.body, at: m.at }
      : { id: m.id, mine: false, name: rname, userId: 'restaurant', body: m.body, at: m.at };
    document.querySelectorAll('.pf-conv-row').forEach(b => { if (b.dataset.id === id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    if (quiet && thCtl && thId === id && document.getElementById('pfThreadMount')) { thCtl.merge(r.messages.map(mapMsg)); refreshBadge(); return; }
    thDestroy();
    thId = id;
    const msgsEl = document.getElementById('pfMsgs'); msgsEl.classList.add('pf-has-thread'); body.classList.remove('pf-thread-empty');
    const ph = root().querySelector('.pf-phone-header'); if (ph) msgsEl.style.setProperty('--pf-mtop', Math.round(Math.max(0, ph.getBoundingClientRect().bottom)) + 'px');
    const sel = (idn, label, opts, cur) => `<label class="pf-sel"><span class="pf-sr">${esc(label)}</span><select class="field-select" id="${idn}" aria-label="${esc(label)}">${opts.map(o => `<option value="${esc(o[0])}"${String(cur || '') === String(o[0]) ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select></label>`;
    const ctx = deviceLine(t.context);
    body.innerHTML = `<div class="pf-thread-head pf-th-head">
        <button class="pf-link pf-thread-back" id="tBack" type="button">&larr; Conversations</button>
        <div class="pf-th-id">
          <span class="pf-av">${esc((rname || '?').charAt(0).toUpperCase())}</span>
          <div class="pf-th-main">
            <div class="pf-th-name"><h2 class="pf-cardtitle pf-thread-title">${esc(rname)}</h2><button class="pf-link" id="tDetails" type="button" aria-haspopup="dialog" aria-expanded="false">Restaurant details</button></div>
            <div class="pf-thread-subj">${esc(t.subject)}</div>
            <div class="pf-faint pf-thread-ctx">${esc(TYPE_LABEL[t.type] || t.type)}${ctx ? ' - ' + esc(ctx) : ''}</div>
          </div>
          ${pill(STATUS_LABEL[t.status], t.status === 'open' ? 'low' : t.status === 'resolved' || t.status === 'closed' ? 'good' : 'muted')}
        </div>
        <div class="pf-thread-ctl pf-toolbar">
          ${sel('tStatus', 'Status', Object.keys(STATUS_LABEL).map(k => [k, STATUS_LABEL[k]]), t.status)}
          ${sel('tPrio', 'Priority', ['low', 'normal', 'high', 'urgent'].map(k => [k, 'Priority: ' + k]), t.priority)}
          ${sel('tAssign', 'Assigned to', [['', 'Assignee: nobody']].concat((admins || []).map(a => [a.id, 'Assignee: ' + a.username])), t.assignedAdminId)}
          ${sel('tDept', 'Department (changing it escalates)', DEPTS.map(k => [k, k]), t.department)}
        </div></div>
      <div class="pf-th-mount" id="pfThreadMount"></div>
      <div class="pf-pop pf-details" id="pfDetails" hidden role="dialog" aria-label="Restaurant details"></div>`;
    thCtl = ChatThread.create({
      label: 'Conversation with ' + rname, placeholder: 'Type your message...', maxLength: 4000, empty: { title: 'No messages' },
      modes: [['reply', 'Reply'], ['note', 'Internal note']],
      modeHints: { reply: { placeholder: 'Type your message...', hint: 'The restaurant will see this reply.' }, note: { placeholder: 'Write an internal note...', hint: 'Only admins will see this note.' } },
      onSend: async (text, mode) => {
        await pf('POST', `/support/tickets/${id}/messages`, { text, internal: mode === 'note' });
        renderThread(id, true).catch(() => {}); renderTicketList().catch(() => {}); return true;
      },
      onSeen: () => { refreshBadge(); }
    });
    document.getElementById('pfThreadMount').appendChild(thCtl.root);
    thCtl.setMessages(r.messages.map(mapMsg), { hasMore: false });
    thUnbind = ChatThread.bindViewport(body);
    document.getElementById('tBack').addEventListener('click', () => { if (sock) sock.emit('ticket:leave', id); openTicket = null; thDestroy(); msgsEl.classList.remove('pf-has-thread'); placeholderThread(); document.querySelectorAll('.pf-conv-row').forEach(b => b.removeAttribute('aria-current')); renderTicketList().catch(() => {}); });
    const patch = (field, key) => document.getElementById(field).addEventListener('change', async (e) => {
      try { await pf('PATCH', '/support/tickets/' + id, { [key]: e.target.value || null }); toast('Saved.'); renderTicketList().catch(() => {}); renderThread(id).catch(() => {}); } catch (x) { toast(x.message, true); }
    });
    patch('tStatus', 'status'); patch('tDept', 'department'); patch('tPrio', 'priority'); patch('tAssign', 'assignedAdminId');
    const detBtn = document.getElementById('tDetails'), pop = document.getElementById('pfDetails');
    detBtn.addEventListener('click', async () => {
      if (Ov.isOpen()) { Ov.close(false); return; }
      pop.textContent = ''; const l = document.createElement('div'); l.className = 'pf-faint'; l.textContent = 'Loading'; pop.appendChild(l);
      Ov.open(detBtn, pop, { align: 'start', focus: 'none' });
      try { await fillDetails(pop, t.restaurantId, id); Ov.place(); } catch (x) { l.textContent = x.message || 'Could not load.'; }
    });
    if (sock) sock.emit('ticket:join', id, () => {});
    refreshBadge();
  }
  // "Restaurant details": counts, dates and statuses only. No sales, prices, recipes or staff personal data.
  async function fillDetails(pop, rid, currentTicket) {
    const [dd, tk] = await Promise.all([pf('GET', '/restaurants/' + rid), pf('GET', '/support/tickets?restaurantId=' + rid)]);
    const d = dd.restaurant;
    const kv = (k, v) => `<div class="pf-kv"><span>${esc(k)}</span><span>${esc(v == null || v === '' ? '-' : v)}</span></div>`;
    const prev = tk.tickets.filter(x => x.id !== currentTicket).slice(0, 6);
    pop.innerHTML = `<h3 class="pf-pop-t">${esc(d.displayName || d.name)}</h3>
      ${kv('Status', d.status)}${kv('Country and time zone', [d.country, d.timezone].filter(Boolean).join(' - '))}${kv('Member since', date(d.createdAt))}
      ${kv('Active users', d.activeUsers)}${kv('Owner', d.owner ? d.owner.roleLabel : '-')}${kv('Conversations', tk.tickets.length)}
      <div class="pf-pop-sub">Previous conversations</div>
      ${prev.length ? `<ul class="pf-prevlist">${prev.map(x => `<li><button class="pf-link" type="button" data-t="${esc(x.id)}">${esc(x.subject)}</button><span class="pf-faint">${esc(STATUS_LABEL[x.status] || x.status)} - ${esc(date(x.lastMessageAt))}</span></li>`).join('')}</ul>` : '<div class="pf-faint">None.</div>'}
      <div class="pf-pop-foot"><button class="pf-link" id="pfOpenRest" type="button">Open restaurant page</button></div>`;
    pop.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => { Ov.close(false); renderThread(b.dataset.t).catch(e => toast(e.message, true)); }));
    const o = pop.querySelector('#pfOpenRest'); if (o && has('restaurants.view')) o.addEventListener('click', () => { Ov.close(false); go('restaurants', rid); }); else if (o) o.remove();
  }
  let admins = [];
  async function loadAdmins() { try { admins = (await pf('GET', '/support/admins')).admins || []; } catch (e) { admins = []; } }

  async function renderAnnouncements() {
    const d = await pf('GET', '/announcements');
    const body = document.getElementById('commListBody'); if (!body) return;
    const now = Date.now();
    const stateOf = (a) => (!a.active || (a.endsAt && new Date(a.endsAt).getTime() <= now)) ? 'ended' : (new Date(a.startsAt).getTime() > now ? 'scheduled' : 'active');
    const item = (a) => { const st = stateOf(a); return `<div class="pf-row pf-annitem" style="cursor:default;" data-a="${a.id}">
        <div class="pf-row-top"><span class="pf-annmsg">${esc(a.message)}</span>
          ${st === 'ended' ? '' : `<span class="pf-menu-wrap"><button class="pf-kebab" type="button" aria-haspopup="true" aria-label="Actions for this announcement">&#8943;</button><div class="pf-menu" hidden role="menu"><button type="button" data-aend="${a.id}">End now</button><button type="button" class="pf-menu-danger" data-adel="${a.id}">Delete</button></div></span>`}
          ${st === 'ended' ? `<span class="pf-menu-wrap"><button class="pf-kebab" type="button" aria-haspopup="true" aria-label="Actions for this announcement">&#8943;</button><div class="pf-menu" hidden role="menu"><button type="button" class="pf-menu-danger" data-adel="${a.id}">Delete</button></div></span>` : ''}</div>
        <div class="pf-annmeta">${pill(a.level, a.level === 'warning' ? 'low' : 'muted')}${pill(st, st === 'active' ? 'good' : st === 'scheduled' ? 'low' : 'zero')}<span class="pf-muted">${esc(when(a.startsAt))} &rarr; ${a.endsAt ? esc(when(a.endsAt)) : 'no end date'}</span></div></div>`; };
    body.innerHTML = `<div class="pf-annwrap">
      <form class="pf-annform" id="aForm" autocomplete="off" novalidate>
        <h2 class="pf-cardtitle">New announcement</h2>
        <div class="pf-annfield"><label class="field-label" for="aMsg">Message</label>
          <textarea class="field-input" id="aMsg" rows="4" maxlength="300" placeholder="Shown as a banner in every restaurant"></textarea>
          <div class="pf-count"><span class="pf-faint">One banner shows at a time, the newest.</span><span id="aCount" class="pf-faint">0 / 300</span></div></div>
        <div class="pf-annrow">
          <div class="pf-annfield"><label class="field-label" for="aLevel">Level</label><select class="field-select" id="aLevel"><option value="info">Info</option><option value="warning">Warning</option></select></div>
          <div class="pf-annfield"><span class="field-label" id="aEndsLbl">Ends (optional)</span>
            <div class="pf-range pf-ends" id="aEndsBox"><button type="button" class="pf-range-btn" id="aEnds" aria-haspopup="true" aria-expanded="false" aria-labelledby="aEndsLbl aEndsText"><span id="aEndsText">No end date</span>${ic('cal')}</button>
              <div class="pf-pop" hidden role="dialog" aria-label="End date and time"><div class="pf-custom"><input class="field-input" type="date" id="aEndD" aria-label="End date"><input class="field-input" type="time" id="aEndT" aria-label="End time" value="23:59">
                <button type="button" class="btn btn-ghost btn-small" id="aEndClear">No end date</button><button type="button" class="btn btn-gold btn-small" id="aEndOk">Apply</button></div></div></div></div></div>
        <div class="field-help pf-err" id="aErr" role="alert"></div>
        <div class="pf-annactions"><button class="btn btn-gold" id="aSave" type="submit">Publish</button></div>
      </form>
      <div class="pf-annside">
        <div class="pf-eyebrow">How restaurants see it</div>
        <div class="announce announce-info pf-preview" id="aPrev" aria-live="polite"><span class="announce-text" id="aPrevText">Your message appears here.</span></div>
        <h2 class="pf-cardtitle pf-annlisth">Announcements</h2>
        <div class="pf-list pf-annlist" id="aList">${d.announcements.map(item).join('') || paneEmpty('mail', 'No announcements yet', 'Publish one and it appears as a banner in every restaurant.')}</div>
        ${d.announcements.length ? '<div class="pf-dc-foot" id="aFoot"></div>' : ''}
      </div></div>`;
    const msg = document.getElementById('aMsg'), lvl = document.getElementById('aLevel');
    const prev = () => { const el = document.getElementById('aPrev'); el.className = 'announce announce-' + lvl.value + ' pf-preview'; document.getElementById('aPrevText').textContent = msg.value.trim() || 'Your message appears here.'; document.getElementById('aCount').textContent = msg.value.length + ' / 300'; };
    msg.addEventListener('input', prev); lvl.addEventListener('change', prev);
    // One date control (same popover as the Audit and Errors filters): shows "No end date" or the chosen date and time.
    let ends = '';
    const box = document.getElementById('aEndsBox'), btn = document.getElementById('aEnds'), pop = box.querySelector('.pf-pop');
    const endsText = () => { document.getElementById('aEndsText').textContent = ends ? when(new Date(ends).toISOString()) : 'No end date'; };
    btn.addEventListener('click', (e) => { e.stopPropagation(); Ov.toggle(btn, pop, { align: 'start', focus: 'none' }); if (!pop.hidden) document.getElementById('aEndD').focus(); });
    btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); Ov.open(btn, pop, { align: 'start', focus: 'none' }); document.getElementById('aEndD').focus(); } });
    document.getElementById('aEndOk').addEventListener('click', () => { const dd = document.getElementById('aEndD').value, tt = document.getElementById('aEndT').value || '23:59'; ends = dd ? dd + 'T' + tt : ''; endsText(); Ov.close(true); });
    document.getElementById('aEndClear').addEventListener('click', () => { ends = ''; document.getElementById('aEndD').value = ''; endsText(); Ov.close(true); });
    document.getElementById('aForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const err = document.getElementById('aErr'); err.textContent = '';
      if (!msg.value.trim()) { err.textContent = 'Write the announcement text.'; return; }
      const sv = document.getElementById('aSave'); sv.disabled = true;
      try { await pf('POST', '/announcements', { message: msg.value, level: lvl.value, endsAt: ends ? new Date(ends).toISOString() : null }); toast('Published.'); renderAnnouncements(); }
      catch (x) { err.textContent = x.message; sv.disabled = false; }
    });
    wireKebabs(body);
    body.querySelectorAll('[data-aend]').forEach(b => b.addEventListener('click', async () => { closePops(); try { await pf('PATCH', '/announcements/' + b.dataset.aend, { endsAt: new Date().toISOString() }); toast('Ended.'); renderAnnouncements(); } catch (x) { toast(x.message, true); } }));
    body.querySelectorAll('[data-adel]').forEach(b => b.addEventListener('click', () => { closePops(); openConfirm('Delete this announcement?', 'It disappears for everyone.', async () => { try { await pf('DELETE', '/announcements/' + b.dataset.adel); renderAnnouncements(); } catch (x) { toast(x.message, true); } }, 'Delete', 'Keep'); }));
    if (d.announcements.length) { const list = document.getElementById('aList'); Pg.attach({ key: Pg.key('ann'), foot: document.getElementById('aFoot'), view: list, fill: true, groups: () => [...list.children].map(e => [e]) }); }
  }

  // ---------------- Settings: Admin team, My account, Platform ----------------
  const ROLE_LABEL = { super_admin: 'Super admin', support: 'Support', finance: 'Finance' };
  const ROLE_KIND = { super_admin: 'gold', support: 'good', finance: 'low' };
  const ROLE_TEXT = {
    super_admin: 'Everything: restaurants, messages, finance, audit log and settings, including adding admins.',
    support: 'Helps restaurants: dashboard, restaurants (view, reset owner PIN, unlock), messages, health and errors. No finance, audit or settings.',
    finance: 'Money only: invoices, fees and expenses, plus a read-only view of restaurants. No messages, errors or settings.'
  };
  let setTab = '';
  const STATE_KIND = { active: 'good', invited: 'low', disabled: 'zero' };
  async function renderSettings() {
    const tabs = [];
    if (has('settings.team')) tabs.push(['team', 'Admin team']);
    tabs.push(['account', 'My account']);
    if (has('settings.platform')) tabs.push(['platform', 'Platform']);
    if (!tabs.some(t => t[0] === setTab)) setTab = tabs[0][0];
    main().innerHTML = pagehead('Settings') + `<div class="pf-tabs pf-tabs-top" role="tablist" aria-label="Settings">${tabs.map(t => `<button type="button" role="tab" data-tab="${t[0]}" aria-selected="${setTab === t[0]}">${esc(t[1])}</button>`).join('')}</div><div id="pfSetBody"></div>`;
    main().querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { setTab = b.dataset.tab; wantTop(); go('settings'); }));
    const body = document.getElementById('pfSetBody');
    if (setTab === 'team') return renderTeam(body);
    if (setTab === 'account') return renderAccount(body);
    return renderPlatformTab(body);
  }

  async function renderTeam(body) {
    const d = await pf('GET', '/team');
    const me = d.you;
    const status = (r) => pill(r.status === 'invited' && r.expired ? 'Invite expired' : r.status.charAt(0).toUpperCase() + r.status.slice(1), r.expired ? 'zero' : STATE_KIND[r.status]);
    const menu = (r) => {
      const items = r.kind === 'invite'
        ? `<button type="button" data-ta="reissue" data-id="${r.id}">Re-issue invite</button><button type="button" class="pf-menu-danger" data-ta="cancel" data-id="${r.id}" data-name="${esc(r.username)}">Cancel invite</button>`
        : `${r.id !== me && r.twoFactor ? `<button type="button" class="pf-menu-danger" data-ta="reset2fa" data-id="${r.id}" data-name="${esc(r.username)}">Reset two-factor</button>` : ''}
           ${r.id === me ? '' : `<button type="button" data-ta="role" data-id="${r.id}" data-name="${esc(r.username)}" data-role="${esc(r.role)}">Change role</button>`}
           ${r.status === 'disabled' ? `<button type="button" data-ta="enable" data-id="${r.id}" data-name="${esc(r.username)}">Enable</button>` : `<button type="button" class="pf-menu-danger" data-ta="disable" data-id="${r.id}" data-name="${esc(r.username)}">Disable</button>`}`;
      return `<span class="pf-menu-wrap"><button class="pf-kebab" type="button" aria-haspopup="true" aria-label="Actions for ${esc(r.username)}">&#8943;</button><div class="pf-menu" hidden role="menu">${items}</div></span>`;
    };
    const last = (r) => r.kind === 'invite' ? (r.expired ? 'Expired ' : 'Expires ') + esc(when(r.expiresAt)) : esc(r.lastLoginAt ? when(r.lastLoginAt) : 'never');
    const rows = d.team.map(r => `<tr class="pf-tr"><td class="pf-name">${esc(r.username)}${r.id === me ? ' <span class="pf-faint">(you)</span>' : ''}${r.twoFactor ? ' <span class="pf-faint" title="Two-factor sign-in is on">2FA</span>' : ''}</td><td>${pill(ROLE_LABEL[r.role] || r.role, ROLE_KIND[r.role])}</td><td>${status(r)}</td><td>${last(r)}</td><td class="pf-num">${menu(r)}</td></tr>`).join('');
    body.innerHTML = `<div class="pf-toolbar"><div class="pf-grow"></div><button class="btn btn-gold btn-small" id="pfAddAdmin" type="button">+ Add admin</button></div>` +
      tbl(['Username', 'Role', 'Status', 'Last sign-in', ''], rows) +
      `<div class="pf-list pf-only-phone">${d.team.map(r => `<div class="pf-row" style="cursor:default;"><div class="pf-row-top"><strong>${esc(r.username)}${r.id === me ? ' (you)' : ''}</strong>${menu(r)}</div>
        <div class="pf-row-top">${pill(ROLE_LABEL[r.role] || r.role, ROLE_KIND[r.role])}${status(r)}</div><div class="pf-muted">${r.kind === 'invite' ? last(r) : 'Last sign-in: ' + last(r)}</div></div>`).join('')}</div>`;
    document.getElementById('pfAddAdmin').addEventListener('click', () => openAddAdmin());
    wireKebabs(body);
    const again = () => go('settings');
    body.querySelectorAll('[data-ta]').forEach(b => b.addEventListener('click', () => {
      closePops(); const a = b.dataset.ta, id = b.dataset.id, name = b.dataset.name;
      if (a === 'reissue') pf('POST', `/team/invites/${id}/reissue`).then(r => { showInvite(r, again); }).catch(e => toast(e.message, true));
      else if (a === 'cancel') openConfirm('Cancel this invitation?', `The link for <b>${esc(name)}</b> stops working.`, async () => { try { await pf('DELETE', '/team/invites/' + id); again(); } catch (e) { toast(e.message, true); } }, 'Cancel invite', 'Keep');
      else if (a === 'disable') openConfirm('Disable this admin?', `<b>${esc(name)}</b> is signed out at once and cannot sign in until enabled again.`, async () => { try { await pf('POST', `/team/admins/${id}/disable`); toast('Disabled.'); again(); } catch (e) { toast(e.message, true); } }, 'Disable');
      else if (a === 'enable') pf('POST', `/team/admins/${id}/enable`).then(() => { toast('Enabled.'); again(); }).catch(e => toast(e.message, true));
      else if (a === 'role') openChangeRole(id, name, b.dataset.role, again);
      else if (a === 'reset2fa') openConfirm('Reset two-factor sign-in?', `<b>${esc(name)}</b> is signed out and can sign in with just their password until they set up two-factor again. Do this only after you have checked it is really them.`, async () => { try { await pf('POST', `/team/admins/${id}/2fa/reset`); toast('Two-factor reset.'); again(); } catch (e) { toast(e.message, true); } }, 'Reset two-factor');
    }));
  }

  const roleRadios = (cur) => `<fieldset class="pf-roles"><legend class="field-label">Role</legend>${Object.keys(ROLE_LABEL).map(k => `<label class="pf-role"><input type="radio" name="role" value="${k}"${cur === k ? ' checked' : ''}><span><b>${ROLE_LABEL[k]}</b><small>${esc(ROLE_TEXT[k])}</small></span></label>`).join('')}</fieldset>`;
  function openAddAdmin() {
    const m = modal('Add admin', `<label class="field-label" for="aaName">Username</label><input class="field-input" id="aaName" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="40"><div class="field-help">3-40 characters: letters, digits, . _ - (no @).</div>${roleRadios('support')}`,
      '<button class="btn btn-ghost" id="aaCancel" type="button">Cancel</button><button class="btn btn-gold" id="aaSave" type="button">Create invite</button>', { guard: true });
    m.q('#aaCancel').addEventListener('click', m.close);
    m.q('#aaSave').addEventListener('click', async () => {
      const role = (m.q('input[name=role]:checked') || {}).value;
      const b = m.q('#aaSave'); b.disabled = true;
      try { const r = await pf('POST', '/team/invites', { username: m.q('#aaName').value.trim(), role }); m.done(); showInvite(r, () => go('settings')); }
      catch (e) { m.err(e.message); b.disabled = false; }
    });
  }
  function openChangeRole(id, name, cur, again) {
    const m = modal('Change role', `<p>Role for <b>${esc(name)}</b>. It applies on their next request.</p>${roleRadios(cur)}`, '<button class="btn btn-ghost" id="crCancel" type="button">Cancel</button><button class="btn btn-gold" id="crSave" type="button">Save</button>', { guard: true });
    m.q('#crCancel').addEventListener('click', m.close);
    m.q('#crSave').addEventListener('click', async () => {
      try { await pf('PATCH', '/team/admins/' + id, { role: (m.q('input[name=role]:checked') || {}).value }); m.done(); toast('Role changed.'); again(); } catch (e) { m.err(e.message); }
    });
  }
  // One-time reveal, same pattern as the owner PIN: shown once, never stored.
  function showInvite(r, after) {
    const url = r.inviteUrl || (location.origin + r.invitePath);
    const m = modal('Invitation for ' + r.invite.username, `<p>Role: <b>${esc(ROLE_LABEL[r.invite.role] || r.invite.role)}</b></p>
      <label class="field-label" for="pfInvUrl">Invitation link</label><input class="field-input pf-linkbox" id="pfInvUrl" readonly value="${esc(url)}">
      <p class="pf-muted">Expires ${esc(when(r.invite.expiresAt))} (48 hours).</p>
      <div class="field-help pf-warnbox">Shown once. Send it to the person yourself. It works once.</div>`,
      '<button class="btn btn-ghost" id="pfInvCopy" type="button">Copy link</button><button class="btn btn-gold" id="pfInvOk" type="button">Done</button>', { noEsc: true });
    m.q('#pfInvOk').addEventListener('click', () => { m.done(); if (after) after(); });
    m.q('#pfInvCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch (e) { m.q('#pfInvUrl').select(); toast('Press Ctrl+C to copy the selected link.', true); } });
    m.q('#pfInvUrl').addEventListener('focus', (e) => e.target.select());
  }

  function renderAccount(body) {
    body.innerHTML = `<div class="pf-grid-2">${card('My account', `<div class="pf-kv"><span>Username</span><span>${esc(admin.username)}</span></div><div class="pf-kv"><span>Role</span><span>${pill(ROLE_LABEL[admin.role] || admin.role, ROLE_KIND[admin.role])}</span></div>`)}
      ${card('Change password', `<form id="pfPwForm" autocomplete="off"><label class="field-label" for="pwCur">Current password</label><input class="field-input" id="pwCur" type="password" autocomplete="current-password">
        <label class="field-label" for="pwNew">New password</label><input class="field-input" id="pwNew" type="password" autocomplete="new-password"><div class="field-help" id="pwHint">At least 12 characters.</div>
        <label class="field-label" for="pwNew2">Repeat new password</label><input class="field-input" id="pwNew2" type="password" autocomplete="new-password">
        <div class="field-help pf-err" id="pwErr" role="alert"></div><button class="btn btn-gold" id="pwSave" type="submit">Change password</button>
        <p class="pf-muted">Your other sessions are signed out.</p></form>`)}
      ${card('Appearance', `<p class="pf-muted">Applies to this browser only.</p><div class="pf-theme-seg" role="group" aria-label="Theme"><button type="button" data-v="dark" aria-pressed="false">Dark</button><button type="button" data-v="light" aria-pressed="false">Light</button><button type="button" data-v="system" aria-pressed="false">Follow system</button></div>`)}
      ${card('Two-factor sign-in', '<div id="pf2fa" class="pf-muted">Loading...</div>')}</div>`;
    body.querySelectorAll('.pf-theme-seg [data-v]').forEach(b => b.addEventListener('click', () => themeSet(b.dataset.v))); themeApply();
    render2fa(document.getElementById('pf2fa'));
    const hint = () => { const v = document.getElementById('pwNew').value; document.getElementById('pwHint').textContent = v.length >= 12 ? 'Strength: ' + strength(v) : 'At least 12 characters (' + v.length + ' so far).'; };
    document.getElementById('pwNew').addEventListener('input', hint);
    document.getElementById('pfPwForm').addEventListener('submit', async (e) => {
      e.preventDefault(); const err = document.getElementById('pwErr'); err.textContent = '';
      const cur = document.getElementById('pwCur').value, n1 = document.getElementById('pwNew').value, n2 = document.getElementById('pwNew2').value;
      if (n1.length < 12) { err.textContent = 'The new password must be at least 12 characters.'; return; }
      if (n1 !== n2) { err.textContent = 'The two new passwords are not the same.'; return; }
      const b = document.getElementById('pwSave'); b.disabled = true;
      try { await pf('POST', '/account/password', { current: cur, next: n1 }); toast('Password changed.'); document.getElementById('pfPwForm').reset(); hint(); }
      catch (x) { err.textContent = x.message; }
      b.disabled = false;
    });
  }
  // ---- Two-factor sign-in (authenticator app + recovery codes). The key and the codes are shown once and never fetched again. ----
  async function render2fa(el) {
    let st; try { st = (await pf('GET', '/account/2fa')).twoFactor; } catch (e) { el.textContent = e.message; return; }
    const again = () => render2fa(el);
    if (!st.enabled) {
      el.innerHTML = `<p>${st.required ? '<b>Required:</b> you must set this up before using the console. ' : ''}Adds a 6-digit code from an authenticator app to your sign-in.</p>${st.available ? '' : '<div class="field-help pf-warnbox">Not available yet: the server owner has to set PLATFORM_2FA_KEY first.</div>'}<button class="btn btn-gold" id="tfSet" type="button"${st.available ? '' : ' disabled'}>Set up</button>`;
      el.querySelector('#tfSet').addEventListener('click', () => start2fa(again));
      return;
    }
    el.innerHTML = `<div class="pf-kv"><span>Status</span><span>${pill('On', 'good')}</span></div><div class="pf-kv"><span>Recovery codes left</span><span>${esc(st.recoveryCodesLeft)}</span></div>
      <div class="pf-row-top" style="gap:8px;margin-top:10px"><button class="btn btn-ghost" id="tfNew" type="button">New recovery codes</button>${st.required ? '' : '<button class="btn btn-ghost" id="tfOff" type="button">Turn off</button>'}</div>`;
    el.querySelector('#tfNew').addEventListener('click', () => confirm2fa('New recovery codes', 'The old codes stop working.', 'POST', '/account/2fa/recovery-codes', (r) => showRecovery(r.recoveryCodes, again)));
    const off = el.querySelector('#tfOff'); if (off) off.addEventListener('click', () => confirm2fa('Turn off two-factor', 'Your sign-in goes back to the password alone.', 'POST', '/account/2fa/disable', () => { toast('Two-factor turned off.'); again(); }));
  }
  function confirm2fa(title, text, method, path, ok) {
    const m = modal(title, `<p>${esc(text)}</p><label class="field-label" for="tfPw">Your password</label><input class="field-input" id="tfPw" type="password" autocomplete="current-password">
      <label class="field-label" for="tfCode">Authenticator code or a recovery code</label><input class="field-input" id="tfCode" type="text" autocomplete="one-time-code" maxlength="20">`,
      '<button class="btn btn-ghost" id="tfC" type="button">Cancel</button><button class="btn btn-gold" id="tfOk" type="button">Continue</button>');
    m.q('#tfC').addEventListener('click', m.close);
    m.q('#tfOk').addEventListener('click', async () => { try { const r = await pf(method, path, { password: m.q('#tfPw').value, code: m.q('#tfCode').value }); m.done(); ok(r); } catch (e) { m.err(e.message); } });
  }
  function start2fa(after) {
    const m = modal('Set up two-factor sign-in', `<p>Confirm it is you, then scan a QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Aegis...).</p>
      <label class="field-label" for="tfPw">Your password</label><input class="field-input" id="tfPw" type="password" autocomplete="current-password">`,
      '<button class="btn btn-ghost" id="tfC" type="button">Cancel</button><button class="btn btn-gold" id="tfOk" type="button">Continue</button>', { noEsc: true });
    m.q('#tfC').addEventListener('click', m.close);
    m.q('#tfOk').addEventListener('click', async () => {
      let b; try { b = await pf('POST', '/account/2fa/begin', { password: m.q('#tfPw').value }); } catch (e) { m.err(e.message); return; }
      m.done();
      const key = String(b.secret).replace(/(.{4})/g, '$1 ').trim();
      const m2 = modal('Scan this code', `<div style="text-align:center"><img alt="QR code for your authenticator app" width="220" height="220" src="${esc(b.qr)}" style="background:#fff;padding:8px;border-radius:8px"></div>
        <p class="pf-muted">Cannot scan? Enter this key by hand (time-based, 6 digits):</p><input class="field-input pf-linkbox" readonly value="${esc(key)}" aria-label="Manual setup key">
        <div class="field-help pf-warnbox">Shown once. It is not stored where you can read it again.</div>
        <label class="field-label" for="tfCode">Then type the 6-digit code the app shows</label><input class="field-input" id="tfCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="8">`,
        '<button class="btn btn-ghost" id="tfC2" type="button">Cancel</button><button class="btn btn-gold" id="tfOk2" type="button">Turn on</button>', { noEsc: true });
      m2.q('#tfC2').addEventListener('click', () => { m2.done(); after(); });
      m2.q('#tfOk2').addEventListener('click', async () => { try { const r = await pf('POST', '/account/2fa/enable', { code: m2.q('#tfCode').value }); m2.done(); showRecovery(r.recoveryCodes, after); } catch (e) { m2.err(e.message); } });
    });
  }
  function showRecovery(codes, after) {
    const m = modal('Your recovery codes', `<p>Keep these somewhere safe (a password manager or a printout). Each works <b>once</b> if you lose your phone.</p>
      <pre class="pf-linkbox" style="white-space:pre-wrap;user-select:all" id="tfCodes">${esc(codes.join('\n'))}</pre><div class="field-help pf-warnbox">Shown once. They cannot be shown again; you can make a new set in My account.</div>`,
      '<button class="btn btn-ghost" id="tfCp" type="button">Copy</button><button class="btn btn-gold" id="tfDone" type="button">I have saved them</button>', { noEsc: true });
    m.q('#tfCp').addEventListener('click', async () => { try { await navigator.clipboard.writeText(codes.join('\n')); toast('Copied.'); } catch (e) { toast('Select the codes and press Ctrl+C.', true); } });
    m.q('#tfDone').addEventListener('click', () => { m.done(); toast('Two-factor sign-in is on.'); after(); });
  }
  const strength = (v) => { let k = 0; if (v.length >= 16) k++; if (/[a-z]/.test(v) && /[A-Z]/.test(v)) k++; if (/\d/.test(v)) k++; if (/[^A-Za-z0-9]/.test(v)) k++; if (/\s/.test(v) && v.length >= 16) k++; return k >= 3 ? 'strong' : k >= 1 ? 'good' : 'ok, longer is better'; };

  async function renderPlatformTab(body) {
    const [info, pr] = await Promise.all([pf('GET', '/platform-info'), pf('GET', '/country-presets')]);
    const rows = pr.presets.map(p => `<div class="pf-kv"><span>${esc(p.name)} <span class="pf-faint">${esc(p.code)}</span></span><span>${esc(p.timezone)}${p.currency ? ' - ' + esc(p.currency) : ''}</span></div>`).join('');
    body.innerHTML = `<div class="pf-grid-2">${card('Country presets', (rows || '<p class="pf-muted">No presets yet.</p>') + '<div style="margin-top:14px;"><button class="btn btn-ghost btn-small" id="pfPresets" type="button">Manage country presets</button></div>')}
      ${card('Platform', `<div class="pf-kv"><span>Finance currency</span><span>${esc(info.finance.currency)}</span></div><div class="pf-kv"><span>Invitation links expire after</span><span>${info.inviteHours} hours</span></div>
        <div class="pf-kv"><span>Invitation link base</span><span>${info.frontendUrlSet ? 'FRONTEND_URL' : 'the address you are using'}</span></div><p class="pf-muted">Read-only. These are set in code and environment variables.</p>`)}</div>`;
    document.getElementById('pfPresets').addEventListener('click', openPresets);
  }

  // ---------------- Invite page (?invite=<token>) ----------------
  // Shown only when the server has the platform admin switched on (the lookup answers 404 otherwise: normal login stays).
  async function initInvite() {
    let inv = null;
    try { inv = new URLSearchParams(location.search).get('invite'); } catch (e) { return; }
    if (!inv) return;
    try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* ignore */ }   // token leaves the address bar
    const pub = async (path, body) => { const r = await fetch(API_BASE + '/platform-invite' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); let d = null; try { d = await r.json(); } catch (e) { /* ignore */ } return { status: r.status, d }; };
    let look;
    try { look = await pub('/lookup', { token: inv }); } catch (e) { return; }
    if (look.status === 404 || look.status === 429 && !look.d) return;
    const el = document.createElement('div');
    el.className = 'pf-invite'; el.setAttribute('role', 'main');
    document.body.appendChild(el);
    const ready = () => document.getElementById('loadingScreen') && document.getElementById('loadingScreen').classList.add('fade-out');
    const logo = '<div class="auth-logo"><img src="assets/stock-logo.png" alt="Logo"></div><div class="auth-restaurant-name">Stock Counter</div>';
    const toLogin = () => { el.remove(); };
    if (!look.d || !look.d.ok) {
      el.innerHTML = `<div class="auth-login-wrapper"><div class="auth-glass-circle"><div class="auth-form">${logo}<div class="auth-subtitle">Invitation</div>
        <div class="auth-error" role="alert" style="min-height:0;margin-bottom:14px;">${esc((look.d && look.d.error) || 'This invitation link is not valid. Ask for a new one.')}</div><button class="auth-btn" id="pfInvBack" type="button">Go to sign in</button></div></div></div>`;
      document.getElementById('pfInvBack').addEventListener('click', toLogin); ready(); return;
    }
    el.innerHTML = `<div class="auth-login-wrapper"><div class="auth-glass-circle"><form class="auth-form" id="pfInvForm" autocomplete="off">${logo}<div class="auth-subtitle">Set your password</div>
      <div class="auth-input-group">${ic('user')}<input class="auth-input" id="pfInvUser" value="${esc(look.d.username)}" readonly aria-label="Username" autocomplete="username"></div>
      <div class="auth-input-group">${ic('lock')}<input class="auth-input" id="pfInvPw" type="password" placeholder="New password (12+ characters)" aria-label="New password" autocomplete="new-password"></div>
      <div class="auth-input-group">${ic('lock')}<input class="auth-input" id="pfInvPw2" type="password" placeholder="Repeat password" aria-label="Repeat password" autocomplete="new-password"></div>
      <div class="pf-invite-hint" id="pfInvHint">At least 12 characters. A few random words work well.</div>
      <div class="auth-error" id="pfInvErr" role="alert"></div><button class="auth-btn" id="pfInvGo" type="submit">Create account</button></form></div></div>`;
    ready();
    const pw = document.getElementById('pfInvPw'), err = document.getElementById('pfInvErr');
    pw.focus();
    pw.addEventListener('input', () => { document.getElementById('pfInvHint').textContent = pw.value.length >= 12 ? 'Strength: ' + strength(pw.value) : 'At least 12 characters (' + pw.value.length + ' so far).'; });
    document.getElementById('pfInvForm').addEventListener('submit', async (e) => {
      e.preventDefault(); err.textContent = '';
      const a = pw.value, b = document.getElementById('pfInvPw2').value;
      if (a.length < 12) { err.textContent = 'The password must be at least 12 characters.'; return; }
      if (a !== b) { err.textContent = 'The two passwords are not the same.'; return; }
      const btn = document.getElementById('pfInvGo'); btn.disabled = true;
      try {
        const r = await pub('/accept', { token: inv, password: a });
        if (r.d && r.d.ok && r.d.token) { el.remove(); inv = null; start(r.d); return; }
        err.textContent = (r.d && r.d.error) || 'Something went wrong.';
      } catch (x) { err.textContent = 'Network error - unable to reach the server.'; }
      btn.disabled = false;
    });
  }

  // ---------------- entry ----------------
  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('.pf-themebtn'); if (b && admin) themeSet(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); });
  function start(r) {
    token = r.token; admin = r.admin; applyPerms();
    try { sessionStorage.setItem(KEY, token); } catch (e) { /* ignore */ }
    document.getElementById('authScreen').classList.add('hidden');
    document.getElementById('app').classList.add('hidden');
    document.getElementById('loadingScreen').classList.add('fade-out');
    root().classList.remove('hidden'); isolate(true); chromeColour(true);
    shell(); themeBegin();
    Promise.all([has('restaurants.view') ? loadNames().catch(() => {}) : null, has('messages.use') ? loadAdmins().catch(() => {}) : null]).then(async () => {
      let need = false; try { const me = await pf('GET', '/me'); need = !!(me.admin.twoFactor && me.admin.twoFactor.required && !me.admin.twoFactor.enabled); } catch (e) { /* signed out */ }
      if (need) { setTab = 'account'; go('settings'); toast('Set up two-factor sign-in to continue.'); return; }
      if (has('messages.use')) connectLive(); go(firstPage());
    });
  }
  window.PlatformAdmin = { start, go };
  initInvite();
})();
