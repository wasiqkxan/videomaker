/**
 * export-engine.js — Frame-capture loop with background Worker encoding.
 *
 * Pipeline per frame:
 *   1. applyFrameState(t) + renderActiveCaption(t) + seekVideosToFrame(t)
 *   2. snapshotFrameForExport() — Fabric re-renders at export res → ImageBitmap
 *   3. ImageBitmap transferred to export-worker.js (zero-copy Transferable)
 *   4. Worker encodes JPEG via OffscreenCanvas.convertToBlob() — off main thread
 *   5. Worker posts base64 back → IPC → FFmpeg stdin
 *
 * The renderer main thread is free during step 4, handling UI paint + input events.
 * A MessageChannel yield between frames drains queued events without setTimeout's
 * 4 ms minimum delay.
 */

import { State }           from './state.js'
import * as CM             from './canvas-manager.js'
import * as Animator       from './animator.js'
import * as CaptionEngine  from './caption-engine.js'

let _cancelled = false

// Zero-delay event-loop yield via MessageChannel (avoids 4 ms setTimeout floor)
const { port1, port2 } = new MessageChannel()
const _yield = () => new Promise(r => { port1.onmessage = r; port2.postMessage(null) })

export async function run({ outputPath, fps, crf, onProgress, onError }) {
  _cancelled = false

  const { duration, resolution } = State.project
  const totalFrames = Math.ceil(duration * fps)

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

  // ── Spin up the encoding Worker ──────────────────────────────────────────────
  const worker    = new Worker(new URL('./export-worker.js', import.meta.url))
  const offscreen = new OffscreenCanvas(resolution.width, resolution.height)

  await new Promise(resolve => {
    worker.onmessage = ({ data }) => { if (data.type === 'ready') resolve() }
    worker.postMessage({ type: 'init', canvas: offscreen }, [offscreen])
  })

  // Sequential per-frame encode: one bitmap in-flight at a time → ordered IPC delivery
  let _resolveFrame = null
  let _rejectFrame  = null

  worker.onmessage = ({ data }) => {
    if (data.type === 'encoded') _resolveFrame?.(data.base64)
  }
  worker.onerror = (e) => {
    _rejectFrame?.(new Error(e.message ?? 'Export worker error'))
  }

  const encodeFrame = (bitmap) =>
    new Promise((resolve, reject) => {
      _resolveFrame = resolve
      _rejectFrame  = reject
      worker.postMessage({ type: 'frame', bitmap }, [bitmap])
    })

  try {
    CM.stopPlayback()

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

    Animator.captureOriginals()

    for (let f = 0; f < totalFrames; f++) {
      if (_cancelled) {
        await window.electronAPI.cancelExport()
        worker.terminate()
        onError('Export cancelled')
        return
      }

      const t = f / fps

      Animator.applyFrameState(t)
      CaptionEngine.renderActiveCaption(t)
      await CM.seekVideosToFrame(t)

      // Snapshot at export resolution → transfer to Worker for off-thread JPEG encode
      const bitmap = await CM.snapshotFrameForExport()
      const base64 = await encodeFrame(bitmap)
      await window.electronAPI.sendExportFrame(base64)

      onProgress(Math.round((f / totalFrames) * 88), `Encoding frame ${f + 1} / ${totalFrames}`)

      // Yield to event loop every frame so UI paint + input events are processed
      await _yield()
    }

    Animator.resetToOriginals()
    worker.terminate()

    onProgress(92, 'Muxing audio…')
    await window.electronAPI.finalizeExport()
    onProgress(100, 'Done!')

  } catch (err) {
    Animator.resetToOriginals()
    worker.terminate()
    onError(err.message || String(err))
  }
}

export function cancel() {
  _cancelled = true
}

export function wasCancelled() {
  return _cancelled
}
