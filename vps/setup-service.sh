#!/usr/bin/env bash
set -euo pipefail

# RelayCast 24/7 Background Service Installer (systemd)
# Keeps RelayCast + MediaMTX + Cloudflare Tunnel running forever (auto-starts on boot & crash).
#
# Usage (Quick Tunnel - no domain needed, URL stays alive until tunnel restarts):
#   ALLOWED_ORIGINS=https://prekarshamaxx123.github.io sudo -E bash setup-service.sh
#
# Usage (Permanent URL forever with free Cloudflare Named Tunnel + your domain):
#   ALLOWED_ORIGINS=https://prekarshamaxx123.github.io CF_TUNNEL_TOKEN=eyJ... sudo -E bash setup-service.sh
#
# Check status / URL:
#   sudo systemctl status relaycast relaycast-tunnel
#   grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' /var/log/relaycast-tunnel.log | tail -n 1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_USER="${SUDO_USER:-$(whoami)}"
ALLOWED_ORIGINS_VAL="${ALLOWED_ORIGINS:-}"
CF_TOKEN="${CF_TUNNEL_TOKEN:-}"
NODE_BIN="$(command -v node)"
CF_BIN="$(command -v cloudflared || echo "$SCRIPT_DIR/cloudflared")"
MTX_BIN="$(command -v mediamtx || echo "$SCRIPT_DIR/mediamtx")"

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run with sudo: sudo -E bash setup-service.sh"
  exit 1
fi
if [ -z "$NODE_BIN" ]; then
  echo "node not found. Run 'bash install.sh' first."
  exit 1
fi
if [ ! -x "$CF_BIN" ]; then
  echo "cloudflared not found. Run 'bash install.sh' first."
  exit 1
fi

echo "=== Setting up RelayCast 24/7 systemd services (user: $APP_USER) ==="

# 1. RelayCast Node.js API & Relay Server
cat >/etc/systemd/system/relaycast.service <<EOF
[Unit]
Description=RelayCast Multistream Relay Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$SCRIPT_DIR
Environment=PORT=8090
Environment=BIND_HOST=127.0.0.1
Environment=ALLOWED_ORIGINS=$ALLOWED_ORIGINS_VAL
ExecStart=$NODE_BIN $SCRIPT_DIR/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# 2. Optional MediaMTX (for OBS RTMP ingest)
if [ -x "$MTX_BIN" ]; then
  cat >/etc/systemd/system/relaycast-mediamtx.service <<EOF
[Unit]
Description=RelayCast MediaMTX RTMP Ingest
After=network-online.target relaycast.service

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$SCRIPT_DIR
ExecStart=$MTX_BIN $SCRIPT_DIR/mediamtx.yml
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
fi

# 3. Cloudflare Tunnel (Permanent Named Tunnel if CF_TUNNEL_TOKEN set, else Quick Tunnel)
if [ -n "$CF_TOKEN" ]; then
  # Write token to a root-only env file (never world-readable in unit file)
  umask 077
  printf 'TUNNEL_TOKEN=%s\n' "$CF_TOKEN" >/etc/relaycast-tunnel.env
  chmod 600 /etc/relaycast-tunnel.env
  cat >/etc/systemd/system/relaycast-tunnel.service <<EOF
[Unit]
Description=RelayCast Permanent Cloudflare Tunnel
After=network-online.target relaycast.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/relaycast-tunnel.env
ExecStart=$CF_BIN tunnel --no-autoupdate run
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
else
  cat >/etc/systemd/system/relaycast-tunnel.service <<EOF
[Unit]
Description=RelayCast Cloudflare Quick Tunnel
After=network-online.target relaycast.service
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$SCRIPT_DIR
ExecStart=/bin/sh -c '$CF_BIN tunnel --no-autoupdate --url http://127.0.0.1:8090 >> $SCRIPT_DIR/.tunnel.log 2>&1'
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
fi

# Optional auto-restart helper (safe pull only when user runs: sudo relaycast-update)
cat >/usr/local/bin/relaycast-update <<EOF
#!/usr/bin/env bash
set -euo pipefail
cd "$SCRIPT_DIR/.."
sudo -u "$APP_USER" git pull --ff-only origin main
systemctl restart relaycast
echo "RelayCast updated & restarted!"
EOF
chmod 755 /usr/local/bin/relaycast-update

systemctl daemon-reload
systemctl enable --now relaycast
[ -x "$MTX_BIN" ] && systemctl enable --now relaycast-mediamtx || true
systemctl enable --now relaycast-tunnel

echo ""
echo "=== DONE! RelayCast is now running 24/7 in the background ==="
echo "You can safely close SSH — it will keep running & auto-start on reboot."
if [ -n "$CF_TOKEN" ]; then
  echo "Mode: PERMANENT Cloudflare Named Tunnel."
  echo "VPS HTTPS URL: use the Public Hostname domain you configured in Cloudflare Zero Trust (pointing to http://127.0.0.1:8090)."
else
  sleep 4
  URL="$(grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$SCRIPT_DIR/.tunnel.log" | tail -n 1 || true)"
  echo "Mode: Quick Tunnel (stays active until tunnel restarts)."
  echo "Current URL: ${URL:-check $SCRIPT_DIR/.tunnel.log in a few seconds}"
fi
sleep 2
PAIRING_JSON="$SCRIPT_DIR/.data/pairing.json"
if [ -f "$PAIRING_JSON" ]; then
  PCODE="$(grep -oE 'RC-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}' "$PAIRING_JSON" | head -n 1 || true)"
  [ -n "$PCODE" ] && echo "Pairing Code : $PCODE"
else
  echo "Pairing Code : run  sudo journalctl -u relaycast -n 30 --no-pager"
fi
echo ""
echo "Useful commands:"
echo "  Check Pairing  : cat $SCRIPT_DIR/.data/pairing.json"
echo "  Update anytime : sudo relaycast-update"
echo "  View API status: sudo systemctl status relaycast relaycast-tunnel --no-pager"
echo "  View API logs  : sudo journalctl -u relaycast -n 30 --no-pager"
echo "  View Tunnel URL: grep -oE 'https://[a-zA-Z0-9-]+\\.trycloudflare\\.com' $SCRIPT_DIR/.tunnel.log | tail -n 1"
echo "  Stop anytime   : sudo systemctl stop relaycast relaycast-mediamtx relaycast-tunnel"
echo "  Start anytime  : sudo systemctl start relaycast relaycast-mediamtx relaycast-tunnel"
