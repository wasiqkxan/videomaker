/**
 * timeline.js — Timeline component.
 * Renders ruler + tracks, handles playhead drag, clip drag & resize.
 * v2 additions: Track Lock/Hide, Ripple Edit, Gap Removal, Overlap Highlighting,
 *               Beat Markers on ruler.
 */

import { State, bus, setPlayhead, updateClip, updateTrack, selectClip, splitClip, addTrack, uid, setBeatMarkers, removeClip } from './state.js'
import { getWaveform } from './audio-engine.js'
import * as UndoManager from './undo-manager.js'
import { addToProject } from './assets-panel.js'
import * as KM from './keyframe-manager.js'
import * as CM from './canvas-manager.js'

let pxPerSec = 100   // pixels per second (zoom)

// ── Drag state ────────────────────────────────────────────────────────────────
let dragState = null   // null | { kind:'playhead'|'clip'|'resize'|'trim-left', ... }
let _snapIndicator = null
let _dropIndicator = null

// ── Ripple mode ───────────────────────────────────────────────────────────────
let _rippleMode = false

// ── Context menu ──────────────────────────────────────────────────────────────
let _ctxMenu     = null
let _ctxClipId   = null

// ── Init ─────────────────────────────────────────────────────────────────────
export function init() {
  render()
  bindControls()

  bus.on('tracks:changed',   render)
  bus.on('playhead:changed', updatePlayheadUI)
  bus.on('audio:loaded',     () => renderTracks())
  bus.on('beatmarkers:changed', () => renderRuler())

  const scrollArea = document.getElementById('tl-scroll-area')
  scrollArea.addEventListener('mousedown', onScrollAreaMouseDown)
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup',   onMouseUp)

  _snapIndicator = document.createElement('div')
  _snapIndicator.id = 'tl-snap-indicator'
  scrollArea.appendChild(_snapIndicator)

  _dropIndicator = document.createElement('div')
  _dropIndicator.id = 'tl-drop-indicator'
  scrollArea.appendChild(_dropIndicator)

  scrollArea.addEventListener('dragover',  onDragOver)
  scrollArea.addEventListener('drop',      onDrop)
  scrollArea.addEventListener('dragleave', onDragLeave)

  _initContextMenu()
}

function _initContextMenu() {
  _ctxMenu = document.createElement('div')
  _ctxMenu.id = 'tl-ctx-menu'
  _ctxMenu.className = 'tl-ctx-menu hidden'
  _ctxMenu.innerHTML = `
    <button class="tl-ctx-item" data-action="remove-gaps">⊐ Remove All Gaps</button>
    <div class="tl-ctx-sep"></div>
    <button class="tl-ctx-item tl-ctx-danger" data-action="delete">🗑 Delete Clip</button>`
  document.body.appendChild(_ctxMenu)

  _ctxMenu.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]')
    if (!btn) return
    if (btn.dataset.action === 'delete' && _ctxClipId) {
      UndoManager.push()
      CM.removeClipById(_ctxClipId)
      removeClip(_ctxClipId)
    } else if (btn.dataset.action === 'remove-gaps') {
      UndoManager.push()
      removeGaps()
    }
    _hideCtxMenu()
  })

  document.addEventListener('mousedown', e => {
    if (_ctxMenu && !_ctxMenu.contains(e.target)) _hideCtxMenu()
  })
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') _hideCtxMenu()
  })
}

function _showCtxMenu(e, clipId) {
  _ctxClipId = clipId
  // Position off-screen first so we can measure, then clamp to viewport
  _ctxMenu.style.left = '-9999px'
  _ctxMenu.style.top  = '-9999px'
  _ctxMenu.classList.remove('hidden')
  const mw = _ctxMenu.offsetWidth  || 160
  const mh = _ctxMenu.offsetHeight || 40
  _ctxMenu.style.left = Math.min(e.clientX, window.innerWidth  - mw - 8) + 'px'
  _ctxMenu.style.top  = Math.min(e.clientY, window.innerHeight - mh - 8) + 'px'
}

function _hideCtxMenu() {
  _ctxMenu?.classList.add('hidden')
  _ctxClipId = null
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
  el.innerHTML = State.tracks.map(t => {
    const locked  = t.locked  ? 'active' : ''
    const hidden  = t.hidden  ? 'active' : ''
    const bgFlag  = t.background ? 'active' : ''
    return `
    <div class="tl-label tl-type-${t.type}${t.hidden ? ' tl-track-hidden' : ''}" data-track-id="${t.id}">
      <div class="tl-label-dot"></div>
      <span class="tl-label-name">${t.label}</span>
      <div class="tl-label-icons">
        <button class="tl-icon-btn tl-lock-btn ${locked}" data-track="${t.id}" data-action="lock"  title="Lock track (prevent edits)">${t.locked ? '🔒' : '🔓'}</button>
        <button class="tl-icon-btn tl-eye-btn  ${hidden}" data-track="${t.id}" data-action="hide"  title="Hide track">${t.hidden ? '🚫' : '👁'}</button>
      </div>
    </div>`
  }).join('')

  // Wire icon buttons
  el.querySelectorAll('.tl-icon-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation()
      const trackId = btn.dataset.track
      const action  = btn.dataset.action
      const track   = State.tracks.find(t => t.id === trackId)
      if (!track) return
      if (action === 'lock') updateTrack(trackId, { locked:  !track.locked })
      if (action === 'hide') updateTrack(trackId, { hidden:  !track.hidden })
    })
  })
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

  // Beat markers
  for (const bt of (State.beatMarkers || [])) {
    const bm = document.createElement('div')
    bm.className   = 'ruler-beat'
    bm.style.left  = `${bt * pxPerSec}px`
    bm.title       = `Beat @ ${bt.toFixed(2)}s`
    ruler.appendChild(bm)
  }
}

function renderTracks() {
  const el  = document.getElementById('tl-tracks')
  const dur = State.project.duration
  const total = dur * pxPerSec + 300
  el.innerHTML = ''

  State.tracks.forEach(track => {
    const row = document.createElement('div')
    row.className = `tl-row tl-type-${track.type}${track.hidden ? ' tl-row-hidden' : ''}${track.locked ? ' tl-row-locked' : ''}`
    row.style.width   = total + 'px'
    row.dataset.track = track.id

    // Build overlap set for this track
    const overlapIds = _getOverlappingClipIds(track.clips)

    track.clips.forEach(clip => {
      const isOverlap = overlapIds.has(clip.id)
      const clipEl = document.createElement('div')
      const clipTypeClass = clip.clipType || track.type
      clipEl.className = `tl-clip tl-clip-${clipTypeClass}${clip.id === State.selectedClipId ? ' selected' : ''}${isOverlap ? ' tl-clip-overlap' : ''}`
      clipEl.style.left  = `${clip.startTime * pxPerSec}px`
      clipEl.style.width = `${Math.max(clip.duration * pxPerSec, 12)}px`
      clipEl.dataset.clip = clip.id

      const speedBadge = (clip.speed && clip.speed !== 1) ? `<span class="clip-speed-badge">${clip.speed.toFixed(2)}×</span>` : ''
      const CLIP_ICONS = { image: '🖼', video: '🎥', audio: '🎵', overlay: '✍' }
      const clipIcon = clip.role === 'caption' ? '💬' : (CLIP_ICONS[clip.clipType || track.type] || '')
      clipEl.innerHTML = `
        <div class="clip-trim-left" data-trim-left="${clip.id}"></div>
        <span class="clip-name"><span class="clip-icon">${clipIcon}</span>${clip.name || 'Clip'}${speedBadge}</span>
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

      // Waveform for audio clips
      if (track.type === 'audio') {
        const waveform = getWaveform(clip.id)
        if (waveform) {
          const wfEl = _buildWaveformCanvas(waveform, Math.max(clip.duration * pxPerSec - 12, 10))
          clipEl.appendChild(wfEl)
        }
      }

      if (!track.locked) {
        clipEl.addEventListener('mousedown', onClipMouseDown)
        clipEl.addEventListener('contextmenu', e => {
          e.preventDefault()
          e.stopPropagation()
          _showCtxMenu(e, clip.id)
        })
      }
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

  // Ripple edit toggle
  const rippleBtn = document.getElementById('btn-ripple')
  if (rippleBtn) {
    rippleBtn.addEventListener('click', () => {
      _rippleMode = !_rippleMode
      rippleBtn.classList.toggle('active', _rippleMode)
      rippleBtn.title = _rippleMode ? 'Ripple Edit: ON — moving a clip shifts all clips after it' : 'Ripple Edit: OFF'
    })
  }

}

// ── Playhead ──────────────────────────────────────────────────────────────────
function updatePlayheadUI(t) {
  const ph = document.getElementById('tl-playhead')
  ph.style.left = `${t * pxPerSec}px`
  const tc = fmtTime(t)
  document.getElementById('tl-timecode').textContent = tc
  const tooltip = document.getElementById('tl-ph-tooltip')
  if (tooltip) tooltip.textContent = tc
}

// ── Mouse interactions ────────────────────────────────────────────────────────
function onScrollAreaMouseDown(e) {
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
    e.stopPropagation()
    UndoManager.beginBatch()
    const clipId = e.target.dataset.resize
    const clip   = getClip(clipId)
    dragState = { kind: 'resize', clipId, startX: e.clientX, origDur: clip?.duration || 1, origStart: clip?.startTime || 0 }
    e.preventDefault()
    return
  }
  e.stopPropagation()
  UndoManager.beginBatch()
  const clipEl  = e.currentTarget
  const clipId  = clipEl.dataset.clip
  const clip    = getClip(clipId)
  const relX    = e.clientX - clipEl.getBoundingClientRect().left
  clipEl.classList.add('dragging')
  dragState = { kind: 'clip', clipId, el: clipEl, relX, origStart: clip?.startTime || 0, trackId: _trackIdForClip(clipId) }
  selectClip(clipId)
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
    const delta  = snapT - dragState.origStart

    updateClip(dragState.clipId, { startTime: snapT })
    _showSnapIndicatorIfSnapped(gridT, snapT)

    // Ripple: shift all clips after the moved clip on the same track
    if (_rippleMode && dragState.trackId && Math.abs(delta) > 0.001) {
      const track = State.tracks.find(t => t.id === dragState.trackId)
      if (track) {
        for (const c of track.clips) {
          if (c.id === dragState.clipId) continue
          if (c.startTime >= dragState.origStart) {
            updateClip(c.id, { startTime: Math.max(0, c.startTime + delta) })
          }
        }
      }
      dragState.origStart = snapT
    }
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

function onMouseUp() {
  if (dragState?.el) dragState.el.classList.remove('dragging')
  dragState = null
  _hideSnapIndicator()
}

// ── Asset drag-and-drop onto timeline ─────────────────────────────────────────
function _hasAssetDrag(e) {
  return e.dataTransfer.types.includes('application/x-snapreel-assets') ||
         e.dataTransfer.types.includes('application/x-snapreel-asset')
}

function onDragOver(e) {
  if (!_hasAssetDrag(e)) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'copy'
  const t = Math.max(0, snap(getScrollX(e) / pxPerSec))
  _showDropIndicator(t)
  document.getElementById('tl-tracks').classList.add('drop-target')
}

function onDrop(e) {
  if (!_hasAssetDrag(e)) return
  e.preventDefault()
  _hideDropIndicator()
  document.getElementById('tl-tracks').classList.remove('drop-target')
  const t = Math.max(0, snap(getScrollX(e) / pxPerSec))

  // Resolve the list of asset IDs (multi or single)
  let assetIds = []
  const multiRaw = e.dataTransfer.getData('application/x-snapreel-assets')
  if (multiRaw) {
    try { assetIds = JSON.parse(multiRaw) } catch {}
  }
  if (!assetIds.length) {
    const singleId = e.dataTransfer.getData('application/x-snapreel-asset')
    if (singleId) assetIds = [singleId]
  }

  assetIds.forEach(id => {
    const asset = State.assets.find(a => a.id === id)
    if (asset) addToProject(asset, t)
  })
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
  let canSplit = false
  for (const track of State.tracks) {
    if (track.locked) continue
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
    if (track.locked) continue
    for (const clip of [...track.clips]) {
      if (t > clip.startTime + 0.05 && t < clip.startTime + clip.duration - 0.05) {
        splitClip(clip.id, t)
        didSplit = true
      }
    }
  }
  return didSplit
}

// ── Gap Removal ───────────────────────────────────────────────────────────────
export function removeGaps() {
  for (const track of State.tracks) {
    if (track.locked || track.clips.length === 0) continue
    const sorted = [...track.clips].sort((a, b) => a.startTime - b.startTime)
    let cursor = 0
    for (const clip of sorted) {
      if (clip.startTime > cursor + 0.01) {
        updateClip(clip.id, { startTime: cursor })
      }
      cursor = (clip.startTime) + clip.duration
    }
  }
}

// ── Overlap detection ─────────────────────────────────────────────────────────
function _getOverlappingClipIds(clips) {
  const ids = new Set()
  for (let i = 0; i < clips.length; i++) {
    for (let j = i + 1; j < clips.length; j++) {
      const a = clips[i], b = clips[j]
      // Overlaps if one starts before the other ends
      if (a.startTime < b.startTime + b.duration - 0.01 &&
          b.startTime < a.startTime + a.duration - 0.01) {
        ids.add(a.id)
        ids.add(b.id)
      }
    }
  }
  return ids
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

function _trackIdForClip(clipId) {
  for (const t of State.tracks) {
    if (t.clips.some(c => c.id === clipId)) return t.id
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

function snapToClips(t, excludeId, threshold = 0.15) {
  // Also snap to beat markers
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
  for (const bt of (State.beatMarkers || [])) {
    const d = Math.abs(t - bt)
    if (d < bestDist) { bestDist = d; best = bt }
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
