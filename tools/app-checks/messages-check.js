// Owner vs non-owner screens, hostile text shown as text, long words wrap, no horizontal scroll, at 1440/1024/390/360.
const { open, done } = require('./lib');
const assert = require('assert');
(async () => {
  for (const [W, H] of [[1440, 900], [1024, 768], [390, 844], [360, 740]]) for (const scheme of ['dark', 'light']) {
    const s = await open({ W, H, scheme }); const p = s.p;
    await s.go('messages'); await p.waitForTimeout(1200);
    if (W < 900) await p.click('.msg-item >> nth=0');
    const evil = '<img src=x onerror=alert(1)> ' + 'W'.repeat(120);
    await p.fill('.th-input', evil); await p.click('.th-send'); await p.waitForTimeout(700);
    const r = await p.evaluate(() => ({ imgs: document.querySelectorAll('.th-body img').length, h: document.documentElement.scrollWidth > innerWidth, over: [...document.querySelectorAll('.th-bubble')].some(b => b.scrollWidth > b.clientWidth + 1), owner: window.currentIsOwner, support: !!document.querySelector('.msg-section') }));
    assert.strictEqual(r.imgs, 0, 'hostile markup must stay text'); assert.ok(!r.h, 'no horizontal scroll ' + W); assert.ok(!r.over, 'long words wrap ' + W);
    assert.strictEqual(r.support, r.owner === true, 'Support section only for the owner');
    assert.deepStrictEqual(s.errs, []);
    await s.close(); console.log('ok', W, scheme);
  }
  const s = await open({ W: 1440, user: 'maya@demobar' });
  await s.go('messages'); await s.p.waitForTimeout(1000);
  assert.strictEqual(await s.p.evaluate(() => !!document.querySelector('.msg-section')), false, 'staff never see Support');
  await s.close(); await done(); console.log('all ok');
})().catch((e) => { console.error(e); process.exit(1); });
