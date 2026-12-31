'use strict';

/**
 * RelayCast — Browser OBS-Style Multistream Studio
 * - Full Scene & Source editor (drag, resize, opacity, rotation, z-order, lock, hide)
 * - OBS Plugins & Browser Widgets manager (full CRUD + search + add-to-scene)
 * - Full Studio Backup Export/Import + OBS Scene Collection (.json) Import/Export
 * - Local-only storage in localStorage + one-time WS tickets + adaptive bitrate
 */

const STORAGE_KEY = 'relaycast_state_v2';
const LEGACY_KEY = 'relaycast_state_v1';
const BASE_W = 1280;
const BASE_H = 720;

const PRESETS = {
  youtube: 'rtmp://a.rtmp.youtube.com/live2',
  facebook: 'rtmps://live-api-s.facebook.com:443/rtmp/',
  twitch: 'rtmp://live.twitch.tv/app/',
  kick: 'rtmps://fa723fc1b171.global-contribute.live-video.net/app/',
  tiktok: 'rtmp://push-rtmp-l11.tiktokcdn.com/game/',
  custom: '',
};

const PROFILES = [
  { id: '360p24', label: '360p24', width: 640, height: 360, fps: 24, videoBps: 700_000, audioBps: 64_000 },
  { id: '480p30', label: '480p30', width: 854, height: 480, fps: 30, videoBps: 1_200_000, audioBps: 96_000 },
  { id: '540p30', label: '540p30', width: 960, height: 540, fps: 30, videoBps: 2_000_000, audioBps: 96_000 },
  { id: '720p30', label: '720p30', width: 1280, height: 720, fps: 30, videoBps: 3_000_000, audioBps: 128_000 },
  { id: '1080p30', label: '1080p30', width: 1920, height: 1080, fps: 30, videoBps: 4_200_000, audioBps: 128_000 },
];

const uid = (prefix = 'id') => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

function createDefaultScenes() {
  return [
    {
      id: 'scene_main',
      name: 'Main Stream',
      sources: [
        {
          id: 'src_bg',
          type: 'color',
          name: 'Backdrop',
          x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0,
          visible: true, locked: true,
          props: { color: '#0f172a' },
        },
        {
          id: 'src_screen',
          type: 'screen',
          name: 'Screen Share',
          x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0,
          visible: true, locked: false,
          props: {},
        },
        {
          id: 'src_cam',
          type: 'camera',
          name: 'Webcam PiP',
          x: 936, y: 420, w: 316, h: 178, opacity: 100, rotation: 0,
          visible: true, locked: false,
          props: { borderColor: '#6366f1', borderWidth: 3 },
        },
        {
          id: 'src_lt',
          type: 'lowerthird',
          name: 'Lower-Third & Ticker',
          x: 0, y: 580, w: 1280, h: 140, opacity: 100, rotation: 0,
          visible: true, locked: false,
          props: {
            title: 'Live with RelayCast',
            subtitle: '@yourchannel',
            ticker: 'Streaming once to VPS → relayed to all platforms simultaneously',
            accent: '#6366f1',
          },
        },
      ],
    },
    {
      id: 'scene_brb',
      name: 'Starting Soon / BRB',
      sources: [
        {
          id: 'src_brb_bg',
          type: 'color',
          name: 'Dark Slate',
          x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0,
          visible: true, locked: true,
          props: { color: '#111827' },
        },
        {
          id: 'src_brb_txt',
          type: 'text',
          name: 'Title Text',
          x: 240, y: 290, w: 800, h: 120, opacity: 100, rotation: 0,
          visible: true, locked: false,
          props: {
            text: 'Starting Soon...',
            fontSize: 64,
            color: '#f8fafc',
            bgColor: 'rgba(99,102,241,0.18)',
            bold: true,
          },
        },
      ],
    },
  ];
}

function createDefaultState() {
  return {
    vps: { url: '', code: '', connected: false, obsServer: '', obsKey: '' },
    destinations: [],
    plugins: [], // OBS Plugins & Browser Widgets
    scenes: createDefaultScenes(),
    activeSceneId: 'scene_main',
    audio: { micMuted: false, micVol: 100, screenMuted: false, screenVol: 100 },
    qualityMode: 'auto',
    streamMode: 'browser',
    showWidgetFrames: true,
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_KEY);
    if (!raw) return createDefaultState();
    const parsed = JSON.parse(raw);
    const def = createDefaultState();
    const merged = {
      ...def,
      ...parsed,
      vps: { ...def.vps, ...(parsed.vps || {}) },
      audio: { ...def.audio, ...(parsed.audio || {}) },
    };
    if (!Array.isArray(merged.scenes) || !merged.scenes.length) merged.scenes = createDefaultScenes();
    if (!merged.scenes.some((s) => s.id === merged.activeSceneId)) merged.activeSceneId = merged.scenes[0].id;
    // Migrate v1 widgets -> plugins
    if (!Array.isArray(merged.plugins)) merged.plugins = [];
    if (Array.isArray(parsed.widgets) && parsed.widgets.length && !merged.plugins.length) {
      merged.plugins = parsed.widgets.map((w) => ({
        id: w.id || uid('plg'),
        name: w.name || 'Widget',
        type: 'browser_source',
        url: w.url || '',
        w: 480,
        h: 270,
        css: '',
        enabled: true,
      }));
    }
    return merged;
  } catch (_) {
    return createDefaultState();
  }
}

let appState = loadState();
let selectedSourceId = null;
let tickerOffset = 0;

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
  } catch (err) {
    console.warn('localStorage save warning:', err);
  }
}

function activeScene() {
  return appState.scenes.find((s) => s.id === appState.activeSceneId) || appState.scenes[0];
}

function selectedSource() {
  const sc = activeScene();
  return sc ? sc.sources.find((s) => s.id === selectedSourceId) || null : null;
}

// Image cache for canvas rendering
const imageCache = new Map();
function getImage(src) {
  if (!src) return null;
  if (imageCache.has(src)) return imageCache.get(src);
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = src;
  imageCache.set(src, img);
  return img;
}

// BroadcastChannel for live sync with OBS widget.html
const widgetChannel = typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('relaycast_widget')
  : null;

function getActiveLowerThird() {
  const sc = activeScene();
  const lt = sc?.sources.find((s) => s.type === 'lowerthird' && s.visible);
  if (!lt) return { title: '', subtitle: '', ticker: '', enabled: false, liveBadge: true };
  return {
    title: lt.props?.title || '',
    subtitle: lt.props?.subtitle || '',
    ticker: lt.props?.ticker || '',
    enabled: true,
    liveBadge: true,
  };
}

function pushWidgetUpdate() {
  const overlay = getActiveLowerThird();
  if (widgetChannel) widgetChannel.postMessage({ type: 'overlay', overlay, live: live.active });
  updateWidgetUrlField();
}

// Media & live streaming runtime
const media = {
  camStream: null,
  screenStream: null,
  camVideo: document.createElement('video'),
  screenVideo: document.createElement('video'),
  audioCtx: null,
  audioDest: null,
  micGain: null,
  screenGain: null,
  analyser: null,
};
media.camVideo.muted = true;
media.camVideo.playsInline = true;
media.camVideo.autoplay = true;
media.camVideo.setAttribute('playsinline', '');
media.camVideo.setAttribute('muted', '');
media.screenVideo.muted = true;
media.screenVideo.playsInline = true;
media.screenVideo.autoplay = true;
media.screenVideo.setAttribute('playsinline', '');
media.screenVideo.setAttribute('muted', '');
// Attach to DOM so browsers reliably decode video frames on every platform
const mediaSink = document.getElementById('mediaSink');
if (mediaSink) {
  mediaSink.appendChild(media.camVideo);
  mediaSink.appendChild(media.screenVideo);
}

const live = {
  active: false,
  startedAt: 0,
  ws: null,
  recorder: null,
  statusTimer: null,
  clockTimer: null,
  profileIdx: 3,
  stableTicks: 0,
  bytesSentWindow: 0,
  lastSendSample: Date.now(),
  measuredKbps: 0,
  targetStatuses: new Map(),
};

const $ = (id) => document.getElementById(id);
const canvas = $('stageCanvas');
const ctx = canvas.getContext('2d');

// Non-blocking toast notification (works even in embedded webviews where alert/confirm/prompt are blocked)
function showToast(msg, type = 'info') {
  const box = $('toastContainer');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = String(msg);
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease';
    setTimeout(() => el.remove(), 220);
  }, 3400);
}

async function copyToClipboard(text, label = 'Copied') {
  const val = String(text || '');
  if (!val) {
    showToast('Nothing to copy yet.', 'warn');
    return;
  }
  try {
    await navigator.clipboard.writeText(val);
    showToast(`${label} copied to clipboard!`, 'ok');
  } catch (_) {
    try {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(`${label} copied to clipboard!`, 'ok');
    } catch (err) {
      showToast(`Copy failed: ${err.message}`, 'err');
    }
  }
}

// Ensure active scene has a visible camera/screen source when user starts media
function ensureMediaSourceVisible(type) {
  const sc = activeScene();
  if (!sc) return;
  let existing = sc.sources.find((s) => s.type === type);
  if (!existing) {
    if (type === 'camera') {
      const hasScreen = sc.sources.some((s) => s.type === 'screen' && s.visible && media.screenStream);
      existing = createSourceByType('camera', hasScreen
        ? { x: 920, y: 400, w: 320, h: 180 }
        : { x: 0, y: 0, w: BASE_W, h: BASE_H });
      sc.sources.push(existing);
    } else {
      existing = createSourceByType('screen', { x: 0, y: 0, w: BASE_W, h: BASE_H });
      // Insert below camera/lowerthird if present
      const camIdx = sc.sources.findIndex((s) => s.type === 'camera');
      if (camIdx >= 0) sc.sources.splice(camIdx, 0, existing);
      else sc.sources.push(existing);
    }
    selectedSourceId = existing.id;
  } else {
    existing.visible = true;
  }
  saveState();
  renderSources();
  renderInspector();
}

// Security helpers
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function isSafeHttpUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch (_) {
    return false;
  }
}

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

function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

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
    document.querySelector(`.tab[data-tab="${btn.dataset.goto}"]`)?.click();
  });
});

// Canvas rendering (scales automatically to current recording profile resolution)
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

function renderSource(s, isExportFrame) {
  if (!s.visible) return;
  const p = s.props || {};
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, (s.opacity ?? 100) / 100));
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  if (s.rotation) {
    ctx.translate(cx, cy);
    ctx.rotate((s.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }

  if (s.type === 'color') {
    ctx.fillStyle = p.color || '#0f172a';
    ctx.fillRect(s.x, s.y, s.w, s.h);
  } else if (s.type === 'camera') {
    if (media.camStream && media.camVideo.readyState >= 2) {
      drawCover(media.camVideo, s.x, s.y, s.w, s.h);
      if (p.borderWidth > 0) {
        ctx.strokeStyle = p.borderColor || '#6366f1';
        ctx.lineWidth = p.borderWidth;
        ctx.strokeRect(s.x, s.y, s.w, s.h);
      }
    } else if (!isExportFrame) {
      ctx.fillStyle = 'rgba(30, 41, 59, 0.72)';
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.strokeStyle = '#6366f1';
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(s.x, s.y, s.w, s.h);
      ctx.setLineDash([]);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 18px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`📷 ${s.name}`, cx, cy + 6);
      ctx.textAlign = 'left';
    }
  } else if (s.type === 'screen') {
    if (media.screenStream && media.screenVideo.readyState >= 2) {
      drawCover(media.screenVideo, s.x, s.y, s.w, s.h);
    } else if (!isExportFrame) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.5)';
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.strokeStyle = '#334155';
      ctx.setLineDash([10, 8]);
      ctx.strokeRect(s.x, s.y, s.w, s.h);
      ctx.setLineDash([]);
      ctx.fillStyle = '#64748b';
      ctx.font = '500 22px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('🖥 Screen Share Layer (click "Share Screen")', cx, cy + 8);
      ctx.textAlign = 'left';
    }
  } else if (s.type === 'image') {
    const img = getImage(p.src);
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, s.x, s.y, s.w, s.h);
    } else if (!isExportFrame) {
      ctx.fillStyle = 'rgba(30,41,59,0.6)';
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 16px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`🖼 ${s.name}`, cx, cy + 5);
      ctx.textAlign = 'left';
    }
  } else if (s.type === 'text') {
    if (p.bgColor && p.bgColor !== 'transparent') {
      ctx.fillStyle = p.bgColor;
      ctx.fillRect(s.x, s.y, s.w, s.h);
    }
    const fontSize = Number(p.fontSize) || 40;
    ctx.fillStyle = p.color || '#f8fafc';
    ctx.font = `${p.bold === false ? '500' : '700'} ${fontSize}px Inter, system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const lines = String(p.text || 'Text Label').split('\n');
    const lh = fontSize * 1.2;
    const startY = cy - ((lines.length - 1) * lh) / 2;
    lines.forEach((line, i) => ctx.fillText(line, cx, startY + i * lh, s.w - 16));
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  } else if (s.type === 'lowerthird') {
    const accent = p.accent || '#6366f1';
    if (p.title || p.subtitle) {
      const bx = s.x + 28;
      const by = s.y + 12;
      const bw = Math.min(s.w - 56, 560);
      ctx.fillStyle = 'rgba(11, 14, 20, 0.84)';
      ctx.fillRect(bx, by, bw, 66);
      ctx.fillStyle = accent;
      ctx.fillRect(bx, by, 6, 66);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 24px Inter, system-ui, sans-serif';
      ctx.fillText(p.title || '', bx + 20, by + 30, bw - 30);
      ctx.fillStyle = '#a5b4fc';
      ctx.font = '500 16px Inter, system-ui, sans-serif';
      ctx.fillText(p.subtitle || '', bx + 20, by + 54, bw - 30);
    }
    if (p.ticker) {
      const ty = s.y + s.h - 40;
      ctx.fillStyle = 'rgba(11, 14, 20, 0.92)';
      ctx.fillRect(s.x, ty, s.w, 40);
      ctx.save();
      ctx.beginPath();
      ctx.rect(s.x, ty, s.w, 40);
      ctx.clip();
      ctx.fillStyle = '#e6edf7';
      ctx.font = '500 17px Inter, system-ui, sans-serif';
      const chunk = `${p.ticker}     •     `;
      const tw = Math.max(100, ctx.measureText(chunk).width);
      for (let x = s.x - (tickerOffset % tw); x < s.x + s.w; x += tw) {
        ctx.fillText(chunk, x, ty + 26);
      }
      ctx.restore();
    }
  } else if (s.type === 'widget' && !isExportFrame && appState.showWidgetFrames) {
    ctx.fillStyle = 'rgba(99, 102, 241, 0.14)';
    ctx.fillRect(s.x, s.y, s.w, s.h);
    ctx.strokeStyle = '#a5b4fc';
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    ctx.strokeRect(s.x, s.y, s.w, s.h);
    ctx.setLineDash([]);
    ctx.fillStyle = '#e0e7ff';
    ctx.font = '600 15px Inter, system-ui, sans-serif';
    ctx.fillText(`🧩 ${s.name}`, s.x + 12, s.y + 24);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '400 12px ui-monospace, monospace';
    ctx.fillText((p.url || 'OBS Browser Source').slice(0, 42), s.x + 12, s.y + 44);
  }

  ctx.restore();
}

function renderStage() {
  const sx = canvas.width / BASE_W;
  const sy = canvas.height / BASE_H;
  ctx.save();
  ctx.scale(sx, sy);

  ctx.fillStyle = '#070a10';
  ctx.fillRect(0, 0, BASE_W, BASE_H);

  tickerOffset += 1.4;
  const sc = activeScene();
  if (sc) {
    for (const s of sc.sources) renderSource(s, live.active);
  }

  // LIVE badge in top-right when streaming
  if (live.active) {
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(BASE_W - 110, 20, 88, 32);
    ctx.fillStyle = '#fff';
    ctx.font = '700 16px Inter, system-ui, sans-serif';
    ctx.fillText('● LIVE', BASE_W - 96, 42);
  }

  // Selection box & resize handle (only in preview, never burned into live stream)
  if (!live.active) {
    const sel = selectedSource();
    if (sel && sel.visible) {
      ctx.save();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(sel.x, sel.y, sel.w, sel.h);
      // Resize handle (bottom-right)
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(sel.x + sel.w - 14, sel.y + sel.h - 14, 14, 14);
      ctx.restore();
    }
  }

  ctx.restore();
  requestAnimationFrame(renderStage);
}
requestAnimationFrame(renderStage);

// Direct canvas drag-to-move & corner resize
let dragState = null; // { mode: 'move'|'resize', sourceId, startX, startY, origX, origY, origW, origH }

function canvasCoords(ev) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((ev.clientX - rect.left) / rect.width) * BASE_W,
    y: ((ev.clientY - rect.top) / rect.height) * BASE_H,
  };
}

canvas.addEventListener('pointerdown', (ev) => {
  if (live.active) return;
  const pt = canvasCoords(ev);
  const sc = activeScene();
  if (!sc) return;

  // Check resize handle of currently selected source first
  const cur = selectedSource();
  if (cur && cur.visible && !cur.locked) {
    if (pt.x >= cur.x + cur.w - 18 && pt.x <= cur.x + cur.w + 8 && pt.y >= cur.y + cur.h - 18 && pt.y <= cur.y + cur.h + 8) {
      dragState = { mode: 'resize', sourceId: cur.id, startX: pt.x, startY: pt.y, origX: cur.x, origY: cur.y, origW: cur.w, origH: cur.h };
      canvas.classList.add('dragging');
      canvas.setPointerCapture(ev.pointerId);
      return;
    }
  }

  // Hit-test topmost visible unlocked source
  for (let i = sc.sources.length - 1; i >= 0; i--) {
    const s = sc.sources[i];
    if (!s.visible || s.locked) continue;
    if (pt.x >= s.x && pt.x <= s.x + s.w && pt.y >= s.y && pt.y <= s.y + s.h) {
      selectedSourceId = s.id;
      dragState = { mode: 'move', sourceId: s.id, startX: pt.x, startY: pt.y, origX: s.x, origY: s.y, origW: s.w, origH: s.h };
      canvas.classList.add('dragging');
      canvas.setPointerCapture(ev.pointerId);
      renderSources();
      renderInspector();
      return;
    }
  }

  selectedSourceId = null;
  renderSources();
  renderInspector();
});

canvas.addEventListener('pointermove', (ev) => {
  if (!dragState) return;
  const s = selectedSource();
  if (!s || s.id !== dragState.sourceId) return;
  const pt = canvasCoords(ev);
  const dx = pt.x - dragState.startX;
  const dy = pt.y - dragState.startY;
  if (dragState.mode === 'move') {
    s.x = Math.round(dragState.origX + dx);
    s.y = Math.round(dragState.origY + dy);
  } else {
    s.w = Math.max(40, Math.round(dragState.origW + dx));
    s.h = Math.max(30, Math.round(dragState.origH + dy));
  }
  syncInspectorCoords(s);
});

canvas.addEventListener('pointerup', () => {
  if (!dragState) return;
  dragState = null;
  canvas.classList.remove('dragging');
  saveState();
});

// Scenes Dock
function renderScenes() {
  const list = $('scenesList');
  list.innerHTML = '';
  const scActive = activeScene();
  $('activeSceneLabel').textContent = scActive ? scActive.name : '';

  appState.scenes.forEach((sc) => {
    const el = document.createElement('div');
    el.className = `dock-item ${sc.id === appState.activeSceneId ? 'active' : ''}`;
    el.innerHTML = `
      <div class="dock-item-main">
        <span class="dock-item-title">${escapeHtml(sc.name)}</span>
      </div>
      <div class="dock-item-actions">
        <button class="icon-btn" title="Rename scene" data-ren-scene="${sc.id}">✎</button>
        <button class="icon-btn" title="Delete scene" data-del-scene="${sc.id}">✕</button>
      </div>
    `;
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      appState.activeSceneId = sc.id;
      selectedSourceId = null;
      saveState();
      renderScenes();
      renderSources();
      renderInspector();
      pushWidgetUpdate();
    });
    list.appendChild(el);
  });

  list.querySelectorAll('[data-ren-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sc = appState.scenes.find((x) => x.id === btn.dataset.renScene);
      if (!sc) return;
      const item = btn.closest('.dock-item');
      const titleEl = item?.querySelector('.dock-item-title');
      if (!titleEl) return;
      const input = document.createElement('input');
      input.type = 'text';
      input.value = sc.name;
      input.style.width = '110px';
      input.style.padding = '2px 6px';
      titleEl.replaceWith(input);
      input.focus();
      input.select();
      const finish = () => {
        const next = input.value.trim();
        if (next) sc.name = next.slice(0, 48);
        saveState();
        renderScenes();
      };
      input.addEventListener('blur', finish);
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') input.blur();
        if (ev.key === 'Escape') { input.value = sc.name; input.blur(); }
      });
    });
  });

  list.querySelectorAll('[data-del-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (appState.scenes.length <= 1) {
        showToast('At least one scene is required.', 'warn');
        return;
      }
      const id = btn.dataset.delScene;
      const removed = appState.scenes.find((x) => x.id === id);
      appState.scenes = appState.scenes.filter((x) => x.id !== id);
      if (appState.activeSceneId === id) appState.activeSceneId = appState.scenes[0].id;
      selectedSourceId = null;
      saveState();
      renderScenes();
      renderSources();
      renderInspector();
      showToast(`Deleted scene "${removed?.name || 'Scene'}".`, 'info');
    });
  });
}

$('addSceneBtn').addEventListener('click', () => {
  const sc = {
    id: uid('scene'),
    name: `Scene ${appState.scenes.length + 1}`,
    sources: [
      {
        id: uid('src'),
        type: 'color',
        name: 'Backdrop',
        x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0,
        visible: true, locked: true,
        props: { color: '#0f172a' },
      },
      {
        id: uid('src'),
        type: 'camera',
        name: 'Camera',
        x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0,
        visible: true, locked: false,
        props: { borderColor: '#6366f1', borderWidth: 0 },
      },
    ],
  };
  appState.scenes.push(sc);
  appState.activeSceneId = sc.id;
  selectedSourceId = null;
  saveState();
  renderScenes();
  renderSources();
  renderInspector();
  showToast(`Created "${sc.name}". Click ✎ to rename.`, 'ok');
});

$('dupSceneBtn').addEventListener('click', () => {
  const sc = activeScene();
  if (!sc) return;
  const copy = structuredClone(sc);
  copy.id = uid('scene');
  copy.name = `${sc.name} (Copy)`;
  copy.sources.forEach((s) => (s.id = uid('src')));
  appState.scenes.push(copy);
  appState.activeSceneId = copy.id;
  selectedSourceId = null;
  saveState();
  renderScenes();
  renderSources();
  renderInspector();
});

// Sources Dock
const SOURCE_ICONS = {
  camera: '📷',
  screen: '🖥',
  image: '🖼',
  text: 'T',
  lowerthird: '▬',
  color: '🎨',
  widget: '🧩',
};

function createSourceByType(type, overrides = {}) {
  const base = {
    id: uid('src'),
    type,
    name: overrides.name || type.toUpperCase(),
    x: 120, y: 90, w: 420, h: 240, opacity: 100, rotation: 0,
    visible: true, locked: false,
    props: {},
  };
  if (type === 'camera') {
    return { ...base, name: 'Camera', x: 920, y: 40, w: 320, h: 180, props: { borderColor: '#6366f1', borderWidth: 2 }, ...overrides };
  }
  if (type === 'screen') {
    return { ...base, name: 'Screen Share', x: 0, y: 0, w: 1280, h: 720, ...overrides };
  }
  if (type === 'text') {
    return { ...base, name: 'Text Label', x: 340, y: 280, w: 600, h: 100, props: { text: 'New Text', fontSize: 44, color: '#ffffff', bgColor: 'rgba(15,23,42,0.7)', bold: true }, ...overrides };
  }
  if (type === 'image') {
    return { ...base, name: 'Image / Logo', x: 32, y: 32, w: 180, h: 180, props: { src: '' }, ...overrides };
  }
  if (type === 'lowerthird') {
    return { ...base, name: 'Lower-Third & Ticker', x: 0, y: 580, w: 1280, h: 140, props: { title: 'Live Now', subtitle: '@yourchannel', ticker: 'Thanks for watching!', accent: '#6366f1' }, ...overrides };
  }
  if (type === 'color') {
    return { ...base, name: 'Color Block', x: 0, y: 0, w: 1280, h: 720, props: { color: '#1e1b4b' }, ...overrides };
  }
  return { ...base, name: overrides.name || 'OBS Browser Widget', x: 40, y: 40, w: 480, h: 270, props: { url: '', css: '' }, ...overrides };
}

function renderSources() {
  const list = $('sourcesList');
  list.innerHTML = '';
  const sc = activeScene();
  if (!sc || !sc.sources.length) {
    list.innerHTML = '<div class="muted tiny">No sources in this scene. Click "+ Add Source".</div>';
    return;
  }

  // Render top-most source first (just like OBS)
  for (let i = sc.sources.length - 1; i >= 0; i--) {
    const s = sc.sources[i];
    const el = document.createElement('div');
    el.className = `dock-item ${s.id === selectedSourceId ? 'active' : ''}`;
    el.innerHTML = `
      <div class="dock-item-main">
        <span>${SOURCE_ICONS[s.type] || '•'}</span>
        <span class="dock-item-title">${escapeHtml(s.name)}</span>
        <span class="dock-item-type">${escapeHtml(s.type)}</span>
      </div>
      <div class="dock-item-actions">
        <button class="icon-btn" title="Move Up (Forward)" data-up="${s.id}">▲</button>
        <button class="icon-btn" title="Move Down (Backward)" data-dn="${s.id}">▼</button>
        <button class="icon-btn ${s.visible ? 'on' : ''}" title="Toggle visibility" data-vis="${s.id}">${s.visible ? '👁' : '🚫'}</button>
        <button class="icon-btn ${s.locked ? 'on' : ''}" title="Toggle lock" data-lock="${s.id}">${s.locked ? '🔒' : '🔓'}</button>
        <button class="icon-btn" title="Delete source" data-del-src="${s.id}">✕</button>
      </div>
    `;
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectedSourceId = s.id;
      renderSources();
      renderInspector();
    });
    list.appendChild(el);
  }

  const move = (id, dir) => {
    const idx = sc.sources.findIndex((x) => x.id === id);
    const target = idx + dir;
    if (idx === -1 || target < 0 || target >= sc.sources.length) return;
    [sc.sources[idx], sc.sources[target]] = [sc.sources[target], sc.sources[idx]];
    saveState();
    renderSources();
  };

  list.querySelectorAll('[data-up]').forEach((b) => b.addEventListener('click', () => move(b.dataset.up, 1)));
  list.querySelectorAll('[data-dn]').forEach((b) => b.addEventListener('click', () => move(b.dataset.dn, -1)));
  list.querySelectorAll('[data-vis]').forEach((b) => b.addEventListener('click', () => {
    const s = sc.sources.find((x) => x.id === b.dataset.vis);
    if (s) { s.visible = !s.visible; saveState(); renderSources(); pushWidgetUpdate(); }
  }));
  list.querySelectorAll('[data-lock]').forEach((b) => b.addEventListener('click', () => {
    const s = sc.sources.find((x) => x.id === b.dataset.lock);
    if (s) { s.locked = !s.locked; saveState(); renderSources(); }
  }));
  list.querySelectorAll('[data-del-src]').forEach((b) => b.addEventListener('click', () => {
    sc.sources = sc.sources.filter((x) => x.id !== b.dataset.delSrc);
    if (selectedSourceId === b.dataset.delSrc) selectedSourceId = null;
    saveState();
    renderSources();
    renderInspector();
    pushWidgetUpdate();
  }));
}

$('addSourceBtn').addEventListener('click', () => {
  const sc = activeScene();
  if (!sc) return;
  const s = createSourceByType($('addSourceType').value);
  sc.sources.push(s);
  selectedSourceId = s.id;
  saveState();
  renderSources();
  renderInspector();
});

$('quickImageInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 1_500_000) {
    alert('Please pick an image smaller than 1.5 MB so localStorage & backups stay fast.');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const sc = activeScene();
    const s = createSourceByType('image', {
      name: file.name.slice(0, 32),
      props: { src: String(reader.result) },
    });
    sc.sources.push(s);
    selectedSourceId = s.id;
    saveState();
    renderSources();
    renderInspector();
  };
  reader.readAsDataURL(file);
});

$('toggleWidgetPreviewBtn').addEventListener('click', () => {
  appState.showWidgetFrames = !appState.showWidgetFrames;
  $('toggleWidgetPreviewBtn').textContent = `Widget Frames: ${appState.showWidgetFrames ? 'On' : 'Off'}`;
  saveState();
});

// Inspector panel
function syncInspectorCoords(s) {
  $('propX').value = s.x;
  $('propY').value = s.y;
  $('propW').value = s.w;
  $('propH').value = s.h;
}

function renderInspector() {
  const s = selectedSource();
  if (!s) {
    $('inspectorEmpty').classList.remove('hidden');
    $('inspectorBody').classList.add('hidden');
    return;
  }
  $('inspectorEmpty').classList.add('hidden');
  $('inspectorBody').classList.remove('hidden');

  $('propName').value = s.name;
  syncInspectorCoords(s);
  $('propOpacity').value = s.opacity ?? 100;
  $('propRotation').value = s.rotation ?? 0;

  const dyn = $('propDynamic');
  dyn.innerHTML = '';
  const p = (s.props ||= {});

  const addField = (label, html) => {
    const wrap = document.createElement('label');
    wrap.className = 'field';
    wrap.innerHTML = `<span>${label}</span>${html}`;
    dyn.appendChild(wrap);
    return wrap.querySelector('input, textarea');
  };

  if (s.type === 'text') {
    addField('Text Content', `<input type="text" value="${escapeHtml(p.text || '')}" />`).addEventListener('input', (e) => { p.text = e.target.value; saveState(); });
    addField('Font Size (px)', `<input type="number" min="12" max="160" value="${Number(p.fontSize) || 40}" />`).addEventListener('input', (e) => { p.fontSize = Number(e.target.value); saveState(); });
    addField('Text Color', `<input type="color" value="${escapeHtml(p.color || '#ffffff')}" />`).addEventListener('input', (e) => { p.color = e.target.value; saveState(); });
    addField('Box Color (CSS)', `<input type="text" value="${escapeHtml(p.bgColor || 'transparent')}" />`).addEventListener('input', (e) => { p.bgColor = e.target.value; saveState(); });
  } else if (s.type === 'color') {
    addField('Background Color', `<input type="color" value="${escapeHtml(p.color || '#0f172a')}" />`).addEventListener('input', (e) => { p.color = e.target.value; saveState(); });
  } else if (s.type === 'camera') {
    addField('Border Color', `<input type="color" value="${escapeHtml(p.borderColor || '#6366f1')}" />`).addEventListener('input', (e) => { p.borderColor = e.target.value; saveState(); });
    addField('Border Width (px)', `<input type="number" min="0" max="20" value="${Number(p.borderWidth) || 0}" />`).addEventListener('input', (e) => { p.borderWidth = Number(e.target.value); saveState(); });
  } else if (s.type === 'image') {
    addField('Image URL (or upload)', `<input type="url" value="${escapeHtml((p.src || '').startsWith('data:') ? '' : (p.src || ''))}" placeholder="https://.../logo.png" />`).addEventListener('change', (e) => {
      if (!e.target.value || isSafeHttpUrl(e.target.value)) { p.src = e.target.value; saveState(); }
    });
  } else if (s.type === 'lowerthird') {
    addField('Title', `<input type="text" value="${escapeHtml(p.title || '')}" />`).addEventListener('input', (e) => { p.title = e.target.value; saveState(); pushWidgetUpdate(); });
    addField('Subtitle / Handle', `<input type="text" value="${escapeHtml(p.subtitle || '')}" />`).addEventListener('input', (e) => { p.subtitle = e.target.value; saveState(); pushWidgetUpdate(); });
    addField('Scrolling Ticker', `<input type="text" value="${escapeHtml(p.ticker || '')}" />`).addEventListener('input', (e) => { p.ticker = e.target.value; saveState(); pushWidgetUpdate(); });
    addField('Accent Color', `<input type="color" value="${escapeHtml(p.accent || '#6366f1')}" />`).addEventListener('input', (e) => { p.accent = e.target.value; saveState(); });
  } else if (s.type === 'widget') {
    addField('Widget / Browser Source URL', `<input type="url" value="${escapeHtml(p.url || '')}" placeholder="https://..." />`).addEventListener('change', (e) => {
      if (!e.target.value || isSafeHttpUrl(e.target.value)) { p.url = e.target.value; saveState(); }
    });
    addField('Custom CSS', `<input type="text" value="${escapeHtml(p.css || '')}" />`).addEventListener('input', (e) => { p.css = e.target.value; saveState(); });
  }
}

['propName', 'propX', 'propY', 'propW', 'propH', 'propOpacity', 'propRotation'].forEach((id) => {
  $(id).addEventListener('input', () => {
    const s = selectedSource();
    if (!s) return;
    if (id === 'propName') s.name = $(id).value;
    if (id === 'propX') s.x = Number($(id).value) || 0;
    if (id === 'propY') s.y = Number($(id).value) || 0;
    if (id === 'propW') s.w = Math.max(20, Number($(id).value) || 20);
    if (id === 'propH') s.h = Math.max(20, Number($(id).value) || 20);
    if (id === 'propOpacity') s.opacity = Math.max(0, Math.min(100, Number($(id).value)));
    if (id === 'propRotation') s.rotation = Number($(id).value) || 0;
    saveState();
    if (id === 'propName') renderSources();
  });
});

$('propCenterBtn').addEventListener('click', () => {
  const s = selectedSource();
  if (!s) return;
  s.x = Math.round((BASE_W - s.w) / 2);
  s.y = Math.round((BASE_H - s.h) / 2);
  syncInspectorCoords(s);
  saveState();
});

$('propFullBtn').addEventListener('click', () => {
  const s = selectedSource();
  if (!s) return;
  s.x = 0; s.y = 0; s.w = BASE_W; s.h = BASE_H;
  syncInspectorCoords(s);
  saveState();
});

$('resetSourceTransformBtn').addEventListener('click', () => {
  if (!selectedSource()) {
    showToast('Select a source on the canvas or list first.', 'warn');
    return;
  }
  $('propFullBtn').click();
});

$('propDeleteBtn').addEventListener('click', () => {
  const sc = activeScene();
  if (!sc || !selectedSourceId) return;
  sc.sources = sc.sources.filter((x) => x.id !== selectedSourceId);
  selectedSourceId = null;
  saveState();
  renderSources();
  renderInspector();
});

// Media & Web Audio Mixer
function ensureAudioGraph() {
  if (!media.audioCtx) {
    media.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    media.audioDest = media.audioCtx.createMediaStreamDestination();
    media.analyser = media.audioCtx.createAnalyser();
    media.analyser.fftSize = 256;
  }
}

function connectAudioTrack(stream, kind) {
  if (!stream.getAudioTracks().length) return;
  ensureAudioGraph();
  const src = media.audioCtx.createMediaStreamSource(stream);
  const gain = media.audioCtx.createGain();
  if (kind === 'mic') {
    gain.gain.value = appState.audio.micMuted ? 0 : appState.audio.micVol / 100;
    media.micGain = gain;
    src.connect(gain);
    gain.connect(media.analyser);
    gain.connect(media.audioDest);
    startAudioMeter();
  } else {
    gain.gain.value = appState.audio.screenMuted ? 0 : appState.audio.screenVol / 100;
    media.screenGain = gain;
    src.connect(gain);
    gain.connect(media.audioDest);
  }
}

function startAudioMeter() {
  if (!media.analyser) return;
  const data = new Uint8Array(media.analyser.frequencyBinCount);
  const loop = () => {
    if (!media.camStream) { $('audioMeterFill').style.width = '0%'; return; }
    media.analyser.getByteFrequencyData(data);
    const avg = data.reduce((a, b) => a + b, 0) / data.length;
    const pct = Math.min(100, Math.round((avg / 140) * 100));
    $('audioMeterFill').style.width = `${appState.audio.micMuted ? 0 : pct}%`;
    requestAnimationFrame(loop);
  };
  loop();
}

function applyAudioUi() {
  $('micVolSlider').value = appState.audio.micVol;
  $('screenVolSlider').value = appState.audio.screenVol;
  $('toggleMicBtn').textContent = appState.audio.micMuted ? 'Unmute' : 'Mute';
  $('toggleScreenAudioBtn').textContent = appState.audio.screenMuted ? 'Unmute' : 'Mute';
  if (media.micGain) media.micGain.gain.value = appState.audio.micMuted ? 0 : appState.audio.micVol / 100;
  if (media.screenGain) media.screenGain.gain.value = appState.audio.screenMuted ? 0 : appState.audio.screenVol / 100;
}

$('micVolSlider').addEventListener('input', (e) => { appState.audio.micVol = Number(e.target.value); applyAudioUi(); saveState(); });
$('screenVolSlider').addEventListener('input', (e) => { appState.audio.screenVol = Number(e.target.value); applyAudioUi(); saveState(); });
$('toggleMicBtn').addEventListener('click', () => { appState.audio.micMuted = !appState.audio.micMuted; applyAudioUi(); saveState(); });
$('toggleScreenAudioBtn').addEventListener('click', () => { appState.audio.screenMuted = !appState.audio.screenMuted; applyAudioUi(); saveState(); });

async function toggleCamera() {
  if (media.camStream) {
    media.camStream.getTracks().forEach((t) => t.stop());
    media.camStream = null;
    media.camVideo.srcObject = null;
    $('toggleCamBtn').textContent = 'Start Camera';
    showToast('Camera stopped.', 'info');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('Camera API unavailable. Open this site over HTTPS (or localhost).', 'err');
    return;
  }
  try {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
        audio: true,
      });
    } catch (firstErr) {
      // Retry video-only if mic is missing or blocked
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
        audio: false,
      });
      showToast('Microphone unavailable — camera started without mic.', 'warn');
    }
    media.camStream = stream;
    media.camVideo.srcObject = stream;
    await media.camVideo.play().catch(() => {});
    if (stream.getAudioTracks().length) {
      connectAudioTrack(stream, 'mic');
      if (media.audioCtx && media.audioCtx.state === 'suspended') {
        media.audioCtx.resume().catch(() => {});
      }
    }
    ensureMediaSourceVisible('camera');
    $('toggleCamBtn').textContent = 'Stop Camera';
    showToast('Camera is active!', 'ok');
  } catch (err) {
    const msg = err.name === 'NotAllowedError'
      ? 'Camera permission denied. Allow camera access in browser settings.'
      : err.name === 'NotFoundError'
      ? 'No camera device found.'
      : `Camera error: ${err.message}`;
    showToast(msg, 'err');
  }
}

async function toggleScreen() {
  if (media.screenStream) {
    media.screenStream.getTracks().forEach((t) => t.stop());
    media.screenStream = null;
    media.screenVideo.srcObject = null;
    $('toggleScreenBtn').textContent = 'Share Screen';
    showToast('Screen share stopped.', 'info');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    showToast('Screen share API unavailable in this browser/webview.', 'err');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30 } },
      audio: true,
    });
    media.screenStream = stream;
    media.screenVideo.srcObject = stream;
    await media.screenVideo.play().catch(() => {});
    if (stream.getAudioTracks().length) {
      connectAudioTrack(stream, 'screen');
      if (media.audioCtx && media.audioCtx.state === 'suspended') {
        media.audioCtx.resume().catch(() => {});
      }
    }
    ensureMediaSourceVisible('screen');
    $('toggleScreenBtn').textContent = 'Stop Screen';
    showToast('Screen share is active!', 'ok');
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      media.screenStream = null;
      media.screenVideo.srcObject = null;
      $('toggleScreenBtn').textContent = 'Share Screen';
    });
  } catch (err) {
    if (err.name === 'NotAllowedError') {
      showToast('Screen share cancelled or blocked by browser.', 'warn');
    } else {
      showToast(`Screen share error: ${err.message}`, 'err');
    }
  }
}

$('toggleCamBtn').addEventListener('click', toggleCamera);
$('toggleScreenBtn').addEventListener('click', toggleScreen);

$('streamModeSelect').value = appState.streamMode;
$('streamModeSelect').addEventListener('change', (e) => { appState.streamMode = e.target.value; saveState(); });
$('qualityModeSelect').value = appState.qualityMode;
$('qualityModeSelect').addEventListener('change', (e) => { appState.qualityMode = e.target.value; saveState(); applyQualityLabel(); });

// OBS Plugins & Browser Widgets Manager (CRUD + Search + Add to Scene)
function renderPlugins() {
  const box = $('customWidgetsList');
  const query = ($('pluginSearchInput').value || '').trim().toLowerCase();
  box.innerHTML = '';

  const filtered = appState.plugins.filter((p) => {
    if (!query) return true;
    return `${p.name} ${p.type} ${p.url} ${p.css}`.toLowerCase().includes(query);
  });

  if (!filtered.length) {
    box.innerHTML = '<p class="muted small">No OBS plugins/widgets yet. Add one above or import an OBS Scene Collection JSON.</p>';
    return;
  }

  for (const w of filtered) {
    const el = document.createElement('div');
    el.className = 'dest-item';
    el.innerHTML = `
      <div>
        <div class="dest-name">${escapeHtml(w.name)} <span class="status-tag">${escapeHtml(w.type)}</span></div>
        <div class="dest-sub">${escapeHtml(w.url || '(no URL — plugin config)')} • ${w.w || 480}×${w.h || 270}</div>
      </div>
      <div class="row-gap wrap">
        <button class="btn btn-xs btn-primary" data-add-plg-scene="${w.id}">Add to Scene</button>
        <button class="btn btn-xs btn-ghost" data-edit-plg="${w.id}">Edit</button>
        <button class="btn btn-xs btn-ghost" data-copy-plg="${w.id}">Copy URL</button>
        <button class="btn btn-xs btn-danger-ghost" data-del-plg="${w.id}">Delete</button>
      </div>
    `;
    box.appendChild(el);
  }

  box.querySelectorAll('[data-add-plg-scene]').forEach((b) => b.addEventListener('click', () => {
    const w = appState.plugins.find((x) => x.id === b.dataset.addPlgScene);
    if (!w) return;
    const sc = activeScene();
    const s = createSourceByType('widget', {
      name: w.name,
      w: Number(w.w) || 480,
      h: Number(w.h) || 270,
      props: { url: w.url || '', css: w.css || '' },
    });
    sc.sources.push(s);
    selectedSourceId = s.id;
    saveState();
    renderSources();
    renderInspector();
    document.querySelector('.tab[data-tab="studio"]')?.click();
  }));

  box.querySelectorAll('[data-edit-plg]').forEach((b) => b.addEventListener('click', () => {
    const w = appState.plugins.find((x) => x.id === b.dataset.editPlg);
    if (!w) return;
    $('pluginEditId').value = w.id;
    $('pluginName').value = w.name;
    $('pluginType').value = w.type || 'browser_source';
    $('pluginUrl').value = w.url || '';
    $('pluginW').value = w.w || 480;
    $('pluginH').value = w.h || 270;
    $('pluginCss').value = w.css || '';
    $('pluginSubmitBtn').textContent = 'Update Plugin';
    $('pluginCancelEditBtn').classList.remove('hidden');
  }));

  box.querySelectorAll('[data-copy-plg]').forEach((b) => b.addEventListener('click', () => {
    const w = appState.plugins.find((x) => x.id === b.dataset.copyPlg);
    if (w && w.url) copyToClipboard(w.url, 'Widget URL');
    else showToast('No URL saved for this plugin.', 'warn');
  }));

  box.querySelectorAll('[data-del-plg]').forEach((b) => b.addEventListener('click', () => {
    appState.plugins = appState.plugins.filter((x) => x.id !== b.dataset.delPlg);
    saveState();
    renderPlugins();
  }));
}

$('pluginSearchInput').addEventListener('input', renderPlugins);
$('pluginCancelEditBtn').addEventListener('click', () => {
  $('pluginForm').reset();
  $('pluginEditId').value = '';
  $('pluginSubmitBtn').textContent = 'Save Plugin';
  $('pluginCancelEditBtn').classList.add('hidden');
});

$('pluginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const rawUrl = $('pluginUrl').value.trim();
  if (rawUrl && !isSafeHttpUrl(rawUrl)) {
    alert('URL must start with https:// or http://');
    return;
  }
  const editId = $('pluginEditId').value;
  const entry = {
    id: editId || uid('plg'),
    name: $('pluginName').value.trim(),
    type: $('pluginType').value,
    url: rawUrl,
    w: Math.max(50, Number($('pluginW').value) || 480),
    h: Math.max(50, Number($('pluginH').value) || 270),
    css: $('pluginCss').value.trim(),
    enabled: true,
  };
  if (editId) {
    const idx = appState.plugins.findIndex((x) => x.id === editId);
    if (idx !== -1) appState.plugins[idx] = entry;
  } else {
    appState.plugins.push(entry);
  }
  saveState();
  $('pluginForm').reset();
  $('pluginEditId').value = '';
  $('pluginSubmitBtn').textContent = 'Save Plugin';
  $('pluginCancelEditBtn').classList.add('hidden');
  renderPlugins();
});

// Full Studio Backup & OBS Scene Collection Import/Export
function setBackupMsg(msg) {
  const el = $('backupStatusMsg');
  if (el) el.textContent = msg;
}

function exportFullBackup() {
  const includeKeys = $('backupIncludeKeys').checked;
  if (includeKeys && !confirm('Backup will include PLAINTEXT RTMP stream keys. Keep this file private and NEVER upload it to GitHub. Continue?')) {
    return;
  }
  const payload = {
    format: 'relaycast_full_backup',
    version: 2,
    exportedAt: new Date().toISOString(),
    scenes: appState.scenes,
    activeSceneId: appState.activeSceneId,
    plugins: appState.plugins,
    audio: appState.audio,
    qualityMode: appState.qualityMode,
    destinations: includeKeys
      ? appState.destinations
      : appState.destinations.map(({ key, ...rest }) => ({ ...rest, key: '' })),
  };
  downloadJson(payload, `relaycast-full-backup-${new Date().toISOString().slice(0, 10)}.json`);
  setBackupMsg(`Exported full backup (${appState.scenes.length} scenes, ${appState.plugins.length} plugins${includeKeys ? ', with keys' : ', keys stripped'}).`);
}

function exportObsCollection() {
  const sources = [];
  for (const plg of appState.plugins) {
    if (!plg.url) continue;
    sources.push({
      id: 'browser_source',
      name: plg.name,
      settings: {
        url: plg.url,
        width: plg.w || 480,
        height: plg.h || 270,
        css: plg.css || '',
        shutdown: false,
      },
    });
  }
  for (const sc of appState.scenes) {
    const items = sc.sources.map((s) => ({
      name: s.name,
      visible: !!s.visible,
      locked: !!s.locked,
      pos: { x: s.x, y: s.y },
      bounds: { x: s.w, y: s.h },
      rot: s.rotation || 0,
    }));
    sources.push({
      id: 'scene',
      name: sc.name,
      settings: { items },
    });
    for (const s of sc.sources) {
      if (s.type === 'text') {
        sources.push({ id: 'text_ft2_source_v2', name: s.name, settings: { text: s.props?.text || '' } });
      } else if (s.type === 'widget' && s.props?.url) {
        sources.push({
          id: 'browser_source',
          name: s.name,
          settings: { url: s.props.url, width: s.w, height: s.h, css: s.props.css || '' },
        });
      }
    }
  }
  const obsJson = {
    name: 'RelayCast Export',
    current_scene: activeScene()?.name || 'Main Stream',
    scene_order: appState.scenes.map((sc) => ({ name: sc.name })),
    sources,
  };
  downloadJson(obsJson, `relaycast-obs-scene-collection.json`);
  setBackupMsg('Exported OBS Studio Scene Collection JSON!');
}

function importAnyBackupOrObs(data) {
  const merge = $('importMergeMode').checked;

  // Case 1: RelayCast Full Backup
  if (data && data.format === 'relaycast_full_backup') {
    const sCount = Array.isArray(data.scenes) ? data.scenes.length : 0;
    const pCount = Array.isArray(data.plugins) ? data.plugins.length : 0;
    if (!confirm(`Import RelayCast backup?\nScenes: ${sCount}\nPlugins/Widgets: ${pCount}\nMode: ${merge ? 'MERGE' : 'REPLACE'}`)) return;
    if (Array.isArray(data.scenes) && data.scenes.length) {
      appState.scenes = merge ? [...appState.scenes, ...data.scenes.map((sc) => ({ ...sc, id: uid('scene') }))] : data.scenes;
      appState.activeSceneId = appState.scenes[0].id;
    }
    if (Array.isArray(data.plugins)) {
      const safePlugins = data.plugins.filter((p) => !p.url || isSafeHttpUrl(p.url));
      appState.plugins = merge ? [...appState.plugins, ...safePlugins.map((p) => ({ ...p, id: uid('plg') }))] : safePlugins;
    }
    if (Array.isArray(data.destinations) && data.destinations.length) {
      const validDests = data.destinations.filter((d) => /^rtmps?:\/\//i.test(d.server || ''));
      if (validDests.length) {
        appState.destinations = merge ? [...appState.destinations, ...validDests] : validDests;
      }
    }
    if (data.audio) appState.audio = { ...appState.audio, ...data.audio };
    if (data.qualityMode) appState.qualityMode = data.qualityMode;
    selectedSourceId = null;
    saveState();
    refreshAllUi();
    setBackupMsg(`Imported RelayCast backup (${sCount} scenes, ${pCount} plugins).`);
    return;
  }

  // Case 2: OBS Studio Scene Collection JSON
  if (data && Array.isArray(data.sources) && (data.scene_order || data.current_scene)) {
    const obsSources = data.sources;
    const importedPlugins = [];
    const importedScenes = [];
    const sourceByName = new Map(obsSources.map((s) => [s.name, s]));

    for (const src of obsSources) {
      const kind = String(src.id || '').toLowerCase();
      if (kind.includes('browser_source')) {
        const u = src.settings?.url || '';
        if (!u || isSafeHttpUrl(u)) {
          importedPlugins.push({
            id: uid('plg'),
            name: String(src.name || 'OBS Browser Source').slice(0, 60),
            type: 'browser_source',
            url: u,
            w: Number(src.settings?.width) || 480,
            h: Number(src.settings?.height) || 270,
            css: String(src.settings?.css || ''),
            enabled: true,
          });
        }
      } else if (kind === 'scene') {
        const items = Array.isArray(src.settings?.items) ? src.settings.items : [];
        const mapped = items.map((it) => {
          const ref = sourceByName.get(it.name) || {};
          const rk = String(ref.id || '').toLowerCase();
          let type = 'widget';
          let props = { url: '', css: '' };
          if (rk.includes('text')) {
            type = 'text';
            props = { text: ref.settings?.text || it.name, fontSize: 40, color: '#f8fafc', bgColor: 'transparent', bold: true };
          } else if (rk.includes('browser')) {
            const u = ref.settings?.url || '';
            type = 'widget';
            props = { url: isSafeHttpUrl(u) ? u : '', css: ref.settings?.css || '' };
          } else if (rk.includes('dshow') || rk.includes('v4l2') || rk.includes('video_capture')) {
            type = 'camera';
            props = { borderColor: '#6366f1', borderWidth: 2 };
          } else if (rk.includes('monitor') || rk.includes('window') || rk.includes('display') || rk.includes('xshm')) {
            type = 'screen';
            props = {};
          } else if (rk.includes('color')) {
            type = 'color';
            props = { color: '#0f172a' };
          }
          return {
            id: uid('src'),
            type,
            name: String(it.name || 'Source').slice(0, 48),
            x: Math.round(it.pos?.x || 0),
            y: Math.round(it.pos?.y || 0),
            w: Math.max(40, Math.round(it.bounds?.x || ref.settings?.width || 480)),
            h: Math.max(30, Math.round(it.bounds?.y || ref.settings?.height || 270)),
            opacity: 100,
            rotation: Math.round(it.rot || 0),
            visible: it.visible !== false,
            locked: !!it.locked,
            props,
          };
        });
        importedScenes.push({
          id: uid('scene'),
          name: String(src.name || 'OBS Scene').slice(0, 48),
          sources: mapped,
        });
      }
    }

    if (!confirm(`Import OBS Scene Collection "${data.name || 'OBS'}"?\nMapped ${importedScenes.length} scenes & ${importedPlugins.length} browser widgets.`)) return;
    if (importedPlugins.length) appState.plugins = merge ? [...appState.plugins, ...importedPlugins] : importedPlugins;
    if (importedScenes.length) {
      appState.scenes = merge ? [...appState.scenes, ...importedScenes] : importedScenes;
      appState.activeSceneId = appState.scenes[0].id;
    }
    selectedSourceId = null;
    saveState();
    refreshAllUi();
    setBackupMsg(`Imported OBS Scene Collection (${importedScenes.length} scenes, ${importedPlugins.length} browser widgets).`);
    return;
  }

  // Case 3: Plugins-only array
  if (Array.isArray(data)) {
    const safePlugins = data.filter((p) => p && p.name && (!p.url || isSafeHttpUrl(p.url))).map((p) => ({
      id: uid('plg'),
      name: String(p.name).slice(0, 60),
      type: p.type || 'browser_source',
      url: p.url || '',
      w: Number(p.w) || 480,
      h: Number(p.h) || 270,
      css: String(p.css || ''),
      enabled: p.enabled !== false,
    }));
    if (!safePlugins.length) throw new Error('No valid plugin/widget entries found.');
    appState.plugins = merge ? [...appState.plugins, ...safePlugins] : safePlugins;
    saveState();
    renderPlugins();
    setBackupMsg(`Imported ${safePlugins.length} plugins/widgets.`);
    return;
  }

  throw new Error('Unrecognized JSON format. Use a RelayCast backup or OBS Scene Collection JSON.');
}

async function handleFileImport(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    const json = JSON.parse(await file.text());
    importAnyBackupOrObs(json);
  } catch (err) {
    alert(`Import failed: ${err.message}`);
  }
}

$('topExportBtn').addEventListener('click', exportFullBackup);
$('exportFullBackupBtn').addEventListener('click', exportFullBackup);
$('exportObsCollectionBtn').addEventListener('click', exportObsCollection);
$('exportPluginsOnlyBtn').addEventListener('click', () => {
  downloadJson(appState.plugins, 'relaycast-plugins-backup.json');
  setBackupMsg(`Exported ${appState.plugins.length} plugins/widgets.`);
});
$('topImportInput').addEventListener('change', (e) => handleFileImport(e.target));
$('importFullBackupInput').addEventListener('change', (e) => handleFileImport(e.target));
$('importObsCollectionInput').addEventListener('change', (e) => handleFileImport(e.target));
$('importPluginsOnlyInput').addEventListener('change', (e) => handleFileImport(e.target));

$('resetAllDataBtn').addEventListener('click', () => {
  if (!confirm('Reset ALL scenes, sources, plugins, and destinations in this browser?')) return;
  localStorage.removeItem(STORAGE_KEY);
  appState = createDefaultState();
  selectedSourceId = null;
  refreshAllUi();
  setBackupMsg('Studio reset to defaults.');
});

// Destinations CRUD (localStorage only)
function fullRtmpUrl(d) {
  const s = (d.server || '').trim();
  const k = (d.key || '').trim();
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
    const empty = '<p class="muted small">No destinations yet. Add YouTube, Facebook, or custom RTMP keys.</p>';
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
        <button class="btn btn-xs btn-danger-ghost" data-del="${d.id}">Delete</button>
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

  document.querySelectorAll('[data-toggle]').forEach((cb) => cb.addEventListener('change', (e) => {
    const target = appState.destinations.find((x) => x.id === e.target.dataset.toggle);
    if (target) { target.enabled = e.target.checked; saveState(); renderDestinations(); }
  }));

  document.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', (e) => {
    appState.destinations = appState.destinations.filter((x) => x.id !== e.target.dataset.del);
    saveState();
    renderDestinations();
  }));

  updateGoLiveButton();
}

$('destPreset').addEventListener('change', (e) => { $('destServer').value = PRESETS[e.target.value] || ''; });
$('addDestForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const server = $('destServer').value.trim();
  if (!/^rtmps?:\/\//i.test(server)) return alert('Server URL must start with rtmp:// or rtmps://');
  appState.destinations.push({
    id: uid('dest'),
    platform: $('destPreset').value,
    name: $('destName').value.trim(),
    server,
    key: $('destKey').value.trim(),
    enabled: true,
  });
  saveState();
  $('destName').value = '';
  $('destKey').value = '';
  renderDestinations();
});

$('exportBtn').addEventListener('click', () => {
  if (!confirm('This JSON contains PLAINTEXT RTMP stream keys. Store securely and NEVER commit to GitHub. Continue?')) return;
  downloadJson(appState.destinations, 'relaycast-destinations-backup.json');
});

$('importInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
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
});

// VPS Pairing & API (Hardened with one-time WS ticket)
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
  if (appState.vps.connected) {
    pill.classList.add('ok');
    $('vpsStatusText').textContent = 'VPS Connected';
    $('obsServerField').value = appState.vps.obsServer || 'rtmp://<YOUR_VPS_IP>:1935/live';
    $('obsKeyField').value = appState.vps.obsKey || '';
    if (info && info.system) {
      $('vpsMetaBox').innerHTML = `
        <strong>Connected!</strong><br/>
        Arch: <code>${escapeHtml(info.system.arch)}</code> (${info.system.cpuCount} vCPU)<br/>
        RAM: ${info.system.freeMemMb} MB free / ${info.system.totalMemMb} MB<br/>
        Disk free: ${info.system.diskFreeGb ?? '?'} GB<br/>
        FFmpeg: ${info.system.ffmpeg ? '✅ Ready' : '❌ Missing'}
      `;
    }
  } else {
    pill.classList.remove('ok');
    $('vpsStatusText').textContent = 'VPS Disconnected';
    $('obsServerField').value = 'Connect VPS first...';
    $('obsKeyField').value = 'Connect VPS first...';
    $('vpsMetaBox').innerHTML = '<p class="muted">Not connected yet.</p>';
  }
  updateGoLiveButton();
}

$('pairForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const candidate = normalizeVpsUrl($('vpsUrlInput').value);
  if (!isAllowedVpsUrl(candidate)) return alert('VPS URL must use https:// (http:// only allowed for localhost).');
  appState.vps.url = candidate;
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

$('disconnectVpsBtn').addEventListener('click', () => { appState.vps.connected = false; saveState(); updateVpsUi(); });
$('copyInstallBtn').addEventListener('click', () => copyToClipboard($('vpsInstallCmd').textContent, 'Setup command'));
$('copyObsServerBtn').addEventListener('click', () => copyToClipboard($('obsServerField').value, 'OBS Server'));
$('copyObsKeyBtn').addEventListener('click', () => copyToClipboard($('obsKeyField').value, 'OBS Key'));

function updateWidgetUrlField() {
  const ov = getActiveLowerThird();
  const params = new URLSearchParams({
    title: ov.title,
    subtitle: ov.subtitle,
    ticker: ov.ticker,
    show: ov.enabled ? '1' : '0',
    live: live.active ? '1' : '0',
  });
  const baseUrl = new URL('widget.html', window.location.href).toString();
  const full = `${baseUrl}#${params.toString()}`;
  $('widgetUrlField').value = full;
  $('openWidgetLink').href = full;
}

$('copyWidgetUrlBtn').addEventListener('click', () => copyToClipboard($('widgetUrlField').value, 'Widget URL'));
$('syncWidgetBtn').addEventListener('click', () => { pushWidgetUpdate(); showToast('Overlay pushed to OBS widget!', 'ok'); });

// Adaptive Quality & MediaRecorder
function currentProfile() {
  if (appState.qualityMode !== 'auto') return PROFILES.find((p) => p.id === appState.qualityMode) || PROFILES[3];
  return PROFILES[Math.max(0, Math.min(3, live.profileIdx))];
}

function applyQualityLabel() {
  const p = currentProfile();
  $('qualityText').textContent = `${appState.qualityMode === 'auto' ? 'Auto' : 'Manual'} (${p.label})`;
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
  if (media.audioDest && media.audioDest.stream.getAudioTracks().length) {
    media.audioDest.stream.getAudioTracks().forEach((t) => tracks.push(t));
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
  const opts = { videoBitsPerSecond: p.videoBps, audioBitsPerSecond: p.audioBps };
  if (mime) opts.mimeType = mime;
  const rec = new MediaRecorder(stream, opts);
  rec.ondataavailable = (ev) => {
    if (!live.active || !ev.data || ev.data.size === 0 || !live.ws || live.ws.readyState !== WebSocket.OPEN) return;
    if (appState.qualityMode === 'auto') {
      const buffered = live.ws.bufferedAmount;
      if (buffered > 1_200_000 && live.profileIdx > 0) {
        live.profileIdx -= 1; live.stableTicks = 0; applyQualityLabel(); startRecorderOnWs(mime); return;
      } else if (buffered < 180_000) {
        live.stableTicks += 1;
        if (live.stableTicks >= 45 && live.profileIdx < 3) {
          live.profileIdx += 1; live.stableTicks = 0; applyQualityLabel(); startRecorderOnWs(mime); return;
        }
      }
    }
    live.ws.send(ev.data);
    live.bytesSentWindow += ev.data.size;
  };
  rec.start(500);
  live.recorder = rec;
}

function updateGoLiveButton() {
  const enabledCount = appState.destinations.filter((d) => d.enabled).length;
  const btn = $('goLiveBtn');
  const blocked = !appState.vps.connected || enabledCount === 0 || live.active;
  btn.disabled = blocked;
  if (!appState.vps.connected) {
    btn.title = 'Connect your VPS first (VPS Connect tab)';
  } else if (enabledCount === 0) {
    btn.title = 'Add & enable at least 1 RTMP destination (Destinations tab)';
  } else {
    btn.title = 'Start live relay';
  }
}

async function goLive() {
  const targets = appState.destinations.filter((d) => d.enabled).map((d) => ({ id: d.id, name: d.name, url: fullRtmpUrl(d) }));
  if (!targets.length) return alert('Enable at least one destination first.');
  const mode = appState.streamMode;
  const chosen = pickMimeType();

  try {
    await vpsFetch('/api/stream/start', {
      method: 'POST',
      body: JSON.stringify({ mode, codecHint: mode === 'obs' ? 'h264' : chosen.codec, targets }),
    });
    if (mode === 'browser') {
      const { ticket } = await vpsFetch('/api/ws-ticket', { method: 'POST' });
      const wsBase = normalizeVpsUrl(appState.vps.url).replace(/^http/i, 'ws');
      const ws = new WebSocket(`${wsBase}/ws/ingest?ticket=${encodeURIComponent(ticket)}`);
      live.ws = ws;
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('WebSocket ingest failed')); });
      live.profileIdx = 3;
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
      $('liveTimerText').textContent = `LIVE ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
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
  if (live.recorder) { try { live.recorder.stop(); } catch (_) {} live.recorder = null; }
  if (live.ws) { try { live.ws.close(); } catch (_) {} live.ws = null; }
  if (appState.vps.connected) { try { await vpsFetch('/api/stream/stop', { method: 'POST' }); } catch (_) {} }
  live.targetStatuses.clear();
  $('goLiveBtn').classList.remove('hidden');
  $('stopLiveBtn').classList.add('hidden');
  $('liveTimerPill').classList.add('hidden');
  $('stageBadge').textContent = 'PREVIEW';
  $('stageBadge').classList.remove('live');
  $('bitrateText').textContent = '0 kbps';
  canvas.width = BASE_W;
  canvas.height = BASE_H;
  renderDestinations();
  updateGoLiveButton();
  pushWidgetUpdate();
}

$('goLiveBtn').addEventListener('click', goLive);
$('stopLiveBtn').addEventListener('click', stopLive);

function refreshAllUi() {
  $('vpsUrlInput').value = appState.vps.url;
  $('vpsCodeInput').value = appState.vps.code;
  $('streamModeSelect').value = appState.streamMode;
  $('qualityModeSelect').value = appState.qualityMode;
  $('toggleWidgetPreviewBtn').textContent = `Widget Frames: ${appState.showWidgetFrames ? 'On' : 'Off'}`;
  applyAudioUi();
  applyQualityLabel();
  renderScenes();
  renderSources();
  renderInspector();
  renderPlugins();
  renderDestinations();
  updateWidgetUrlField();
}

refreshAllUi();

if (appState.vps.url && appState.vps.code) {
  vpsFetch('/api/status')
    .then((data) => {
      appState.vps.connected = true;
      appState.vps.obsServer = data.obs?.rtmpUrl || '';
      appState.vps.obsKey = data.obs?.streamKey || '';
      saveState();
      updateVpsUi(data);
    })
    .catch(() => { appState.vps.connected = false; updateVpsUi(); });
} else {
  updateVpsUi();
}
