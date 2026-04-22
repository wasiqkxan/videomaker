/**
 * audio-engine.js — Web Audio API playback + waveform computation.
 * Phase 4.
 *
 * Audio clips live in the timeline (track-audio) with a file:// src.
 * This module loads each audio file into an AudioBuffer, computes a peak
 * waveform for the timeline visualiser, and schedules playback in sync with
 * the playhead.
 */

import { bus } from './state.js'

let audioCtx = null

// clipId → { buffer, source, gainNode, startTime, duration, waveform }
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

  // When an audio clip is split, register clip B sharing the same buffer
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
export function startPlayback(playhead) {
  _ensureContext()
  if (audioCtx.state === 'suspended') audioCtx.resume()

  const now = audioCtx.currentTime

  for (const [, entry] of registry) {
    const offset    = entry.videoOffset || 0
    const localTime = (playhead - entry.startTime) + offset
    if (localTime < offset || localTime >= offset + entry.duration) continue

    const source   = audioCtx.createBufferSource()
    const gainNode = audioCtx.createGain()
    source.buffer  = entry.buffer
    source.connect(gainNode)
    gainNode.connect(audioCtx.destination)

    const vol     = entry.volume  ?? 1
    const fadeIn  = entry.fadeIn  ?? 0
    const fadeOut = entry.fadeOut ?? 0
    const remain  = entry.duration - (localTime - offset)

    // Schedule volume ramp
    gainNode.gain.setValueAtTime(fadeIn > 0 ? 0 : vol, now)
    if (fadeIn > 0)  gainNode.gain.linearRampToValueAtTime(vol, now + fadeIn)
    if (fadeOut > 0) {
      const fadeStart = Math.max(now, now + remain - fadeOut)
      gainNode.gain.setValueAtTime(vol, fadeStart)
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

// ── Getters ───────────────────────────────────────────────────────────────────
export function getWaveform(clipId) {
  return registry.get(clipId)?.waveform ?? null
}

export function unload(clipId) {
  const entry = registry.get(clipId)
  if (!entry) return
  try { entry.source?.stop(0) } catch {}
  registry.delete(clipId)
}

/**
 * After an undo/redo restore, sync the audio registry to the current State.
 * - Removes registry entries for clips that no longer exist.
 * - Re-emits 'audio:load' for audio clips that are missing from the registry.
 */
export function syncToState(tracks, assets) {
  // Build set of all clip IDs that currently exist
  const activeIds = new Set()
  for (const track of tracks) {
    for (const clip of track.clips) activeIds.add(clip.id)
  }

  // Evict stale entries
  for (const [id] of registry) {
    if (!activeIds.has(id)) unload(id)
  }

  // Ensure every audio clip has a registry entry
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
  if (!audioCtx) audioCtx = new AudioContext()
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
