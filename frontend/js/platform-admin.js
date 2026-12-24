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

  function signOut(msg) {
    token = null; admin = null;
    try { sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    root().classList.add('hidden'); root().innerHTML = '';
    if (typeof showLogin === 'function') showLogin();
    if (msg) document.getElementById('authError').textContent = msg;
  }

  const NAV = [
    ['dashboard', 'Home', '<path d="M3 12l9-9 9 9"/><path d="M5 10v10h14V10"/>'],
    ['restaurants', 'Restaurants', '<path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/>'],
    ['communication', 'Messages', '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'],
    ['health', 'Health', '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>'],
    ['errors', 'Errors', '<path d="M12 9v4M12 17h.01"/><circle cx="12" cy="12" r="9"/>'],
    ['audit', 'Audit', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>']
  ];

  const iconSvg = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  function shell() {
    // Phone (< 768 px): header + bottom bar. Desktop (>= 768 px): fixed left sidebar, header and bottom bar hidden by CSS.
    root().innerHTML = `
      <aside class="pf-sidebar" aria-label="Platform admin">
        <div class="pf-side-brand"><div class="brand-name">Stock Counter</div><span class="pf-label">Platform admin</span><div class="brand-sub">${esc(admin.username)}</div></div>
        <nav class="pf-side-nav" id="pfSide">${NAV.map(n => `<button class="pf-side-btn" data-p="${n[0]}" type="button">${iconSvg(n[2])}<span>${n[1]}</span></button>`).join('')}
          <!-- later: a "Finance" item goes here, or in a new .pf-side-group below -->
        </nav>
        <button class="pf-side-btn pf-logout" type="button" aria-label="Sign out">${iconSvg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>')}<span>Sign out</span></button>
      </aside>
      <div class="pf-body">
        <header class="app-header pf-phone-header"><div class="header-row">
          <div class="brand-block"><div class="brand-name">Stock Counter <span class="pf-label">Platform admin</span></div>
            <div class="brand-sub">${esc(admin.username)}</div></div>
          <button class="logout-btn pf-logout" title="Sign out" aria-label="Sign out">${iconSvg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>')}</button>
        </div></header>
        <div class="container pf-main" id="pfMain"></div>
      </div>
      <nav class="bottom-nav" id="pfNav">${NAV.map(n => `<button class="bottom-nav-btn" data-p="${n[0]}" type="button">${iconSvg(n[2])}<span>${n[1]}</span></button>`).join('')}</nav>`;
    root().querySelectorAll('.pf-logout').forEach(b => b.addEventListener('click', async () => { try { await pf('POST', '/logout', {}); } catch (e) { /* signed out anyway */ } signOut(); }));
    root().querySelectorAll('[data-p]').forEach(b => b.addEventListener('click', () => go(b.dataset.p)));
  }

  const PAGES = { dashboard: renderDashboard, restaurants: renderRestaurants, communication: renderCommunication, health: renderHealth, errors: renderErrors, audit: renderAudit };
  function go(p, arg) {
    page = p;
    if (p !== 'communication') leaveLive();
    refreshBadge();
    root().querySelectorAll('[data-p]').forEach(b => b.classList.toggle('active', b.dataset.p === p));
    main().innerHTML = '<div class="loading-spinner" style="margin:2rem auto;"></div>';
    (PAGES[p] || renderSoon)(arg).catch(e => { main().innerHTML = errorBox(e.message, () => go(p, arg)); wireRetry(); });
  }
  let retryFn = null;
  const errorBox = (m, fn) => { retryFn = fn; return `<div class="sales-state-box">${esc(m)} <button class="btn btn-ghost btn-small" id="pfRetry" type="button">Retry</button></div>`; };
  const wireRetry = () => { const b = document.getElementById('pfRetry'); if (b) b.addEventListener('click', () => retryFn && retryFn()); };
  // Page header: title (and small subtitle) on the left, actions in ONE row on the right (wrap on phones).
  const pagehead = (t, sub, actions) => `<div class="pf-pagehead"><div class="pf-pagehead-t"><h1 class="pf-h1">${esc(t)}</h1>${sub ? `<div class="wait-sub">${esc(sub)}</div>` : ''}</div>${actions ? `<div class="pf-headactions">${actions}</div>` : ''}</div>`;
  const heading = (t, sub) => pagehead(t, sub);
  // Desktop table (hidden on phones) next to the card list (hidden on desktop).
  const tbl = (cols, rows, cls) => `<div class="pf-table-wrap pf-only-desktop"><table class="pf-table ${cls || ''}"><thead><tr>${cols.map(c => `<th scope="col">${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const emptyBox = (m) => `<div class="sales-state-box">${esc(m)}</div>`;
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
  async function renderRestaurants(id) {
    if (id) return renderDetail(id);
    const qs = new URLSearchParams(); if (filt.search) qs.set('search', filt.search); if (filt.status) qs.set('status', filt.status);
    const d = await pf('GET', '/restaurants?' + qs);
    const rows = d.restaurants.map(r => `<tr class="pf-tr" data-id="${r.id}" tabindex="0">
        <td>${dot(r.dot, r.reason)}</td><td><strong>${esc(r.displayName)}</strong></td><td>${esc(r.country || '-')}</td><td><span class="status-chip">${esc(r.status)}</span></td>
        <td>${esc(date(r.lastActivity))}</td><td class="pf-num">${r.users}</td><td class="pf-num">${r.items}</td><td>${esc(date(r.lastImport))}</td><td>${esc(date(r.lastCount))}</td></tr>`).join('');
    main().innerHTML = pagehead('Restaurants', null,
        '<button class="btn btn-gold btn-small" id="pfNew" type="button">+ New restaurant</button><button class="btn btn-ghost btn-small" id="pfPresets" type="button">Country presets</button>') + `
      <div class="pf-toolbar filter-bar">
        <input class="field-input" id="pfSearch" type="search" placeholder="Search restaurants" aria-label="Search restaurants" value="${esc(filt.search)}" autocomplete="off">
        <select class="field-select" id="pfStatus" aria-label="Status"><option value="">All statuses</option>${['trial', 'active', 'suspended'].map(s => `<option value="${s}"${filt.status === s ? ' selected' : ''}>${s}</option>`).join('')}</select>
      </div>
      ${d.restaurants.length ? tbl(['Health', 'Name', 'Country', 'Status', 'Last activity', 'Users', 'Items', 'Last import', 'Last count'], rows) : ''}
      <div class="pf-list pf-only-phone">${d.restaurants.map(r => `
        <div class="wait-card pf-row pf-dotwrap" data-id="${r.id}">
          <div class="pf-row-top">${dotBtn(r.dot, r.reasons)}<button class="pf-namebtn" type="button" data-open="${r.id}">${esc(r.displayName)}</button><span class="status-chip">${esc(r.status)}</span></div>
          <div class="wait-sub">${esc([r.country, r.timezone].filter(Boolean).join(' - ') || 'No country set')}</div>
          <div class="wait-sub">Last activity ${esc(date(r.lastActivity))} - ${r.users} users - ${r.items} items</div>
          <div class="wait-sub">Last import ${esc(date(r.lastImport))} - last count ${esc(date(r.lastCount))}</div>
        </div>`).join('')}</div>${d.restaurants.length ? '' : emptyBox('No restaurants match.')}`;
    const s = document.getElementById('pfSearch'); let timer = null;
    s.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { filt.search = s.value.trim(); go('restaurants'); }, 350); });
    document.getElementById('pfStatus').addEventListener('change', (e) => { filt.status = e.target.value; go('restaurants'); });
    document.getElementById('pfNew').addEventListener('click', openCreate);
    document.getElementById('pfPresets').addEventListener('click', openPresets);
    rowClicks(main(), '[data-id]', (r) => go('restaurants', r.dataset.id));
    wireDots(main());
  }

  async function renderDetail(id) {
    const d = (await pf('GET', '/restaurants/' + id)).restaurant;
    const title = d.displayName || d.name;
    const kv = (k, v) => `<div class="pf-kv"><span class="wait-sub">${esc(k)}</span><span>${esc(v == null || v === '' ? '-' : v)}</span></div>`;
    const st = d.settings || {};
    main().innerHTML = `<button class="btn btn-ghost btn-small pf-backbtn" id="pfBack" type="button">&larr; Restaurants</button>
      <div class="pf-pagehead pf-detailhead">
        <div class="pf-pagehead-t pf-dotwrap">
          <h1 class="pf-h1 pf-row-top">${dotBtn(d.dot, d.reasons)}<span>${esc(title)}</span><span class="status-chip">${esc(d.status)}</span></h1>
          ${d.name !== title ? `<div class="wait-sub">Internal name: ${esc(d.name)}</div>` : ''}
        </div>
        <div class="pf-headactions">
          <button class="btn btn-gold btn-small" id="pfEdit" type="button">Edit profile</button>
          ${d.status === 'suspended' ? '<button class="btn btn-gold btn-small" id="pfReact" type="button">Reactivate</button>' : '<button class="btn btn-danger btn-small" id="pfSuspend" type="button">Suspend</button>'}
          <button class="btn btn-ghost btn-small" id="pfReset" type="button">Reset owner PIN</button>
          <button class="btn btn-ghost btn-small" id="pfUnlock" type="button">Unlock owner login</button>
        </div>
      </div>
      <div class="pf-detail-grid">
      <div class="pf-card"><div class="field-label">Profile</div>${kv('Country', d.country)}${kv('Timezone', d.timezone)}${kv('Currency', d.currency)}${kv('POS', d.posType)}${kv('Code', d.code)}${kv('Created', date(d.createdAt))}</div>
      ${healthCards(d.health)}
      <div class="pf-card"><div class="field-label">Totals</div>${kv('Last activity', when(d.lastActivity))}${kv('Last import', when(d.lastImport))}${kv('Last count', when(d.lastCount))}${kv('Users', d.users)}${kv('Items', d.items)}${kv('Recipes', d.counts.recipes)}${kv('Categories', d.counts.categories)}${kv('Imports', d.counts.imports)}${kv('Sales lines', d.counts.salesLines)}${kv('Serving units', d.counts.servingUnits)}</div>
      <div class="pf-card"><div class="field-label">Owner account</div>${kv('Username', d.owner ? d.owner.username : 'none')}${kv('Login', d.owner ? (d.owner.active ? 'on' : 'off') : '-')}</div>
      <div class="pf-card"><div class="field-label">Internal note</div><div style="white-space:pre-wrap;overflow-wrap:anywhere;">${esc(d.internalNote || 'No note.')}</div></div>
      <div class="pf-card"><div class="field-label">Settings (read only)</div>
        ${kv('Sales report date format', st.salesReport && st.salesReport.dateFormat)}
        ${kv('Ignored words', (st.salesReport && st.salesReport.ignoreWords || []).join(', '))}
        ${kv('Read size from names', st.salesReport && st.salesReport.readSizeFromName === false ? 'off' : 'on')}
        ${kv('Negative stock allowed', st.inventoryBehaviour && st.inventoryBehaviour.negativeStockAllowed ? 'yes' : 'no')}
        ${kv('POS', st.posIntegration && (st.posIntegration.provider + ' - ' + st.posIntegration.status))}</div>
      </div>`;
    wireDots(main());
    const reload = () => go('restaurants', id);
    document.getElementById('pfBack').addEventListener('click', () => go('restaurants'));
    document.getElementById('pfEdit').addEventListener('click', () => openEdit(d, reload));
    const sus = document.getElementById('pfSuspend'), rea = document.getElementById('pfReact');
    if (sus) sus.addEventListener('click', () => openConfirm('Suspend this restaurant?', `<b>${esc(title)}</b> can no longer sign in and everyone currently signed in is signed out.`,
      async () => { try { await pf('POST', `/restaurants/${id}/suspend`, {}); toast('Restaurant suspended.'); } catch (e) { toast(e.message, true); } reload(); }, 'Suspend'));
    if (rea) rea.addEventListener('click', async () => { try { await pf('POST', `/restaurants/${id}/reactivate`, {}); toast('Restaurant reactivated.'); } catch (e) { toast(e.message, true); } reload(); });
    document.getElementById('pfReset').addEventListener('click', () => openConfirm('Reset the owner PIN?', 'A new temporary PIN is created and shown once. The old PIN stops working.',
      async () => { try { const r = await pf('POST', `/restaurants/${id}/reset-owner-pin`, {}); showPin('New temporary PIN', r.username, r.temporaryPin); } catch (e) { toast(e.message, true); } }, 'Reset PIN'));
    document.getElementById('pfUnlock').addEventListener('click', async () => { try { await pf('POST', `/restaurants/${id}/unlock`, {}); toast('Owner login is on.'); } catch (e) { toast(e.message, true); } reload(); });
  }

  // ---------------- modals (existing .modal-overlay / .modal-card pattern) ----------------
  // opts.guard: the phone's back gesture / Cancel / backdrop ask "Discard changes?" when something was typed (existing back-guard).
  function modal(title, body, actionsHtml, opts) {
    const o = document.createElement('div');
    o.className = 'modal-overlay'; o.setAttribute('data-no-dismiss', '');
    o.innerHTML = `<div class="modal-card pf-modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-title">${esc(title)}</div>${body}<div class="field-help pf-err" id="pfErr" role="alert"></div><div class="modal-actions">${actionsHtml}</div></div>`;
    document.body.appendChild(o);
    const remove = () => { closeModal(o); setTimeout(() => o.remove(), 200); };
    openModal(o);
    let close = remove, done = remove;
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
  function showPin(title, username, pin) {
    const m = modal(title, `<p>Username: <b>${esc(username)}</b></p><p>Temporary PIN: <b class="pf-pin">${esc(pin)}</b></p>
      <div class="field-help">This is shown only once and is not stored. Give it to the owner and ask them to change it.</div>`, '<button class="btn btn-gold" id="pfOk" type="button">Done</button>');
    m.q('#pfOk').addEventListener('click', m.close);
  }

  let presetCache = [];
  async function loadPresets() { presetCache = (await pf('GET', '/country-presets')).presets; return presetCache; }
  const presetOptions = (sel) => '<option value="">No country</option>' + presetCache.map(p => `<option value="${p.code}"${sel === p.code ? ' selected' : ''}>${esc(p.name)}</option>`).join('');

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
      <label class="field-label" for="eCur">Currency</label><input class="field-input" id="eCur" maxlength="8" value="${esc(d.currency || '')}" autocomplete="off">
      <label class="field-label" for="ePos">POS type</label><input class="field-input" id="ePos" maxlength="40" value="${esc(d.posType || '')}" autocomplete="off">
      ${d.status === 'suspended' ? '' : `<label class="field-label" for="eStatus">Status</label><select class="field-select" id="eStatus"><option value="active"${d.status === 'active' ? ' selected' : ''}>active</option><option value="trial"${d.status === 'trial' ? ' selected' : ''}>trial</option></select>`}
      <label class="field-label" for="eNote">Internal note</label><textarea class="field-input" id="eNote" rows="3" maxlength="2000">${esc(d.internalNote || '')}</textarea>`,
      '<button class="btn btn-ghost" id="eCancel" type="button">Cancel</button><button class="btn btn-gold" id="eSave" type="button">Save</button>', { guard: true });
    m.q('#eCancel').addEventListener('click', m.close);
    m.q('#eCountry').addEventListener('change', (e) => { const p = presetCache.find(x => x.code === e.target.value); if (p) { m.q('#eTz').value = p.timezone; m.q('#eCur').value = p.currency || ''; } });
    m.q('#eSave').addEventListener('click', async () => {
      const b = { name: m.q('#eName').value, displayName: m.q('#eDisp').value, country: m.q('#eCountry').value || null, timezone: m.q('#eTz').value, currency: m.q('#eCur').value, posType: m.q('#ePos').value, internalNote: m.q('#eNote').value };
      const st = m.q('#eStatus'); if (st) b.status = st.value;
      m.q('#eSave').disabled = true;
      try { await pf('PATCH', '/restaurants/' + d.id, b); m.done(); await loadNames(); toast('Saved.'); done(); }
      catch (e) { m.err(e.message); m.q('#eSave').disabled = false; }
    });
  }

  async function openPresets() {
    await loadPresets();
    const draw = () => {
      m.q('#pList').innerHTML = presetCache.map(p => `<button class="wait-card pf-row" data-c="${p.code}" type="button"><strong>${esc(p.name)}</strong> <span class="wait-sub">${esc(p.code)} - ${esc(p.timezone)} - ${esc(p.currency || '')} - ${esc(p.dateFormat)} - ${p.vatRates.length} VAT rate${p.vatRates.length === 1 ? '' : 's'}</span></button>`).join('') || '<div class="wait-sub">No presets.</div>';
      m.o.querySelectorAll('#pList .pf-row').forEach(b => b.addEventListener('click', () => editPreset(presetCache.find(p => p.code === b.dataset.c))));
    };
    const m = modal('Country presets', '<div class="pf-list" id="pList"></div>', '<button class="btn btn-ghost" id="pAdd" type="button">+ Add country</button><button class="btn btn-gold" id="pClose" type="button">Close</button>');
    m.q('#pClose').addEventListener('click', m.close);
    m.q('#pAdd').addEventListener('click', () => editPreset(null));
    draw();
    async function editPreset(p) {
      const e = modal(p ? 'Edit ' + p.name : 'New country', `
        <label class="field-label" for="cCode">Country code (2 letters)</label><input class="field-input" id="cCode" maxlength="2" value="${esc(p ? p.code : '')}" ${p ? 'disabled' : ''} autocapitalize="characters">
        <label class="field-label" for="cName">Name</label><input class="field-input" id="cName" maxlength="60" value="${esc(p ? p.name : '')}">
        <label class="field-label" for="cTz">Timezone</label><input class="field-input" id="cTz" value="${esc(p ? p.timezone : '')}" placeholder="Europe/Helsinki">
        <label class="field-label" for="cCur">Currency</label><input class="field-input" id="cCur" maxlength="8" value="${esc(p ? p.currency || '' : '')}">
        <label class="field-label" for="cDf">Date format</label><select class="field-select" id="cDf">${[['auto', 'Auto'], ['dmy', 'Day / Month / Year'], ['mdy', 'Month / Day / Year'], ['ymd', 'Year - Month - Day']].map(o => `<option value="${o[0]}"${p && p.dateFormat === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select>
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
  async function renderDashboard() {
    const d = (await pf('GET', '/dashboard')).dashboard;
    const tile = (n, label, attrs) => `<${attrs ? 'button type="button" ' + attrs : 'div'} class="pf-tile"><span class="pf-tile-n">${n}</span><span class="wait-sub">${esc(label)}</span></${attrs ? 'button' : 'div'}>`;
    const att = d.needsAttention;
    const group = (title, cls, body) => `<div class="field-label pf-group-label">${esc(title)}</div><div class="pf-tiles ${cls}">${body}</div>`;
    main().innerHTML = heading('Dashboard', 'Worked out when you open this page.') +
      group('Restaurants', 'pf-tiles-4', tile(d.restaurants.active, 'Active') + tile(d.restaurants.trial, 'Trial') + tile(d.restaurants.suspended, 'Suspended') + tile(d.restaurants.newThisMonth, 'New this month')) +
      group('Activity', 'pf-tiles-3', tile(d.activity.activeThisWeek, 'Active this week') + tile(d.activity.importsThisWeek, 'Imports this week') + tile(d.activity.countsThisWeek, 'Counts this week')) +
      group('Needs attention', 'pf-tiles-4', tile(att.openTickets, 'Open conversations', 'data-go="communication"') +
        tile(att.withErrors24h.count, 'With errors, 24 hours', 'data-list="withErrors24h"') +
        tile(att.silent7Days.count, 'Silent for 7 days', 'data-list="silent7Days"') +
        tile(att.highUnmatched.count, 'High unmatched lines', 'data-list="highUnmatched"')) +
      '<div id="dashList"></div>';
    main().querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(b.dataset.go)));
    main().querySelectorAll('[data-list]').forEach(b => b.addEventListener('click', () => {
      const g = att[b.dataset.list]; const box = document.getElementById('dashList');
      box.innerHTML = g.restaurants.length ? `<div class="pf-list pf-dashlist">${g.restaurants.map(r => `<button class="wait-card pf-row" data-r="${r.id}" type="button">${esc(dn(r.id, r.name))}</button>`).join('')}</div>` : emptyBox('None right now.');
      box.querySelectorAll('[data-r]').forEach(x => x.addEventListener('click', () => go('restaurants', x.dataset.r)));
      if (b.dataset.list === 'withErrors24h') box.insertAdjacentHTML('beforeend', '<div class="pf-actions"><button class="btn btn-ghost btn-small" id="dashErr" type="button">Open the error log</button></div>');
      const e = document.getElementById('dashErr'); if (e) e.addEventListener('click', () => go('errors'));
    }));
  }

  // ---------------- Health ----------------
  async function renderHealth() {
    const d = await pf('GET', '/health');
    const rows = d.restaurants.map(r => { const q = r.cards.dataQuality, a = r.cards.activity;
      return `<tr class="pf-tr" data-id="${r.id}" tabindex="0"><td>${dot(r.dot, r.reason)}</td><td><strong>${esc(r.name)}</strong></td><td><span class="status-chip">${esc(r.status)}</span></td>
        <td>${esc(r.reasons.join('; '))}</td><td>${esc(date(a.lastActivity))}</td><td class="pf-num">${a.importsLast7Days}</td><td class="pf-num">${a.countsLast7Days}</td>
        <td class="pf-num">${q.unmatchedSalesLines + q.unresolvedSalesLines}</td><td class="pf-num">${q.itemsBelowZero}</td><td class="pf-num">${r.cards.errors.serverErrors24Hours}</td></tr>`; }).join('');
    main().innerHTML = heading('Health', 'Worst first. Tap the dot for the reason, the name for the details.') +
      (d.restaurants.length ? tbl(['Health', 'Restaurant', 'Status', 'Why', 'Last activity', 'Imports 7d', 'Counts 7d', 'Unmatched', 'Below zero', 'Errors 24h'], rows, 'pf-t-health') : '') +
      `<div class="pf-list pf-only-phone">${d.restaurants.map(r => `<div class="wait-card pf-dotwrap" data-hid="${r.id}">
        <div class="pf-row-top">${dotBtn(r.dot, r.reasons)}<button class="pf-namebtn" type="button" data-hopen="${r.id}">${esc(r.name)}</button><span class="status-chip">${esc(r.status)}</span></div>
        <div class="wait-sub">${esc(r.reason)}</div><div class="pf-hcards hidden"></div></div>`).join('')}</div>${d.restaurants.length ? '' : emptyBox('No restaurants yet.')}`;
    wireDots(main());
    rowClicks(main(), 'tr[data-id]', (r) => go('restaurants', r.dataset.id));
    main().querySelectorAll('[data-hopen]').forEach(b => b.addEventListener('click', () => {
      const r = d.restaurants.find(x => x.id === b.dataset.hopen); const box = b.closest('.wait-card').querySelector('.pf-hcards');
      if (box.classList.contains('hidden')) { box.innerHTML = healthCards(r.cards) + `<button class="btn btn-ghost btn-small" data-det="${r.id}" type="button">Open restaurant</button>`; box.classList.remove('hidden'); box.querySelector('[data-det]').addEventListener('click', () => go('restaurants', r.id)); }
      else box.classList.add('hidden');
    }));
  }

  // ---------------- Errors ----------------
  const ef = { restaurantId: '', route: '', status: '', from: '', to: '', group: true };
  async function renderErrors() {
    const qs = new URLSearchParams(); ['restaurantId', 'route', 'status', 'from', 'to'].forEach(k => { if (ef[k]) qs.set(k, ef[k]); }); if (!ef.group) qs.set('group', '0');
    const [d, rs] = await Promise.all([pf('GET', '/errors?' + qs), pf('GET', '/restaurants')]);
    const rname = (x) => dn(null, x.restaurant) || 'No restaurant';
    const rows = d.errors.map(x => ef.group
      ? `<tr class="pf-tr" data-fp="${esc(x.fingerprint)}" tabindex="0"><td><strong>${esc(x.method)} ${esc(x.route)}</strong></td><td>${esc(x.message)}</td><td class="pf-num">${x.count}</td><td class="pf-num">${x.restaurants}</td><td>${esc(when(x.lastSeen))}</td></tr>`
      : `<tr class="pf-tr"><td>${esc(when(x.at))}</td><td>${esc(rname(x))}</td><td><strong>${esc(x.method)} ${esc(x.route)}</strong></td><td class="pf-num">${x.status}</td><td>${esc(x.message)}</td></tr>`).join('');
    main().innerHTML = heading('Errors', 'Server errors (5xx) only, kept for ' + d.keepDays + ' days. No request data is stored.') + `
      <div class="pf-toolbar filter-bar">
        <select class="field-select" id="eRest" aria-label="Restaurant"><option value="">All restaurants</option>${rs.restaurants.map(r => `<option value="${r.id}"${ef.restaurantId === r.id ? ' selected' : ''}>${esc(r.displayName || r.name)}</option>`).join('')}</select>
        <input class="field-input" id="eRoute" placeholder="Route contains" aria-label="Route contains" value="${esc(ef.route)}" autocomplete="off">
        <select class="field-select" id="eStatus" aria-label="Status code"><option value="">Any status</option>${[500, 502, 503, 504].map(c => `<option${String(ef.status) === String(c) ? ' selected' : ''}>${c}</option>`).join('')}</select>
        <input class="field-input" id="eFrom" type="date" aria-label="From" value="${esc(ef.from)}"><input class="field-input" id="eTo" type="date" aria-label="To" value="${esc(ef.to)}">
        <label class="pf-check"><input type="checkbox" id="eGroup"${ef.group ? ' checked' : ''}> Group repeated errors</label>
      </div>
      ${d.errors.length ? tbl(ef.group ? ['Route', 'Message', 'Count', 'Restaurants', 'Last seen'] : ['When', 'Restaurant', 'Route', 'Status', 'Message'], rows) : ''}
      <div class="pf-list pf-only-phone">${d.errors.map(x => ef.group
        ? `<button class="wait-card pf-row" data-fp="${esc(x.fingerprint)}" type="button"><div class="pf-row-top"><strong>${esc(x.method)} ${esc(x.route)}</strong><span class="status-chip">${x.count} x</span></div>
            <div class="wait-sub" style="overflow-wrap:anywhere;">${esc(x.message)}</div><div class="wait-sub">${x.restaurants} restaurant${x.restaurants === 1 ? '' : 's'} - last ${esc(when(x.lastSeen))}</div></button>`
        : `<div class="wait-card"><div class="pf-row-top"><strong>${esc(x.method)} ${esc(x.route)}</strong><span class="status-chip">${x.status}</span></div>
            <div class="wait-sub" style="overflow-wrap:anywhere;">${esc(x.message)}</div><div class="wait-sub">${esc(rname(x))} - ${esc(when(x.at))}</div></div>`).join('')}</div>${d.errors.length ? '' : emptyBox('No errors. Good.')}`;
    const bind = (id, k, ev) => document.getElementById(id).addEventListener(ev || 'change', (e) => { ef[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value.trim(); go('errors'); });
    bind('eRest', 'restaurantId'); bind('eRoute', 'route'); bind('eStatus', 'status'); bind('eFrom', 'from'); bind('eTo', 'to'); bind('eGroup', 'group');
    rowClicks(main(), '[data-fp]', async (b) => {
      try {
        const o = (await pf('GET', '/errors/' + b.dataset.fp)).occurrences;
        const m = modal('Occurrences', `<div class="pf-list">${o.map(x => `<div class="wait-card"><div class="wait-sub">${esc(dn(null, x.restaurant) || 'No restaurant')} - ${esc(when(x.at))} - ${x.status}</div><pre class="pf-stack">${esc(x.stack || x.message)}</pre></div>`).join('')}</div>`, '<button class="btn btn-gold" id="oClose" type="button">Close</button>');
        m.q('#oClose').addEventListener('click', m.close);
      } catch (e) { toast(e.message, true); }
    });
  }

  // ---------------- Audit log ----------------
  const af = { action: '', admin: '', from: '', to: '' };
  async function renderAudit() {
    const qs = new URLSearchParams(); Object.keys(af).forEach(k => { if (af[k]) qs.set(k, af[k]); });
    const d = await pf('GET', '/audit?' + qs);
    const rname = (r) => dn(r.restaurant_id, r.restaurant_name);
    const rows = d.rows.map(r => `<tr class="pf-tr"><td>${esc(when(r.created_at))}</td><td>${esc(r.admin_username || 'system')}</td><td><strong>${esc(r.action)}</strong></td><td>${esc(rname(r) || '-')}</td><td>${r.details ? esc(JSON.stringify(r.details)) : ''}</td></tr>`).join('');
    main().innerHTML = heading('Audit log', 'Every platform action. Nothing secret is stored here.') + `
      <div class="pf-toolbar filter-bar">
        <select class="field-select" id="aAction" aria-label="Action"><option value="">All actions</option>${d.actions.map(a => `<option${af.action === a ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select>
        <input class="field-input" id="aAdmin" placeholder="Admin" aria-label="Admin" value="${esc(af.admin)}" autocomplete="off">
        <input class="field-input" id="aFrom" type="date" aria-label="From" value="${esc(af.from)}">
        <input class="field-input" id="aTo" type="date" aria-label="To" value="${esc(af.to)}">
      </div>
      ${d.rows.length ? tbl(['When', 'Admin', 'Action', 'Restaurant', 'Details'], rows) : ''}
      <div class="pf-list pf-only-phone">${d.rows.map(r => `<div class="wait-card"><strong>${esc(r.action)}</strong>${rname(r) ? ' - ' + esc(rname(r)) : ''}
        <div class="wait-sub">${esc(when(r.created_at))} - ${esc(r.admin_username || 'system')}</div>${r.details ? `<div class="wait-sub" style="overflow-wrap:anywhere;">${esc(JSON.stringify(r.details))}</div>` : ''}</div>`).join('')}</div>${d.rows.length ? '' : emptyBox('No entries.')}`;
    const bind = (id, k, ev) => document.getElementById(id).addEventListener(ev || 'change', (e) => { af[k] = e.target.value.trim(); go('audit'); });
    bind('aAction', 'action'); bind('aAdmin', 'admin'); bind('aFrom', 'from'); bind('aTo', 'to');
  }


  // ---------------- Communication ----------------
  let sock = null, sockLoading = null, openTicket = null, commTab = 'conversations';
  const cf = { status: 'active', department: '', restaurantId: '', search: '' };
  const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting', resolved: 'Resolved', closed: 'Closed' };
  function leaveLive() { openTicket = null; if (sock) { try { sock.disconnect(); } catch (e) { /* ignore */ } sock = null; } }
  async function refreshBadge() {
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
  async function connectLive(onChange) {
    try { await loadClient(); } catch (e) { return; }
    if (sock || !token) return;
    sock = window.io(API_BASE.replace(/\/api\/?$/, ''), { auth: { kind: 'platform', token }, reconnectionAttempts: 3 });
    sock.on('ticket:changed', (d) => { refreshBadge(); onChange(d); });
  }

  async function renderCommunication() {
    main().innerHTML = pagehead('Messages', null, `
      <button class="btn ${commTab === 'conversations' ? 'btn-gold' : 'btn-ghost'} btn-small" id="cTabC" type="button">Conversations</button>
      <button class="btn ${commTab === 'announcements' ? 'btn-gold' : 'btn-ghost'} btn-small" id="cTabA" type="button">Announcements</button>`) + `<div id="commBody"></div>`;
    document.getElementById('cTabC').addEventListener('click', () => { commTab = 'conversations'; go('communication'); });
    document.getElementById('cTabA').addEventListener('click', () => { commTab = 'announcements'; go('communication'); });
    if (commTab === 'announcements') { leaveLive(); return renderAnnouncements(); }
    return renderTicketList();
  }

  async function renderTicketList() {
    openTicket = null;
    const qs = new URLSearchParams(); Object.keys(cf).forEach(k => { if (cf[k]) qs.set(k, cf[k]); });
    const [d, rs] = await Promise.all([pf('GET', '/support/tickets?' + qs), pf('GET', '/restaurants')]);
    const body = document.getElementById('commBody'); if (!body) return;
    body.innerHTML = `
      <div class="pf-toolbar filter-bar">
        <input class="field-input" id="cSearch" type="search" placeholder="Search messages" value="${esc(cf.search)}" autocomplete="off">
        <select class="field-select" id="cStatus" aria-label="Status"><option value="active"${cf.status === 'active' ? ' selected' : ''}>Open conversations</option><option value=""${cf.status === '' ? ' selected' : ''}>All</option>${['open', 'in_progress', 'waiting', 'resolved', 'closed'].map(x => `<option value="${x}"${cf.status === x ? ' selected' : ''}>${STATUS_LABEL[x]}</option>`).join('')}</select>
        <select class="field-select" id="cDept" aria-label="Department"><option value="">All departments</option>${['technical', 'finance', 'general'].map(x => `<option${cf.department === x ? ' selected' : ''}>${x}</option>`).join('')}</select>
        <select class="field-select" id="cRest" aria-label="Restaurant"><option value="">All restaurants</option>${rs.restaurants.map(r => `<option value="${r.id}"${cf.restaurantId === r.id ? ' selected' : ''}>${esc(r.displayName || r.name)}</option>`).join('')}</select>
      </div>
      ${d.tickets.length ? tbl(['', 'Subject', 'Restaurant', 'Type', 'Department', 'Priority', 'Status', 'Last message', 'Assigned'], d.tickets.map(t => `<tr class="pf-tr" data-id="${t.id}" tabindex="0"><td>${t.unread ? '<span class="sup-dot" aria-label="Unread"></span>' : ''}</td><td><strong>${esc(t.subject)}</strong></td><td>${esc(dn(t.restaurantId, t.restaurant))}</td><td>${esc(t.type)}</td><td>${esc(t.department)}</td><td>${esc(t.priority)}</td><td><span class="status-chip">${esc(STATUS_LABEL[t.status])}</span></td><td>${esc(when(t.lastMessageAt))}</td><td>${esc(t.assignedTo || '-')}</td></tr>`).join('')) : ''}
      <div class="pf-list pf-only-phone">${d.tickets.map(t => `
        <button class="wait-card pf-row" data-id="${t.id}" type="button">
          <div class="pf-row-top">${t.unread ? '<span class="sup-dot" aria-label="Unread"></span>' : ''}<strong>${esc(t.subject)}</strong><span class="status-chip">${esc(STATUS_LABEL[t.status])}</span></div>
          <div class="wait-sub">${esc(dn(t.restaurantId, t.restaurant))} - ${esc(t.type)} - ${esc(t.department)}${t.priority !== 'normal' ? ' - ' + esc(t.priority) : ''}</div>
          <div class="wait-sub">${esc(when(t.lastMessageAt))}${t.assignedTo ? ' - ' + esc(t.assignedTo) : ''}</div>
        </button>`).join('')}</div>${d.tickets.length ? '' : emptyBox('No conversations match.')}`;
    let timer = null; const s = document.getElementById('cSearch');
    s.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { cf.search = s.value.trim(); renderTicketList().catch(() => {}); }, 350); });
    [['cStatus', 'status'], ['cDept', 'department'], ['cRest', 'restaurantId']].forEach(([id, k]) => document.getElementById(id).addEventListener('change', (e) => { cf[k] = e.target.value; renderTicketList().catch(() => {}); }));
    rowClicks(body, '[data-id]', (b) => renderThread(b.dataset.id));
    connectLive(() => { if (!openTicket && page === 'communication' && commTab === 'conversations') renderTicketList().catch(() => {}); else if (openTicket) renderThread(openTicket, true).catch(() => {}); });
  }

  async function renderThread(id, quiet) {
    const r = await pf('GET', '/support/tickets/' + id);
    const t = r.ticket; openTicket = id;
    const body = document.getElementById('commBody'); if (!body) return;
    const draft = quiet && document.getElementById('tReply') ? document.getElementById('tReply').value : '';
    const sel = (idn, label, opts, cur) => `<label class="field-label" for="${idn}">${label}</label><select class="field-select" id="${idn}">${opts.map(o => `<option value="${esc(o[0])}"${String(cur || '') === String(o[0]) ? ' selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
    body.innerHTML = `<button class="btn btn-ghost btn-small" id="tBack" type="button">&larr; Conversations</button>
      <h2 class="pf-h1 pf-thread-h">${esc(t.subject)}</h2>
      <div class="wait-sub">${esc(dn(t.restaurantId, t.restaurant))} - ${esc(t.type)}${t.context ? ' - page ' + esc(t.context.page || '?') + ' - ' + esc((t.context.device || '').slice(0, 80)) + ' ' + esc(t.context.viewport || '') : ''}</div>
      <div class="pf-card pf-ctl-grid" style="margin-top:var(--space-3);">
        ${sel('tStatus', 'Status', Object.keys(STATUS_LABEL).map(k => [k, STATUS_LABEL[k]]), t.status)}
        ${sel('tDept', 'Department (changing it escalates)', ['technical', 'finance', 'general'].map(k => [k, k]), t.department)}
        ${sel('tPrio', 'Priority', ['low', 'normal', 'high', 'urgent'].map(k => [k, k]), t.priority)}
        ${sel('tAssign', 'Assigned to', [['', 'Nobody']].concat((admins || []).map(a => [a.id, a.username])), t.assignedAdminId)}
      </div>
      <div class="sup-thread" aria-live="polite">${r.messages.map(m => `<div class="sup-msg ${m.from === 'internal_note' ? 'sup-msg-note' : m.from === 'admin' ? 'sup-msg-me' : 'sup-msg-admin'}">
        <div class="sup-msg-meta">${m.from === 'internal_note' ? 'Internal note (restaurant cannot see this)' : m.from === 'admin' ? 'Support' : esc(dn(t.restaurantId, t.restaurant))} - ${esc(when(m.at))}</div>
        <div class="sup-msg-body">${esc(m.body)}</div></div>`).join('')}</div>
      <textarea class="field-input" id="tReply" rows="3" maxlength="4000" aria-label="Reply" placeholder="Write a reply">${esc(draft)}</textarea>
      <label class="pf-check"><input type="checkbox" id="tInternal"> Internal note (only admins see it)</label>
      <div class="field-help pf-err" id="tErr" role="alert"></div>
      <button class="btn btn-gold" id="tSend" type="button">Send</button>`;
    document.getElementById('tBack').addEventListener('click', () => { if (sock) sock.emit('ticket:leave', id); renderTicketList().catch(e => toast(e.message, true)); });
    const patch = (field, key) => document.getElementById(field).addEventListener('change', async (e) => {
      try { await pf('PATCH', '/support/tickets/' + id, { [key]: e.target.value || null }); toast('Saved.'); } catch (x) { toast(x.message, true); }
    });
    patch('tStatus', 'status'); patch('tDept', 'department'); patch('tPrio', 'priority'); patch('tAssign', 'assignedAdminId');
    document.getElementById('tSend').addEventListener('click', async () => {
      const ta = document.getElementById('tReply'); const err = document.getElementById('tErr'); err.textContent = '';
      if (!ta.value.trim()) { err.textContent = 'Write a message first.'; return; }
      const b = document.getElementById('tSend'); b.disabled = true;
      try { await pf('POST', `/support/tickets/${id}/messages`, { text: ta.value, internal: document.getElementById('tInternal').checked }); ta.value = ''; renderThread(id, true).catch(() => {}); }
      catch (x) { err.textContent = x.message; b.disabled = false; }
    });
    if (sock) sock.emit('ticket:join', id, () => {});
    refreshBadge();
  }
  let admins = [];
  async function loadAdmins() { try { admins = (await pf('GET', '/support/admins')).admins || []; } catch (e) { admins = []; } }

  async function renderAnnouncements() {
    const d = await pf('GET', '/announcements');
    const body = document.getElementById('commBody'); if (!body) return;
    body.innerHTML = `<div class="pf-card">
        <label class="field-label" for="aMsg">Message (one banner shows at a time, the newest)</label>
        <textarea class="field-input" id="aMsg" rows="2" maxlength="300"></textarea>
        <label class="field-label" for="aLevel">Level</label><select class="field-select" id="aLevel"><option value="info">info</option><option value="warning">warning</option></select>
        <label class="field-label" for="aEnds">Ends (optional)</label><input class="field-input" id="aEnds" type="datetime-local">
        <div class="field-help pf-err" id="aErr" role="alert"></div>
        <button class="btn btn-gold" id="aSave" type="button">Publish</button></div>
      <div class="pf-list">${d.announcements.map(a => `<div class="wait-card"><div class="pf-row-top"><strong>${esc(a.level)}</strong><span class="status-chip">${a.active ? 'active' : 'off'}</span></div>
        <div style="overflow-wrap:anywhere;">${esc(a.message)}</div><div class="wait-sub">${esc(when(a.startsAt))}${a.endsAt ? ' to ' + esc(when(a.endsAt)) : ''}</div>
        <div class="pf-actions"><button class="btn btn-ghost btn-small" data-tog="${a.id}" data-on="${a.active ? 1 : 0}" type="button">${a.active ? 'Turn off' : 'Turn on'}</button>
        <button class="btn btn-danger btn-small" data-del="${a.id}" type="button">Delete</button></div></div>`).join('') || '<div class="sales-state-box">No announcements.</div>'}</div>`;
    document.getElementById('aSave').addEventListener('click', async () => {
      const ends = document.getElementById('aEnds').value;
      try { await pf('POST', '/announcements', { message: document.getElementById('aMsg').value, level: document.getElementById('aLevel').value, endsAt: ends ? new Date(ends).toISOString() : null }); toast('Published.'); renderAnnouncements(); }
      catch (e) { document.getElementById('aErr').textContent = e.message; }
    });
    body.querySelectorAll('[data-tog]').forEach(b => b.addEventListener('click', async () => { try { await pf('PATCH', '/announcements/' + b.dataset.tog, { active: b.dataset.on !== '1' }); renderAnnouncements(); } catch (e) { toast(e.message, true); } }));
    body.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => openConfirm('Delete this announcement?', 'It disappears for everyone.', async () => { try { await pf('DELETE', '/announcements/' + b.dataset.del); renderAnnouncements(); } catch (e) { toast(e.message, true); } }, 'Delete')));
  }

  // ---------------- entry ----------------
  function start(r) {
    token = r.token; admin = r.admin;
    try { sessionStorage.setItem(KEY, token); } catch (e) { /* ignore */ }
    document.getElementById('authScreen').classList.add('hidden');
    document.getElementById('app').classList.add('hidden');
    document.getElementById('loadingScreen').classList.add('fade-out');
    root().classList.remove('hidden');
    shell();
    Promise.all([loadNames(), loadAdmins()]).then(() => go('restaurants'));
  }
  window.PlatformAdmin = { start, go };
})();
