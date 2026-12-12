#!/usr/bin/env bash
# Golf Swing Coach: install or update the home server on a Raspberry Pi.
# Run it from anywhere on the Pi:
#   bash <(curl -fsSL https://raw.githubusercontent.com/riko873-blip/Golf-Swing-App/main/server/install-homepi.sh)
# Re-run it any time to update the app to the latest version.
set -euo pipefail

REPO_URL="https://github.com/riko873-blip/Golf-Swing-App.git"
APP_DIR="$HOME/Golf-Swing-App"
# Keep swings on the RAID if there is one, otherwise in the home folder.
if [ -d /mnt/storage ]; then DATA_DIR="${GSC_DATA_DIR:-/mnt/storage/golf-swings}"; else DATA_DIR="${GSC_DATA_DIR:-$HOME/golf-swings}"; fi
ENV_FILE="$HOME/.config/golf-swing-coach.env"
PORT="${GSC_PORT:-8787}"

command -v python3 >/dev/null || { echo "python3 is required (sudo apt install python3)"; exit 1; }
command -v git >/dev/null || sudo apt-get install -y git

if [ -d "$APP_DIR/.git" ]; then
  echo "Updating app in $APP_DIR"; git -C "$APP_DIR" pull --ff-only
else
  echo "Downloading app to $APP_DIR"; git clone --depth 1 "$REPO_URL" "$APP_DIR"
fi
mkdir -p "$(dirname "$ENV_FILE")"
if ! mkdir -p "$DATA_DIR" 2>/dev/null; then sudo mkdir -p "$DATA_DIR" && sudo chown "$USER": "$DATA_DIR"; fi
[ -f "$ENV_FILE" ] && PORT=$(grep '^GSC_PORT=' "$ENV_FILE" | cut -d= -f2)
# make sure nothing else (Docker containers etc.) already uses the port
if ! systemctl is-active --quiet golf-swing-coach && ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]$PORT\$"; then
  echo "Port $PORT is already in use. Re-run with another port, e.g.:  GSC_PORT=8797 bash install-homepi.sh"; exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  TOKEN=$(python3 -c 'import secrets; print(secrets.token_urlsafe(12))')
  cat > "$ENV_FILE" <<CFG
GSC_TOKEN=$TOKEN
GSC_DATA=$DATA_DIR
GSC_PORT=$PORT
GSC_HOST=127.0.0.1
CFG
  chmod 600 "$ENV_FILE"
fi

sudo tee /etc/systemd/system/golf-swing-coach.service >/dev/null <<UNIT
[Unit]
Description=Golf Swing Coach home server
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/env python3 $APP_DIR/server/golf_sync_server.py --app $APP_DIR
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable golf-swing-coach >/dev/null
sudo systemctl restart golf-swing-coach
sleep 1
systemctl is-active --quiet golf-swing-coach && echo "Server is running on port $PORT." || { sudo journalctl -u golf-swing-coach -n 20 --no-pager; exit 1; }

URL=""
if command -v tailscale >/dev/null; then
  # Use the main https address unless something else is already served there,
  # in which case publish on its own https port so nothing is replaced.
  HTTPS_PORT=443
  if sudo tailscale serve status 2>/dev/null | grep -q "^https://" && ! sudo tailscale serve status 2>/dev/null | grep -q "127.0.0.1:$PORT"; then
    HTTPS_PORT=$PORT
  fi
  sudo tailscale serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$PORT" >/dev/null 2>&1 \
    || echo "Note: 'tailscale serve' failed. Turn on MagicDNS and HTTPS certificates in the Tailscale admin console (DNS page), then re-run this script."
  NAME=$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null || true)
  if [ -n "$NAME" ]; then
    if [ "$HTTPS_PORT" = 443 ]; then URL="https://$NAME"; else URL="https://$NAME:$HTTPS_PORT"; fi
  fi
else
  echo "Tailscale is not installed. Install it with:  curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up"
  echo "then re-run this script."
fi

echo
echo "=========================================================="
echo " Golf Swing Coach is ready."
[ -n "$URL" ] && echo " Open on your phone and computer:  $URL"
echo " Access code:  $(grep GSC_TOKEN "$ENV_FILE" | cut -d= -f2)"
echo " Your swings are stored in:  $DATA_DIR"
echo "=========================================================="
