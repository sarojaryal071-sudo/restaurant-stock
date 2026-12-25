'use strict';

// Restaurant side of "Help and feedback" + the announcement banner. Dormant unless the server sends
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

function supportPaintDot() {
  const nav = document.getElementById('navSettings');
  if (nav) nav.classList.toggle('has-dot', supportState.unread > 0 && can('support', 'use'));
  document.querySelectorAll('.sup-menu-dot').forEach(el => el.classList.toggle('hidden', !(supportState.unread > 0)));
}

// Called on page navigation (not on a timer). At most once every 10 seconds.
async function supportCheckUnread() {
  if (!supportState.enabled || !can('support', 'use') || !authToken) return;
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
function supportLeave() {
  supportOpenTicket = null;
  if (supportSocket) { try { supportSocket.disconnect(); } catch (e) { /* ignore */ } supportSocket = null; }
}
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
async function supportConnect(handlers) {
  try { await supportLoadClient(); } catch (e) { return; }
  if (supportSocket || !authToken) return;
  const s = window.io(API_BASE.replace(/\/api\/?$/, ''), { auth: { kind: 'restaurant' }, extraHeaders: { Authorization: 'Bearer ' + authToken }, reconnectionAttempts: 3 });
  supportSocket = s;
  s.on('support:presence', (d) => { const el = document.getElementById('supOnline'); if (el) el.classList.toggle('hidden', !(d && d.online)); });
  s.on('ticket:message', (d) => { if (d && d.ticketId === supportOpenTicket) handlers.thread(); });
  s.on('support:unread', () => { handlers.list(); });
}

// ---------------- Help page (inside Settings) ----------------
const SUP_TYPES = [['question', 'Question'], ['problem', 'Problem'], ['feedback', 'Feedback']];
const SUP_STATUS = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting for you', resolved: 'Resolved', closed: 'Closed' };
const supDate = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function supportContext() {
  return { page: String(currentPage || '').slice(0, 60), device: String(navigator.userAgent || '').slice(0, 160), viewport: window.innerWidth + 'x' + window.innerHeight };
}

function showSupportDetail() {
  const box = document.getElementById('settingsDetailContent');
  if (!box) return;
  supportOpenTicket = null;
  box.innerHTML = `
    <div class="sup-online hidden" id="supOnline" role="status">Support online</div>
    <div class="sup-compose">
      <label class="field-label" for="supType">What is this about?</label>
      <select class="field-select" id="supType">${SUP_TYPES.map(t => `<option value="${t[0]}">${t[1]}</option>`).join('')}</select>
      <label class="field-label" for="supText">Your message</label>
      <textarea class="field-input" id="supText" rows="4" maxlength="4000" placeholder="Tell us what happened or what you need"></textarea>
      <div class="field-help" id="supErr" role="alert"></div>
      <button class="btn btn-gold" id="supSend" type="button">Send</button>
      <div class="field-help">We attach the page you were on and your device type to help us fix problems.</div>
    </div>
    <div class="settings-detail-title" style="margin-top:var(--space-4);">Your conversations</div>
    <div id="supList"><div class="loading-spinner" style="margin:1rem auto;"></div></div>`;
  document.getElementById('supSend').addEventListener('click', async () => {
    const text = document.getElementById('supText').value;
    const err = document.getElementById('supErr'); err.textContent = '';
    if (!text.trim()) { err.textContent = 'Write a message first.'; return; }
    const btn = document.getElementById('supSend'); btn.disabled = true;
    try {
      const r = await apiCall('POST', '/support/tickets', { type: document.getElementById('supType').value, text, context: supportContext() });
      if (r && r.ok) {
        document.getElementById('supText').value = '';
        toast(r.supportOnline ? 'Sent. Support is online.' : 'Sent. We will reply here as soon as we can.');
        loadSupportList();
      } else err.textContent = (r && r.error) || 'Could not send. Try again.';
    } catch (e) { err.textContent = e.message; }
    btn.disabled = false;
  });
  loadSupportList();
  supportConnect({ list: () => { if (!supportOpenTicket) loadSupportList(); }, thread: () => openSupportThread(supportOpenTicket, true) });
}

async function loadSupportList() {
  const el = document.getElementById('supList');
  if (!el) return;
  try {
    const r = await apiCall('GET', '/support/tickets');
    if (!r || !r.ok) { el.textContent = (r && r.error) || 'Could not load.'; return; }
    if (supportSocket === null && r.supportOnline) document.getElementById('supOnline')?.classList.remove('hidden');
    supportState.unread = r.tickets.filter(t => t.unread).length; supportPaintDot();
    el.innerHTML = '';
    if (!r.tickets.length) { const d = document.createElement('div'); d.className = 'sales-state-box'; d.textContent = 'No conversations yet.'; el.appendChild(d); return; }
    r.tickets.forEach(t => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'wait-card sup-row';
      const top = document.createElement('div'); top.className = 'sup-row-top';
      if (t.unread) { const dot = document.createElement('span'); dot.className = 'sup-dot'; dot.setAttribute('aria-label', 'New reply'); top.appendChild(dot); }
      const subj = document.createElement('strong'); subj.textContent = t.subject; top.appendChild(subj);
      const st = document.createElement('span'); st.className = 'status-chip'; st.textContent = SUP_STATUS[t.status] || t.status; top.appendChild(st);
      const sub = document.createElement('div'); sub.className = 'wait-sub'; sub.textContent = supDate(t.lastMessageAt);
      b.append(top, sub);
      b.addEventListener('click', () => openSupportThread(t.id));
      el.appendChild(b);
    });
  } catch (e) { el.textContent = e.message; }
}

async function openSupportThread(id, quiet) {
  if (!id) return;
  const box = document.getElementById('settingsDetailContent');
  if (!box) return;
  supportOpenTicket = id;
  let r;
  try { r = await apiCall('GET', '/support/tickets/' + encodeURIComponent(id)); } catch (e) { toast(e.message, true); return; }
  if (!r || !r.ok) { toast((r && r.error) || 'Could not open.', true); showSupportDetail(); return; }
  if (supportSocket) supportSocket.emit('ticket:join', id, () => {});
  if (supportOpenTicket !== id) return;
  const draft = quiet && document.getElementById('supReply') ? document.getElementById('supReply').value : '';
  box.innerHTML = '';
  const back = document.createElement('button'); back.type = 'button'; back.className = 'btn btn-ghost btn-small'; back.textContent = '← All conversations';
  back.addEventListener('click', () => { if (supportSocket) supportSocket.emit('ticket:leave', id); showSupportDetail(); });
  const head = document.createElement('div'); head.className = 'settings-detail-title'; head.style.margin = 'var(--space-3) 0'; head.textContent = r.ticket.subject;
  const online = document.createElement('div'); online.className = 'sup-online' + (r.supportOnline ? '' : ' hidden'); online.id = 'supOnline'; online.textContent = 'Support online';
  const thread = document.createElement('div'); thread.className = 'sup-thread'; thread.setAttribute('aria-live', 'polite');
  r.messages.forEach(m => {
    const d = document.createElement('div'); d.className = 'sup-msg sup-msg-' + (m.from === 'admin' ? 'admin' : 'me');
    const who = document.createElement('div'); who.className = 'sup-msg-meta'; who.textContent = (m.from === 'admin' ? 'Support' : 'You') + ' - ' + supDate(m.at);
    const body = document.createElement('div'); body.className = 'sup-msg-body'; body.textContent = m.body;
    d.append(who, body); thread.appendChild(d);
  });
  box.append(back, head, online, thread);
  if (r.ticket.status === 'closed') {
    const c = document.createElement('div'); c.className = 'field-help'; c.textContent = 'This conversation is closed. Start a new one from the list.'; box.appendChild(c);
  } else {
    const ta = document.createElement('textarea'); ta.className = 'field-input'; ta.id = 'supReply'; ta.rows = 3; ta.maxLength = 4000; ta.placeholder = 'Write a reply'; ta.value = draft;
    ta.setAttribute('aria-label', 'Reply');
    const err = document.createElement('div'); err.className = 'field-help'; err.setAttribute('role', 'alert');
    const send = document.createElement('button'); send.type = 'button'; send.className = 'btn btn-gold'; send.textContent = 'Send reply';
    send.addEventListener('click', async () => {
      err.textContent = ''; if (!ta.value.trim()) { err.textContent = 'Write a message first.'; return; }
      send.disabled = true;
      try {
        const x = await apiCall('POST', '/support/tickets/' + encodeURIComponent(id) + '/messages', { text: ta.value });
        if (x && x.ok) { ta.value = ''; openSupportThread(id, true); } else err.textContent = (x && x.error) || 'Could not send.';
      } catch (e) { err.textContent = e.message; }
      send.disabled = false;
    });
    box.append(ta, err, send);
  }
  supportState.unread = Math.max(0, supportState.unread - (r.ticket.unread ? 1 : 0));
  supportCheckedAt = 0; supportCheckUnread();
  if (!quiet) thread.scrollIntoView({ block: 'end' });
}
