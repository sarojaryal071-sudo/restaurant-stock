# Walkthrough video

Builds the Stock Counter walkthrough film (1920x1080, 30 fps, H.264 and AAC, burned-in captions, `.srt`, poster) from seven voice files and the real app running on demo data.

## Build it

You need Node 20+, Python 3.10+, ffmpeg with libx264, Postgres 14+ programs, and Playwright with Chromium. Put the voice in `tools/walkthrough-video/audio/scene-1.mp3` to `scene-7.mp3` (ignored by git), then:

```bash
tools/walkthrough-video/render.sh
```

The film, captions, poster, contact sheet and sound stems land in `tools/walkthrough-video/work/out/` (also ignored by git).

The finished poster (1920x1080) is kept in git as [`stock-counter-poster.png`](stock-counter-poster.png). A rebuild writes its own copy to `work/out/` and does not change this one.

## Add music

```bash
tools/walkthrough-video/render.sh --music path/to/track.mp3 --music-gain -20
```

The track is levelled first, so `--music-gain` means the same for every track: dB relative to the voice level. It fades in and out, loops with a cross-fade if it is short, dips under speech, and the film is brought back to -16 LUFS. The picture is reused, so this takes seconds. Run it again with another gain or track as often as you like.

| Command | What it does |
| --- | --- |
| `render.sh` | everything from scratch |
| `render.sh --music FILE --music-gain DB` | new mix with music (rebuilds the picture only if something changed) |
| `render.sh --sound` | new mix without music |
| `render.sh --picture` | picture and sound from the clips already recorded |

## Change the voice or the words

Replace the files in `audio/`, and edit `voiceover.json` if the words changed. Every length, caption, tap and camera move is worked out from the recordings again. Each scene lasts its voice plus 0.5 s before and 0.7 s after; scenes overlap by 0.6 s (`config.json`). `endHold` keeps the last title card up longer.

## How it works

1. `timeline.js` measures the voice files and writes the timeline and the `.srt`. Captions are spread by sentence length, then moved to the real pause in the recording when there is one within 0.9 s.
2. `stack.js` starts a throwaway Postgres (own folder, port 55432, this machine only) and `seed.js` and `prepare.js` fill it with the demo bar. It never reads a `DATABASE_URL` from the environment and is deleted at the end.
3. `record.js` films the clips in `clips.js`. The page clock moves 1/30 s per frame, so a slow machine never drops a frame. Requests to any other host are blocked, and it stops if a banned name, an error text or the light theme appears.
4. `overlays.js` draws captions and titles with the app's fonts.
5. `compose.py` adds devices, camera, focus, transitions and grade, and encodes once. Check single frames first with `work/venv/bin/python compose.py --stills DIR 12.5 30`.
6. `audio.py` makes every effect and mixes. Stems `voice.wav`, `sfx.wav` (and `music.wav`) add up to `mix.wav`.
7. `check.py` measures the result and fails the build if something is off.

What differs from the plain app while filming: two emoji pictograms in the import badges are left out, a bitters with a brand-like name is called "Aromatic bitters", scrollbars and the text cursor are hidden.
