"""
sadtalker.py — Head-motion avatar generation using SadTalker.
SadTalker: https://github.com/OpenTalker/SadTalker

Accepts a source video (extracts first frame) + driven audio,
outputs an animated MP4 with natural lip sync and head motion.

SadTalker must be cloned in ./SadTalker/ with checkpoints downloaded.
Run setup.sh to install automatically.
"""

import sys
import os
import json
import glob
import shutil
import subprocess

SCRIPT_DIR     = os.path.dirname(os.path.abspath(__file__))
SADTALKER_DIR  = os.path.join(SCRIPT_DIR, 'SadTalker')
CHECKPOINT_DIR = os.path.join(SADTALKER_DIR, 'checkpoints')
INFERENCE_PY   = os.path.join(SADTALKER_DIR, 'inference.py')

# expression_scale: controls mouth + expression intensity
# still: minimal head translation (locks head position)
# pose_style: 0 = neutral, higher values = more varied head angles
_MOTION_PRESETS = {
    'subtle':     {'expression_scale': 0.5, 'still': True,  'pose_style': 0},
    'moderate':   {'expression_scale': 1.0, 'still': False, 'pose_style': 0},
    'expressive': {'expression_scale': 1.5, 'still': False, 'pose_style': 2},
}


def check_ready():
    if not os.path.isdir(SADTALKER_DIR):
        return False, 'SadTalker not found. Run setup.sh first.'
    if not os.path.isdir(CHECKPOINT_DIR):
        return False, f'SadTalker checkpoints directory not found: {CHECKPOINT_DIR}'
    if not os.path.isfile(INFERENCE_PY):
        return False, f'SadTalker inference.py not found: {INFERENCE_PY}'
    return True, None


def run(source_video, audio_wav, output_mp4, motion_style='moderate'):
    ok, err = check_ready()
    if not ok:
        raise RuntimeError(err)

    params     = _MOTION_PRESETS.get(motion_style, _MOTION_PRESETS['moderate'])
    out_dir    = os.path.dirname(output_mp4)
    result_dir = os.path.join(out_dir, 'sadtalker_out')
    os.makedirs(result_dir, exist_ok=True)

    # Extract first frame from source video to use as the driving image
    source_image = os.path.join(out_dir, 'source_frame.png')
    frame_cmd = [
        'ffmpeg', '-y', '-i', source_video,
        '-frames:v', '1', '-q:v', '2',
        source_image,
    ]
    frame_result = subprocess.run(frame_cmd, capture_output=True)
    if frame_result.returncode != 0:
        raise RuntimeError(
            f'Failed to extract source frame: {frame_result.stderr.decode()[-500:]}'
        )

    cmd = [
        sys.executable, INFERENCE_PY,
        '--driven_audio',     audio_wav,
        '--source_image',     source_image,
        '--checkpoint_dir',   CHECKPOINT_DIR,
        '--result_dir',       result_dir,
        '--expression_scale', str(params['expression_scale']),
        '--pose_style',       str(params['pose_style']),
        '--preprocess',       'crop',
    ]
    if params.get('still'):
        cmd.append('--still')

    result = subprocess.run(cmd, capture_output=True, cwd=SADTALKER_DIR)
    if result.returncode != 0:
        raise RuntimeError(f'SadTalker failed:\n{result.stderr.decode()[-2000:]}')

    # SadTalker names output dynamically — grab the newest MP4 in result_dir
    outputs = sorted(
        glob.glob(os.path.join(result_dir, '**', '*.mp4'), recursive=True),
        key=os.path.getmtime,
        reverse=True,
    )
    if not outputs:
        raise RuntimeError('SadTalker completed but no output MP4 found.')

    shutil.move(outputs[0], output_mp4)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'check':
        ok, err = check_ready()
        print(json.dumps({'ready': ok, 'error': err}))
    elif cmd == 'run':
        _, _, source_video, audio_wav, output_mp4 = sys.argv[:5]
        motion_style = sys.argv[5] if len(sys.argv) > 5 else 'moderate'
        run(source_video, audio_wav, output_mp4, motion_style)
        print(json.dumps({'ok': True, 'path': output_mp4}))
    else:
        print(json.dumps({'error': 'Unknown command'}), file=sys.stderr)
        sys.exit(1)
