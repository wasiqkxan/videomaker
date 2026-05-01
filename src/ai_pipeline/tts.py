"""
tts.py — Text-to-speech using Microsoft Edge TTS (free, no API key).
Outputs: WAV file at the given path.
"""

import asyncio
import sys
import os
import json
import tempfile
import edge_tts

async def _generate(text, voice, output_wav):
    communicate = edge_tts.Communicate(text, voice)
    # edge-tts outputs MP3; we rename to .mp3 then let ffmpeg convert if needed
    mp3_path = output_wav.replace('.wav', '.mp3')
    await communicate.save(mp3_path)

    # Convert to WAV using ffmpeg for Wav2Lip compatibility
    import subprocess
    ffmpeg_cmd = ['ffmpeg', '-y', '-i', mp3_path, '-ar', '16000', '-ac', '1', output_wav]
    result = subprocess.run(ffmpeg_cmd, capture_output=True)
    os.remove(mp3_path)

    if result.returncode != 0:
        raise RuntimeError(f'ffmpeg wav conversion failed: {result.stderr.decode()}')

def generate(text, voice, output_wav):
    asyncio.run(_generate(text, voice, output_wav))

async def list_voices():
    voices = await edge_tts.list_voices()
    return [
        {'name': v['Name'], 'shortName': v['ShortName'], 'locale': v['Locale'], 'gender': v['Gender']}
        for v in voices
    ]

if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'list':
        voices = asyncio.run(list_voices())
        print(json.dumps(voices))
    elif cmd == 'generate':
        _, _, text, voice, output_wav = sys.argv
        generate(text, voice, output_wav)
        print(json.dumps({'ok': True, 'path': output_wav}))
    elif cmd == 'preview':
        # Usage: tts.py preview <text> <voice> <output_mp3>
        _, _, text, voice, output_mp3 = sys.argv
        async def _gen_preview():
            comm = edge_tts.Communicate(text, voice)
            await comm.save(output_mp3)
        asyncio.run(_gen_preview())
        print(json.dumps({'ok': True, 'path': output_mp3}))
    else:
        print(json.dumps({'error': 'Unknown command'}), file=sys.stderr)
        sys.exit(1)
