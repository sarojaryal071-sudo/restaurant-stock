#!/usr/bin/env node
'use strict';
/**
 * Reads audio/scene-1.mp3 ... scene-7.mp3 and writes work/timeline.json + work/captions.srt.
 * Scene length = voice + lead-in + tail; neighbouring scenes overlap by the transition length.
 * Each sentence gets its share of the voice duration (by characters); a sentence start then snaps to the real pause in
 * the recording when one is close by (0.9 s), so captions follow the voice.
 */
const fs = require('fs'), path = require('path'), { execFileSync, spawnSync } = require('child_process');
const C = require('./config.json'), TEXT = require('./voiceover.json');
const W = path.join(__dirname, 'work'); fs.mkdirSync(W, { recursive: true });
const f = (t) => Math.round(t * C.fps) / C.fps;
let t0 = 0; const scenes = [];
TEXT.forEach((sentences, i) => {
  const file = path.join(__dirname, 'audio', `scene-${i + 1}.mp3`);
  if (!fs.existsSync(file)) { console.error(`Missing voice file: ${file}`); process.exit(1); }
  const voice = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString();
  const log = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', 'silencedetect=n=-38dB:d=0.18', '-f', 'null', '-']).stderr.toString();
  const st = [...log.matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1]), en = [...log.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1]);
  const pauses = st.map((s, k) => ({ s, e: en[k] ?? voice })).filter((p) => p.s > 0.2 && p.e < voice - 0.3);
  const total = sentences.join('').length; let acc = 0;
  const marks = sentences.map((s) => { const a = (acc / total) * voice; acc += s.length; return a; });
  const starts = marks.map((a, k) => { if (!k) return { at: 0, gap: 0 }; const c = pauses.map((p) => ({ ...p, d: Math.abs((p.s + p.e) / 2 - a), len: p.e - p.s })).filter((p) => p.d < 0.9).sort((x, y) => y.len - x.len)[0]; return c ? { at: c.e, gap: c.e - c.s } : { at: a, gap: 0 }; });
  const last = pauses.length || st.length ? (st[st.length - 1] > voice - 0.6 ? st[st.length - 1] : voice) : voice;
  const lines = sentences.map((text, k) => ({ text, start: C.leadIn + starts[k].at, end: C.leadIn + (k + 1 < starts.length ? starts[k + 1].at - Math.min(0.12, starts[k + 1].gap) : Math.min(voice, last + 0.25)), proportional: C.leadIn + marks[k] }));
  const dur = f(voice + C.leadIn + C.tail + (i === TEXT.length - 1 ? C.endHold : 0));
  scenes.push({ n: i + 1, file, voice, start: f(t0), dur, lines });
  t0 += dur - C.overlap;
});
const total = f(t0 + C.overlap);
fs.writeFileSync(path.join(W, 'timeline.json'), JSON.stringify({ total, scenes }, null, 1));
const ts = (x) => { const ms = Math.round(x * 1000); const p = (n, l = 2) => String(n).padStart(l, '0'); return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
let k = 0;
fs.writeFileSync(path.join(W, 'captions.srt'), scenes.flatMap((s) => s.lines.map((l) => `${++k}\n${ts(s.start + l.start)} --> ${ts(s.start + l.end)}\n${l.text}\n`)).join('\n'));
console.log(`total ${total.toFixed(2)} s`);
for (const s of scenes) { console.log(`scene ${s.n}: ${s.start.toFixed(2)} - ${(s.start + s.dur).toFixed(2)}  (voice ${s.voice.toFixed(2)} s)`); s.lines.forEach((l) => console.log(`   ${(s.start + l.start).toFixed(2)}-${(s.start + l.end).toFixed(2)}  proportional ${(s.start + l.proportional).toFixed(2)}  ${l.text}`)); }
