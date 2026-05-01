/**
 * ai-avatar.js — AI Talking Avatar v2 UI module.
 *
 * Flow:
 *   Step 1 — Select avatar video + choose preset + motion engine
 *   Step 2 — Script + language + voice + preview + motion style + generate
 *             Single mode: one script → one video
 *             Batch mode:  N entries (each with own script/language/voice) → N videos
 *             Optional background removal applied inside the Python pipeline
 */

import { State, bus, addClip, addTrack, uid } from './state.js'
import * as UndoManager from './undo-manager.js'

// ── Constants ─────────────────────────────────────────────────────────────────

const POPULAR_VOICES = [
  { shortName: 'en-US-JennyNeural',     locale: 'en-US', gender: 'Female', label: 'Jenny (US, Female)'      },
  { shortName: 'en-US-GuyNeural',       locale: 'en-US', gender: 'Male',   label: 'Guy (US, Male)'          },
  { shortName: 'en-US-AriaNeural',      locale: 'en-US', gender: 'Female', label: 'Aria (US, Female)'       },
  { shortName: 'en-GB-SoniaNeural',     locale: 'en-GB', gender: 'Female', label: 'Sonia (UK, Female)'      },
  { shortName: 'en-GB-RyanNeural',      locale: 'en-GB', gender: 'Male',   label: 'Ryan (UK, Male)'         },
  { shortName: 'en-AU-NatashaNeural',   locale: 'en-AU', gender: 'Female', label: 'Natasha (AU, Female)'    },
  { shortName: 'en-IN-NeerjaNeural',    locale: 'en-IN', gender: 'Female', label: 'Neerja (IN, Female)'     },
  { shortName: 'es-ES-ElviraNeural',    locale: 'es-ES', gender: 'Female', label: 'Elvira (ES, Female)'     },
  { shortName: 'es-ES-AlvaroNeural',    locale: 'es-ES', gender: 'Male',   label: 'Alvaro (ES, Male)'       },
  { shortName: 'fr-FR-DeniseNeural',    locale: 'fr-FR', gender: 'Female', label: 'Denise (FR, Female)'     },
  { shortName: 'fr-FR-HenriNeural',     locale: 'fr-FR', gender: 'Male',   label: 'Henri (FR, Male)'        },
  { shortName: 'de-DE-KatjaNeural',     locale: 'de-DE', gender: 'Female', label: 'Katja (DE, Female)'      },
  { shortName: 'de-DE-ConradNeural',    locale: 'de-DE', gender: 'Male',   label: 'Conrad (DE, Male)'       },
  { shortName: 'it-IT-ElsaNeural',      locale: 'it-IT', gender: 'Female', label: 'Elsa (IT, Female)'       },
  { shortName: 'pt-BR-FranciscaNeural', locale: 'pt-BR', gender: 'Female', label: 'Francisca (BR, Female)'  },
  { shortName: 'nl-NL-ColetteNeural',   locale: 'nl-NL', gender: 'Female', label: 'Colette (NL, Female)'    },
  { shortName: 'pl-PL-AgnieszkaNeural', locale: 'pl-PL', gender: 'Female', label: 'Agnieszka (PL, Female)'  },
  { shortName: 'sv-SE-SofieNeural',     locale: 'sv-SE', gender: 'Female', label: 'Sofie (SE, Female)'      },
  { shortName: 'tr-TR-EmelNeural',      locale: 'tr-TR', gender: 'Female', label: 'Emel (TR, Female)'       },
  { shortName: 'id-ID-GadisNeural',     locale: 'id-ID', gender: 'Female', label: 'Gadis (ID, Female)'      },
  { shortName: 'ja-JP-NanamiNeural',    locale: 'ja-JP', gender: 'Female', label: 'Nanami (JP, Female)'     },
  { shortName: 'zh-CN-XiaoxiaoNeural',  locale: 'zh-CN', gender: 'Female', label: 'Xiaoxiao (CN, Female)'   },
  { shortName: 'ko-KR-SunHiNeural',     locale: 'ko-KR', gender: 'Female', label: 'SunHi (KR, Female)'      },
  { shortName: 'ar-SA-ZariyahNeural',   locale: 'ar-SA', gender: 'Female', label: 'Zariyah (AR, Female)'    },
  { shortName: 'hi-IN-SwaraNeural',     locale: 'hi-IN', gender: 'Female', label: 'Swara (IN-Hindi, Female)' },
  { shortName: 'ru-RU-SvetlanaNeural',  locale: 'ru-RU', gender: 'Female', label: 'Svetlana (RU, Female)'   },
]

// Language list — kept in sync with the HTML <select> options
const LANGUAGES = [
  { code: '',   label: 'All'        },
  { code: 'en', label: 'English'    },
  { code: 'es', label: 'Spanish'    },
  { code: 'fr', label: 'French'     },
  { code: 'de', label: 'German'     },
  { code: 'it', label: 'Italian'    },
  { code: 'pt', label: 'Portuguese' },
  { code: 'nl', label: 'Dutch'      },
  { code: 'pl', label: 'Polish'     },
  { code: 'sv', label: 'Swedish'    },
  { code: 'tr', label: 'Turkish'    },
  { code: 'id', label: 'Indonesian' },
  { code: 'ja', label: 'Japanese'   },
  { code: 'zh', label: 'Chinese'    },
  { code: 'ko', label: 'Korean'     },
  { code: 'ar', label: 'Arabic'     },
  { code: 'hi', label: 'Hindi'      },
  { code: 'ru', label: 'Russian'    },
]

const AVATAR_PRESETS = [
  { id: 'presenter',   icon: '💼', label: 'Presenter',   desc: 'Crisp lip-sync, minimal movement', motionEngine: 'wav2lip',   motionStyle: 'subtle'     },
  { id: 'anchor',      icon: '📺', label: 'News Anchor', desc: 'Clear, authoritative delivery',    motionEngine: 'wav2lip',   motionStyle: 'moderate'   },
  { id: 'storyteller', icon: '🎙', label: 'Storyteller', desc: 'Natural head nods + lip-sync',     motionEngine: 'sadtalker', motionStyle: 'moderate'   },
  { id: 'energetic',   icon: '⚡', label: 'Energetic',   desc: 'Expressive head motion + lips',    motionEngine: 'sadtalker', motionStyle: 'expressive' },
]

// ── Module state ──────────────────────────────────────────────────────────────

let _selectedAssetId  = null
let _allVoices        = POPULAR_VOICES
let _generating       = false
let _selectedPreset   = 'presenter'
let _motionEngine     = 'wav2lip'
let _motionStyle      = 'subtle'
let _selectedLanguage = ''

// Batch mode
let _batchMode    = false
let _batchEntries = []  // [{ id, script, language, voice }]

// Generation session counter — incremented on every new run so stale onAiProgress
// listeners (which can't be removed via the IPC bridge) silently no-op.
let _generationSession = 0

// BG removal on output
let _bgFillColor = '#00ff00'

// ── Init ──────────────────────────────────────────────────────────────────────

export function init() {
  _bindModal()
  _loadVoicesAsync()
}

// ── Voice list ────────────────────────────────────────────────────────────────

async function _loadVoicesAsync() {
  try {
    const voices = await window.electronAPI?.aiListVoices?.() ?? []
    if (voices.length) {
      _allVoices = voices.map(v => ({
        shortName: v.shortName,
        locale:    v.locale,
        gender:    v.gender,
        label:     `${v.shortName} (${v.locale}, ${v.gender})`,
      }))
      _rebuildVoiceDropdown()
    }
  } catch {}
}

// Rebuild the main single-mode voice <select>. Pass a specific element + lang
// when rebuilding a batch-entry voice dropdown.
function _rebuildVoiceDropdown(selectEl = null, lang = null) {
  const sel      = selectEl ?? document.getElementById('av-voice-select')
  if (!sel) return
  const cur      = sel.value
  const filter   = lang !== null ? lang : _selectedLanguage
  const filtered = filter
    ? _allVoices.filter(v => v.locale.toLowerCase().startsWith(filter))
    : _allVoices

  sel.innerHTML = filtered.map(v =>
    `<option value="${v.shortName}" ${v.shortName === cur ? 'selected' : ''}>${v.label}</option>`
  ).join('')
  if (!sel.value && filtered.length) sel.value = filtered[0].shortName
}

// ── Preset cards ──────────────────────────────────────────────────────────────

function _renderPresets() {
  const container = document.getElementById('av-presets')
  if (!container) return
  container.innerHTML = AVATAR_PRESETS.map(p => `
    <div class="av-preset-card ${p.id === _selectedPreset ? 'selected' : ''}"
         data-preset="${p.id}"
         style="border:1px solid ${p.id === _selectedPreset ? 'var(--accent)' : 'var(--border)'};
                background:${p.id === _selectedPreset ? 'var(--accent-dim,rgba(124,77,255,.12))' : 'var(--bg-input)'};
                border-radius:6px;padding:8px 6px;cursor:pointer;text-align:center;transition:border-color .15s">
      <div style="font-size:20px;margin-bottom:3px">${p.icon}</div>
      <div style="font-size:11px;font-weight:600">${p.label}</div>
      <div style="font-size:10px;color:var(--text-muted);margin-top:2px;line-height:1.3">${p.desc}</div>
    </div>
  `).join('')

  container.querySelectorAll('.av-preset-card').forEach(card => {
    card.addEventListener('click', () => {
      _selectedPreset = card.dataset.preset
      const preset    = AVATAR_PRESETS.find(p => p.id === _selectedPreset)
      if (preset) {
        _motionEngine = preset.motionEngine
        _motionStyle  = preset.motionStyle
        const radio  = document.querySelector(`input[name="av-engine"][value="${_motionEngine}"]`)
        if (radio) radio.checked = true
        const mRadio = document.querySelector(`input[name="av-motion"][value="${_motionStyle}"]`)
        if (mRadio) mRadio.checked = true
      }
      _renderPresets()
    })
  })
}

// ── Batch entries ─────────────────────────────────────────────────────────────

function _langOptions(selected = '') {
  return LANGUAGES.map(l =>
    `<option value="${l.code}" ${l.code === selected ? 'selected' : ''}>${l.label}</option>`
  ).join('')
}

function _voiceOptions(lang = '', selected = '') {
  const list = lang
    ? _allVoices.filter(v => v.locale.toLowerCase().startsWith(lang))
    : _allVoices
  if (!list.length) return _allVoices.map(v =>
    `<option value="${v.shortName}" ${v.shortName === selected ? 'selected' : ''}>${v.label}</option>`
  ).join('')
  return list.map(v =>
    `<option value="${v.shortName}" ${v.shortName === selected ? 'selected' : ''}>${v.label}</option>`
  ).join('')
}

function _escHtml(str) {
  return str
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function _addBatchEntry() {
  const id       = uid()
  const language = _selectedLanguage
  const voice    = document.getElementById('av-voice-select')?.value ?? (_allVoices[0]?.shortName ?? '')
  _batchEntries.push({ id, script: '', language, voice })
  _renderBatchEntries()
  const list = document.getElementById('av-batch-entries')
  if (list) list.scrollTop = list.scrollHeight
  _updateGenerateBtn()
}

function _removeBatchEntry(id) {
  _batchEntries = _batchEntries.filter(e => e.id !== id)
  _renderBatchEntries()
  _updateGenerateBtn()
}

function _renderBatchEntries() {
  const container = document.getElementById('av-batch-entries')
  if (!container) return

  if (!_batchEntries.length) {
    container.innerHTML = `<p style="font-size:11px;color:var(--text-muted);text-align:center;padding:16px 0">
      No entries yet. Click "+ Add Entry" below.</p>`
    return
  }

  container.innerHTML = _batchEntries.map((e, i) => `
    <div class="av-batch-entry" data-id="${e.id}"
         style="border:1px solid var(--border);border-radius:5px;padding:8px;background:var(--bg-panel)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">
        <span style="font-size:11px;font-weight:600;color:var(--text-muted)">Entry ${i + 1}</span>
        <div style="display:flex;align-items:center;gap:8px">
          <span class="av-batch-status" data-id="${e.id}" style="font-size:10px;color:var(--text-muted)"></span>
          <button class="tb-btn av-batch-remove" data-id="${e.id}"
            style="font-size:10px;padding:2px 6px;color:var(--danger);border-color:var(--danger)">✕</button>
        </div>
      </div>
      <textarea class="props-input av-batch-script" data-id="${e.id}" rows="3"
        placeholder="Script for entry ${i + 1}…"
        style="width:100%;font-size:11px;resize:vertical;line-height:1.5">${_escHtml(e.script)}</textarea>
      <div style="display:flex;gap:6px;margin-top:5px">
        <select class="av-batch-lang" data-id="${e.id}"
          style="flex:0 0 100px;background:var(--bg-input);border:1px solid var(--border);color:var(--text);border-radius:4px;padding:4px 6px;font-size:11px">
          ${_langOptions(e.language)}
        </select>
        <select class="av-batch-voice" data-id="${e.id}"
          style="flex:1;background:var(--bg-input);border:1px solid var(--border);color:var(--text);border-radius:4px;padding:4px 6px;font-size:11px">
          ${_voiceOptions(e.language, e.voice)}
        </select>
      </div>
    </div>
  `).join('')

  container.querySelectorAll('.av-batch-remove').forEach(btn =>
    btn.addEventListener('click', ev => _removeBatchEntry(ev.currentTarget.dataset.id))
  )
  container.querySelectorAll('.av-batch-script').forEach(ta =>
    ta.addEventListener('input', ev => {
      const entry = _batchEntries.find(b => b.id === ev.currentTarget.dataset.id)
      if (entry) entry.script = ev.currentTarget.value
    })
  )
  container.querySelectorAll('.av-batch-lang').forEach(sel =>
    sel.addEventListener('change', ev => {
      const entry = _batchEntries.find(b => b.id === ev.currentTarget.dataset.id)
      if (!entry) return
      entry.language = ev.currentTarget.value
      const voiceSel = container.querySelector(`.av-batch-voice[data-id="${entry.id}"]`)
      if (voiceSel) {
        voiceSel.innerHTML = _voiceOptions(entry.language, entry.voice)
        entry.voice = voiceSel.value
      }
    })
  )
  container.querySelectorAll('.av-batch-voice').forEach(sel =>
    sel.addEventListener('change', ev => {
      const entry = _batchEntries.find(b => b.id === ev.currentTarget.dataset.id)
      if (entry) entry.voice = ev.currentTarget.value
    })
  )
}

function _setBatchEntryStatus(id, state, msg) {
  const span = document.querySelector(`.av-batch-status[data-id="${id}"]`)
  if (span) {
    const icons = { running: '⏳', done: '✅', error: '❌' }
    span.textContent = (icons[state] ?? '') + (msg ? ' ' + msg : '')
  }
  const card = document.querySelector(`.av-batch-entry[data-id="${id}"]`)
  if (card) {
    card.style.borderColor =
      state === 'running' ? 'var(--accent)'  :
      state === 'done'    ? '#2ea043'         :
      state === 'error'   ? 'var(--danger)'   : 'var(--border)'
  }
}

// ── Mode toggle ───────────────────────────────────────────────────────────────

function _setMode(batch) {
  _batchMode = batch
  document.getElementById('av-single-section')?.classList.toggle('hidden', batch)
  document.getElementById('av-batch-section')?.classList.toggle('hidden', !batch)

  const sBtn = document.getElementById('av-mode-single-btn')
  const bBtn = document.getElementById('av-mode-batch-btn')
  if (sBtn && bBtn) {
    sBtn.style.background = batch ? 'transparent' : 'var(--accent)'
    sBtn.style.color      = batch ? 'var(--text-muted)' : '#fff'
    bBtn.style.background = batch ? 'var(--accent)' : 'transparent'
    bBtn.style.color      = batch ? '#fff' : 'var(--text-muted)'
  }
  _updateGenerateBtn()
}

function _updateGenerateBtn() {
  const btn = document.getElementById('av-generate-btn')
  if (!btn) return
  if (_batchMode) {
    const n = _batchEntries.length
    btn.textContent = `🤖 Generate All (${n} script${n !== 1 ? 's' : ''})`
  } else {
    btn.textContent = '🤖 Generate Avatar'
  }
}

// ── Modal binding ─────────────────────────────────────────────────────────────

function _bindModal() {
  const modal = document.getElementById('modal-ai-avatar')
  if (!modal) return

  document.getElementById('btn-ai-avatar')?.addEventListener('click', () => {
    _resetToStep(1)
    modal.classList.remove('hidden')
    _refreshAssetList()
    _renderPresets()
  })

  modal.querySelectorAll('[data-close="modal-ai-avatar"]').forEach(b =>
    b.addEventListener('click', () => { if (!_generating) modal.classList.add('hidden') })
  )
  modal.addEventListener('click', e => {
    if (e.target === modal && !_generating) modal.classList.add('hidden')
  })

  // Asset selection
  document.getElementById('av-asset-list')?.addEventListener('click', e => {
    const item = e.target.closest('.ts-asset-item')
    if (!item) return
    document.querySelectorAll('#av-asset-list .ts-asset-item').forEach(el => el.classList.remove('selected'))
    item.classList.add('selected')
    _selectedAssetId = item.dataset.id
    document.getElementById('av-step1-next')?.removeAttribute('disabled')
  })

  // Motion engine radios
  modal.querySelectorAll('input[name="av-engine"]').forEach(r =>
    r.addEventListener('change', e => {
      _motionEngine   = e.target.value
      _motionStyle    = _motionEngine === 'sadtalker' ? 'moderate' : 'subtle'
      _selectedPreset = null
      _renderPresets()
      _updateMotionStyleVisibility()
      const mRadio = document.querySelector(`input[name="av-motion"][value="${_motionStyle}"]`)
      if (mRadio) mRadio.checked = true
    })
  )

  // Step navigation
  document.getElementById('av-step1-next')?.addEventListener('click', () => {
    if (!_selectedAssetId) return
    _showStep(2)
    _rebuildVoiceDropdown()
    _updateMotionStyleVisibility()
    _setMode(_batchMode)
  })
  document.getElementById('av-step2-back')?.addEventListener('click', () => _showStep(1))

  // Mode toggle buttons
  document.getElementById('av-mode-single-btn')?.addEventListener('click', () => _setMode(false))
  document.getElementById('av-mode-batch-btn')?.addEventListener('click', () => {
    if (!_batchEntries.length) _addBatchEntry()
    _setMode(true)
  })

  // Batch: add entry
  document.getElementById('av-batch-add-btn')?.addEventListener('click', _addBatchEntry)

  // Language filter (single mode)
  document.getElementById('av-language-select')?.addEventListener('change', e => {
    _selectedLanguage = e.target.value
    _rebuildVoiceDropdown()
  })

  // Motion style radios
  modal.querySelectorAll('input[name="av-motion"]').forEach(r =>
    r.addEventListener('change', e => { _motionStyle = e.target.value })
  )

  // Voice preview
  document.getElementById('av-preview-voice-btn')?.addEventListener('click', _previewVoice)

  // BG remove checkbox
  document.getElementById('av-remove-bg')?.addEventListener('change', e => {
    document.getElementById('av-bg-options')?.classList.toggle('hidden', !e.target.checked)
  })

  // BG mode radios
  modal.querySelectorAll('input[name="av-bg-mode"]').forEach(r =>
    r.addEventListener('change', e => {
      document.getElementById('av-bg-color-row')?.classList.toggle('hidden', e.target.value !== 'color')
    })
  )

  // BG fill color
  document.getElementById('av-bg-fill-color')?.addEventListener('input', e => {
    _bgFillColor = e.target.value
    const swatch = document.getElementById('av-bg-color-swatch')
    if (swatch) swatch.style.background = _bgFillColor
  })

  // Generate / cancel
  document.getElementById('av-generate-btn')?.addEventListener('click', _startGeneration)
  document.getElementById('av-cancel-btn')?.addEventListener('click', () => {
    window.electronAPI?.aiCancelAvatar?.()
    _generating = false
    _generationSession++  // invalidates any in-flight progress listeners
    _resetToStep(2)
  })

  // Setup check
  document.getElementById('av-setup-btn')?.addEventListener('click', _checkAndShowSetup)

  // Character count (single mode)
  document.getElementById('av-script')?.addEventListener('input', e => {
    const len = e.target.value.length
    document.getElementById('av-char-count').textContent = `${len} chars`
    const estMin = Math.round((len / 15) / 60 * 10) / 10
    document.getElementById('av-est-time').textContent = len > 0
      ? `~${Math.max(0.5, estMin * 3)}-${Math.max(1, estMin * 6)} min`
      : ''
  })
}

function _updateMotionStyleVisibility() {
  document.getElementById('av-motion-style-row')?.classList.toggle('hidden', _motionEngine !== 'sadtalker')
}

function _refreshAssetList() {
  const list = document.getElementById('av-asset-list')
  if (!list) return
  _selectedAssetId = null
  document.getElementById('av-step1-next')?.setAttribute('disabled', '')

  const videos = State.assets.filter(a => a.type === 'video')
  if (!videos.length) {
    list.innerHTML = '<p class="props-empty" style="padding:12px">No video assets yet. Import a video first.</p>'
    return
  }
  list.innerHTML = videos.map(asset => `
    <div class="ts-asset-item" data-id="${asset.id}">
      <div class="ts-asset-thumb">
        ${asset.thumbnail ? `<img src="${asset.thumbnail}" alt="" />` : '<span class="ts-asset-ico">▶</span>'}
      </div>
      <div class="ts-asset-name">${asset.name}</div>
    </div>
  `).join('')
}

function _showStep(n) {
  document.querySelectorAll('.av-step').forEach(el => el.classList.add('hidden'))
  document.getElementById(`av-step${n}`)?.classList.remove('hidden')
}

function _resetToStep(n) {
  _generating = false
  document.getElementById('av-generate-btn')?.removeAttribute('disabled')
  document.getElementById('av-cancel-btn')?.classList.add('hidden')
  document.getElementById('av-progress-area')?.classList.add('hidden')
  const msg = document.getElementById('av-status-msg')
  if (msg) msg.textContent = ''
  _showStep(n)
  _updateGenerateBtn()
}

// ── Voice preview ─────────────────────────────────────────────────────────────

async function _previewVoice() {
  const voice  = document.getElementById('av-voice-select')?.value
  if (!voice) return

  const script = document.getElementById('av-script')?.value?.trim()
  const words  = script
    ? script.split(/\s+/).slice(0, 20).join(' ')
    : `Hello! I'm ${_voiceDisplayName(voice)}.`

  const btn = document.getElementById('av-preview-voice-btn')
  if (btn) { btn.textContent = '⏳'; btn.disabled = true }

  try {
    const result = await window.electronAPI?.aiPreviewVoice?.({ voice, text: words })
    if (result?.ok && result.audioBase64) {
      const blob  = _base64ToBlob(result.audioBase64, result.mime ?? 'audio/mpeg')
      const url   = URL.createObjectURL(blob)
      const audio = document.getElementById('av-voice-preview')
      if (audio) {
        if (audio.src) URL.revokeObjectURL(audio.src)
        audio.src = url
        audio.style.display = 'block'
        audio.play().catch(() => {})
      }
    }
  } catch {}

  if (btn) { btn.textContent = '▶ Preview'; btn.disabled = false }
}

function _voiceDisplayName(shortName) {
  const v = _allVoices.find(v => v.shortName === shortName)
  return v ? v.label : shortName
}

function _base64ToBlob(b64, mime) {
  const binary = atob(b64)
  const bytes  = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

// ── Setup check ───────────────────────────────────────────────────────────────

async function _checkAndShowSetup() {
  const info  = await window.electronAPI?.aiCheckReady?.() ?? {}
  const lines = [
    info.venvExists      ? '✅ Python venv installed'        : '❌ Python venv not found',
    info.wav2lipExists   ? '✅ Wav2Lip checkpoint found'     : '❌ Wav2Lip checkpoint missing',
    info.sadtalkerExists ? '✅ SadTalker checkpoints found'  : '⚠  SadTalker not installed (optional)',
    '',
    'Run the setup script once to install:',
    info.setupScript ?? '',
  ]
  alert(lines.join('\n'))
}

// ── Generation ────────────────────────────────────────────────────────────────

function _bgConfig() {
  return {
    removeBg:     document.getElementById('av-remove-bg')?.checked ?? false,
    bgMode:       document.querySelector('input[name="av-bg-mode"]:checked')?.value ?? 'transparent',
    bgFillColor:  _bgFillColor,
  }
}

async function _startGeneration() {
  if (_batchMode) {
    await _runBatchGeneration()
  } else {
    await _runSingleGeneration()
  }
}

// ── Single generation ─────────────────────────────────────────────────────────

async function _runSingleGeneration() {
  const scriptText = document.getElementById('av-script')?.value?.trim()
  if (!scriptText) { alert('Please enter a script first.'); return }
  if (!_selectedAssetId) { alert('Please select an avatar video.'); return }

  const asset = State.assets.find(a => a.id === _selectedAssetId)
  if (!asset) return

  const voice       = document.getElementById('av-voice-select')?.value ?? 'en-US-JennyNeural'
  const motionStyle = document.querySelector('input[name="av-motion"]:checked')?.value ?? _motionStyle

  _generating = true
  document.getElementById('av-generate-btn')?.setAttribute('disabled', '')
  document.getElementById('av-cancel-btn')?.classList.remove('hidden')
  document.getElementById('av-progress-area')?.classList.remove('hidden')
  _setProgress(0, 'Starting pipeline…')

  const session = ++_generationSession

  window.electronAPI?.onAiProgress?.(({ step, pct, msg }) => {
    if (_generationSession !== session) return
    _setProgress(pct, _stepLabel(step) + msg)
  })
  window.electronAPI?.onAiDone?.(({ outputVideo, outputSRT }) => {
    if (_generationSession !== session) return
    _generating = false
    _setProgress(100, 'Done! Importing into timeline…')
    _importResult(outputVideo, outputSRT, 'AI Avatar')
    document.getElementById('av-cancel-btn')?.classList.add('hidden')
    document.getElementById('modal-ai-avatar')?.classList.add('hidden')
  })
  window.electronAPI?.onAiError?.(({ error }) => {
    if (_generationSession !== session) return
    _generating = false
    _setProgress(0, `Error: ${error}`)
    document.getElementById('av-generate-btn')?.removeAttribute('disabled')
    document.getElementById('av-cancel-btn')?.classList.add('hidden')
  })

  const result = await window.electronAPI?.aiGenerateAvatar?.({
    scriptText,
    avatarVideoPath: asset.path,
    voice,
    motionEngine:    _motionEngine,
    motionStyle,
    language:        _selectedLanguage || null,
    ..._bgConfig(),
  })

  if (!result?.ok) {
    if (_generationSession === session) {
      _generating = false
      _setProgress(0, result?.error ?? 'Failed to start pipeline. Run setup first.')
      document.getElementById('av-generate-btn')?.removeAttribute('disabled')
      document.getElementById('av-cancel-btn')?.classList.add('hidden')
    }
  }
}

// ── Batch generation ──────────────────────────────────────────────────────────

async function _runBatchGeneration() {
  if (!_batchEntries.length) { alert('Add at least one entry.'); return }
  const emptyIdx = _batchEntries.findIndex(e => !e.script.trim())
  if (emptyIdx !== -1) { alert(`Entry ${emptyIdx + 1} has an empty script.`); return }
  if (!_selectedAssetId) { alert('Please select an avatar video.'); return }

  const asset = State.assets.find(a => a.id === _selectedAssetId)
  if (!asset) return

  const motionStyle = document.querySelector('input[name="av-motion"]:checked')?.value ?? _motionStyle
  const bg          = _bgConfig()
  const total       = _batchEntries.length

  _generating = true
  document.getElementById('av-generate-btn')?.setAttribute('disabled', '')
  document.getElementById('av-cancel-btn')?.classList.remove('hidden')
  document.getElementById('av-progress-area')?.classList.remove('hidden')

  const results = []

  for (let i = 0; i < total; i++) {
    const entry = _batchEntries[i]
    _setBatchEntryStatus(entry.id, 'running', `${i + 1}/${total}`)
    _setProgress(Math.round(i / total * 100), `Entry ${i + 1} of ${total}…`)

    const session = ++_generationSession

    // Register listeners for this entry
    const entryResult = await new Promise(resolve => {
      window.electronAPI?.onAiProgress?.(({ step, pct, msg }) => {
        if (_generationSession !== session) return
        const overall = Math.round((i + pct / 100) / total * 100)
        _setProgress(overall, `[${i + 1}/${total}] ${_stepLabel(step)}${msg}`)
      })
      window.electronAPI?.onAiDone?.(({ outputVideo, outputSRT }) => {
        resolve({ ok: true, outputVideo, outputSRT })
      })
      window.electronAPI?.onAiError?.(({ error }) => {
        resolve({ ok: false, error })
      })

      window.electronAPI?.aiGenerateAvatar?.({
        scriptText:      entry.script,
        avatarVideoPath: asset.path,
        voice:           entry.voice,
        motionEngine:    _motionEngine,
        motionStyle,
        language:        entry.language || null,
        ...bg,
      }).then(result => {
        if (!result?.ok) resolve({ ok: false, error: result?.error ?? 'Failed to start' })
      }).catch(err => resolve({ ok: false, error: err.message }))
    })

    if (!entryResult.ok) {
      _setBatchEntryStatus(entry.id, 'error', entryResult.error ?? 'Failed')
      results.push({ entryId: entry.id, error: entryResult.error })
    } else {
      _setBatchEntryStatus(entry.id, 'done', 'Done')
      results.push({ entryId: entry.id, videoPath: entryResult.outputVideo, srtPath: entryResult.outputSRT })
    }
  }

  // Import all successful results
  const successes = results.filter(r => r.videoPath)
  _setProgress(100, `Done! Importing ${successes.length} of ${total} results…`)

  if (successes.length) {
    UndoManager.push()
    for (let i = 0; i < successes.length; i++) {
      const r = successes[i]
      await _importResult(r.videoPath, r.srtPath, `AI Avatar ${i + 1}`)
    }
  }

  _generating = false
  document.getElementById('av-cancel-btn')?.classList.add('hidden')

  if (successes.length === total) {
    setTimeout(() => document.getElementById('modal-ai-avatar')?.classList.add('hidden'), 800)
  }
}

// ── Progress helpers ──────────────────────────────────────────────────────────

function _setProgress(pct, msg) {
  const fill = document.getElementById('av-progress-fill')
  if (fill) fill.style.width = `${pct}%`
  const label = document.getElementById('av-status-msg')
  if (label) label.textContent = msg
}

function _stepLabel(step) {
  const map = {
    tts:       '🎙 ',
    lipsync:   '👄 ',
    sadtalker: '🏃 ',
    captions:  '💬 ',
    bgremove:  '✂ ',
  }
  return map[step] ?? ''
}

// ── Import result into timeline ───────────────────────────────────────────────

async function _importResult(videoPath, srtPath, assetName = 'AI Avatar') {
  if (!videoPath) return

  const dataUrl = await window.electronAPI?.readFile?.(videoPath) ?? null
  const assetId = uid()

  State.assets.push({
    id: assetId, name: assetName, type: 'video',
    path: videoPath, src: videoPath, dataUrl, thumbnail: null,
  })
  bus.emit('assets:changed', State.assets)

  const videoTrack = State.tracks.find(t => t.type === 'video')
  if (videoTrack) {
    addClip(videoTrack.id, {
      id:        uid(),
      assetId,
      name:      assetName,
      startTime: State.playhead,
      duration:  State.project.duration - State.playhead,
      role:      'avatar',
    })
  }

  if (srtPath) {
    const srtResult = await window.electronAPI?.parseSRT?.(srtPath) ?? { ok: false }
    if (srtResult.ok && srtResult.segments?.length) {
      let captionTrack = State.tracks.find(t => t.type === 'overlay')
      if (!captionTrack) {
        const trackId = 'track-captions-' + uid()
        addTrack({ id: trackId, type: 'overlay', label: 'Captions', clips: [] })
        captionTrack = State.tracks.find(t => t.id === trackId)
      }
      if (captionTrack) {
        for (const seg of srtResult.segments) {
          addClip(captionTrack.id, {
            id:           uid(),
            assetId:      null,
            name:         seg.text,
            startTime:    State.playhead + seg.start,
            duration:     Math.max(0.3, seg.end - seg.start),
            role:         'caption',
            captionStyle: 'bold',
            captionColor: '#ffffff',
            captionAnim:  'fade',
          })
        }
      }
    }
  }

  bus.emit('tracks:changed', State.tracks)
}
