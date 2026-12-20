'use strict';

// Stock adjustment history (Purchases page): who changed stock and why, with Reverse.
const ahState = { page: 1, pageSize: 10, total: 0, open: false };

function ahFmt(ts) {
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
}
const ahNum = (v) => String(Math.round(Number(v) * 1000) / 1000);

async function renderAdjustmentHistory() {
  const host = document.getElementById('adjustmentHistoryBlock');
  if (!host) return;
  if (!host.dataset.ready) {
    host.dataset.ready = '1';
    host.innerHTML = `<details class="sales-block" id="ahDetails">
      <summary class="sales-block-summary"><span class="sales-block-text"><span class="sales-block-title">Stock adjustments</span>
        <span class="sales-block-desc">Every stock count change. A mistake can be reversed; nothing is ever deleted.</span></span>
        <span class="sales-block-badge" id="ahBadge">0</span></summary>
      <div class="sales-block-body"><div class="sr-table-wrap" id="ahList"></div>
        <div class="sr-footer"><div class="sr-pager"><div class="sr-pager-nav">
          <button class="btn btn-ghost btn-small" id="ahPrev" type="button">Previous</button>
          <span class="sr-page-info" id="ahPageInfo"></span>
          <button class="btn btn-ghost btn-small" id="ahNext" type="button">Next</button></div></div></div></div></details>`;
    document.getElementById('ahDetails').addEventListener('toggle', (e) => { ahState.open = e.target.open; });
    document.getElementById('ahPrev').addEventListener('click', () => { if (ahState.page > 1) { ahState.page--; loadAdjustmentHistory(); } });
    document.getElementById('ahNext').addEventListener('click', () => {
      if (ahState.page < Math.ceil(ahState.total / ahState.pageSize)) { ahState.page++; loadAdjustmentHistory(); }
    });
  }
  loadAdjustmentHistory();
}

async function loadAdjustmentHistory() {
  const list = document.getElementById('ahList');
  if (!list) return;
  try {
    const d = await apiCall('GET', `/inventory/adjustments?page=${ahState.page}&pageSize=${ahState.pageSize}`);
    ahState.total = d.total || 0;
    const pages = Math.max(1, Math.ceil(ahState.total / ahState.pageSize));
    document.getElementById('ahBadge').textContent = ahState.total;
    document.getElementById('ahPageInfo').textContent = `Page ${ahState.page} of ${pages}`;
    document.getElementById('ahPrev').disabled = ahState.page <= 1;
    document.getElementById('ahNext').disabled = ahState.page >= pages;
    const canReverse = typeof can === 'function' && can('inventory', 'reverse');
    const rows = d.adjustments || [];
    list.innerHTML = rows.length ? rows.map((a, i) => {
      const isRev = !!a.reversalOf;
      const chip = isRev
        ? `<span class="status-chip">Reversal of ${escapeHtml(ahFmt(a.originalCreatedAt))}${a.originalUserName ? ' · ' + escapeHtml(a.originalUserName) : ''}</span>`
        : a.reversedAt ? `<span class="status-chip waiting">Reversed</span>` : '';
      const reversedInfo = a.reversedAt ? `<div class="wait-sub">Reversed ${escapeHtml(ahFmt(a.reversedAt))}${a.reversedByName ? ' by ' + escapeHtml(a.reversedByName) : ''}${a.reversalNote ? ': ' + escapeHtml(a.reversalNote) : ''}</div>` : '';
      return `<div class="wait-card" style="padding-inline:var(--space-2);">
        <div class="wait-card-head"><strong>${escapeHtml(ahFmt(a.createdAt))}</strong><span class="wait-sub">${escapeHtml(a.userName || '—')}</span></div>
        <div style="margin:4px 0;">${chip}</div>${reversedInfo}
        <table class="al-wait-table"><thead><tr><th>Item</th><th>Before</th><th>After</th><th>Reason</th></tr></thead><tbody>${(a.items || []).map(it =>
          `<tr><td>${escapeHtml(it.name)}</td><td class="num">${ahNum(it.before)}</td><td class="num">${ahNum(it.after)} ${escapeHtml(it.unit || '')}</td><td>${escapeHtml(it.reason || '')}${it.note ? '<div class="wait-sub">' + escapeHtml(it.note) + '</div>' : ''}</td></tr>`).join('')}</tbody></table>
        ${canReverse && !isRev && !a.reversedAt ? `<button class="btn btn-ghost btn-small" data-rev="${i}" type="button" style="margin-top:var(--space-2);">Reverse</button>` : ''}
      </div>`;
    }).join('') : '<div class="sales-state-box">No stock adjustments yet.</div>';
    list.querySelectorAll('[data-rev]').forEach(b => b.addEventListener('click', () => openReverseModal(rows[parseInt(b.dataset.rev, 10)])));
  } catch (e) {
    list.innerHTML = `<div class="sales-state-box">Could not load stock adjustments. ${escapeHtml(e.message)}</div>`;
  }
}

function ensureReverseModal() {
  let ov = document.getElementById('revModalOverlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.className = 'modal-overlay';
  ov.id = 'revModalOverlay';
  ov.setAttribute('data-no-dismiss', '');
  ov.innerHTML = `<div class="modal-card al-detail" style="max-width:520px;max-height:88vh;overflow:auto">
    <div class="modal-title">Reverse this adjustment?</div>
    <div id="revBody"></div>
    <label class="field-label" for="revNote">Note (required)</label>
    <input class="field-input" id="revNote" type="text" maxlength="200" autocomplete="off" placeholder="Why is it being reversed?">
    <div class="modal-actions">
      <button class="btn btn-ghost" id="revCancel" type="button">Cancel</button>
      <button class="btn btn-gold" id="revOk" type="button">Reverse</button>
    </div></div>`;
  document.body.appendChild(ov);
  document.getElementById('revCancel').addEventListener('click', () => requestBackGuardLeave());
  return ov;
}

function openReverseModal(a) {
  if (!a) return;
  const ov = ensureReverseModal();
  const note = document.getElementById('revNote');
  const ok = document.getElementById('revOk');
  note.value = '';
  ok.disabled = false;
  document.getElementById('revBody').innerHTML =
    `<div class="field-help" style="margin-top:0;">Each item is moved back by the amount this adjustment changed it. Later changes are kept.</div>
     <table class="al-wait-table"><thead><tr><th>Item</th><th>Change undone</th></tr></thead><tbody>${(a.items || []).map(it =>
       `<tr><td>${escapeHtml(it.name)}</td><td class="num">${it.delta > 0 ? '-' : '+'}${ahNum(Math.abs(it.delta))} ${escapeHtml(it.unit || '')}</td></tr>`).join('')}</tbody></table>`;
  pushBackGuard({ isDirty: () => false, onLeave: () => closeModal(ov) });
  openModal(ov);
  ok.onclick = async () => {
    const n = note.value.trim();
    if (n.length < 3) { note.focus(); toast('Enter a note of at least 3 characters.', true); return; }
    ok.disabled = true;
    try {
      const r = await apiCall('POST', `/inventory/adjustments/${a.id}/reverse`, { note: n });
      if (r && r.ok === false) throw new Error(r.error);
      toast(r.warnings && r.warnings.length ? 'Reversed. ' + r.warnings.join(' ') : 'Adjustment reversed.');
      leaveBackGuardSilently();
      loadAdjustmentHistory();
      if (typeof loadInventory === 'function') loadInventory();
    } catch (e) {
      toast(e.message || 'Could not reverse.', true);
      ok.disabled = false;
    }
  };
}

(function () {
  const nav = document.getElementById('navStockIntake');
  if (nav) nav.addEventListener('click', renderAdjustmentHistory);
})();
window.renderAdjustmentHistory = renderAdjustmentHistory;
