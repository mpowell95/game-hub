#!/usr/bin/env bash
# Ask Gemini to watch a video.  bash run.sh <YouTube URL or file> "<question>" [--start M:SS --end M:SS]
# The real key is a network secret on the cloud environment: the proxy puts it in the request, so the
# value below is only a placeholder. A real GEMINI_API_KEY in the environment is used if there is one.
set -euo pipefail
FILES_ALLOWED=1   # 1 = local recordings may go to Google (free key); 0 = public YouTube links only
[ $# -ge 2 ] || { echo 'usage: run.sh <YouTube URL or file> "<question>" [--start M:SS --end M:SS]' >&2; exit 2; }
src="$1"; question="$2"; shift 2
if [ "$FILES_ALLOWED" != 1 ] && ! [[ "$src" =~ ^https?://((www\.|m\.)?youtube\.com|youtu\.be)/ ]]; then
  echo "REFUSED: only public YouTube links go to Gemini from this repository (free key: Google may use and review what is sent)." >&2
  exit 3
fi
export GEMINI_API_KEY="${GEMINI_API_KEY:-placeholder-replaced-by-proxy}"
export WATCH_GEMINI_MODEL="${WATCH_GEMINI_MODEL:-gemini-3.8-flash}"
exec python3 "$(dirname "${BASH_SOURCE[0]}")/scripts/watch.py" "$src" --engine gemini --question "$question" "$@"
