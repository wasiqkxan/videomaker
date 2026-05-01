"""
captions.py — Generate SRT captions from audio using OpenAI Whisper (local).
Outputs: SRT file at the given path.
"""

import sys
import os
import json
import whisper

def transcribe(audio_path, output_srt, model_name='base', language=None):
    model = whisper.load_model(model_name)
    opts  = {'word_timestamps': False, 'verbose': False}
    if language:
        opts['language'] = language

    result = model.transcribe(audio_path, **opts)
    segments = result.get('segments', [])

    with open(output_srt, 'w', encoding='utf-8') as f:
        for i, seg in enumerate(segments, 1):
            start = _fmt_time(seg['start'])
            end   = _fmt_time(seg['end'])
            text  = seg['text'].strip()
            f.write(f'{i}\n{start} --> {end}\n{text}\n\n')

    return segments

def _fmt_time(t):
    h  = int(t // 3600)
    m  = int((t % 3600) // 60)
    s  = int(t % 60)
    ms = int((t % 1) * 1000)
    return f'{h:02}:{m:02}:{s:02},{ms:03}'

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print(json.dumps({'error': 'Usage: captions.py <audio_path> <output_srt> [model] [lang]'}))
        sys.exit(1)

    audio_path = sys.argv[1]
    output_srt = sys.argv[2]
    model_name = sys.argv[3] if len(sys.argv) > 3 else 'base'
    language   = sys.argv[4] if len(sys.argv) > 4 else None

    segments = transcribe(audio_path, output_srt, model_name, language)
    print(json.dumps({'ok': True, 'srt': output_srt, 'segments': len(segments)}))
