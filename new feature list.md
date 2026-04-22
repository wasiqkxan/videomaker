# SnapReel — Product Roadmap & Architecture Reference

---

## Current Architecture

### Stack (fixed — no framework migration)
| Layer | Technology |
|---|---|
| Desktop shell | Electron 32 |
| Canvas / rendering | Fabric.js 5.3 |
| Entrance animations | GSAP 3.12 |
| Audio playback | Web Audio API (BufferSourceNode + GainNode) |
| Video export | FFmpeg (spawned as child process via ffmpeg-static) |
| Language | Vanilla JS — ES Modules (no React / Vue) |
| IPC | Electron contextBridge + ipcMain/ipcRenderer |
| State management | Custom EventEmitter bus (pub/sub, no Redux) |

### Process Map
```
Electron Main Process
  ├── main.js              — app lifecycle, BrowserWindow
  ├── preload.js           — contextBridge (IPC surface)
  ├── src/ipc.js           — all ipcMain.handle() handlers
  └── src/exporter.js      — FFmpeg spawn + stdin frame pipe

Renderer Process (browser context)
  ├── js/app.js            — bootstrap, toolbar, keyboard shortcuts, playback loop
  ├── js/state.js          — State object + EventEmitter bus + all mutations
  ├── js/canvas-manager.js — Fabric.js canvas, video registry, filters, split handler
  ├── js/timeline.js       — ruler, tracks, clip drag/resize/split, waveform draw
  ├── js/assets-panel.js   — file import dialog, thumbnail generation
  ├── js/properties-panel.js — object props, filters, transitions, audio clip props
  ├── js/animator.js       — GSAP entrance tweens + deterministic applyFrameState()
  ├── js/audio-engine.js   — Web Audio decode, playback schedule, volume/fade
  └── js/export-engine.js  — frame-capture loop → IPC → FFmpeg stdin
```

### Key Data Flow
```
User imports file
  → assets-panel → addAsset() → State.assets
  → addToProject() → addClip() → State.tracks
  → canvas-manager.addVideo/addImage() → Fabric canvas
  → audio-engine (bus: audio:load) → AudioBuffer decoded

Playback (Space / ▶)
  → app.js startPlay() → CM.startPlayback() + AudioEngine.startPlayback()
  → RAF loop: setPlayhead(t) → bus: playhead:changed
  → canvas-manager syncToPlayhead() (video seeks)
  → animator triggerEntrance() (GSAP tweens per clip)

Export
  → export-engine.js run()
  → Animator.captureOriginals() once
  → per frame: applyFrameState(t) + seekVideosToFrame(t) + exportFrame() JPEG
  → IPC: sendExportFrame(base64) → main → FFmpeg stdin.write(buf)
  → IPC: finalizeExport() → FFmpeg stdin.end() → mp4 written
```

### State Shape
```js
State = {
  project: { name, resolution:{w,h}, fps, duration, background },
  assets:  [{ id, name, type:'image'|'video'|'audio', path, src, dataUrl, thumbnail }],
  tracks:  [{ id, type:'video'|'audio'|'overlay', label, clips:[...] }],
  playhead, isPlaying,
  selectedClipId, selectedObjectId,
  canvasObjects: { [clipId]: fabricObject }
}

Clip shape: {
  id, assetId, name,
  startTime, duration,
  videoOffset,          // in-point into source (for split clips)
  volume, fadeIn, fadeOut,  // audio clips
}

Canvas object custom props:
  _clipId, _type,
  _anim, _animDur,          // entrance animation
  _transIn, _transInDur,    // transition in
  _transOut, _transOutDur,  // transition out
```

---

## Phase 0 — Foundation

| Feature | Status | Notes |
|---|---|---|
| Electron shell | ✅ Done | v32.3.3 |
| FFmpeg rendering | ✅ Done | ffmpeg-static bundled, stdin frame pipe |
| Timeline data model | ✅ Done | JSON State, 3 default tracks |
| Media asset manager | ✅ Done | local file:// URLs, base64 for images |
| Modular architecture | ✅ Done | ES modules, bus events, no circular deps |
| React / Vue | ⛔ Skipped | Staying vanilla JS — intentional decision |
| **Undo / redo** | ✅ Done | Snapshot-based, 50-step history, Ctrl+Z/Y |
| **Project save / load** | ✅ Done | Manual Save/Open (Ctrl+S/O) + auto-save on close, auto-load on open |
| Background render queue | ✅ Done | Export minimizable to status bar; canvas locked during export; yield every 2 frames |
| File caching | ❌ Missing | Videos re-decoded on each import |

---

## Phase 1 — MVP

### Editing Core
| Feature | Status | Notes |
|---|---|---|
| Multi-track timeline | ✅ Done | Video, Audio, Overlays tracks |
| Clip drag on timeline | ✅ Done | Drag to reposition |
| Clip resize handle | ✅ Done | Drag right edge |
| **Clip split at playhead** | ✅ Done | S key + ✂ Split button; video/audio/image all handled |
| Clip delete | ✅ Done | Delete/Backspace key |
| Canvas object select/move | ✅ Done | Fabric.js handles + drag |
| Clip trim (in-point) | ✅ Done | Left-edge drag handle; adjusts startTime + videoOffset in lock-step |
| Clip trim (out-point) | ✅ Done | Right-edge resize handle (existing) |
| Speed control | ✅ Done | clip.speed slider (0.1×–4×); live playbackRate + export seek adjusted; speed badge on timeline clips |

### Text & Captions
| Feature | Status | Notes |
|---|---|---|
| Text layers (Textbox) | ✅ Done | Double-click canvas to add |
| Font family picker | ✅ Done | 8 system fonts |
| Font size | ✅ Done | |
| Text alignment | ✅ Done | L / C / R / Justify |
| Fill color | ✅ Done | Color picker |
| Stroke | ✅ Done | Color + width |
| Shadow | ✅ Done | Blur + color |
| Bold / italic | ✅ Done | B/I toggle buttons in Properties panel, persists through undo/save |
| Auto-captions (speech-to-text) | ✅ Done | OpenAI Whisper API (IPC) + SRT import + manual entry; text overlays auto-placed |

### Shapes & Objects
| Feature | Status | Notes |
|---|---|---|
| Rectangle | ✅ Done | With fill, stroke, rounded corners |
| Circle | ✅ Done | |
| Line | ✅ Done | |
| Image import | ✅ Done | PNG/JPG/WEBP/GIF/SVG |
| Video import | ✅ Done | MP4/WEBM/MOV with thumbnail |
| Object opacity | ✅ Done | Slider in properties panel |
| Object rotation | ✅ Done | Angle input |
| Z-order (layer stacking) | ✅ Done | Bring to Front / Forward / Backward / Back buttons in Properties panel |
| Copy / paste objects | ✅ Done | Ctrl+C / Ctrl+V; clones object + inserts timeline clip |
| Group / ungroup | ✅ Done | fabric.Group groupSelected/ungroupSelected; undo-safe; Group/Ungroup buttons in Properties |

### Effects
| Feature | Status | Notes |
|---|---|---|
| Entrance animations | ✅ Done | 9 types: fade, slide×3, zoom×2, bounce, rotate, flip |
| Animation duration control | ✅ Done | 0.1–2s slider |
| Animation preview button | ✅ Done | Live GSAP preview on canvas |
| **Transition In (fade/slide)** | ✅ Done | Per-object, applied in playback + export |
| **Transition Out (fade/slide)** | ✅ Done | Per-object, applied in playback + export |
| **Brightness filter** | ✅ Done | Fabric.js filter, range −1 to 1 |
| **Contrast filter** | ✅ Done | Fabric.js filter, range −1 to 1 |
| **Saturation filter** | ✅ Done | Fabric.js filter, range −1 to 1 |
| Cross-fade between clips | ✅ Done | Auto-fade at adjacent clip boundaries; XFade duration control in timeline bar; live playback crossfade matches export |
| Video transitions (wipe, push, etc.) | ✅ Done | New transIn/Out types: zoom, slide-right, slide-left, wipe-right, wipe-left |
| Preset filters (LUT-style) | ✅ Done | 8 presets: None/Vivid/Matte/Cinematic/B&W/Warm/Cool/Vintage; hue shift slider added |

### Audio
| Feature | Status | Notes |
|---|---|---|
| Audio import (MP3/WAV/OGG/AAC) | ✅ Done | file:// URL, Web Audio decode |
| Audio playback synced to timeline | ✅ Done | BufferSourceNode scheduled to playhead |
| Waveform visualisation | ✅ Done | 200-sample peak waveform drawn in timeline clips |
| **Volume control per clip** | ✅ Done | Slider in properties panel when audio clip selected |
| **Fade in** | ✅ Done | GainNode ramp, stored on clip |
| **Fade out** | ✅ Done | GainNode ramp, stored on clip |
| Audio split | ✅ Done | Shares buffer, independent timing |
| Multi-track audio mixing | ✅ Done | FFmpeg amix + adelay at export |
| Noise reduction | ❌ Missing | |
| Audio trim (in-point) | ✅ Done | Left-edge drag handle on audio clips; audio engine syncs videoOffset + duration on update |

### Canvas & Background
| Feature | Status | Notes |
|---|---|---|
| Solid color background | ✅ Done | Color picker |
| Gradient background | ✅ Done | 4 directions |
| Image background | ✅ Done | |
| Canvas resolution | ✅ Done | Custom + 5 presets |

### Export
| Feature | Status | Notes |
|---|---|---|
| MP4 export via FFmpeg | ✅ Done | JPEG frame pipe → libx264 |
| FPS selection | ✅ Done | 24 / 30 / 60 |
| Quality CRF control | ✅ Done | Range 12–35 |
| 720p / 1080p / 2K | ✅ Done | Driven by project resolution |
| TikTok 9:16 preset | ✅ Done | 1080×1920 |
| YouTube 16:9 preset | ✅ Done | 1920×1080 |
| Audio in export | ✅ Done | adelay per track, amix if multiple |
| Progress bar | ✅ Done | Per-frame IPC progress |
| Export cancel | ✅ Done | Kills FFmpeg process |
| Background export (non-blocking) | ✅ Done | Yields to event loop every 5 frames via setTimeout(0); UI stays responsive during export |

---

## Phase 2 — Retention Features

| Feature | Status | Notes |
|---|---|---|
| Templates system (JSON presets) | ✅ Done | 4 built-in templates with _isSlot metadata for Quick Fill |
| One-click template apply | ✅ Done | Quick Fill dialog pre-fills text slots before loading; direct load if no slots |
| Project → template conversion | ✅ Done | "Save Current Project" in My Templates section; strips video/audio paths, keeps shapes/text/images; localStorage persistence |
| Placeholder-based templates | ✅ Done | _isSlot/_slotLabel on text objects; Quick Fill modal surfaces all slots before apply |
| Beat detection (sync cuts to music) | ❌ Missing | |
| Auto resize (9:16 ↔ 16:9) | ❌ Missing | |
| Magnetic timeline snapping | ✅ Done | Grid snap + clip-to-clip edge snap (0.15s threshold) on drag, resize, and left-trim; purple snap indicator line shows when snapped |
| Clip grouping | ❌ Missing | |
| Project cloud save | ❌ Missing | |

---

## Phase 3 — Advanced Editing

| Feature | Status | Notes |
|---|---|---|
| Multi-track timeline | ✅ Done | 3 default tracks + add more |
| Layer stacking (z-order) | ✅ Done | bringToFront / bringForward / sendBackward / sendToBack via Properties panel |
| Nested clips | ❌ Missing | |
| Keyframe system (position/scale/opacity) | ✅ Done | Per-object keyframes (opacity/X/Y/scaleX/scaleY); timeline diamond markers; linear interpolation; export-safe |
| Color grading (LUT support) | ❌ Missing | |
| Multi-track audio | ✅ Done | Multiple audio tracks in timeline + export |
| Waveform view | ✅ Done | |

---

## Phase 4 — AI Layer

| Feature | Status | Notes |
|---|---|---|
| Auto-captions (speech-to-text) | ❌ Missing | |
| AutoCut (silence detection) | ❌ Missing | |
| Long video → shorts | ❌ Missing | |
| Background removal | ❌ Missing | |
| AI voiceover | ❌ Missing | |
| Script → video | ❌ Missing | |

---

## Phase 5 — Pro Ecosystem

| Feature | Status | Notes |
|---|---|---|
| Plugin system | ❌ Missing | |
| Motion graphics / AE-style presets | ❌ Missing | |
| Collaboration / shared projects | ❌ Missing | |
| Version history | ✅ Done | Named save points (saveVersion/restoreVersion/deleteVersion); History panel in toolbar; unlimited versions beyond 50-step undo |

---

## Next Priority Queue (recommended order)

1. ~~**Keyframe system**~~ ✅ Done
2. ~~**Video transitions (wipe, push, zoom)**~~ ✅ Done
3. ~~**Preset filters (LUT-style)**~~ ✅ Done
4. ~~**Speed control**~~ ✅ Done
5. ~~**Auto-captions**~~ ✅ Done
6. ~~**Group / ungroup canvas objects**~~ ✅ Done
7. ~~**Version history**~~ ✅ Done

### Next up (remaining gaps):
1. **AutoCut (silence detection)** — auto-split audio/video at silent gaps
2. **Beat detection** — sync cuts to music beats
3. **Long video → shorts** — AI-powered clip highlight extraction
4. **Background removal** — AI person/object segmentation
5. **AI voiceover** — text-to-speech narration track
6. **Auto resize (9:16 ↔ 16:9)** — reframe canvas with object repositioning
7. **Color grading (LUT support)** — .cube file LUT import
8. **Keyframe curves** — bezier easing editor for keyframe interpolation
9. **Nested clips** — compound clip grouping on timeline

---

## Known Limitations / Technical Debt

| Issue | Impact | Fix |
|---|---|---|
| Electron 32 launch broken on macOS Sequoia | Cannot test on Mac | Electron bug — works on Windows; skip for now |
| Export blocks renderer thread | UI freezes during long exports | Move frame capture to Worker or use OffscreenCanvas |
| ~~Video canvas object not duplicated on split~~ | ✅ Fixed | clip B gets its own fabricImg + videoEl; clip A duration corrected in registry |
| Audio trim in-point not exposed in UI | Can't trim audio start | Add left-drag handle in timeline |
| No input validation on timeline overlap | Clips can stack on same track | Add collision detection or track lanes |
| ffmpeg must be on PATH as fallback | Export fails if ffmpeg-static missing | Already bundled via ffmpeg-static ✅ |
