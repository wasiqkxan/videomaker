/**
 * assets-panel.js — Import media, render asset grid, add to canvas + timeline.
 * Supports: Media / Audio / Templates tabs, sort (Recent/Name/Type),
 *           multi-select (Ctrl+Click, Shift+Click), multi-drag to timeline.
 */

import { State, bus, addAsset, removeAsset, addClip, uid } from './state.js'
import * as CM          from './canvas-manager.js'
import * as UndoManager from './undo-manager.js'
import { TEMPLATES, getTemplateSlots } from './templates.js'

const EXT_IMAGE = ['jpg','jpeg','png','gif','webp','svg']
const EXT_VIDEO = ['mp4','webm','mov','avi','mkv']
const EXT_AUDIO = ['mp3','wav','ogg','aac','m4a','flac']

const USER_TMPL_KEY = 'snapreel-user-templates'
const _clipCounters  = { image: 0, video: 0, audio: 0 }

let _sortBy          = 'recent'  // 'recent' | 'name' | 'type'
let _selectedIds     = new Set()
let _lastClickedIdx  = -1

function _friendlyName(type) {
  _clipCounters[type] = (_clipCounters[type] || 0) + 1
  const label = type.charAt(0).toUpperCase() + type.slice(1)
  return `${label} ${_clipCounters[type]}`
}

// ── Init ──────────────────────────────────────────────────────────────────────
export function init() {
  document.getElementById('btn-import').addEventListener('click',    openImport)
  document.getElementById('btn-add-asset').addEventListener('click', openImport)

  // Tab switching
  document.querySelectorAll('.ptab').forEach(btn =>
    btn.addEventListener('click', () => {
      document.querySelectorAll('.ptab').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      _selectedIds.clear()
      _lastClickedIdx = -1
      renderList(btn.dataset.tab)
    })
  )

  // Sort buttons
  document.querySelectorAll('.asset-sort-btn').forEach(btn =>
    btn.addEventListener('click', () => {
      document.querySelectorAll('.asset-sort-btn').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      _sortBy = btn.dataset.sort
      renderList(activeTab())
    })
  )

  document.getElementById('btn-asset-view')?.addEventListener('click', () => {
    const list = document.getElementById('asset-list')
    const btn  = document.getElementById('btn-asset-view')
    const isGrid = !list.classList.contains('list-view')
    list.classList.toggle('list-view', isGrid)
    btn.textContent = isGrid ? '⊟' : '⊞'
    btn.title = isGrid ? 'Switch to grid view' : 'Switch to list view'
  })

  bus.on('assets:changed',    () => renderList(activeTab()))
  bus.on('templates:changed', () => { if (activeTab() === 'templates') renderList('templates') })

  document.addEventListener('keydown', e => {
    if ((e.key === 'Delete' || e.key === 'Backspace') && _selectedIds.size > 0) {
      const active = document.activeElement
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return
      if (document.getElementById('asset-list').querySelector('.asset-item.selected')) {
        _removeSelected()
      }
    }
  })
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
      dataUrl = await window.electronAPI.readFile(filePath)
    } else if (type === 'video') {
      thumbnail = await captureVideoThumbnail(src)
    }

    addAsset({ id: uid(), name, type, path: filePath, src, dataUrl, thumbnail })
  }
}

// ── Render asset list ─────────────────────────────────────────────────────────
function renderList(tab = 'media') {
  const el = document.getElementById('asset-list')

  // Sort bar: hide "Type" button on audio/templates tabs (not meaningful there)
  const sortTypeBtn = document.querySelector('.asset-sort-btn[data-sort="type"]')
  if (sortTypeBtn) sortTypeBtn.style.display = tab === 'media' ? '' : 'none'

  // Templates tab has its own renderer
  if (tab === 'templates') {
    _renderTemplates(el)
    return
  }

  let list = State.assets.filter(a =>
    tab === 'audio' ? a.type === 'audio' : a.type !== 'audio'
  )

  list = _sortAssets(list)

  if (!list.length) {
    el.innerHTML = `<div class="assets-empty">No ${tab} files yet.<br>Click <strong>+</strong> to import.</div>`
    return
  }

  el.innerHTML = ''
  list.forEach((asset, idx) => {
    const item = document.createElement('div')
    item.className       = 'asset-item'
    item.dataset.assetId = asset.id
    item.dataset.idx     = String(idx)
    item.title           = 'Double-click to add · Ctrl+Click to multi-select'

    if (_selectedIds.has(asset.id)) item.classList.add('selected')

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
    item.innerHTML += `<button class="asset-remove-btn" title="Remove asset" data-id="${asset.id}">×</button>`

    item.querySelector('.asset-remove-btn').addEventListener('click', e => {
      e.stopPropagation()
      _selectedIds.delete(asset.id)
      removeAsset(asset.id)
    })

    item.addEventListener('click',   e => _handleClick(e, asset.id, idx, list))
    item.addEventListener('dblclick', () => addToProject(asset))

    item.draggable = true
    item.addEventListener('dragstart', e => {
      // If dragged item not in selection, select it alone
      if (!_selectedIds.has(asset.id)) {
        _selectedIds.clear()
        _selectedIds.add(asset.id)
        _refreshSelection()
      }
      const ids = [..._selectedIds]
      e.dataTransfer.setData('application/x-snapreel-assets', JSON.stringify(ids))
      e.dataTransfer.setData('application/x-snapreel-asset', ids[0])
      e.dataTransfer.effectAllowed = 'copy'
      item.classList.add('dragging')
    })
    item.addEventListener('dragend', () => item.classList.remove('dragging'))

    el.appendChild(item)
  })
}

// ── Template mini-preview builder ─────────────────────────────────────────────
function _buildTmplPreview(tmpl, isUser) {
  const p = tmpl.preview
  if (!p) {
    return `<div class="asset-tmpl-icon">${isUser ? '📌' : '🗂'}</div>`
  }

  const bg = p.bg || '#1a1a2e'
  let inner = ''

  // Optional box overlay (YouTube outro)
  if (p.box) {
    inner += `<div style="position:absolute;left:${p.box.left}%;top:${p.box.top}%;width:${p.box.width}%;height:${p.box.height}%;
      background:${p.box.color};border:1px solid ${p.box.border};border-radius:3px;box-sizing:border-box;"></div>`
  }

  // Optional circle (Product Showcase)
  if (p.circle) {
    const d = p.circle.r * 2
    inner += `<div style="position:absolute;left:${p.circle.cx - p.circle.r}%;top:${p.circle.cy - p.circle.r}%;
      width:${d}%;height:0;padding-bottom:${d}%;border-radius:50%;
      background:${p.circle.color};border:1px solid ${p.circle.border};box-sizing:border-box;"></div>`
  }

  // Optional accent bar (Quote Card)
  if (p.accent) {
    inner += `<div style="position:absolute;left:${p.accent.left}%;top:${p.accent.top}%;
      width:${p.accent.width}%;height:${p.accent.height}%;background:${p.accent.color};border-radius:2px;"></div>`
  }

  // Text lines
  ;(p.lines || []).forEach(line => {
    const left = line.left != null ? `${line.left}%` : '50%'
    const transform = line.left != null ? '' : 'translateX(-50%)'
    inner += `<div style="position:absolute;top:${line.top}%;left:${left};transform:${transform};
      font-size:${line.size}px;font-weight:${line.weight};color:${line.color};
      white-space:nowrap;line-height:1.2;text-shadow:0 1px 3px rgba(0,0,0,.7);">${line.text}</div>`
  })

  return `<div class="asset-tmpl-preview" style="background:${bg};">${inner}</div>`
}

// ── Templates tab ─────────────────────────────────────────────────────────────
function _renderTemplates(el) {
  const builtInIds = new Set(TEMPLATES.map(t => t.id))
  const userTmpls  = _loadUserTemplates()
  const all        = [...TEMPLATES, ...userTmpls]

  if (!all.length) {
    el.innerHTML = `<div class="assets-empty">No templates yet.<br>Use <strong>More → Templates</strong> to create one.</div>`
    return
  }

  el.innerHTML = ''
  all.forEach(tmpl => {
    const isUser = !builtInIds.has(tmpl.id)
    const slots  = getTemplateSlots(tmpl.data)
    const item   = document.createElement('div')
    item.className = 'asset-item asset-tmpl-item'
    item.title     = (tmpl.description || '') + (slots.length ? ` · ${slots.length} slot${slots.length > 1 ? 's' : ''}` : '') + ' · Double-click to apply'
    item.innerHTML = `
      ${_buildTmplPreview(tmpl, isUser)}
      <div class="asset-name asset-tmpl-name">
        ${tmpl.name}
        ${slots.length ? `<span class="asset-tmpl-slots">${slots.length}s</span>` : ''}
      </div>`

    item.addEventListener('click', () => {
      document.querySelectorAll('#asset-list .asset-item.selected').forEach(i => i.classList.remove('selected'))
      item.classList.add('selected')
    })
    item.addEventListener('dblclick', () => bus.emit('templates:apply', tmpl))

    el.appendChild(item)
  })
}

// ── Multi-select ──────────────────────────────────────────────────────────────
function _handleClick(e, assetId, idx, list) {
  if (e.shiftKey && _lastClickedIdx >= 0) {
    const lo = Math.min(_lastClickedIdx, idx)
    const hi = Math.max(_lastClickedIdx, idx)
    list.slice(lo, hi + 1).forEach(a => _selectedIds.add(a.id))
  } else if (e.ctrlKey || e.metaKey) {
    if (_selectedIds.has(assetId)) _selectedIds.delete(assetId)
    else _selectedIds.add(assetId)
  } else {
    _selectedIds.clear()
    _selectedIds.add(assetId)
  }
  _lastClickedIdx = idx
  _refreshSelection()
}

function _refreshSelection() {
  document.querySelectorAll('#asset-list .asset-item[data-asset-id]').forEach(item => {
    item.classList.toggle('selected', _selectedIds.has(item.dataset.assetId))
  })
}

// ── Remove ────────────────────────────────────────────────────────────────────
function _removeSelected() {
  _selectedIds.forEach(id => removeAsset(id))
  _selectedIds.clear()
  _lastClickedIdx = -1
}

// ── Sort ──────────────────────────────────────────────────────────────────────
function _sortAssets(list) {
  if (_sortBy === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name))
  if (_sortBy === 'type') {
    const order = { image: 0, video: 1, audio: 2 }
    return [...list].sort((a, b) => {
      const diff = (order[a.type] ?? 3) - (order[b.type] ?? 3)
      return diff !== 0 ? diff : a.name.localeCompare(b.name)
    })
  }
  return list // 'recent' = import order
}

// ── Add asset to canvas + timeline ────────────────────────────────────────────
export async function addToProject(asset, startTime = null) {
  UndoManager.push()
  const clipId = uid()
  const start  = startTime !== null ? startTime : State.playhead

  if (asset.type === 'image') {
    await CM.addImage(asset.dataUrl, { clipId })
    addClip('track-video', {
      id: clipId, assetId: asset.id, name: _friendlyName('image'), clipType: 'image',
      startTime: start, duration: 3,
    })
  }
  else if (asset.type === 'video') {
    _setItemLoading(asset.id, true)
    try {
      const result   = await CM.addVideo(asset.src, { clipId, startTime: start })
      const duration = Math.min(result.duration || 5, State.project.duration)
      addClip('track-video', {
        id: clipId, assetId: asset.id, name: _friendlyName('video'), clipType: 'video',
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
      id: clipId, assetId: asset.id, name: _friendlyName('audio'), clipType: 'audio',
      startTime: start, duration: State.project.duration, volume: 1,
    })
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

    const cleanup = () => { video.src = '' }

    video.addEventListener('loadeddata', () => {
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

function toFileUrl(filePath) {
  const norm = filePath.replace(/\\/g, '/')
  return norm.startsWith('/') ? `file://${norm}` : `file:///${norm}`
}

function _setItemLoading(assetId, loading) {
  const item = document.querySelector(`.asset-item[data-asset-id="${assetId}"]`)
  if (item) item.classList.toggle('loading', loading)
}

function _loadUserTemplates() {
  try { return JSON.parse(localStorage.getItem(USER_TMPL_KEY) || '[]') }
  catch { return [] }
}
