'use strict';
/* Public registration ("Request access") and the status screen a not-yet-approved owner sees after signing in.
 * Everything is built with textContent (no innerHTML). The wizard keeps its state in memory only: the password is never written to
 * localStorage/sessionStorage and is wiped as soon as the request is sent. The server decides what a pending account may do
 * (auth.js gate); this file only draws the two screens. */
(function () {
  const root = () => document.getElementById('onboardingScreen');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const STEPS = ['About you', 'Your venue', 'Review and submit'];
  let S = null;   // wizard state (memory only)

  function show() {
    ['authScreen', 'loadingScreen', 'statusScreen'].forEach((id) => { const n = document.getElementById(id); if (n) { n.classList.add('hidden'); if (id === 'loadingScreen') n.classList.add('fade-out'); } });
    const a = document.getElementById('app'); if (a) a.classList.add('hidden');
    root().classList.remove('hidden'); root().scrollTop = 0;
  }
  function hide() { const r = root(); if (r) { r.classList.add('hidden'); r.textContent = ''; } S = null; }

  function shell(title, sub) {
    const r = root(); r.textContent = '';
    const wrap = el('div', 'ob-wrap');
    const head = el('div', 'ob-head');
    const logo = el('img', 'ob-logo'); logo.src = 'assets/stock-logo.png'; logo.alt = '';
    head.append(logo, el('div', 'ob-brand', 'Stock Counter'));
    wrap.appendChild(head);
    wrap.appendChild(el('h1', 'ob-title', title));
    if (sub) wrap.appendChild(el('p', 'ob-sub', sub));
    r.appendChild(wrap);
    return wrap;
  }
  const field = (parent, id, label, opts = {}) => {
    const w = el('div', 'ob-field');
    const l = el('label', 'field-label', label + (opts.optional ? ' (optional)' : '')); l.htmlFor = id;
    let i;
    if (opts.options) { i = el('select', 'field-input'); opts.options.forEach(([v, t]) => { const o = el('option', null, t); o.value = v; i.appendChild(o); }); }
    else if (opts.area) { i = el('textarea', 'field-input ob-area'); i.rows = 3; }
    else { i = el('input', 'field-input'); i.type = opts.type || 'text'; }
    i.id = id; if (opts.max) i.maxLength = opts.max; if (opts.auto) i.autocomplete = opts.auto; if (opts.mode) i.setAttribute('inputmode', opts.mode);
    if (opts.ph) i.placeholder = opts.ph;
    if (opts.noCap) { i.setAttribute('autocapitalize', 'off'); i.setAttribute('autocorrect', 'off'); i.spellcheck = false; }
    i.value = opts.value == null ? '' : opts.value;
    w.append(l, i);
    if (opts.help) w.appendChild(el('div', 'field-help', opts.help));
    const err = el('div', 'field-help ob-err'); err.setAttribute('role', 'alert'); w.appendChild(err);
    parent.appendChild(w);
    return { input: i, err, wrap: w };
  };
  const setErr = (f, msg) => { f.err.textContent = msg || ''; f.input.setAttribute('aria-invalid', msg ? 'true' : 'false'); return !msg; };
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;


  // ---- country picker (searchable list) and the currency / time zone block that follows from it
  const countryOf = (code) => (S.countries || []).find((c) => c.code === code) || null;
  function countryField(parent, d) {
    const w = el('div', 'ob-field ob-combo');
    const l = el('label', 'field-label', 'Country'); l.htmlFor = 'obCountry';
    const i = el('input', 'field-input'); i.type = 'text'; i.id = 'obCountry'; i.autocomplete = 'off'; i.setAttribute('role', 'combobox'); i.setAttribute('aria-expanded', 'false'); i.setAttribute('aria-controls', 'obCountryList');
    i.setAttribute('aria-autocomplete', 'list'); i.placeholder = S.countries ? 'Start typing your country' : 'Loading…'; i.spellcheck = false;
    const c0 = countryOf(d.country); i.value = c0 ? c0.name : '';
    const list = el('div', 'ob-list'); list.id = 'obCountryList'; list.setAttribute('role', 'listbox'); list.hidden = true;
    const err = el('div', 'field-help ob-err'); err.setAttribute('role', 'alert');
    if (S.loadError) err.textContent = S.loadError;
    w.append(l, i, list, err); parent.appendChild(w);
    let closeTimer = null;
    const close = () => { clearTimeout(closeTimer); list.hidden = true; i.setAttribute('aria-expanded', 'false'); };
    const render = () => {
      clearTimeout(closeTimer);   // a blur from a moment ago must not close a list that was just reopened
      const q = i.value.trim().toLowerCase();
      const hits = (S.countries || []).filter((c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q);
      list.textContent = '';
      if (!hits.length) list.appendChild(el('div', 'ob-opt-empty', 'No country matches that.'));
      hits.forEach((c) => {
        const b = el('button', 'ob-opt', c.name); b.type = 'button'; b.setAttribute('role', 'option');
        b.addEventListener('mousedown', (e) => e.preventDefault());   // keep focus in the input until the tap lands
        b.addEventListener('click', () => pick(c));
        list.appendChild(b);
      });
      list.hidden = false; i.setAttribute('aria-expanded', 'true');
    };
    const pick = (c) => {
      d.country = c.code; d.currency = c.currency || ''; d.timezone = c.timezone; i.value = c.name; setErr({ input: i, err }, ''); close();
      if (S.geoRefresh) S.geoRefresh();
    };
    i.addEventListener('focus', render);
    i.addEventListener('input', () => { if (d.country && (countryOf(d.country) || {}).name !== i.value) { d.country = ''; d.currency = ''; d.timezone = ''; if (S.geoRefresh) S.geoRefresh(); } render(); });
    i.addEventListener('blur', () => { closeTimer = setTimeout(close, 120); });
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && !list.hidden) { const f = list.querySelector('.ob-opt'); if (f) { e.preventDefault(); f.click(); } }
    });
    return { input: i, err, wrap: w, get value() { return d.country; } };
  }
  function geoBlock(parent, d) {
    const box = el('div', 'ob-geo'); parent.appendChild(box);
    const out = { box, getTimezone: () => d.timezone, getCurrency: () => d.currency };
    const currencies = () => { try { return Intl.supportedValuesOf('currency'); } catch (e) { return d.currency ? [d.currency] : []; } };
    const curName = (c) => { try { return new Intl.DisplayNames(['en'], { type: 'currency' }).of(c); } catch (e) { return ''; } };
    let changing = false;
    const draw2 = () => {
      box.textContent = '';
      const c = countryOf(d.country);
      if (!c) { box.hidden = true; return; }
      box.hidden = false;
      // Currency: shown as a plain line with a Change link; the select appears only when asked for.
      const row = el('div', 'ob-readrow');
      row.appendChild(el('span', 'ob-readlabel', 'Currency'));
      if (!changing) {
        row.appendChild(el('span', 'ob-readvalue', d.currency ? d.currency + (curName(d.currency) ? ' · ' + curName(d.currency) : '') : 'Not set'));
        const ch = el('button', 'ob-linkbtn', 'Change'); ch.type = 'button'; ch.addEventListener('click', () => { changing = true; draw2(); });
        row.appendChild(ch);
        box.appendChild(row);
      } else {
        box.appendChild(row);
        const sel = el('select', 'field-input'); sel.id = 'obCurrency'; sel.setAttribute('aria-label', 'Currency');
        const list = currencies(); if (d.currency && !list.includes(d.currency)) list.unshift(d.currency);
        list.forEach((code) => { const o = el('option', null, code + (curName(code) ? ' · ' + curName(code) : '')); o.value = code; sel.appendChild(o); });
        sel.value = d.currency; sel.addEventListener('change', () => { d.currency = sel.value; });
        box.appendChild(sel);
      }
      // Time zone: one zone = a plain line; several = a list limited to that country's zones, default preselected.
      const zones = c.zones && c.zones.length ? c.zones : [c.timezone];
      if (zones.length > 1) {
        const w = el('div', 'ob-field');
        const l = el('label', 'field-label', 'Time zone'); l.htmlFor = 'obTz';
        const sel = el('select', 'field-input'); sel.id = 'obTz';
        zones.forEach((z) => { const o = el('option', null, z.replace(/_/g, ' ')); o.value = z; sel.appendChild(o); });
        if (!zones.includes(d.timezone)) d.timezone = c.timezone;
        sel.value = d.timezone; sel.addEventListener('change', () => { d.timezone = sel.value; });
        w.append(l, sel); box.appendChild(w);
      } else {
        d.timezone = zones[0];
        const r2 = el('div', 'ob-readrow'); r2.append(el('span', 'ob-readlabel', 'Time zone'), el('span', 'ob-readvalue', zones[0].replace(/_/g, ' ')));
        box.appendChild(r2);
      }
    };
    S.geoRefresh = () => { changing = false; draw2(); };
    draw2();
    return out;
  }

  // ------------------------------------------------------------------ wizard
  async function openWizard() {
    S = { step: 0, d: { fullName: '', email: '', venueName: '', country: '', timezone: '', currency: '', city: '', posSystem: '', posOther: '', venueType: '', businessId: '', staffCount: '', username: '', password: '', note: '', accept: false }, countries: null, venueTypes: [], userOk: null };
    show(); draw();
    try {
      const r = await apiCall('GET', '/onboarding/countries');
      if (S) { S.countries = r.countries || []; S.venueTypes = r.venueTypes || []; if (S.step === 1) draw(); }
    } catch (e) { if (S) { S.countries = []; S.loadError = 'Could not load the country list. Check your connection and go back one step and forward again.'; } }
  }

  function progress(wrap) {
    const p = el('div', 'ob-progress'); p.setAttribute('role', 'progressbar'); p.setAttribute('aria-valuemin', '1'); p.setAttribute('aria-valuemax', String(STEPS.length)); p.setAttribute('aria-valuenow', String(S.step + 1));
    p.setAttribute('aria-label', 'Step ' + (S.step + 1) + ' of ' + STEPS.length + ': ' + STEPS[S.step]);
    const bar = el('div', 'ob-progress-bar'); STEPS.forEach((n, i) => bar.appendChild(el('span', 'ob-seg' + (i < S.step ? ' done' : i === S.step ? ' on' : ''))));
    p.appendChild(bar); p.appendChild(el('div', 'ob-progress-label', 'Step ' + (S.step + 1) + ' of ' + STEPS.length + ' · ' + STEPS[S.step]));
    wrap.appendChild(p);
  }

  // The wizard page: brand row, then a layout of [aside: title, intro, "What happens next", login link] and [main: progress + form].
  // On phones the aside dissolves into the column (title, then the form; the numbered list sits inside the form on step 1 only).
  const NEXT_ITEMS = ['You send this request.', 'We review it by hand, usually within a day.', 'Log in with the details you choose here to see your status. When we approve it, the same login opens your restaurant.'];
  const nextList = (cls) => { const box = el('div', cls); box.appendChild(el('h2', 'ob-next-title', 'What happens next')); const ol = el('ol', 'ob-next-list'); NEXT_ITEMS.forEach((t) => ol.appendChild(el('li', null, t))); box.appendChild(ol); return box; };

  function wizardShell() {
    const r = root(); r.textContent = '';
    const wrap = el('div', 'ob-wrap ob-wizard');
    const head = el('div', 'ob-head');
    const logo = el('img', 'ob-logo'); logo.src = 'assets/stock-logo.png'; logo.alt = '';
    head.append(logo, el('div', 'ob-brand', 'Stock Counter'));
    const layout = el('div', 'ob-layout');
    const aside = el('div', 'ob-aside');
    aside.append(el('h1', 'ob-title', 'Request access'), el('p', 'ob-sub', 'Tell us about you and your venue. We review every request by hand, usually within a day.'));
    aside.appendChild(nextList('ob-next ob-next-aside'));
    const lg = el('p', 'ob-loginline'); lg.append('Already have a login? ');
    const lb = el('button', 'ob-linkbtn', 'Log in'); lb.type = 'button'; lb.addEventListener('click', toLogin); lg.appendChild(lb); aside.appendChild(lg);
    const main = el('div', 'ob-main');
    layout.append(aside, main); wrap.append(head, layout); r.appendChild(wrap);
    return main;
  }

  function draw() {
    const main = wizardShell();
    progress(main);
    const form = el('form', 'ob-form'); form.setAttribute('novalidate', ''); form.autocomplete = 'off';
    main.appendChild(form);
    const d = S.d; let fs = {};
    const group = (title, editStep) => {
      const g = el('section', 'ob-group'); const h = el('div', 'ob-group-head'); h.appendChild(el('h2', 'ob-group-title', title));
      if (editStep != null) { const eb = el('button', 'ob-linkbtn', 'Edit'); eb.type = 'button'; eb.setAttribute('aria-label', 'Edit ' + title.toLowerCase()); eb.addEventListener('click', () => { collect(); S.step = editStep; draw(); }); h.appendChild(eb); }
      g.appendChild(h); form.appendChild(g); return g;
    };
    if (S.step === 0) {
      fs.fullName = field(form, 'obName', 'Full name', { value: d.fullName, max: 80, auto: 'name' });
      fs.email = field(form, 'obEmail', 'Email', { value: d.email, max: 160, type: 'email', auto: 'email', mode: 'email', noCap: true, help: 'We use it only to contact you about this request. It is not verified.' });
      fs.password = field(form, 'obPw', 'Password', { value: d.password, max: 128, type: 'password', auto: 'new-password', noCap: true, help: '10 to 128 characters. Spaces are allowed, so a short sentence works well.' });
      const meter = el('div', 'acc-meter'); meter.dataset.level = '0'; meter.appendChild(el('span', 'acc-meter-bar'));
      const hint = el('div', 'field-help'); hint.setAttribute('aria-live', 'polite');
      fs.password.wrap.insertBefore(meter, fs.password.err); fs.password.wrap.insertBefore(hint, fs.password.err);
      const paint = () => { const r = window.accStrength ? window.accStrength(fs.password.input.value) : { level: 0, text: '' }; meter.dataset.level = String(r.level); hint.textContent = r.text; };
      fs.password.input.addEventListener('input', paint); if (d.password) paint();
      fs.password2 = field(form, 'obPw2', 'Repeat password', { value: d.password2 != null ? d.password2 : d.password, max: 128, type: 'password', auto: 'new-password', noCap: true });
      form.appendChild(nextList('ob-next ob-next-inline'));   // phones only, step 1 only (CSS); desktop shows the aside copy
    } else if (S.step === 1) {
      fs.venueName = field(form, 'obVenue', 'Venue name', { value: d.venueName, max: 80 });
      fs.venueType = field(form, 'obType', 'Type of venue', { options: [['', 'Choose a type']].concat((S.venueTypes.length ? S.venueTypes : ['restaurant', 'bar', 'cafe', 'hotel', 'club', 'catering', 'other']).map((v) => [v, v.charAt(0).toUpperCase() + v.slice(1)])), value: d.venueType });
      fs.country = countryField(form, d);
      fs.city = field(form, 'obCity', 'City', { value: d.city, max: 80, auto: 'address-level2' });
      fs.geo = geoBlock(form, d);
      fs.posSystem = field(form, 'obPos', 'Which POS system do you use?', { options: [['', 'Choose one'], ['flatpay', 'Flatpay'], ['other', 'Other (tell us which)'], ['none', 'None']], value: d.posSystem });
      fs.posOther = field(form, 'obPosOther', 'Which POS system?', { value: d.posOther, max: 40 });
      const posNote = el('div', 'field-help ob-posnote', 'Importing sales reports works with Flatpay today. Stock counting, purchases and recipes work with any POS, or none.');
      fs.posSystem.wrap.insertBefore(posNote, fs.posSystem.err);
      const syncPos = () => { fs.posOther.wrap.hidden = fs.posSystem.input.value !== 'other'; };
      fs.posSystem.input.addEventListener('change', syncPos); syncPos();
      form.appendChild(el('p', 'field-help ob-langnote', 'The app is in English and uses metric units (ml, cl, kg) for now.'));
    } else {
      const cname = ((S.countries || []).find((c) => c.code === d.country) || {}).name || d.country;
      const dl = (g, rows) => { const sum = el('dl', 'ob-summary'); rows.forEach(([k, v]) => { if (v) sum.append(el('dt', null, k), el('dd', null, v)); }); g.appendChild(sum); };
      dl(group('About you', 0), [['Name', d.fullName], ['Email', d.email], ['Password', '•'.repeat(Math.min(12, [...d.password].length)) + ' (hidden)']]);
      dl(group('Your venue', 1), [['Venue', d.venueName], ['Type', d.venueType.charAt(0).toUpperCase() + d.venueType.slice(1)], ['Country', cname], ['City', d.city], ['Currency', d.currency], ['Time zone', (d.timezone || '').replace(/_/g, ' ')],
        ['POS system', d.posSystem === 'flatpay' ? 'Flatpay' : d.posSystem === 'none' ? 'None' : d.posSystem === 'other' ? 'Other: ' + d.posOther : d.posSystem]]);
      const gl = group('Your login');
      fs.username = field(gl, 'obUser', 'Username', { value: d.username, max: 60, noCap: true, auto: 'username', help: 'You sign in with this. It must contain an @, for example name@venue.' });
      const st = el('div', 'field-help ob-userstate'); st.setAttribute('aria-live', 'polite'); fs.username.wrap.insertBefore(st, fs.username.err);
      // The suggestion follows the name and venue until the person types their own; after that it is never overwritten.
      fs.username.input.addEventListener('input', (e) => { if (e.isTrusted) S.userTouched = true; });
      if (!S.userTouched) { d.username = ''; fs.username.input.value = ''; suggestUser(fs.username.input); }
      let tmr = null;
      const check = async () => {
        const v = fs.username.input.value.trim().toLowerCase(); S.userOk = null; st.textContent = '';
        if (!v) return;
        if (!/^[a-z0-9._@-]{3,60}$/.test(v) || v.indexOf('@') < 1) { st.textContent = 'Use letters, digits and . _ @ - and include an @.'; st.className = 'field-help ob-userstate bad'; return; }
        st.textContent = 'Checking…'; st.className = 'field-help ob-userstate';
        try { const r = await apiCall('POST', '/onboarding/username-available', { username: v }); if (fs.username.input.value.trim().toLowerCase() !== v) return; S.userOk = !!r.available; st.textContent = r.available ? 'Available.' : (r.reason || 'That username is taken. Choose another.'); st.className = 'field-help ob-userstate ' + (r.available ? 'ok' : 'bad'); }
        catch (e) { st.textContent = ''; }
      };
      fs.username.input.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(check, 450); });
      if (d.username) check();
      const go = group('Optional');
      fs.businessId = field(go, 'obBiz', 'Business or tax ID', { value: d.businessId, max: 40, optional: true, noCap: true });
      fs.staffCount = field(go, 'obStaff', 'Number of staff', { value: d.staffCount, max: 6, optional: true, mode: 'numeric' });
      fs.note = field(go, 'obNote', 'A short note to us', { area: true, max: 600, optional: true, value: d.note });
      // Honeypot: invisible to people, tempting to bots.
      const hp = el('div', 'ob-hp'); hp.setAttribute('aria-hidden', 'true');
      const hpl = el('label', null, 'Website'); const hpi = el('input'); hpi.type = 'text'; hpi.name = 'website'; hpi.tabIndex = -1; hpi.autocomplete = 'off'; hpi.id = 'obWebsite'; hpl.htmlFor = 'obWebsite'; hp.append(hpl, hpi); form.appendChild(hp);
      const ck = el('label', 'ob-check'); const cb = el('input'); cb.type = 'checkbox'; cb.id = 'obAccept'; cb.checked = !!d.accept;
      const txt = el('span'); txt.append('I accept the ');
      const lt = el('a', null, 'Terms'); lt.href = '/terms'; lt.target = '_blank'; lt.rel = 'noopener';
      const lp = el('a', null, 'Privacy page'); lp.href = '/privacy'; lp.target = '_blank'; lp.rel = 'noopener';
      txt.append(lt, ' and the ', lp, '.'); ck.append(cb, txt); form.appendChild(ck);
      fs.accept = { input: cb, err: el('div', 'field-help ob-err'), wrap: ck }; fs.accept.err.setAttribute('role', 'alert'); form.appendChild(fs.accept.err);
      fs.hp = { input: hpi };
    }
    const msg = el('div', 'field-help ob-err ob-formerr'); msg.setAttribute('role', 'alert'); form.appendChild(msg);
    // Action row: on phones a footer that sticks to the bottom of the scrolling screen (CSS); on desktop it follows the form.
    const acts = el('div', 'ob-actions');
    const back = el('button', S.step === 0 ? 'ob-linkbtn ob-backlogin' : 'btn btn-ghost', S.step === 0 ? 'Back to login' : 'Back'); back.type = 'button';
    const next = el('button', 'btn btn-gold', S.step === STEPS.length - 1 ? 'Submit request' : 'Next'); next.type = 'submit';
    acts.append(back, next); form.appendChild(acts);
    function collect() {
      Object.keys(fs).forEach((k) => { if (k === 'hp' || k === 'accept' || k === 'password2' || k === 'country' || k === 'geo' || !fs[k].input) return; d[k] = fs[k].input.value; });
      if (fs.password2) d.password2 = fs.password2.input.value;
      if (fs.accept) d.accept = fs.accept.input.checked;
    }
    back.addEventListener('click', () => { collect(); if (S.step === 0) { toLogin(); return; } S.step--; draw(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); collect(); msg.textContent = '';
      if (!validate(fs)) return;
      if (S.step < STEPS.length - 1) { S.step++; draw(); root().scrollTop = 0; return; }
      next.disabled = true; back.disabled = true; next.textContent = 'Sending…';
      try {
        const r = await apiCall('POST', '/onboarding/register', {
          fullName: d.fullName, email: d.email, venueName: d.venueName, country: d.country, timezone: d.timezone, currency: d.currency, city: d.city, posSystem: d.posSystem, posOther: d.posSystem === 'other' ? d.posOther : '', venueType: d.venueType,
          businessId: d.businessId, staffCount: d.staffCount === '' ? null : Number(d.staffCount), username: d.username, password: d.password, note: d.note, acceptTerms: d.accept === true,
          website: fs.hp.input.value });
        const uname = r.username || d.username;
        d.password = ''; d.password2 = '';
        done(uname);
      } catch (x) {
        next.disabled = false; back.disabled = false; next.textContent = 'Submit request';
        msg.textContent = x.message || 'Could not send the request. Try again.';
        if (x.code === 'USERNAME_TAKEN') { S.userOk = false; S.userTouched = true; draw(); const m2 = root().querySelector('.ob-formerr'); if (m2) m2.textContent = x.message; }
      }
    });
    const first = form.querySelector('input,select,textarea'); if (first && !('ontouchstart' in window)) first.focus();
  }

  async function suggestUser(input) {
    try {
      const r = await apiCall('POST', '/onboarding/suggest', { fullName: S.d.fullName, venueName: S.d.venueName });
      if (S && !S.userTouched && r.username && input.isConnected) { input.value = r.username; S.d.username = r.username; input.dispatchEvent(new Event('input')); }
    } catch (e) { /* the person can type one */ }
  }

  function validate(fs) {
    const d = S.d; let ok = true;
    const chk = (f, cond, m) => { if (!f) return; if (!setErr(f, cond ? '' : m)) ok = false; };
    if (S.step === 0) {
      chk(fs.fullName, d.fullName.trim().length > 0, 'Enter your full name.');
      chk(fs.email, EMAIL_RE.test(d.email.trim()), 'Enter a valid email address.');
      const len = [...d.password].length;
      chk(fs.password, len >= 10 && len <= 128 && d.password.trim() !== '', 'Use 10 to 128 characters.');
      chk(fs.password2, d.password === d.password2, 'The two passwords do not match.');
    } else if (S.step === 1) {
      chk(fs.venueName, d.venueName.trim().length > 0, 'Enter the name of your venue.');
      chk(fs.venueType, !!d.venueType, 'Choose the type of venue.');
      chk(fs.country, !!d.country && !!countryOf(d.country), 'Choose your country from the list.');
      chk(fs.city, d.city.trim().length > 0, 'Enter the city.');
      chk(fs.posSystem, ['flatpay', 'other', 'none'].includes(d.posSystem), 'Choose your POS system, or None.');
      if (d.posSystem === 'other') chk(fs.posOther, d.posOther.trim().length > 0, 'Tell us which POS system you use.');
    } else {
      const u = d.username.trim().toLowerCase();
      chk(fs.username, /^[a-z0-9._@-]{3,60}$/.test(u) && u.indexOf('@') > 0, 'Use letters, digits and . _ @ - (3 to 60 characters) and include an @.');
      if (ok && S.userOk === false) { setErr(fs.username, 'That username is taken. Choose another.'); ok = false; }
      d.username = u;
      chk(fs.staffCount, d.staffCount === '' || /^\d{1,6}$/.test(String(d.staffCount).trim()), 'Use a whole number.');
      chk(fs.accept, d.accept === true, 'Please accept the Terms and the Privacy page.');
    }
    if (!ok) {
      const bad = root().querySelector('[aria-invalid="true"]');
      if (bad) { bad.focus({ preventScroll: true }); bad.scrollIntoView({ block: 'center' }); }   // centred, so the sticky footer never covers it
    }
    return ok;
  }

  function done(username) {
    const wrap = shell('Request received', 'Thank you. We will review it and you can sign in at any time to see where it stands.');
    const box = el('div', 'ob-done');
    box.appendChild(el('p', null, 'Your username (shown only once, please note it down):'));
    box.appendChild(el('div', 'ob-username', username));
    box.appendChild(el('p', 'ob-sub', 'Go back and log in with this username and the password you chose.'));
    wrap.appendChild(box);
    const acts = el('div', 'ob-actions'); const go = el('button', 'btn btn-gold', 'Go back and log in'); go.type = 'button'; go.addEventListener('click', toLogin); acts.appendChild(go); wrap.appendChild(acts);
    S = null;
  }

  function toLogin() {
    hide();
    try { const u = new URL(location.href); if (u.searchParams.has('signup')) { u.searchParams.delete('signup'); history.replaceState(null, '', u.pathname + (u.search || '') + u.hash); } } catch (e) { /* ignore */ }
    if (typeof showLogin === 'function') showLogin();
  }

  // ------------------------------------------------------------------ status screen (signed in, not approved)
  const fmtDate = (v) => { try { return new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }); } catch (e) { return ''; } };
  const fmtWhen = (v) => { try { return new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return ''; } };

  async function showStatus() {
    show();
    const wrap = shell('Your request', null);
    const body = el('div', 'ob-status'); wrap.appendChild(body);
    body.appendChild(el('p', 'ob-sub', 'Loading…'));
    let s;
    try { s = await apiCall('GET', '/onboarding/status'); }
    catch (e) { body.textContent = ''; body.appendChild(el('p', 'ob-sub', e.message || 'Could not load the status.')); body.appendChild(signOutBtn()); return; }
    if (s.status === 'approved') { location.reload(); return; }
    body.textContent = '';
    const chip = el('span', 'status-chip ' + (s.status === 'declined' ? 'bad' : s.status === 'info_requested' ? 'waiting' : 'ready'), s.status === 'declined' ? 'Declined' : s.status === 'info_requested' ? 'Information requested' : 'In review');
    body.appendChild(chip);
    if (s.venueName) body.appendChild(el('p', 'ob-venue', s.venueName));
    if (s.status === 'new') {
      body.appendChild(el('p', 'ob-lead', 'Your request is waiting for review.'));
      body.appendChild(el('p', 'ob-sub', 'We look at every request by hand. You do not need to do anything. Sign in again later to see the result.' + (s.submittedAt ? ' Submitted ' + fmtDate(s.submittedAt) + '.' : '')));
    } else if (s.status === 'info_requested') {
      body.appendChild(el('p', 'ob-lead', 'We need a little more information.'));
    } else if (s.status === 'declined') {
      body.appendChild(el('p', 'ob-lead', 'Your request was not approved.'));
      if (s.declineMessage) body.appendChild(el('p', 'ob-note', s.declineMessage));
      if (s.deleteOn) body.appendChild(el('p', 'ob-sub', 'Your request and sign-in will be deleted on ' + fmtDate(s.deleteOn) + '.'));
    }
    if (s.thread && s.thread.length) {
      const th = el('div', 'ob-thread'); th.setAttribute('role', 'log');
      s.thread.forEach((m) => { const b = el('div', 'ob-msg ' + (m.from === 'us' ? 'us' : 'you')); b.appendChild(el('div', 'ob-msg-who', (m.from === 'us' ? 'Stock Counter' : 'You') + ' · ' + fmtWhen(m.at))); b.appendChild(el('div', 'ob-msg-body', m.body)); th.appendChild(b); });
      body.appendChild(th);
    }
    if (s.status === 'info_requested') {
      const f = el('form', 'ob-form'); f.setAttribute('novalidate', '');
      const r = field(f, 'obReply', 'Your reply', { area: true, max: 1000 });
      const msg = el('div', 'field-help ob-err'); msg.setAttribute('role', 'alert'); f.appendChild(msg);
      const acts = el('div', 'ob-actions'); const send = el('button', 'btn btn-gold', 'Send reply'); send.type = 'submit'; acts.appendChild(send); f.appendChild(acts);
      f.addEventListener('submit', async (e) => {
        e.preventDefault(); msg.textContent = '';
        if (!r.input.value.trim()) { msg.textContent = 'Write a reply first.'; return; }
        send.disabled = true;
        try { await apiCall('POST', '/onboarding/reply', { text: r.input.value }); showStatus(); }
        catch (x) { msg.textContent = x.message || 'Could not send the reply.'; send.disabled = false; }
      });
      body.appendChild(f);
    }
    const acts = el('div', 'ob-actions');
    const again = el('button', 'btn btn-ghost', 'Check again'); again.type = 'button'; again.addEventListener('click', showStatus);
    acts.append(again, signOutBtn()); body.appendChild(acts);
  }
  function signOutBtn() {
    const b = el('button', 'btn btn-ghost', 'Sign out'); b.type = 'button';
    b.addEventListener('click', () => {
      const old = authToken; clearAuth(); hide(); showLogin();
      if (old && API_BASE) { try { fetch(API_BASE + '/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + old, 'Content-Type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {}); } catch (e) { /* ignore */ } }
    });
    return b;
  }

  window.Onboarding = { openWizard, showStatus, hide, wantsSignup: () => { try { return new URLSearchParams(location.search).get('signup') === '1'; } catch (e) { return false; } } };
})();
