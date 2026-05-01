/**
 * effect-stack.js — Per-object ordered effect stack for Fabric.js objects.
 *
 * Each canvas object gets obj._effectStack = [{ id, type, params }].
 * applyEffectStack() converts the stack to obj.filters and calls applyFilters().
 *
 * New effects over the old flat-filter system:
 *   Blur, Sharpen, Noise, Vignette (plus all existing: Brightness, Contrast, etc.)
 */

// ── Vignette — custom Fabric.js 5.x WebGL filter ─────────────────────────────
const VignetteFilter = fabric.Image.filters.BaseFilter.extend({
  type: 'Vignette',

  fragmentSource: `
    precision highp float;
    uniform sampler2D uTexture;
    uniform float uAmount;
    uniform float uFeather;
    varying vec2 vTexCoord;
    void main() {
      vec4 color = texture2D(uTexture, vTexCoord);
      vec2 center = vTexCoord - 0.5;
      float dist   = length(center) * 2.0;
      float v      = smoothstep(1.0 - uFeather, 1.0, dist * uAmount);
      color.rgb   *= 1.0 - v;
      gl_FragColor = color;
    }
  `,

  initialize(opts = {}) {
    this.callSuper('initialize', opts)
    this.uAmount  = opts.amount  ?? 0.6
    this.uFeather = opts.feather ?? 0.5
  },

  applyTo2d({ imageData: { data, width, height } }) {
    const cx = width / 2, cy = height / 2
    const maxD = Math.sqrt(cx * cx + cy * cy)
    const amount  = this.uAmount
    const feather = Math.max(0.001, this.uFeather)

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i  = (y * width + x) * 4
        const dx = x - cx, dy = y - cy
        const dist = Math.sqrt(dx * dx + dy * dy) / maxD

        // smoothstep(1-feather, 1, dist*amount)
        const t = Math.max(0, Math.min(1, (dist * amount - (1 - feather)) / feather))
        const v = t * t * (3 - 2 * t)

        data[i]   *= (1 - v)
        data[i+1] *= (1 - v)
        data[i+2] *= (1 - v)
      }
    }
  },

  getUniformLocations(gl, program) {
    return {
      uAmount:  gl.getUniformLocation(program, 'uAmount'),
      uFeather: gl.getUniformLocation(program, 'uFeather'),
    }
  },

  sendUniformData(gl, locs) {
    gl.uniform1f(locs.uAmount,  this.uAmount)
    gl.uniform1f(locs.uFeather, this.uFeather)
  },

  toObject() {
    return { ...this.callSuper('toObject'), amount: this.uAmount, feather: this.uFeather }
  },
})

fabric.Image.filters.Vignette = VignetteFilter

// ── LUT (3D Look-Up Table) filter ─────────────────────────────────────────────
const LUTFilter = fabric.Image.filters.BaseFilter.extend({
  type: 'LUTFilter',

  initialize(opts = {}) {
    this.callSuper('initialize', opts)
    this.lutData = opts.lutData || null  // Float32Array, length = size^3 * 3
    this.lutSize = opts.lutSize || 17
  },

  applyTo2d({ imageData: { data, width, height } }) {
    if (!this.lutData) return
    const lut  = this.lutData
    const size = this.lutSize
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = _sampleLUT(lut, size, data[i]/255, data[i+1]/255, data[i+2]/255)
      data[i]   = Math.max(0, Math.min(255, Math.round(r * 255)))
      data[i+1] = Math.max(0, Math.min(255, Math.round(g * 255)))
      data[i+2] = Math.max(0, Math.min(255, Math.round(b * 255)))
    }
  },

  toObject() { return this.callSuper('toObject') },
})

fabric.Image.filters.LUTFilter = LUTFilter

function _sampleLUT(lut, size, r, g, b) {
  const s  = size - 1
  const ri = Math.max(0, Math.min(s, r * s))
  const gi = Math.max(0, Math.min(s, g * s))
  const bi = Math.max(0, Math.min(s, b * s))
  const r0 = Math.floor(ri), r1 = Math.min(r0 + 1, s)
  const g0 = Math.floor(gi), g1 = Math.min(g0 + 1, s)
  const b0 = Math.floor(bi), b1 = Math.min(b0 + 1, s)
  const rf = ri - r0, gf = gi - g0, bf = bi - b0

  // .cube order: r fastest, b slowest → idx = (r + g*size + b*size^2) * 3
  function at(ri, gi, bi) {
    const idx = (ri + gi * size + bi * size * size) * 3
    return [lut[idx], lut[idx + 1], lut[idx + 2]]
  }
  const c000 = at(r0,g0,b0), c100 = at(r1,g0,b0)
  const c010 = at(r0,g1,b0), c110 = at(r1,g1,b0)
  const c001 = at(r0,g0,b1), c101 = at(r1,g0,b1)
  const c011 = at(r0,g1,b1), c111 = at(r1,g1,b1)

  return [0, 1, 2].map(ch =>
    c000[ch]*(1-rf)*(1-gf)*(1-bf) + c100[ch]*rf*(1-gf)*(1-bf) +
    c010[ch]*(1-rf)*gf*(1-bf)     + c110[ch]*rf*gf*(1-bf) +
    c001[ch]*(1-rf)*(1-gf)*bf     + c101[ch]*rf*(1-gf)*bf +
    c011[ch]*(1-rf)*gf*bf         + c111[ch]*rf*gf*bf
  )
}

// ── Parse & resample .cube files ──────────────────────────────────────────────

export function parseCubeLUT(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  let size = 33
  const vals = []

  for (const line of lines) {
    if (/^LUT_3D_SIZE\s+\d+/.test(line)) {
      size = parseInt(line.split(/\s+/)[1])
    } else if (/^[-\d.e+]+\s+[-\d.e+]+\s+[-\d.e+]+$/.test(line)) {
      const parts = line.split(/\s+/)
      vals.push(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]))
    }
  }

  const expected = size * size * size * 3
  if (vals.length !== expected) {
    throw new Error(`LUT parse: expected ${expected} values, got ${vals.length}`)
  }
  return { size, data: new Float32Array(vals) }
}

export function resampleLUT(data, fromSize, toSize) {
  const out = new Float32Array(toSize * toSize * toSize * 3)
  const s   = toSize - 1
  for (let b = 0; b < toSize; b++) {
    for (let g = 0; g < toSize; g++) {
      for (let r = 0; r < toSize; r++) {
        const nr = r / s, ng = g / s, nb = b / s
        const [or, og, ob] = _sampleLUT(data, fromSize, nr, ng, nb)
        const idx = (r + g * toSize + b * toSize * toSize) * 3
        out[idx] = or; out[idx+1] = og; out[idx+2] = ob
      }
    }
  }
  return out
}

// Convert Float32Array lut17 → compact plain array for JSON serialization
export function lutToJSON(lut) { return Array.from(lut) }
export function lutFromJSON(arr) { return new Float32Array(arr) }

// ── Effect definitions ────────────────────────────────────────────────────────

const F = fabric.Image.filters

function _sharpenMatrix(s) {
  // Interpolate between identity and sharpen matrix by factor s
  return [0, -s, 0, -s, 1 + 4 * s, -s, 0, -s, 0]
}

export const EFFECT_DEFS = [
  {
    type: 'brightness', label: 'Brightness',
    defaultParams: { brightness: 0 },
    toFilter: p => p.brightness !== 0 ? new F.Brightness({ brightness: p.brightness }) : null,
    params: [{ key: 'brightness', label: 'Amount', min: -1, max: 1, step: 0.05, format: v => v.toFixed(2) }],
  },
  {
    type: 'contrast', label: 'Contrast',
    defaultParams: { contrast: 0 },
    toFilter: p => p.contrast !== 0 ? new F.Contrast({ contrast: p.contrast }) : null,
    params: [{ key: 'contrast', label: 'Amount', min: -1, max: 1, step: 0.05, format: v => v.toFixed(2) }],
  },
  {
    type: 'saturation', label: 'Saturation',
    defaultParams: { saturation: 0 },
    toFilter: p => p.saturation !== 0 ? new F.Saturation({ saturation: p.saturation }) : null,
    params: [{ key: 'saturation', label: 'Amount', min: -1, max: 1, step: 0.05, format: v => v.toFixed(2) }],
  },
  {
    type: 'hue', label: 'Hue Shift',
    defaultParams: { rotation: 0 },
    toFilter: p => p.rotation !== 0 ? new F.HueRotation({ rotation: p.rotation }) : null,
    params: [{ key: 'rotation', label: 'Amount', min: -0.5, max: 0.5, step: 0.02, format: v => v.toFixed(2) }],
  },
  {
    type: 'blur', label: 'Blur',
    defaultParams: { blur: 0.1 },
    toFilter: p => new F.Blur({ blur: p.blur }),
    params: [{ key: 'blur', label: 'Amount', min: 0, max: 1, step: 0.02, format: v => v.toFixed(2) }],
  },
  {
    type: 'sharpen', label: 'Sharpen',
    defaultParams: { amount: 0.5 },
    toFilter: p => new F.Convolute({ matrix: _sharpenMatrix(p.amount), opaque: false }),
    params: [{ key: 'amount', label: 'Amount', min: 0, max: 3, step: 0.1, format: v => v.toFixed(1) }],
  },
  {
    type: 'noise', label: 'Noise',
    defaultParams: { noise: 20 },
    toFilter: p => new F.Noise({ noise: p.noise }),
    params: [{ key: 'noise', label: 'Amount', min: 0, max: 200, step: 1, format: v => Math.round(v).toString() }],
  },
  {
    type: 'vignette', label: 'Vignette',
    defaultParams: { amount: 0.6, feather: 0.5 },
    toFilter: p => new VignetteFilter({ amount: p.amount, feather: p.feather }),
    params: [
      { key: 'amount',  label: 'Amount',  min: 0, max: 2, step: 0.05, format: v => v.toFixed(2) },
      { key: 'feather', label: 'Feather', min: 0.05, max: 1, step: 0.05, format: v => v.toFixed(2) },
    ],
  },
  {
    type: 'grayscale', label: 'Grayscale',
    defaultParams: {},
    toFilter: () => new F.Grayscale(),
    params: [],
  },
  {
    type: 'sepia', label: 'Sepia',
    defaultParams: {},
    toFilter: () => new F.Sepia(),
    params: [],
  },
  {
    type: 'lut', label: 'Color LUT',
    defaultParams: { name: '', path: '', lut17: null },
    toFilter: p => {
      if (!p.lut17) return null
      return new LUTFilter({ lutData: lutFromJSON(p.lut17), lutSize: 17 })
    },
    params: [],
    isLUT: true,
  },
]

export const EFFECT_MAP = Object.fromEntries(EFFECT_DEFS.map(d => [d.type, d]))

// ── Preset looks (moved from canvas-manager.js) ───────────────────────────────

export const PRESETS = [
  { id: 'none',      label: 'None',      effects: [] },
  { id: 'vivid',     label: 'Vivid',     effects: [{ type: 'saturation', params: { saturation: 0.7 } }, { type: 'contrast', params: { contrast: 0.2 } }] },
  { id: 'matte',     label: 'Matte',     effects: [{ type: 'saturation', params: { saturation: -0.2 } }, { type: 'contrast', params: { contrast: 0.15 } }, { type: 'brightness', params: { brightness: -0.05 } }] },
  { id: 'cinematic', label: 'Cinematic', effects: [{ type: 'saturation', params: { saturation: -0.3 } }, { type: 'contrast', params: { contrast: 0.5 } }, { type: 'brightness', params: { brightness: -0.1 } }] },
  { id: 'bw',        label: 'B&W',       effects: [{ type: 'grayscale', params: {} }] },
  { id: 'warm',      label: 'Warm',      effects: [{ type: 'hue', params: { rotation: -0.1 } }, { type: 'saturation', params: { saturation: 0.3 } }, { type: 'brightness', params: { brightness: 0.05 } }] },
  { id: 'cool',      label: 'Cool',      effects: [{ type: 'hue', params: { rotation: 0.15 } }, { type: 'saturation', params: { saturation: 0.1 } }, { type: 'brightness', params: { brightness: -0.05 } }] },
  { id: 'vintage',   label: 'Vintage',   effects: [{ type: 'sepia', params: {} }, { type: 'brightness', params: { brightness: -0.1 } }] },
]

// ── Core operations ───────────────────────────────────────────────────────────

/** Rebuild obj.filters from obj._effectStack and call applyFilters(). */
export function applyEffectStack(obj) {
  if (!obj) return
  const stack = obj._effectStack || []
  obj.filters = stack.map(e => {
    const def = EFFECT_MAP[e.type]
    return def ? def.toFilter(e.params) : null
  }).filter(Boolean)
  obj.applyFilters()
}

/** Add a new effect entry to the stack. Returns the new entry. */
export function addEffect(obj, type, params) {
  const def = EFFECT_MAP[type]
  if (!obj || !def) return null
  if (!obj._effectStack) obj._effectStack = []
  const entry = { id: _uid(), type, params: { ...def.defaultParams, ...(params || {}) } }
  obj._effectStack.push(entry)
  applyEffectStack(obj)
  return entry
}

/** Remove stack entry at index. */
export function removeEffect(obj, index) {
  if (!obj?._effectStack) return
  obj._effectStack.splice(index, 1)
  applyEffectStack(obj)
}

/** Update params of stack entry at index. */
export function updateEffect(obj, index, params) {
  if (!obj?._effectStack?.[index]) return
  Object.assign(obj._effectStack[index].params, params)
  applyEffectStack(obj)
}

/** Deep-copy the stack for undo snapshots. */
export function captureStack(obj) {
  if (!obj?._effectStack) return []
  return obj._effectStack.map(e => ({ id: e.id, type: e.type, params: { ...e.params } }))
}

/** Restore a stack from a captured snapshot. */
export function restoreStack(obj, stack) {
  if (!obj) return
  obj._effectStack = (stack || []).map(e => ({
    id:     e.id || _uid(),
    type:   e.type,
    params: { ...e.params },
  }))
  applyEffectStack(obj)
}

/**
 * Convert old flat filter object { brightness, contrast, hue, grayscale, sepia }
 * to a stack — called when loading old project saves.
 */
export function migrateFromOldFilters(obj, filtersObj) {
  if (!obj || !filtersObj) return
  const stack = []
  if (filtersObj.brightness) stack.push({ id: _uid(), type: 'brightness', params: { brightness: filtersObj.brightness } })
  if (filtersObj.contrast)   stack.push({ id: _uid(), type: 'contrast',   params: { contrast:   filtersObj.contrast   } })
  if (filtersObj.saturation) stack.push({ id: _uid(), type: 'saturation', params: { saturation: filtersObj.saturation } })
  if (filtersObj.hue)        stack.push({ id: _uid(), type: 'hue',        params: { rotation:   filtersObj.hue        } })
  if (filtersObj.grayscale)  stack.push({ id: _uid(), type: 'grayscale',  params: {} })
  if (filtersObj.sepia)      stack.push({ id: _uid(), type: 'sepia',      params: {} })
  obj._effectStack = stack
  applyEffectStack(obj)
}

/**
 * Replace the entire stack with a named preset.
 * Clears all existing effects first.
 */
export function setPreset(obj, presetId) {
  if (!obj) return
  const preset = PRESETS.find(p => p.id === presetId)
  if (!preset) return
  obj._effectStack = preset.effects.map(e => ({ id: _uid(), type: e.type, params: { ...e.params } }))
  applyEffectStack(obj)
}

/**
 * Route a single-param update through the stack — used by legacy updateActiveFilter().
 * If an entry of this type already exists, update it; otherwise add a new entry.
 * If value is effectively zero, remove the entry.
 */
export function updateSingleEffect(obj, type, paramKey, value) {
  if (!obj) return
  if (!obj._effectStack) obj._effectStack = []

  const idx = obj._effectStack.findIndex(e => e.type === type)
  const isZero = value === 0 || value === false

  if (isZero) {
    if (idx !== -1) removeEffect(obj, idx)
  } else if (idx !== -1) {
    updateEffect(obj, idx, { [paramKey]: value })
  } else {
    addEffect(obj, type, { [paramKey]: value })
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _uid() {
  return Math.random().toString(36).slice(2, 8)
}
