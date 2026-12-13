#!/usr/bin/env bash
# Free, private scorecard reading on the Pi: runs Ollama in Docker with a small
# vision model (about 3 GB download). Re-run any time; it only updates.
#   bash ~/Golf-Swing-App/server/setup-local-reader.sh
# Remove it again with:  docker rm -f ollama && docker volume rm ollama   (or delete the models folder below)
set -euo pipefail
MODEL="${GSC_OLLAMA_MODEL:-qwen2.5vl:3b}"
if [ -d /mnt/storage ]; then MODELS=/mnt/storage/ollama; else MODELS="$HOME/ollama"; fi
command -v docker >/dev/null || { echo "Docker is needed (it is already used for your other apps)."; exit 1; }
mkdir -p "$MODELS" 2>/dev/null || { sudo mkdir -p "$MODELS"; sudo chown "$USER": "$MODELS"; }
if ! docker ps -a --format '{{.Names}}' | grep -qx ollama; then
  # localhost only, capped at 4 GB RAM and 3 CPUs so your other apps keep running
  docker run -d --name ollama --restart unless-stopped \
    -p 127.0.0.1:11434:11434 -v "$MODELS":/root/.ollama \
    -e OLLAMA_MAX_LOADED_MODELS=1 -e OLLAMA_NUM_PARALLEL=1 \
    --memory 4g --cpus 3 ollama/ollama
else
  docker start ollama >/dev/null
fi
for i in $(seq 30); do curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null && break; sleep 2; done
echo "Downloading the scorecard model ($MODEL, about 3 GB)…"
docker exec ollama ollama pull "$MODEL"
echo "Done. Scorecard reading is on (free, stays in your home)."
