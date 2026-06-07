# 🎧 DJ Mixer Virtual

Web-based DJ mixer with 2 decks, crossfader, EQ, jog wheels, and BPM sync. Inspired by VirtualDJ.

## Features

- **2 Decks (A & B)** — independent playback with full mixer control
- **Jog wheels** — click + drag to scratch, auto-spin when playing
- **Crossfader** — equal-power curve, smooth A↔B transition
- **3-band EQ per deck** — HI / MID / LO knobs (±24dB) + GAIN
- **Tempo slider** — ±50% per deck (changes rate, not pitch via resampling)
- **BPM Sync** — auto-adjusts Deck B tempo to match Deck A (auto-detects BPM)
- **Waveform display** — real-time peak visualization per deck
- **VU meters** — per-deck + master
- **Mute + Headphone cue** buttons per channel
- **Cue points** — jump back to start instantly
- **Load audio**:
  - 📁 Local file (MP3, WAV, OGG, M4A) — from PC or mobile
  - 🔗 YouTube URL — fetches metadata (title, thumbnail) via noembed.com
- **Drag & drop** audio files anywhere
- **Keyboard shortcuts**:
  - `A` / `B` — Play/Pause deck A/B
  - `Q` / `W` — Cue A/B
  - `1` / `2` — Sync A/B to opposite deck
  - `Space` — Play/Pause both
  - `X` — Toggle crossfader A↔B

## YouTube audio

The browser can't extract audio from YouTube directly (CORS + ToS). The 🔗 YouTube button shows the title/thumbnail and gives you the `yt-dlp` command to download the audio:

```bash
yt-dlp -x --audio-format mp3 "https://www.youtube.com/watch?v=..."
```

Then drop the .mp3 into the 📁 Archivo button.

## Tech

- Pure Web Audio API (AudioBuffer, BiquadFilter, OfflineAudioContext)
- Zero dependencies, ~26KB of JS
- BPM detection via energy-onset analysis (offline render)
- Responsive layout (desktop + tablet)
