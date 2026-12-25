'use strict';

// Messages: the restaurant's Team chat (everyone) and Support (the owner only). Two panes on desktop; on a phone the list and the
// conversation are separate full-screen views. Text is only ever written with textContent. Tenant and user come from the session.
const msgState = { view: 'list', sel: null, ctl: null, summary: null, unreadTeam: 0, tickets: [], search: '', poll: null, unreadTimer: null, socket: null, socketTried: false, openTicket: null, unbindVv: null, busy: 0, checkedAt: 0 };
const SUP_TOPICS = [['question', 'Question'], ['problem', 'Problem'], ['feedback', 'Feedback'], ['account', 'Account or login'], ['billing', 'Billing'], ['export', 'Export']];
const SUP_STATUS_LABEL = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting for you', resolved: 'Resolved', closed: 'Closed' };
const isOwnerNow = () => window.currentIsOwner === true;
const mEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function msgShort(iso) {
  if (!iso) return '';
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return ChatThread.timeLabel(d);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

// ------------------------------------------------------------ badges
function msgTotalUnread() { return (msgState.unreadTeam || 0) + (isOwnerNow() && supportState.enabled ? (supportState.unread || 0) : 0); }
function msgPaintBadges() {
  const n = msgTotalUnread();
  document.querySelectorAll('[data-msg-badge]').forEach(b => { b.textContent = n > 99 ? '99+' : String(n); b.classList.toggle('hidden', n === 0); });
  const dot = document.getElementById('navMore'); if (dot) dot.classList.toggle('has-dot', n > 0);
  const nm = document.getElementById('navMessages'); if (nm) nm.setAttribute('aria-label', n ? 'Messages, ' + n + ' unread' : 'Messages');
}
async function msgRefreshUnread(force) {
  if (!authToken) return;
  const now = Date.now();
  if (!force && now - msgState.checkedAt < 8000) return;
  msgState.checkedAt = now;
  try {
    const r = await apiCall('GET', '/team/unread', null, 'json', 8000, true);
    if (r && r.ok) { msgState.unreadTeam = r.unread || 0; msgPaintBadges(); }
  } catch (e) { /* the badge simply stays */ }
  if (typeof supportCheckUnread === 'function') { try { await supportCheckUnread(); msgPaintBadges(); } catch (e) { /* ignore */ } }
}

// ------------------------------------------------------------ live layer (one socket for the whole signed-in session)
async function msgStart() {
  msgPaintBadges();
  msgRefreshUnread(true);
  if (!msgState.unreadTimer) msgState.unreadTimer = setInterval(() => { if (!document.hidden && authToken) msgRefreshUnread(true); }, 60000);
  if (msgState.socket || msgState.socketTried || !authToken) return;
  msgState.socketTried = true;
  try { await supportLoadClient(); } catch (e) { return; }   // live updates unavailable: polling still works
  if (!authToken || msgState.socket) return;
  const s = window.io(API_BASE.replace(/\/api\/?$/, ''), { auth: { kind: 'restaurant' }, extraHeaders: { Authorization: 'Bearer ' + authToken }, reconnectionAttempts: 5 });
  msgState.socket = s;
  s.on('team:message', () => { if (msgOpenOn('team')) msgReloadTeam(); else msgRefreshUnread(true); });
  s.on('team:deleted', () => { if (msgOpenOn('team')) msgReloadTeam(); });
  s.on('ticket:message', (d) => { if (msgState.openTicket && d && d.ticketId === msgState.openTicket) msgReloadTicket(); else { supportCheckedAt = 0; msgRefreshUnread(true); } });
  s.on('support:unread', () => { supportCheckedAt = 0; msgRefreshUnread(true); if (document.getElementById('pageMessages') && !document.getElementById('pageMessages').classList.contains('hidden')) msgLoadTickets(); });
  s.on('connect', () => { if (msgState.openTicket) s.emit('ticket:join', msgState.openTicket, () => {}); });
}
function msgStop() {
  if (msgState.unreadTimer) { clearInterval(msgState.unreadTimer); msgState.unreadTimer = null; }
  if (msgState.socket) { try { msgState.socket.disconnect(); } catch (e) { /* ignore */ } msgState.socket = null; }
  msgState.socketTried = false; msgState.unreadTeam = 0; msgState.tickets = []; msgState.summary = null; msgLeave();
}
const msgOpenOn = (kind) => !!(msgState.ctl && msgState.sel && msgState.sel.kind === kind && document.getElementById('pageMessages') && !document.getElementById('pageMessages').classList.contains('hidden'));

// ------------------------------------------------------------ page shell
function msgBuildShell() {
  const page = document.getElementById('pageMessages');
  page.textContent = '';
  const shell = mEl('div', 'msg-shell'); shell.dataset.view = 'list'; shell.id = 'msgShell';
  const list = mEl('aside', 'msg-list');
  const head = mEl('div', 'msg-list-head'); head.appendChild(mEl('h1', 'page-title', 'Messages'));
  const search = mEl('input', 'field-input msg-search'); search.type = 'search'; search.placeholder = 'Search conversations'; search.setAttribute('aria-label', 'Search conversations'); search.id = 'msgSearch'; search.autocomplete = 'off'; search.maxLength = 80;
  search.addEventListener('input', () => { msgState.search = search.value.trim().toLowerCase(); msgPaintList(); });
  const items = mEl('div', 'msg-items'); items.id = 'msgItems';
  list.append(head, search, items);
  const pane = mEl('section', 'msg-pane');
  const ph = mEl('header', 'msg-head'); ph.id = 'msgHead';
  const back = mEl('button', 'msg-back'); back.type = 'button'; back.setAttribute('aria-label', 'Back to conversations');
  back.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
  back.addEventListener('click', () => msgShowList());
  const ht = mEl('div', 'msg-head-text'); ht.append(mEl('div', 'msg-head-title', ''), mEl('div', 'msg-head-sub', ''));
  ph.append(back, ht);
  const body = mEl('div', 'msg-body'); body.id = 'msgBody';
  pane.append(ph, body);
  shell.append(list, pane); page.appendChild(shell);
}
function msgSetHead(title, sub, chip, onSub) {
  const ht = document.querySelector('#msgHead .msg-head-text'); if (!ht) return;
  ht.children[0].textContent = title || '';
  // The Team header's second line is a button (opens the members list); other conversations keep a plain line.
  let subEl = ht.children[1];
  if (subEl.tagName === 'BUTTON' || onSub) { const fresh = mEl(onSub ? 'button' : 'div', 'msg-head-sub' + (onSub ? ' msg-head-members' : '')); if (onSub) fresh.type = 'button'; subEl.replaceWith(fresh); subEl = fresh; }
  subEl.textContent = sub || '';
  if (onSub) {
    subEl.setAttribute('aria-haspopup', 'dialog'); subEl.setAttribute('aria-label', (sub || 'Members') + ' - show team members');
    subEl.insertAdjacentHTML('beforeend', '<svg class="msg-head-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>');
    subEl.addEventListener('click', onSub);
  }
  let c = document.querySelector('#msgHead .status-chip'); if (c) c.remove();
  if (chip) { c = mEl('span', 'status-chip msg-head-chip', chip); document.getElementById('msgHead').appendChild(c); }
}
function msgShowThreadView() { const s = document.getElementById('msgShell'); if (s) s.dataset.view = 'thread'; msgState.view = 'thread'; }
function msgShowList() {
  const s = document.getElementById('msgShell'); if (s) s.dataset.view = 'list'; msgState.view = 'list';
  if (msgState.openTicket && msgState.socket) msgState.socket.emit('ticket:leave', msgState.openTicket);
  msgState.openTicket = null;
  if (window.innerWidth < 900) { msgDestroyThread(); msgState.sel = null; msgPaintList(); }
}
function msgDestroyThread() {
  if (msgState.ctl) { msgState.ctl.destroy(); msgState.ctl = null; }
  if (msgState.poll) { clearInterval(msgState.poll); msgState.poll = null; }
  const b = document.getElementById('msgBody'); if (b) b.textContent = '';
}

// ------------------------------------------------------------ list
function msgPaintList() {
  const box = document.getElementById('msgItems'); if (!box) return;
  box.textContent = '';
  const q = msgState.search;
  const sum = msgState.summary;
  if (!q || 'team'.includes(q) || (sum && sum.last && (sum.last.preview || '').toLowerCase().includes(q))) {
    const b = mEl('button', 'msg-item' + (msgState.sel && msgState.sel.kind === 'team' ? ' active' : '')); b.type = 'button';
    const top = mEl('div', 'msg-item-top');
    top.appendChild(mEl('span', 'msg-item-title', 'Team'));
    if (sum && sum.members) top.appendChild(mEl('span', 'msg-item-count', sum.members + (sum.members === 1 ? ' member' : ' members')));
    if (sum && sum.last) top.appendChild(mEl('span', 'msg-item-time', msgShort(sum.last.at)));
    const sub = mEl('div', 'msg-item-sub');
    const pv = mEl('span', 'msg-item-preview', sum && sum.last ? (sum.last.userName ? sum.last.userName + ': ' : '') + (sum.last.preview || '') : (sum ? sum.members + ' members' : ''));
    sub.appendChild(pv);
    if (msgState.unreadTeam > 0) sub.appendChild(mEl('span', 'unread-badge', String(msgState.unreadTeam > 99 ? '99+' : msgState.unreadTeam)));
    b.append(top, sub);
    b.addEventListener('click', () => msgOpenTeam());
    box.appendChild(b);
  }
  if (isOwnerNow() && supportState.enabled) {
    const head = mEl('div', 'msg-section');
    head.appendChild(mEl('span', 'msg-section-title', 'Support'));
    const nw = mEl('button', 'btn btn-ghost btn-small', 'New request'); nw.type = 'button';
    nw.addEventListener('click', () => msgOpenNew());
    head.appendChild(nw);
    box.appendChild(head);
    const rows = msgState.tickets.filter(t => !q || (t.subject || '').toLowerCase().includes(q));
    if (!rows.length) box.appendChild(mEl('div', 'msg-empty-list', q ? 'No conversations match.' : 'No support conversations yet.'));
    rows.forEach(t => {
      const b = mEl('button', 'msg-item' + (msgState.sel && msgState.sel.kind === 'ticket' && msgState.sel.id === t.id ? ' active' : '')); b.type = 'button';
      const top = mEl('div', 'msg-item-top'); top.appendChild(mEl('span', 'msg-item-title', t.subject)); top.appendChild(mEl('span', 'msg-item-time', msgShort(t.lastMessageAt)));
      const sub = mEl('div', 'msg-item-sub'); sub.appendChild(mEl('span', 'msg-item-preview', SUP_STATUS_LABEL[t.status] || t.status));
      if (t.unread) { const d = mEl('span', 'unread-badge', '1'); d.setAttribute('aria-label', 'New reply'); sub.appendChild(d); }
      b.append(top, sub);
      b.addEventListener('click', () => msgOpenTicket(t.id));
      box.appendChild(b);
    });
  }
}
async function msgLoadSummary() {
  try { const r = await apiCall('GET', '/team/summary', null, 'json', 10000, true); if (r && r.ok) { msgState.summary = r; msgState.unreadTeam = r.unread || 0; msgPaintBadges(); } } catch (e) { /* keep */ }
}
async function msgLoadTickets() {
  if (!(isOwnerNow() && supportState.enabled)) { msgState.tickets = []; return; }
  try {
    const r = await apiCall('GET', '/support/tickets', null, 'json', 10000, true);
    if (r && r.ok) { msgState.tickets = r.tickets || []; supportState.unread = msgState.tickets.filter(t => t.unread).length; msgPaintBadges(); }
  } catch (e) { /* keep */ }
  msgPaintList();
}

// ------------------------------------------------------------ Team conversation
const mapTeam = (m) => ({ id: m.id, userId: m.userId, name: m.userName, body: m.body, deleted: !!m.deleted, at: m.createdAt, mine: !!m.mine, canRemove: !!(m.mine || isOwnerNow()) });

async function msgOpenTeam() {
  msgDestroyThread();
  msgState.sel = { kind: 'team' }; msgState.openTicket = null;
  msgShowThreadView(); msgPaintList();
  const body = document.getElementById('msgBody');
  msgSetHead('Team', (msgState.summary ? msgState.summary.members + ' members' : 'Members'), null, () => msgOpenMembers());
  body.textContent = ''; body.appendChild(mEl('div', 'msg-loading', 'Loading'));
  let r;
  try { r = await apiCall('GET', '/team/messages'); } catch (e) { body.textContent = ''; body.appendChild(mEl('div', 'msg-loading', e.message || 'Could not load.')); return; }
  if (!msgState.sel || msgState.sel.kind !== 'team') return;
  if (!r || !r.ok) { body.textContent = ''; body.appendChild(mEl('div', 'msg-loading', (r && r.error) || 'Could not load.')); return; }
  const list = r.messages.map(mapTeam);
  // The "New" divider sits above the first unread message (others' messages, counted from the newest).
  let unreadAfter = null; const n = msgState.unreadTeam;
  if (n > 0) {
    const others = list.map((m, i) => ({ m, i })).filter(x => !x.m.mine && !x.m.deleted);
    const first = others[Math.max(0, others.length - n)];
    if (first) unreadAfter = first.i > 0 ? list[first.i - 1].id : '';
  }
  const ctl = ChatThread.create({
    label: 'Team conversation', placeholder: 'Message the team', maxLength: 2000,
    note: 'Everyone at your restaurant can read the Team chat. Platform support cannot.',
    empty: { title: 'No messages yet', text: 'Say hello to your team.' },
    onSend: async (text) => {
      const x = await apiCall('POST', '/team/messages', { body: text });
      if (x && x.ok) { ctl.merge([mapTeam(x.message)]); msgState.unreadTeam = 0; msgPaintBadges(); msgLoadSummary().then(msgPaintList); return true; }
      return { error: (x && x.error) || 'Could not send.' };
    },
    onOlder: async (oldest) => {
      const x = await apiCall('GET', '/team/messages?before=' + encodeURIComponent(oldest.id));
      if (x && x.ok) ctl.prepend(x.messages.map(mapTeam), x.hasMore);
    },
    onRemove: (m) => openConfirm('Remove message?', 'The message will show as "Message removed" for everyone.', async () => {
      const x = await apiCall('DELETE', '/team/messages/' + encodeURIComponent(m.id));
      if (x && x.ok) msgReloadTeam(); else toast((x && x.error) || 'Could not remove.', true);
    }, 'Remove'),
    onSeen: async () => { try { await apiCall('POST', '/team/read', {}); msgState.unreadTeam = 0; msgPaintBadges(); msgPaintList(); } catch (e) { /* retried on the next view */ } }
  });
  msgState.ctl = ctl;
  body.textContent = ''; body.appendChild(ctl.root);
  ctl.setMessages(list, { hasMore: r.hasMore, unreadAfter });
  ctl.focus();
  msgState.poll = setInterval(() => { if (!document.hidden) msgReloadTeam(); }, 30000);
}
async function msgReloadTeam() {
  if (!msgOpenOn('team')) return;
  try {
    const r = await apiCall('GET', '/team/messages', null, 'json', 10000, true);
    if (r && r.ok && msgOpenOn('team')) { msgState.ctl.merge(r.messages.map(mapTeam)); msgLoadSummary().then(msgPaintList); }
  } catch (e) { /* next poll */ }
}

// ------------------------------------------------------------ Support (owner)
const mapTicket = (m) => ({ id: m.id, name: m.from === 'admin' ? 'Support' : null, userId: m.from, body: m.body, at: m.at, mine: m.from !== 'admin' });
async function msgOpenTicket(id) {
  msgDestroyThread();
  if (msgState.openTicket && msgState.socket) msgState.socket.emit('ticket:leave', msgState.openTicket);
  msgState.sel = { kind: 'ticket', id }; msgState.openTicket = id;
  msgShowThreadView(); msgPaintList();
  const body = document.getElementById('msgBody');
  msgSetHead('Support', '');
  body.textContent = ''; body.appendChild(mEl('div', 'msg-loading', 'Loading'));
  let r;
  try { r = await apiCall('GET', '/support/tickets/' + encodeURIComponent(id)); } catch (e) { body.textContent = ''; body.appendChild(mEl('div', 'msg-loading', e.message || 'Could not load.')); return; }
  if (!msgState.sel || msgState.sel.id !== id) return;
  if (!r || !r.ok) { body.textContent = ''; body.appendChild(mEl('div', 'msg-loading', (r && r.error) || 'Could not open.')); return; }
  if (msgState.socket) msgState.socket.emit('ticket:join', id, () => {});
  msgSetHead(r.ticket.subject, 'Platform support' + (r.supportOnline ? ' - online' : ''), SUP_STATUS_LABEL[r.ticket.status] || r.ticket.status);
  const closed = r.ticket.status === 'closed';
  const ctl = ChatThread.create({
    label: 'Support conversation', placeholder: 'Write a reply', maxLength: 4000, empty: { title: 'No messages' },
    readOnlyText: closed ? 'This conversation is closed. Start a new request from the list.' : '',
    onSend: async (text) => {
      const x = await apiCall('POST', '/support/tickets/' + encodeURIComponent(id) + '/messages', { text });
      if (x && x.ok) { msgReloadTicket(); return true; }
      return { error: (x && x.error) || 'Could not send.' };
    },
    onSeen: () => { supportCheckedAt = 0; msgLoadTickets(); }
  });
  msgState.ctl = ctl;
  body.textContent = ''; body.appendChild(ctl.root);
  ctl.setMessages(r.messages.map(mapTicket), { hasMore: false });
  ctl.focus();
  msgState.poll = setInterval(() => { if (!document.hidden) msgReloadTicket(); }, 30000);
  supportState.unread = Math.max(0, supportState.unread - (r.ticket.unread ? 1 : 0)); msgPaintBadges();
}
async function msgReloadTicket() {
  const id = msgState.openTicket; if (!id || !msgOpenOn('ticket')) return;
  try {
    const r = await apiCall('GET', '/support/tickets/' + encodeURIComponent(id), null, 'json', 10000, true);
    if (r && r.ok && msgState.openTicket === id && msgState.ctl) {
      msgState.ctl.merge(r.messages.map(mapTicket));
      msgSetHead(r.ticket.subject, 'Platform support' + (r.supportOnline ? ' - online' : ''), SUP_STATUS_LABEL[r.ticket.status] || r.ticket.status);
    }
  } catch (e) { /* next poll */ }
}
function msgOpenNew() {
  msgDestroyThread();
  if (msgState.openTicket && msgState.socket) msgState.socket.emit('ticket:leave', msgState.openTicket);
  msgState.sel = { kind: 'new' }; msgState.openTicket = null;
  msgShowThreadView(); msgPaintList();
  msgSetHead('New request', 'Platform support');
  const body = document.getElementById('msgBody'); body.textContent = '';
  const f = mEl('form', 'msg-new'); f.setAttribute('novalidate', '');
  const l1 = mEl('label', 'field-label', 'Topic'); l1.htmlFor = 'msgTopic';
  const sel = mEl('select', 'field-select'); sel.id = 'msgTopic';
  SUP_TOPICS.forEach(t => { const o = mEl('option', null, t[1]); o.value = t[0]; sel.appendChild(o); });
  const l2 = mEl('label', 'field-label', 'Message'); l2.htmlFor = 'msgNewText';
  const ta = mEl('textarea', 'field-input'); ta.id = 'msgNewText'; ta.rows = 6; ta.maxLength = 4000; ta.placeholder = 'Tell us what happened or what you need';
  const err = mEl('div', 'field-help msg-new-err'); err.setAttribute('role', 'alert');
  const send = mEl('button', 'btn btn-gold', 'Send request'); send.type = 'submit';
  const note = mEl('div', 'field-help', 'We attach the page you were on and your device type to help us fix problems.');
  f.append(l1, sel, l2, ta, err, send, note);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = '';
    if (!ta.value.trim()) { err.textContent = 'Write a message first.'; return; }
    send.disabled = true;
    try {
      const r = await apiCall('POST', '/support/tickets', { type: sel.value, text: ta.value, context: supportContext() });
      if (r && r.ok) { await msgLoadTickets(); msgOpenTicket(r.ticket.id); return; }
      err.textContent = (r && r.error) || 'Could not send. Try again.';
    } catch (x) { err.textContent = x.message; }
    send.disabled = false;
  });
  body.appendChild(f);
}
function supportContext() {
  const dev = (window.AccountDevice && window.AccountDevice.label) ? window.AccountDevice.label() : '';
  return { page: String(typeof currentPage !== 'undefined' ? currentPage : '').slice(0, 60), device: dev.slice(0, 160), viewport: window.innerWidth + 'x' + window.innerHeight };
}

// ------------------------------------------------------------ open / leave
async function msgOpen() {
  const page = document.getElementById('pageMessages');
  if (!page.firstChild) msgBuildShell();
  msgPaintBadges();
  await Promise.all([msgLoadSummary(), msgLoadTickets()]);
  msgPaintList();
  document.body.classList.add('msg-active');
  if (!msgState.unbindVv) msgState.unbindVv = ChatThread.bindViewport(page);
  msgSizePage();
  const sel = msgState.sel;
  if (window.innerWidth >= 900 && !sel) msgOpenTeam();
  else if (sel && sel.kind === 'team') msgOpenTeam();
  else if (sel && sel.kind === 'ticket') msgOpenTicket(sel.id);
  else if (sel && sel.kind === 'new') msgOpenNew();
  else { const s = document.getElementById('msgShell'); if (s) s.dataset.view = 'list'; }
}
function msgLeave() {
  msgDestroyThread();
  if (msgState.openTicket && msgState.socket) msgState.socket.emit('ticket:leave', msgState.openTicket);
  msgState.openTicket = null;
  if (msgState.unbindVv) { msgState.unbindVv(); msgState.unbindVv = null; }
  const app = document.getElementById('app'); if (app) app.classList.remove('kbd-open');
  document.body.classList.remove('msg-active');
}
// The page fills the screen between the header and the bottom bar (100dvh, with a 100vh fallback in CSS).
function msgSizePage() {
  const h = document.querySelector('.app-header');
  document.documentElement.style.setProperty('--app-top', (h ? Math.round(h.getBoundingClientRect().bottom) : 76) + 'px');
}
window.addEventListener('resize', () => { if (document.body.classList.contains('msg-active')) msgSizePage(); });

window.msgStart = msgStart; window.msgStop = msgStop; window.msgOpen = msgOpen; window.msgLeave = msgLeave; window.msgPaintBadges = msgPaintBadges; window.msgRefreshUnread = msgRefreshUnread; window.msgSizePage = msgSizePage;
window.msgOpenSupportNew = () => { switchPage('messages'); setTimeout(msgOpenNew, 0); };


// ------------------------------------------------------------ Team members (side sheet on desktop, bottom sheet on phone)
// The Team chat is one open group: this list shows everyone who can read it, to every member.
function msgOpenMembers() {
  let o = document.getElementById('teamMembersOverlay');
  const opener = document.activeElement;
  if (!o) {
    o = mEl('div', 'modal-overlay team-overlay'); o.id = 'teamMembersOverlay';
    o.addEventListener('click', (e) => { if (e.target === o) msgCloseMembers(); });
    o.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); msgCloseMembers(); return; }
      if (e.key !== 'Tab') return;
      const f = [...o.querySelectorAll('button, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    document.body.appendChild(o);
  }
  o._opener = opener;
  o.textContent = '';
  const sheet = mEl('div', 'team-sheet'); sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-labelledby', 'teamMembersTitle');
  const head = mEl('div', 'team-sheet-head');
  const title = mEl('h2', 'team-sheet-title', 'Team members'); title.id = 'teamMembersTitle';
  const close = mEl('button', 'team-sheet-close'); close.type = 'button'; close.setAttribute('aria-label', 'Close');
  close.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';
  close.addEventListener('click', msgCloseMembers);
  head.append(title, close);
  const list = mEl('ul', 'team-list pane-scroll'); list.setAttribute('aria-label', 'Team members');
  list.appendChild(mEl('li', 'team-loading', 'Loading'));
  const foot = mEl('div', 'team-sheet-foot');
  foot.appendChild(mEl('p', 'team-note', 'Everyone listed here can read the Team chat. Platform support cannot.'));
  if (typeof can === 'function' && can('staff', 'view')) {
    const a = mEl('button', 'team-manage', 'Manage staff'); a.type = 'button';
    a.addEventListener('click', () => { msgCloseMembers(true); switchPage('settings'); setTimeout(() => { if (typeof showSettingsDetail === 'function') showSettingsDetail('staff'); }, 0); });
    foot.appendChild(a);
  }
  sheet.append(head, list, foot); o.appendChild(sheet);
  openModal(o);
  close.focus();
  // Refresh every time the sheet opens.
  apiCall('GET', '/team/members').then((r) => {
    if (!o.classList.contains('open')) return;
    list.textContent = '';
    if (!r || !r.ok) { list.appendChild(mEl('li', 'team-loading', (r && r.error) || 'Could not load the members.')); return; }
    title.textContent = 'Team members (' + r.members.length + ')';
    r.members.forEach((m) => {
      const li = mEl('li', 'team-row');
      li.appendChild(mEl('span', 'team-avatar', (m.name || '?').trim().charAt(0).toUpperCase() || '?'));
      const tx = mEl('span', 'team-row-text');
      const nm = mEl('span', 'team-name', m.name); tx.appendChild(nm);
      tx.appendChild(mEl('span', 'team-role', m.roleName));
      li.appendChild(tx);
      const tags = mEl('span', 'team-tags');
      if (m.isOwner) tags.appendChild(mEl('span', 'team-badge team-badge-owner', 'Owner'));
      if (m.isMe) tags.appendChild(mEl('span', 'team-badge', 'You'));
      li.appendChild(tags);
      list.appendChild(li);
    });
  }).catch(() => { if (o.classList.contains('open')) { list.textContent = ''; list.appendChild(mEl('li', 'team-loading', 'Could not load the members.')); } });
}
function msgCloseMembers(skipFocus) {
  const o = document.getElementById('teamMembersOverlay'); if (!o || !o.classList.contains('open')) return;
  closeModal(o);
  if (!skipFocus && o._opener && o._opener.focus && document.contains(o._opener)) o._opener.focus();
}
