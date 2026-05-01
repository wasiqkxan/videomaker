"""
ai_pipeline.py — SnapReel AI Avatar v2 orchestrator.

Reads a JSON config from --config arg (or stdin), runs:
  1. TTS          (edge-tts)             → voice.mp3 converted to voice.wav
  2. Lip sync     (Wav2Lip OR SadTalker) → synced.mp4
  3. Captions     (Whisper)              → captions.srt

Config keys:
  scriptText      str   — text to speak
  avatarVideoPath str   — source video path
  voice           str   — edge-tts voice shortname (e.g. "en-US-JennyNeural")
  motionEngine    str   — "wav2lip" (default) or "sadtalker"
  motionStyle     str   — "subtle" | "moderate" (default) | "expressive"
  language        str   — BCP-47 locale for Whisper (e.g. "en"); null = auto-detect
  whisperModel    str   — Whisper model size: "base" (default)
  outputDir       str   — directory to write outputs to

Progress JSON lines on stdout:
  {"step": "tts",       "pct": 10, "msg": "..."}
  {"step": "lipsync",   "pct": 40, "msg": "..."}   (Wav2Lip path)
  {"step": "sadtalker", "pct": 40, "msg": "..."}   (SadTalker path)
  {"step": "captions",  "pct": 85, "msg": "..."}
  {"step": "done",      "pct": 100, "outputVideo": "...", "outputSRT": "..."}
  {"step": "error",     "error": "..."}
"""

import sys
import os
import json
import tempfile

import tts as TTS
import lipsync as LipSync
import sadtalker as SadTalker
import captions as Captions
import bg_remove as BgRemove


def _progress(step, pct, msg, **extra):
    data = {'step': step, 'pct': pct, 'msg': msg, **extra}
    print(json.dumps(data), flush=True)


def run(config):
    script_text    = config['scriptText']
    avatar_video   = config['avatarVideoPath']
    voice          = config.get('voice',        'en-US-JennyNeural')
    motion_engine  = config.get('motionEngine', 'wav2lip')
    motion_style   = config.get('motionStyle',  'moderate')
    language       = config.get('language',     None)
    whisper_model  = config.get('whisperModel', 'base')
    remove_bg      = config.get('removeBg',     False)
    bg_mode        = config.get('bgMode',       'transparent')
    bg_fill_color  = config.get('bgFillColor',  '#00ff00')
    out_dir        = config.get('outputDir') or tempfile.mkdtemp(prefix='snapreel_avatar_')

    os.makedirs(out_dir, exist_ok=True)

    voice_wav    = os.path.join(out_dir, 'voice.wav')
    synced_mp4   = os.path.join(out_dir, 'synced.mp4')
    captions_srt = os.path.join(out_dir, 'captions.srt')

    # ── Step 1: TTS ─────────────────────────────────────────────────────────
    _progress('tts', 5, 'Generating voice from script…')
    try:
        TTS.generate(script_text, voice, voice_wav)
    except Exception as e:
        _progress('error', 0, str(e), error=str(e))
        sys.exit(1)
    _progress('tts', 30, 'Voice generated.')

    # ── Step 2: Lip sync ─────────────────────────────────────────────────────
    if motion_engine == 'sadtalker':
        _progress('sadtalker', 35, f'Generating head motion with SadTalker ({motion_style})…')
        try:
            SadTalker.run(avatar_video, voice_wav, synced_mp4, motion_style)
        except Exception as e:
            _progress('error', 0, str(e), error=str(e))
            sys.exit(1)
        _progress('sadtalker', 80, 'Head-motion animation complete.')
    else:
        _progress('lipsync', 35, f'Syncing lips with Wav2Lip ({motion_style})…')
        try:
            LipSync.run(avatar_video, voice_wav, synced_mp4, motion_style)
        except Exception as e:
            _progress('error', 0, str(e), error=str(e))
            sys.exit(1)
        _progress('lipsync', 80, 'Lip sync complete.')

    # ── Step 3: Captions ─────────────────────────────────────────────────────
    _progress('captions', 83, 'Extracting captions with Whisper…')
    try:
        Captions.transcribe(voice_wav, captions_srt, whisper_model, language)
    except Exception as e:
        _progress('error', 0, str(e), error=str(e))
        sys.exit(1)
    _progress('captions', 98, 'Captions extracted.')

    # ── Step 4 (optional): Background removal ────────────────────────────────
    if remove_bg:
        _progress('bgremove', 83, 'Removing background from avatar output…')
        bgr_out_dir  = os.path.join(out_dir, 'bgr')
        bgr_result   = [None]
        bgr_error    = [None]

        def _bgr_intercept(data):
            step = data.get('step')
            pct  = data.get('pct', 0)
            msg  = data.get('msg', '')
            if step == 'done':
                bgr_result[0] = data.get('outputPath')
                _progress('bgremove', 99, 'Background removal complete.')
            elif step == 'error':
                bgr_error[0] = data.get('error', msg)
            else:
                remapped = 83 + int(pct * 0.16)
                _progress('bgremove', remapped, msg)

        BgRemove._progress_override = _bgr_intercept
        try:
            BgRemove.run({
                'inputPath': synced_mp4,
                'mode':      bg_mode,
                'fillColor': bg_fill_color,
                'outputDir': bgr_out_dir,
            })
        except Exception as e:
            _progress('error', 0, str(e), error=str(e))
            sys.exit(1)
        finally:
            BgRemove._progress_override = None

        if bgr_error[0]:
            _progress('error', 0, bgr_error[0], error=bgr_error[0])
            sys.exit(1)
        if bgr_result[0]:
            synced_mp4 = bgr_result[0]

    # ── Done ─────────────────────────────────────────────────────────────────
    _progress('done', 100, 'Done!', outputVideo=synced_mp4, outputSRT=captions_srt)


if __name__ == '__main__':
    if '--config' in sys.argv:
        idx    = sys.argv.index('--config')
        config = json.loads(sys.argv[idx + 1])
    else:
        config = json.loads(sys.stdin.read())

    run(config)
