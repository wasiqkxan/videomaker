/**
 * caption-engine.js — Dynamic caption rendering for the Talking Scene module.
 *
 * Caption objects are TEMPORARY — they are not stored on the canvas permanently.
 * Each playhead tick finds the active caption clip and renders it as a Fabric.js
 * Textbox in the caption zone. When the playhead moves past a caption, it is removed.
 *
 * Used by:
 *   - Live preview: bus.on('playhead:changed') fires renderActiveCaption(t)
 *   - Export:       export-engine.js calls renderActiveCaption(t) per frame
 */

import { State, bus } from './state.js'
import { TALKING_TEMPLATES, CAPTION_STYLES } from './talking-templates.js'
import * as CM from './canvas-manager.js'

let _captionObj      = null   // current Fabric.js textbox on canvas
let _activeCaptionId = null   // id of the clip driving _captionObj
let _animTween       = null   // running GSAP tween (killed on clear)

export const CAPTION_ANIMS = [
  { id: 'none',     label: 'None'     },
  { id: 'fade',     label: 'Fade In'  },
  { id: 'slideUp',  label: 'Slide Up' },
  { id: 'pop',      label: 'Pop'      },
]

export function init() {
  bus.on('playhead:changed', t => {
    if (State.talkingScene?.enabled) renderActiveCaption(t)
    else                              _clearCaption()
  })
  // When a caption clip is updated (e.g. text edited in props panel), refresh immediately
  bus.on('clip:updated', ({ clipId }) => {
    if (!State.talkingScene?.enabled) return
    if (clipId === _activeCaptionId)  renderActiveCaption(State.playhead)
  })
  // Clear caption when talking scene is disabled
  bus.on('talkingScene:changed', ts => {
    if (!ts?.enabled) _clearCaption()
  })
}

/**
 * Find and render the caption whose time range covers `t`.
 * Safe to call on every animation frame — skips re-creation if the same clip is still active.
 */
export function renderActiveCaption(t) {
  const caption = _findActiveCaption(t)

  if (!caption) {
    _clearCaption()
    return
  }

  // Same clip already on canvas — nothing to do
  if (_activeCaptionId === caption.id && _captionObj) return

  _clearCaption()
  _activeCaptionId = caption.id
  _spawnCaption(caption)
}

/** Remove the temporary caption object from the canvas. */
export function clearCaption() {
  _clearCaption()
}

// ── Internal ──────────────────────────────────────────────────────────────────

function _findActiveCaption(t) {
  for (const track of State.tracks) {
    for (const clip of track.clips) {
      if (
        clip.role === 'caption' &&
        t >= clip.startTime &&
        t <  clip.startTime + clip.duration
      ) return clip
    }
  }
  return null
}

function _spawnCaption(clip) {
  const canvas = CM.getCanvas()
  if (!canvas) return

  const ts     = State.talkingScene
  const layout = TALKING_TEMPLATES[ts?.layout] ?? TALKING_TEMPLATES['speaker-left']
  const style  = CAPTION_STYLES[clip.captionStyle ?? 'minimal']
  const { width: pw, height: ph } = State.project.resolution
  const scale  = CM.getScale()

  const z = layout.captionZone
  const x = z.x * pw * scale
  const y = z.y * ph * scale
  const w = z.w * pw * scale

  _captionObj = new fabric.Textbox(clip.name || '', {
    left:               x,
    top:                y,
    width:              w,
    fontSize:           Math.round((clip.captionFontSize ?? style.fontSize) * scale),
    fontFamily:         style.fontFamily,
    fontWeight:         style.fontWeight,
    fill:               clip.captionColor ?? style.fill,
    textAlign:          style.textAlign,
    textBackgroundColor: style.textBackgroundColor,
    selectable:         false,
    evented:            false,
    _isTalkingCaption:  true,
    shadow:             new fabric.Shadow({ blur: 6, offsetX: 1, offsetY: 1, color: 'rgba(0,0,0,0.85)' }),
  })

  canvas.add(_captionObj)
  canvas.bringToFront(_captionObj)
  canvas.renderAll()

  _animateCaptionIn(clip)
}

function _animateCaptionIn(clip) {
  if (_animTween) { _animTween.kill(); _animTween = null }

  const obj  = _captionObj
  const anim = clip.captionAnim ?? 'fade'
  const dur  = clip.captionAnimDur ?? 0.35

  if (!obj || anim === 'none') return

  const render = () => CM.getCanvas()?.renderAll()

  if (anim === 'fade') {
    obj.set({ opacity: 0 })
    _animTween = gsap.to(obj, {
      opacity: 1, duration: dur, ease: 'power2.out',
      onUpdate: render,
    })
  } else if (anim === 'slideUp') {
    const origTop = obj.top
    obj.set({ opacity: 0, top: origTop + 24 })
    _animTween = gsap.to(obj, {
      opacity: 1, top: origTop, duration: dur, ease: 'power2.out',
      onUpdate: render,
    })
  } else if (anim === 'pop') {
    obj.set({ opacity: 0, scaleX: 0.75, scaleY: 0.75 })
    const cx = obj.left + (obj.width * obj.scaleX) / 2
    const cy = obj.top  + (obj.height * obj.scaleY) / 2
    obj.set({ originX: 'center', originY: 'center', left: cx, top: cy })
    _animTween = gsap.to(obj, {
      opacity: 1, scaleX: 1, scaleY: 1, duration: dur, ease: 'back.out(1.4)',
      onUpdate: render,
    })
  }
}

function _clearCaption() {
  if (_animTween) { _animTween.kill(); _animTween = null }
  if (_captionObj) {
    CM.getCanvas()?.remove(_captionObj)
    CM.getCanvas()?.renderAll()
    _captionObj      = null
    _activeCaptionId = null
  }
}
