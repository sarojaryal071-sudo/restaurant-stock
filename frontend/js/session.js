'use strict';

// Idle session handling. Everything compares timestamps (never counts timer
// ticks), so a phone that slept is handled the moment the page wakes up.
// Only real user input counts as activity; timers never extend a session.
const SESSION_TOUCH_EVERY_MS = 4 * 60 * 1000;   // keep-alive at most this often
const SESSION_ACTIVE_WINDOW_MS = 5 * 60 * 1000; // background polling needs activity this recent
const SESSION_WARN_BEFORE_MS = 60 * 1000;
let sessionIdleMs = 15 * 60 * 1000;             // replaced by the server's idleMinutes
let sessionLastActivity = Date.now();
let sessionLastTouch = Date.now();
let sessionTouching = false;
let sessionEnded = false;
let sessionWarnEl = null;
let sessionDraftPrompt = false;

function sessionActiveWithin(ms) { return !!authToken && Date.now() - sessionLastActivity <= ms; }

function sessionStart() {
  sessionEnded = false;
  sessionLastActivity = sessionLastTouch = Date.now();
  sessionHideWarning();
}

function sessionTouch() {
  if (!authToken || sessionTouching) return;
  sessionTouching = true;
  sessionLastTouch = Date.now();
  apiCall('POST', '/session/touch', {}).then(r => {
    if (r && r.idleMinutes > 0) sessionIdleMs = r.idleMinutes * 60 * 1000;
  }).catch(() => { /* a SESSION_EXPIRED reply is handled inside apiCall */ })
    .then(() => { sessionTouching = false; });
}

function sessionOnActivity() {
  if (!authToken || sessionEnded) return;
  const now = Date.now();
  if (now - sessionLastActivity >= sessionIdleMs) { sessionEnd('Signed out after ' + Math.round(sessionIdleMs / 60000) + ' minutes of inactivity.'); return; }
  sessionLastActivity = now;
  if (sessionWarnEl) { sessionHideWarning(); sessionTouch(); }
  else if (now - sessionLastTouch > SESSION_TOUCH_EVERY_MS) sessionTouch();
  if (typeof resumeInventoryPolling === 'function') resumeInventoryPolling();
}

['pointerdown', 'keydown', 'touchstart', 'scroll', 'wheel'].forEach(ev =>
  window.addEventListener(ev, sessionOnActivity, { capture: true, passive: true }));
document.addEventListener('visibilitychange', () => { if (!document.hidden) sessionOnActivity(); });

// ---- Unsaved counts: the existing draft (inventory.js) is flushed by clearAuth();
// here we only remember that a forced sign-out happened so the next login asks first.
function sessionDraftFlag() { return 'sc:draftPrompt'; }
function sessionNoteDraft() {
  try {
    if (typeof flushDraftWrite === 'function') flushDraftWrite();
    const key = typeof draftKey === 'function' ? draftKey() : null;
    if (key && localStorage.getItem(key)) localStorage.setItem(sessionDraftFlag(), key);
  } catch (e) { /* storage unavailable */ }
}
function sessionRestorePending() {
  try {
    const key = typeof draftKey === 'function' ? draftKey() : null;
    sessionDraftPrompt = !!key && localStorage.getItem(sessionDraftFlag()) === key && !!localStorage.getItem(key);
  } catch (e) { sessionDraftPrompt = false; }
  return sessionDraftPrompt;
}

// Ends the session locally like a manual logout. Safe to call many times.
function sessionEnd(message) {
  if (sessionEnded || !authToken) return;
  sessionEnded = true;
  sessionHideWarning();
  sessionNoteDraft();
  clearAuth();
  showLogin();
  const err = document.getElementById('authError');
  if (err) err.textContent = message || 'Signed out after 15 minutes of inactivity.';
}
window.handleSessionExpired = () => sessionEnd('Signed out after ' + Math.round(sessionIdleMs / 60000) + ' minutes of inactivity.');

// ---- Warning one minute before sign-out
function sessionShowWarning() {
  if (sessionWarnEl) return;
  const o = document.createElement('div');
  o.className = 'modal-overlay';
  o.setAttribute('data-no-dismiss', '');
  o.innerHTML = `<div class="modal-card" role="alertdialog" aria-modal="true">
    <div class="modal-title">Still there?</div>
    <p class="confirm-body">You will be signed out in <b class="idle-count">60</b> seconds.</p>
    <div class="modal-actions"><button class="btn btn-gold idle-stay" type="button">Stay signed in</button></div></div>`;
  document.body.appendChild(o);
  sessionWarnEl = o;
  o.querySelector('.idle-stay').addEventListener('click', () => { sessionLastActivity = Date.now(); sessionHideWarning(); sessionTouch(); });
  pushBackGuard({ isDirty: () => false, onLeave: () => {} });
  openModal(o);
}
function sessionHideWarning() {
  if (!sessionWarnEl) return;
  const o = sessionWarnEl;
  sessionWarnEl = null;
  closeModal(o);
  o.remove();
  if (typeof leaveBackGuardSilently === 'function') leaveBackGuardSilently();
}

// Watchdog: compares timestamps only; no network from here.
setInterval(() => {
  if (!authToken || sessionEnded) return;
  const idle = Date.now() - sessionLastActivity;
  if (idle >= sessionIdleMs) { sessionEnd('Signed out after ' + Math.round(sessionIdleMs / 60000) + ' minutes of inactivity.'); return; }
  if (idle >= sessionIdleMs - SESSION_WARN_BEFORE_MS) {
    sessionShowWarning();
    const c = sessionWarnEl && sessionWarnEl.querySelector('.idle-count');
    if (c) c.textContent = Math.max(0, Math.ceil((sessionIdleMs - idle) / 1000));
  }
}, 1000);

// ---- "You have unsaved counts" prompt after the next login
function sessionPromptDraft() {
  if (!sessionDraftPrompt) return;
  let ts = Date.now();
  try { ts = JSON.parse(localStorage.getItem(draftKey())).ts || ts; } catch (e) { /* ignore */ }
  const d = new Date(ts);
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const when = d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + t;
  const done = () => { sessionDraftPrompt = false; try { localStorage.removeItem(sessionDraftFlag()); } catch (e) { /* ignore */ } };
  const o = document.createElement('div');
  o.className = 'modal-overlay';
  o.setAttribute('data-no-dismiss', '');
  o.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true">
    <div class="modal-title">Unsaved counts</div>
    <p class="confirm-body">You have unsaved counts from ${escapeHtml(when)}. Nothing is applied until you press Save.</p>
    <div class="modal-actions"><button class="btn btn-ghost sd-discard" type="button">Discard</button><button class="btn btn-gold sd-restore" type="button">Restore</button></div></div>`;
  document.body.appendChild(o);
  const close = () => { closeModal(o); o.remove(); if (typeof leaveBackGuardSilently === 'function') leaveBackGuardSilently(); };
  o.querySelector('.sd-restore').addEventListener('click', () => {
    done(); close();
    const n = restoreDraftOnto(state.categories);
    if (typeof render === 'function') render();
    if (n > 0) toast(`Restored ${n} unsaved count${n === 1 ? '' : 's'}.`);
  });
  o.querySelector('.sd-discard').addEventListener('click', () => { done(); clearDraft(); close(); });
  pushBackGuard({ isDirty: () => false, onLeave: () => {} });
  openModal(o);
}

window.sessionStart = sessionStart;
window.sessionActiveWithin = sessionActiveWithin;
window.sessionRestorePending = sessionRestorePending;
window.sessionPromptDraft = sessionPromptDraft;
window.sessionDraftIsPending = () => sessionDraftPrompt;
