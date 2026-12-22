'use strict';

// House-made preps: prep section on the recipe card, Make batch modal,
// and the Inventory entry point. Stock changes happen on the server; this
// file only asks for them and shows the result.

function fmtNum(n) {
  const v = Math.round(Number(n) * 1000) / 1000;
  return String(v);
}

function renderPrepSection(host, r) {
  const stock = r.prepStock !== undefined && r.prepStock !== null ? Number(r.prepStock) : 0;
  const unit = r.yieldUnit || 'l';
  host.innerHTML = `
    <div class="recipe-detail"><strong>Makes</strong><br>${fmtNum(r.yieldAmount)} ${escapeHtml(unit)}</div>
    <div class="recipe-detail"><strong>Current stock</strong><br>${fmtNum(stock)} L</div>
    ${can('recipes', 'batch') ? '<div class="recipe-card-actions"><button type="button" class="btn btn-gold btn-small prep-make-btn" style="min-height:var(--tap);">Make batch</button></div>' : ''}
    <div class="recipe-detail prep-batches"><strong>Recent batches</strong><div class="prep-batches-list field-help">Loading…</div></div>`;
  const mk = host.querySelector('.prep-make-btn');
  if (mk) mk.addEventListener('click', (ev) => { ev.stopPropagation(); openBatchModal(r); });
  loadPrepBatches(host, r);
}

async function loadPrepBatches(host, r) {
  const list = host.querySelector('.prep-batches-list');
  if (!list) return;
  try {
    const d = await api.listPrepBatches(r.id);
    if (!d.batches.length) { list.textContent = 'No batches yet.'; return; }
    list.innerHTML = '';
    d.batches.forEach(b => {
      const row = document.createElement('div');
      row.className = 'ingredient-row';
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.justifyContent = 'space-between';
      row.style.gap = '8px';
      const when = new Date(b.createdAt).toLocaleString();
      const label = document.createElement('span');
      label.textContent = `${when} - ${fmtNum(b.batches)} batch${Number(b.batches) === 1 ? '' : 'es'}, ${fmtNum(b.madeAmount)} ${b.madeUnit}${b.userName ? ' (' + b.userName + ')' : ''}${b.reversedAt ? ' - reversed' : ''}`;
      row.appendChild(label);
      if (!b.reversedAt && can('recipes', 'batch')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-ghost btn-small';
        btn.style.minHeight = 'var(--tap)';
        btn.textContent = 'Reverse';
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openConfirm('Reverse batch?', 'This puts the ingredients back and removes the made amount from stock.', async () => {
            try {
              await api.reversePrepBatch(b.id);
              toast('Batch reversed.');
              await afterBatchChange();
            } catch (e) { toast(e.message || 'Could not reverse batch.', true); }
          }, 'Reverse');
        });
        row.appendChild(btn);
      }
      list.appendChild(row);
    });
  } catch (e) {
    list.textContent = 'Could not load batches.';
  }
}

async function afterBatchChange() {
  if (typeof loadRecipes === 'function') await loadRecipes();
  if (typeof window.refreshInventory === 'function') window.refreshInventory(false);
}

// ---- Make batch modal ----
let batchRecipe = null;
let batchMadeTouched = false;

function batchUpdatePreview() {
  const r = batchRecipe;
  if (!r) return;
  const n = parseFloat(document.getElementById('batchCount').value) || 0;
  if (!batchMadeTouched) document.getElementById('batchMade').value = n > 0 ? fmtNum(Number(r.yieldAmount) * n) : '';
  const uses = (r.ingredients || []).filter(i => i.inventoryItemName || i.customName)
    .map(i => `${fmtNum((Number(i.amount) || 0) * n)} ${i.unit || ''} ${i.inventoryItemName || i.customName}`.replace(/\s+/g, ' ').trim());
  const made = document.getElementById('batchMade').value;
  document.getElementById('batchPreview').textContent = `Uses: ${uses.join(', ') || '-'} / Makes: ${made || 0} ${r.yieldUnit || ''}`;
}

function openBatchModal(r) {
  batchRecipe = r;
  batchMadeTouched = false;
  document.getElementById('batchModalTitle').textContent = 'Make batch: ' + (r.name || '');
  document.getElementById('batchModalMethod').textContent = r.method || '';
  document.getElementById('batchCount').value = 1;
  document.getElementById('batchMadeUnit').textContent = r.yieldUnit || '';
  batchUpdatePreview();
  openCentredModal(document.getElementById('batchModalOverlay'));
}

function openBatchForItem(it) {
  const r = (recipeState.recipes || []).find(x => x.id === it.prepRecipeId);
  if (!r) { toast('Open Recipes once to load this prep.', true); return; }
  openBatchModal(r);
}

document.getElementById('batchCount').addEventListener('input', batchUpdatePreview);
document.getElementById('batchMade').addEventListener('input', () => { batchMadeTouched = true; batchUpdatePreview(); });
document.getElementById('batchCancel').addEventListener('click', () => closeCentredModal(document.getElementById('batchModalOverlay')));
document.getElementById('batchConfirm').addEventListener('click', async () => {
  const r = batchRecipe;
  if (!r) return;
  const n = parseFloat(document.getElementById('batchCount').value);
  const made = parseFloat(document.getElementById('batchMade').value);
  if (!(n > 0)) { toast('Enter how many batches.', true); return; }
  if (!(made > 0)) { toast('Enter the amount made.', true); return; }
  const btn = document.getElementById('batchConfirm');
  btn.disabled = true;
  try {
    await api.makePrepBatch(r.id, n, made);
    toast('Batch made.');
    closeCentredModal(document.getElementById('batchModalOverlay'));
    await afterBatchChange();
  } catch (e) {
    toast(e.message || 'Could not make batch.', true);
  } finally {
    btn.disabled = false;
  }
});

window.renderPrepSection = renderPrepSection;
window.openBatchForItem = openBatchForItem;
