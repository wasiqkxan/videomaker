# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**SnapReel** — an Electron-based desktop video editor. All code lives under `snapreel/`. No React/Vue; pure vanilla JS ES modules + custom pub/sub state bus.

## Commands

```bash
cd snapreel

npm run dev        # Dev mode — opens DevTools automatically
npm start          # Production mode
npm run build:mac  # Package macOS DMG
npm run build:win  # Package Windows NSIS
npm run build      # All platforms
```

**AI pipeline setup** (one-time, required for avatar/bg-removal features):
```bash
cd snapreel/src/ai_pipeline
./setup.sh   # macOS/Linux — creates venv, installs torch/edge-tts/sadtalker deps
```

## Architecture

### Process Boundary

```
Main Process (Node.js)
  main.js          — BrowserWindow creation, lifecycle
  preload.js       — contextBridge: exposes window.electronAPI (~54 methods)
  src/ipc.js       — all ipcMain.handle() / ipcMain.on() handlers
  src/exporter.js  — spawns FFmpeg, pipes JPEG frames to stdin
  src/ai-pipeline.js — spawns Python venv for avatar / bg removal

Renderer Process (browser context, no Node access)
  js/app.js            — bootstrap, keyboard shortcuts, RAF playback loop, export modal
  js/state.js          — single State object + EventEmitter bus + all mutation functions
  js/canvas-manager.js — Fabric.js canvas, video element registry, filter application
  js/timeline.js       — clip drag/resize/split, magnetic snap, waveform drawing
  js/properties-panel.js — filter controls, transitions, keyframe editing
  js/audio-engine.js   — Web Audio API: decode, schedule, GainNode volume/fades
  js/export-engine.js  — frame capture loop → IPC → FFmpeg stdin
  js/animator.js       — GSAP entrance tweens + deterministic applyFrameState() for export
```

### State & Event Flow

**All state mutations go through `state.js`**. Modules never mutate `State` directly.

```js
// state.js pattern
export const State = { project, assets, tracks, playhead, isPlaying, ... }
export const bus = new EventEmitter()

export function addClip(trackId, clip) {
  track.clips.push(clip)
  bus.emit('tracks:changed', State.tracks)
}

// Consumers (canvas-manager, timeline, etc.) listen:
bus.on('tracks:changed', (tracks) => { /* re-render */ })
```

**No circular dependencies by design** — mutations flow one direction: `mutation fn → bus event → UI listeners`.

### State Shape

```js
State = {
  project: { name, resolution: {w, h}, fps, duration, background },
  assets:  [{ id, name, type: 'image'|'video'|'audio', path, src, dataUrl, thumbnail }],
  tracks:  [{ id, type: 'video'|'audio'|'overlay', label, clips: [...] }],
  playhead, isPlaying,
  selectedClipId, selectedObjectId,
  canvasObjects: { [clipId]: fabricObject }
}

// Clip shape
{ id, assetId, name, startTime, duration,
  videoOffset,          // in-point into source (for split clips)
  volume, fadeIn, fadeOut, speed }

// Canvas object custom props (Fabric object extensions)
{ _clipId, _type, _anim, _animDur, _transIn, _transInDur, _transOut, _transOutDur }
```

### Export Pipeline

1. `export-engine.js` starts a RAF loop, calls `canvas.toDataURL('image/jpeg')` each frame
2. Sends base64 frame via `electronAPI.sendExportFrame(base64)` → IPC
3. `src/exporter.js` writes raw JPEG bytes to FFmpeg stdin
4. On completion, `electronAPI.finalizeExport()` closes stdin → FFmpeg muxes MP4
5. Progress reported back via `export:progress` IPC events
6. Canvas uses half-resolution during playback preview, full resolution during export

### IPC Surface (preload.js → ipc.js)

Key channel groups:
- **File I/O**: `dialog:openFiles`, `file:read`, `file:write`
- **Export**: `export:startFFmpeg`, `export:frame`, `export:finalize`
- **AI avatar**: `ai:generateAvatar`, `ai:listVoices`, `ai:checkReady`
- **Background removal**: `ai:removeBackground`
- **Captions**: `captions:transcribe` (calls OpenAI Whisper API), `captions:parseSRT`
- **Shorts**: `shorts:detectScenes` (FFmpeg scdet filter)

### AI Pipeline

`src/ai-pipeline.js` spawns a Python subprocess from the venv created by `setup.sh`. Python modules in `src/ai_pipeline/`:
- `tts.py` — Edge-TTS voice synthesis
- `sadtalker.py` — SadTalker lip-sync model
- `bg_remove.py` — background removal model
- `captions.py` — SRT processing

Progress events flow back via stdout JSON lines → IPC → renderer.

## Key Patterns

- **No direct DOM manipulation** in canvas/timeline — always mutate state, let listeners update UI
- `animator.js` has two modes: GSAP tweens for live preview, deterministic `applyFrameState(t)` for export (no animation callbacks)
- `video-cache.js` maintains an LRU cache of `HTMLVideoElement` — don't create new elements per frame
- Undo/redo uses snapshot-based history (50 steps) in `state.js`; `State.history[]` array
- Feature reference and planned work: `snapreel/new feature list.md`
