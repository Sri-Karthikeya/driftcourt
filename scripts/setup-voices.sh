#!/usr/bin/env bash
# One-time setup: installs Piper and downloads one voice per agent.
set -euo pipefail
dir="${DRIFTCOURT_VOICE_DIR:-$HOME/.driftcourt/voices}"
venv="$HOME/.driftcourt/piper-venv"
python3 -m venv "$venv"
"$venv/bin/pip" install piper-tts
mkdir -p "$dir"
"$venv/bin/python" -m piper.download_voices en_US-amy-medium en_GB-alan-medium en_US-ryan-high --data-dir "$dir"
echo "Done. Now run: export PATH=\"$venv/bin:\$PATH\""
