#!/usr/bin/env bash
# SnapReel AI Avatar v2 — one-time setup script
# Installs: Wav2Lip (lip-sync) + SadTalker (head motion) + Python deps
# Requires: Python 3.9+, pip, git, ffmpeg

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="$SCRIPT_DIR/venv"

echo "=== SnapReel AI Avatar v2 Setup ==="

# ── 1. Python venv ────────────────────────────────────────────────────────────
if [ ! -d "$VENV_DIR" ]; then
  echo "[1/5] Creating Python virtual environment..."
  python3 -m venv "$VENV_DIR"
fi
source "$VENV_DIR/bin/activate"

# ── 2. Python dependencies ────────────────────────────────────────────────────
echo "[2/5] Installing Python dependencies..."
pip install --upgrade pip -q
pip install -r "$SCRIPT_DIR/requirements.txt" -q

# ── 3. Wav2Lip ────────────────────────────────────────────────────────────────
echo "[3/5] Setting up Wav2Lip (lip-sync engine)..."
WAV2LIP_DIR="$SCRIPT_DIR/Wav2Lip"
if [ ! -d "$WAV2LIP_DIR" ]; then
  git clone --depth 1 https://github.com/Rudrabha/Wav2Lip.git "$WAV2LIP_DIR"
  pip install -r "$WAV2LIP_DIR/requirements.txt" -q 2>/dev/null || true
fi

CKPT="$WAV2LIP_DIR/checkpoints/wav2lip_gan.pth"
if [ ! -f "$CKPT" ]; then
  mkdir -p "$WAV2LIP_DIR/checkpoints"
  echo "  Downloading Wav2Lip GAN checkpoint (~435MB)..."
  if command -v gdown &>/dev/null; then
    gdown --id 1jS0FXJiC1uI5KtO3sCnFLFRHiwmyexZZ -O "$CKPT"
  else
    curl -L "https://github.com/Rudrabha/Wav2Lip/releases/download/v1.0/wav2lip_gan.pth" \
      -o "$CKPT" 2>/dev/null || \
    echo "  WARN: Could not auto-download Wav2Lip checkpoint. Download manually to: $CKPT"
  fi
fi

# ── 4. SadTalker ──────────────────────────────────────────────────────────────
echo "[4/5] Setting up SadTalker (head motion engine)..."
SADTALKER_DIR="$SCRIPT_DIR/SadTalker"
if [ ! -d "$SADTALKER_DIR" ]; then
  git clone --depth 1 https://github.com/OpenTalker/SadTalker.git "$SADTALKER_DIR"
  pip install -r "$SADTALKER_DIR/requirements.txt" -q 2>/dev/null || true
fi

SADTALKER_CKPT_DIR="$SADTALKER_DIR/checkpoints"
if [ ! -d "$SADTALKER_CKPT_DIR" ] || [ -z "$(ls -A "$SADTALKER_CKPT_DIR" 2>/dev/null)" ]; then
  mkdir -p "$SADTALKER_CKPT_DIR"
  echo "  Downloading SadTalker checkpoints (~500MB)..."
  # SadTalker provides a download script
  if [ -f "$SADTALKER_DIR/scripts/download_models.sh" ]; then
    bash "$SADTALKER_DIR/scripts/download_models.sh" 2>/dev/null || true
  else
    # Fallback: download from HuggingFace
    pip install huggingface_hub -q
    python3 -c "
from huggingface_hub import snapshot_download
snapshot_download(
  repo_id='vinthony/SadTalker',
  local_dir='$SADTALKER_CKPT_DIR',
  ignore_patterns=['*.gitattributes']
)
print('SadTalker checkpoints downloaded.')
" 2>/dev/null || echo "  WARN: Could not auto-download SadTalker checkpoints."
  fi
fi

# ── 5. Done ───────────────────────────────────────────────────────────────────
echo "[5/5] Setup complete."
echo ""
echo "  Wav2Lip:   $WAV2LIP_DIR"
echo "  SadTalker: $SADTALKER_DIR"
echo "  Venv:      $VENV_DIR"
echo ""
echo "Restart SnapReel to use AI Talking Avatar v2."
