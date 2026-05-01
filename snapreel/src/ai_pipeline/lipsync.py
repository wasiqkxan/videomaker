"""
lipsync.py — Lip-sync avatar video to generated audio using Wav2Lip.
Outputs: MP4 file at the given path.

Wav2Lip must be cloned in the same directory as this file (./Wav2Lip/).
Checkpoint: ./Wav2Lip/checkpoints/wav2lip_gan.pth
"""

import sys
import os
import json
import subprocess

SCRIPT_DIR   = os.path.dirname(os.path.abspath(__file__))
WAV2LIP_DIR  = os.path.join(SCRIPT_DIR, 'Wav2Lip')
CHECKPOINT   = os.path.join(WAV2LIP_DIR, 'checkpoints', 'wav2lip_gan.pth')
INFERENCE_PY = os.path.join(WAV2LIP_DIR, 'inference.py')

def check_ready():
    if not os.path.isdir(WAV2LIP_DIR):
        return False, 'Wav2Lip not found. Run setup.sh first.'
    if not os.path.isfile(CHECKPOINT):
        return False, f'Checkpoint not found: {CHECKPOINT}. Run setup.sh first.'
    if not os.path.isfile(INFERENCE_PY):
        return False, f'inference.py not found in Wav2Lip directory.'
    return True, None

# Pad and smooth settings per motion style
_STYLE_PARAMS = {
    'subtle':     {'pads': ['0', '5',  '0', '0'], 'nosmooth': False},
    'moderate':   {'pads': ['0', '10', '0', '0'], 'nosmooth': True },
    'expressive': {'pads': ['0', '15', '0', '0'], 'nosmooth': True },
}

def run(avatar_video, audio_wav, output_mp4, motion_style='moderate'):
    ok, err = check_ready()
    if not ok:
        raise RuntimeError(err)

    params = _STYLE_PARAMS.get(motion_style, _STYLE_PARAMS['moderate'])

    cmd = [
        sys.executable, INFERENCE_PY,
        '--checkpoint_path', CHECKPOINT,
        '--face', avatar_video,
        '--audio', audio_wav,
        '--outfile', output_mp4,
        '--pads', *params['pads'],
    ]
    if params['nosmooth']:
        cmd.append('--nosmooth')

    result = subprocess.run(cmd, capture_output=True, cwd=WAV2LIP_DIR)
    if result.returncode != 0:
        raise RuntimeError(f'Wav2Lip failed: {result.stderr.decode()[-2000:]}')

    if not os.path.exists(output_mp4):
        raise RuntimeError('Wav2Lip completed but output file not found.')

if __name__ == '__main__':
    if sys.argv[1] == 'check':
        ok, err = check_ready()
        print(json.dumps({'ready': ok, 'error': err}))
    elif sys.argv[1] == 'run':
        _, _, avatar_video, audio_wav, output_mp4 = sys.argv[:5]
        motion_style = sys.argv[5] if len(sys.argv) > 5 else 'moderate'
        run(avatar_video, audio_wav, output_mp4, motion_style)
        print(json.dumps({'ok': True, 'path': output_mp4}))
    else:
        print(json.dumps({'error': 'Unknown command'}), file=sys.stderr)
        sys.exit(1)
