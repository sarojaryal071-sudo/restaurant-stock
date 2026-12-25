#!/usr/bin/env python3
"""Copies the landing screenshots used by frontend/index.html from docs/landing/screenshots/web into frontend/lp/img
(2x = the original file, 1x = a half-width copy). The sources are never edited; crops are done in CSS.
Re-run after replacing a screenshot with the same filename:  python3 tools/landing-images.py"""
import shutil, pathlib
from PIL import Image
root = pathlib.Path(__file__).resolve().parent.parent
src = root / 'docs/landing/screenshots/web'; dst = root / 'frontend/lp/img'; dst.mkdir(parents=True, exist_ok=True)
for name in ['01-counting-list-phone-dark', '03-sales-import-matching-desktop-dark', '04-sales-overview-desktop-dark', '06-recipes-list-desktop-dark']:
    shutil.copyfile(src / f'{name}.webp', dst / f'{name}.webp')
    im = Image.open(src / f'{name}.webp'); w, h = im.size
    im.resize((w // 2, round(h / 2)), Image.LANCZOS).save(dst / f'{name}-1x.webp', 'WEBP', quality=84, method=6)
    print(name, (w, h), '->', (w // 2, round(h / 2)))
