const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  // ── File system ──────────────────────────────────────────────────────────────
  openFiles:  (opts) => ipcRenderer.invoke('dialog:openFiles', opts),
  saveFile:   (opts) => ipcRenderer.invoke('dialog:saveFile',  opts),
  readFile:   (p)    => ipcRenderer.invoke('file:read',        p),
  writeFile:  (p, d) => ipcRenderer.invoke('file:write',       p, d),

  // ── Project persistence ───────────────────────────────────────────────────────
  getDataPath:   ()       => ipcRenderer.invoke('app:getDataPath'),
  readTextFile:  (p)      => ipcRenderer.invoke('file:readText', p),
  autosaveWrite: (p, d)   => ipcRenderer.sendSync('autosave:write', p, d),

  // ── Export — Phase 5 ─────────────────────────────────────────────────────────
  // Start FFmpeg in the main process with full config
  startFFmpeg:      (cfg)    => ipcRenderer.invoke('export:startFFmpeg', cfg),
  // Send one JPEG frame (base64 string) to the FFmpeg stdin pipe
  sendExportFrame:  (b64)    => ipcRenderer.invoke('export:frame',       b64),
  // Close stdin and wait for FFmpeg to finish writing the file
  finalizeExport:   ()       => ipcRenderer.invoke('export:finalize'),
  // Abort an in-progress export
  cancelExport:     ()       => ipcRenderer.send('export:cancel'),

  // Progress / done / error events pushed from main process
  onExportProgress: (cb) => ipcRenderer.on('export:progress', (_, d) => cb(d)),
  onExportDone:     (cb) => ipcRenderer.once('export:done',   (_, d) => cb(d)),
  onExportError:    (cb) => ipcRenderer.once('export:error',  (_, d) => cb(d)),

  // ── Auto-captions ─────────────────────────────────────────────────────────────
  transcribeAudio: (opts) => ipcRenderer.invoke('captions:transcribe', opts),
  parseSRT:        (p)    => ipcRenderer.invoke('captions:parseSRT',   p),

  // ── AI Talking Avatar ──────────────────────────────────────────────────────
  aiCheckReady:      ()       => ipcRenderer.invoke('ai:checkReady'),
  aiListVoices:      ()       => ipcRenderer.invoke('ai:listVoices'),
  aiGenerateAvatar:  (config) => ipcRenderer.invoke('ai:generateAvatar', config),
  aiCancelAvatar:    ()       => ipcRenderer.send('ai:cancelAvatar'),
  aiPreviewVoice:    (opts)   => ipcRenderer.invoke('ai:previewVoice', opts),
  onAiProgress:      (cb)     => ipcRenderer.on('ai:progress', (_, d) => cb(d)),
  onAiDone:          (cb)     => ipcRenderer.once('ai:done',   (_, d) => cb(d)),
  onAiError:         (cb)     => ipcRenderer.once('ai:error',  (_, d) => cb(d)),

  // ── Long Video → Shorts ────────────────────────────────────────────────────
  detectScenes:      (videoPath) => ipcRenderer.invoke('shorts:detectScenes', videoPath),
  onShortsProgress:  (cb)        => ipcRenderer.on('shorts:progress', (_, d) => cb(d)),

  // ── Background Removal ─────────────────────────────────────────────────────
  aiBgRemove:         (config) => ipcRenderer.invoke('ai:removeBackground', config),
  aiBgRemoveCancel:   ()       => ipcRenderer.send('ai:cancelBgRemoval'),
  onBgRemoveProgress: (cb)     => ipcRenderer.on('bgr:progress',   (_, d) => cb(d)),
  onBgRemoveDone:     (cb)     => ipcRenderer.once('bgr:done',     (_, d) => cb(d)),
  onBgRemoveError:    (cb)     => ipcRenderer.once('bgr:error',    (_, d) => cb(d)),
})
