/**
 * ai-pipeline.js — Electron IPC handler for the AI Talking Avatar pipeline.
 *
 * IPC channels exposed:
 *   ai:generateAvatar(config)  → starts pipeline, returns { ok }
 *   ai:cancelAvatar()          → kills running pipeline
 *   ai:listVoices()            → returns edge-tts voice list
 *   ai:checkReady()            → verifies Python + Wav2Lip/SadTalker installed
 *   ai:previewVoice(opts)      → generates short TTS sample, returns base64 audio
 *
 * Events pushed to renderer:
 *   ai:progress  { step, pct, msg }
 *   ai:done      { outputVideo, outputSRT }
 *   ai:error     { error }
 */

const { ipcMain, BrowserWindow } = require('electron')
const { spawn }  = require('child_process')
const path       = require('path')
const fs         = require('fs')
const os         = require('os')

const PIPELINE_DIR  = path.join(__dirname, 'ai_pipeline')
const VENV_PYTHON   = process.platform === 'win32'
  ? path.join(PIPELINE_DIR, 'venv', 'Scripts', 'python.exe')
  : path.join(PIPELINE_DIR, 'venv', 'bin', 'python3')

function _python() {
  return fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : (process.platform === 'win32' ? 'python' : 'python3')
}

let _activeProc    = null
let _activeBgrProc = null

function _getWin() {
  return BrowserWindow.getAllWindows()[0] || null
}

function register() {
  // ── Check ready ───────────────────────────────────────────────────────────
  ipcMain.handle('ai:checkReady', async () => {
    const venvExists      = fs.existsSync(VENV_PYTHON)
    const wav2lipExists   = fs.existsSync(
      path.join(PIPELINE_DIR, 'Wav2Lip', 'checkpoints', 'wav2lip_gan.pth')
    )
    const sadtalkerExists = fs.existsSync(
      path.join(PIPELINE_DIR, 'SadTalker', 'checkpoints')
    )
    const setupScript = process.platform === 'win32'
      ? path.join(PIPELINE_DIR, 'setup.bat')
      : path.join(PIPELINE_DIR, 'setup.sh')

    return { venvExists, wav2lipExists, sadtalkerExists, python: _python(), setupScript }
  })

  // ── List edge-tts voices ──────────────────────────────────────────────────
  ipcMain.handle('ai:listVoices', async () => {
    return new Promise((resolve) => {
      const proc = spawn(_python(), [path.join(PIPELINE_DIR, 'tts.py'), 'list'])
      let out = ''
      proc.stdout.on('data', d => out += d.toString())
      proc.on('close', code => {
        if (code !== 0) { resolve([]); return }
        try { resolve(JSON.parse(out)) } catch { resolve([]) }
      })
      proc.on('error', () => resolve([]))
    })
  })

  // ── Voice preview ─────────────────────────────────────────────────────────
  ipcMain.handle('ai:previewVoice', async (_e, { voice, text }) => {
    const previewText = text || `Hello! I'm your AI avatar assistant, ready to help you create.`
    const tmpMp3      = path.join(os.tmpdir(), `snapreel_preview_${Date.now()}.mp3`)

    return new Promise((resolve) => {
      const proc = spawn(_python(), [
        path.join(PIPELINE_DIR, 'tts.py'), 'preview', previewText, voice, tmpMp3,
      ])
      let out = ''
      proc.stdout.on('data', d => out += d.toString())
      proc.on('close', code => {
        if (code !== 0) { resolve({ ok: false }); return }
        try {
          const data = fs.readFileSync(tmpMp3)
          try { fs.unlinkSync(tmpMp3) } catch {}
          resolve({ ok: true, audioBase64: data.toString('base64'), mime: 'audio/mpeg' })
        } catch {
          resolve({ ok: false })
        }
      })
      proc.on('error', () => resolve({ ok: false }))
    })
  })

  // ── Generate avatar ───────────────────────────────────────────────────────
  ipcMain.handle('ai:generateAvatar', async (_e, config) => {
    if (_activeProc) return { ok: false, error: 'Pipeline already running' }

    const win    = _getWin()
    const outDir = path.join(os.tmpdir(), `snapreel_avatar_${Date.now()}`)
    fs.mkdirSync(outDir, { recursive: true })

    const fullConfig = { ...config, outputDir: outDir }

    _activeProc = spawn(
      _python(),
      [path.join(PIPELINE_DIR, 'ai_pipeline.py'), '--config', JSON.stringify(fullConfig)],
      { cwd: PIPELINE_DIR }
    )

    _activeProc.stdout.on('data', data => {
      const lines = data.toString().split('\n').filter(Boolean)
      for (const line of lines) {
        try {
          const msg = JSON.parse(line)
          if (msg.step === 'done') {
            win?.webContents.send('ai:done', { outputVideo: msg.outputVideo, outputSRT: msg.outputSRT })
          } else if (msg.step === 'error') {
            win?.webContents.send('ai:error', { error: msg.error })
          } else {
            win?.webContents.send('ai:progress', { step: msg.step, pct: msg.pct, msg: msg.msg })
          }
        } catch {}
      }
    })

    _activeProc.stderr.on('data', data => {
      const text = data.toString()
      if (text.includes('Error') || text.includes('Traceback')) {
        win?.webContents.send('ai:error', { error: text.slice(-1000) })
      }
    })

    _activeProc.on('close', () => { _activeProc = null })

    return { ok: true }
  })

  // ── Cancel pipeline ───────────────────────────────────────────────────────
  ipcMain.on('ai:cancelAvatar', () => {
    if (_activeProc) {
      _activeProc.kill('SIGTERM')
      _activeProc = null
    }
  })

  // ── Background removal ────────────────────────────────────────────────────
  ipcMain.handle('ai:removeBackground', async (_e, config) => {
    if (_activeBgrProc) return { ok: false, error: 'Background removal already running' }

    const win    = _getWin()
    const outDir = path.join(os.tmpdir(), `snapreel_bgr_${Date.now()}`)
    fs.mkdirSync(outDir, { recursive: true })

    let ffmpegPath = 'ffmpeg'
    try {
      const ffmpegStatic = require('ffmpeg-static')
      if (ffmpegStatic && fs.existsSync(ffmpegStatic)) ffmpegPath = ffmpegStatic
    } catch {}

    const fullConfig = { ...config, ffmpegPath, outputDir: outDir }

    _activeBgrProc = spawn(
      _python(),
      [path.join(PIPELINE_DIR, 'bg_remove.py'), '--config', JSON.stringify(fullConfig)],
      { cwd: PIPELINE_DIR }
    )

    _activeBgrProc.stdout.on('data', data => {
      const lines = data.toString().split('\n').filter(Boolean)
      for (const line of lines) {
        try {
          const msg = JSON.parse(line)
          if (msg.step === 'done') {
            win?.webContents.send('bgr:done', { outputPath: msg.outputPath, isVideo: msg.isVideo })
          } else if (msg.step === 'error') {
            win?.webContents.send('bgr:error', { error: msg.error })
          } else {
            win?.webContents.send('bgr:progress', { step: msg.step, pct: msg.pct, msg: msg.msg })
          }
        } catch {}
      }
    })

    _activeBgrProc.stderr.on('data', data => {
      const text = data.toString()
      if (text.includes('Error') || text.includes('Traceback')) {
        win?.webContents.send('bgr:error', { error: text.slice(-1000) })
      }
    })

    _activeBgrProc.on('close', () => { _activeBgrProc = null })

    return { ok: true }
  })

  ipcMain.on('ai:cancelBgRemoval', () => {
    if (_activeBgrProc) {
      _activeBgrProc.kill('SIGTERM')
      _activeBgrProc = null
    }
  })
}

module.exports = { register }
