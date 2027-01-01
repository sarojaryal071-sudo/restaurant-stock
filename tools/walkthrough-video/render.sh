#!/usr/bin/env bash
# Builds the whole walkthrough video from the seven voice files.
#   tools/walkthrough-video/render.sh                                        everything, from scratch
#   tools/walkthrough-video/render.sh --music path/to/track.mp3 --music-gain -20   adds music to the finished film (sound only, the picture is not encoded again)
#   tools/walkthrough-video/render.sh --sound                                new sound mix only, without music
#   tools/walkthrough-video/render.sh --picture                              picture and sound from the clips already recorded
set -euo pipefail
START="$PWD"; cd "$(dirname "${BASH_SOURCE[0]}")"
MODE=all; MUSIC=(); KEEP=0
while [ $# -gt 0 ]; do case "$1" in
  --music) [ -n "${2:-}" ] || { echo "--music needs a file"; exit 2; }; f="$2"; [ "${f#/}" != "$f" ] || f="$START/$f"; [ -f "$f" ] || { echo "No such file: $f"; exit 2; }; MUSIC+=(--music "$f"); shift 2;;
  --music-gain) [ -n "${2:-}" ] || { echo "--music-gain needs a number of dB"; exit 2; }; MUSIC+=("--music-gain=$2"); shift 2;;
  --sound) MODE=sound; shift;; --picture) MODE=picture; shift;; --keep-stack) KEEP=1; shift;;
  -h|--help) sed -n '2,6p' "$0" | cut -c3-; exit 0;; *) echo "Unknown option: $1"; exit 2;; esac; done
OUT=work/out; mkdir -p "$OUT"; VIDEO="$OUT/stock-counter-walkthrough.mp4"
say() { printf '\n== %s\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "Missing: $1 ($2)"; exit 1; }; }
need node "Node 20 or newer"; need ffmpeg "with libx264"; need ffprobe "part of ffmpeg"; need python3 "3.10 or newer"
for i in 1 2 3 4 5 6 7; do [ -s "audio/scene-$i.mp3" ] || { echo "Missing voice file: tools/walkthrough-video/audio/scene-$i.mp3"; exit 1; }; done

say "Tools"
if [ ! -x work/venv/bin/python ]; then python3 -m venv work/venv; fi
work/venv/bin/python -c 'import cv2, numpy, scipy' 2>/dev/null || work/venv/bin/pip install -q -r requirements.txt
PY=work/venv/bin/python

say "Timeline from the voice files"
# Music alone never needs a new picture, unless the voice files changed since the picture was made.
node timeline.js
SIG=$(cat work/timeline.json config.json voiceover.json clips.js compose.py overlays.js record.js | sed '/"audio":/d' | sha256sum | cut -d' ' -f1)
if [ "$MODE" = all ] && [ ${#MUSIC[@]} -gt 0 ] && [ -s "$OUT/picture.mp4" ] && [ "$(cat "$OUT/picture.sig" 2>/dev/null)" = "$SIG" ]; then MODE=sound; fi
if [ "$MODE" = sound ] && [ ! -s "$OUT/picture.mp4" ]; then echo "There is no finished picture yet: run render.sh once without options."; exit 1; fi

if [ "$MODE" = all ]; then
  say "Throwaway database with the demo bar (local only)"
  trap '[ "$KEEP" = 1 ] || node stack.js down' EXIT
  node stack.js up
  say "Recording the app, frame by frame"; node record.js
fi
if [ "$MODE" != sound ]; then
  say "Text layers"; node overlays.js
  say "Picture (one encode)"; $PY compose.py --video "$OUT/picture.part.mp4"; mv "$OUT/picture.part.mp4" "$OUT/picture.mp4"; echo "$SIG" > "$OUT/picture.sig"
  $PY compose.py --poster "$OUT/stock-counter-poster.png"
fi
say "Sound"; $PY audio.py "${MUSIC[@]}"
ffmpeg -v error -y -i "$OUT/picture.mp4" -i "$OUT/mix.wav" -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -ar 48000 -movflags +faststart -metadata title="Stock Counter" "$VIDEO"
cp work/captions.srt "$OUT/stock-counter-walkthrough.srt"
say "Checks"; $PY check.py
say "Done: tools/walkthrough-video/$VIDEO"
