/**
 * properties-panel.js — Object + clip properties.
 * Features: transform, text, filters, preset filters, transitions (including wipe/zoom),
 *           entrance animation, keyframes, speed (video), layer order, group/ungroup, delete.
 */

import { State, bus, updateClip, getClipById } from './state.js'
import * as CM            from './canvas-manager.js'
import * as Animator      from './animator.js'
import * as AudioEngine   from './audio-engine.js'
import * as UndoManager   from './undo-manager.js'
import * as KM            from './keyframe-manager.js'
import * as ES            from './effect-stack.js'
import { CAPTION_ANIMS }   from './caption-engine.js'
import { SPEAKER_CROPS } from './talking-templates.js'
import { applySpeakerCrop } from './talking-scene.js'

// Track which keyframe entry has the bezier editor open: 'prop:idx' or null
let _bezierOpen = null

const ANIMATIONS = Animator.ANIMATIONS

// Persists collapsed state across re-renders within a session
const _collapsed = {}

// ── Init ─────────────────────────────────────────────────────────────────────
export function init() {
  bus.on('object:selected',   renderProps)
  bus.on('selection:changed', id => { if (!id) renderEmpty() })
  bus.on('clip:props',        renderClipProps)
}

// ── Group helper ──────────────────────────────────────────────────────────────
function _group(label, id, content, defaultCollapsed = false) {
  const collapsed = (_collapsed[id] ?? defaultCollapsed) ? ' collapsed' : ''
  return `<div class="props-group${collapsed}" data-group="${id}">
    <div class="props-group-hdr">
      <span>${label}</span>
      <span class="props-group-chevron">▾</span>
    </div>
    <div class="props-group-body">${content}</div>
  </div>`
}

function _bindGroupToggles() {
  document.querySelectorAll('.props-group-hdr').forEach(hdr => {
    hdr.addEventListener('click', () => {
      const group = hdr.closest('.props-group')
      group.classList.toggle('collapsed')
      _collapsed[group.dataset.group] = group.classList.contains('collapsed')
    })
  })
}

// ── Empty state ───────────────────────────────────────────────────────────────
function renderEmpty() {
  document.getElementById('props-body').innerHTML =
    '<p class="props-empty">Select an object<br>to edit its properties.</p>'
}

// ── Object properties ─────────────────────────────────────────────────────────
function renderProps(props) {
  const el = document.getElementById('props-body')
  const clip = props.clipId ? getClipById(props.clipId) : null
  const speed = clip?.speed ?? 1

  const isMedia = props.type === 'image' || props.type === 'video'
  const isText  = props.type === 'text'  || props.type === 'textbox'

  const transformGroup = _group('Transform', 'transform', `
    <div class="props-sec">
      <div class="props-lbl">Position</div>
      <div class="props-row">
        <label>X</label><input class="props-input" id="p-x" type="number" value="${props.left}" />
        <label>Y</label><input class="props-input" id="p-y" type="number" value="${props.top}" />
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Size</div>
      <div class="props-row">
        <label>W</label><input class="props-input" id="p-w" type="number" value="${props.width}" />
        <label>H</label><input class="props-input" id="p-h" type="number" value="${props.height}" />
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Rotation</div>
      <div class="props-row">
        <label>°</label><input class="props-input full" id="p-angle" type="number" value="${props.angle}" />
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Opacity &nbsp;<span id="p-opacity-val">${Math.round((props.opacity ?? 1) * 100)}%</span></div>
      <input class="props-range" id="p-opacity" type="range" min="0" max="1" step="0.01" value="${props.opacity ?? 1}" />
    </div>
    ${props.type === 'video' ? speedSection(speed) : ''}
  `)

  const appearanceGroup = _group('Appearance', 'appearance', `
    <div class="props-sec">
      <div class="props-lbl">Fill Color</div>
      <div class="props-color-row">
        <input type="color" id="p-fill" value="${safeHex(props.fill)}" />
        <span style="font-size:11px;color:var(--text-muted)">${props.fill || '—'}</span>
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Stroke</div>
      <div class="props-row">
        <input type="color" id="p-stroke" value="${safeHex(props.stroke)}" style="width:36px;height:28px;border:1px solid var(--border);border-radius:4px;background:none;cursor:pointer;padding:1px" />
        <input class="props-input" id="p-stroke-w" type="number" min="0" max="20" value="${props.strokeWidth || 0}" placeholder="Width" />
      </div>
    </div>
    ${isText ? textSection(props) : ''}
    <div class="props-sec">
      <div class="props-lbl">Shadow</div>
      <div class="props-row">
        <label style="width:auto;font-size:11px;color:var(--text-muted)">Blur</label>
        <input class="props-input" id="p-shadow-blur" type="number" min="0" max="50" value="${props.shadow?.blur ?? 0}" />
        <label style="width:auto;font-size:11px;color:var(--text-muted)">Color</label>
        <input type="color" id="p-shadow-color" value="${safeHex(props.shadow?.color || '#000000')}" style="width:36px;height:28px;border:1px solid var(--border);border-radius:4px;background:none;cursor:pointer;padding:1px" />
      </div>
    </div>
  `)

  const effectsGroup = isMedia ? _group('Effects', 'effects', effectStackSection()) : ''

  const transitionsGroup = _group('Transitions', 'transitions', `
    <div class="props-sec">
      <div class="props-lbl">In</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${['none','fade','slide','slide-right','zoom','wipe-right'].map(t =>
          `<button class="anim-btn${(props._transIn||'none')===t?' active':''}" data-trans-in="${t}" style="font-size:10px">${_transLabel(t,'in')}</button>`
        ).join('')}
        <label style="font-size:11px;color:var(--text-muted);margin-left:4px">dur</label>
        <input class="props-input" id="p-trans-in-dur" type="number" min="0.1" max="2" step="0.1" value="${props._transInDur??0.3}" style="width:42px" />
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Out</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${['none','fade','slide','slide-left','zoom','wipe-left'].map(t =>
          `<button class="anim-btn${(props._transOut||'none')===t?' active':''}" data-trans-out="${t}" style="font-size:10px">${_transLabel(t,'out')}</button>`
        ).join('')}
        <label style="font-size:11px;color:var(--text-muted);margin-left:4px">dur</label>
        <input class="props-input" id="p-trans-out-dur" type="number" min="0.1" max="2" step="0.1" value="${props._transOutDur??0.3}" style="width:42px" />
      </div>
    </div>
  `)

  const animationGroup = _group('Animation', 'animation', `
    <div class="props-sec">
      <div class="anim-grid" id="anim-grid">
        ${ANIMATIONS.map(a => `
          <button class="anim-btn${(props._anim || 'none') === a.id ? ' active' : ''}"
                  data-anim="${a.id}">${a.label}</button>`).join('')}
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Duration &nbsp;<span id="p-dur-val">${((props._animDur ?? 0.6) * 10 | 0) / 10}s</span></div>
      <input class="props-range" id="p-anim-dur" type="range" min="0.1" max="2" step="0.1" value="${props._animDur ?? 0.6}" />
    </div>
    <div class="props-sec">
      <button class="props-btn" id="p-anim-preview">▶ Preview</button>
    </div>
  `)

  const keyframesGroup = _group('Keyframes', 'keyframes', keyframeSection(props), true)

  const layerGroup = _group('Layer & Grouping', 'layer', `
    <div class="props-sec">
      <div class="props-lbl">Order</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        <button class="anim-btn" id="p-to-front" style="font-size:11px">⬆⬆ Front</button>
        <button class="anim-btn" id="p-forward"  style="font-size:11px">⬆ Fwd</button>
        <button class="anim-btn" id="p-backward" style="font-size:11px">⬇ Back</button>
        <button class="anim-btn" id="p-to-back"  style="font-size:11px">⬇⬇ Back</button>
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Grouping</div>
      <div class="props-row" style="gap:4px">
        <button class="anim-btn" id="p-group"   style="font-size:11px">Group</button>
        <button class="anim-btn" id="p-ungroup" style="font-size:11px">Ungroup</button>
      </div>
    </div>
  `, true)

  el.innerHTML = `
    ${transformGroup}
    ${appearanceGroup}
    ${effectsGroup}
    ${transitionsGroup}
    ${animationGroup}
    ${keyframesGroup}
    ${layerGroup}
    <div class="props-actions">
      <button class="props-btn danger" id="p-delete">Delete Object</button>
    </div>
  `

  _bindGroupToggles()
  bindEvents(props)
}

// ── Speed section (video clips only) ─────────────────────────────────────────
function speedSection(speed) {
  return `
    <div class="props-sec">
      <div class="props-lbl">Speed &nbsp;<span id="p-speed-val">${speed.toFixed(2)}×</span></div>
      <input class="props-range" id="p-speed" type="range" min="0.1" max="4" step="0.05" value="${speed}" />
    </div>`
}

// ── Keyframe section ──────────────────────────────────────────────────────────
function keyframeSection(props) {
  const kfs = props._keyframes || {}
  const clip = props.clipId ? getClipById(props.clipId) : null
  const localT = clip ? Math.max(0, State.playhead - clip.startTime).toFixed(2) : '0'

  let kfList = ''
  for (const { prop, label, format } of KM.KEYFRAMEABLE) {
    const frames = kfs[prop] || []
    if (frames.length === 0) continue
    kfList += `<div class="kf-prop-label">${label}</div>`
    frames.forEach((k, i) => {
      const easing = k.easing || 'ease-in-out'
      const openKey = `${prop}:${i}`
      const bezierOpen = _bezierOpen === openKey && easing === 'custom'
      const cp = k.cp || [0.42, 0, 0.58, 1]
      kfList += `
        <div class="kf-entry">
          <div class="kf-row">
            <span class="kf-time">${k.t.toFixed(2)}s</span>
            <span class="kf-val">${format(k.v)}</span>
            <button class="kf-del" data-kf-prop="${prop}" data-kf-idx="${i}" title="Delete keyframe">✕</button>
          </div>
          <div class="kf-ease-row">
            ${KM.EASINGS.map(e => `
              <button class="kf-ease-btn${easing === e.id ? ' active' : ''}"
                data-kfe-prop="${prop}" data-kfe-t="${k.t}" data-ease="${e.id}"
                title="${e.label}">${e.abbr}</button>`).join('')}
          </div>
          ${bezierOpen ? _bezierEditorHtml(prop, i, cp) : ''}
        </div>`
    })
  }

  return `
    <div class="props-sec">
      <div class="props-lbl">Keyframes <span style="font-size:10px;color:var(--text-muted)">@ ${localT}s</span></div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap;margin-bottom:4px">
        ${KM.KEYFRAMEABLE.map(({ prop, label }) =>
          `<button class="anim-btn kf-add-btn" data-kf-add="${prop}" style="font-size:10px" title="Add keyframe for ${label}">+ ${label}</button>`
        ).join('')}
      </div>
      <button class="anim-btn" id="p-kf-clear" style="font-size:10px;color:var(--danger)">Clear All KF</button>
      ${kfList ? `<div id="kf-list" style="margin-top:6px">${kfList}</div>` : ''}
    </div>`
}

function _bezierEditorHtml(prop, idx, cp) {
  const [cx1, cy1, cx2, cy2] = cp
  return `
    <div class="bezier-editor" data-bz-prop="${prop}" data-bz-idx="${idx}">
      <canvas class="bezier-canvas" width="196" height="130"
        data-cx1="${cx1}" data-cy1="${cy1}" data-cx2="${cx2}" data-cy2="${cy2}"></canvas>
      <div class="bezier-presets">
        ${[['Linear',[0,0,1,1]],['EaseIn',[0.42,0,1,1]],['EaseOut',[0,0,0.58,1]],['EIO',[0.42,0,0.58,1]],['Spring',[0.175,0.885,0.32,1.275]]].map(
          ([lbl, bcp]) => `<button class="kf-ease-btn bz-preset"
            data-bz-preset="${bcp.join(',')}">${lbl}</button>`
        ).join('')}
      </div>
      <div class="bezier-inputs">
        <span class="bezier-input-lbl">P1</span>
        <input class="props-input bz-cp-input" type="number" data-cp="cx1" min="0" max="1" step="0.01" value="${cx1}">
        <input class="props-input bz-cp-input" type="number" data-cp="cy1" min="-2" max="2" step="0.01" value="${cy1}">
        <span class="bezier-input-lbl">P2</span>
        <input class="props-input bz-cp-input" type="number" data-cp="cx2" min="0" max="1" step="0.01" value="${cx2}">
        <input class="props-input bz-cp-input" type="number" data-cp="cy2" min="-2" max="2" step="0.01" value="${cy2}">
      </div>
    </div>`
}

// ── Bezier canvas draw ────────────────────────────────────────────────────────
function _drawBezierCanvas(canvas, cx1, cy1, cx2, cy2) {
  const ctx = canvas.getContext('2d')
  const W = canvas.width, H = canvas.height
  const PAD = 18
  const w = W - PAD * 2, h = H - PAD * 2

  ctx.clearRect(0, 0, W, H)
  ctx.fillStyle = '#1e1e32'
  ctx.fillRect(0, 0, W, H)

  // Grid
  ctx.strokeStyle = '#2a2a42'
  ctx.lineWidth = 1
  for (let i = 0; i <= 4; i++) {
    const x = PAD + (w * i / 4), y = PAD + (h * i / 4)
    ctx.beginPath(); ctx.moveTo(x, PAD); ctx.lineTo(x, PAD + h); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(PAD, y); ctx.lineTo(PAD + w, y); ctx.stroke()
  }

  // Linear reference
  ctx.strokeStyle = '#3a3a58'
  ctx.setLineDash([3, 3])
  ctx.beginPath(); ctx.moveTo(PAD, PAD + h); ctx.lineTo(PAD + w, PAD); ctx.stroke()
  ctx.setLineDash([])

  // Control handles
  const p0 = [PAD,         PAD + h]
  const p3 = [PAD + w,     PAD]
  const p1 = [PAD + cx1 * w, PAD + h - cy1 * h]
  const p2 = [PAD + cx2 * w, PAD + h - cy2 * h]

  ctx.strokeStyle = '#3a3a58'
  ctx.lineWidth = 1
  ctx.beginPath(); ctx.moveTo(...p0); ctx.lineTo(...p1); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(...p3); ctx.lineTo(...p2); ctx.stroke()

  // Bezier curve
  ctx.strokeStyle = '#7c4dff'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(...p0)
  ctx.bezierCurveTo(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1])
  ctx.stroke()

  // P0, P3 anchor dots
  for (const [px, py] of [p0, p3]) {
    ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2)
    ctx.fillStyle = '#7c4dff'; ctx.fill()
  }

  // P1 (blue), P2 (orange) control dots
  ctx.beginPath(); ctx.arc(p1[0], p1[1], 5, 0, Math.PI * 2)
  ctx.fillStyle = '#3d8ef8'; ctx.fill()
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke()

  ctx.beginPath(); ctx.arc(p2[0], p2[1], 5, 0, Math.PI * 2)
  ctx.fillStyle = '#ff9c4d'; ctx.fill()
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke()
}

// ── Bind bezier editor interaction ────────────────────────────────────────────
function _bindBezierEditors(obj) {
  document.querySelectorAll('.bezier-editor').forEach(editor => {
    const prop    = editor.dataset.bzProp
    const kfIdx   = parseInt(editor.dataset.bzIdx)
    const canvas  = editor.querySelector('.bezier-canvas')
    const inputs  = editor.querySelectorAll('.bz-cp-input')
    if (!canvas) return

    const PAD = 18
    const w = canvas.width  - PAD * 2
    const h = canvas.height - PAD * 2

    let _cp = [
      parseFloat(canvas.dataset.cx1), parseFloat(canvas.dataset.cy1),
      parseFloat(canvas.dataset.cx2), parseFloat(canvas.dataset.cy2),
    ]
    _drawBezierCanvas(canvas, ..._cp)

    function _cpFromXY(svgX, svgY) {
      return [(svgX - PAD) / w, 1 - (svgY - PAD) / h]
    }

    function _apply() {
      const kf = obj._keyframes?.[prop]?.[kfIdx]
      if (!kf) return
      kf.cp = [..._cp]
      KM.setKeyframeEasing(obj, prop, kf.t, 'custom', _cp)
      _drawBezierCanvas(canvas, ..._cp)
      inputs[0].value = _cp[0].toFixed(2)
      inputs[1].value = _cp[1].toFixed(2)
      inputs[2].value = _cp[2].toFixed(2)
      inputs[3].value = _cp[3].toFixed(2)
    }

    // Drag control points
    let dragging = null
    canvas.addEventListener('mousedown', e => {
      const rect = canvas.getBoundingClientRect()
      const mx = (e.clientX - rect.left) * (canvas.width / rect.width)
      const my = (e.clientY - rect.top)  * (canvas.height / rect.height)
      const p1x = PAD + _cp[0] * w, p1y = PAD + h - _cp[1] * h
      const p2x = PAD + _cp[2] * w, p2y = PAD + h - _cp[3] * h
      if (Math.hypot(mx - p1x, my - p1y) < 10) dragging = 'p1'
      else if (Math.hypot(mx - p2x, my - p2y) < 10) dragging = 'p2'
    })
    window.addEventListener('mousemove', e => {
      if (!dragging) return
      const rect = canvas.getBoundingClientRect()
      const mx = (e.clientX - rect.left) * (canvas.width / rect.width)
      const my = (e.clientY - rect.top)  * (canvas.height / rect.height)
      const [cx, cy] = _cpFromXY(mx, my)
      if (dragging === 'p1') { _cp[0] = Math.max(0, Math.min(1, cx)); _cp[1] = cy }
      else                    { _cp[2] = Math.max(0, Math.min(1, cx)); _cp[3] = cy }
      _apply()
    })
    window.addEventListener('mouseup', () => { if (dragging) { UndoManager.push(); dragging = null } })

    // Text inputs
    inputs.forEach((inp, i) => {
      inp.addEventListener('change', () => {
        _cp[i] = parseFloat(inp.value) || 0
        UndoManager.push()
        _apply()
      })
    })

    // Preset buttons
    editor.querySelectorAll('.bz-preset').forEach(btn => {
      btn.addEventListener('click', () => {
        _cp = btn.dataset.bzPreset.split(',').map(Number)
        const kf = obj._keyframes?.[prop]?.[kfIdx]
        if (!kf) return
        UndoManager.push()
        kf.cp = [..._cp]
        _drawBezierCanvas(canvas, ..._cp)
        inputs[0].value = _cp[0].toFixed(2)
        inputs[1].value = _cp[1].toFixed(2)
        inputs[2].value = _cp[2].toFixed(2)
        inputs[3].value = _cp[3].toFixed(2)
      })
    })
  })
}

// ── Effect stack section ──────────────────────────────────────────────────────
function effectStackSection() {
  const obj   = CM.getCanvas()?.getActiveObject()
  const stack = obj?._effectStack || []
  return `
    <div class="props-sec">
      <div class="props-lbl">Effect Stack</div>
      <div id="es-list">${_renderStackItems(stack)}</div>
      <div class="effect-add-row">
        <select id="es-type-select" class="es-select">
          ${ES.EFFECT_DEFS.map(d => `<option value="${d.type}">${d.label}</option>`).join('')}
        </select>
        <button class="props-btn" id="es-add-btn" style="padding:4px 10px">Add</button>
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Preset Looks</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${ES.PRESETS.map(p =>
          `<button class="anim-btn preset-btn" data-preset="${p.id}">${p.label}</button>`
        ).join('')}
      </div>
    </div>`
}

function _renderStackItems(stack) {
  if (!stack.length) return '<div class="es-empty">No effects — click Add to start</div>'
  return stack.map((entry, idx) => {
    const def = ES.EFFECT_MAP[entry.type]
    if (!def) return ''

    let bodyHtml
    if (def.isLUT) {
      const name = entry.params.name || 'No LUT loaded'
      bodyHtml = `
        <div class="lut-row">
          <span class="lut-name">${_escapeHtml(name)}</span>
          <button class="anim-btn lut-browse-btn" data-es-lut="${idx}" style="font-size:10px">Browse…</button>
        </div>`
    } else {
      bodyHtml = def.params.map(p => `
        <div class="props-row effect-param-row">
          <label class="effect-param-label">${p.label}</label>
          <input class="props-range" type="range"
                 min="${p.min}" max="${p.max}" step="${p.step}"
                 value="${entry.params[p.key] ?? p.min}"
                 data-es-idx="${idx}" data-es-param="${p.key}" />
          <span class="effect-param-val" id="es-v-${idx}-${p.key}">${p.format(entry.params[p.key] ?? p.min)}</span>
        </div>`).join('')
    }

    return `
      <div class="effect-row">
        <div class="effect-row-hdr">
          <span class="effect-label">${def.label}</span>
          <button class="effect-remove-btn" data-es-remove="${idx}" title="Remove">✕</button>
        </div>
        ${bodyHtml}
      </div>`
  }).join('')
}

// ── Text section ──────────────────────────────────────────────────────────────
function textSection(props) {
  return `
    <div class="props-sec">
      <div class="props-lbl">Text</div>
      <textarea class="props-textarea" id="p-text">${props.text || ''}</textarea>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Font Size</div>
      <input class="props-input full" id="p-fontsize" type="number" min="4" max="400" value="${props.fontSize || 48}" />
    </div>
    <div class="props-sec">
      <div class="props-lbl">Font Family</div>
      <select id="p-fontfamily" style="width:100%;background:var(--bg-input);border:1px solid var(--border);color:var(--text);border-radius:4px;padding:5px 8px;font-size:12px">
        ${['Arial','Helvetica','Georgia','Times New Roman','Courier New','Verdana','Trebuchet MS','Impact']
          .map(f => `<option${props.fontFamily === f ? ' selected' : ''}>${f}</option>`).join('')}
      </select>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Style</div>
      <div class="props-row" style="gap:4px">
        <button class="anim-btn${props.fontWeight==='bold'?' active':''}" id="p-bold"   style="font-size:13px;font-weight:700">B</button>
        <button class="anim-btn${props.fontStyle==='italic'?' active':''}" id="p-italic" style="font-size:13px;font-style:italic">I</button>
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Alignment</div>
      <div class="props-row" style="gap:4px">
        ${['left','center','right','justify'].map(a =>
          `<button class="anim-btn${props.textAlign===a?' active':''}" data-align="${a}" style="font-size:12px">${a[0].toUpperCase()}</button>`
        ).join('')}
      </div>
    </div>`
}

// ── Audio clip properties ─────────────────────────────────────────────────────
function renderClipProps(clip) {
  if (!clip || clip._type !== undefined) return

  // Caption clips have no permanent canvas object — show caption-specific UI
  if (clip.role === 'caption') {
    _renderCaptionClipProps(clip)
    return
  }

  // Speaker clips show crop preset controls
  if (clip.role === 'speaker') {
    _renderSpeakerClipProps(clip)
    return
  }

  const obj = CM.getCanvas()?.getObjects().find(o => o._clipId === clip.id)
  if (obj) return

  const el = document.getElementById('props-body')
  el.innerHTML = `
    <div class="props-sec">
      <div class="props-lbl" style="color:var(--tl-audio)">♪ Audio Clip</div>
      <div class="props-empty" style="font-size:11px">${clip.name || 'Audio'}</div>
    </div>
    <div class="props-sep"></div>
    <div class="props-sec">
      <div class="props-lbl">Volume &nbsp;<span id="ac-vol-val">${Math.round((clip.volume??1)*100)}%</span></div>
      <input class="props-range" id="ac-volume" type="range" min="0" max="1" step="0.01" value="${clip.volume??1}" />
    </div>
    <div class="props-sec">
      <div class="props-lbl">Fade In &nbsp;<span id="ac-fi-val">${(clip.fadeIn??0)}s</span></div>
      <input class="props-range" id="ac-fade-in" type="range" min="0" max="5" step="0.1" value="${clip.fadeIn??0}" />
    </div>
    <div class="props-sec">
      <div class="props-lbl">Fade Out &nbsp;<span id="ac-fo-val">${(clip.fadeOut??0)}s</span></div>
      <input class="props-range" id="ac-fade-out" type="range" min="0" max="5" step="0.1" value="${clip.fadeOut??0}" />
    </div>
  `
  const get = id => document.getElementById(id)
  ;['ac-volume','ac-fade-in','ac-fade-out'].forEach(id =>
    get(id)?.addEventListener('mousedown', () => UndoManager.beginBatch())
  )
  get('ac-volume')?.addEventListener('input', e => {
    const v = parseFloat(e.target.value)
    get('ac-vol-val').textContent = `${Math.round(v*100)}%`
    updateClip(clip.id, { volume: v }); AudioEngine.updateClipProps(clip.id, { volume: v })
  })
  get('ac-fade-in')?.addEventListener('input', e => {
    const v = parseFloat(e.target.value)
    get('ac-fi-val').textContent = `${v}s`
    updateClip(clip.id, { fadeIn: v }); AudioEngine.updateClipProps(clip.id, { fadeIn: v })
  })
  get('ac-fade-out')?.addEventListener('input', e => {
    const v = parseFloat(e.target.value)
    get('ac-fo-val').textContent = `${v}s`
    updateClip(clip.id, { fadeOut: v }); AudioEngine.updateClipProps(clip.id, { fadeOut: v })
  })
}

// ── Speaker clip properties (Talking Scene) ───────────────────────────────────
function _renderSpeakerClipProps(clip) {
  const el = document.getElementById('props-body')

  const activeCrop = clip.speakerCrop ?? 'full'

  el.innerHTML = `
    <div class="props-sec">
      <div class="props-lbl" style="color:var(--accent)">🎙 Speaker Clip</div>
      <div class="props-empty" style="font-size:11px">${_escapeHtml(clip.name || '')}</div>
    </div>
    <div class="props-sep"></div>
    <div class="props-sec">
      <div class="props-lbl">Crop Preset</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
        ${Object.entries(SPEAKER_CROPS).map(([id, crop]) => `
          <button class="ts-crop-btn${activeCrop === id ? ' active' : ''}" data-crop="${id}">
            <span style="font-weight:600;font-size:12px">${crop.label}</span>
            <span style="font-size:10px;color:var(--text-muted)">${crop.desc}</span>
          </button>`
        ).join('')}
      </div>
    </div>
    <div class="props-sep"></div>
    <div class="props-sec">
      <div class="props-lbl">Timing</div>
      <div class="props-row">
        <label style="width:auto;font-size:11px">Start</label>
        <input class="props-input" id="sp-start" type="number" min="0" step="0.1" value="${clip.startTime}" style="width:60px" />
        <label style="width:auto;font-size:11px">Dur</label>
        <input class="props-input" id="sp-dur" type="number" min="0.1" step="0.1" value="${clip.duration}" style="width:60px" />
      </div>
    </div>
  `

  el.querySelectorAll('.ts-crop-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('.ts-crop-btn').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      const presetId = btn.dataset.crop
      updateClip(clip.id, { speakerCrop: presetId })
      applySpeakerCrop(clip.id, presetId)
    })
  })

  const get = id => document.getElementById(id)
  get('sp-start')?.addEventListener('change', e => {
    UndoManager.push()
    updateClip(clip.id, { startTime: Math.max(0, parseFloat(e.target.value) || 0) })
  })
  get('sp-dur')?.addEventListener('change', e => {
    UndoManager.push()
    updateClip(clip.id, { duration: Math.max(0.1, parseFloat(e.target.value) || 0.1) })
  })
}

// ── Caption clip properties ───────────────────────────────────────────────────
function _renderCaptionClipProps(clip) {
  const el = document.getElementById('props-body')
  el.innerHTML = `
    <div class="props-sec">
      <div class="props-lbl" style="color:var(--tl-overlay)">💬 Caption Clip</div>
    </div>
    <div class="props-sep"></div>
    <div class="props-sec">
      <div class="props-lbl">Text</div>
      <textarea id="cp-text" class="props-input" rows="3"
        style="width:100%;resize:vertical;font-size:12px">${_escapeHtml(clip.name || '')}</textarea>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Style Preset</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${['minimal','bold','highlighted'].map(s =>
          `<button class="anim-btn${(clip.captionStyle??'minimal')===s?' active':''}" data-cap-style="${s}"
            style="font-size:11px;text-transform:capitalize">${s}</button>`
        ).join('')}
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Color</div>
      <div class="props-color-row">
        <input type="color" id="cp-color" value="${clip.captionColor||'#ffffff'}" />
        <span id="cp-color-val" style="font-size:11px;color:var(--text-muted)">${clip.captionColor||'#ffffff'}</span>
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Font Size <span id="cp-fs-val">${clip.captionFontSize||'auto'}</span></div>
      <input class="props-range" id="cp-font-size" type="range" min="12" max="96" step="2"
        value="${clip.captionFontSize||36}" />
      <button class="anim-btn" id="cp-fs-reset" style="font-size:10px;margin-top:4px">Reset to Preset</button>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Entrance Animation</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${CAPTION_ANIMS.map(a =>
          `<button class="anim-btn${(clip.captionAnim??'fade')===a.id?' active':''}" data-cap-anim="${a.id}"
            style="font-size:11px">${a.label}</button>`
        ).join('')}
      </div>
      <div class="props-row" style="margin-top:6px;gap:6px;align-items:center">
        <label style="font-size:11px;color:var(--text-muted);white-space:nowrap">Duration</label>
        <input class="props-range" id="cp-anim-dur" type="range" min="0.1" max="1.0" step="0.05"
          value="${clip.captionAnimDur??0.35}" style="flex:1" />
        <span id="cp-anim-dur-val" style="font-size:11px;color:var(--text-muted);min-width:30px">${(clip.captionAnimDur??0.35).toFixed(2)}s</span>
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Timing</div>
      <div class="props-row">
        <label style="width:auto;font-size:11px">Start</label>
        <input class="props-input" id="cp-start" type="number" min="0" step="0.1" value="${clip.startTime}" style="width:60px" />
        <label style="width:auto;font-size:11px">Dur</label>
        <input class="props-input" id="cp-dur" type="number" min="0.1" step="0.1" value="${clip.duration}" style="width:60px" />
      </div>
    </div>
  `

  const get = id => document.getElementById(id)

  get('cp-text')?.addEventListener('change', e => {
    UndoManager.push()
    updateClip(clip.id, { name: e.target.value })
  })

  el.querySelectorAll('[data-cap-style]').forEach(btn => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('[data-cap-style]').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      updateClip(clip.id, { captionStyle: btn.dataset.capStyle })
    })
  })

  get('cp-color')?.addEventListener('input', e => {
    const v = e.target.value
    get('cp-color-val').textContent = v
    updateClip(clip.id, { captionColor: v })
  })

  get('cp-font-size')?.addEventListener('input', e => {
    const v = parseInt(e.target.value)
    get('cp-fs-val').textContent = v
    updateClip(clip.id, { captionFontSize: v })
  })

  get('cp-fs-reset')?.addEventListener('click', () => {
    updateClip(clip.id, { captionFontSize: null })
    get('cp-fs-val').textContent = 'auto'
  })

  el.querySelectorAll('[data-cap-anim]').forEach(btn => {
    btn.addEventListener('click', () => {
      el.querySelectorAll('[data-cap-anim]').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      updateClip(clip.id, { captionAnim: btn.dataset.capAnim })
    })
  })

  get('cp-anim-dur')?.addEventListener('input', e => {
    const v = parseFloat(e.target.value)
    get('cp-anim-dur-val').textContent = v.toFixed(2) + 's'
    updateClip(clip.id, { captionAnimDur: v })
  })

  get('cp-start')?.addEventListener('change', e => {
    UndoManager.push()
    updateClip(clip.id, { startTime: Math.max(0, parseFloat(e.target.value) || 0) })
  })

  get('cp-dur')?.addEventListener('change', e => {
    UndoManager.push()
    updateClip(clip.id, { duration: Math.max(0.1, parseFloat(e.target.value) || 0.1) })
  })
}

function _escapeHtml(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
}

// ── Bind all change events ────────────────────────────────────────────────────
function bindEvents(props) {
  const get = id => document.getElementById(id)

  const batchOn = (...ids) => ids.forEach(id => get(id)?.addEventListener('mousedown', () => UndoManager.beginBatch()))

  const numeric = (id, key, transform = Number) => {
    const el = get(id)
    if (!el) return
    el.addEventListener('mousedown', () => UndoManager.beginBatch())
    el.addEventListener('change',    () => CM.updateActiveObject(key, transform(el.value)))
  }

  numeric('p-x', 'left')
  numeric('p-y', 'top')
  numeric('p-angle', 'angle')
  numeric('p-stroke-w', 'strokeWidth')
  numeric('p-shadow-blur', 'shadow', v =>
    new fabric.Shadow({ blur: Number(v), offsetX: 2, offsetY: 2, color: get('p-shadow-color')?.value || '#000' }))

  batchOn('p-fill','p-stroke','p-shadow-color')
  get('p-fill')?.addEventListener('input',   e => CM.updateActiveObject('fill',   e.target.value))
  get('p-stroke')?.addEventListener('input', e => CM.updateActiveObject('stroke', e.target.value))
  get('p-shadow-color')?.addEventListener('input', e => {
    const blur = Number(get('p-shadow-blur')?.value || 0)
    CM.updateActiveObject('shadow', new fabric.Shadow({ blur, offsetX: 2, offsetY: 2, color: e.target.value }))
  })

  batchOn('p-opacity')
  get('p-opacity')?.addEventListener('input', e => {
    const v = parseFloat(e.target.value)
    CM.updateActiveObject('opacity', v)
    const valEl = get('p-opacity-val')
    if (valEl) valEl.textContent = `${Math.round(v * 100)}%`
  })

  // ── Speed (video clips) ──────────────────────────────────────────────────────
  batchOn('p-speed')
  get('p-speed')?.addEventListener('input', e => {
    const v = parseFloat(e.target.value)
    const lbl = get('p-speed-val')
    if (lbl) lbl.textContent = `${v.toFixed(2)}×`
    const clip = CM.getClipForActiveObject()
    if (clip) updateClip(clip.id, { speed: v })
  })

  // ── Text ─────────────────────────────────────────────────────────────────────
  batchOn('p-text','p-fontsize')
  get('p-text')?.addEventListener('input', e => CM.updateActiveObject('text', e.target.value))
  get('p-fontsize')?.addEventListener('change', e => CM.updateActiveObject('fontSize', Number(e.target.value)))
  get('p-fontfamily')?.addEventListener('change', e => {
    UndoManager.push()
    CM.updateActiveObject('fontFamily', e.target.value)
  })
  get('p-bold')?.addEventListener('click', () => {
    UndoManager.push()
    const obj = CM.getCanvas()?.getActiveObject()
    const next = (obj?.fontWeight === 'bold') ? 'normal' : 'bold'
    CM.updateActiveObject('fontWeight', next)
    get('p-bold')?.classList.toggle('active', next === 'bold')
  })
  get('p-italic')?.addEventListener('click', () => {
    UndoManager.push()
    const obj = CM.getCanvas()?.getActiveObject()
    const next = (obj?.fontStyle === 'italic') ? 'normal' : 'italic'
    CM.updateActiveObject('fontStyle', next)
    get('p-italic')?.classList.toggle('active', next === 'italic')
  })
  document.querySelectorAll('[data-align]').forEach(btn =>
    btn.addEventListener('click', () => {
      UndoManager.push()
      document.querySelectorAll('[data-align]').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      CM.updateActiveObject('textAlign', btn.dataset.align)
    })
  )

  // ── Effect stack ──────────────────────────────────────────────────────────────
  _bindEffectStack(props)

  // ── Preset filters ────────────────────────────────────────────────────────────
  document.querySelectorAll('[data-preset]').forEach(btn =>
    btn.addEventListener('click', () => {
      const obj = CM.getCanvas()?.getActiveObject()
      if (!obj) return
      UndoManager.push()
      ES.setPreset(obj, btn.dataset.preset)
      CM.getCanvas().renderAll()
      _reRenderStack()
    })
  )

  // ── Transitions ───────────────────────────────────────────────────────────────
  document.querySelectorAll('[data-trans-in]').forEach(btn =>
    btn.addEventListener('click', () => {
      UndoManager.push()
      document.querySelectorAll('[data-trans-in]').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      const obj = CM.getCanvas()?.getActiveObject()
      if (obj) obj._transIn = btn.dataset.transIn
    })
  )
  document.querySelectorAll('[data-trans-out]').forEach(btn =>
    btn.addEventListener('click', () => {
      UndoManager.push()
      document.querySelectorAll('[data-trans-out]').forEach(b => b.classList.remove('active'))
      btn.classList.add('active')
      const obj = CM.getCanvas()?.getActiveObject()
      if (obj) obj._transOut = btn.dataset.transOut
    })
  )
  batchOn('p-trans-in-dur','p-trans-out-dur')
  get('p-trans-in-dur')?.addEventListener('change', e => {
    const obj = CM.getCanvas()?.getActiveObject()
    if (obj) obj._transInDur = parseFloat(e.target.value)
  })
  get('p-trans-out-dur')?.addEventListener('change', e => {
    const obj = CM.getCanvas()?.getActiveObject()
    if (obj) obj._transOutDur = parseFloat(e.target.value)
  })

  // ── Entrance animation ────────────────────────────────────────────────────────
  document.getElementById('anim-grid')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-anim]')
    if (!btn) return
    UndoManager.push()
    document.querySelectorAll('[data-anim]').forEach(b => b.classList.remove('active'))
    btn.classList.add('active')
    const obj = CM.getCanvas()?.getActiveObject()
    if (obj) obj._anim = btn.dataset.anim
  })
  batchOn('p-anim-dur')
  get('p-anim-dur')?.addEventListener('input', e => {
    const v = parseFloat(e.target.value)
    const obj = CM.getCanvas()?.getActiveObject()
    if (obj) obj._animDur = v
    const lbl = get('p-dur-val')
    if (lbl) lbl.textContent = `${v}s`
  })
  get('p-anim-preview')?.addEventListener('click', () => {
    const obj = CM.getCanvas()?.getActiveObject()
    if (!obj?._clipId) return
    Animator.previewOne(obj._clipId)
  })

  // ── Keyframe easing ───────────────────────────────────────────────────────────
  document.querySelectorAll('[data-kfe-prop]').forEach(btn =>
    btn.addEventListener('click', () => {
      const obj  = CM.getCanvas()?.getActiveObject()
      if (!obj) return
      const prop  = btn.dataset.kfeProp
      const t     = parseFloat(btn.dataset.kfeT)
      const easing = btn.dataset.ease
      UndoManager.push()
      KM.setKeyframeEasing(obj, prop, t, easing)

      // Toggle bezier editor
      const kf = obj._keyframes?.[prop]?.find(k => Math.abs(k.t - t) < 0.025)
      const idx = obj._keyframes?.[prop]?.indexOf(kf) ?? -1
      const key = `${prop}:${idx}`
      _bezierOpen = (easing === 'custom') ? (_bezierOpen === key ? null : key) : null

      bus.emit('object:selected', CM.getProps(obj))
    })
  )
  _bindBezierEditors(CM.getCanvas()?.getActiveObject())

  // ── Keyframes ─────────────────────────────────────────────────────────────────
  document.querySelectorAll('[data-kf-add]').forEach(btn =>
    btn.addEventListener('click', () => {
      const prop = btn.dataset.kfAdd
      const obj  = CM.getCanvas()?.getActiveObject()
      if (!obj?._clipId) return
      const clip = getClipById(obj._clipId)
      if (!clip) return
      const localT = Math.max(0, State.playhead - clip.startTime)
      const value  = KM.getCurrentNativeValue(obj, prop)
      UndoManager.push()
      KM.addKeyframe(obj, prop, localT, value)
      // Re-render to show new keyframe in list
      bus.emit('object:selected', CM.getProps(obj))
    })
  )
  get('p-kf-clear')?.addEventListener('click', () => {
    const obj = CM.getCanvas()?.getActiveObject()
    if (!obj) return
    UndoManager.push()
    KM.clearAllKeyframes(obj)
    bus.emit('object:selected', CM.getProps(obj))
  })
  document.querySelectorAll('.kf-del').forEach(btn =>
    btn.addEventListener('click', () => {
      const prop = btn.dataset.kfProp
      const idx  = parseInt(btn.dataset.kfIdx)
      const obj  = CM.getCanvas()?.getActiveObject()
      if (!obj?._keyframes?.[prop]) return
      UndoManager.push()
      const sorted = obj._keyframes[prop]
      if (sorted[idx]) KM.removeKeyframe(obj, prop, sorted[idx].t)
      bus.emit('object:selected', CM.getProps(obj))
    })
  )

  // ── Layer order ───────────────────────────────────────────────────────────────
  get('p-to-front')?.addEventListener('click', () => { UndoManager.push(); CM.bringToFront()  })
  get('p-forward')?.addEventListener('click',  () => { UndoManager.push(); CM.bringForward()  })
  get('p-backward')?.addEventListener('click', () => { UndoManager.push(); CM.sendBackward()  })
  get('p-to-back')?.addEventListener('click',  () => { UndoManager.push(); CM.sendToBack()    })

  // ── Group / Ungroup ───────────────────────────────────────────────────────────
  get('p-group')?.addEventListener('click', () => {
    UndoManager.push()
    CM.groupSelected()
  })
  get('p-ungroup')?.addEventListener('click', () => {
    UndoManager.push()
    CM.ungroupSelected()
  })

  // ── Delete ────────────────────────────────────────────────────────────────────
  get('p-delete')?.addEventListener('click', () => {
    UndoManager.push()
    CM.removeSelected()
    renderEmpty()
  })
}

// ── Effect stack helpers ──────────────────────────────────────────────────────

function _bindEffectStack(props) {
  const listEl = document.getElementById('es-list')
  const addBtn = document.getElementById('es-add-btn')
  if (!listEl) return

  const obj = CM.getCanvas()?.getActiveObject()
  if (!obj) return

  // Add new effect
  addBtn?.addEventListener('click', () => {
    const type = document.getElementById('es-type-select')?.value
    if (!type) return
    UndoManager.push()
    ES.addEffect(obj, type)
    CM.getCanvas().renderAll()
    _reRenderStack()
    _rebindStack(obj)
  })

  // Delegate remove + slider events on the list container
  _rebindStack(obj)
}

function _rebindStack(obj) {
  const listEl = document.getElementById('es-list')
  if (!listEl) return

  // Clone node to drop old listeners before re-binding
  const fresh = listEl.cloneNode(true)
  listEl.parentNode.replaceChild(fresh, listEl)

  fresh.addEventListener('mousedown', e => {
    if (e.target.type === 'range') UndoManager.beginBatch()
  })

  fresh.addEventListener('click', async e => {
    const rmBtn  = e.target.closest('[data-es-remove]')
    const lutBtn = e.target.closest('[data-es-lut]')

    if (rmBtn) {
      UndoManager.push()
      ES.removeEffect(obj, parseInt(rmBtn.dataset.esRemove))
      CM.getCanvas().renderAll()
      _reRenderStack()
      _rebindStack(obj)
      return
    }

    if (lutBtn) {
      const idx   = parseInt(lutBtn.dataset.esLut)
      const paths = await window.electronAPI.openFiles({
        title: 'Select .cube LUT file',
        filters: [{ name: 'LUT Files', extensions: ['cube'] }],
        properties: ['openFile'],
      })
      if (!paths?.length) return
      const path = paths[0]
      const text = await window.electronAPI.readTextFile(path)
      if (!text) return
      try {
        const { size, data } = ES.parseCubeLUT(text)
        const lut17 = size === 17 ? data : ES.resampleLUT(data, size, 17)
        const name  = path.split(/[\\/]/).pop()
        UndoManager.push()
        ES.updateEffect(obj, idx, { name, path, lut17: ES.lutToJSON(lut17) })
        CM.getCanvas().renderAll()
        _reRenderStack()
        _rebindStack(obj)
      } catch (err) {
        console.error('LUT load failed:', err)
      }
    }
  })

  fresh.addEventListener('input', e => {
    const slider = e.target.closest('[data-es-idx][data-es-param]')
    if (!slider) return
    const idx      = parseInt(slider.dataset.esIdx)
    const paramKey = slider.dataset.esParam
    const value    = parseFloat(slider.value)
    ES.updateEffect(obj, idx, { [paramKey]: value })
    CM.getCanvas().renderAll()
    const def   = ES.EFFECT_MAP[obj._effectStack[idx]?.type]
    const param = def?.params.find(p => p.key === paramKey)
    const valEl = document.getElementById(`es-v-${idx}-${paramKey}`)
    if (valEl && param) valEl.textContent = param.format(value)
  })
}

function _reRenderStack() {
  const listEl = document.getElementById('es-list')
  if (!listEl) return
  const obj   = CM.getCanvas()?.getActiveObject()
  const stack = obj?._effectStack || []
  listEl.innerHTML = _renderStackItems(stack)
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function safeHex(color) {
  if (!color || typeof color !== 'string') return '#ffffff'
  if (color.startsWith('#')) return color.length >= 7 ? color.slice(0, 7) : color
  const m = color.match(/\d+/g)
  if (m && m.length >= 3) return '#' + [m[0],m[1],m[2]].map(n => (+n).toString(16).padStart(2,'0')).join('')
  return '#ffffff'
}

function _transLabel(t, dir) {
  const labels = {
    none: 'None', fade: 'Fade', slide: dir==='in'?'← Slide':'→ Slide',
    'slide-right': dir==='in'?'→ Slide':'← Slide',
    'slide-left': '← Slide',
    zoom: 'Zoom', 'wipe-right': '⊳ Wipe', 'wipe-left': '⊲ Wipe',
  }
  return labels[t] || t
}

