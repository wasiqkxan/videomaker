/**
 * app.js — Bootstrap. Wires all modules together.
 * Handles: toolbar tools, background modal, resolution modal, export modal, playback, keyboard shortcuts.
 */

import { State, bus, setBackground, setResolution, setPlayhead, splitClip, getClipById, addClip, uid } from './state.js'
import { TEMPLATES, getTemplateSlots } from './templates.js'
import * as CM           from './canvas-manager.js'
import * as TL           from './timeline.js'
import * as AP           from './assets-panel.js'
import * as PP           from './properties-panel.js'
import * as Animator     from './animator.js'
import * as AudioEngine  from './audio-engine.js'
import * as ExportEngine from './export-engine.js'
import * as UndoManager  from './undo-manager.js'

// ── Bootstrap ────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  CM.init()
  TL.init()
  AP.init()
  PP.init()
  AudioEngine.init()

  bindToolbar()
  bindBackgroundModal()
  bindResolutionModal()
  bindExportModal()
  bindKeyboard()

  // Sync video frames when playhead is scrubbed
  bus.on('playhead:changed', t => CM.syncToPlayhead(t))

  // Keep video timing in sync when clips are moved / resized / trimmed
  bus.on('clip:updated', ({ clipId, clip }) => {
    CM.updateVideoTiming(clipId, clip.startTime, clip.duration, clip.videoOffset)
  })

  // Wire toolbar undo / redo buttons
  document.getElementById('btn-undo')?.addEventListener('click', () => UndoManager.undo())
  document.getElementById('btn-redo')?.addEventListener('click', () => UndoManager.redo())

  // Wire toolbar save / load / templates buttons
  document.getElementById('btn-save')?.addEventListener('click', saveProject)
  document.getElementById('btn-load')?.addEventListener('click', openProject)
  bindTemplatesModal()
  bindCaptionsModal()
  bindHistoryPanel()

  // Keep version history list in sync
  bus.on('versions:changed', _renderHistoryList)

  // Stop playback when undo/redo restores state
  bus.on('undo:stop-playback', () => { if (playRafId) stopPlay() })

  // Begin an undo batch whenever the user starts dragging a canvas object
  bus.on('canvas:object:mousedown', () => UndoManager.beginBatch())

  // End any open undo batch on every global mouse release
  document.addEventListener('mouseup', () => UndoManager.endBatch())

  // Auto-save on window close; auto-load last session on startup
  _initAutosave()
})

// ── Toolbar ───────────────────────────────────────────────────────────────────
let activeTool    = 'select'
let playRafId     = null
let playStartT    = 0
let playStartHead = 0
const triggeredAnims = new Set()   // clipIds whose entrance has fired this session

function bindToolbar() {
  // Tool buttons
  document.querySelectorAll('.tool[data-tool]').forEach(btn =>
    btn.addEventListener('click', () => activateTool(btn.dataset.tool))
  )

  // Canvas click → add object when a creation tool is active
  // CM.init() is called before this so the canvas is ready
  CM.getCanvas()?.on('mouse:down', onCanvasClick)

  // Preview / play
  document.getElementById('btn-preview').addEventListener('click', togglePlay)
  document.getElementById('tl-btn-play').addEventListener('click', togglePlay)
}

function activateTool(tool) {
  activeTool = tool
  document.querySelectorAll('.tool[data-tool]').forEach(b => {
    b.classList.toggle('active', b.dataset.tool === tool)
  })
  const canvas = CM.getCanvas()
  if (!canvas) return
  canvas.defaultCursor = tool === 'select' ? 'default' : 'crosshair'
  canvas.hoverCursor   = tool === 'select' ? 'move'    : 'crosshair'
}

function onCanvasClick(e) {
  if (activeTool === 'select' || e.target) return  // clicked an object

  UndoManager.push()
  switch (activeTool) {
    case 'text':   CM.addText(); break
    case 'rect':   CM.addRect(); break
    case 'circle': CM.addCircle(); break
    case 'line':   CM.addLine(); break
  }
  activateTool('select')  // return to select after placing
}

// ── Playback ──────────────────────────────────────────────────────────────────
function togglePlay() {
  if (playRafId) stopPlay()
  else           startPlay()
}

function startPlay() {
  const ico  = document.getElementById('preview-ico')
  const btn2 = document.getElementById('tl-btn-play')
  if (ico)  ico.textContent  = '⏸'
  if (btn2) btn2.textContent = '⏸'

  State.isPlaying  = true
  playStartT       = performance.now()
  playStartHead    = State.playhead

  // Phase 3: snapshot resting states, snap future objects to "from" state
  triggeredAnims.clear()
  Animator.preparePlayback(State.playhead)

  // Mark clips already past the playhead as already triggered (don't re-animate)
  for (const track of State.tracks) {
    for (const clip of track.clips) {
      if (clip.startTime < State.playhead) triggeredAnims.add(clip.id)
    }
  }

  CM.startPlayback(t => Animator.applyLiveCrossfade(t))
  AudioEngine.startPlayback(State.playhead)

  const advanceHead = () => {
    const elapsed = (performance.now() - playStartT) / 1000
    const t       = playStartHead + elapsed

    if (t >= State.project.duration) {
      setPlayhead(State.project.duration)
      stopPlay()
      return
    }

    // Phase 3: fire entrance animations as playhead crosses each clip's startTime
    for (const track of State.tracks) {
      for (const clip of track.clips) {
        if (t >= clip.startTime && !triggeredAnims.has(clip.id)) {
          triggeredAnims.add(clip.id)
          Animator.triggerEntrance(clip.id)
        }
      }
    }

    setPlayhead(t)
    playRafId = requestAnimationFrame(advanceHead)
  }

  playRafId = requestAnimationFrame(advanceHead)
}

function stopPlay() {
  if (playRafId) { cancelAnimationFrame(playRafId); playRafId = null }
  State.isPlaying = false

  CM.stopPlayback()
  AudioEngine.stopPlayback()
  Animator.resetToOriginals()
  triggeredAnims.clear()

  const ico  = document.getElementById('preview-ico')
  const btn2 = document.getElementById('tl-btn-play')
  if (ico)  ico.textContent  = '▶'
  if (btn2) btn2.textContent = '▶'
}

// ── Project: save / load / autosave ──────────────────────────────────────────
let _autosavePath = null

async function _initAutosave() {
  if (!window.electronAPI?.getDataPath) return
  try {
    _autosavePath = (await window.electronAPI.getDataPath()) + '/autosave.snapreel'
    const json = await window.electronAPI.readTextFile(_autosavePath)
    if (json) await loadProjectFromData(json)
  } catch (e) {
    console.warn('[autosave] Could not restore last session:', e)
  }
}

function _serializeProject() {
  return JSON.stringify({
    version:  '1.0',
    savedAt:  new Date().toISOString(),
    state:    {
      project: State.project,
      assets:  State.assets,
      tracks:  State.tracks,
    },
    objects: CM.captureObjects(),
  })
}

async function _doPaste() {
  if (!CM.hasClipboard()) return
  UndoManager.push()
  const result = await CM.pasteClipboard()
  if (!result) return
  const { clip, trackType } = result
  // Find the right track (prefer matching type, fall back to overlay)
  const track = State.tracks.find(t => t.type === trackType) || State.tracks.find(t => t.type === 'overlay')
  if (track) addClip(track.id, clip)
}

async function saveProject() {
  if (!window.electronAPI?.saveFile) return
  const filePath = await window.electronAPI.saveFile({
    title:       'Save Project',
    defaultPath: (State.project.name || 'project') + '.snapreel',
    filters:     [{ name: 'SnapReel Project', extensions: ['snapreel'] }],
  })
  if (!filePath) return
  await window.electronAPI.writeFile(filePath, _serializeProject())
  // Update project name to match saved filename
  const base = filePath.split(/[/\\]/).pop().replace(/\.snapreel$/i, '')
  if (base) State.project.name = base
}

async function openProject() {
  if (!window.electronAPI?.openFiles) return
  const paths = await window.electronAPI.openFiles({
    title:      'Open Project',
    filters:    [{ name: 'SnapReel Project', extensions: ['snapreel'] }],
    properties: ['openFile'],
  })
  if (!paths?.[0]) return
  const json = await window.electronAPI.readTextFile(paths[0])
  if (!json) { alert('Could not read project file.'); return }
  await loadProjectFromData(json)
}

async function loadProjectFromData(json) {
  let data
  try { data = JSON.parse(json) } catch { alert('Invalid project file.'); return }

  if (playRafId) stopPlay()

  Object.assign(State.project, data.state.project)
  State.assets  = data.state.assets
  State.tracks  = data.state.tracks
  State.playhead = 0

  await CM.restoreObjects(data.objects || {}, State.assets, State.tracks)
  AudioEngine.syncToState(State.tracks, State.assets)

  const durInput = document.getElementById('tl-duration')
  if (durInput) durInput.value = State.project.duration
  const xfInput = document.getElementById('tl-crossfade')
  if (xfInput) xfInput.value = State.project.crossfadeDur ?? 0

  bus.emit('tracks:changed',     State.tracks)
  bus.emit('background:changed', State.project.background)
  bus.emit('resolution:changed', State.project.resolution)
  bus.emit('playhead:changed',   State.playhead)
  bus.emit('assets:changed',     State.assets)
}

// Synchronous autosave called from beforeunload (async IPC not allowed there)
window.addEventListener('beforeunload', () => {
  if (!_autosavePath || !window.electronAPI?.autosaveWrite) return
  try { window.electronAPI.autosaveWrite(_autosavePath, _serializeProject()) } catch {}
})

// ── User templates (localStorage persistence) ─────────────────────────────────
const USER_TMPL_KEY = 'snapreel-user-templates'

function _loadUserTemplates() {
  try { return JSON.parse(localStorage.getItem(USER_TMPL_KEY) || '[]') } catch { return [] }
}

function _saveUserTemplates(list) {
  try { localStorage.setItem(USER_TMPL_KEY, JSON.stringify(list)) } catch (e) {
    alert('Could not save template (storage quota exceeded).')
  }
}

// ── Templates modal ───────────────────────────────────────────────────────────
function bindTemplatesModal() {
  const modal     = document.getElementById('modal-templates')
  const fillModal = document.getElementById('modal-template-fill')

  document.getElementById('btn-templates')?.addEventListener('click', () => {
    modal.classList.remove('hidden')
    _renderUserTemplateGrid()
  })
  modal.querySelectorAll('.modal-x').forEach(btn => btn.addEventListener('click', () => modal.classList.add('hidden')))
  modal.addEventListener('click', e => { if (e.target === modal) modal.classList.add('hidden') })

  // ── Built-in template cards ──
  const grid = document.getElementById('template-grid')
  TEMPLATES.forEach(tmpl => grid.appendChild(_makeTemplateCard(tmpl, false)))

  // ── "Save as Template" button ──
  document.getElementById('btn-save-template')?.addEventListener('click', _saveAsTemplate)

  // ── Quick Fill modal close / cancel ──
  document.getElementById('fill-modal-x')?.addEventListener('click', () => fillModal.classList.add('hidden'))
  document.getElementById('fill-cancel')?.addEventListener('click', () => fillModal.classList.add('hidden'))
  fillModal.addEventListener('click', e => { if (e.target === fillModal) fillModal.classList.add('hidden') })
}

function _makeTemplateCard(tmpl, isUser) {
  const card = document.createElement('div')
  card.className = 'tmpl-card'
  const slots = getTemplateSlots(tmpl.data)
  const slotBadge = slots.length ? `<span class="tmpl-slot-badge">${slots.length} slot${slots.length > 1 ? 's' : ''}</span>` : ''
  const delBtn = isUser ? `<button class="tmpl-del-btn" title="Delete template">✕</button>` : ''
  card.innerHTML = `
    <div class="tmpl-card-name">${tmpl.name}${slotBadge}</div>
    <div class="tmpl-card-desc">${tmpl.description}</div>
    ${delBtn}`
  card.addEventListener('click', () => _applyTemplateWithFill(tmpl))
  if (isUser) {
    card.querySelector('.tmpl-del-btn')?.addEventListener('click', e => {
      e.stopPropagation()
      _deleteUserTemplate(tmpl.id)
    })
  }
  return card
}

function _applyTemplateWithFill(tmpl) {
  const modal     = document.getElementById('modal-templates')
  const fillModal = document.getElementById('modal-template-fill')
  const slots     = getTemplateSlots(tmpl.data)

  if (slots.length === 0) {
    // No slots — load directly
    modal.classList.add('hidden')
    if (playRafId) stopPlay()
    loadProjectFromData(JSON.stringify(tmpl.data))
    return
  }

  // Show Quick Fill dialog
  modal.classList.add('hidden')
  const container = document.getElementById('template-fill-slots')
  container.innerHTML = ''

  slots.forEach(slot => {
    const row = document.createElement('div')
    row.className = 'fill-slot-row'
    row.innerHTML = `
      <label class="fill-slot-label">${slot.label}</label>
      <input class="props-input fill-slot-input" data-clip="${slot.clipId}"
             value="${_escapeAttr(slot.defaultText)}" placeholder="${_escapeAttr(slot.label)}" />`
    container.appendChild(row)
  })

  fillModal.classList.remove('hidden')

  // Wire Apply button (replace to avoid stale handlers)
  const applyBtn = document.getElementById('fill-apply')
  const newApply = applyBtn.cloneNode(true)
  applyBtn.parentNode.replaceChild(newApply, applyBtn)

  newApply.addEventListener('click', async () => {
    fillModal.classList.add('hidden')

    // Deep-clone template data and apply user text
    const data = JSON.parse(JSON.stringify(tmpl.data))
    container.querySelectorAll('.fill-slot-input').forEach(input => {
      const clipId = input.dataset.clip
      if (data.objects[clipId]) data.objects[clipId].text = input.value
    })

    if (playRafId) stopPlay()
    await loadProjectFromData(JSON.stringify(data))
  })
}

function _escapeAttr(str) {
  return String(str || '').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

// ── User template management ──────────────────────────────────────────────────
function _renderUserTemplateGrid() {
  const grid    = document.getElementById('user-template-grid')
  const empty   = document.getElementById('user-templates-empty')
  const list    = _loadUserTemplates()
  grid.innerHTML = ''

  if (list.length === 0) {
    empty?.classList.remove('hidden')
    return
  }
  empty?.classList.add('hidden')
  list.forEach(tmpl => grid.appendChild(_makeTemplateCard(tmpl, true)))
}

function _deleteUserTemplate(id) {
  const list = _loadUserTemplates().filter(t => t.id !== id)
  _saveUserTemplates(list)
  _renderUserTemplateGrid()
}

function _saveAsTemplate() {
  const modal = document.getElementById('modal-templates')
  const name  = prompt('Template name:', State.project.name || 'My Template')
  if (!name?.trim()) return

  // Serialize current project
  const data = JSON.parse(_serializeProject())

  // Strip video/audio assets (paths aren't portable; user will import their own)
  data.state.assets = data.state.assets.filter(a => a.type === 'image' && a.dataUrl)
  const keepAssetIds = new Set(data.state.assets.map(a => a.id))

  for (const track of data.state.tracks) {
    if (track.type === 'video' || track.type === 'audio') {
      track.clips = []  // clear non-portable media clips
    } else {
      // Overlay clips: remove any that reference stripped assets
      track.clips = track.clips.filter(c => !c.assetId || keepAssetIds.has(c.assetId))
    }
  }

  // Remove video/audio canvas objects (can't restore without the source file)
  const keepClipIds = new Set(data.state.tracks.flatMap(t => t.clips.map(c => c.id)))
  const newObjects = {}
  for (const [clipId, obj] of Object.entries(data.objects || {})) {
    if (obj._type !== 'video' && keepClipIds.has(clipId)) newObjects[clipId] = obj
  }
  data.objects = newObjects

  const tmpl = {
    id:          'user-' + Date.now(),
    name:        name.trim(),
    description: 'Custom · ' + new Date().toLocaleDateString(),
    userCreated: true,
    data,
  }

  const list = _loadUserTemplates()
  list.push(tmpl)
  _saveUserTemplates(list)
  _renderUserTemplateGrid()
  modal.classList.remove('hidden')   // re-open to show the new template
}

// ── Background modal ──────────────────────────────────────────────────────────
function bindBackgroundModal() {
  const modal  = document.getElementById('modal-bg')
  document.getElementById('btn-bg').addEventListener('click', () => modal.classList.remove('hidden'))

  closeOnX(modal)

  // Tab switching
  modal.querySelectorAll('.mtab').forEach(btn =>
    btn.addEventListener('click', () => {
      modal.querySelectorAll('.mtab').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      const t = btn.dataset.bg
      document.getElementById('bg-color-sec').classList.toggle('hidden', t !== 'color')
      document.getElementById('bg-grad-sec').classList.toggle('hidden',  t !== 'gradient')
      document.getElementById('bg-img-sec').classList.toggle('hidden',   t !== 'image')
    })
  )

  // Image picker
  document.getElementById('bg-img-pick').addEventListener('click', async () => {
    const paths = await window.electronAPI.openFiles({
      title: 'Choose Background Image',
      filters: [{ name: 'Images', extensions: ['jpg','jpeg','png','webp'] }],
      properties: ['openFile'],
    })
    if (paths?.[0]) {
      const dataUrl = await window.electronAPI.readFile(paths[0])
      document.getElementById('bg-img-pick').dataset.dataUrl = dataUrl
      document.getElementById('bg-img-name').textContent = paths[0].split(/[/\\]/).pop()
    }
  })

  // Apply
  document.getElementById('bg-apply').addEventListener('click', () => {
    const tab = modal.querySelector('.mtab.active')?.dataset.bg || 'color'
    let bg
    if (tab === 'color') {
      bg = { type: 'color', value: document.getElementById('bg-color').value }
    } else if (tab === 'gradient') {
      bg = {
        type:      'gradient',
        from:      document.getElementById('bg-grad-from').value,
        to:        document.getElementById('bg-grad-to').value,
        direction: document.getElementById('bg-grad-dir').value,
      }
    } else {
      const dataUrl = document.getElementById('bg-img-pick').dataset.dataUrl
      if (!dataUrl) return
      bg = { type: 'image', dataUrl }
    }
    UndoManager.push()
    setBackground(bg)
    modal.classList.add('hidden')
  })
}

// ── Resolution modal ──────────────────────────────────────────────────────────
function bindResolutionModal() {
  const modal = document.getElementById('modal-res')
  document.getElementById('btn-res').addEventListener('click', () => modal.classList.remove('hidden'))

  closeOnX(modal)

  modal.querySelectorAll('.res-preset').forEach(btn =>
    btn.addEventListener('click', () => {
      document.getElementById('res-w').value = btn.dataset.w
      document.getElementById('res-h').value = btn.dataset.h
    })
  )

  document.getElementById('res-apply').addEventListener('click', () => {
    const w = parseInt(document.getElementById('res-w').value) || 1080
    const h = parseInt(document.getElementById('res-h').value) || 1920
    UndoManager.push()
    setResolution(w, h)
    modal.classList.add('hidden')
  })
}

// ── Export modal + status bar ─────────────────────────────────────────────────
let _exportRunning = false

function _setExportLock(active) {
  _exportRunning = active
  document.getElementById('export-canvas-lock')?.classList.toggle('hidden', !active)
  document.getElementById('esb-cancel').disabled = !active
}

function _showStatusBar(pct, msg) {
  const bar = document.getElementById('export-status-bar')
  bar.classList.remove('hidden')
  document.getElementById('esb-fill').style.width  = `${pct}%`
  document.getElementById('esb-label').textContent = msg
  // Turn bar green on completion
  if (pct >= 100) {
    bar.classList.add('esb-done')
    setTimeout(() => {
      bar.classList.add('hidden')
      bar.classList.remove('esb-done')
    }, 3000)
  } else {
    bar.classList.remove('esb-done')
  }
}

function _hideStatusBar() {
  document.getElementById('export-status-bar')?.classList.add('hidden')
}

function bindExportModal() {
  const modal       = document.getElementById('modal-export')
  const minimizeBtn = document.getElementById('export-minimize-btn')
  const closeBtn    = document.getElementById('export-close-btn')

  document.getElementById('btn-export').addEventListener('click', () => modal.classList.remove('hidden'))

  // CRF display
  const crf    = document.getElementById('export-crf')
  const crfVal = document.getElementById('export-crf-val')
  crf.addEventListener('input', () => crfVal.textContent = crf.value)

  // Browse output path
  document.getElementById('export-browse').addEventListener('click', async () => {
    const { name } = State.project
    const p = await window.electronAPI.saveFile({
      title: 'Export MP4',
      defaultPath: name + '.mp4',
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
    })
    if (p) document.getElementById('export-path').value = p
  })

  // Minimize: hide modal, show status bar — export keeps running
  minimizeBtn.addEventListener('click', () => {
    modal.classList.add('hidden')
  })

  // X button: cancel if export running, else just close
  closeBtn.addEventListener('click', () => {
    if (_exportRunning) {
      ExportEngine.cancel()
      _setExportLock(false)
      _hideStatusBar()
      minimizeBtn.style.display = 'none'
      closeBtn.textContent      = '✕'
    }
    modal.classList.add('hidden')
  })
  modal.addEventListener('click', e => {
    if (e.target === modal) {
      if (!_exportRunning) modal.classList.add('hidden')
    }
  })

  // Status bar cancel
  document.getElementById('esb-cancel').addEventListener('click', () => {
    ExportEngine.cancel()
    _setExportLock(false)
    _hideStatusBar()
    minimizeBtn.style.display = 'none'
    closeBtn.textContent      = '✕'
  })

  // Start export
  const exportBtn = document.getElementById('export-start')
  exportBtn.addEventListener('click', async () => {
    const outputPath = document.getElementById('export-path').value
    if (!outputPath) { alert('Choose an output path first.'); return }

    const progressArea = document.getElementById('export-progress-area')
    const progressFill = document.getElementById('export-progress-fill')
    const progressLbl  = document.getElementById('export-progress-label')
    progressArea.classList.remove('hidden')
    exportBtn.disabled = true

    // Show minimize button, change X to "Cancel"
    minimizeBtn.style.display = 'inline-flex'
    closeBtn.textContent = 'Cancel'
    _setExportLock(true)

    const setProgress = (pct, msg) => {
      progressFill.style.width = `${pct}%`
      progressLbl.textContent  = msg
      // Mirror to status bar if modal is hidden
      if (modal.classList.contains('hidden')) _showStatusBar(pct, msg)
    }

    await ExportEngine.run({
      outputPath,
      fps: parseInt(document.getElementById('export-fps').value),
      crf: parseInt(crf.value),
      onProgress: setProgress,
      onError: (msg) => {
        progressArea.classList.add('hidden')
        exportBtn.disabled = false
        minimizeBtn.style.display = 'none'
        closeBtn.textContent      = '✕'
        _setExportLock(false)
        _hideStatusBar()
        alert('Export failed: ' + msg)
      },
    })

    // Export complete (or cancelled)
    progressArea.classList.add('hidden')
    exportBtn.disabled = false
    minimizeBtn.style.display = 'none'
    closeBtn.textContent      = '✕'
    _setExportLock(false)

    if (!ExportEngine.wasCancelled()) {
      if (!modal.classList.contains('hidden')) {
        alert(`✓ Export complete!\n${outputPath}`)
        modal.classList.add('hidden')
      }
      // If minimized, status bar already shows "Done!" from setProgress(100,...)
    }
  })
}

// ── Keyboard shortcuts ────────────────────────────────────────────────────────
function bindKeyboard() {
  document.addEventListener('keydown', e => {
    const tag = e.target.tagName

    // Undo / redo work everywhere (including when focus is on the canvas).
    // We intentionally skip them when focus is inside an input so the browser's
    // native Ctrl+Z (text undo) is not intercepted.
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (e.key === 'z' || e.key === 'Z') {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault()
          if (e.shiftKey) UndoManager.redo()
          else            UndoManager.undo()
          return
        }
      }
      if ((e.key === 'y' || e.key === 'Y') && !e.shiftKey) {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault()
          UndoManager.redo()
          return
        }
      }
      if ((e.key === 's' || e.key === 'S') && !e.shiftKey) {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault()
          saveProject()
          return
        }
      }
      if (e.key === 'o' || e.key === 'O') {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault()
          openProject()
          return
        }
      }
      if (e.key === 'c' || e.key === 'C') {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault()
          CM.copySelected()
          return
        }
      }
      if (e.key === 'v' || e.key === 'V') {
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault()
          _doPaste()
          return
        }
      }
    }

    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return

    switch (e.key) {
      case ' ':
        e.preventDefault()
        togglePlay()
        break
      case 'Delete':
      case 'Backspace':
        UndoManager.push()
        CM.removeSelected()
        break
      case 'v': case 'V':
        activateTool('select')
        break
      case 't': case 'T':
        activateTool('text')
        break
      case 'r': case 'R':
        activateTool('rect')
        break
      case 'c': case 'C':
        activateTool('circle')
        break
      case 'l': case 'L':
        activateTool('line')
        break
      case 's': case 'S':
        TL.splitAtPlayhead()
        break
      case 'Escape':
        activateTool('select')
        CM.getCanvas()?.discardActiveObject()
        CM.getCanvas()?.renderAll()
        break

      // ── Playhead shortcuts ──────────────────────────────────────────────────
      case 'Home':
        e.preventDefault()
        setPlayhead(0)
        break
      case 'End':
        e.preventDefault()
        setPlayhead(State.project.duration)
        break
      case ',':
        // Step playhead back one frame (1/fps — default 30fps)
        e.preventDefault()
        setPlayhead(Math.max(0, State.playhead - 1 / 30))
        break
      case '.':
        // Step playhead forward one frame
        e.preventDefault()
        setPlayhead(Math.min(State.project.duration, State.playhead + 1 / 30))
        break

      // ── Canvas object nudge (arrow keys) ─────────────────────────────────
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown': {
        const obj = CM.getCanvas()?.getActiveObject()
        if (obj) {
          e.preventDefault()
          const scale = CM.getScale() || 1
          const step  = e.shiftKey ? 10 / scale : 1 / scale
          UndoManager.push()
          if (e.key === 'ArrowLeft')  obj.left -= step
          if (e.key === 'ArrowRight') obj.left += step
          if (e.key === 'ArrowUp')    obj.top  -= step
          if (e.key === 'ArrowDown')  obj.top  += step
          obj.setCoords()
          CM.getCanvas().renderAll()
        }
        break
      }
    }
  })
}

// ── Modal helper ──────────────────────────────────────────────────────────────
function closeOnX(modal) {
  modal.querySelectorAll('.modal-x').forEach(btn =>
    btn.addEventListener('click', () => modal.classList.add('hidden'))
  )
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.add('hidden')
  })
}

// ── Captions modal ────────────────────────────────────────────────────────────
function bindCaptionsModal() {
  const modal = document.getElementById('modal-captions')
  if (!modal) return
  closeOnX(modal)
  document.getElementById('btn-captions')?.addEventListener('click', () => {
    _updateCapClipInfo()
    modal.classList.remove('hidden')
  })

  // Tab switching
  modal.querySelectorAll('[data-cap-tab]').forEach(btn =>
    btn.addEventListener('click', () => {
      modal.querySelectorAll('[data-cap-tab]').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      document.getElementById('cap-api-sec').classList.toggle('hidden',    btn.dataset.capTab !== 'api')
      document.getElementById('cap-srt-sec').classList.toggle('hidden',    btn.dataset.capTab !== 'srt')
      document.getElementById('cap-manual-sec').classList.toggle('hidden', btn.dataset.capTab !== 'manual')
    })
  )

  // Whisper API transcription
  document.getElementById('cap-transcribe-btn')?.addEventListener('click', async () => {
    const apiKey  = document.getElementById('cap-api-key')?.value?.trim()
    const lang    = document.getElementById('cap-lang')?.value?.trim() || null
    const status  = document.getElementById('cap-status')

    const clip = _getSelectedAudioClip()
    if (!clip) { if (status) status.textContent = 'Select an audio clip on the timeline first.'; return }
    const asset = State.assets.find(a => a.id === clip.assetId)
    if (!asset?.path) { if (status) status.textContent = 'Audio asset path not found.'; return }

    if (status) status.textContent = 'Transcribing… this may take a moment.'
    const result = await window.electronAPI.transcribeAudio({ audioPath: asset.path, apiKey, language: lang })
    if (!result.ok) { if (status) status.textContent = `Error: ${result.error}`; return }

    UndoManager.push()
    _insertCaptionSegments(result.segments)
    if (status) status.textContent = `Done — ${result.segments.length} segment(s) added.`
  })

  // SRT import
  let _srtPath = null
  document.getElementById('cap-srt-pick')?.addEventListener('click', async () => {
    const paths = await window.electronAPI.openFiles({ filters: [{ name: 'Captions', extensions: ['srt','vtt'] }], properties: ['openFile'] })
    if (!paths?.length) return
    _srtPath = paths[0]
    document.getElementById('cap-srt-name').textContent = _srtPath.split(/[\\/]/).pop()
  })
  document.getElementById('cap-srt-import')?.addEventListener('click', async () => {
    if (!_srtPath) return
    const result = await window.electronAPI.parseSRT(_srtPath)
    if (!result.ok) { alert('SRT parse error: ' + result.error); return }
    UndoManager.push()
    _insertCaptionSegments(result.segments)
    modal.classList.add('hidden')
  })

  // Manual captions
  document.getElementById('cap-manual-import')?.addEventListener('click', () => {
    const text = document.getElementById('cap-manual-text')?.value || ''
    const segments = []
    for (const line of text.split('\n')) {
      const m = line.match(/^(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s+(.+)$/)
      if (m) segments.push({ start: parseFloat(m[1]), end: parseFloat(m[2]), text: m[3].trim() })
    }
    if (!segments.length) { alert('No valid caption lines found. Format: 0.0–2.5 Hello world'); return }
    UndoManager.push()
    _insertCaptionSegments(segments)
    modal.classList.add('hidden')
  })
}

function _updateCapClipInfo() {
  const clip = _getSelectedAudioClip()
  const el   = document.getElementById('cap-clip-info')
  if (!el) return
  if (clip) {
    const asset = State.assets.find(a => a.id === clip.assetId)
    el.textContent = `"${clip.name || asset?.name || 'Audio'}" (${clip.startTime.toFixed(1)}s – ${(clip.startTime+clip.duration).toFixed(1)}s)`
  } else {
    el.textContent = 'No audio clip selected.'
  }
}

function _getSelectedAudioClip() {
  for (const track of State.tracks) {
    if (track.type !== 'audio') continue
    for (const clip of track.clips) {
      if (clip.id === State.selectedClipId) return clip
    }
  }
  return null
}

function _insertCaptionSegments(segments) {
  const overlayTrack = State.tracks.find(t => t.type === 'overlay')
  if (!overlayTrack) return

  const canvas = CM.getCanvas()
  for (const seg of segments) {
    const clipId   = uid()
    const duration = Math.max(0.1, seg.end - seg.start)
    addClip(overlayTrack.id, { id: clipId, assetId: null, name: seg.text, startTime: seg.start, duration })

    CM.addText(seg.text, {
      clipId,
      left:        canvas ? canvas.width  * 0.1 : 100,
      top:         canvas ? canvas.height * 0.75 : 400,
      width:       canvas ? canvas.width  * 0.8 : 600,
      fontSize:    Math.round(32 * CM.getScale()),
      fill:        '#ffffff',
      textAlign:   'center',
      _transIn:    'fade',
      _transInDur:  0.15,
      _transOut:   'fade',
      _transOutDur: 0.15,
    })
  }
}

// ── Version history panel ─────────────────────────────────────────────────────
function bindHistoryPanel() {
  document.getElementById('btn-history')?.addEventListener('click', () => {
    document.getElementById('panel-history')?.classList.toggle('hidden')
  })
  document.getElementById('btn-history-close')?.addEventListener('click', () => {
    document.getElementById('panel-history')?.classList.add('hidden')
  })
  document.getElementById('btn-save-version')?.addEventListener('click', () => {
    const name = document.getElementById('history-name')?.value?.trim()
    UndoManager.saveVersion(name || undefined)
    if (document.getElementById('history-name')) document.getElementById('history-name').value = ''
  })
}

function _renderHistoryList(versions) {
  const el = document.getElementById('history-list')
  if (!el) return
  if (!versions.length) {
    el.innerHTML = '<p style="font-size:12px;color:var(--text-muted);padding:12px">No saved versions yet.</p>'
    return
  }
  el.innerHTML = versions.map((v, i) => {
    const d = new Date(v.timestamp)
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    return `
      <div class="history-entry">
        <div class="history-name">${v.name}</div>
        <div class="history-time">${timeStr}</div>
        <button class="anim-btn history-restore-btn" data-vidx="${i}" style="font-size:10px">Restore</button>
        <button class="anim-btn history-del-btn" data-vidx="${i}" style="font-size:10px;color:var(--danger)">✕</button>
      </div>`
  }).join('')

  el.querySelectorAll('.history-restore-btn').forEach(btn =>
    btn.addEventListener('click', () => UndoManager.restoreVersion(parseInt(btn.dataset.vidx)))
  )
  el.querySelectorAll('.history-del-btn').forEach(btn =>
    btn.addEventListener('click', () => {
      UndoManager.deleteVersion(parseInt(btn.dataset.vidx))
    })
  )
}
