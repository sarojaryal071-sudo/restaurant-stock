#!/usr/bin/env python3
"""Builds the sound: voice, effects made here with numpy, an (empty) music bus, and the final mix.
  audio.py [--music FILE] [--music-gain DB]
Writes work/out/voice.wav, sfx.wav, music.wav (only with --music) and mix.wav. The three stems add up to the mix.
Every effect is placed from the recorded times of the taps, keys and saves in work/clips/*/clip.json.
"""
import argparse, glob, json, os, re, subprocess
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt, sosfiltfilt

HERE = os.path.dirname(os.path.abspath(__file__)); W = os.path.join(HERE, 'work'); OUT = os.path.join(W, 'out')
C = json.load(open(os.path.join(HERE, 'config.json'))); A = C['audio']; T = json.load(open(os.path.join(W, 'timeline.json')))
SR = 48000; N = int(round(T['total'] * SR)); RNG = np.random.default_rng(11)
db = lambda x: 10 ** (x / 20)
def band(x, lo, hi, order=2): return sosfilt(butter(order, [lo, min(hi, SR / 2 - 100)], 'band', fs=SR, output='sos'), x, axis=0)
def low(x, f, order=2): return sosfilt(butter(order, f, 'low', fs=SR, output='sos'), x, axis=0)
def read(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'], stdout=subprocess.PIPE, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)
def write(name, x):
    p = os.path.join(OUT, name); subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-i', '-', '-c:a', 'pcm_s24le', p], input=x.astype(np.float32).tobytes(), check=True); return p
def loud(path):
    e = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true', '-f', 'null', '-'], stderr=subprocess.PIPE, text=True).stderr; s = e[e.rindex('Summary:'):]
    return float(re.search(r'I:\s+(-?[\d.]+|-inf) LUFS', s)[1]), float(re.search(r'Peak:\s+(-?[\d.]+|-inf) dBFS', s)[1])
def put(bus, x, t, pan=0.0, gain=1.0):
    """Adds a mono or stereo sound at t seconds; pan -1..1 with equal power."""
    i = int(round(t * SR)); x = x if x.ndim == 2 else np.stack([x * np.cos((pan + 1) * np.pi / 4), x * np.sin((pan + 1) * np.pi / 4)], 1) * np.sqrt(2)
    a, b = max(0, i), min(len(bus), i + len(x))
    if b > a: bus[a:b] += x[a - i:b - i] * gain

# ---------------------------------------------------------------- the sounds
def env(n, attack, decay): t = np.arange(n) / SR; return np.minimum(1, t / attack) * np.exp(-t / decay)
def click(kind):
    """A dry, soft tick: a 5 ms breath of filtered noise and a small wooden body."""
    n = int(0.09 * SR); t = np.arange(n) / SR; v = RNG.uniform(0.95, 1.05); f = {'tap': 410, 'mouse': 760, 'key': 620}[kind] * v; lo, hi = {'tap': (500, 3800), 'mouse': (1400, 6500), 'key': (900, 5200)}[kind]
    x = band(RNG.standard_normal(n), lo, hi) * env(n, 0.0006, {'tap': 0.007, 'mouse': 0.0035, 'key': 0.005}[kind]) * 0.9 + np.sin(2 * np.pi * f * t) * env(n, 0.001, 0.013) * {'tap': 0.5, 'mouse': 0.16, 'key': 0.25}[kind]
    if kind == 'mouse': k = int(0.055 * SR); x[k:] += x[:-k] * 0.35                        # the button coming back up
    return x / np.abs(x).max() * {'tap': 1.0, 'mouse': 0.75, 'key': 0.5}[kind]
def tail(x, sec=0.9, wet=0.20):
    n = int(sec * SR); ir = low(RNG.standard_normal((n, 2)), 5200) * np.exp(-np.arange(n) / SR / (sec / 5))[:, None]; ir[:int(0.006 * SR)] = 0; ir /= np.sqrt((ir ** 2).sum(0)); m = len(x) + n; X = np.fft.rfft(x, 2 * m); y = np.stack([np.fft.irfft(X * np.fft.rfft(ir[:, c], 2 * m))[:m] for c in (0, 1)], 1) * wet; y[:len(x)] += x[:, None]; return y
def bell(parts, sec): n = int(sec * SR); t = np.arange(n) / SR; return sum(a * np.sin(2 * np.pi * f * t + p) * np.exp(-t / d) for f, a, d, p in parts) * np.minimum(1, t / 0.0015)
def glass():
    """Two glasses touching, lightly."""
    one = lambda f: bell([(f, 1, 0.34, 0), (f * 2.32, 0.55, 0.20, 1), (f * 4.25, 0.28, 0.10, 2), (f * 6.63, 0.12, 0.05, 0.5)], 1.3); x = one(1510.0); k = int(0.042 * SR); x[k:] += one(1876.0)[:-k] * 0.55; x = tail(x); return x / np.abs(x).max()
def chime():
    """A soft two-note chime, a fifth apart."""
    one = lambda f: bell([(f, 1, 0.55, 0), (f * 2.0, 0.28, 0.30, 0), (f * 3.01, 0.10, 0.16, 0)], 1.6); x = one(880.0) * 0.8; k = int(0.085 * SR); x[k:] += one(1318.5)[:-k]; x = tail(x, 1.1); return x / np.abs(x).max()
def hush(sec, kind):
    """Air moving past: filtered noise that swells and falls. The whip-pan is a little faster and crosses the picture."""
    n = int(sec * SR); k = np.linspace(0, 1, n); noise = RNG.standard_normal((n, 2)); bright = {'whip': (420, 3600), 'sweep': (700, 5200), 'hairline': (900, 5600)}.get(kind, (260, 2200)); a, b = band(noise, bright[0], bright[0] * 2.6), band(noise, bright[1] / 3, bright[1]); peak = 0.46; e = np.where(k < peak, np.abs(np.sin(k / peak * np.pi / 2)) ** 2.4, np.cos((k - peak) / (1 - peak) * np.pi / 2) ** 2)
    x = (a * (1 - 0.4 * e[:, None]) + b * 0.75 * e[:, None]) * e[:, None]
    if kind in ('whip', 'hairline', 'sweep'): d = 1 if kind != 'whip' else -1; p = (k - 0.5) * 1.2 * d; x = x * np.stack([np.cos((p + 1) * np.pi / 4), np.sin((p + 1) * np.pi / 4)], 1) * 1.3
    return x / np.abs(x).max()
def riser(sec):
    n = int(sec * SR); t = np.arange(n) / SR; k = t / sec; ph = 2 * np.pi * np.cumsum(55 * 2 ** (k * 7 / 12)) / SR; body = np.sin(ph) + 0.4 * np.sin(2 * ph) + 0.16 * np.sin(3 * ph); air = band(RNG.standard_normal((n, 2)), 300, 1500) * 0.35; e = k ** 2.2 * (1 - np.clip((k - 0.93) / 0.07, 0, 1) ** 2); x = (body[:, None] + air * k[:, None]) * e[:, None]; return x / np.abs(x).max()
def room():
    """Quiet air of a room before opening, and a very low warm pad under it."""
    t = np.arange(N) / SR; air = low(band(RNG.standard_normal((N, 2)), 60, 1400), 700); air /= np.sqrt((air ** 2).mean()); pad = np.zeros((N, 2))
    for f, a, r in ((55.0, 1, .050), (82.41, .7, .037), (110.0, .5, .061), (164.81, .22, .043)):
        for c, det in ((0, -0.12), (1, 0.12)): pad[:, c] += a * np.sin(2 * np.pi * (f + det) * t + c) * (0.75 + 0.25 * np.sin(2 * np.pi * r * t + f))
    pad /= np.sqrt((pad ** 2).mean()); f = np.minimum(1, t / 0.8) * np.minimum(1, (t[-1] - t) / 1.3 + 1e-9); return (air * 0.55 + pad) * f[:, None]
def follower(x, attack=0.03, release=0.35):
    """How strongly the voice is present, 0..1 (the sidechain that ducks the other buses)."""
    hop = 240; e = np.sqrt((x[:len(x) // hop * hop] ** 2).mean(1).reshape(-1, hop).mean(1)); g = np.clip((20 * np.log10(e + 1e-9) + 48) / 18, 0, 1); ka, kr = np.exp(-hop / SR / attack), np.exp(-hop / SR / release); o = np.zeros_like(g); v = 0.0
    for i, q in enumerate(g): v = q + (v - q) * (ka if q > v else kr); o[i] = v
    return np.interp(np.arange(len(x)), np.arange(len(o)) * hop + hop / 2, o)[:, None]
def limit(x, ceiling):
    """Look-ahead true-peak limiter (4x oversampled detection). Only touches the few samples above the ceiling."""
    from scipy.ndimage import minimum_filter1d, uniform_filter1d
    from scipy.signal import resample_poly
    pk = np.abs(resample_poly(x, 4, 1, axis=0)).max(1)[:4 * len(x)].reshape(-1, 4).max(1); g = np.minimum(1, ceiling / np.maximum(pk, 1e-9)); w = int(0.004 * SR) | 1; return uniform_filter1d(minimum_filter1d(g, 2 * w + 1), w)[:, None]

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--music'); ap.add_argument('--music-gain', type=float, default=A['musicGainDb']); o = ap.parse_args(); os.makedirs(OUT, exist_ok=True)
    voice = np.zeros((N, 2)); lead = C['leadIn']; starts = {s['n']: s['start'] for s in T['scenes']}
    for s in T['scenes']: put(voice, read(s['file']), s['start'] + lead)
    # ---- effects on the timeline
    sfx = np.zeros((N, 2)); amb = room(); log = []
    clips = [json.load(open(p)) for p in glob.glob(os.path.join(W, 'clips', '*', 'clip.json'))]; clips.sort(key=lambda c: (c['scene'], c['t0']))
    for c in clips:
        d, s0 = c['device'], starts[c['scene']]; kind = 'mouse' if d['kind'] == 'laptop' else 'tap'
        for t in c['taps']: put(sfx, click(kind), s0 + t['t'], (t['x'] / d['w'] - 0.5) * 0.5, db(-3)); log.append((s0 + t['t'], kind))
        for k in c['keys']: put(sfx, click('key'), s0 + k['t'], RNG.uniform(-0.12, 0.12), db(-5)); log.append((s0 + k['t'], 'key'))
        for a in c['accents']: put(sfx, glass() if a['kind'] == 'glass' else chime(), s0 + a['t'], 0.0, db(-4 if a['kind'] == 'glass' else -7)); log.append((s0 + a['t'], a['kind']))
    for i, kind in enumerate(C['transitions']):
        s = T['scenes'][i + 1]; n = 0.62 if kind == 'whip' else 0.70; put(sfx, hush(n, kind), s['start'] + C['overlap'] / 2 - n * 0.46, 0, db({'whip': 0, 'sweep': -3, 'hairline': -3}.get(kind, -4))); log.append((s['start'], 'hush ' + kind))
    last = T['scenes'][-1]; put(sfx, riser(3.2), last['start'] + C['overlap'] / 2 - 3.1, 0, db(-3)); log.append((last['start'] - 2.8, 'riser'))
    # ---- levels: the voice sets the scale, everything else sits under it
    duck = follower(voice); speech = np.sqrt((voice[duck[:, 0] > 0.8] ** 2).mean()); vpeak = np.sort(np.abs(voice).max(1))[-int(0.001 * N)]
    sfx *= vpeak * db(-A['sfxUnderVoiceDb']) / np.abs(sfx).max() * 1.0; amb *= speech * db(-A['roomUnderVoiceDb']); under = (sfx + amb) * db(-A['duckSfxDb'] * duck)
    music = np.zeros((N, 2))
    if o.music:
        m = read(o.music); m *= db(loud(write('voice.wav', voice))[0] - loud(o.music)[0])     # every track is first brought to the voice's own loudness, so the gain means the same for all
        if len(m) < N: x = int(min(2.0, len(m) / SR / 4) * SR); ramp = np.linspace(0, 1, x)[:, None]; out = m
        while len(m) < N: m = np.concatenate([m[:-x], m[-x:] * np.sqrt(1 - ramp) + out[:x] * np.sqrt(ramp), out[x:]])   # short tracks loop with a cross-fade
        t = np.arange(N) / SR; f = np.minimum(1, t / A['musicFadeIn']) * np.clip((t[-1] - t) / A['musicFadeOut'], 0, 1); music = m[:N] * f[:, None] * db(o.music_gain) * db(-A['duckMusicDb'] * duck)
    stems = {'voice': voice, 'sfx': under, **({'music': music} if o.music else {})}; gain = 1.0
    for _ in range(4):                                                                       # the limiter moves loudness a little, so settle on the target
        mix = sum(stems.values()) * gain; g = limit(mix, db(A['truePeakDb'] - 0.2)); i, tp = loud(write('mix.wav', mix * g))
        if abs(i - A['targetLufs']) < 0.05: break
        gain *= db(A['targetLufs'] - i)
    for k, x in stems.items(): write(k + '.wav', x * gain * g)
    if not o.music and os.path.exists(os.path.join(OUT, 'music.wav')): os.remove(os.path.join(OUT, 'music.wav'))
    sp = duck[:, 0] > 0.8; r = lambda x: 20 * np.log10(np.sqrt((x ** 2).mean()) + 1e-12); rep = {'lufs': i, 'truePeak': tp, 'voiceRmsDb': r(voice[sp] * gain), 'underSpeechRmsDb': r(under[sp] * gain), 'sfxPeakUnderVoicePeakDb': 20 * np.log10(np.abs(voice).max() / np.abs(under).max()), 'limiterMaxReductionDb': float(20 * np.log10(g.min())), 'music': o.music and os.path.basename(o.music), 'musicGainDb': o.music_gain if o.music else None, 'events': sorted([[round(t, 3), k] for t, k in log])}
    json.dump(rep, open(os.path.join(OUT, 'audio.json'), 'w'), indent=1); print('  ' + ', '.join(f'{k} {v:.1f}' for k, v in rep.items() if isinstance(v, float)))
if __name__ == '__main__': main()
