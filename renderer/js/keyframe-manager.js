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

// ── Easing presets ────────────────────────────────────────────────────────────
// cp = [cx1, cy1, cx2, cy2] for CSS cubic-bezier representation (display only)
export const EASINGS = [
  { id: 'linear',      label: 'Linear',   abbr: 'Lin',  cp: [0, 0, 1, 1] },
  { id: 'ease-in',     label: 'Ease In',  abbr: 'EI',   cp: [0.42, 0, 1, 1] },
  { id: 'ease-out',    label: 'Ease Out', abbr: 'EO',   cp: [0, 0, 0.58, 1] },
  { id: 'ease-in-out', label: 'Ease I/O', abbr: 'EIO',  cp: [0.42, 0, 0.58, 1] },
  { id: 'spring',      label: 'Spring',   abbr: 'Spr',  cp: [0.175, 0.885, 0.32, 1.275] },
  { id: 'bounce',      label: 'Bounce',   abbr: 'Bnc',  cp: null },
  { id: 'custom',      label: 'Custom',   abbr: '∿',    cp: null },
]

// ── CRUD ─────────────────────────────────────────────────────────────────────

function _kf(obj) {
  if (!obj._keyframes) obj._keyframes = {}
  return obj._keyframes
}

export function addKeyframe(obj, prop, localT, value, easing = 'ease-in-out') {
  const frames = _kf(obj)
  if (!frames[prop]) frames[prop] = []
  const idx = frames[prop].findIndex(k => Math.abs(k.t - localT) < 0.025)
  if (idx >= 0) {
    frames[prop][idx] = { ...frames[prop][idx], t: localT, v: value }
  } else {
    frames[prop].push({ t: localT, v: value, easing })
  }
  frames[prop].sort((a, b) => a.t - b.t)
}

export function setKeyframeEasing(obj, prop, t, easing, customCP) {
  const frames = _kf(obj)
  if (!frames[prop]) return
  const kf = frames[prop].find(k => Math.abs(k.t - t) < 0.025)
  if (!kf) return
  kf.easing = easing
  if (easing === 'custom' && customCP) kf.cp = [...customCP]
  else if (easing !== 'custom') delete kf.cp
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
      const ease = _getEasingFn(a.easing || 'ease-in-out', a.cp)
      return a.v + (b.v - a.v) * ease(p)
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

function _getEasingFn(easing, cp) {
  switch (easing) {
    case 'linear':      return p => p
    case 'ease-in':     return p => p * p * p
    case 'ease-out':    return p => 1 - Math.pow(1 - p, 3)
    case 'ease-in-out': return p => p < 0.5 ? 4*p*p*p : 1 - Math.pow(-2*p+2, 3)/2
    case 'spring':      return _springFn
    case 'bounce':      return _bounceFn
    case 'custom':      return cp ? cubicBezierFn(cp[0], cp[1], cp[2], cp[3]) : (p => p)
    default:            return p => p < 0.5 ? 4*p*p*p : 1 - Math.pow(-2*p+2, 3)/2
  }
}

function _springFn(p) {
  if (p === 0) return 0
  if (p === 1) return 1
  return Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * (2 * Math.PI / 3)) + 1
}

function _bounceFn(p) {
  const n = 7.5625, d = 2.75
  if (p < 1/d)     return n * p * p
  if (p < 2/d)     return n * (p -= 1.5/d)   * p + 0.75
  if (p < 2.5/d)   return n * (p -= 2.25/d)  * p + 0.9375
                   return n * (p -= 2.625/d)  * p + 0.984375
}

/** CSS cubic-bezier solver — P0=(0,0), P3=(1,1), P1=(cx1,cy1), P2=(cx2,cy2). */
export function cubicBezierFn(cx1, cy1, cx2, cy2) {
  function bx(t) { return ((1 - 3*cx2 + 3*cx1)*t + (3*cx2 - 6*cx1))*t*t + 3*cx1*t }
  function bxd(t){ return ((3 - 9*cx2 + 9*cx1)*t + (6*cx2 - 12*cx1))*t + 3*cx1 }
  function by(t) { return ((1 - 3*cy2 + 3*cy1)*t + (3*cy2 - 6*cy1))*t*t + 3*cy1*t }
  function tForX(x) {
    let t = x
    for (let i = 0; i < 10; i++) {
      const dx = bxd(t)
      if (Math.abs(dx) < 1e-8) break
      t = Math.max(0, Math.min(1, t - (bx(t) - x) / dx))
    }
    return t
  }
  return p => (p <= 0) ? 0 : (p >= 1) ? 1 : by(tForX(p))
}
