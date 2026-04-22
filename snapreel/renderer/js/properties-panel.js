/**
 * properties-panel.js — Object + clip properties.
 * Features: transform, text, filters, preset filters, transitions (including wipe/zoom),
 *           entrance animation, keyframes, speed (video), layer order, group/ungroup, delete.
 */

import { State, bus, updateClip, getClipById } from './state.js'
import * as CM          from './canvas-manager.js'
import * as Animator    from './animator.js'
import * as AudioEngine from './audio-engine.js'
import * as UndoManager from './undo-manager.js'
import * as KM          from './keyframe-manager.js'

const ANIMATIONS = Animator.ANIMATIONS

// ── Init ─────────────────────────────────────────────────────────────────────
export function init() {
  bus.on('object:selected',   renderProps)
  bus.on('selection:changed', id => { if (!id) renderEmpty() })
  bus.on('clip:props',        renderClipProps)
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

  el.innerHTML = `
    <!-- Transform -->
    <div class="props-sec">
      <div class="props-lbl">Position</div>
      <div class="props-row">
        <label>X</label><input class="props-input" id="p-x" type="number" value="${props.left}" />
        <label>Y</label><input class="props-input" id="p-y" type="number" value="${props.top}"  />
      </div>
    </div>

    <div class="props-sec">
      <div class="props-lbl">Size</div>
      <div class="props-row">
        <label>W</label><input class="props-input" id="p-w" type="number" value="${props.width}"  />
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

    <div class="props-sep"></div>

    <!-- Style -->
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

    ${props.type === 'text' || props.type === 'textbox' ? textSection(props) : ''}

    <div class="props-sep"></div>

    <!-- Shadow -->
    <div class="props-sec">
      <div class="props-lbl">Shadow</div>
      <div class="props-row">
        <label style="width:auto;font-size:11px;color:var(--text-muted)">Blur</label>
        <input class="props-input" id="p-shadow-blur" type="number" min="0" max="50" value="${props.shadow?.blur ?? 0}" />
        <label style="width:auto;font-size:11px;color:var(--text-muted)">Color</label>
        <input type="color" id="p-shadow-color" value="${safeHex(props.shadow?.color || '#000000')}" style="width:36px;height:28px;border:1px solid var(--border);border-radius:4px;background:none;cursor:pointer;padding:1px" />
      </div>
    </div>

    <div class="props-sep"></div>

    ${props.type === 'image' || props.type === 'video' ? filterSection(props) : ''}
    ${props.type === 'image' || props.type === 'video' ? presetFilterSection() : ''}

    <div class="props-sep"></div>

    <!-- Transitions -->
    <div class="props-sec">
      <div class="props-lbl">Transition In</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${['none','fade','slide','slide-right','zoom','wipe-right'].map(t =>
          `<button class="anim-btn${(props._transIn||'none')===t?' active':''}" data-trans-in="${t}" style="font-size:10px">${_transLabel(t,'in')}</button>`
        ).join('')}
        <label style="font-size:11px;color:var(--text-muted);margin-left:4px">dur</label>
        <input class="props-input" id="p-trans-in-dur" type="number" min="0.1" max="2" step="0.1" value="${props._transInDur??0.3}" style="width:42px" />
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Transition Out</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${['none','fade','slide','slide-left','zoom','wipe-left'].map(t =>
          `<button class="anim-btn${(props._transOut||'none')===t?' active':''}" data-trans-out="${t}" style="font-size:10px">${_transLabel(t,'out')}</button>`
        ).join('')}
        <label style="font-size:11px;color:var(--text-muted);margin-left:4px">dur</label>
        <input class="props-input" id="p-trans-out-dur" type="number" min="0.1" max="2" step="0.1" value="${props._transOutDur??0.3}" style="width:42px" />
      </div>
    </div>

    <div class="props-sep"></div>

    <!-- Entrance Animation -->
    <div class="props-sec">
      <div class="props-lbl">Entrance Animation</div>
      <div class="anim-grid" id="anim-grid">
        ${ANIMATIONS.map(a => `
          <button class="anim-btn${(props._anim || 'none') === a.id ? ' active' : ''}"
                  data-anim="${a.id}">${a.label}</button>`).join('')}
      </div>
    </div>
    <div class="props-sec">
      <div class="props-lbl">Anim Duration &nbsp;<span id="p-dur-val">${((props._animDur ?? 0.6) * 10 | 0) / 10}s</span></div>
      <input class="props-range" id="p-anim-dur" type="range" min="0.1" max="2" step="0.1" value="${props._animDur ?? 0.6}" />
    </div>
    <div class="props-sec">
      <button class="props-btn" id="p-anim-preview">▶ Preview Animation</button>
    </div>

    <div class="props-sep"></div>

    <!-- Keyframes -->
    ${keyframeSection(props)}

    <div class="props-sep"></div>

    <!-- Layer order -->
    <div class="props-sec">
      <div class="props-lbl">Layer Order</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        <button class="anim-btn" id="p-to-front"  style="font-size:11px">⬆⬆ Front</button>
        <button class="anim-btn" id="p-forward"   style="font-size:11px">⬆ Fwd</button>
        <button class="anim-btn" id="p-backward"  style="font-size:11px">⬇ Back</button>
        <button class="anim-btn" id="p-to-back"   style="font-size:11px">⬇⬇ Back</button>
      </div>
    </div>

    <!-- Group / Ungroup -->
    <div class="props-sec">
      <div class="props-lbl">Grouping</div>
      <div class="props-row" style="gap:4px">
        <button class="anim-btn" id="p-group"   style="font-size:11px">Group</button>
        <button class="anim-btn" id="p-ungroup" style="font-size:11px">Ungroup</button>
      </div>
    </div>

    <div class="props-sep"></div>

    <!-- Actions -->
    <div class="props-sec">
      <button class="props-btn danger" id="p-delete">Delete Object</button>
    </div>
  `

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
    kfList += `<div style="font-size:11px;color:var(--text-muted);margin:2px 0">${label}:</div>`
    frames.forEach((k, i) => {
      kfList += `<div class="kf-row">
        <span class="kf-time">${k.t.toFixed(2)}s</span>
        <span class="kf-val">${format(k.v)}</span>
        <button class="kf-del" data-kf-prop="${prop}" data-kf-idx="${i}" title="Delete">✕</button>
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

// ── Filter section (manual sliders) ──────────────────────────────────────────
function filterSection(props) {
  const f = CM.getActiveFilters() || { brightness: 0, contrast: 0, saturation: 0, hue: 0 }
  return `
    <div class="props-sec">
      <div class="props-lbl">Filters</div>
      <div class="props-row"><label style="width:70px;font-size:11px">Brightness</label>
        <input class="props-range" id="p-brightness" type="range" min="-1" max="1" step="0.05" value="${f.brightness}" style="flex:1" />
        <span id="p-brightness-val" style="font-size:10px;width:28px;text-align:right">${f.brightness.toFixed(2)}</span>
      </div>
      <div class="props-row"><label style="width:70px;font-size:11px">Contrast</label>
        <input class="props-range" id="p-contrast" type="range" min="-1" max="1" step="0.05" value="${f.contrast}" style="flex:1" />
        <span id="p-contrast-val" style="font-size:10px;width:28px;text-align:right">${f.contrast.toFixed(2)}</span>
      </div>
      <div class="props-row"><label style="width:70px;font-size:11px">Saturation</label>
        <input class="props-range" id="p-saturation" type="range" min="-1" max="1" step="0.05" value="${f.saturation}" style="flex:1" />
        <span id="p-saturation-val" style="font-size:10px;width:28px;text-align:right">${f.saturation.toFixed(2)}</span>
      </div>
      <div class="props-row"><label style="width:70px;font-size:11px">Hue Shift</label>
        <input class="props-range" id="p-hue" type="range" min="-0.5" max="0.5" step="0.02" value="${f.hue ?? 0}" style="flex:1" />
        <span id="p-hue-val" style="font-size:10px;width:28px;text-align:right">${(f.hue ?? 0).toFixed(2)}</span>
      </div>
    </div>`
}

// ── Preset filter section ─────────────────────────────────────────────────────
function presetFilterSection() {
  return `
    <div class="props-sec">
      <div class="props-lbl">Preset Looks</div>
      <div class="props-row" style="gap:4px;flex-wrap:wrap">
        ${CM.FILTER_PRESETS.map(p =>
          `<button class="anim-btn preset-btn" data-preset="${p.id}" style="font-size:10px">${p.label}</button>`
        ).join('')}
      </div>
    </div>`
}

// ── Text section ──────────────────────────────────────────────────────────────
function textSection(props) {
  return `
    <div class="props-sep"></div>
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

  // ── Filters ───────────────────────────────────────────────────────────────────
  const bindFilter = (id, key) => {
    batchOn(id)
    get(id)?.addEventListener('input', e => {
      const v = parseFloat(e.target.value)
      CM.updateActiveFilter(key, v)
      const valEl = get(id + '-val')
      if (valEl) valEl.textContent = v.toFixed(2)
    })
  }
  bindFilter('p-brightness', 'brightness')
  bindFilter('p-contrast',   'contrast')
  bindFilter('p-saturation', 'saturation')
  bindFilter('p-hue',        'hue')

  // ── Preset filters ────────────────────────────────────────────────────────────
  document.querySelectorAll('[data-preset]').forEach(btn =>
    btn.addEventListener('click', () => {
      UndoManager.push()
      CM.applyPresetFilter(btn.dataset.preset)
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

