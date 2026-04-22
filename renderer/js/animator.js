/**
 * animator.js — GSAP entrance + exit animations + transitions + keyframes.
 */

import { State, getClipById, getTrackForClip } from './state.js'
import { getCanvas, getScale }                  from './canvas-manager.js'
import * as KM                                  from './keyframe-manager.js'

// clipId → { left, top, scaleX, scaleY, opacity, angle }
const originals = new Map()

export const ANIMATIONS = [
  { id: 'none',      label: 'None'      },
  { id: 'fadeIn',    label: 'Fade In'   },
  { id: 'slideRight',label: 'Slide ←'  },
  { id: 'slideLeft', label: 'Slide →'  },
  { id: 'slideUp',   label: 'Slide ↑'  },
  { id: 'zoomIn',    label: 'Zoom In'  },
  { id: 'zoomOut',   label: 'Zoom Out' },
  { id: 'bounce',    label: 'Bounce'   },
  { id: 'rotate',    label: 'Rotate'   },
  { id: 'flip',      label: 'Flip X'   },
]

// ── Capture resting state ─────────────────────────────────────────────────────
export function captureOriginals() {
  const canvas = getCanvas()
  originals.clear()
  canvas?.getObjects().forEach(obj => {
    if (obj._clipId) {
      originals.set(obj._clipId, {
        left:    obj._origLeft   !== undefined ? obj._origLeft   * getScale() : obj.left,
        top:     obj._origTop    !== undefined ? obj._origTop    * getScale() : obj.top,
        scaleX:  obj._origScaleX !== undefined ? obj._origScaleX * getScale() : obj.scaleX,
        scaleY:  obj._origScaleY !== undefined ? obj._origScaleY * getScale() : obj.scaleY,
        opacity: obj.opacity ?? 1,
        angle:   obj.angle  ?? 0,
      })
    }
  })
}

// ── Prepare all objects for playback from a given start time ──────────────────
export function preparePlayback(playhead) {
  captureOriginals()
  const canvas = getCanvas()

  canvas?.getObjects().forEach(obj => {
    if (!obj._clipId) return
    const clip = getClipById(obj._clipId)
    if (!clip) return

    if (obj._type !== 'video') {
      obj.visible = playhead >= clip.startTime && playhead < clip.startTime + clip.duration
    }

    if (!obj._anim || obj._anim === 'none') return
    if (playhead <= clip.startTime) {
      _snapToFrom(obj)
    }
  })

  canvas?.renderAll()
}

// ── Trigger entrance animation for one clip ────────────────────────────────────
export function triggerEntrance(clipId) {
  const canvas = getCanvas()
  const obj    = canvas?.getObjects().find(o => o._clipId === clipId)
  if (!obj || !obj._anim || obj._anim === 'none') return

  const orig = originals.get(clipId)
  if (!orig) return

  const dur  = obj._animDur ?? 0.6
  const ease = _ease(obj._anim)
  const upd  = () => { obj.setCoords(); canvas.renderAll() }

  _snapToFrom(obj)
  canvas.renderAll()

  switch (obj._anim) {
    case 'fadeIn':
      gsap.to(obj, { opacity: orig.opacity, duration: dur, ease, onUpdate: upd })
      break
    case 'slideRight':
      gsap.to(obj, { opacity: orig.opacity, left: orig.left, duration: dur, ease, onUpdate: upd })
      break
    case 'slideLeft':
      gsap.to(obj, { opacity: orig.opacity, left: orig.left, duration: dur, ease, onUpdate: upd })
      break
    case 'slideUp':
      gsap.to(obj, { opacity: orig.opacity, top: orig.top, duration: dur, ease, onUpdate: upd })
      break
    case 'zoomIn':
      gsap.to(obj, { opacity: orig.opacity, scaleX: orig.scaleX, scaleY: orig.scaleY, duration: dur, ease, onUpdate: upd })
      break
    case 'zoomOut':
      gsap.to(obj, { opacity: orig.opacity, scaleX: orig.scaleX, scaleY: orig.scaleY, duration: dur, ease, onUpdate: upd })
      break
    case 'bounce':
      gsap.to(obj, { opacity: orig.opacity, top: orig.top, duration: dur, ease: 'bounce.out', onUpdate: upd })
      break
    case 'rotate':
      gsap.to(obj, { opacity: orig.opacity, angle: orig.angle, duration: dur, ease: 'back.out(1.7)', onUpdate: upd })
      break
    case 'flip':
      gsap.to(obj, { opacity: orig.opacity, scaleX: orig.scaleX, duration: dur, ease: 'power2.inOut', onUpdate: upd })
      break
    default:
      break
  }
}

// ── Reset all objects to resting state ────────────────────────────────────────
export function resetToOriginals() {
  gsap.killTweensOf('*')
  const canvas = getCanvas()

  for (const [clipId, orig] of originals) {
    const obj = canvas?.getObjects().find(o => o._clipId === clipId)
    if (!obj) continue
    obj.set(orig)
    obj.visible = true
    obj.setCoords()
  }
  canvas?.renderAll()
}

export function previewOne(clipId) {
  captureOriginals()
  triggerEntrance(clipId)
}

// ── Apply transitions + crossfade during live playback ────────────────────────
export function applyLiveCrossfade(t) {
  const canvas = getCanvas()
  if (!canvas) return

  canvas.getObjects().forEach(obj => {
    if (!obj._clipId) return
    const clip = getClipById(obj._clipId)
    if (!clip) return
    const orig = originals.get(obj._clipId)
    if (!orig) return

    const elapsed = t - clip.startTime
    const remain  = (clip.startTime + clip.duration) - t

    if (obj._type !== 'video') {
      if (elapsed < 0 || remain < 0) {
        obj.visible = false
        return
      }
      obj.visible = true
    } else if (elapsed < 0 || remain < 0) {
      return
    }

    const transIn  = obj._transIn  || 'none'
    const transOut = obj._transOut || 'none'
    const inDur    = obj._transInDur  ?? 0.3
    const outDur   = obj._transOutDur ?? 0.3
    const hasActiveEntrance = obj._anim && obj._anim !== 'none' && elapsed < (obj._animDur ?? 0.6)

    let opacityMult = 1
    const scale     = getScale()

    // Transition in
    if (elapsed < inDur && inDur > 0 && !hasActiveEntrance) {
      const p = elapsed / inDur
      if (transIn === 'fade')        opacityMult = Math.min(opacityMult, p)
      if (transIn === 'slide')       { obj.left = (orig.left - 120 * scale) + 120 * scale * _easeOut3(p); opacityMult = Math.min(opacityMult, p) }
      if (transIn === 'slide-right') { obj.left = (orig.left + 120 * scale) - 120 * scale * _easeOut3(p); opacityMult = Math.min(opacityMult, p) }
      if (transIn === 'zoom')        { const s = 0.05 + 0.95 * _easeOut3(p); obj.scaleX = orig.scaleX * s; obj.scaleY = orig.scaleY * s; opacityMult = Math.min(opacityMult, p) }
      if (transIn === 'wipe-right')  { obj.left = orig.left - canvas.width * (1 - _easeOut3(p)) }
    }

    // Transition out
    if (remain < outDur && outDur > 0) {
      const p = remain / outDur
      if (transOut === 'fade')       opacityMult = Math.min(opacityMult, p)
      if (transOut === 'slide')      { obj.left = orig.left + 120 * scale * _easeOut3(1 - p); opacityMult = Math.min(opacityMult, p) }
      if (transOut === 'slide-left') { obj.left = orig.left - 120 * scale * _easeOut3(1 - p); opacityMult = Math.min(opacityMult, p) }
      if (transOut === 'zoom')       { const s = 0.05 + 0.95 * p; obj.scaleX = orig.scaleX * s; obj.scaleY = orig.scaleY * s; opacityMult = Math.min(opacityMult, p) }
      if (transOut === 'wipe-left')  { obj.left = orig.left - canvas.width * (1 - p) }
    }

    // Auto cross-fade between adjacent clips
    const xfDur = State.project.crossfadeDur || 0
    if (xfDur > 0) {
      const track = getTrackForClip(clip.id)
      if (track) {
        const sorted = [...track.clips].sort((a, b) => a.startTime - b.startTime)
        const idx    = sorted.findIndex(c => c.id === clip.id)
        const SNAP   = 0.15
        if (idx > 0) {
          const prevEnd = sorted[idx - 1].startTime + sorted[idx - 1].duration
          if (Math.abs(prevEnd - clip.startTime) <= SNAP && !hasActiveEntrance) {
            if (elapsed < xfDur) opacityMult = Math.min(opacityMult, elapsed / xfDur)
          }
        }
        if (idx < sorted.length - 1) {
          const nextStart = sorted[idx + 1].startTime
          if (Math.abs(nextStart - (clip.startTime + clip.duration)) <= SNAP) {
            if (remain < xfDur) opacityMult = Math.min(opacityMult, remain / xfDur)
          }
        }
      }
    }

    // Apply keyframes (may override position/scale set above; overrides base opacity)
    KM.applyKeyframes(obj, t)

    // Apply transition opacity on top of keyframe/GSAP opacity
    if (opacityMult < 1) {
      obj.opacity = (obj.opacity ?? orig.opacity ?? 1) * Math.max(0, opacityMult)
      obj.setCoords()
    }
  })
}

// ── Deterministic frame state for export ──────────────────────────────────────
export function applyFrameState(t) {
  const canvas = getCanvas()
  if (!canvas) return

  canvas.getObjects().forEach(obj => {
    if (!obj._clipId) return
    const clip = getClipById(obj._clipId)
    if (!clip) return
    const orig = originals.get(obj._clipId)
    if (!orig) return

    const anim      = obj._anim    || 'none'
    const animDur   = obj._animDur ?? 0.6
    const clipStart = clip.startTime

    if (t < clipStart) {
      _snapToFrom(obj)
      obj.visible = false
      obj.setCoords()
      return
    }

    obj.visible = true

    if (anim === 'none' || animDur <= 0) {
      obj.set({ ...orig })
    } else {
      const elapsed = t - clipStart
      if (elapsed >= animDur) {
        obj.set({ ...orig })
      } else {
        _applyInterpolated(obj, orig, anim, elapsed / animDur)
      }
    }

    // Apply keyframes — overrides entrance-animation position/opacity
    KM.applyKeyframes(obj, t)

    // Apply transitions (opacity multiplier applied to current obj.opacity)
    _applyTransition(obj, orig, clip, t)
    obj.setCoords()
  })

  canvas.renderAll()
}

function _applyTransition(obj, orig, clip, t) {
  const elapsed  = t - clip.startTime
  const remain   = (clip.startTime + clip.duration) - t
  const transIn  = obj._transIn  || 'none'
  const transOut = obj._transOut || 'none'
  const inDur    = obj._transInDur  ?? 0.3
  const outDur   = obj._transOutDur ?? 0.3
  const scale    = getScale()
  const canvas   = getCanvas()

  let opacityMult = 1

  // Transition in
  if (elapsed < inDur && inDur > 0) {
    const p = elapsed / inDur
    if (transIn === 'fade')        opacityMult = Math.min(opacityMult, p)
    if (transIn === 'slide')       { obj.left = (orig.left - 120 * scale) + 120 * scale * _easeOut3(p); opacityMult = Math.min(opacityMult, p) }
    if (transIn === 'slide-right') { obj.left = (orig.left + 120 * scale) - 120 * scale * _easeOut3(p); opacityMult = Math.min(opacityMult, p) }
    if (transIn === 'zoom')        { const s = 0.05 + 0.95 * _easeOut3(p); obj.scaleX = orig.scaleX * s; obj.scaleY = orig.scaleY * s; opacityMult = Math.min(opacityMult, p) }
    if (transIn === 'wipe-right' && canvas) { obj.left = orig.left - canvas.width * (1 - _easeOut3(p)) }
  }

  // Transition out
  if (remain < outDur && outDur > 0) {
    const p = remain / outDur
    if (transOut === 'fade')       opacityMult = Math.min(opacityMult, p)
    if (transOut === 'slide')      { obj.left = orig.left + 120 * scale * _easeOut3(1 - p); opacityMult = Math.min(opacityMult, p) }
    if (transOut === 'slide-left') { obj.left = orig.left - 120 * scale * _easeOut3(1 - p); opacityMult = Math.min(opacityMult, p) }
    if (transOut === 'zoom')       { const s = 0.05 + 0.95 * p; obj.scaleX = orig.scaleX * s; obj.scaleY = orig.scaleY * s; opacityMult = Math.min(opacityMult, p) }
    if (transOut === 'wipe-left' && canvas) { obj.left = orig.left - canvas.width * (1 - p) }
  }

  // Auto cross-fade
  const xfDur = State.project.crossfadeDur || 0
  if (xfDur > 0) {
    const track = getTrackForClip(clip.id)
    if (track) {
      const sorted = [...track.clips].sort((a, b) => a.startTime - b.startTime)
      const idx    = sorted.findIndex(c => c.id === clip.id)
      const SNAP   = 0.1
      if (idx > 0) {
        const prevEnd = sorted[idx - 1].startTime + sorted[idx - 1].duration
        if (Math.abs(prevEnd - clip.startTime) <= SNAP) {
          if (elapsed < xfDur) opacityMult = Math.min(opacityMult, elapsed / xfDur)
        }
      }
      if (idx < sorted.length - 1) {
        const nextStart = sorted[idx + 1].startTime
        if (Math.abs(nextStart - (clip.startTime + clip.duration)) <= SNAP) {
          if (remain < xfDur) opacityMult = Math.min(opacityMult, remain / xfDur)
        }
      }
    }
  }

  // Apply opacity multiplier to current obj.opacity (keyframes already applied)
  if (opacityMult < 1) obj.opacity = (obj.opacity ?? orig.opacity ?? 1) * Math.max(0, opacityMult)
}

function _applyInterpolated(obj, orig, anim, progress) {
  const scale = getScale()
  const ease  = _easeSync(anim, progress)
  const from  = _fromValues(orig, anim, scale)
  for (const key of Object.keys(from)) {
    const f = from[key]
    const t = orig[key] ?? f
    obj[key] = f + (t - f) * ease
  }
}

function _fromValues(orig, anim, scale) {
  switch (anim) {
    case 'fadeIn':     return { opacity: 0 }
    case 'slideRight': return { opacity: 0, left: orig.left - 220 * scale }
    case 'slideLeft':  return { opacity: 0, left: orig.left + 220 * scale }
    case 'slideUp':    return { opacity: 0, top:  orig.top  + 120 * scale }
    case 'zoomIn':     return { opacity: 0, scaleX: 0.01, scaleY: 0.01 }
    case 'zoomOut':    return { opacity: 0, scaleX: orig.scaleX * 1.6, scaleY: orig.scaleY * 1.6 }
    case 'bounce':     return { opacity: 0, top:  orig.top  - 80 * scale }
    case 'rotate':     return { opacity: 0, angle: orig.angle - 60 }
    case 'flip':       return { opacity: 0, scaleX: 0.01 }
    default:           return {}
  }
}

function _easeSync(anim, p) {
  switch (anim) {
    case 'bounce':  return _bounceOut(p)
    case 'rotate':  return _backOut(p, 1.7)
    case 'zoomIn':  return _backOut(p, 1.4)
    case 'flip':    return _easeInOut(p)
    case 'zoomOut': return _easeInOut(p)
    default:        return _easeOut3(p)
  }
}

function _easeOut3(p)    { return 1 - Math.pow(1 - p, 3) }
function _easeInOut(p)   { return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2 }
function _backOut(p, c)  { const c3 = c + 1; return 1 + c3 * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2) }
function _bounceOut(p) {
  const n1 = 7.5625, d1 = 2.75
  if (p < 1 / d1)       return n1 * p * p
  if (p < 2 / d1)       return n1 * (p -= 1.5 / d1) * p + 0.75
  if (p < 2.5 / d1)     return n1 * (p -= 2.25 / d1) * p + 0.9375
  return n1 * (p -= 2.625 / d1) * p + 0.984375
}

function _snapToFrom(obj) {
  const scale = getScale()
  const orig  = originals.get(obj._clipId)
  if (!orig) return
  obj.set({ ...orig })
  switch (obj._anim) {
    case 'fadeIn':     obj.set({ opacity: 0 }); break
    case 'slideRight': obj.set({ opacity: 0, left: orig.left - 220 * scale }); break
    case 'slideLeft':  obj.set({ opacity: 0, left: orig.left + 220 * scale }); break
    case 'slideUp':    obj.set({ opacity: 0, top: orig.top + 120 * scale }); break
    case 'zoomIn':     obj.set({ opacity: 0, scaleX: 0.01, scaleY: 0.01 }); break
    case 'zoomOut':    obj.set({ opacity: 0, scaleX: orig.scaleX * 1.6, scaleY: orig.scaleY * 1.6 }); break
    case 'bounce':     obj.set({ opacity: 0, top: orig.top - 80 * scale }); break
    case 'rotate':     obj.set({ opacity: 0, angle: orig.angle - 60 }); break
    case 'flip':       obj.set({ opacity: 0, scaleX: 0.01 }); break
    default: break
  }
  obj.setCoords()
}

function _ease(animType) {
  const map = {
    fadeIn: 'power2.out', slideRight: 'power3.out', slideLeft: 'power3.out',
    slideUp: 'power3.out', zoomIn: 'back.out(1.4)', zoomOut: 'power2.inOut',
    bounce: 'bounce.out', rotate: 'back.out(1.7)', flip: 'power2.inOut',
  }
  return map[animType] || 'power2.out'
}
