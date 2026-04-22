/**
 * assets-panel.js — Import media, render asset grid, add to canvas + timeline.
 * Phase 2: video thumbnail generation, file:// URLs for video/audio.
 */

import { State, bus, addAsset, addClip, uid } from './state.js'
import * as CM          from './canvas-manager.js'
import * as UndoManager from './undo-manager.js'

const EXT_IMAGE = ['jpg','jpeg','png','gif','webp','svg']
const EXT_VIDEO = ['mp4','webm','mov','avi','mkv']
const EXT_AUDIO = ['mp3','wav','ogg','aac','m4a','flac']

// ── Init ──────────────────────────────────────────────────────────────────────
export function init() {
  document.getElementById('btn-import').addEventListener('click',    openImport)
  document.getElementById('btn-add-asset').addEventListener('click', openImport)

  document.querySelectorAll('.ptab').forEach(btn =>
    btn.addEventListener('click', () => {
      document.querySelectorAll('.ptab').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      renderList(btn.dataset.tab)
    })
  )

  bus.on('assets:changed', () => renderList(activeTab()))
}

// ── Import dialog ─────────────────────────────────────────────────────────────
async function openImport() {
  const paths = await window.electronAPI.openFiles({
    title: 'Import Media',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'All Media', extensions: [...EXT_IMAGE, ...EXT_VIDEO, ...EXT_AUDIO] },
      { name: 'Images',    extensions: EXT_IMAGE },
      { name: 'Videos',    extensions: EXT_VIDEO },
      { name: 'Audio',     extensions: EXT_AUDIO },
    ],
  })
  if (!paths?.length) return

  for (const filePath of paths) {
    const ext  = filePath.split('.').pop().toLowerCase()
    const type = extType(ext)
    const name = filePath.split(/[/\\]/).pop()
    const src  = toFileUrl(filePath)

    let dataUrl   = null
    let thumbnail = null

    if (type === 'image') {
      // Images are small enough to load as base64 for canvas use
      dataUrl = await window.electronAPI.readFile(filePath)
    } else if (type === 'video') {
      // Videos stay on disk — use file:// URL, just grab a thumbnail
      thumbnail = await captureVideoThumbnail(src)
    }
    // audio: no thumbnail, no base64 — path is enough

    addAsset({ id: uid(), name, type, path: filePath, src, dataUrl, thumbnail })
  }
}

// ── Render asset list ─────────────────────────────────────────────────────────
function renderList(tab = 'media') {
  const el   = document.getElementById('asset-list')
  const list = State.assets.filter(a =>
    tab === 'audio' ? a.type === 'audio' : a.type !== 'audio'
  )

  if (!list.length) {
    el.innerHTML = `<div class="assets-empty">No ${tab} files yet.<br>Click <strong>+</strong> to import.</div>`
    return
  }

  el.innerHTML = ''
  list.forEach(asset => {
    const item = document.createElement('div')
    item.className       = 'asset-item'
    item.dataset.assetId = asset.id
    item.title           = 'Double-click to add to canvas & timeline'

    if (asset.type === 'image') {
      item.innerHTML = `<img class="asset-thumb" src="${asset.dataUrl}" />`
    } else if (asset.type === 'video') {
      if (asset.thumbnail) {
        item.innerHTML = `<div class="asset-video-thumb">
          <img class="asset-thumb" src="${asset.thumbnail}" />
          <div class="asset-video-badge">▶</div>
        </div>`
      } else {
        item.innerHTML = `<div class="asset-icon video">▶</div>`
      }
    } else {
      item.innerHTML = `<div class="asset-icon audio">♪</div>`
    }

    item.innerHTML += `<div class="asset-name">${asset.name}</div>`
    item.addEventListener('dblclick', () => addToProject(asset))

    // Drag-and-drop to timeline
    item.draggable = true
    item.addEventListener('dragstart', e => {
      e.dataTransfer.setData('application/x-snapreel-asset', asset.id)
      e.dataTransfer.effectAllowed = 'copy'
      item.classList.add('dragging')
    })
    item.addEventListener('dragend', () => item.classList.remove('dragging'))

    el.appendChild(item)
  })
}

// ── Add asset to canvas + timeline ────────────────────────────────────────────
export async function addToProject(asset, startTime = null) {
  UndoManager.push()
  const clipId = uid()
  const start  = startTime !== null ? startTime : State.playhead

  if (asset.type === 'image') {
    await CM.addImage(asset.dataUrl, { clipId })
    addClip('track-video', {
      id: clipId, assetId: asset.id, name: asset.name,
      startTime: start, duration: 3,
    })
  }
  else if (asset.type === 'video') {
    // Show loading indicator on the clip item
    _setItemLoading(asset.id, true)
    try {
      const result = await CM.addVideo(asset.src, { clipId, startTime: start })
      const duration = Math.min(result.duration || 5, State.project.duration)
      addClip('track-video', {
        id: clipId, assetId: asset.id, name: asset.name,
        startTime: start, duration,
      })
    } catch (err) {
      console.error('Video load failed:', err)
      alert(`Could not load video: ${asset.name}\n${err.message}`)
    } finally {
      _setItemLoading(asset.id, false)
    }
  }
  else if (asset.type === 'audio') {
    addClip('track-audio', {
      id: clipId, assetId: asset.id, name: asset.name,
      startTime: start, duration: State.project.duration, volume: 1,
    })
    // Trigger audio engine to decode the file and compute the waveform
    bus.emit('audio:load', { clipId, src: asset.src })
  }
}

// ── Video thumbnail generation ────────────────────────────────────────────────
function captureVideoThumbnail(src, seekTo = 0.5) {
  return new Promise(resolve => {
    const video  = document.createElement('video')
    const canvas = document.createElement('canvas')
    video.src    = src
    video.muted  = true
    video.preload = 'metadata'
    video.crossOrigin = 'anonymous'

    const cleanup = () => { video.src = '' }

    video.addEventListener('loadeddata', () => {
      // Seek past the very first frame for a better thumbnail
      video.currentTime = Math.min(seekTo, video.duration * 0.1 || 0.1)
    }, { once: true })

    video.addEventListener('seeked', () => {
      canvas.width  = 160
      canvas.height = Math.round(160 * (video.videoHeight / video.videoWidth)) || 90
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
      cleanup()
      resolve(canvas.toDataURL('image/jpeg', 0.75))
    }, { once: true })

    video.addEventListener('error', () => { cleanup(); resolve(null) }, { once: true })
    video.load()
  })
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function activeTab() {
  return document.querySelector('.ptab.active')?.dataset.tab || 'media'
}

function extType(ext) {
  if (EXT_IMAGE.includes(ext)) return 'image'
  if (EXT_VIDEO.includes(ext)) return 'video'
  if (EXT_AUDIO.includes(ext)) return 'audio'
  return 'unknown'
}

/**
 * Convert a filesystem path to a file:// URL (cross-platform).
 * Windows: C:\foo\bar.mp4 → file:///C:/foo/bar.mp4
 * macOS:   /Users/foo/bar.mp4 → file:///Users/foo/bar.mp4
 */
function toFileUrl(filePath) {
  const norm = filePath.replace(/\\/g, '/')
  return norm.startsWith('/') ? `file://${norm}` : `file:///${norm}`
}

function _setItemLoading(assetId, loading) {
  const item = document.querySelector(`.asset-item[data-asset-id="${assetId}"]`)
  if (item) item.classList.toggle('loading', loading)
}
