'use strict';

// My account (own account only), the phone "More" sheet, the per-user theme and the small profile helpers.
// Text is only ever written with textContent.
const aEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const accState = { me: null, activityAll: [], activityShown: 0 };

// ------------------------------------------------------------ device label (same wording as the server)
window.AccountDevice = {
  label(ua) {
    ua = String(ua || navigator.userAgent || '');
    let os = 'Computer', br = 'Browser';
    if (/iPhone/.test(ua)) os = 'iPhone'; else if (/iPad/.test(ua)) os = 'iPad'; else if (/Android/.test(ua)) os = /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
    else if (/Windows/.test(ua)) os = 'Windows'; else if (/Macintosh|Mac OS X/.test(ua)) os = 'Mac'; else if (/CrOS/.test(ua)) os = 'Chromebook'; else if (/Linux/.test(ua)) os = 'Linux';
    if (/Edg\//.test(ua)) br = 'Edge'; else if (/OPR\/|Opera/.test(ua)) br = 'Opera'; else if (/Firefox|FxiOS/.test(ua)) br = 'Firefox'; else if (/Chrome|CriOS/.test(ua)) br = 'Chrome'; else if (/Safari/.test(ua)) br = 'Safari';
    return os + ' - ' + br;
  }
};

// ------------------------------------------------------------ profile + theme
function accountApplyProfile(user) {
  window.currentIsOwner = !!(user && user.isOwner);
  window.currentUserName = (user && user.name) || '';
  window.currentRoleName = (user && user.roleName) || '';
  accountApplyTheme(user && user.theme);
  const who = document.getElementById('sfUser'); if (who && window.currentUserName) who.textContent = window.currentUserName;
  if (typeof msgPaintBadges === 'function') msgPaintBadges();
}
// A saved per-user theme wins after sign-in; without one the local (this device) value stays.
function accountApplyTheme(pref) {
  if (pref === 'dark' || pref === 'light') setTheme(pref);
}
function accountDeviceTheme() { return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; }
async function accountSaveTheme(pref) {
  try { await apiCall('PUT', '/account/theme', { theme: pref }); } catch (e) { toast('Could not save your theme.', true); }
}
(function () {
  const b = document.getElementById('themeToggleBtn');
  if (b) b.addEventListener('click', () => { if (authToken) accountSaveTheme(getTheme()); });
})();

// ------------------------------------------------------------ the page
const ACTION_WORDS = { LOGIN: 'Signed in', LOGOUT: 'Signed out', SESSIONS_SIGNED_OUT: 'Signed out other devices', PIN_CHANGED: 'Changed PIN', TEAM_MESSAGE_REMOVED: 'Removed a team message' };
const humanAction = (a) => ACTION_WORDS[a] || String(a || '').toLowerCase().replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const fmtWhen = (iso) => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + ChatThread.timeLabel(d); };

function accSection(title, desc) {
  const s = aEl('section', 'acc-section');
  s.appendChild(aEl('h2', 'acc-h', title));
  if (desc) s.appendChild(aEl('p', 'acc-desc', desc));
  return s;
}
function accRow(label, value) {
  const r = aEl('div', 'acc-row'); r.append(aEl('span', 'acc-k', label), aEl('span', 'acc-v', value)); return r;
}

async function accountOpen() {
  const page = document.getElementById('pageAccount');
  page.textContent = '';
  const wrap = aEl('div', 'container acc-wrap');
  const title = aEl('h1', 'page-title', 'My account');
  wrap.append(title, aEl('p', 'page-sub', 'Your sign-in, devices and appearance.'));
  const body = aEl('div', 'acc-body'); wrap.appendChild(body); page.appendChild(wrap);

  // Profile
  const prof = accSection('Profile'); body.appendChild(prof);
  // Security
  const sec = accSection('Security', 'Choose a PIN of 4 to 6 digits. Not all the same digit and not a straight run such as 1234.');
  const f = aEl('form', 'acc-form'); f.setAttribute('novalidate', '');
  const mk = (id, label, ac) => { const w = aEl('div', 'acc-field'); const l = aEl('label', 'field-label', label); l.htmlFor = id; const i = aEl('input', 'field-input'); i.id = id; i.type = 'password'; i.inputMode = 'numeric'; i.maxLength = 6; i.autocomplete = ac; w.append(l, i); f.appendChild(w); return i; };
  const cur = mk('accCur', 'Current PIN', 'current-password'), n1 = mk('accNew', 'New PIN', 'new-password'), n2 = mk('accNew2', 'New PIN again', 'new-password');
  const msg = aEl('div', 'field-help acc-msg'); msg.setAttribute('role', 'alert');
  const save = aEl('button', 'btn btn-gold', 'Change PIN'); save.type = 'submit';
  f.append(msg, save); sec.appendChild(f); body.appendChild(sec);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.textContent = ''; msg.classList.remove('ok');
    if (!/^\d{4,6}$/.test(n1.value)) { msg.textContent = 'The new PIN must be 4 to 6 digits.'; return; }
    if (n1.value !== n2.value) { msg.textContent = 'The two new PINs do not match.'; return; }
    save.disabled = true;
    try {
      const r = await apiCall('POST', '/account/change-pin', { currentPin: cur.value, newPin: n1.value });
      if (r && r.ok) { cur.value = n1.value = n2.value = ''; msg.classList.add('ok'); msg.textContent = 'PIN changed. Your other devices were signed out.'; accountLoadDevices(devBox); }
      else msg.textContent = (r && r.error) || 'Could not change the PIN.';
    } catch (x) { msg.textContent = x.message || 'Could not change the PIN.'; }
    save.disabled = false;
  });
  // Devices
  const dev = accSection('Devices', 'Where you are signed in.'); const devBox = aEl('div', 'acc-list'); dev.appendChild(devBox); body.appendChild(dev);
  // Appearance
  const app = accSection('Appearance', 'Saved for your account on every device.'); body.appendChild(app);
  const seg = aEl('div', 'acc-seg'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-label', 'Theme');
  [['dark', 'Dark'], ['light', 'Light'], ['device', 'Follow device']].forEach(([v, l]) => {
    const b = aEl('button', 'acc-seg-btn', l); b.type = 'button'; b.dataset.v = v; b.setAttribute('role', 'radio');
    b.addEventListener('click', async () => {
      if (v === 'device') { try { localStorage.removeItem(THEME_KEY); } catch (e) { /* ignore */ } setTheme(accountDeviceTheme()); try { localStorage.removeItem(THEME_KEY); } catch (e) { /* ignore */ } await accountSaveTheme(null); }
      else { setTheme(v); await accountSaveTheme(v); }
      paintSeg(v);
    });
    seg.appendChild(b);
  });
  const paintSeg = (v) => seg.querySelectorAll('.acc-seg-btn').forEach(b => { const on = b.dataset.v === v; b.classList.toggle('active', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
  app.appendChild(seg); body.appendChild(app);
  // Activity
  const act = accSection('My recent activity', 'The last things you did in the app.'); const actBox = aEl('div', 'acc-list'); act.appendChild(actBox); body.appendChild(act);
  // Access
  const acc = accSection('Your access', 'What your role lets you do.'); const accBox = aEl('div', 'acc-list'); acc.appendChild(accBox); body.appendChild(acc);

  // Load
  apiCall('GET', '/account/me').then(r => {
    if (!r || !r.ok) return;
    const p = r.profile; accState.me = p;
    prof.append(accRow('Name', p.name), accRow('Username', p.username), accRow('Role', p.roleName + (p.isOwner ? ' (Owner)' : '')));
    paintSeg(p.theme || 'device');
    if (p.isOwner) accOwnerPassword(sec, f, p.credentialType === 'password', devBox);
  }).catch(() => {});
  accountLoadDevices(devBox);
  apiCall('GET', '/account/activity').then(r => {
    actBox.textContent = '';
    if (!r || !r.ok || !r.entries.length) { actBox.appendChild(aEl('div', 'acc-empty', 'Nothing yet.')); return; }
    accState.activityAll = r.entries; accState.activityShown = 0;
    const more = aEl('button', 'btn btn-ghost btn-small', 'Show more'); more.type = 'button';
    const paint = () => {
      const next = accState.activityAll.slice(accState.activityShown, accState.activityShown + 10);
      next.forEach(e => { const row = aEl('div', 'acc-act'); row.append(aEl('span', 'acc-act-t', humanAction(e.action)), aEl('span', 'acc-act-d', typeof e.details === 'string' ? e.details : ''), aEl('span', 'acc-act-w', fmtWhen(e.at))); actBox.insertBefore(row, more.isConnected ? more : null); });
      accState.activityShown += next.length;
      if (accState.activityShown >= accState.activityAll.length) more.remove(); else if (!more.isConnected) actBox.appendChild(more);
    };
    more.addEventListener('click', paint); paint();
  }).catch(() => {});
  apiCall('GET', '/account/access').then(r => {
    accBox.textContent = '';
    if (!r || !r.ok) return;
    accBox.appendChild(accRow('Role', r.roleName + (r.isOwner ? ' (Owner)' : '')));
    if (r.isOwner) accBox.appendChild(accRow('Platform support', 'You can contact support (owner only)'));
    r.areas.forEach(a => accBox.appendChild(accRow(a.area, a.abilities.join(', '))));
  }).catch(() => {});
}

// Owners only: use a free password (10-128 characters, spaces allowed) instead of a PIN. Never forced.
function accStrength(pw) {
  const len = [...pw].length; let score = 0;
  if (len >= 10) score++; if (len >= 14) score++; if (len >= 20) score++;
  if (/[a-z]/.test(pw) && /[A-Z\d\W]/.test(pw)) score++;
  if (new Set(pw).size >= 8) score++;
  if (len < 10) return { level: 0, text: len ? 'Too short: use at least 10 characters.' : '' };
  return score <= 2 ? { level: 1, text: 'Okay. Longer is stronger: try a short sentence.' } : score === 3 ? { level: 2, text: 'Good.' } : { level: 3, text: 'Strong.' };
}
function accOwnerPassword(sec, pinForm, hasPassword, devBox) {
  const box = accSection(hasPassword ? 'Password' : 'Use a stronger password',
    hasPassword ? 'You sign in with a password. Choose a new one below (10 to 128 characters, spaces allowed).' : 'Optional. Instead of a 4 to 6 digit PIN you can sign in with a password of 10 to 128 characters. Spaces are allowed, so a short sentence works well.');
  const f = aEl('form', 'acc-form'); f.setAttribute('novalidate', '');
  const mk = (id, label, ac) => { const w = aEl('div', 'acc-field'); const l = aEl('label', 'field-label', label); l.htmlFor = id; const i = aEl('input', 'field-input'); i.id = id; i.type = 'password'; i.maxLength = 128; i.autocomplete = ac; i.setAttribute('inputmode', 'text'); w.append(l, i); f.appendChild(w); return i; };
  const cur = mk('accPwCur', hasPassword ? 'Current password' : 'Current PIN', 'current-password');
  const n1 = mk('accPwNew', 'New password', 'new-password'), n2 = mk('accPwNew2', 'New password again', 'new-password');
  const meter = aEl('div', 'acc-meter'); const bar = aEl('span', 'acc-meter-bar'); meter.appendChild(bar);
  const hint = aEl('div', 'field-help'); hint.setAttribute('aria-live', 'polite');
  n1.addEventListener('input', () => { const r = accStrength(n1.value); meter.dataset.level = String(r.level); hint.textContent = r.text; });
  const msg = aEl('div', 'field-help acc-msg'); msg.setAttribute('role', 'alert');
  const save = aEl('button', 'btn btn-gold', hasPassword ? 'Change password' : 'Use this password'); save.type = 'submit';
  f.append(meter, hint, msg, save); box.appendChild(f);
  if (hasPassword) pinForm.parentNode.parentNode.replaceChild(box, pinForm.parentNode); else sec.parentNode.insertBefore(box, sec.nextSibling);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.textContent = ''; msg.classList.remove('ok');
    if ([...n1.value].length < 10) { msg.textContent = 'Use at least 10 characters.'; return; }
    if (n1.value !== n2.value) { msg.textContent = 'The two new passwords do not match.'; return; }
    save.disabled = true;
    try {
      const r = await apiCall('POST', '/account/change-pin', { currentPin: cur.value, newPassword: n1.value });
      if (r && r.ok) { cur.value = n1.value = n2.value = ''; meter.dataset.level = '0'; hint.textContent = ''; msg.classList.add('ok'); msg.textContent = 'Password saved. Use it the next time you sign in. Your other devices were signed out.'; accountLoadDevices(devBox); }
      else msg.textContent = (r && r.error) || 'Could not save the password.';
    } catch (x) { msg.textContent = x.message || 'Could not save the password.'; }
    save.disabled = false;
  });
}

async function accountLoadDevices(box) {
  box.textContent = '';
  try {
    const r = await apiCall('GET', '/account/sessions');
    if (!r || !r.ok) return;
    r.sessions.forEach(s => {
      const row = aEl('div', 'acc-dev');
      const main = aEl('div', 'acc-dev-main'); main.appendChild(aEl('span', 'acc-dev-name', s.device));
      if (s.current) main.appendChild(aEl('span', 'status-chip', 'This device'));
      row.append(main, aEl('div', 'acc-dev-sub', 'Signed in ' + fmtWhen(s.createdAt) + (s.lastUsedAt ? ' - last used ' + fmtWhen(s.lastUsedAt) : '')));
      box.appendChild(row);
    });
    if (r.sessions.length > 1) {
      const b = aEl('button', 'btn btn-ghost btn-small', 'Sign out other devices'); b.type = 'button';
      b.addEventListener('click', () => openConfirm('Sign out other devices?', 'Every other device will need to sign in again. This device stays signed in.', async () => {
        const x = await apiCall('POST', '/account/sign-out-others', {});
        if (x && x.ok) { toast('Signed out ' + x.signedOut + ' other device' + (x.signedOut === 1 ? '' : 's') + '.'); accountLoadDevices(box); } else toast((x && x.error) || 'Could not sign out.', true);
      }, 'Sign out'));
      box.appendChild(b);
    }
  } catch (e) { /* leave empty */ }
}

// ------------------------------------------------------------ phone "More" sheet (existing overlay + action-sheet pattern)
function moreSheet() {
  let o = document.getElementById('moreSheetOverlay');
  if (!o) {
    o = aEl('div', 'modal-overlay more-overlay'); o.id = 'moreSheetOverlay';
    o.addEventListener('click', (e) => { if (e.target === o) closeModal(o); });
    document.body.appendChild(o);
  }
  o.textContent = '';
  const sheet = aEl('div', 'action-sheet more-sheet'); sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-label', 'More');
  const who = aEl('div', 'more-who'); who.append(aEl('div', 'more-name', window.currentUserName || ''), aEl('div', 'more-role', (window.currentRoleName || '') + (window.currentIsOwner ? ' - Owner' : '')));
  sheet.appendChild(who);
  const item = (label, fn, badge) => {
    const b = aEl('button', 'action-sheet-item more-item'); b.type = 'button';
    b.appendChild(aEl('span', 'more-label', label));
    if (badge) { const bd = aEl('span', 'unread-badge hidden'); bd.setAttribute('data-msg-badge', ''); b.appendChild(bd); }
    b.addEventListener('click', () => { closeModal(o); fn(); });
    sheet.appendChild(b);
  };
  item('Messages', () => switchPage('messages'), true);
  if (can('settings', 'manage')) item('Settings', () => switchPage('settings'));
  item('My account', () => switchPage('account'));
  item('Sign out', () => document.getElementById('logoutBtn').click());
  const c = aEl('button', 'action-sheet-cancel', 'Close'); c.type = 'button'; c.addEventListener('click', () => closeModal(o)); sheet.appendChild(c);
  o.appendChild(sheet);
  if (!window.currentRoleName) apiCall('GET', '/account/me', null, 'json', 8000, true).then(r => { if (r && r.ok) { window.currentRoleName = r.profile.roleName; const el = sheet.querySelector('.more-role'); if (el) el.textContent = r.profile.roleName + (r.profile.isOwner ? ' - Owner' : ''); } }).catch(() => {});
  msgPaintBadges();
  openModal(o);
  const f = sheet.querySelector('.more-item'); if (f) f.focus();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const o = document.getElementById('moreSheetOverlay'); if (o && o.classList.contains('open')) closeModal(o); } });
(function () {
  const m = document.getElementById('navMore'); if (m) m.addEventListener('click', moreSheet);
  const sf = document.getElementById('sfWho'); if (sf) sf.addEventListener('click', () => switchPage('account'));
  const bs = document.getElementById('brandSub');
  if (bs) { bs.setAttribute('role', 'link'); bs.tabIndex = 0; bs.classList.add('quiet-link'); bs.addEventListener('click', () => switchPage('account')); bs.addEventListener('keydown', (e) => { if (e.key === 'Enter') switchPage('account'); }); }
})();

window.accountApplyProfile = accountApplyProfile; window.accountOpen = accountOpen; window.moreSheet = moreSheet;
