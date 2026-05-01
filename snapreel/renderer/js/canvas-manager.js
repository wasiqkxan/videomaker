/**
 * canvas-manager.js — Fabric.js canvas wrapper.
 * Phase 1: init, images, text, shapes, background, selection.
 * Phase 2: video elements, playback sync, scrubbing.
 */

import { State, bus, selectObject, registerObject, unregisterObject, uid, getClipById, getTrackForClip } from './state.js'
import * as KM from './keyframe-manager.js'
import * as VideoCache from './video-cache.js'
import * as ES from './effect-stack.js'

let canvas      = null
let canvasScale = 1
let _manualZoom = false

// Safe zones overlay
let _safeZoneEl    = null
let _safeZoneMode  = null   // null | 'tiktok' | 'youtube' | 'instagram'

// Phase 2 — video registry: clipId → { videoEl, fabricImg, startTime, duration, ... }
const videoRegistry = new Map()
let   isPlaying     = false
let   rafId         = null

// ── Smart preview resolution ──────────────────────────────────────────────────
// During playback, video frames are blitted at 50 % native resolution into a
// small previewCanvas. This halves per-axis pixel count (4× fewer bytes per
// blit) with no visible quality loss on a sub-1080p display canvas. Full
// resolution is restored before every export seek.
const PREVIEW_SCALE = 0.5   // fraction of native video dimensions
let   _previewMode  = false

export function getPreviewMode() { return _previewMode }

function _toPreview(entry) {
  if (entry.isPreview) return
  const { fabricImg, previewCanvas, nativeW, nativeH } = entry
  // Blit current frame at preview size so the transition is seamless
  if (entry.videoEl.readyState >= 2) {
    entry.previewCtx.drawImage(entry.videoEl, 0, 0, previewCanvas.width, previewCanvas.height)
  }
  // Compensate scale so display size stays identical despite smaller backing element
  fabricImg._origScaleX = (fabricImg._origScaleX ?? 1) * nativeW / previewCanvas.width
  fabricImg._origScaleY = (fabricImg._origScaleY ?? 1) * nativeH / previewCanvas.height
  fabricImg.scaleX = fabricImg._origScaleX * canvasScale
  fabricImg.scaleY = fabricImg._origScaleY * canvasScale
  fabricImg.setElement(previewCanvas)
  fabricImg.setCoords()
  entry.isPreview = true
}

function _toFull(entry) {
  if (!entry.isPreview) return
  const { fabricImg, offCanvas, previewCanvas, nativeW, nativeH } = entry
  // Re-blit at full resolution so the paused frame is crisp
  if (entry.videoEl.readyState >= 2) {
    entry.offCtx.drawImage(entry.videoEl, 0, 0, nativeW, nativeH)
  }
  fabricImg._origScaleX = (fabricImg._origScaleX ?? 1) * previewCanvas.width  / nativeW
  fabricImg._origScaleY = (fabricImg._origScaleY ?? 1) * previewCanvas.height / nativeH
  fabricImg.scaleX = fabricImg._origScaleX * canvasScale
  fabricImg.scaleY = fabricImg._origScaleY * canvasScale
  fabricImg.setElement(offCanvas)
  fabricImg.setCoords()
  entry.isPreview = false
}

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

  _updateHUD(pw, ph, canvasScale)

  new ResizeObserver(() => {
    if (_manualZoom) return
    const s = calcScale(wrap, pw, ph)
    if (Math.abs(s - canvasScale) > 0.005) rescale(s)
  }).observe(document.getElementById('canvas-area'))

  // Safe zone overlay element (sits on top of canvas-wrap)
  _safeZoneEl = document.createElement('div')
  _safeZoneEl.id = 'safe-zone-overlay'
  _safeZoneEl.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:30;display:none'
  wrap.appendChild(_safeZoneEl)

  return canvas
}

// ── Safe Zones ────────────────────────────────────────────────────────────────
/**
 * @param {null|'tiktok'|'youtube'|'instagram'} mode  null = hide
 */
export function setSafeZone(mode) {
  _safeZoneMode = mode
  if (!_safeZoneEl) return
  if (!mode) {
    _safeZoneEl.style.display = 'none'
    return
  }
  _safeZoneEl.style.display = 'block'
  _renderSafeZone()
}

function _renderSafeZone() {
  if (!_safeZoneEl) return
  _safeZoneEl.innerHTML = ''

  const cw = canvas?.width  || 1
  const ch = canvas?.height || 1

  const zones = {
    tiktok: [
      // TikTok safe area: avoid top 10% (profile/UI), bottom 20% (caption/buttons)
      { top: 0.10, left: 0.05, right: 0.05, bottom: 0.20, label: 'TikTok Safe', color: '#ff2d55' },
    ],
    youtube: [
      // YouTube: avoid outer 5% on all sides, bottom 10% for shelf
      { top: 0.05, left: 0.05, right: 0.05, bottom: 0.10, label: 'YT Safe', color: '#ff0000' },
    ],
    instagram: [
      // Instagram Reels: top 15%, bottom 20%
      { top: 0.15, left: 0.05, right: 0.05, bottom: 0.20, label: 'IG Safe', color: '#e1306c' },
    ],
  }

  const defs = zones[_safeZoneMode] || []
  for (const z of defs) {
    const x = z.left  * 100
    const y = z.top   * 100
    const w = (1 - z.left - z.right)  * 100
    const h = (1 - z.top  - z.bottom) * 100

    const div = document.createElement('div')
    div.style.cssText = `
      position:absolute;
      left:${x}%; top:${y}%; width:${w}%; height:${h}%;
      border: 2px dashed ${z.color};
      box-sizing: border-box;
      pointer-events: none;
    `
    // Label in corner
    const lbl = document.createElement('span')
    lbl.textContent = z.label
    lbl.style.cssText = `
      position:absolute; top:4px; left:6px;
      font-size:10px; font-weight:700; color:${z.color};
      background: rgba(0,0,0,.55); padding:1px 5px; border-radius:3px;
      font-family: -apple-system,sans-serif;
    `
    div.appendChild(lbl)
    _safeZoneEl.appendChild(div)
  }
}

export function getSafeZoneMode() { return _safeZoneMode }

// ── Canvas viewport controls ──────────────────────────────────────────────────

/** Manually set zoom level (0.1 – 3.0). Prevents auto-rescale on window resize. */
export function setZoom(scale) {
  _manualZoom = true
  const clamped = Math.max(0.1, Math.min(3, scale))
  rescale(clamped)
}

/** Fit the canvas to the available area and re-enable auto-rescale. */
export function fitToScreen() {
  _manualZoom = false
  const { width: pw, height: ph } = State.project.resolution
  const s = calcScale(null, pw, ph)
  rescale(s)
}

/** Scroll the viewport so the canvas is centred. */
export function centerCanvas() {
  const vp   = document.getElementById('canvas-viewport')
  const wrap = document.getElementById('canvas-wrap')
  if (!vp || !wrap) return
  vp.scrollLeft = (wrap.offsetWidth  - vp.clientWidth)  / 2
  vp.scrollTop  = (wrap.offsetHeight - vp.clientHeight) / 2
}

function calcScale(container, pw, ph) {
  const area = document.getElementById('canvas-area')
  const maxW = area.clientWidth  - 40
  const maxH = area.clientHeight - 40
  return Math.min(maxW / pw, maxH / ph, 1)
}

function _updateHUD(w, h, scale) {
  const pct = Math.round(scale * 100)
  const res  = document.getElementById('canvas-res-badge')
  const zoom = document.getElementById('canvas-zoom-badge')
  if (res)  res.textContent  = `${w}×${h} · ${State.project.fps}fps`
  if (zoom) zoom.textContent = `${pct}%`
  // Keep canvas controls slider in sync
  const slider = document.getElementById('cc-zoom-slider')
  const label  = document.getElementById('cc-zoom-pct')
  if (slider) slider.value = pct
  if (label)  label.textContent = `${pct}%`
}

function rescale(newScale) {
  if (!canvas) return
  const { width: pw, height: ph } = State.project.resolution
  const wrap = document.getElementById('canvas-wrap')
  canvasScale = newScale
  _updateHUD(pw, ph, newScale)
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
  _updateHUD(width, height, canvasScale)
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

    // Reuse a cached element if available — avoids re-decoding metadata.
    const cached  = VideoCache.acquire(src)
    const videoEl = cached || _makeVideoElement(src)

    const onMeta = () => {
      const vw = videoEl.videoWidth  || 640
      const vh = videoEl.videoHeight || 360
      const sc = Math.min((canvas.width * 0.9) / vw, (canvas.height * 0.9) / vh)

      // Off-screen canvas: Fabric.js 5.x doesn't reliably pull frames directly
      // from an HTMLVideoElement. We blit each decoded frame into this 2D canvas,
      // then Fabric renders from it — guaranteed to have a real pixel buffer.
      const offCanvas = document.createElement('canvas')
      offCanvas.width  = vw
      offCanvas.height = vh
      const offCtx = offCanvas.getContext('2d')

      // Preview canvas: 50 % native resolution for fast playback blits
      const previewCanvas = document.createElement('canvas')
      previewCanvas.width  = Math.max(1, Math.round(vw * PREVIEW_SCALE))
      previewCanvas.height = Math.max(1, Math.round(vh * PREVIEW_SCALE))
      const previewCtx = previewCanvas.getContext('2d')

      // opts.left/top/scaleX/scaleY are in native (unscaled) coords; multiply by canvasScale
      const fabricImg = new fabric.Image(offCanvas, {
        left:          opts.left   !== undefined ? opts.left   * canvasScale : (canvas.width  - vw * sc) / 2,
        top:           opts.top    !== undefined ? opts.top    * canvasScale : (canvas.height - vh * sc) / 2,
        scaleX:        opts.scaleX !== undefined ? opts.scaleX * canvasScale : sc,
        scaleY:        opts.scaleY !== undefined ? opts.scaleY * canvasScale : sc,
        angle:         opts.angle  ?? 0,
        opacity:       opts.opacity ?? 1,
        objectCaching: false,
        _clipId:       clipId,
        _type:         'video',
      })

      _storeOrigCoords(fabricImg)
      canvas.add(fabricImg)
      canvas.setActiveObject(fabricImg)

      // Blit first frame into offCanvas once the video has decoded pixels
      const onFirstFrame = () => {
        if (videoEl.readyState >= 2) offCtx.drawImage(videoEl, 0, 0, vw, vh)
        canvas.renderAll()
      }
      videoEl.addEventListener('loadeddata', onFirstFrame, { once: true })
      videoEl.addEventListener('seeked',     onFirstFrame, { once: true })
      videoEl.currentTime = 0

      videoRegistry.set(clipId, {
        videoEl,
        offCanvas,
        offCtx,
        previewCanvas,
        previewCtx,
        nativeW:     vw,
        nativeH:     vh,
        isPreview:   false,
        fabricImg,
        src,
        startTime:   opts.startTime   ?? 0,
        duration:    videoEl.duration,
        videoOffset: opts.videoOffset ?? 0,
      })

      // If playback is already running when this clip is added, enter preview mode
      if (_previewMode) _toPreview(videoRegistry.get(clipId))

      registerObject(clipId, fabricImg)
      resolve({ fabricImg, duration: videoEl.duration || 5 })
    }

    if (cached && videoEl.readyState >= 1) {
      // Element already has metadata — skip the load wait.
      onMeta()
    } else {
      videoEl.addEventListener('loadedmetadata', onMeta, { once: true })
      videoEl.addEventListener('error', () => reject(new Error('Video load error: ' + src)), { once: true })
      if (!cached) videoEl.load()
    }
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

  const seeks = []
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
        // Collect a promise per video so renderAll fires only after all frames decode.
        // Calling renderAll before seeked resolves draws the previous frame, not the target.
        seeks.push(new Promise(resolve => {
          videoEl.addEventListener('seeked', resolve, { once: true })
          videoEl.currentTime = seekTarget
        }))
      }
      anyVisible = true
    } else {
      fabricImg.visible = false
    }
  }

  if (seeks.length) {
    Promise.all(seeks).then(() => {
      _blitAllFrames()
      canvas.renderAll()
    })
  } else if (anyVisible || videoRegistry.size > 0) {
    _blitAllFrames()
    canvas.renderAll()
  }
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
  isPlaying    = true
  _previewMode = true

  for (const [clipId, entry] of videoRegistry) {
    const { videoEl, fabricImg, startTime, duration, videoOffset = 0 } = entry
    const clip  = getClipById(clipId)
    const speed = clip?.speed ?? 1
    const local = (State.playhead - startTime) * speed + videoOffset

    _toPreview(entry)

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
      const { videoEl, previewCtx, previewCanvas, fabricImg, startTime, duration, videoOffset = 0 } = entry
      const clip       = getClipById(clipId)
      const speed      = clip?.speed ?? 1
      const local      = (State.playhead - startTime) * speed + videoOffset
      const shouldShow = local >= videoOffset && local <= videoOffset + duration

      if (shouldShow) {
        fabricImg.visible = true
        // Blit current decoded frame into the preview canvas (50 % res = 4× faster blit)
        if (videoEl.readyState >= 2) previewCtx.drawImage(videoEl, 0, 0, previewCanvas.width, previewCanvas.height)
        if (videoEl.paused) {
          videoEl.currentTime  = Math.min(local, videoOffset + duration - 0.001)
          videoEl.playbackRate = speed
          videoEl.play().catch(err => console.warn('[CM] video play failed:', err))
        }
      } else if (fabricImg.visible) {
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
  isPlaying    = false
  _previewMode = false

  if (rafId) { cancelAnimationFrame(rafId); rafId = null }

  for (const entry of videoRegistry.values()) {
    entry.videoEl.pause()
    _toFull(entry)   // restore full-res backing canvas so paused frame is crisp
  }
  canvas.renderAll()
}

// ── Remove any clip object from canvas (by clipId, any type) ─────────────────
export function removeClipById(clipId) {
  if (videoRegistry.has(clipId)) {
    removeVideoClip(clipId)
    return
  }
  const obj = State.canvasObjects[clipId]
  if (obj) {
    canvas.remove(obj)
    unregisterObject(clipId)
    canvas.renderAll()
  }
}

// ── Remove video object ───────────────────────────────────────────────────────
export function removeVideoClip(clipId) {
  const entry = videoRegistry.get(clipId)
  if (!entry) return
  VideoCache.release(entry.src, entry.videoEl)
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
  // Export always needs full-resolution frames; ensure we're not in preview mode
  if (_previewMode) {
    _previewMode = false
    for (const entry of videoRegistry.values()) _toFull(entry)
  }

  const promises = []

  for (const [clipId, entry] of videoRegistry) {
    const { videoEl, fabricImg, startTime, duration, videoOffset = 0 } = entry
    const clip  = getClipById(clipId)
    const speed = clip?.speed ?? 1
    const local = (t - startTime) * speed + videoOffset

    if (local >= videoOffset && local <= videoOffset + duration + 0.05) {
      fabricImg.visible = true
      const target = Math.min(local, videoOffset + duration - 0.001)
      // Also seek when readyState < 2 (no decoded frame), even if currentTime appears correct.
      // This handles frame 0 on a fresh element and elements whose buffer was GC'd.
      const needsSeek = Math.abs(videoEl.currentTime - target) > 0.016
                        || videoEl.readyState < 2
      if (needsSeek) {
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
    if (videoRegistry.size > 0) {
      _blitAllFrames()
      canvas.renderAll()
    }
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

  // Build a video element for clipB — reuse cached if available (avoids re-decode)
  const cachedEl  = VideoCache.acquire(origEntry.src)
  const newVideoEl = cachedEl || _makeVideoElement(origEntry.src)

  const setupClipB = () => {
    const src = origEntry.fabricImg
    // Create a fresh off-screen canvas for clip B (same dimensions as the source video)
    const vw = newVideoEl.videoWidth  || origEntry.offCanvas?.width  || 640
    const vh = newVideoEl.videoHeight || origEntry.offCanvas?.height || 360
    const newOffCanvas = document.createElement('canvas')
    newOffCanvas.width  = vw
    newOffCanvas.height = vh
    const newOffCtx = newOffCanvas.getContext('2d')

    const newPreviewCanvas = document.createElement('canvas')
    newPreviewCanvas.width  = Math.max(1, Math.round(vw * PREVIEW_SCALE))
    newPreviewCanvas.height = Math.max(1, Math.round(vh * PREVIEW_SCALE))
    const newPreviewCtx = newPreviewCanvas.getContext('2d')
    const newFabricImg = new fabric.Image(newOffCanvas, {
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

    // Clone effect stack (or migrate old raw filters for pre-stack clips)
    if (src._effectStack?.length) {
      ES.restoreStack(newFabricImg, ES.captureStack(src))
    } else if (src.filters?.length) {
      newFabricImg.filters = src.filters.slice()
      newFabricImg.applyFilters()
    }

    newFabricImg.visible = false   // hidden until playhead enters clipB's range
    canvas.add(newFabricImg)

    videoRegistry.set(clipB.id, {
      videoEl:      newVideoEl,
      offCanvas:    newOffCanvas,
      offCtx:       newOffCtx,
      previewCanvas: newPreviewCanvas,
      previewCtx:   newPreviewCtx,
      nativeW:      vw,
      nativeH:      vh,
      isPreview:    false,
      fabricImg:    newFabricImg,
      src:          origEntry.src,
      startTime:    clipB.startTime,
      duration:     newVideoEl.duration - (clipB.videoOffset || 0),
      videoOffset:  clipB.videoOffset || 0,
    })

    if (_previewMode) _toPreview(videoRegistry.get(clipB.id))

    registerObject(clipB.id, newFabricImg)
    canvas.renderAll()
  }

  if (cachedEl && newVideoEl.readyState >= 1) {
    setupClipB()
  } else {
    newVideoEl.addEventListener('loadedmetadata', setupClipB, { once: true })
    if (!cachedEl) newVideoEl.load()
  }
})

// ── Filters (image + video objects) ──────────────────────────────────────────
// Routes through ES.updateSingleEffect so the _effectStack stays as source of truth.
export function updateActiveFilter(key, value) {
  const obj = canvas?.getActiveObject()
  if (!obj || obj._type === 'text' || obj._type === 'rect' ||
      obj._type === 'circle' || obj._type === 'line') return

  const paramKey = key === 'hue' ? 'rotation' : key
  ES.updateSingleEffect(obj, key, paramKey, value)
  canvas.renderAll()
}

export function getActiveFilters() {
  const obj = canvas?.getActiveObject()
  if (!obj) return null
  const out = { brightness: 0, contrast: 0, saturation: 0, hue: 0, grayscale: false, sepia: false }
  for (const e of (obj._effectStack || [])) {
    if (e.type === 'brightness') out.brightness = e.params.brightness
    if (e.type === 'contrast')   out.contrast   = e.params.contrast
    if (e.type === 'saturation') out.saturation = e.params.saturation
    if (e.type === 'hue')        out.hue        = e.params.rotation
    if (e.type === 'grayscale')  out.grayscale  = true
    if (e.type === 'sepia')      out.sepia      = true
  }
  return out
}

export function applyPresetFilter(presetId) {
  const obj = canvas?.getActiveObject()
  if (!obj || obj._type === 'text' || obj._type === 'rect' || obj._type === 'circle' || obj._type === 'line') return
  ES.setPreset(obj, presetId)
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
export function getCanvas()       { return canvas }
export function getScale()        { return canvasScale }
export function getVideoEntry(id) { return videoRegistry.get(id) ?? null }
export function toDataURL()   { return canvas.toDataURL({ format: 'png',  multiplier: 1 / canvasScale }) }
export function exportFrame() { return canvas.toDataURL({ format: 'jpeg', quality: 0.92, multiplier: 1 / canvasScale }) }

// Reused across export frames — allocated once per export resolution.
let _exportSnapCanvas = null

/**
 * Render the current canvas state at full export resolution and return a
 * transferable ImageBitmap for the export Worker.
 *
 * Uses Fabric's viewport-transform trick: temporarily resize the canvas to
 * export dimensions, apply a scale-up viewport so every object renders at its
 * native (non-display) coordinates, copy the pixels to a persistent snapshot
 * canvas, then immediately restore the display canvas — all synchronously
 * before yielding to the event loop. Quality is identical to toDataURL({
 * multiplier }) but JPEG encoding is handled off-thread by the Worker.
 */
export async function snapshotFrameForExport() {
  const { width: pw, height: ph } = State.project.resolution
  const m = 1 / canvasScale   // viewport multiplier: display → native coords

  if (!_exportSnapCanvas
    || _exportSnapCanvas.width  !== pw
    || _exportSnapCanvas.height !== ph) {
    _exportSnapCanvas         = document.createElement('canvas')
    _exportSnapCanvas.width   = pw
    _exportSnapCanvas.height  = ph
  }

  const origW  = canvas.width
  const origH  = canvas.height
  const origVP = canvas.viewportTransform.slice()

  // Resize Fabric canvas + apply export-scale viewport → objects render at native coords
  canvas.setDimensions({ width: pw, height: ph })
  canvas.setViewportTransform([m, 0, 0, m, 0, 0])
  canvas.renderAll()

  // Copy pixels synchronously before any async suspension
  _exportSnapCanvas.getContext('2d').drawImage(canvas.lowerCanvasEl, 0, 0)

  // Restore display state immediately
  canvas.setDimensions({ width: origW, height: origH })
  canvas.setViewportTransform(origVP)
  canvas.renderAll()

  // createImageBitmap on the snapshot (not the display canvas) — safe to reuse _exportSnapCanvas
  return createImageBitmap(_exportSnapCanvas)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Copy the current decoded frame of every visible video into its active canvas. */
function _blitAllFrames() {
  for (const [, entry] of videoRegistry) {
    const { videoEl, offCtx, offCanvas, previewCtx, previewCanvas, isPreview } = entry
    if (videoEl.readyState >= 2) {
      if (isPreview) {
        previewCtx.drawImage(videoEl, 0, 0, previewCanvas.width, previewCanvas.height)
      } else {
        offCtx.drawImage(videoEl, 0, 0, offCanvas.width, offCanvas.height)
      }
    }
  }
}

function _storeOrigCoords(obj) {
  obj._origLeft   = obj.left   / canvasScale
  obj._origTop    = obj.top    / canvasScale
  obj._origScaleX = obj.scaleX / canvasScale
  obj._origScaleY = obj.scaleY / canvasScale
}

// ── Auto resize: reposition all objects for a new canvas resolution ───────────
/**
 * Called immediately after setResolution() so canvasScale is already updated.
 *
 * Strategy:
 *  - Full-frame video/image (≥72% of old canvas): scale to COVER the new canvas + center.
 *  - Everything else: map center proportionally, scale uniformly by min(newW/oldW, newH/oldH).
 *  - Textboxes: update fontSize + wrap width directly; keep scaleX/Y = 1.
 */
export function autoResizeObjects(oldW, oldH, newW, newH) {
  if (!canvas) return

  const newCanvasScale = canvasScale              // updated by onResolutionChange
  const oldCanvasScale = calcScale(null, oldW, oldH)

  const ratioX       = newW / oldW
  const ratioY       = newH / oldH
  const uniformScale = Math.min(ratioX, ratioY)   // fit-inside ratio

  for (const obj of canvas.getObjects()) {
    const origLeft   = obj._origLeft   ?? (obj.left   / oldCanvasScale)
    const origTop    = obj._origTop    ?? (obj.top    / oldCanvasScale)
    const origScaleX = obj._origScaleX ?? (obj.scaleX / oldCanvasScale)
    const origScaleY = obj._origScaleY ?? (obj.scaleY / oldCanvasScale)

    // Native display size of the object
    const nativeDisplayW = obj.width  * origScaleX
    const nativeDisplayH = obj.height * origScaleY

    // Full-frame detection: media objects that cover ≥72% of the old canvas
    const isMedia      = obj._type === 'video' || obj._type === 'image'
    const isFullFrame  = isMedia
      && nativeDisplayW >= oldW * 0.72
      && nativeDisplayH >= oldH * 0.72

    let newOrigLeft, newOrigTop, newOrigScaleX, newOrigScaleY

    if (isFullFrame) {
      // Scale to COVER the new canvas, then center
      const coverScale = Math.max(newW / obj.width, newH / obj.height)
      newOrigScaleX = coverScale
      newOrigScaleY = coverScale
      newOrigLeft   = (newW - obj.width  * coverScale) / 2
      newOrigTop    = (newH - obj.height * coverScale) / 2
    } else {
      // Map center proportionally, scale uniformly
      const oldCenterX = origLeft + nativeDisplayW / 2
      const oldCenterY = origTop  + nativeDisplayH / 2
      const newCenterX = oldCenterX * ratioX
      const newCenterY = oldCenterY * ratioY

      newOrigScaleX = origScaleX * uniformScale
      newOrigScaleY = origScaleY * uniformScale

      const newNativeW = obj.width  * newOrigScaleX
      const newNativeH = obj.height * newOrigScaleY
      newOrigLeft = newCenterX - newNativeW / 2
      newOrigTop  = newCenterY - newNativeH / 2
    }

    // Store updated native coords
    obj._origLeft = newOrigLeft
    obj._origTop  = newOrigTop

    if (obj.type === 'textbox' && !isFullFrame) {
      // For text: scale fontSize + wrap-width directly, keep scaleX/Y = 1
      const nativeFontSize = obj.fontSize / oldCanvasScale
      const nativeBoxWidth = obj.width    / oldCanvasScale
      obj.fontSize = Math.round(nativeFontSize * uniformScale * newCanvasScale)
      obj.width    = nativeBoxWidth * ratioX * newCanvasScale
      obj._origScaleX = 1 / newCanvasScale
      obj._origScaleY = 1 / newCanvasScale
      obj.set({ left: newOrigLeft * newCanvasScale, top: newOrigTop * newCanvasScale, scaleX: 1, scaleY: 1 })
    } else {
      obj._origScaleX = newOrigScaleX
      obj._origScaleY = newOrigScaleY
      obj.set({
        left:   newOrigLeft   * newCanvasScale,
        top:    newOrigTop    * newCanvasScale,
        scaleX: newOrigScaleX * newCanvasScale,
        scaleY: newOrigScaleY * newCanvasScale,
      })
    }

    obj.setCoords()
  }

  canvas.renderAll()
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
      // Effect stack (image / video only) — replaces old flat 'filters' key
      _effectStack: ES.captureStack(obj),
      // Keyframes
      _keyframes: KM.captureKeyframes(obj),
    }
  }
  return result
}

/**
 * Clear the canvas and rebuild every object from a captured snapshot.
 * Called by undo-manager._restore().
 */
export async function restoreObjects(objectSnaps, assets, tracks) {
  // Stop any RAF loop
  if (isPlaying) { isPlaying = false; if (rafId) { cancelAnimationFrame(rafId); rafId = null } }

  // Return video elements to cache (keeps them warm for immediate reuse on restore)
  for (const [, entry] of videoRegistry) {
    try { VideoCache.release(entry.src, entry.videoEl) } catch {}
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
    // Restore effect stack on image/video objects
    if (snap._type === 'video' || snap._type === 'image') {
      if (snap._effectStack?.length > 0) {
        ES.restoreStack(obj, snap._effectStack)
      } else if (snap.filters && Object.values(snap.filters).some(Boolean)) {
        // Backward compat: old saves stored a flat { brightness, contrast, ... } object
        ES.migrateFromOldFilters(obj, snap.filters)
      }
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
