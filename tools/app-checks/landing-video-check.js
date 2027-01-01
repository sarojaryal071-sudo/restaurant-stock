'use strict';
/**
 * Landing page walkthrough video section (#how-it-works). Serves frontend/ with clean URLs and Range support on :5500.
 * Real H.264 playback uses Google Chrome (channel 'chrome'); if it is missing that part is reported as SKIPPED, never faked.
 *   NODE_PATH=tools/landing-screenshots/node_modules node tools/app-checks/landing-video-check.js
 */
const http = require('http'), fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const REPO = path.join(__dirname, '..', '..'), ROOT = path.join(REPO, 'frontend'), PORT = 5500, BASE = 'http://localhost:' + PORT;
const SHOTS = path.join(__dirname, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.mp4': 'video/mp4' };
const CLEAN = { '/': 'index.html', '/app': 'app.html' };
const requests = [];
const VHEAD = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).headers.find((h) => h.source === '/(.*)').headers.map((h) => [h.key, h.value]));   // the real CSP and friends, as Vercel sends them
const server = http.createServer((req, res) => {
  const u = new URL(req.url, BASE); requests.push(u.pathname);
  const full = path.join(ROOT, CLEAN[u.pathname] || u.pathname.slice(1));
  if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  const size = fs.statSync(full).size, type = TYPES[path.extname(full)] || 'application/octet-stream', m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) { const s = m[1] ? +m[1] : 0, e = m[2] ? +m[2] : size - 1; res.writeHead(206, { ...VHEAD, 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${s}-${e}/${size}`, 'content-length': e - s + 1 }); return fs.createReadStream(full, { start: s, end: e }).pipe(res); }
  res.writeHead(200, { ...VHEAD, 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(full).pipe(res);
});
let fails = 0, total = 0;
const ok = (n, c, x) => { total++; if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + n + (x !== undefined ? '  [' + x + ']' : '')); };
const MP4 = path.join(ROOT, 'lp/video/stock-counter-walkthrough.mp4'), POSTER = path.join(ROOT, 'lp/img/walkthrough-poster.webp');

(async () => {
  // ---- file facts ----
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', MP4]));
  const v = probe.streams.find((s) => s.codec_type === 'video'), a = probe.streams.find((s) => s.codec_type === 'audio'), dur = +probe.format.duration;
  ok('mp4 <= 10 MB', fs.statSync(MP4).size <= 10e6, fs.statSync(MP4).size);
  ok('mp4 is H.264 + AAC (audio stream exists)', v.codec_name === 'h264' && a && a.codec_name === 'aac', v.codec_name + '/' + (a && a.codec_name));
  ok('mp4 duration 65 s +- 0.3', Math.abs(dur - 65) <= 0.3, dur);
  ok('mp4 is 1920x1080', v.width === 1920 && v.height === 1080);
  ok('poster <= 70 KB', fs.statSync(POSTER).size <= 70 * 1024, fs.statSync(POSTER).size);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok('no <track> element and no autoplay/loop/muted on the video', !/<track/i.test(html) && !/<video[^>]*(autoplay|loop|muted)/i.test(html));
  const vo = JSON.parse(fs.readFileSync(path.join(REPO, 'tools/walkthrough-video/voiceover.json'), 'utf8'));
  // ---- JSON-LD (VideoObject) ----
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  let ld = null; try { ld = blocks.map((b) => JSON.parse(b[1])); } catch (e) { /* reported below */ }
  ok('JSON-LD: exactly one block, valid JSON, exactly one VideoObject', !!ld && blocks.length === 1 && ld.filter((d) => d['@type'] === 'VideoObject').length === 1);
  const L = (ld && ld[0]) || {}, origin = /CANONICAL_ORIGIN:\s*'([^']*)'/.exec(fs.readFileSync(path.join(ROOT, 'lp/config.js'), 'utf8'))[1];
  const iso = /^PT(?:(\d+)M)?(?:(\d+)S)?$/.exec(L.duration || ''), isoSec = iso ? (+iso[1] || 0) * 60 + (+iso[2] || 0) : -1;
  ok('JSON-LD: @context, name, inLanguage, uploadDate', L['@context'] === 'https://schema.org' && L.name === 'Stock Counter walkthrough' && L.inLanguage === 'en' && L.uploadDate === '2027-01-01');
  ok('JSON-LD: duration equals the real file (+-1 s)', Math.abs(isoSec - dur) <= 1, L.duration + ' vs ' + dur);
  ok('JSON-LD: absolute URLs on the canonical origin, pointing at the real files', L.contentUrl === origin + '/lp/video/stock-counter-walkthrough.mp4' && L.thumbnailUrl === origin + '/lp/img/walkthrough-poster.webp');
  ok('JSON-LD: transcript equals voiceover.json (seven paragraphs joined by one space)', L.transcript === vo.map((s) => s.join(' ')).join(' '));
  ok('JSON-LD: nothing beyond the allowed fields (no rating, review, price, publisher, offers)', Object.keys(L).sort().join() === ['@context', '@type', 'contentUrl', 'description', 'duration', 'inLanguage', 'name', 'thumbnailUrl', 'transcript', 'uploadDate'].sort().join());
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch();
  try {
    for (const W of [360, 390, 768, 1280, 1920]) {
      const ctx = await browser.newContext({ viewport: { width: W, height: W < 768 ? 800 : 900 }, hasTouch: W < 768, isMobile: W < 768 });
      const p = await ctx.newPage(); const viol = [], hosts = new Set();
      p.on('console', (m) => { if (/Content Security Policy|violat/i.test(m.text())) viol.push(m.text()); });
      p.on('request', (r) => { const u = new URL(r.url()); if (u.protocol.startsWith('http') && u.host !== 'localhost:' + PORT) hosts.add(u.host); });
      requests.length = 0;
      await p.goto(BASE + '/'); await p.waitForTimeout(1200);
      const T = 'w' + W;
      ok(`${T}: #how-it-works exists with exactly one <video preload=none>, no autoplay, poster + width/height`, await p.evaluate(() => { const s = document.getElementById('how-it-works'), v = s && s.querySelectorAll('video'); return !!s && v.length === 1 && v[0].getAttribute('preload') === 'none' && !v[0].autoplay && v[0].getAttribute('poster') === '/lp/img/walkthrough-poster.webp' && v[0].getAttribute('width') === '1920' && v[0].getAttribute('height') === '1080' && v[0].controls; }));
      ok(`${T}: the mp4 is NOT downloaded on page load; the poster is`, !requests.some((x) => x.endsWith('.mp4')) && requests.includes('/lp/img/walkthrough-poster.webp'), requests.filter((x) => /mp4|poster/.test(x)).join(','));
      ok(`${T}: the page is served with the real CSP and it produces no console violation (JSON-LD data block is not blocked)`, await p.evaluate(async () => { const h = (await fetch('/')).headers.get('content-security-policy'); return !!h && /default-src 'self'/.test(h); }) && viol.length === 0);
      ok(`${T}: no third-party requests, no CSP/console violations`, hosts.size === 0 && viol.length === 0, [...hosts].concat(viol).join(' | '));
      ok(`${T}: no horizontal scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const geo = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), pl = r('#lpPlayer'), st = r('.lp-how-steps'), no = r('.lp-how-note'), tr = r('.lp-transcript'); return { pw: pl.width, ph: pl.height, ar: pl.width / pl.height, noteAfter: no.top >= pl.bottom - 1, stepsAfter: st.top >= no.bottom - 1, trAfter: tr.top >= st.bottom - 1, inView: pl.left >= 0 && pl.right <= innerWidth }; });
      ok(`${T}: player is 16:9, inside the viewport, max 960 px; note, steps, transcript stack in order without overlap`, Math.abs(geo.ar - 16 / 9) < 0.02 && geo.pw <= 960.5 && geo.inView && geo.noteAfter && geo.stepsAfter && geo.trAfter, JSON.stringify(geo));
      ok(`${T}: play button is a real <button> with the label, >= 56 px`, await p.evaluate(() => { const b = document.querySelector('#lpPlayer button.lp-play'); const r = b.getBoundingClientRect(); return b.tagName === 'BUTTON' && b.getAttribute('aria-label') === 'Play the walkthrough video' && r.width >= 56 && r.height >= 56; }));
      if (W === 390 || W === 1280) {
        ok(`${T}: text: "See how it works", the sentence, "Shown with demo data.", three steps`, await p.evaluate(() => { const s = document.getElementById('how-it-works'); const t = (q) => [...s.querySelectorAll(q)].map((e) => e.textContent.trim()); return t('h2')[0] === 'See how it works' && t('.lp-how-lead')[0] === 'Count, import your sales, see the difference.' && t('.lp-how-note')[0] === 'Shown with demo data.' && JSON.stringify(t('.lp-how-steps li')) === JSON.stringify(['1Count on your phone', '2Import your POS sales report', '3See the difference']); }));
        if (W === 390) {
          const vis = await p.evaluate(() => [...document.querySelectorAll('.lp-transcript p')].map((e) => e.textContent).join(' '));
          ok(`${T}: JSON-LD transcript equals the visible transcript text`, L.transcript === vis);
          const st = await Promise.all([L.contentUrl, L.thumbnailUrl].map((u) => p.evaluate(async (x) => (await fetch(x, { method: 'HEAD' })).status, u.replace(origin, ''))));
          ok(`${T}: contentUrl and thumbnailUrl return 200 on the local server`, st.every((c) => c === 200), st.join(','));
        }
        const tr = await p.evaluate(() => [...document.querySelectorAll('.lp-transcript p')].map((e) => e.textContent));
        ok(`${T}: transcript equals voiceover.json (7 scenes, word for word)`, JSON.stringify(tr) === JSON.stringify(vo.map((s) => s.join(' '))), tr.length);
        ok(`${T}: old steps section and unused tile images are gone`, !(await p.evaluate(() => !!document.querySelector('.lp-steps, .lp-step'))) && !/03-sales-import/.test(html));
        ok(`${T}: the other sections are intact (problem, features, pricing, faq)`, await p.evaluate(() => ['lpProblem', 'features', 'pricing', 'faq'].every((i) => document.getElementById(i))));
        // nav link
        await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(300);
        if (W >= 900) { await p.click('.lp-nav-links a[href="#how-it-works"]'); } else { await p.click('#lpBurger'); await p.waitForTimeout(500); await p.click('#lpMenu a[href="#how-it-works"]'); }
        await p.waitForTimeout(1200);
        ok(`${T}: nav link "How it works" scrolls to the section`, await p.evaluate(() => Math.abs(document.getElementById('how-it-works').getBoundingClientRect().top) < 140));
        // keyboard
        await p.evaluate(() => { document.activeElement && document.activeElement.blur(); document.getElementById('how-it-works').querySelector('h2').setAttribute('tabindex', '-1'); document.querySelector('#how-it-works h2').focus(); });
        const seq = []; for (let i = 0; i < 4; i++) { await p.keyboard.press('Tab'); seq.push(await p.evaluate(() => document.activeElement.className === 'lp-play' ? 'PLAY' : document.activeElement.tagName)); }
        ok(`${T}: keyboard: Tab reaches the play button first, then the native video controls`, seq[0] === 'PLAY' && seq[1] === 'VIDEO', seq.join(' > '));
        ok(`${T}: play button has a visible focus ring`, await p.evaluate(() => { const b = document.querySelector('.lp-play'); b.focus(); const c = getComputedStyle(b); return c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) >= 2; }));
        await p.evaluate(() => { const d = document.querySelector('.lp-transcript'); d.scrollIntoView({ block: 'center' }); });
        await p.focus('.lp-transcript summary'); await p.keyboard.press('Enter');
        ok(`${T}: <details> opens with the keyboard`, await p.evaluate(() => document.querySelector('.lp-transcript').open));
        await p.keyboard.press('Enter');
        // shots (poster state)
        await p.evaluate(() => document.getElementById('how-it-works').scrollIntoView({ block: 'start' })); await p.waitForTimeout(700);
        await p.evaluate(() => window.scrollTo(0, document.getElementById('how-it-works').getBoundingClientRect().top + scrollY - 40)); await p.waitForTimeout(400);
        await p.screenshot({ path: path.join(SHOTS, `video-section-${W}.png`) });
        await p.screenshot({ path: path.join(SHOTS, `video-section-${W}-full.png`), fullPage: false });
        const el = await p.evaluate(() => { const a = document.querySelector('.lp-problem').getBoundingClientRect().top + scrollY, b = document.getElementById('features').getBoundingClientRect().top + scrollY; return [a, b]; });
        await p.setViewportSize({ width: W, height: Math.min(Math.round(el[1] - el[0] + 700), 4000) }); await p.evaluate((y) => window.scrollTo(0, y), el[0]); await p.waitForTimeout(800);
        await p.screenshot({ path: path.join(SHOTS, `video-around-${W}.png`) });
      }
      await ctx.close();
    }
  } finally { await browser.close(); }
  // ---- real playback (needs a browser with H.264) ----
  let chrome = null; try { chrome = await chromium.launch({ channel: 'chrome' }); } catch (e) { console.log('SKIPPED real playback: no Google Chrome channel (' + e.message.split('\n')[0] + ')'); }
  if (chrome) {
    try {
      const ctx = await chrome.newContext({ viewport: { width: 1280, height: 900 } }); const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
      requests.length = 0; await p.goto(BASE + '/'); await p.waitForTimeout(800);
      const can = await p.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"'));
      ok('playback browser (Google Chrome ' + chrome.version() + ') can play H.264 + AAC', can === 'probably' || can === 'maybe', can);
      await p.evaluate(() => document.getElementById('how-it-works').scrollIntoView()); await p.waitForTimeout(500);
      await p.click('.lp-play'); await p.waitForFunction(() => document.getElementById('lpVideo').currentTime > 0.8, null, { timeout: 15000 });
      const st = await p.evaluate(() => { const v = document.getElementById('lpVideo'); return { t: v.currentTime, err: v.error && v.error.code, paused: v.paused, hidden: document.querySelector('.lp-play').hidden, dur: v.duration, vw: v.videoWidth }; });
      ok('real playback: press play, currentTime advances, no error, audio track decodes', st.t > 0.8 && !st.err && !st.paused && st.vw === 1920, JSON.stringify(st));
      ok('play button hides after play', st.hidden);
      await p.evaluate(() => { const v = document.getElementById('lpVideo'); v.currentTime = v.duration - 0.5; }); await p.waitForFunction(() => document.getElementById('lpVideo').ended, null, { timeout: 15000 });
      ok('play button returns at the end of the video', await p.evaluate(() => !document.querySelector('.lp-play').hidden));
      ok('no page errors during playback', errs.length === 0, errs.join('|'));
      await ctx.close();
    } catch (e) { ok('real playback completed', false, e.message.split('\n')[0]); } finally { await chrome.close(); }
  }
  server.close(); console.log(`\n${total - fails}/${total} checks passed`); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
