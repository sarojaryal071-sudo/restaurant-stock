'use strict';
/**
 * Guard against HTML injection coming back: scripts/check-innerhtml.js must pass on the real frontend, and must FAIL when a new
 * unescaped interpolation is added.   node --test test/securityInnerHtml.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const checker = require('../../scripts/check-innerhtml.js');

test('IH-1 the frontend has no unreviewed unescaped HTML interpolation (npm run check:innerhtml)', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'check-innerhtml.js')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /innerHTML check passed/);
});

test('IH-2 classification: escaped / numeric / constant are safe; raw data is not', () => {
  const c = (e) => checker.classify(e).safe;
  for (const e of ['esc(user.name)', 'escapeHtml(r.note || "")', "'literal'", '12', 'items.length', 'n.toFixed(2)', 'ok ? esc(a) : ""', 'a === b', 'rows.map(r => `<li>${esc(r)}</li>`).join("")']) assert.strictEqual(c(e), true, e);
  for (const e of ['user.name', 'r.note || ""', 'a + b.title', 'data.message', 'ok ? user.name : ""', 'item.label']) assert.strictEqual(c(e), false, e);
});

test('IH-3 a planted raw interpolation in a new file is detected; escaping it makes it pass', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ih-'));
  try {
    const f = path.join(dir, 'x.js');
    fs.writeFileSync(f, 'function show(u, el) { el.innerHTML = `<b>${u.name}</b> <i>${esc(u.note)}</i>`; }\nfunction ok(u, el) { el.innerHTML = `<b>${esc(u.name)}</b>`; }\n');
    const bad = checker.scan(f).entries.filter((e) => !e.safe);
    assert.deepStrictEqual(bad.map((e) => e.expr), ['u.name']);
    fs.writeFileSync(f, 'function show(u, el) { el.innerHTML = `<b>${esc(u.name)}</b>`; }\n');
    assert.strictEqual(checker.scan(f).entries.filter((e) => !e.safe).length, 0);
    fs.writeFileSync(f, "function cat(u, el) { el.innerHTML = '<b>' + u.name + '</b>'; el.insertAdjacentHTML('beforeend', '<i>' + u.note); }\n");
    const concat = checker.scan(f);
    assert.ok(concat.entries.some((e) => !e.safe), 'string concatenation into innerHTML / insertAdjacentHTML is flagged');
    assert.strictEqual(concat.sinks.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('IH-4 every baseline entry carries a written reason (no TODO) and nothing in the baseline is stale', () => {
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'innerhtml-baseline.json'), 'utf8'));
  assert.ok(Object.keys(base).length > 0);
  for (const [k, v] of Object.entries(base)) assert.ok(v.reason && v.reason !== 'TODO' && v.count > 0, k);
  const live = checker.review(checker.run());
  for (const k of Object.keys(base)) assert.ok(live.has(k), 'stale: ' + k);
});
