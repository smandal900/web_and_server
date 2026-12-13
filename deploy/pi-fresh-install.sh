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
# the daily-jobs line of the old install is in this user's crontab, outside $APP; only this line is taken out, the rest is kept
if command -v crontab >/dev/null && crontab -l 2>/dev/null | grep -q '# immich-web-jobs'; then
  crontab -l | grep -v '# immich-web-jobs' | crontab - || true
fi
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
# the npm cache goes next to the app and is deleted again: the Pi's SD card may have little room, and onnxruntime-node alone is a large download
npm ci --omit=dev --cache "$APP/.npm-cache"
rm -rf "$APP/.npm-cache"
# onnxruntime-node (face recognition) ships its binaries for every system, about 300 MB; keep only the ones of this machine
ORT_BIN=node_modules/onnxruntime-node/bin/napi-v6
if [ -d "$ORT_BIN" ]; then
  case "$(uname -m)" in aarch64|arm64) ORT_ARCH=arm64 ;; x86_64) ORT_ARCH=x64 ;; *) ORT_ARCH="" ;; esac
  if [ -n "$ORT_ARCH" ]; then
    find "$ORT_BIN" -mindepth 2 -maxdepth 2 ! -path "$ORT_BIN/linux/$ORT_ARCH" -exec rm -rf {} +
  fi
fi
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

# The daily housekeeping jobs start from cron (scripts/run-jobs.js) instead of the server's own timer, at the time in System settings > Jobs
# (02:00 on a fresh install; changing it on that page moves the cron entry). If this fails, the server's own timer still runs them.
echo "== scheduling the daily jobs with cron"
command -v crontab >/dev/null || sudo apt-get install -y cron
sudo systemctl enable --now cron 2>/dev/null || true
(cd "$APP/server" && node scripts/jobs-schedule.js install) || echo "!! cron could not be set up: the server's own timer runs the jobs"

echo "== done: http://$(hostname -I | awk '{print $1}'):3000"
