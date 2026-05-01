/**
 * shorts-detector.js — Long Video → Shorts detection.
 *
 * Combines:
 *   1. FFmpeg scene-change timestamps (visual cuts)
 *   2. Audio energy analysis from audio-analysis.js (loud/energetic regions)
 *
 * Scores each candidate segment and presents a ranked list.
 * User checks which segments to add to the timeline as individual clips.
 */

import { State, bus, addClip, addTrack, uid } from './state.js'
import { detectBeats } from './audio-analysis.js'
import * as UndoManager from './undo-manager.js'

let _segments    = []   // detected highlight segments
let _analyzing   = false

export function init() {
  _bindModal()
}

// ── Modal binding ─────────────────────────────────────────────────────────────

function _bindModal() {
  const modal = document.getElementById('modal-shorts')
  if (!modal) return

  document.getElementById('btn-shorts')?.addEventListener('click', () => {
    modal.classList.remove('hidden')
    _refreshSourceInfo()
  })

  modal.querySelectorAll('[data-close="modal-shorts"]').forEach(b =>
    b.addEventListener('click', () => { if (!_analyzing) modal.classList.add('hidden') })
  )
  modal.addEventListener('click', e => {
    if (e.target === modal && !_analyzing) modal.classList.add('hidden')
  })

  document.getElementById('sh-min-score')?.addEventListener('input', e => {
    document.getElementById('sh-min-score-val').textContent = parseFloat(e.target.value).toFixed(2)
  })

  document.getElementById('sh-analyze-btn')?.addEventListener('click', _runAnalysis)
  document.getElementById('sh-cancel-btn')?.addEventListener('click', () => {
    _analyzing = false
    _setProgress(0, '')
    document.getElementById('sh-progress-area')?.classList.add('hidden')
    document.getElementById('sh-cancel-btn')?.classList.add('hidden')
    document.getElementById('sh-analyze-btn')?.removeAttribute('disabled')
  })

  document.getElementById('sh-select-all')?.addEventListener('click', () => {
    document.querySelectorAll('.sh-seg-check').forEach(cb => { cb.checked = true })
  })
  document.getElementById('sh-select-none')?.addEventListener('click', () => {
    document.querySelectorAll('.sh-seg-check').forEach(cb => { cb.checked = false })
  })
  document.getElementById('sh-add-to-timeline')?.addEventListener('click', _addSelectedToTimeline)
}

function _refreshSourceInfo() {
  const clip  = _getSelectedVideoClip()
  const asset = clip ? State.assets.find(a => a.id === clip.assetId) : null
  document.getElementById('sh-source-info').textContent = asset
    ? `Selected: ${asset.name} (${clip.duration.toFixed(1)}s)`
    : 'Select a video clip on the timeline first.'
  document.getElementById('sh-analyze-btn')?.toggleAttribute('disabled', !asset)
}

function _getSelectedVideoClip() {
  const id = State.selectedClipId
  if (!id) return null
  for (const track of State.tracks) {
    const clip = track.clips.find(c => c.id === id)
    if (clip) {
      const asset = State.assets.find(a => a.id === clip.assetId)
      if (asset?.type === 'video') return clip
    }
  }
  return null
}

// ── Analysis ──────────────────────────────────────────────────────────────────

async function _runAnalysis() {
  const clip  = _getSelectedVideoClip()
  const asset = clip ? State.assets.find(a => a.id === clip.assetId) : null
  if (!asset) { alert('Select a video clip on the timeline first.'); return }

  _analyzing = true
  _segments  = []
  document.getElementById('sh-analyze-btn')?.setAttribute('disabled', '')
  document.getElementById('sh-cancel-btn')?.classList.remove('hidden')
  document.getElementById('sh-progress-area')?.classList.remove('hidden')
  document.getElementById('sh-results')?.classList.add('hidden')
  _setProgress(5, 'Detecting scene changes...')

  const targetDur  = parseFloat(document.getElementById('sh-target-dur')?.value  ?? 60)
  const minScore   = parseFloat(document.getElementById('sh-min-score')?.value   ?? 0.4)

  // ── Step 1: FFmpeg scene detection ─────────────────────────────────────────
  let sceneTimes = []
  let videoDur   = clip.duration

  try {
    const r = await window.electronAPI?.detectScenes?.(asset.path) ?? { ok: false }
    if (r.ok) {
      sceneTimes = r.sceneTimes ?? []
      if (r.duration > 0) videoDur = r.duration
    }
  } catch {}

  if (!_analyzing) return
  _setProgress(40, `Found ${sceneTimes.length} scene changes. Analyzing audio energy...`)

  // ── Step 2: Audio energy scoring ───────────────────────────────────────────
  // Build boundary list: 0 + scene times + video end
  const boundaries = [0, ...sceneTimes, videoDur].sort((a, b) => a - b)

  // Simple energy proxy: use decoded audio buffer if the asset has audio
  const energyMap = await _buildEnergyMap(asset, videoDur)

  if (!_analyzing) return
  _setProgress(75, 'Scoring segments...')

  // ── Step 3: Score & select segments ────────────────────────────────────────
  const candidates = []
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i]
    const end   = Math.min(boundaries[i + 1], start + targetDur * 2)
    const dur   = end - start
    if (dur < 5) continue   // skip tiny segments

    const energy = _avgEnergy(energyMap, start, end, videoDur)
    // Scene density score: more scene changes in region = more dynamic
    const scenesInRegion = sceneTimes.filter(t => t >= start && t < end).length
    const sceneScore = Math.min(1, scenesInRegion / 5)
    const score = energy * 0.6 + sceneScore * 0.4

    candidates.push({ start, end, dur, score })
  }

  // Sort by score descending, deduplicate overlapping, pack into target-dur windows
  const segments = _packSegments(candidates, targetDur, minScore)

  _segments = segments
  _analyzing = false
  _setProgress(100, `Found ${segments.length} highlight${segments.length !== 1 ? 's' : ''}.`)

  document.getElementById('sh-cancel-btn')?.classList.add('hidden')
  document.getElementById('sh-analyze-btn')?.removeAttribute('disabled')

  _renderResults(segments, clip)
  document.getElementById('sh-results')?.classList.remove('hidden')
}

async function _buildEnergyMap(asset, videoDur) {
  // Try to decode the video's audio track via Web Audio API
  const map = new Float32Array(Math.ceil(videoDur) + 1)

  try {
    const dataUrl = asset.dataUrl ?? await window.electronAPI?.readFile?.(asset.path)
    if (!dataUrl) return map
    const base64  = dataUrl.split(',')[1]
    const binary  = atob(base64)
    const buffer  = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i)

    const ctx       = new OfflineAudioContext(1, Math.ceil(videoDur * 44100), 44100)
    const audioData = await ctx.decodeAudioData(buffer.buffer)
    const samples   = audioData.getChannelData(0)
    const step      = Math.floor(samples.length / map.length)

    for (let i = 0; i < map.length; i++) {
      let sum = 0
      for (let j = 0; j < step; j++) {
        const s = samples[i * step + j] ?? 0
        sum += s * s
      }
      map[i] = Math.sqrt(sum / step)
    }
  } catch {}

  return map
}

function _avgEnergy(map, start, end, videoDur) {
  const s = Math.floor(start)
  const e = Math.min(Math.ceil(end), map.length - 1)
  if (e <= s) return 0
  let sum = 0
  for (let i = s; i <= e; i++) sum += map[i]
  const avg = sum / (e - s + 1)
  // Normalize to 0–1 using a rough max of 0.3 RMS
  return Math.min(1, avg / 0.3)
}

function _packSegments(candidates, targetDur, minScore) {
  // Filter by minimum score, sort by start time
  const filtered = candidates.filter(c => c.score >= minScore)
    .sort((a, b) => a.start - b.start)

  // Merge overlapping / adjacent segments and cap at targetDur
  const merged = []
  for (const seg of filtered) {
    if (!merged.length) { merged.push({ ...seg }); continue }
    const last = merged[merged.length - 1]
    if (seg.start < last.end + 1) {
      last.end   = Math.max(last.end, seg.end)
      last.score = Math.max(last.score, seg.score)
    } else {
      merged.push({ ...seg })
    }
  }

  // Trim each to targetDur
  return merged.map(s => ({
    ...s,
    end:  Math.min(s.end, s.start + targetDur),
    dur:  Math.min(s.end, s.start + targetDur) - s.start,
  }))
}

// ── Results rendering ─────────────────────────────────────────────────────────

function _renderResults(segments, clip) {
  const list = document.getElementById('sh-segment-list')
  if (!list) return

  if (!segments.length) {
    list.innerHTML = '<p class="props-empty">No highlights detected above the score threshold. Try lowering the minimum score.</p>'
    return
  }

  list.innerHTML = segments.map((seg, i) => `
    <div class="sh-segment-row">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;width:100%">
        <input type="checkbox" class="sh-seg-check" data-idx="${i}" checked />
        <div style="flex:1">
          <div style="font-size:12px;font-weight:600">
            Clip ${i + 1}
            <span style="font-weight:normal;color:var(--text-muted);margin-left:6px">
              ${_fmtTime(seg.start)} → ${_fmtTime(seg.end)}
              &nbsp;(${seg.dur.toFixed(1)}s)
            </span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;margin-top:3px">
            <div style="flex:1;height:4px;background:var(--bg-input);border-radius:2px">
              <div style="width:${Math.round(seg.score * 100)}%;height:100%;background:var(--accent);border-radius:2px"></div>
            </div>
            <span style="font-size:10px;color:var(--text-muted)">${Math.round(seg.score * 100)}%</span>
          </div>
        </div>
      </label>
    </div>
  `).join('')
}

function _addSelectedToTimeline() {
  const clip  = _getSelectedVideoClip()
  const asset = clip ? State.assets.find(a => a.id === clip.assetId) : null
  if (!asset || !_segments.length) return

  const checked = [...document.querySelectorAll('.sh-seg-check:checked')]
    .map(cb => parseInt(cb.dataset.idx))
    .filter(i => !isNaN(i))

  if (!checked.length) { alert('Select at least one clip.'); return }

  UndoManager.push()

  // Find or create a "Shorts" video track
  let targetTrack = State.tracks.find(t => t.label === 'Shorts' && t.type === 'video')
  if (!targetTrack) {
    const trackId = 'track-shorts-' + uid()
    addTrack({ id: trackId, type: 'video', label: 'Shorts', clips: [] })
    targetTrack = State.tracks.find(t => t.id === trackId)
  }

  let insertAt = State.playhead
  for (const idx of checked) {
    const seg = _segments[idx]
    if (!seg) continue
    addClip(targetTrack.id, {
      id:          uid(),
      assetId:     asset.id,
      name:        `Short ${idx + 1}`,
      startTime:   insertAt,
      duration:    seg.dur,
      videoOffset: seg.start,
    })
    insertAt += seg.dur + 0.1
  }

  bus.emit('tracks:changed', State.tracks)
  document.getElementById('modal-shorts')?.classList.add('hidden')
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function _setProgress(pct, msg) {
  const fill = document.getElementById('sh-progress-fill')
  if (fill) fill.style.width = `${pct}%`
  const label = document.getElementById('sh-status-msg')
  if (label) label.textContent = msg
}

function _fmtTime(t) {
  const m = Math.floor(t / 60)
  const s = (t % 60).toFixed(1)
  return `${m}:${s.padStart(4, '0')}`
}
