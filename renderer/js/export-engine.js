/**
 * export-engine.js — Renderer-side export orchestrator.
 * Phase 5.
 *
 * Drives the frame-capture loop:
 *   1. captureOriginals() so applyFrameState has resting positions
 *   2. For each frame at t = f / fps:
 *        a. applyFrameState(t)  — set objects to their animated position
 *        b. seekVideosToFrame(t) — async seek video elements
 *        c. exportFrame()        — canvas.toDataURL JPEG
 *        d. sendExportFrame()    — IPC to main → FFmpeg stdin
 *   3. finalizeExport()          — close FFmpeg stdin, wait for done
 *
 * The main process handles the actual FFmpeg spawn (src/exporter.js).
 */

import { State } from './state.js'
import * as CM       from './canvas-manager.js'
import * as Animator from './animator.js'

let _cancelled = false

export async function run({ outputPath, fps, crf, onProgress, onError }) {
  _cancelled = false

  const { duration, resolution } = State.project
  const totalFrames = Math.ceil(duration * fps)

  // Collect audio tracks
  const audioTracks = []
  for (const track of State.tracks) {
    if (track.type !== 'audio') continue
    for (const clip of track.clips) {
      const asset = State.assets.find(a => a.id === clip.assetId)
      if (asset?.path) {
        audioTracks.push({
          path:      asset.path,
          startTime: clip.startTime,
          volume:    clip.volume ?? 1,
        })
      }
    }
  }

  try {
    // Tell main process to spin up FFmpeg
    onProgress(0, 'Starting FFmpeg…')
    await window.electronAPI.startFFmpeg({
      outputPath,
      fps,
      crf,
      width:       resolution.width,
      height:      resolution.height,
      audioTracks,
      totalFrames,
    })

    // Snapshot resting state — must happen before any applyFrameState calls
    Animator.captureOriginals()

    // Frame loop — yield to the event loop every 5 frames so the UI stays responsive
    for (let f = 0; f < totalFrames; f++) {
      if (_cancelled) {
        await window.electronAPI.cancelExport()
        onError('Export cancelled')
        return
      }

      const t = f / fps

      Animator.applyFrameState(t)
      await CM.seekVideosToFrame(t)

      const dataUrl = CM.exportFrame()
      const base64  = dataUrl.split(',')[1]
      await window.electronAPI.sendExportFrame(base64)

      const pct = Math.round((f / totalFrames) * 88)
      onProgress(pct, `Encoding frame ${f + 1} / ${totalFrames}`)

      // Yield every 2 frames so the renderer thread can process paint + input events
      if (f % 2 === 1) await new Promise(r => setTimeout(r, 0))
    }

    // Restore canvas to resting state so editing is unaffected
    Animator.resetToOriginals()

    onProgress(92, 'Muxing audio…')
    await window.electronAPI.finalizeExport()
    onProgress(100, 'Done!')

  } catch (err) {
    Animator.resetToOriginals()
    onError(err.message || String(err))
  }
}

export function cancel() {
  _cancelled = true
}

export function wasCancelled() {
  return _cancelled
}
