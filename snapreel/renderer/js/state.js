/**
 * state.js — Single source of truth for the entire project.
 * All mutations go through the exported functions; UI listens via `bus`.
 */

// ── Tiny EventEmitter ────────────────────────────────────────────────────────
class EventEmitter {
  constructor() { this._h = {} }
  on(e, fn)       { (this._h[e] ??= []).push(fn) }
  off(e, fn)      { this._h[e] = (this._h[e] || []).filter(f => f !== fn) }
  emit(e, ...a)   { (this._h[e] || []).forEach(fn => fn(...a)) }
  once(e, fn) {
    const wrap = (...a) => { this.off(e, wrap); fn(...a) }
    this.on(e, wrap)
  }
}
export const bus = new EventEmitter()

// ── Project state ────────────────────────────────────────────────────────────
export const State = {
  project: {
    name:         'Untitled Project',
    resolution:   { width: 1920, height: 1080 },
    fps:          30,
    duration:     10,
    background:   { type: 'color', value: '#1a0045' },
    crossfadeDur: 0,   // seconds; 0 = disabled
  },

  // Imported files: { id, name, type:'image'|'video'|'audio', path, dataUrl }
  assets: [],

  // Timeline tracks — each track has optional locked/hidden/background flags
  tracks: [
    { id: 'track-video',   type: 'video',   label: 'Video',    clips: [], locked: false, hidden: false, background: false },
    { id: 'track-audio',   type: 'audio',   label: 'Audio',    clips: [], locked: false, hidden: false, background: false },
    { id: 'track-overlay', type: 'overlay', label: 'Overlays', clips: [], locked: false, hidden: false, background: false },
  ],

  // Beat markers placed on ruler (array of seconds)
  beatMarkers: [],

  // Playback
  playhead:   0,
  isPlaying:  false,

  // Selection
  selectedClipId:   null,
  selectedObjectId: null,

  // Canvas objects: { [clipId]: fabricObject }
  canvasObjects: {},

  // Talking Scene module state
  talkingScene: {
    enabled:        false,
    layout:         'speaker-left',
    speakerClipId:  null,
    captionTrackId: null,
  },
}

// ── Mutations ────────────────────────────────────────────────────────────────

export function addAsset(asset) {
  State.assets.push(asset)
  bus.emit('assets:changed', State.assets)
}

export function removeAsset(assetId) {
  State.assets = State.assets.filter(a => a.id !== assetId)
  bus.emit('assets:changed', State.assets)
}

export function addTrack(track) {
  if (!('locked'     in track)) track.locked     = false
  if (!('hidden'     in track)) track.hidden      = false
  if (!('background' in track)) track.background  = false
  State.tracks.push(track)
  bus.emit('tracks:changed', State.tracks)
}

export function updateTrack(trackId, updates) {
  const track = State.tracks.find(t => t.id === trackId)
  if (!track) return
  Object.assign(track, updates)
  bus.emit('tracks:changed', State.tracks)
}

export function addClip(trackId, clip) {
  const track = State.tracks.find(t => t.id === trackId)
  if (!track) return
  track.clips.push(clip)
  bus.emit('tracks:changed', State.tracks)
  bus.emit('clip:added', { trackId, clip })
}

export function updateClip(clipId, updates) {
  for (const track of State.tracks) {
    const clip = track.clips.find(c => c.id === clipId)
    if (clip) {
      Object.assign(clip, updates)
      bus.emit('tracks:changed', State.tracks)
      bus.emit('clip:updated', { clipId, clip })
      return
    }
  }
}

export function splitClip(clipId, atTime) {
  for (const track of State.tracks) {
    const idx = track.clips.findIndex(c => c.id === clipId)
    if (idx === -1) continue
    const clip = track.clips[idx]
    const rel  = atTime - clip.startTime
    if (rel < 0.05 || rel > clip.duration - 0.05) return null

    const newId = uid()
    const clipA = { ...clip, duration: rel }
    const clipB = {
      ...clip,
      id:          newId,
      startTime:   atTime,
      duration:    clip.duration - rel,
      videoOffset: (clip.videoOffset || 0) + rel,
    }
    track.clips.splice(idx, 1, clipA, clipB)
    bus.emit('tracks:changed', State.tracks)
    bus.emit('clip:split', { track, clipA, clipB })
    return { clipA, clipB }
  }
  return null
}

export function removeClip(clipId) {
  for (const track of State.tracks) {
    const idx = track.clips.findIndex(c => c.id === clipId)
    if (idx !== -1) {
      track.clips.splice(idx, 1)
      bus.emit('tracks:changed', State.tracks)
      bus.emit('clip:removed', clipId)
      return
    }
  }
}

export function setPlayhead(t) {
  State.playhead = Math.max(0, Math.min(t, State.project.duration))
  bus.emit('playhead:changed', State.playhead)
}

export function setBackground(bg) {
  State.project.background = bg
  bus.emit('background:changed', bg)
}

export function setResolution(w, h) {
  State.project.resolution = { width: w, height: h }
  bus.emit('resolution:changed', { width: w, height: h })
}

export function selectObject(id) {
  State.selectedObjectId = id
  bus.emit('selection:changed', id)
}

export function selectClip(id) {
  State.selectedClipId = id
  bus.emit('clip:selected', id)
}

export function registerObject(clipId, fabricObj) {
  State.canvasObjects[clipId] = fabricObj
}

export function unregisterObject(clipId) {
  delete State.canvasObjects[clipId]
}

// ── Utility ──────────────────────────────────────────────────────────────────
export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

export function getClipById(clipId) {
  for (const track of State.tracks) {
    const c = track.clips.find(c => c.id === clipId)
    if (c) return c
  }
  return null
}

export function getTrackForClip(clipId) {
  return State.tracks.find(t => t.clips.some(c => c.id === clipId)) || null
}

export function setBeatMarkers(times) {
  State.beatMarkers = times
  bus.emit('beatmarkers:changed', times)
}
