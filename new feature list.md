# SnapReel — Master Feature Reference

---

## Architecture Reference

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
  ├── src/exporter.js      — FFmpeg spawn + stdin frame pipe
  └── src/ai-pipeline.js   — spawns Python sidecar (avatar + bg removal)

Renderer Process (browser context)
  ├── js/app.js            — bootstrap, toolbar, keyboard shortcuts, playback loop
  ├── js/state.js          — State object + EventEmitter bus + all mutations
  ├── js/canvas-manager.js — Fabric.js canvas, video registry, filters, split handler
  ├── js/timeline.js       — ruler, tracks, clip drag/resize/split, waveform draw
  ├── js/assets-panel.js   — file import dialog, thumbnail generation, tabs, sort, multi-select
  ├── js/properties-panel.js — object props, filters, transitions, audio clip props
  ├── js/animator.js       — GSAP entrance tweens + deterministic applyFrameState()
  ├── js/audio-engine.js   — Web Audio decode, playback schedule, volume/fade
  ├── js/export-engine.js  — frame-capture loop → Worker → IPC → FFmpeg stdin
  ├── js/export-worker.js  — OffscreenCanvas JPEG encoder (dedicated Worker thread)
  ├── js/undo-manager.js   — snapshot undo/redo + named version history
  ├── js/keyframe-manager.js — per-property keyframes + bezier/spring/bounce easing
  ├── js/effect-stack.js   — ordered multi-effect stack per object (blur/vignette/LUT…)
  ├── js/video-cache.js    — LRU pool of HTMLVideoElement (max 4 idle per src)
  ├── js/audio-analysis.js — silence detection + spectral-flux beat detection
  ├── js/talking-scene.js  — Talking Scene setup wizard + speaker/caption orchestration
  ├── js/talking-templates.js — layout presets (speaker-left/right) + caption styles
  ├── js/caption-engine.js — dynamic caption rendering (temporary Fabric.js Textbox)
  ├── js/ai-avatar.js      — AI Avatar UI wizard (TTS → lip-sync → captions)
  ├── js/shorts-detector.js — highlight extraction (scene + audio energy scoring)
  └── js/bg-remove.js      — AI background removal UI

Python Sidecar (src/ai_pipeline/)
  ├── ai_pipeline.py       — orchestrator: TTS → lip-sync → Whisper
  ├── tts.py               — edge-tts: text → .wav
  ├── lipsync.py           — Wav2Lip: avatar + .wav → synced .mp4
  ├── sadtalker.py         — SadTalker: head-motion avatar (v2 engine)
  ├── bg_remove.py         — rembg/U2Net: background removal for image/video
  └── captions.py          — Whisper: .wav → .srt
```

### State Shape
```js
State = {
  project: { name, resolution: { width, height }, fps, duration, background },
  assets:  [{ id, name, type:'image'|'video'|'audio', path, src, dataUrl, thumbnail }],
  tracks:  [{ id, type:'video'|'audio'|'overlay', label, clips:[...] }],
  playhead, isPlaying,
  selectedClipId, selectedObjectId,
  canvasObjects: { [clipId]: fabricObject },
  talkingScene: { enabled, layout, speakerClipId, captionTrackId }
}

Clip shape: {
  id, assetId, name,
  startTime, duration,
  videoOffset,               // in-point into source (for split clips)
  volume, fadeIn, fadeOut,   // audio clips
  speed,                     // playback rate (0.1×–4×)
  role,                      // 'speaker' | 'caption' (Talking Scene)
}

Canvas object custom props:
  _clipId, _type,
  _anim, _animDur,           // entrance animation
  _transIn, _transInDur,     // transition in
  _transOut, _transOutDur,   // transition out
  _effectStack,              // ordered array of { id, type, params }
```

---

## ✅ Completed Features

### Foundation
| Feature | Notes |
|---|---|
| Electron shell | v32.3.3 |
| FFmpeg rendering | ffmpeg-static bundled, stdin frame pipe |
| Timeline data model | JSON State, 3 default tracks |
| Media asset manager | local file:// URLs, base64 for images |
| Modular architecture | ES modules, bus events, no circular deps |
| Undo / redo | Snapshot-based, 50-step history, Ctrl+Z/Y — `undo-manager.js` |
| Project save / load | Manual Save/Open (Ctrl+S/O) + auto-save on close, auto-load on open |
| Background export queue | Export minimizable to status bar; canvas locked during export |
| Background processing queue | OffscreenCanvas Worker (`export-worker.js`) encodes JPEG off main thread; ImageBitmap zero-copy transfer; MessageChannel yield per frame |
| Version history | Named save points; History panel; unlimited versions beyond 50-step undo |

### Timeline & Editing
| Feature | Notes |
|---|---|
| Multi-track timeline | Video, Audio, Overlays tracks + add more |
| Clip drag & reposition | Drag to move on timeline |
| Clip resize (out-point) | Right-edge drag handle |
| Clip trim (in-point) | Left-edge drag handle; adjusts startTime + videoOffset in lock-step |
| Clip split at playhead | S key + ✂ button; video/audio/image all handled |
| Clip delete | Delete/Backspace key |
| Speed control | clip.speed slider (0.1×–4×); live playbackRate + export seek adjusted |
| Ripple editing mode | Toggle button; moves all subsequent clips when dragging |
| Gap removal | "Remove Gaps" button closes empty spaces on all tracks |
| Track lock / hide | Lock icon prevents edits; eye icon hides clips from canvas |
| Magnetic snapping | Grid snap + clip-to-clip edge snap (0.15s threshold); purple snap indicator |
| Timeline overlap validation | Overlapping clips on same track highlighted in orange |

### Canvas & Objects
| Feature | Notes |
|---|---|
| Canvas object select / move | Fabric.js handles + drag |
| Rectangle | With fill, stroke, rounded corners |
| Circle | |
| Line | |
| Image import | PNG/JPG/WEBP/GIF/SVG |
| Video import | MP4/WEBM/MOV with thumbnail |
| Object opacity | Slider in properties panel |
| Object rotation | Angle input |
| Z-order (layer stacking) | Bring to Front / Forward / Backward / Back |
| Copy / paste objects | Ctrl+C / Ctrl+V; clones object + inserts timeline clip |
| Group / ungroup | fabric.Group; undo-safe; Group/Ungroup buttons in Properties |
| Keyframe system | Per-object keyframes (opacity/X/Y/scaleX/scaleY); timeline diamond markers; linear interpolation; export-safe |
| Keyframe curves | Bezier easing editor — Linear / Ease-In / Ease-Out / Spring / Bounce / Custom cubic-bezier; Newton-Raphson cubic solver — `keyframe-manager.js` |
| Canvas zoom controls | Zoom slider + Fit / Center buttons in canvas overlay |
| Safe zone overlays | TikTok / YouTube / Instagram safe area guides on canvas |
| Auto resize (9:16 ↔ 16:9) | Reframe canvas + intelligently reposition all objects; 4 presets (9:16, 16:9, 1:1, 4:5); `CM.autoResizeObjects()` |
| Video caching | LRU pool of `HTMLVideoElement` (max 4 idle per src); avoids re-decode on import — `video-cache.js` |

### Text & Captions
| Feature | Notes |
|---|---|
| Text layers (Textbox) | Double-click canvas to add |
| Font family picker | 8 system fonts |
| Font size | |
| Text alignment | L / C / R / Justify |
| Fill color | Color picker |
| Stroke | Color + width |
| Shadow | Blur + color |
| Bold / italic | B/I toggle buttons in Properties panel |
| Auto-captions | OpenAI Whisper API (IPC) + SRT import + manual entry; text overlays auto-placed |

### Effects & Filters
| Feature | Notes |
|---|---|
| Entrance animations | 9 types: fade, slide×3, zoom×2, bounce, rotate, flip |
| Animation duration control | 0.1–2s slider |
| Animation preview | Live GSAP preview on canvas |
| Transition in / out | Per-object; types: fade, slide, zoom, wipe (5 variants); applied in playback + export |
| Cross-fade between clips | Auto-fade at adjacent clip boundaries; XFade duration control |
| Brightness / Contrast / Saturation | Fabric.js filters, adjustable range |
| Preset filters (LUT-style) | 8 presets: None/Vivid/Matte/Cinematic/B&W/Warm/Cool/Vintage + hue shift slider |
| Effect stack system | Ordered multi-effect stack per object; additive; serialized in project — `effect-stack.js` |
| Blur (Gaussian) | Fabric.js `Blur` filter; in effect stack |
| Vignette | Custom `VignetteFilter` (Fabric.js BaseFilter); amount + feather params; in effect stack |
| Sharpen | Fabric.js `Convolute` convolution matrix; amount param; in effect stack |
| Noise | Fabric.js `Noise` filter; in effect stack |
| Color grading (LUT support) | `.cube` file import; trilinear interpolation; 33³ → 17³ resampling; custom `LUTFilter`; JSON-serialized for project persistence — `effect-stack.js` |

### Audio
| Feature | Notes |
|---|---|
| Audio import | MP3/WAV/OGG/AAC/M4A/FLAC |
| Audio playback synced to timeline | BufferSourceNode scheduled to playhead |
| Waveform visualisation | 200-sample peak waveform drawn in timeline clips |
| Volume control per clip | Slider in properties panel |
| Fade in / out | GainNode ramp, stored on clip |
| Audio split | Shares buffer, independent timing |
| Audio trim (in-point) | Left-edge drag handle on audio clips |
| Multi-track audio mixing | FFmpeg amix + adelay at export |
| Master audio bus | Master volume slider; all audio routed through master GainNode |
| Auto audio ducking | Per-track "BG" flag; background tracks duck when foreground audio is active |
| AutoCut (silence detection) | RMS analysis; split/remove silent sections; configurable threshold + min-silence — `audio-analysis.js` |
| Beat detection | Spectral flux onset detection; beat markers on timeline ruler; snap-to-beats split — `audio-analysis.js` |

### Background & Export
| Feature | Notes |
|---|---|
| Solid / gradient / image background | Color picker, 4 gradient directions, image picker |
| Canvas resolution | Custom + 5 presets (720p / 1080p / 2K / 9:16 / 1:1) |
| MP4 export via FFmpeg | JPEG frame pipe → libx264 |
| FPS selection | 24 / 30 / 60 |
| Quality CRF control | Range 12–35 |
| TikTok 9:16 / YouTube 16:9 presets | 1080×1920 / 1920×1080 |
| Audio in export | adelay per track, amix if multiple |
| Export progress + cancel | Per-frame IPC progress bar; kills FFmpeg process |
| Background export | Yields every frame via MessageChannel (no setTimeout floor); UI stays fully responsive |

### Templates & Assets
| Feature | Notes |
|---|---|
| Templates system | 4 built-in templates with Quick Fill slot metadata |
| One-click template apply | Quick Fill dialog pre-fills text slots; direct load if no slots |
| Project → template conversion | "Save Current Project"; strips video/audio paths; localStorage persistence |
| Asset panel — Media / Audio / Templates tabs | Templates tab shows built-in + user templates; dblclick to apply |
| Asset panel — Sort (Recent / Name / Type) | Sort bar below tabs; Type button hidden on Audio/Templates tabs |
| Asset panel — Multi-select | Ctrl+Click toggle, Shift+Click range; purple glow on selected items |
| Asset panel — Multi-drag to timeline | All selected IDs packed in drag payload; timeline drops all at once |

### Talking Scene Module
| Feature | Notes |
|---|---|
| Talking Scene setup wizard | `+ Talking Scene` toolbar button → 2-step modal: pick video → pick layout |
| Speaker Left / Right layouts | `talking-templates.js` defines speaker + caption zone coordinates |
| Speaker crop presets | Portrait / Landscape / Square crop modes applied to speaker canvas object |
| Manual caption clips | Caption clips on Overlay track (`clip.role = 'caption'`); drag/resize on timeline |
| Dynamic caption rendering | `caption-engine.js` renders temporary Fabric.js Textbox per frame; no permanent canvas object |
| Caption style presets | Minimal / Bold / Highlighted (in `CAPTION_STYLES`); applied to caption object |
| Caption animations | Fade / Slide Up / Pop; stored as `_anim` on clip; applied via GSAP |
| Caption editing in Properties | Click caption clip → text, font size, color, style, animation controls in panel |
| Export-safe captions | `export-engine.js` calls `CaptionEngine.renderActiveCaption(t)` per frame |

### AI Features
| Feature | Notes |
|---|---|
| AI Talking Avatar v1 (Lip Sync) | edge-tts → Wav2Lip → Whisper pipeline; Python sidecar; basic UI; auto-import result + captions — `ai-avatar.js` + `src/ai-pipeline.js` |
| AI Talking Avatar v2 (SadTalker) | Head-motion engine; subtle/moderate/expressive motion styles; auto-selected per avatar preset — `sadtalker.py` |
| Voice preview | Generates 5s TTS sample before full generation; `ai:previewVoice` IPC |
| Avatar presets | Presenter / Anchor / Storyteller / Energetic — each sets motion engine + style |
| Long video → Shorts | FFmpeg scdet scene detection + RMS audio energy scoring; packs overlapping segments into target-duration windows — `shorts-detector.js` |
| Background removal | rembg/U2Net ONNX; transparent WebM or color-fill MP4/PNG output; `ai:removeBackground` IPC — `bg-remove.js` + `bg_remove.py` |

---

## ❌ Not Yet Implemented

### Editing
| Feature | Priority | Notes |
|---|---|---|
| Clip markers | Medium | Add markers on clips/timeline for syncing and annotations |
| Clip properties inline (on timeline) | Medium | Show speed/opacity/transitions directly on clip; reduces panel switching |
| Nested clips | Low | Compound clip grouping on timeline |
| Clip grouping (timeline) | Low | Group multiple timeline clips as one unit |

### Effects & Visual
| Feature | Priority | Notes |
|---|---|---|
| Glow | Low | Fabric.js outer-glow filter; not yet in effect stack |
| Advanced text system | Medium | Text presets, line/letter spacing, background caption box |
| Advanced transform controls | Low | Anchor point control, snap to center/thirds guides |

### Audio
| Feature | Priority | Notes |
|---|---|---|
| Noise reduction | Low | Web Audio worklet or FFmpeg filter |
| Audio library integration | Low | Preloaded music categories (vlog, cinematic, emotional) |

### AI
| Feature | Priority | Notes |
|---|---|---|
| AI voiceover | Medium | Standalone TTS narration track (reuses edge-tts from avatar pipeline; no lip-sync) |
| Script → video | Low | Text → auto timeline + media placement |
| Smart composition engine | Medium | Auto-balance clip durations, normalize audio, suggest transitions |

### Project & Collaboration
| Feature | Priority | Notes |
|---|---|---|
| Project cloud save | Low | Remote storage / sync |
| Collaboration / shared projects | Low | Multi-user editing |
| Plugin system | Low | Effect, transition, template pack modules |
| Motion graphics / AE-style presets | Low | |

---

## 🔲 Should Be Added (UI / UX)

These are polish and interaction improvements not yet formally planned:

| Item | Impact | Description |
|---|---|---|
| Consistent thumbnail aspect ratio | Medium | Change `.asset-thumb` to `aspect-ratio: 16/9` for both images and videos — currently images use 9/16 causing letterboxing |
| Scene-based composition layer | High | Group clips + overlays into "scenes" — easier editing, reusable structures, better template control |
| Hover states audit | Medium | Ensure all buttons, clips, and assets have clear hover feedback |
| Drag feedback | Medium | Clip shadow while dragging; stronger snap indicator |
| Selection clarity | Medium | Stronger selected-object outline on canvas; glow on selected timeline clip |
| Timeline height | Medium | Increase `--tl-area-h` to 220px and `--tl-row-h` to 46px — current 106px track area is too cramped |
| Timeline controls reorganization | Low | Move XFade + volume to right-aligned group with divider; increase label size to 12px |
| Plugin-ready architecture | Low | Design effect/transition/template modules even if not released publicly |

---

## Known Limitations / Technical Debt

| Issue | Impact | Fix |
|---|---|---|
| Electron 32 launch broken on macOS Sequoia | Cannot test on Mac | Electron bug — works on Windows; skip for now |
| Audio trim in-point not exposed in UI | Can't trim audio start visually | Left-drag handle already exists on audio clips in timeline |
| `seq` field unused in `export-worker.js` | Harmless — echoes `undefined` | Remove the destructure or start sending `seq` from `encodeFrame()` for ordered delivery guarantee |
| State shape doc in CLAUDE.md wrong | Confusion | CLAUDE.md says `resolution: {w, h}` — actual code uses `{width, height}` throughout |
| ~~Export blocks renderer thread~~ | ✅ Fixed | `export-worker.js` encodes JPEG via `OffscreenCanvas.convertToBlob()`; main thread yields every frame via MessageChannel |
| ~~Video canvas object not duplicated on split~~ | ✅ Fixed | clip B gets its own fabricImg + videoEl; clip A duration corrected in registry |
| ~~No input validation on timeline overlap~~ | ✅ Fixed | Overlapping clips highlighted in orange |
| ffmpeg must be on PATH as fallback | Export fails if ffmpeg-static missing | Already bundled via ffmpeg-static ✅ |

---

## Recommended Build Order

### ✅ Phase 1 — Core Product (complete)
1. ~~**Video caching**~~ ✅ — `video-cache.js`; LRU pool, max 4 idle elements per src
2. ~~**Effect stack system**~~ ✅ — `effect-stack.js`; Blur, Sharpen, Noise, Vignette, LUT per object
3. ~~**Auto resize (9:16 ↔ 16:9)**~~ ✅ — `CM.autoResizeObjects()`; 4 presets + custom
4. ~~**Talking Scene Module**~~ ✅ — `talking-scene.js` + `caption-engine.js` + `talking-templates.js`

### ✅ Phase 2 — AI Avatar MVP (complete)
5. ~~**AI Talking Avatar v1**~~ ✅ — edge-tts + Wav2Lip + Whisper pipeline; Python sidecar; auto-import
6. ~~**Long video → Shorts**~~ ✅ — FFmpeg scdet + audio energy scoring; `shorts-detector.js`
7. ~~**Keyframe curves**~~ ✅ — Bezier easing (Linear/Ease-In/Out/Spring/Bounce/Custom); Newton-Raphson solver
8. ~~**Color grading (LUT support)**~~ ✅ — `.cube` import; trilinear interpolation; `LUTFilter`

### ✅ Phase 3 — AI Avatar Polish + Performance (complete)
9. ~~**AI Talking Avatar v2**~~ ✅ — SadTalker (head motion), voice preview, avatar presets, motion styles
10. ~~**Background removal**~~ ✅ — rembg/U2Net; transparent WebM or color-fill output
11. ~~**Smart preview resolution**~~ ✅ — 50% preview canvas during playback; full-res on stop/export
12. ~~**Background processing queue**~~ ✅ — `export-worker.js`; OffscreenCanvas + ImageBitmap zero-copy

### Phase 4 — Polish & Power Features (next)
13. **AI voiceover** — standalone TTS narration track (reuses edge-tts; no lip-sync needed)
14. **Glow effect** — add to effect stack in `effect-stack.js` (outer-glow via Fabric.js BaseFilter)
15. **Advanced text system** — line/letter spacing, background caption box, text presets
16. **Clip markers** — syncing / annotation markers on timeline ruler
17. **Scene system** — composition layer; group clips + overlays into reusable scenes

### Later
18. **Script → video** — full AI pipeline
19. **Smart composition engine** — auto-balance durations, normalize audio, suggest transitions
20. **Noise reduction** — Web Audio worklet or FFmpeg filter
21. **Clip properties inline** — speed/opacity/transitions shown directly on timeline clip
22. **Audio library** — preloaded music categories

---

> **Why Talking Scene must come before AI Avatar:**
> The AI Avatar output (lip-synced video + captions) is imported directly into the Talking Scene layout.
> Building Talking Scene first means the AI result drops into a ready-made structure — no rework needed.
> Both are now complete. ✅

---

## 🎙 Talking Scene Module

A reusable module for composing speaker + caption layouts. **Status: Complete ✅**

**Use cases:** explainer videos, podcast clips, reaction videos, news reels, product presentations.

### Files
```
js/
├── talking-scene.js       ← layout orchestration + setup wizard
├── talking-templates.js   ← template definitions + caption style presets
└── caption-engine.js      ← caption rendering (temporary Fabric.js Textbox)
```

### State Extension
```js
State.talkingScene = {
  enabled: false,
  layout: 'speaker-left',   // 'speaker-left' | 'speaker-right'
  speakerClipId: null,
  captionTrackId: null
}
```

### Track Structure
| Track | Content | Clip Role |
|---|---|---|
| Video Track | Speaker video clip | `clip.role = 'speaker'` |
| Overlay Track | Caption clips | `clip.role = 'caption'` |

### Caption Styling Presets
```js
CaptionStyles = { minimal, bold, highlighted }
```

### Build Phases
| Phase | Scope | Status |
|---|---|---|
| Phase 1 | Setup wizard, speaker left/right templates, manual caption clips, caption rendering | ✅ Done |
| Phase 2 | Caption style presets, caption animations, speaker crop presets | ✅ Done |
| Phase 3 | Auto-captions from audio, word-level highlighting, background removal | ❌ Pending |

---

## 🤖 AI Talking Avatar — Lip Sync Integration

**Status: Phase 1 + Phase 2 complete ✅**

**Goal:** User uploads a 2–3 minute avatar video + types a script → free AI pipeline generates a lip-synced talking video → imported back into SnapReel as a clip.

### Free Tool Stack
| Step | Tool | Status |
|---|---|---|
| Text-to-Speech | **edge-tts** (Microsoft Edge TTS) | ✅ Done — `tts.py` |
| Lip Sync (basic) | **Wav2Lip** (Apache 2.0, runs locally) | ✅ Done — `lipsync.py` |
| Lip Sync (head motion) | **SadTalker** (open source) | ✅ Done — `sadtalker.py` |
| Captions | **Whisper** (OpenAI open source) | ✅ Done — `captions.py` |
| Voice preview | edge-tts 5s sample | ✅ Done — `ai:previewVoice` IPC |
| Video processing | **FFmpeg** | ✅ Already bundled |

### IPC Channels (all implemented)
| Channel | Direction | Notes |
|---|---|---|
| `ai:checkReady` | renderer → main | Verifies venv, Wav2Lip, SadTalker |
| `ai:listVoices` | renderer → main | Returns edge-tts voice list |
| `ai:generateAvatar` | renderer → main | Starts full pipeline |
| `ai:cancelAvatar` | renderer → main | Kills running process |
| `ai:previewVoice` | renderer → main | Generates 5s TTS sample |
| `ai:progress` | main → renderer | `{ step, pct, msg }` |
| `ai:done` | main → renderer | `{ outputVideo, outputSRT }` |
| `ai:error` | main → renderer | `{ error }` |

### Build Phases
| Phase | Scope | Status |
|---|---|---|
| Phase 1 (MVP) | edge-tts → Wav2Lip → Whisper; basic UI; import result as clip | ✅ Done |
| Phase 2 | Voice preview; avatar presets; SadTalker (head motion); motion style picker | ✅ Done |
| Phase 3 | Background removal on avatar; multi-language; batch generation | ✅ Done |
| Phase 4 | Avatar library management; script templates; style presets | ❌ Pending |
