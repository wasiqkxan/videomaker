/**
 * audio-analysis.js — Silence detection + beat detection from AudioBuffer.
 * Used by AutoCut and Beat Detection features.
 */

// ── Silence Detection ──────────────────────────────────────────────────────────

/**
 * Detect silent regions in an AudioBuffer.
 * @param {AudioBuffer} buffer
 * @param {number} thresholdDb   RMS amplitude threshold in dB (e.g. -40)
 * @param {number} minSilenceSec Minimum silence duration to count (e.g. 0.3)
 * @returns {{ start: number, end: number }[]} seconds
 */
export function detectSilence(buffer, thresholdDb = -40, minSilenceSec = 0.3) {
  const threshold = Math.pow(10, thresholdDb / 20)
  const sr        = buffer.sampleRate
  const data      = _mixToMono(buffer)
  const frameSize = Math.round(sr * 0.02)   // 20 ms frames
  const silences  = []

  let silenceStart = null

  for (let i = 0; i < data.length; i += frameSize) {
    const end = Math.min(i + frameSize, data.length)
    let sum = 0
    for (let j = i; j < end; j++) sum += data[j] * data[j]
    const rms = Math.sqrt(sum / (end - i))
    const t   = i / sr

    if (rms < threshold) {
      if (silenceStart === null) silenceStart = t
    } else {
      if (silenceStart !== null) {
        if (t - silenceStart >= minSilenceSec) silences.push({ start: silenceStart, end: t })
        silenceStart = null
      }
    }
  }

  // Trailing silence
  if (silenceStart !== null) {
    const dur = buffer.duration - silenceStart
    if (dur >= minSilenceSec) silences.push({ start: silenceStart, end: buffer.duration })
  }

  return silences
}

// ── Beat Detection ─────────────────────────────────────────────────────────────

/**
 * Detect beat/onset positions using spectral flux (energy difference).
 * @param {AudioBuffer} buffer
 * @param {number} sensitivity  0–1 (higher = more beats detected; default 0.5)
 * @returns {number[]} beat times in seconds
 */
export function detectBeats(buffer, sensitivity = 0.5) {
  const sr        = buffer.sampleRate
  const data      = _mixToMono(buffer)
  const hopSize   = Math.round(sr * 0.01)   // 10 ms hop
  const frameSize = Math.round(sr * 0.05)   // 50 ms window

  // Energy per hop frame
  const energies = []
  for (let i = 0; i + frameSize < data.length; i += hopSize) {
    let e = 0
    for (let j = 0; j < frameSize; j++) e += data[i + j] * data[i + j]
    energies.push(e / frameSize)
  }

  if (energies.length < 3) return []

  // Onset strength = positive first-difference of energy
  const onsets = [0, 0]
  for (let i = 2; i < energies.length; i++) {
    onsets.push(Math.max(0, energies[i] - energies[i - 1]))
  }

  // Normalize
  const maxOnset = Math.max(...onsets) || 1
  const norm = onsets.map(o => o / maxOnset)

  // Adaptive threshold: local mean in ±1.5 s window
  const windowFrames = Math.round(1.5 / (hopSize / sr))
  const threshold    = Math.max(0.1, 1 - sensitivity) * 0.6   // 0.5 sens → 0.3 threshold

  const beats = []
  const minDistFrames = Math.round(0.25 / (hopSize / sr))  // 250 ms min between beats

  for (let i = 1; i < norm.length - 1; i++) {
    if (norm[i] <= threshold) continue
    if (norm[i] < norm[i - 1] || norm[i] < norm[i + 1]) continue   // not a local peak

    const t = i * hopSize / sr
    if (beats.length > 0 && t - beats[beats.length - 1] < 0.25) continue

    beats.push(parseFloat(t.toFixed(3)))
  }

  return beats
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _mixToMono(buffer) {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0)
  const ch0 = buffer.getChannelData(0)
  const ch1 = buffer.getChannelData(1)
  const mono = new Float32Array(ch0.length)
  for (let i = 0; i < ch0.length; i++) mono[i] = (ch0[i] + ch1[i]) * 0.5
  return mono
}
