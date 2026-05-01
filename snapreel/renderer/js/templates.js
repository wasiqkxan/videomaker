/**
 * templates.js — Built-in project templates.
 * Each template is a full project-file object (same format as .snapreel save files)
 * so it can be loaded directly via loadProjectFromData().
 *
 * Objects are defined in native coordinates for 1080×1920.
 * The restore pipeline scales them to the actual canvas resolution automatically.
 *
 * Slot system:
 *   Objects with _isSlot: true are shown in the "Quick Fill" dialog before
 *   the template is applied, letting the user customize text in one step.
 */

function _clip(id, name, startTime, duration) {
  return { id, assetId: null, name, startTime, duration, videoOffset: 0 }
}

function _textSnap(text, left, top, nativeWidth, fontSize, opts = {}) {
  return {
    fabricType: 'textbox', _type: 'text',
    left, top, scaleX: 1, scaleY: 1, angle: 0, opacity: 1,
    fill:       opts.fill       ?? '#ffffff',
    stroke:     null, strokeWidth: 0, rx: 0,
    text,
    nativeWidth,
    fontSize,
    fontFamily: opts.fontFamily ?? 'Arial',
    fontWeight: opts.fontWeight ?? null,
    fontStyle:  null,
    textAlign:  opts.textAlign  ?? 'center',
    shadow:     null,
    _anim:        opts._anim        ?? 'none',
    _animDur:     opts._animDur     ?? 0.6,
    _transIn:     opts._transIn     ?? 'none',
    _transInDur:  0.3,
    _transOut:    opts._transOut    ?? 'none',
    _transOutDur: 0.3,
    filters: {},
    // Slot metadata — shown in Quick Fill dialog
    _isSlot:    opts._isSlot    ?? false,
    _slotLabel: opts._slotLabel ?? null,
  }
}

function _rectSnap(left, top, nativeWidth, nativeHeight, opts = {}) {
  const scaleX = nativeWidth  / 100   // Fabric Rect uses width+scaleX
  const scaleY = nativeHeight / 100
  return {
    fabricType: 'rect', _type: 'rect',
    left, top, scaleX, scaleY, angle: 0, opacity: 1,
    fill:        opts.fill        ?? 'rgba(124,77,255,.35)',
    stroke:      opts.stroke      ?? '#7c4dff',
    strokeWidth: opts.strokeWidth ?? 2,
    rx:          opts.rx          ?? 8,
    text: null, nativeWidth: null, fontSize: null,
    fontFamily: null, fontWeight: null, fontStyle: null, textAlign: null,
    shadow: null,
    _anim:        opts._anim        ?? 'none',
    _animDur:     opts._animDur     ?? 0.5,
    _transIn:     'none', _transInDur:  0.3,
    _transOut:    'none', _transOutDur: 0.3,
    filters: {},
    _isSlot: false, _slotLabel: null,
  }
}

// ── TikTok Intro ──────────────────────────────────────────────────────────────
const tiktokIntro = {
  version: '1.0', savedAt: 'template',
  state: {
    project: { name: 'TikTok Intro', resolution: { width: 1080, height: 1920 }, fps: 30, duration: 5, background: { type: 'gradient', from: '#0a0a2e', to: '#7c4dff', direction: 'to bottom' }, crossfadeDur: 0 },
    assets: [],
    tracks: [
      { id: 'track-video',   type: 'video',   label: 'Video',    clips: [] },
      { id: 'track-audio',   type: 'audio',   label: 'Audio',    clips: [] },
      { id: 'track-overlay', type: 'overlay', label: 'Overlays', clips: [
        _clip('tt-title',    'Title',    0,   5),
        _clip('tt-subtitle', 'Subtitle', 0.3, 4.7),
      ]},
    ],
  },
  objects: {
    'tt-title':    _textSnap('YOUR TITLE HERE', 540, 680, 960, 88, { fontFamily: 'Impact', fontWeight: null, _anim: 'slideUp', _animDur: 0.6, _isSlot: true, _slotLabel: 'Title' }),
    'tt-subtitle': _textSnap('Your subtitle here', 540, 840, 880, 40, { fill: 'rgba(255,255,255,0.8)', _anim: 'fadeIn', _animDur: 0.8, _isSlot: true, _slotLabel: 'Subtitle' }),
  },
}

// ── Quote Card ────────────────────────────────────────────────────────────────
const quoteCard = {
  version: '1.0', savedAt: 'template',
  state: {
    project: { name: 'Quote Card', resolution: { width: 1080, height: 1920 }, fps: 30, duration: 6, background: { type: 'gradient', from: '#1a1a2e', to: '#16213e', direction: 'to bottom' }, crossfadeDur: 0 },
    assets: [],
    tracks: [
      { id: 'track-video',   type: 'video',   label: 'Video',    clips: [] },
      { id: 'track-audio',   type: 'audio',   label: 'Audio',    clips: [] },
      { id: 'track-overlay', type: 'overlay', label: 'Overlays', clips: [
        _clip('qc-bar',    'Accent',  0,   6),
        _clip('qc-quote',  'Quote',   0.2, 5.8),
        _clip('qc-author', 'Author',  0.7, 5.3),
      ]},
    ],
  },
  objects: {
    'qc-bar':    _rectSnap(108, 500, 22, 320, { fill: '#7c4dff', stroke: 'transparent', strokeWidth: 0, rx: 4, _anim: 'zoomIn', _animDur: 0.4 }),
    'qc-quote':  _textSnap('"Add your inspiring\nquote here."', 600, 500, 830, 46, { fontFamily: 'Georgia', textAlign: 'left', _anim: 'fadeIn', _animDur: 0.8, _isSlot: true, _slotLabel: 'Quote' }),
    'qc-author': _textSnap('— Author Name', 600, 880, 700, 30, { fill: 'rgba(124,77,255,0.95)', fontFamily: 'Georgia', textAlign: 'left', _anim: 'slideRight', _animDur: 0.6, _isSlot: true, _slotLabel: 'Author' }),
  },
}

// ── YouTube Outro ─────────────────────────────────────────────────────────────
const youtubeOutro = {
  version: '1.0', savedAt: 'template',
  state: {
    project: { name: 'YouTube Outro', resolution: { width: 1920, height: 1080 }, fps: 30, duration: 8, background: { type: 'color', value: '#0d0d0d' }, crossfadeDur: 0 },
    assets: [],
    tracks: [
      { id: 'track-video',   type: 'video',   label: 'Video',    clips: [] },
      { id: 'track-audio',   type: 'audio',   label: 'Audio',    clips: [] },
      { id: 'track-overlay', type: 'overlay', label: 'Overlays', clips: [
        _clip('yt-box',  'Subscribe Box', 0,   8),
        _clip('yt-sub',  'Subscribe',     0.3, 7.7),
        _clip('yt-cta',  'CTA',           0.6, 7.4),
      ]},
    ],
  },
  objects: {
    'yt-box': _rectSnap(384, 340, 1152, 200, { fill: 'rgba(255,0,0,0.12)', stroke: '#ff3333', strokeWidth: 2, rx: 10, _anim: 'zoomIn', _animDur: 0.5 }),
    'yt-sub': _textSnap('SUBSCRIBE', 960, 365, 1000, 82, { fontFamily: 'Impact', _anim: 'fadeIn', _animDur: 0.6, _isSlot: true, _slotLabel: 'Channel CTA' }),
    'yt-cta': _textSnap('for more content!', 960, 490, 900, 38, { fill: 'rgba(255,255,255,0.72)', _anim: 'slideUp', _animDur: 0.7, _isSlot: true, _slotLabel: 'Sub-text' }),
  },
}

// ── Product Showcase ──────────────────────────────────────────────────────────
const productShowcase = {
  version: '1.0', savedAt: 'template',
  state: {
    project: { name: 'Product Showcase', resolution: { width: 1080, height: 1920 }, fps: 30, duration: 7, background: { type: 'gradient', from: '#0f0c29', to: '#302b63', direction: '135deg' }, crossfadeDur: 0.4 },
    assets: [],
    tracks: [
      { id: 'track-video',   type: 'video',   label: 'Video',    clips: [] },
      { id: 'track-audio',   type: 'audio',   label: 'Audio',    clips: [] },
      { id: 'track-overlay', type: 'overlay', label: 'Overlays', clips: [
        _clip('ps-badge',   'Badge',    0,   7),
        _clip('ps-title',   'Product',  0,   7),
        _clip('ps-tagline', 'Tagline',  0.5, 6.5),
        _clip('ps-cta',     'CTA',      1.2, 5.8),
      ]},
    ],
  },
  objects: {
    'ps-badge':   _rectSnap(390, 260, 300, 300, { fill: 'rgba(255,215,0,0.12)', stroke: '#ffd700', strokeWidth: 2, rx: 150, _anim: 'zoomIn', _animDur: 0.5 }),
    'ps-title':   _textSnap('PRODUCT NAME', 540, 660, 960, 80, { fontFamily: 'Impact', _anim: 'fadeIn', _animDur: 0.7, _isSlot: true, _slotLabel: 'Product Name' }),
    'ps-tagline': _textSnap('The future is here.', 540, 800, 840, 38, { fill: 'rgba(255,255,255,0.8)', _anim: 'slideUp', _animDur: 0.6, _isSlot: true, _slotLabel: 'Tagline' }),
    'ps-cta':     _textSnap('Shop Now →', 540, 1020, 500, 44, { fill: '#ffd700', fontWeight: 'bold', _anim: 'zoomIn', _animDur: 0.5, _isSlot: true, _slotLabel: 'CTA Button' }),
  },
}

export const TEMPLATES = [
  {
    id: 'tiktok-intro', name: 'TikTok Intro',
    description: 'Gradient bg with animated title + subtitle',
    data: tiktokIntro,
    preview: {
      bg: 'linear-gradient(to bottom, #0a0a2e, #7c4dff)',
      lines: [
        { text: 'YOUR TITLE', size: 13, weight: 700, color: '#fff', top: 38 },
        { text: 'Your subtitle here', size: 9, weight: 400, color: 'rgba(255,255,255,0.75)', top: 57 },
      ],
    },
  },
  {
    id: 'quote-card', name: 'Quote Card',
    description: 'Clean motivational quote layout',
    data: quoteCard,
    preview: {
      bg: 'linear-gradient(to bottom, #1a1a2e, #16213e)',
      accent: { left: 10, top: 18, width: 4, height: 56, color: '#7c4dff' },
      lines: [
        { text: '"An inspiring quote', size: 9,  weight: 400, color: '#fff',                    top: 24, left: 22 },
        { text: 'goes here."',         size: 9,  weight: 400, color: '#fff',                    top: 36, left: 22 },
        { text: '— Author Name',        size: 8,  weight: 400, color: 'rgba(124,77,255,0.95)',   top: 54, left: 22 },
      ],
    },
  },
  {
    id: 'youtube-outro', name: 'YouTube Outro',
    description: 'Subscribe CTA end screen (16:9)',
    data: youtubeOutro,
    preview: {
      bg: '#0d0d0d',
      box: { left: 10, top: 26, width: 80, height: 28, color: 'rgba(255,0,0,0.15)', border: '#f33' },
      lines: [
        { text: 'SUBSCRIBE', size: 13, weight: 700, color: '#fff',                   top: 35 },
        { text: 'for more content!', size: 8, weight: 400, color: 'rgba(255,255,255,0.7)', top: 48 },
      ],
    },
  },
  {
    id: 'product-showcase', name: 'Product Showcase',
    description: 'Product highlight with cross-fade',
    data: productShowcase,
    preview: {
      bg: 'linear-gradient(135deg, #0f0c29, #302b63)',
      circle: { cx: 50, cy: 30, r: 18, color: 'rgba(255,215,0,0.15)', border: '#ffd700' },
      lines: [
        { text: 'PRODUCT NAME', size: 11, weight: 700, color: '#fff',    top: 52 },
        { text: 'The future is here.', size: 8,  weight: 400, color: 'rgba(255,255,255,0.75)', top: 65 },
        { text: 'Shop Now →',    size: 9,  weight: 700, color: '#ffd700', top: 78 },
      ],
    },
  },
]

/** Returns the list of slot objects from a template data snapshot. */
export function getTemplateSlots(templateData) {
  const slots = []
  const objects = templateData.objects || {}
  for (const [clipId, obj] of Object.entries(objects)) {
    if (obj._isSlot && obj._type === 'text') {
      slots.push({ clipId, label: obj._slotLabel || 'Text', defaultText: obj.text || '' })
    }
  }
  return slots
}
