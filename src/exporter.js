/**
 * exporter.js — Main-process FFmpeg wrapper.
 * Phase 5.
 *
 * Receives JPEG frames from the renderer via IPC, pipes them into
 * an FFmpeg stdin stream, and mixes in any audio tracks.
 */

const { spawn } = require('child_process')
const path      = require('path')

// ── Start an export session ───────────────────────────────────────────────────
async function startFFmpeg(config, win) {
  const { outputPath, fps, crf, width, height, audioTracks = [], totalFrames } = config

  const args = _buildArgs({ outputPath, fps, crf, width, height, audioTracks })

  const proc = spawn('ffmpeg', args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let ffmpegLog = ''
  proc.stderr.on('data', chunk => {
    ffmpegLog += chunk.toString()
  })

  let resolve, reject
  const donePromise = new Promise((res, rej) => { resolve = res; reject = rej })

  proc.on('close', code => {
    if (code === 0) {
      win?.webContents.send('export:progress', { pct: 100, msg: 'Done!' })
      win?.webContents.send('export:done', { status: 'ok' })
      resolve()
    } else {
      const msg = `FFmpeg exited with code ${code}. Log:\n${ffmpegLog.slice(-800)}`
      win?.webContents.send('export:error', { message: msg })
      reject(new Error(msg))
    }
  })

  proc.on('error', err => {
    const msg = `Could not start FFmpeg: ${err.message}. Make sure ffmpeg is installed and on PATH.`
    win?.webContents.send('export:error', { message: msg })
    reject(new Error(msg))
  })

  return { proc, donePromise, frameCount: 0, totalFrames, win, resolve, reject }
}

// ── Cancel an active export ───────────────────────────────────────────────────
function cancelExport(session) {
  if (!session?.proc) return
  try {
    session.proc.stdin.end()
    session.proc.kill('SIGKILL')
  } catch {}
}

// ── Build FFmpeg argument list ────────────────────────────────────────────────
function _buildArgs({ outputPath, fps, crf, width, height, audioTracks }) {
  const args = ['-y']

  // Video input: JPEG frames piped via stdin
  args.push('-f', 'image2pipe', '-r', String(fps), '-vcodec', 'mjpeg', '-i', 'pipe:0')

  // Audio inputs (each audio track is a separate -i)
  for (const track of audioTracks) {
    args.push('-i', track.path)
  }

  // Video codec options
  const videoOpts = [
    '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
  ]
  // Ensure even dimensions (x264 requires multiples of 2)
  const w = width  % 2 === 0 ? width  : width  - 1
  const h = height % 2 === 0 ? height : height - 1
  videoOpts.push('-vf', `scale=${w}:${h}`)

  if (audioTracks.length === 0) {
    args.push(...videoOpts, '-movflags', '+faststart', outputPath)
    return args
  }

  if (audioTracks.length === 1) {
    const delayMs = Math.round((audioTracks[0].startTime || 0) * 1000)
    if (delayMs > 0) {
      args.push(
        '-filter_complex', `[1:a]adelay=${delayMs}|${delayMs}[aout]`,
        '-map', '0:v', '-map', '[aout]',
      )
    } else {
      args.push('-map', '0:v', '-map', '1:a')
    }
    args.push(...videoOpts, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outputPath)
    return args
  }

  // Multiple audio tracks: delay each, then mix
  const filterParts = audioTracks.map((t, i) => {
    const ms = Math.round((t.startTime || 0) * 1000)
    return `[${i + 1}:a]adelay=${ms}|${ms},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${i}]`
  })
  const mixIn = audioTracks.map((_, i) => `[a${i}]`).join('')
  filterParts.push(`${mixIn}amix=inputs=${audioTracks.length}:duration=first[aout]`)

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '0:v', '-map', '[aout]',
    ...videoOpts,
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    outputPath,
  )
  return args
}

module.exports = { startFFmpeg, cancelExport }
