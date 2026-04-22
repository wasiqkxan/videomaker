/**
 * timeline.js — Timeline component.
 * Renders ruler + tracks, handles playhead drag, clip drag & resize.
 */

import { State, bus, setPlayhead, updateClip, selectClip, splitClip, addTrack, uid } from './state.js'
import { getWaveform } from './audio-engine.js'
import * as UndoManager from './undo-manager.js'
import { addToProject } from './assets-panel.js'
import * as KM from './keyframe-manager.js'

let pxPerSec = 100   // pixels per second (zoom)

// ── Drag state ────────────────────────────────────────────────────────────────
let dragState = null   // null | { kind:'playhead'|'clip'|'resize', ... }
let _snapIndicator = null  // DOM element shown at snap edges during drag
let _dropIndicator = null  // DOM element shown when dragging asset over timeline

// ── Init ─────────────────────────────────────────────────────────────────────
export function init() {
  render()
  bindControls()

  bus.on('tracks:changed', render)
  bus.on('playhead:changed', updatePlayheadUI)
  bus.on('audio:loaded', () => renderTracks())

  const scrollArea = document.getElementById('tl-scroll-area')
  scrollArea.addEventListener('mousedown', onScrollAreaMouseDown)
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup',   onMouseUp)

  // Snap indicator line (inserted into scroll area so it scrolls with clips)
  _snapIndicator = document.createElement('div')
  _snapIndicator.id = 'tl-snap-indicator'
  scrollArea.appendChild(_snapIndicator)

  // Drop indicator line shown when dragging an asset over the timeline
  _dropIndicator = document.createElement('div')
  _dropIndicator.id = 'tl-drop-indicator'
  scrollArea.appendChild(_dropIndicator)

  scrollArea.addEventListener('dragover',  onDragOver)
  scrollArea.addEventListener('drop',      onDrop)
  scrollArea.addEventListener('dragleave', onDragLeave)
}

// ── Render ────────────────────────────────────────────────────────────────────
export function render() {
  renderLabels()
  renderRuler()
  renderTracks()
  updatePlayheadUI(State.playhead)
}

function renderLabels() {
  const el = document.getElementById('tl-labels')
  el.innerHTML = State.tracks.map(t => `
    <div class="tl-label tl-type-${t.type}" data-track-id="${t.id}">
      <div class="tl-label-dot"></div>
      <span>${t.label}</span>
    </div>`).join('')
}

function renderRuler() {
  const ruler = document.getElementById('tl-ruler')
  const dur   = State.project.duration
  const total = dur * pxPerSec + 300
  ruler.style.width = total + 'px'
  ruler.innerHTML   = ''

  const step = pxPerSec >= 150 ? 0.5 : pxPerSec >= 80 ? 1 : 2
  for (let t = 0; t <= dur + step; t += step) {
    const mark = document.createElement('div')
    mark.className = 'ruler-mark'
    mark.style.left = `${t * pxPerSec}px`
    if (t % (step * 2) === 0) {
      mark.classList.add('major')
      mark.dataset.t = fmtTime(t)
    }
    ruler.appendChild(mark)
  }
}

function renderTracks() {
  const el  = document.getElementById('tl-tracks')
  const dur = State.project.duration
  const total = dur * pxPerSec + 300
  el.innerHTML = ''

  State.tracks.forEach(track => {
    const row = document.createElement('div')
    row.className = `tl-row tl-type-${track.type}`
    row.style.width   = total + 'px'
    row.dataset.track = track.id

    track.clips.forEach(clip => {
      const clipEl = document.createElement('div')
      clipEl.className = `tl-clip tl-clip-${track.type}${clip.id === State.selectedClipId ? ' selected' : ''}`
      clipEl.style.left  = `${clip.startTime * pxPerSec}px`
      clipEl.style.width = `${Math.max(clip.duration * pxPerSec, 12)}px`
      clipEl.dataset.clip = clip.id

      const speedBadge = (clip.speed && clip.speed !== 1) ? `<span class="clip-speed-badge">${clip.speed.toFixed(2)}×</span>` : ''
      clipEl.innerHTML = `
        <div class="clip-trim-left" data-trim-left="${clip.id}"></div>
        <span class="clip-name">${clip.name || 'Clip'}${speedBadge}</span>
        <div class="clip-resize-handle" data-resize="${clip.id}"></div>`

      // Keyframe markers for the selected object
      if (clip.id === State.selectedClipId) {
        const obj = State.canvasObjects[clip.id]
        if (obj) {
          const times = KM.getAllKeyframeTimes(obj)
          times.forEach(localT => {
            const kfEl = document.createElement('div')
            kfEl.className = 'kf-marker'
            kfEl.style.left = `${localT * pxPerSec}px`
            kfEl.title = `Keyframe @ ${localT.toFixed(2)}s`
            clipEl.appendChild(kfEl)
          })
        }
      }

      // Draw waveform for audio clips
      if (track.type === 'audio') {
        const waveform = getWaveform(clip.id)
        if (waveform) {
          const wfEl = _buildWaveformCanvas(waveform, Math.max(clip.duration * pxPerSec - 12, 10))
          clipEl.appendChild(wfEl)
        }
      }

      clipEl.addEventListener('mousedown', onClipMouseDown)
      row.appendChild(clipEl)
    })

    el.appendChild(row)
  })

  updatePlayheadUI(State.playhead)
}

// ── Controls ──────────────────────────────────────────────────────────────────
function bindControls() {
  document.getElementById('tl-zoom').addEventListener('input', e => {
    pxPerSec = parseInt(e.target.value)
    renderRuler()
    renderTracks()
  })

  document.getElementById('tl-duration').addEventListener('change', e => {
    State.project.duration = Math.max(0.5, parseFloat(e.target.value) || 10)
    renderRuler()
    renderTracks()
  })

  document.getElementById('btn-split').addEventListener('click', splitAtPlayhead)

  document.getElementById('tl-crossfade').addEventListener('change', e => {
    State.project.crossfadeDur = Math.max(0, parseFloat(e.target.value) || 0)
  })

  document.getElementById('btn-add-track').addEventListener('click', () => {
    UndoManager.push()
    const types = ['video','audio','overlay']
    const type  = types[State.tracks.length % 3]
    addTrack({
      id:    uid(),
      type,
      label: type.charAt(0).toUpperCase() + type.slice(1) + ' ' + (State.tracks.length + 1),
      clips: [],
    })
  })
}

// ── Playhead ──────────────────────────────────────────────────────────────────
function updatePlayheadUI(t) {
  const ph = document.getElementById('tl-playhead')
  ph.style.left = `${t * pxPerSec}px`
  document.getElementById('tl-timecode').textContent = fmtTime(t)
}

// ── Mouse interactions ────────────────────────────────────────────────────────
function onScrollAreaMouseDown(e) {
  // Click on ruler or empty row → move playhead
  if (e.target.classList.contains('ruler-mark') ||
      e.target.id === 'tl-ruler' ||
      e.target.classList.contains('tl-row')) {
    const x = getScrollX(e)
    setPlayhead(x / pxPerSec)
    dragState = { kind: 'playhead' }
    e.preventDefault()
  }
}

function onClipMouseDown(e) {
  if (e.target.dataset.trimLeft) {
    // Left-edge trim (in-point)
    e.stopPropagation()
    UndoManager.beginBatch()
    const clipId = e.target.dataset.trimLeft
    const clip   = getClip(clipId)
    dragState = {
      kind: 'trim-left', clipId, startX: e.clientX,
      origStart:  clip?.startTime    || 0,
      origDur:    clip?.duration     || 1,
      origOffset: clip?.videoOffset  || 0,
    }
    e.preventDefault()
    return
  }
  if (e.target.dataset.resize) {
    // Resize handle
    e.stopPropagation()
    UndoManager.beginBatch()
    const clipId = e.target.dataset.resize
    const clip   = getClip(clipId)
    dragState = { kind: 'resize', clipId, startX: e.clientX, origDur: clip?.duration || 1, origStart: clip?.startTime || 0 }
    e.preventDefault()
    return
  }
  // Clip drag
  e.stopPropagation()
  UndoManager.beginBatch()
  const clipEl  = e.currentTarget
  const clipId  = clipEl.dataset.clip
  const clip    = getClip(clipId)
  const relX    = e.clientX - clipEl.getBoundingClientRect().left
  dragState = { kind: 'clip', clipId, relX, origStart: clip?.startTime || 0 }
  selectClip(clipId)
  // Let properties panel know about this clip (especially for audio)
  if (clip) bus.emit('clip:props', clip)
  e.preventDefault()
}

function onMouseMove(e) {
  if (!dragState) return

  if (dragState.kind === 'playhead') {
    setPlayhead(getScrollX(e) / pxPerSec)
    _hideSnapIndicator()
  }
  else if (dragState.kind === 'clip') {
    const x      = getScrollX(e) - dragState.relX
    const rawT   = Math.max(0, x / pxPerSec)
    const gridT  = snap(rawT)
    const snapT  = snapToClips(gridT, dragState.clipId)
    updateClip(dragState.clipId, { startTime: snapT })
    _showSnapIndicatorIfSnapped(gridT, snapT)
  }
  else if (dragState.kind === 'resize') {
    const dx      = e.clientX - dragState.startX
    const newDur  = Math.max(0.1, dragState.origDur + dx / pxPerSec)
    const endTime = dragState.origStart + newDur
    const snapEnd = snapToClips(snap(endTime), dragState.clipId)
    updateClip(dragState.clipId, { duration: Math.max(0.1, snapEnd - dragState.origStart) })
    _showSnapIndicatorIfSnapped(snap(endTime), snapEnd)
  }
  else if (dragState.kind === 'trim-left') {
    const dx        = e.clientX - dragState.startX
    const rawStart  = Math.max(0, snap(dragState.origStart + dx / pxPerSec))
    const newStart  = snapToClips(rawStart, dragState.clipId)
    const realDelta = newStart - dragState.origStart
    const newDur    = Math.max(0.1, dragState.origDur - realDelta)
    const newOffset = Math.max(0, dragState.origOffset + realDelta)
    updateClip(dragState.clipId, { startTime: newStart, duration: newDur, videoOffset: newOffset })
    _showSnapIndicatorIfSnapped(rawStart, newStart)
  }
}

function onMouseUp() { dragState = null; _hideSnapIndicator() }

// ── Asset drag-and-drop onto timeline ─────────────────────────────────────────
function onDragOver(e) {
  if (!e.dataTransfer.types.includes('application/x-snapreel-asset')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
  const t = Math.max(0, snap(getScrollX(e) / pxPerSec))
  _showDropIndicator(t)
  document.getElementById('tl-tracks').classList.add('drop-target')
}

function onDrop(e) {
  if (!e.dataTransfer.types.includes('application/x-snapreel-asset')) return
  e.preventDefault()
  _hideDropIndicator()
  document.getElementById('tl-tracks').classList.remove('drop-target')
  const assetId = e.dataTransfer.getData('application/x-snapreel-asset')
  const asset   = State.assets.find(a => a.id === assetId)
  if (!asset) return
  const t = Math.max(0, snap(getScrollX(e) / pxPerSec))
  addToProject(asset, t)
}

function onDragLeave(e) {
  const scrollArea = document.getElementById('tl-scroll-area')
  if (!scrollArea.contains(e.relatedTarget)) {
    _hideDropIndicator()
    document.getElementById('tl-tracks').classList.remove('drop-target')
  }
}

function _showDropIndicator(t) {
  if (!_dropIndicator) return
  _dropIndicator.style.left    = `${t * pxPerSec}px`
  _dropIndicator.style.display = 'block'
}

function _hideDropIndicator() {
  if (_dropIndicator) _dropIndicator.style.display = 'none'
}

// ── Split at playhead ─────────────────────────────────────────────────────────
export function splitAtPlayhead() {
  const t = State.playhead
  // Check if any clip is actually splittable before pushing to undo
  let canSplit = false
  for (const track of State.tracks) {
    for (const clip of track.clips) {
      if (t > clip.startTime + 0.05 && t < clip.startTime + clip.duration - 0.05) {
        canSplit = true; break
      }
    }
    if (canSplit) break
  }
  if (!canSplit) return false

  UndoManager.push()
  let didSplit = false
  for (const track of State.tracks) {
    for (const clip of [...track.clips]) {
      if (t > clip.startTime + 0.05 && t < clip.startTime + clip.duration - 0.05) {
        splitClip(clip.id, t)
        didSplit = true
      }
    }
  }
  return didSplit
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function getScrollX(e) {
  const area = document.getElementById('tl-scroll-area')
  const rect = area.getBoundingClientRect()
  return e.clientX - rect.left + area.scrollLeft
}

function getClip(clipId) {
  for (const t of State.tracks) {
    const c = t.clips.find(c => c.id === clipId)
    if (c) return c
  }
  return null
}

// ── Snap indicator ────────────────────────────────────────────────────────────
function _showSnapIndicatorIfSnapped(rawT, snappedT) {
  if (!_snapIndicator) return
  const SNAP_THRESHOLD = 0.15
  if (Math.abs(rawT - snappedT) > 0.001 && Math.abs(rawT - snappedT) <= SNAP_THRESHOLD) {
    _snapIndicator.style.left    = `${snappedT * pxPerSec}px`
    _snapIndicator.style.display = 'block'
  } else {
    _hideSnapIndicator()
  }
}

function _hideSnapIndicator() {
  if (_snapIndicator) _snapIndicator.style.display = 'none'
}

function snap(t, grid = 0.05) {
  return Math.round(t / grid) * grid
}

// Snap t to the nearest clip edge across all tracks (excluding excludeId).
// Returns the original t if no nearby edge is found within threshold.
function snapToClips(t, excludeId, threshold = 0.15) {
  let best = null, bestDist = threshold
  for (const track of State.tracks) {
    for (const clip of track.clips) {
      if (clip.id === excludeId) continue
      for (const edge of [clip.startTime, clip.startTime + clip.duration]) {
        const d = Math.abs(t - edge)
        if (d < bestDist) { bestDist = d; best = edge }
      }
    }
  }
  return best ?? t
}

function fmtTime(s) {
  const m = Math.floor(s / 60)
  const sec = (s % 60).toFixed(1).padStart(4, '0')
  return `${m}:${sec}`
}

// ── Waveform canvas ───────────────────────────────────────────────────────────
function _buildWaveformCanvas(peaks, width) {
  const height = 26
  const cvs    = document.createElement('canvas')
  cvs.className   = 'clip-waveform'
  cvs.width       = Math.round(width)
  cvs.height      = height
  cvs.style.position = 'absolute'
  cvs.style.left     = '0'
  cvs.style.top      = '0'
  cvs.style.width    = '100%'
  cvs.style.height   = '100%'
  cvs.style.pointerEvents = 'none'

  const ctx  = cvs.getContext('2d')
  const mid  = height / 2
  const barW = width / peaks.length

  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = 'rgba(255,255,255,0.55)'

  for (let i = 0; i < peaks.length; i++) {
    const h = Math.max(1, peaks[i] * mid)
    ctx.fillRect(i * barW, mid - h, Math.max(1, barW - 0.5), h * 2)
  }

  return cvs
}
