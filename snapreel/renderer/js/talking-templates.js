/**
 * talking-templates.js — Layout definitions and caption style presets for the Talking Scene module.
 *
 * All positions are in normalized 0–1 coordinates relative to the canvas resolution.
 * The caption zone marks where the dynamic caption text will be rendered.
 */

// Layout templates: speaker-left / speaker-right
export const TALKING_TEMPLATES = {
  'speaker-left': {
    label: 'Speaker Left',
    speaker:     { x: 0.02, y: 0.05, w: 0.42, h: 0.90 },
    captionZone: { x: 0.46, y: 0.60, w: 0.52, h: 0.32 },
  },
  'speaker-right': {
    label: 'Speaker Right',
    speaker:     { x: 0.56, y: 0.05, w: 0.42, h: 0.90 },
    captionZone: { x: 0.02, y: 0.60, w: 0.52, h: 0.32 },
  },
}

// Speaker crop presets — normalized coords used to re-position the Fabric.js video object
// Values are fractions of canvas resolution (same as layout speaker zones)
export const SPEAKER_CROPS = {
  full: {
    label: 'Full Body',
    desc:  'Default full-frame placement',
    x: null, y: null, w: null, h: null,   // null = use original template position
  },
  portrait: {
    label: 'Portrait',
    desc:  'Center-focused head & shoulders',
    x: 0.05, y: 0.0, w: 0.40, h: 0.75,
  },
  closeup: {
    label: 'Close-Up',
    desc:  'Face/upper-body tight crop',
    x: 0.07, y: 0.02, w: 0.36, h: 0.55,
  },
  wide: {
    label: 'Wide',
    desc:  'Speaker with room on both sides',
    x: 0.01, y: 0.05, w: 0.44, h: 0.92,
  },
}

// Caption visual style presets
export const CAPTION_STYLES = {
  minimal: {
    fill:       '#ffffff',
    fontSize:   36,
    fontWeight: 'normal',
    fontFamily: 'Helvetica, Arial, sans-serif',
    textAlign:  'left',
    textBackgroundColor: '',
  },
  bold: {
    fill:       '#ffffff',
    fontSize:   48,
    fontWeight: 'bold',
    fontFamily: 'Helvetica, Arial, sans-serif',
    textAlign:  'left',
    textBackgroundColor: '',
  },
  highlighted: {
    fill:       '#ffffff',
    fontSize:   40,
    fontWeight: 'bold',
    fontFamily: 'Helvetica, Arial, sans-serif',
    textAlign:  'center',
    textBackgroundColor: 'rgba(0,0,0,0.6)',
  },
}
