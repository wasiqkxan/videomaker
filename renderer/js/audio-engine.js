/**
 * audio-engine.js — Web Audio API playback + waveform computation.
 * v2 additions: master volume GainNode, per-track background/ducking flag.
 */

import { bus } from './state.js'

let audioCtx   = null
let masterGain = null   // master output GainNode

// clipId → { buffer, source, gainNode, startTime, duration, waveform, ... }
const registry = new Map()

// ── Init ──────────────────────────────────────────────────────────────────────
export function init() {
  bus.on('audio:load', async ({ clipId, src }) => {
    try {
      const result = await _load(clipId, src)
      bus.emit('audio:loaded', { clipId, duration: result.duration, waveform: result.waveform })
    } catch (err) {
      console.error('[AudioEngine] Failed to load:', src, err)
    }
  })

  bus.on('clip:updated', ({ clipId, clip }) => {
    const e = registry.get(clipId)
    if (e) {
      e.startTime   = clip.startTime
      e.duration    = clip.duration
      e.videoOffset = clip.videoOffset ?? 0
      e.volume      = clip.volume  ?? 1
      e.fadeIn      = clip.fadeIn  ?? 0
      e.fadeOut     = clip.fadeOut ?? 0
    }
  })

  bus.on('clip:split', ({ track, clipA, clipB }) => {
    if (track.type !== 'audio') return
    const eA = registry.get(clipA.id)
    if (!eA) return
    registry.set(clipB.id, {
      buffer:      eA.buffer,
      source:      null,
      gainNode:    null,
      startTime:   clipB.startTime,
      duration:    clipB.duration,
      videoOffset: clipB.videoOffset || 0,
      waveform:    eA.waveform,
      volume:      eA.volume  ?? 1,
      fadeIn:      eA.fadeIn  ?? 0,
      fadeOut:     eA.fadeOut ?? 0,
    })
    bus.emit('audio:loaded', { clipId: clipB.id, duration: clipB.duration, waveform: eA.waveform })
  })

  bus.on('clip:removed', clipId => unload(clipId))
}

// ── Load ──────────────────────────────────────────────────────────────────────
async function _load(clipId, src) {
  _ensureContext()
  const resp        = await fetch(src)
  const arrayBuffer = await resp.arrayBuffer()
  const buffer      = await audioCtx.decodeAudioData(arrayBuffer)
  const waveform    = _computeWaveform(buffer, 200)

  registry.set(clipId, {
    buffer,
    source:      null,
    gainNode:    null,
    startTime:   0,
    duration:    buffer.duration,
    videoOffset: 0,
    waveform,
    volume:  1,
    fadeIn:  0,
    fadeOut: 0,
  })

  return { duration: buffer.duration, waveform }
}

// ── Playback ──────────────────────────────────────────────────────────────────
/**
 * @param {number} playhead
 * @param {Array}  tracks — State.tracks (used to detect background flag for ducking)
 */
export function startPlayback(playhead, tracks = []) {
  _ensureContext()
  if (audioCtx.state === 'suspended') audioCtx.resume()

  const now = audioCtx.currentTime

  // Determine which clipIds are "background" (ducked when foreground plays)
  const bgClipIds  = new Set()
  const fgActive   = new Set()

  for (const track of tracks) {
    if (!track.type === 'audio') continue
    for (const clip of track.clips) {
      const localTime = (playhead - clip.startTime) + (clip.videoOffset || 0)
      const active = localTime >= (clip.videoOffset || 0) && localTime < (clip.videoOffset || 0) + clip.duration
      if (active) {
        if (track.background) bgClipIds.add(clip.id)
        else                   fgActive.add(clip.id)
      }
    }
  }

  const duckVolume = fgActive.size > 0 ? 0.2 : 1   // duck to 20% when fg audio is active

  for (const [clipId, entry] of registry) {
    const offset    = entry.videoOffset || 0
    const localTime = (playhead - entry.startTime) + offset
    if (localTime < offset || localTime >= offset + entry.duration) continue

    const source   = audioCtx.createBufferSource()
    const gainNode = audioCtx.createGain()
    source.buffer  = entry.buffer
    source.connect(gainNode)
    gainNode.connect(masterGain)

    const vol     = entry.volume ?? 1
    const fadeIn  = entry.fadeIn  ?? 0
    const fadeOut = entry.fadeOut ?? 0
    const remain  = entry.duration - (localTime - offset)

    // Apply ducking if this is a background track clip
    const effectiveVol = bgClipIds.has(clipId) ? vol * duckVolume : vol

    gainNode.gain.setValueAtTime(fadeIn > 0 ? 0 : effectiveVol, now)
    if (fadeIn > 0)  gainNode.gain.linearRampToValueAtTime(effectiveVol, now + fadeIn)
    if (fadeOut > 0) {
      const fadeStart = Math.max(now, now + remain - fadeOut)
      gainNode.gain.setValueAtTime(effectiveVol, fadeStart)
      gainNode.gain.linearRampToValueAtTime(0, now + remain)
    }

    source.start(now, localTime)
    entry.source   = source
    entry.gainNode = gainNode
  }
}

export function updateClipProps(clipId, props) {
  const e = registry.get(clipId)
  if (!e) return
  if (props.volume  !== undefined) e.volume  = props.volume
  if (props.fadeIn  !== undefined) e.fadeIn  = props.fadeIn
  if (props.fadeOut !== undefined) e.fadeOut = props.fadeOut
}

export function stopPlayback() {
  for (const entry of registry.values()) {
    try { entry.source?.stop(0) } catch {}
    entry.source   = null
    entry.gainNode = null
  }
}

// ── Master Volume ─────────────────────────────────────────────────────────────
export function setMasterVolume(vol) {
  _ensureContext()
  masterGain.gain.setValueAtTime(Math.max(0, Math.min(2, vol)), audioCtx.currentTime)
}

export function getMasterVolume() {
  return masterGain?.gain.value ?? 1
}

// ── Getters ───────────────────────────────────────────────────────────────────
export function getWaveform(clipId) {
  return registry.get(clipId)?.waveform ?? null
}

/** Get the AudioBuffer for a clip (used by AutoCut / Beat Detection) */
export function getBuffer(clipId) {
  return registry.get(clipId)?.buffer ?? null
}

export function unload(clipId) {
  const entry = registry.get(clipId)
  if (!entry) return
  try { entry.source?.stop(0) } catch {}
  registry.delete(clipId)
}

export function syncToState(tracks, assets) {
  const activeIds = new Set()
  for (const track of tracks) {
    for (const clip of track.clips) activeIds.add(clip.id)
  }

  for (const [id] of registry) {
    if (!activeIds.has(id)) unload(id)
  }

  for (const track of tracks) {
    if (track.type !== 'audio') continue
    for (const clip of track.clips) {
      if (registry.has(clip.id)) {
        const e = registry.get(clip.id)
        e.startTime   = clip.startTime
        e.duration    = clip.duration
        e.videoOffset = clip.videoOffset ?? 0
        e.volume      = clip.volume  ?? 1
        e.fadeIn      = clip.fadeIn  ?? 0
        e.fadeOut     = clip.fadeOut ?? 0
        continue
      }
      const asset = assets.find(a => a.id === clip.assetId)
      if (asset) {
        const src = asset.src || asset.path
        if (src) bus.emit('audio:load', { clipId: clip.id, src })
      }
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function _ensureContext() {
  if (!audioCtx) {
    audioCtx   = new AudioContext()
    masterGain = audioCtx.createGain()
    masterGain.gain.value = 1
    masterGain.connect(audioCtx.destination)
  }
}

function _computeWaveform(buffer, samples) {
  const data      = buffer.getChannelData(0)
  const blockSize = Math.max(1, Math.floor(data.length / samples))
  const peaks     = []

  for (let i = 0; i < samples; i++) {
    const start = i * blockSize
    let max = 0
    for (let j = 0; j < blockSize; j++) {
      const v = Math.abs(data[start + j] ?? 0)
      if (v > max) max = v
    }
    peaks.push(max)
  }
  return peaks
}
