/**
 * talking-scene.js — Talking Scene Module orchestration.
 *
 * Handles the setup wizard (modal), state mutations, and canvas placement
 * for the speaker video. Caption rendering is delegated to caption-engine.js.
 *
 * Isolation rule: no talking-scene logic lives in canvas-manager, timeline,
 * or properties-panel — those modules remain unaware of this feature.
 */

import { State, bus, addClip, addTrack, uid } from './state.js'
import { TALKING_TEMPLATES, SPEAKER_CROPS } from './talking-templates.js'
import * as CM          from './canvas-manager.js'
import * as UndoManager from './undo-manager.js'
import * as CaptionEngine from './caption-engine.js'

// ── Public init ───────────────────────────────────────────────────────────────

export function init() {
  CaptionEngine.init()
  _bindModal()
}

// ── State helpers ─────────────────────────────────────────────────────────────

export function setTalkingSceneState(updates) {
  if (!State.talkingScene) {
    State.talkingScene = { enabled: false, layout: 'speaker-left', speakerClipId: null, captionTrackId: null }
  }
  Object.assign(State.talkingScene, updates)
  bus.emit('talkingScene:changed', State.talkingScene)
}

// ── Setup: create speaker clip + position it on canvas ────────────────────────

export async function setupTalkingScene({ assetId, layout }) {
  const asset = State.assets.find(a => a.id === assetId)
  if (!asset) return

  UndoManager.push()

  const template = TALKING_TEMPLATES[layout] ?? TALKING_TEMPLATES['speaker-left']
  const { width: pw, height: ph } = State.project.resolution
  const scale = CM.getScale()

  // ── 1. Add speaker clip to the video track ──
  const videoTrack = State.tracks.find(t => t.type === 'video')
  if (!videoTrack) { alert('No video track found.'); return }

  const clipId     = uid()
  const duration   = State.project.duration

  addClip(videoTrack.id, {
    id:        clipId,
    assetId,
    name:      asset.name,
    startTime: 0,
    duration,
    role:      'speaker',
  })

  // ── 2. Place the video on canvas using the template layout ──
  const s = template.speaker
  try {
    // Let addVideo handle the initial load; we reposition after metadata is known
    await CM.addVideo(asset.src, { clipId })

    const entry = CM.getVideoEntry(clipId)
    if (entry) {
      const vw = entry.videoEl.videoWidth  || 1280
      const vh = entry.videoEl.videoHeight || 720

      // Target canvas-pixel dimensions for the speaker zone
      const targetW = s.w * pw * scale
      const targetH = s.h * ph * scale
      const sc = Math.min(targetW / vw, targetH / vh)   // uniform scale

      const canvasLeft = s.x * pw * scale
      const canvasTop  = s.y * ph * scale

      entry.fabricImg.set({
        left:   canvasLeft,
        top:    canvasTop,
        scaleX: sc,
        scaleY: sc,
      })
      // Keep native-coord cache in sync so rescale on window resize stays correct
      entry.fabricImg._origLeft   = s.x * pw
      entry.fabricImg._origTop    = s.y * ph
      entry.fabricImg._origScaleX = sc / scale
      entry.fabricImg._origScaleY = sc / scale
      entry.fabricImg.setCoords()
      CM.getCanvas()?.renderAll()
    }
  } catch (err) {
    console.error('[TalkingScene] Could not add video:', err)
  }

  // ── 3. Ensure a caption track exists (reuse existing overlay track) ──
  let captionTrack = State.tracks.find(t => t.type === 'overlay')
  if (!captionTrack) {
    const trackId = 'track-captions-' + uid()
    addTrack({ id: trackId, type: 'overlay', label: 'Captions', clips: [] })
    captionTrack = State.tracks.find(t => t.id === trackId)
  }

  // ── 4. Persist talking scene state ──
  setTalkingSceneState({
    enabled:        true,
    layout,
    speakerClipId:  clipId,
    captionTrackId: captionTrack?.id ?? null,
  })
}

// ── Speaker crop preset ───────────────────────────────────────────────────────

/**
 * Re-position the speaker Fabric.js object according to a crop preset.
 * The preset adjusts the speaker zone within the side of the canvas determined
 * by the current layout (left half or right half).
 */
export function applySpeakerCrop(clipId, presetId) {
  const crop = SPEAKER_CROPS[presetId]
  if (!crop) return

  const entry = CM.getVideoEntry(clipId)
  if (!entry?.fabricImg) return

  const ts     = State.talkingScene
  const layout = TALKING_TEMPLATES[ts?.layout] ?? TALKING_TEMPLATES['speaker-left']
  const { width: pw, height: ph } = State.project.resolution
  const scale  = CM.getScale()

  UndoManager.push()

  if (crop.x === null) {
    // Revert to template default
    const s      = layout.speaker
    const vw     = entry.videoEl?.videoWidth  || 1280
    const vh     = entry.videoEl?.videoHeight || 720
    const targetW = s.w * pw * scale
    const targetH = s.h * ph * scale
    const sc      = Math.min(targetW / vw, targetH / vh)

    entry.fabricImg.set({
      left:   s.x * pw * scale,
      top:    s.y * ph * scale,
      scaleX: sc,
      scaleY: sc,
    })
    entry.fabricImg._origLeft   = s.x * pw
    entry.fabricImg._origTop    = s.y * ph
    entry.fabricImg._origScaleX = sc / scale
    entry.fabricImg._origScaleY = sc / scale
  } else {
    // Offset x within the speaker's half of the canvas
    const halfOffset = ts?.layout === 'speaker-right' ? 0.54 : 0
    const absX = (halfOffset + crop.x) * pw * scale
    const absY = crop.y * ph * scale
    const vw   = entry.videoEl?.videoWidth  || 1280
    const vh   = entry.videoEl?.videoHeight || 720
    const sc   = Math.min((crop.w * pw * scale) / vw, (crop.h * ph * scale) / vh)

    entry.fabricImg.set({
      left:   absX,
      top:    absY,
      scaleX: sc,
      scaleY: sc,
    })
    entry.fabricImg._origLeft   = absX / scale
    entry.fabricImg._origTop    = absY / scale
    entry.fabricImg._origScaleX = sc / scale
    entry.fabricImg._origScaleY = sc / scale
  }

  entry.fabricImg.setCoords()
  CM.getCanvas()?.renderAll()
  bus.emit('talkingScene:cropChanged', { clipId, presetId })
}

// ── Caption clip helpers ──────────────────────────────────────────────────────

/**
 * Add a caption clip to the caption track.
 * @param {{ text:string, startTime:number, duration:number, style?:string }} opts
 */
export function addCaptionClip({ text, startTime, duration, style = 'minimal' }) {
  const ts = State.talkingScene
  if (!ts?.enabled) return null

  const track = State.tracks.find(t => t.id === ts.captionTrackId)
    ?? State.tracks.find(t => t.type === 'overlay')
  if (!track) return null

  const clip = {
    id:             uid(),
    assetId:        null,
    name:           text,
    startTime,
    duration,
    role:           'caption',
    captionStyle:   style,
    captionColor:   '#ffffff',
    captionFontSize: null,   // null = use preset default
  }
  addClip(track.id, clip)
  return clip
}

// ── Modal wizard ──────────────────────────────────────────────────────────────

let _selectedAssetId = null

function _bindModal() {
  const modal = document.getElementById('modal-talking-scene')
  if (!modal) return

  // Open
  document.getElementById('btn-talking-scene')?.addEventListener('click', () => {
    _resetWizard()
    modal.classList.remove('hidden')
  })

  // Close
  modal.querySelectorAll('[data-close="modal-talking-scene"]').forEach(b =>
    b.addEventListener('click', () => modal.classList.add('hidden'))
  )
  modal.addEventListener('click', e => { if (e.target === modal) modal.classList.add('hidden') })

  // Step 1 → Step 2: video asset selected
  const assetList = document.getElementById('ts-asset-list')

  const _refreshAssets = () => {
    if (!assetList) return
    _selectedAssetId = null
    document.getElementById('ts-step1-next')?.setAttribute('disabled', '')

    const videos = State.assets.filter(a => a.type === 'video')
    if (!videos.length) {
      assetList.innerHTML = '<p class="props-empty" style="padding:12px">No video assets imported yet.<br>Import a video first.</p>'
      return
    }
    assetList.innerHTML = ''
    videos.forEach(asset => {
      const item = document.createElement('div')
      item.className = 'ts-asset-item'
      item.dataset.id = asset.id
      item.innerHTML = `
        <div class="ts-asset-thumb">
          ${asset.thumbnail ? `<img src="${asset.thumbnail}" alt="" />` : '<span class="ts-asset-ico">▶</span>'}
        </div>
        <div class="ts-asset-name">${asset.name}</div>`
      item.addEventListener('click', () => {
        assetList.querySelectorAll('.ts-asset-item').forEach(el => el.classList.remove('selected'))
        item.classList.add('selected')
        _selectedAssetId = asset.id
        document.getElementById('ts-step1-next')?.removeAttribute('disabled')
      })
      assetList.appendChild(item)
    })
  }

  // Refresh asset list when modal opens or assets change
  document.getElementById('btn-talking-scene')?.addEventListener('click', _refreshAssets)
  bus.on('assets:changed', () => {
    if (!modal.classList.contains('hidden')) _refreshAssets()
  })

  // Step navigation
  document.getElementById('ts-step1-next')?.addEventListener('click', () => {
    if (!_selectedAssetId) return
    _showStep(2)
  })

  // Layout card selection
  let _selectedLayout = 'speaker-left'
  modal.querySelectorAll('.ts-layout-card').forEach(card => {
    card.addEventListener('click', () => {
      modal.querySelectorAll('.ts-layout-card').forEach(c => c.classList.remove('selected'))
      card.classList.add('selected')
      _selectedLayout = card.dataset.layout
    })
  })
  // Pre-select first
  modal.querySelector('.ts-layout-card')?.classList.add('selected')

  document.getElementById('ts-step2-back')?.addEventListener('click', () => _showStep(1))

  document.getElementById('ts-step2-apply')?.addEventListener('click', async () => {
    if (!_selectedAssetId) return
    modal.classList.add('hidden')
    await setupTalkingScene({ assetId: _selectedAssetId, layout: _selectedLayout })
  })

  // Add caption clip at playhead
  document.getElementById('btn-ts-add-caption')?.addEventListener('click', () => {
    const clip = addCaptionClip({
      text:      'Caption text here',
      startTime: State.playhead,
      duration:  2,
      style:     'minimal',
    })
    if (clip) bus.emit('tracks:changed', State.tracks)
    modal.classList.add('hidden')
  })

  // Disable scene button
  document.getElementById('btn-ts-disable')?.addEventListener('click', () => {
    setTalkingSceneState({ enabled: false })
    CaptionEngine.clearCaption()
    modal.classList.add('hidden')
  })
}

function _showStep(n) {
  document.querySelectorAll('.ts-step').forEach(el => el.classList.add('hidden'))
  document.getElementById(`ts-step${n}`)?.classList.remove('hidden')
}

function _resetWizard() {
  _showStep(1)
  document.getElementById('ts-step1-next')?.setAttribute('disabled', '')
  document.getElementById('ts-asset-list')?.querySelectorAll('.ts-asset-item').forEach(el => el.classList.remove('selected'))
  document.querySelector('.ts-layout-card')?.classList.add('selected')

  // Show/hide disable button based on current state
  const isEnabled = State.talkingScene?.enabled
  document.getElementById('btn-ts-disable-wrap')?.classList.toggle('hidden', !isEnabled)
}
