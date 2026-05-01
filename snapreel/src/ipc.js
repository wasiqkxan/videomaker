const { app, ipcMain, dialog, BrowserWindow } = require('electron')
const fs         = require('fs')
const path       = require('path')
const https      = require('https')
const FormData   = require('form-data')
const Exporter   = require('./exporter')
const AIPipeline = require('./ai-pipeline')

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif',  webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4',  webm: 'video/webm', mov: 'video/quicktime',
  mp3: 'audio/mpeg', wav: 'audio/wav',   ogg: 'audio/ogg',
  aac: 'audio/aac',  m4a: 'audio/mp4',
}

// Active export session: { proc, donePromise, frameCount, totalFrames, win }
let activeExport = null

function register() {
  AIPipeline.register()

  // ── Dialogs ──────────────────────────────────────────────────────────────────
  ipcMain.handle('dialog:openFiles', async (_e, opts = {}) => {
    const { filePaths } = await dialog.showOpenDialog(opts)
    return filePaths || []
  })

  ipcMain.handle('dialog:saveFile', async (_e, opts = {}) => {
    const { filePath } = await dialog.showSaveDialog(opts)
    return filePath || null
  })

  // ── File I/O ─────────────────────────────────────────────────────────────────
  ipcMain.handle('file:read', async (_e, filePath) => {
    const buf  = fs.readFileSync(filePath)
    const ext  = path.extname(filePath).slice(1).toLowerCase()
    const mime = MIME[ext] || 'application/octet-stream'
    return `data:${mime};base64,${buf.toString('base64')}`
  })

  ipcMain.handle('file:write', async (_e, filePath, data) => {
    const buf = data.startsWith('data:')
      ? Buffer.from(data.split(',')[1], 'base64')
      : Buffer.from(data)
    fs.writeFileSync(filePath, buf)
    return true
  })

  ipcMain.handle('file:readText', async (_e, filePath) => {
    try { return fs.readFileSync(filePath, 'utf8') } catch { return null }
  })

  ipcMain.handle('app:getDataPath', () => app.getPath('userData'))

  // Synchronous write used by beforeunload autosave (can't use async IPC there)
  ipcMain.on('autosave:write', (e, filePath, data) => {
    try { fs.writeFileSync(filePath, data, 'utf8'); e.returnValue = true }
    catch { e.returnValue = false }
  })

  // ── Export: start FFmpeg ──────────────────────────────────────────────────────
  ipcMain.handle('export:startFFmpeg', async (_e, config) => {
    const win = BrowserWindow.getFocusedWindow()
    try {
      activeExport = await Exporter.startFFmpeg(config, win)
      return { ok: true }
    } catch (err) {
      win?.webContents.send('export:error', { message: err.message })
      return { ok: false, error: err.message }
    }
  })

  // ── Export: receive one JPEG frame ───────────────────────────────────────────
  ipcMain.handle('export:frame', async (_e, base64) => {
    if (!activeExport) return { ok: false }
    const buf = Buffer.from(base64, 'base64')
    activeExport.proc.stdin.write(buf)
    activeExport.frameCount++

    if (activeExport.totalFrames) {
      const pct = Math.min(88, Math.round(activeExport.frameCount / activeExport.totalFrames * 88))
      activeExport.win?.webContents.send('export:progress', {
        pct,
        msg: `Encoding frame ${activeExport.frameCount} / ${activeExport.totalFrames}`,
      })
    }
    return { ok: true }
  })

  // ── Export: close stdin and wait for FFmpeg to finish ────────────────────────
  ipcMain.handle('export:finalize', async () => {
    if (!activeExport) return { ok: false }
    activeExport.win?.webContents.send('export:progress', { pct: 92, msg: 'Muxing…' })
    activeExport.proc.stdin.end()
    try {
      await activeExport.donePromise
    } catch {}
    activeExport = null
    return { ok: true }
  })

  // ── Export: cancel ───────────────────────────────────────────────────────────
  ipcMain.on('export:cancel', () => {
    if (activeExport) {
      Exporter.cancelExport(activeExport)
      activeExport = null
    }
  })

  // ── Auto-captions: transcribe audio via OpenAI Whisper API ───────────────────
  ipcMain.handle('captions:transcribe', async (_e, { audioPath, apiKey, language }) => {
    if (!apiKey) return { ok: false, error: 'No API key provided' }
    if (!audioPath || !fs.existsSync(audioPath)) return { ok: false, error: 'Audio file not found' }

    try {
      const audioData  = fs.readFileSync(audioPath)
      const ext        = path.extname(audioPath).slice(1).toLowerCase() || 'mp3'
      const form       = new FormData()
      form.append('file', audioData, { filename: `audio.${ext}`, contentType: `audio/${ext}` })
      form.append('model', 'whisper-1')
      form.append('response_format', 'verbose_json')
      form.append('timestamp_granularities[]', 'segment')
      if (language) form.append('language', language)

      const result = await _httpsPost('api.openai.com', '/v1/audio/transcriptions', form, {
        Authorization: `Bearer ${apiKey}`,
        ...form.getHeaders(),
      })

      const json     = JSON.parse(result)
      const segments = (json.segments || []).map(s => ({
        start: s.start,
        end:   s.end,
        text:  s.text.trim(),
      }))
      return { ok: true, segments, fullText: json.text || '' }
    } catch (err) {
      return { ok: false, error: err.message || String(err) }
    }
  })

  // ── Shorts: detect scene changes via FFmpeg ──────────────────────────────────
  ipcMain.handle('shorts:detectScenes', async (_e, videoPath) => {
    if (!videoPath || !fs.existsSync(videoPath)) return { ok: false, error: 'File not found' }

    const ffmpegBin = _ffmpegPath()
    if (!ffmpegBin) return { ok: false, error: 'ffmpeg not found' }

    return new Promise(resolve => {
      // scdet filter: outputs scene change timestamps to stderr
      const args = [
        '-i', videoPath,
        '-vf', 'scdet=threshold=10:sc_pass=1',
        '-an', '-f', 'null', '-',
      ]
      const proc = require('child_process').spawn(ffmpegBin, args)

      let stderr = ''
      proc.stderr.on('data', d => { stderr += d.toString() })

      proc.on('close', () => {
        // Parse "pts_time:" lines from scdet output
        const times = []
        const rx = /pts_time:([\d.]+)/g
        let m
        while ((m = rx.exec(stderr)) !== null) {
          times.push(parseFloat(m[1]))
        }

        // Also extract video duration from ffmpeg output
        const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
        const duration = durMatch
          ? +durMatch[1] * 3600 + +durMatch[2] * 60 + parseFloat(durMatch[3])
          : 0

        resolve({ ok: true, sceneTimes: times, duration })
      })

      proc.on('error', err => resolve({ ok: false, error: err.message }))
    })
  })

  // ── SRT parse: parse SRT file into segments ───────────────────────────────────
  ipcMain.handle('captions:parseSRT', async (_e, srtPath) => {
    try {
      const text = fs.readFileSync(srtPath, 'utf8')
      const segments = _parseSRT(text)
      return { ok: true, segments }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _ffmpegPath() {
  try {
    const ffmpegStatic = require('ffmpeg-static')
    if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic
  } catch {}
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

function _httpsPost(host, path_, form, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host, path: path_, method: 'POST', headers }, res => {
      let data = ''
      res.on('data', d => data += d)
      res.on('end', () => {
        if (res.statusCode >= 400) reject(new Error(`HTTP ${res.statusCode}: ${data}`))
        else resolve(data)
      })
    })
    req.on('error', reject)
    form.pipe(req)
  })
}

function _parseSRT(text) {
  const segments = []
  const blocks   = text.trim().split(/\n\s*\n/)
  for (const block of blocks) {
    const lines = block.trim().split('\n')
    if (lines.length < 3) continue
    const timeLine = lines[1]
    const m = timeLine.match(/(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/)
    if (!m) continue
    const toSec = (h, min, s, ms) => +h * 3600 + +min * 60 + +s + +ms / 1000
    const start = toSec(m[1], m[2], m[3], m[4])
    const end   = toSec(m[5], m[6], m[7], m[8])
    const text_ = lines.slice(2).join(' ').trim()
    if (text_) segments.push({ start, end, text: text_ })
  }
  return segments
}

module.exports = { register }
