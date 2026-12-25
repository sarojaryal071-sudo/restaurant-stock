'use strict';

// Restaurant side of support: unread state for the owner + the announcement banner (the conversations live in Messages). Dormant unless the server sends
// `support` / `announcement` in its startup response (it does only when the platform feature is on).
// No polling: the unread dot is re-checked on page navigation; replies arrive over a socket that exists only while
// the Help page is open. Message text is always rendered with textContent.
let supportState = { enabled: false, unread: 0 };
let supportSocket = null, supportSocketLoading = null, supportOpenTicket = null, supportCheckedAt = 0;

function supportInit(r) {
  supportState = { enabled: !!(r && r.support && r.support.enabled), unread: (r && r.support && r.support.unread) || 0 };
  supportPaintDot();
  announcementShow(r && r.announcement);
}

function supportPaintDot() { if (typeof msgPaintBadges === 'function') msgPaintBadges(); }

// Called on page navigation (not on a timer). At most once every 10 seconds.
async function supportCheckUnread() {
  if (!supportState.enabled || !authToken) return;
  const now = Date.now();
  if (now - supportCheckedAt < 10000) return;
  supportCheckedAt = now;
  try {
    const r = await apiCall('GET', '/support/unread', null, 'json', 8000, true);
    if (r && r.ok) { supportState.unread = r.unread || 0; supportPaintDot(); }
  } catch (e) { /* the dot simply stays as it was */ }
}

// ---------------- announcement banner ----------------
function announcementShow(a) {
  const el = document.getElementById('announceBanner');
  if (!el) return;
  let dismissed = null;
  try { dismissed = sessionStorage.getItem('sc_announce_dismissed'); } catch (e) { /* ignore */ }
  if (!a || !a.id || dismissed === a.id) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.className = 'announce announce-' + (a.level === 'warning' ? 'warning' : 'info');
  el.setAttribute('role', 'status');
  el.textContent = '';
  const msg = document.createElement('span');
  msg.className = 'announce-text';
  msg.textContent = a.message;
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'announce-close'; x.setAttribute('aria-label', 'Dismiss announcement'); x.textContent = '×';
  x.addEventListener('click', () => {
    try { sessionStorage.setItem('sc_announce_dismissed', a.id); } catch (e) { /* ignore */ }
    el.classList.add('hidden');
  });
  el.append(msg, x);
}

// ---------------- live layer ----------------
// The socket itself lives in messages.js (one connection for Team chat and, for the owner, Support). This file only loads the client script.
function supportLeave() { supportOpenTicket = null; }
function supportLoadClient() {
  if (window.io) return Promise.resolve();
  if (supportSocketLoading) return supportSocketLoading;
  supportSocketLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = API_BASE.replace(/\/api\/?$/, '') + '/socket.io/socket.io.js';
    s.onload = resolve; s.onerror = () => { supportSocketLoading = null; reject(new Error('live updates unavailable')); };
    document.head.appendChild(s);
  });
  return supportSocketLoading;
}

