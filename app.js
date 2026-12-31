'use strict';

/**
 * RelayCast Static Studio (GitHub Pages)
 * - Stores all RTMP/RTMPS keys, pairing info, overlays & widget bookmarks in localStorage.
 * - Composites camera + screen + overlays onto a 16:9 canvas.
 * - Streams to Oracle Free VPS over HTTPS/WSS with Auto Adaptive Quality (360p-720p).
 * - Also controls OBS -> VPS RTMP relay mode.
 */

const STORAGE_KEY = 'relaycast_state_v1';

const PRESETS = {
  youtube: 'rtmp://a.rtmp.youtube.com/live2',
  facebook: 'rtmps://live-api-s.facebook.com:443/rtmp/',
  twitch: 'rtmp://live.twitch.tv/app/',
  kick: 'rtmps://fa723fc1b171.global-contribute.live-video.net/app/',
  tiktok: 'rtmp://push-rtmp-l11.tiktokcdn.com/game/',
  custom: '',
};

// Adaptive quality profiles tuned for 4-5 Mbps home upload
const PROFILES = [
  { id: '360p24', label: '360p24', width: 640, height: 360, fps: 24, videoBps: 700_000, audioBps: 64_000 },
  { id: '480p30', label: '480p30', width: 854, height: 480, fps: 30, videoBps: 1_200_000, audioBps: 96_000 },
  { id: '540p30', label: '540p30', width: 960, height: 540, fps: 30, videoBps: 2_000_000, audioBps: 96_000 },
  { id: '720p30', label: '720p30', width: 1280, height: 720, fps: 30, videoBps: 3_000_000, audioBps: 128_000 },
  { id: '1080p30', label: '1080p30', width: 1920, height: 1080, fps: 30, videoBps: 4_200_000, audioBps: 128_000 },
];

const DEFAULT_STATE = {
  vps: { url: '', code: '', connected: false, obsServer: '', obsKey: '' },
  destinations: [],
  widgets: [],
  overlay: {
    title: 'Live with RelayCast',
    subtitle: '@yourchannel',
    ticker: 'Streaming once to VPS → relayed to all platforms simultaneously',
    enabled: true,
    liveBadge: true,
  },
  qualityMode: 'auto',
  streamMode: 'browser',
  layout: 'pip',
};

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      vps: { ...DEFAULT_STATE.vps, ...(parsed.vps || {}) },
      overlay: { ...DEFAULT_STATE.overlay, ...(parsed.overlay || {}) },
    };
  } catch (_) {
    return structuredClone(DEFAULT_STATE);
  }
}

const appState = loadState();
function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
}

// BroadcastChannel for live sync with OBS Browser Source widget.html
const widgetChannel = typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('relaycast_widget')
  : null;

function pushWidgetUpdate() {
  const payload = { type: 'overlay', overlay: appState.overlay, live: live.active };
  if (widgetChannel) widgetChannel.postMessage(payload);
  updateWidgetUrlField();
}

// Media & live streaming runtime
const media = {
  camStream: null,
  screenStream: null,
  micEnabled: false,
  camVideo: document.createElement('video'),
  screenVideo: document.createElement('video'),
  audioCtx: null,
  analyser: null,
  meterRaf: null,
};
media.camVideo.muted = true;
media.camVideo.playsInline = true;
media.screenVideo.muted = true;
media.screenVideo.playsInline = true;

const live = {
  active: false,
  startedAt: 0,
  ws: null,
  recorder: null,
  statusTimer: null,
  clockTimer: null,
  profileIdx: 3, // default 720p30
  stableTicks: 0,
  bytesSentWindow: 0,
  lastSendSample: Date.now(),
  measuredKbps: 0,
  targetStatuses: new Map(),
};

// DOM references
const $ = (id) => document.getElementById(id);
const canvas = $('stageCanvas');
const ctx = canvas.getContext('2d');

// Navigation tabs
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
  });
});

document.querySelectorAll('[data-goto]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.goto;
    document.querySelector(`.tab[data-tab="${target}"]`)?.click();
  });
});

// Canvas compositor loop
let tickerOffset = 0;
function drawCover(video, x, y, w, h) {
  if (!video.videoWidth || !video.videoHeight) return;
  const vr = video.videoWidth / video.videoHeight;
  const tr = w / h;
  let sx = 0, sy = 0, sw = video.videoWidth, sh = video.videoHeight;
  if (vr > tr) {
    sw = sh * tr;
    sx = (video.videoWidth - sw) / 2;
  } else {
    sh = sw / tr;
    sy = (video.videoHeight - sh) / 2;
  }
  ctx.drawImage(video, sx, sy, sw, sh, x, y, w, h);
}

function renderStage() {
  const w = canvas.width;
  const h = canvas.height;

  ctx.fillStyle = '#090d14';
  ctx.fillRect(0, 0, w, h);

  const hasCam = !!media.camStream && media.camVideo.readyState >= 2;
  const hasScreen = !!media.screenStream && media.screenVideo.readyState >= 2;
  const layout = appState.layout;

  if (layout === 'cam' && hasCam) {
    drawCover(media.camVideo, 0, 0, w, h);
  } else if (layout === 'screen' && hasScreen) {
    drawCover(media.screenVideo, 0, 0, w, h);
  } else if (layout === 'split' && (hasCam || hasScreen)) {
    if (hasScreen) drawCover(media.screenVideo, 0, 0, w * 0.65, h);
    if (hasCam) drawCover(media.camVideo, w * 0.65, 0, w * 0.35, h);
  } else if (layout === 'pip' && (hasCam || hasScreen)) {
    if (hasScreen) {
      drawCover(media.screenVideo, 0, 0, w, h);
      if (hasCam) {
        const pw = Math.round(w * 0.24);
        const ph = Math.round(pw * 9 / 16);
        const px = w - pw - 24;
        const py = h - ph - (appState.overlay.enabled ? 98 : 24);
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 3;
        drawCover(media.camVideo, px, py, pw, ph);
        ctx.strokeRect(px, py, pw, ph);
        ctx.restore();
      }
    } else if (hasCam) {
      drawCover(media.camVideo, 0, 0, w, h);
    }
  } else {
    // Empty preview placeholder
    ctx.fillStyle = '#141b29';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#8fa0bc';
    ctx.font = '600 28px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Click "Start Camera" or "Share Screen" to begin', w / 2, h / 2 - 8);
    ctx.font = '400 18px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#5e708e';
    ctx.fillText('Or switch Mode to "OBS → VPS Relay"', w / 2, h / 2 + 26);
    ctx.textAlign = 'left';
  }

  // LIVE badge
  if (appState.overlay.liveBadge && live.active) {
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(w - 110, 20, 88, 32);
    ctx.fillStyle = '#fff';
    ctx.font = '700 16px Inter, system-ui, sans-serif';
    ctx.fillText('● LIVE', w - 96, 42);
  }

  // Lower-third overlay
  if (appState.overlay.enabled && (appState.overlay.title || appState.overlay.subtitle)) {
    const bx = 28;
    const by = h - (appState.overlay.ticker ? 128 : 96);
    ctx.fillStyle = 'rgba(11, 14, 20, 0.82)';
    ctx.fillRect(bx, by, Math.min(w - 56, 560), 66);
    ctx.fillStyle = '#6366f1';
    ctx.fillRect(bx, by, 6, 66);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 24px Inter, system-ui, sans-serif';
    ctx.fillText(appState.overlay.title || '', bx + 20, by + 30);

    ctx.fillStyle = '#a5b4fc';
    ctx.font = '500 16px Inter, system-ui, sans-serif';
    ctx.fillText(appState.overlay.subtitle || '', bx + 20, by + 54);
  }

  // Ticker bar
  if (appState.overlay.enabled && appState.overlay.ticker) {
    const ty = h - 40;
    ctx.fillStyle = 'rgba(11, 14, 20, 0.9)';
    ctx.fillRect(0, ty, w, 40);
    ctx.fillStyle = '#e6edf7';
    ctx.font = '500 17px Inter, system-ui, sans-serif';
    const text = `${appState.overlay.ticker}     •     `;
    const tw = ctx.measureText(text).width;
    tickerOffset = (tickerOffset + 1.4) % tw;
    for (let x = -tickerOffset; x < w; x += tw) {
      ctx.fillText(text, x, ty + 26);
    }
  }

  requestAnimationFrame(renderStage);
}
requestAnimationFrame(renderStage);

// Camera / Mic / Screen controls
async function toggleCamera() {
  if (media.camStream) {
    media.camStream.getTracks().forEach((t) => t.stop());
    media.camStream = null;
    media.camVideo.srcObject = null;
    $('toggleCamBtn').textContent = 'Start Camera';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      audio: true,
    });
    media.camStream = stream;
    media.camVideo.srcObject = stream;
    await media.camVideo.play();
    media.micEnabled = true;
    $('toggleCamBtn').textContent = 'Stop Camera';
    $('toggleMicBtn').textContent = 'Mic: On';
    startAudioMeter(stream);
  } catch (err) {
    alert(`Camera/Mic error: ${err.message}`);
  }
}

function toggleMic() {
  if (!media.camStream) {
    alert('Start Camera first to enable microphone.');
    return;
  }
  media.micEnabled = !media.micEnabled;
  media.camStream.getAudioTracks().forEach((t) => (t.enabled = media.micEnabled));
  $('toggleMicBtn').textContent = `Mic: ${media.micEnabled ? 'On' : 'Off'}`;
}

async function toggleScreen() {
  if (media.screenStream) {
    media.screenStream.getTracks().forEach((t) => t.stop());
    media.screenStream = null;
    media.screenVideo.srcObject = null;
    $('toggleScreenBtn').textContent = 'Share Screen';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30 } },
      audio: true,
    });
    media.screenStream = stream;
    media.screenVideo.srcObject = stream;
    await media.screenVideo.play();
    $('toggleScreenBtn').textContent = 'Stop Screen';
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      media.screenStream = null;
      media.screenVideo.srcObject = null;
      $('toggleScreenBtn').textContent = 'Share Screen';
    });
  } catch (err) {
    if (err.name !== 'NotAllowedError') alert(`Screen share error: ${err.message}`);
  }
}

function startAudioMeter(stream) {
  try {
    if (!media.audioCtx) media.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const src = media.audioCtx.createMediaStreamSource(stream);
    const analyser = media.audioCtx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const loop = () => {
      if (!media.camStream) {
        $('audioMeterFill').style.width = '0%';
        return;
      }
      analyser.getByteFrequencyData(data);
      const avg = data.reduce((a, b) => a + b, 0) / data.length;
      const pct = Math.min(100, Math.round((avg / 140) * 100));
      $('audioMeterFill').style.width = `${media.micEnabled ? pct : 0}%`;
      requestAnimationFrame(loop);
    };
    loop();
  } catch (_) {}
}

$('toggleCamBtn').addEventListener('click', toggleCamera);
$('toggleMicBtn').addEventListener('click', toggleMic);
$('toggleScreenBtn').addEventListener('click', toggleScreen);

$('layoutSelect').value = appState.layout;
$('layoutSelect').addEventListener('change', (e) => {
  appState.layout = e.target.value;
  saveState();
});

$('streamModeSelect').value = appState.streamMode;
$('streamModeSelect').addEventListener('change', (e) => {
  appState.streamMode = e.target.value;
  saveState();
});

$('qualityModeSelect').value = appState.qualityMode;
$('qualityModeSelect').addEventListener('change', (e) => {
  appState.qualityMode = e.target.value;
  saveState();
  applyQualityLabel();
});

// Overlay controls
function bindOverlayInputs() {
  $('overlayTitle').value = appState.overlay.title;
  $('overlaySubtitle').value = appState.overlay.subtitle;
  $('overlayTicker').value = appState.overlay.ticker;
  $('overlayEnabled').checked = !!appState.overlay.enabled;
  $('liveBadgeEnabled').checked = !!appState.overlay.liveBadge;

  const update = () => {
    appState.overlay.title = $('overlayTitle').value;
    appState.overlay.subtitle = $('overlaySubtitle').value;
    appState.overlay.ticker = $('overlayTicker').value;
    appState.overlay.enabled = $('overlayEnabled').checked;
    appState.overlay.liveBadge = $('liveBadgeEnabled').checked;
    saveState();
    pushWidgetUpdate();
  };
  ['overlayTitle', 'overlaySubtitle', 'overlayTicker'].forEach((id) => $(id).addEventListener('input', update));
  ['overlayEnabled', 'liveBadgeEnabled'].forEach((id) => $(id).addEventListener('change', update));
  $('syncWidgetBtn').addEventListener('click', () => {
    pushWidgetUpdate();
    alert('Overlay pushed to OBS Widget!');
  });
}

// Destinations CRUD (localStorage only)
function fullRtmpUrl(d) {
  const s = d.server.trim();
  const k = d.key.trim();
  if (!k) return s;
  return s.endsWith('/') ? `${s}${k}` : `${s}/${k}`;
}

function renderDestinations() {
  $('destCount').textContent = String(appState.destinations.length);
  const list = $('destinationsList');
  const quick = $('quickDestinations');
  list.innerHTML = '';
  quick.innerHTML = '';

  if (!appState.destinations.length) {
    const empty = '<p class="muted">No destinations saved yet. Add YouTube, Facebook, or custom RTMP keys.</p>';
    list.innerHTML = empty;
    quick.innerHTML = empty;
    updateGoLiveButton();
    return;
  }

  for (const d of appState.destinations) {
    const st = live.targetStatuses.get(d.id) || (d.enabled ? 'ready' : 'off');
    const row = document.createElement('div');
    row.className = 'dest-item';
    row.innerHTML = `
      <div class="dest-info">
        <input type="checkbox" ${d.enabled ? 'checked' : ''} data-toggle="${d.id}" />
        <div>
          <div class="dest-name">${escapeHtml(d.name)}</div>
          <div class="dest-sub">${escapeHtml(d.server)} • key saved locally</div>
        </div>
      </div>
      <div class="row-gap">
        <span class="status-tag ${st}">${st}</span>
        <button class="btn btn-sm btn-ghost" data-del="${d.id}">Delete</button>
      </div>
    `;
    list.appendChild(row);

    const q = document.createElement('div');
    q.className = 'dest-item';
    q.innerHTML = `
      <label class="dest-info" style="cursor:pointer;">
        <input type="checkbox" ${d.enabled ? 'checked' : ''} data-toggle="${d.id}" />
        <span class="dest-name">${escapeHtml(d.name)}</span>
      </label>
      <span class="status-tag ${st}">${st}</span>
    `;
    quick.appendChild(q);
  }

  document.querySelectorAll('[data-toggle]').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const target = appState.destinations.find((x) => x.id === e.target.dataset.toggle);
      if (target) {
        target.enabled = e.target.checked;
        saveState();
        renderDestinations();
      }
    });
  });

  document.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      appState.destinations = appState.destinations.filter((x) => x.id !== e.target.dataset.del);
      saveState();
      renderDestinations();
    });
  });

  updateGoLiveButton();
}

$('destPreset').addEventListener('change', (e) => {
  $('destServer').value = PRESETS[e.target.value] || '';
});

$('addDestForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const item = {
    id: `dest_${Date.now().toString(36)}`,
    platform: $('destPreset').value,
    name: $('destName').value.trim(),
    server: $('destServer').value.trim(),
    key: $('destKey').value.trim(),
    enabled: true,
  };
  if (!/^rtmps?:\/\//i.test(item.server)) {
    alert('Server URL must start with rtmp:// or rtmps://');
    return;
  }
  appState.destinations.push(item);
  saveState();
  $('destName').value = '';
  $('destKey').value = '';
  renderDestinations();
});

// Export / Import local backup
$('exportBtn').addEventListener('click', () => {
  const ok = confirm('This backup JSON contains your plaintext RTMP stream keys. Store it securely and NEVER upload it to GitHub. Continue?');
  if (!ok) return;
  const blob = new Blob([JSON.stringify(appState.destinations, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'relaycast-destinations-backup.json';
  a.click();
});

$('importInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const arr = JSON.parse(await file.text());
    if (!Array.isArray(arr)) throw new Error('Expected JSON array');
    appState.destinations = arr;
    saveState();
    renderDestinations();
    alert(`Imported ${arr.length} destinations.`);
  } catch (err) {
    alert(`Import failed: ${err.message}`);
  }
  e.target.value = '';
});

// VPS Pairing & API
function normalizeVpsUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function isAllowedVpsUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return true;
    return false;
  } catch (_) {
    return false;
  }
}

function isSafeHttpUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch (_) {
    return false;
  }
}

async function vpsFetch(endpoint, opts = {}) {
  const base = normalizeVpsUrl(appState.vps.url);
  if (!base || !appState.vps.code) throw new Error('VPS not paired');
  const res = await fetch(`${base}${endpoint}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${appState.vps.code}`,
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function updateVpsUi(info = null) {
  const pill = $('vpsStatusPill');
  const txt = $('vpsStatusText');
  if (appState.vps.connected) {
    pill.classList.add('ok');
    txt.textContent = 'VPS Connected';
    $('obsServerField').value = appState.vps.obsServer || 'rtmp://<YOUR_VPS_IP>:1935/live';
    $('obsKeyField').value = appState.vps.obsKey || '';
    if (info && info.system) {
      $('vpsMetaBox').innerHTML = `
        <strong>Connected!</strong><br/>
        Arch: <code>${info.system.arch}</code> (${info.system.cpuCount} vCPU)<br/>
        RAM: ${info.system.freeMemMb} MB free / ${info.system.totalMemMb} MB<br/>
        Disk free: ${info.system.diskFreeGb ?? '?'} GB<br/>
        FFmpeg: ${info.system.ffmpeg ? '✅ Ready' : '❌ Missing'}
      `;
    }
  } else {
    pill.classList.remove('ok');
    txt.textContent = 'VPS Disconnected';
    $('obsServerField').value = 'Connect VPS first...';
    $('obsKeyField').value = 'Connect VPS first...';
    $('vpsMetaBox').innerHTML = '<p class="muted">Not connected yet.</p>';
  }
  updateGoLiveButton();
}

$('pairForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const candidateUrl = normalizeVpsUrl($('vpsUrlInput').value);
  if (!isAllowedVpsUrl(candidateUrl)) {
    alert('VPS URL must use https:// (http:// is only allowed for localhost).');
    return;
  }
  appState.vps.url = candidateUrl;
  appState.vps.code = $('vpsCodeInput').value.trim().toUpperCase();
  try {
    const data = await vpsFetch('/api/pair', { method: 'POST' });
    appState.vps.connected = true;
    appState.vps.obsServer = data.obs?.rtmpUrl || '';
    appState.vps.obsKey = data.obs?.streamKey || '';
    saveState();
    updateVpsUi(data);
    alert('VPS Paired Successfully!');
  } catch (err) {
    appState.vps.connected = false;
    updateVpsUi();
    alert(`Connection failed: ${err.message}`);
  }
});

$('disconnectVpsBtn').addEventListener('click', () => {
  appState.vps.connected = false;
  saveState();
  updateVpsUi();
});

$('copyInstallBtn').addEventListener('click', () => {
  navigator.clipboard.writeText($('vpsInstallCmd').textContent);
  alert('Copied setup command!');
});

$('copyObsServerBtn').addEventListener('click', () => {
  navigator.clipboard.writeText($('obsServerField').value);
});
$('copyObsKeyBtn').addEventListener('click', () => {
  navigator.clipboard.writeText($('obsKeyField').value);
});

// Widgets & OBS Browser Source URL
function updateWidgetUrlField() {
  const params = new URLSearchParams({
    title: appState.overlay.title,
    subtitle: appState.overlay.subtitle,
    ticker: appState.overlay.ticker,
    show: appState.overlay.enabled ? '1' : '0',
    live: live.active ? '1' : '0',
  });
  const baseUrl = new URL('widget.html', window.location.href).toString();
  const full = `${baseUrl}#${params.toString()}`;
  $('widgetUrlField').value = full;
  $('openWidgetLink').href = full;
}

$('copyWidgetUrlBtn').addEventListener('click', () => {
  navigator.clipboard.writeText($('widgetUrlField').value);
  alert('Widget URL copied! Paste into OBS Browser Source (1280×720).');
});

function renderCustomWidgets() {
  const box = $('customWidgetsList');
  box.innerHTML = '';
  if (!appState.widgets.length) {
    box.innerHTML = '<p class="muted small">No custom widget bookmarks yet.</p>';
    return;
  }
  for (const w of appState.widgets) {
    const el = document.createElement('div');
    el.className = 'dest-item';
    el.innerHTML = `
      <div>
        <div class="dest-name">${escapeHtml(w.name)}</div>
        <div class="dest-sub">${escapeHtml(w.url)}</div>
      </div>
      <div class="row-gap">
        <button class="btn btn-sm btn-ghost" data-copy-w="${escapeHtml(w.url)}">Copy URL</button>
        <button class="btn btn-sm btn-ghost" data-del-w="${w.id}">Delete</button>
      </div>
    `;
    box.appendChild(el);
  }
  box.querySelectorAll('[data-copy-w]').forEach((b) => {
    b.addEventListener('click', () => navigator.clipboard.writeText(b.dataset.copyW));
  });
  box.querySelectorAll('[data-del-w]').forEach((b) => {
    b.addEventListener('click', () => {
      appState.widgets = appState.widgets.filter((x) => x.id !== b.dataset.delW);
      saveState();
      renderCustomWidgets();
    });
  });
}

$('addWidgetForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const rawUrl = $('customWidgetUrl').value.trim();
  if (!isSafeHttpUrl(rawUrl)) {
    alert('Widget URL must start with https:// or http://');
    return;
  }
  appState.widgets.push({
    id: `w_${Date.now().toString(36)}`,
    name: $('customWidgetName').value.trim(),
    url: rawUrl,
  });
  saveState();
  $('customWidgetName').value = '';
  $('customWidgetUrl').value = '';
  renderCustomWidgets();
});

// Adaptive Quality & MediaRecorder helpers
function currentProfile() {
  if (appState.qualityMode !== 'auto') {
    return PROFILES.find((p) => p.id === appState.qualityMode) || PROFILES[3];
  }
  return PROFILES[Math.max(0, Math.min(3, live.profileIdx))];
}

function applyQualityLabel() {
  const p = currentProfile();
  const prefix = appState.qualityMode === 'auto' ? 'Auto' : 'Manual';
  $('qualityText').textContent = `${prefix} (${p.label})`;
}

function pickMimeType() {
  const candidates = [
    { mime: 'video/webm;codecs=h264,opus', codec: 'h264' },
    { mime: 'video/webm;codecs=vp8,opus', codec: 'vp8' },
    { mime: 'video/webm', codec: 'vp8' },
  ];
  for (const c of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(c.mime)) return c;
  }
  return { mime: '', codec: 'vp8' };
}

function buildCompositeStream(profile) {
  canvas.width = profile.width;
  canvas.height = profile.height;
  const videoStream = canvas.captureStream(profile.fps);
  const tracks = [...videoStream.getVideoTracks()];
  if (media.camStream) {
    media.camStream.getAudioTracks().forEach((t) => tracks.push(t));
  } else if (media.screenStream) {
    media.screenStream.getAudioTracks().forEach((t) => tracks.push(t));
  }
  return new MediaStream(tracks);
}

function startRecorderOnWs(mime) {
  if (live.recorder) {
    try { live.recorder.stop(); } catch (_) {}
    live.recorder = null;
  }
  const p = currentProfile();
  const stream = buildCompositeStream(p);
  const opts = {
    videoBitsPerSecond: p.videoBps,
    audioBitsPerSecond: p.audioBps,
  };
  if (mime) opts.mimeType = mime;
  const rec = new MediaRecorder(stream, opts);
  rec.ondataavailable = (ev) => {
    if (!live.active || !ev.data || ev.data.size === 0) return;
    if (!live.ws || live.ws.readyState !== WebSocket.OPEN) return;

    // Auto adaptive backpressure check
    if (appState.qualityMode === 'auto') {
      const buffered = live.ws.bufferedAmount;
      if (buffered > 1_200_000 && live.profileIdx > 0) {
        live.profileIdx -= 1;
        live.stableTicks = 0;
        applyQualityLabel();
        startRecorderOnWs(mime);
        return;
      } else if (buffered < 180_000) {
        live.stableTicks += 1;
        if (live.stableTicks >= 45 && live.profileIdx < 3) {
          live.profileIdx += 1;
          live.stableTicks = 0;
          applyQualityLabel();
          startRecorderOnWs(mime);
          return;
        }
      }
    }

    live.ws.send(ev.data);
    live.bytesSentWindow += ev.data.size;
  };
  rec.start(500);
  live.recorder = rec;
}

// Go Live / Stop Live
function updateGoLiveButton() {
  const enabledCount = appState.destinations.filter((d) => d.enabled).length;
  $('goLiveBtn').disabled = !appState.vps.connected || enabledCount === 0 || live.active;
}

async function goLive() {
  const targets = appState.destinations
    .filter((d) => d.enabled)
    .map((d) => ({ id: d.id, name: d.name, url: fullRtmpUrl(d) }));
  if (!targets.length) return alert('Enable at least one destination first.');

  const mode = appState.streamMode;
  const chosen = pickMimeType();

  try {
    await vpsFetch('/api/stream/start', {
      method: 'POST',
      body: JSON.stringify({
        mode,
        codecHint: mode === 'obs' ? 'h264' : chosen.codec,
        targets,
      }),
    });

    if (mode === 'browser') {
      // Request single-use 60s WebSocket ticket so pairing code never appears in URL query strings
      const { ticket } = await vpsFetch('/api/ws-ticket', { method: 'POST' });
      const wsBase = normalizeVpsUrl(appState.vps.url).replace(/^http/i, 'ws');
      const ws = new WebSocket(`${wsBase}/ws/ingest?ticket=${encodeURIComponent(ticket)}`);
      live.ws = ws;
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = () => reject(new Error('WebSocket ingest failed'));
      });
      live.profileIdx = 3; // start at 720p30
      applyQualityLabel();
      startRecorderOnWs(chosen.mime);
    }

    live.active = true;
    live.startedAt = Date.now();
    live.bytesSentWindow = 0;
    live.lastSendSample = Date.now();
    $('goLiveBtn').classList.add('hidden');
    $('stopLiveBtn').classList.remove('hidden');
    $('liveTimerPill').classList.remove('hidden');
    $('stageBadge').textContent = mode === 'obs' ? 'OBS RELAY LIVE' : 'LIVE';
    $('stageBadge').classList.add('live');
    pushWidgetUpdate();

    live.clockTimer = setInterval(() => {
      const s = Math.floor((Date.now() - live.startedAt) / 1000);
      const mm = String(Math.floor(s / 60)).padStart(2, '0');
      const ss = String(s % 60).padStart(2, '0');
      $('liveTimerText').textContent = `LIVE ${mm}:${ss}`;

      const dt = (Date.now() - live.lastSendSample) / 1000;
      if (dt >= 2 && mode === 'browser') {
        live.measuredKbps = Math.round((live.bytesSentWindow * 8) / 1000 / dt);
        $('bitrateText').textContent = `${live.measuredKbps} kbps`;
        live.bytesSentWindow = 0;
        live.lastSendSample = Date.now();
      }
    }, 1000);

    live.statusTimer = setInterval(async () => {
      try {
        const st = await vpsFetch('/api/status');
        if (mode === 'obs') $('bitrateText').textContent = `${st.bitrateKbpsIn || 0} kbps (VPS in)`;
        live.targetStatuses.clear();
        for (const t of st.targets || []) live.targetStatuses.set(t.id, t.status);
        renderDestinations();
      } catch (_) {}
    }, 2500);
  } catch (err) {
    alert(`Failed to go live: ${err.message}`);
    await stopLive();
  }
}

async function stopLive() {
  live.active = false;
  clearInterval(live.clockTimer);
  clearInterval(live.statusTimer);
  if (live.recorder) {
    try { live.recorder.stop(); } catch (_) {}
    live.recorder = null;
  }
  if (live.ws) {
    try { live.ws.close(); } catch (_) {}
    live.ws = null;
  }
  if (appState.vps.connected) {
    try { await vpsFetch('/api/stream/stop', { method: 'POST' }); } catch (_) {}
  }
  live.targetStatuses.clear();
  $('goLiveBtn').classList.remove('hidden');
  $('stopLiveBtn').classList.add('hidden');
  $('liveTimerPill').classList.add('hidden');
  $('stageBadge').textContent = 'PREVIEW';
  $('stageBadge').classList.remove('live');
  $('bitrateText').textContent = '0 kbps';
  canvas.width = 1280;
  canvas.height = 720;
  renderDestinations();
  updateGoLiveButton();
  pushWidgetUpdate();
}

$('goLiveBtn').addEventListener('click', goLive);
$('stopLiveBtn').addEventListener('click', stopLive);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// Init
$('vpsUrlInput').value = appState.vps.url;
$('vpsCodeInput').value = appState.vps.code;
bindOverlayInputs();
applyQualityLabel();
renderDestinations();
renderCustomWidgets();
updateWidgetUrlField();

if (appState.vps.url && appState.vps.code) {
  vpsFetch('/api/status')
    .then((data) => {
      appState.vps.connected = true;
      appState.vps.obsServer = data.obs?.rtmpUrl || '';
      appState.vps.obsKey = data.obs?.streamKey || '';
      saveState();
      updateVpsUi(data);
    })
    .catch(() => {
      appState.vps.connected = false;
      updateVpsUi();
    });
} else {
  updateVpsUi();
}
