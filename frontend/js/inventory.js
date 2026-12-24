'use strict';

const rootEl = document.getElementById('categoriesRoot');

// -------------------------------------------------------------------
// Unsaved-edit draft persistence (Bug A fix: counts entered on screen
// only ever lived in memory and were silently lost on a reload, a
// 401/session expiry, or any other full re-fetch. A debounced local
// draft - keyed per user+restaurant so it never leaks across staff or
// restaurants on a shared device - survives all of those.)
// -------------------------------------------------------------------
let draftUserId = null;
let draftRestaurantId = null;
const DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;   // unsaved counts are kept for at most 24 hours

function setDraftIdentity(userId, restaurantId) {
  draftUserId = userId || null;
  draftRestaurantId = restaurantId || null;
}

function draftKey() {
  if (!draftUserId || !draftRestaurantId) return null;
  return `draft:${draftUserId}:${draftRestaurantId}`;
}

function readDraft() {
  const key = draftKey();
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.ts || !parsed.items) return null;
    if (Date.now() - parsed.ts > DRAFT_MAX_AGE_MS) { localStorage.removeItem(key); return null; }
    return parsed.items;
  } catch (e) { return null; }
}

function clearDraft() {
  const key = draftKey();
  if (!key) return;
  try { localStorage.removeItem(key); } catch (e) { }
}

function writeDraftNow() {
  const key = draftKey();
  if (!key) return;
  const items = {};
  state.categories.forEach(c => c.items.forEach(it => {
    if (it.qty !== it.lastConfirmedQty) items[it.id] = { qty: it.qty, baseQty: it.lastConfirmedQty };
  }));
  try {
    if (Object.keys(items).length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ ts: Date.now(), items }));
  } catch (e) { }
}

let draftWriteTimer = null;
function scheduleDraftWrite() {
  if (draftWriteTimer) clearTimeout(draftWriteTimer);
  draftWriteTimer = setTimeout(writeDraftNow, 300);
}

function flushDraftWrite() {
  if (draftWriteTimer) { clearTimeout(draftWriteTimer); draftWriteTimer = null; }
  writeDraftNow();
}

window.addEventListener('pagehide', flushDraftWrite);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushDraftWrite(); });

// Restore draft edits onto freshly-loaded server categories. Called
// after every load (preloadWorkspace's full replace, and
// loadInventory()'s merge) once the real data has landed. A row
// already dirty in memory (the normal, already-running-app case) is
// left alone - the draft on disk is, at most, the same value it just
// wrote. Only a row that was NOT already dirty gets restored, which is
// what makes this meaningful after a reload/401/re-login, where the
// in-memory state was just rebuilt from scratch and carries no edits
// of its own yet. An item the draft mentions that no longer exists is
// silently skipped (never found below), and the draft is rewritten
// right after so a stale entry for a deleted item does not linger.
function restoreDraftOnto(categories) {
  // After a forced sign-out the user is asked first (session.js); nothing is restored silently.
  if (typeof sessionDraftIsPending === 'function' && sessionDraftIsPending()) return 0;
  const draft = readDraft();
  if (!draft) return 0;
  let restored = 0;
  categories.forEach(c => c.items.forEach(it => {
    const d = draft[it.id];
    if (!d) return;
    const alreadyDirty = it.qty !== it.lastConfirmedQty;
    if (alreadyDirty) return;
    it.qty = d.qty;
    if (d.baseQty !== undefined && d.baseQty !== it.lastConfirmedQty) it.elsewhereQty = it.lastConfirmedQty;
    restored++;
  }));
  if (restored > 0) scheduleDraftWrite();
  return restored;
}

function render() {
  rootEl.innerHTML = '';
  state.categories.forEach(c => rootEl.appendChild(renderCat(c)));
  document.getElementById('inventoryEmptyHero').classList.toggle('show', state.categories.length === 0);
  updateOverview();
  applySearchFilter();
  updateDirty();
}

function renderCat(c) {
  const card = document.createElement('div');
  card.className = 'cat-card' + (expandedState[c.id] ? ' expanded' : '');
  card.dataset.catId = c.id;
  const h = document.createElement('button');
  h.className = 'cat-header';
  h.setAttribute('aria-expanded', expandedState[c.id] ? 'true' : 'false');
  h.innerHTML = `<div class="cat-icon">${ICONS[c.icon] || ICONS.default}</div><div class="cat-title-wrap"><div class="cat-name">${escapeHtml(c.name)}</div><div class="cat-count"><b>${c.items.length}</b> item${c.items.length === 1 ? '' : 's'}</div></div><svg class="cat-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>`;
  if (can('categories', 'edit') || can('categories', 'delete')) {
    const mb = document.createElement('button');
    mb.className = 'cat-menu-btn';
    mb.setAttribute('aria-label', 'Category menu');
    mb.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';
    mb.addEventListener('click', ev => {
      ev.stopPropagation();
      const items = [];
      // Same stale-closure fix as the item menu below: resolve the live
      // category by id when the action fires, not the `c` closed over
      // when this card was (re)built.
      if (can('categories', 'edit')) items.push({
        label: 'Rename Category',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
        action: () => openCatDialog('rename', findCat(c.id) || c)
      });
      if (can('categories', 'delete')) items.push({
        label: 'Delete Category',
        icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
        danger: true,
        action: () => delCat(findCat(c.id) || c)
      });
      if (items.length) openCtx(mb, items);
    });
    h.appendChild(mb);
  }
  h.addEventListener('click', ev => {
    if (ev.target.closest('.cat-menu-btn')) return;
    const open = !expandedState[c.id];
    const searching = !!(document.getElementById('searchInput') && document.getElementById('searchInput').value.trim());
    accordionToggle(rootEl, card, h, open, { multi: searching, onCollapse: (o) => { if (o.dataset.catId) expandedState[o.dataset.catId] = false; } });
    expandedState[c.id] = open;
    try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(expandedState)); } catch (e) { }
  });
  const body = document.createElement('div');
  body.className = 'cat-body';
  const bi = document.createElement('div');
  bi.className = 'cat-body-inner';
  c.items.forEach(it => bi.appendChild(renderItemRow(c, it)));
  body.appendChild(bi);
  card.appendChild(h);
  card.appendChild(body);
  return card;
}

function updateWasLink(nameEl, it) {
  let link = nameEl.querySelector('.was-link');
  const dirty = it.qty !== it.lastConfirmedQty;
  if (!dirty) {
    if (link) link.remove();
    return;
  }
  if (!link) {
    link = document.createElement('button');
    link.type = 'button';
    link.className = 'was-link';
    link.addEventListener('click', e => { e.stopPropagation(); revertRow(it.id); });
    nameEl.appendChild(link);
  }
  link.textContent = `was ${it.lastConfirmedQty}`;
}

// Press-and-hold repeat for the +/- buttons (Bug 4 fix): a single
// tap still changes the quantity by exactly one step (fired on
// pointerdown, same as a click would be); holding the button repeats
// the step every 120ms after an initial 400ms delay, then every 60ms
// (twice as fast) once the button has been held for 1.5s in total.
function attachHoldToRepeat(btn, step) {
  let delayTimer = null;
  let repeatTimer = null;
  let pressing = false;

  function stop() {
    pressing = false;
    if (delayTimer) { clearTimeout(delayTimer); delayTimer = null; }
    if (repeatTimer) { clearInterval(repeatTimer); repeatTimer = null; }
  }

  btn.addEventListener('pointerdown', e => {
    if (btn.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    pressing = true;
    step();
    delayTimer = setTimeout(() => {
      if (!pressing) return;
      repeatTimer = setInterval(() => { if (pressing) step(); }, 120);
      delayTimer = setTimeout(() => {
        if (!pressing) return;
        clearInterval(repeatTimer);
        repeatTimer = setInterval(() => { if (pressing) step(); }, 60);
      }, 1100);
    }, 400);
  });

  ['pointerup', 'pointerleave', 'pointercancel'].forEach(evt => btn.addEventListener(evt, stop));
}

function revertRow(iid) {
  const f = findItem(iid);
  if (!f) return;
  const { item } = f;
  item.qty = item.lastConfirmedQty;
  delete item.elsewhereQty;
  updateItemRowUI(iid, item);
  updateOverview();
  updateDirty();
}

function renderItemRowOrig(c, it) {
  const row = document.createElement('div');
  row.className = 'item-row' + (it.qty !== it.lastConfirmedQty ? ' is-pending' : '');
  row.dataset.itemId = it.id;
  row.dataset.itemName = it.name.toLowerCase();
  row.addEventListener('click', e => { if (e.target.closest('button')) return; setActive(it.id); });
  const ne = document.createElement('div');
  ne.className = 'item-name';
  ne.innerHTML = escapeHtml(it.name) + (it.custom ? '<span class="custom-tag">Custom</span>' : '');
  updateWasLink(ne, it);
  const ctrls = document.createElement('div');
  ctrls.className = 'qty-controls';
  const mb = document.createElement('button');
  mb.className = 'qty-btn minus';
  mb.setAttribute('aria-label', 'Decrease');
  mb.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M5 12h14"/></svg>';
  attachHoldToRepeat(mb, () => changeQty(it.id, -1));
        const qtyWrap = document.createElement('div');
        qtyWrap.className = 'qty-wrap';

        const qe = document.createElement('input');
        qe.type = 'number';
        qe.step = 'any';
        qe.inputMode = 'decimal';
        qe.className = 'qty-value qty-input ' + qtyClass(it.qty);
        qe.value = it.qty;

        // Allow negative values only when backend setting permits it
        if (!(settingsData && settingsData.inventoryBehaviour && settingsData.inventoryBehaviour.negativeStockAllowed)) {
          qe.min = '0';
        }

        qe.addEventListener('input', e => {
          const val = parseFloat(e.target.value);
          if (isNaN(val)) return;
          // Resolve the live item by id rather than mutating `it` itself:
          // mergeServerInventory() (every background poll/visibility
          // refresh, and the refetch after a save) replaces
          // state.categories with new item objects even when the row's
          // DOM is only patched, not rebuilt - the closure over `it`
          // from row-build time would otherwise go stale and this edit
          // would be invisible to dirtyUpdates()/isDirtyFn().
          const f = findItem(it.id);
          if (!f) return;
          f.item.qty = val;
          updateItemRowUI(f.item.id, f.item);
          updateOverview();
          updateDirty();
          setActive(f.item.id);
        });

        qe.addEventListener('focus', () => {
          // input[type=number] doesn't support real text selection in
          // Chromium/WebKit - select() is a silent no-op on it. Toggling
          // to text just long enough to select, then back, is the
          // standard workaround; inputMode stays 'decimal' throughout so
          // the numeric keypad is unaffected on mobile.
          const t = qe.type;
          qe.type = 'text';
          qe.select();
          qe.type = t;
        });

        qe.addEventListener('keydown', e => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          const inputs = Array.from(document.querySelectorAll('.qty-value.qty-input'));
          const next = inputs[inputs.indexOf(qe) + 1];
          if (next) { next.focus(); next.select(); } else { qe.blur(); }
        });

        const remaining = document.createElement('div');
        remaining.className = 'qty-remaining';
        remaining.classList.add('hidden');
        qtyWrap.appendChild(qe);
        // The breakdown lives under the item name so it can never change the controls' width.
        ne.insertBefore(remaining, ne.querySelector('.was-link'));
  const pb = document.createElement('button');
  pb.className = 'qty-btn plus';
  pb.setAttribute('aria-label', 'Increase');
  pb.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  attachHoldToRepeat(pb, () => changeQty(it.id, 1));
        ctrls.appendChild(mb); ctrls.appendChild(qtyWrap); ctrls.appendChild(pb);

        const hasRemainder = Number(it.remainingVolume) > 0 || Math.floor(Number(it.qty)) !== Number(it.qty);
        if (it.remainingVolume !== undefined && it.remainingVolume !== null && it.remainingVolumeUnit && hasRemainder) {
          remaining.textContent = formatStockRemainder(Math.floor(Number(it.qty) || 0), it.unit, it.remainingVolume, it.remainingVolumeUnit);
          remaining.classList.remove('hidden');
        }

  const editable = it.editable !== false && it.locked !== true;
  const canEditItem = can('inventory', 'edit');
  const canDeleteItem = can('inventory', 'delete') && !it.prepRecipeId;
  const canBatchItem = !!it.prepRecipeId && can('recipes', 'batch');
  let mnb = null;
  if (it.prepRecipeId) {
    const tag = document.createElement('span');
    tag.className = 'status-chip';
    tag.textContent = 'House-made';
    tag.style.marginLeft = '6px';
    ne.appendChild(tag);
  }
  if ((canEditItem || canDeleteItem || canBatchItem) && editable) {
    mnb = document.createElement('button');
    mnb.className = 'item-menu-btn';
    mnb.setAttribute('aria-label', 'Item menu');
    mnb.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>';
    mnb.addEventListener('click', e => {
      e.stopPropagation();
      setActive(it.id);
      const ctxItems = [];
      // Resolve the live item at the moment each action actually fires
      // (not when the menu opens) - same stale-closure risk as the qty
      // input above, since a merge can land between the menu opening
      // and the user tapping an item in it.
      if (canBatchItem) ctxItems.push({ label: 'Make batch', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>', action: () => openBatchForItem(it) });
      if (canEditItem) ctxItems.push({ label: 'Edit Item', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>', action: () => { const f = findItem(it.id); openEditItem(f ? f.item : it); } });
      if (canDeleteItem) ctxItems.push({ label: 'Delete Item', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>', danger: true, action: () => { const f = findItem(it.id); delItem(f ? f.item : it); } });
      if (ctxItems.length) openCtx(mnb, ctxItems);
    });
  }
  row.appendChild(ne);
  row.appendChild(ctrls);
  if (mnb) row.appendChild(mnb);
  else { const sp = document.createElement('span'); sp.className = 'item-menu-spacer'; sp.setAttribute('aria-hidden', 'true'); row.appendChild(sp); }
  renderElsewhereBadge(row, it);
  return row;
}

function renderItemRow(c, it) {
  const row = renderItemRowOrig(c, it);
  if (it.qty < 0) {
    const warning = document.createElement('span');
    warning.className = 'pending-warning';
    warning.innerHTML = '⚠ Pending Allocation';
    warning.addEventListener('click', (e) => {
      e.stopPropagation();
      shouldOpenAllocations = true;
      switchPage('recipes');
    });
    row.querySelector('.item-name').appendChild(warning);
  }
  return row;
}

function updateOverview() {
  let t = 0, inS = 0, out = 0;
  state.categories.forEach(c => c.items.forEach(it => {
    t++;
    if (it.qty > 0) inS++;
    else out++;
  }));
  document.getElementById('statTotalItems').textContent = t;
  document.getElementById('statInStock').textContent = inS;
  document.getElementById('statOutStock').textContent = out;
}

function changeQty(iid, delta) {
  const f = findItem(iid);
  if (!f) return;
  const { item } = f;
  // Same floor the quantity <input>'s min attribute already uses (see
  // the qe.min assignment above) — the stepper must not disagree with
  // the field it sits next to.
  const negativeAllowed = !!(settingsData && settingsData.inventoryBehaviour && settingsData.inventoryBehaviour.negativeStockAllowed);
  const floor = negativeAllowed ? -Infinity : 0;
  const nq = Math.max(floor, item.qty + delta);
  if (nq === item.qty) return;
  item.qty = nq;
  updateItemRowUI(iid, item);
  updateOverview();
  updateDirty();
  setActive(iid);
}

      function updateItemRowUI(iid, it) {
        const row = rootEl.querySelector(`.item-row[data-item-id="${cssEscape(iid)}"]`);
        if (!row) return;
        const q = row.querySelector('.qty-value');
        if (q) {
          q.value = it.qty;
          q.className = 'qty-value qty-input ' + qtyClass(it.qty);
        }

        const rem = row.querySelector('.qty-remaining');
        if (rem) {
          const hasRemainder = Number(it.remainingVolume) > 0 || Math.floor(Number(it.qty)) !== Number(it.qty);
          if (it.remainingVolume !== undefined && it.remainingVolume !== null && it.remainingVolumeUnit && hasRemainder) {
            const wholeUnits = Math.floor(Number(it.qty) || 0);
            rem.textContent = formatStockRemainder(wholeUnits, it.unit, it.remainingVolume, it.remainingVolumeUnit);
            rem.classList.remove('hidden');
          } else {
            rem.classList.add('hidden');
          }
        }

        row.classList.toggle('is-pending', it.qty !== it.lastConfirmedQty);
        const ne = row.querySelector('.item-name');
        if (ne) updateWasLink(ne, it);
        renderElsewhereBadge(row, it);
      }

function dirtyUpdates() {
  const u = [];
  state.categories.forEach(c => c.items.forEach(it => {
    if (it.qty !== it.lastConfirmedQty) u.push({ itemId: it.id, quantity: it.qty });
  }));
  return u;
}

function isDirtyFn() {
  return state.categories.some(c => c.items.some(it => it.qty !== it.lastConfirmedQty));
}

function updateDirty() {
  isDirty = isDirtyFn();
  scheduleDraftWrite();
  if (currentPage === 'inventory') {
    svBtn.classList.toggle('hidden', !isDirty);
    const n = dirtyUpdates().length;
    dirtyBar.classList.toggle('hidden', !isDirty);
    dirtyBarCount.textContent = n + (n === 1 ? ' change' : ' changes');
    rootEl.classList.toggle('with-dirty-bar', isDirty);
  }
}

function revertAll() {
  state.categories.forEach(c => c.items.forEach(it => { it.qty = it.lastConfirmedQty; delete it.elsewhereQty; }));
  render();
}

// -------------------------------------------------------------------
// Discard bar + Undo (Bug 2 fix)
//
// discardChanges() wraps the existing revertAll() with a scroll
// position save/restore (revertAll's render() rebuilds every row, and
// on mobile a layout change below the fold otherwise reads as "jumped
// to the top") and a 10-second Undo toast that restores the exact
// snapshot of edits that was just discarded.
// -------------------------------------------------------------------
let undoSnapshot = null;
let undoToastTimer = null;
let undoToastEl = null;

function clearUndoToast() {
  if (undoToastTimer) { clearTimeout(undoToastTimer); undoToastTimer = null; }
  if (undoToastEl) { undoToastEl.remove(); undoToastEl = null; }
  undoSnapshot = null;
}

function showUndoToast(snapshot) {
  clearUndoToast();
  undoSnapshot = snapshot;
  undoToastEl = document.createElement('div');
  undoToastEl.className = 'undo-toast';
  const label = document.createElement('span');
  label.textContent = snapshot.length + (snapshot.length === 1 ? ' change discarded' : ' changes discarded');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-ghost';
  btn.textContent = 'Undo';
  btn.addEventListener('click', undoDiscard);
  undoToastEl.appendChild(label);
  undoToastEl.appendChild(btn);
  document.body.appendChild(undoToastEl);
  requestAnimationFrame(() => undoToastEl.classList.add('show'));
  undoToastTimer = setTimeout(clearUndoToast, 10000);
}

function undoDiscard() {
  if (!undoSnapshot) return;
  const snapshot = undoSnapshot;
  const scrollY = window.scrollY;
  snapshot.forEach(u => {
    const f = findItem(u.itemId);
    if (f) f.item.qty = u.quantity;
  });
  render();
  window.scrollTo(0, scrollY);
  updateOverview();
  updateDirty();
  flushDraftWrite();
  bumpDataGeneration();
  clearUndoToast();
}

function discardChanges(explicitScrollY) {
  const snapshot = dirtyUpdates();
  if (!snapshot.length) return;
  const scrollY = explicitScrollY !== undefined ? explicitScrollY : window.scrollY;
  revertAll();
  window.scrollTo(0, scrollY);
  clearDraft();
  bumpDataGeneration();
  showUndoToast(snapshot);
}

// A discard that throws away more than a handful of rows gets a
// confirmation first (the 10s Undo still covers it either way); a
// small discard just happens immediately.
const DISCARD_CONFIRM_THRESHOLD = 5;

function confirmAndDiscard(explicitScrollY) {
  const n = dirtyUpdates().length;
  if (!n) return;
  if (n > DISCARD_CONFIRM_THRESHOLD) {
    openConfirm(
      `Discard ${n} changes?`,
      'This clears every unsaved edit on this screen. You can still Undo for 10 seconds after.',
      () => discardChanges(explicitScrollY),
      'Discard'
    );
  } else {
    discardChanges(explicitScrollY);
  }
}

const dirtyBar = document.getElementById('dirtyBar');
const dirtyBarCount = document.getElementById('dirtyBarCount');
document.getElementById('dirtyBarDiscard').addEventListener('click', () => confirmAndDiscard());
document.getElementById('dirtyBarSave').addEventListener('click', doSave);

function setActive(iid) {
  if (activeItemId === iid) return;
  if (activeItemId) {
    const r = document.querySelector(`.item-row[data-item-id="${cssEscape(activeItemId)}"]`);
    if (r) r.classList.remove('active');
  }
  activeItemId = iid;
  const r = document.querySelector(`.item-row[data-item-id="${cssEscape(iid)}"]`);
  if (r) r.classList.add('active');
}

function clearActive() {
  if (activeItemId) {
    const r = document.querySelector(`.item-row[data-item-id="${cssEscape(activeItemId)}"]`);
    if (r) r.classList.remove('active');
    activeItemId = null;
  }
}

document.addEventListener('click', e => {
  if (!e.target.closest('.item-row')) clearActive();
});

      function refreshItem(id) {
        const f = findItem(id);
        if (!f) return;
        const { item } = f;
        const row = document.querySelector(`.item-row[data-item-id="${cssEscape(id)}"]`);
        if (!row) return;
        const ne = row.querySelector('.item-name');
        ne.innerHTML = escapeHtml(item.name) + (item.custom ? '<span class="custom-tag">Custom</span>' : '');
        updateWasLink(ne, item);
        const q = row.querySelector('.qty-value');
        if (q) {
          q.value = item.qty;
          q.className = 'qty-value qty-input ' + qtyClass(item.qty);
        }

        const rem = row.querySelector('.qty-remaining');
        if (rem) {
          const hasRemainder = Number(item.remainingVolume) > 0 || Math.floor(Number(item.qty)) !== Number(item.qty);
          if (item.remainingVolume !== undefined && item.remainingVolume !== null && item.remainingVolumeUnit && hasRemainder) {
            const wholeUnits = Math.floor(Number(item.qty) || 0);
            rem.textContent = formatStockRemainder(wholeUnits, item.unit, item.remainingVolume, item.remainingVolumeUnit);
            rem.classList.remove('hidden');
          } else {
            rem.classList.add('hidden');
          }
        }

        row.classList.toggle('is-pending', item.qty !== item.lastConfirmedQty);
        row.dataset.itemName = item.name.toLowerCase();
      }

function refreshCat(cid) {
  const c = findCat(cid);
  if (!c) return;
  const card = document.querySelector(`.cat-card[data-cat-id="${cssEscape(cid)}"]`);
  if (!card) return;
  const bi = card.querySelector('.cat-body-inner');
  bi.innerHTML = '';
  c.items.forEach(it => bi.appendChild(renderItemRow(c, it)));
  const ce = card.querySelector('.cat-count b');
  if (ce) ce.textContent = c.items.length;
  const ct = card.querySelector('.cat-count');
  if (ct) {
    const s = c.items.length === 1 ? ' item' : ' items';
    ct.innerHTML = '<b>' + c.items.length + '</b>' + s;
  }
}

function appendCat(cat) {
  const card = renderCat(cat);
  rootEl.appendChild(card);
  const h = card.querySelector('.cat-header');
  accordionToggle(rootEl, card, h, true, { onCollapse: (o) => { if (o.dataset.catId) expandedState[o.dataset.catId] = false; } });
  expandedState[cat.id] = true;
  try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(expandedState)); } catch (e) { }
  applySearchFilter();
  updateOverview();
}

function removeCat(cid) {
  const card = document.querySelector(`.cat-card[data-cat-id="${cssEscape(cid)}"]`);
  if (card) card.remove();
  delete expandedState[cid];
  try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(expandedState)); } catch (e) { }
  updateOverview();
  saveCache();
}

function moveItem(iid, ocid, ncid) {
  const oc = findCat(ocid);
  const nc = findCat(ncid);
  if (!oc || !nc) return;
  const idx = oc.items.findIndex(i => i.id === iid);
  if (idx === -1) return;
  const item = oc.items[idx];
  oc.items.splice(idx, 1);
  nc.items.push(item);
  refreshCat(ocid);
  refreshCat(ncid);
  updateOverview();
  applySearchFilter();
}

function appendItem(cid, item) {
  const c = findCat(cid);
  if (!c) return;
  c.items.push(item);
  const card = document.querySelector(`.cat-card[data-cat-id="${cssEscape(cid)}"]`);
  if (card) {
    card.querySelector('.cat-body-inner').appendChild(renderItemRow(c, item));
    const ce = card.querySelector('.cat-count b');
    if (ce) ce.textContent = c.items.length;
    const ct = card.querySelector('.cat-count');
    if (ct) {
      const s = c.items.length === 1 ? ' item' : ' items';
      ct.innerHTML = '<b>' + c.items.length + '</b>' + s;
    }
  }
  updateOverview();
  applySearchFilter();
}

function removeItem(iid) {
  const f = findItem(iid);
  if (!f) return;
  const { cat, item } = f;
  const idx = cat.items.indexOf(item);
  if (idx !== -1) cat.items.splice(idx, 1);
  const row = document.querySelector(`.item-row[data-item-id="${cssEscape(iid)}"]`);
  if (row) row.remove();
  const card = document.querySelector(`.cat-card[data-cat-id="${cssEscape(cat.id)}"]`);
  if (card) {
    const ce = card.querySelector('.cat-count b');
    if (ce) ce.textContent = cat.items.length;
    const ct = card.querySelector('.cat-count');
    if (ct) {
      const s = cat.items.length === 1 ? ' item' : ' items';
      ct.innerHTML = '<b>' + cat.items.length + '</b>' + s;
    }
  }
  updateOverview();
  updateDirty();
  applySearchFilter();
  saveCache();
}

const searchInput = document.getElementById('searchInput');
searchInput.addEventListener('input', applySearchFilter);

function applySearchFilter() {
  const q = searchInput.value.trim().toLowerCase();
  let any = false;
  state.categories.forEach(c => {
    const card = rootEl.querySelector(`.cat-card[data-cat-id="${cssEscape(c.id)}"]`);
    if (!card) return;
    let vc = 0;
    c.items.forEach(it => {
      const row = card.querySelector(`.item-row[data-item-id="${cssEscape(it.id)}"]`);
      if (!row) return;
      const m = !q || it.name.toLowerCase().includes(q);
      row.classList.toggle('is-hidden-search', !m);
      if (m) vc++;
    });
    const empty = q && vc === 0;
    card.classList.toggle('is-empty-search', empty);
    if (!empty) any = true;
    if (q && vc > 0) card.classList.add('expanded');
    else if (!q) card.classList.toggle('expanded', !!expandedState[c.id]);
  });
  document.getElementById('emptyState').classList.toggle('show', q && !any);
}

const arModalOverlay = document.getElementById('adjustReasonModalOverlay');
const arList = document.getElementById('adjustReasonList');
const arConfirmBtn = document.getElementById('adjustReasonConfirm');
const arCancelBtn = document.getElementById('adjustReasonCancel');
const arBulkIncreaseSelect = document.getElementById('adjustReasonBulkIncreaseSelect');
const arBulkDecreaseSelect = document.getElementById('adjustReasonBulkDecreaseSelect');
const arBulkIncreaseRow = document.getElementById('adjustReasonBulkIncreaseRow');
const arBulkDecreaseRow = document.getElementById('adjustReasonBulkDecreaseRow');
const arSharedNote = document.getElementById('adjustReasonSharedNote');
const arRowsToggle = document.getElementById('adjustReasonRowsToggle');
const arDiscardLink = document.getElementById('adjustReasonDiscard');

// Scroll position of the inventory list at the moment the modal opened,
// so Cancel (and the Discard link inside the modal) can put the user
// back where they were instead of appearing to jump to the top - see
// the restore in arCancelBtn and arDiscardLink below.
let arSavedScrollY = 0;

// A reason needing a note (any "Other") used to require its own
// separate note textarea per row (Bug C fix). One shared note now
// covers every row that currently has such a reason selected, however
// that reason was set - via a bulk select or by hand on one row.
const ROWS_COLLAPSE_THRESHOLD = 8;
let arRowsExpanded = false;

// Whether a reason needs a note. Uses the requiresNote flag the server
// sends with each reason (generalizes beyond "Other" to e.g. Borrowed/
// Paid back); falls back to the old 'other_' string match only if the
// flag is missing (a server that hasn't migrated yet).
function reasonRequiresNote(value) {
  if (!value) return false;
  const inc = (appConfig.adjustmentReasons && appConfig.adjustmentReasons.increase) || [];
  const dec = (appConfig.adjustmentReasons && appConfig.adjustmentReasons.decrease) || [];
  const r = inc.find(x => x.value === value) || dec.find(x => x.value === value);
  if (r && typeof r.requiresNote === 'boolean') return r.requiresNote;
  return value.includes('other_') || value === 'Other';
}

// Reasons that ask specifically about another place (borrowing/lending) -
// the shared note field's placeholder calls this out instead of the
// generic "Reason note (required)" text.
const PLACE_NOTE_REASONS = new Set(['borrowed', 'paid_back', 'lent_out', 'lent_returned']);

function reasonLabelFor(value) {
  const inc = (appConfig.adjustmentReasons && appConfig.adjustmentReasons.increase) || [];
  const dec = (appConfig.adjustmentReasons && appConfig.adjustmentReasons.decrease) || [];
  const r = inc.find(x => x.value === value) || dec.find(x => x.value === value);
  return r ? r.label : value;
}

function updateRowsCollapseAndSummary() {
  const rows = Array.from(arList.querySelectorAll('.adjust-reason-row'));
  if (rows.length <= ROWS_COLLAPSE_THRESHOLD) {
    arRowsToggle.classList.add('hidden');
    arList.classList.remove('hidden');
    return;
  }
  arRowsToggle.classList.remove('hidden');
  arList.classList.toggle('hidden', !arRowsExpanded);
  const values = rows.map(r => r.querySelector('.adjust-reason-select').value);
  const allSame = values.every(v => v && v === values[0]);
  const summary = allSame
    ? `${rows.length} items, all: ${escapeHtml(reasonLabelFor(values[0]))}`
    : `${rows.length} items, mixed reasons`;
  arRowsToggle.textContent = summary + (arRowsExpanded ? ' — Hide details' : ' — Show details');
}

arRowsToggle.addEventListener('click', () => {
  arRowsExpanded = !arRowsExpanded;
  updateRowsCollapseAndSummary();
});

function updateSharedNoteVisibility() {
  const values = Array.from(arList.querySelectorAll('.adjust-reason-select')).map(sel => sel.value);
  const anyOther = values.some(v => reasonRequiresNote(v));
  arSharedNote.classList.toggle('hidden', !anyOther);
  arSharedNote.placeholder = values.some(v => PLACE_NOTE_REASONS.has(v))
    ? 'Note (required) - e.g. which place'
    : 'Reason note (required)';
  if (!anyOther) arSharedNote.value = '';
}

function openAdjustReasonModal(updates) {
  arSavedScrollY = window.scrollY;
  pendingAdjustmentUpdates = updates;
  arList.innerHTML = '';
  arSharedNote.value = '';
  arRowsExpanded = updates.length <= ROWS_COLLAPSE_THRESHOLD;
  updates.forEach(u => {
    const f = findItem(u.itemId);
    const name = f ? f.item.name : 'Item';
    const oldQty = f ? f.item.lastConfirmedQty : 0;
    const row = document.createElement('div');
    row.className = 'adjust-reason-row';
    row.dataset.itemId = u.itemId;
    const direction = u.quantity > oldQty ? 'increase' : 'decrease';
    row.dataset.direction = direction;
    const reasons = (appConfig.adjustmentReasons && appConfig.adjustmentReasons[direction]) || [];
    row.innerHTML = `
      <div class="adjust-reason-header">
        <span class="adjust-reason-name">${escapeHtml(name)}</span>
        <span class="adjust-reason-delta">${oldQty} → ${u.quantity}</span>
      </div>
      <select class="adjust-reason-select">
        <option value="">-- Select reason --</option>
        ${reasons.map(r => `<option value="${escapeHtml(r.value)}">${escapeHtml(r.label)}</option>`).join('')}
      </select>
    `;
    const sel = row.querySelector('.adjust-reason-select');
    sel.addEventListener('change', () => {
      updateSharedNoteVisibility();
      updateRowsCollapseAndSummary();
      validateAdjustReasonForm();
      // This row's own reason just changed - the bulk dropdown for its
      // direction needs to reflect whether its rows still agree.
      syncBulkSelectDisplay(direction);
    });
    arList.appendChild(row);
  });
  arSharedNote.addEventListener('input', validateAdjustReasonForm);
  populateBulkReasonSelects(updates);
  updateSharedNoteVisibility();
  updateRowsCollapseAndSummary();
  validateAdjustReasonForm();
  openModal(arModalOverlay);
}

// Sentinel for the bulk select's own "rows disagree" display state -
// a disabled option, so the user can't pick it directly, only land on
// it programmatically when the rows of that direction no longer share
// one reason.
const BULK_DIFFERENT_REASONS = '__different__';

function populateBulkReasonSelects(updates) {
  const inc = (appConfig.adjustmentReasons && appConfig.adjustmentReasons.increase) || [];
  const dec = (appConfig.adjustmentReasons && appConfig.adjustmentReasons.decrease) || [];
  const opts = reasons => '<option value="">-- Select reason --</option>'
    + `<option value="${BULK_DIFFERENT_REASONS}" disabled>Different reasons</option>`
    + reasons.map(r => `<option value="${escapeHtml(r.value)}">${escapeHtml(r.label)}</option>`).join('');
  arBulkIncreaseSelect.innerHTML = opts(inc);
  arBulkDecreaseSelect.innerHTML = opts(dec);
  const hasDirection = direction => Array.from(arList.querySelectorAll('.adjust-reason-row')).some(r => r.dataset.direction === direction);
  arBulkIncreaseRow.classList.toggle('hidden', !hasDirection('increase'));
  arBulkDecreaseRow.classList.toggle('hidden', !hasDirection('decrease'));
  syncBulkSelectDisplay('increase');
  syncBulkSelectDisplay('decrease');
}

// Whether every row of `direction` currently shares the same reason:
// 'none' (nothing chosen for that direction yet), 'same' (with the
// shared value), or 'different'.
function bulkReasonStateFor(direction) {
  const values = Array.from(arList.querySelectorAll('.adjust-reason-row'))
    .filter(row => row.dataset.direction === direction)
    .map(row => row.querySelector('.adjust-reason-select').value);
  if (values.every(v => !v)) return { state: 'none' };
  if (values.every(v => v === values[0])) return { state: 'same', value: values[0] };
  return { state: 'different' };
}

// Keeps the "All increases"/"All decreases" dropdown showing the
// reason that was just applied (bug 3): it must NOT reset itself to
// the placeholder after applying, and must show "Different reasons"
// rather than the placeholder once an individual row diverges.
function syncBulkSelectDisplay(direction) {
  const sel = direction === 'increase' ? arBulkIncreaseSelect : arBulkDecreaseSelect;
  if (!sel) return;
  const result = bulkReasonStateFor(direction);
  sel.value = result.state === 'same' ? result.value
    : result.state === 'different' ? BULK_DIFFERENT_REASONS
    : '';
}

function applyBulkReason(direction, value) {
  if (!value || value === BULK_DIFFERENT_REASONS) return;
  arList.querySelectorAll('.adjust-reason-row').forEach(row => {
    if (row.dataset.direction !== direction) return;
    const sel = row.querySelector('.adjust-reason-select');
    sel.value = value;
  });
  updateSharedNoteVisibility();
  updateRowsCollapseAndSummary();
  validateAdjustReasonForm();
  syncBulkSelectDisplay(direction);
}

arBulkIncreaseSelect.addEventListener('change', () => applyBulkReason('increase', arBulkIncreaseSelect.value));
arBulkDecreaseSelect.addEventListener('change', () => applyBulkReason('decrease', arBulkDecreaseSelect.value));

function validateAdjustReasonForm() {
  const rows = arList.querySelectorAll('.adjust-reason-row');
  let allValid = rows.length > 0;
  let anyOther = false;
  rows.forEach(row => {
    const sel = row.querySelector('.adjust-reason-select');
    if (!sel.value) { allValid = false; return; }
    if (reasonRequiresNote(sel.value)) anyOther = true;
  });
  if (anyOther && !arSharedNote.value.trim()) allValid = false;
  arConfirmBtn.disabled = !allValid;
}

arCancelBtn.addEventListener('click', () => {
  closeModal(arModalOverlay);
  pendingAdjustmentUpdates = [];
  window.scrollTo(0, arSavedScrollY);
});

arDiscardLink.addEventListener('click', () => {
  closeModal(arModalOverlay);
  pendingAdjustmentUpdates = [];
  confirmAndDiscard(arSavedScrollY);
});

      arConfirmBtn.addEventListener('click', async () => {
        const rows = arList.querySelectorAll('.adjust-reason-row');
        const sharedNote = arSharedNote.value.trim();
        const payload = [];
        rows.forEach(row => {
          const itemId = row.dataset.itemId;
          const sel = row.querySelector('.adjust-reason-select');
          const u = pendingAdjustmentUpdates.find(x => x.itemId === itemId);
          if (u) payload.push({ itemId: u.itemId, quantity: u.quantity, reason: sel.value, note: reasonRequiresNote(sel.value) ? sharedNote : '' });
        });
        arConfirmBtn.disabled = true; arConfirmBtn.textContent = 'Saving…';
        isSaving = true; svBtn.disabled = true; svBtn.classList.add('is-saving'); document.getElementById('saveBtnLabel').textContent = 'Saving…';
        try {
          const result = await api.saveStock(payload);
          clearSessionCache(CACHE_KEYS.inventory);
          setOnline(true);
          bumpDataGeneration();

          // Close immediately - don't make the user wait on a refetch
          // just to see the modal go away.
          closeModal(arModalOverlay);
          window.scrollTo(0, arSavedScrollY);
          pendingAdjustmentUpdates = [];
          toast('Inventory adjustment saved.');

          // Bug B fix: the save succeeded as one all-or-nothing batch
          // (ok:true means every row in `payload` was accepted), so
          // confirm each saved row from the payload itself right away -
          // don't leave it marked dirty until a refetch comes back.
          // Without this, the backend's response never carries the new
          // quantities (saveStock only ever returns {ok:true}, no
          // `items`), so every save fell into the refetch-only branch
          // below with the row still dirty; mergeServerInventory then
          // compared the server's (now-updated) qty against the row's
          // stale pre-save lastConfirmedQty and raised a false "Server
          // now: X" badge on the very row that was just saved.
          payload.forEach(p => {
            const f = findItem(p.itemId);
            if (!f) return;
            f.item.lastConfirmedQty = p.quantity;
            f.item.qty = p.quantity;
            delete f.item.elsewhereQty;
            updateItemRowUI(f.item.id, f.item);
          });
          updateOverview();
          updateDirty();
          flushDraftWrite();

          const returnedItems = result && Array.isArray(result.items) ? result.items : null;
          if (!returnedItems) {
            // The save response doesn't carry quantities beyond what we
            // already confirmed above - refetch once in the background
            // (no full-screen spinner) only to pick up any other rows
            // that changed server-side meanwhile.
            await refreshInventoryFromServer(false);
            flushDraftWrite();
          }
        } catch (e) {
          setOnline(false);
          toast(e.message || 'Failed to save inventory.', true);
        } finally {
          arConfirmBtn.disabled = false; arConfirmBtn.textContent = 'Save Changes';
          isSaving = false; svBtn.disabled = false; svBtn.classList.remove('is-saving'); document.getElementById('saveBtnLabel').textContent = 'Save Changes';
        }
      });

function doSave() {
  if (isSaving) return;
  const u = dirtyUpdates();
  if (!u.length) return;
  openAdjustReasonModal(u);
}

// -------------------------------------------------------------------
// Keyboard-overlap fix: on a touch device, the dirty bar and bottom
// nav (both position:fixed) float over the on-screen number keyboard
// instead of the page resizing around it. While a qty input is
// focused, hide both via #app.kbd-open (see styles.css) and restore
// them on blur - including the iOS keyboard's Done checkmark, which
// blurs the input rather than firing any other event. Delegated on
// rootEl so it covers every row, including ones rendered later.
// Desktop (pointer: fine) never gets kbd-open, so nothing changes
// there. Tapping +/- never blurs a focused input (its pointerdown
// handler calls preventDefault()), so it never triggers this either.
// -------------------------------------------------------------------
const COARSE_POINTER = window.matchMedia('(pointer: coarse)');
let kbdCloseTimer = null;

function setKeyboardOpen(open) {
  appEl.classList.toggle('kbd-open', open);
}

rootEl.addEventListener('focusin', e => {
  if (!COARSE_POINTER.matches) return;
  const input = e.target.closest('.qty-value.qty-input');
  if (!input) return;
  if (kbdCloseTimer) { clearTimeout(kbdCloseTimer); kbdCloseTimer = null; }
  setKeyboardOpen(true);
  setTimeout(() => input.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
});

rootEl.addEventListener('focusout', e => {
  if (!COARSE_POINTER.matches) return;
  if (!e.target.closest('.qty-value.qty-input')) return;
  // Defer: if focus is landing straight on another qty input (Enter-
  // to-next-field, or tapping a different row), the keyboard never
  // actually closes - don't flash the bar/nav back open in between.
  kbdCloseTimer = setTimeout(() => {
    const active = document.activeElement;
    if (!(active && active.classList && active.classList.contains('qty-input'))) {
      setKeyboardOpen(false);
    }
    kbdCloseTimer = null;
  }, 50);
});

svBtn.addEventListener('click', doSave);
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (isDirty) doSave();
  }
});
window.addEventListener('beforeunload', e => {
  if (isDirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

document.getElementById('resetBtn').addEventListener('click', () => openModal(document.getElementById('resetModalOverlay')));
document.getElementById('resetCancel').addEventListener('click', () => closeModal(document.getElementById('resetModalOverlay')));
document.getElementById('resetConfirm').addEventListener('click', () => {
  state.categories.forEach(c => c.items.forEach(it => { it.qty = 0; }));
  render();
  closeModal(document.getElementById('resetModalOverlay'));
  toast('All quantities set to 0 — press Save Changes to apply.');
});

document.getElementById('exportBtn').addEventListener('click', async () => {
  try {
    const blob = await api.exportInventory();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'inventory_export.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('Inventory exported.');
  } catch (e) {
    toast(e.message || 'Export failed', true);
  }
});

      // -------------------------------------------------------------
      // Stale-while-revalidate (Bug 5 fix)
      //
      // The cache (session or local) is shown instantly, but it is no
      // longer treated as a reason to skip fetching: loadInventory()
      // always goes to the server in the background, refreshInventoryFromServer()
      // re-runs every 60s while the tab is visible and nothing is
      // saving (and once more whenever the tab becomes visible again),
      // and rows the user is actively editing are never overwritten -
      // see mergeServerInventory()'s "elsewhere" tracking below.
      // -------------------------------------------------------------
      let inventoryPollTimer = null;
      let expandedStateInitialized = false;

      function initExpandedState() {
        if (expandedStateInitialized) return;
        expandedStateInitialized = true;
        try { const r = localStorage.getItem(EXPANDED_KEY); expandedState = r ? JSON.parse(r) : {}; } catch (e) { expandedState = {}; }
        if (!Object.keys(expandedState).length && state.categories[0]) expandedState[state.categories[0].id] = true;
        // Accordion: at most one category open (older saved state may have several).
        let seenOpen = false;
        Object.keys(expandedState).forEach(k => { if (expandedState[k]) { if (seenOpen) expandedState[k] = false; seenOpen = true; } });
      }

      function normalizeServerCategories(cats) {
        const arr = (cats && Array.isArray(cats.categories)) ? cats.categories : (Array.isArray(cats) ? cats : []);
        return arr.map(c => ({
          id: c.id, name: c.name, icon: c.icon || 'default',
          items: (c.items || []).map(it => ({
            id: it.id, name: it.name, qty: Number(it.qty) || 0, custom: !!it.custom, unit: it.unit || undefined,
            volume: it.volume !== undefined ? it.volume : undefined, volumeUnit: it.volumeUnit || undefined,
            salesVolume: it.salesVolume, salesVolumeUnit: it.salesVolumeUnit || null, servingName: it.servingName || null, showSalesAs: it.showSalesAs || 'auto', prepRecipeId: it.prepRecipeId || null,
            remainingVolume: it.remainingVolume, remainingVolumeUnit: it.remainingVolumeUnit || null,
            containerVolume: it.containerVolume, editable: it.editable, locked: it.locked
          }))
        }));
      }

      // Merge freshly-fetched server categories into state.categories.
      // A row the user hasn't touched (qty === lastConfirmedQty) is
      // simply replaced with the server's values. A row with an
      // unsaved edit keeps that edit untouched; if a LATER server
      // response (one received after this page's own first response -
      // see sessionBaselineEstablished below) has moved since we last
      // confirmed it, elsewhereQty is set so the row can show "Server
      // now: N" instead of silently overwriting what the user typed.
      //
      // Bug B fix: a cached copy (session cache or the long-term
      // localStorage cache) can be stale relative to the server - most
      // dramatically right after a database wipe. It must never be
      // treated as a "changed elsewhere" baseline. The very first
      // server response actually received in this page's lifetime
      // always rebases lastConfirmedQty silently (keeping any already-
      // dirty qty), whether state.categories was empty or came from a
      // cache; only a response after that first one can raise the
      // badge.
      let sessionBaselineEstablished = false;

      function markSessionBaselineEstablished() {
        sessionBaselineEstablished = true;
      }

      function mergeServerInventory(serverCats) {
        const isFirstResponseThisSession = !sessionBaselineEstablished;
        sessionBaselineEstablished = true;

        if (!state.categories.length) {
          state.categories = serverCats.map(c => ({ ...c, items: c.items.map(it => ({ ...it, lastConfirmedQty: it.qty })) }));
          return;
        }
        const prevById = new Map();
        state.categories.forEach(c => c.items.forEach(it => prevById.set(it.id, it)));

        state.categories = serverCats.map(c => ({
          id: c.id, name: c.name, icon: c.icon,
          items: c.items.map(serverIt => {
            const prev = prevById.get(serverIt.id);
            if (!prev) return { ...serverIt, lastConfirmedQty: serverIt.qty };
            const dirty = prev.qty !== prev.lastConfirmedQty;
            if (!dirty) return { ...serverIt, qty: serverIt.qty, lastConfirmedQty: serverIt.qty };
            if (isFirstResponseThisSession) {
              return { ...serverIt, qty: prev.qty, lastConfirmedQty: serverIt.qty };
            }
            const elsewhereQty = serverIt.qty !== prev.lastConfirmedQty ? serverIt.qty : prev.elsewhereQty;
            const merged = { ...serverIt, qty: prev.qty, lastConfirmedQty: serverIt.qty };
            if (elsewhereQty !== undefined) merged.elsewhereQty = elsewhereQty;
            return merged;
          })
        }));
      }

      function structureMatches(prevCats, newCats) {
        if (prevCats.length !== newCats.length) return false;
        for (let i = 0; i < prevCats.length; i++) {
          if (prevCats[i].id !== newCats[i].id) return false;
          const pi = prevCats[i].items, ni = newCats[i].items;
          if (pi.length !== ni.length) return false;
          for (let j = 0; j < pi.length; j++) if (pi[j].id !== ni[j].id) return false;
        }
        return true;
      }

      function renderElsewhereBadge(row, item) {
        const ne = row.querySelector('.item-name');
        if (!ne) return;
        let badge = ne.querySelector('.changed-elsewhere-badge');
        if (item.elsewhereQty !== undefined && item.elsewhereQty !== null) {
          if (!badge) {
            badge = document.createElement('span');
            badge.className = 'changed-elsewhere-badge';
            ne.appendChild(badge);
          }
          badge.textContent = `Server now: ${item.elsewhereQty}`;
        } else if (badge) {
          badge.remove();
        }
      }

      // Patch a single row in place from the latest merged state,
      // without disturbing a row that's mid-edit (dirty) or focused -
      // unlike refreshItem(), this is safe to call on every row on
      // every background refresh.
      function refreshItemFromServer(id) {
        const f = findItem(id);
        if (!f) return;
        const { item } = f;
        const row = document.querySelector(`.item-row[data-item-id="${cssEscape(id)}"]`);
        if (!row) return;
        const dirty = item.qty !== item.lastConfirmedQty;

        const ne = row.querySelector('.item-name');
        if (ne) {
          ne.innerHTML = escapeHtml(item.name) + (item.custom ? '<span class="custom-tag">Custom</span>' : '');
          updateWasLink(ne, item);
        }

        const q = row.querySelector('.qty-value');
        if (q && !dirty && document.activeElement !== q) {
          q.value = item.qty;
          q.className = 'qty-value qty-input ' + qtyClass(item.qty);
        }

        const rem = row.querySelector('.qty-remaining');
        if (rem && !dirty) {
          const hasRemainder = Number(item.remainingVolume) > 0 || Math.floor(Number(item.qty)) !== Number(item.qty);
          if (item.remainingVolume !== undefined && item.remainingVolume !== null && item.remainingVolumeUnit && hasRemainder) {
            const wholeUnits = Math.floor(Number(item.qty) || 0);
            rem.textContent = formatStockRemainder(wholeUnits, item.unit, item.remainingVolume, item.remainingVolumeUnit);
            rem.classList.remove('hidden');
          } else {
            rem.classList.add('hidden');
          }
        }

        row.classList.toggle('is-pending', dirty);
        row.dataset.itemName = item.name.toLowerCase();
        renderElsewhereBadge(row, item);
      }

      function patchAllRows() {
        state.categories.forEach(c => c.items.forEach(it => refreshItemFromServer(it.id)));
        updateOverview();
      }

      // Sequence guard (Bug B fix): a refresh/poll request that started
      // before the last save finished - or before the last local
      // discard - can resolve AFTER it, carrying data from before that
      // save/discard. Applying it then would silently revert the just-
      // confirmed value (and could mark it "changed elsewhere" to make
      // it worse). dataGeneration bumps on every save and every
      // discard/undo; a response captured under an older generation is
      // dropped instead of merged.
      let dataGeneration = 0;
      window.refreshInventory = refreshInventoryFromServer;
      function bumpDataGeneration() {
        dataGeneration++;
      }

      async function refreshInventoryFromServer(isInitial, background = false) {
        if (!authToken) return;
        const prevStructure = state.categories.map(c => ({ id: c.id, items: c.items.map(it => ({ id: it.id })) }));
        const myGeneration = dataGeneration;
        try {
          const normalized = normalizeServerCategories(await (background ? api.loadStockBackground() : api.loadStock()));
          if (myGeneration !== dataGeneration) return;
          const matches = structureMatches(prevStructure, normalized);
          mergeServerInventory(normalized);
          const restoredCount = restoreDraftOnto(state.categories);
          saveCache();
          setSessionCache(CACHE_KEYS.inventory, state.categories);
          if (matches && !isInitial) {
            patchAllRows();
          } else {
            initExpandedState();
            render();
          }
          applySearchFilter();
          updateDirty();
          setOnline(true);
          if (restoredCount > 0) toast(`Restored ${restoredCount} unsaved count${restoredCount === 1 ? '' : 's'}.`);
        } catch (e) {
          if (isInitial) {
            if (state.categories.length > 0) {
              toast('Could not refresh inventory. Using cached data.', true);
            } else {
              document.getElementById('statusTitle').textContent = 'Could not load stock data';
              document.getElementById('statusMsg').textContent = e.message || 'Something went wrong.';
              document.getElementById('statusScreen').classList.remove('hidden');
              document.getElementById('loadingScreen').classList.add('fade-out');
              setOnline(false);
              return;
            }
          }
          setOnline(false);
        }
        if (isInitial) document.getElementById('loadingScreen').classList.add('fade-out');
      }

      // Background refresh: every 120 s, only while the page is visible AND the
      // user was active in the last 5 minutes. Otherwise it stops; when the user
      // comes back (activity / page visible again) it refreshes once and resumes.
      let inventoryPollPaused = false;
      function stopInventoryPolling() {
        if (inventoryPollTimer) { clearInterval(inventoryPollTimer); inventoryPollTimer = null; }
      }
      function startInventoryPolling() {
        if (inventoryPollTimer || !authToken) return;
        inventoryPollPaused = false;
        inventoryPollTimer = setInterval(() => {
          if (!authToken) { stopInventoryPolling(); return; }
          if (document.hidden || typeof sessionActiveWithin !== 'function' || !sessionActiveWithin(5 * 60 * 1000)) {
            stopInventoryPolling(); inventoryPollPaused = true; return;
          }
          if (isSaving) return;
          refreshInventoryFromServer(false, true);
        }, 120000);
      }
      window.resumeInventoryPolling = function () {
        if (!inventoryPollPaused || !authToken || document.hidden || isSaving) return;
        inventoryPollPaused = false;
        refreshInventoryFromServer(false);
        startInventoryPolling();
      };
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && authToken && !isSaving && !inventoryPollPaused) refreshInventoryFromServer(false);
      });

      async function loadInventory() {
        document.getElementById('loadingText').textContent = 'Loading inventory…';

        // Bug B fix: a cache snapshot is only ever useful to paint
        // something on screen before the very first real response of
        // this page's lifetime. If state.categories is already
        // populated - true every time this runs after the normal boot
        // (preloadWorkspace already ran), e.g. from a Sales Import or
        // Stock Intake save - the in-memory data is already at least as
        // fresh as any cache, and loading a cache over it would both
        // regress it and reintroduce the stale-baseline bug a cache
        // can carry. Only ever consult the cache on a genuine cold
        // start (nothing in memory yet).
        const alreadyHasData = state.categories.length > 0;
        const cachedInventory = alreadyHasData ? null : getSessionCache(CACHE_KEYS.inventory);
        let hadCache = alreadyHasData;
        if (cachedInventory) {
          state.categories = cachedInventory;
          hadCache = true;
        } else if (!alreadyHasData && loadCache()) {
          hadCache = true;
        }

        if (hadCache) {
          initExpandedState();
          render();
          document.getElementById('loadingScreen').classList.add('fade-out');
          applySearchFilter();
          updateDirty();
          setOnline(true);
        }

        await refreshInventoryFromServer(!hadCache);
        startInventoryPolling();
      }

// -------------------------------------------------------------------
// Pending Allocations (Bug 1 fix)
//
// Read path: listPendingAllocations() / getPendingAllocationDetails().
// Write path: resolvePendingAllocation() — an existing, unmodified,
// already-correct backend endpoint. No new allocation business logic
// is introduced here; this only wires the frontend to what the
// backend already does.
// -------------------------------------------------------------------
let resolvingAllocation = null;
let resolvingAllocationDetails = [];

async function loadPendingAllocations() {
  const container = document.getElementById('pendingAllocationsContainer');
  if (!container) return;
  if (!can('allocations', 'list')) {
    container.classList.add('hidden');
    return;
  }
  container.classList.remove('hidden');

  const list = document.getElementById('pendingAllocationsList');
  const emptyState = document.getElementById('pendingEmptyState');
  const badge = document.getElementById('pendingBadge');
  if (!list) return;

  list.innerHTML = '<div class="loading-spinner" style="margin:1.2rem auto;"></div>';
  if (emptyState) emptyState.classList.remove('show');

  try {
    const data = await api.listPendingAllocations();
    pendingAllocations = (data && Array.isArray(data.allocations)) ? data.allocations : [];
    renderPendingAllocations();
  } catch (e) {
    pendingAllocations = [];
    list.innerHTML = `<div class="empty-state show"><div>Could not load pending allocations. ${escapeHtml(e.message || '')}</div></div>`;
    if (badge) badge.classList.add('hidden');
  }
}

function renderPendingAllocations() {
  const list = document.getElementById('pendingAllocationsList');
  const emptyState = document.getElementById('pendingEmptyState');
  const badge = document.getElementById('pendingBadge');
  if (!list) return;

  if (!pendingAllocations.length) {
    list.innerHTML = '';
    if (emptyState) emptyState.classList.add('show');
    if (badge) badge.classList.add('hidden');
    return;
  }

  if (emptyState) emptyState.classList.remove('show');
  if (badge) {
    badge.textContent = pendingAllocations.length;
    badge.classList.remove('hidden');
  }

  list.innerHTML = '';
  pendingAllocations.forEach(a => {
    const card = document.createElement('div');
    card.className = 'pending-alloc-card';
    const cocktailLabel = a.cocktailCount === 1 ? '1 recipe' : `${a.cocktailCount || 0} recipes`;
    card.innerHTML = `
      <div class="alloc-header">
        <span class="alloc-name">${escapeHtml(a.categoryName || 'Category')}</span>
        <span class="alloc-short">Short ${a.totalRequired} ${escapeHtml(a.unit || '')}</span>
      </div>
      <div class="alloc-count">Affects ${escapeHtml(cocktailLabel)} · tap to resolve</div>
    `;
    if (can('allocations', 'resolve')) {
      card.addEventListener('click', () => openResolveAllocationModal(a));
    } else {
      card.style.cursor = 'default';
    }
    list.appendChild(card);
  });
}

function buildReplacementOptionsHtml(categoryId) {
  let html = '<option value="">-- Select replacement --</option>';
  state.categories.forEach(c => {
    if (categoryId && c.id !== categoryId) return;
    c.items.forEach(it => {
      html += `<option value="${it.id}">${escapeHtml(it.name)}</option>`;
    });
  });
  return html;
}

async function openResolveAllocationModal(allocation) {
  if (!can('allocations', 'resolve')) {
    toast('You do not have permission to resolve allocations.', true);
    return;
  }
  resolvingAllocation = allocation;
  resolvingAllocationDetails = [];
  const content = document.getElementById('resolveModalContent');
  const confirmBtn = document.getElementById('resolveConfirm');
  if (confirmBtn) confirmBtn.disabled = true;
  if (content) content.innerHTML = '<div class="loading-spinner" style="margin:1.2rem auto;"></div>';
  openModal(document.getElementById('resolveAllocationModal'));

  try {
    const data = await api.getPendingAllocationDetails(allocation.id);
    resolvingAllocationDetails = (data && Array.isArray(data.details)) ? data.details : [];
    renderResolveModalContent(allocation);
  } catch (e) {
    if (content) content.innerHTML = `<div class="empty-state show"><div>Could not load allocation details. ${escapeHtml(e.message || '')}</div></div>`;
  }
}

function renderResolveModalContent(allocation) {
  const content = document.getElementById('resolveModalContent');
  if (!content) return;

  if (!resolvingAllocationDetails.length) {
    content.innerHTML = '<div class="empty-state show"><div>No shortfall details found for this allocation.</div></div>';
    return;
  }

  content.innerHTML = '<p class="alloc-empty-hint">Choose which in-stock item should cover each shortfall below.</p>' +
    resolvingAllocationDetails.map(d => `
      <div class="replace-row" data-detail-id="${d.id}">
        <div>
          <div class="cocktail-name">${escapeHtml(d.recipeName || 'Recipe')}</div>
          <div class="replace-need">needs ${d.quantity} ${escapeHtml(d.unit || '')} of ${escapeHtml(d.inventoryItemName || 'ingredient')}</div>
        </div>
        <select class="resolve-replacement-select">${buildReplacementOptionsHtml(allocation.categoryId)}</select>
      </div>
    `).join('');

  content.querySelectorAll('.resolve-replacement-select').forEach(sel => {
    sel.addEventListener('change', validateResolveForm);
  });
  validateResolveForm();
}

function validateResolveForm() {
  const rows = document.querySelectorAll('#resolveModalContent .replace-row');
  let allValid = rows.length > 0;
  rows.forEach(row => {
    const sel = row.querySelector('.resolve-replacement-select');
    if (!sel || !sel.value) allValid = false;
  });
  const confirmBtn = document.getElementById('resolveConfirm');
  if (confirmBtn) confirmBtn.disabled = !allValid;
}

document.getElementById('resolveCancel').addEventListener('click', () => {
  closeModal(document.getElementById('resolveAllocationModal'));
  resolvingAllocation = null;
  resolvingAllocationDetails = [];
});

document.getElementById('resolveConfirm').addEventListener('click', async () => {
  if (!resolvingAllocation) return;
  const rows = document.querySelectorAll('#resolveModalContent .replace-row');
  const mappings = [];
  rows.forEach(row => {
    const sel = row.querySelector('.resolve-replacement-select');
    if (sel && sel.value) mappings.push({ detailId: row.dataset.detailId, newInventoryItemId: sel.value });
  });
  if (!mappings.length) return;

  const btn = document.getElementById('resolveConfirm');
  btn.disabled = true;
  btn.textContent = 'Resolving…';
  try {
    await api.resolvePendingAllocation(resolvingAllocation.id, mappings);
    toast('Allocation resolved. Stock updated.');
    closeModal(document.getElementById('resolveAllocationModal'));
    resolvingAllocation = null;
    resolvingAllocationDetails = [];
    clearSessionCache(CACHE_KEYS.inventory);
    await loadPendingAllocations();
    await loadInventory();
  } catch (e) {
    toast(e.message || 'Failed to resolve allocation.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Resolve';
  }
});

window.loadPendingAllocations = loadPendingAllocations;
window.renderPendingAllocations = renderPendingAllocations;
window.openResolveAllocationModal = openResolveAllocationModal;

window.rootEl = rootEl;
window.render = render;
window.renderCat = renderCat;
window.renderItemRow = renderItemRow;
window.renderItemRowOrig = renderItemRowOrig;
window.updateOverview = updateOverview;
window.changeQty = changeQty;
window.updateItemRowUI = updateItemRowUI;
window.dirtyUpdates = dirtyUpdates;
window.isDirtyFn = isDirtyFn;
window.updateDirty = updateDirty;
window.revertAll = revertAll;
window.setActive = setActive;
window.clearActive = clearActive;
window.refreshItem = refreshItem;
window.refreshCat = refreshCat;
window.appendCat = appendCat;
window.removeCat = removeCat;
window.moveItem = moveItem;
window.appendItem = appendItem;
window.removeItem = removeItem;
window.applySearchFilter = applySearchFilter;
window.openAdjustReasonModal = openAdjustReasonModal;
window.validateAdjustReasonForm = validateAdjustReasonForm;
window.doSave = doSave;
window.loadInventory = loadInventory;
window.setDraftIdentity = setDraftIdentity;
window.restoreDraftOnto = restoreDraftOnto;
window.clearDraft = clearDraft;
window.flushDraftWrite = flushDraftWrite;
window.markSessionBaselineEstablished = markSessionBaselineEstablished;
window.bumpDataGeneration = bumpDataGeneration;
window.mergeServerInventory = mergeServerInventory;
window.refreshInventoryFromServer = refreshInventoryFromServer;
window.patchAllRows = patchAllRows;