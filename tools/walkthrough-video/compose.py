#!/usr/bin/env python3
"""Turns the recorded clips into the film.
  compose.py --video OUT.mp4            every frame, piped once into libx264 (no audio)
  compose.py --stills DIR t [t ...]     single frames, for checking before the encode
  compose.py --poster OUT.png           the title frame without a caption
Camera, focus, taps and timings come from work/clips/*/clip.json and work/timeline.json; nothing here is tied to one voice file.
"""
import glob, json, math, os, subprocess, sys
from functools import lru_cache
from multiprocessing import Pool
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__)); W = os.path.join(HERE, 'work')
C = json.load(open(os.path.join(HERE, 'config.json'))); T = json.load(open(os.path.join(W, 'timeline.json')))
FPS, OW, OH, OVER = C['fps'], C['width'], C['height'], C['overlap']
GOLD, GOLD2 = np.array([55, 175, 212], np.float32), np.array([107, 207, 240], np.float32)   # #d4af37, #f0cf6b (BGR)
CX, CY = OW / 2, 470.0                                                                     # where the camera puts its subject: above the captions
Q = 4                                                                                      # wide blurs run at quarter size
YY, XX = np.mgrid[0:OH, 0:OW].astype(np.float32)
QY, QX = (np.mgrid[0:OH // Q, 0:OW // Q].astype(np.float32) + 0.5) * Q

def ease(x): x = min(1.0, max(0.0, x)); return x * x * x * (x * (6 * x - 15) + 10)
def inout(x): x = min(1.0, max(0.0, x)); return 0.5 - 0.5 * math.cos(math.pi * x)
def smooth(a, b, x): x = np.clip((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x)
def sdf(x, y, x0, y0, x1, y1, r):
    """Signed distance to a rounded rectangle (negative inside)."""
    r = min(r, (x1 - x0) / 2, (y1 - y0) / 2); dx = np.abs(x - (x0 + x1) / 2) - (x1 - x0) / 2 + r; dy = np.abs(y - (y0 + y1) / 2) - (y1 - y0) / 2 + r
    return np.hypot(np.maximum(dx, 0), np.maximum(dy, 0)) + np.minimum(np.maximum(dx, dy), 0) - r
def quarter(im): return cv2.resize(im, (OW // Q, OH // Q), interpolation=cv2.INTER_AREA)
def full(im): return cv2.resize(im, (OW, OH), interpolation=cv2.INTER_LINEAR)
def blend(a, b, k): return cv2.addWeighted(a, 1 - k, b, k, 0) if 0 < k < 1 else (b if k >= 1 else a)

@lru_cache(None)
def backdrop():
    """Near-black charcoal with one soft warm light above and a cool one low on the left."""
    b = np.empty((OH, OW, 3), np.float32); b[:] = (17, 15, 15)
    warm = np.exp(-(((XX - 1180) / 900) ** 2 + ((YY - 260) / 520) ** 2))[..., None]; cool = np.exp(-(((XX - 260) / 760) ** 2 + ((YY - 900) / 520) ** 2))[..., None]
    return b + warm * np.array([9, 17, 24], np.float32) + cool * np.array([13, 9, 3], np.float32)

# ---------------------------------------------------------------- one recorded clip: device, camera, focus, taps
class Clip:
    BEZEL = {'phone': (11, 46), 'tablet': (20, 34), 'laptop': (13, 20)}
    def __init__(self, path):
        j = json.load(open(path)); j.setdefault('marks', []); self.__dict__.update(j); self.dir = os.path.dirname(path); d = j['device']
        self.w, self.h, self.s = d['w'], d['h'], d['s']; self.b, self.r = self.BEZEL[d['kind']]; self.touch = d['kind'] != 'laptop'
        self.base = d['kind'] == 'laptop' and self.h >= 880                      # the whole laptop is seen only where the full 16:10 screen is filmed
        self.sx, self.bot = (86, 34) if self.base else (0, 0); self.px, self.py = self.b + self.sx + 2, self.b + 2   # css margin left/top of the screen in the plate
        self._plate = self._key = self.body = None; self.path = [(t['t'], t['x'], t['y']) for t in self.taps]
    def _body(self):
        s, pw, ph = self.s, self.w + 2 * self.px, self.h + 2 * self.b + 4 + self.bot
        y, x = (np.mgrid[0:round(ph * s), 0:round(pw * s)].astype(np.float32) + 0.5) / s; x -= self.px; y -= self.py; aa = lambda d: np.clip(0.5 - d * s, 0, 1)
        outer = sdf(x, y, -self.b, -self.b, self.w + self.b, self.h + self.b, self.r); inner = sdf(x, y, 0, 0, self.w, self.h, max(4, self.r - self.b))
        col = np.empty(x.shape + (3,), np.float32); col[:] = (20, 19, 19)
        col += (np.clip(1 - np.abs(outer + 1.0) / 1.0, 0, 1) * (1.15 - 0.55 * (y + self.b) / (self.h + 2 * self.b)))[..., None] * np.array([66, 72, 76], np.float32)   # thin light edge
        al = aa(outer)
        if self.base:
            d = sdf(x, y, -self.b - self.sx, self.h + self.b - 2, self.w + self.b + self.sx, self.h + self.b + self.bot - 8, 12); a = aa(d); k = np.clip((y - self.h - self.b) / 24, 0, 1)[..., None]
            slab = (1 - k) * np.array([58, 58, 60], np.float32) + k * np.array([22, 21, 22], np.float32); col = np.where((a > al)[..., None], slab, col); al = np.maximum(al, a)
        self.alpha = al; self.body = np.clip(col * al[..., None], 0, 255).astype(np.uint8); m = aa(inner)
        ox, oy = round(self.px * s), round(self.py * s); self.org = (ox, oy); self.smask = m[oy:oy + self.h * s, ox:ox + self.w * s]
        c = round(self.r * s); self.corner = c
    def plate(self, t):
        if self.body is None: self._body()
        i = min(len(self.frames) - 1, max(0, int(round((t - self.t0) * FPS)))); k = self.frames[i]
        if k != self._key:
            im = cv2.imread(os.path.join(self.dir, f'{k:05d}.png')); ox, oy = self.org; p = self.body.copy(); h, w = im.shape[:2]; c = self.corner
            under = p[oy:oy + h, ox:ox + w].copy(); p[oy:oy + h, ox:ox + w] = im
            for ys in (slice(0, c), slice(h - c, h)):
                for xs in (slice(0, c), slice(w - c, w)):
                    m = self.smask[ys, xs][..., None]; p[oy:oy + h, ox:ox + w][ys, xs] = (im[ys, xs] * m + under[ys, xs] * (1 - m)).astype(np.uint8)
            self._plate, self._key = p, k
        return self._plate
    # -- camera: every move starts from wherever the previous one is, so paths never jump
    def _aim(self, c, zoom):
        rs = c['rects']; x, y = self.w / 2, self.h / 2
        if rs: x = (min(r[0] for r in rs) + max(r[0] + r[2] for r in rs)) / 2; y = (min(r[1] for r in rs) + max(r[1] + r[3] for r in rs)) / 2
        return x - c['dx'], y - c['dy']
    def _zoom(self, c):
        """The planned zoom, less if the subject would come too near the sides of the picture."""
        rs = c['rects']; w = max(r[0] + r[2] for r in rs) - min(r[0] for r in rs) if rs else 0; return min(c['zoom'], 1690 / w) if w else c['zoom']
    def camera(self, t):
        cam = self.cam; z = self.cam[0]['zoom']; x, y = self._aim(cam[0], z); lz, bl = math.log(z), cam[0]['blur']; w = [1.0] + [0.0] * (len(cam) - 1)
        for i, c in enumerate(cam[1:], 1):
            e = ease((t - c['t']) / c['dur'])
            if e <= 0: continue
            nx, ny = self._aim(c, c['zoom']); x += (nx - x) * e; y += (ny - y) * e; lz += (math.log(self._zoom(c)) - lz) * e; bl += (c['blur'] - bl) * e; w = [v * (1 - e) for v in w]; w[i] = e
        z = math.exp(lz) * (1 + 0.05 * inout(t / T['scenes'][self.scene - 1]['dur'])); z = min(z, self.s)
        # Keep the picture filled: no wide empty band beside or above a device that is larger than the frame.
        def hold(c, size, lo, hi, mid, out):
            a, b = -self.b, size + self.b
            if self.touch and size == self.w: return c                       # phone and tablet stand free in the picture
            if (b - a) * z <= out: return (a + b) / 2 - (((lo + hi) / 2) - mid) / z
            return min(max(c, a + (mid - lo) / z), b - (hi - mid) / z)
        x = hold(x, self.w, 40, OW - 40, CX, OW - 80); y = hold(y, self.h, 26, 930, CY, 904)
        return x, y, z, bl, w
    def focus(self, w, x, y, z):
        m = np.zeros((OH // Q, OW // Q), np.float32)
        for k, c in zip(w, self.cam):
            if k <= 0.001: continue
            if not c['rects'] or c['blur'] == 0: m += k; continue
            one = np.zeros_like(m)
            for r in c['rects']:
                p = c['pad'] * 0.55; d = sdf(QX, QY, (r[0] - p - x) * z + CX, (r[1] - p - y) * z + CY, (r[0] + r[2] + p - x) * z + CX, (r[1] + r[3] + p - y) * z + CY, 26 * z); one = np.maximum(one, 1 - smooth(-4, 74, d))
            m += k * one
        return np.minimum(m, 1)
    def render(self, t, zmul=1.0, dx=0.0):
        """One 1920x1080 float picture: backdrop, device, focus blur, tap marks."""
        x, y, z, bl, w = self.camera(t); z *= zmul; S = 2; k = z / self.s * S
        M = np.float32([[k, 0, (CX + dx - (x + self.px) * z) * S + (k - 1) / 2], [0, k, (CY - (y + self.py) * z) * S + (k - 1) / 2]])
        plate = self.plate(t); big = cv2.warpAffine(plate, M, (OW * S, OH * S), flags=cv2.INTER_CUBIC); a = cv2.warpAffine(self.alpha, M, (OW * S, OH * S), flags=cv2.INTER_LINEAR)
        rgb = cv2.resize(big, (OW, OH), interpolation=cv2.INTER_AREA).astype(np.float32); a = cv2.resize(a, (OW, OH), interpolation=cv2.INTER_AREA)
        halo = full(cv2.GaussianBlur(quarter(a), (0, 0), 22))[..., None]; bg = backdrop() * (1 - 0.35 * halo) + halo * np.array([5, 9, 12], np.float32); im = rgb + bg * (1 - a[..., None])
        if bl > 0.01:
            m = self.focus(w, x, y, z)
            if dx: m = np.roll(m, int(dx / Q), 1)
            m = full(m); soft = full(cv2.GaussianBlur(quarter(im), (0, 0), max(0.3, 11 * bl / Q * 1.35))); k2 = ((1 - m) * min(1, bl / 0.18))[..., None]; im = (im * (1 - k2) + soft * k2) * (1 - 0.32 * bl * k2)
        tr = lambda u, v: ((u - x) * z + CX + dx, (v - y) * z + CY)
        for p in self.marks:
            e = (t - p['t']) / 1.5
            if p['kind'] == 'pulse' and 0 <= e < 1: r = p['rect']; x0, y0 = tr(r[0], r[1]); x1, y1 = tr(r[0] + r[2], r[1] + r[3]); g = 2 + 10 * inout(e); ring(im, (x0 - g, y0 - g, x1 + g, y1 + g), 10 * z + g, 2.2, min(1, e * 8) * (1 - e) ** 1.2 * 0.95)
        for p in self.taps:
            e = (t - p['t']) / (0.62 if self.touch else 0.45)
            if 0 <= e < 1:
                u, v = tr(p['x'], p['y']); r = (16 + 34 * (1 - (1 - e) ** 3)) * (1.25 if self.touch else 0.62); ring(im, (u - r, v - r, u + r, v + r), r, 3.0 if self.touch else 2.0, (1 - e) ** 1.4 * (0.95 if self.touch else 0.6), 0.16 if self.touch else 0)
            elif self.touch and -0.14 < e < 0: u, v = tr(p['x'], p['y']); r = 20; ring(im, (u - r, v - r, u + r, v + r), r, 2.5, (1 + e / 0.14) * 0.6, 0.2)
        if not self.touch and self.path: self.pointer(im, t, tr)
        return im
    def pointer(self, im, t, tr):
        P = self.path; first = P[0]; x, y = first[1] + 120, first[2] + 86; al = smooth(first[0] - 0.95, first[0] - 0.6, t)
        for i, (tt, px, py) in enumerate(P):
            lo = first[0] - 0.85 if i == 0 else P[i - 1][0] + 0.10; hi = tt - 0.05; lo = max(lo, hi - 0.75); e = ease((t - lo) / max(0.05, hi - lo)) if t > lo else 0.0
            bow = math.sin(math.pi * e) * 0.06 * math.hypot(px - x, py - y); x, y = x + (px - x) * e, y + (py - y) * e - bow
        last = P[-1][0]; al = float(al) * float(1 - smooth(last + 1.1, last + 1.6, t))
        if al <= 0.01: return
        near = min(abs(t - p[0] - 0.03) for p in P); k = 1 - 0.1 * max(0.0, 1 - near / 0.1); u, v = tr(x, y); paste(im, sprite(), u, v, 0.25 * k, al)

@lru_cache(None)
def sprite():
    """A plain arrow pointer, drawn here (8x), with its soft shadow. Premultiplied BGRA, tip at (64, 64)."""
    pts = np.array([[0, 0], [0, 17.2], [4.1, 13.5], [6.9, 20], [9.8, 18.8], [7.1, 12.5], [12.5, 12.2]], np.float32) * 7.2 + 64; n = 300; white, dark = (np.zeros((n, n), np.float32) for _ in range(2)); q = np.round(pts * 16).astype(np.int32)
    cv2.fillPoly(white, [q], 1.0, cv2.LINE_AA, 4); cv2.fillPoly(dark, [q], 1.0, cv2.LINE_AA, 4); cv2.polylines(dark, [q], True, 1.0, 11, cv2.LINE_AA, 4)
    sh = np.roll(cv2.GaussianBlur(dark, (0, 0), 9), (9, 5), (0, 1)) * 0.5; a = np.maximum(dark, sh * (1 - dark)); out = np.zeros((n, n, 4), np.float32); out[..., 3] = a
    out[..., :3] = white[..., None] * 244 + (dark * (1 - white))[..., None] * 22; return out
def paste(im, sp, u, v, k, al):
    """Draws sprite sp with its (64, 64) point on (u, v)."""
    n = int(sp.shape[0] * k) + 6; x0, y0 = int(math.floor(u - 64 * k)) - 2, int(math.floor(v - 64 * k)) - 2; X0, Y0, X1, Y1 = max(0, x0), max(0, y0), min(OW, x0 + n), min(OH, y0 + n)
    if X1 <= X0 or Y1 <= Y0: return
    s2 = cv2.warpAffine(cv2.GaussianBlur(sp, (0, 0), 0.5 / k * 0.8), np.float32([[k, 0, u - 64 * k - x0], [0, k, v - 64 * k - y0]]), (n, n), flags=cv2.INTER_LINEAR)[Y0 - y0:Y1 - y0, X0 - x0:X1 - x0] * al; r = im[Y0:Y1, X0:X1]; r *= 1 - s2[..., 3:]; r += s2[..., :3]
def ring(im, b, r, width, al, fill=0.0):
    if al <= 0.004: return
    g = 26; x0, y0, x1, y1 = max(0, int(b[0]) - g), max(0, int(b[1]) - g), min(OW, int(b[2]) + g), min(OH, int(b[3]) + g)
    if x1 <= x0 or y1 <= y0: return
    d = sdf(XX[y0:y1, x0:x1], YY[y0:y1, x0:x1], *b, r); a = np.clip(width / 2 + 0.5 - np.abs(d), 0, 1) + 0.30 * np.exp(-(d / 7.0) ** 2); a = np.minimum(1, np.maximum(a, fill * (d < 0) * np.clip(-d, 0, 1)))[..., None] * al; p = im[y0:y1, x0:x1]; p *= 1 - a; p += a * GOLD2

# ---------------------------------------------------------------- text layers
@lru_cache(None)
def layer(name):
    im = cv2.imread(os.path.join(W, 'overlays', name + '.png'), cv2.IMREAD_UNCHANGED).astype(np.float32); a = im[..., 3:] / 255; im[..., :3] *= a; im[..., 3] /= 255
    ys = np.where(a[..., 0].max(1) > 0)[0]; xs = np.where(a[..., 0].max(0) > 0)[0]; y0, y1, x0, x1 = max(0, ys[0] - 4), ys[-1] + 5, max(0, xs[0] - 4), xs[-1] + 5
    return im[y0:y1, x0:x1], x0, y0
def caption(im, name, al, dy=0):
    s, x, y = layer(name); h, w = s.shape[:2]; r = im[y:y + h, x:x + w]; h, w = r.shape[:2]; s = s[:h, :w] * al; r *= 1 - s[..., 3:]; r += s[..., :3]
def big(im, name, al, scale=1.0, dy=0.0):
    """A title drawn at double size, placed with sub-pixel scaling around the picture's centre."""
    if al <= 0.003: return
    s, x, y = layer(name); k = scale; cx, cy = OW / 2, 520.0; X, Y = (x / 2 - cx) * scale + cx, (y / 2 - cy) * scale + cy + dy; x0, y0 = int(X) - 2, int(Y) - 2; w, h = int(s.shape[1] * scale / 2) + 6, int(s.shape[0] * scale / 2) + 6
    o = cv2.warpAffine(s, np.float32([[k, 0, (X - x0) * 2], [0, k, (Y - y0) * 2]]), (w * 2, h * 2), flags=cv2.INTER_LINEAR); o = cv2.resize(o, (w, h), interpolation=cv2.INTER_AREA) * al; X0, Y0 = max(0, x0), max(0, y0); r = im[Y0:y0 + h, X0:x0 + w]; o = o[Y0 - y0:Y0 - y0 + r.shape[0], X0 - x0:X0 - x0 + r.shape[1]]; r *= 1 - o[..., 3:]; r += o[..., :3]
def hairline(im, k, y, al=1.0, half=430):
    """A thin gold line that draws across from left to right, brightest at its moving end."""
    if k <= 0 or al <= 0: return
    x = XX[0]; x0, x1 = OW / 2 - half, OW / 2 - half + 2 * half * k; a = smooth(x0 - 1, x0 + half * 0.55, x) * (1 - smooth(x1 - (half * 0.55 if k >= 1 else 2), x1 + 1, x)); tip = np.exp(-((x - x1) / 60) ** 2) * (1 - smooth(0.85, 1.0, k))
    yy = np.arange(int(y) - 12, int(y) + 13); v = np.clip(1.1 - np.abs(yy - y), 0, 1)[:, None] + 0.10 * np.exp(-((yy - y) / 5.0) ** 2)[:, None]; m = (np.minimum(1, v * (a + tip)) * al)[..., None]; r = im[yy[0]:yy[-1] + 1]; r *= 1 - m; r += m * (GOLD * (1 - tip[None, :, None]) + np.array([190, 232, 250], np.float32) * tip[None, :, None])

# ---------------------------------------------------------------- scenes
@lru_cache(None)
def clips():
    byscene = {}
    for p in sorted(glob.glob(os.path.join(W, 'clips', '*', 'clip.json'))): c = Clip(p); byscene.setdefault(c.scene, []).append(c)
    for v in byscene.values(): v.sort(key=lambda c: c.t0)
    return byscene
def cue(s, i, x): l = s['lines'][i]; return l['start'] + (l['end'] - l['start']) * x
CUT = 0.20
def scene(n, t, zmul=1.0):
    s = T['scenes'][n - 1]; cs = clips()[n]
    if n == 1:
        im = cs[0].render(t, 1.04 + 0.05 * inout(t / s['dur'])); im = full(cv2.GaussianBlur(quarter(im), (0, 0), 3.4)); k = 0.50 * ease((t - 0.35) / 2.0); centre = 1 - 0.45 * np.exp(-(((XX - 960) / 760) ** 2 + ((YY - 500) / 210) ** 2)); im = backdrop() * (1 - k) + im * (k * centre)[..., None]
        z = zmul * (1 + 0.05 * inout(t / s['dur'])); hairline(im, ease((t - 0.10) / 1.15), 520.0); e = ease((t - 0.45) / 0.9); big(im, 'title', e, z, 14 * (1 - e)); e = ease((t - 1.15) / 0.8); big(im, 'tagline', e, z, -8 * (1 - e)); return im
    i = max(k for k, c in enumerate(cs) if k == 0 or t >= c.t0 - (CUT / 2 if c.fade == 0 else 0)); c = cs[i]; im = None
    if i:
        prev = cs[i - 1]; lo, d = (c.t0, c.fade) if c.fade else (c.t0 - CUT / 2, CUT); k = (t - lo) / d
        if k < 1: k = inout(k); push = 0.03 if c.fade else 0.0; im = blend(prev.render(t, zmul * (1 + push * k)), c.render(t, zmul * (1 - push * (1 - k))), k)
    if im is None: im = c.render(t, zmul)
    if c.label:
        a, b = cue(s, *c.label['from']), cue(s, *c.label['to']); al = ease((t - a) / 0.35) * (1 - ease((t - b + 0.3) / 0.3)); m = [m for m in c.marks if m['kind'] == 'label']
        if al > 0 and m:
            r = m[0]['rect']; x, y, z = c.camera(t)[:3]; z *= zmul; u, v = (r[0] + r[2] - x) * z + CX + 26, (r[1] + r[3] / 2 - y) * z + CY; sp, lx, ly = layer('label'); l = 54 * ease((t - a) / 0.5); line = np.clip(1.1 - np.abs(YY[int(v) - 3:int(v) + 4, int(u):int(u) + 60] - v), 0, 1) * np.clip(u + l - XX[int(v) - 3:int(v) + 4, int(u):int(u) + 60], 0, 1); p = im[int(v) - 3:int(v) + 4, int(u):int(u) + 60]; q = (line * al)[..., None]; p *= 1 - q; p += q * GOLD
            M = np.float32([[1, 0, u + 70 - (40 - lx) % 1 - (40 - lx)], [0, 1, v - sp.shape[0] / 2]]); x0, y0 = int(M[0, 2]), int(M[1, 2]); M[0, 2] -= x0; M[1, 2] -= y0; h, w = sp.shape[0] + 2, sp.shape[1] + 2; o = cv2.warpAffine(sp, M, (w, h)) * al; p = im[y0:y0 + h, x0:x0 + w]; o = o[:p.shape[0], :p.shape[1]]; p *= 1 - o[..., 3:]; p += o[..., :3]
    if n == len(T['scenes']):
        a = s['lines'][-1]['start'] - 0.05; k = ease((t - a) / 0.75)
        if k > 0: u = t - a; im = im * (1 - k) + backdrop() * k; z = 1 + 0.03 * inout(u / max(1, s['dur'] - a)); hairline(im, ease((u - 0.25) / 0.9), 520.0); e = ease((u - 0.35) / 0.75); big(im, 'title', e, z, 12 * (1 - e)); e = ease((u - 0.75) / 0.7); big(im, 'endline', e, z, -8 * (1 - e))
    return im

def shift(im, dx):
    dx = int(round(dx)); o = np.zeros_like(im)
    if abs(dx) < OW:
        if dx >= 0: o[:, dx:] = im[:, :OW - dx]
        else: o[:, :dx] = im[:, -dx:]
    return o
def transition(kind, n, ta, tb, k):
    """k runs 0..1 over the overlap; n is the scene that ends, n + 1 the one that begins."""
    e = inout(k)
    if kind == 'whip':
        e = ease(k); pos = e * (OW + 120); v = (ease(k + 0.5 / (OVER * FPS)) - ease(k - 0.5 / (OVER * FPS))) * OW; a, b = scene(n, ta), scene(n + 1, tb); im = shift(a, -pos) + shift(b, OW + 120 - pos); gap = (XX[0] >= OW - pos) & (XX[0] < OW + 120 - pos); im[:, gap] = backdrop()[:, gap]; b = int(abs(v) * 0.9) | 1
        return cv2.blur(cv2.blur(im, (b, 1)), (max(1, b // 3) | 1, 1)) if b > 2 else im
    z = (1 + 0.05 * e, 0.965 + 0.035 * e) if kind in ('dissolve', 'sweep') else (1 + 0.02 * e, 1.0); a, b = scene(n, ta, z[0]), scene(n + 1, tb, z[1])
    if kind == 'hairline':
        x = -40 + (OW + 80) * e; m = np.clip(x - XX + 0.5, 0, 1)[..., None]; im = a * (1 - m) + b * m; d = np.abs(XX - x); g = (np.clip(1.6 - d, 0, 1) + 0.28 * np.exp(-(d / 16) ** 2) + 0.10 * np.exp(-(d / 70) ** 2))[..., None]; return im * (1 - np.minimum(1, g)) + np.minimum(1, g) * GOLD2
    if kind == 'sweep':
        x = -500 + (OW + 1000) * e - (XX + 0.45 * (YY - OH / 2)); m = smooth(-260, 260, x)[..., None]; light = np.exp(-(x / 210) ** 2)[..., None] * math.sin(math.pi * k) ** 0.6; return a * (1 - m) + b * m + light * np.array([24, 42, 54], np.float32)
    return blend(a, b, e)

# ---------------------------------------------------------------- grade and captions
@lru_cache(None)
def grade():
    v = np.arange(256, dtype=np.float32) / 255; sh, hi = (1 - v) ** 3 * np.minimum(1, v * 9), v ** 1.4 * (1.12 - v); teal = np.stack([0.016 * sh - 0.050 * hi, 0.010 * sh + 0.002 * hi, -0.014 * sh + 0.042 * hi], 1); lut = np.clip((v[:, None] + teal), 0, 1) ** 0.93 * 1.06; lut = np.clip(lut - 0.06 * lut ** 6, 0, 1) * 255; vig = 1 - 0.34 * smooth(0.62, 1.28, np.hypot((XX - OW / 2) / (OW / 2), (YY - OH / 2) / (OH / 2) * 0.92)); rng = np.random.default_rng(7); g = [cv2.GaussianBlur(rng.standard_normal((OH, OW), np.float32), (0, 0), 0.55) for _ in range(6)]; g = [x / x.std() for x in g]
    return lut, vig[..., None], g
def frame(f, captions=True):
    t = f / FPS; S = T['scenes']; n = max(s['n'] for s in S if t >= s['start'] - 1e-6); s = S[n - 1]; k = (t - s['start']) / OVER
    im = transition(C['transitions'][n - 2], n - 1, t - S[n - 2]['start'], t - s['start'], k) if n > 1 and k < 1 else scene(n, t - s['start'])
    lut, vig, grain = grade(); i = np.clip(im, 0, 254.99); a = i.astype(np.uint8); fr = i - a; im = np.empty_like(i)
    for c in range(3): L = lut[:, c]; im[..., c] = L[a[..., c]] + fr[..., c] * (L[np.minimum(255, a[..., c].astype(np.int16) + 1)] - L[a[..., c]])
    q = quarter(im); b_, g_, r_ = q[..., 0], q[..., 1], q[..., 2]; gold = np.clip((r_ - b_) / (r_ + 1) * 2.2 - 0.7, 0, 1) * np.clip((g_ - 0.55 * r_) / (0.25 * r_ + 1), 0, 1) * np.clip((r_ - 110) / 90, 0, 1)   # bloom on gold only
    im += full(cv2.GaussianBlur(q * gold[..., None], (0, 0), 7)) * 0.30; im *= vig
    if captions:
        hold = 0.0
        for s in S:
            for i, l in enumerate(s['lines']):
                u = t - s['start']; F = C['captionFade']; al = min(1, max(0, (u - l['start']) / F + 1 / (F * FPS))) * min(1, max(0, (l['end'] - u) / F)); hold = max(hold, float(smooth(l['start'] - 0.35, l['start'] + 0.05, u) * (1 - smooth(l['end'], l['end'] + 0.4, u))))
                if al > 0: todo = (f'cap-{s["n"]}-{i}', al)
        if hold > 0: im *= 1 - (0.84 * hold * smooth(800, 1000, YY[:, :1]))[..., None]        # a soft floor of shade under the words, no box
    lum = im.mean(2, keepdims=True) / 255; g = np.roll(grain[f % 6], ((f * 173) % OH, (f * 331) % OW), (0, 1))[..., None]; im += g * (255 * 0.03 * 0.42) * (0.55 + 0.9 * np.sqrt(np.clip(lum, 0, 1)) * (1 - 0.6 * lum))
    if captions and hold > 0 and 'todo' in locals(): caption(im, *todo)
    return np.clip(im, 0, 255)

def i420(im):
    b, g, r = im[..., 0], im[..., 1], im[..., 2]; y = 0.2126 * r + 0.7152 * g + 0.0722 * b; half = lambda p: cv2.resize(p, (OW // 2, OH // 2), interpolation=cv2.INTER_AREA); u, v = half((b - y) / 1.8556), half((r - y) / 1.5748)
    return b''.join(np.round(p).astype(np.uint8).tobytes() for p in (16 + y * 219 / 255, 128 + u * 224 / 255, 128 + v * 224 / 255))
def init(): cv2.setNumThreads(1)
def work(fs): return [i420(frame(f)) for f in fs]
def still(a): d, t = a; f = int(round(t * FPS)); p = os.path.join(d, f'still-{t:06.2f}.png'); cv2.imwrite(p, frame(f).astype(np.uint8)); return p

def main():
    a = sys.argv[1:]; N = int(round(T['total'] * FPS)); jobs = int(os.environ.get('JOBS', os.cpu_count() or 4))
    if a[0] == '--poster': cv2.imwrite(a[1], np.round(frame(int(round((T['scenes'][0]['dur'] - 1.2) * FPS)), False)).astype(np.uint8)); return
    with Pool(jobs, init) as pool:
        if a[0] == '--stills': os.makedirs(a[1], exist_ok=True); pool.map(still, [(a[1], float(t)) for t in a[2:]], 1); return
        ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', f'{OW}x{OH}', '-r', str(FPS), '-i', '-', '-an', '-c:v', 'libx264', '-preset', C['preset'], '-crf', str(C['crf']), '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-g', str(FPS * 2), '-movflags', '+faststart', a[1]], stdin=subprocess.PIPE)
        done = 0
        for chunk in pool.imap(work, [range(i, min(N, i + 10)) for i in range(0, N, 10)]):
            for b in chunk: ff.stdin.write(b)
            done += len(chunk)
            if done % 300 < 10: print(f'  {done}/{N} frames', flush=True)
        ff.stdin.close()
        if ff.wait(): sys.exit('ffmpeg failed')
if __name__ == '__main__': main()
