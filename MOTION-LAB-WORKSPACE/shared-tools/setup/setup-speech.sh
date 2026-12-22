#!/usr/bin/env bash
# Local voice and word timing with open models. About 6 GB of packages and 5 GB of models.
# Needs huggingface.co and its file host (us.aws.cdn.hf.co or cdn-lfs.huggingface.co) the first time.
set -euo pipefail
py="$(command -v python3.13 || command -v python3.12 || true)"
[ -n "$py" ] || { echo "Python 3.12 or 3.13 is required"; exit 1; }
venv="$HOME/.motion-lab/speech-venv"
[ -d "$venv" ] || "$py" -m venv "$venv"
"$venv/bin/pip" install --quiet torch torchaudio qwen-tts==0.1.1 faster-whisper==1.2.1
echo "Ready. Check it with: npx motion-lab providers"
