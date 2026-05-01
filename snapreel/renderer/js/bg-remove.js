/**
 * bg-remove.js — AI Background Removal UI module.
 *
 * Flow:
 *   1. Select a video or image asset
 *   2. Pick output mode: transparent (WebM with alpha) or color-fill (MP4/PNG)
 *   3. Run → progress → auto-import result as new asset
 */

import { State, bus, addClip, uid } from './state.js'
import * as UndoManager from './undo-manager.js'

// ── Module state ──────────────────────────────────────────────────────────────

let _selectedAssetId = null
let _running         = false
let _fillColor       = '#00ff00'

// ── Init ──────────────────────────────────────────────────────────────────────

export function init() {
  _bindModal()
}

// ── Modal ─────────────────────────────────────────────────────────────────────

function _bindModal() {
  const modal = document.getElementById('modal-bg-remove')
  if (!modal) return

  document.getElementById('btn-bg-remove')?.addEventListener('click', () => {
    _resetUI()
    modal.classList.remove('hidden')
    _refreshAssetList()
  })

  modal.querySelectorAll('[data-close="modal-bg-remove"]').forEach(b =>
    b.addEventListener('click', () => { if (!_running) modal.classList.add('hidden') })
  )
  modal.addEventListener('click', e => {
    if (e.target === modal && !_running) modal.classList.add('hidden')
  })

  // Asset selection
  document.getElementById('bgr-asset-list')?.addEventListener('click', e => {
    const item = e.target.closest('.ts-asset-item')
    if (!item) return
    modal.querySelectorAll('#bgr-asset-list .ts-asset-item').forEach(el => el.classList.remove('selected'))
    item.classList.add('selected')
    _selectedAssetId = item.dataset.id
    _updateVideoWarning()
    document.getElementById('bgr-run-btn')?.removeAttribute('disabled')
  })

  // Mode radio toggles the color row
  modal.querySelectorAll('input[name="bgr-mode"]').forEach(r =>
    r.addEventListener('change', _updateColorRowVisibility)
  )

  // Color picker keeps swatch in sync
  document.getElementById('bgr-fill-color')?.addEventListener('input', e => {
    _fillColor = e.target.value
    const swatch = document.getElementById('bgr-color-swatch')
    if (swatch) swatch.style.background = _fillColor
  })

  // Run / cancel
  document.getElementById('bgr-run-btn')?.addEventListener('click', _startRemoval)
  document.getElementById('bgr-cancel-btn')?.addEventListener('click', () => {
    window.electronAPI?.aiBgRemoveCancel?.()
    _running = false
    _resetProgress()
    document.getElementById('bgr-run-btn')?.removeAttribute('disabled')
    document.getElementById('bgr-cancel-btn')?.classList.add('hidden')
  })
}

function _updateVideoWarning() {
  const asset = State.assets.find(a => a.id === _selectedAssetId)
  document.getElementById('bgr-video-warn')?.classList.toggle('hidden', !asset || asset.type !== 'video')
}

function _updateColorRowVisibility() {
  const mode = document.querySelector('input[name="bgr-mode"]:checked')?.value ?? 'transparent'
  document.getElementById('bgr-color-row')?.classList.toggle('hidden', mode === 'transparent')
}

function _refreshAssetList() {
  const list = document.getElementById('bgr-asset-list')
  if (!list) return
  _selectedAssetId = null
  document.getElementById('bgr-run-btn')?.setAttribute('disabled', '')

  const assets = State.assets.filter(a => a.type === 'video' || a.type === 'image')
  if (!assets.length) {
    list.innerHTML = '<p class="props-empty" style="padding:12px">No media assets yet. Import a video or image first.</p>'
    return
  }
  list.innerHTML = assets.map(asset => `
    <div class="ts-asset-item" data-id="${asset.id}">
      <div class="ts-asset-thumb">
        ${asset.thumbnail
          ? `<img src="${asset.thumbnail}" alt="" />`
          : `<span class="ts-asset-ico">${asset.type === 'video' ? '▶' : '🖼'}</span>`}
      </div>
      <div class="ts-asset-name">${asset.name}</div>
    </div>
  `).join('')
}

function _resetUI() {
  _running         = false
  _selectedAssetId = null
  _resetProgress()
  document.getElementById('bgr-run-btn')?.setAttribute('disabled', '')
  document.getElementById('bgr-cancel-btn')?.classList.add('hidden')
  document.getElementById('bgr-video-warn')?.classList.add('hidden')
  _updateColorRowVisibility()
}

function _resetProgress() {
  const fill = document.getElementById('bgr-progress-fill')
  if (fill) fill.style.width = '0%'
  const msg = document.getElementById('bgr-status-msg')
  if (msg) msg.textContent = ''
  document.getElementById('bgr-progress-area')?.classList.add('hidden')
}

// ── Run ───────────────────────────────────────────────────────────────────────

async function _startRemoval() {
  if (!_selectedAssetId) return
  const asset = State.assets.find(a => a.id === _selectedAssetId)
  if (!asset) return

  const mode      = document.querySelector('input[name="bgr-mode"]:checked')?.value ?? 'transparent'
  const fillColor = _fillColor

  _running = true
  document.getElementById('bgr-run-btn')?.setAttribute('disabled', '')
  document.getElementById('bgr-cancel-btn')?.classList.remove('hidden')
  document.getElementById('bgr-progress-area')?.classList.remove('hidden')
  _setProgress(0, 'Starting…')

  window.electronAPI?.onBgRemoveProgress?.(({ step, pct, msg }) => {
    const icon = { extract: '📽 ', removing: '✂ ', assembling: '🎞 ' }[step] ?? ''
    _setProgress(pct, icon + msg)
  })

  window.electronAPI?.onBgRemoveDone?.(({ outputPath, isVideo }) => {
    _running = false
    _setProgress(100, 'Done! Importing result…')
    document.getElementById('bgr-cancel-btn')?.classList.add('hidden')
    _importResult(outputPath, isVideo, asset)
    document.getElementById('modal-bg-remove')?.classList.add('hidden')
  })

  window.electronAPI?.onBgRemoveError?.(({ error }) => {
    _running = false
    _setProgress(0, `Error: ${error}`)
    document.getElementById('bgr-run-btn')?.removeAttribute('disabled')
    document.getElementById('bgr-cancel-btn')?.classList.add('hidden')
  })

  const result = await window.electronAPI?.aiBgRemove?.({
    inputPath: asset.path,
    mode,
    fillColor,
  })

  if (!result?.ok) {
    _running = false
    _setProgress(0, result?.error ?? 'Failed to start. Run the setup script first.')
    document.getElementById('bgr-run-btn')?.removeAttribute('disabled')
    document.getElementById('bgr-cancel-btn')?.classList.add('hidden')
  }
}

function _setProgress(pct, msg) {
  const fill = document.getElementById('bgr-progress-fill')
  if (fill) fill.style.width = `${pct}%`
  const label = document.getElementById('bgr-status-msg')
  if (label) label.textContent = msg
}

// ── Import result ─────────────────────────────────────────────────────────────

async function _importResult(outputPath, isVideo, sourceAsset) {
  if (!outputPath) return
  UndoManager.push()

  const assetType = isVideo ? 'video' : 'image'
  const assetId   = uid()
  const baseName  = sourceAsset.name.replace(/\.[^.]+$/, '')
  const assetName = `${baseName} (no bg)`

  let dataUrl = null
  try { dataUrl = await window.electronAPI?.readFile?.(outputPath) ?? null } catch {}

  State.assets.push({
    id: assetId, name: assetName, type: assetType,
    path: outputPath, src: outputPath, dataUrl, thumbnail: null,
  })
  bus.emit('assets:changed', State.assets)

  if (isVideo) {
    const videoTrack = State.tracks.find(t => t.type === 'video')
    if (videoTrack) {
      addClip(videoTrack.id, {
        id:        uid(),
        assetId,
        name:      assetName,
        startTime: State.playhead,
        duration:  State.project.duration - State.playhead,
      })
      bus.emit('tracks:changed', State.tracks)
    }
  }
  // Images land in the asset panel — user drags to canvas at their chosen position
}
