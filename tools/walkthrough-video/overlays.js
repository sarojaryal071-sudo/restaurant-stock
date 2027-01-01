#!/usr/bin/env node
'use strict';
/** Renders the text layers (captions, titles, the import label) to transparent PNGs with the app's own fonts. Output: work/overlays/. */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const playwright = (() => { try { return require('playwright'); } catch (e) { return require(path.join(execFileSync('npm', ['root', '-g']).toString().trim(), 'playwright')); } })();
const C = require('./config.json'), T = require('./work/timeline.json'), OUT = path.join(__dirname, 'work', 'overlays'), FONTS = path.join(__dirname, '..', '..', 'frontend', 'lp', 'fonts');
const font = (f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(FONTS, f)).toString('base64')}) format('woff2')`;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const CSS = `@font-face{font-family:Fraunces;src:${font('fraunces-latin-wght-normal.woff2')};font-weight:100 900}@font-face{font-family:Inter;src:${font('inter-latin-wght-normal.woff2')};font-weight:100 900}
*{margin:0;box-sizing:border-box}html,body{background:transparent;-webkit-font-smoothing:antialiased}body{width:1920px;height:1080px;position:relative;overflow:hidden}
.cap{position:absolute;left:50%;transform:translateX(-50%);bottom:56px;max-width:1420px;width:max-content;text-align:center;text-wrap:balance;font:600 38px/1.3 Inter;letter-spacing:-.005em;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.85),0 2px 10px rgba(0,0,0,.75),0 0 26px rgba(0,0,0,.6)}
.label{font:600 30px/1.3 Inter;color:#fff;white-space:nowrap;position:absolute;left:40px;top:40px;text-shadow:0 1px 2px rgba(0,0,0,.85),0 2px 10px rgba(0,0,0,.75),0 0 22px rgba(0,0,0,.6)}
.title{position:absolute;left:0;right:0;text-align:center;font:600 132px/1 Fraunces;letter-spacing:-.02em;color:#f6f1e6;top:352px}
.tag{position:absolute;left:0;right:0;text-align:center;font:400 34px/1.3 Inter;letter-spacing:.01em;color:#d9d2c2;top:572px}`;
(async () => {
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  const b = await playwright.chromium.launch({ args: ['--force-color-profile=srgb'] });
  const shot = async (name, html, scale = 1, check) => { const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: scale }); await p.setContent(`<style>${CSS}</style>${html}`); await p.evaluate(() => Promise.all([...document.fonts].map((f) => f.load()))); await p.waitForTimeout(60); const r = check ? await p.evaluate(check) : null; await p.screenshot({ path: path.join(OUT, name + '.png'), omitBackground: true }); await p.close(); return r; };
  const box = `(()=>{const e=document.body.children[document.body.children.length-1],r=e.getBoundingClientRect(),g=document.createRange();g.selectNodeContents(e);return{text:e.textContent,lines:new Set([...g.getClientRects()].map(q=>Math.round(q.top))).size,left:r.left,right:r.right,top:r.top,bottom:r.bottom,font:getComputedStyle(e).fontFamily}})()`;
  const info = [];
  for (const s of T.scenes) for (let i = 0; i < s.lines.length; i++) {
    const r = await shot(`cap-${s.n}-${i}`, `<div class="cap">${esc(s.lines[i].text)}</div>`, 1, box);
    if (r.lines > 2 || r.left < 96 || r.right > 1824 || r.bottom > 1026 || r.text !== s.lines[i].text) throw new Error('caption does not fit: ' + JSON.stringify(r));
    info.push({ scene: s.n, line: i, ...r });
  }
  await shot('title', `<div class="title">${esc(C.title)}</div>`, 2); await shot('tagline', `<div class="tag">${esc(C.tagline)}</div>`, 2); await shot('endline', `<div class="tag">${esc(C.endLine)}</div>`, 2);
  await shot('label', `<div class="label">${esc(C.tillLabel)}</div>`, 1);
  fs.writeFileSync(path.join(OUT, 'captions.json'), JSON.stringify(info, null, 1)); await b.close();
  console.log(`  ${info.length} captions, at most ${Math.max(...info.map((x) => x.lines))} lines`);
})().catch((e) => { console.error(e.message); process.exit(1); });
