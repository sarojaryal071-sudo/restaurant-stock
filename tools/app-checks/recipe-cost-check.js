'use strict';
/**
 * Recipe Cost tab: editable saved costs, Add Recipe button absent on the Cost tab, shared button style.
 * LOCAL THROWAWAY DATABASE ONLY (demo restaurant). Item costs it changes are restored at the end.
 *   NODE_PATH=<playwright> DATABASE_URL=<local db> node tools/app-checks/recipe-cost-check.js   (API :3900, static :5500)
 */
const { open, done } = require('./lib');
const { Client } = require('../../backend/node_modules/pg');
const DB = process.env.DATABASE_URL;
if (!DB || !/localhost|127\.0\.0\.1/.test(DB)) { console.error('Set DATABASE_URL to the local throwaway database.'); process.exit(1); }
let fails = 0; const ok = (n, c, x) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? '  [' + x + ']' : '')); };
const fabState = (p) => p.evaluate(() => { const f = document.getElementById('fabAction'); const r = f.getBoundingClientRect(); return { hidden: f.classList.contains('hidden'), shown: getComputedStyle(f).display !== 'none' && r.width > 0, tab: f.tabIndex, aria: f.getAttribute('aria-hidden') }; });
const card = (p, n) => p.locator('#recipesRoot .cat-card').filter({ has: p.locator('.cat-name', { hasText: new RegExp('^' + n + '( |$)') }) }).first();
async function openCard(p, n) { const c = card(p, n); await c.locator('.cat-header').click(); await p.waitForTimeout(450); return c; }
const tab = async (c, t) => { await c.locator(`.recipe-tab-control [data-tab="${t}"]`).click(); await c.page().waitForTimeout(400); };

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  const before = (await db.query(`SELECT id, purchase_cost FROM items`)).rows;
  const volsBefore = new Map((await db.query(`SELECT id, volume, volume_unit FROM items`)).rows.map((r) => [r.id, r]));
  try {
    for (const [W, scheme] of [[390, 'dark'], [390, 'light'], [1440, 'dark']]) {
      for (const r of before) await db.query(`UPDATE items SET purchase_cost = $2 WHERE id = $1`, [r.id, r.purchase_cost]);
      const T = `${W} ${scheme}`; const s = await open({ W, scheme }); const p = s.p;
      await s.go('recipes'); await p.waitForSelector('#recipesRoot .cat-card'); await p.waitForTimeout(800);
      ok(`${T}: Add Recipe shows in the list`, (await fabState(p)).shown);
      // fab on Cost tab
      const neg = await openCard(p, 'Negroni');
      ok(`${T}: opening a card on Ingredients keeps the button`, (await fabState(p)).shown);
      await tab(neg, 'cost'); let f = await fabState(p);
      ok(`${T}: Cost tab removes the button (not focusable, not read out)`, !f.shown && f.hidden && f.tab === -1 && f.aria === 'true');
      if (scheme === 'dark') await p.screenshot({ path: __dirname + `/shots/rc-cost-${W}.png` });
      await tab(neg, 'ingredients'); ok(`${T}: back to Ingredients brings it back`, (await fabState(p)).shown);
      await tab(neg, 'cost'); await neg.locator('.cat-header').click(); await p.waitForTimeout(400);
      ok(`${T}: collapsing the card brings it back`, (await fabState(p)).shown);
      // two cards on Cost
      await p.fill('#recipeSearchInput', ''); const mar = await openCard(p, 'Margarita'); await tab(mar, 'cost');
      const old = await openCard(p, 'Old Fashioned'); await tab(old, 'cost');
      // single-open accordion collapses others unless searching; use search to keep both open
      await p.fill('#recipeSearchInput', 'a'); await p.waitForTimeout(300);
      ok(`${T}: Cost tab open on a card keeps it hidden`, !(await fabState(p)).shown);
      await p.fill('#recipeSearchInput', '');
      await p.evaluate(() => { document.querySelectorAll('#recipesRoot .cat-card.expanded .cat-header').forEach((h) => h.click()); });
      await p.waitForTimeout(500); ok(`${T}: all cards closed, button back`, (await fabState(p)).shown);
      await s.go('inventory'); await s.go('recipes'); await p.waitForTimeout(400);
      ok(`${T}: leaving and returning shows it again`, (await fabState(p)).shown);
      ok(`${T}: not shown on Inventory`, await (async () => { await s.go('inventory'); const x = await fabState(p); await s.go('recipes'); return !x.shown; })());

      if (W === 390 && scheme === 'dark') {
        // several cards open at once: hide while at least one is on Cost
        await p.fill('#recipeSearchInput', 'a'); await p.waitForTimeout(300);
        const a = await openCard(p, 'Margarita'), b = await openCard(p, 'Old Fashioned');
        await tab(a, 'cost'); await tab(b, 'cost'); ok('two cards on Cost: hidden', !(await fabState(p)).shown);
        await tab(a, 'ingredients'); ok('one still on Cost: still hidden', !(await fabState(p)).shown);
        await tab(b, 'ingredients'); ok('none on Cost: back', (await fabState(p)).shown);
        await p.fill('#recipeSearchInput', ''); await p.evaluate(() => document.querySelectorAll('#recipesRoot .cat-card.expanded .cat-header').forEach((h) => h.click())); await p.waitForTimeout(400);
      }

      // --- cost editing on Margarita (linked items) and Simple syrup (custom ingredients)
      const m = (await card(p, 'Margarita').getAttribute('class')).includes('expanded') ? card(p, 'Margarita') : await openCard(p, 'Margarita');
      await tab(m, 'cost');
      const slot = m.locator('.recipe-cost-edit-slot').first();
      ok(`${T}: no cost yet shows the editor labelled Set cost, with the inventory note`, (await slot.textContent()).includes('Set cost') && (await slot.textContent()).includes('every recipe that uses it') && await slot.locator('.ing-cost-save').count() === 1);
      ok(`${T}: label names the volume`, /per \d+(\.\d+)? (cl|ml|pcs|l|kg|g|unit)/.test(await slot.textContent()), (await slot.textContent()).slice(0, 80));
      await slot.locator('.ing-cost-input').fill('21.5'); await slot.locator('.ing-cost-input').press('Enter'); await p.waitForTimeout(900);
      const slot2 = m.locator('.recipe-cost-edit-slot').first();
      ok(`${T}: after saving: read-only value plus an Edit cost button`, await slot2.locator('.ing-edit-cost-btn').count() === 1 && await slot2.locator('input').count() === 0);
      ok(`${T}: item cost reached the database`, (await db.query(`SELECT COUNT(*)::int n FROM items WHERE purchase_cost = 21.5`)).rows[0].n >= 1);
      const vols = (await db.query(`SELECT id, volume, volume_unit FROM items`)).rows; ok(`${T}: volume fields not wiped`, vols.every((v) => { const b = volsBefore.get(v.id); return b && String(b.volume) === String(v.volume) && b.volume_unit === v.volume_unit; }));
      const before_h = await m.locator('.recipe-cost-ing-list').evaluate((e) => e.getBoundingClientRect().height);
      await slot2.locator('.ing-edit-cost-btn').click(); const inp = slot2.locator('.ing-cost-input');
      const pf = await inp.evaluate((e) => ({ v: e.value, f: document.activeElement === e, a: e.selectionStart, b: e.selectionEnd, n: e.value.length }));
      ok(`${T}: editor prefilled with 2 decimals and focused`, pf.v === '21.50' && pf.f, JSON.stringify(pf));
      ok(`${T}: Save, Cancel visible; editor not wider than screen`, await slot2.locator('.ing-cost-save').count() === 1 && await slot2.locator('.ing-cost-cancel').count() === 1 && !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
      const hs = await slot2.locator('.btn').evaluateAll((bs) => bs.map((b) => Math.round(b.getBoundingClientRect().height)));
      ok(`${T}: inline buttons are 44px high`, hs.every((h) => h >= 44), hs.join(','));
      if (scheme === 'dark' && W === 390) await p.screenshot({ path: __dirname + '/shots/rc-edit-390.png' });
      await inp.fill('99'); await inp.press('Escape'); await p.waitForTimeout(200);
      ok(`${T}: Escape cancels without saving`, await slot2.locator('.ing-edit-cost-btn').count() === 1 && (await db.query(`SELECT COUNT(*)::int n FROM items WHERE purchase_cost = 99`)).rows[0].n === 0);
      await slot2.locator('.ing-edit-cost-btn').click(); await slot2.locator('.ing-cost-input').fill('-3'); await slot2.locator('.ing-cost-save').click(); await p.waitForTimeout(300);
      ok(`${T}: invalid value keeps the editor open`, await slot2.locator('.ing-cost-input').count() === 1);
      await slot2.locator('.ing-cost-cancel').click();
      // shared item shows in another recipe
      if (W === 390 && scheme === 'dark') {
        const tq = await db.query(`SELECT i.name FROM items i WHERE i.purchase_cost = 21.5 LIMIT 1`);
        const nm = tq.rows[0].name; const other = nm === 'Blanco tequila' ? 'Spicy Pineapple Margarita' : null;
        if (other) { await m.locator('.cat-header').click(); await p.waitForTimeout(300); const o = await openCard(p, other); await tab(o, 'cost'); await p.waitForTimeout(700);
          ok('shared item: other recipe shows the new cost', /21\.50/.test(await o.locator('.recipe-cost-ing-list').textContent())); }
      }
      // money formatting on blur
      const wasteIn = (await card(p, 'Margarita').locator('.recipe-cost-input[data-key="wastage"]').count()) ? card(p, 'Margarita').locator('.recipe-cost-input[data-key="wastage"]') : null;
      if (wasteIn) { await wasteIn.fill('5'); await wasteIn.blur(); ok(`${T}: money input formats to 2 decimals on blur`, (await wasteIn.inputValue()) === '5.00'); }
      ok(`${T}: no horizontal scroll`, !(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
      ok(`${T}: no page errors`, !s.errs.length, s.errs.join('|'));
      await s.close();
    }
    // custom ingredient (Simple syrup)
    const s = await open({ W: 390, scheme: 'dark' }); const p = s.p; await s.go('recipes'); await p.waitForSelector('#recipesRoot .cat-card'); await p.waitForTimeout(600);
    const sy = await openCard(p, 'Simple syrup'); await tab(sy, 'cost');
    const cs = sy.locator('.recipe-cost-edit-slot').first(); await cs.locator('.ing-cost-input').fill('5'); await cs.locator('.ing-cost-input').blur(); await p.waitForTimeout(200);
    ok('custom: input formats 5 to 5.00', (await cs.locator('.ing-cost-input').inputValue()) === '5.00');
    await cs.locator('.ing-cost-save').click(); await p.waitForTimeout(900);
    const cs2 = sy.locator('.recipe-cost-edit-slot').first(); await cs2.locator('.ing-edit-cost-btn').click();
    ok('custom: editor prefilled 5.00 and offers Remove cost', (await cs2.locator('.ing-cost-input').inputValue()) === '5.00' && await cs2.locator('.ing-cost-remove').count() === 1);
    await cs2.locator('.ing-cost-remove').click(); await p.waitForTimeout(900);
    ok('custom: removing the cost returns to Set cost', (await sy.locator('.recipe-cost-edit-slot').first().textContent()).includes('Set cost'));
    await s.close();
    // permissions: no inventory edit -> no editor/Edit cost for inventory-linked items; custom items follow recipes.edit
    const sp = await open({ W: 390, scheme: 'dark' }); const q = sp.p; await sp.go('recipes'); await q.waitForSelector('#recipesRoot .cat-card'); await q.waitForTimeout(600);
    await q.evaluate(() => { const orig = window.can; window.can = (a, b) => (a === 'inventory' && b === 'edit') ? false : orig(a, b); renderRecipes(); });
    const mg = await openCard(q, 'Margarita'); await tab(mg, 'cost');
    ok('without inventory edit: no cost editor or Edit cost button for linked items', await mg.locator('.recipe-cost-edit-slot').count() === 0);
    await q.evaluate(() => { const orig = window.can; window.can = (a, b) => (a === 'recipes' && b === 'edit') ? false : orig(a, b); renderRecipes(); });
    const ss = await openCard(q, 'Simple syrup'); await tab(ss, 'cost');
    ok('without recipes edit: no editor for custom items, no Save Costing', await ss.locator('.recipe-cost-edit-slot').count() === 0 && await ss.locator('.recipe-cost-save-btn').count() === 0);
    await sp.close();
  } finally {
    for (const r of before) await db.query(`UPDATE items SET purchase_cost = $2 WHERE id = $1`, [r.id, r.purchase_cost]);
    await db.query(`UPDATE recipe_ingredients SET manual_cost = NULL WHERE manual_cost = 5`); 
    await db.end(); await done();
  }
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
