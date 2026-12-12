#!/usr/bin/env bash
# Run ON the Raspberry Pi:  bash pi-setup.sh   (expects immich-web.tar.gz next to it)
set -euo pipefail
APP="$HOME/immich-web"
cd "$(dirname "$0")"

echo "== Pi: $(tr -d '\0' </proc/device-tree/model 2>/dev/null || echo unknown) | $(uname -m) | $(free -m | awk '/Mem:/{print $2" MB RAM"}')"

# Node >= 22.13 (needed for the built-in node:sqlite)
need_node=1
if command -v node >/dev/null; then
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' && need_node=0
fi
if [ $need_node = 1 ]; then
  echo "== installing Node 22 (NodeSource) + ffmpeg (needs sudo)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
command -v ffmpeg >/dev/null || { echo "== installing ffmpeg (needs sudo)"; sudo apt-get install -y ffmpeg; }
echo "node $(node -v) | $(ffmpeg -version | head -1)"

mkdir -p "$APP"
tar -xzf immich-web.tar.gz -C "$APP"
cd "$APP/server"
# the npm cache goes next to the app and is deleted again: the Pi's SD card may have little room, and onnxruntime-node alone is a large download
npm install --omit=dev --cache "$APP/.npm-cache"
rm -rf "$APP/.npm-cache"
# onnxruntime-node (face recognition) ships its binaries for every system, about 300 MB; keep only the ones of this machine
ORT_BIN=node_modules/onnxruntime-node/bin/napi-v6
if [ -d "$ORT_BIN" ]; then
  case "$(uname -m)" in aarch64|arm64) ORT_ARCH=arm64 ;; x86_64) ORT_ARCH=x64 ;; *) ORT_ARCH="" ;; esac
  if [ -n "$ORT_ARCH" ]; then
    find "$ORT_BIN" -mindepth 2 -maxdepth 2 ! -path "$ORT_BIN/linux/$ORT_ARCH" -exec rm -rf {} +
  fi
fi
[ -f .env ] || cat > .env <<'ENV'
PORT=3000
MEDIA_JOBS=1
STATUS_TOKEN=pi-test
ENV
echo "== installed in $APP"
echo "start:  cd $APP/server && set -a && . ./.env && set +a && npm start"
echo "daily jobs from cron instead of the server's own timer (optional):  cd $APP/server && npm run jobs:schedule -- install"
