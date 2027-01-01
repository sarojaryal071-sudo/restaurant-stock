'use strict';
/**
 * What is filmed. Times are seconds inside the scene; cue(sentence, 0..1) is a moment inside a spoken sentence, so a new
 * voice file moves everything with it. cam(t, seconds, target, zoom) moves the camera; zoom is output pixels per CSS pixel
 * and never exceeds the recorded density. join makes one focus area around several targets.
 */
const path = require('path');
const CSV = path.join(__dirname, 'work', 'data', 'demo-bar-sales.csv');
const PHONE = { kind: 'phone', w: 390, h: 844, s: 3 }, TABLET = { kind: 'tablet', w: 820, h: 1180, s: 2 };
const LAPTOP = { kind: 'laptop', w: 1440, h: 900, s: 2 }, SCREEN = { kind: 'laptop', w: 1440, h: 810, s: 2 };
const row = (name) => ({ css: '.item-row .item-name', text: name, loose: true, up: '.item-row' });
const qty = (name) => ({ ...row(name), in: '.qty-input' });
const txt = (css, text, o = {}) => ({ css, text, ...o });
const go = (a, page) => a.p.evaluate((x) => switchPage(x), page);
// Counts already saved earlier, on the previous device.
const saved = async (a, counts) => { await a.p.evaluate(async (c) => { const all = state.categories.flatMap((x) => x.items); await api.saveStock(Object.entries(c).map(([n, q]) => { const it = all.find((i) => i.name === n); return { itemId: it.id, quantity: q, reason: q > it.qty ? 'inventory_count_correction_increase' : 'inventory_count_correction_decrease' }; })); await refreshInventoryFromServer(false); }, counts); await a.settle(); };
// Scene 2 keeps the count field on the same spot of the picture across each cut (the dx values), so the device changes around it.
const S2 = { a: (c) => c(0, 0.47), b: (c) => c(0, 0.79) };      // phone -> tablet -> laptop, while the voice names them
const S4 = { a: (c) => c(1, 0.02), b: (c) => c(2, 0.0) };
const S5 = { a: (c) => c(0, 0.21), b: (c) => c(0, 0.62) };
const S6 = { a: (c) => c(0, 0.52) };
const R = '#recipeModalOverlay ';

const clips = [
  // ---------------------------------------------------------------- 1 title (the real app, blurred, behind the title)
  { id: '1-app', scene: 1, device: SCREEN, async prelude(a) { await a.login(); },
    script({ at, cam, a, t1 }) { cam(0, 0.1, null, 1.3); at(0.4, () => a.scroll({ css: '.cat-card' }, 90, (t1 - 1) * 1000)); } },

  // ---------------------------------------------------------------- 2 counting on three devices
  { id: '2-phone', scene: 2, device: PHONE, to: S2.a,
    async prelude(a) { await a.login(); await a.tap({ css: '.cat-card .cat-header' }); await a.wait(900); await a.p.evaluate(() => window.scrollTo(0, 0)); },
    script({ at, typing, cam, cue, a, t1 }) {
      cam(0, 0.1, null, 1.06); at(0.62, () => a.tap(txt('.cat-name', 'Spirits', { up: '.cat-header' }), { fx: 0.4 }));
      cam(0.75, 1.0, row('Aged rum'), 2.5, { blur: 0.5, pad: 40, dx: 20 });
      at(t1 - 0.95, () => a.tap(qty('Aged rum'))); typing(t1 - 0.6, '7');
      cam(t1 - 0.45, 0.45, row('Blanco tequila'), 2.7, { blur: 0.6, pad: 40, dx: 32 });
      at(t1 - 0.22, () => a.tap(qty('Blanco tequila'))); } },
  { id: '2-tablet', scene: 2, device: TABLET, from: S2.a, to: S2.b,
    async prelude(a) { await a.login(); await saved(a, { 'Aged rum': 7 }); await a.scroll({ css: '.cat-card' }, 84, 0); await a.tap(qty('Blanco tequila')); },
    script({ at, typing, cam, a, t0, t1 }) {
      cam(t0, 0.03, row('Blanco tequila'), 1.9, { blur: 0.6, pad: 50, dx: -89.5 }); typing(t0 + 0.3, '4');
      cam(t0 + 0.4, 1.05, row('Bourbon whiskey'), 1.6, { blur: 0.6, pad: 50, dx: 165 });
      at(t0 + 0.85, () => a.tap(qty('Bourbon whiskey'))); typing(t0 + 1.15, '6'); } },
  { id: '2-laptop', scene: 2, device: LAPTOP, from: S2.b,
    async prelude(a) { await a.login(); await saved(a, { 'Aged rum': 7, 'Blanco tequila': 4, 'Bourbon whiskey': 6 }); await a.p.mouse.move(1180, 640); },
    script({ at, typing, cam, cue, a, t0, t1 }) {
      cam(t0, 0.03, row('London dry gin'), 1.5, { blur: 0.5, pad: 60, dx: -17 });
      at(t0 + 0.35, () => a.tap(qty('London dry gin'))); typing(t0 + 0.6, '5');
      cam(t0 + 0.7, 0.75, null, 1.0); at(cue(1, 0.05), () => a.tap('#dirtyBarSave'));
      cam(cue(1, 0.07), 0.55, '#adjustReasonModalOverlay .modal-card', 1.7, { pad: 10 });
      at(cue(1, 0.19), () => a.choose('#adjustReasonBulkIncreaseSelect', 'Inventory Count Correction'));
      at(cue(1, 0.30), async () => { await a.tap('#adjustReasonConfirm'); }); at(cue(1, 0.325), () => a.accent('glass'));
      cam(cue(1, 0.31), 0.45, null, 1.0);
      at(cue(1, 0.50), () => a.tap({ ...row('London dry gin'), in: '.item-menu-btn' }));
      at(cue(1, 0.60), () => a.tap(txt('.context-menu-item', 'Edit Item')));
      cam(cue(1, 0.62), 0.8, [{ css: '#editItemServingGroup input', nth: 0 }, { css: '#editItemServingGroup select', nth: 0 }, { css: '#editItemServingGroup input', nth: 1 }], 1.85, { blur: 0.7, pad: 44 }); } },

  // ---------------------------------------------------------------- 3 import and matching
  { id: '3-import', scene: 3, device: SCREEN, label: { from: [0, 0.16], to: [1, 0.03] }, weight: 3,
    async prelude(a) { await a.login(); await go(a, 'sales'); await a.p.mouse.move(760, 420); },
    script({ at, cam, cue, a, t0, t1 }) {
      cam(0, 0.1, null, 1.167); cam(0.7, 1.5, '#salesUploadSection', 1.6, { pad: 30, blur: 0.45, dy: -40 });
      at(0.6, () => a.mark('label', '.file-upload-wrap'));
      at(cue(0, 0.93), async () => { a.p.once('filechooser', (fc) => fc.setFiles(CSV)); await a.tap('.file-upload-btn'); });
      cam(cue(1, 0.02), 0.8, ['.file-upload-wrap', '.sales-period-box'], 1.7, { blur: 0.6, pad: 22 });
      at(cue(1, 0.19), () => a.scroll('#salesConfirmAll', 100, 800)); cam(cue(1, 0.19), 0.9, { css: '#salesImportPreview table tbody tr' }, 1.55, { blur: 0.3, pad: 90 });
      at(cue(1, 0.34), async () => { await a.tap({ css: '.sales-confirm-btn' }); a.accent('chime'); });
      cam(cue(1, 0.36), 0.7, '#salesConfirmAll', 1.45, { pad: 200 });
      at(cue(1, 0.47), async () => { await a.tap('#salesConfirmAll'); a.accent('chime'); });
      cam(cue(1, 0.50), 1.4, { css: '#salesImportPreview table', in: 'tbody' }, 1.5, { blur: 0.2, pad: 20, dy: 40 });
      at(cue(1, 0.52), () => a.scroll({ css: '#salesImportPreview .ready-banner' }, 120, 1100));
      cam(cue(1, 0.76), 1.3, ['.ready-banner', { css: '#salesImportPreview tbody tr', nth: 4 }], 1.62, { pad: 24 }); } },

  // ---------------------------------------------------------------- 4 recipe, sale, cost
  { id: '4-recipe', scene: 4, device: SCREEN, db: 'film_b', to: (c) => S4.a(c) + 0.35, weight: 2,
    async prelude(a) { const { p } = a; await a.login(); await go(a, 'recipes'); await a.wait(400); await p.evaluate(() => openRecipeModal()); await a.wait(600);
      await p.fill('#recipeModalOverlay input[placeholder="e.g. Margarita"]', 'Orange Cooler'); await p.fill('#recipeModalOverlay input[placeholder="e.g. Cocktail Glass"]', 'Highball');
      await a.choose('#recipeModalOverlay #recipeCategorySelect', 'Long drinks');
      await a.choose(R + '.ing-cat-select', 'Liqueurs and vermouth'); await a.choose(R + '.ing-item-select', 'Orange liqueur'); await p.fill(R + '.ing-amount', '4'); await a.choose(R + '.unit-select', 'cl');
      await p.evaluate(() => { const c = document.querySelector('#recipeModalOverlay .modal-card'); c.scrollTop = 0; }); },
    script({ at, typing, cam, cue, a }) {
      const last = (c) => ({ css: R + c, nth: -1 }), u = (x) => cue(0, x), box = '#recipeModalOverlay .modal-card';
      cam(0, 0.1, box, 1.25, { pad: 10 }); at(0.45, () => a.scroll({ css: R + '.ingredient-editor-row' }, 250, 800, box));
      cam(0.5, 1.0, box, 1.95, { dy: -190, pad: 4 });
      at(u(0.13), () => a.tap('#addIngredientBtn')); at(u(0.15), () => a.scroll(last('.ingredient-editor-row'), 330, 350, box));
      at(u(0.24), () => a.choose(last('.ing-cat-select'), 'Syrups and juices')); at(u(0.32), () => a.choose(last('.ing-item-select'), 'Orange juice'));
      at(u(0.39), () => a.tap(last('.ing-amount'))); typing(u(0.43), '12', 0.12); at(u(0.50), () => a.choose(last('.unit-select'), 'cl'));
      at(u(0.58), () => a.tap('#addIngredientBtn')); at(u(0.60), () => a.scroll(last('.ingredient-editor-row'), 420, 350, box));
      at(u(0.67), () => a.choose(last('.ing-cat-select'), 'Garnish')); at(u(0.74), () => a.choose(last('.ing-item-select'), 'Oranges'));
      at(u(0.80), () => a.tap(last('.ing-amount'))); typing(u(0.83), '0.5', 0.1); at(u(0.92), () => a.choose(last('.unit-select'), 'pcs')); } },
  { id: '4-stock', scene: 4, device: SCREEN, db: 'film_b', from: S4.a, to: (c) => S4.b(c) + 0.35, fade: 0.35,
    async prelude(a) { await a.login(); await cooler(a); await a.p.fill('#searchInput', 'orange'); await a.wait(300); await a.scroll({ css: '.cat-card:not(.is-empty-search)' }, 90, 0); await a.p.evaluate(() => document.activeElement.blur()); },
    script({ at, cam, cue, a, t0 }) {
      const rows = [row('Orange liqueur'), row('Oranges')];
      cam(t0, 0.03, rows, 1.34, { pad: 60, join: true }); cam(t0 + 0.1, 2.9, rows, 1.55, { pad: 60, blur: 0.3, join: true });
      // Twelve are sold: a one-line sales report goes through the app's own import, then the stock screen refreshes itself.
      at(cue(1, 0.44), async () => { await sell(a, 'Orange Cooler', 12); await a.p.evaluate(() => refreshInventoryFromServer(false, true)); await a.settle(); a.accent('glass'); for (const n of ['Orange liqueur', 'Orange juice', 'Oranges']) await a.mark('pulse', qty(n)); }); } },
  { id: '4-cost', scene: 4, device: SCREEN, db: 'film_b', from: S4.b, fade: 0.35, weight: 2,
    async prelude(a) { await a.login(); await cooler(a); await go(a, 'recipes'); await a.wait(500); await a.tap(txt('.cat-name', 'Orange Cooler', { up: '.cat-header', loose: true })); await a.wait(900); await a.p.mouse.move(700, 500); },
    script({ at, typing, cam, cue, a, t0 }) {
      const u = (x) => cue(2, x), card = '#recipesRoot .cat-card.expanded ', cost = (c) => card + '.recipe-tab-pane[data-pane="cost"] ' + c;
      cam(t0, 0.03, null, 1.18); at(u(0.10), () => a.tap(card + '[data-tab="cost"]'));
      cam(u(0.12), 0.8, cost('.recipe-cost-ing-list'), 1.55, { blur: 0.25, pad: 40 });
      at(u(0.27), () => a.tap({ css: cost('.ing-edit-cost-btn') })); cam(u(0.28), 0.5, cost('.recipe-cost-ing-item'), 1.7, { blur: 0.5, pad: 30 });
      at(u(0.46), () => a.tap({ css: cost('.ing-cost-save') }));
      at(u(0.49), () => a.scroll({ css: cost('.recipe-cost-grand-total') }, 250, 650)); cam(u(0.49), 0.7, [cost('.recipe-cost-grand-total'), cost('.recipe-cost-readout-grid'), cost('.recipe-cost-save-btn')], 1.6, { blur: 0.45, pad: 26, join: true });
      at(u(0.66), () => a.tap(cost('[data-key="targetMargin"]'))); typing(u(0.71), '80', 0.14);
      at(u(0.90), () => a.tap(cost('.recipe-cost-save-btn'), { quiet: false })); at(u(0.92), () => a.accent('chime')); } },

  // ---------------------------------------------------------------- 5 sales overview and reports
  { id: '5-records', scene: 5, device: SCREEN, db: 'film_b', to: (c) => S5.a(c) + 0.3,
    async prelude(a) { await a.login(); await go(a, 'sales'); await a.wait(700); await a.scroll('#srView', 84, 0); await a.p.mouse.move(1340, 700); },
    script({ cam, t1 }) { cam(0, 0.1, null, 1.25); cam(0.1, t1 - 0.2, '#srTableWrap', 1.5, { pad: 20, dy: 120 }); } },
  { id: '5-report', scene: 5, device: SCREEN, db: 'film_b', from: S5.a, to: (c) => S5.b(c) + 0.3, fade: 0.3,
    async prelude(a) { await a.login(); await go(a, 'settings'); await a.wait(300); await a.p.evaluate(() => showSettingsDetail('reports')); await a.wait(900); await a.p.evaluate(() => { const e = document.getElementById('rpt_salesUsed'); let b = e.parentElement; while (b && !(b.scrollHeight > b.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(b).overflowY))) b = b.parentElement; b = b || document.scrollingElement; b.id = b.id || 'filmScroll'; b.scrollTop += e.getBoundingClientRect().top - 250; }); await a.p.mouse.move(1340, 790); },
    script({ at, cam, a, t0, t1 }) { cam(t0, 0.03, '#rpt_salesUsed', 1.45, { pad: 30 }); cam(t0 + 0.05, t1 - t0 - 0.2, '#rpt_salesUsed', 1.85, { pad: 20, blur: 0.5 });
      at(t0 + 0.5, () => a.p.evaluate((ms) => { const w = document.querySelector('#rpt_salesUsed .sr-table-wrap'); __film.glide(w, Math.min(330, w.scrollHeight - w.clientHeight), ms); }, (t1 - t0 - 0.8) * 1000)); } },
  { id: '5-period', scene: 5, device: SCREEN, db: 'film_b', from: S5.b, fade: 0.3,
    async prelude(a) { await a.login(); await go(a, 'sales'); await a.wait(700); await a.scroll(txt('.sales-summary-title', 'Sales Summary'), 110, 0); await a.p.mouse.move(700, 600); },
    script({ at, cam, cue, a, t0, t1 }) { const both = ['#salesOverviewPeriod', '#salesOverviewContent'], chip = (k) => `#salesOverviewPeriod [data-p="${k}"]`, step = (t1 - 0.75 - t0) / 3;
      cam(t0, 0.03, both, 1.3); cam(t0 + 0.1, t1 - t0 - 0.3, both, 1.5, { pad: 30, blur: 0.25 });
      at(t0 + 0.42, () => a.tap(chip('today'))); at(t0 + 0.42 + step, () => a.tap(chip('7days'))); at(t0 + 0.42 + 2 * step, () => a.tap(chip('this'))); } },

  // ---------------------------------------------------------------- 6 team
  { id: '6-roles', scene: 6, device: SCREEN, db: 'film_b', to: (c) => S6.a(c) + 0.4,
    async prelude(a) { await a.login(); await go(a, 'settings'); await a.wait(300); await a.p.evaluate(() => showSettingsDetail('permissions')); await a.wait(700); await a.choose('#roleSelect', 'Bar back'); await a.wait(500); await a.p.mouse.move(900, 600); },
    script({ at, cam, cue, a, t1 }) { cam(0, 0.1, null, 1.167); cam(0.35, 1.1, '#settingsDetailContent', 1.5, { dy: 150, pad: 10 });
      at(cue(0, 0.20), () => a.choose('#roleSelect', 'Bartender')); cam(cue(0, 0.24), t1 - cue(0, 0.24) - 0.1, ['#roleSelect', { css: '.permission-group' }], 1.6, { pad: 50, blur: 0.25, join: true }); } },
  { id: '6-chat', scene: 6, device: SCREEN, db: 'film_b', from: S6.a, fade: 0.4, weight: 3,
    async prelude(a) { await a.login(); await go(a, 'messages'); await a.wait(700); await a.tap('.msg-item'); await a.wait(600); await a.p.mouse.move(1000, 560); },
    script({ at, typing, cam, cue, a, t0, t1 }) { const text = 'Count is saved. We are ready for tonight.', box = '#msgBody textarea, #msgBody input', s = t0 + 0.75, gap = Math.min(0.075, (cue(1, 0.16) - s) / text.length);
      cam(t0, 0.03, '.msg-pane', 1.3, { dy: -60 }); cam(t0 + 0.1, 1.5, '.msg-pane', 1.62, { dy: -130, pad: 4 });   // high enough that the words below never touch the message field
      at(t0 + 0.5, () => a.tap(box)); typing(s, text, gap); at(s + text.length * gap + 0.3, () => a.tap(txt('#msgBody button', 'Send')));
      at(cue(1, 0.40), () => a.post('maya', 'Perfect. I will open the bar at five.')); 
      at(cue(1, 0.72), () => a.post('jon', 'See you there.'));
      cam(cue(1, 0.35), t1 - cue(1, 0.35) - 0.2, '.msg-pane', 1.25, { dy: -90, pad: 4 }); } },

  // ---------------------------------------------------------------- 7 request access
  { id: '7-request', scene: 7, device: SCREEN,
    async prelude(a) { await a.tap('#requestAccessBtn'); await a.wait(700); await a.p.evaluate(() => document.activeElement.blur()); await a.p.mouse.move(1400, 790); },
    script({ cam, t1 }) { const brand = ['.ob-head', '.ob-title', '.ob-progress', '.ob-form']; cam(0, 0.1, brand, 1.3, { blur: 0.55, pad: 14 }); cam(0.1, t1 - 0.4, brand, 1.5, { blur: 0.55, pad: 14 }); } }
];

// The cocktail of scene 4 as saved by the previous clip, and a sale of it through the app's own report import.
async function cooler(a) {
  await a.p.evaluate(async () => { const all = state.categories.flatMap((c) => c.items), id = (n) => all.find((i) => i.name === n).id;
    await api.createRecipe({ name: 'Orange Cooler', glass: 'Highball', garnish: 'Orange slice', method: '', description: '', categoryId: (await ensureRecipeCategories(), (recipeState.categories.find((c) => c.name === 'Long drinks') || {}).id || null), ingredients: [{ inventoryItemId: id('Orange liqueur'), amount: 4, unit: 'cl' }, { inventoryItemId: id('Orange juice'), amount: 12, unit: 'cl' }, { inventoryItemId: id('Oranges'), amount: 0.5, unit: 'pcs' }] });
    await loadRecipes(); });
  await a.settle();
}
async function sell(a, name, n) {
  const { demoToday } = require('./demo-date'), d = demoToday(), fd = new FormData();
  fd.append('file', new Blob([`Product Name,Sale\nPeriod:,${d} - ${d}\n${name},${n}\n`], { type: 'text/csv' }), 'late-sales.csv');
  const pv = await a.as('alex', 'POST', '/pos/sales/import/preview', fd), it = pv.items[0];
  await a.as('alex', 'POST', '/pos/sales/import/apply', { fileHash: pv.fileHash, periodStart: pv.periodStart, periodEnd: pv.periodEnd, items: [{ recipeId: it.recipeId, sourceProductName: it.sourceProductName, quantitySold: it.quantitySold, unit: null }] });
}
module.exports = { clips };
