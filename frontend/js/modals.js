'use strict';

function openModal(o) {
  o.classList.add('open');
}

function closeModal(o) {
  o.classList.remove('open');
}

function openConfirm(title, bodyHtml, onConfirm, okLabel = 'Delete', cancelLabel = 'Cancel') {
  const ct = document.getElementById('confirmTitle');
  const cb = document.getElementById('confirmBody');
  const cok = document.getElementById('confirmOk');
  const ccancel = document.getElementById('confirmCancel');
  ct.textContent = title;
  cb.innerHTML = bodyHtml;
  cok.textContent = okLabel;
  ccancel.textContent = cancelLabel;
  confirmCallback = onConfirm;
  openModal(document.getElementById('confirmOverlay'));
}

document.getElementById('confirmCancel').addEventListener('click', () => {
  closeModal(document.getElementById('confirmOverlay'));
  confirmCallback = null;
});

document.getElementById('confirmOk').addEventListener('click', async () => {
  const cbFn = confirmCallback;
  const okLabel = document.getElementById('confirmOk').textContent;
  closeModal(document.getElementById('confirmOverlay'));
  confirmCallback = null;
  if (typeof cbFn === 'function') {
    const cok = document.getElementById('confirmOk');
    cok.disabled = true;
    cok.textContent = 'Working…';
    try {
      await cbFn();
    } finally {
      cok.disabled = false;
      cok.textContent = okLabel;
    }
  }
});

// -------------------------------------------------------------------
// Back-guard: lets a modal or full-screen page respond to the phone's
// back gesture (and to its own Cancel/backdrop) by closing itself,
// with an optional "Discard changes?" prompt, instead of letting the
// gesture navigate the real browser history. Only one of these is
// ever open at a time in this app (the Add Category dialog, or the
// Item page) - pushBackGuard() on open, then every way of leaving
// (Cancel, backdrop, Save, the back gesture) funnels through exactly
// one history.back() so the pushed state is always popped once.
// -------------------------------------------------------------------
let currentBackGuard = null;

function pushBackGuard({ isDirty, onLeave, discardBody }) {
  currentBackGuard = { isDirty, onLeave, discardBody, forceLeave: false };
  history.pushState({ scBackGuard: true }, '', location.href);
  return currentBackGuard;
}

function requestBackGuardLeave() {
  const g = currentBackGuard;
  if (!g) return;
  if (g.isDirty()) {
    openConfirm('Discard changes?', g.discardBody || 'You have unsaved changes.', () => {
      g.forceLeave = true;
      history.back();
    }, 'Discard', 'Keep editing');
  } else {
    g.forceLeave = true;
    history.back();
  }
}

function leaveBackGuardSilently() {
  const g = currentBackGuard;
  if (!g) return;
  g.forceLeave = true;
  history.back();
}

window.addEventListener('popstate', () => {
  const g = currentBackGuard;
  if (!g) return;
  if (!g.forceLeave && g.isDirty()) {
    // The phone's back gesture already moved history - re-push the
    // state we just left so the user visually stays put while the
    // prompt decides whether they actually leave.
    history.pushState({ scBackGuard: true }, '', location.href);
    openConfirm('Discard changes?', g.discardBody || 'You have unsaved changes.', () => {
      g.forceLeave = true;
      history.back();
    }, 'Discard', 'Keep editing');
    return;
  }
  currentBackGuard = null;
  g.onLeave();
});

function closeMenus() {
  const m = document.getElementById('contextMenu');
  m.classList.remove('open');
  m._anchor = null;
  document.querySelectorAll('.context-open').forEach(e => e.classList.remove('context-open'));
}

function openCtx(anchor, items) {
  closeMenus();
  const ctxMenu = document.getElementById('contextMenu');
  ctxMenu.innerHTML = '';
  items.forEach(it => {
    const b = document.createElement('button');
    b.className = 'context-menu-item' + (it.danger ? ' danger' : '');
    b.innerHTML = (it.icon || '') + '<span>' + escapeHtml(it.label) + '</span>';
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      closeMenus();
      if (typeof it.action === 'function') it.action();
    });
    ctxMenu.appendChild(b);
  });
  const r = anchor.getBoundingClientRect();
  const mh = ctxMenu.scrollHeight || 180;
  const mw = ctxMenu.scrollWidth || 180;
  let top = r.bottom + 4;
  let left = r.right - mw;
  if (left < 8) left = r.left;
  if (top + mh > window.innerHeight - 20) top = r.top - mh - 4;
  if (left + mw > window.innerWidth - 8) left = window.innerWidth - mw - 8;
  if (left < 8) left = 8;
  ctxMenu.style.top = top + 'px';
  ctxMenu.style.left = left + 'px';
  ctxMenu._anchor = anchor;
  anchor.classList.add('context-open');
  requestAnimationFrame(() => ctxMenu.classList.add('open'));
}

document.addEventListener('click', e => {
  const ctxMenu = document.getElementById('contextMenu');
  if (ctxMenu.classList.contains('open') && !ctxMenu.contains(e.target) && e.target !== ctxMenu._anchor) {
    closeMenus();
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('contextMenu').classList.contains('open')) {
    closeMenus();
  }
});

window.addEventListener('scroll', () => {
  if (document.getElementById('contextMenu').classList.contains('open')) closeMenus();
}, { passive: true });

window.addEventListener('resize', () => {
  if (document.getElementById('contextMenu').classList.contains('open')) closeMenus();
});

const modalOverlays = [
  'actionSheetOverlay', 'confirmOverlay', 'categoryDialogOverlay',
  'resetModalOverlay', 'recipeModalOverlay', 'resolveAllocationModal',
  'staffAddModalOverlay', 'staffEditModalOverlay', 'roleModalOverlay', 'batchModalOverlay', 'adjustReasonModalOverlay',
  'packageManagerModalOverlay', 'purchaseModalOverlay', 'purchaseDetailsModalOverlay', 'salesImportDetailsModalOverlay'
];

// Data-entry modals (Add/Rename Category, Recipe, Purchase, Package
// Manager, Add/Edit Staff, Reason for Changes, Resolve Pending
// Allocation) carry a `data-no-dismiss` attribute in index.html and are
// protected here from accidental dismissal. They can only be closed via
// their own Cancel/X button, a successful save, or (Category) the
// discard-confirmation back-guard above — never by clicking the backdrop
// or pressing Escape directly. Confirmation/info modals (Confirm, Action
// Sheet, Reset Quantities, Purchase Details, Sales Import Details) carry
// no such attribute and keep the original dismiss-anywhere behavior. One
// shared mechanism for all overlays, not a second modal system. (Edit
// Item / Add Item moved to the full-screen Item page - see
// inventory-config.js.)
modalOverlays.forEach(id => {
  const o = document.getElementById(id);
  if (o) {
    o.addEventListener('click', e => {
      if (e.target === o && !o.hasAttribute('data-no-dismiss')) closeModal(o);
    });
  }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    modalOverlays.forEach(id => {
      const o = document.getElementById(id);
      if (o && !o.hasAttribute('data-no-dismiss')) closeModal(o);
    });
  }
});

window.openModal = openModal;
window.closeModal = closeModal;
window.openConfirm = openConfirm;
window.closeMenus = closeMenus;
window.openCtx = openCtx;
window.pushBackGuard = pushBackGuard;
window.requestBackGuardLeave = requestBackGuardLeave;
window.leaveBackGuardSilently = leaveBackGuardSilently;