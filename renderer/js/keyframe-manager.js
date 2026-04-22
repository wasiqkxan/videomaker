/**
 * keyframe-manager.js — Per-object property keyframes for opacity, position, scale.
 *
 * Keyframes live on each Fabric object as obj._keyframes:
 *   { opacity: [{t, v}], left: [{t, v}], top: [{t, v}], scaleX: [{t, v}], scaleY: [{t, v}] }
 *
 * t = seconds relative to clip.startTime
 * v = native (unscaled) value for left/top/scaleX/scaleY; raw value for opacity
 *
 * Usage:
 *   addKeyframe(obj, 'opacity', localT, 0.5)      — add / update at time
 *   removeKeyframe(obj, 'opacity', localT)         — delete nearest keyframe
 *   applyKeyframes(obj, globalT)                   — apply interpolated values to obj
 *   getCurrentNativeValue(obj, 'left')             — read current value in native coords
 */

import { getClipById } from './state.js'
import { getScale }    from './canvas-manager.js'

export const KEYFRAMEABLE = [
  { prop: 'opacity', label: 'Opacity', format: v => `${Math.round(v * 100)}%`   },
  { prop: 'left',    label: 'X Pos',   format: v => `${Math.round(v)}px`         },
  { prop: 'top',     label: 'Y Pos',   format: v => `${Math.round(v)}px`         },
  { prop: 'scaleX',  label: 'Scale X', format: v => `${v.toFixed(2)}×`           },
  { prop: 'scaleY',  label: 'Scale Y', format: v => `${v.toFixed(2)}×`           },
]

// ── CRUD ─────────────────────────────────────────────────────────────────────

function _kf(obj) {
  if (!obj._keyframes) obj._keyframes = {}
  return obj._keyframes
}

export function addKeyframe(obj, prop, localT, value) {
  const frames = _kf(obj)
  if (!frames[prop]) frames[prop] = []
  const idx = frames[prop].findIndex(k => Math.abs(k.t - localT) < 0.025)
  if (idx >= 0) frames[prop][idx] = { t: localT, v: value }
  else           frames[prop].push({ t: localT, v: value })
  frames[prop].sort((a, b) => a.t - b.t)
}

export function removeKeyframe(obj, prop, localT) {
  const frames = _kf(obj)
  if (!frames[prop]) return
  frames[prop] = frames[prop].filter(k => Math.abs(k.t - localT) >= 0.025)
  if (!frames[prop].length) delete frames[prop]
}

export function clearAllKeyframes(obj) {
  obj._keyframes = {}
}

// ── Interpolation ─────────────────────────────────────────────────────────────

export function getValueAtTime(obj, prop, localT) {
  const arr = obj._keyframes?.[prop]
  if (!arr?.length) return null
  if (localT <= arr[0].t)                 return arr[0].v
  if (localT >= arr[arr.length - 1].t)   return arr[arr.length - 1].v
  for (let i = 0; i < arr.length - 1; i++) {
    const a = arr[i], b = arr[i + 1]
    if (localT >= a.t && localT <= b.t) {
      const p = (localT - a.t) / (b.t - a.t)
      return a.v + (b.v - a.v) * _easeInOut(p)
    }
  }
  return null
}

/**
 * Apply all keyframed properties to obj for global playhead time globalT.
 * Called from animator.js per frame, BEFORE transition opacity is applied.
 */
export function applyKeyframes(obj, globalT) {
  const clip = getClipById(obj._clipId)
  if (!clip || !obj._keyframes) return
  const scale  = getScale()
  const localT = globalT - clip.startTime
  if (localT < 0) return

  for (const { prop } of KEYFRAMEABLE) {
    const v = getValueAtTime(obj, prop, localT)
    if (v === null) continue
    if (prop === 'left' || prop === 'top') {
      obj[prop] = v * scale
    } else if (prop === 'scaleX' || prop === 'scaleY') {
      obj[prop] = v * scale
    } else {
      obj[prop] = v   // opacity — unitless
    }
  }
  obj.setCoords()
}

/** Read current canvas value in native (unscaled) coords for storage in a keyframe. */
export function getCurrentNativeValue(obj, prop) {
  const scale = getScale()
  if (prop === 'left'  || prop === 'top')   return obj[prop] / scale
  if (prop === 'scaleX'|| prop === 'scaleY') return obj[prop] / scale
  return obj[prop] ?? 1
}

/** True if this object has at least one keyframe on any property. */
export function hasKeyframes(obj) {
  if (!obj._keyframes) return false
  return Object.values(obj._keyframes).some(arr => arr?.length > 0)
}

/** Get all keyframes sorted by time across all properties, for timeline display. */
export function getAllKeyframeTimes(obj) {
  if (!obj._keyframes) return []
  const times = new Set()
  for (const arr of Object.values(obj._keyframes)) {
    arr?.forEach(k => times.add(k.t))
  }
  return [...times].sort((a, b) => a - b)
}

// ── Serialization helpers (used by canvas-manager captureObjects) ─────────────

export function captureKeyframes(obj) {
  if (!obj._keyframes) return {}
  return JSON.parse(JSON.stringify(obj._keyframes))
}

export function restoreKeyframes(obj, data) {
  obj._keyframes = data ? JSON.parse(JSON.stringify(data)) : {}
}

// ── Easing ────────────────────────────────────────────────────────────────────

function _easeInOut(p) {
  return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2
}
