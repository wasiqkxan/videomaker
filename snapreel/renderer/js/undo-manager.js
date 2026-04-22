/**
 * undo-manager.js — Snapshot-based undo / redo + named version history.
 *
 * push()         — before a discrete one-shot mutation
 * beginBatch()   — at START of continuous interaction (drag, slider)
 * endBatch()     — at END of continuous interaction
 * undo() / redo()
 * saveVersion(name)    — pin a named snapshot to the version list
 * restoreVersion(idx)  — jump to any named version
 */

import { State, bus } from './state.js'
import * as CM          from './canvas-manager.js'
import * as AudioEngine from './audio-engine.js'

const MAX = 50

const _history = []   // snapshots before each action
const _future  = []   // redo stack
let   _batch   = false

// Named version history (persists beyond undo/redo)
const _versions = []

// ── Public API — undo / redo ──────────────────────────────────────────────────

export function push() {
  if (_batch) return
  _history.push(_capture())
  if (_history.length > MAX) _history.shift()
  _future.length = 0
  _refreshUI()
}

export function beginBatch() {
  if (_batch) return
  _batch = true
  _history.push(_capture())
  if (_history.length > MAX) _history.shift()
  _future.length = 0
  _refreshUI()
}

export function endBatch() {
  _batch = false
}

export async function undo() {
  if (!_history.length) return
  _future.push(_capture())
  await _restore(_history.pop())
  _refreshUI()
}

export async function redo() {
  if (!_future.length) return
  _history.push(_capture())
  await _restore(_future.pop())
  _refreshUI()
}

export function canUndo() { return _history.length > 0 }
export function canRedo() { return _future.length  > 0 }

// ── Version history ───────────────────────────────────────────────────────────

/** Pin the current state as a named version. */
export function saveVersion(name) {
  const snap = _capture()
  _versions.push({
    name:      name || `Version ${_versions.length + 1}`,
    timestamp: Date.now(),
    snap,
  })
  bus.emit('versions:changed', getVersionList())
}

/** Restore to a previously saved version (by index in _versions). */
export async function restoreVersion(idx) {
  const entry = _versions[idx]
  if (!entry) return
  _history.push(_capture())
  if (_history.length > MAX) _history.shift()
  _future.length = 0
  await _restore(entry.snap)
  _refreshUI()
}

/** Delete a saved version by index. */
export function deleteVersion(idx) {
  if (idx >= 0 && idx < _versions.length) {
    _versions.splice(idx, 1)
    bus.emit('versions:changed', getVersionList())
  }
}

export function getVersionList() {
  return _versions.map((v, i) => ({
    name:      v.name,
    timestamp: v.timestamp,
    index:     i,
  }))
}

// ── Snapshot ──────────────────────────────────────────────────────────────────

function _capture() {
  return {
    state: {
      project:          JSON.parse(JSON.stringify(State.project)),
      assets:           JSON.parse(JSON.stringify(State.assets)),
      tracks:           JSON.parse(JSON.stringify(State.tracks)),
      playhead:         State.playhead,
      selectedClipId:   State.selectedClipId,
      selectedObjectId: State.selectedObjectId,
    },
    objects: CM.captureObjects(),
  }
}

// ── Restore ───────────────────────────────────────────────────────────────────

async function _restore(snap) {
  bus.emit('undo:stop-playback')

  State.project        = snap.state.project
  State.assets         = snap.state.assets
  State.tracks         = snap.state.tracks
  State.playhead       = snap.state.playhead
  State.selectedClipId = snap.state.selectedClipId

  await CM.restoreObjects(snap.objects, State.assets, State.tracks)
  AudioEngine.syncToState(State.tracks, State.assets)

  const durInput = document.getElementById('tl-duration')
  if (durInput) durInput.value = State.project.duration

  bus.emit('tracks:changed',     State.tracks)
  bus.emit('background:changed', State.project.background)
  bus.emit('resolution:changed', State.project.resolution)
  bus.emit('playhead:changed',   State.playhead)
  bus.emit('assets:changed',     State.assets)

  const canvas = CM.getCanvas()
  if (canvas) {
    canvas.discardActiveObject()
    const targetId = snap.state.selectedObjectId
    if (targetId && State.canvasObjects[targetId]) {
      State.selectedObjectId = targetId
      canvas.setActiveObject(State.canvasObjects[targetId])
      bus.emit('object:selected', CM.getProps(State.canvasObjects[targetId]))
    } else {
      State.selectedObjectId = null
      bus.emit('selection:changed', null)
    }
    canvas.renderAll()
  }
}

// ── Toolbar button state ──────────────────────────────────────────────────────

function _refreshUI() {
  const u = document.getElementById('btn-undo')
  const r = document.getElementById('btn-redo')
  if (u) u.disabled = !canUndo()
  if (r) r.disabled = !canRedo()
}
