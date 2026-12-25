'use strict';

// One shared conversation thread, used by the restaurant Team chat, the owner's Support tickets and the platform admin Messages.
// Rules it implements (like Messenger):
//  - messages grow from the bottom upward: the newest sits directly above the composer, a short (or empty) conversation sits at
//    the bottom with free space above it (an inner wrapper with margin-top:auto inside the scrolling element);
//  - opening jumps to the bottom instantly; a new message scrolls smoothly only when the reader is within ~80px of the bottom,
//    otherwise a "New messages" pill appears; sending always scrolls to the bottom; loading older messages keeps what is being read;
//  - a thin "New" divider sits above the first unread message; the thread is only reported as seen when its newest message is
//    visible and the window is focused.
// All text is written with textContent. No inline handlers, no innerHTML with data.
(function () {
  const NEAR = 80;
  const MAX_LINES = 5;
  const coarse = () => window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

  const pad = (n) => (n < 10 ? '0' : '') + n;
  const timeLabel = (d) => pad(d.getHours()) + ':' + pad(d.getMinutes());
  const dayKey = (d) => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
  function dayLabel(d) {
    const now = new Date(), y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (dayKey(d) === dayKey(now)) return 'Today';
    if (dayKey(d) === dayKey(y)) return 'Yesterday';
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  }
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function create(opts) {
    opts = opts || {};
    const root = el('div', 'th');
    const scroll = el('div', 'th-scroll'); scroll.tabIndex = 0; scroll.setAttribute('role', 'log'); scroll.setAttribute('aria-live', 'polite'); scroll.setAttribute('aria-label', opts.label || 'Conversation');
    const inner = el('div', 'th-inner');
    scroll.appendChild(inner);
    const pill = el('button', 'th-pill hidden', 'New messages'); pill.type = 'button';
    const composer = el('div', 'th-composer');
    const err = el('div', 'th-err'); err.setAttribute('role', 'alert');
    const form = el('form', 'th-form'); form.setAttribute('novalidate', '');
    const ta = el('textarea', 'th-input'); ta.rows = 1; ta.maxLength = opts.maxLength || 2000; ta.placeholder = opts.placeholder || 'Write a message'; ta.setAttribute('aria-label', opts.placeholder || 'Write a message'); ta.autocomplete = 'off';
    const send = el('button', 'btn btn-gold th-send', 'Send'); send.type = 'submit'; send.disabled = true;
    form.append(ta, send);
    let curMode = opts.modes ? opts.modes[0][0] : null;
    if (opts.modes) {
      const seg = el('div', 'th-modes'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Message type');
      opts.modes.forEach(([k, label]) => {
        const b = el('button', 'th-mode', label); b.type = 'button'; b.dataset.mode = k; b.setAttribute('aria-pressed', String(k === curMode));
        b.addEventListener('click', () => {
          curMode = k; seg.querySelectorAll('.th-mode').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.mode === k)));
          composer.classList.toggle('th-note-mode', k === 'note');
          if (opts.modeHints && opts.modeHints[k]) { ta.placeholder = opts.modeHints[k].placeholder; hint.textContent = opts.modeHints[k].hint; }
          ta.focus();
        });
        seg.appendChild(b);
      });
      composer.appendChild(seg);
    }
    const hint = el('div', 'th-composer-note', opts.modeHints && curMode ? opts.modeHints[curMode].hint : '');
    composer.append(pill, err, form);
    if (opts.modes) composer.appendChild(hint);
    if (opts.note) composer.appendChild(el('div', 'th-composer-note', opts.note));
    if (opts.readOnlyText) { composer.textContent = ''; composer.appendChild(el('div', 'th-composer-note', opts.readOnlyText)); }
    root.append(scroll, composer);

    let msgs = [];            // oldest first
    let hasMore = false, loadingOlder = false;
    let stick = true;         // reader is at (or near) the bottom
    let unreadAfter = null;   // id of the last message the reader had already seen (a "New" divider goes after it)
    let newCount = 0, lastSeenId = null, seenTimer = null, destroyed = false;

    const atBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= NEAR;
    const toBottom = (smooth) => {
      if (smooth && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' });
      else scroll.scrollTop = scroll.scrollHeight;
    };

    function bubble(m, grouped) {
      if (m.note) {                                                    // internal note: full-width tinted note
        const n = el('div', 'th-internal');
        n.appendChild(el('div', 'th-internal-label', 'Internal note - not visible to the restaurant'));
        n.appendChild(el('div', 'th-body', m.body));
        n.appendChild(el('div', 'th-meta', (m.name ? m.name + ' - ' : '') + timeLabel(new Date(m.at))));
        return n;
      }
      const row = el('div', 'th-row ' + (m.mine ? 'th-mine' : 'th-theirs') + (grouped ? ' th-grouped' : ''));
      const b = el('div', 'th-bubble' + (m.deleted ? ' th-removed' : ''));
      if (!m.mine && !grouped && m.name) b.appendChild(el('div', 'th-name', m.name));
      b.appendChild(el('div', 'th-body', m.deleted ? 'Message removed' : m.body));
      row.appendChild(b);
      const meta = el('div', 'th-meta', timeLabel(new Date(m.at)));
      if (m.canRemove && !m.deleted && opts.onRemove) {
        const x = el('button', 'th-act', 'Remove'); x.type = 'button';
        x.addEventListener('click', () => opts.onRemove(m));
        meta.append(' - ', x);
      }
      row.appendChild(meta);
      return row;
    }

    function render(mode) {
      const prevH = scroll.scrollHeight, prevTop = scroll.scrollTop;
      const fromBottom = prevH - prevTop - scroll.clientHeight;
      inner.textContent = '';
      if (!msgs.length) {
        const e = el('div', 'th-empty');
        e.appendChild(el('div', 'th-empty-title', (opts.empty && opts.empty.title) || 'No messages yet'));
        if (opts.empty && opts.empty.text) e.appendChild(el('div', 'th-empty-text', opts.empty.text));
        inner.appendChild(e);
      } else {
        inner.appendChild(el('div', 'th-start', hasMore ? (loadingOlder ? 'Loading earlier messages' : 'Earlier messages load as you scroll up') : 'Start of conversation'));
        let lastDay = '', prev = null, dividerDone = false;
        for (const m of msgs) {
          const d = new Date(m.at);
          if (dayKey(d) !== lastDay) { lastDay = dayKey(d); inner.appendChild(el('div', 'th-day', dayLabel(d))); prev = null; }
          if (!dividerDone && unreadAfter !== undefined && unreadAfter !== null && prev && prev.id === unreadAfter && !m.mine) {
            const nd = el('div', 'th-new', 'New'); nd.id = 'thNew'; inner.appendChild(nd); dividerDone = true;
          } else if (!dividerDone && unreadAfter === '' && !m.mine) {   // everything is new
            const nd = el('div', 'th-new', 'New'); nd.id = 'thNew'; inner.appendChild(nd); dividerDone = true;
          }
          const grouped = !!(prev && !m.note && !prev.note && prev.mine === m.mine && prev.userId === m.userId && (d - new Date(prev.at)) < 5 * 60 * 1000 && dayKey(new Date(prev.at)) === dayKey(d));
          inner.appendChild(bubble(m, grouped));
          prev = m;
        }
      }
      if (mode === 'bottom') toBottom(false);
      else if (mode === 'prepend' || mode === 'keep-top') scroll.scrollTop = prevTop + (scroll.scrollHeight - prevH);
      else if (mode === 'keep') scroll.scrollTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight - fromBottom);
    }

    function seenCheck() {
      if (destroyed || !opts.onSeen || !msgs.length) return;
      if (!root.offsetParent || document.hidden || (document.hasFocus && !document.hasFocus())) return;
      if (!atBottom()) return;
      const last = msgs[msgs.length - 1];
      if (lastSeenId === last.id) return;
      clearTimeout(seenTimer);
      seenTimer = setTimeout(() => { if (destroyed || !atBottom() || (document.hasFocus && !document.hasFocus())) return; lastSeenId = last.id; try { opts.onSeen(last); } catch (e) { /* ignore */ } }, 350);
    }

    scroll.addEventListener('scroll', () => {
      stick = atBottom();
      if (stick) { pill.classList.add('hidden'); newCount = 0; seenCheck(); }
      if (scroll.scrollTop < 60 && hasMore && !loadingOlder && opts.onOlder && msgs.length) older();
    }, { passive: true });
    window.addEventListener('focus', seenCheck);
    document.addEventListener('visibilitychange', seenCheck);

    async function older() {
      if (loadingOlder || !hasMore) return;
      loadingOlder = true;
      try { await opts.onOlder(msgs[0]); } finally { loadingOlder = false; render('keep-top'); }
    }

    pill.addEventListener('click', () => { toBottom(true); pill.classList.add('hidden'); newCount = 0; stick = true; setTimeout(seenCheck, 450); });

    // The composer growing (more lines) or the phone keyboard opening must keep the newest message visible.
    if (window.ResizeObserver) new ResizeObserver(() => { if (stick) scroll.scrollTop = scroll.scrollHeight; }).observe(scroll);

    function autogrow() {
      ta.style.height = 'auto';
      const cs = getComputedStyle(ta), lh = parseFloat(cs.lineHeight) || 22;
      const maxH = lh * MAX_LINES + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      ta.style.height = Math.min(ta.scrollHeight, maxH) + 'px';
      ta.style.overflowY = ta.scrollHeight > maxH ? 'auto' : 'hidden';
    }
    ta.addEventListener('input', () => { send.disabled = !ta.value.trim(); autogrow(); });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse()) { e.preventDefault(); if (!send.disabled) form.requestSubmit ? form.requestSubmit() : submit(); }
    });
    ta.addEventListener('focus', () => { if (stick) setTimeout(() => toBottom(false), 50); });
    async function submit() {
      const text = ta.value.trim();
      if (!text || send.disabled || !opts.onSend) return;
      send.disabled = true; err.textContent = '';
      let ok = false;
      try { ok = await opts.onSend(text, ctl.mode ? ctl.mode() : null); } catch (e) { err.textContent = (e && e.message) || 'Could not send.'; }
      if (ok === true) { ta.value = ''; autogrow(); stick = true; toBottom(false); setTimeout(() => toBottom(false), 60); if (!coarse()) ta.focus(); }
      else if (ok && ok.error) err.textContent = ok.error;
      send.disabled = !ta.value.trim();
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });

    const ctl = {
      root, textarea: ta, scroller: scroll,
      // Opening: replace everything and jump to the bottom at once.
      setMessages(list, o) {
        o = o || {};
        msgs = (list || []).slice(); hasMore = !!o.hasMore; unreadAfter = o.unreadAfter === undefined ? null : o.unreadAfter;
        newCount = 0; pill.classList.add('hidden'); lastSeenId = null; stick = true;
        render('bottom'); setTimeout(() => { toBottom(false); seenCheck(); }, 30);
      },
      // New messages (live or by polling). Only unknown ids are added; known ones are refreshed (e.g. removed).
      merge(list, o) {
        o = o || {};
        const byId = new Map(msgs.map((m, i) => [m.id, i]));
        let added = 0, mineAdded = false, changed = false;
        for (const m of list || []) {
          if (byId.has(m.id)) { const i = byId.get(m.id); if (JSON.stringify(msgs[i]) !== JSON.stringify(m)) { msgs[i] = m; changed = true; } }
          else { msgs.push(m); added++; if (m.mine) mineAdded = true; }
        }
        if (!added && !changed) return 0;
        msgs.sort((a, b) => new Date(a.at) - new Date(b.at));
        const wasStuck = stick || atBottom();
        render(wasStuck || mineAdded ? 'none' : 'keep');
        if (added) {
          if (wasStuck || mineAdded) { toBottom(!!added); setTimeout(seenCheck, 450); }
          else { newCount += added; pill.textContent = newCount > 1 ? newCount + ' new messages' : 'New messages'; pill.classList.remove('hidden'); }
        }
        return added;
      },
      prepend(list, more) {
        const have = new Set(msgs.map((m) => m.id));
        const add = (list || []).filter((m) => !have.has(m.id));
        msgs = add.concat(msgs); hasMore = !!more; render('prepend');
      },
      setHasMore(v) { hasMore = !!v; render('keep'); },
      scrollToBottom(smooth) { stick = true; toBottom(!!smooth); },
      isAtBottom: atBottom,
      messages: () => msgs,
      count: () => msgs.length,
      setDisabled(v, text) { ta.disabled = !!v; send.disabled = !!v || !ta.value.trim(); if (text) ta.placeholder = text; },
      focus() { if (!coarse()) ta.focus(); },
      destroy() { destroyed = true; clearTimeout(seenTimer); window.removeEventListener('focus', seenCheck); document.removeEventListener('visibilitychange', seenCheck); },
      mode: () => curMode,
      seenCheck
    };
    render('none');
    return ctl;
  }

  // Phone keyboard: the visual viewport shrinks while the layout viewport may not (iOS). Size the page to what is really visible
  // so the composer stays above the keyboard, and hide the bottom bar while typing (same idea as #app.kbd-open).
  function bindViewport(pageEl, onChange) {
    const vv = window.visualViewport;
    if (!vv) return () => {};
    let on = false;
    const fn = () => {
      if (!pageEl.offsetParent) return;
      const open = coarse() && (window.innerHeight - vv.height) > 120;
      if (open) {
        const top = pageEl.getBoundingClientRect().top;
        pageEl.style.setProperty('--msg-h', Math.max(220, Math.floor(vv.height - Math.max(0, top - vv.offsetTop))) + 'px');
      } else if (on) pageEl.style.removeProperty('--msg-h');
      const app = document.getElementById('app'); if (app) app.classList.toggle('kbd-open', open);
      if (open) window.scrollTo(0, 0);
      on = open;
      if (onChange) onChange(open);
    };
    vv.addEventListener('resize', fn); vv.addEventListener('scroll', fn);
    return () => { vv.removeEventListener('resize', fn); vv.removeEventListener('scroll', fn); pageEl.style.removeProperty('--msg-h'); };
  }

  window.ChatThread = { create, bindViewport, dayLabel, timeLabel };
})();
