#!/usr/bin/env bash
# Fresh install on the Raspberry Pi. Run ON the Pi:  bash pi-fresh-install.sh
# Expects immich-web.tar.gz next to it (server/ + web/build only).
# Removes any previous install first, then installs Node 22 + ffmpeg, the app,
# and a systemd service that starts on boot.
set -euo pipefail
cd "$(dirname "$0")"
APP="$HOME/immich-web"
SVC=immich-web

echo "== removing previous install"
sudo systemctl disable --now "$SVC" 2>/dev/null || true
sudo rm -f "/etc/systemd/system/$SVC.service"
sudo systemctl daemon-reload
pkill -u "$USER" -f 'node src/index.js' 2>/dev/null || true
rm -rf "$APP"

echo "== Pi: $(tr -d '\0' </proc/device-tree/model 2>/dev/null || echo unknown) | $(uname -m) | $(free -m | awk '/Mem:/{print $2" MB RAM"}')"

# Node >= 22.13 (needed for the built-in node:sqlite)
need_node=1
if command -v node >/dev/null; then
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' && need_node=0
fi
if [ $need_node = 1 ]; then
  echo "== installing Node 22 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
command -v ffmpeg >/dev/null || { echo "== installing ffmpeg"; sudo apt-get install -y ffmpeg; }
echo "node $(node -v) | $(ffmpeg -version | head -1)"

echo "== installing app"
mkdir -p "$APP"
tar -xzf immich-web.tar.gz -C "$APP"
cd "$APP/server"
npm ci --omit=dev
cat > .env <<'ENV'
PORT=3000
MEDIA_JOBS=1
STATUS_TOKEN=change-me
ENV

echo "== creating systemd service"
sudo tee "/etc/systemd/system/$SVC.service" >/dev/null <<UNIT
[Unit]
Description=ImmichWeb server
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
WorkingDirectory=$APP/server
EnvironmentFile=$APP/server/.env
ExecStart=$(command -v node) src/index.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now "$SVC"

sleep 3
systemctl is-active "$SVC"
echo "== done: http://$(hostname -I | awk '{print $1}'):3000"
