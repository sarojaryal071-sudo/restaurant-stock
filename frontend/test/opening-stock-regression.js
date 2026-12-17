// Manual Playwright regression script for the three "opening stock on
// an iPhone" bugs: lost counts on reload/401 (Fix A), false "changed
// elsewhere" badges from a stale cache or a save's own refetch (Fix B),
// and the reason-screen bulk-select/shared-note/collapse behaviour
// (Fix C). Not wired into `npm test` or CI - playwright isn't a repo
// dependency. Run manually against a throwaway Postgres DB (never the
// production database) and a seeded test user/restaurant with at least
// 10 items of known starting quantity:
//
//   npm install playwright   (once, outside this repo's own deps)
//   BUGCHECK_BASE=http://localhost:8099/index.html \
//   BUGCHECK_USER=bugcheck BUGCHECK_PIN=1234 \
//   node frontend/test/opening-stock-regression.js
//
// Prints a JSON object of findings; read it against the comments above
// each block to see what each result should show on a passing run.
const { chromium } = require('playwright');

const BASE = process.env.BUGCHECK_BASE || 'http://localhost:8099/index.html';
const USERNAME = process.env.BUGCHECK_USER || 'bugcheck';
const PIN = process.env.BUGCHECK_PIN || '1234';
const results = {};

async function login(page) {
  await page.goto(BASE);
  await page.fill('#usernameInput', USERNAME);
  await page.fill('#pinInput', PIN);
  await page.click('#loginBtn');
  await page.waitForTimeout(1200);
}

async function getRows(page) {
  return page.evaluate(() => state.categories.flatMap(c => c.items.map(it => ({ id: it.id, name: it.name, qty: it.qty, lastConfirmedQty: it.lastConfirmedQty }))));
}

async function editN(page, n, delta) {
  const rows = await getRows(page);
  const targets = rows.slice(0, n);
  for (const t of targets) {
    await page.evaluate(({ id, qty }) => {
      const f = findItem(id);
      f.item.qty = qty;
      updateItemRowUI(id, f.item);
      updateDirty();
    }, { id: t.id, qty: t.qty + delta });
  }
  return targets.map(t => ({ id: t.id, newQty: t.qty + delta }));
}

async function countDirty(page) {
  return page.evaluate(() => dirtyUpdates().length);
}

async function toastText(page) {
  return page.evaluate(() => {
    const t = document.querySelector('.toast, .toast.show');
    return t ? t.textContent : null;
  });
}

(async () => {
  const browser = await chromium.launch();

  // === A: data-loss reproduction + fix verification ===

  // A(i) reload
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(page);
    const edited = await editN(page, 12, 7);
    const beforeDirty = await countDirty(page);
    await page.reload();
    await page.waitForTimeout(1500);
    const afterDirty = await countDirty(page);
    const toastMsg = await toastText(page);
    results.A_reload = { editedCount: edited.length, beforeDirty, afterDirty, toastMsg };
    await page.close();
  }

  // A(ii) visibilitychange + pagehide events (no real navigation)
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(page);
    const edited = await editN(page, 12, 7);
    const beforeDirty = await countDirty(page);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'));
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(400);
    const draftWrittenWhileHidden = await page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.startsWith('draft:'));
      return key ? JSON.parse(localStorage.getItem(key)).items : null;
    });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(500);
    const afterDirty = await countDirty(page);
    results.A_visibility_pagehide = { editedCount: edited.length, beforeDirty, afterDirty, draftEntryCount: draftWrittenWhileHidden ? Object.keys(draftWrittenWhileHidden).length : 0 };
    await page.close();
  }

  // A(iii) force a 401 on the next loadStock, then re-login and confirm restore
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(page);
    const edited = await editN(page, 12, 7);
    const beforeDirty = await countDirty(page);
    await page.route('**/api/?*', route => {
      if (route.request().url().includes('action=loadStock')) {
        route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ ok: false, code: 'UNAUTHORIZED', error: 'Session expired.' }) });
      } else {
        route.continue();
      }
    });
    await page.evaluate(() => refreshInventoryFromServer(false));
    await page.waitForTimeout(500);
    const afterDirty = await countDirty(page);
    const onLoginScreen = await page.evaluate(() => !document.getElementById('authScreen').classList.contains('hidden'));
    await page.unroute('**/api/?*');
    // Pre-existing, unrelated bug found incidentally: showLogin() never
    // resets loginBtn.disabled, so after a 401 the button stays disabled
    // from the original successful login. Not one of the 3 bugs in scope;
    // work around it here rather than fix auth.js's showLogin().
    await page.evaluate(() => { loginBtn.disabled = false; });
    await page.fill('#usernameInput', USERNAME);
    await page.fill('#pinInput', PIN);
    await page.click('#loginBtn');
    await page.waitForTimeout(1200);
    const restoredDirty = await countDirty(page);
    const restoredQty = await page.evaluate((id) => { const f = findItem(id); return f ? f.item.qty : null; }, edited[0].id);
    results.A_force401_then_relogin = { editedCount: edited.length, beforeDirty, afterDirty, onLoginScreen, restoredDirty, expectedQty: edited[0].newQty, restoredQty };
    await page.close();
  }

  // A(iv) navigate to Settings and back
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(page);
    const edited = await editN(page, 12, 7);
    const beforeDirty = await countDirty(page);
    await page.evaluate(() => switchPage('settings'));
    await page.waitForTimeout(300);
    await page.evaluate(() => switchPage('inventory'));
    await page.waitForTimeout(300);
    const afterDirty = await countDirty(page);
    results.A_settings_nav = { editedCount: edited.length, beforeDirty, afterDirty };
    await page.close();
  }

  // === B1: loadInventory() called later in an already-running page
  // (e.g. after a Sales Import) must ignore a stale cache entirely,
  // never regress already-accurate in-memory state with it. ===
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(page);
    const rows = await getRows(page);
    const target = rows[2];
    const catSnapshot = await page.evaluate(() => JSON.parse(JSON.stringify(state.categories)));
    catSnapshot.forEach(c => c.items.forEach(it => { if (it.id === target.id) { it.qty = 999; it.lastConfirmedQty = 999; } }));
    await page.evaluate((cats) => {
      localStorage.setItem('sc_inv_cache', JSON.stringify({ timestamp: Date.now(), categories: cats }));
    }, catSnapshot);
    // Edit the row (plain, accurate, in-memory state - not the stale
    // cache), then call loadInventory() exactly as a Sales Import /
    // Stock Intake save would, with the real server value unchanged.
    await page.evaluate((itemId) => {
      const f = findItem(itemId);
      f.item.qty = f.item.qty + 10;
      updateItemRowUI(itemId, f.item);
      updateDirty();
    }, target.id);
    await page.evaluate(() => loadInventory());
    await page.waitForTimeout(500);
    const after = await page.evaluate((itemId) => {
      const f = findItem(itemId);
      return f ? { elsewhereQty: f.item.elsewhereQty, qty: f.item.qty, lastConfirmedQty: f.item.lastConfirmedQty } : null;
    }, target.id);
    results.B1_stale_cache_ignored_when_already_loaded = after;
    await page.close();
  }

  // === B2: a poll that started before a save must be dropped if it resolves after ===
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(page);
    const rows = await getRows(page);
    const target = rows[1];

    // Start a slow "poll" (delayed loadStock) carrying the PRE-SAVE
    // quantity, then let a real save complete before it resolves.
    let releasePoll;
    const pollGate = new Promise(res => { releasePoll = res; });
    await page.route('**/api/?*', async (route) => {
      const url = route.request().url();
      if (url.includes('action=loadStock')) {
        await pollGate;
        route.continue();
      } else {
        route.continue();
      }
    });
    const pollPromise = page.evaluate(() => refreshInventoryFromServer(false));
    await page.waitForTimeout(200); // ensure the poll request is in flight

    await page.evaluate((id) => {
      const f = findItem(id);
      f.item.qty = f.item.qty + 5;
      updateItemRowUI(id, f.item);
      updateDirty();
    }, target.id);
    await page.evaluate(() => doSave());
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const sel = document.querySelector('.adjust-reason-select');
      sel.value = Array.from(sel.options).find(o => o.value).value;
      sel.dispatchEvent(new Event('change'));
    });
    await page.waitForTimeout(100);
    await page.click('#adjustReasonConfirm');
    await page.waitForTimeout(800);
    const afterSave = await page.evaluate((id) => { const f = findItem(id); return { qty: f.item.qty, lastConfirmedQty: f.item.lastConfirmedQty }; }, target.id);

    releasePoll();
    await pollPromise;
    await page.waitForTimeout(300);
    const afterStalePollResolves = await page.evaluate((id) => { const f = findItem(id); return { qty: f.item.qty, lastConfirmedQty: f.item.lastConfirmedQty, elsewhereQty: f.item.elsewhereQty }; }, target.id);

    results.B2_inflight_poll_dropped_after_save = { afterSave, afterStalePollResolves };
    await page.unroute('**/api/?*');
    await page.close();
  }

  // === B3: same account open in two tabs - tab2 edits a row, tab1
  // saves a DIFFERENT value for that same row first, then tab2 polls.
  // Expect tab2's badge to fire CORRECTLY (a real divergence from
  // another client), not as a false positive. ===
  {
    const tab1 = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const tab2 = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(tab1);
    await login(tab2);
    const rows = await getRows(tab1);
    const target = rows[3];
    // tab2 edits the row (dirty, not yet saved).
    await tab2.evaluate((id) => {
      const f = findItem(id);
      f.item.qty = f.item.qty + 3;
      updateItemRowUI(id, f.item);
      updateDirty();
    }, target.id);
    // tab1 saves a DIFFERENT value for the same row - a real external change.
    await tab1.evaluate((id) => {
      const f = findItem(id);
      f.item.qty = f.item.qty + 9;
      updateItemRowUI(id, f.item);
      updateDirty();
      doSave();
    }, target.id);
    await tab1.waitForTimeout(200);
    await tab1.evaluate(() => {
      const sel = document.querySelector('.adjust-reason-select');
      sel.value = Array.from(sel.options).find(o => o.value).value;
      sel.dispatchEvent(new Event('change'));
    });
    await tab1.waitForTimeout(100);
    await tab1.click('#adjustReasonConfirm');
    await tab1.waitForTimeout(800);
    // tab2 polls and should see tab1's real change as a genuine badge.
    await tab2.evaluate(() => refreshInventoryFromServer(false));
    await tab2.waitForTimeout(400);
    const tab2After = await tab2.evaluate((id) => {
      const f = findItem(id);
      return { qty: f.item.qty, lastConfirmedQty: f.item.lastConfirmedQty, elsewhereQty: f.item.elsewhereQty };
    }, target.id);
    results.B3_two_tabs_real_divergence_badge = tab2After;
    await tab1.close();
    await tab2.close();
  }

  // === C: reason-screen behaviours ===
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await login(page);
    const rows = await getRows(page);
    await page.evaluate((ids) => {
      ids.slice(0, 9).forEach((id, i) => { const f = findItem(id); f.item.qty = f.item.qty + (i + 1); updateItemRowUI(id, f.item); });
      const dec = findItem(ids[9]); dec.item.qty = dec.item.qty - 3; updateItemRowUI(ids[9], dec.item);
      updateDirty();
      doSave();
    }, rows.slice(0, 10).map(r => r.id));
    await page.waitForTimeout(300);

    const collapsedByDefault = await page.evaluate(() => ({
      toggleVisible: !document.getElementById('adjustReasonRowsToggle').classList.contains('hidden'),
      listHidden: document.getElementById('adjustReasonList').classList.contains('hidden'),
      toggleText: document.getElementById('adjustReasonRowsToggle').textContent
    }));

    // Pick "Opening stock" via the increase bulk select.
    const hasOpeningStock = await page.evaluate(() => Array.from(document.getElementById('adjustReasonBulkIncreaseSelect').options).some(o => o.value === 'opening_stock'));
    await page.evaluate(() => {
      const sel = document.getElementById('adjustReasonBulkIncreaseSelect');
      sel.value = 'opening_stock';
      sel.dispatchEvent(new Event('change'));
    });
    await page.waitForTimeout(150);
    const afterOpeningStockBulk = await page.evaluate(() => ({
      confirmDisabled: document.getElementById('adjustReasonConfirm').disabled,
      sharedNoteHidden: document.getElementById('adjustReasonSharedNote').classList.contains('hidden'),
      decreaseRowUntouched: document.querySelector('.adjust-reason-row[data-direction="decrease"] .adjust-reason-select').value,
      toggleTextNow: document.getElementById('adjustReasonRowsToggle').textContent
    }));

    // Now pick "Other" for decrease via its bulk select - ONE shared
    // note should appear and gate confirm, not one note per row.
    await page.evaluate(() => {
      const sel = document.getElementById('adjustReasonBulkDecreaseSelect');
      const otherOpt = Array.from(sel.options).find(o => o.value.includes('other_'));
      sel.value = otherOpt.value;
      sel.dispatchEvent(new Event('change'));
    });
    await page.waitForTimeout(150);
    const afterOtherBulk = await page.evaluate(() => ({
      sharedNoteVisible: !document.getElementById('adjustReasonSharedNote').classList.contains('hidden'),
      perRowNoteCount: document.querySelectorAll('.adjust-reason-note').length - 1, // minus the shared one
      confirmDisabled: document.getElementById('adjustReasonConfirm').disabled
    }));
    await page.fill('#adjustReasonSharedNote', 'Counted during opening stock take');
    await page.waitForTimeout(150);
    const afterNoteFilled = await page.evaluate(() => document.getElementById('adjustReasonConfirm').disabled);

    results.C_reason_screen = { collapsedByDefault, hasOpeningStock, afterOpeningStockBulk, afterOtherBulk, afterNoteFilled };
    await page.click('#adjustReasonDiscard').catch(() => {});
    await page.close();
  }

  await browser.close();
  console.log(JSON.stringify(results, null, 2));
})().catch(e => { console.error('BUGCHECK FAILED:', e); process.exit(1); });
