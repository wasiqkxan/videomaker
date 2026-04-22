/**
 * canvas-manager.js — Fabric.js canvas wrapper.
 * Phase 1: init, images, text, shapes, background, selection.
 * Phase 2: video elements, playback sync, scrubbing.
 */

import { State, bus, selectObject, registerObject, unregisterObject, uid, getClipById, getTrackForClip } from './state.js'
import * as KM from './keyframe-manager.js'

let canvas      = null
let canvasScale = 1

// Phase 2 — video registry: clipId → { videoEl, fabricImg, startTime, duration }
const videoRegistry = new Map()
let   isPlaying     = false
let   rafId         = null

// ── Init ─────────────────────────────────────────────────────────────────────
export function init() {
  const wrap = document.getElementById('canvas-wrap')
  const { width: pw, height: ph } = State.project.resolution

  canvasScale = calcScale(wrap, pw, ph)
  const cw = Math.round(pw * canvasScale)
  const ch = Math.round(ph * canvasScale)

  wrap.style.width  = cw + 'px'
  wrap.style.height = ch + 'px'

  canvas = new fabric.Canvas('main-canvas', {
    width: cw, height: ch,
    preserveObjectStacking: true,
    stopContextMenu: true,
    fireRightClick:  false,
  })

  applyBackground(State.project.background)

  canvas.on('selection:created', onSelect)
  canvas.on('selection:updated', onSelect)
  canvas.on('selection:cleared', () => selectObject(null))
  canvas.on('object:modified',   e => { if (e.target) bus.emit('object:modified', getProps(e.target)) })
  // Signal undo-manager to begin a batch when the user starts dragging a canvas object
  canvas.on('mouse:down', e => { if (e.target) bus.emit('canvas:object:mousedown') })

  bus.on('background:changed',  applyBackground)
  bus.on('resolution:changed',  onResolutionChange)

  new ResizeObserver(() => {
    const s = calcScale(wrap, pw, ph)
    if (Math.abs(s - canvasScale) > 0.005) rescale(s)
  }).observe(document.getElementById('canvas-area'))

  return canvas
}

function calcScale(container, pw, ph) {
  const area = document.getElementById('canvas-area')
  const maxW = area.clientWidth  - 40
  const maxH = area.clientHeight - 40
  return Math.min(maxW / pw, maxH / ph, 1)
}

function rescale(newScale) {
  if (!canvas) return
  const { width: pw, height: ph } = State.project.resolution
  const wrap = document.getElementById('canvas-wrap')
  canvasScale = newScale
  const cw = Math.round(pw * newScale)
  const ch = Math.round(ph * newScale)
  wrap.style.width  = cw + 'px'
  wrap.style.height = ch + 'px'
  canvas.setDimensions({ width: cw, height: ch })
  canvas.getObjects().forEach(obj => {
    obj.scaleX = (obj._origScaleX || obj.scaleX) * newScale
    obj.scaleY = (obj._origScaleY || obj.scaleY) * newScale
    obj.left   = (obj._origLeft   || obj.left)   * newScale
    obj.top    = (obj._origTop    || obj.top)     * newScale
    obj.setCoords()
  })
  canvas.renderAll()
}

function onResolutionChange({ width, height }) {
  State.project.resolution = { width, height }
  const wrap = document.getElementById('canvas-wrap')
  canvasScale = calcScale(wrap, width, height)
  const cw = Math.round(width  * canvasScale)
  const ch = Math.round(height * canvasScale)
  wrap.style.width  = cw + 'px'
  wrap.style.height = ch + 'px'
  canvas.setDimensions({ width: cw, height: ch })
  canvas.renderAll()
  document.getElementById('res-label').textContent = `${width}×${height}`
}

// ── Background ────────────────────────────────────────────────────────────────
function applyBackground(bg) {
  if (!canvas) return
  if (bg.type === 'color') {
    canvas.setBackgroundImage(null, () => {})
    canvas.setBackgroundColor(bg.value, canvas.renderAll.bind(canvas))
  } else if (bg.type === 'gradient') {
    canvas.setBackgroundImage(null, () => {})
    const grad = new fabric.Gradient({
      type: 'linear', gradientUnits: 'pixels',
      coords: gradCoords(bg.direction || 'to bottom'),
      colorStops: [{ offset: 0, color: bg.from }, { offset: 1, color: bg.to }],
    })
    canvas.setBackgroundColor(grad, canvas.renderAll.bind(canvas))
  } else if (bg.type === 'image' && bg.dataUrl) {
    fabric.Image.fromURL(bg.dataUrl, img => {
      img.scaleToWidth(canvas.width)
      canvas.setBackgroundImage(img, canvas.renderAll.bind(canvas), { originX: 'left', originY: 'top' })
    })
  }
}

function gradCoords(dir) {
  const w = canvas.width, h = canvas.height
  const map = {
    'to bottom': { x1: 0, y1: 0, x2: 0, y2: h },
    'to right':  { x1: 0, y1: 0, x2: w, y2: 0 },
    '135deg':    { x1: 0, y1: 0, x2: w, y2: h },
    'to top':    { x1: 0, y1: h, x2: 0, y2: 0 },
  }
  return map[dir] || map['to bottom']
}

// ── Add: image ────────────────────────────────────────────────────────────────
export function addImage(dataUrl, opts = {}) {
  return new Promise(resolve => {
    fabric.Image.fromURL(dataUrl, img => {
      const maxW = canvas.width  * 0.9
      const maxH = canvas.height * 0.9
      const sc   = Math.min(maxW / img.width, maxH / img.height)
      const cid  = opts.clipId || uid()
      // opts.left/top/scaleX/scaleY are in native (unscaled) coords; multiply by canvasScale
      img.set({
        left:    opts.left   !== undefined ? opts.left   * canvasScale : (canvas.width  - img.width  * sc) / 2,
        top:     opts.top    !== undefined ? opts.top    * canvasScale : (canvas.height - img.height * sc) / 2,
        scaleX:  opts.scaleX !== undefined ? opts.scaleX * canvasScale : sc,
        scaleY:  opts.scaleY !== undefined ? opts.scaleY * canvasScale : sc,
        angle:   opts.angle  ?? 0,
        opacity: opts.opacity ?? 1,
        _clipId: cid, _type: 'image',
      })
      _storeOrigCoords(img)
      canvas.add(img)
      canvas.setActiveObject(img)
      canvas.renderAll()
      registerObject(cid, img)
      resolve(img)
    })
  })
}

// ── Add: video (Phase 2) ──────────────────────────────────────────────────────
export function addVideo(src, opts = {}) {
  return new Promise((resolve, reject) => {
    const clipId  = opts.clipId || uid()
    const videoEl = _makeVideoElement(src)

    const onMeta = () => {
      const vw = videoEl.videoWidth  || 640
      const vh = videoEl.videoHeight || 360
      const sc = Math.min((canvas.width * 0.9) / vw, (canvas.height * 0.9) / vh)

      // opts.left/top/scaleX/scaleY are in native (unscaled) coords; multiply by canvasScale
      const fabricImg = new fabric.Image(videoEl, {
        left:          opts.left   !== undefined ? opts.left   * canvasScale : (canvas.width  - vw * sc) / 2,
        top:           opts.top    !== undefined ? opts.top    * canvasScale : (canvas.height - vh * sc) / 2,
        scaleX:        opts.scaleX !== undefined ? opts.scaleX * canvasScale : sc,
        scaleY:        opts.scaleY !== undefined ? opts.scaleY * canvasScale : sc,
        angle:         opts.angle  ?? 0,
        opacity:       opts.opacity ?? 1,
        objectCaching: false,   // MUST be false — disables Fabric's cache so live frames render
        _clipId:       clipId,
        _type:         'video',
      })

      _storeOrigCoords(fabricImg)
      canvas.add(fabricImg)
      canvas.setActiveObject(fabricImg)

      // Seek to 0 and show first frame
      videoEl.currentTime = 0
      videoEl.addEventListener('seeked', () => canvas.renderAll(), { once: true })

      videoRegistry.set(clipId, {
        videoEl,
        fabricImg,
        src,
        startTime:   opts.startTime   ?? 0,
        duration:    videoEl.duration,
        videoOffset: opts.videoOffset ?? 0,
      })

      registerObject(clipId, fabricImg)
      resolve({ fabricImg, duration: videoEl.duration || 5 })
    }

    videoEl.addEventListener('loadedmetadata', onMeta, { once: true })
    videoEl.addEventListener('error', e => reject(new Error('Video load error: ' + src)), { once: true })
    videoEl.load()
  })
}

function _makeVideoElement(src) {
  const el = document.createElement('video')
  el.src         = src
  el.preload     = 'auto'
  el.playsInline = true
  el.muted       = true        // muted so browser allows autoplay; audio handled via Web Audio
  // No crossOrigin — file:// URLs don't support CORS headers; setting it would
  // taint the canvas (breaking toDataURL in export) and can block play() in Electron.
  return el
}

// ── Video: timeline sync ───────────────────────────────────────────────────────
/**
 * Seek all video clips to the correct local time for the given playhead position.
 * Called during scrubbing (not during active playback — videos play freely then).
 */
export function syncToPlayhead(t) {
  if (isPlaying) return

  let anyVisible = false
  for (const [clipId, entry] of videoRegistry) {
    const { videoEl, fabricImg, startTime, duration, videoOffset = 0 } = entry
    const clip  = getClipById(clipId)
    const speed = clip?.speed ?? 1
    const local = (t - startTime) * speed + videoOffset

    if (local >= videoOffset && local <= videoOffset + duration + 0.05) {
      fabricImg.visible = true
      const seekTarget  = Math.min(local, videoOffset + duration - 0.001)
      if (Math.abs(videoEl.currentTime - seekTarget) > 0.04) {
        videoEl.currentTime = seekTarget
      }
      anyVisible = true
    } else {
      fabricImg.visible = false
    }
  }

  if (anyVisible || videoRegistry.size > 0) canvas.renderAll()
}

// ── Video: update clip timing when moved / resized / trimmed on timeline ──────
export function updateVideoTiming(clipId, startTime, clipDuration, videoOffset) {
  const entry = videoRegistry.get(clipId)
  if (!entry) return
  entry.startTime = startTime
  if (videoOffset  !== undefined) entry.videoOffset = videoOffset
  if (clipDuration !== undefined) {
    // Cap visible duration at what remains in the video file from the in-point
    entry.duration = Math.min(clipDuration, entry.videoEl.duration - (entry.videoOffset ?? 0))
  }
}

// ── Video: playback control ───────────────────────────────────────────────────
export function startPlayback(onBeforeRender) {
  isPlaying = true

  for (const [clipId, entry] of videoRegistry) {
    const { videoEl, fabricImg, startTime, duration, videoOffset = 0 } = entry
    const clip  = getClipById(clipId)
    const speed = clip?.speed ?? 1
    const local = (State.playhead - startTime) * speed + videoOffset

    if (local >= videoOffset && local <= videoOffset + duration) {
      fabricImg.visible    = true
      videoEl.currentTime  = Math.min(local, videoOffset + duration - 0.001)
      videoEl.playbackRate = speed
      videoEl.play().catch(() => {})
    } else {
      fabricImg.visible = false
    }
  }

  const render = () => {
    for (const [clipId, entry] of videoRegistry) {
      const { videoEl, fabricImg, startTime, duration, videoOffset = 0 } = entry
      const clip       = getClipById(clipId)
      const speed      = clip?.speed ?? 1
      const local      = (State.playhead - startTime) * speed + videoOffset
      const shouldShow = local >= videoOffset && local <= videoOffset + duration

      if (shouldShow && !fabricImg.visible) {
        fabricImg.visible    = true
        videoEl.currentTime  = videoOffset
        videoEl.playbackRate = speed
        videoEl.play().catch(err => console.warn('[CM] video play failed:', err))
      } else if (shouldShow && fabricImg.visible && videoEl.paused) {
        videoEl.playbackRate = speed
        videoEl.play().catch(err => console.warn('[CM] video resume failed:', err))
      } else if (!shouldShow && fabricImg.visible) {
        fabricImg.visible = false
        videoEl.pause()
      }
    }
    // Apply live transitions/crossfade before rendering (injected from app.js)
    if (onBeforeRender) onBeforeRender(State.playhead)
    canvas.renderAll()
    rafId = requestAnimationFrame(render)
  }

  rafId = requestAnimationFrame(render)
}

export function stopPlayback() {
  isPlaying = false

  if (rafId) { cancelAnimationFrame(rafId); rafId = null }

  for (const { videoEl } of videoRegistry.values()) {
    videoEl.pause()
  }
  canvas.renderAll()
}

// ── Remove video object ───────────────────────────────────────────────────────
export function removeVideoClip(clipId) {
  const entry = videoRegistry.get(clipId)
  if (!entry) return
  entry.videoEl.pause()
  entry.videoEl.src = ''
  canvas.remove(entry.fabricImg)
  videoRegistry.delete(clipId)
  canvas.renderAll()
}

// ── Add: text / shapes ────────────────────────────────────────────────────────
export function addText(text = 'Double-click to edit', opts = {}) {
  const cid = opts.clipId || uid()
  const t = new fabric.Textbox(text, {
    left:       canvas.width  * 0.1,
    top:        canvas.height * 0.4,
    width:      canvas.width  * 0.8,
    fontSize:   Math.round(48 * canvasScale),
    fontFamily: 'Helvetica, Arial, sans-serif',
    fill:       '#ffffff',
    textAlign:  'center',
    _clipId: cid, _type: 'text',
    ...opts,
  })
  _storeOrigCoords(t)
  canvas.add(t)
  canvas.setActiveObject(t)
  canvas.renderAll()
  registerObject(cid, t)
  return t
}

export function addRect(opts = {}) {
  const cid = opts.clipId || uid()
  const r = new fabric.Rect({
    left:        canvas.width  * 0.25,
    top:         canvas.height * 0.35,
    width:       Math.round(200 * canvasScale),
    height:      Math.round(120 * canvasScale),
    fill:        'rgba(124,77,255,.4)',
    stroke:      '#7c4dff',
    strokeWidth: 2,
    rx: 8, ry: 8,
    _clipId: cid, _type: 'rect',
    ...opts,
  })
  _storeOrigCoords(r)
  canvas.add(r)
  canvas.setActiveObject(r)
  canvas.renderAll()
  registerObject(cid, r)
  return r
}

export function addCircle(opts = {}) {
  const cid = opts.clipId || uid()
  const c = new fabric.Circle({
    left:        canvas.width  * 0.3,
    top:         canvas.height * 0.3,
    radius:      Math.round(80 * canvasScale),
    fill:        'rgba(77,124,255,.4)',
    stroke:      '#4d7cff',
    strokeWidth: 2,
    _clipId: cid, _type: 'circle',
    ...opts,
  })
  _storeOrigCoords(c)
  canvas.add(c)
  canvas.setActiveObject(c)
  canvas.renderAll()
  registerObject(cid, c)
  return c
}

export function addLine(opts = {}) {
  const cid = opts.clipId || uid()
  const mid = { x: canvas.width / 2, y: canvas.height / 2 }
  const l = new fabric.Line([mid.x - 100, mid.y, mid.x + 100, mid.y], {
    stroke: '#ffffff', strokeWidth: 3,
    _clipId: cid, _type: 'line',
    ...opts,
  })
  _storeOrigCoords(l)
  canvas.add(l)
  canvas.setActiveObject(l)
  canvas.renderAll()
  registerObject(cid, l)
  return l
}

// ── Selection ─────────────────────────────────────────────────────────────────
function onSelect(e) {
  const obj = e.selected?.[0]
  if (!obj) return
  selectObject(obj._clipId || null)
  bus.emit('object:selected', getProps(obj))
}

// ── Properties ────────────────────────────────────────────────────────────────
export function getProps(obj) {
  return {
    type:        obj._type || obj.type,
    clipId:      obj._clipId,
    left:        toPx(obj.left),
    top:         toPx(obj.top),
    width:       Math.round(obj.getScaledWidth()  / canvasScale),
    height:      Math.round(obj.getScaledHeight() / canvasScale),
    angle:       Math.round(obj.angle || 0),
    opacity:     obj.opacity ?? 1,
    fill:        obj.fill   || '',
    stroke:      obj.stroke || '',
    strokeWidth: obj.strokeWidth || 0,
    fontSize:    obj.fontSize ? Math.round(obj.fontSize / canvasScale) : null,
    fontFamily:  obj.fontFamily  || null,
    fontWeight:  obj.fontWeight  || null,
    fontStyle:   obj.fontStyle   || null,
    textAlign:   obj.textAlign   || null,
    text:        obj.text || null,
    shadow:      obj.shadow
      ? { color: obj.shadow.color, blur: obj.shadow.blur, offsetX: obj.shadow.offsetX, offsetY: obj.shadow.offsetY }
      : null,
    _anim:        obj._anim       || 'none',
    _animDur:     obj._animDur    ?? 0.6,
    _transIn:     obj._transIn    || 'none',
    _transInDur:  obj._transInDur ?? 0.3,
    _transOut:    obj._transOut   || 'none',
    _transOutDur: obj._transOutDur ?? 0.3,
    _keyframes:   obj._keyframes  || {},
  }
}

/** Return the clip associated with the active canvas object, or null. */
export function getClipForActiveObject() {
  const obj = canvas?.getActiveObject()
  if (!obj?._clipId) return null
  return getClipById(obj._clipId)
}

function toPx(v) { return Math.round(v / canvasScale) }

export function updateActiveObject(key, value) {
  const obj = canvas?.getActiveObject()
  if (!obj) return
  obj.set(key, value)
  if (key === 'text' && obj.type === 'textbox') obj.set('text', value)
  canvas.renderAll()
}

export function removeSelected() {
  const objs = canvas?.getActiveObjects() || []
  objs.forEach(o => {
    if (o._type === 'video') removeVideoClip(o._clipId)
    else canvas.remove(o)
  })
  canvas?.discardActiveObject()
  canvas?.renderAll()
}

// ── Video: seek to exact frame time for export (async, waits for seeked) ─────
export function seekVideosToFrame(t) {
  const promises = []

  for (const [clipId, entry] of videoRegistry) {
    const { videoEl, fabricImg, startTime, duration, videoOffset = 0 } = entry
    const clip  = getClipById(clipId)
    const speed = clip?.speed ?? 1
    const local = (t - startTime) * speed + videoOffset

    if (local >= videoOffset && local <= videoOffset + duration + 0.05) {
      fabricImg.visible = true
      const target = Math.min(local, videoOffset + duration - 0.001)
      if (Math.abs(videoEl.currentTime - target) > 0.016) {
        promises.push(new Promise(resolve => {
          videoEl.addEventListener('seeked', resolve, { once: true })
          videoEl.currentTime = target
        }))
      }
    } else {
      fabricImg.visible = false
    }
  }

  return Promise.all(promises).then(() => {
    if (videoRegistry.size > 0) canvas.renderAll()
  })
}

// ── Clip split: create independent video element + fabricImg for clip B ───────
bus.on('clip:split', ({ track, clipA, clipB }) => {
  if (track.type !== 'video') return

  // clipA keeps the original ID — retrieve its existing registry entry
  const origEntry = videoRegistry.get(clipA.id)
  if (!origEntry) return

  // Shorten clipA's registered duration to match its new clip length
  origEntry.duration = clipA.duration

  // Build a fresh video element and a new Fabric image for clipB so both
  // clips are fully independent (no shared fabricImg, no visibility conflicts)
  const newVideoEl = _makeVideoElement(origEntry.src)
  newVideoEl.addEventListener('loadedmetadata', () => {
    const src = origEntry.fabricImg
    const newFabricImg = new fabric.Image(newVideoEl, {
      left:          src.left,
      top:           src.top,
      scaleX:        src.scaleX,
      scaleY:        src.scaleY,
      angle:         src.angle   ?? 0,
      opacity:       src.opacity ?? 1,
      objectCaching: false,
      _clipId:       clipB.id,
      _type:         'video',
    })
    newFabricImg._origLeft    = src._origLeft
    newFabricImg._origTop     = src._origTop
    newFabricImg._origScaleX  = src._origScaleX
    newFabricImg._origScaleY  = src._origScaleY
    newFabricImg._anim        = src._anim        || 'none'
    newFabricImg._animDur     = src._animDur     ?? 0.6
    newFabricImg._transIn     = src._transIn     || 'none'
    newFabricImg._transInDur  = src._transInDur  ?? 0.3
    newFabricImg._transOut    = src._transOut    || 'none'
    newFabricImg._transOutDur = src._transOutDur ?? 0.3
    KM.restoreKeyframes(newFabricImg, KM.captureKeyframes(src))

    // Clone any image filters
    if (src.filters?.length) {
      const F = fabric.Image.filters
      newFabricImg.filters = src.filters.map(f => {
        if (f instanceof F.Brightness) return new F.Brightness({ brightness: f.brightness })
        if (f instanceof F.Contrast)   return new F.Contrast  ({ contrast:   f.contrast   })
        if (f instanceof F.Saturation) return new F.Saturation({ saturation: f.saturation })
        return f
      })
      newFabricImg.applyFilters()
    }

    newFabricImg.visible = false   // hidden until playhead enters clipB's range
    canvas.add(newFabricImg)

    videoRegistry.set(clipB.id, {
      videoEl:     newVideoEl,
      fabricImg:   newFabricImg,
      src:         origEntry.src,
      startTime:   clipB.startTime,
      duration:    newVideoEl.duration - (clipB.videoOffset || 0),
      videoOffset: clipB.videoOffset || 0,
    })

    registerObject(clipB.id, newFabricImg)
    canvas.renderAll()
  }, { once: true })
  newVideoEl.load()
})

// ── Filters (image + video objects) ──────────────────────────────────────────
export function updateActiveFilter(key, value) {
  const obj = canvas?.getActiveObject()
  if (!obj || obj._type === 'text' || obj._type === 'rect' ||
      obj._type === 'circle' || obj._type === 'line') return

  const F = fabric.Image.filters
  if (key === 'brightness') {
    obj.filters = (obj.filters || []).filter(f => !(f instanceof F.Brightness))
    if (value !== 0) obj.filters.push(new F.Brightness({ brightness: value }))
  } else if (key === 'contrast') {
    obj.filters = (obj.filters || []).filter(f => !(f instanceof F.Contrast))
    if (value !== 0) obj.filters.push(new F.Contrast({ contrast: value }))
  } else if (key === 'saturation') {
    obj.filters = (obj.filters || []).filter(f => !(f instanceof F.Saturation))
    if (value !== 0) obj.filters.push(new F.Saturation({ saturation: value }))
  } else if (key === 'hue') {
    obj.filters = (obj.filters || []).filter(f => !(f instanceof F.HueRotation))
    if (value !== 0) obj.filters.push(new F.HueRotation({ rotation: value }))
  }
  obj.applyFilters()
  canvas.renderAll()
}

export function getActiveFilters() {
  const obj = canvas?.getActiveObject()
  if (!obj) return null
  const out = { brightness: 0, contrast: 0, saturation: 0, hue: 0, grayscale: false, sepia: false }
  for (const f of obj.filters || []) {
    if (f instanceof fabric.Image.filters.Brightness)    out.brightness = f.brightness
    if (f instanceof fabric.Image.filters.Contrast)      out.contrast   = f.contrast
    if (f instanceof fabric.Image.filters.Saturation)    out.saturation = f.saturation
    if (f instanceof fabric.Image.filters.HueRotation)   out.hue        = f.rotation
    if (f instanceof fabric.Image.filters.Grayscale)     out.grayscale  = true
    if (f instanceof fabric.Image.filters.Sepia)         out.sepia      = true
  }
  return out
}

// Preset filter definitions
export const FILTER_PRESETS = [
  { id: 'none',      label: 'None',      filters: {} },
  { id: 'vivid',     label: 'Vivid',     filters: { saturation: 0.7, contrast: 0.2 } },
  { id: 'matte',     label: 'Matte',     filters: { saturation: -0.2, contrast: 0.15, brightness: -0.05 } },
  { id: 'cinematic', label: 'Cinematic', filters: { saturation: -0.3, contrast: 0.5, brightness: -0.1 } },
  { id: 'bw',        label: 'B&W',       filters: { grayscale: true } },
  { id: 'warm',      label: 'Warm',      filters: { hue: -0.1, saturation: 0.3, brightness: 0.05 } },
  { id: 'cool',      label: 'Cool',      filters: { hue: 0.15, saturation: 0.1, brightness: -0.05 } },
  { id: 'vintage',   label: 'Vintage',   filters: { sepia: true, brightness: -0.1 } },
]

export function applyPresetFilter(presetId) {
  const obj = canvas?.getActiveObject()
  if (!obj || obj._type === 'text' || obj._type === 'rect' || obj._type === 'circle' || obj._type === 'line') return

  const preset = FILTER_PRESETS.find(p => p.id === presetId)
  if (!preset) return

  const F = fabric.Image.filters
  const f = preset.filters

  obj.filters = []
  if (f.brightness)         obj.filters.push(new F.Brightness({ brightness: f.brightness }))
  if (f.contrast)           obj.filters.push(new F.Contrast  ({ contrast:   f.contrast   }))
  if (f.saturation)         obj.filters.push(new F.Saturation({ saturation: f.saturation }))
  if (f.hue)                obj.filters.push(new F.HueRotation({ rotation:  f.hue        }))
  if (f.grayscale)          obj.filters.push(new F.Grayscale())
  if (f.sepia)              obj.filters.push(new F.Sepia())

  obj.applyFilters()
  canvas.renderAll()
}

// ── Group / Ungroup ───────────────────────────────────────────────────────────
export function groupSelected() {
  if (!canvas) return null
  const selected = canvas.getActiveObjects()
  if (!selected || selected.length < 2) return null

  const groupId = uid()
  // Collect clipIds of grouped members so we can unregister them
  const memberIds = selected.map(o => o._clipId).filter(Boolean)

  const group = new fabric.Group(selected, {
    _clipId:  groupId,
    _type:    'group',
    _members: memberIds,
  })
  _storeOrigCoords(group)

  canvas.discardActiveObject()
  selected.forEach(o => canvas.remove(o))
  canvas.add(group)
  canvas.setActiveObject(group)

  memberIds.forEach(id => unregisterObject(id))
  registerObject(groupId, group)
  canvas.renderAll()
  return group
}

export function ungroupSelected() {
  if (!canvas) return
  const obj = canvas.getActiveObject()
  if (!obj || obj.type !== 'group') return

  const groupId = obj._clipId
  const items   = obj.getObjects()

  canvas.remove(obj)
  unregisterObject(groupId)

  const restored = []
  items.forEach(item => {
    if (!item._clipId) item._clipId = uid()
    if (!item._type)   item._type   = 'rect'
    canvas.add(item)
    _storeOrigCoords(item)
    registerObject(item._clipId, item)
    restored.push(item)
  })

  if (restored.length) {
    const sel = new fabric.ActiveSelection(restored, { canvas })
    canvas.setActiveObject(sel)
  }
  canvas.renderAll()
}

// ── Copy / paste ─────────────────────────────────────────────────────────────
let _clipboard = null   // { snap, clip, trackType }

export function copySelected() {
  const obj = canvas?.getActiveObject()
  if (!obj?._clipId) return
  const snap  = captureObjects()[obj._clipId]
  const clip  = getClipById(obj._clipId)
  const track = getTrackForClip(obj._clipId)
  if (snap && clip) _clipboard = { snap: JSON.parse(JSON.stringify(snap)), clip: JSON.parse(JSON.stringify(clip)), trackType: track?.type || 'overlay' }
}

export function hasClipboard() { return !!_clipboard }

/**
 * Paste the clipboard object at an offset position.
 * Returns { newClipId, trackType, clip } so the caller can insert the clip.
 */
export async function pasteClipboard() {
  if (!_clipboard) return null
  const { snap, clip, trackType } = _clipboard
  const newClipId = uid()

  const OFFSET = 20 / canvasScale   // 20 screen-px offset in native coords
  const newSnap = { ...snap, left: (snap.left || 0) + OFFSET, top: (snap.top || 0) + OFFSET }

  const asset = State.assets.find(a => a.id === clip.assetId)
  const newClip = { ...clip, id: newClipId, startTime: State.playhead }
  await _restoreOne(newClipId, newSnap, newClip, asset)

  return { newClipId, trackType, clip: newClip }
}

// ── Z-order controls ──────────────────────────────────────────────────────────
export function bringToFront() {
  const obj = canvas?.getActiveObject(); if (!obj) return
  canvas.bringToFront(obj); canvas.renderAll()
}
export function bringForward() {
  const obj = canvas?.getActiveObject(); if (!obj) return
  canvas.bringForward(obj); canvas.renderAll()
}
export function sendBackward() {
  const obj = canvas?.getActiveObject(); if (!obj) return
  canvas.sendBackwards(obj); canvas.renderAll()
}
export function sendToBack() {
  const obj = canvas?.getActiveObject(); if (!obj) return
  canvas.sendToBack(obj); canvas.renderAll()
}

// ── Getters ───────────────────────────────────────────────────────────────────
export function getCanvas()   { return canvas }
export function getScale()    { return canvasScale }
export function toDataURL()   { return canvas.toDataURL({ format: 'png',  multiplier: 1 / canvasScale }) }
export function exportFrame() { return canvas.toDataURL({ format: 'jpeg', quality: 0.92, multiplier: 1 / canvasScale }) }

// ── Helpers ───────────────────────────────────────────────────────────────────
function _storeOrigCoords(obj) {
  obj._origLeft   = obj.left   / canvasScale
  obj._origTop    = obj.top    / canvasScale
  obj._origScaleX = obj.scaleX / canvasScale
  obj._origScaleY = obj.scaleY / canvasScale
}

// ── Undo / redo: capture + restore ───────────────────────────────────────────

/** Serialize every registered canvas object to a plain JS snapshot. */
export function captureObjects() {
  const result = {}
  for (const [clipId, obj] of Object.entries(State.canvasObjects)) {
    result[clipId] = {
      fabricType:  obj.type,
      _type:       obj._type,
      // Native (unscaled) coordinates
      left:        obj._origLeft   ?? obj.left   / canvasScale,
      top:         obj._origTop    ?? obj.top    / canvasScale,
      scaleX:      obj._origScaleX ?? obj.scaleX / canvasScale,
      scaleY:      obj._origScaleY ?? obj.scaleY / canvasScale,
      angle:       obj.angle   || 0,
      opacity:     obj.opacity ?? 1,
      // Style
      fill:        obj.fill        ?? null,
      stroke:      obj.stroke      ?? null,
      strokeWidth: obj.strokeWidth || 0,
      rx:          obj.rx          || 0,
      // Textbox-specific
      text:        obj.text        ?? null,
      nativeWidth: obj.type === 'textbox' ? (obj.width / canvasScale) : null,
      fontSize:    obj.fontSize != null   ? (obj.fontSize / canvasScale) : null,
      fontFamily:  obj.fontFamily  ?? null,
      fontWeight:  obj.fontWeight  ?? null,
      fontStyle:   obj.fontStyle   ?? null,
      textAlign:   obj.textAlign   ?? null,
      shadow:      obj.shadow
        ? { color: obj.shadow.color, blur: obj.shadow.blur, offsetX: obj.shadow.offsetX, offsetY: obj.shadow.offsetY }
        : null,
      // Animation / transition custom props
      _anim:        obj._anim        || 'none',
      _animDur:     obj._animDur     ?? 0.6,
      _transIn:     obj._transIn     || 'none',
      _transInDur:  obj._transInDur  ?? 0.3,
      _transOut:    obj._transOut    || 'none',
      _transOutDur: obj._transOutDur ?? 0.3,
      // Fabric image filters (image / video only)
      filters: _captureFilters(obj),
      // Keyframes
      _keyframes: KM.captureKeyframes(obj),
    }
  }
  return result
}

function _captureFilters(obj) {
  const out = {}
  for (const f of obj.filters || []) {
    if (f instanceof fabric.Image.filters.Brightness)   out.brightness = f.brightness
    if (f instanceof fabric.Image.filters.Contrast)     out.contrast   = f.contrast
    if (f instanceof fabric.Image.filters.Saturation)   out.saturation = f.saturation
    if (f instanceof fabric.Image.filters.HueRotation)  out.hue        = f.rotation
    if (f instanceof fabric.Image.filters.Grayscale)    out.grayscale  = true
    if (f instanceof fabric.Image.filters.Sepia)        out.sepia      = true
  }
  return out
}

/**
 * Clear the canvas and rebuild every object from a captured snapshot.
 * Called by undo-manager._restore().
 */
export async function restoreObjects(objectSnaps, assets, tracks) {
  // Stop any RAF loop
  if (isPlaying) { isPlaying = false; if (rafId) { cancelAnimationFrame(rafId); rafId = null } }

  // Tear down video elements
  for (const [, entry] of videoRegistry) {
    try { entry.videoEl.pause(); entry.videoEl.src = '' } catch {}
  }
  videoRegistry.clear()

  // Remove all Fabric objects (canvas.clear() also wipes background — that's OK,
  // it will be re-applied when undo-manager emits 'background:changed')
  canvas.getObjects().slice().forEach(o => canvas.remove(o))
  canvas.discardActiveObject()

  // Clear object registry
  for (const k of Object.keys(State.canvasObjects)) {
    unregisterObject(k)
  }

  // Rebuild objects in track order so z-order is preserved
  const seen = new Set()
  for (const track of tracks) {
    for (const clip of track.clips) {
      if (!objectSnaps[clip.id] || seen.has(clip.id)) continue
      seen.add(clip.id)
      const asset = assets.find(a => a.id === clip.assetId)
      await _restoreOne(clip.id, objectSnaps[clip.id], clip, asset)
    }
  }

  // Register split video clips (share fabricImg with their source clip)
  for (const track of tracks) {
    if (track.type !== 'video') continue
    for (const clip of track.clips) {
      if (videoRegistry.has(clip.id)) continue
      const asset = assets.find(a => a.id === clip.assetId)
      if (!asset?.src) continue
      // Find an existing videoRegistry entry with the same src
      let sharedEntry = null
      for (const [, entry] of videoRegistry) {
        if (entry.src === asset.src) { sharedEntry = entry; break }
      }
      if (!sharedEntry) continue
      const newVideoEl = _makeVideoElement(asset.src)
      const clipSnap   = { ...clip }
      newVideoEl.addEventListener('loadedmetadata', () => {
        videoRegistry.set(clipSnap.id, {
          videoEl:     newVideoEl,
          fabricImg:   sharedEntry.fabricImg,
          src:         asset.src,
          startTime:   clipSnap.startTime,
          duration:    newVideoEl.duration - (clipSnap.videoOffset || 0),
          videoOffset: clipSnap.videoOffset || 0,
        })
      }, { once: true })
      newVideoEl.load()
    }
  }

  canvas.renderAll()
}

async function _restoreOne(clipId, snap, clip, asset) {
  const sc = canvasScale

  const applyCustomProps = obj => {
    obj._anim        = snap._anim        || 'none'
    obj._animDur     = snap._animDur     ?? 0.6
    obj._transIn     = snap._transIn     || 'none'
    obj._transInDur  = snap._transInDur  ?? 0.3
    obj._transOut    = snap._transOut    || 'none'
    obj._transOutDur = snap._transOutDur ?? 0.3
    // Restore keyframes
    KM.restoreKeyframes(obj, snap._keyframes)
    // Restore filters on image/video objects
    if (snap.filters && (snap._type === 'video' || snap._type === 'image')) {
      obj.filters = []
      const F = fabric.Image.filters
      const { brightness, contrast, saturation, hue, grayscale, sepia } = snap.filters
      if (brightness) obj.filters.push(new F.Brightness({ brightness }))
      if (contrast)   obj.filters.push(new F.Contrast  ({ contrast   }))
      if (saturation) obj.filters.push(new F.Saturation({ saturation }))
      if (hue)        obj.filters.push(new F.HueRotation({ rotation: hue }))
      if (grayscale)  obj.filters.push(new F.Grayscale())
      if (sepia)      obj.filters.push(new F.Sepia())
      obj.applyFilters()
    }
  }

  if (snap._type === 'video') {
    if (!asset?.src) return
    try {
      const { fabricImg } = await addVideo(asset.src, {
        clipId,
        startTime:   clip.startTime   ?? 0,
        videoOffset: clip.videoOffset ?? 0,
        left:   snap.left,
        top:    snap.top,
        scaleX: snap.scaleX,
        scaleY: snap.scaleY,
        angle:  snap.angle,
        opacity: snap.opacity,
      })
      applyCustomProps(fabricImg)
    } catch (err) {
      console.warn('[undo] Could not restore video:', err)
    }

  } else if (snap._type === 'image') {
    if (!asset?.dataUrl) return
    const img = await addImage(asset.dataUrl, {
      clipId,
      left:   snap.left,
      top:    snap.top,
      scaleX: snap.scaleX,
      scaleY: snap.scaleY,
      angle:  snap.angle,
      opacity: snap.opacity,
    })
    applyCustomProps(img)

  } else if (snap._type === 'text') {
    const t = addText(snap.text || 'Text', {
      clipId,
      left:        snap.left   * sc,
      top:         snap.top    * sc,
      scaleX:      snap.scaleX * sc,
      scaleY:      snap.scaleY * sc,
      ...(snap.nativeWidth != null ? { width: snap.nativeWidth * sc } : {}),
      angle:       snap.angle,
      opacity:     snap.opacity,
      fill:        snap.fill,
      stroke:      snap.stroke,
      strokeWidth: snap.strokeWidth,
      fontSize:    snap.fontSize != null ? Math.round(snap.fontSize * sc) : undefined,
      fontFamily:  snap.fontFamily,
      fontWeight:  snap.fontWeight  ?? undefined,
      fontStyle:   snap.fontStyle   ?? undefined,
      textAlign:   snap.textAlign,
      shadow:      snap.shadow ? new fabric.Shadow(snap.shadow) : null,
    })
    applyCustomProps(t)

  } else if (snap._type === 'rect') {
    const r = addRect({
      clipId,
      left:        snap.left   * sc,
      top:         snap.top    * sc,
      scaleX:      snap.scaleX * sc,
      scaleY:      snap.scaleY * sc,
      angle:       snap.angle,
      opacity:     snap.opacity,
      fill:        snap.fill,
      stroke:      snap.stroke,
      strokeWidth: snap.strokeWidth,
      rx: snap.rx, ry: snap.rx,
    })
    applyCustomProps(r)

  } else if (snap._type === 'circle') {
    const c = addCircle({
      clipId,
      left:        snap.left   * sc,
      top:         snap.top    * sc,
      scaleX:      snap.scaleX * sc,
      scaleY:      snap.scaleY * sc,
      angle:       snap.angle,
      opacity:     snap.opacity,
      fill:        snap.fill,
      stroke:      snap.stroke,
      strokeWidth: snap.strokeWidth,
    })
    applyCustomProps(c)

  } else if (snap._type === 'line') {
    const l = addLine({
      clipId,
      left:        snap.left   * sc,
      top:         snap.top    * sc,
      scaleX:      snap.scaleX * sc,
      scaleY:      snap.scaleY * sc,
      angle:       snap.angle,
      opacity:     snap.opacity,
      stroke:      snap.stroke,
      strokeWidth: snap.strokeWidth,
    })
    applyCustomProps(l)
  }
}
