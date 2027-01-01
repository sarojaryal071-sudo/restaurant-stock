// The count field on the stock screen: what is typed is what stays, decimals included. Never saves, so stock does not change.
// Setup as in README.md (API on :3900, frontend on :5500, demo restaurant). Run: node tools/app-checks/count-field-check.js
const { open, done } = require('./lib');
let failed = 0;
const ok = (name, got, want) => { const good = JSON.stringify(got) === JSON.stringify(want); if (!good) failed++; console.log(`${good ? 'PASS' : 'FAIL'} ${name}${good ? '' : `: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`); };
(async () => {
  for (const [label, opt] of [['desktop', { W: 1440 }], ['phone', { W: 390, H: 844, touch: true }]]) {
    const { p, errs, close } = await open(opt);
    p.setDefaultTimeout(5000);
    const head = p.locator('.cat-card .cat-header').first(); if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
    await p.waitForTimeout(500);
    const row = p.locator('.item-row').first(), input = row.locator('.qty-input');
    await input.waitFor({ state: 'visible' });
    const id = await row.getAttribute('data-item-id');
    const state = () => p.evaluate((i) => { const f = findItem(i); return [document.querySelector(`.item-row[data-item-id="${i}"] .qty-input`).value, f.item.qty]; }, id);
    const reset = () => p.evaluate((i) => revertRow(i), id);
    const start = await state();
    for (const [typed, qty] of [['4.5', 4.5], ['12.75', 12.75], ['1.05', 1.05], ['0.5', 0.5], ['10', 10], ['7', 7]]) {
      await input.focus(); await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type(typed, { delay: 15 });
      ok(`${label}: typing ${typed}`, await state(), [typed, qty]);
      ok(`${label}: ${typed} counts as one change`, await p.evaluate(() => dirtyUpdates().length), 1);
      await input.blur(); await reset();
    }
    ok(`${label}: undoing a row brings its count back`, await state(), start);
    // Editing in the middle of a number keeps the cursor where it is.
    await input.focus(); await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type('15'); await p.keyboard.press('ArrowLeft'); await p.keyboard.type('.');
    ok(`${label}: a point typed into 15`, await state(), ['1.5', 1.5]);
    // Plus and minus still change the field, also while the cursor is in it.
    await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type('4.5');
    await row.locator('.qty-btn.plus').click(); ok(`${label}: plus after 4.5`, await state(), ['5.5', 5.5]);
    await row.locator('.qty-btn.minus').click(); await row.locator('.qty-btn.minus').click(); ok(`${label}: minus twice`, await state(), ['3.5', 3.5]);
    await reset(); ok(`${label}: no script errors`, errs, []);
    await close();
  }
  await done(); console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
