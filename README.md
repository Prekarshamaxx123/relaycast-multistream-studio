# RelayCast — Self-Hosted Multistream Studio & VPS Relay

Stream **once** from your home internet (4–5 Mbps upload) to your **Oracle Free VPS** (40 Mbps upload), and let the VPS relay to **YouTube, Facebook, Twitch, Kick, TikTok (if RTMP enabled), or custom RTMP/RTMPS** simultaneously.

- **GitHub Pages Static Web App (`docs/`):** All RTMP/RTMPS stream keys, overlays, and widget bookmarks are saved **strictly in your browser's `localStorage`** — never stored on the VPS disk.
- **Auto-Adjusting Quality (Adaptive Bitrate):** Automatically scales between `360p24` and `720p30` (~700 kbps – 3.0 Mbps) based on live network backpressure so your 4–5 Mbps upload stays smooth.
- **Works on BOTH ARM64 (Ampere A1) & AMD64 (Micro x86_64) Oracle Free VPS:** Auto-detects CPU architecture.
- **Browser Studio + OBS Support:**
  - Stream directly from your browser (Camera + Screen Share + Lower-Thirds + Ticker) over HTTPS/WSS.
  - Or stream from **OBS** via RTMP (`:1935`) to the VPS, which fans out using `-c copy` (near-zero CPU).
  - Includes a transparent **OBS Browser Source Overlay Widget** (`docs/widget.html`) and custom widget bookmarks.

---

## 1. Deploy the Static Studio to GitHub Pages

1. Push this repository to GitHub.
2. Open **Settings → Pages**.
3. Under **Source**, choose **Deploy from a branch** → select `main` and folder **`/docs`**.
4. Save. Your studio will be live at:
   `https://prekarshamaxx123.github.io/relaycast-multistream-studio/`

---

## 2. Start the Relay on Your Oracle Free VPS

SSH into your Oracle Free VPS and run:

```bash
git clone https://github.com/Prekarshamaxx123/relaycast-multistream-studio.git relaycast
cd relaycast/vps
bash install.sh
```

The installer will automatically:
1. Detect ARM64 vs AMD64.
2. Install `ffmpeg`, `nodejs`, `MediaMTX` (for OBS RTMP ingest), and `cloudflared`.
3. Print your **Pairing Code** (e.g. `RC-XXXX-XXXX`) and **OBS Stream Key**.
4. Start a free **HTTPS/WSS Quick Tunnel** URL (e.g. `https://xxxx.trycloudflare.com`) so GitHub Pages can connect securely without SSL/mixed-content issues.

### Optional: Run with Docker Compose

```bash
cd relaycast/vps
docker compose up -d --build
docker compose logs -f relaycast
```

### Oracle Cloud Firewall Note (for OBS RTMP Mode)

- **Browser Studio mode** uses the HTTPS/WSS Cloudflare Tunnel — **no extra ports need to be opened!**
- **OBS → VPS RTMP mode** requires **TCP port `1935`** open in both:
  1. Oracle Cloud Console → **VCN → Security Lists → Ingress Rules** (`TCP 1935`).
  2. VPS firewall (e.g. `sudo ufw allow 1935/tcp`).

---

## 3. Connect & Go Live

1. Open your GitHub Pages Studio URL.
2. Go to the **VPS Connect** tab → paste your **HTTPS URL** + **Pairing Code** → click **Connect & Pair**.
3. Go to **Destinations** → add your YouTube / Facebook / Custom RTMP keys (saved locally in your browser; use **Export JSON** to back up).
4. In **Studio**:
   - **Browser Studio Mode:** Click **Start Camera** / **Share Screen**, pick a layout, keep **Quality: Auto**, and hit **Go Live**.
   - **OBS → VPS Relay Mode:** Switch Mode to **OBS → VPS Relay**, copy the **OBS Server** & **Stream Key** from the **OBS & Widgets** tab into OBS, start streaming in OBS, then click **Go Live** in the dashboard.

---

## Security Features Built In

- **60-bit Pairing Code (`RC-XXXX-XXXX-XXXX`) + Brute-Force Lockout:** 5 failed attempts from an IP locks it out for 15 minutes (`429 Too Many Requests`).
- **One-Time WebSocket Tickets:** Browser streaming requests a single-use 60-second ticket (`POST /api/ws-ticket`), so your Pairing Code is **never** sent in a URL query string.
- **SSRF & FFmpeg Injection Protection:** Strictly validates `rtmp://` / `rtmps://` URLs, resolves DNS to block private/loopback/cloud-metadata (`169.254.169.254`) IPs, and rejects FFmpeg tee/command characters (`|`, `[`, `]`, etc.).
- **Authenticated OBS Ingest:** MediaMTX verifies every RTMP publish request against your secret 128-bit `obsKey` via loopback-only `/internal/mediamtx-auth`.
- **Loopback-Only Control API:** `server.js` binds to `127.0.0.1:8090` so it is only reachable through your encrypted HTTPS/WSS tunnel (never raw HTTP).
- **Optional Origin Lock:** Set `ALLOWED_ORIGINS=https://your-user.github.io` when starting `server.js` to restrict API and WebSocket access exclusively to your GitHub Pages domain.
- **Frontend Hardening:** Strict Content Security Policy (CSP), `no-referrer`, URL validation (blocks `javascript:` / `data:`), and plaintext backup warning.

## Notes

- **TikTok Live:** TikTok only provides RTMP stream keys to eligible accounts / TikTok Live Studio access.
- **Privacy:** Stream keys are transmitted only over encrypted HTTPS/WSS when you click **Go Live** and kept purely in VPS memory for the duration of the stream.
- **Free Tunnel URL:** A `trycloudflare.com` quick tunnel changes URL each time `install.sh` restarts. For a permanent URL, add your own domain with Caddy or a named Cloudflare Tunnel.
