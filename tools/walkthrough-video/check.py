#!/usr/bin/env python3
"""Measures the finished film and fails if something is off. Also writes work/out/contact-sheet.png (24 evenly spaced frames)."""
import json, os, re, subprocess, sys
import cv2
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)); W = os.path.join(HERE, 'work'); OUT = os.path.join(W, 'out'); MP4 = os.path.join(OUT, 'stock-counter-walkthrough.mp4')
C = json.load(open(os.path.join(HERE, 'config.json'))); T = json.load(open(os.path.join(W, 'timeline.json'))); V = json.load(open(os.path.join(HERE, 'voiceover.json'))); bad = []
def ok(name, good, detail=''): print(f'  {"ok  " if good else "FAIL"} {name}{": " if detail != "" else ""}{detail}'); bad.append(name) if not good else None
run = lambda *a: subprocess.run(a, capture_output=True, text=True)
p = json.loads(run('ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', MP4).stdout); v = next(s for s in p['streams'] if s['codec_type'] == 'video'); a = next((s for s in p['streams'] if s['codec_type'] == 'audio'), {}); dur = float(p['format']['duration'])
ok('video', (v['codec_name'], v['width'], v['height'], v['r_frame_rate'], v['pix_fmt']) == ('h264', C['width'], C['height'], f"{C['fps']}/1", 'yuv420p'), f"{v['codec_name']} {v['width']}x{v['height']} {v['r_frame_rate']} {v['pix_fmt']}")
ok('audio', a.get('codec_name') == 'aac', f"{a.get('codec_name')} {a.get('sample_rate')} Hz, {a.get('channels')} channels"); ok('length', abs(dur - T['total']) < 0.1 and 60 <= dur <= 92, f'{dur:.2f} s')
e = run('ffmpeg', '-hide_banner', '-nostats', '-i', MP4, '-map', '0:a', '-af', 'ebur128=peak=true', '-f', 'null', '-').stderr; e = e[e.rindex('Summary:'):]; I = float(re.search(r'I:\s+(-?[\d.]+) LUFS', e)[1]); tp = float(re.search(r'Peak:\s+(-?[\d.]+) dBFS', e)[1])
ok('loudness', abs(I - C['audio']['targetLufs']) <= 0.5, f'{I} LUFS integrated'); ok('true peak', tp < -1, f'{tp} dBTP')
g = [(float(s), float(d)) for s, d in re.findall(r'silence_end: ([\d.]+) \| silence_duration: ([\d.]+)', run('ffmpeg', '-hide_banner', '-nostats', '-i', MP4, '-map', '0:a', '-af', 'silencedetect=n=-62dB:d=0.3', '-f', 'null', '-').stderr)]; ok('no dead silence over 0.3 s', not [x for x in g if x[0] < dur - 0.3], g or '')
# captions: same words as the script, in the .srt and on the picture
srt = open(os.path.join(OUT, 'stock-counter-walkthrough.srt'), encoding='utf-8').read(); cues = [re.sub(r'\s+', ' ', ' '.join(b.split('\n')[2:])).strip() for b in srt.strip().split('\n\n')]; script = [l for s in V for l in s]; drawn = [c['text'] for c in json.load(open(os.path.join(W, 'overlays', 'captions.json')))]
ok('captions equal the script', cues == script == drawn, f'{len(cues)} sentences'); ok('captions at most two lines, inside the safe area', all(c['lines'] <= 2 and c['left'] >= 96 and c['right'] <= 1824 and c['bottom'] <= 1026 for c in json.load(open(os.path.join(W, 'overlays', 'captions.json')))))
# every caption starts where the voice starts speaking again
raw = np.frombuffer(subprocess.run(['ffmpeg', '-v', 'error', '-i', os.path.join(OUT, 'voice.wav'), '-f', 'f32le', '-ac', '1', '-ar', '16000', '-'], capture_output=True).stdout, np.float32); env = np.sqrt(np.convolve(raw ** 2, np.ones(320) / 320, 'same')); thr = np.percentile(env, 95) * 0.06; off = []
for s in T['scenes']:
    for l in s['lines']: i = int((s['start'] + l['start'] - 0.25) * 16000); on = np.where(env[i:i + 16000] > thr)[0]; quiet = np.where(env[i:i + 9600] < thr)[0]; j = on[on > quiet[0]][0] if len(quiet) and len(on[on > quiet[0]]) else on[0]; off.append(j / 16000 - 0.25)
ok('captions start with the spoken sentence', max(map(abs, off)) < 0.35, 'voice minus caption, s: ' + ' '.join(f'{x:+.2f}' for x in off))
# the picture: 24 evenly spaced frames, and a look for black or frozen-white frames
cap = cv2.VideoCapture(MP4); n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); want = {int((i + 0.5) * n / 24): i for i in range(24)}; tiles = [None] * 24; means = []; f = 0
while True:
    r = cap.grab()
    if not r: break
    if f in want or f % 5 == 0:
        _, im = cap.retrieve(); means.append(im.mean())
        if f in want: t = cv2.resize(im, (640, 360), interpolation=cv2.INTER_AREA); cv2.putText(t, f'{f / C["fps"]:.1f} s', (10, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (160, 200, 220), 1, cv2.LINE_AA); tiles[want[f]] = t
    f += 1
ok('frames', f == round(T['total'] * C['fps']), f); ok('no black or blown-out frame', min(means[1:]) > 6 and max(means) < 110, f'mean level {min(means[1:]):.0f} to {max(means):.0f}')
jump = np.abs(np.diff(means)); ok('no flicker in brightness', jump.max() < 12, f'largest step {jump.max():.1f} of 255 within 5 frames')
cv2.imwrite(os.path.join(OUT, 'contact-sheet.png'), np.vstack([np.hstack(tiles[i:i + 4]) for i in range(0, 24, 4)]))
sys.exit('Failed: ' + ', '.join(bad) if bad else 0)
