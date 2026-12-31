#!/usr/bin/env bash
set -euo pipefail

# RelayCast One-Command Installer for Oracle Free VPS (ARM64 & AMD64)
# Runs RelayCast API + MediaMTX (optional for OBS) + free Cloudflare Quick Tunnel (HTTPS/WSS)

echo "=== RelayCast VPS Installer ==="
ARCH="$(uname -m)"
echo "Detected architecture: $ARCH"

case "$ARCH" in
  x86_64)  CF_ARCH="amd64"; MTX_ARCH="amd64" ;;
  aarch64) CF_ARCH="arm64"; MTX_ARCH="arm64v8" ;;
  arm64)   CF_ARCH="arm64"; MTX_ARCH="arm64v8" ;;
  *) echo "Unsupported architecture: $ARCH"; exit 1 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Install Node.js & FFmpeg if missing
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
  echo "Installing ffmpeg and nodejs..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y ffmpeg curl tar ca-certificates
    if ! command -v node >/dev/null 2>&1; then
      curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
      sudo apt-get install -y nodejs
    fi
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y epel-release || true
    sudo dnf install -y ffmpeg nodejs curl tar ca-certificates || sudo dnf install -y nodejs curl tar ca-certificates
  elif command -v yum >/dev/null 2>&1; then
    sudo yum install -y ffmpeg nodejs curl tar ca-certificates || true
  fi
fi

# Install MediaMTX for OBS RTMP ingest (optional but recommended)
if ! command -v mediamtx >/dev/null 2>&1 && [ ! -x "$SCRIPT_DIR/mediamtx" ]; then
  echo "Downloading MediaMTX ($MTX_ARCH) for OBS RTMP ingest..."
  MTX_VER="v1.9.3"
  curl -fsSL "https://github.com/bluenviron/mediamtx/releases/download/${MTX_VER}/mediamtx_${MTX_VER}_linux_${MTX_ARCH}.tar.gz" \
    | tar -xz -C "$SCRIPT_DIR" mediamtx || echo "Warning: MediaMTX download skipped (browser streaming still works)."
fi

# Install cloudflared for automatic HTTPS/WSS tunnel (works cleanly with GitHub Pages)
if ! command -v cloudflared >/dev/null 2>&1 && [ ! -x "$SCRIPT_DIR/cloudflared" ]; then
  echo "Downloading cloudflared ($CF_ARCH)..."
  curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${CF_ARCH}" \
    -o "$SCRIPT_DIR/cloudflared"
  chmod +x "$SCRIPT_DIR/cloudflared"
fi

CF_BIN="$(command -v cloudflared || echo "$SCRIPT_DIR/cloudflared")"
MTX_BIN="$(command -v mediamtx || echo "$SCRIPT_DIR/mediamtx")"

# Cleanup child processes on exit
PIDS=()
cleanup() {
  echo ""
  echo "Stopping RelayCast..."
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT INT TERM

# Start MediaMTX if present
if [ -x "$MTX_BIN" ]; then
  "$MTX_BIN" "$SCRIPT_DIR/mediamtx.yml" >"$SCRIPT_DIR/.mediamtx.log" 2>&1 &
  PIDS+=($!)
  echo "MediaMTX started on RTMP :1935"
fi

# Start RelayCast API server
node "$SCRIPT_DIR/server.js" &
PIDS+=($!)
sleep 1

# Start Cloudflare Quick Tunnel (gives free HTTPS + WSS URL)
echo ""
echo "Starting HTTPS/WSS tunnel for GitHub Pages..."
"$CF_BIN" tunnel --url http://127.0.0.1:8090 2>&1 | tee "$SCRIPT_DIR/.tunnel.log" | grep --line-buffered -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' | while read -r url; do
  echo ""
  echo "========================================================"
  echo "  PASTE THIS VPS URL INTO YOUR GITHUB PAGES STUDIO:"
  echo "  $url"
  echo "========================================================"
  echo ""
done
