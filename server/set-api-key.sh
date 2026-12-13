#!/usr/bin/env bash
# Store an API key on the Pi so the app can read scorecard photos.
#   Free:  a Google Gemini key from https://aistudio.google.com/apikey (starts with AIza)
#   Paid:  an Anthropic key (starts with sk-ant-)
# The key stays in ~/.config/golf-swing-coach.env (only your user can read it)
# and is never sent to your phone or computer.
#   bash ~/Golf-Swing-App/server/set-api-key.sh
set -euo pipefail
ENV_FILE="$HOME/.config/golf-swing-coach.env"
[ -f "$ENV_FILE" ] || { echo "Run install-homepi.sh first."; exit 1; }
read -r -s -p "Paste your Gemini (or Anthropic) API key (it won't show) and press Enter: " KEY; echo
case "$KEY" in
  AIza*) NAME=GEMINI_API_KEY ;;
  sk-ant-*) NAME=ANTHROPIC_API_KEY ;;
  *) echo "That doesn't look like a Gemini key (AIza...) or an Anthropic key (sk-ant-...)."; exit 1 ;;
esac
TMP=$(mktemp "$ENV_FILE.XXXX"); chmod 600 "$TMP"
grep -v -e '^GEMINI_API_KEY=' -e '^ANTHROPIC_API_KEY=' "$ENV_FILE" > "$TMP" || true
echo "$NAME=$KEY" >> "$TMP"
mv "$TMP" "$ENV_FILE"; chmod 600 "$ENV_FILE"
sudo systemctl restart golf-swing-coach
echo "Saved. Scorecard reading is on."
