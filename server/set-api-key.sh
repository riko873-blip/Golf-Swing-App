#!/usr/bin/env bash
# Optional, paid: store an Anthropic API key so scorecard photos are read by
# Claude instead of the free local reader (setup-local-reader.sh).
# The key stays in ~/.config/golf-swing-coach.env (only your user can read it)
# and is never sent to your phone or computer.
#   bash ~/Golf-Swing-App/server/set-api-key.sh
set -euo pipefail
ENV_FILE="$HOME/.config/golf-swing-coach.env"
[ -f "$ENV_FILE" ] || { echo "Run install-homepi.sh first."; exit 1; }
read -r -s -p "Paste your Anthropic API key (it won't show) and press Enter: " KEY; echo
case "$KEY" in
  sk-ant-*) NAME=ANTHROPIC_API_KEY ;;
  *) echo "That doesn't look like an Anthropic key (sk-ant-...)."; exit 1 ;;
esac
TMP=$(mktemp "$ENV_FILE.XXXX"); chmod 600 "$TMP"
grep -v -e '^GEMINI_API_KEY=' -e '^ANTHROPIC_API_KEY=' "$ENV_FILE" > "$TMP" || true
echo "$NAME=$KEY" >> "$TMP"
mv "$TMP" "$ENV_FILE"; chmod 600 "$ENV_FILE"
sudo systemctl restart golf-swing-coach
echo "Saved. Scorecard reading is on."
