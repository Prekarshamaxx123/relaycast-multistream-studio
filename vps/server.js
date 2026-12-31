#!/usr/bin/env node
'use strict';

/**
 * RelayCast VPS Control & Multistream Relay Server (Hardened)
 * Zero external npm dependencies (uses only Node.js built-in modules).
 * Works on both ARM64 and AMD64 (x86_64) Linux VPS servers.
 */

const http = require('http');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const PORT = parseInt(process.env.PORT || '8090', 10);
const BIND_HOST = process.env.BIND_HOST || '127.0.0.1';
const RTMP_INGEST_PORT = parseInt(process.env.RTMP_INGEST_PORT || '1935', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '.data');
const TOKEN_FILE = path.join(DATA_DIR, 'pairing.json');
const MEDIAMTX_RTMP = process.env.MEDIAMTX_RTMP || `rtmp://127.0.0.1:${RTMP_INGEST_PORT}/live`;
const MAX_TARGETS = 8;
const MAX_FAILOVER_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB cap for failover loop video/image
const FAILOVER_ALLOWED_EXTS = ['mp4', 'webm', 'png', 'jpg', 'gif'];
const FAILOVER_MODES = ['animated', 'pulse_radar', 'cyber_grid', 'wave_eq', 'glitch_tv', 'countdown_dot', 'slate', 'bars', 'black', 'video'];
const AUTH_MAX_FAILS = 5;
const AUTH_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const WS_TICKET_TTL_MS = 60 * 1000; // 60 seconds

// Optional comma-separated allowlist, e.g. ALLOWED_ORIGINS=https://user.github.io
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

// High-entropy pairing code (60 bits) & OBS stream key (128 bits)
function generatePairingCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = (len) =>
    Array.from(crypto.randomBytes(len), (b) => chars[b % chars.length]).join('');
  return `RC-${seg(4)}-${seg(4)}-${seg(4)}`;
}

function loadOrCreatePairing() {
  if (process.env.PAIRING_CODE) {
    return {
      code: process.env.PAIRING_CODE.trim().toUpperCase(),
      obsKey: process.env.OBS_KEY || crypto.randomBytes(16).toString('hex'),
    };
  }
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
      if (saved.code && saved.obsKey) return saved;
    }
  } catch (_) {}
  const fresh = {
    code: generatePairingCode(),
    obsKey: crypto.randomBytes(16).toString('hex'),
  };
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(fresh, null, 2), { mode: 0o600 });
  return fresh;
}

const PAIRING = loadOrCreatePairing();

function timingSafeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// Per-IP brute-force protection
const authAttempts = new Map(); // ip -> { count, lockedUntil, lastSeen }
function getClientIp(req) {
  const fwd = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function isIpLocked(ip) {
  const rec = authAttempts.get(ip);
  if (!rec) return false;
  if (rec.lockedUntil && Date.now() < rec.lockedUntil) return true;
  if (rec.lockedUntil && Date.now() >= rec.lockedUntil) {
    authAttempts.delete(ip);
    return false;
  }
  return false;
}

function recordAuthFailure(ip) {
  const now = Date.now();
  const rec = authAttempts.get(ip) || { count: 0, lockedUntil: 0, lastSeen: now };
  rec.count += 1;
  rec.lastSeen = now;
  if (rec.count >= AUTH_MAX_FAILS) {
    rec.lockedUntil = now + AUTH_LOCKOUT_MS;
  }
  authAttempts.set(ip, rec);
}

function clearAuthFailures(ip) {
  authAttempts.delete(ip);
}

// Periodic cleanup of stale rate-limit records and expired WS tickets
const wsTickets = new Map(); // ticket -> expiresAt
setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of authAttempts.entries()) {
    if (now - rec.lastSeen > AUTH_LOCKOUT_MS * 2) authAttempts.delete(ip);
  }
  for (const [ticket, exp] of wsTickets.entries()) {
    if (now > exp) wsTickets.delete(ticket);
  }
}, 60 * 1000).unref();

// Check ffmpeg availability
function checkBinary(name) {
  try {
    const out = execSync(`${name} -version`, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .split('\n')[0];
    return { available: true, version: out.trim() };
  } catch (_) {
    return { available: false, version: null };
  }
}

const FFMPEG_INFO = checkBinary('ffmpeg');

// Live session state (in-memory only — stream keys are NEVER written to disk or logged)
const state = {
  startedAt: Date.now(),
  mode: null, // 'browser' | 'obs' | null
  active: false,
  streamStartedAt: null,
  lastDataAt: 0,
  bytesIn: 0,
  bitrateKbpsIn: 0,
  lastByteSample: { time: Date.now(), bytes: 0 },
  videoCodecHint: 'h264',
  quality: { width: 1280, height: 720, fps: 30, videoKbps: 3500 },
  failover: {
    mode: 'animated', // 'animated' | 'pulse_radar' | 'cyber_grid' | 'wave_eq' | 'glitch_tv' | 'countdown_dot' | 'slate' | 'bars' | 'black' | 'video'
    text: 'Reconnecting... Please wait',
    timeoutSec: 6,
    useAudio: true,
    manual: false,
    active: false,
    count: 0,
  },
  relayFfmpeg: null,   // Legacy handle (kept null when using per-target pipe fanout)
  ingestFfmpeg: null,  // Browser WebM -> MPEG-TS feeder
  failoverFfmpeg: null,// Failover lavfi/video -> MPEG-TS feeder
  monitorTimer: null,
  targets: new Map(),
  activeWs: null,
};

// In-memory ring buffer of sanitized server/FFmpeg events (max 80 — stream keys NEVER logged)
const VPS_LOGS = [];
function logVps(level, source, msg) {
  const safeMsg = redactError(String(msg || '')).slice(0, 220);
  VPS_LOGS.unshift({
    ts: new Date().toISOString(),
    level: ['info', 'warn', 'error'].includes(level) ? level : 'info',
    source: String(source || 'vps').slice(0, 24),
    msg: safeMsg,
  });
  if (VPS_LOGS.length > 80) VPS_LOGS.length = 80;
}

function detectVideoHasAudio(filePath) {
  try {
    const out = execSync(
      `ffprobe -v error -select_streams a:0 -show_entries stream=codec_type -of csv=p=0 ${JSON.stringify(filePath)}`,
      { timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }
    ).toString().trim();
    return out.includes('audio');
  } catch (_) {
    return false;
  }
}

function sanitizeFailoverText(raw) {
  return String(raw || 'Reconnecting... Please wait')
    .replace(/[^a-zA-Z0-9 .,!?-]/g, '')
    .trim()
    .slice(0, 48) || 'Reconnecting';
}

function detectFailoverMediaExt(buf) {
  if (!buf || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  // GIF: GIF87a / GIF89a
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  // WebM / Matroska EBML header: 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  // MP4 / ISO BMFF: bytes 4..8 === 'ftyp'
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4';
  return null;
}

function findFailoverMediaFile() {
  for (const ext of FAILOVER_ALLOWED_EXTS) {
    const filePath = path.join(DATA_DIR, `failover_media.${ext}`);
    try {
      if (fs.existsSync(filePath)) {
        const st = fs.statSync(filePath);
        if (st.isFile() && st.size > 0) {
          return { filePath, ext, kind: ['mp4', 'webm'].includes(ext) ? 'video' : 'image', sizeBytes: st.size, updatedAt: Math.round(st.mtimeMs) };
        }
      }
    } catch (_) {}
  }
  return null;
}

function getFailoverMediaInfo() {
  const found = findFailoverMediaFile();
  if (!found) return null;
  const hasAudio = found.kind === 'video' ? detectVideoHasAudio(found.filePath) : false;
  return { exists: true, ext: found.ext, kind: found.kind, hasAudio, sizeBytes: found.sizeBytes, updatedAt: found.updatedAt };
}

function clearFailoverMediaFiles() {
  for (const ext of FAILOVER_ALLOWED_EXTS) {
    const filePath = path.join(DATA_DIR, `failover_media.${ext}`);
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
  }
}

function readBinaryBody(req, maxBytes = MAX_FAILOVER_MEDIA_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error(`File too large (max ${Math.round(maxBytes / (1024 * 1024))} MB).`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// SSRF & FFmpeg tee-injection protection
function isPrivateOrReservedIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata (IMDS)
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe80:')) return true; // link-local
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

async function sanitizeAndVerifyTargetUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (trimmed.startsWith('-')) return null;
  // Block FFmpeg tee/option injection chars, control chars, whitespace, quotes, backslashes
  if (/[\s|[\]\\"'`;<>\x00-\x1f\x7f]/.test(trimmed)) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== 'rtmp:' && parsed.protocol !== 'rtmps:') return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return null;
  }

  // Literal IP check
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) return null;
    return trimmed;
  }

  // DNS lookup check against SSRF to internal IPs / cloud metadata
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records.length) return null;
    for (const r of records) {
      if (isPrivateOrReservedIp(r.address)) return null;
    }
  } catch (_) {
    return null;
  }
  return trimmed;
}

function maskUrl(url) {
  try {
    const idx = url.lastIndexOf('/');
    if (idx === -1) return '***';
    return `${url.slice(0, idx + 1)}••••`;
  } catch (_) {
    return '***';
  }
}

function redactError(msg) {
  if (!msg) return null;
  return String(msg)
    .replace(/rtmps?:\/\/[^\s|[\]]+/gi, 'rtmp://***')
    .slice(0, 160);
}

function getSystemInfo() {
  const cpus = os.cpus() || [];
  let diskFreeGb = null;
  try {
    const df = execSync('df -BG / | tail -1', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
      .split(/\s+/);
    if (df[3]) diskFreeGb = parseInt(df[3].replace(/[^0-9]/g, ''), 10);
  } catch (_) {}
  return {
    arch: os.arch(),
    cpuCount: cpus.length,
    totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
    freeMemMb: Math.round(os.freemem() / 1024 / 1024),
    diskFreeGb,
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    ffmpeg: FFMPEG_INFO.available,
    rtmpIngestPort: RTMP_INGEST_PORT,
  };
}

function getPublicStatus() {
  const targets = [];
  for (const t of state.targets.values()) {
    targets.push({
      id: t.id,
      name: t.name,
      endpoint: maskUrl(t.url),
      enabled: t.enabled !== false,
      status: t.status,
      startedAt: t.startedAt,
      lastError: t.lastError,
      restarts: t.restarts,
    });
  }
  return {
    active: state.active,
    mode: state.mode,
    streamStartedAt: state.streamStartedAt,
    durationSec: state.active && state.streamStartedAt ? Math.round((Date.now() - state.streamStartedAt) / 1000) : 0,
    bytesIn: state.bytesIn,
    bitrateKbpsIn: state.bitrateKbpsIn,
    videoCodecHint: state.videoCodecHint,
    failover: {
      mode: state.failover.mode,
      text: state.failover.text,
      timeoutSec: state.failover.timeoutSec,
      useAudio: state.failover.useAudio !== false,
      manual: !!state.failover.manual,
      active: state.failover.active,
      count: state.failover.count,
    },
    failoverMedia: getFailoverMediaInfo(),
    targets,
    system: getSystemInfo(),
  };
}

setInterval(() => {
  const now = Date.now();
  const dt = (now - state.lastByteSample.time) / 1000;
  const db = state.bytesIn - state.lastByteSample.bytes;
  if (dt > 0) {
    state.bitrateKbpsIn = state.active ? Math.round((db * 8) / 1000 / dt) : 0;
  }
  state.lastByteSample = { time: now, bytes: state.bytesIn };
}, 2000).unref();

function setSecurityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');

  const origin = (req.headers['origin'] || '').replace(/\/+$/, '');
  if (ALLOWED_ORIGINS.length > 0) {
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    }
  } else if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(req, res, status, obj) {
  setSecurityHeaders(req, res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req, limitBytes = 128 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getBearerToken(req) {
  const header = req.headers['authorization'] || '';
  if (header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim().toUpperCase();
  }
  return '';
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// FFmpeg multistream management
function buildRtmpArgs(targetUrl, copyVideo = true) {
  const args = [
    '-loglevel', 'warning',
    '-fflags', '+genpts+nobuffer',
    '-i', 'pipe:0',
  ];
  if (copyVideo) {
    args.push('-c:v', 'copy');
  } else {
    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p',
      '-g', '60',
      '-keyint_min', '60'
    );
  }
  args.push(
    '-c:a', 'aac',
    '-ar', '44100',
    '-b:a', '128k',
    '-f', 'flv',
    '-flvflags', 'no_duration_filesize',
    targetUrl
  );
  return args;
}

function stopTarget(t) {
  if (t.restartTimer) {
    clearTimeout(t.restartTimer);
    t.restartTimer = null;
  }
  if (t.proc) {
    t.stopping = true;
    try { t.proc.stdin.end(); } catch (_) {}
    try { t.proc.kill('SIGTERM'); } catch (_) {}
    const proc = t.proc;
    setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_) {}
    }, 2000).unref();
    t.proc = null;
  }
  t.status = 'stopped';
}

function startTargetRelay(t, sourceUrl) {
  if (!FFMPEG_INFO.available) {
    t.status = 'error';
    t.lastError = 'ffmpeg is not installed on VPS';
    return;
  }
  t.stopping = false;
  t.status = 'connecting';
  t.lastError = null;
  t.startedAt = Date.now();

  const args = [
    '-loglevel', 'warning',
    '-re',
    '-i', sourceUrl,
    '-c:v', 'copy',
    '-c:a', 'copy',
    '-f', 'flv',
    '-flvflags', 'no_duration_filesize',
    t.url,
  ];

  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  t.proc = proc;

  proc.stderr.on('data', (buf) => {
    const line = buf.toString().trim().split('\n').pop();
    if (line) t.lastError = redactError(line);
  });

  const liveTimer = setTimeout(() => {
    if (t.proc === proc && !t.stopping) t.status = 'live';
  }, 2500);
  liveTimer.unref();

  proc.on('exit', (code) => {
    clearTimeout(liveTimer);
    if (t.proc === proc) t.proc = null;
    if (t.stopping || !state.active) {
      t.status = 'stopped';
      return;
    }
    t.status = 'reconnecting';
    t.restarts = (t.restarts || 0) + 1;
    t.lastError = t.lastError || `FFmpeg exited (code ${code})`;
    if (t.restarts <= 5) {
      t.restartTimer = setTimeout(() => {
        if (state.active && !t.stopping) startTargetRelay(t, sourceUrl);
      }, Math.min(5000, 1000 * t.restarts));
    } else {
      t.status = 'error';
    }
  });
}

function killProc(proc) {
  if (!proc) return;
  try { proc.stdin?.end(); } catch (_) {}
  try { proc.kill('SIGTERM'); } catch (_) {}
  setTimeout(() => {
    try { proc.kill('SIGKILL'); } catch (_) {}
  }, 1500).unref();
}

function stopFailoverFeeder() {
  if (state.failoverFfmpeg) {
    const p = state.failoverFfmpeg;
    state.failoverFfmpeg = null;
    killProc(p);
  }
  state.failover.active = false;
}

function stopBrowserFeeder() {
  if (state.ingestFfmpeg) {
    const p = state.ingestFfmpeg;
    state.ingestFfmpeg = null;
    killProc(p);
  }
}

function stopAllStreams() {
  state.active = false;
  state.mode = null;
  state.streamStartedAt = null;
  state.bitrateKbpsIn = 0;
  state.failover.active = false;
  state.failover.manual = false;
  logVps('info', 'stream', 'All streams stopped.');

  if (state.monitorTimer) {
    clearInterval(state.monitorTimer);
    state.monitorTimer = null;
  }

  stopBrowserFeeder();
  stopFailoverFeeder();
  if (state.relayFfmpeg) {
    const p = state.relayFfmpeg;
    state.relayFfmpeg = null;
    killProc(p);
  }

  for (const t of state.targets.values()) {
    stopTarget(t);
  }
  state.targets.clear();
}

function startTargetPipeRelay(t) {
  if (!state.active || t.enabled === false) {
    t.status = 'paused';
    return;
  }
  t.stopping = false;
  t.status = 'connecting';
  t.startedAt = Date.now();
  const args = [
    '-loglevel', 'warning',
    '-fflags', '+genpts+discardcorrupt',
    '-f', 'mpegts',
    '-i', 'pipe:0',
    '-c:v', 'copy',
    '-c:a', 'copy',
    '-f', 'flv',
    '-flvflags', 'no_duration_filesize',
    t.url,
  ];
  const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  t.proc = proc;
  proc.stdin.on('error', () => {});
  proc.stderr.on('data', (buf) => {
    const line = buf.toString().trim().split('\n').pop();
    if (!line) return;
    t.lastError = redactError(line);
    logVps('warn', t.name, line);
  });
  const liveTimer = setTimeout(() => {
    if (t.proc === proc && !t.stopping && state.active) t.status = 'live';
  }, 2500);
  liveTimer.unref();
  proc.on('exit', (code) => {
    clearTimeout(liveTimer);
    if (t.proc === proc) t.proc = null;
    if (t.stopping || !state.active || t.enabled === false) {
      t.status = t.enabled === false ? 'paused' : 'stopped';
      return;
    }
    t.status = 'reconnecting';
    t.restarts = (t.restarts || 0) + 1;
    t.lastError = t.lastError || `Relay exited (${code})`;
    logVps('warn', t.name, `Exited (${code}), restart #${t.restarts}`);
    if (t.restarts <= 5) {
      t.restartTimer = setTimeout(() => {
        if (state.active && !t.stopping && t.enabled !== false) startTargetPipeRelay(t);
      }, Math.min(5000, 1000 * t.restarts));
    } else {
      t.status = 'error';
      logVps('error', t.name, 'Stopped after 5 failed retries.');
    }
  });
}

function broadcastMpegTs(chunk) {
  for (const t of state.targets.values()) {
    if (t.enabled === false || t.stopping) continue;
    if (t.proc && t.proc.stdin && t.proc.stdin.writable) {
      try { t.proc.stdin.write(chunk); } catch (_) {}
    }
  }
}

function startRelayOutput(targets) {
  for (const t of targets) {
    t.enabled = t.enabled !== false;
    startTargetPipeRelay(t);
  }
}

function spawnBrowserFeeder() {
  stopFailoverFeeder();
  stopBrowserFeeder();
  if (!state.active || state.failover.manual) return;

  const q = state.quality || { width: 1280, height: 720, fps: 30, videoKbps: 3500 };
  const outW = Math.max(640, Math.min(1920, (parseInt(q.width, 10) || 1280) & ~1));
  const outH = Math.max(360, Math.min(1920, (parseInt(q.height, 10) || 720) & ~1));
  const outFps = Math.max(15, Math.min(60, parseInt(q.fps, 10) || 30));
  const outKbps = Math.max(500, Math.min(8000, parseInt(q.videoKbps, 10) || (q.videoBps ? Math.round(parseInt(q.videoBps, 10) / 1000) : 3500)));
  const maxKbps = Math.round(outKbps * 1.25);
  const bufKbps = outKbps * 2;
  const gop = outFps * 2;

  const args = [
    '-loglevel', 'warning',
    '-fflags', '+genpts',
    '-i', 'pipe:0',
    '-vf', `scale=${outW}:${outH}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${outW}:${outH}:(ow-iw)/2:(oh-ih)/2:black,format=yuv420p`,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-profile:v', 'high',
    '-level', '4.2',
    '-x264-params', 'rc-lookahead=10:aq-mode=2',
    '-b:v', `${outKbps}k`,
    '-maxrate', `${maxKbps}k`,
    '-bufsize', `${bufKbps}k`,
    '-pix_fmt', 'yuv420p',
    '-r', String(outFps),
    '-g', String(gop),
    '-keyint_min', String(gop),
    '-sc_threshold', '0',
    '-c:a', 'aac',
    '-ar', '44100',
    '-ac', '2',
    '-b:a', '128k',
    '-f', 'mpegts',
    'pipe:1',
  ];
  const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  state.ingestFfmpeg = proc;
  proc.stdout.on('data', (chunk) => {
    if (state.ingestFfmpeg === proc) broadcastMpegTs(chunk);
  });
  proc.stderr.on('data', (buf) => {
    const line = buf.toString().trim().split('\n').pop();
    if (line) logVps('warn', 'ingest', line);
  });
  proc.on('exit', () => {
    if (state.ingestFfmpeg === proc) state.ingestFfmpeg = null;
  });
}

function spawnFailoverFeeder(isManual = false) {
  if (!state.active || state.failoverFfmpeg) return;
  stopBrowserFeeder();
  state.failover.active = true;
  state.failover.manual = !!isManual;
  state.failover.count += 1;
  logVps(isManual ? 'info' : 'warn', 'failover', isManual ? `Manual BRB enabled (${state.failover.mode})` : `Signal loss failover active (${state.failover.mode})`);

  const safeText = sanitizeFailoverText(state.failover.text);
  const customMedia = state.failover.mode === 'video' ? findFailoverMediaFile() : null;
  let args;

  if (customMedia) {
    const keepAudio = customMedia.kind === 'video' && state.failover.useAudio !== false && detectVideoHasAudio(customMedia.filePath);
    // Stream uploaded failover video or image on endless loop from VPS disk (DATA_DIR/failover_media.<ext>)
    const loopArgs = customMedia.kind === 'video'
      ? ['-stream_loop', '-1', '-re', '-i', customMedia.filePath]
      : ['-loop', '1', '-re', '-i', customMedia.filePath];
    args = [
      '-loglevel', 'warning',
      ...loopArgs,
      ...(keepAudio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']),
      '-map', '0:v:0',
      '-map', keepAudio ? '0:a:0' : '1:a:0',
      '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,format=yuv420p',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p',
      '-r', '30',
      '-g', '60',
      '-c:a', 'aac',
      '-ar', '44100',
      '-ac', '2',
      '-b:a', '128k',
      '-f', 'mpegts',
      'pipe:1',
    ];
  } else {
    let videoFilterInput;
    const mode = state.failover.mode;
    if (mode === 'black') {
      videoFilterInput = 'color=c=black:s=1280x720:r=30';
    } else if (mode === 'bars') {
      videoFilterInput = 'smptebars=s=1280x720:r=30';
    } else if (mode === 'slate') {
      videoFilterInput = `color=c=0x0f172a:s=1280x720:r=30,drawtext=text='${safeText}':fontcolor=white:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2`;
    } else if (mode === 'pulse_radar') {
      videoFilterInput = `color=c=0x090f1d:s=1280x720:r=30,drawbox=x='640-(80+mod(t*140,260))':y='360-(80+mod(t*140,260))':w='(80+mod(t*140,260))*2':h='(80+mod(t*140,260))*2':color=0x38bdf8@0.35:t=3,drawbox=x='640-(40+mod(t*140+130,260))':y='360-(40+mod(t*140+130,260))':w='(40+mod(t*140+130,260))*2':h='(40+mod(t*140+130,260))*2':color=0x6366f1@0.45:t=3,drawtext=text='${safeText}':fontcolor=white:fontsize=44:x=(w-text_w)/2:y=(h-text_h)/2`;
    } else if (mode === 'cyber_grid') {
      videoFilterInput = `color=c=0x050814:s=1280x720:r=30,drawgrid=w=64:h=64:t=1:c=0x6366f1@0.28,drawbox=x=0:y='mod(t*220,720)':w=1280:h=6:color=0x22d3ee@0.55:t=fill,drawbox=x=0:y=h-10:w='mod(t*480,w)':h=10:color=0x22d3ee@0.9:t=fill,drawtext=text='${safeText}':fontcolor=0xe0f2fe:fontsize=46:x=(w-text_w)/2:y=(h-text_h)/2`;
    } else if (mode === 'wave_eq') {
      const bars = [];
      for (let i = 0; i < 8; i++) {
        const bx = 460 + i * 48;
        bars.push(`drawbox=x=${bx}:y='500-(30+abs(sin(t*4+${i}))*90)':w=30:h='30+abs(sin(t*4+${i}))*90':color=0x818cf8@0.9:t=fill`);
      }
      videoFilterInput = `color=c=0x0b1020:s=1280x720:r=30,${bars.join(',')},drawtext=text='${safeText}':fontcolor=white:fontsize=44:x=(w-text_w)/2:y=240`;
    } else if (mode === 'glitch_tv') {
      videoFilterInput = `color=c=0x0b0f19:s=1280x720:r=30,drawgrid=w=1280:h=6:t=2:c=0x1e293b@0.65,drawbox=x='mod(t*700,1000)':y='mod(t*310,680)':w=280:h=16:color=0xec4899@0.55:t=fill,drawbox=x='mod(t*530,1040)':y='mod(t*470+120,680)':w=240:h=14:color=0x22d3ee@0.55:t=fill,drawtext=text='${safeText}':fontcolor=white:fontsize=46:x=(w-text_w)/2:y=(h-text_h)/2`;
    } else if (mode === 'countdown_dot') {
      const dots = [];
      for (let i = 0; i < 6; i++) {
        dots.push(`drawbox=x='640+cos(t*2.6+${i}*1.047)*90-9':y='450+sin(t*2.6+${i}*1.047)*40-9':w=18:h=18:color=0x38bdf8@0.9:t=fill`);
      }
      videoFilterInput = `color=c=0x0a0f1f:s=1280x720:r=30,${dots.join(',')},drawtext=text='${safeText}':fontcolor=white:fontsize=46:x=(w-text_w)/2:y=260`;
    } else {
      videoFilterInput = `color=c=0x0b1020:s=1280x720:r=30,drawbox=x=0:y=h-12:w='mod(t*420,w)':h=12:color=0x6366f1@0.9:t=fill,drawtext=text='${safeText}':fontcolor=white:fontsize=46:x=(w-text_w)/2:y=(h-text_h)/2`;
    }

    args = [
      '-loglevel', 'warning',
      '-re',
      '-f', 'lavfi', '-i', videoFilterInput,
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p',
      '-r', '30',
      '-g', '60',
      '-c:a', 'aac',
      '-ar', '44100',
      '-ac', '2',
      '-b:a', '128k',
      '-f', 'mpegts',
      'pipe:1',
    ];
  }

  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  state.failoverFfmpeg = proc;
  proc.stdout.on('data', (chunk) => {
    if (state.failoverFfmpeg === proc) broadcastMpegTs(chunk);
  });
  proc.stderr.on('data', (buf) => {
    const line = buf.toString().trim().split('\n').pop();
    // If drawtext font isn't installed on minimal VPS, fall back cleanly to black/bar keep-alive
    if (line && /drawtext|fontconfig/i.test(line) && state.failover.mode !== 'black') {
      state.failover.mode = 'black';
    }
  });
  proc.on('exit', () => {
    if (state.failoverFfmpeg === proc) state.failoverFfmpeg = null;
  });
}

function startBrowserIngestFfmpeg(targets, codecHint) {
  void codecHint;
  startRelayOutput(targets);
  state.lastDataAt = Date.now();
  spawnBrowserFeeder();

  if (state.monitorTimer) clearInterval(state.monitorTimer);
  state.monitorTimer = setInterval(() => {
    if (!state.active || state.mode !== 'browser') return;
    const silentMs = Date.now() - state.lastDataAt;
    if (silentMs > state.failover.timeoutSec * 1000 && !state.failover.active) {
      spawnFailoverFeeder();
    }
  }, 1500);
  state.monitorTimer.unref();
}

// HTTP Server
const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, 'http://localhost');
  const pathname = parsedUrl.pathname;

  if (req.method === 'OPTIONS') {
    setSecurityHeaders(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  // Loopback-only MediaMTX authentication webhook (secures OBS port 1935)
  if (pathname === '/internal/mediamtx-auth' && req.method === 'POST') {
    if (!isLoopback(req.socket.remoteAddress)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    try {
      const body = await readJsonBody(req, 16 * 1024);
      const action = body.action || '';
      const pathName = String(body.path || '');
      // Allow local relay reads from loopback; require exact obsKey for publish
      if (action === 'read' && isLoopback(body.ip || '')) {
        res.writeHead(200);
        res.end('OK');
        return;
      }
      const expectedPath = `live/${PAIRING.obsKey}`;
      if (action === 'publish' && timingSafeEquals(pathName, expectedPath)) {
        res.writeHead(200);
        res.end('OK');
        return;
      }
      res.writeHead(401);
      res.end('Unauthorized');
    } catch (_) {
      res.writeHead(400);
      res.end('Bad Request');
    }
    return;
  }

  // Minimal public health check (no internal details leaked)
  if (pathname === '/' || pathname === '/api/health') {
    return sendJson(req, res, 200, {
      ok: true,
      service: 'RelayCast',
      requiresPairing: true,
    });
  }

  // Rate limit + Pairing Code auth for all other routes
  const ip = getClientIp(req);
  if (isIpLocked(ip)) {
    return sendJson(req, res, 429, {
      ok: false,
      error: 'Too many failed attempts. Try again in 15 minutes.',
    });
  }

  const provided = getBearerToken(req);
  if (!timingSafeEquals(provided, PAIRING.code)) {
    recordAuthFailure(ip);
    return sendJson(req, res, 401, { ok: false, error: 'Invalid pairing code' });
  }
  clearAuthFailures(ip);

  // One-time WebSocket ticket so pairing code is never placed in a URL query string
  if (pathname === '/api/ws-ticket' && req.method === 'POST') {
    const ticket = crypto.randomBytes(24).toString('hex');
    wsTickets.set(ticket, Date.now() + WS_TICKET_TTL_MS);
    return sendJson(req, res, 200, {
      ok: true,
      ticket,
      expiresInSec: Math.round(WS_TICKET_TTL_MS / 1000),
    });
  }

  if (pathname === '/api/status' && req.method === 'GET') {
    return sendJson(req, res, 200, {
      ok: true,
      obs: {
        rtmpUrl: `rtmp://<YOUR_VPS_IP>:${RTMP_INGEST_PORT}/live`,
        streamKey: PAIRING.obsKey,
      },
      ...getPublicStatus(),
    });
  }

  if (pathname === '/api/pair' && req.method === 'POST') {
    return sendJson(req, res, 200, {
      ok: true,
      paired: true,
      obs: {
        rtmpUrl: `rtmp://<YOUR_VPS_IP>:${RTMP_INGEST_PORT}/live`,
        streamKey: PAIRING.obsKey,
      },
      failoverMedia: getFailoverMediaInfo(),
      system: getSystemInfo(),
    });
  }

  if (pathname === '/api/failover-media' && req.method === 'POST') {
    try {
      const buf = await readBinaryBody(req, MAX_FAILOVER_MEDIA_BYTES);
      if (!buf.length) return sendJson(req, res, 400, { ok: false, error: 'Empty file uploaded.' });
      const ext = detectFailoverMediaExt(buf);
      if (!ext || !FAILOVER_ALLOWED_EXTS.includes(ext)) {
        return sendJson(req, res, 400, { ok: false, error: 'Unsupported format. Use MP4, WebM, PNG, JPG, or GIF.' });
      }
      clearFailoverMediaFiles();
      const dest = path.join(DATA_DIR, `failover_media.${ext}`);
      fs.writeFileSync(dest, buf, { mode: 0o600 });
      return sendJson(req, res, 200, { ok: true, failoverMedia: getFailoverMediaInfo() });
    } catch (err) {
      return sendJson(req, res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/failover-media' && req.method === 'DELETE') {
    clearFailoverMediaFiles();
    logVps('info', 'failover', 'Removed custom failover media from VPS.');
    return sendJson(req, res, 200, { ok: true, failoverMedia: null });
  }

  if (pathname === '/api/logs' && req.method === 'GET') {
    return sendJson(req, res, 200, { ok: true, logs: VPS_LOGS });
  }

  if (pathname === '/api/failover/manual' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const wantActive = !!body.active;
      if (body.mode && FAILOVER_MODES.includes(body.mode)) state.failover.mode = body.mode;
      if (typeof body.text === 'string') state.failover.text = sanitizeFailoverText(body.text);
      if (typeof body.useAudio === 'boolean') state.failover.useAudio = body.useAudio;
      if (!state.active || state.mode !== 'browser') {
        return sendJson(req, res, 400, { ok: false, error: 'Manual BRB failover requires an active Browser live stream.' });
      }
      if (wantActive) {
        stopFailoverFeeder();
        spawnFailoverFeeder(true);
      } else {
        state.failover.manual = false;
        stopFailoverFeeder();
        state.lastDataAt = Date.now();
        spawnBrowserFeeder();
        logVps('info', 'failover', 'Manual BRB disabled — returning to live feed.');
      }
      return sendJson(req, res, 200, { ok: true, ...getPublicStatus() });
    } catch (err) {
      return sendJson(req, res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/target/restart' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const id = String(body.id || '');
      const t = state.targets.get(id);
      if (!state.active || !t) return sendJson(req, res, 404, { ok: false, error: 'Active target not found.' });
      stopTarget(t);
      t.enabled = true;
      t.restarts = 0;
      t.lastError = null;
      if (state.mode === 'obs') {
        startTargetRelay(t, `${MEDIAMTX_RTMP}/${PAIRING.obsKey}`);
      } else {
        startTargetPipeRelay(t);
      }
      logVps('info', t.name, 'Target restarted individually (zero downtime for others).');
      return sendJson(req, res, 200, { ok: true, ...getPublicStatus() });
    } catch (err) {
      return sendJson(req, res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/target/toggle' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const id = String(body.id || '');
      const t = state.targets.get(id);
      if (!state.active || !t) return sendJson(req, res, 404, { ok: false, error: 'Active target not found.' });
      const enable = typeof body.enabled === 'boolean' ? body.enabled : t.enabled === false;
      t.enabled = enable;
      if (!enable) {
        stopTarget(t);
        t.status = 'paused';
        logVps('info', t.name, 'Target paused individually.');
      } else {
        t.restarts = 0;
        t.lastError = null;
        if (state.mode === 'obs') {
          startTargetRelay(t, `${MEDIAMTX_RTMP}/${PAIRING.obsKey}`);
        } else {
          startTargetPipeRelay(t);
        }
        logVps('info', t.name, 'Target resumed individually.');
      }
      return sendJson(req, res, 200, { ok: true, ...getPublicStatus() });
    } catch (err) {
      return sendJson(req, res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/stream/start' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const mode = body.mode === 'obs' ? 'obs' : 'browser';
      const codecHint = ['h264', 'vp8', 'vp9'].includes(body.codecHint) ? body.codecHint : 'h264';
      const rawTargets = Array.isArray(body.targets) ? body.targets : [];

      if (rawTargets.length > MAX_TARGETS) {
        return sendJson(req, res, 400, {
          ok: false,
          error: `Maximum ${MAX_TARGETS} destinations allowed at once.`,
        });
      }

      const validTargets = [];
      for (const item of rawTargets) {
        const url = await sanitizeAndVerifyTargetUrl(item.url);
        if (!url) continue;
        validTargets.push({
          id: String(item.id || crypto.randomBytes(4).toString('hex')).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32),
          name: String(item.name || 'RTMP Target').slice(0, 60),
          url,
          status: 'starting',
          startedAt: Date.now(),
          lastError: null,
          restarts: 0,
          proc: null,
          stopping: false,
        });
      }

      if (!validTargets.length) {
        return sendJson(req, res, 400, {
          ok: false,
          error: 'At least one valid public rtmp:// or rtmps:// destination is required.',
        });
      }
      if (!FFMPEG_INFO.available) {
        return sendJson(req, res, 500, { ok: false, error: 'ffmpeg is not installed on the VPS' });
      }

      stopAllStreams();
      state.active = true;
      state.mode = mode;
      state.videoCodecHint = codecHint;
      const rq = body.quality || {};
      state.quality = {
        width: Math.max(640, Math.min(1920, (parseInt(rq.width, 10) || 1280) & ~1)),
        height: Math.max(360, Math.min(1920, (parseInt(rq.height, 10) || 720) & ~1)),
        fps: Math.max(15, Math.min(60, parseInt(rq.fps, 10) || 30)),
        videoKbps: Math.max(500, Math.min(6500, Math.round((parseInt(rq.videoBps, 10) || 3_500_000) / 1000))),
      };
      state.streamStartedAt = Date.now();
      state.bytesIn = 0;
      state.lastByteSample = { time: Date.now(), bytes: 0 };
      const fo = body.failover || {};
      state.failover = {
        mode: FAILOVER_MODES.includes(fo.mode) ? fo.mode : 'animated',
        text: sanitizeFailoverText(fo.text),
        timeoutSec: Math.max(3, Math.min(30, parseInt(fo.timeoutSec, 10) || 6)),
        useAudio: fo.useAudio !== false,
        manual: false,
        active: false,
        count: 0,
      };
      logVps('info', 'stream', `Started ${mode} stream to ${validTargets.length} target(s).`);

      for (const t of validTargets) state.targets.set(t.id, t);

      if (mode === 'obs') {
        const sourceUrl = `${MEDIAMTX_RTMP}/${PAIRING.obsKey}`;
        for (const t of validTargets) startTargetRelay(t, sourceUrl);
      } else {
        startBrowserIngestFfmpeg(validTargets, codecHint);
      }

      return sendJson(req, res, 200, { ok: true, ...getPublicStatus() });
    } catch (err) {
      return sendJson(req, res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/stream/stop' && req.method === 'POST') {
    stopAllStreams();
    return sendJson(req, res, 200, { ok: true, ...getPublicStatus() });
  }

  return sendJson(req, res, 404, { ok: false, error: 'Not found' });
});

// Minimal RFC 6455 WebSocket upgrade handler (single-use ticket auth)
function sendWsFrame(socket, opcode, payload = Buffer.alloc(0)) {
  if (socket.destroyed) return;
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

server.on('upgrade', (req, socket) => {
  const parsedUrl = new URL(req.url, 'http://localhost');
  if (parsedUrl.pathname !== '/ws/ingest') {
    logVps('warn', 'WS', `Rejected WS path: ${parsedUrl.pathname}`);
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  const origin = (req.headers['origin'] || '').replace(/\/+$/, '');
  if (ALLOWED_ORIGINS.length > 0 && (!origin || !ALLOWED_ORIGINS.includes(origin))) {
    logVps('warn', 'WS', `Rejected WS origin: ${origin || '(none)'}`);
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  const ticket = parsedUrl.searchParams.get('ticket') || '';
  const exp = wsTickets.get(ticket);
  wsTickets.delete(ticket); // strictly single-use
  if (!exp || Date.now() > exp) {
    logVps('warn', 'WS', 'Rejected WS: invalid or expired ticket');
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');

  // Exact RFC 6455 terminator (\r\n\r\n) — no extra blank CRLF!
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n')
  );
  logVps('info', 'WS', 'Browser WebSocket ingest connected');

  // Close any previous publisher to guarantee single active ingest
  if (state.activeWs && !state.activeWs.destroyed) {
    try { state.activeWs.destroy(); } catch (_) {}
  }
  state.activeWs = socket;
  socket.setNoDelay(true);

  let buffer = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > 32 * 1024 * 1024) {
      socket.destroy();
      return;
    }
    while (buffer.length >= 2) {
      const byte1 = buffer[0];
      const byte2 = buffer[1];
      const opcode = byte1 & 0x0f;
      const masked = (byte2 & 0x80) !== 0;
      let payloadLen = byte2 & 0x7f;
      let offset = 2;

      // RFC 6455 requires client-to-server frames to be masked
      if (!masked) {
        socket.destroy();
        return;
      }

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(16 * 1024 * 1024)) {
          socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (buffer.length < offset + 4 + payloadLen) return;

      const maskKey = buffer.subarray(offset, offset + 4);
      offset += 4;
      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
      buffer = buffer.subarray(offset + payloadLen);

      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= maskKey[i & 3];
      }

      if (opcode === 0x08) {
        sendWsFrame(socket, 0x08);
        socket.end();
        return;
      } else if (opcode === 0x09) {
        sendWsFrame(socket, 0x0a, payload);
      } else if (opcode === 0x02 && state.active && state.mode === 'browser' && state.activeWs === socket) {
        state.bytesIn += payload.length;
        state.lastDataAt = Date.now();
        if (!state.failover.manual) {
          if (state.failover.active || !state.ingestFfmpeg) {
            spawnBrowserFeeder();
          }
          if (state.ingestFfmpeg && state.ingestFfmpeg.stdin && state.ingestFfmpeg.stdin.writable) {
            state.ingestFfmpeg.stdin.write(payload);
          }
        }
      }
    }
  });

  const cleanup = () => {
    if (state.activeWs === socket) state.activeWs = null;
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

process.on('SIGINT', () => {
  stopAllStreams();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopAllStreams();
  process.exit(0);
});

server.listen(PORT, BIND_HOST, () => {
  const line = '═'.repeat(60);
  console.log(`\n${line}`);
  console.log('  RelayCast VPS Relay (Hardened) is running!');
  console.log(line);
  console.log(`  API Binding    : ${BIND_HOST}:${PORT} (use HTTPS tunnel/reverse proxy)`);
  console.log(`  RTMP Ingest    : rtmp://<YOUR_VPS_IP>:${RTMP_INGEST_PORT}/live`);
  console.log(`  OBS Stream Key : ${PAIRING.obsKey}`);
  console.log(`  Pairing Code   : ${PAIRING.code}`);
  console.log(`  CORS Allowlist : ${ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS.join(', ') : 'Any origin (Bearer required)'}`);
  console.log(`  Arch / CPUs    : ${os.arch()} / ${os.cpus().length} vCPU`);
  console.log(`  FFmpeg         : ${FFMPEG_INFO.available ? 'OK' : 'MISSING (install ffmpeg!)'}`);
  console.log(`${line}\n`);
});
