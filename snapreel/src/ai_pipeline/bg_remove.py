"""
bg_remove.py — AI background removal for images and videos.

Uses rembg (ONNX U2Net model — local, free, no API key).

Config keys (JSON via --config or stdin):
  inputPath   str   — source image or video path
  mode        str   — "transparent" (WebM VP9 alpha) | "color" (solid fill MP4/PNG)
  fillColor   str   — hex color for 'color' mode (e.g. "#00ff00")
  ffmpegPath  str   — path to ffmpeg binary (passed from Electron)
  outputDir   str   — directory to write outputs to

Progress JSON lines on stdout:
  {"step": "extract",    "pct": 5,  "msg": "..."}
  {"step": "removing",   "pct": 50, "msg": "..."}
  {"step": "assembling", "pct": 87, "msg": "..."}
  {"step": "done",       "pct": 100, "outputPath": "...", "isVideo": true/false}
  {"step": "error",      "error": "..."}
"""

import sys
import os
import json
import re
import io
import shutil
import subprocess
import tempfile


# When set by a caller (e.g. ai_pipeline.py running bg removal inline), this
# callable receives the raw progress dict instead of printing to stdout.
_progress_override = None


def _progress(step, pct, msg, **extra):
    data = {'step': step, 'pct': pct, 'msg': msg, **extra}
    if _progress_override is not None:
        _progress_override(data)
    else:
        print(json.dumps(data), flush=True)


def _hex_to_rgba(hex_color):
    hex_color = hex_color.lstrip('#')
    if len(hex_color) == 3:
        hex_color = ''.join(c * 2 for c in hex_color)
    return (int(hex_color[0:2], 16), int(hex_color[2:4], 16), int(hex_color[4:6], 16), 255)


def run(config):
    try:
        from rembg import remove, new_session
        from PIL import Image
    except ImportError as e:
        _progress('error', 0, str(e), error=f'Missing dependency: {e}. Run the setup script first.')
        sys.exit(1)

    input_path  = config['inputPath']
    mode        = config.get('mode', 'transparent')
    fill_color  = config.get('fillColor', '#000000')
    ffmpeg_bin  = config.get('ffmpegPath') or 'ffmpeg'
    output_dir  = config.get('outputDir') or tempfile.mkdtemp(prefix='snapreel_bgr_')

    os.makedirs(output_dir, exist_ok=True)

    if not os.path.isfile(input_path):
        _progress('error', 0, f'File not found: {input_path}', error=f'File not found: {input_path}')
        sys.exit(1)

    VIDEO_EXTS = ('.mp4', '.mov', '.webm', '.avi', '.mkv', '.m4v')
    is_video = os.path.splitext(input_path)[1].lower() in VIDEO_EXTS

    if is_video:
        return _process_video(input_path, output_dir, mode, fill_color, ffmpeg_bin, remove, new_session, Image)
    else:
        return _process_image(input_path, output_dir, mode, fill_color, remove, Image)


def _process_image(input_path, output_dir, mode, fill_color, remove_fn, Image):
    _progress('removing', 10, 'Removing background…')
    try:
        with open(input_path, 'rb') as f:
            input_data = f.read()
        output_data = remove_fn(input_data)
    except Exception as e:
        _progress('error', 0, str(e), error=str(e))
        sys.exit(1)

    out_path = os.path.join(output_dir, 'result.png')

    if mode == 'transparent':
        with open(out_path, 'wb') as f:
            f.write(output_data)
    else:
        try:
            img = Image.open(io.BytesIO(output_data)).convert('RGBA')
            bg  = Image.new('RGBA', img.size, _hex_to_rgba(fill_color))
            bg.paste(img, mask=img.split()[3])
            bg.convert('RGB').save(out_path, 'PNG')
        except Exception as e:
            _progress('error', 0, str(e), error=str(e))
            sys.exit(1)

    _progress('done', 100, 'Done!', outputPath=out_path, isVideo=False)
    return out_path


def _process_video(input_path, output_dir, mode, fill_color, ffmpeg_bin, remove_fn, new_session_fn, Image):
    frames_in  = os.path.join(output_dir, 'frames_in')
    frames_out = os.path.join(output_dir, 'frames_out')
    os.makedirs(frames_in,  exist_ok=True)
    os.makedirs(frames_out, exist_ok=True)

    # Probe for FPS
    probe = subprocess.run([ffmpeg_bin, '-i', input_path], capture_output=True, text=True)
    probe_text = probe.stderr
    fps_m = re.search(r'(\d+(?:\.\d+)?)\s*(?:tbr|fps)', probe_text)
    fps   = float(fps_m.group(1)) if fps_m else 25.0

    _progress('extract', 5, f'Extracting frames (fps={fps:.2f})…')

    extract = subprocess.run(
        [ffmpeg_bin, '-i', input_path, '-vf', f'fps={fps}', '-vsync', 'vfr',
         os.path.join(frames_in, '%06d.png'), '-y', '-loglevel', 'quiet'],
        capture_output=True
    )
    if extract.returncode != 0:
        _progress('error', 0, 'Frame extraction failed', error=extract.stderr.decode()[-1000:])
        sys.exit(1)

    frame_files = sorted(f for f in os.listdir(frames_in) if f.endswith('.png'))
    n = len(frame_files)
    if not n:
        _progress('error', 0, 'No frames extracted', error='FFmpeg produced no frames.')
        sys.exit(1)

    _progress('removing', 10, f'Removing background from {n} frames…')

    try:
        session = new_session_fn()
    except Exception as e:
        _progress('error', 0, str(e), error=str(e))
        sys.exit(1)

    rgba = _hex_to_rgba(fill_color)

    for i, fname in enumerate(frame_files):
        in_path  = os.path.join(frames_in,  fname)
        out_path = os.path.join(frames_out, fname)
        try:
            with open(in_path, 'rb') as f:
                data = f.read()
            result_data = remove_fn(data, session=session)

            if mode == 'transparent':
                with open(out_path, 'wb') as f:
                    f.write(result_data)
            else:
                img = Image.open(io.BytesIO(result_data)).convert('RGBA')
                bg  = Image.new('RGBA', img.size, rgba)
                bg.paste(img, mask=img.split()[3])
                bg.convert('RGB').save(out_path, 'PNG')
        except Exception as e:
            _progress('error', 0, str(e), error=str(e))
            sys.exit(1)

        if i % 5 == 0 or i == n - 1:
            pct = 10 + int((i + 1) / n * 75)
            _progress('removing', pct, f'Processing frame {i + 1} / {n}…')

    shutil.rmtree(frames_in, ignore_errors=True)

    _progress('assembling', 87, 'Assembling video…')

    if mode == 'transparent':
        out_video = os.path.join(output_dir, 'result.webm')
        enc = subprocess.run(
            [ffmpeg_bin,
             '-framerate', str(fps),
             '-i', os.path.join(frames_out, '%06d.png'),
             '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p',
             '-b:v', '0', '-crf', '30', '-auto-alt-ref', '0',
             '-y', out_video, '-loglevel', 'quiet'],
            capture_output=True
        )
    else:
        out_video = os.path.join(output_dir, 'result.mp4')
        enc = subprocess.run(
            [ffmpeg_bin,
             '-framerate', str(fps),
             '-i', os.path.join(frames_out, '%06d.png'),
             '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18',
             '-y', out_video, '-loglevel', 'quiet'],
            capture_output=True
        )

    shutil.rmtree(frames_out, ignore_errors=True)

    if enc.returncode != 0:
        _progress('error', 0, 'Video assembly failed', error=enc.stderr.decode()[-1000:])
        sys.exit(1)

    _progress('done', 100, 'Done!', outputPath=out_video, isVideo=True)
    return out_video


if __name__ == '__main__':
    if '--config' in sys.argv:
        idx    = sys.argv.index('--config')
        config = json.loads(sys.argv[idx + 1])
    else:
        config = json.loads(sys.stdin.read())
    run(config)
