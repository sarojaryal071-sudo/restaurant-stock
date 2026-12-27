'use strict';
// Detection logic of frontend/js/keyboard.js with mocked sizes (no browser, no database).
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, isTextEntry } = require('../../frontend/js/keyboard.js');

function rig({ w = 390, h = 800, vvMode = true, coarse = true } = {}) {
  const s = { w, h, vvH: h, vvTop: 0, scale: 1, active: null, vars: {}, cls: false, events: [], handlers: {}, vvHandlers: {} };
  const env = {
    innerHeight: () => s.h, innerWidth: () => s.w, vv: () => (vvMode ? { height: s.vvH, offsetTop: s.vvTop, scale: s.scale } : null),
    coarse: () => coarse, activeElement: () => s.active,
    setVar: (k, v) => { s.vars[k] = v; }, setClass: (on) => { s.cls = on; }, afterClose: () => { s.closed = (s.closed || 0) + 1; },
    dispatch: (d) => s.events.push(d), ensureVisible: () => {},
    listen: (where, type, fn) => { s.handlers[where + ':' + type] = fn; return () => {}; },
    listenVv: (type, fn) => { s.vvHandlers[type] = fn; return () => {}; }
  };
  const k = create(env); k.attach();
  const input = (type = 'text') => ({ tagName: 'INPUT', type });
  const focus = (el) => { s.active = el; s.handlers['doc:focusin']({ target: el }); };
  const blur = (el) => { s.active = null; s.handlers['doc:focusout']({ target: el }); };
  const resize = () => { (s.vvHandlers.resize || s.handlers['win:resize'])(); };
  return { k, s, input, focus, blur, resize };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('KB-1 isTextEntry: text fields yes, checkbox/radio/button/range/file no', () => {
  for (const t of ['text', 'search', 'email', 'tel', 'url', 'password', 'number', 'date', 'time']) assert.equal(isTextEntry({ tagName: 'INPUT', type: t }), true, t);
  for (const t of ['checkbox', 'radio', 'button', 'range', 'file', 'submit']) assert.equal(isTextEntry({ tagName: 'INPUT', type: t }), false, t);
  assert.equal(isTextEntry({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTextEntry({ tagName: 'SELECT' }), true);
  assert.equal(isTextEntry({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextEntry({ tagName: 'INPUT', type: 'text', readOnly: true }), false);
});

test('KB-2 no keyboard: closed, no class, variables published', () => {
  const r = rig();
  assert.equal(r.k.isOpen(), false); assert.equal(r.s.cls, false);
  assert.equal(r.s.vars['--vvh'], '800px'); assert.equal(r.s.vars['--kb-inset'], '0px');
});

test('KB-3 keyboard with layout shrink (WebView / Home Screen): innerHeight and visual height both shrink', () => {
  const r = rig(); const el = r.input();
  r.focus(el); assert.equal(r.k.isOpen(), true);
  r.s.h = 470; r.s.vvH = 470; r.resize();
  assert.equal(r.k.isOpen(), true); assert.equal(r.k.inset(), 330); assert.equal(r.s.vars['--kb-cover'], '0px', 'layout shrank: nothing fixed is covered');
  assert.deepEqual(r.s.events.at(-1), { open: true, inset: 330 });
});

test('KB-4 keyboard with only the visual viewport shrinking (iOS Safari)', () => {
  const r = rig(); const el = r.input('number');
  r.focus(el); r.s.vvH = 470; r.resize();
  assert.equal(r.k.isOpen(), true); assert.equal(r.k.inset(), 330);
  assert.equal(r.s.vars['--vvh'], '470px'); assert.equal(r.s.vars['--kb-cover'], '330px', 'fixed bottom elements are covered by 330px');
});

test('KB-5 secondary signal alone: viewport shrinks with no focus event (opened by other means)', () => {
  const r = rig(); r.s.vvH = 480; r.resize();
  assert.equal(r.k.isOpen(), true); assert.equal(r.s.cls, true);
  r.s.vvH = 800; r.resize();
  assert.equal(r.k.isOpen(), false, 'back to the baseline closes it');
});

test('KB-6 moving between two fields does not flicker; leaving them closes after the delay', async () => {
  const r = rig(); const a = r.input(), b = r.input('tel');
  r.focus(a); const opens = r.s.events.length;
  r.blur(a); r.focus(b);               // iOS Next/Previous: focusout then focusin straight away
  await wait(200);
  assert.equal(r.k.isOpen(), true); assert.equal(r.s.events.filter((e) => !e.open).length, 0, 'never reported closed in between');
  assert.ok(r.s.events.length >= opens);
  r.blur(b); assert.equal(r.k.isOpen(), true, 'still open during the 120 ms grace');
  await wait(200); assert.equal(r.k.isOpen(), false);
  assert.equal(r.s.closed, 1, 'the close hook (viewport offset reset) ran once');
});

test('KB-7 focusing a checkbox or button does not open', () => {
  const r = rig(); r.focus({ tagName: 'INPUT', type: 'checkbox' }); r.focus({ tagName: 'BUTTON' });
  assert.equal(r.k.isOpen(), false);
});

test('KB-8 Done button: viewport returns to the baseline while the field keeps focus (no blur) -> closed', () => {
  const r = rig(); const el = r.input();
  r.focus(el); r.s.vvH = 470; r.resize(); assert.equal(r.k.isOpen(), true);
  r.s.vvH = 800; r.resize();
  assert.equal(r.k.isOpen(), false, 'state cleared without a blur');
});

test('KB-9 orientation change resets the baseline (no false "open" in landscape)', async () => {
  const r = rig();
  r.s.w = 800; r.s.h = 390; r.s.vvH = 390; r.resize();   // rotated: height dropped by 410 but the width changed
  assert.equal(r.k.isOpen(), false, 'a rotation is not a keyboard');
  assert.equal(r.k._state().baseInner, 390);
  r.focus(r.input()); r.s.h = 190; r.s.vvH = 190; r.resize();
  assert.equal(r.k.isOpen(), true); assert.equal(r.k.inset(), 200);
});

test('KB-10 pinch zoom (visual viewport scale > 1) is not a keyboard', () => {
  const r = rig(); r.s.scale = 2; r.s.vvH = 400; r.resize();
  assert.equal(r.k.isOpen(), false);
});

test('KB-11 desktop (pointer: fine) never opens, even with a focused field', () => {
  const r = rig({ coarse: false }); r.focus(r.input()); r.s.vvH = 300; r.resize();
  assert.equal(r.k.isOpen(), false); assert.equal(r.s.cls, false);
});

test('KB-12 works without visualViewport (older WebView): layout shrink alone opens it', () => {
  const r = rig({ vvMode: false }); r.s.h = 470; r.resize();
  assert.equal(r.k.isOpen(), true); assert.equal(r.s.vars['--vvh'], '470px');
});
