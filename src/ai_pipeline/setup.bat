@echo off
REM SnapReel AI Avatar v2 — one-time setup script (Windows)
REM Installs: Wav2Lip (lip-sync) + SadTalker (head motion) + Python deps
REM Requires: Python 3.9+, pip, git, ffmpeg

SET SCRIPT_DIR=%~dp0
SET VENV_DIR=%SCRIPT_DIR%venv

echo === SnapReel AI Avatar v2 Setup ===

REM ── 1. Python venv ────────────────────────────────────────────────────────
IF NOT EXIST "%VENV_DIR%" (
  echo [1/5] Creating Python virtual environment...
  python -m venv "%VENV_DIR%"
)
CALL "%VENV_DIR%\Scripts\activate.bat"

REM ── 2. Python dependencies ───────────────────────────────────────────────
echo [2/5] Installing Python dependencies...
pip install --upgrade pip -q
pip install -r "%SCRIPT_DIR%requirements.txt" -q

REM ── 3. Wav2Lip ───────────────────────────────────────────────────────────
echo [3/5] Setting up Wav2Lip...
SET WAV2LIP_DIR=%SCRIPT_DIR%Wav2Lip
IF NOT EXIST "%WAV2LIP_DIR%" (
  git clone --depth 1 https://github.com/Rudrabha/Wav2Lip.git "%WAV2LIP_DIR%"
  pip install -r "%WAV2LIP_DIR%\requirements.txt" -q
)

REM ── 4. SadTalker ─────────────────────────────────────────────────────────
echo [4/5] Setting up SadTalker...
SET SADTALKER_DIR=%SCRIPT_DIR%SadTalker
IF NOT EXIST "%SADTALKER_DIR%" (
  git clone --depth 1 https://github.com/OpenTalker/SadTalker.git "%SADTALKER_DIR%"
  pip install -r "%SADTALKER_DIR%\requirements.txt" -q
)

SET SADTALKER_CKPT=%SADTALKER_DIR%\checkpoints
IF NOT EXIST "%SADTALKER_CKPT%" (
  mkdir "%SADTALKER_CKPT%"
  pip install huggingface_hub -q
  python -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='vinthony/SadTalker', local_dir='%SADTALKER_CKPT%', ignore_patterns=['*.gitattributes'])"
)

REM ── 5. Done ──────────────────────────────────────────────────────────────
echo [5/5] Setup complete. Restart SnapReel to use AI Talking Avatar v2.
pause
