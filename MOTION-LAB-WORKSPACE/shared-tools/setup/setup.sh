#!/usr/bin/env bash
# Prepares this computer: core dependencies and, if Blender is absent, the official bpy module.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
node -e 'if (+process.versions.node.split(".")[0] < 20) { console.error("Node 20 or newer is required"); process.exit(1) }'
command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null || { echo "FFmpeg is missing (macOS: brew install ffmpeg, Ubuntu: apt install ffmpeg)"; exit 1; }
(cd "$here/motion-lab-core" && npm install --no-audit --no-fund && npm run build)
if ! node --input-type=module -e "import {findBlender} from '$here/motion-lab-core/dist/node.js'; process.exit(findBlender()?0:1)"; then
  py="$(command -v python3.13 || true)"
  if [ -z "$py" ]; then
    echo "Blender was not found. Install Blender 5, or Python 3.13 and run this again."
  else
    "$py" -m venv "$HOME/.motion-lab/blender-venv"
    "$HOME/.motion-lab/blender-venv/bin/pip" install --quiet bpy==5.3.1
  fi
fi
node "$here/shared-tools/validation/doctor.mjs"
