'use strict';

/**
 * RelayCast — Browser Multistream Studio (Streamlabs-style Home + 100vh Studio)
 * Zero emojis — crisp inline SVG icons.
 * Categories: Sources, Layouts, Intro Templates, Scene Colors, Audio, Properties.
 */

const STORAGE_KEY = 'relaycast_state_v2';
const LEGACY_KEY = 'relaycast_state_v1';
const PREVIEW_SCALE = 1.5; // Render preview at native Full HD (1920x1080 / 1080x1920) while keeping 1280x720 coordinates
let BASE_W = 1280;
let BASE_H = 720;
let drawModeOn = false;
let drawingNow = false;
let copiedSourceStyle = null;
const sourceAnimStart = new Map(); // sourceId -> timestamp for entrance animation
const websiteTabStreams = new Map(); // sourceId -> { stream, video } for real canvas green-screen capture
const websiteFrameEls = new Map();   // sourceId -> { wrap, frame, key, bundle }
const localHtmlCache = new Map();    // htmlMediaId -> raw HTML string OR JSON bundle object
const localHtmlLoading = new Set();

const LOCAL_EXT_MIME = {
  html: 'text/html', htm: 'text/html', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png',
  apng: 'image/apng', avif: 'image/avif', bmp: 'image/bmp', jfif: 'image/jpeg',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2',
  ttf: 'font/ttf', otf: 'font/otf', mp3: 'audio/mpeg', wav: 'audio/wav',
  ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
  txt: 'text/plain', xml: 'application/xml', wasm: 'application/wasm',
};
const LOCAL_SKIP_RE = /(?:^|\/)(?:node_modules|\.git|__MACOSX)(?:\/|$)|(?:^|\/)(?:\.DS_Store|Thumbs\.db)$/i;
const MAX_LOCAL_BUNDLE_BYTES = 25 * 1024 * 1024;

function guessLocalMime(name, fallbackType) {
  const ext = (String(name || '').split('.').pop() || '').toLowerCase();
  if (ext && LOCAL_EXT_MIME[ext]) return LOCAL_EXT_MIME[ext];
  if (fallbackType && fallbackType !== 'application/octet-stream') return fallbackType;
  return 'application/octet-stream';
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(r.error || new Error('File read error'));
    r.readAsDataURL(file);
  });
}

function parseCachedLocalBundle(rawText) {
  const txt = String(rawText || '');
  if (txt.startsWith('{"__rcBundle":1')) {
    try { return JSON.parse(txt); } catch (_) {}
  }
  return { __rcBundle: 1, entryName: 'index.html', html: txt, files: {} };
}

async function buildLocalHtmlBundle(fileList) {
  const all = Array.from(fileList || []).filter((f) => {
    const rel = (f.webkitRelativePath || f.name || '').replace(/\\/g, '/');
    return rel && !LOCAL_SKIP_RE.test(rel);
  });
  if (!all.length) throw new Error('No files selected.');

  // Strip common top-level folder prefix when picking a directory
  let stripPrefix = '';
  const relPaths = all.map((f) => (f.webkitRelativePath || f.name).replace(/\\/g, '/').replace(/^\/+/, ''));
  if (relPaths.every((rp) => rp.includes('/'))) {
    const firstDir = relPaths[0].split('/')[0] + '/';
    if (relPaths.every((rp) => rp.startsWith(firstDir))) stripPrefix = firstDir;
  }

  let totalBytes = 0;
  const normFiles = all.map((f, i) => {
    const rel = stripPrefix ? relPaths[i].slice(stripPrefix.length) : relPaths[i];
    totalBytes += f.size || 0;
    return { file: f, rel: rel.replace(/^\/+/, '') };
  }).filter((item) => item.rel);

  if (totalBytes > MAX_LOCAL_BUNDLE_BYTES) {
    throw new Error(`Folder/files too large (${(totalBytes / 1048576).toFixed(1)} MB). Max is 25 MB.`);
  }

  // Pick entry HTML: prefer root index.html/htm, else shallowest .html/.htm
  const htmlCandidates = normFiles.filter((it) => /\.(?:html|htm)$/i.test(it.rel));
  if (!htmlCandidates.length) throw new Error('No .html / .htm file found in the selection.');
  htmlCandidates.sort((a, b) => {
    const aIdx = /(?:^|\/)index\.html?$/i.test(a.rel) ? 0 : 1;
    const bIdx = /(?:^|\/)index\.html?$/i.test(b.rel) ? 0 : 1;
    if (aIdx !== bIdx) return aIdx - bIdx;
    const aDepth = a.rel.split('/').length;
    const bDepth = b.rel.split('/').length;
    if (aDepth !== bDepth) return aDepth - bDepth;
    return a.rel.localeCompare(b.rel);
  });
  const entry = htmlCandidates[0];
  const html = await entry.file.text();

  const files = {};
  for (const item of normFiles) {
    if (item.rel === entry.rel) continue;
    const mime = guessLocalMime(item.rel, item.file.type);
    const isText = /\.(?:html?|css|m?js|cjs|json|svg|xml|txt)$/i.test(item.rel)
      || /^(?:text\/|application\/(?:(?:x-)?javascript|ecmascript|json|xml)|image\/svg\+xml)/i.test(mime);
    if (isText) {
      files[item.rel] = { mime, text: await item.file.text() };
    } else {
      files[item.rel] = { mime, dataUrl: await readFileAsDataUrl(item.file) };
    }
  }
  const extraCount = Object.keys(files).length;
  const bundle = { __rcBundle: 1, entryName: entry.rel, html, files };
  return {
    bundle,
    label: extraCount > 0 ? `${entry.rel} (+${extraCount} files)` : entry.rel,
    extraCount,
  };
}

function getChromaPayload(p) {
  return {
    type: 'rc-chroma',
    enabled: !!p?.chromaEnabled,
    color: String(p?.chromaColor || '#00ff00').toLowerCase(),
    similarity: Number(p?.chromaSimilarity ?? 85),
    smoothness: Math.max(1, Number(p?.chromaSmoothness ?? 24)),
  };
}

function sendBundleToSandbox(frame, bundle, chroma = null) {
  try {
    frame.contentWindow?.postMessage({ type: 'rc-render-local', bundle, chroma }, '*');
  } catch (_) {}
}

window.addEventListener('message', (ev) => {
  if (!ev.data || ev.data.type !== 'rc-sandbox-ready') return;
  for (const [sid, entry] of websiteFrameEls.entries()) {
    if (entry.frame && entry.frame.contentWindow === ev.source && entry.bundle) {
      const srcObj = activeScene()?.sources.find((x) => x.id === sid);
      sendBundleToSandbox(entry.frame, entry.bundle, srcObj ? getChromaPayload(srcObj.props) : null);
      break;
    }
  }
});

function mountLocalHtmlButtons(dyn, p, s, showReload = true) {
  const handlePick = async (fileList) => {
    if (!fileList || !fileList.length) return;
    try {
      const { bundle, label, extraCount } = await buildLocalHtmlBundle(fileList);
      const jsonText = JSON.stringify(bundle);
      const blob = new Blob([jsonText], { type: 'application/json' });
      const entry = await saveVideoBlob(blob, label, 'html');
      localHtmlCache.set(entry.id, bundle);
      p.localHtmlId = entry.id;
      p.localFileName = label;
      p.url = '';
      saveState(); renderInspector();
      showToast(extraCount > 0
        ? `Loaded "${label}" with linked JS/CSS/assets (sandboxed)!`
        : `Loaded local HTML "${label}" (sandboxed, JS enabled)!`, 'ok');
    } catch (err) {
      showToast(`Could not load local files: ${err.message}`, 'err');
    }
  };
  const row = document.createElement('div');
  row.className = 'row-gap'; row.style.marginBottom = '6px';
  const filesLbl = document.createElement('label');
  filesLbl.className = 'btn btn-xs btn-primary file-btn';
  filesLbl.style.flex = '1';
  filesLbl.title = 'Pick a single .html file, OR select .html + linked .js/.css/image files together';
  filesLbl.innerHTML = 'Load HTML / Files<input type="file" accept=".html,.htm,.css,.js,.mjs,.cjs,.json,.svg,.png,.apng,.avif,.bmp,.jfif,.jpg,.jpeg,.gif,.webp,.ico,.woff,.woff2,.ttf,.otf,.mp3,.wav,.ogg,.m4a,.mp4,.webm,.txt" multiple hidden />';
  filesLbl.querySelector('input').addEventListener('change', (e) => { handlePick(e.target.files); e.target.value = ''; });
  const dirLbl = document.createElement('label');
  dirLbl.className = 'btn btn-xs btn-ghost file-btn';
  dirLbl.style.flex = '1';
  dirLbl.title = 'Load an entire overlay folder (keeps css/, js/, img/ subfolders automatically)';
  dirLbl.innerHTML = 'Load Folder<input type="file" webkitdirectory directory multiple hidden />';
  dirLbl.querySelector('input').addEventListener('change', (e) => { handlePick(e.target.files); e.target.value = ''; });
  row.appendChild(filesLbl);
  row.appendChild(dirLbl);
  dyn.appendChild(row);
  if (p.localHtmlId) {
    const actRow = document.createElement('div');
    actRow.className = 'row-gap'; actRow.style.marginBottom = '6px';
    if (showReload) {
      const rld = document.createElement('button');
      rld.type = 'button'; rld.className = 'btn btn-xs btn-ghost'; rld.style.flex = '0 0 auto';
      rld.textContent = 'Reload';
      rld.addEventListener('click', () => {
        const entry = websiteFrameEls.get(s.id);
        if (entry && localHtmlCache.has(p.localHtmlId)) {
          entry.bundle = localHtmlCache.get(p.localHtmlId);
          entry.frame.src = `sandbox.html?v=20261231bm&r=${Date.now()}`;
          showToast('Reloaded local HTML bundle!', 'info');
        }
      });
      actRow.appendChild(rld);
    }
    const clr = document.createElement('button');
    clr.type = 'button'; clr.className = 'btn btn-xs btn-ghost'; clr.style.flex = '1';
    clr.textContent = `Clear (${p.localFileName || 'HTML'})`;
    clr.addEventListener('click', () => { delete p.localHtmlId; delete p.localFileName; saveState(); renderInspector(); });
    actRow.appendChild(clr);
    dyn.appendChild(actRow);
  }
}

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
  { id: '720p30', label: '720p30', width: 1280, height: 720, fps: 30, videoBps: 3_500_000, audioBps: 128_000 },
  { id: '720p40', label: '720p40', width: 1280, height: 720, fps: 40, videoBps: 4_000_000, audioBps: 128_000 },
  { id: '720p50', label: '720p50', width: 1280, height: 720, fps: 50, videoBps: 4_500_000, audioBps: 128_000 },
  { id: '720p60', label: '720p60', width: 1280, height: 720, fps: 60, videoBps: 5_000_000, audioBps: 128_000 },
  { id: '1080p30', label: '1080p30', width: 1920, height: 1080, fps: 30, videoBps: 4_800_000, audioBps: 128_000 },
  { id: '1080p40', label: '1080p40', width: 1920, height: 1080, fps: 40, videoBps: 5_400_000, audioBps: 128_000 },
  { id: '1080p50', label: '1080p50', width: 1920, height: 1080, fps: 50, videoBps: 5_900_000, audioBps: 128_000 },
  { id: '1080p60', label: '1080p60', width: 1920, height: 1080, fps: 60, videoBps: 6_400_000, audioBps: 128_000 },
];

// Crisp inline SVG icons (zero emojis)
const ICONS = {
  camera: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
  mic: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>',
  screen: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  image: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>',
  video: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 15 12 10 15 10 9"/></svg>',
  title: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="6" y1="10" x2="18" y2="10"/><line x1="6" y1="14" x2="13" y2="14"/></svg>',
  ticker: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="8" width="20" height="8" rx="2"/><polyline points="10 10 12 12 10 14"/><line x1="14" y1="12" x2="18" y2="12"/></svg>',
  countdown: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>',
  text: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>',
  lowerthird: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="6" y1="15" x2="18" y2="15"/></svg>',
  color: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="4"/></svg>',
  widget: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>',
  eye: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-5.94"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
  lock: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  unlock: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>',
  up: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="18 15 12 9 6 15"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="6 9 12 15 18 9"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
};

// Studio Color Themes
const COLOR_THEMES = [
  { id: 'indigo', name: 'Indigo Pro', bg: '#0f172a', accent: '#6366f1', text: '#f8fafc' },
  { id: 'cyan', name: 'Cyan Pulse', bg: '#081822', accent: '#06b6d4', text: '#ecfeff' },
  { id: 'crimson', name: 'Crimson Live', bg: '#1a0b10', accent: '#ef4444', text: '#fff1f2' },
  { id: 'emerald', name: 'Emerald Studio', bg: '#091a14', accent: '#10b981', text: '#ecfdf5' },
  { id: 'amber', name: 'Amber Warm', bg: '#1c1409', accent: '#f59e0b', text: '#fffbeb' },
  { id: 'mono', name: 'Midnight Mono', bg: '#111318', accent: '#94a3b8', text: '#f8fafc' },
];

// One-click Layout Presets
const LAYOUT_PRESETS = [
  {
    id: 'pip', name: 'Screen + PiP',
    thumb: '<div class="lt-box lt-screen" style="inset:4px"></div><div class="lt-box lt-cam" style="right:8px;bottom:8px;width:30%;height:34%"></div>',
    apply: (cam, scr) => {
      if (scr) { Object.assign(scr, { x: 0, y: 0, w: 1280, h: 720, visible: true }); }
      if (cam) { Object.assign(cam, { x: 936, y: 400, w: 316, h: 178, visible: true }); }
    },
  },
  {
    id: 'cam_full', name: 'Camera Full',
    thumb: '<div class="lt-box lt-cam" style="inset:4px"></div>',
    apply: (cam, scr) => {
      if (scr) scr.visible = false;
      if (cam) { Object.assign(cam, { x: 0, y: 0, w: 1280, h: 720, visible: true }); }
    },
  },
  {
    id: 'screen_full', name: 'Screen Full',
    thumb: '<div class="lt-box lt-screen" style="inset:4px"></div>',
    apply: (cam, scr) => {
      if (cam) cam.visible = false;
      if (scr) { Object.assign(scr, { x: 0, y: 0, w: 1280, h: 720, visible: true }); }
    },
  },
  {
    id: 'split', name: 'Side by Side',
    thumb: '<div class="lt-box lt-screen" style="left:4px;top:14px;bottom:14px;width:58%"></div><div class="lt-box lt-cam" style="right:4px;top:14px;bottom:14px;width:34%"></div>',
    apply: (cam, scr) => {
      if (scr) { Object.assign(scr, { x: 24, y: 90, w: 780, h: 480, visible: true }); }
      if (cam) { Object.assign(cam, { x: 824, y: 90, w: 432, h: 480, visible: true }); }
    },
  },
  {
    id: 'podcast', name: 'Framed Center',
    thumb: '<div class="lt-box lt-cam" style="left:16%;right:16%;top:12%;bottom:16%"></div>',
    apply: (cam, scr) => {
      if (scr) scr.visible = false;
      if (cam) { Object.assign(cam, { x: 160, y: 60, w: 960, h: 540, visible: true }); }
    },
  },
  {
    id: 'corner_tl', name: 'Gaming Top-L',
    thumb: '<div class="lt-box lt-screen" style="inset:4px"></div><div class="lt-box lt-cam" style="left:8px;top:8px;width:28%;height:32%"></div>',
    apply: (cam, scr) => {
      if (scr) { Object.assign(scr, { x: 0, y: 0, w: 1280, h: 720, visible: true }); }
      if (cam) { Object.assign(cam, { x: 24, y: 24, w: 300, h: 170, visible: true }); }
    },
  },
];

// Intro / Scene Templates
const INTRO_TEMPLATES = [
  { id: 'starting', name: 'Starting Soon', subtitle: 'Intro slate with bold title', title: 'Starting Soon', sub: 'Grab a coffee — going live shortly' },
  { id: 'live', name: 'Main Live Scene', subtitle: 'Screen share + Camera PiP + ticker', title: 'Live Now', sub: '@yourchannel' },
  { id: 'brb', name: 'Be Right Back', subtitle: 'Short intermission card', title: 'Be Right Back', sub: 'Back in a couple minutes' },
  { id: 'chat', name: 'Just Chatting', subtitle: 'Full framed camera with banner', title: 'Just Chatting', sub: 'Ask anything in live chat' },
  { id: 'ending', name: 'Stream Ending', subtitle: 'Outro thank-you slate', title: 'Thanks for Watching', sub: 'Follow & subscribe for the next stream' },
];

const uid = (prefix = 'id') => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

function createDefaultScenes() {
  return [
    {
      id: 'scene_main',
      name: 'Main Live',
      sources: [
        { id: 'src_bg', type: 'color', name: 'Backdrop', x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0, visible: true, locked: true, props: { color: '#0f172a' } },
        { id: 'src_screen', type: 'screen', name: 'Screen Share', x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0, visible: true, locked: false, props: { fit: 'contain' } },
        { id: 'src_cam', type: 'camera', name: 'Camera PiP', x: 936, y: 400, w: 316, h: 178, opacity: 100, rotation: 0, visible: true, locked: false, props: { borderColor: '#6366f1', borderWidth: 3 } },
        { id: 'src_mic', type: 'mic', name: 'Microphone', x: 32, y: 470, w: 150, h: 88, opacity: 100, rotation: 0, visible: true, locked: false, props: { showVisual: true, showLabel: true, avatarText: 'MIC LIVE', shape: 'rounded', borderColor: '#22c55e', borderWidth: 2, waveStyle: 'radial_eq', waveOffset: 0, waveSensitivity: 1.8 } },
        { id: 'src_lt', type: 'lowerthird', name: 'Lower-Third', x: 0, y: 580, w: 1280, h: 140, opacity: 100, rotation: 0, visible: true, locked: false, props: { title: 'Live with RelayCast', subtitle: '@yourchannel', ticker: 'Streaming live to multiple platforms via RelayCast', accent: '#6366f1' } },
      ],
    },
    {
      id: 'scene_intro',
      name: 'Starting Soon',
      sources: [
        { id: 'src_intro_bg', type: 'color', name: 'Backdrop', x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0, visible: true, locked: true, props: { color: '#0f172a' } },
        { id: 'src_intro_txt', type: 'text', name: 'Intro Title', x: 180, y: 270, w: 920, h: 130, opacity: 100, rotation: 0, visible: true, locked: false, props: { text: 'Starting Soon', fontSize: 72, color: '#f8fafc', bgColor: 'rgba(99,102,241,0.18)', bold: true } },
        { id: 'src_intro_sub', type: 'text', name: 'Subtitle', x: 240, y: 416, w: 800, h: 60, opacity: 100, rotation: 0, visible: true, locked: false, props: { text: 'Going live in a moment', fontSize: 28, color: '#a5b4fc', bgColor: 'transparent', bold: false } },
      ],
    },
  ];
}

function createDefaultState() {
  return {
    vps: { url: '', code: '', connected: false, obsServer: '', obsKey: '' },
    destinations: [],
    plugins: [],
    scenes: createDefaultScenes(),
    activeSceneId: 'scene_main',
    themeId: 'indigo',
    audio: { micMuted: false, micVol: 100, screenMuted: false, screenVol: 100, bgmVol: 45, bgmMonitor: false, bgmMonitorVol: 35, bgmAutoStart: false, bgmLastTrackId: '', bgmLoop: true, ducking: true, micWanted: false, micDeviceId: '', noiseClean: true, voicePreset: 'podcast', noiseGate: 8 },
    qualityMode: 'auto',
    streamMode: 'browser',
    streamDelaySec: 0,
    reconnectDelaySec: 3,
    showWidgetFrames: true,
    layoutLocked: false,
    studioMode: false,
    programSceneId: 'scene_main',
    lastView: 'home',
    lastCategory: 'sources',
    chatUrl: '',
    failover: { mode: 'animated', text: 'Reconnecting... Please wait', timeoutSec: 6, useAudio: true },
    transitionStyle: 'fade',
    autoRecordOnLive: false,
    verticalMode: false,
    stingerVideoId: '',
    overlays: {
      goal: { enabled: false, title: 'Follower Goal', current: 65, target: 100 },
      poll: { enabled: false, question: 'What next?', optA: 'Gaming', optB: 'Coding', votesA: 12, votesB: 18 },
      rotator: { enabled: false, intervalSec: 6, items: 'YouTube: @yourchannel\nTikTok: @yourchannel\nDiscord: discord.gg/relay' },
      qr: { enabled: false, url: 'https://youtube.com', label: 'Scan to Follow', size: 112 },
    },
    meta: { title: '', category: '', tags: '' },
    schedules: [], // [{ id, title, startAt, sceneId, action: 'notify'|'scene'|'golive', warned5: false, triggered: false }]
    hotkeys: { panic: 'p', brb: 'b', mic: 'm', alert: 'a', goalPlus: 'g', replay: 'r', draw: 'd' },
    slotMedia: { intro: '', break: '', ending: '', failover: '' }, // IndexedDB media IDs per slot
    fx: { active: [], intensity: 60 },
    defaultLayoutOverrides: {}, // layoutId -> { cam: {...}, scr: {...} }
    customLayouts: [],          // [{ id, name, cam: {...}, scr: {...} }]
    stats: { totalLiveSec: 0, lastSessionSec: 0, history: [] },
    logs: [],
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
      failover: { ...def.failover, ...(parsed.failover || {}) },
      slotMedia: { ...def.slotMedia, ...(parsed.slotMedia || {}) },
      fx: { active: Array.isArray(parsed.fx?.active) ? parsed.fx.active : [], intensity: Number(parsed.fx?.intensity) || 60 },
      defaultLayoutOverrides: parsed.defaultLayoutOverrides && typeof parsed.defaultLayoutOverrides === 'object' ? parsed.defaultLayoutOverrides : {},
      customLayouts: Array.isArray(parsed.customLayouts) ? parsed.customLayouts : [],
      stats: { ...def.stats, ...(parsed.stats || {}) },
    };
    if (!Array.isArray(merged.scenes) || !merged.scenes.length) merged.scenes = createDefaultScenes();
    if (!merged.scenes.some((s) => s.id === merged.activeSceneId)) merged.activeSceneId = merged.scenes[0].id;
    if (!Array.isArray(merged.plugins)) merged.plugins = [];
    if (!Array.isArray(merged.logs)) merged.logs = [];
    if (!Array.isArray(merged.stats.history)) merged.stats.history = [];
    return merged;
  } catch (_) {
    return createDefaultState();
  }
}

let appState = loadState();
let selectedSourceId = null;
let tickerOffset = 0;
const sourceScrollOffsets = new Map(); // Per-source smooth scrolling phase (no jump when changing speed!)
let lastFrameTime = performance.now();
const programOffCanvas = document.createElement('canvas');
programOffCanvas.width = BASE_W;
programOffCanvas.height = BASE_H;
const programOffCtx = programOffCanvas.getContext('2d');

function stepTickerOffset(sourceId, speed = 1.8, paused = false, direction = 'left', wrapWidth = 400) {
  const safeWrap = Math.max(80, wrapWidth);
  let cur = sourceScrollOffsets.get(sourceId) || 0;
  if (!paused) {
    const dir = direction === 'right' ? -1 : 1;
    cur = (cur + speed * dir) % safeWrap;
    if (cur < 0) cur += safeWrap;
    sourceScrollOffsets.set(sourceId, cur);
  }
  return cur;
}

function colorWithAlpha(hexOrCss, opacityPct = 100) {
  const val = String(hexOrCss || '#0b0e14').trim();
  if (val === 'transparent') return 'transparent';
  const a = Math.max(0, Math.min(1, Number(opacityPct ?? 100) / 100));
  if (/^#[0-9a-f]{3,6}$/i.test(val)) return hexToRgba(val, a);
  return val;
}

function drawScrollingStrip(targetCtx, sourceId, x, y, w, h, opts) {
  const bg = colorWithAlpha(opts.bgColor || '#0b0e14', opts.bgOpacity ?? 92);
  const text = opts.text || '';
  const fontSize = Math.max(12, Math.min(72, Number(opts.fontSize) || 20));
  const speed = Math.max(0.2, Math.min(12, Number(opts.speed) || 1.8));
  const sep = opts.separator || '•';
  const direction = opts.direction === 'right' ? 'right' : 'left';
  const paused = !!opts.paused;
  const bold = opts.bold !== false;
  const fontFamily = opts.fontFamily || 'Inter, system-ui, sans-serif';
  const radius = Number(opts.radius) || 0;

  targetCtx.save();
  if (radius > 0) {
    drawRoundedRectPath(targetCtx, x, y, w, h, radius);
    targetCtx.clip();
  } else {
    targetCtx.beginPath();
    targetCtx.rect(x, y, w, h);
    targetCtx.clip();
  }
  if (bg !== 'transparent') {
    targetCtx.fillStyle = bg;
    targetCtx.fillRect(x, y, w, h);
  }
  if (opts.accentLine && opts.accentLine !== 'none') {
    targetCtx.fillStyle = opts.accent || '#6366f1';
    if (opts.accentLine === 'top' || opts.accentLine === 'both') targetCtx.fillRect(x, y, w, 3);
    if (opts.accentLine === 'bottom' || opts.accentLine === 'both') targetCtx.fillRect(x, y + h - 3, w, 3);
  }
  targetCtx.fillStyle = opts.color || '#f1f5f9';
  targetCtx.font = `${bold ? '600' : '400'} ${fontSize}px ${fontFamily}`;
  targetCtx.textBaseline = 'middle';
  const chunk = `${text}     ${sep}     `;
  const tw = Math.max(100, targetCtx.measureText(chunk).width);
  const offset = stepTickerOffset(sourceId, speed, paused, direction, tw);
  for (let px = x - offset; px < x + w + tw; px += tw) {
    targetCtx.fillText(chunk, px, y + h / 2);
  }
  targetCtx.restore();
}
let previewFailover = false;
let previewTemplateScene = null; // Preview a default Intro template on the canvas WITHOUT adding it to Scenes!
let currentFailoverCount = 0;
let vpsFailoverMedia = null; // { exists, ext, kind, hasAudio, sizeBytes, updatedAt } reported by VPS
let manualFailoverActive = false;
let bitrateHistory = [];
let activeAlertCard = null; // { type, title, subtitle, until }
let showSafeGrid = false;
let snapGuideX = false;
let snapGuideY = false;
let pinnedMessage = null; // { author, text }
let transitionAlpha = 1;
let transitionFromSceneId = null;
let transitionStartAt = 0;
const TRANSITION_DURATION_MS = 420;
const transitionBufCanvas = document.createElement('canvas');
transitionBufCanvas.width = BASE_W;
transitionBufCanvas.height = BASE_H;
const transitionBufCtx = transitionBufCanvas.getContext('2d');

function triggerSceneTransition(fromId, toId) {
  const style = appState.transitionStyle || 'fade';
  if (!fromId || fromId === toId || style === 'cut') {
    transitionFromSceneId = null;
    transitionAlpha = 1;
    transitionStartAt = 0;
    return;
  }
  transitionFromSceneId = fromId;
  transitionAlpha = 0;
  transitionStartAt = performance.now();
}

function drawSceneTransition(targetCtx, targetCanvas, prevScene, nextScene, forLive) {
  const style = appState.transitionStyle || 'fade';
  const elapsed = transitionStartAt ? (performance.now() - transitionStartAt) : TRANSITION_DURATION_MS;
  const rawT = Math.min(1, Math.max(0, elapsed / TRANSITION_DURATION_MS));
  const ease = 1 - Math.pow(1 - rawT, 3);
  transitionAlpha = rawT;

  if (style === 'cut' || !prevScene || rawT >= 1) {
    if (nextScene) renderSceneInto(targetCtx, targetCanvas, nextScene, forLive);
    transitionFromSceneId = null;
    transitionAlpha = 1;
    return;
  }

  // Draw previous scene cleanly as base
  renderSceneInto(targetCtx, targetCanvas, prevScene, forLive);

  // Compose incoming scene into offscreen buffer so alpha/zoom/slide apply to the WHOLE scene cleanly
  if (nextScene && transitionBufCtx) {
    transitionBufCtx.save();
    transitionBufCtx.clearRect(0, 0, BASE_W, BASE_H);
    transitionBufCtx.fillStyle = '#070a10';
    transitionBufCtx.fillRect(0, 0, BASE_W, BASE_H);
    const savedCtx = ctx;
    try {
      ctx = transitionBufCtx;
      for (const s of nextScene.sources || []) {
        try { renderSource(s, forLive); } catch (_) {}
      }
    } finally {
      ctx = savedCtx;
    }
    transitionBufCtx.restore();

    targetCtx.save();
    if (style === 'slide') {
      targetCtx.translate((1 - ease) * BASE_W, 0);
      targetCtx.drawImage(transitionBufCanvas, 0, 0, BASE_W, BASE_H);
    } else if (style === 'zoom') {
      const z = 0.86 + ease * 0.14;
      targetCtx.globalAlpha = ease;
      targetCtx.translate(BASE_W / 2, BASE_H / 2);
      targetCtx.scale(z, z);
      targetCtx.translate(-BASE_W / 2, -BASE_H / 2);
      targetCtx.drawImage(transitionBufCanvas, 0, 0, BASE_W, BASE_H);
    } else {
      // fade
      targetCtx.globalAlpha = ease;
      targetCtx.drawImage(transitionBufCanvas, 0, 0, BASE_W, BASE_H);
    }
    targetCtx.restore();
  }
}
let smoothMicLevel = 0;
let micFreqData = null;
let fftSpectrumData = null; // REAL Web Audio FFT frequency bins (per-bar uneven real voice response!)
let smoothBins = new Float32Array(32); // Smoothed 32 frequency bands (0..1)
let waveTestUntil = 0; // Timestamp for "Test Wave" button preview
let pickingChromaForSourceId = null; // Eyedropper mode: click canvas to sample exact BG color
const chromaPickCanvas = document.createElement('canvas');
const chromaPickCtx = chromaPickCanvas.getContext('2d', { willReadFrequently: true });

function setChromaPickingMode(sourceId) {
  pickingChromaForSourceId = sourceId || null;
  const wrap = $('canvasWrap');
  const loupe = $('chromaLoupe');
  if (wrap) wrap.classList.toggle('picking-chroma', !!pickingChromaForSourceId);
  if (loupe && !pickingChromaForSourceId) loupe.classList.add('hidden');
  canvas.style.cursor = pickingChromaForSourceId ? 'crosshair' : '';
}

// Sample raw UN-KEYED pixel straight from target source using a FULL-FRAME offscreen draw
// (Chromium GPU video decoders return [0,0,0,0] on 1x1 cropped drawImage, so full-frame draw guarantees exact RGB!).
function sampleSourceOrStageHex(targetSrc, pt) {
  if (targetSrc && targetSrc.visible) {
    let mediaEl = null;
    if (targetSrc.type === 'camera' && media.camStream && media.camVideo?.readyState >= 2) mediaEl = media.camVideo;
    else if (targetSrc.type === 'screen' && media.screenStream && media.screenVideo?.readyState >= 2) mediaEl = media.screenVideo;
    else if (targetSrc.type === 'video') { const v = getVideoPlayer(targetSrc); if (v && v.readyState >= 2 && v.videoWidth > 0) mediaEl = v; }
    else if (targetSrc.type === 'image') { const im = getImage(targetSrc.props?.src); if (im && im.complete && im.naturalWidth > 0) mediaEl = im; }
    else if (targetSrc.type === 'website') { const cap = websiteTabStreams.get(targetSrc.id); if (cap?.video?.readyState >= 2 && cap.video.videoWidth > 0) mediaEl = cap.video; }

    if (mediaEl) {
      const mw = mediaEl.videoWidth || mediaEl.naturalWidth || 0;
      const mh = mediaEl.videoHeight || mediaEl.naturalHeight || 0;
      if (mw > 0 && mh > 0) {
        // Undo source rotation around center if set
        const cx = targetSrc.x + targetSrc.w / 2, cy = targetSrc.y + targetSrc.h / 2;
        const rad = -((Number(targetSrc.rotation) || 0) * Math.PI) / 180;
        const dx = pt.x - cx, dy = pt.y - cy;
        const lx = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
        const ly = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
        if (lx >= targetSrc.x && lx <= targetSrc.x + targetSrc.w && ly >= targetSrc.y && ly <= targetSrc.y + targetSrc.h) {
          const fit = targetSrc.props?.fit || (targetSrc.type === 'image' ? 'stretch' : 'cover');
          let u = (lx - targetSrc.x) / targetSrc.w;
          let v = (ly - targetSrc.y) / targetSrc.h;
          if (targetSrc.props?.flipH) u = 1 - u;
          const mr = mw / mh, tr = targetSrc.w / targetSrc.h;
          if (fit === 'cover') {
            if (mr > tr) { const vis = tr / mr; u = (1 - vis) / 2 + u * vis; }
            else { const vis = mr / tr; v = (1 - vis) / 2 + v * vis; }
          } else if (fit === 'contain') {
            let dw = targetSrc.w, dh = targetSrc.h, ox = targetSrc.x, oy = targetSrc.y;
            if (mr > tr) { dh = targetSrc.w / mr; oy = targetSrc.y + (targetSrc.h - dh) / 2; }
            else { dw = targetSrc.h * mr; ox = targetSrc.x + (targetSrc.w - dw) / 2; }
            u = (lx - ox) / dw;
            v = (ly - oy) / dh;
          }
          if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
            const tw = Math.max(32, Math.min(320, Math.round(mw)));
            const th = Math.max(18, Math.round((mh / mw) * tw));
            const sx = Math.max(0, Math.min(tw - 1, Math.floor(u * tw)));
            const sy = Math.max(0, Math.min(th - 1, Math.floor(v * th)));
            try {
              if (chromaPickCanvas.width !== tw || chromaPickCanvas.height !== th) {
                chromaPickCanvas.width = tw; chromaPickCanvas.height = th;
              }
              chromaPickCtx.clearRect(0, 0, tw, th);
              chromaPickCtx.drawImage(mediaEl, 0, 0, tw, th);
              const d = chromaPickCtx.getImageData(sx, sy, 1, 1).data;
              if (d[3] > 10) return rgbToHex(d[0], d[1], d[2]);
            } catch (_) {
              return { error: 'CORS' };
            }
          }
        }
      }
    }
    if (targetSrc.type === 'website' && !websiteTabStreams.has(targetSrc.id)) {
      return { error: 'IFRAME' };
    }
  }
  // Fallback: copy stageCanvas into our CPU-backed offscreen canvas before reading pixel
  const sw = 320, sh = Math.max(18, Math.round((canvas.height / Math.max(1, canvas.width)) * sw));
  const px = Math.max(0, Math.min(sw - 1, Math.floor((pt.x / BASE_W) * sw)));
  const py = Math.max(0, Math.min(sh - 1, Math.floor((pt.y / BASE_H) * sh)));
  try {
    if (chromaPickCanvas.width !== sw || chromaPickCanvas.height !== sh) {
      chromaPickCanvas.width = sw; chromaPickCanvas.height = sh;
    }
    chromaPickCtx.clearRect(0, 0, sw, sh);
    chromaPickCtx.drawImage(canvas, 0, 0, sw, sh);
    const rgba = chromaPickCtx.getImageData(px, py, 1, 1).data;
    return rgbToHex(rgba[0], rgba[1], rgba[2]);
  } catch (_) {
    return { error: 'CORS' };
  }
}

function sampleSpectrumBins(sensitivity = 1.8) {
  // During "Test Wave" preview, generate organic asymmetric pseudo-speech peaks
  if (Date.now() < waveTestUntil) {
    const t = tickerOffset * 0.14;
    for (let i = 0; i < 32; i++) {
      const f1 = Math.pow(Math.abs(Math.sin(t * 1.1 + i * 0.93)), 2.2);
      const f2 = Math.pow(Math.abs(Math.sin(t * 2.3 - i * 1.47)), 3.0);
      const vocalBand = Math.exp(-Math.pow((i - 10) / 9, 2)); // stronger in mid-vocal bands
      const target = Math.min(1, (f1 * 0.65 + f2 * 0.55) * (0.35 + vocalBand * 0.9));
      smoothBins[i] = target > smoothBins[i] ? target * 0.65 + smoothBins[i] * 0.35 : smoothBins[i] * 0.8 + target * 0.2;
    }
    return smoothBins;
  }
  if (!media.analyser || appState.audio.micMuted || !hasActiveMic()) {
    for (let i = 0; i < 32; i++) smoothBins[i] *= 0.78;
    return smoothBins;
  }
  if (!fftSpectrumData || fftSpectrumData.length !== media.analyser.frequencyBinCount) {
    fftSpectrumData = new Uint8Array(media.analyser.frequencyBinCount);
  }
  media.analyser.getByteFrequencyData(fftSpectrumData);
  const total = fftSpectrumData.length;
  // Logarithmic-ish mapping focused on human voice frequencies (bins 1 .. ~75% of spectrum)
  const usable = Math.max(32, Math.floor(total * 0.72));
  const sens = Math.max(0.5, Number(sensitivity) || 1.8);
  for (let i = 0; i < 32; i++) {
    const start = Math.floor(Math.pow(i / 32, 1.35) * usable);
    const end = Math.max(start + 1, Math.floor(Math.pow((i + 1) / 32, 1.35) * usable));
    let peak = 0;
    for (let b = start; b < end && b < total; b++) {
      if (fftSpectrumData[b] > peak) peak = fftSpectrumData[b];
    }
    // Non-linear boost so even soft speech creates clear tall/short organic variation!
    const norm = Math.min(1, Math.pow((peak / 255) * sens, 0.78));
    smoothBins[i] = norm > smoothBins[i] ? norm * 0.72 + smoothBins[i] * 0.28 : smoothBins[i] * 0.80 + norm * 0.20;
  }
  return smoothBins;
}

function drawRoundedRectPath(c, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  c.beginPath();
  c.moveTo(x + rad, y);
  c.lineTo(x + w - rad, y);
  c.quadraticCurveTo(x + w, y, x + w, y + rad);
  c.lineTo(x + w, y + h - rad);
  c.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  c.lineTo(x + rad, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - rad);
  c.lineTo(x, y + rad);
  c.quadraticCurveTo(x, y, x + rad, y);
  c.closePath();
}

function traceFrameShapePath(c, x, y, w, h, shape = 'rect') {
  const cx = x + w / 2, cy = y + h / 2;
  const hw = w / 2, hh = h / 2;
  const m = Math.min(w, h);
  c.beginPath();
  if (shape === 'circle') {
    c.arc(cx, cy, m / 2, 0, Math.PI * 2);
  } else if (shape === 'oval') {
    c.ellipse(cx, cy, Math.max(1, hw), Math.max(1, hh), 0, 0, Math.PI * 2);
  } else if (shape === 'pill') {
    drawRoundedRectPath(c, x, y, w, h, m * 0.48);
    return;
  } else if (shape === 'rounded') {
    drawRoundedRectPath(c, x, y, w, h, m * 0.14);
    return;
  } else if (shape === 'squircle') {
    const k = m * 0.32;
    c.moveTo(x + k, y);
    c.lineTo(x + w - k, y);
    c.bezierCurveTo(x + w, y, x + w, y, x + w, y + k);
    c.lineTo(x + w, y + h - k);
    c.bezierCurveTo(x + w, y + h, x + w, y + h, x + w - k, y + h);
    c.lineTo(x + k, y + h);
    c.bezierCurveTo(x, y + h, x, y + h, x, y + h - k);
    c.lineTo(x, y + k);
    c.bezierCurveTo(x, y, x, y, x + k, y);
  } else if (shape === 'hexagon') {
    const inset = Math.min(w * 0.24, hh * 0.6);
    c.moveTo(x + inset, y);
    c.lineTo(x + w - inset, y);
    c.lineTo(x + w, cy);
    c.lineTo(x + w - inset, y + h);
    c.lineTo(x + inset, y + h);
    c.lineTo(x, cy);
  } else if (shape === 'octagon') {
    const cut = m * 0.22;
    c.moveTo(x + cut, y);
    c.lineTo(x + w - cut, y);
    c.lineTo(x + w, y + cut);
    c.lineTo(x + w, y + h - cut);
    c.lineTo(x + w - cut, y + h);
    c.lineTo(x + cut, y + h);
    c.lineTo(x, y + h - cut);
    c.lineTo(x, y + cut);
  } else if (shape === 'diamond') {
    c.moveTo(cx, y);
    c.lineTo(x + w, cy);
    c.lineTo(cx, y + h);
    c.lineTo(x, cy);
  } else {
    c.rect(x, y, w, h);
  }
  c.closePath();
}

function applyShapeClip(c, x, y, w, h, shape = 'rect') {
  if (shape === 'rect') return;
  traceFrameShapePath(c, x, y, w, h, shape);
  c.clip();
}

function strokeShapeOutline(c, x, y, w, h, shape = 'rect') {
  if (shape === 'rect') {
    c.strokeRect(x, y, w, h);
    return;
  }
  traceFrameShapePath(c, x, y, w, h, shape);
  c.stroke();
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')).join('');
}

function sampleMicLevel() {
  if (!media.analyser || appState.audio.micMuted || (!media.micStream && !(media.camStream && media.camStream.getAudioTracks().length))) {
    smoothMicLevel *= 0.85;
    return smoothMicLevel;
  }
  if (!micFreqData || micFreqData.length !== media.analyser.fftSize) {
    micFreqData = new Uint8Array(media.analyser.fftSize);
  }
  // Time-domain RMS is far more accurate for human voice than averaging all FFT bins
  media.analyser.getByteTimeDomainData(micFreqData);
  let sumSq = 0;
  for (let i = 0; i < micFreqData.length; i++) {
    const v = (micFreqData[i] - 128) / 128;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / micFreqData.length);
  const raw = Math.min(1, rms * 3.8);
  smoothMicLevel = raw > smoothMicLevel ? raw * 0.65 + smoothMicLevel * 0.35 : smoothMicLevel * 0.82 + raw * 0.18;
  return smoothMicLevel;
}

const chromaCanvas = document.createElement('canvas');
const chromaCtx = chromaCanvas.getContext('2d', { willReadFrequently: true });
function parseHexRgb(hex) {
  const clean = String(hex || '#00ff00').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function getChromaKeyedCanvas(mediaEl, keyHex = '#00ff00', similarity = 85, smoothness = 24) {
  const vw = mediaEl.videoWidth || mediaEl.naturalWidth || 1280;
  const vh = mediaEl.videoHeight || mediaEl.naturalHeight || 720;
  const scale = Math.min(1, 1920 / vw);
  const tw = Math.max(16, Math.round(vw * scale));
  const th = Math.max(16, Math.round(vh * scale));
  if (chromaCanvas.width !== tw || chromaCanvas.height !== th) {
    chromaCanvas.width = tw; chromaCanvas.height = th;
  }
  try {
    chromaCtx.clearRect(0, 0, tw, th);
    chromaCtx.drawImage(mediaEl, 0, 0, tw, th);
    const img = chromaCtx.getImageData(0, 0, tw, th);
    const d = img.data;
    const key = parseHexRgb(keyHex);
    const kr = key.r, kg = key.g, kb = key.b;
    const sim = Number(similarity) || 85;
    const sm = Math.max(1, Number(smoothness) || 24);
    const simSq = sim * sim;
    const outer = sim + sm;
    const outerSq = outer * outer;
    for (let i = 0; i < d.length; i += 4) {
      const dr = d[i] - kr, dg = d[i + 1] - kg, db = d[i + 2] - kb;
      const distSq = dr * dr + dg * dg + db * db;
      if (distSq < simSq) d[i + 3] = 0;
      else if (distSq < outerSq) d[i + 3] = Math.round(((Math.sqrt(distSq) - sim) / sm) * 255);
    }
    chromaCtx.putImageData(img, 0, 0);
    return chromaCanvas;
  } catch (_) {
    // CORS-tainted media: return raw element instead of crashing the entire render loop
    return mediaEl;
  }
}

function drawFitted(el, x, y, w, h, fit = 'cover') {
  const ew = el.videoWidth || el.naturalWidth || el.width || w;
  const eh = el.videoHeight || el.naturalHeight || el.height || h;
  if (!ew || !eh) return;
  if (fit === 'stretch') { ctx.drawImage(el, x, y, w, h); return; }
  const vr = ew / eh, tr = w / h;
  if (fit === 'contain') {
    let dw = w, dh = h, dx = x, dy = y;
    if (vr > tr) { dh = w / vr; dy = y + (h - dh) / 2; }
    else { dw = h * vr; dx = x + (w - dw) / 2; }
    ctx.drawImage(el, dx, dy, dw, dh);
    return;
  }
  let sx = 0, sy = 0, sw = ew, sh = eh;
  if (vr > tr) { sw = sh * tr; sx = (ew - sw) / 2; }
  else { sh = sw / tr; sy = (eh - sh) / 2; }
  ctx.drawImage(el, sx, sy, sw, sh, x, y, w, h);
}

function getDisplayVoiceLevel() {
  if (Date.now() < waveTestUntil) {
    return 0.55 + Math.abs(Math.sin(tickerOffset * 0.14)) * 0.42;
  }
  return sampleMicLevel();
}

function drawVoiceWaveBorder(x, y, w, h, accent, level, style, shape = 'rect', isAvatar = false, avatarRadius = 40, waveOffset = 0, waveSensitivity = 1.8, waveOpts = null) {
  const sens = Number(waveSensitivity) || 1.8;
  const SPEAK_GATE = Math.max(0.012, 0.025 / Math.max(0.5, sens / 1.8)); // Scales with sensitivity so quiet voices trigger real uneven waves!
  if (style === 'off' || level < SPEAK_GATE) return;
  const bins = sampleSpectrumBins(sens);
  const intensity = Math.min(1, (level - SPEAK_GATE) / 0.55);
  const off = Number(waveOffset) || 0; // negative = pull INWARD, positive = push OUTWARD!
  const wx = x - off, wy = y - off, ww = Math.max(24, w + off * 2), wh = Math.max(24, h + off * 2);
  const cx = x + w / 2, cy = y + h / 2;
  const t = tickerOffset;
  const c1 = waveOpts?.color1 || accent || '#6366f1';
  const c2 = waveOpts?.color2 || '#38bdf8';
  const cMode = waveOpts?.colorMode || 'single';
  const glow = waveOpts?.glow != null ? Number(waveOpts.glow) : 14;
  const lwScale = Math.max(0.4, Math.min(3, Number(waveOpts?.thickness) || 1));
  const useCustom = cMode === 'gradient' || cMode === 'rainbow' || !!waveOpts?.hasCustomColor;
  const samplePt = window.RelayCastWaves?.sampleShapePerimeter;
  const resolveCol = (u, fb1, fb2) => window.RelayCastWaves?.resolveWaveColor
    ? window.RelayCastWaves.resolveWaveColor({ color1: c1, color2: c2, colorMode: cMode }, u, t, fb1 || c1, fb2 || c2)
    : c1;
  ctx.save();

  if (window.RelayCastWaves && window.RelayCastWaves.drawExtraVoiceWave(ctx, style, { wx, wy, ww, wh, cx, cy, accent: c1, bins, intensity, t, off, isAvatar, avatarRadius, shape, waveOpts })) {
    ctx.restore();
    return;
  }

  if (style === 'inward_bars') {
    ctx.save();
    applyShapeClip(ctx, wx, wy, ww, wh, shape);
    ctx.shadowBlur = glow * 0.85; ctx.lineCap = 'round';
    const count = shape === 'circle' || shape === 'oval' ? 36 : 44;
    const maxLen = Math.max(10, Math.min(ww, wh) * 0.30);
    for (let i = 0; i < count; i++) {
      const u = i / count;
      const bin = bins[i % 32];
      const len = 3 + bin * maxLen;
      const col = resolveCol(u);
      ctx.strokeStyle = col; ctx.shadowColor = col; ctx.lineWidth = 3.5 * lwScale;
      ctx.globalAlpha = 0.45 + bin * 0.55;
      if (samplePt) {
        const pt = samplePt(wx, wy, ww, wh, shape, u);
        ctx.beginPath();
        ctx.moveTo(pt.px, pt.py);
        ctx.lineTo(pt.px - pt.nx * len, pt.py - pt.ny * len);
        ctx.stroke();
      }
    }
    ctx.restore();
    const rimCol = resolveCol(0.25);
    ctx.strokeStyle = rimCol; ctx.lineWidth = (2 + intensity * 2.2) * lwScale;
    ctx.shadowColor = rimCol; ctx.shadowBlur = glow;
    strokeShapeOutline(ctx, wx, wy, ww, wh, shape);
  } else if (style === 'spin_neon') {
    const rOuter = Math.max(16, (isAvatar ? avatarRadius + 14 : Math.min(ww, wh) * 0.48) + off);
    const rInner = Math.max(10, rOuter - 9);
    const col2 = useCustom ? resolveCol(0.6) : `hsl(${(t * 2.5 + 170) % 360}, 95%, 62%)`;
    ctx.lineCap = 'round';
    for (let k = 0; k < 2; k++) {
      const a0 = t * (k === 0 ? 0.055 : -0.075) + k * Math.PI;
      const bVal = bins[k === 0 ? 6 : 18];
      const col = k === 0 ? resolveCol(0.1) : (cMode === 'single' && !waveOpts?.hasCustomColor ? col2 : (cMode === 'single' ? c2 : col2));
      ctx.beginPath();
      ctx.arc(cx, cy, k === 0 ? rOuter + bVal * 10 : rInner - bVal * 4, a0, a0 + Math.PI * (0.45 + bVal * 0.65));
      ctx.strokeStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = glow + bVal * 16;
      ctx.lineWidth = (3 + bVal * 6) * lwScale;
      ctx.stroke();
    }
  } else if (style === 'radial_eq') {
    const count = 36;
    const spin = t * 0.004;
    ctx.lineCap = 'round';
    for (let i = 0; i < count; i++) {
      const u = (i / count + spin) % 1;
      const bVal = bins[i % 32];
      const len = 4 + bVal * 36;
      const col = useCustom ? resolveCol(u) : `hsl(${((i / count) * 140 + t * 2) % 360}, 92%, 62%)`;
      ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow * 0.7;
      ctx.lineWidth = 3.2 * lwScale;
      if (samplePt) {
        const pt = samplePt(wx, wy, ww, wh, shape, u);
        ctx.beginPath();
        ctx.moveTo(pt.px, pt.py);
        ctx.lineTo(pt.px + pt.nx * len, pt.py + pt.ny * len);
        ctx.stroke();
      }
    }
  } else if (style === 'vinyl_ring') {
    const r = Math.max(14, (isAvatar ? avatarRadius + 10 : Math.min(ww, wh) * 0.46) + off);
    const segs = 32;
    const spin = t * 0.06;
    ctx.lineCap = 'round';
    for (let i = 0; i < segs; i++) {
      const bVal = bins[i];
      const a0 = (i / segs) * Math.PI * 2 + spin;
      const a1 = a0 + ((Math.PI * 2) / segs) * (0.35 + bVal * 0.48);
      const col = useCustom ? resolveCol(i / segs) : `hsl(${(i * (360 / segs) + t * 4) % 360}, 95%, 60%)`;
      ctx.beginPath();
      ctx.arc(cx, cy, r + bVal * 10, a0, a1);
      ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow + bVal * 10;
      ctx.lineWidth = (2.5 + bVal * 8) * lwScale; ctx.stroke();
    }
  } else if (style === 'liquid_blob') {
    const pts = 40;
    ctx.beginPath();
    for (let i = 0; i <= pts; i++) {
      const idx = i % pts;
      const u = idx / pts;
      const bVal = bins[idx % 32];
      if (samplePt) {
        const pt = samplePt(wx, wy, ww, wh, shape, u);
        const push = bVal * 26;
        const px = pt.px + pt.nx * push, py = pt.py + pt.ny * push;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
    }
    ctx.closePath();
    const col = resolveCol(0.3);
    ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow + intensity * 14;
    ctx.lineWidth = (3 + intensity * 3.5) * lwScale; ctx.stroke();
  } else if (style === 'radar_sweep') {
    const maxR = Math.max(20, (isAvatar ? avatarRadius + 38 : Math.min(ww, wh) * 0.56) + off);
    for (let k = 0; k < 2; k++) {
      const prog = ((t * 0.025 + k * 0.5) % 1);
      const expand = prog * (20 + intensity * 28);
      const col = resolveCol(k * 0.5);
      ctx.strokeStyle = col; ctx.globalAlpha = (1 - prog) * (0.35 + intensity * 0.65);
      ctx.lineWidth = (2 + intensity * 3) * lwScale;
      ctx.shadowColor = col; ctx.shadowBlur = glow * 0.8;
      strokeShapeOutline(ctx, wx - expand, wy - expand, ww + expand * 2, wh + expand * 2, shape);
    }
    const sa = t * 0.09;
    const col = resolveCol(0.2);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, maxR, sa, sa + 0.55); ctx.closePath();
    ctx.fillStyle = col; ctx.globalAlpha = 0.25 * (0.3 + intensity * 0.7); ctx.fill();
  } else if (style === 'orbital') {
    const count = 16;
    for (let ring = 0; ring < 2; ring++) {
      const pad = 6 + ring * 10;
      const dir = ring === 0 ? 0.0045 : -0.0055;
      for (let i = 0; i < count; i++) {
        const bVal = bins[(i + ring * 8) % 32];
        const u = ((i / count + t * dir) % 1 + 1) % 1;
        let dx, dy;
        if (samplePt) {
          const pt = samplePt(wx - pad, wy - pad, ww + pad * 2, wh + pad * 2, shape, u);
          dx = pt.px; dy = pt.py;
        } else {
          const a = u * Math.PI * 2;
          dx = cx + Math.cos(a) * (ww / 2 + pad); dy = cy + Math.sin(a) * (wh / 2 + pad);
        }
        const dr = (2 + bVal * 8) * lwScale;
        const col = ring === 0 ? resolveCol(u) : (cMode === 'single' ? c2 : resolveCol((u + 0.5) % 1));
        ctx.beginPath(); ctx.arc(dx, dy, dr, 0, Math.PI * 2);
        ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow * 0.8; ctx.fill();
      }
    }
  } else if (style === 'bars') {
    const barCount = 28;
    const bw = Math.max(3, Math.floor((ww - 24) / barCount) - 3);
    const totalW = barCount * (bw + 3);
    const startX = wx + (ww - totalW) / 2;
    const baseY = wy + wh - 8;
    ctx.save();
    applyShapeClip(ctx, wx, wy, ww, wh, shape);
    for (let i = 0; i < barCount; i++) {
      const bVal = bins[i % 32];
      const bh = Math.max(2, Math.round(bVal * Math.min(72, wh * 0.45)));
      const col = resolveCol(i / barCount);
      ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow * 0.5;
      ctx.globalAlpha = 0.55 + bVal * 0.45;
      ctx.fillRect(startX + i * (bw + 3), baseY - bh, bw, bh);
    }
    ctx.restore();
  } else if (style === 'soundwave') {
    ctx.save();
    applyShapeClip(ctx, wx, wy, ww, wh, shape);
    ctx.beginPath();
    const midY = wy + wh * 0.72;
    const steps = 32;
    for (let i = 0; i < steps; i++) {
      const px = wx + 10 + (i / (steps - 1)) * (ww - 20);
      const sign = i % 2 === 0 ? 1 : -1;
      const py = midY + sign * bins[i] * Math.min(44, wh * 0.28);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    const col = resolveCol(0.4);
    ctx.strokeStyle = col; ctx.lineWidth = (2.8 + intensity * 2.5) * lwScale;
    ctx.shadowColor = col; ctx.shadowBlur = glow + intensity * 12; ctx.stroke();
    ctx.restore();
  } else if (style === 'rainbow') {
    const hue = (t * 4) % 360;
    const col = `hsl(${hue}, 95%, 62%)`;
    ctx.strokeStyle = col; ctx.lineWidth = (3 + intensity * 8) * lwScale;
    ctx.shadowColor = col; ctx.shadowBlur = glow + intensity * 20;
    strokeShapeOutline(ctx, wx, wy, ww, wh, shape);
  } else if (style === 'brackets') {
    const pad = 2 + intensity * 6;
    const col = resolveCol(0.3);
    ctx.strokeStyle = col; ctx.lineWidth = (3 + intensity * 4) * lwScale;
    ctx.shadowColor = col; ctx.shadowBlur = glow + intensity * 16;
    ctx.lineCap = 'round';
    if (shape === 'circle' || shape === 'oval') {
      const rx = (shape === 'circle' ? Math.min(ww, wh) / 2 : ww / 2) + pad;
      const ry = (shape === 'circle' ? Math.min(ww, wh) / 2 : wh / 2) + pad;
      for (let q = 0; q < 4; q++) {
        const a0 = q * (Math.PI / 2) + 0.22;
        ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, a0, a0 + 0.62); ctx.stroke();
      }
    } else if (shape === 'diamond' || shape === 'hexagon' || shape === 'octagon') {
      for (let q = 0; q < 4; q++) {
        const u0 = q * 0.25 - 0.04;
        ctx.beginPath();
        for (let k = 0; k <= 8; k++) {
          const pt = samplePt ? samplePt(wx - pad, wy - pad, ww + pad * 2, wh + pad * 2, shape, u0 + (k / 8) * 0.08) : { px: cx, py: cy };
          if (k === 0) ctx.moveTo(pt.px, pt.py); else ctx.lineTo(pt.px, pt.py);
        }
        ctx.stroke();
      }
    } else {
      const bl = Math.max(18, Math.min(ww, wh) * 0.24);
      ctx.beginPath();
      ctx.moveTo(wx - pad, wy - pad + bl); ctx.lineTo(wx - pad, wy - pad); ctx.lineTo(wx - pad + bl, wy - pad);
      ctx.moveTo(wx + ww + pad - bl, wy - pad); ctx.lineTo(wx + ww + pad, wy - pad); ctx.lineTo(wx + ww + pad, wy - pad + bl);
      ctx.moveTo(wx - pad, wy + wh + pad - bl); ctx.lineTo(wx - pad, wy + wh + pad); ctx.lineTo(wx - pad + bl, wy + wh + pad);
      ctx.moveTo(wx + ww + pad - bl, wy + wh + pad); ctx.lineTo(wx + ww + pad, wy + wh + pad); ctx.lineTo(wx + ww + pad, wy + wh + pad - bl);
      ctx.stroke();
    }
  } else {
    const col = resolveCol(0.25);
    ctx.strokeStyle = col; ctx.lineWidth = (3 + intensity * 7) * lwScale;
    ctx.shadowColor = col; ctx.shadowBlur = glow + intensity * 20;
    ctx.globalAlpha = 0.6 + intensity * 0.4;
    strokeShapeOutline(ctx, wx, wy, ww, wh, shape);
    if (style === 'ring') {
      const expand = 5 + intensity * 14;
      ctx.shadowBlur = 0; ctx.lineWidth = 2;
      ctx.globalAlpha = (1 - intensity * 0.3) * 0.55;
      strokeShapeOutline(ctx, wx - expand, wy - expand, ww + expand * 2, wh + expand * 2, shape);
    }
  }
  ctx.restore();
}

function drawAvatarFallback(s, p, level) {
  const sens = Number(p.waveSensitivity) || 1.8;
  const SPEAK_GATE = Math.max(0.012, 0.025 / Math.max(0.5, sens / 1.8));
  const isSpeaking = level >= SPEAK_GATE;
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
  const accent = p.borderColor || '#6366f1';
  const shape = p.shape || 'rounded';
  const radius = Math.max(24, Math.min(s.w, s.h) * 0.28);
  const style = p.waveStyle || 'spin_neon';

  // Clean dark card clipped to selected shape + outer border
  ctx.save();
  applyShapeClip(ctx, s.x, s.y, s.w, s.h, shape);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.restore();
  ctx.save();
  ctx.strokeStyle = isSpeaking ? accent : 'rgba(148, 163, 184, 0.45)';
  ctx.lineWidth = Math.max(2, Number(p.borderWidth) || 2);
  strokeShapeOutline(ctx, s.x, s.y, s.w, s.h, shape);
  ctx.restore();

  // Render ALL creative shape-aware animations with custom wave colors/glow/thickness when speaking!
  if (style !== 'off' && isSpeaking) {
    drawVoiceWaveBorder(s.x, s.y, s.w, s.h, accent, level, style, shape, true, radius, p.waveOffset ?? 0, p.waveSensitivity ?? 1.8, {
      color1: p.waveColor || accent,
      color2: p.waveColor2 || '#38bdf8',
      colorMode: p.waveColorMode || 'single',
      glow: p.waveGlow ?? 14,
      thickness: p.waveWidth ?? 1,
      hasCustomColor: !!p.waveColor,
    });
  }

  // Circular profile logo
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.clip();
  const avImg = p.avatarSrc ? getImage(p.avatarSrc) : null;
  if (avImg && avImg.complete && avImg.naturalWidth > 0) {
    ctx.drawImage(avImg, cx - radius, cy - radius, radius * 2, radius * 2);
  } else {
    ctx.fillStyle = accent;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(radius * 0.7)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText((p.avatarText || 'RC').trim().slice(0, 3).toUpperCase(), cx, cy + 1);
  }
  ctx.restore();

  ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.strokeStyle = isSpeaking ? accent : 'rgba(255,255,255,0.28)';
  ctx.lineWidth = isSpeaking ? 3.5 : 2;
  ctx.stroke();

  if (shape !== 'circle' && shape !== 'diamond' && shape !== 'hexagon') {
    ctx.fillStyle = isSpeaking ? accent : '#94a3b8';
    ctx.font = '500 12px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(isSpeaking ? 'Speaking' : s.name, cx, Math.min(s.y + s.h - 10, cy + radius + 22));
    ctx.textAlign = 'left';
  }
}

function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(appState)); } catch (_) {}
}

function activeScene() {
  return appState.scenes.find((s) => s.id === appState.activeSceneId) || appState.scenes[0];
}

function selectedSource() {
  const sc = activeScene();
  return sc ? sc.sources.find((s) => s.id === selectedSourceId) || null : null;
}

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

// IndexedDB Local Video Library (stores uploaded intro/loop videos locally without 5MB localStorage limit)
const MEDIA_DB_NAME = 'relaycast_media_db';
const MEDIA_STORE = 'videos';
let mediaDbPromise = null;
function openMediaDb() {
  if (mediaDbPromise) return mediaDbPromise;
  mediaDbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB not supported'));
    const req = indexedDB.open(MEDIA_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return mediaDbPromise;
}
async function saveVideoBlob(file, customName = '', forcedKind = null) {
  const db = await openMediaDb();
  const isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name || '');
  const isAudio = (file.type || '').startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac)$/i.test(file.name || '');
  const isImg = !isGif && !isAudio && (file.type || '').startsWith('image/');
  const kind = forcedKind || (isAudio ? 'audio' : isGif ? 'gif' : isImg ? 'photo' : 'video');
  const entry = {
    id: uid(kind === 'video' ? 'vid' : kind === 'sfx' ? 'sfx' : kind === 'gift' ? 'gft' : kind === 'audio' ? 'aud' : 'img'),
    name: (customName || file.name || 'Media Item').trim().slice(0, 48),
    kind,
    size: file.size || 0,
    type: file.type || (kind === 'video' ? 'video/mp4' : (kind === 'audio' || kind === 'sfx') ? 'audio/mpeg' : 'image/png'),
    addedAt: Date.now(),
    blob: file,
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readwrite');
    tx.objectStore(MEDIA_STORE).put(entry);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  return entry;
}
async function listVideoEntries() {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readonly');
    const req = tx.objectStore(MEDIA_STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).map(({ blob, ...meta }) => meta));
    req.onerror = () => reject(req.error);
  });
}
async function getVideoBlob(id) {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readonly');
    const req = tx.objectStore(MEDIA_STORE).get(id);
    req.onsuccess = () => resolve(req.result ? req.result.blob : null);
    req.onerror = () => reject(req.error);
  });
}
async function deleteVideoEntry(id) {
  const db = await openMediaDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readwrite');
    tx.objectStore(MEDIA_STORE).delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  const cached = videoPlayerCache.get(id);
  if (cached) {
    try { cached.pause(); } catch (_) {}
    if (cached.dataset.objUrl) URL.revokeObjectURL(cached.dataset.objUrl);
    cached.remove();
    videoPlayerCache.delete(id);
  }
}

const videoPlayerCache = new Map(); // videoId -> HTMLVideoElement
const videoLoadingSet = new Set();
function getVideoPlayer(source) {
  const vidId = source.props?.videoId;
  if (!vidId) return null;
  if (videoPlayerCache.has(vidId)) {
    const el = videoPlayerCache.get(vidId);
    el.loop = source.props?.loop !== false;
    el.muted = source.props?.muted !== false;
    return el;
  }
  if (videoLoadingSet.has(vidId)) return null;
  videoLoadingSet.add(vidId);
  getVideoBlob(vidId).then((blob) => {
    videoLoadingSet.delete(vidId);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const v = document.createElement('video');
    v.src = url;
    v.dataset.objUrl = url;
    v.playsInline = true;
    v.autoplay = true;
    v.loop = source.props?.loop !== false;
    v.muted = source.props?.muted !== false;
    v.setAttribute('playsinline', '');
    if (mediaSink) mediaSink.appendChild(v);
    v.play().catch(() => {});
    videoPlayerCache.set(vidId, v);
  }).catch(() => videoLoadingSet.delete(vidId));
  return null;
}

async function renameMediaEntry(id, newName) {
  const db = await openMediaDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readwrite');
    const store = tx.objectStore(MEDIA_STORE);
    const req = store.get(id);
    req.onsuccess = () => {
      const rec = req.result;
      if (!rec) return resolve();
      rec.name = String(newName).trim().slice(0, 48) || rec.name;
      store.put(rec);
    };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function renderVideoLibrary() {
  const box = $('videoLibraryList');
  if (!box) return;
  box.innerHTML = '';
  try {
    const allItems = await listVideoEntries();
    const items = allItems.filter((it) => it.kind !== 'audio' && it.kind !== 'sfx' && it.kind !== 'gift' && !(it.type || '').startsWith('audio/'));
    renderMediaSlots(items);
    if (!items.length) {
      box.innerHTML = '<div class="muted tiny">No local videos, photos, or GIFs uploaded yet.</div>';
      return;
    }
    for (const v of items) {
      const kind = v.kind || ((v.type || '').startsWith('image/gif') ? 'gif' : (v.type || '').startsWith('image/') ? 'photo' : 'video');
      const mb = v.size >= 1024 * 1024 ? `${(v.size / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(v.size / 1024))}KB`;
      const icon = kind === 'video' ? ICONS.video : ICONS.image;
      const el = document.createElement('div');
      el.className = 'dock-item';
      el.innerHTML = `
        <div class="dock-item-main" style="min-width:0;">
          ${icon}
          <span class="dock-item-title" title="${escapeHtml(v.name)}">${escapeHtml(v.name)}</span>
          <span class="status-tag">${kind.toUpperCase()}</span>
        </div>
        <div class="dock-item-actions">
          <span class="muted tiny" style="margin-right:2px;">${mb}</span>
          <button class="icon-btn" title="Rename" data-ren-vid="${v.id}">${ICONS.edit}</button>
          <button class="btn btn-xs btn-primary" data-add-vid="${v.id}" data-vid-kind="${kind}" data-vid-name="${escapeHtml(v.name)}">Add</button>
          <button class="icon-btn" title="Delete" data-del-vid="${v.id}">${ICONS.trash}</button>
        </div>
      `;
      box.appendChild(el);
    }
    box.querySelectorAll('[data-ren-vid]').forEach((b) => b.addEventListener('click', () => {
      const titleEl = b.closest('.dock-item')?.querySelector('.dock-item-title');
      if (!titleEl) return;
      const input = document.createElement('input');
      input.type = 'text'; input.value = titleEl.textContent;
      input.style.cssText = 'width:110px;padding:2px 6px;font-size:0.76rem;';
      titleEl.replaceWith(input);
      input.focus(); input.select();
      const finish = async () => {
        if (input.value.trim()) await renameMediaEntry(b.dataset.renVid, input.value.trim());
        renderVideoLibrary();
      };
      input.addEventListener('blur', finish);
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') input.blur(); if (ev.key === 'Escape') renderVideoLibrary(); });
    }));
    box.querySelectorAll('[data-add-vid]').forEach((b) => b.addEventListener('click', async () => {
      const kind = b.dataset.vidKind;
      if (kind === 'video') {
        const s = createSourceByType('video', {
          name: b.dataset.vidName.slice(0, 28),
          props: { videoId: b.dataset.addVid, loop: true, muted: true, fit: 'cover' },
        });
        activeScene().sources.push(s);
        selectedSourceId = s.id;
        saveState(); renderSources(); renderInspector(); openCategory('sources');
        showToast(`Added video "${s.name}" to scene!`, 'ok');
      } else {
        const blob = await getVideoBlob(b.dataset.addVid);
        if (!blob) return showToast('Media file not found.', 'err');
        const url = URL.createObjectURL(blob);
        const s = createSourceByType('image', {
          name: `${b.dataset.vidName.slice(0, 24)} (${kind.toUpperCase()})`,
          x: 60, y: 60, w: 320, h: 240,
          props: { src: url, mediaId: b.dataset.addVid, kind },
        });
        activeScene().sources.push(s);
        selectedSourceId = s.id;
        saveState(); renderSources(); renderInspector(); openCategory('sources');
        showToast(`Added ${kind.toUpperCase()} "${b.dataset.vidName}" to scene!`, 'ok');
      }
    }));
    box.querySelectorAll('[data-del-vid]').forEach((b) => b.addEventListener('click', async () => {
      await deleteVideoEntry(b.dataset.delVid);
      renderVideoLibrary();
      showToast('Local media deleted.', 'info');
    }));
  } catch (err) {
    box.innerHTML = `<div class="muted tiny">Storage error: ${escapeHtml(err.message)}</div>`;
  }
}

const SLOT_DEFS = [
  { key: 'intro', label: 'Intro / Starting Soon', sceneName: 'Intro Slot' },
  { key: 'break', label: 'Break / BRB', sceneName: 'Break Slot' },
  { key: 'ending', label: 'Stream Ending', sceneName: 'Ending Slot' },
  { key: 'failover', label: 'Signal-Loss Failover', sceneName: null },
];

const slotImageCache = new Map();
function renderMediaSlots(items = []) {
  const box = $('mediaSlotsBox');
  if (!box) return;
  box.innerHTML = '';
  const slotMap = appState.slotMedia || {};

  for (const def of SLOT_DEFS) {
    const selectedId = slotMap[def.key] || '';
    const row = document.createElement('div');
    row.className = 'preset-card';
    const opts = ['<option value="">Default (built-in)</option>']
      .concat(items.map((it) => {
        const k = (it.kind || 'video').toUpperCase();
        return `<option value="${escapeHtml(it.id)}" ${it.id === selectedId ? 'selected' : ''}>[${k}] ${escapeHtml(it.name)}</option>`;
      }))
      .join('');
    row.innerHTML = `
      <div class="row-gap space-between">
        <strong style="font-size:0.78rem;">${escapeHtml(def.label)}</strong>
        <button class="btn btn-xs btn-ghost" data-run-slot="${def.key}">${def.key === 'failover' ? 'Preview' : 'Use'}</button>
      </div>
      <select class="select-xs" style="width:100% !important;" data-slot-select="${def.key}">${opts}</select>
    `;
    box.appendChild(row);
  }

  box.querySelectorAll('[data-slot-select]').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      const key = e.target.dataset.slotSelect;
      appState.slotMedia = { ...(appState.slotMedia || {}), [key]: e.target.value };
      saveState();
      if (e.target.value) {
        const blob = await getVideoBlob(e.target.value);
        if (blob && (blob.type || '').startsWith('image/')) {
          const img = new Image();
          img.src = URL.createObjectURL(blob);
          slotImageCache.set(e.target.value, img);
        }
      }
      if (key === 'failover') {
        syncFailoverMediaSelect(items);
        renderFailoverStorageStatus(items);
      }
      showToast(`Updated ${key} media slot.`, 'ok');
    });
  });

  syncFailoverMediaSelect(items);
  renderFailoverStorageStatus(items);
  if (typeof refreshStorageMeter === 'function') refreshStorageMeter();

  box.querySelectorAll('[data-run-slot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.runSlot;
      const mediaId = (appState.slotMedia || {})[key] || '';
      if (key === 'failover') {
        previewFailover = true;
        $('previewFailoverBtn').textContent = 'Exit Failover Preview';
        showToast('Previewing Signal-Loss Failover screen.', 'info');
        return;
      }
      if (!mediaId) return showToast('Select a video or photo from the dropdown first.', 'warn');
      const item = items.find((x) => x.id === mediaId);
      if (!item) return showToast('Selected media not found.', 'err');
      const def = SLOT_DEFS.find((d) => d.key === key);
      let sc = appState.scenes.find((s) => s.name === def.sceneName);
      if (!sc) {
        sc = { id: uid('scene'), name: def.sceneName, sources: [] };
        appState.scenes.push(sc);
      }
      const isVideo = (item.kind || '') === 'video' || (item.type || '').startsWith('video/');
      if (isVideo) {
        sc.sources = [
          createSourceByType('color', { name: 'Backdrop', props: { color: '#000000' } }),
          createSourceByType('video', { name: item.name, x: 0, y: 0, w: BASE_W, h: BASE_H, props: { videoId: item.id, loop: true, muted: false, fit: 'cover' } }),
        ];
      } else {
        const blob = await getVideoBlob(item.id);
        const url = blob ? URL.createObjectURL(blob) : '';
        sc.sources = [
          createSourceByType('color', { name: 'Backdrop', props: { color: '#000000' } }),
          createSourceByType('image', { name: item.name, x: 0, y: 0, w: BASE_W, h: BASE_H, props: { src: url, mediaId: item.id } }),
        ];
      }
      appState.activeSceneId = sc.id;
      selectedSourceId = null;
      saveState(); renderScenes(); renderSources(); renderInspector();
      showToast(`Switched to ${def.label}!`, 'ok');
    });
  });
}

async function handleVideoUpload(file, customName = '') {
  if (!file) return;
  try {
    const entry = await saveVideoBlob(file, customName);
    await renderVideoLibrary();
    showToast(`Saved ${entry.kind.toUpperCase()} "${entry.name}" to Local Media! Click Add to place it.`, 'ok');
    logEvent('info', 'Media', `Saved local ${entry.kind} "${entry.name}" (${(entry.size / 1048576).toFixed(2)} MB)`);
  } catch (err) {
    logEvent('error', 'Media', `Upload failed: ${err.message}`);
    showToast(`Upload failed: ${err.message}`, 'err');
  }
}

const widgetChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('relaycast_widget') : null;
function getActiveLowerThird() {
  const sc = activeScene();
  const lt = sc?.sources.find((s) => s.type === 'lowerthird' && s.visible);
  if (!lt) return { title: '', subtitle: '', ticker: '', enabled: false, liveBadge: true };
  return { title: lt.props?.title || '', subtitle: lt.props?.subtitle || '', ticker: lt.props?.ticker || '', enabled: true, liveBadge: true };
}
function pushWidgetUpdate() {
  if (widgetChannel) widgetChannel.postMessage({ type: 'overlay', overlay: getActiveLowerThird(), live: live.active });
  updateWidgetUrlField();
}

// Hidden DOM-attached media elements so browsers reliably decode video frames
const media = {
  camStream: null,
  micStream: null,
  screenStream: null,
  camVideo: document.createElement('video'),
  screenVideo: document.createElement('video'),
  audioCtx: null,
  audioDest: null,
  micGain: null,
  micSourceNode: null,
  screenGain: null,
  analyser: null,
  meterRunning: false,
};
[media.camVideo, media.screenVideo].forEach((v) => {
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  v.setAttribute('playsinline', '');
  v.setAttribute('muted', '');
});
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
const ctx_decl_marker = $('stageCanvas');
let ctx = canvas.getContext('2d');
void ctx_decl_marker;
const programCanvas = $('programCanvas');
const pCtx = programCanvas ? programCanvas.getContext('2d') : null;

// Utilities
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function isSafeHttpUrl(url) {
  try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:'; } catch (_) { return false; }
}
function normalizeVpsUrl(url) { return String(url || '').trim().replace(/\/+$/, ''); }
function isAllowedVpsUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'));
  } catch (_) { return false; }
}
function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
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
  }, 3200);
}
async function copyToClipboard(text, label = 'Copied') {
  const val = String(text || '');
  if (!val) return showToast('Nothing to copy yet.', 'warn');
  try {
    await navigator.clipboard.writeText(val);
    showToast(`${label} copied!`, 'ok');
  } catch (_) {
    try {
      const ta = document.createElement('textarea');
      ta.value = val; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
      showToast(`${label} copied!`, 'ok');
    } catch (err) { showToast(`Copy failed: ${err.message}`, 'err'); }
  }
}

function formatHms(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const h = String(Math.floor(s / 3600)).padStart(2, '0');
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(s % 60).padStart(2, '0');
  return `${h}:${m}:${sec}`;
}

function logEvent(level, category, message) {
  appState.logs.unshift({
    id: uid('log'),
    time: new Date().toLocaleTimeString(),
    level, // 'error' | 'warn' | 'info'
    category,
    message: String(message).slice(0, 300),
  });
  if (appState.logs.length > 100) appState.logs.length = 100;
  saveState();
  renderLogs();
}

function renderLogs() {
  const badge = $('errorBadgeCount');
  const errCount = appState.logs.filter((l) => l.level === 'error' || l.level === 'warn').length;
  if (badge) {
    badge.textContent = String(errCount);
    badge.classList.toggle('hidden', errCount === 0);
  }
  const list = $('errorsList');
  if (list) {
    list.innerHTML = '';
    if (!appState.logs.length) {
      list.innerHTML = '<p class="muted small">No errors or warnings recorded.</p>';
    } else {
      for (const l of appState.logs) {
        const el = document.createElement('div');
        el.className = `log-item ${l.level}`;
        el.innerHTML = `
          <div><strong>[${escapeHtml(l.category)}]</strong> ${escapeHtml(l.message)}</div>
          <span class="log-meta">${escapeHtml(l.time)}</span>
        `;
        list.appendChild(el);
      }
    }
  }
  const hist = $('streamHistoryList');
  if (hist) {
    hist.innerHTML = '';
    if (!appState.stats.history.length) {
      hist.innerHTML = '<p class="muted small">No completed streams yet.</p>';
    } else {
      for (const h of appState.stats.history) {
        const el = document.createElement('div');
        el.className = 'dest-item';
        el.innerHTML = `<div><div class="dest-name">${escapeHtml(h.date)}</div><div class="dest-sub">${escapeHtml(h.mode)} • ${h.targets} platform(s) • ${h.failovers || 0} failover(s)</div></div><strong>${formatHms(h.durationSec)}</strong>`;
        hist.appendChild(el);
      }
    }
  }
}

function renderStats() {
  const curSec = live.active ? Math.floor((Date.now() - live.startedAt) / 1000) : 0;
  if ($('statSessionTime')) $('statSessionTime').textContent = formatHms(curSec);
  if ($('statTotalTime')) $('statTotalTime').textContent = formatHms((appState.stats.totalLiveSec || 0) + curSec);
  if ($('statFailovers')) $('statFailovers').textContent = String(currentFailoverCount);
  if ($('statLastSession')) $('statLastSession').textContent = appState.stats.lastSessionSec ? formatHms(appState.stats.lastSessionSec) : '--';
  updateLiveHud();
}

function hasActiveMic() {
  return !!(media.micStream && media.micStream.getAudioTracks().length);
}

function updateLiveHud() {
  const liveChip = $('hudLiveChip');
  if (!liveChip) return;
  const curSec = live.active ? Math.floor((Date.now() - live.startedAt) / 1000) : 0;
  liveChip.classList.toggle('live', !!live.active);
  $('hudLiveTime').textContent = live.active ? `LIVE ${formatHms(curSec)}` : 'OFFLINE';

  const micActive = hasActiveMic();
  $('hudMicChip').classList.toggle('ok', micActive && !appState.audio.micMuted);
  $('hudMicChip').classList.toggle('warn', micActive && appState.audio.micMuted);
  const startBtn = $('startMicOnlyBtn');
  if ($('toggleMicTransportBtn')) {
    $('toggleMicTransportBtn').classList.toggle('btn-primary', micActive && !appState.audio.micMuted);
    if ($('toggleMicTransportLabel')) $('toggleMicTransportLabel').textContent = micActive ? 'Mic On' : 'Mic';
  }
  if (startBtn) startBtn.textContent = micActive ? 'Stop Microphone' : 'Start Microphone';

  $('hudCamChip').classList.toggle('ok', !!media.camStream);
  $('hudScrChip').classList.toggle('ok', !!media.screenStream);

  const kbps = live.active ? (live.measuredKbps || 0) : 0;
  $('hudSigSpeed').textContent = `${kbps} kbps`;
  $('hudSigChip').classList.toggle('ok', live.active && kbps >= 1000);
  $('hudSigChip').classList.toggle('warn', live.active && kbps > 0 && kbps < 1000);

  $('hudVpsChip').classList.toggle('ok', !!appState.vps.connected);
  $('hudVpsText').textContent = appState.vps.connected ? 'VPS On' : 'VPS Off';

  const sb = $('hudScenesBar');
  if (sb) {
    sb.innerHTML = '';
    appState.scenes.slice(0, 6).forEach((sc, idx) => {
      const b = document.createElement('button');
      b.className = `hud-sc-btn ${sc.id === appState.activeSceneId ? 'active' : ''}`;
      b.title = `Scene ${idx + 1}: ${sc.name}`;
      b.textContent = String(idx + 1);
      b.addEventListener('click', () => {
        appState.activeSceneId = sc.id;
        selectedSourceId = null;
        saveState(); renderScenes(); renderSources(); renderInspector(); pushWidgetUpdate();
      });
      sb.appendChild(b);
    });
  }
}

function updateLayoutLockUi() {
  const btn = $('toggleLayoutLockBtn');
  const lbl = $('layoutLockLabel');
  const wrap = $('canvasWrap');
  if (!btn || !lbl) return;
  btn.classList.toggle('locked', !!appState.layoutLocked);
  lbl.textContent = appState.layoutLocked ? 'Locked' : 'Lock';
  if (wrap) wrap.classList.toggle('layout-locked', !!appState.layoutLocked);
}

function updateLockAllBtn() {
  const btn = $('lockAllSourcesBtn');
  const sc = activeScene();
  if (!btn || !sc) return;
  const allLocked = sc.sources.length > 0 && sc.sources.every((s) => s.locked);
  btn.textContent = allLocked ? 'Unlock All' : 'Lock All';
}

// Pure Canvas 2D Atmospheric Effects (Snow, Lightning, Rain, Lights, Sparks, Confetti) & Gift Bursts
const FX_DEFS = [
  { id: 'matrix', label: 'Matrix Rain' },
  { id: 'binary', label: 'Binary Bits' },
  { id: 'code_float', label: 'Float Code' },
  { id: 'scanlines', label: 'CRT Hacker' },
  { id: 'neon_grid', label: 'Neon Grid' },
  { id: 'pixels', label: 'Game Pixels' },
  { id: 'snow', label: 'Snowfall' },
  { id: 'lights', label: 'Xmas Lights' },
  { id: 'rain', label: 'Rain' },
  { id: 'lightning', label: 'Lightning' },
  { id: 'sparks', label: 'Gold Sparks' },
  { id: 'confetti', label: 'Confetti' },
];
const GIFT_DEFS = [
  { id: 'access', label: 'Access OK' },
  { id: 'glitch', label: 'Glitch Hit' },
  { id: 'code_burst', label: 'Code Burst' },
  { id: 'bug_squash', label: 'Bug Squash' },
  { id: 'levelup', label: 'Level Up' },
  { id: 'gg_pulse', label: 'GG Pulse' },
  { id: 'hearts', label: 'Hearts' },
  { id: 'coins', label: 'Gold Coins' },
  { id: 'fireworks', label: 'Fireworks' },
  { id: 'stars', label: 'Star Shower' },
  { id: 'thunder', label: 'Thunder' },
  { id: 'confetti', label: 'Confetti Pop' },
];

const CODE_TOKENS = ['<div>', '{}', '=>', 'fn()', 'git', '0x1F', 'SQL', 'API', 'if()', 'npm', '[]', 'SSH'];
const fxParticles = {
  snow: Array.from({ length: 140 }, () => ({ x: Math.random() * BASE_W, y: Math.random() * BASE_H, r: 1.5 + Math.random() * 3.8, vy: 0.7 + Math.random() * 1.8, vx: Math.random() * 0.6 - 0.3, p: Math.random() * 6.28 })),
  rain: Array.from({ length: 180 }, () => ({ x: Math.random() * BASE_W, y: Math.random() * BASE_H, l: 14 + Math.random() * 18, vy: 11 + Math.random() * 8 })),
  sparks: Array.from({ length: 90 }, () => ({ x: Math.random() * BASE_W, y: Math.random() * BASE_H, r: 1.5 + Math.random() * 3, vy: 0.8 + Math.random() * 1.6, p: Math.random() * 6.28 })),
  confetti: Array.from({ length: 120 }, () => ({ x: Math.random() * BASE_W, y: Math.random() * BASE_H, w: 6 + Math.random() * 6, h: 4 + Math.random() * 5, vy: 1.5 + Math.random() * 2.5, rot: Math.random() * 6.28, col: ['#f43f5e', '#f59e0b', '#10b981', '#38bdf8', '#a855f7'][Math.floor(Math.random() * 5)] })),
  matrix: Array.from({ length: 64 }, (_, i) => ({ x: i * 20, y: Math.random() * BASE_H, vy: 3.5 + Math.random() * 5.5, len: 6 + Math.floor(Math.random() * 8) })),
  binary: Array.from({ length: 90 }, () => ({ x: Math.random() * BASE_W, y: Math.random() * BASE_H, vy: 1.4 + Math.random() * 2.8, txt: Math.random() > 0.5 ? '1' : '0' })),
  code: Array.from({ length: 34 }, () => ({ x: Math.random() * BASE_W, y: Math.random() * BASE_H, vy: 0.8 + Math.random() * 1.5, txt: CODE_TOKENS[Math.floor(Math.random() * CODE_TOKENS.length)], col: ['#38bdf8', '#a5b4fc', '#4ade80', '#f472b6'][Math.floor(Math.random() * 4)] })),
  pixels: Array.from({ length: 80 }, () => ({ x: Math.random() * BASE_W, y: Math.random() * BASE_H, s: 5 + Math.floor(Math.random() * 7), vy: 1 + Math.random() * 2.2, col: ['#22d3ee', '#f43f5e', '#facc15', '#a855f7', '#4ade80'][Math.floor(Math.random() * 5)] })),
};
let activeBannerFlash = null; // { text, color, sub, alpha }
let activeGlitchUntil = 0;
const activeCustomGifts = []; // { el, isVideo, pos, startAt, endAt, name }
const customGiftMetaCache = new Map();
let activeBolt = null; // { pts, alpha }
let nextBoltAt = Date.now() + 2600;
const giftBursts = []; // array of active gift particles

function spawnLightningBolt() {
  const startX = 180 + Math.random() * (BASE_W - 360);
  const pts = [{ x: startX, y: 0 }];
  let x = startX, y = 0;
  while (y < BASE_H * 0.82) {
    x += (Math.random() - 0.5) * 90;
    y += 45 + Math.random() * 55;
    pts.push({ x, y });
  }
  activeBolt = { pts, alpha: 1 };
}

function drawVectorHeart(c, x, y, size, color, alpha) {
  c.save();
  c.translate(x, y);
  c.scale(size / 20, size / 20);
  c.globalAlpha = alpha;
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(0, 6);
  c.bezierCurveTo(-12, -6, -12, -16, 0, -8);
  c.bezierCurveTo(12, -16, 12, -6, 0, 6);
  c.fill();
  c.restore();
}

function drawVectorStar(c, x, y, r, color, alpha) {
  c.save();
  c.translate(x, y);
  c.globalAlpha = alpha;
  c.fillStyle = color;
  c.beginPath();
  for (let i = 0; i < 5; i++) {
    const a = (i * 4 * Math.PI) / 5 - Math.PI / 2;
    const px = Math.cos(a) * r, py = Math.sin(a) * r;
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
  }
  c.closePath();
  c.fill();
  c.restore();
}

function triggerGiftBurst(kind) {
  if (kind === 'thunder') {
    spawnLightningBolt(); showToast('Thunder strike!', 'info'); return;
  }
  if (kind === 'glitch') {
    activeGlitchUntil = Date.now() + 1400; showToast('Glitch effect triggered!', 'ok'); return;
  }
  if (kind === 'access') {
    activeBannerFlash = { text: 'ACCESS GRANTED', sub: 'SYSTEM BREACH CONFIRMED', color: '#22c55e', alpha: 1 };
    for (let i = 0; i < 40; i++) giftBursts.push({ kind: 'token', txt: Math.random() > 0.5 ? '1' : '0', x: Math.random() * BASE_W, y: Math.random() * BASE_H * 0.4, vx: (Math.random() - 0.5) * 3, vy: 3 + Math.random() * 5, life: 1, r: 18, col: '#4ade80' });
    showToast('Access Granted!', 'ok'); return;
  }
  if (kind === 'levelup') {
    activeBannerFlash = { text: 'LEVEL UP!', sub: '+500 XP GAINED', color: '#facc15', alpha: 1 };
    for (let i = 0; i < 36; i++) giftBursts.push({ kind: 'star', x: BASE_W / 2 + (Math.random() - 0.5) * 300, y: BASE_H * 0.65, vx: (Math.random() - 0.5) * 9, vy: -(4 + Math.random() * 7), g: 0.14, life: 1, r: 12 + Math.random() * 8, col: i % 2 === 0 ? '#facc15' : '#38bdf8' });
    showToast('Level Up!', 'ok'); return;
  }
  if (kind === 'gg_pulse') {
    activeBannerFlash = { text: 'GG WP!', sub: 'GREAT PLAY', color: '#38bdf8', alpha: 1 };
    for (let i = 0; i < 30; i++) giftBursts.push({ kind: 'heart', x: BASE_W * (0.15 + Math.random() * 0.7), y: BASE_H + 20, vx: (Math.random() - 0.5) * 2.5, vy: -(3.5 + Math.random() * 3.5), life: 1, r: 18 + Math.random() * 10, col: i % 2 === 0 ? '#38bdf8' : '#a855f7' });
    showToast('GG!', 'ok'); return;
  }
  if (kind === 'code_burst') {
    for (let i = 0; i < 32; i++) {
      giftBursts.push({ kind: 'token', txt: CODE_TOKENS[i % CODE_TOKENS.length], x: BASE_W / 2 + (Math.random() - 0.5) * 260, y: BASE_H * 0.6, vx: (Math.random() - 0.5) * 10, vy: -(3 + Math.random() * 6), g: 0.1, life: 1, r: 18, col: ['#38bdf8', '#a5b4fc', '#4ade80'][i % 3] });
    }
    showToast('Code burst!', 'ok'); return;
  }
  if (kind === 'bug_squash') {
    activeBannerFlash = { text: 'BUG FIXED!', sub: 'DEPLOY SUCCESS', color: '#4ade80', alpha: 1 };
    for (let i = 0; i < 28; i++) {
      giftBursts.push({ kind: 'spark', x: BASE_W / 2 + (Math.random() - 0.5) * 180, y: BASE_H / 2, vx: (Math.random() - 0.5) * 12, vy: (Math.random() - 0.5) * 10, life: 1, r: 4 + Math.random() * 4, col: i % 2 === 0 ? '#ef4444' : '#4ade80' });
    }
    showToast('Bug Squashed!', 'ok'); return;
  }
  if (kind === 'fireworks') {
    for (let b = 0; b < 3; b++) {
      const fx = 220 + Math.random() * (BASE_W - 440);
      const fy = 120 + Math.random() * (BASE_H * 0.45);
      const col = ['#f43f5e', '#facc15', '#38bdf8', '#a855f7', '#4ade80'][Math.floor(Math.random() * 5)];
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * Math.PI * 2;
        const spd = 2.2 + Math.random() * 3.8;
        giftBursts.push({ kind: 'spark', x: fx, y: fy, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd, life: 1, r: 2.5 + Math.random() * 2.5, col });
      }
    }
    showToast('Fireworks burst!', 'ok');
    return;
  }
  const count = kind === 'confetti' ? 70 : 32;
  for (let i = 0; i < count; i++) {
    const col = ['#f43f5e', '#f59e0b', '#10b981', '#38bdf8', '#ec4899'][Math.floor(Math.random() * 5)];
    if (kind === 'hearts') {
      giftBursts.push({ kind: 'heart', x: BASE_W * (0.2 + Math.random() * 0.6), y: BASE_H + Math.random() * 40, vx: (Math.random() - 0.5) * 2.2, vy: -(3 + Math.random() * 3.4), life: 1, r: 18 + Math.random() * 14, col: i % 2 === 0 ? '#f43f5e' : '#fb7185' });
    } else if (kind === 'coins') {
      giftBursts.push({ kind: 'coin', x: 120 + Math.random() * (BASE_W - 240), y: BASE_H + 20, vx: (Math.random() - 0.5) * 2.5, vy: -(6 + Math.random() * 5), g: 0.14, life: 1, r: 12 + Math.random() * 6, col: '#facc15' });
    } else if (kind === 'stars') {
      giftBursts.push({ kind: 'star', x: Math.random() * BASE_W, y: -20 - Math.random() * 80, vx: (Math.random() - 0.5) * 1.4, vy: 3.5 + Math.random() * 3.5, life: 1, r: 10 + Math.random() * 10, col: i % 2 === 0 ? '#fde047' : '#fbbf24' });
    } else {
      giftBursts.push({ kind: 'confetti', x: BASE_W / 2 + (Math.random() - 0.5) * 180, y: BASE_H * 0.55, vx: (Math.random() - 0.5) * 12, vy: -(5 + Math.random() * 8), g: 0.2, life: 1, r: 7 + Math.random() * 5, col });
    }
  }
  showToast(`Gift burst: ${kind}!`, 'ok');
}

function renderLiveFx(c) {
  const active = appState.fx?.active || [];
  const frac = Math.max(0.15, Math.min(1, (appState.fx?.intensity ?? 60) / 100));

  if (active.includes('matrix')) {
    const n = Math.round(fxParticles.matrix.length * frac);
    c.save();
    c.font = '700 15px ui-monospace, Menlo, monospace';
    for (let i = 0; i < n; i++) {
      const col = fxParticles.matrix[i];
      col.y += col.vy;
      if (col.y - col.len * 18 > BASE_H) col.y = -20;
      for (let k = 0; k < col.len; k++) {
        const yy = col.y - k * 18;
        if (yy < -20 || yy > BASE_H + 20) continue;
        c.fillStyle = k === 0 ? '#bbf7d0' : '#22c55e';
        c.globalAlpha = Math.max(0.08, (1 - k / col.len) * 0.72);
        const ch = String.fromCharCode(0x30A0 + ((Math.floor(tickerOffset * 0.25) + i * 7 + k * 3) % 96));
        c.fillText(ch, col.x, yy);
      }
    }
    c.restore();
  }

  if (active.includes('binary')) {
    const n = Math.round(fxParticles.binary.length * frac);
    c.save();
    c.font = '600 16px ui-monospace, Menlo, monospace';
    c.fillStyle = '#38bdf8';
    for (let i = 0; i < n; i++) {
      const b = fxParticles.binary[i];
      b.y += b.vy;
      if (b.y > BASE_H + 20) { b.y = -10; b.x = Math.random() * BASE_W; }
      c.globalAlpha = 0.28 + (i % 5) * 0.08;
      c.fillText(b.txt, b.x, b.y);
    }
    c.restore();
  }

  if (active.includes('code_float')) {
    const n = Math.round(fxParticles.code.length * frac);
    c.save();
    c.font = '700 18px ui-monospace, Menlo, monospace';
    for (let i = 0; i < n; i++) {
      const cd = fxParticles.code[i];
      cd.y -= cd.vy;
      if (cd.y < -30) { cd.y = BASE_H + 30; cd.x = Math.random() * BASE_W; }
      c.fillStyle = cd.col;
      c.globalAlpha = 0.36;
      c.fillText(cd.txt, cd.x, cd.y);
    }
    c.restore();
  }

  if (active.includes('neon_grid')) {
    c.save();
    const horizon = BASE_H * 0.56;
    c.strokeStyle = 'rgba(99, 102, 241, 0.38)';
    c.lineWidth = 1.5;
    for (let i = -8; i <= 8; i++) {
      c.beginPath();
      c.moveTo(BASE_W / 2 + i * 28, horizon);
      c.lineTo(BASE_W / 2 + i * 190, BASE_H);
      c.stroke();
    }
    const move = (tickerOffset * 1.6) % 44;
    for (let y = horizon; y < BASE_H; y += 36) {
      const yy = y + (move * ((y - horizon) / (BASE_H - horizon)));
      c.beginPath(); c.moveTo(0, yy); c.lineTo(BASE_W, yy); c.stroke();
    }
    c.restore();
  }

  if (active.includes('pixels')) {
    const n = Math.round(fxParticles.pixels.length * frac);
    c.save();
    for (let i = 0; i < n; i++) {
      const px = fxParticles.pixels[i];
      px.y -= px.vy;
      if (px.y < -16) { px.y = BASE_H + 16; px.x = Math.random() * BASE_W; }
      c.fillStyle = px.col;
      c.globalAlpha = 0.45;
      c.fillRect(px.x, px.y, px.s, px.s);
    }
    c.restore();
  }

  if (active.includes('scanlines')) {
    c.save();
    c.fillStyle = 'rgba(0, 0, 0, 0.18)';
    for (let y = 0; y < BASE_H; y += 4) c.fillRect(0, y, BASE_W, 2);
    c.restore();
  }

  if (active.includes('snow')) {
    const n = Math.round(fxParticles.snow.length * frac);
    c.save();
    c.fillStyle = '#ffffff';
    for (let i = 0; i < n; i++) {
      const f = fxParticles.snow[i];
      f.y += f.vy;
      f.x += f.vx + Math.sin(tickerOffset * 0.02 + f.p) * 0.5;
      if (f.y > BASE_H + 6) { f.y = -6; f.x = Math.random() * BASE_W; }
      if (f.x > BASE_W + 6) f.x = -6;
      if (f.x < -6) f.x = BASE_W + 6;
      c.globalAlpha = 0.45 + (f.r / 5.5) * 0.5;
      c.beginPath(); c.arc(f.x, f.y, f.r, 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }

  if (active.includes('rain')) {
    const n = Math.round(fxParticles.rain.length * frac);
    c.save();
    c.strokeStyle = 'rgba(148, 210, 255, 0.55)';
    c.lineWidth = 1.6;
    c.beginPath();
    for (let i = 0; i < n; i++) {
      const d = fxParticles.rain[i];
      d.y += d.vy; d.x -= 2.4;
      if (d.y > BASE_H) { d.y = -20; d.x = Math.random() * (BASE_W + 120); }
      c.moveTo(d.x, d.y); c.lineTo(d.x - 4, d.y + d.l);
    }
    c.stroke();
    c.restore();
  }

  if (active.includes('sparks')) {
    const n = Math.round(fxParticles.sparks.length * frac);
    c.save();
    for (let i = 0; i < n; i++) {
      const sp = fxParticles.sparks[i];
      sp.y -= sp.vy;
      sp.x += Math.sin(tickerOffset * 0.03 + sp.p) * 0.6;
      if (sp.y < -8) { sp.y = BASE_H + 8; sp.x = Math.random() * BASE_W; }
      c.globalAlpha = 0.35 + Math.sin(tickerOffset * 0.08 + sp.p) * 0.3;
      c.fillStyle = '#fbbf24';
      c.beginPath(); c.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }

  if (active.includes('confetti')) {
    const n = Math.round(fxParticles.confetti.length * frac);
    c.save();
    for (let i = 0; i < n; i++) {
      const cf = fxParticles.confetti[i];
      cf.y += cf.vy; cf.rot += 0.08;
      if (cf.y > BASE_H + 10) { cf.y = -10; cf.x = Math.random() * BASE_W; }
      c.save(); c.translate(cf.x, cf.y); c.rotate(cf.rot);
      c.fillStyle = cf.col; c.fillRect(-cf.w / 2, -cf.h / 2, cf.w, cf.h);
      c.restore();
    }
    c.restore();
  }

  if (active.includes('lights')) {
    const bulbs = ['#ef4444', '#facc15', '#22c55e', '#38bdf8', '#f472b6'];
    const count = 24;
    c.save();
    c.strokeStyle = 'rgba(30,41,59,0.9)';
    c.lineWidth = 2.5;
    c.beginPath();
    for (let i = 0; i <= count; i++) {
      const bx = (i / count) * BASE_W;
      const by = 14 + Math.sin((i / count) * Math.PI * 4) * 9 + 8;
      if (i === 0) c.moveTo(bx, by); else c.lineTo(bx, by);
    }
    c.stroke();
    for (let i = 1; i < count; i++) {
      const bx = (i / count) * BASE_W;
      const by = 14 + Math.sin((i / count) * Math.PI * 4) * 9 + 8;
      const col = bulbs[i % bulbs.length];
      const glow = 0.55 + Math.sin(tickerOffset * 0.08 + i * 1.1) * 0.4;
      c.globalAlpha = glow;
      c.fillStyle = col;
      c.shadowColor = col;
      c.shadowBlur = 14;
      c.beginPath(); c.arc(bx, by + 5, 5.5, 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }

  if (active.includes('lightning') && Date.now() >= nextBoltAt) {
    spawnLightningBolt();
    nextBoltAt = Date.now() + 2600 + Math.random() * 4800;
  }
  if (activeBolt && activeBolt.alpha > 0.02) {
    c.save();
    c.fillStyle = `rgba(226, 238, 255, ${activeBolt.alpha * 0.28})`;
    c.fillRect(0, 0, BASE_W, BASE_H);
    c.strokeStyle = `rgba(255,255,255,${activeBolt.alpha})`;
    c.shadowColor = '#93c5fd';
    c.shadowBlur = 24;
    c.lineWidth = 5;
    c.beginPath();
    activeBolt.pts.forEach((pt, idx) => idx === 0 ? c.moveTo(pt.x, pt.y) : c.lineTo(pt.x, pt.y));
    c.stroke();
    c.restore();
    activeBolt.alpha -= 0.055;
    if (activeBolt.alpha <= 0.02) activeBolt = null;
  }

  // Active one-click Gift Burst particles
  for (let i = giftBursts.length - 1; i >= 0; i--) {
    const g = giftBursts[i];
    g.x += g.vx; g.y += g.vy;
    if (g.g) g.vy += g.g;
    g.life -= 0.012;
    if (g.life <= 0) { giftBursts.splice(i, 1); continue; }
    if (g.kind === 'heart') drawVectorHeart(c, g.x, g.y, g.r, g.col, g.life);
    else if (g.kind === 'star') drawVectorStar(c, g.x, g.y, g.r, g.col, g.life);
    else if (g.kind === 'token') {
      c.save(); c.globalAlpha = g.life; c.fillStyle = g.col; c.font = `700 ${g.r}px ui-monospace, Menlo, monospace`;
      c.fillText(g.txt, g.x, g.y); c.restore();
    } else if (g.kind === 'coin') {
      c.save(); c.globalAlpha = g.life; c.fillStyle = '#facc15'; c.strokeStyle = '#b45309'; c.lineWidth = 2.5;
      c.beginPath(); c.arc(g.x, g.y, g.r, 0, Math.PI * 2); c.fill(); c.stroke(); c.restore();
    } else if (g.kind === 'confetti') {
      c.save(); c.globalAlpha = g.life; c.fillStyle = g.col; c.fillRect(g.x, g.y, g.r, g.r * 0.65); c.restore();
    } else {
      c.save(); c.globalAlpha = g.life; c.fillStyle = g.col; c.shadowColor = g.col; c.shadowBlur = 10;
      c.beginPath(); c.arc(g.x, g.y, g.r, 0, Math.PI * 2); c.fill(); c.restore();
    }
  }

  // Glitch flash bars
  if (Date.now() < activeGlitchUntil) {
    c.save();
    for (let i = 0; i < 8; i++) {
      const gy = Math.random() * BASE_H;
      const gh = 6 + Math.random() * 26;
      c.fillStyle = i % 2 === 0 ? 'rgba(34,211,238,0.32)' : 'rgba(244,63,94,0.32)';
      c.fillRect(0, gy, BASE_W, gh);
    }
    c.restore();
  }

  // Banner flash (Access Granted / Level Up / GG / Bug Fixed)
  if (activeBannerFlash && activeBannerFlash.alpha > 0.02) {
    c.save();
    c.globalAlpha = activeBannerFlash.alpha;
    const bw = 460, bh = 108, bx = (BASE_W - bw) / 2, by = (BASE_H - bh) / 2;
    drawRoundedRectPath(c, bx, by, bw, bh, 16);
    c.fillStyle = 'rgba(8, 11, 16, 0.9)'; c.fill();
    c.strokeStyle = activeBannerFlash.color; c.lineWidth = 4; c.stroke();
    c.fillStyle = activeBannerFlash.color; c.font = '800 40px Inter, system-ui, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(activeBannerFlash.text, BASE_W / 2, by + 44);
    c.fillStyle = '#e2e8f0'; c.font = '600 17px ui-monospace, Menlo, monospace';
    c.fillText(activeBannerFlash.sub, BASE_W / 2, by + 82);
    c.restore();
    activeBannerFlash.alpha -= 0.012;
    if (activeBannerFlash.alpha <= 0.02) activeBannerFlash = null;
  }

  // Uploaded Custom Gift Overlays (GIF / PNG / Video)
  const now = Date.now();
  for (let i = activeCustomGifts.length - 1; i >= 0; i--) {
    const cg = activeCustomGifts[i];
    if (now >= cg.endAt) {
      if (cg.isVideo) { try { cg.el.pause(); } catch (_) {} }
      activeCustomGifts.splice(i, 1);
      continue;
    }
    const prog = (now - cg.startAt) / (cg.endAt - cg.startAt);
    const alpha = prog > 0.8 ? (1 - prog) / 0.2 : prog < 0.08 ? prog / 0.08 : 1;
    let w = 280, h = 280, x = (BASE_W - w) / 2, y = (BASE_H - h) / 2;
    if (cg.pos === 'corner') { w = 220; h = 220; x = BASE_W - w - 36; y = 60; }
    else if (cg.pos === 'bottom') { w = 240; h = 240; x = (BASE_W - w) / 2; y = BASE_H - prog * (BASE_H + 120); }
    else if (cg.pos === 'full') { x = 0; y = 0; w = BASE_W; h = BASE_H; }
    c.save();
    c.globalAlpha = Math.max(0, Math.min(1, alpha));
    if (cg.isVideo && cg.el.readyState >= 2) c.drawImage(cg.el, x, y, w, h);
    else if (!cg.isVideo && cg.el.complete && cg.el.naturalWidth > 0) c.drawImage(cg.el, x, y, w, h);
    c.restore();
  }
}

async function renderCustomGiftsGrid() {
  const box = $('customGiftsGrid');
  if (!box) return;
  box.innerHTML = '';
  try {
    const all = await listVideoEntries();
    const gifts = all.filter((x) => x.kind === 'gift');
    if (!gifts.length) { box.innerHTML = '<div class="muted tiny">No custom gifts uploaded yet.</div>'; return; }
    for (const g of gifts) {
      const card = document.createElement('div');
      card.className = 'dock-item';
      card.innerHTML = `
        <div class="dock-item-main"><span class="dock-item-title">${escapeHtml(g.name)}</span></div>
        <div class="dock-item-actions">
          <button class="btn btn-xs btn-primary" data-fire-gift="${g.id}">Send</button>
          <button class="icon-btn" title="Delete" data-del-gift="${g.id}">${ICONS.trash}</button>
        </div>
      `;
      card.querySelector('[data-fire-gift]').addEventListener('click', async () => {
        const blob = await getVideoBlob(g.id);
        if (!blob) return showToast('Gift file not found.', 'err');
        const isVideo = (blob.type || '').startsWith('video/');
        const url = URL.createObjectURL(blob);
        let el;
        if (isVideo) {
          el = document.createElement('video');
          el.src = url; el.muted = true; el.playsInline = true; el.loop = true; el.play().catch(() => {});
        } else {
          el = new Image(); el.src = url;
        }
        const meta = customGiftMetaCache.get(g.id) || { duration: Number($('giftDurationInput')?.value) || 4, pos: $('giftPosSelect')?.value || 'center' };
        const durMs = Math.max(1, Math.min(15, meta.duration || 4)) * 1000;
        activeCustomGifts.push({ el, isVideo, pos: meta.pos, startAt: Date.now(), endAt: Date.now() + durMs, name: g.name });
        showToast(`Sent gift "${g.name}"!`, 'ok');
      });
      card.querySelector('[data-del-gift]').addEventListener('click', async () => {
        await deleteVideoEntry(g.id); renderCustomGiftsGrid(); showToast('Gift removed.', 'info');
      });
      box.appendChild(card);
    }
  } catch (_) {}
}

$('giftUploadInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const name = ($('giftNameInput')?.value || '').trim();
  const duration = Number($('giftDurationInput')?.value) || 4;
  const pos = $('giftPosSelect')?.value || 'center';
  try {
    const entry = await saveVideoBlob(f, name || f.name, 'gift');
    customGiftMetaCache.set(entry.id, { duration, pos });
    if ($('giftNameInput')) $('giftNameInput').value = '';
    await renderCustomGiftsGrid();
    showToast(`Saved custom gift "${entry.name}"!`, 'ok');
  } catch (err) {
    showToast(`Gift upload failed: ${err.message}`, 'err');
  }
});

function renderFxControls() {
  const tg = $('fxTogglesGrid');
  if (!tg) return;
  tg.innerHTML = '';
  const active = appState.fx?.active || [];
  FX_DEFS.forEach((d) => {
    const on = active.includes(d.id);
    const b = document.createElement('button');
    b.className = `preset-card ${on ? 'fx-on' : ''}`;
    b.style.borderColor = on ? 'var(--accent)' : '';
    b.style.background = on ? 'var(--accent-soft)' : '';
    b.innerHTML = `<div class="row-gap space-between"><span>${escapeHtml(d.label)}</span><span class="status-tag ${on ? 'live' : ''}">${on ? 'ON' : 'OFF'}</span></div>`;
    b.addEventListener('click', () => {
      const list = appState.fx.active || [];
      if (list.includes(d.id)) appState.fx.active = list.filter((x) => x !== d.id);
      else appState.fx.active = [...list, d.id];
      if (d.id === 'lightning' && appState.fx.active.includes('lightning')) spawnLightningBolt();
      saveState();
      renderFxControls();
    });
    tg.appendChild(b);
  });

  const gg = $('giftBurstsGrid');
  if (gg && !gg.childElementCount) {
    GIFT_DEFS.forEach((g) => {
      const b = document.createElement('button');
      b.className = 'preset-card';
      b.innerHTML = `<strong>${escapeHtml(g.label)}</strong>`;
      b.addEventListener('click', () => triggerGiftBurst(g.id));
      gg.appendChild(b);
    });
  }

  $('fxIntensitySlider').value = appState.fx?.intensity ?? 60;
  $('fxIntensityVal').textContent = `${appState.fx?.intensity ?? 60}%`;
  renderCustomGiftsGrid();
}

$('fxIntensitySlider').addEventListener('input', (e) => {
  appState.fx.intensity = Number(e.target.value);
  $('fxIntensityVal').textContent = `${appState.fx.intensity}%`;
  saveState();
});
$('fxClearAllBtn').addEventListener('click', () => {
  appState.fx.active = [];
  giftBursts.length = 0;
  activeBolt = null;
  saveState();
  renderFxControls();
  showToast('All effects turned off.', 'info');
});

// Navigation (Home, Studio, Plugins & Backup, Platforms, VPS, Errors)
function openView(tab) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `tab-${tab}`));
  appState.lastView = tab;
  saveState();
  updateHomeProgress();
}
document.querySelectorAll('.nav-btn').forEach((btn) => btn.addEventListener('click', () => openView(btn.dataset.tab)));
document.querySelectorAll('[data-goto]').forEach((el) => el.addEventListener('click', () => openView(el.dataset.goto)));
$('enterStudioBtn').addEventListener('click', () => openView('studio'));

// Studio Category Rail
function openCategory(cat) {
  document.querySelectorAll('.cat-btn').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));
  document.querySelectorAll('.cat-pane').forEach((p) => p.classList.toggle('active', p.id === `cat-${cat}`));
  appState.lastCategory = cat;
  saveState();
}
document.querySelectorAll('.cat-btn').forEach((btn) => btn.addEventListener('click', () => openCategory(btn.dataset.cat)));

// Home Setup Progress Checklist
function updateHomeProgress() {
  const vpsOk = !!appState.vps.connected;
  const destOk = appState.destinations.some((d) => d.enabled);
  const camOk = !!media.camStream;
  const done = [vpsOk, destOk, camOk].filter(Boolean).length;
  $('chkVps').classList.toggle('done', vpsOk);
  $('chkDest').classList.toggle('done', destOk);
  $('chkCam').classList.toggle('done', camOk);
  $('setupProgressLabel').textContent = `${done} / 3 Complete`;
  $('setupProgressBar').style.width = `${Math.round((done / 3) * 100)}%`;
  $('homeVpsMeta').textContent = vpsOk ? 'Connected • Manage VPS →' : 'Configure VPS →';
  $('homeDestMeta').textContent = destOk ? `${appState.destinations.filter((d) => d.enabled).length} platform(s) ready →` : 'Manage platforms →';
}
$('chkCam').addEventListener('click', () => { toggleCamera().then(() => updateHomeProgress()); });

// Apply Theme & Scene Colors
function applyTheme(bg, accent, saveThemeId = null) {
  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--accent-soft', hexToRgba(accent, 0.16));
  const sc = activeScene();
  if (sc) {
    sc.sources.forEach((s) => {
      if (s.type === 'color' && s.name.toLowerCase().includes('back')) s.props.color = bg;
      if (s.type === 'camera') s.props.borderColor = accent;
      if (s.type === 'lowerthird') s.props.accent = accent;
      if (s.type === 'text' && s.props.bgColor && s.props.bgColor !== 'transparent') {
        s.props.bgColor = hexToRgba(accent, 0.2);
      }
    });
  }
  if (saveThemeId) appState.themeId = saveThemeId;
  $('customBgColorPicker').value = bg;
  $('customAccentColorPicker').value = accent;
  saveState();
}

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#6366f1').replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function captureCurrentLayoutSnapshot() {
  const sc = activeScene();
  if (!sc) return { cam: null, scr: null };
  const cam = sc.sources.find((s) => s.type === 'camera');
  const scr = sc.sources.find((s) => s.type === 'screen');
  const pick = (s) => s ? { x: Math.round(s.x), y: Math.round(s.y), w: Math.round(s.w), h: Math.round(s.h), visible: !!s.visible, opacity: s.opacity ?? 100, rotation: s.rotation ?? 0, shape: s.props?.shape || 'rounded' } : null;
  return { cam: pick(cam), scr: pick(scr) };
}

function applyLayoutSnapshot(snap) {
  const sc = activeScene();
  if (!sc || !snap) return;
  if (snap.scr) {
    let scr = sc.sources.find((s) => s.type === 'screen');
    if (!scr) {
      scr = createSourceByType('screen');
      const camIdx = sc.sources.findIndex((s) => s.type === 'camera');
      if (camIdx >= 0) sc.sources.splice(camIdx, 0, scr); else sc.sources.push(scr);
    }
    Object.assign(scr, { x: snap.scr.x, y: snap.scr.y, w: snap.scr.w, h: snap.scr.h, visible: snap.scr.visible !== false, opacity: snap.scr.opacity ?? 100, rotation: snap.scr.rotation ?? 0 });
    if (snap.scr.shape) scr.props = { ...(scr.props || {}), shape: snap.scr.shape };
  }
  if (snap.cam) {
    let cam = sc.sources.find((s) => s.type === 'camera');
    if (!cam) { cam = createSourceByType('camera'); sc.sources.push(cam); }
    Object.assign(cam, { x: snap.cam.x, y: snap.cam.y, w: snap.cam.w, h: snap.cam.h, visible: snap.cam.visible !== false, opacity: snap.cam.opacity ?? 100, rotation: snap.cam.rotation ?? 0 });
    if (snap.cam.shape) cam.props = { ...(cam.props || {}), shape: snap.cam.shape };
  }
}

function renderLayoutThumbFromSnap(snap, fallbackHtml) {
  if (!snap || (!snap.cam && !snap.scr)) return fallbackHtml;
  const pct = (val, max) => `${Math.max(0, Math.min(100, (val / max) * 100)).toFixed(1)}%`;
  let html = '';
  if (snap.scr && snap.scr.visible !== false) {
    html += `<div class="lt-box lt-screen" style="left:${pct(snap.scr.x, BASE_W)};top:${pct(snap.scr.y, BASE_H)};width:${pct(snap.scr.w, BASE_W)};height:${pct(snap.scr.h, BASE_H)}"></div>`;
  }
  if (snap.cam && snap.cam.visible !== false) {
    html += `<div class="lt-box lt-cam" style="left:${pct(snap.cam.x, BASE_W)};top:${pct(snap.cam.y, BASE_H)};width:${pct(snap.cam.w, BASE_W)};height:${pct(snap.cam.h, BASE_H)}"></div>`;
  }
  return html || fallbackHtml;
}

function renderLayoutsGrid() {
  const lg = $('layoutPresetsGrid');
  if (!lg) return;
  lg.innerHTML = '';
  const overrides = appState.defaultLayoutOverrides || {};

  LAYOUT_PRESETS.forEach((lp) => {
    const customSnap = overrides[lp.id] || null;
    const isModified = !!customSnap;
    const card = document.createElement('div');
    card.className = 'preset-card';
    card.style.borderColor = isModified ? 'var(--accent)' : '';
    card.innerHTML = `
      <div class="layout-thumb" data-apply-lp="${lp.id}">${renderLayoutThumbFromSnap(customSnap, lp.thumb)}</div>
      <div class="row-gap space-between" style="gap:4px;">
        <span style="font-size:0.74rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" data-apply-lp="${lp.id}">${escapeHtml(lp.name)}${isModified ? ' *' : ''}</span>
      </div>
      <div class="row-gap" style="gap:4px;">
        <button class="btn btn-xs btn-primary flex-1" data-save-lp="${lp.id}" title="Save current canvas layout here">Save</button>
        <button class="btn btn-xs btn-ghost flex-1" data-reset-lp="${lp.id}" title="Reset this layout to factory default">Reset</button>
      </div>
    `;
    card.querySelectorAll('[data-apply-lp]').forEach((el) => el.addEventListener('click', () => {
      if (appState.layoutLocked) return showToast('Layout is locked. Unlock it first.', 'warn');
      if (customSnap) {
        applyLayoutSnapshot(customSnap);
      } else {
        const sc = activeScene();
        if (!sc) return;
        let cam = sc.sources.find((s) => s.type === 'camera');
        let scr = sc.sources.find((s) => s.type === 'screen');
        if (!cam && lp.id !== 'screen_full') { cam = createSourceByType('camera'); sc.sources.push(cam); }
        if (!scr && lp.id !== 'cam_full' && lp.id !== 'podcast') {
          scr = createSourceByType('screen');
          const camIdx = sc.sources.findIndex((s) => s.type === 'camera');
          if (camIdx >= 0) sc.sources.splice(camIdx, 0, scr); else sc.sources.push(scr);
        }
        lp.apply(cam, scr);
      }
      saveState(); renderSources(); renderInspector();
      showToast(`Applied layout: ${lp.name}`, 'ok');
    }));
    card.querySelector('[data-save-lp]').addEventListener('click', (e) => {
      e.stopPropagation();
      appState.defaultLayoutOverrides = { ...(appState.defaultLayoutOverrides || {}), [lp.id]: captureCurrentLayoutSnapshot() };
      saveState(); renderLayoutsGrid();
      showToast(`Saved current arrangement to "${lp.name}"!`, 'ok');
    });
    card.querySelector('[data-reset-lp]').addEventListener('click', (e) => {
      e.stopPropagation();
      if (appState.defaultLayoutOverrides && lp.id in appState.defaultLayoutOverrides) {
        delete appState.defaultLayoutOverrides[lp.id];
        saveState();
      }
      if (!appState.layoutLocked) {
        const sc = activeScene();
        if (sc) {
          const cam = sc.sources.find((s) => s.type === 'camera');
          const scr = sc.sources.find((s) => s.type === 'screen');
          lp.apply(cam, scr);
          renderSources(); renderInspector();
        }
      }
      renderLayoutsGrid();
      showToast(`Reset "${lp.name}" to default!`, 'info');
    });
    lg.appendChild(card);
  });

  const head = $('customLayoutsHead');
  const cg = $('customLayoutsGrid');
  if (!cg) return;
  cg.innerHTML = '';
  const customs = appState.customLayouts || [];
  if (head) head.style.display = customs.length ? 'block' : 'none';
  customs.forEach((cl) => {
    const card = document.createElement('div');
    card.className = 'preset-card';
    card.innerHTML = `
      <div class="layout-thumb" data-apply-cl="${cl.id}">${renderLayoutThumbFromSnap(cl, '')}</div>
      <span style="font-size:0.74rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" data-apply-cl="${cl.id}">${escapeHtml(cl.name)}</span>
      <div class="row-gap" style="gap:4px;">
        <button class="btn btn-xs btn-primary flex-1" data-upd-cl="${cl.id}">Update</button>
        <button class="btn btn-xs btn-danger-ghost" data-del-cl="${cl.id}">Del</button>
      </div>
    `;
    card.querySelectorAll('[data-apply-cl]').forEach((el) => el.addEventListener('click', () => {
      if (appState.layoutLocked) return showToast('Layout is locked. Unlock it first.', 'warn');
      applyLayoutSnapshot(cl);
      saveState(); renderSources(); renderInspector();
      showToast(`Applied "${cl.name}"`, 'ok');
    }));
    card.querySelector('[data-upd-cl]').addEventListener('click', (e) => {
      e.stopPropagation();
      const snap = captureCurrentLayoutSnapshot();
      cl.cam = snap.cam; cl.scr = snap.scr;
      saveState(); renderLayoutsGrid();
      showToast(`Updated "${cl.name}"!`, 'ok');
    });
    card.querySelector('[data-del-cl]').addEventListener('click', (e) => {
      e.stopPropagation();
      appState.customLayouts = appState.customLayouts.filter((x) => x.id !== cl.id);
      saveState(); renderLayoutsGrid();
      showToast(`Deleted "${cl.name}".`, 'info');
    });
    cg.appendChild(card);
  });
}

$('saveNewLayoutBtn').addEventListener('click', () => {
  const inp = $('newLayoutNameInput');
  const name = (inp?.value || '').trim() || `Layout ${(appState.customLayouts?.length || 0) + 1}`;
  const snap = captureCurrentLayoutSnapshot();
  appState.customLayouts = [...(appState.customLayouts || []), { id: uid('lay'), name: name.slice(0, 32), cam: snap.cam, scr: snap.scr }];
  if (inp) inp.value = '';
  saveState(); renderLayoutsGrid();
  showToast(`Saved new layout "${name}"!`, 'ok');
});

function renderThemesAndPresets() {
  // Home swatches
  const homeSw = $('homeColorSwatches');
  homeSw.innerHTML = '';
  COLOR_THEMES.forEach((t) => {
    const dot = document.createElement('button');
    dot.className = 'swatch-dot';
    dot.title = t.name;
    dot.style.background = t.accent;
    dot.addEventListener('click', (e) => {
      e.stopPropagation();
      applyTheme(t.bg, t.accent, t.id);
      showToast(`Applied ${t.name} theme`, 'ok');
    });
    homeSw.appendChild(dot);
  });

  // Studio Colors category
  const cg = $('colorThemesGrid');
  cg.innerHTML = '';
  COLOR_THEMES.forEach((t) => {
    const card = document.createElement('button');
    card.className = 'preset-card';
    card.innerHTML = `
      <div class="theme-row">
        <span>${escapeHtml(t.name)}</span>
        <div class="theme-swatches">
          <span class="theme-chip" style="background:${t.bg}"></span>
          <span class="theme-chip" style="background:${t.accent}"></span>
        </div>
      </div>
    `;
    card.addEventListener('click', () => { applyTheme(t.bg, t.accent, t.id); showToast(`Applied ${t.name}`, 'ok'); });
    cg.appendChild(card);
  });

  // Studio Layouts category
  renderLayoutsGrid();

  // Studio Intro & Scene Templates category (visual 16:9 thumbnail + Preview + explicit Add!)
  const ig = $('introPresetsGrid');
  ig.innerHTML = '';
  const themeNow = COLOR_THEMES.find((x) => x.id === appState.themeId) || COLOR_THEMES[0];
  INTRO_TEMPLATES.forEach((tpl) => {
    const card = document.createElement('div');
    card.className = 'preset-card';
    card.style.cursor = 'default';
    let thumbInner;
    if (tpl.id === 'live') {
      thumbInner = `<div class="lt-box lt-screen" style="inset:4px"></div><div class="lt-box lt-cam" style="right:6px;bottom:14px;width:28%;height:34%;border-color:${themeNow.accent}"></div><div style="position:absolute;left:4px;right:4px;bottom:4px;height:10px;background:${themeNow.accent};opacity:0.85;border-radius:2px"></div>`;
    } else if (tpl.id === 'chat') {
      thumbInner = `<div class="lt-box lt-cam" style="left:10%;right:10%;top:8%;bottom:18%;border-color:${themeNow.accent}"></div><div style="position:absolute;left:10%;right:35%;bottom:6px;height:10px;background:${themeNow.accent};border-radius:2px"></div>`;
    } else {
      thumbInner = `<div class="t-main">${escapeHtml(tpl.title)}</div><div class="t-sub">${escapeHtml(tpl.sub)}</div>`;
    }
    card.innerHTML = `
      <div class="tpl-thumb" style="background:${themeNow.bg};border-color:${hexToRgba(themeNow.accent, 0.45)}">${thumbInner}</div>
      <div class="row-gap space-between">
        <div>
          <strong style="display:block;font-size:0.78rem;">${escapeHtml(tpl.name)}</strong>
          <span class="muted tiny">${escapeHtml(tpl.subtitle)}</span>
        </div>
        <div class="row-gap">
          <button class="btn btn-xs btn-ghost" data-prev-tpl="${tpl.id}">Preview</button>
          <button class="btn btn-xs btn-primary" data-add-tpl="${tpl.id}">Add</button>
        </div>
      </div>
    `;
    card.querySelector('[data-prev-tpl]').addEventListener('click', (e) => {
      e.stopPropagation();
      const t = COLOR_THEMES.find((x) => x.id === appState.themeId) || COLOR_THEMES[0];
      if (previewTemplateScene && previewTemplateScene.name === tpl.name) {
        previewTemplateScene = null;
        showToast('Exited template preview.', 'info');
      } else {
        previewTemplateScene = createSceneFromTemplate(tpl, t);
        showToast(`Previewing "${tpl.name}" (click Preview again to exit).`, 'info');
      }
    });
    card.querySelector('[data-add-tpl]').addEventListener('click', (e) => {
      e.stopPropagation();
      previewTemplateScene = null;
      const t = COLOR_THEMES.find((x) => x.id === appState.themeId) || COLOR_THEMES[0];
      const sc = createSceneFromTemplate(tpl, t);
      appState.scenes.push(sc);
      appState.activeSceneId = sc.id;
      selectedSourceId = null;
      saveState();
      renderScenes();
      updateLiveHud();
      renderSources();
      renderInspector();
      showToast(`Added "${sc.name}" scene`, 'ok');
    });
    ig.appendChild(card);
  });

  // Sub-tabs inside Intro & Media (Media | Slots | Templates)
  document.querySelectorAll('.sub-tab[data-intro-tab]').forEach((btn) => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      const target = btn.dataset.introTab;
      document.querySelectorAll('.sub-tab[data-intro-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('#cat-intro .sub-pane').forEach((p) => p.classList.toggle('active', p.id === `intro-sub-${target}`));
    });
  });

  // Sub-tabs inside Audio (Mixer | Music | SFX)
  document.querySelectorAll('.sub-tab[data-audio-tab]').forEach((btn) => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      const target = btn.dataset.audioTab;
      document.querySelectorAll('.sub-tab[data-audio-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('#cat-audio .sub-pane').forEach((p) => p.classList.toggle('active', p.id === `audio-sub-${target}`));
    });
  });

  // Sub-tabs inside FX & Gifts (Atmosphere | Gifts | Upload)
  document.querySelectorAll('.sub-tab[data-fx-tab]').forEach((btn) => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      const target = btn.dataset.fxTab;
      document.querySelectorAll('.sub-tab[data-fx-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('#cat-fx .sub-pane').forEach((p) => p.classList.toggle('active', p.id === `fx-sub-${target}`));
    });
  });
}

function createSceneFromTemplate(tpl, theme) {
  const bg = { id: uid('src'), type: 'color', name: 'Backdrop', x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0, visible: true, locked: true, props: { color: theme.bg } };
  if (tpl.id === 'live') {
    return {
      id: uid('scene'), name: tpl.name,
      sources: [
        bg,
        createSourceByType('screen', { name: 'Screen Share' }),
        createSourceByType('camera', { name: 'Camera PiP', x: 936, y: 400, w: 316, h: 178, props: { borderColor: theme.accent, borderWidth: 3 } }),
        createSourceByType('lowerthird', { name: 'Lower-Third', props: { title: tpl.title, subtitle: tpl.sub, ticker: 'Live stream powered by RelayCast', accent: theme.accent } }),
      ],
    };
  }
  if (tpl.id === 'chat') {
    return {
      id: uid('scene'), name: tpl.name,
      sources: [
        bg,
        createSourceByType('camera', { name: 'Main Camera', x: 100, y: 44, w: 1080, h: 608, props: { borderColor: theme.accent, borderWidth: 3 } }),
        createSourceByType('lowerthird', { name: 'Lower-Third', props: { title: tpl.title, subtitle: tpl.sub, ticker: '', accent: theme.accent } }),
      ],
    };
  }
  return {
    id: uid('scene'), name: tpl.name,
    sources: [
      bg,
      createSourceByType('text', { name: 'Headline', x: 180, y: 260, w: 920, h: 130, props: { text: tpl.title, fontSize: 68, color: theme.text, bgColor: hexToRgba(theme.accent, 0.2), bold: true } }),
      createSourceByType('text', { name: 'Subtext', x: 220, y: 408, w: 840, h: 60, props: { text: tpl.sub, fontSize: 28, color: '#cbd5e1', bgColor: 'transparent', bold: false } }),
    ],
  };
}

$('applyCustomColorsBtn').addEventListener('click', () => {
  applyTheme($('customBgColorPicker').value, $('customAccentColorPicker').value);
  showToast('Custom colors applied!', 'ok');
});

// Canvas Rendering
function drawCover(video, x, y, w, h) {
  if (!video.videoWidth || !video.videoHeight) return;
  const vr = video.videoWidth / video.videoHeight;
  const tr = w / h;
  let sx = 0, sy = 0, sw = video.videoWidth, sh = video.videoHeight;
  if (vr > tr) { sw = sh * tr; sx = (video.videoWidth - sw) / 2; }
  else { sh = sw / tr; sy = (video.videoHeight - sh) / 2; }
  ctx.drawImage(video, sx, sy, sw, sh, x, y, w, h);
}

function renderSource(s, isExportFrame) {
  if (!s.visible) return;
  const p = s.props || {};
  ctx.save();
  let extraAlpha = 1;
  if (s.anim && s.anim !== 'none') {
    const startT = sourceAnimStart.get(s.id) || 0;
    const prog = Math.min(1, (Date.now() - startT) / 480);
    if (prog < 1) {
      const ease = 1 - Math.pow(1 - prog, 3);
      if (s.anim === 'fade') extraAlpha = ease;
      else if (s.anim === 'slide_up') { ctx.translate(0, (1 - ease) * 48); extraAlpha = ease; }
      else if (s.anim === 'pop' || s.anim === 'zoom') {
        const sc = s.anim === 'pop' ? (0.7 + ease * 0.3) : (0.82 + ease * 0.18);
        const mx = s.x + s.w / 2, my = s.y + s.h / 2;
        ctx.translate(mx, my); ctx.scale(sc, sc); ctx.translate(-mx, -my); extraAlpha = ease;
      }
    }
  }
  ctx.globalAlpha = Math.max(0, Math.min(1, (s.opacity ?? 100) / 100)) * extraAlpha;
  if (s.blendMode && s.blendMode !== 'source-over') ctx.globalCompositeOperation = s.blendMode;
  if (s.shadowBlur && Number(s.shadowBlur) > 0) {
    ctx.shadowBlur = Number(s.shadowBlur);
    ctx.shadowColor = s.shadowColor || '#000000';
  }
  const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
  if (s.rotation) {
    ctx.translate(cx, cy);
    ctx.rotate((s.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  if (p.flipH) {
    ctx.translate(cx, cy);
    ctx.scale(-1, 1);
    ctx.translate(-cx, -cy);
  }
  const fl = [];
  if (p.brightness != null && Number(p.brightness) !== 100) fl.push(`brightness(${Number(p.brightness)}%)`);
  if (p.contrast != null && Number(p.contrast) !== 100) fl.push(`contrast(${Number(p.contrast)}%)`);
  if (p.saturate != null && Number(p.saturate) !== 100) fl.push(`saturate(${Number(p.saturate)}%)`);
  if (p.blur != null && Number(p.blur) > 0) fl.push(`blur(${Number(p.blur)}px)`);
  if (fl.length) ctx.filter = fl.join(' ');
  const ct = Math.max(0, Math.min(45, Number(p.cropTop) || 0)) / 100;
  const cr = Math.max(0, Math.min(45, Number(p.cropRight) || 0)) / 100;
  const cb = Math.max(0, Math.min(45, Number(p.cropBottom) || 0)) / 100;
  const cl = Math.max(0, Math.min(45, Number(p.cropLeft) || 0)) / 100;
  if (ct || cr || cb || cl) {
    ctx.beginPath();
    ctx.rect(s.x + s.w * cl, s.y + s.h * ct, Math.max(8, s.w * (1 - cl - cr)), Math.max(8, s.h * (1 - ct - cb)));
    ctx.clip();
  }

  if (s.type === 'color') {
    const rad = Math.max(0, Number(p.radius) || 0);
    ctx.save();
    if (rad > 0) { drawRoundedRectPath(ctx, s.x, s.y, s.w, s.h, rad); ctx.clip(); }
    if (p.gradientEnabled) {
      const ang = ((Number(p.gradientAngle) || 135) * Math.PI) / 180;
      const gx = Math.cos(ang) * (s.w / 2);
      const gy = Math.sin(ang) * (s.h / 2);
      const grad = ctx.createLinearGradient(cx - gx, cy - gy, cx + gx, cy + gy);
      grad.addColorStop(0, p.color || '#0f172a');
      grad.addColorStop(1, p.color2 || '#1e1b4b');
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = colorWithAlpha(p.color || '#0f172a', p.bgOpacity ?? 100);
    }
    ctx.fillRect(s.x, s.y, s.w, s.h);
    ctx.restore();
    if (Number(p.borderWidth) > 0) {
      ctx.strokeStyle = p.borderColor || '#6366f1';
      ctx.lineWidth = Number(p.borderWidth);
      if (rad > 0) { drawRoundedRectPath(ctx, s.x, s.y, s.w, s.h, rad); ctx.stroke(); }
      else ctx.strokeRect(s.x, s.y, s.w, s.h);
    }
  } else if (s.type === 'camera') {
    const level = getDisplayVoiceLevel();
    const accent = p.borderColor || '#6366f1';
    const shape = p.shape || 'rounded';
    if (media.camStream && media.camVideo.readyState >= 2) {
      ctx.save();
      applyShapeClip(ctx, s.x, s.y, s.w, s.h, shape);
      if (p.chromaEnabled) {
        const keyed = getChromaKeyedCanvas(media.camVideo, p.chromaColor || '#00ff00', p.chromaSimilarity ?? 85, p.chromaSmoothness ?? 24);
        drawFitted(keyed, s.x, s.y, s.w, s.h, 'cover');
      } else {
        drawCover(media.camVideo, s.x, s.y, s.w, s.h);
      }
      ctx.restore();
      if (p.borderWidth > 0) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = p.borderWidth;
        strokeShapeOutline(ctx, s.x, s.y, s.w, s.h, shape);
      }
      if (p.waveStyle && p.waveStyle !== 'off') {
        drawVoiceWaveBorder(s.x, s.y, s.w, s.h, accent, level, p.waveStyle, shape, false, 40, p.waveOffset ?? 0, p.waveSensitivity ?? 1.8, {
          color1: p.waveColor || accent,
          color2: p.waveColor2 || '#38bdf8',
          colorMode: p.waveColorMode || 'single',
          glow: p.waveGlow ?? 14,
          thickness: p.waveWidth ?? 1,
          hasCustomColor: !!p.waveColor,
        });
      }
    } else {
      drawAvatarFallback(s, p, level);
    }
  } else if (s.type === 'screen') {
    const shape = p.shape || 'rect';
    if (media.screenStream && media.screenVideo.readyState >= 2) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      applyShapeClip(ctx, s.x, s.y, s.w, s.h, shape);
      if (p.chromaEnabled) {
        const keyed = getChromaKeyedCanvas(media.screenVideo, p.chromaColor || '#00ff00', p.chromaSimilarity ?? 85, p.chromaSmoothness ?? 24);
        drawFitted(keyed, s.x, s.y, s.w, s.h, p.fit || 'contain');
      } else if ((p.fit || 'contain') === 'contain') {
        const vr = media.screenVideo.videoWidth / media.screenVideo.videoHeight, tr = s.w / s.h;
        let dw = s.w, dh = s.h, dx = s.x, dy = s.y;
        if (vr > tr) { dh = s.w / vr; dy = s.y + (s.h - dh) / 2; }
        else { dw = s.h * vr; dx = s.x + (s.w - dw) / 2; }
        ctx.drawImage(media.screenVideo, dx, dy, dw, dh);
      } else {
        drawCover(media.screenVideo, s.x, s.y, s.w, s.h);
      }
      ctx.restore();
      if (Number(p.borderWidth) > 0) {
        ctx.strokeStyle = p.borderColor || '#6366f1';
        ctx.lineWidth = Number(p.borderWidth);
        strokeShapeOutline(ctx, s.x, s.y, s.w, s.h, shape);
      }
    } else if (!isExportFrame) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.48)';
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.strokeStyle = '#334155';
      ctx.setLineDash([10, 8]);
      ctx.strokeRect(s.x, s.y, s.w, s.h);
      ctx.setLineDash([]);
      ctx.fillStyle = '#64748b';
      ctx.font = '500 20px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Screen Share Layer', cx, cy + 6);
      ctx.textAlign = 'left';
    }
  } else if (s.type === 'video') {
    const v = getVideoPlayer(s);
    const shape = p.shape || 'rect';
    // When Loop is OFF and video finishes, hide visually (without toggling eye icon s.visible)
    if (v && p.loop === false && p.hideOnEnd !== false && v.ended) {
      // Do not draw last frozen frame; user can hit Restart or switch scenes to replay
    } else if (v && v.readyState >= 2 && v.videoWidth > 0) {
      v.playbackRate = Math.max(0.25, Math.min(2, Number(p.playbackRate) || 1));
      v.volume = Math.max(0, Math.min(1, Number(p.volume ?? 100) / 100));
      v.muted = p.muted !== false;
      ctx.save();
      applyShapeClip(ctx, s.x, s.y, s.w, s.h, shape);
      if (p.chromaEnabled) {
        const keyed = getChromaKeyedCanvas(v, p.chromaColor || '#00ff00', p.chromaSimilarity ?? 85, p.chromaSmoothness ?? 24);
        drawFitted(keyed, s.x, s.y, s.w, s.h, p.fit || 'cover');
      } else if (p.fit === 'contain') {
        const vr = v.videoWidth / v.videoHeight, tr = s.w / s.h;
        let dw = s.w, dh = s.h, dx = s.x, dy = s.y;
        if (vr > tr) { dh = s.w / vr; dy = s.y + (s.h - dh) / 2; }
        else { dw = s.h * vr; dx = s.x + (s.w - dw) / 2; }
        ctx.drawImage(v, dx, dy, dw, dh);
      } else {
        drawCover(v, s.x, s.y, s.w, s.h);
      }
      ctx.restore();
      if (Number(p.borderWidth) > 0) {
        ctx.strokeStyle = p.borderColor || '#6366f1';
        ctx.lineWidth = Number(p.borderWidth);
        strokeShapeOutline(ctx, s.x, s.y, s.w, s.h, shape);
      }
    } else if (!isExportFrame) {
      ctx.fillStyle = 'rgba(30,41,59,0.65)';
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.strokeStyle = '#6366f1';
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(s.x, s.y, s.w, s.h);
      ctx.setLineDash([]);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '600 17px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(p.videoId ? `Loading ${s.name}...` : 'Upload or select video in Edit panel', cx, cy + 5);
      ctx.textAlign = 'left';
    }
  } else if (s.type === 'title') {
    const bg = colorWithAlpha(p.bgColor || '#0b0e14', p.bgOpacity ?? 85);
    const accent = p.accent || '#6366f1';
    const titleSize = Number(p.titleSize) || 32;
    const subSize = Number(p.subSize) || 18;
    const rad = Math.max(0, Number(p.radius) || 0);
    const barW = p.accentBarWidth != null ? Number(p.accentBarWidth) : 7;
    const align = p.align || 'left';
    ctx.save();
    if (p.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 16; }
    if (rad > 0) { drawRoundedRectPath(ctx, s.x, s.y, s.w, s.h, rad); ctx.clip(); }
    if (bg !== 'transparent') { ctx.fillStyle = bg; ctx.fillRect(s.x, s.y, s.w, s.h); }
    ctx.shadowBlur = 0;
    if (barW > 0) { ctx.fillStyle = accent; ctx.fillRect(s.x, s.y, barW, s.h); }
    ctx.textBaseline = 'middle';
    ctx.textAlign = align;
    const padX = barW + 16;
    const tx = align === 'center' ? s.x + s.w / 2 : align === 'right' ? s.x + s.w - 18 : s.x + padX;
    const maxW = Math.max(40, s.w - padX - 18);
    const hasSub = !!(p.subtitle && p.subtitle.trim());
    ctx.fillStyle = p.color || '#f8fafc';
    ctx.font = `${p.bold === false ? '500' : '700'} ${titleSize}px ${p.fontFamily || 'Inter, system-ui, sans-serif'}`;
    ctx.fillText(p.title || 'Title Banner', tx, hasSub ? s.y + s.h * 0.37 : s.y + s.h * 0.5, maxW);
    if (hasSub) {
      ctx.fillStyle = p.subColor || '#a5b4fc';
      ctx.font = `500 ${subSize}px ${p.fontFamily || 'Inter, system-ui, sans-serif'}`;
      ctx.fillText(p.subtitle, tx, s.y + s.h * 0.72, maxW);
    }
    ctx.restore();
  } else if (s.type === 'countdown') {
    const rad = Math.max(0, Number(p.radius) || 10);
    const bg = colorWithAlpha(p.bgColor || '#0b0e14', p.bgOpacity ?? 86);
    const remSec = p.running && p.targetTime
      ? Math.max(0, Math.ceil((p.targetTime - Date.now()) / 1000))
      : Math.max(0, Number(p.remainingSec ?? (Number(p.minutes) || 5) * 60));
    if (p.running && remSec === 0 && p.autoSceneId && p.autoSceneId !== appState.activeSceneId && !p._autoSwitched) {
      p._autoSwitched = true;
      p.running = false;
      const targetSc = appState.scenes.find((sc) => sc.id === p.autoSceneId);
      if (targetSc) {
        setTimeout(() => {
          appState.activeSceneId = targetSc.id;
          selectedSourceId = null;
          saveState(); renderScenes(); renderSources(); renderInspector(); pushWidgetUpdate();
          showToast(`Countdown finished → switched to "${targetSc.name}"`, 'ok');
        }, 100);
      }
    }
    let timeStr;
    if (p.format === 'hms') {
      const hh = String(Math.floor(remSec / 3600)).padStart(2, '0');
      const mm = String(Math.floor((remSec % 3600) / 60)).padStart(2, '0');
      const ss = String(remSec % 60).padStart(2, '0');
      timeStr = `${hh}:${mm}:${ss}`;
    } else {
      const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
      const ss = String(remSec % 60).padStart(2, '0');
      timeStr = `${mm}:${ss}`;
    }
    const display = remSec === 0 ? (p.endText || 'LIVE NOW!') : `${p.prefix || ''}${timeStr}`;
    const urgent = p.pulseUrgent !== false && p.running && remSec > 0 && remSec <= 10;
    const fontSize = Number(p.fontSize) || 54;
    ctx.save();
    if (rad > 0) { drawRoundedRectPath(ctx, s.x, s.y, s.w, s.h, rad); ctx.clip(); }
    if (bg !== 'transparent') { ctx.fillStyle = bg; ctx.fillRect(s.x, s.y, s.w, s.h); }
    ctx.restore();
    if (Number(p.borderWidth) > 0) {
      ctx.strokeStyle = urgent ? '#ef4444' : (p.accent || '#6366f1');
      ctx.lineWidth = Number(p.borderWidth);
      if (rad > 0) { drawRoundedRectPath(ctx, s.x, s.y, s.w, s.h, rad); ctx.stroke(); }
      else ctx.strokeRect(s.x, s.y, s.w, s.h);
    }
    const pulseScale = urgent ? (1 + Math.sin(Date.now() * 0.014) * 0.05) : 1;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pulseScale, pulseScale);
    ctx.fillStyle = urgent ? '#fca5a5' : (p.color || '#f8fafc');
    ctx.font = `700 ${fontSize}px ${p.fontFamily || 'Inter, system-ui, sans-serif'}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(display, 0, 0, s.w - 24);
    ctx.restore();
  } else if (s.type === 'ticker') {
    drawScrollingStrip(ctx, s.id, s.x, s.y, s.w, s.h, p);
  } else if (s.type === 'image') {
    const img = getImage(p.src);
    const shape = p.shape || 'rect';
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.save();
      if (p.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 16; }
      applyShapeClip(ctx, s.x, s.y, s.w, s.h, shape);
      const srcEl = p.chromaEnabled
        ? getChromaKeyedCanvas(img, p.chromaColor || '#00ff00', p.chromaSimilarity ?? 85, p.chromaSmoothness ?? 24)
        : img;
      if (p.fit === 'cover' || p.fit === 'contain') {
        const iw = img.naturalWidth, ih = img.naturalHeight;
        const ir = iw / ih, tr = s.w / s.h;
        if (p.fit === 'cover') {
          let sx = 0, sy = 0, sw = iw, sh = ih;
          if (ir > tr) { sw = ih * tr; sx = (iw - sw) / 2; } else { sh = iw / tr; sy = (ih - sh) / 2; }
          ctx.drawImage(srcEl, sx * ((srcEl.width || iw) / iw), sy * ((srcEl.height || ih) / ih), sw * ((srcEl.width || iw) / iw), sh * ((srcEl.height || ih) / ih), s.x, s.y, s.w, s.h);
        } else {
          let dw = s.w, dh = s.h, dx = s.x, dy = s.y;
          if (ir > tr) { dh = s.w / ir; dy = s.y + (s.h - dh) / 2; } else { dw = s.h * ir; dx = s.x + (s.w - dw) / 2; }
          ctx.drawImage(srcEl, dx, dy, dw, dh);
        }
      } else {
        ctx.drawImage(srcEl, s.x, s.y, s.w, s.h);
      }
      ctx.restore();
      if (Number(p.borderWidth) > 0) {
        ctx.strokeStyle = p.borderColor || '#6366f1';
        ctx.lineWidth = Number(p.borderWidth);
        strokeShapeOutline(ctx, s.x, s.y, s.w, s.h, shape);
      }
    } else if (!isExportFrame) {
      ctx.fillStyle = 'rgba(30,41,59,0.6)';
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 16px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(s.name, cx, cy + 5);
      ctx.textAlign = 'left';
    }
  } else if (s.type === 'text') {
    const rad = Math.max(0, Number(p.radius) || 0);
    const bg = colorWithAlpha(p.bgColor || 'transparent', p.bgOpacity ?? 100);
    const fontSize = Number(p.fontSize) || 40;
    const align = p.align || 'center';
    const font = `${p.italic ? 'italic ' : ''}${p.bold === false ? '400' : '700'} ${fontSize}px ${p.fontFamily || 'Inter, system-ui, sans-serif'}`;
    if (p.scrollMode === 'left' || p.scrollMode === 'right') {
      drawScrollingStrip(ctx, s.id, s.x, s.y, s.w, s.h, {
        text: p.text || 'Text Label',
        fontSize,
        fontFamily: p.fontFamily,
        bold: p.bold !== false,
        color: p.color || '#f8fafc',
        bgColor: p.bgColor || 'transparent',
        bgOpacity: p.bgOpacity ?? 100,
        speed: p.scrollSpeed ?? 1.8,
        direction: p.scrollMode,
        separator: p.separator || '•',
        radius: rad,
      });
    } else {
      ctx.save();
      if (bg !== 'transparent') {
        if (rad > 0) { drawRoundedRectPath(ctx, s.x, s.y, s.w, s.h, rad); ctx.fillStyle = bg; ctx.fill(); }
        else { ctx.fillStyle = bg; ctx.fillRect(s.x, s.y, s.w, s.h); }
      }
      ctx.font = font;
      ctx.textBaseline = 'middle';
      ctx.textAlign = align;
      if (p.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 2; }
      const tx = align === 'left' ? s.x + 14 : align === 'right' ? s.x + s.w - 14 : cx;
      const lines = String(p.text || 'Text Label').split('\n');
      const lh = fontSize * 1.2;
      const startY = cy - ((lines.length - 1) * lh) / 2;
      lines.forEach((line, i) => {
        if (Number(p.strokeWidth) > 0) {
          ctx.strokeStyle = p.strokeColor || '#000000';
          ctx.lineWidth = Number(p.strokeWidth);
          ctx.strokeText(line, tx, startY + i * lh, s.w - 20);
        }
        ctx.fillStyle = p.color || '#f8fafc';
        ctx.fillText(line, tx, startY + i * lh, s.w - 20);
      });
      ctx.restore();
    }
  } else if (s.type === 'lowerthird') {
    const accent = p.accent || '#6366f1';
    const cardBg = colorWithAlpha(p.cardBg || '#0b0e14', p.cardOpacity ?? 85);
    const rad = Math.max(0, Number(p.radius) || 0);
    if (p.showCard !== false && (p.title || p.subtitle)) {
      const bx = s.x + 28, by = s.y + 12, bw = Math.min(s.w - 56, Number(p.cardWidth) || 560), bh = 68;
      ctx.save();
      if (rad > 0) { drawRoundedRectPath(ctx, bx, by, bw, bh, rad); ctx.clip(); }
      ctx.fillStyle = cardBg;
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = accent;
      ctx.fillRect(bx, by, 6, bh);
      ctx.fillStyle = p.titleColor || '#f8fafc';
      ctx.font = `700 ${Number(p.titleSize) || 24}px ${p.fontFamily || 'Inter, system-ui, sans-serif'}`;
      ctx.fillText(p.title || '', bx + 20, by + 30, bw - 30);
      ctx.fillStyle = p.subColor || '#a5b4fc';
      ctx.font = `500 ${Number(p.subSize) || 16}px ${p.fontFamily || 'Inter, system-ui, sans-serif'}`;
      ctx.fillText(p.subtitle || '', bx + 20, by + 54, bw - 30);
      ctx.restore();
    }
    if (p.showTicker !== false && p.ticker) {
      const th = Math.max(32, Number(p.tickerHeight) || 40);
      drawScrollingStrip(ctx, `${s.id}_tk`, s.x, s.y + s.h - th, s.w, th, {
        text: p.ticker,
        fontSize: Number(p.tickerSize) || 17,
        fontFamily: p.fontFamily || 'Inter, system-ui, sans-serif',
        bold: p.tickerBold !== false,
        color: p.tickerColor || '#e6edf7',
        bgColor: p.tickerBg || '#0b0e14',
        bgOpacity: p.tickerOpacity ?? 92,
        accent,
        accentLine: p.accentLine || 'none',
        speed: Number(p.speed) || 1.8,
        direction: p.direction || 'left',
        paused: !!p.paused,
        separator: p.separator || '•',
      });
    }
  } else if (window.RelayCastExtraSources && window.RelayCastExtraSources.isExtraType(s.type)) {
    window.RelayCastExtraSources.renderExtraSource(ctx, s, {
      tickerOffset,
      sampleSpectrumBins,
      getDisplayVoiceLevel,
      drawVoiceWaveBorder,
      applyShapeClip,
      strokeShapeOutline,
      getImage,
      micActive: hasActiveMic(),
      micMuted: !!appState.audio?.micMuted,
      baseW: BASE_W,
      baseH: BASE_H,
      isExportFrame,
      websiteTabStreams,
      getChromaKeyedCanvas,
      liveDurationSec: live.active && live.startedAt ? Math.floor((Date.now() - live.startedAt) / 1000) : 0,
    });
  } else if (s.type === 'widget' && !isExportFrame && appState.showWidgetFrames) {
    const accent = p.accent || '#6366f1';
    const shape = p.shape || 'rounded';
    ctx.save();
    applyShapeClip(ctx, s.x, s.y, s.w, s.h, shape);
    ctx.fillStyle = hexToRgba(accent, 0.14);
    ctx.fillRect(s.x, s.y, s.w, s.h);
    ctx.restore();
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(1, Number(p.borderWidth) || 2);
    ctx.setLineDash([7, 5]);
    strokeShapeOutline(ctx, s.x, s.y, s.w, s.h, shape);
    ctx.setLineDash([]);
    ctx.fillStyle = '#e0e7ff';
    ctx.font = '600 15px Inter, system-ui, sans-serif';
    ctx.fillText(s.name, s.x + 12, s.y + 24);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '400 12px ui-monospace, monospace';
    ctx.fillText((p.url || 'Browser Source').slice(0, 42), s.x + 12, s.y + 44);
  }
  ctx.restore();
}

function renderStage() {
  const sx = canvas.width / BASE_W, sy = canvas.height / BASE_H;
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.scale(sx, sy);
  ctx.fillStyle = '#070a10';
  ctx.fillRect(0, 0, BASE_W, BASE_H);
  tickerOffset += 1.4;
  const scForLayers = !previewFailover && !previewTemplateScene ? activeScene() : null;
  let firstIframeIdx = -1;
  if (scForLayers && !live.active) {
    for (let i = 0; i < scForLayers.sources.length; i++) {
      const s = scForLayers.sources[i];
      if (!s.visible || (s.type !== 'website' && s.type !== 'widget') || websiteTabStreams.has(s.id)) continue;
      const p = s.props || {};
      const hasLocal = !!p.localHtmlId && localHtmlCache.has(p.localHtmlId);
      const hasWeb = s.type === 'website' && !!p.url && isSafeHttpUrl(p.url);
      if (hasLocal || hasWeb) { firstIframeIdx = i; break; }
    }
  }
  const overlayCanvas = $('stageOverlayCanvas');
  const overlayCtx = overlayCanvas ? overlayCanvas.getContext('2d') : null;
  if (overlayCtx) overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  if (previewFailover) {
    renderFailoverPreview();
  } else if (previewTemplateScene) {
    for (const s of previewTemplateScene.sources) renderSource(s, false);
    ctx.save();
    ctx.fillStyle = 'rgba(99,102,241,0.9)';
    ctx.fillRect(BASE_W / 2 - 150, 18, 300, 32);
    ctx.fillStyle = '#fff';
    ctx.font = '700 13px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`TEMPLATE PREVIEW: ${previewTemplateScene.name}`, BASE_W / 2, 38);
    ctx.restore();
  } else if (scForLayers) {
    const prevSingle = (!appState.studioMode && transitionFromSceneId && transitionFromSceneId !== scForLayers.id && transitionAlpha < 1)
      ? appState.scenes.find((s) => s.id === transitionFromSceneId)
      : null;
    if (prevSingle) {
      drawSceneTransition(ctx, canvas, prevSingle, scForLayers, live.active);
    } else {
      for (let i = 0; i < scForLayers.sources.length; i++) {
        const s = scForLayers.sources[i];
        if (!live.active && overlayCtx && firstIframeIdx >= 0 && i > firstIframeIdx) continue;
        try { renderSource(s, live.active); } catch (_) {}
      }
    }
  }
  if (!live.active && !previewFailover) {
    if (showSafeGrid) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(BASE_W / 3, 0); ctx.lineTo(BASE_W / 3, BASE_H);
      ctx.moveTo((BASE_W * 2) / 3, 0); ctx.lineTo((BASE_W * 2) / 3, BASE_H);
      ctx.moveTo(0, BASE_H / 3); ctx.lineTo(BASE_W, BASE_H / 3);
      ctx.moveTo(0, (BASE_H * 2) / 3); ctx.lineTo(BASE_W, (BASE_H * 2) / 3);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(56,189,248,0.22)';
      ctx.strokeRect(64, 36, BASE_W - 128, BASE_H - 72);
      ctx.restore();
    }
    if (dragState) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      if (snapGuideX) { ctx.beginPath(); ctx.moveTo(BASE_W / 2, 0); ctx.lineTo(BASE_W / 2, BASE_H); ctx.stroke(); }
      if (snapGuideY) { ctx.beginPath(); ctx.moveTo(0, BASE_H / 2); ctx.lineTo(BASE_W, BASE_H / 2); ctx.stroke(); }
      ctx.restore();
    }
    const sel = selectedSource();
    if (sel && sel.visible) {
      ctx.strokeStyle = (appState.layoutLocked || sel.locked) ? '#f59e0b' : '#38bdf8';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(sel.x, sel.y, sel.w, sel.h);
      if (!appState.layoutLocked && !sel.locked) {
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(sel.x + sel.w - 14, sel.y + sel.h - 14, 14, 14);
      }
    }
  }
  if (pinnedMessage && pinnedMessage.text) {
    drawPinnedCard(ctx, pinnedMessage);
  }
  if (activeAlertCard && Date.now() < activeAlertCard.until) {
    drawAlertPopupCard(ctx, activeAlertCard);
  }
  // Draw Guest / Co-Host WebRTC PiP if connected
  const guestVid = window.RelayCastPro?.getGuestVideo?.();
  if (guestVid) {
    const gw = Math.round(BASE_W * 0.24), gh = Math.round(gw * 9 / 16);
    const gx = BASE_W - gw - 28, gy = 96;
    ctx.save();
    drawRoundedRectPath(ctx, gx, gy, gw, gh, 12); ctx.clip();
    drawCover(guestVid, gx, gy, gw, gh);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = '#22c55e'; ctx.lineWidth = 2.5;
    drawRoundedRectPath(ctx, gx, gy, gw, gh, 12); ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.65)'; ctx.fillRect(gx + 8, gy + gh - 26, 62, 20);
    ctx.fillStyle = '#fff'; ctx.font = '700 11px Inter, system-ui, sans-serif'; ctx.fillText('GUEST', gx + 18, gy + gh - 12);
    ctx.restore();
  }
  if (window.RelayCastOverlays) {
    const ac = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6366f1';
    window.RelayCastOverlays.renderOverlays(ctx, BASE_W, BASE_H, appState, ac);
  }
  if (window.RelayCastPro) {
    window.RelayCastPro.drawReplayIfActive(ctx, BASE_W, BASE_H);
    window.RelayCastPro.drawStingerIfActive(ctx, BASE_W, BASE_H);
  }
  renderLiveFx(ctx);
  ctx.restore();

  // Render canvas sources that sit ABOVE any visible website/widget iframe onto stageOverlayCanvas
  // so source layer order (↑ / ↓) works visually across BOTH canvas sources and HTML/URL iframes.
  if (!live.active && !previewFailover && !previewTemplateScene && scForLayers && overlayCtx && firstIframeIdx >= 0) {
    const baseCtx = ctx;
    const osx = overlayCanvas.width / BASE_W, osy = overlayCanvas.height / BASE_H;
    try {
      ctx = overlayCtx;
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.scale(osx, osy);
      for (let i = firstIframeIdx + 1; i < scForLayers.sources.length; i++) {
        const s = scForLayers.sources[i];
        if (!s.visible || s.type === 'website' || s.type === 'widget') continue;
        try { renderSource(s, false); } catch (_) {}
      }
      const sel = selectedSource();
      if (sel && sel.visible && sel.type !== 'website' && sel.type !== 'widget') {
        const selIdx = scForLayers.sources.indexOf(sel);
        if (selIdx > firstIframeIdx) {
          ctx.strokeStyle = (appState.layoutLocked || sel.locked) ? '#f59e0b' : '#38bdf8';
          ctx.lineWidth = 2.5;
          ctx.strokeRect(sel.x, sel.y, sel.w, sel.h);
          if (!appState.layoutLocked && !sel.locked) {
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(sel.x + sel.w - 14, sel.y + sel.h - 14, 14, 14);
          }
        }
      }
      ctx.restore();
    } finally {
      ctx = baseCtx;
    }
  }
  syncWebsiteIframes();
  syncSourceSelectionBox();

  // Render PROGRAM monitor independently when Studio Mode is ON
  if (appState.studioMode && pCtx) {
    const psx = programCanvas.width / BASE_W, psy = programCanvas.height / BASE_H;
    pCtx.save();
    pCtx.imageSmoothingEnabled = true;
    pCtx.imageSmoothingQuality = 'high';
    pCtx.scale(psx, psy);
    pCtx.fillStyle = '#070a10';
    pCtx.fillRect(0, 0, BASE_W, BASE_H);

    // Swap main ctx reference briefly via helper drawSceneToCtx
    const progScene = appState.scenes.find((s) => s.id === appState.programSceneId) || activeScene();
    const prevScene = transitionFromSceneId ? appState.scenes.find((s) => s.id === transitionFromSceneId) : null;
    if (prevScene && transitionAlpha < 1) {
      drawSceneTransition(pCtx, programCanvas, prevScene, progScene, true);
    } else if (progScene) {
      renderSceneInto(pCtx, programCanvas, progScene, true);
    }

    if (pinnedMessage && pinnedMessage.text) drawPinnedCard(pCtx, pinnedMessage);
    if (activeAlertCard && Date.now() < activeAlertCard.until) drawAlertPopupCard(pCtx, activeAlertCard);
    if (window.RelayCastOverlays) {
      const ac = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6366f1';
      window.RelayCastOverlays.renderOverlays(pCtx, BASE_W, BASE_H, appState, ac);
    }
    if (window.RelayCastPro) {
      window.RelayCastPro.drawReplayIfActive(pCtx, BASE_W, BASE_H);
      window.RelayCastPro.drawStingerIfActive(pCtx, BASE_W, BASE_H);
    }
    renderLiveFx(pCtx);
    pCtx.restore();
  }

  requestAnimationFrame(renderStage);
}

function drawPinnedCard(targetCtx, msg) {
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6366f1';
  const bx = 32, by = 84, bw = Math.min(540, BASE_W - 64), bh = 82;
  targetCtx.save();
  targetCtx.fillStyle = 'rgba(11, 14, 20, 0.9)';
  targetCtx.fillRect(bx, by, bw, bh);
  targetCtx.fillStyle = accent;
  targetCtx.fillRect(bx, by, 6, bh);
  targetCtx.fillStyle = '#a5b4fc';
  targetCtx.font = '700 16px Inter, system-ui, sans-serif';
  targetCtx.fillText(msg.author || 'Viewer', bx + 20, by + 28, bw - 34);
  targetCtx.fillStyle = '#f8fafc';
  targetCtx.font = '500 20px Inter, system-ui, sans-serif';
  targetCtx.fillText(msg.text || '', bx + 20, by + 58, bw - 34);
  targetCtx.restore();
}

function drawAlertPopupCard(targetCtx, alert) {
  const rem = (alert.until - Date.now()) / 1000;
  const alpha = rem < 0.6 ? Math.max(0, rem / 0.6) : 1;
  const col = alert.type === 'sub' ? '#a855f7' : alert.type === 'donation' ? '#eab308' : alert.type === 'like' ? '#ec4899' : '#38bdf8';
  const bw = 420, bh = 88, bx = (BASE_W - bw) / 2, by = 44;
  targetCtx.save();
  targetCtx.globalAlpha = alpha;
  targetCtx.fillStyle = 'rgba(9, 13, 24, 0.94)';
  drawRoundedRectPath(targetCtx, bx, by, bw, bh, 14);
  targetCtx.fill();
  targetCtx.strokeStyle = col;
  targetCtx.lineWidth = 2.5;
  targetCtx.shadowColor = col; targetCtx.shadowBlur = 16;
  targetCtx.stroke();
  targetCtx.shadowBlur = 0;
  targetCtx.textAlign = 'center';
  targetCtx.fillStyle = col;
  targetCtx.font = '800 13px Inter, system-ui, sans-serif';
  targetCtx.fillText(String(alert.badge || 'NEW ALERT').toUpperCase(), bx + bw / 2, by + 26);
  targetCtx.fillStyle = '#f8fafc';
  targetCtx.font = '700 22px Inter, system-ui, sans-serif';
  targetCtx.fillText(alert.title || 'New Follower!', bx + bw / 2, by + 54, bw - 32);
  targetCtx.fillStyle = '#94a3b8';
  targetCtx.font = '500 13px Inter, system-ui, sans-serif';
  targetCtx.fillText(alert.subtitle || 'Thank you for supporting the stream', bx + bw / 2, by + 74, bw - 32);
  targetCtx.restore();
}

function triggerViewerAlert(type = 'follow', title = 'New Follower!', subtitle = 'Thanks for watching live!') {
  const badges = { follow: 'NEW FOLLOWER', like: 'STREAM LIKE', sub: 'NEW SUBSCRIBER', donation: 'SUPER CHAT' };
  activeAlertCard = { type, badge: badges[type] || 'ALERT', title, subtitle, until: Date.now() + 4500 };
  if (typeof playSfx === 'function') { try { playSfx('ding'); } catch (_) {} }
  showToast(`Alert triggered: ${title}`, 'ok');
}

function renderSceneInto(targetCtx, targetCanvas, scene, isExport) {
  void targetCanvas;
  // When preview is split across stageCanvas + stageOverlayCanvas (because of an iframe source),
  // render ALL sources directly into programOffCtx so NO layer above the iframe is ever missing in Program/Output!
  const hasSplitIframe = !live.active && scene.sources.some((s) => s.visible && (s.type === 'website' || s.type === 'widget') && !websiteTabStreams.has(s.id) && ((s.props?.localHtmlId && localHtmlCache.has(s.props.localHtmlId)) || (s.type === 'website' && s.props?.url && isSafeHttpUrl(s.props.url))));
  if (scene.id === activeScene()?.id && !dragState && !previewFailover && !hasSplitIframe) {
    targetCtx.drawImage(canvas, 0, 0, BASE_W, BASE_H);
    return;
  }
  const origCtx = ctx;
  programOffCtx.clearRect(0, 0, BASE_W, BASE_H);
  programOffCtx.fillStyle = '#070a10';
  programOffCtx.fillRect(0, 0, BASE_W, BASE_H);
  ctx = programOffCtx;
  try {
    for (const s of scene.sources) {
      try { renderSource(s, isExport); } catch (_) {}
    }
  } finally {
    ctx = origCtx;
  }
  targetCtx.drawImage(programOffCanvas, 0, 0, BASE_W, BASE_H);
}

function syncFailoverMediaSelect(items = []) {
  const sel = $('failoverMediaSelect');
  if (!sel) return;
  const selectedId = (appState.slotMedia || {}).failover || '';
  const visualItems = items.filter((it) => ['video', 'photo', 'gif'].includes(it.kind || 'video'));
  sel.innerHTML = ['<option value="">None (use animation above)</option>']
    .concat(visualItems.map((it) => {
      const k = (it.kind || 'video').toUpperCase();
      const mb = it.size ? ` • ${(it.size / (1024 * 1024)).toFixed(1)} MB` : '';
      return `<option value="${escapeHtml(it.id)}" ${it.id === selectedId ? 'selected' : ''}>[${k}] ${escapeHtml(it.name)}${mb}</option>`;
    }))
    .join('');
}

function renderFailoverStorageStatus(items = null) {
  const box = $('failoverStorageStatus');
  if (!box) return;
  const selectedId = (appState.slotMedia || {}).failover || '';
  const localItem = selectedId && Array.isArray(items) ? items.find((x) => x.id === selectedId) : null;
  const localLabel = selectedId
    ? (localItem ? `${escapeHtml(localItem.name)} (${((localItem.size || 0) / (1024 * 1024)).toFixed(1)} MB)` : 'Linked in Browser IndexedDB')
    : 'None selected yet';
  const vpsLabel = vpsFailoverMedia?.exists
    ? `Uploaded (.${escapeHtml(vpsFailoverMedia.ext)}, ${((vpsFailoverMedia.sizeBytes || 0) / (1024 * 1024)).toFixed(1)} MB)`
    : (appState.vps.connected ? 'Not uploaded yet (max 25 MB)' : 'Connect VPS to sync copy');
  box.innerHTML = `<strong>Where saved:</strong><br/>` +
    `• Local: <strong>${localLabel}</strong> (<code>IndexedDB: relaycast_media_db</code>)<br/>` +
    `• VPS: <strong>${vpsLabel}</strong> (<code>DATA_DIR/failover_media.*</code>)<br/>` +
    `• Settings: Browser <code>localStorage</code>`;
}

function renderFailoverPreview() {
  const mode = appState.failover.mode || 'animated';
  const text = appState.failover.text || 'Reconnecting... Please wait';
  const customId = (appState.slotMedia || {}).failover || '';

  // Only show custom uploaded media when mode is 'video' (or if user explicitly selects it via Use Video)
  if (mode === 'video' && customId) {
    const cachedVid = videoPlayerCache.get(customId);
    const cachedImg = slotImageCache.get(customId);
    if (cachedVid && cachedVid.readyState >= 2 && cachedVid.videoWidth > 0) {
      drawCover(cachedVid, 0, 0, BASE_W, BASE_H);
      return;
    }
    if (cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0) {
      ctx.drawImage(cachedImg, 0, 0, BASE_W, BASE_H);
      return;
    }
    if (!videoLoadingSet.has(customId)) {
      getVideoBlob(customId).then((blob) => {
        if (!blob) return;
        if ((blob.type || '').startsWith('image/')) {
          const img = new Image();
          img.src = URL.createObjectURL(blob);
          slotImageCache.set(customId, img);
        } else {
          getVideoPlayer({ props: { videoId: customId, loop: true, muted: true } });
        }
      });
    }
  }

  const t = tickerOffset * 0.04;
  if (mode === 'black') {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, BASE_W, BASE_H);
    return;
  }
  if (mode === 'bars') {
    const colors = ['#cbd5e1', '#eab308', '#06b6d4', '#22c55e', '#d946ef', '#ef4444', '#2563eb'];
    const bw = BASE_W / colors.length;
    colors.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(i * bw, 0, bw + 1, BASE_H); });
    return;
  }

  // Shared dark studio canvas for animated failover modes
  const cx = BASE_W / 2, cy = BASE_H / 2;
  ctx.fillStyle = mode === 'slate' ? '#0f172a' : mode === 'cyber_grid' ? '#050814' : mode === 'glitch_tv' ? '#0b0f19' : '#090f1d';
  ctx.fillRect(0, 0, BASE_W, BASE_H);

  if (mode === 'pulse_radar') {
    for (let k = 0; k < 3; k++) {
      const prog = ((t * 0.45 + k / 3) % 1);
      const r = 60 + prog * 280;
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = k % 2 === 0 ? '#38bdf8' : '#6366f1';
      ctx.globalAlpha = (1 - prog) * 0.7;
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.restore();
    }
    const ang = t * 1.8;
    ctx.save();
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, 300, ang, ang + 0.55); ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.fill();
    ctx.restore();
  } else if (mode === 'cyber_grid') {
    ctx.save();
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.25)';
    ctx.lineWidth = 1;
    const gridOff = (tickerOffset * 2) % 64;
    for (let x = -gridOff; x < BASE_W; x += 64) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, BASE_H); ctx.stroke();
    }
    for (let y = gridOff; y < BASE_H; y += 64) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(BASE_W, y); ctx.stroke();
    }
    const scanY = (tickerOffset * 4) % BASE_H;
    const sg = ctx.createLinearGradient(0, scanY - 30, 0, scanY + 6);
    sg.addColorStop(0, 'rgba(34, 211, 238, 0)');
    sg.addColorStop(1, 'rgba(34, 211, 238, 0.45)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, scanY - 30, BASE_W, 36);
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(0, BASE_H - 10, (tickerOffset * 8) % BASE_W, 10);
    ctx.restore();
  } else if (mode === 'wave_eq') {
    ctx.save();
    const count = 14;
    const bw = 22, gap = 14;
    const totalW = count * bw + (count - 1) * gap;
    const sx = cx - totalW / 2;
    const baseY = BASE_H - 140;
    for (let i = 0; i < count; i++) {
      const h = 24 + Math.abs(Math.sin(t * 2.8 + i * 0.7)) * 115 + Math.abs(Math.sin(t * 1.4 - i * 1.3)) * 40;
      const col = `hsl(${220 + i * 8}, 90%, 64%)`;
      ctx.fillStyle = col;
      ctx.shadowColor = col; ctx.shadowBlur = 12;
      ctx.fillRect(sx + i * (bw + gap), baseY - h, bw, h);
    }
    ctx.restore();
  } else if (mode === 'glitch_tv') {
    ctx.save();
    ctx.fillStyle = 'rgba(30, 41, 59, 0.5)';
    for (let y = 0; y < BASE_H; y += 6) ctx.fillRect(0, y, BASE_W, 2);
    for (let k = 0; k < 5; k++) {
      const gx = ((tickerOffset * (11 + k * 7) + k * 213) % (BASE_W - 180));
      const gy = ((tickerOffset * (5 + k * 3) + k * 149) % (BASE_H - 20));
      ctx.fillStyle = k % 2 === 0 ? 'rgba(236, 72, 153, 0.45)' : 'rgba(34, 211, 238, 0.45)';
      ctx.fillRect(gx, gy, 160 + (k * 35), 8 + (k % 3) * 6);
    }
    ctx.restore();
  } else if (mode === 'countdown_dot') {
    ctx.save();
    const dots = 8;
    for (let i = 0; i < dots; i++) {
      const a = t * 2.2 + (i / dots) * Math.PI * 2;
      const dx = cx + Math.cos(a) * 90;
      const dy = cy + 95 + Math.sin(a) * 32;
      const alpha = 0.25 + ((Math.sin(t * 3 + i) + 1) / 2) * 0.75;
      ctx.beginPath(); ctx.arc(dx, dy, 8 + alpha * 4, 0, Math.PI * 2);
      ctx.fillStyle = '#38bdf8';
      ctx.globalAlpha = alpha;
      ctx.shadowColor = '#38bdf8'; ctx.shadowBlur = 14;
      ctx.fill();
    }
    ctx.restore();
  }

  // Center message text
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = mode === 'cyber_grid' ? '#e0f2fe' : '#f8fafc';
  ctx.font = '700 46px Inter, system-ui, sans-serif';
  const textY = (mode === 'wave_eq' || mode === 'countdown_dot') ? cy - 40 : cy + 6;
  if (mode === 'glitch_tv') {
    ctx.fillStyle = 'rgba(236,72,153,0.65)';
    ctx.fillText(text, cx - 3, textY);
    ctx.fillStyle = 'rgba(34,211,238,0.65)';
    ctx.fillText(text, cx + 3, textY);
    ctx.fillStyle = '#f8fafc';
  }
  ctx.fillText(text, cx, textY);
  ctx.font = '500 20px Inter, system-ui, sans-serif';
  ctx.fillStyle = '#94a3b8';
  const sub = (mode === 'video' && !customId)
    ? 'Upload a Failover Video / Photo below — falls back to animation until uploaded'
    : 'FAILOVER PREVIEW — Stream stays live while reconnecting';
  ctx.fillText(sub, cx, textY + 46);
  ctx.restore();

  if (mode === 'animated' || (mode === 'video' && !customId)) {
    const barW = (tickerOffset * 6) % BASE_W;
    ctx.fillStyle = '#6366f1';
    ctx.fillRect(0, BASE_H - 12, barW, 12);
  }
}
requestAnimationFrame(renderStage);

// Drag & Resize on Canvas
let dragState = null;
function canvasCoords(ev) {
  const r = canvas.getBoundingClientRect();
  return { x: ((ev.clientX - r.left) / r.width) * BASE_W, y: ((ev.clientY - r.top) / r.height) * BASE_H };
}
canvas.addEventListener('pointerdown', (ev) => {
  if (drawModeOn && window.RelayCastOverlays) {
    const pt = canvasCoords(ev);
    drawingNow = true;
    const col = $('drawColorInput')?.value || '#f43f5e';
    const wid = Number($('drawWidthInput')?.value) || 5;
    window.RelayCastOverlays.addStroke(col, wid, pt.x, pt.y);
    return;
  }
  // Eyedropper mode: sample exact RAW pixel color directly from target source (or preview canvas fallback)!
  if (pickingChromaForSourceId) {
    ev.preventDefault();
    ev.stopPropagation();
    const targetSrc = activeScene()?.sources.find((x) => x.id === pickingChromaForSourceId);
    const pt = canvasCoords(ev);
    const result = sampleSourceOrStageHex(targetSrc, pt);
    if (typeof result === 'string') {
      if (targetSrc) {
        targetSrc.props = { ...(targetSrc.props || {}), chromaEnabled: true, chromaColor: result };
        saveState();
        renderInspector();
        showToast(`Picked ${result} — background removed!`, 'ok');
      }
    } else if (result?.error === 'IFRAME') {
      showToast('Use the Key Color picker below or BG Blend Mode for Website URLs.', 'warn');
    } else {
      showToast('Could not sample pixel (CORS-protected image URL). Upload the file locally instead.', 'warn');
    }
    setChromaPickingMode(null);
    renderInspector();
    return;
  }
  if (live.active || appState.layoutLocked || previewFailover) {
    if (appState.layoutLocked) showToast('Layout is locked. Click "Lock" to unlock.', 'warn');
    else if (previewFailover) showToast('Exit Failover Preview to move or resize sources.', 'warn');
    else if (live.active) showToast('Stop stream to drag/resize on preview, or edit X/Y/W/H in the Edit panel.', 'info');
    return;
  }
  const pt = canvasCoords(ev);
  const sc = activeScene();
  if (!sc) return;
  const cur = selectedSource();
  const isFullChromaOverlay = (s) => (s.type === 'website' || s.type === 'widget') && !!s.props?.chromaEnabled && s.w >= BASE_W * 0.85 && s.h >= BASE_H * 0.85;
  if (cur && cur.visible && !cur.locked && pt.x >= cur.x + cur.w - 18 && pt.x <= cur.x + cur.w + 8 && pt.y >= cur.y + cur.h - 18 && pt.y <= cur.y + cur.h + 8) {
    ev.preventDefault();
    dragState = { mode: 'resize', sourceId: cur.id, startX: pt.x, startY: pt.y, origX: cur.x, origY: cur.y, origW: cur.w, origH: cur.h };
    canvas.classList.add('dragging');
    $('canvasWrap')?.classList.add('dragging-source');
    return;
  }
  // If user already selected a source (e.g. Mic/Camera/Image/Text), dragging inside it moves it directly
  // instead of accidentally grabbing a full-screen overlay above it.
  if (cur && cur.visible && !cur.locked && !isFullChromaOverlay(cur) && pt.x >= cur.x && pt.x <= cur.x + cur.w && pt.y >= cur.y && pt.y <= cur.y + cur.h) {
    ev.preventDefault();
    dragState = { mode: 'move', sourceId: cur.id, startX: pt.x, startY: pt.y, origX: cur.x, origY: cur.y, origW: cur.w, origH: cur.h };
    canvas.classList.add('dragging');
    $('canvasWrap')?.classList.add('dragging-source');
    return;
  }
  for (let i = sc.sources.length - 1; i >= 0; i--) {
    const s = sc.sources[i];
    if (!s.visible || s.locked) continue;
    // Full-screen chroma-transparent website/widget overlays have their own Move/Resize handles;
    // let canvas clicks pass through them so Mic/Camera/Lower-Third/Image underneath can be dragged freely!
    if (isFullChromaOverlay(s)) continue;
    if (pt.x >= s.x && pt.x <= s.x + s.w && pt.y >= s.y && pt.y <= s.y + s.h) {
      ev.preventDefault();
      selectedSourceId = s.id;
      dragState = { mode: 'move', sourceId: s.id, startX: pt.x, startY: pt.y, origX: s.x, origY: s.y, origW: s.w, origH: s.h };
      canvas.classList.add('dragging');
      $('canvasWrap')?.classList.add('dragging-source');
      renderSources();
      renderInspector();
      openCategory('inspector');
      return;
    }
  }
  selectedSourceId = null;
  renderSources();
  renderInspector();
  updateLiveHud();
});
canvas.addEventListener('pointerleave', () => {
  const loupe = $('chromaLoupe');
  if (loupe) loupe.classList.add('hidden');
});
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && pickingChromaForSourceId) {
    setChromaPickingMode(null);
    renderInspector();
    showToast('Color picking cancelled.', 'info');
  }
});
window.addEventListener('pointermove', (ev) => {
  if (!dragState) return;
  const s = selectedSource();
  if (!s || s.id !== dragState.sourceId) return;
  const pt = canvasCoords(ev);
  if (dragState.mode === 'move') {
    let nx = Math.round(dragState.origX + pt.x - dragState.startX);
    let ny = Math.round(dragState.origY + pt.y - dragState.startY);
    const midX = nx + s.w / 2;
    const midY = ny + s.h / 2;
    snapGuideX = Math.abs(midX - BASE_W / 2) <= 10;
    snapGuideY = Math.abs(midY - BASE_H / 2) <= 10;
    if (snapGuideX) nx = Math.round(BASE_W / 2 - s.w / 2);
    if (snapGuideY) ny = Math.round(BASE_H / 2 - s.h / 2);
    s.x = nx;
    s.y = ny;
  } else {
    snapGuideX = false; snapGuideY = false;
    s.w = Math.max(40, Math.round(dragState.origW + pt.x - dragState.startX));
    s.h = Math.max(30, Math.round(dragState.origH + pt.y - dragState.startY));
  }
  syncInspectorCoords(s);
});
canvas.addEventListener('pointermove', (ev) => {
  if (pickingChromaForSourceId) {
    const loupe = $('chromaLoupe');
    const sw = $('chromaLoupeSwatch');
    const hx = $('chromaLoupeHex');
    const wrap = $('canvasWrap');
    if (loupe && wrap) {
      const r = wrap.getBoundingClientRect();
      loupe.style.left = `${Math.max(0, Math.min(r.width - 96, ev.clientX - r.left))}px`;
      loupe.style.top = `${Math.max(34, Math.min(r.height - 6, ev.clientY - r.top))}px`;
      loupe.classList.remove('hidden');
      const targetSrc = activeScene()?.sources.find((x) => x.id === pickingChromaForSourceId);
      const res = sampleSourceOrStageHex(targetSrc, canvasCoords(ev));
      if (typeof res === 'string') {
        if (sw) sw.style.background = res;
        if (hx) hx.textContent = res;
      } else {
        if (sw) sw.style.background = 'transparent';
        if (hx) hx.textContent = res?.error === 'IFRAME' ? 'Iframe' : 'CORS';
      }
    }
    return;
  }
  if (drawingNow && drawModeOn && window.RelayCastOverlays) {
    const pt = canvasCoords(ev);
    window.RelayCastOverlays.extendStroke(pt.x, pt.y);
    return;
  }
});
function endCanvasDrag() {
  if (drawingNow) { drawingNow = false; }
  if (!dragState) return;
  dragState = null;
  snapGuideX = false; snapGuideY = false;
  canvas.classList.remove('dragging');
  $('canvasWrap')?.classList.remove('dragging-source');
  saveState();
}
window.addEventListener('pointerup', endCanvasDrag);
window.addEventListener('pointercancel', endCanvasDrag);
window.addEventListener('blur', endCanvasDrag);

// Scenes List (Right Rail)
function renderScenes() {
  const list = $('scenesList');
  list.innerHTML = '';
  const cur = activeScene();
  $('activeSceneLabel').textContent = cur ? cur.name : '';

  appState.scenes.forEach((sc) => {
    const el = document.createElement('div');
    el.className = `dock-item ${sc.id === appState.activeSceneId ? 'active' : ''}`;
    el.innerHTML = `
      <div class="dock-item-main">
        <span class="dock-item-title">${escapeHtml(sc.name)}</span>
      </div>
      <div class="dock-item-actions">
        <button class="icon-btn" title="Rename" data-ren-scene="${sc.id}">${ICONS.edit}</button>
        <button class="icon-btn" title="Delete" data-del-scene="${sc.id}">${ICONS.trash}</button>
      </div>
    `;
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const oldId = appState.activeSceneId;
      appState.activeSceneId = sc.id;
      if (!appState.studioMode) triggerSceneTransition(oldId, sc.id);
      selectedSourceId = null;
      saveState();
      renderScenes();
  updateLiveHud();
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
      const titleEl = btn.closest('.dock-item')?.querySelector('.dock-item-title');
      if (!titleEl) return;
      const input = document.createElement('input');
      input.type = 'text'; input.value = sc.name;
      input.style.cssText = 'width:110px;padding:2px 6px;font-size:0.78rem;';
      titleEl.replaceWith(input);
      input.focus(); input.select();
      const done = () => { if (input.value.trim()) sc.name = input.value.trim().slice(0, 48); saveState(); renderScenes(); };
      input.addEventListener('blur', done);
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') input.blur(); if (ev.key === 'Escape') { input.value = sc.name; input.blur(); } });
    });
  });

  list.querySelectorAll('[data-del-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (appState.scenes.length <= 1) return showToast('At least one scene is required.', 'warn');
      const id = btn.dataset.delScene;
      const removed = appState.scenes.find((x) => x.id === id);
      appState.scenes = appState.scenes.filter((x) => x.id !== id);
      if (appState.activeSceneId === id) appState.activeSceneId = appState.scenes[0].id;
      selectedSourceId = null;
      saveState();
      renderScenes();
  updateLiveHud(); renderSources(); renderInspector();
      showToast(`Deleted "${removed?.name || 'Scene'}"`, 'info');
    });
  });
}

$('addSceneBtn').addEventListener('click', () => {
  const t = COLOR_THEMES.find((x) => x.id === appState.themeId) || COLOR_THEMES[0];
  const sc = {
    id: uid('scene'),
    name: `Scene ${appState.scenes.length + 1}`,
    sources: [
      { id: uid('src'), type: 'color', name: 'Backdrop', x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0, visible: true, locked: true, props: { color: t.bg } },
      { id: uid('src'), type: 'camera', name: 'Camera', x: 0, y: 0, w: 1280, h: 720, opacity: 100, rotation: 0, visible: true, locked: false, props: { borderColor: t.accent, borderWidth: 0 } },
    ],
  };
  appState.scenes.push(sc);
  appState.activeSceneId = sc.id;
  selectedSourceId = null;
  saveState();
  renderScenes();
  updateLiveHud(); renderSources(); renderInspector();
  showToast(`Created "${sc.name}"`, 'ok');
});

$('dupSceneBtn').addEventListener('click', () => {
  const sc = activeScene();
  if (!sc) return;
  const copy = structuredClone(sc);
  copy.id = uid('scene');
  copy.name = `${sc.name} Copy`;
  copy.sources.forEach((s) => (s.id = uid('src')));
  appState.scenes.push(copy);
  appState.activeSceneId = copy.id;
  selectedSourceId = null;
  saveState();
  renderScenes();
  updateLiveHud(); renderSources(); renderInspector();
  showToast(`Duplicated "${sc.name}"`, 'ok');
});

// Sources List
function createSourceByType(type, overrides = {}) {
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6366f1';
  const base = { id: uid('src'), type, name: overrides.name || type, x: 120, y: 90, w: 420, h: 240, opacity: 100, rotation: 0, visible: true, locked: false, group: '', blendMode: 'source-over', shadowBlur: 0, shadowColor: '#000000', anim: 'none', props: {} };
  if (window.RelayCastExtraSources && window.RelayCastExtraSources.isExtraType(type)) {
    const def = window.RelayCastExtraSources.createDefaults(type) || {};
    return { ...base, ...def, ...overrides, props: { ...(def.props || {}), ...(overrides.props || {}) } };
  }
  if (type === 'camera') return { ...base, name: 'Camera', x: 920, y: 40, w: 320, h: 180, props: { borderColor: accent, borderWidth: 2 }, ...overrides };
  if (type === 'screen') return { ...base, name: 'Screen Share', x: 0, y: 0, w: 1280, h: 720, ...overrides };
  if (type === 'video') return { ...base, name: 'Video Clip', x: 0, y: 0, w: 1280, h: 720, props: { videoId: '', loop: true, muted: true, fit: 'cover' }, ...overrides };
  if (type === 'title') return { ...base, name: 'Title Banner', x: 32, y: 550, w: 540, h: 86, props: { title: 'Live Title', subtitle: '@yourchannel', titleSize: 30, subSize: 17, color: '#f8fafc', subColor: '#a5b4fc', bgColor: 'rgba(11,14,20,0.85)', accent }, ...overrides };
  if (type === 'ticker') return { ...base, name: 'Ticker Bar', x: 0, y: 672, w: 1280, h: 48, props: { text: 'Breaking news or live announcement goes here', fontSize: 20, speed: 1.8, color: '#f1f5f9', bgColor: 'rgba(11,14,20,0.92)' }, ...overrides };
  if (type === 'countdown') return { ...base, name: 'Countdown Timer', x: 380, y: 270, w: 520, h: 120, props: { minutes: 5, remainingSec: 300, running: false, targetTime: 0, prefix: 'Starting in ', endText: 'LIVE NOW!', fontSize: 52, color: '#f8fafc', bgColor: hexToRgba(accent, 0.24) }, ...overrides };
  if (type === 'text') return { ...base, name: 'Text Label', x: 340, y: 280, w: 600, h: 100, props: { text: 'New Text', fontSize: 44, color: '#ffffff', bgColor: hexToRgba(accent, 0.2), bold: true }, ...overrides };
  if (type === 'image') return { ...base, name: 'Image', x: 32, y: 32, w: 180, h: 180, props: { src: '' }, ...overrides };
  if (type === 'lowerthird') return { ...base, name: 'Lower-Third', x: 0, y: 580, w: 1280, h: 140, props: { title: 'Live Now', subtitle: '@yourchannel', ticker: 'Thanks for watching!', accent }, ...overrides };
  if (type === 'color') return { ...base, name: 'Backdrop', x: 0, y: 0, w: 1280, h: 720, props: { color: '#1e1b4b' }, ...overrides };
  return { ...base, name: overrides.name || 'Browser Widget', x: 40, y: 40, w: 480, h: 270, props: { url: '', css: '' }, ...overrides };
}

function renderSources() {
  const list = $('sourcesList');
  list.innerHTML = '';
  const sc = activeScene();
  const grpBar = $('sourceGroupsBar');
  if (grpBar) grpBar.innerHTML = '';
  if (!sc || !sc.sources.length) {
    list.innerHTML = '<div class="muted tiny">No sources yet. Add one above.</div>';
    return;
  }
  // Group pills bar (1-click hide/show entire folder of sources!)
  if (grpBar) {
    const groups = [...new Set(sc.sources.map((x) => (x.group || '').trim()).filter(Boolean))];
    groups.forEach((gName) => {
      const members = sc.sources.filter((x) => (x.group || '').trim() === gName);
      const anyVisible = members.some((x) => x.visible);
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `group-pill ${anyVisible ? '' : 'hidden-group'}`;
      pill.textContent = `${gName} (${members.length})`;
      pill.title = `Click to ${anyVisible ? 'hide' : 'show'} all sources in "${gName}"`;
      pill.addEventListener('click', () => {
        members.forEach((m) => { m.visible = !anyVisible; if (m.visible) sourceAnimStart.set(m.id, Date.now()); });
        saveState(); renderSources();
      });
      grpBar.appendChild(pill);
    });
  }
  const query = ($('sourcesSearchInput')?.value || '').trim().toLowerCase();
  for (let i = sc.sources.length - 1; i >= 0; i--) {
    const s = sc.sources[i];
    if (query && !String(s.name || '').toLowerCase().includes(query) && !String(s.type || '').toLowerCase().includes(query) && !String(s.group || '').toLowerCase().includes(query)) continue;
    const el = document.createElement('div');
    el.className = `dock-item ${s.id === selectedSourceId ? 'active' : ''}`;
    el.dataset.srcId = s.id;
    el.title = 'Drag up/down to reorder layer';
    const grpTag = s.group ? `<span class="tiny muted" style="margin-left:4px;">[${escapeHtml(s.group)}]</span>` : '';
    el.innerHTML = `
      <div class="dock-item-main">
        ${ICONS[s.type] || ICONS.widget}
        <span class="dock-item-title" data-rename-src="${s.id}" title="Double-click to rename">${escapeHtml(s.name)}${grpTag}</span>
      </div>
      <div class="dock-item-actions">
        <button class="icon-btn" title="Forward" data-up="${s.id}">${ICONS.up}</button>
        <button class="icon-btn" title="Backward" data-dn="${s.id}">${ICONS.down}</button>
        <button class="icon-btn ${s.visible ? 'on' : ''}" title="Show/Hide" data-vis="${s.id}">${s.visible ? ICONS.eye : ICONS.eyeOff}</button>
        <button class="icon-btn ${s.locked ? 'on' : ''}" title="Lock" data-lock="${s.id}">${s.locked ? ICONS.lock : ICONS.unlock}</button>
        <button class="icon-btn" title="Delete" data-del-src="${s.id}">${ICONS.trash}</button>
      </div>
    `;
    // Reliable pointer-based drag-and-drop (works on all browsers, Linux Wayland, and touch)
    el.addEventListener('pointerdown', (downEv) => {
      if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
      if (downEv.target.closest('button') || downEv.target.closest('input')) return;
      const startY = downEv.clientY;
      const startX = downEv.clientX;
      let started = false;
      let dropTarget = null;
      let dropAbove = false;
      const clearMarks = () => {
        list.querySelectorAll('.dragging-layer, .drop-above, .drop-below').forEach((n) => {
          n.classList.remove('dragging-layer', 'drop-above', 'drop-below');
        });
      };
      const onMove = (moveEv) => {
        const dist = Math.hypot(moveEv.clientX - startX, moveEv.clientY - startY);
        if (!started) {
          if (dist < 6) return;
          started = true;
          el.classList.add('dragging-layer');
        }
        moveEv.preventDefault();
        list.querySelectorAll('.drop-above, .drop-below').forEach((n) => n.classList.remove('drop-above', 'drop-below'));
        const hit = document.elementFromPoint(moveEv.clientX, moveEv.clientY)?.closest('.dock-item[data-src-id]');
        if (hit && hit !== el && list.contains(hit)) {
          const rect = hit.getBoundingClientRect();
          dropAbove = moveEv.clientY < rect.top + rect.height / 2;
          dropTarget = hit;
          hit.classList.add(dropAbove ? 'drop-above' : 'drop-below');
        } else {
          dropTarget = null;
        }
      };
      const onEnd = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        clearMarks();
        if (!started || !dropTarget) return;
        const toId = dropTarget.dataset.srcId;
        const fromIdx = sc.sources.findIndex((x) => x.id === s.id);
        if (fromIdx < 0 || !toId || toId === s.id) return;
        const [moved] = sc.sources.splice(fromIdx, 1);
        const targetIdx = sc.sources.findIndex((x) => x.id === toId);
        if (targetIdx < 0) { sc.sources.splice(fromIdx, 0, moved); return; }
        // Sources list is rendered top=highest index, bottom=lowest index
        const insertIdx = dropAbove ? targetIdx + 1 : targetIdx;
        sc.sources.splice(insertIdx, 0, moved);
        selectedSourceId = moved.id;
        saveState();
        renderSources();
        renderInspector();
      };
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
    });
    el.addEventListener('click', (e) => {
      if (e.target.closest('button') || e.target.closest('input')) return;
      selectedSourceId = s.id;
      renderSources();
      renderInspector();
    });
    const titleSpan = el.querySelector('[data-rename-src]');
    titleSpan?.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = s.name;
      inp.style.cssText = 'width:100%;font-size:0.74rem;padding:1px 4px;';
      titleSpan.replaceWith(inp);
      inp.focus(); inp.select();
      const commit = () => {
        const val = inp.value.trim();
        if (val) s.name = val.slice(0, 48);
        saveState(); renderSources(); renderInspector();
      };
      inp.addEventListener('blur', commit);
      inp.addEventListener('keydown', (ke) => { if (ke.key === 'Enter') commit(); if (ke.key === 'Escape') renderSources(); });
    });
    list.appendChild(el);
  }
  const move = (id, dir) => {
    const idx = sc.sources.findIndex((x) => x.id === id);
    const t = idx + dir;
    if (idx < 0 || t < 0 || t >= sc.sources.length) return;
    [sc.sources[idx], sc.sources[t]] = [sc.sources[t], sc.sources[idx]];
    saveState();
    renderSources();
  };
  list.querySelectorAll('[data-up]').forEach((b) => b.addEventListener('click', () => move(b.dataset.up, 1)));
  list.querySelectorAll('[data-dn]').forEach((b) => b.addEventListener('click', () => move(b.dataset.dn, -1)));
  list.querySelectorAll('[data-vis]').forEach((b) => b.addEventListener('click', () => {
    const s = sc.sources.find((x) => x.id === b.dataset.vis);
    if (s) { s.visible = !s.visible; if (s.visible) sourceAnimStart.set(s.id, Date.now()); saveState(); renderSources(); pushWidgetUpdate(); }
  }));
  list.querySelectorAll('[data-lock]').forEach((b) => b.addEventListener('click', () => {
    const s = sc.sources.find((x) => x.id === b.dataset.lock);
    if (s) { s.locked = !s.locked; saveState(); renderSources(); }
  }));
  list.querySelectorAll('[data-del-src]').forEach((b) => b.addEventListener('click', () => {
    sc.sources = sc.sources.filter((x) => x.id !== b.dataset.delSrc);
    if (selectedSourceId === b.dataset.delSrc) selectedSourceId = null;
    saveState(); renderSources(); renderInspector(); pushWidgetUpdate();
  }));
  updateLockAllBtn();
}

function ensureMediaSourceVisible(type) {
  const sc = activeScene();
  if (!sc) return;
  let existing = sc.sources.find((s) => s.type === type);
  if (!existing) {
    if (type === 'camera') {
      const hasScreen = sc.sources.some((s) => s.type === 'screen' && s.visible && media.screenStream);
      existing = createSourceByType('camera', hasScreen ? { x: 920, y: 400, w: 320, h: 180 } : { x: 0, y: 0, w: BASE_W, h: BASE_H });
      sc.sources.push(existing);
    } else {
      existing = createSourceByType('screen', { x: 0, y: 0, w: BASE_W, h: BASE_H });
      const camIdx = sc.sources.findIndex((s) => s.type === 'camera');
      if (camIdx >= 0) sc.sources.splice(camIdx, 0, existing); else sc.sources.push(existing);
    }
    selectedSourceId = existing.id;
  } else {
    existing.visible = true;
  }
  saveState();
  renderSources();
  renderInspector();
  updateLiveHud();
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
  openCategory('inspector');
});

$('quickImageInput').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const entry = await saveVideoBlob(file, file.name);
    const url = URL.createObjectURL(file);
    const s = createSourceByType('image', { name: entry.name.slice(0, 28), props: { src: url, mediaId: entry.id } });
    activeScene().sources.push(s);
    selectedSourceId = s.id;
    saveState(); renderSources(); renderInspector(); renderVideoLibrary();
    showToast(`Added "${entry.name}" to scene (saved in IndexedDB)!`, 'ok');
  } catch (err) {
    showToast(`Image upload failed: ${err.message}`, 'err');
  }
});

$('quickVideoInput').addEventListener('change', (e) => {
  const f = e.target.files[0]; e.target.value = '';
  handleVideoUpload(f);
});
$('libraryVideoInput').addEventListener('change', (e) => {
  const f = e.target.files[0]; e.target.value = '';
  const name = ($('libraryMediaName')?.value || '').trim();
  handleVideoUpload(f, name);
  if ($('libraryMediaName')) $('libraryMediaName').value = '';
});
$('libraryImageInput').addEventListener('change', (e) => {
  const f = e.target.files[0]; e.target.value = '';
  const name = ($('libraryMediaName')?.value || '').trim();
  handleVideoUpload(f, name);
  if ($('libraryMediaName')) $('libraryMediaName').value = '';
});

$('toggleWidgetPreviewBtn').addEventListener('click', () => {
  appState.showWidgetFrames = !appState.showWidgetFrames;
  $('toggleWidgetPreviewBtn').textContent = `Widgets: ${appState.showWidgetFrames ? 'On' : 'Off'}`;
  saveState();
});
function updateStudioModeUi() {
  const on = !!appState.studioMode;
  $('toggleStudioModeBtn').classList.toggle('on', on);
  $('toggleStudioModeBtn').textContent = on ? 'Dual: On' : 'Dual';
  $('stageFrame').classList.toggle('dual', on);
  $('transitionCol').classList.toggle('hidden', !on);
  $('programWrap').classList.toggle('hidden', !on);
}

$('toggleStudioModeBtn').addEventListener('click', () => {
  appState.studioMode = !appState.studioMode;
  if (appState.studioMode && !appState.scenes.some((s) => s.id === appState.programSceneId)) {
    appState.programSceneId = appState.activeSceneId;
  }
  saveState();
  updateStudioModeUi();
  showToast(appState.studioMode ? 'Studio Mode ON (Preview / Program)' : 'Studio Mode OFF', 'info');
});

$('transitionBtn').addEventListener('click', () => {
  const nextId = appState.activeSceneId;
  const style = $('transitionTypeSelect').value;
  if (style === 'fade' && appState.programSceneId !== nextId) {
    triggerSceneTransition(appState.programSceneId, appState.activeSceneId);
  } else {
    transitionFromSceneId = null;
    transitionAlpha = 1;
  }
  appState.programSceneId = nextId;
  saveState();
  showToast(`Transitioned to "${activeScene()?.name || 'Scene'}" (${style.toUpperCase()})`, 'ok');
});

$('loadChatBtn').addEventListener('click', () => {
  const raw = $('chatUrlInput').value.trim();
  if (!isSafeHttpUrl(raw)) return showToast('Enter a valid https:// chat URL.', 'warn');
  appState.chatUrl = raw;
  saveState();
  $('chatIframe').src = raw;
  $('chatIframe').classList.remove('hidden');
  $('chatEmptyHint').classList.add('hidden');
  showToast('Live chat loaded!', 'ok');
});

$('popoutChatBtn').addEventListener('click', () => {
  const raw = $('chatUrlInput').value.trim() || appState.chatUrl;
  if (!isSafeHttpUrl(raw)) return showToast('Enter a valid https:// chat URL first.', 'warn');
  window.open(raw, 'relaycast_chat_popout', 'width=420,height=680,noopener,noreferrer');
});

$('pinShowBtn').addEventListener('click', () => {
  const text = $('pinMessageInput').value.trim();
  if (!text) return showToast('Type or paste a message to pin.', 'warn');
  pinnedMessage = { author: $('pinAuthorInput').value.trim() || 'Viewer', text: text.slice(0, 90) };
  showToast('Message pinned on stream!', 'ok');
});

$('pinHideBtn').addEventListener('click', () => {
  pinnedMessage = null;
  showToast('Pinned message hidden.', 'info');
});

$('toggleLayoutLockBtn').addEventListener('click', () => {
  appState.layoutLocked = !appState.layoutLocked;
  saveState();
  updateLayoutLockUi();
  showToast(appState.layoutLocked ? 'Layout locked!' : 'Layout unlocked.', appState.layoutLocked ? 'warn' : 'info');
});
$('lockAllSourcesBtn').addEventListener('click', () => {
  const sc = activeScene();
  if (!sc || !sc.sources.length) return;
  const allLocked = sc.sources.every((s) => s.locked);
  sc.sources.forEach((s) => { s.locked = !allLocked; });
  saveState();
  renderSources();
  showToast(!allLocked ? 'All sources locked!' : 'All sources unlocked.', !allLocked ? 'warn' : 'info');
});
$('toggleSafeGridBtn').addEventListener('click', () => {
  showSafeGrid = !showSafeGrid;
  $('toggleSafeGridBtn').textContent = `Guides: ${showSafeGrid ? 'On' : 'Off'}`;
});
$('propDupBtn').addEventListener('click', () => {
  const s = selectedSource();
  const sc = activeScene();
  if (!s || !sc) return;
  const copy = structuredClone(s);
  copy.id = uid('src');
  copy.name = `${s.name} Copy`;
  copy.x += 24;
  copy.y += 24;
  copy.locked = false;
  sc.sources.push(copy);
  selectedSourceId = copy.id;
  saveState();
  renderSources();
  renderInspector();
  showToast(`Duplicated "${s.name}"`, 'ok');
});

$('hudMicChip').addEventListener('click', () => {
  if (!hasActiveMic()) {
    toggleMicCapture();
    return;
  }
  appState.audio.micMuted = !appState.audio.micMuted;
  applyAudioUi(); saveState(); updateLiveHud();
  showToast(appState.audio.micMuted ? 'Mic muted' : 'Mic active', appState.audio.micMuted ? 'warn' : 'ok');
});
$('hudCamChip').addEventListener('click', toggleCamera);
$('hudScrChip').addEventListener('click', toggleScreen);
$('hudChatBtn').addEventListener('click', () => openCategory('chat'));
$('hudVidToggleBtn').addEventListener('click', () => {
  const vids = activeScene()?.sources.filter((s) => s.type === 'video' && s.props?.videoId) || [];
  if (!vids.length) return showToast('No video source in active scene.', 'warn');
  let toggled = 0;
  vids.forEach((s) => {
    const v = videoPlayerCache.get(s.props.videoId);
    if (!v) return;
    if (v.paused) v.play().catch(() => {}); else v.pause();
    toggled++;
  });
  showToast(toggled ? 'Toggled video playback.' : 'Video still loading...', 'info');
});

// Local PC Recording (.webm) + Instant PNG Snapshot
let localRec = null;
let localRecChunks = [];
$('localRecBtn').addEventListener('click', () => {
  if (localRec) {
    try { localRec.stop(); } catch (_) {}
    localRec = null;
    $('localRecBtn').classList.remove('recording');
    $('localRecBtn').textContent = 'Rec';
    return;
  }
  try {
    const captureTarget = (appState.studioMode && programCanvas) ? programCanvas : canvas;
    const tracks = [...captureTarget.captureStream(30).getVideoTracks()];
    if (media.audioDest?.stream.getAudioTracks().length) {
      media.audioDest.stream.getAudioTracks().forEach((t) => tracks.push(t));
    }
    const mime = pickMimeType().mime;
    localRecChunks = [];
    const rec = new MediaRecorder(new MediaStream(tracks), mime ? { mimeType: mime } : {});
    rec.ondataavailable = (ev) => { if (ev.data?.size) localRecChunks.push(ev.data); };
    rec.onstop = () => {
      const blob = new Blob(localRecChunks, { type: mime || 'video/webm' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `relaycast-recording-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      showToast('Recording saved to your computer!', 'ok');
    };
    rec.start(1000);
    localRec = rec;
    $('localRecBtn').classList.add('recording');
    $('localRecBtn').textContent = 'Stop Rec';
    showToast('Local recording started!', 'ok');
  } catch (err) {
    logEvent('error', 'Recording', err.message);
    showToast(`Recording error: ${err.message}`, 'err');
  }
});

$('snapshotBtn').addEventListener('click', () => {
  try {
    const target = (appState.studioMode && programCanvas) ? programCanvas : canvas;
    const a = document.createElement('a');
    a.href = target.toDataURL('image/png');
    a.download = `relaycast-snapshot-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.png`;
    a.click();
    showToast('Snapshot PNG saved!', 'ok');
  } catch (err) {
    showToast(`Snapshot failed: ${err.message}`, 'err');
  }
});

// Studio keyboard shortcuts (1-9 Scene switch, Arrow nudge, Shift+Arrow 10px, L lock, V hide, Delete, Escape)
document.addEventListener('keydown', (ev) => {
  if (!$('tab-studio').classList.contains('active')) return;
  const tag = (ev.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (/^[1-9]$/.test(ev.key)) {
    const idx = parseInt(ev.key, 10) - 1;
    const sc = appState.scenes[idx];
    if (sc) {
      appState.activeSceneId = sc.id;
      selectedSourceId = null;
      saveState(); renderScenes(); renderSources(); renderInspector(); pushWidgetUpdate();
      showToast(`Scene ${idx + 1}: ${sc.name}`, 'info');
    }
    return;
  }
  const s = selectedSource();
  if (!s) return;
  const step = ev.shiftKey ? 10 : 1;
  if (ev.key === 'Escape') { selectedSourceId = null; renderSources(); renderInspector(); return; }
  if (ev.key === 'l' || ev.key === 'L') { s.locked = !s.locked; saveState(); renderSources(); showToast(s.locked ? 'Source locked' : 'Source unlocked', 'info'); return; }
  if (ev.key === 'v' || ev.key === 'V') { s.visible = !s.visible; saveState(); renderSources(); pushWidgetUpdate(); return; }
  if (appState.layoutLocked || s.locked) return;
  if (ev.key === 'ArrowLeft') { ev.preventDefault(); s.x -= step; syncInspectorCoords(s); saveState(); }
  else if (ev.key === 'ArrowRight') { ev.preventDefault(); s.x += step; syncInspectorCoords(s); saveState(); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); s.y -= step; syncInspectorCoords(s); saveState(); }
  else if (ev.key === 'ArrowDown') { ev.preventDefault(); s.y += step; syncInspectorCoords(s); saveState(); }
  else if (ev.key === 'Delete' || ev.key === 'Backspace') {
    const sc = activeScene();
    sc.sources = sc.sources.filter((x) => x.id !== s.id);
    selectedSourceId = null;
    saveState(); renderSources(); renderInspector();
  }
});
$('failoverModeSelect').addEventListener('change', (e) => { appState.failover.mode = e.target.value; saveState(); });
$('failoverTextInput').addEventListener('input', (e) => { appState.failover.text = e.target.value.slice(0, 48); saveState(); });
$('failoverTimeoutInput').addEventListener('change', (e) => { appState.failover.timeoutSec = Math.max(3, Math.min(30, Number(e.target.value) || 6)); e.target.value = appState.failover.timeoutSec; saveState(); });
$('previewFailoverBtn').addEventListener('click', () => {
  previewFailover = !previewFailover;
  $('previewFailoverBtn').textContent = previewFailover ? 'Exit Failover Preview' : 'Preview Failover Screen';
});
if ($('failoverMediaInput')) {
  $('failoverMediaInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    if (file.size > 25 * 1024 * 1024) {
      showToast('Note: Over 25 MB (works locally, VPS sync max is 25 MB).', 'warn');
    }
    try {
      const customName = ($('failoverMediaNameInput')?.value || '').trim();
      const entry = await saveVideoBlob(file, customName || file.name);
      appState.slotMedia = { ...(appState.slotMedia || {}), failover: entry.id };
      appState.failover.mode = 'video';
      $('failoverModeSelect').value = 'video';
      if ($('failoverMediaNameInput')) $('failoverMediaNameInput').value = '';
      if ((file.type || '').startsWith('image/')) {
        const img = new Image();
        img.src = URL.createObjectURL(file);
        slotImageCache.set(entry.id, img);
      } else {
        getVideoPlayer({ props: { videoId: entry.id, loop: true, muted: true } });
      }
      saveState();
      await renderVideoLibrary();
      previewFailover = true;
      $('previewFailoverBtn').textContent = 'Exit Failover Preview';
      showToast(`Saved "${entry.name}" to Browser IndexedDB & linked to Failover!`, 'ok');
    } catch (err) {
      showToast(`Upload failed: ${err.message}`, 'err');
    }
  });
}
if ($('failoverMediaSelect')) {
  $('failoverMediaSelect').addEventListener('change', async (e) => {
    const id = e.target.value;
    appState.slotMedia = { ...(appState.slotMedia || {}), failover: id };
    if (id) {
      appState.failover.mode = 'video';
      $('failoverModeSelect').value = 'video';
      const blob = await getVideoBlob(id);
      if (blob && (blob.type || '').startsWith('image/')) {
        const img = new Image();
        img.src = URL.createObjectURL(blob);
        slotImageCache.set(id, img);
      } else if (blob) {
        getVideoPlayer({ props: { videoId: id, loop: true, muted: true } });
      }
    }
    saveState();
    const items = await listVideoEntries().catch(() => []);
    renderMediaSlots(items);
    showToast(id ? 'Failover media updated!' : 'Cleared linked failover media.', 'info');
  });
}
if ($('useFailoverVideoBtn')) {
  $('useFailoverVideoBtn').addEventListener('click', () => {
    if (!(appState.slotMedia || {}).failover) return showToast('Upload or select a failover video/photo first.', 'warn');
    appState.failover.mode = 'video';
    $('failoverModeSelect').value = 'video';
    previewFailover = true;
    $('previewFailoverBtn').textContent = 'Exit Failover Preview';
    saveState();
    showToast('Using custom failover video/image!', 'ok');
  });
}
if ($('clearFailoverMediaBtn')) {
  $('clearFailoverMediaBtn').addEventListener('click', async () => {
    appState.slotMedia = { ...(appState.slotMedia || {}), failover: '' };
    if (appState.failover.mode === 'video') {
      appState.failover.mode = 'animated';
      $('failoverModeSelect').value = 'animated';
    }
    saveState();
    const items = await listVideoEntries().catch(() => []);
    renderMediaSlots(items);
    showToast('Unlinked local failover media (still in Media Library).', 'info');
  });
}
if ($('uploadFailoverVpsBtn')) {
  $('uploadFailoverVpsBtn').addEventListener('click', async () => {
    if (!appState.vps.connected) return showToast('Connect your VPS first to upload a backup failover copy.', 'warn');
    const id = (appState.slotMedia || {}).failover || '';
    if (!id) return showToast('Select or upload a local failover video/photo first.', 'warn');
    try {
      const blob = await getVideoBlob(id);
      if (!blob) return showToast('Local media blob not found in IndexedDB.', 'err');
      if (blob.size > 25 * 1024 * 1024) return showToast('VPS failover copy must be 25 MB or smaller.', 'warn');
      showToast('Uploading failover clip to VPS...', 'info');
      const base = normalizeVpsUrl(appState.vps.url);
      const res = await fetch(`${base}/api/failover-media`, {
        method: 'POST',
        headers: {
          'Content-Type': blob.type || 'application/octet-stream',
          Authorization: `Bearer ${appState.vps.code}`,
        },
        body: blob,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      vpsFailoverMedia = data.failoverMedia || null;
      const items = await listVideoEntries().catch(() => []);
      renderFailoverStorageStatus(items);
      showToast('Uploaded to VPS! Ready when internet drops.', 'ok');
    } catch (err) {
      showToast(`VPS upload failed: ${err.message}`, 'err');
    }
  });
}
if ($('deleteFailoverVpsBtn')) {
  $('deleteFailoverVpsBtn').addEventListener('click', async () => {
    if (!appState.vps.connected) return showToast('Connect your VPS first.', 'warn');
    try {
      const data = await vpsFetch('/api/failover-media', { method: 'DELETE' });
      vpsFailoverMedia = data.failoverMedia || null;
      const items = await listVideoEntries().catch(() => []);
      renderFailoverStorageStatus(items);
      showToast('Deleted failover copy from VPS.', 'info');
    } catch (err) {
      showToast(`VPS delete failed: ${err.message}`, 'err');
    }
  });
}
$('clearErrorsBtn').addEventListener('click', () => { appState.logs = []; saveState(); renderLogs(); showToast('Log cleared.', 'info'); });
$('exportErrorsBtn').addEventListener('click', () => { downloadJson(appState.logs, 'relaycast-errors-log.json'); showToast('Error log exported.', 'ok'); });

// Inspector
function syncInspectorCoords(s) {
  $('propX').value = s.x; $('propY').value = s.y; $('propW').value = s.w; $('propH').value = s.h;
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

  const addSection = (title) => {
    const h = document.createElement('div');
    h.className = 'inspector-section';
    h.textContent = title;
    dyn.appendChild(h);
  };
  const addField = (label, html) => {
    const w = document.createElement('label');
    w.className = 'field';
    w.innerHTML = `<span>${label}</span>${html}`;
    dyn.appendChild(w);
    return w.querySelector('input, select');
  };
  const addSlider = (label, value, min, max, step, unit, onChange) => {
    const w = document.createElement('label');
    w.className = 'field';
    const valSpan = document.createElement('span');
    valSpan.className = 'field-val';
    valSpan.textContent = `${value}${unit}`;
    const head = document.createElement('div');
    head.className = 'field-head';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = label;
    head.appendChild(nameSpan);
    head.appendChild(valSpan);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = min; input.max = max; input.step = step; input.value = value;
    input.addEventListener('input', () => {
      const v = Number(input.value);
      valSpan.textContent = `${v}${unit}`;
      onChange(v);
      saveState();
    });
    w.appendChild(head);
    w.appendChild(input);
    dyn.appendChild(w);
    return input;
  };
  const addZoomControl = (label, value, onChange, min = 25, max = 300) => {
    const w = document.createElement('div');
    w.className = 'field';
    const valSpan = document.createElement('span');
    valSpan.className = 'field-val';
    const clamp = (n) => Math.max(min, Math.min(max, Math.round(Number(n) || 100)));
    let curVal = clamp(value);
    valSpan.textContent = `${curVal}%`;
    const head = document.createElement('div');
    head.className = 'field-head';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = label;
    head.appendChild(nameSpan);
    head.appendChild(valSpan);
    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min); range.max = String(max); range.step = '1'; range.value = String(curVal);
    const row = document.createElement('div');
    row.className = 'zoom-ctrl-row';
    const minus = document.createElement('button');
    minus.type = 'button'; minus.className = 'btn btn-xs btn-ghost'; minus.textContent = '−'; minus.title = 'Zoom Out 1% (Shift+Click: 5%)';
    const num = document.createElement('input');
    num.type = 'number'; num.min = String(min); num.max = String(max); num.step = '1'; num.value = String(curVal);
    const plus = document.createElement('button');
    plus.type = 'button'; plus.className = 'btn btn-xs btn-ghost'; plus.textContent = '+'; plus.title = 'Zoom In 1% (Shift+Click: 5%)';
    const reset = document.createElement('button');
    reset.type = 'button'; reset.className = 'btn btn-xs btn-ghost'; reset.textContent = '100%'; reset.style.marginLeft = 'auto';
    const apply = (next) => {
      curVal = clamp(next);
      range.value = String(curVal);
      num.value = String(curVal);
      valSpan.textContent = `${curVal}%`;
      onChange(curVal);
      saveState();
    };
    range.addEventListener('input', () => apply(range.value));
    num.addEventListener('input', () => {
      if (num.value === '') return;
      const n = Number(num.value);
      if (Number.isFinite(n)) apply(n);
    });
    minus.addEventListener('click', (e) => apply(curVal - (e.shiftKey ? 5 : 1)));
    plus.addEventListener('click', (e) => apply(curVal + (e.shiftKey ? 5 : 1)));
    reset.addEventListener('click', () => apply(100));
    row.appendChild(minus); row.appendChild(num); row.appendChild(plus); row.appendChild(reset);
    w.appendChild(head); w.appendChild(range); w.appendChild(row);
    dyn.appendChild(w);
    return { apply };
  };
  const addCheck = (label, checked, onChange) => {
    const row = document.createElement('label');
    row.className = 'checkbox-row';
    row.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''} /><span>${label}</span>`;
    row.querySelector('input').addEventListener('change', (e) => { onChange(e.target.checked); saveState(); });
    dyn.appendChild(row);
  };
  const addSelect = (label, value, options, onChange) => {
    const optsHtml = options.map(([v, t]) => `<option value="${escapeHtml(v)}" ${String(value) === String(v) ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('');
    const sel = addField(label, `<select>${optsHtml}</select>`);
    sel.addEventListener('change', (e) => { onChange(e.target.value); saveState(); });
    return sel;
  };
  const addColor = (label, value, onChange) => {
    const hex = /^#[0-9a-f]{3,6}$/i.test(String(value || '')) ? value : '#0b0e14';
    const inp = addField(label, `<input type="color" value="${escapeHtml(hex)}" />`);
    inp.addEventListener('input', (e) => { onChange(e.target.value); saveState(); });
    return inp;
  };
  const addEnhanceBlock = () => {
    addSection('HD Enhance (StreamYard Style)');
    const presets = {
      off: { brightness: 100, contrast: 100, saturate: 100 },
      studio: { brightness: 108, contrast: 112, saturate: 110 },
      lowlight: { brightness: 124, contrast: 114, saturate: 108 },
      warm: { brightness: 106, contrast: 110, saturate: 118 },
      crisp: { brightness: 102, contrast: 120, saturate: 106 },
      vivid: { brightness: 106, contrast: 116, saturate: 132 },
    };
    addSelect('Enhance Preset', p.enhancePreset || 'off', [
      ['off', 'Off (Original)'],
      ['studio', 'HD Studio (Balanced Pop)'],
      ['lowlight', 'Low-Light Boost (Brighter)'],
      ['warm', 'Cinema Warm'],
      ['crisp', 'Crisp Sharp (Text / Details)'],
      ['vivid', 'High Contrast / Vivid'],
    ], (v) => {
      p.enhancePreset = v;
      const pr = presets[v] || presets.off;
      p.brightness = pr.brightness;
      p.contrast = pr.contrast;
      p.saturate = pr.saturate;
      saveState();
      renderInspector();
    });
    if (s.type === 'camera') {
      addCheck('Mirror Camera (Flip Horizontal)', !!p.flipH, (v) => { p.flipH = v; });
    }
    addSlider('Brightness', Number(p.brightness ?? 100), 60, 160, 1, '%', (v) => { p.brightness = v; });
    addSlider('Contrast', Number(p.contrast ?? 100), 60, 160, 1, '%', (v) => { p.contrast = v; });
    addSlider('Saturation', Number(p.saturate ?? 100), 0, 180, 1, '%', (v) => { p.saturate = v; });
  };
  const addWaveColorBlock = () => {
    addSelect('Wave Color Mode', p.waveColorMode || 'single', [
      ['single', 'Single Color'],
      ['gradient', 'Dual Gradient'],
      ['rainbow', 'Rainbow Cycle'],
    ], (v) => { p.waveColorMode = v; waveTestUntil = Date.now() + 2500; renderInspector(); });
    addColor('Wave Color 1', p.waveColor || p.borderColor || '#22c55e', (v) => { p.waveColor = v; waveTestUntil = Date.now() + 2000; });
    if ((p.waveColorMode || 'single') === 'gradient') {
      addColor('Wave Color 2', p.waveColor2 || '#38bdf8', (v) => { p.waveColor2 = v; waveTestUntil = Date.now() + 2000; });
    }
    addSlider('Wave Glow Blur', Number(p.waveGlow ?? 14), 0, 40, 1, 'px', (v) => { p.waveGlow = v; waveTestUntil = Date.now() + 2000; });
    addSlider('Wave Thickness', Number(p.waveWidth ?? 1), 0.5, 3, 0.1, 'x', (v) => { p.waveWidth = v; waveTestUntil = Date.now() + 2000; });
  };
  const addChromaBlock = (labelText) => {
    addSection('Green Screen / Chroma Key');
    addCheck(labelText, !!p.chromaEnabled, (v) => { p.chromaEnabled = v; });
    const isIframeOnly = (s.type === 'website' || s.type === 'widget') && !websiteTabStreams.has(s.id);
    const isPicking = pickingChromaForSourceId === s.id;
    let keyColorInput = null;
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = `btn btn-xs ${isPicking ? 'btn-danger-ghost' : 'btn-primary'} full`;
    pickBtn.style.marginBottom = '8px';
    pickBtn.textContent = isPicking ? 'Cancel Picking (Click Preview)' : 'Pick Color from Preview';
    pickBtn.addEventListener('click', async () => {
      if (pickingChromaForSourceId === s.id) {
        setChromaPickingMode(null);
        renderInspector();
        return;
      }
      // On Website/Widget iframes (e.g. 192.168.x.x), canvas cannot read cross-origin iframe pixels —
      // use the browser's native EyeDropper directly so "Pick Color from Preview" grabs the exact real pixel color!
      if (isIframeOnly && typeof window.EyeDropper === 'function') {
        try {
          const picked = await new window.EyeDropper().open();
          if (picked?.sRGBHex) {
            p.chromaEnabled = true;
            p.chromaColor = picked.sRGBHex.toLowerCase();
            saveState(); renderInspector();
            showToast(p.localHtmlId
              ? `Picked ${p.chromaColor} — background removed!`
              : `Picked ${p.chromaColor} — Chromium blocks chroma filters on remote cross-origin URLs. Use "Load Folder" or "Load HTML" for full BG removal!`, p.localHtmlId ? 'ok' : 'warn');
          }
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
          showToast('Screen eyedropper unavailable — use the Key Color picker below or BG Blend Mode.', 'warn');
          if (keyColorInput) keyColorInput.click();
          return;
        }
      }
      if (isIframeOnly) {
        showToast('Your browser blocks reading Website iframe pixels directly — use the Key Color picker below or BG Blend Mode.', 'warn');
        if (keyColorInput) keyColorInput.click();
        return;
      }
      setChromaPickingMode(s.id);
      renderInspector();
      showToast('Hover & click the background color on the preview (Esc to cancel).', 'info');
    });
    dyn.appendChild(pickBtn);
    keyColorInput = addColor('Key Color', p.chromaColor || '#00ff00', (v) => { p.chromaColor = v; p.chromaEnabled = true; });
    addSlider('Similarity', Number(p.chromaSimilarity ?? 85), 10, 180, 1, '', (v) => { p.chromaSimilarity = v; });
    addSlider('Smoothness', Number(p.chromaSmoothness ?? 24), 1, 80, 1, '', (v) => { p.chromaSmoothness = v; });
    addSection('Source Crop (%)');
    addSlider('Crop Top', Number(p.cropTop) || 0, 0, 45, 1, '%', (v) => { p.cropTop = v; });
    addSlider('Crop Bottom', Number(p.cropBottom) || 0, 0, 45, 1, '%', (v) => { p.cropBottom = v; });
    addSlider('Crop Left', Number(p.cropLeft) || 0, 0, 45, 1, '%', (v) => { p.cropLeft = v; });
    addSlider('Crop Right', Number(p.cropRight) || 0, 0, 45, 1, '%', (v) => { p.cropRight = v; });
  };
  const fontOptions = [
    ['Inter, system-ui, sans-serif', 'Inter / Modern Sans'],
    ['Georgia, serif', 'Georgia Serif'],
    ['ui-monospace, Menlo, monospace', 'Monospace'],
    ['Impact, Haettenschweiler, sans-serif', 'Impact Bold'],
  ];
  const shapeOptions = [
    ['rect', 'Rectangle'],
    ['rounded', 'Rounded'],
    ['pill', 'Soft Pill'],
    ['circle', 'Circle'],
    ['oval', 'Oval / Ellipse'],
    ['squircle', 'Squircle'],
    ['hexagon', 'Hexagon'],
    ['octagon', 'Octagon (Cut Corners)'],
    ['diamond', 'Diamond'],
  ];
  const sepOptions = [['•', 'Dot (•)'], ['|', 'Bar (|)'], ['—', 'Dash (—)'], ['★', 'Star (★)']];

  if (s.type === 'lowerthird') {
    addSection('Lower-Third Card');
    addCheck('Show Card', p.showCard !== false, (v) => { p.showCard = v; pushWidgetUpdate(); });
    addField('Title', `<input type="text" value="${escapeHtml(p.title || '')}" />`).addEventListener('input', (e) => { p.title = e.target.value; saveState(); pushWidgetUpdate(); });
    addField('Subtitle', `<input type="text" value="${escapeHtml(p.subtitle || '')}" />`).addEventListener('input', (e) => { p.subtitle = e.target.value; saveState(); pushWidgetUpdate(); });
    addSlider('Title Size', Number(p.titleSize) || 24, 14, 56, 1, 'px', (v) => { p.titleSize = v; });
    addSlider('Subtitle Size', Number(p.subSize) || 16, 10, 36, 1, 'px', (v) => { p.subSize = v; });
    addSlider('Card Width', Number(p.cardWidth) || 560, 220, 1200, 10, 'px', (v) => { p.cardWidth = v; });
    addSlider('Corner Radius', Number(p.radius) || 0, 0, 24, 1, 'px', (v) => { p.radius = v; });
    addColor('Accent Bar Color', p.accent || '#6366f1', (v) => { p.accent = v; });
    addColor('Card Background', p.cardBg || '#0b0e14', (v) => { p.cardBg = v; });
    addSlider('Card Opacity', Number(p.cardOpacity ?? 85), 0, 100, 5, '%', (v) => { p.cardOpacity = v; });
    addColor('Title Color', p.titleColor || '#f8fafc', (v) => { p.titleColor = v; });
    addColor('Subtitle Color', p.subColor || '#a5b4fc', (v) => { p.subColor = v; });

    addSection('Ticker Bar');
    addCheck('Show Ticker', p.showTicker !== false, (v) => { p.showTicker = v; pushWidgetUpdate(); });
    addCheck('Pause Ticker', !!p.paused, (v) => { p.paused = v; });
    addField('Ticker Text', `<input type="text" value="${escapeHtml(p.ticker || '')}" />`).addEventListener('input', (e) => { p.ticker = e.target.value; saveState(); pushWidgetUpdate(); });
    addSlider('Scroll Speed', Number(p.speed) || 1.8, 0.2, 8, 0.2, 'x', (v) => { p.speed = v; });
    addSelect('Direction', p.direction || 'left', [['left', 'Left (←)'], ['right', 'Right (→)']], (v) => { p.direction = v; });
    addSelect('Separator', p.separator || '•', sepOptions, (v) => { p.separator = v; });
    addSlider('Ticker Font Size', Number(p.tickerSize) || 17, 12, 42, 1, 'px', (v) => { p.tickerSize = v; });
    addSlider('Ticker Height', Number(p.tickerHeight) || 40, 32, 90, 2, 'px', (v) => { p.tickerHeight = v; });
    addSelect('Accent Line', p.accentLine || 'none', [['none', 'None'], ['top', 'Top'], ['bottom', 'Bottom'], ['both', 'Top & Bottom']], (v) => { p.accentLine = v; });
    addColor('Ticker Text Color', p.tickerColor || '#e6edf7', (v) => { p.tickerColor = v; });
    addColor('Ticker Background', p.tickerBg || '#0b0e14', (v) => { p.tickerBg = v; });
    addSlider('Ticker Opacity', Number(p.tickerOpacity ?? 92), 0, 100, 5, '%', (v) => { p.tickerOpacity = v; });
    addSelect('Font', p.fontFamily || fontOptions[0][0], fontOptions, (v) => { p.fontFamily = v; });
  } else if (s.type === 'ticker') {
    addSection('Ticker Motion');
    addField('Ticker Text', `<input type="text" value="${escapeHtml(p.text || '')}" />`).addEventListener('input', (e) => { p.text = e.target.value; saveState(); });
    addSlider('Scroll Speed', Number(p.speed) || 1.8, 0.2, 8, 0.2, 'x', (v) => { p.speed = v; });
    addSelect('Direction', p.direction || 'left', [['left', 'Left (←)'], ['right', 'Right (→)']], (v) => { p.direction = v; });
    addCheck('Pause Scrolling', !!p.paused, (v) => { p.paused = v; });
    addSelect('Separator', p.separator || '•', sepOptions, (v) => { p.separator = v; });
    addSection('Style & Colors');
    addSelect('Font', p.fontFamily || fontOptions[0][0], fontOptions, (v) => { p.fontFamily = v; });
    addSlider('Font Size', Number(p.fontSize) || 20, 12, 72, 1, 'px', (v) => { p.fontSize = v; });
    addCheck('Bold Text', p.bold !== false, (v) => { p.bold = v; });
    addSlider('Corner Radius', Number(p.radius) || 0, 0, 32, 1, 'px', (v) => { p.radius = v; });
    addSelect('Accent Line', p.accentLine || 'none', [['none', 'None'], ['top', 'Top'], ['bottom', 'Bottom'], ['both', 'Top & Bottom']], (v) => { p.accentLine = v; });
    addColor('Accent Color', p.accent || '#6366f1', (v) => { p.accent = v; });
    addColor('Text Color', p.color || '#f1f5f9', (v) => { p.color = v; });
    addColor('Background', p.bgColor || '#0b0e14', (v) => { p.bgColor = v; });
    addSlider('BG Opacity', Number(p.bgOpacity ?? 92), 0, 100, 5, '%', (v) => { p.bgOpacity = v; });
  } else if (s.type === 'title') {
    addSection('Title Banner');
    addField('Title Text', `<input type="text" value="${escapeHtml(p.title || '')}" />`).addEventListener('input', (e) => { p.title = e.target.value; saveState(); });
    addField('Subtitle Text', `<input type="text" value="${escapeHtml(p.subtitle || '')}" />`).addEventListener('input', (e) => { p.subtitle = e.target.value; saveState(); });
    addSelect('Font', p.fontFamily || fontOptions[0][0], fontOptions, (v) => { p.fontFamily = v; });
    addSelect('Alignment', p.align || 'left', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], (v) => { p.align = v; });
    addSlider('Title Size', Number(p.titleSize) || 30, 14, 120, 1, 'px', (v) => { p.titleSize = v; });
    addSlider('Subtitle Size', Number(p.subSize) || 17, 12, 72, 1, 'px', (v) => { p.subSize = v; });
    addSlider('Accent Bar Width', Number(p.accentBarWidth ?? 7), 0, 24, 1, 'px', (v) => { p.accentBarWidth = v; });
    addSlider('Corner Radius', Number(p.radius) || 0, 0, 32, 1, 'px', (v) => { p.radius = v; });
    addCheck('Bold Title', p.bold !== false, (v) => { p.bold = v; });
    addCheck('Drop Shadow', !!p.shadow, (v) => { p.shadow = v; });
    addColor('Title Color', p.color || '#f8fafc', (v) => { p.color = v; });
    addColor('Subtitle Color', p.subColor || '#a5b4fc', (v) => { p.subColor = v; });
    addColor('Accent Color', p.accent || '#6366f1', (v) => { p.accent = v; });
    addColor('Background', p.bgColor || '#0b0e14', (v) => { p.bgColor = v; });
    addSlider('BG Opacity', Number(p.bgOpacity ?? 85), 0, 100, 5, '%', (v) => { p.bgOpacity = v; });
  } else if (s.type === 'text') {
    addSection('Text Style');
    addField('Text', `<input type="text" value="${escapeHtml(p.text || '')}" />`).addEventListener('input', (e) => { p.text = e.target.value; saveState(); });
    addSelect('Font', p.fontFamily || fontOptions[0][0], fontOptions, (v) => { p.fontFamily = v; });
    addSlider('Font Size', Number(p.fontSize) || 40, 12, 160, 1, 'px', (v) => { p.fontSize = v; });
    addSelect('Alignment', p.align || 'center', [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], (v) => { p.align = v; });
    addCheck('Bold', p.bold !== false, (v) => { p.bold = v; });
    addCheck('Italic', !!p.italic, (v) => { p.italic = v; });
    addCheck('Drop Shadow', !!p.shadow, (v) => { p.shadow = v; });
    addColor('Text Color', p.color || '#ffffff', (v) => { p.color = v; });
    addSlider('Outline Width', Number(p.strokeWidth) || 0, 0, 12, 1, 'px', (v) => { p.strokeWidth = v; });
    addColor('Outline Color', p.strokeColor || '#000000', (v) => { p.strokeColor = v; });
    addColor('Box Color', p.bgColor === 'transparent' ? '#0b0e14' : (p.bgColor || '#0b0e14'), (v) => { p.bgColor = v; });
    addSlider('Box Opacity', p.bgColor === 'transparent' ? 0 : Number(p.bgOpacity ?? 100), 0, 100, 5, '%', (v) => { p.bgOpacity = v; if (v > 0 && p.bgColor === 'transparent') p.bgColor = '#0b0e14'; });
    addSlider('Corner Radius', Number(p.radius) || 0, 0, 32, 1, 'px', (v) => { p.radius = v; });
    addSection('Scroll Motion');
    addSelect('Scroll Mode', p.scrollMode || 'static', [['static', 'Static'], ['left', 'Scroll Left (←)'], ['right', 'Scroll Right (→)']], (v) => { p.scrollMode = v; });
    addSlider('Scroll Speed', Number(p.scrollSpeed) || 1.8, 0.2, 8, 0.2, 'x', (v) => { p.scrollSpeed = v; });
  } else if (s.type === 'countdown') {
    addSection('Countdown Controls');
    const ctrl = document.createElement('div');
    ctrl.className = 'row-gap wrap mt-sm';
    ctrl.style.marginBottom = '8px';
    ctrl.innerHTML = `<button class="btn btn-xs btn-primary" id="cdStartBtn">${p.running ? 'Pause' : 'Start'}</button><button class="btn btn-xs btn-ghost" id="cdResetBtn">Reset</button>`;
    dyn.appendChild(ctrl);
    ctrl.querySelector('#cdStartBtn').addEventListener('click', (e) => {
      if (p.running) {
        p.remainingSec = Math.max(0, Math.ceil(((p.targetTime || Date.now()) - Date.now()) / 1000));
        p.running = false; p.targetTime = 0; e.target.textContent = 'Start';
      } else {
        const rem = Math.max(1, Number(p.remainingSec ?? (Number(p.minutes) || 5) * 60));
        p.targetTime = Date.now() + rem * 1000; p.running = true; p._autoSwitched = false; e.target.textContent = 'Pause';
      }
      saveState();
    });
    ctrl.querySelector('#cdResetBtn').addEventListener('click', () => {
      p.running = false; p.targetTime = 0; p._autoSwitched = false;
      p.remainingSec = Math.max(1, Number(p.minutes) || 5) * 60;
      const sb = ctrl.querySelector('#cdStartBtn'); if (sb) sb.textContent = 'Start';
      saveState();
    });
    addField('Minutes', `<input type="number" min="1" max="180" value="${Number(p.minutes) || 5}" />`).addEventListener('input', (e) => { p.minutes = Number(e.target.value) || 5; if (!p.running) p.remainingSec = p.minutes * 60; saveState(); });
    addSelect('Format', p.format || 'ms', [['ms', 'MM:SS'], ['hms', 'HH:MM:SS']], (v) => { p.format = v; });
    addSelect('Auto-Switch Scene at 00:00', p.autoSceneId || '', [['', 'None'], ...appState.scenes.map((sc) => [sc.id, sc.name])], (v) => { p.autoSceneId = v; });
    addField('Prefix Text', `<input type="text" value="${escapeHtml(p.prefix || '')}" />`).addEventListener('input', (e) => { p.prefix = e.target.value; saveState(); });
    addField('End Message', `<input type="text" value="${escapeHtml(p.endText || 'LIVE NOW!')}" />`).addEventListener('input', (e) => { p.endText = e.target.value; saveState(); });
    addCheck('Pulse Red Under 10s', p.pulseUrgent !== false, (v) => { p.pulseUrgent = v; });
    addSection('Style');
    addSelect('Font', p.fontFamily || fontOptions[0][0], fontOptions, (v) => { p.fontFamily = v; });
    addSlider('Font Size', Number(p.fontSize) || 52, 16, 140, 1, 'px', (v) => { p.fontSize = v; });
    addColor('Text Color', p.color || '#f8fafc', (v) => { p.color = v; });
    addColor('Background', p.bgColor || '#0b0e14', (v) => { p.bgColor = v; });
    addSlider('BG Opacity', Number(p.bgOpacity ?? 86), 0, 100, 5, '%', (v) => { p.bgOpacity = v; });
    addSlider('Corner Radius', Number(p.radius) || 10, 0, 36, 1, 'px', (v) => { p.radius = v; });
    addSlider('Border Width', Number(p.borderWidth) || 0, 0, 16, 1, 'px', (v) => { p.borderWidth = v; });
    addColor('Border Color', p.accent || '#6366f1', (v) => { p.accent = v; });
  } else if (s.type === 'color') {
    addSection('Backdrop / Gradient');
    addCheck('Enable Linear Gradient', !!p.gradientEnabled, (v) => { p.gradientEnabled = v; });
    addColor('Color 1', p.color || '#0f172a', (v) => { p.color = v; });
    addColor('Color 2 (Gradient)', p.color2 || '#1e1b4b', (v) => { p.color2 = v; });
    addSlider('Gradient Angle', Number(p.gradientAngle) || 135, 0, 360, 5, '°', (v) => { p.gradientAngle = v; });
    addSlider('Opacity', Number(p.bgOpacity ?? 100), 0, 100, 5, '%', (v) => { p.bgOpacity = v; });
    addSlider('Corner Radius', Number(p.radius) || 0, 0, 60, 2, 'px', (v) => { p.radius = v; });
    addSlider('Border Width', Number(p.borderWidth) || 0, 0, 20, 1, 'px', (v) => { p.borderWidth = v; });
    addColor('Border Color', p.borderColor || '#6366f1', (v) => { p.borderColor = v; });
  } else if (s.type === 'camera') {
    addSection('Camera (Video Only)');
    const camNote = document.createElement('p');
    camNote.className = 'muted tiny';
    camNote.style.margin = '0 0 6px';
    camNote.textContent = 'Video only — use the separate Microphone source for audio & voice waves.';
    dyn.appendChild(camNote);
    addSelect('Frame Shape', p.shape || 'rounded', shapeOptions, (v) => { p.shape = v; });
    const camSqBtn = document.createElement('button');
    camSqBtn.type = 'button'; camSqBtn.className = 'btn btn-xs btn-ghost full'; camSqBtn.style.marginBottom = '6px';
    camSqBtn.textContent = 'Make Square (1:1 for Circle / Hex)';
    camSqBtn.addEventListener('click', () => {
      const sz = Math.round(Math.min(s.w, s.h));
      s.x = Math.round(s.x + (s.w - sz) / 2);
      s.y = Math.round(s.y + (s.h - sz) / 2);
      s.w = sz; s.h = sz;
      saveState(); renderInspector();
    });
    dyn.appendChild(camSqBtn);
    addColor('Accent / Wave Color', p.borderColor || '#6366f1', (v) => { p.borderColor = v; });
    addSlider('Border Width', Number(p.borderWidth) || 0, 0, 20, 1, 'px', (v) => { p.borderWidth = v; });
    addSelect('Voice Wave (Speaks Only)', p.waveStyle || 'spin_neon', [
      ...(window.RelayCastWaves?.EXTRA_WAVE_OPTIONS || []),
      ['inward_bars', 'Inward Border Bars'],
      ['spin_neon', 'Spinning Dual Neon'],
      ['radial_eq', 'Spinning Radial EQ'],
      ['vinyl_ring', 'Spinning Rainbow Halo'],
      ['liquid_blob', 'Liquid Morph Wave'],
      ['radar_sweep', 'Radar Sonar Sweep'],
      ['orbital', 'Orbital Satellites'],
      ['soundwave', 'Oscilloscope Wave'],
      ['bars', 'Equalizer Bars'],
      ['rainbow', 'RGB Rainbow Border'],
      ['brackets', 'Cyber Corner Brackets'],
      ['ring', 'Glowing Ring Wave'],
      ['off', 'Off'],
    ], (v) => { p.waveStyle = v; waveTestUntil = Date.now() + 2500; });
    const testWaveBtn = document.createElement('button');
    testWaveBtn.type = 'button';
    testWaveBtn.className = 'btn btn-xs btn-primary full';
    testWaveBtn.style.marginBottom = '8px';
    testWaveBtn.textContent = 'Test Wave Animation (3s)';
    testWaveBtn.addEventListener('click', () => {
      waveTestUntil = Date.now() + 3000;
      showToast('Testing voice wave animation...', 'info');
    });
    dyn.appendChild(testWaveBtn);
    addWaveColorBlock();
    addSlider('Wave Border Offset (In / Out)', Number(p.waveOffset ?? 0), -40, 40, 1, 'px', (v) => { p.waveOffset = v; waveTestUntil = Date.now() + 2000; });
    addSlider('Wave Sensitivity (Soft Voice)', Number(p.waveSensitivity ?? 1.8), 0.5, 4.5, 0.1, 'x', (v) => { p.waveSensitivity = v; });
    addField('Avatar Initials (Cam Off)', `<input type="text" maxlength="3" value="${escapeHtml(p.avatarText || 'RC')}" />`).addEventListener('input', (e) => { p.avatarText = e.target.value; saveState(); });
    const avBtn = document.createElement('label');
    avBtn.className = 'btn btn-xs btn-ghost file-btn full';
    avBtn.innerHTML = 'Upload Profile Logo (Cam Off)<input type="file" accept="image/*" hidden />';
    avBtn.querySelector('input').addEventListener('change', (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      if (f.size > 1_000_000) return showToast('Avatar image must be under 1 MB.', 'warn');
      const r = new FileReader();
      r.onload = () => { p.avatarSrc = String(r.result); saveState(); showToast('Profile logo updated!', 'ok'); };
      r.readAsDataURL(f);
    });
    dyn.appendChild(avBtn);
    addChromaBlock('Green Screen (Remove BG)');
    addEnhanceBlock();
  } else if (s.type === 'video') {
    addSection('Video File (Upload or Library)');
    const upVidBtn = document.createElement('label');
    upVidBtn.className = 'btn btn-xs btn-primary file-btn full';
    upVidBtn.style.marginBottom = '6px';
    upVidBtn.innerHTML = 'Upload Video (.mp4 / .webm)<input type="file" accept="video/*" hidden />';
    upVidBtn.querySelector('input').addEventListener('change', async (e) => {
      const f = e.target.files?.[0]; e.target.value = '';
      if (!f) return;
      try {
        const entry = await saveVideoBlob(f, f.name, 'video');
        p.videoId = entry.id;
        s.name = entry.name.slice(0, 28);
        videoLoadingSet.delete(entry.id);
        const old = videoPlayerCache.get(entry.id);
        if (old) { try { old.pause(); } catch (_) {} old.remove(); videoPlayerCache.delete(entry.id); }
        getVideoPlayer(s);
        saveState(); renderSources(); renderInspector(); renderVideoLibrary();
        showToast(`Loaded video "${entry.name}"!`, 'ok');
      } catch (err) {
        showToast(`Video upload failed: ${err.message}`, 'err');
      }
    });
    dyn.appendChild(upVidBtn);
    const libVidSel = addSelect('Choose from Library', p.videoId || '', [['', '— Select saved video —']], (v) => {
      p.videoId = v;
      if (v) {
        videoLoadingSet.delete(v);
        getVideoPlayer(s);
      }
      saveState();
    });
    listVideoEntries().then((items) => {
      const vids = items.filter((it) => (it.kind || 'video') === 'video' || (it.type || '').startsWith('video/'));
      libVidSel.innerHTML = ['<option value="">— Select saved video —</option>']
        .concat(vids.map((it) => `<option value="${escapeHtml(it.id)}" ${it.id === p.videoId ? 'selected' : ''}>${escapeHtml(it.name)}</option>`))
        .join('');
    }).catch(() => {});

    addSection('Playback Controls');
    const ctrl = document.createElement('div');
    ctrl.className = 'row-gap wrap mt-sm';
    ctrl.style.marginBottom = '8px';
    ctrl.innerHTML = `<button class="btn btn-xs btn-primary" id="vidPlayPauseBtn">Play / Pause</button><button class="btn btn-xs btn-ghost" id="vidRestartBtn">Restart</button><button class="btn btn-xs btn-ghost" id="vidMuteBtn">${p.muted !== false ? 'Unmute' : 'Mute'}</button>`;
    dyn.appendChild(ctrl);
    ctrl.querySelector('#vidPlayPauseBtn').addEventListener('click', () => { const v = videoPlayerCache.get(p.videoId); if (!v) return; if (v.paused) v.play().catch(() => {}); else v.pause(); });
    ctrl.querySelector('#vidRestartBtn').addEventListener('click', () => { const v = videoPlayerCache.get(p.videoId); if (v) { v.currentTime = 0; v.play().catch(() => {}); } });
    ctrl.querySelector('#vidMuteBtn').addEventListener('click', (e) => { p.muted = p.muted === false ? true : false; const v = videoPlayerCache.get(p.videoId); if (v) v.muted = p.muted; e.target.textContent = p.muted ? 'Unmute' : 'Mute'; saveState(); });
    addCheck('Loop Video', p.loop !== false, (v) => { p.loop = v; const el = videoPlayerCache.get(p.videoId); if (el) el.loop = v; });
    addCheck('Hide When Ended (non-loop)', p.hideOnEnd !== false, (v) => { p.hideOnEnd = v; });
    addSlider('Volume %', Number(p.volume ?? 100), 0, 100, 1, '%', (v) => { p.volume = v; const el = videoPlayerCache.get(p.videoId); if (el) el.volume = v / 100; });
    addSlider('Playback Speed', Number(p.playbackRate) || 1, 0.25, 2, 0.25, 'x', (v) => { p.playbackRate = v; const el = videoPlayerCache.get(p.videoId); if (el) el.playbackRate = v; });
    addSelect('Scale Mode', p.fit || 'cover', [['cover', 'Cover (Fill)'], ['contain', 'Contain (Fit)']], (v) => { p.fit = v; });
    addSelect('Frame Shape', p.shape || 'rect', shapeOptions, (v) => { p.shape = v; });
    addSlider('Border Width', Number(p.borderWidth) || 0, 0, 20, 1, 'px', (v) => { p.borderWidth = v; });
    addColor('Border Color', p.borderColor || '#6366f1', (v) => { p.borderColor = v; });
    addChromaBlock('Green Screen (Remove BG)');
  } else if (s.type === 'image') {
    addSection('Image / GIF (Upload or Library)');
    const upImgBtn = document.createElement('label');
    upImgBtn.className = 'btn btn-xs btn-primary file-btn full';
    upImgBtn.style.marginBottom = '6px';
    upImgBtn.innerHTML = 'Upload Photo / GIF<input type="file" accept="image/*" hidden />';
    upImgBtn.querySelector('input').addEventListener('change', async (e) => {
      const f = e.target.files?.[0]; e.target.value = '';
      if (!f) return;
      try {
        const entry = await saveVideoBlob(f, f.name);
        p.mediaId = entry.id;
        p.src = URL.createObjectURL(f);
        s.name = entry.name.slice(0, 28);
        saveState(); renderSources(); renderInspector(); renderVideoLibrary();
        showToast(`Loaded "${entry.name}"!`, 'ok');
      } catch (err) {
        showToast(`Image upload failed: ${err.message}`, 'err');
      }
    });
    dyn.appendChild(upImgBtn);
    const libImgSel = addSelect('Choose from Library', p.mediaId || '', [['', '— Select saved photo/GIF —']], async (v) => {
      p.mediaId = v;
      if (v) {
        const blob = await getVideoBlob(v);
        if (blob) p.src = URL.createObjectURL(blob);
      }
      saveState();
    });
    listVideoEntries().then((items) => {
      const imgs = items.filter((it) => ['photo', 'gif'].includes(it.kind) || (it.type || '').startsWith('image/'));
      libImgSel.innerHTML = ['<option value="">— Select saved photo/GIF —</option>']
        .concat(imgs.map((it) => `<option value="${escapeHtml(it.id)}" ${it.id === p.mediaId ? 'selected' : ''}>${escapeHtml(it.name)}</option>`))
        .join('');
    }).catch(() => {});
    addField('Image URL', `<input type="url" value="${escapeHtml((p.src || '').startsWith('data:') || (p.src || '').startsWith('blob:') ? '' : (p.src || ''))}" placeholder="https://.../logo.png" />`).addEventListener('change', (e) => {
      if (!e.target.value || isSafeHttpUrl(e.target.value)) { p.src = e.target.value; saveState(); }
    });
    addSelect('Scale Mode', p.fit || 'stretch', [['stretch', 'Stretch'], ['cover', 'Cover (Crop)'], ['contain', 'Contain (Fit)']], (v) => { p.fit = v; });
    addSelect('Frame Shape', p.shape || 'rect', shapeOptions, (v) => { p.shape = v; });
    addSlider('Border Width', Number(p.borderWidth) || 0, 0, 20, 1, 'px', (v) => { p.borderWidth = v; });
    addColor('Border Color', p.borderColor || '#6366f1', (v) => { p.borderColor = v; });
    addCheck('Drop Shadow', !!p.shadow, (v) => { p.shadow = v; });
    addChromaBlock('Remove BG Color (Chroma)');
  } else if (s.type === 'screen') {
    addSection('Screen Frame');
    addSelect('Scale Mode', p.fit || 'contain', [['contain', 'Contain (Fit — Crisp)'], ['cover', 'Cover (Fill / Crop)']], (v) => { p.fit = v; });
    addSelect('Frame Shape', p.shape || 'rect', shapeOptions, (v) => { p.shape = v; });
    addSlider('Border Width', Number(p.borderWidth) || 0, 0, 20, 1, 'px', (v) => { p.borderWidth = v; });
    addColor('Border Color', p.borderColor || '#6366f1', (v) => { p.borderColor = v; });
    addChromaBlock('Remove BG Color (Chroma)');
    addEnhanceBlock();
  } else if (s.type === 'widget') {
    addSection('Browser Widget (URL or Local HTML)');
    mountLocalHtmlButtons(dyn, p, s);
    addField('Widget URL (https:// or file://)', `<input type="text" value="${escapeHtml(p.url || '')}" placeholder="https://... or file:///C:/overlay.html" />`).addEventListener('change', (e) => {
      const val = e.target.value.trim();
      if (/^file:\/\//i.test(val)) {
        p.url = val; saveState();
        showToast('Browsers block file:// on HTTPS — click Load HTML / Files or Load Folder above!', 'warn');
      } else if (!val || isSafeHttpUrl(val)) {
        p.url = val; delete p.localHtmlId; saveState();
        showToast(val ? 'Widget URL updated!' : 'URL cleared.', 'ok');
      } else {
        showToast('Use https://, http://, Load HTML / Files, or Load Folder.', 'warn');
      }
    });
    const openBtn = document.createElement('button');
    openBtn.type = 'button'; openBtn.className = 'btn btn-xs btn-ghost full';
    openBtn.textContent = 'Open URL in New Tab';
    openBtn.addEventListener('click', () => { if (p.url && isSafeHttpUrl(p.url)) window.open(p.url, '_blank', 'noopener,noreferrer'); else showToast('Only http/https URLs can open in a new tab.', 'info'); });
    dyn.appendChild(openBtn);
    addZoomControl('Zoom % (Smooth 1% Step)', Number(p.zoom ?? 100), (v) => { p.zoom = v; });
    addSelect('Frame Shape', p.shape || 'rounded', shapeOptions, (v) => { p.shape = v; });
    addSlider('Border Width', Number(p.borderWidth) || 2, 1, 16, 1, 'px', (v) => { p.borderWidth = v; });
    addColor('Frame / Accent Color', p.accent || '#6366f1', (v) => { p.accent = v; });
    addField('Custom CSS', `<input type="text" value="${escapeHtml(p.css || '')}" />`).addEventListener('input', (e) => { p.css = e.target.value; saveState(); });
  } else if (s.type === 'clock') {
    addSection('Live Clock / Date');
    addCheck('24-Hour Format', !!p.format24, (v) => { p.format24 = v; });
    addCheck('Show Seconds', p.showSeconds !== false, (v) => { p.showSeconds = v; });
    addCheck('Show Date', p.showDate !== false, (v) => { p.showDate = v; });
    addSelect('Style', p.style || 'neon', [['neon', 'Neon Box'], ['pill', 'Pill'], ['minimal', 'Minimal Text']], (v) => { p.style = v; });
    addColor('Text Color', p.color || '#f8fafc', (v) => { p.color = v; });
    addColor('Accent Color', p.accent || '#38bdf8', (v) => { p.accent = v; });
  } else if (s.type === 'slideshow') {
    addSection('Image Slideshow');
    const up = document.createElement('label');
    up.className = 'btn btn-xs btn-primary file-btn full';
    up.innerHTML = 'Add Photos / GIFs<input type="file" accept="image/*" multiple hidden />';
    up.querySelector('input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!Array.isArray(p.slides)) p.slides = [];
      for (const f of files) {
        try {
          const entry = await saveVideoBlob(f, f.name);
          p.slides.push(URL.createObjectURL(f));
          if (!Array.isArray(p.slideIds)) p.slideIds = [];
          p.slideIds.push(entry.id);
        } catch (_) {}
      }
      saveState(); renderInspector(); showToast(`Added ${files.length} slide(s)!`, 'ok');
    });
    dyn.appendChild(up);
    const clr = document.createElement('button');
    clr.type = 'button'; clr.className = 'btn btn-xs btn-ghost full'; clr.style.marginTop = '4px';
    clr.textContent = `Clear Slides (${(p.slides || []).length})`;
    clr.addEventListener('click', () => { p.slides = []; p.slideIds = []; saveState(); renderInspector(); });
    dyn.appendChild(clr);
    addSlider('Slide Interval', Number(p.intervalSec) || 4, 2, 30, 1, 's', (v) => { p.intervalSec = v; });
    addSelect('Scale Mode', p.fit || 'cover', [['cover', 'Cover'], ['contain', 'Contain']], (v) => { p.fit = v; });
    addSlider('Corner Radius', Number(p.borderRadius) || 12, 0, 48, 2, 'px', (v) => { p.borderRadius = v; });
  } else if (s.type === 'visualizer') {
    addSection('Audio Visualizer (10 Styles)');
    addSelect('Style', p.style || 'mirror_eq', [
      ['mirror_eq', 'Mirror EQ'],
      ['bars', 'Bottom Bars'],
      ['double_bars', 'Studio Bars + Peak Caps (New)'],
      ['circle', 'Radial Circle'],
      ['wave', 'Waveform Line'],
      ['ribbon_wave', 'Smooth Ribbon Wave (New)'],
      ['sym_wave', 'Butterfly Symmetric Wave (New)'],
      ['dot_matrix', 'LED Dot Matrix (New)'],
      ['orb_pulse', 'Neon Bass Orb Pulse (New)'],
      ['spiral_eq', 'Spinning Spiral Vortex (New)'],
    ], (v) => { p.style = v; });
    addSelect('Color Mode', p.colorMode || 'gradient', [['gradient', 'Dual Gradient'], ['single', 'Single Color'], ['rainbow', 'Rainbow Cycle']], (v) => { p.colorMode = v; });
    addColor('Color 1', p.color || '#38bdf8', (v) => { p.color = v; });
    addColor('Color 2', p.color2 || '#a855f7', (v) => { p.color2 = v; });
    addSlider('Glow Blur', Number(p.glow ?? 10), 0, 36, 1, 'px', (v) => { p.glow = v; });
    addSlider('Bar Count', Number(p.barCount) || 28, 8, 32, 1, '', (v) => { p.barCount = v; });
    addSlider('Sensitivity', Number(p.sensitivity) || 2.0, 0.5, 4.5, 0.1, 'x', (v) => { p.sensitivity = v; });
  } else if (s.type === 'blurbox') {
    addSection('Privacy Blur Shield');
    addSelect('Shield Mode', p.mode || 'pixel', [['pixel', 'Pixelate (Real-time)'], ['frosted', 'Frosted Dark Cover']], (v) => { p.mode = v; });
    addSlider('Strength', Number(p.strength) || 14, 4, 36, 1, '', (v) => { p.strength = v; });
    addCheck('Show Label', !!p.showLabel, (v) => { p.showLabel = v; });
    addField('Label Text', `<input type="text" value="${escapeHtml(p.label || 'HIDDEN')}" />`).addEventListener('input', (e) => { p.label = e.target.value; saveState(); });
  } else if (s.type === 'badge') {
    addSection('Social Follow Badge');
    addSelect('Platform', p.platform || 'youtube', [['youtube', 'YouTube'], ['tiktok', 'TikTok'], ['instagram', 'Instagram'], ['twitch', 'Twitch'], ['discord', 'Discord'], ['facebook', 'Facebook'], ['x', 'X / Twitter']], (v) => { p.platform = v; });
    addField('Handle / Text', `<input type="text" value="${escapeHtml(p.handle || '@yourchannel')}" />`).addEventListener('input', (e) => { p.handle = e.target.value; saveState(); });
    addColor('Accent Color', p.accent || '#ef4444', (v) => { p.accent = v; });
    addCheck('Subtle Pulse', p.pulse !== false, (v) => { p.pulse = v; });
  } else if (s.type === 'livepill') {
    addSection('LIVE Indicator Pill');
    addField('Label', `<input type="text" value="${escapeHtml(p.label || 'LIVE')}" />`).addEventListener('input', (e) => { p.label = e.target.value; saveState(); });
    addCheck('Show Live Timer', p.showTimer !== false, (v) => { p.showTimer = v; });
    addColor('Dot / Border Color', p.color || '#ef4444', (v) => { p.color = v; });
  } else if (s.type === 'progress') {
    addSection('Progress / Loading Bar');
    addField('Label', `<input type="text" value="${escapeHtml(p.label || 'Starting Soon...')}" />`).addEventListener('input', (e) => { p.label = e.target.value; saveState(); });
    addCheck('Infinite Loop Animation', p.looping !== false, (v) => { p.looping = v; });
    addSlider('Percent', Number(p.percent) || 65, 0, 100, 1, '%', (v) => { p.percent = v; });
    addColor('Color 1', p.color || '#6366f1', (v) => { p.color = v; });
    addColor('Color 2', p.color2 || '#38bdf8', (v) => { p.color2 = v; });
  } else if (s.type === 'codebox') {
    addSection('Code / Terminal Card');
    addField('Window Title', `<input type="text" value="${escapeHtml(p.title || 'terminal.sh')}" />`).addEventListener('input', (e) => { p.title = e.target.value; saveState(); });
    const ta = document.createElement('textarea');
    ta.rows = 4; ta.value = p.code || '';
    ta.style.cssText = 'width:100%;font-family:monospace;font-size:0.72rem;background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:6px;margin-bottom:6px;';
    ta.addEventListener('input', (e) => { p.code = e.target.value; saveState(); });
    dyn.appendChild(ta);
    addSlider('Font Size', Number(p.fontSize) || 18, 12, 34, 1, 'px', (v) => { p.fontSize = v; });
    addColor('Command Color', p.accent || '#22c55e', (v) => { p.accent = v; });
  } else if (s.type === 'stopwatch') {
    addSection('Stopwatch (Count-Up)');
    const row = document.createElement('div');
    row.className = 'row-gap'; row.style.marginBottom = '8px';
    row.innerHTML = `<button type="button" class="btn btn-xs btn-primary" id="swTogBtn" style="flex:1;">Start / Pause</button><button type="button" class="btn btn-xs btn-ghost" id="swRstBtn" style="flex:1;">Reset</button>`;
    row.querySelector('#swTogBtn').addEventListener('click', () => { const r = window.RelayCastExtraSources?.toggleSw(s.id); showToast(r ? 'Stopwatch running!' : 'Stopwatch paused.', 'info'); });
    row.querySelector('#swRstBtn').addEventListener('click', () => { window.RelayCastExtraSources?.resetSw(s.id); showToast('Stopwatch reset.', 'info'); });
    dyn.appendChild(row);
    addField('Label', `<input type="text" value="${escapeHtml(p.label || 'ELAPSED')}" />`).addEventListener('input', (e) => { p.label = e.target.value; saveState(); });
    addColor('Accent Color', p.accent || '#a855f7', (v) => { p.accent = v; });
  } else if (s.type === 'shape') {
    addSection('Shape / Arrow / Ring');
    addSelect('Shape', p.shapeType || 'arrow', [['arrow', 'Callout Arrow'], ['rect', 'Rounded Box'], ['circle', 'Circle / Oval'], ['ring', 'Highlight Ring'], ['pill', 'Pill']], (v) => { p.shapeType = v; });
    addColor('Fill Color', p.fillColor || '#6366f1', (v) => { p.fillColor = v; });
    addSlider('Fill Opacity', Number(p.fillOpacity ?? 25), 0, 100, 5, '%', (v) => { p.fillOpacity = v; });
    addColor('Stroke Color', p.strokeColor || '#38bdf8', (v) => { p.strokeColor = v; });
    addSlider('Stroke Width', Number(p.strokeWidth) || 5, 1, 20, 1, 'px', (v) => { p.strokeWidth = v; });
  } else if (s.type === 'qr') {
    addSection('Draggable QR Code');
    addField('URL / Text', `<input type="url" value="${escapeHtml(p.url || 'https://youtube.com')}" />`).addEventListener('input', (e) => { p.url = e.target.value.trim(); saveState(); });
    addField('Label', `<input type="text" value="${escapeHtml(p.label || 'Scan to Follow')}" />`).addEventListener('input', (e) => { p.label = e.target.value; saveState(); });
  } else if (s.type === 'guest') {
    addSection('Guest Camera (WebRTC)');
    addField('Label', `<input type="text" value="${escapeHtml(p.label || 'GUEST')}" />`).addEventListener('input', (e) => { p.label = e.target.value; saveState(); });
    addSelect('Frame Shape', p.shape || 'rounded', shapeOptions, (v) => { p.shape = v; });
    addColor('Border Color', p.borderColor || '#22c55e', (v) => { p.borderColor = v; });
    addSlider('Border Width', Number(p.borderWidth) || 3, 0, 16, 1, 'px', (v) => { p.borderWidth = v; });
  } else if (s.type === 'website') {
    addSection('Website URL or Local HTML Folder');
    mountLocalHtmlButtons(dyn, p, s, false);
    addField('URL (https:// or file://)', `<input type="text" value="${escapeHtml(p.url || '')}" placeholder="https://example.com or file:///C:/overlay.html" />`).addEventListener('change', (e) => {
      const val = e.target.value.trim();
      if (/^file:\/\//i.test(val)) {
        p.url = val; saveState();
        showToast('Browsers block file:// on HTTPS — click Load HTML / Files or Load Folder above!', 'warn');
      } else if (!val || isSafeHttpUrl(val)) {
        p.url = val; delete p.localHtmlId; saveState();
        showToast(val ? 'Website URL updated!' : 'URL cleared.', 'ok');
      } else {
        showToast('Use https://, http://, Load HTML / Files, or Load Folder.', 'warn');
      }
    });
    const wRow = document.createElement('div');
    wRow.className = 'row-gap'; wRow.style.marginBottom = '6px';
    wRow.innerHTML = `<button type="button" class="btn btn-xs btn-ghost" id="webOpenBtn" style="flex:1;">Open Tab</button><button type="button" class="btn btn-xs btn-ghost" id="webReloadBtn" style="flex:1;">Reload</button>`;
    wRow.querySelector('#webOpenBtn').addEventListener('click', () => {
      if (p.url && isSafeHttpUrl(p.url)) window.open(p.url, '_blank', 'noopener,noreferrer');
      else showToast('Enter a valid https:// URL first (or use Load HTML / Files / Load Folder).', 'warn');
    });
    wRow.querySelector('#webReloadBtn').addEventListener('click', () => {
      const entry = websiteFrameEls.get(s.id);
      if (!entry) return;
      if (p.localHtmlId && localHtmlCache.has(p.localHtmlId)) {
        entry.bundle = localHtmlCache.get(p.localHtmlId);
        entry.frame.src = `sandbox.html?v=20261231bm&r=${Date.now()}`;
        showToast('Reloaded local HTML bundle!', 'info');
      } else if (p.url && isSafeHttpUrl(p.url)) {
        entry.frame.src = p.url;
        showToast('Reloaded website!', 'info');
      }
    });
    dyn.appendChild(wRow);
    addCheck('Interactive Mode (Click Website)', !!p.interactive, (v) => { p.interactive = v; });
    addZoomControl('Zoom % (Smooth 1% Step)', Number(p.zoom ?? 100), (v) => { p.zoom = v; });
    addSelect('Frame Shape', p.shape || 'rounded', shapeOptions, (v) => { p.shape = v; });
    addSlider('Border Width', Number(p.borderWidth ?? 2), 0, 16, 1, 'px', (v) => { p.borderWidth = v; });
    addColor('Border Color', p.borderColor || '#38bdf8', (v) => { p.borderColor = v; });

    addSection('Background Removal');
    addSelect('BG Blend Mode', p.blendBg || 'normal', [['normal', 'Normal'], ['screen', 'Remove Black BG (Screen)'], ['multiply', 'Remove White BG (Multiply)']], (v) => { p.blendBg = v; });
    addChromaBlock('Enable BG Color Remove (Chroma)');
  } else if (s.type === 'mic') {
    addSection('Microphone (Audio Only)');
    const mRow = document.createElement('div');
    mRow.className = 'row-gap'; mRow.style.marginBottom = '6px';
    const isOn = hasActiveMic();
    mRow.innerHTML = `<button type="button" class="btn btn-xs ${isOn ? 'btn-danger-ghost' : 'btn-primary'}" id="srcMicStartBtn" style="flex:1;">${isOn ? 'Stop Mic' : 'Start Mic'}</button><button type="button" class="btn btn-xs btn-ghost" id="srcMicMuteBtn" style="flex:1;">${appState.audio.micMuted ? 'Unmute' : 'Mute'}</button>`;
    mRow.querySelector('#srcMicStartBtn').addEventListener('click', async () => { await toggleMicCapture(false); renderInspector(); });
    mRow.querySelector('#srcMicMuteBtn').addEventListener('click', () => { appState.audio.micMuted = !appState.audio.micMuted; applyAudioUi(); saveState(); renderInspector(); });
    dyn.appendChild(mRow);
    const devSel = addSelect('Input Device', appState.audio.micDeviceId || '', [['', 'Default Microphone']], async (v) => {
      appState.audio.micDeviceId = v;
      if ($('micDeviceSelect')) $('micDeviceSelect').value = v;
      saveState();
      if (hasActiveMic()) await toggleMicCapture(true);
    });
    if (navigator.mediaDevices?.enumerateDevices) {
      navigator.mediaDevices.enumerateDevices().then((devs) => {
        const mics = devs.filter((d) => d.kind === 'audioinput');
        devSel.innerHTML = ['<option value="">Default Microphone</option>']
          .concat(mics.map((m, i) => `<option value="${escapeHtml(m.deviceId)}" ${m.deviceId === appState.audio.micDeviceId ? 'selected' : ''}>${escapeHtml(m.label || `Microphone ${i + 1}`)}</option>`))
          .join('');
      }).catch(() => {});
    }
    addSlider('Mic Volume %', Number(appState.audio.micVol ?? 100), 0, 150, 1, '%', (v) => { appState.audio.micVol = v; applyAudioUi(); });
    addCheck('Remove BG Noise & Hum', appState.audio.noiseClean !== false, (v) => { appState.audio.noiseClean = v; if ($('noiseCleanToggle')) $('noiseCleanToggle').checked = v; applyVoiceFilterParams(); });

    addSection('On-Canvas Mic Visual & Icon');
    addCheck('Show Visual Badge on Canvas', p.showVisual !== false, (v) => { p.showVisual = v; });
    addCheck('Show Status Label', p.showLabel !== false, (v) => { p.showLabel = v; });
    addCheck('Show Icon Circle BG', p.showIconBg !== false, (v) => { p.showIconBg = v; });
    addSelect('Mic Icon Style', p.micIcon || 'classic', [
      ['classic', 'Classic Studio Mic'],
      ['condenser', 'Condenser Broadcast Mic'],
      ['podcast', 'Podcast Boom Mic'],
      ['headset', 'Gaming Headset'],
      ['wave', 'Live Voice Waveform'],
      ['speaker', 'Speaker / Audio Pulse'],
      ['radio', 'Broadcast Radio Tower'],
      ['music', 'Music Note'],
      ['custom', 'Custom Short Text'],
      ['image', 'Uploaded Image / Logo'],
    ], (v) => { p.micIcon = v; saveState(); renderInspector(); });
    if (p.micIcon === 'custom') {
      addField('Icon Short Text (1-3 chars)', `<input type="text" maxlength="3" value="${escapeHtml(p.micIconText || 'MIC')}" />`).addEventListener('input', (e) => { p.micIconText = e.target.value; saveState(); });
    }
    const micPhotoRow = document.createElement('div');
    micPhotoRow.className = 'row-gap';
    micPhotoRow.style.marginBottom = '6px';
    const micUpLbl = document.createElement('label');
    micUpLbl.className = 'btn btn-xs btn-primary file-btn';
    micUpLbl.style.flex = '1';
    micUpLbl.innerHTML = `${p.micIconSrc ? 'Change Mic Photo' : 'Upload Mic Photo'}<input type="file" accept="image/*" hidden />`;
    micUpLbl.querySelector('input').addEventListener('change', (e) => {
      const f = e.target.files?.[0]; e.target.value = '';
      if (!f) return;
      if (f.size > 3_000_000) return showToast('Mic photo must be under 3 MB.', 'warn');
      const r = new FileReader();
      r.onload = () => {
        p.micIcon = 'image';
        p.micIconSrc = String(r.result);
        saveState(); renderInspector();
        showToast('Custom mic photo applied!', 'ok');
      };
      r.readAsDataURL(f);
    });
    micPhotoRow.appendChild(micUpLbl);
    if (p.micIconSrc) {
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn btn-xs btn-danger-ghost';
      rmBtn.textContent = 'Remove';
      rmBtn.addEventListener('click', () => {
        delete p.micIconSrc;
        if (p.micIcon === 'image') p.micIcon = 'classic';
        saveState(); renderInspector();
        showToast('Mic photo removed.', 'info');
      });
      micPhotoRow.appendChild(rmBtn);
    }
    dyn.appendChild(micPhotoRow);
    addField('Custom Label', `<input type="text" maxlength="16" value="${escapeHtml(p.avatarText || 'MIC LIVE')}" />`).addEventListener('input', (e) => { p.avatarText = e.target.value; saveState(); });
    addSelect('Frame Shape', p.shape || 'rounded', shapeOptions, (v) => { p.shape = v; });
    const micSqBtn = document.createElement('button');
    micSqBtn.type = 'button'; micSqBtn.className = 'btn btn-xs btn-ghost full'; micSqBtn.style.marginBottom = '6px';
    micSqBtn.textContent = 'Make Square (1:1 for Circle / Hex)';
    micSqBtn.addEventListener('click', () => {
      const sz = Math.round(Math.min(s.w, s.h));
      s.x = Math.round(s.x + (s.w - sz) / 2);
      s.y = Math.round(s.y + (s.h - sz) / 2);
      s.w = sz; s.h = sz;
      saveState(); renderInspector();
    });
    dyn.appendChild(micSqBtn);
    addColor('Active / Wave Color', p.borderColor || '#22c55e', (v) => { p.borderColor = v; });
    addSlider('Border Width', Number(p.borderWidth ?? 2), 0, 16, 1, 'px', (v) => { p.borderWidth = v; });
    addSelect('Voice Wave (Speaks Only)', p.waveStyle || 'radial_eq', [
      ...(window.RelayCastWaves?.EXTRA_WAVE_OPTIONS || []),
      ['inward_bars', 'Inward Border Bars'],
      ['spin_neon', 'Spinning Dual Neon'],
      ['radial_eq', 'Spinning Radial EQ'],
      ['vinyl_ring', 'Spinning Rainbow Halo'],
      ['liquid_blob', 'Liquid Morph Wave'],
      ['radar_sweep', 'Radar Sonar Sweep'],
      ['orbital', 'Orbital Satellites'],
      ['soundwave', 'Oscilloscope Wave'],
      ['bars', 'Equalizer Bars'],
      ['rainbow', 'RGB Rainbow Border'],
      ['brackets', 'Cyber Corner Brackets'],
      ['ring', 'Glowing Ring Wave'],
      ['off', 'Off'],
    ], (v) => { p.waveStyle = v; waveTestUntil = Date.now() + 2500; });
    const testMicWaveBtn = document.createElement('button');
    testMicWaveBtn.type = 'button'; testMicWaveBtn.className = 'btn btn-xs btn-primary full'; testMicWaveBtn.style.marginBottom = '6px';
    testMicWaveBtn.textContent = 'Test Wave Animation (3s)';
    testMicWaveBtn.addEventListener('click', () => { waveTestUntil = Date.now() + 3000; showToast('Testing mic voice wave...', 'info'); });
    dyn.appendChild(testMicWaveBtn);
    addWaveColorBlock();
    addSlider('Wave Border Offset (In / Out)', Number(p.waveOffset ?? 0), -40, 40, 1, 'px', (v) => { p.waveOffset = v; waveTestUntil = Date.now() + 2000; });
    addSlider('Wave Sensitivity (Soft Voice)', Number(p.waveSensitivity ?? 1.8), 0.5, 4.5, 0.1, 'x', (v) => { p.waveSensitivity = v; });
  }

  // UNIVERSAL SOURCE TOOLS (Align, Copy/Paste Style, Group, Blend Mode, Shadow/Glow, Entrance Anim)
  addSection('Align & Layer Effects');
  const alignRow = document.createElement('div');
  alignRow.className = 'align-bar';
  [['L','left'],['C','ch'],['R','right'],['T','top'],['M','cv'],['B','bottom'],['Fit','fit']].forEach(([lbl, cmd]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-xs btn-ghost'; b.textContent = lbl;
    b.addEventListener('click', () => {
      if (cmd === 'left') s.x = 0;
      else if (cmd === 'ch') s.x = Math.round((BASE_W - s.w) / 2);
      else if (cmd === 'right') s.x = BASE_W - s.w;
      else if (cmd === 'top') s.y = 0;
      else if (cmd === 'cv') s.y = Math.round((BASE_H - s.h) / 2);
      else if (cmd === 'bottom') s.y = BASE_H - s.h;
      else if (cmd === 'fit') { s.x = 0; s.y = 0; s.w = BASE_W; s.h = BASE_H; }
      syncInspectorCoords(s); saveState();
    });
    alignRow.appendChild(b);
  });
  dyn.appendChild(alignRow);
  const cpRow = document.createElement('div');
  cpRow.className = 'row-gap'; cpRow.style.marginBottom = '6px';
  cpRow.innerHTML = `<button type="button" class="btn btn-xs btn-ghost" id="cpStyleBtn" style="flex:1;">Copy Style</button><button type="button" class="btn btn-xs btn-ghost" id="psStyleBtn" style="flex:1;">Paste Style</button>`;
  cpRow.querySelector('#cpStyleBtn').addEventListener('click', () => {
    copiedSourceStyle = { opacity: s.opacity, rotation: s.rotation, blendMode: s.blendMode, shadowBlur: s.shadowBlur, shadowColor: s.shadowColor, anim: s.anim, borderWidth: p.borderWidth, borderColor: p.borderColor, shape: p.shape };
    showToast('Style copied!', 'ok');
  });
  cpRow.querySelector('#psStyleBtn').addEventListener('click', () => {
    if (!copiedSourceStyle) return showToast('Copy a style first.', 'warn');
    Object.assign(s, { opacity: copiedSourceStyle.opacity ?? 100, rotation: copiedSourceStyle.rotation ?? 0, blendMode: copiedSourceStyle.blendMode || 'source-over', shadowBlur: copiedSourceStyle.shadowBlur ?? 0, shadowColor: copiedSourceStyle.shadowColor || '#000000', anim: copiedSourceStyle.anim || 'none' });
    if (copiedSourceStyle.borderWidth != null) p.borderWidth = copiedSourceStyle.borderWidth;
    if (copiedSourceStyle.borderColor) p.borderColor = copiedSourceStyle.borderColor;
    if (copiedSourceStyle.shape) p.shape = copiedSourceStyle.shape;
    saveState(); renderInspector(); showToast('Style pasted!', 'ok');
  });
  dyn.appendChild(cpRow);
  addField('Group / Folder Tag', `<input type="text" maxlength="20" value="${escapeHtml(s.group || '')}" placeholder="e.g. Overlays" />`).addEventListener('input', (e) => { s.group = e.target.value.trim(); saveState(); renderSources(); });
  addSelect('Blend Mode', s.blendMode || 'source-over', [['source-over', 'Normal'], ['screen', 'Screen (Black BG)'], ['multiply', 'Multiply'], ['overlay', 'Overlay'], ['lighten', 'Lighten']], (v) => { s.blendMode = v; });
  addSlider('Shadow / Glow Blur', Number(s.shadowBlur) || 0, 0, 48, 2, 'px', (v) => { s.shadowBlur = v; });
  addColor('Shadow / Glow Color', s.shadowColor || '#000000', (v) => { s.shadowColor = v; });
  addSelect('Entrance Animation', s.anim || 'none', [['none', 'None'], ['fade', 'Fade In'], ['pop', 'Pop / Bounce'], ['slide_up', 'Slide Up'], ['zoom', 'Zoom In']], (v) => { s.anim = v; sourceAnimStart.set(s.id, Date.now()); });

  if (['camera', 'screen', 'video', 'image'].includes(s.type)) {
    addSection('Color Filters & Mirror');
    addCheck('Mirror / Flip Horizontal', !!p.flipH, (v) => { p.flipH = v; });
    addSlider('Brightness', Number(p.brightness ?? 100), 20, 220, 5, '%', (v) => { p.brightness = v; });
    addSlider('Contrast', Number(p.contrast ?? 100), 20, 220, 5, '%', (v) => { p.contrast = v; });
    addSlider('Saturation', Number(p.saturate ?? 100), 0, 250, 5, '%', (v) => { p.saturate = v; });
    addSlider('Blur', Number(p.blur ?? 0), 0, 24, 1, 'px', (v) => { p.blur = v; });
  }
}

['propName', 'propX', 'propY', 'propW', 'propH', 'propOpacity', 'propRotation'].forEach((id) => {
  $(id).addEventListener('input', () => {
    const s = selectedSource();
    if (!s) return;
    if (id === 'propName') { s.name = $(id).value; renderSources(); }
    if (id === 'propX') s.x = Number($(id).value) || 0;
    if (id === 'propY') s.y = Number($(id).value) || 0;
    if (id === 'propW') s.w = Math.max(20, Number($(id).value) || 20);
    if (id === 'propH') s.h = Math.max(20, Number($(id).value) || 20);
    if (id === 'propOpacity') s.opacity = Math.max(0, Math.min(100, Number($(id).value)));
    if (id === 'propRotation') s.rotation = Number($(id).value) || 0;
    saveState();
  });
});

$('propCenterBtn').addEventListener('click', () => {
  const s = selectedSource(); if (!s) return;
  s.x = Math.round((BASE_W - s.w) / 2); s.y = Math.round((BASE_H - s.h) / 2);
  syncInspectorCoords(s); saveState();
});
$('propFullBtn').addEventListener('click', () => {
  const s = selectedSource(); if (!s) return;
  s.x = 0; s.y = 0; s.w = BASE_W; s.h = BASE_H;
  syncInspectorCoords(s); saveState();
});
$('resetSourceTransformBtn').addEventListener('click', () => {
  if (!selectedSource()) return showToast('Select a source first.', 'warn');
  $('propFullBtn').click();
});
$('propDeleteBtn').addEventListener('click', () => {
  const sc = activeScene();
  if (!sc || !selectedSourceId) return;
  sc.sources = sc.sources.filter((x) => x.id !== selectedSourceId);
  selectedSourceId = null;
  saveState(); renderSources(); renderInspector();
});

// Audio Mixer
function ensureAudioGraph() {
  if (!media.audioCtx) {
    media.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    media.audioDest = media.audioCtx.createMediaStreamDestination();
    media.analyser = media.audioCtx.createAnalyser();
    media.analyser.fftSize = 512;
    media.analyser.smoothingTimeConstant = 0.55;
    media.analyser.minDecibels = -85;
    media.analyser.maxDecibels = -18;
  }
}
function connectAudioTrack(stream, kind) {
  if (!stream.getAudioTracks().length) return;
  ensureAudioGraph();
  if (kind === 'mic') {
    if (media.micSourceNode) { try { media.micSourceNode.disconnect(); } catch (_) {} media.micSourceNode = null; }
    const src = media.audioCtx.createMediaStreamSource(stream);
    media.micSourceNode = src;

    // Studio voice cleanup chain: High-pass (kills rumble) -> 50/60Hz Notch (kills AC/charger hum) -> Presence EQ -> Low-pass (kills hiss) -> Compressor -> Noise Gate
    const highpass = media.audioCtx.createBiquadFilter();
    highpass.type = 'highpass';
    const hum50 = media.audioCtx.createBiquadFilter();
    hum50.type = 'notch'; hum50.frequency.value = 50; hum50.Q.value = 10;
    const hum60 = media.audioCtx.createBiquadFilter();
    hum60.type = 'notch'; hum60.frequency.value = 60; hum60.Q.value = 10;
    const presence = media.audioCtx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 3000;
    const lowpass = media.audioCtx.createBiquadFilter();
    lowpass.type = 'lowpass';
    const comp = media.audioCtx.createDynamicsCompressor();
    comp.threshold.value = -24; comp.knee.value = 18; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.16;

    const gain = media.audioCtx.createGain();
    gain.gain.value = appState.audio.micMuted ? 0 : appState.audio.micVol / 100;
    const gateGain = media.audioCtx.createGain();
    gateGain.gain.value = 1;

    media.micFilters = { highpass, hum50, hum60, presence, lowpass, comp, gateGain };
    media.micGain = gain;

    // Raw analyser reads mic before gate so gate knows when user starts talking!
    src.connect(media.analyser);
    src.connect(highpass);
    highpass.connect(hum50);
    hum50.connect(hum60);
    hum60.connect(presence);
    presence.connect(lowpass);
    lowpass.connect(comp);
    comp.connect(gateGain);
    gateGain.connect(gain);
    gain.connect(media.audioDest);

    applyNoiseFilterPreset();
    startAudioMeter();
  } else {
    const src = media.audioCtx.createMediaStreamSource(stream);
    const gain = media.audioCtx.createGain();
    gain.gain.value = appState.audio.screenMuted ? 0 : appState.audio.screenVol / 100;
    media.screenGain = gain;
    src.connect(gain); gain.connect(media.audioDest);
  }
  if (media.audioCtx.state === 'suspended') media.audioCtx.resume().catch(() => {});
}

function applyNoiseFilterPreset() {
  const f = media.micFilters;
  if (!f || !media.audioCtx) return;
  const on = appState.audio.noiseClean !== false;
  const preset = appState.audio.voicePreset || 'podcast';
  if (!on) {
    f.highpass.frequency.value = 10;
    if (f.hum50) f.hum50.Q.value = 0.001;
    if (f.hum60) f.hum60.Q.value = 0.001;
    f.presence.gain.value = 0;
    f.lowpass.frequency.value = 20000;
  } else if (preset === 'strong') {
    f.highpass.frequency.value = 185;
    if (f.hum50) f.hum50.Q.value = 10;
    if (f.hum60) f.hum60.Q.value = 10;
    f.presence.gain.value = 4.5;
    f.lowpass.frequency.value = 6400;
  } else if (preset === 'natural') {
    f.highpass.frequency.value = 85;
    if (f.hum50) f.hum50.Q.value = 8;
    if (f.hum60) f.hum60.Q.value = 8;
    f.presence.gain.value = 1.5;
    f.lowpass.frequency.value = 15000;
  } else {
    // podcast
    f.highpass.frequency.value = 120;
    if (f.hum50) f.hum50.Q.value = 10;
    if (f.hum60) f.hum60.Q.value = 10;
    f.presence.gain.value = 3;
    f.lowpass.frequency.value = 10500;
  }
}

// Live noise gate with independent RMS sampling (works even in background tabs!), hysteresis & hold time
let noiseGateOpen = false;
let noiseGateHoldUntil = 0;
let noiseGateStatus = 'bypass';
setInterval(() => {
  if (!media.micFilters?.gateGain || !media.audioCtx) {
    noiseGateStatus = 'bypass';
    return;
  }
  const gateGain = media.micFilters.gateGain;
  if (appState.audio.noiseClean === false || (appState.audio.noiseGate ?? 8) <= 0) {
    noiseGateOpen = true;
    noiseGateStatus = 'bypass';
    gateGain.gain.setTargetAtTime(1, media.audioCtx.currentTime, 0.04);
  } else {
    // Sample directly so gate never freezes when requestAnimationFrame pauses in background tabs
    const level = hasActiveMic() ? sampleMicLevel() : 0;
    const openThresh = (appState.audio.noiseGate ?? 8) / 100;
    const closeThresh = openThresh * 0.65;
    const now = Date.now();
    if (!hasActiveMic()) {
      noiseGateOpen = false;
    } else if (level >= openThresh) {
      noiseGateOpen = true;
      noiseGateHoldUntil = now + 220;
    } else if (noiseGateOpen && level < closeThresh && now >= noiseGateHoldUntil) {
      noiseGateOpen = false;
    }
    noiseGateStatus = noiseGateOpen ? 'open' : 'closed';
    gateGain.gain.setTargetAtTime(noiseGateOpen ? 1 : 0.002, media.audioCtx.currentTime, noiseGateOpen ? 0.01 : 0.13);
  }
  const pill = $('gateStatePill');
  if (pill) {
    pill.textContent = noiseGateStatus.toUpperCase();
    pill.style.color = noiseGateStatus === 'open' ? '#34d399' : noiseGateStatus === 'closed' ? '#fbbf24' : '#94a3b8';
  }
}, 40);

function startAudioMeter() {
  if (media.meterRunning || !media.analyser) return;
  media.meterRunning = true;
  const loop = () => {
    if (!hasActiveMic()) {
      media.meterRunning = false;
      $('audioMeterFill').style.width = '0%';
      const hb = $('hudMicBar');
      if (hb) hb.style.width = '0%';
      return;
    }
    const level = sampleMicLevel();
    const pct = appState.audio.micMuted ? 0 : Math.min(100, Math.round(level * 100));
    $('audioMeterFill').style.width = `${pct}%`;
    const hb = $('hudMicBar');
    if (hb) hb.style.width = `${pct}%`;
    requestAnimationFrame(loop);
  };
  loop();
}

async function refreshMicDevices() {
  const sel = $('micDeviceSelect');
  if (!sel || !navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const mics = devs.filter((d) => d.kind === 'audioinput');
    const prev = sel.value;
    sel.innerHTML = '<option value="">Default Microphone</option>';
    mics.forEach((m, i) => {
      const opt = document.createElement('option');
      opt.value = m.deviceId;
      opt.textContent = m.label || `Microphone ${i + 1}`;
      sel.appendChild(opt);
    });
    if (prev && mics.some((m) => m.deviceId === prev)) sel.value = prev;
  } catch (_) {}
}

async function toggleMicCapture(forceStart = false) {
  ensureAudioGraph();
  if (media.audioCtx.state === 'suspended') media.audioCtx.resume().catch(() => {});

  if (media.micStream && !forceStart) {
    media.micStream.getTracks().forEach((t) => t.stop());
    media.micStream = null;
    appState.audio.micWanted = false;
    saveState();
    updateLiveHud();
    showToast('Microphone stopped.', 'info');
    return;
  }
  if (media.micStream && forceStart) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast('Microphone requires HTTPS or localhost.', 'err');
    return;
  }
  try {
    const deviceId = $('micDeviceSelect')?.value || appState.audio.micDeviceId || '';
    const audioConstraint = deviceId
      ? { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      : { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint, video: false });
    media.micStream = stream;
    appState.audio.micMuted = false;
    appState.audio.micWanted = true;
    appState.audio.micDeviceId = deviceId;
    saveState();
    connectAudioTrack(stream, 'mic');
    await refreshMicDevices();
    applyAudioUi();
    updateLiveHud();
    if (!forceStart) showToast('Microphone active!', 'ok');
  } catch (err) {
    logEvent('error', 'Microphone', err.message);
    if (!forceStart) {
      showToast(err.name === 'NotAllowedError' ? 'Microphone permission denied. Allow mic in browser settings.' : `Mic error: ${err.message}`, 'err');
    } else {
      showToast('Click MIC to resume microphone after refresh.', 'warn');
    }
  }
}

$('startMicOnlyBtn').addEventListener('click', () => toggleMicCapture(false));
$('micDeviceSelect').addEventListener('change', async () => {
  appState.audio.micDeviceId = $('micDeviceSelect').value || '';
  saveState();
  if (media.micStream) {
    media.micStream.getTracks().forEach((t) => t.stop());
    media.micStream = null;
    await toggleMicCapture(true);
  }
});

// Background Music (BGM) Player with IndexedDB storage + Auto-Ducking + Web Audio SFX Soundboard
let bgmAudioEl = null;
let bgmGainNode = null;
let bgmMonitorGainNode = null;
let bgmPlayingId = null;
let bgmAutoStartTried = false;

function ensureBgmAudioNode() {
  ensureAudioGraph();
  if (!bgmAudioEl) {
    bgmAudioEl = document.createElement('audio');
    bgmAudioEl.crossOrigin = 'anonymous';
    bgmAudioEl.loop = appState.audio.bgmLoop !== false;
    const src = media.audioCtx.createMediaElementSource(bgmAudioEl);
    // Stream output gain -> live stream & local recording ONLY
    bgmGainNode = media.audioCtx.createGain();
    bgmGainNode.gain.value = (appState.audio.bgmVol ?? 45) / 100;
    src.connect(bgmGainNode);
    bgmGainNode.connect(media.audioDest);
    // Separate local monitor gain -> user speakers/headphones ONLY (default OFF!)
    bgmMonitorGainNode = media.audioCtx.createGain();
    bgmMonitorGainNode.gain.value = appState.audio.bgmMonitor ? (appState.audio.bgmMonitorVol ?? 35) / 100 : 0;
    src.connect(bgmMonitorGainNode);
    bgmMonitorGainNode.connect(media.audioCtx.destination);
  }
}

function syncBgmMonitorUi() {
  const on = !!appState.audio.bgmMonitor;
  const vol = appState.audio.bgmMonitorVol ?? 35;
  if ($('bgmMonitorCheck')) $('bgmMonitorCheck').checked = on;
  if ($('bgmMonitorSlider')) {
    $('bgmMonitorSlider').value = vol;
    $('bgmMonitorSlider').disabled = !on;
    $('bgmMonitorSlider').style.opacity = on ? '1' : '0.45';
  }
  if ($('bgmMonitorVal')) $('bgmMonitorVal').textContent = on ? `${vol}%` : 'OFF';
  if ($('bgmAutoStartCheck')) $('bgmAutoStartCheck').checked = !!appState.audio.bgmAutoStart;
}

async function startBgmTrackById(id, silent = false) {
  if (!id) return false;
  ensureBgmAudioNode();
  if (media.audioCtx.state === 'suspended') await media.audioCtx.resume().catch(() => {});
  if (bgmPlayingId !== id) {
    const blob = await getVideoBlob(id);
    if (!blob) {
      if (!silent) showToast('Audio file not found.', 'err');
      return false;
    }
    if (bgmAudioEl.dataset.objUrl) URL.revokeObjectURL(bgmAudioEl.dataset.objUrl);
    const url = URL.createObjectURL(blob);
    bgmAudioEl.src = url;
    bgmAudioEl.dataset.objUrl = url;
    bgmPlayingId = id;
  }
  appState.audio.bgmLastTrackId = id;
  saveState();
  bgmAudioEl.loop = appState.audio.bgmLoop !== false;
  try {
    await bgmAudioEl.play();
    renderBgmLibrary();
    if (!silent) showToast('Background music playing (stream output only unless Monitor is ON).', 'ok');
    return true;
  } catch (err) {
    if (!silent) showToast(`Play failed: ${err.message}`, 'err');
    return false;
  }
}

async function maybeAutoStartBgm() {
  if (!appState.audio.bgmAutoStart) return;
  if (bgmAudioEl && !bgmAudioEl.paused) return;
  try {
    const all = await listVideoEntries();
    const tracks = all.filter((x) => x.kind === 'audio' || ((x.type || '').startsWith('audio/') && x.kind !== 'sfx'));
    if (!tracks.length) return;
    const targetId = tracks.some((t) => t.id === appState.audio.bgmLastTrackId) ? appState.audio.bgmLastTrackId : tracks[0].id;
    await startBgmTrackById(targetId, true);
  } catch (_) {}
}

// Smoothly duck background music when speaking above gate (independent stream vs monitor gain)
setInterval(() => {
  if (!bgmGainNode || !media.audioCtx) return;
  const duck = appState.audio.ducking !== false && hasActiveMic() && smoothMicLevel > 0.08;
  const streamBase = (appState.audio.bgmVol ?? 45) / 100;
  bgmGainNode.gain.setTargetAtTime(duck ? streamBase * 0.25 : streamBase, media.audioCtx.currentTime, 0.12);
  if (bgmMonitorGainNode) {
    const monBase = appState.audio.bgmMonitor ? (appState.audio.bgmMonitorVol ?? 35) / 100 : 0;
    bgmMonitorGainNode.gain.setTargetAtTime(duck ? monBase * 0.25 : monBase, media.audioCtx.currentTime, 0.12);
  }
}, 120);

async function renderBgmLibrary() {
  const box = $('bgmLibraryList');
  if (!box) return;
  box.innerHTML = '';
  try {
    const all = await listVideoEntries();
    const tracks = all.filter((x) => x.kind === 'audio' || ((x.type || '').startsWith('audio/') && x.kind !== 'sfx'));
    if (!tracks.length) {
      box.innerHTML = '<div class="muted tiny">No background music uploaded yet.</div>';
      return;
    }
    for (const tr of tracks) {
      const playing = bgmPlayingId === tr.id && bgmAudioEl && !bgmAudioEl.paused;
      const el = document.createElement('div');
      el.className = `dock-item ${playing ? 'active' : ''}`;
      el.innerHTML = `
        <div class="dock-item-main">
          <span class="dock-item-title">${escapeHtml(tr.name)}</span>
        </div>
        <div class="dock-item-actions">
          <button class="btn btn-xs ${playing ? 'btn-ghost' : 'btn-primary'}" data-play-bgm="${tr.id}">${playing ? 'Pause' : 'Play'}</button>
          <button class="icon-btn" title="Delete" data-del-bgm="${tr.id}">${ICONS.trash}</button>
        </div>
      `;
      box.appendChild(el);
    }
    box.querySelectorAll('[data-play-bgm]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.playBgm;
      if (bgmPlayingId === id && bgmAudioEl && !bgmAudioEl.paused) {
        bgmAudioEl.pause();
        renderBgmLibrary();
        return;
      }
      await startBgmTrackById(id, false);
    }));
    box.querySelectorAll('[data-del-bgm]').forEach((b) => b.addEventListener('click', async () => {
      if (bgmPlayingId === b.dataset.delBgm && bgmAudioEl) { bgmAudioEl.pause(); bgmPlayingId = null; }
      await deleteVideoEntry(b.dataset.delBgm);
      renderBgmLibrary();
      showToast('Music track removed.', 'info');
    }));
  } catch (err) {
    box.innerHTML = `<div class="muted tiny">${escapeHtml(err.message)}</div>`;
  }
}

$('bgmUploadInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const name = ($('bgmNameInput')?.value || '').trim();
  try {
    const entry = await saveVideoBlob(f, name || f.name);
    if ($('bgmNameInput')) $('bgmNameInput').value = '';
    await renderBgmLibrary();
    showToast(`Saved track "${entry.name}"!`, 'ok');
  } catch (err) {
    showToast(`Upload failed: ${err.message}`, 'err');
  }
});
$('bgmVolSlider').addEventListener('input', (e) => {
  appState.audio.bgmVol = Number(e.target.value);
  $('bgmVolVal').textContent = `${appState.audio.bgmVol}%`;
  saveState();
});
$('bgmMonitorCheck')?.addEventListener('change', (e) => {
  appState.audio.bgmMonitor = e.target.checked;
  syncBgmMonitorUi();
  saveState();
});
$('bgmMonitorSlider')?.addEventListener('input', (e) => {
  appState.audio.bgmMonitorVol = Number(e.target.value);
  syncBgmMonitorUi();
  saveState();
});
$('bgmAutoStartCheck')?.addEventListener('change', (e) => {
  appState.audio.bgmAutoStart = e.target.checked;
  saveState();
  if (e.target.checked) maybeAutoStartBgm();
});
// Auto-start BGM on first user gesture (satisfies browser autoplay policy) when enabled
const _bgmUnlockOnce = () => {
  if (bgmAutoStartTried) return;
  bgmAutoStartTried = true;
  if (appState.audio.bgmAutoStart) maybeAutoStartBgm();
};
document.addEventListener('pointerdown', _bgmUnlockOnce, { once: true });
document.addEventListener('keydown', _bgmUnlockOnce, { once: true });
$('bgmLoopCheck').addEventListener('change', (e) => {
  appState.audio.bgmLoop = e.target.checked;
  if (bgmAudioEl) bgmAudioEl.loop = appState.audio.bgmLoop;
  saveState();
});
$('audioDuckToggle').addEventListener('change', (e) => {
  appState.audio.ducking = e.target.checked;
  saveState();
});
$('bgmStopBtn').addEventListener('click', () => {
  if (bgmAudioEl) { bgmAudioEl.pause(); bgmAudioEl.currentTime = 0; }
  bgmPlayingId = null;
  renderBgmLibrary();
});

// Synthesized Web Audio Soundboard / SFX (zero external downloads, mixed into live stream!)
const SFX_PADS = [
  { id: 'ding', label: 'Ding' },
  { id: 'beep', label: 'Beep' },
  { id: 'alert', label: 'Alert Chime' },
  { id: 'whoosh', label: 'Whoosh' },
  { id: 'airhorn', label: 'Airhorn' },
  { id: 'applause', label: 'Clap Burst' },
];
function playSfx(id) {
  ensureAudioGraph();
  if (media.audioCtx.state === 'suspended') media.audioCtx.resume().catch(() => {});
  const ac = media.audioCtx;
  const now = ac.currentTime;
  const out = ac.createGain();
  out.gain.value = 0.45;
  out.connect(ac.destination);
  out.connect(media.audioDest);

  if (id === 'ding') {
    const o = ac.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(1046, now);
    const g = ac.createGain(); g.gain.setValueAtTime(0.8, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.9);
    o.connect(g); g.connect(out); o.start(now); o.stop(now + 0.9);
  } else if (id === 'beep') {
    const o = ac.createOscillator(); o.type = 'square'; o.frequency.setValueAtTime(880, now);
    const g = ac.createGain(); g.gain.setValueAtTime(0.25, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    o.connect(g); g.connect(out); o.start(now); o.stop(now + 0.2);
  } else if (id === 'alert') {
    [523, 659, 784].forEach((f, idx) => {
      const o = ac.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(f, now + idx * 0.11);
      const g = ac.createGain(); g.gain.setValueAtTime(0.4, now + idx * 0.11); g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.35);
      o.connect(g); g.connect(out); o.start(now + idx * 0.11); o.stop(now + idx * 0.11 + 0.36);
    });
  } else if (id === 'airhorn') {
    [350, 355, 440, 520].forEach((f) => {
      const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f, now);
      const g = ac.createGain(); g.gain.setValueAtTime(0.16, now); g.gain.exponentialRampToValueAtTime(0.001, now + 0.75);
      o.connect(g); g.connect(out); o.start(now); o.stop(now + 0.76);
    });
  } else {
    // Noise-based whoosh / clap burst
    const dur = id === 'whoosh' ? 0.45 : 0.6;
    const buf = ac.createBuffer(1, Math.floor(ac.sampleRate * dur), ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource(); src.buffer = buf;
    const filt = ac.createBiquadFilter(); filt.type = 'bandpass';
    filt.frequency.setValueAtTime(id === 'whoosh' ? 300 : 1200, now);
    if (id === 'whoosh') filt.frequency.exponentialRampToValueAtTime(2200, now + dur);
    const g = ac.createGain(); g.gain.setValueAtTime(0.6, now); g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(filt); filt.connect(g); g.connect(out); src.start(now);
  }
}
function renderSfxPads() {
  const grid = $('sfxPadsGrid');
  if (grid && !grid.childElementCount) {
    SFX_PADS.forEach((pad) => {
      const b = document.createElement('button');
      b.className = 'preset-card';
      b.innerHTML = `<strong>${escapeHtml(pad.label)}</strong>`;
      b.addEventListener('click', () => playSfx(pad.id));
      grid.appendChild(b);
    });
  }
  renderCustomSfxPads();
}

const sfxAudioCache = new Map();
async function renderCustomSfxPads() {
  const box = $('customSfxGrid');
  if (!box) return;
  box.innerHTML = '';
  try {
    const all = await listVideoEntries();
    const items = all.filter((x) => x.kind === 'sfx');
    for (const sfx of items) {
      const card = document.createElement('div');
      card.className = 'preset-card';
      card.style.cursor = 'pointer';
      card.innerHTML = `
        <div class="row-gap space-between">
          <strong style="font-size:0.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(sfx.name)}</strong>
          <button class="icon-btn" title="Delete SFX" data-del-sfx="${sfx.id}">${ICONS.trash}</button>
        </div>
      `;
      card.addEventListener('click', async (e) => {
        if (e.target.closest('button')) return;
        ensureAudioGraph();
        if (media.audioCtx.state === 'suspended') await media.audioCtx.resume().catch(() => {});
        let url = sfxAudioCache.get(sfx.id);
        if (!url) {
          const blob = await getVideoBlob(sfx.id);
          if (!blob) return showToast('SFX file not found.', 'err');
          url = URL.createObjectURL(blob);
          sfxAudioCache.set(sfx.id, url);
        }
        const el = new Audio(url);
        const src = media.audioCtx.createMediaElementSource(el);
        const g = media.audioCtx.createGain();
        g.gain.value = 0.85;
        src.connect(g);
        g.connect(media.audioCtx.destination);
        g.connect(media.audioDest);
        el.play().catch((err) => showToast(`SFX failed: ${err.message}`, 'err'));
      });
      card.querySelector('[data-del-sfx]').addEventListener('click', async () => {
        const old = sfxAudioCache.get(sfx.id);
        if (old) { URL.revokeObjectURL(old); sfxAudioCache.delete(sfx.id); }
        await deleteVideoEntry(sfx.id);
        renderCustomSfxPads();
        showToast('SFX deleted.', 'info');
      });
      box.appendChild(card);
    }
  } catch (_) {}
}

$('sfxUploadInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const name = ($('sfxNameInput')?.value || '').trim();
  try {
    const entry = await saveVideoBlob(f, name || f.name, 'sfx');
    if ($('sfxNameInput')) $('sfxNameInput').value = '';
    await renderCustomSfxPads();
    showToast(`Saved SFX pad "${entry.name}"!`, 'ok');
  } catch (err) {
    showToast(`SFX upload failed: ${err.message}`, 'err');
  }
});

$('noiseCleanToggle').addEventListener('change', (e) => {
  appState.audio.noiseClean = e.target.checked;
  applyNoiseFilterPreset(); saveState();
  showToast(e.target.checked ? 'Background noise cleaner ON' : 'Noise cleaner OFF', 'info');
});
$('voicePresetSelect').addEventListener('change', (e) => {
  appState.audio.voicePreset = e.target.value;
  applyNoiseFilterPreset(); saveState();
  showToast(`Voice preset: ${e.target.value}`, 'ok');
});
$('noiseGateSlider').addEventListener('input', (e) => {
  appState.audio.noiseGate = Number(e.target.value);
  $('noiseGateVal').textContent = `${appState.audio.noiseGate}%`;
  saveState();
});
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

// Camera & Screen Capture
async function toggleCamera() {
  if (media.camStream) {
    media.camStream.getTracks().forEach((t) => t.stop());
    media.camStream = null;
    media.camVideo.srcObject = null;
    $('toggleCamLabel').textContent = 'Cam';
    appState.restoreMedia = { ...(appState.restoreMedia || {}), cam: false };
    saveState();
    updateHomeProgress();
    updateLiveHud();
    showToast('Camera stopped.', 'info');
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) return showToast('Camera API requires HTTPS or localhost.', 'err');
  try {
    // Strictly VIDEO ONLY — Mic is controlled separately via Audio / Mic toggle!
    // Request Full HD 1080p ideal so HD webcams capture at native sharpness instead of soft 720p/480p.
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1920, max: 3840 }, height: { ideal: 1080, max: 2160 }, frameRate: { ideal: 60, max: 60 } },
      audio: false,
    });
    const vTrack = stream.getVideoTracks()[0];
    if (vTrack && 'contentHint' in vTrack) { try { vTrack.contentHint = 'motion'; } catch (_) {} }
    media.camStream = stream;
    media.camVideo.srcObject = stream;
    await media.camVideo.play().catch(() => {});
    const set = vTrack?.getSettings?.() || {};
    const resLabel = set.width && set.height ? `${set.width}×${set.height}@${Math.round(set.frameRate || 30)}fps` : 'HD';
    ensureMediaSourceVisible('camera');
    $('toggleCamLabel').textContent = 'Stop Cam';
    appState.restoreMedia = { ...(appState.restoreMedia || {}), cam: true };
    saveState();
    $('resumeCamBtn')?.classList.add('hidden');
    updateResumeBar();
    updateHomeProgress();
    updateLiveHud();
    showToast(`Camera active (${resLabel} — video only).`, 'ok');
  } catch (err) {
    showToast(err.name === 'NotAllowedError' ? 'Camera permission denied.' : `Camera error: ${err.message}`, 'err');
  }
}

async function toggleScreen() {
  if (media.screenStream) {
    media.screenStream.getTracks().forEach((t) => t.stop());
    media.screenStream = null;
    media.screenVideo.srcObject = null;
    $('toggleScreenLabel').textContent = 'Screen';
    appState.restoreMedia = { ...(appState.restoreMedia || {}), screen: false };
    saveState();
    showToast('Screen share stopped.', 'info');
    return;
  }
  if (!navigator.mediaDevices?.getDisplayMedia) return showToast('Screen share unavailable in this browser.', 'err');
  try {
    const natW = Math.max(1920, Math.round((window.screen?.width || 1920) * (window.devicePixelRatio || 1)));
    const natH = Math.max(1080, Math.round((window.screen?.height || 1080) * (window.devicePixelRatio || 1)));
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: natW, max: 3840 },
        height: { ideal: natH, max: 2160 },
        frameRate: { ideal: 60, max: 60 },
        resizeMode: 'none',
      },
      audio: true,
    });
    const vTrack = stream.getVideoTracks()[0];
    // Preserve crisp text, code, and UI details at exact original pixels (never blur/downscale)
    if (vTrack && 'contentHint' in vTrack) {
      try { vTrack.contentHint = 'detail'; } catch (_) {}
    }
    media.screenStream = stream;
    media.screenVideo.srcObject = stream;
    await media.screenVideo.play().catch(() => {});
    if (stream.getAudioTracks().length) connectAudioTrack(stream, 'screen');
    const sSet = vTrack?.getSettings?.() || {};
    const sLabel = sSet.width && sSet.height ? `${sSet.width}×${sSet.height}@${Math.round(sSet.frameRate || 30)}fps` : 'Original HD';
    ensureMediaSourceVisible('screen');
    $('toggleScreenLabel').textContent = 'Stop Scr';
    appState.restoreMedia = { ...(appState.restoreMedia || {}), screen: true };
    saveState();
    $('resumeScreenBtn')?.classList.add('hidden');
    updateResumeBar();
    showToast(`Screen share active (${sLabel} — original quality)!`, 'ok');
    vTrack.addEventListener('ended', () => {
      media.screenStream = null; media.screenVideo.srcObject = null; $('toggleScreenLabel').textContent = 'Screen';
    });
  } catch (err) {
    showToast(err.name === 'NotAllowedError' ? 'Screen share cancelled.' : `Screen share error: ${err.message}`, 'warn');
  }
}

$('toggleCamBtn').addEventListener('click', toggleCamera);
$('toggleMicTransportBtn')?.addEventListener('click', () => toggleMicCapture(false));
$('toggleScreenBtn').addEventListener('click', toggleScreen);

// Fullscreen Preview / Live Stage toggle
function toggleStageFullscreen() {
  const wrap = $('canvasWrap');
  if (!wrap) return;
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (fsEl) {
    (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
  } else {
    (wrap.requestFullscreen || wrap.webkitRequestFullscreen)?.call(wrap)?.catch?.(() => {
      showToast('Fullscreen blocked by browser.', 'warn');
    });
  }
}
$('fullscreenStageBtn')?.addEventListener('click', toggleStageFullscreen);
document.addEventListener('fullscreenchange', () => {
  const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
  const btn = $('fullscreenStageBtn');
  if (btn) btn.title = active ? 'Exit Fullscreen (Esc)' : 'Fullscreen Preview / Live (Esc to exit)';
});

// Post-refresh 1-click Resume Media Bar (browsers always revoke screen/cam streams on page reload)
function updateResumeBar() {
  const bar = $('resumeMediaBar');
  if (!bar) return;
  const needScr = !!(appState.restoreMedia?.screen && !media.screenStream);
  const needCam = !!(appState.restoreMedia?.cam && !media.camStream);
  $('resumeScreenBtn')?.classList.toggle('hidden', !needScr);
  $('resumeCamBtn')?.classList.toggle('hidden', !needCam);
  if (!needScr && !needCam) { bar.classList.add('hidden'); return; }
  const parts = [];
  if (needScr) parts.push('Screen Share');
  if (needCam) parts.push('Camera');
  if ($('resumeMediaText')) {
    $('resumeMediaText').textContent = `Page refreshed — click to restore ${parts.join(' & ')} (all layouts & edits are saved).`;
  }
  bar.classList.remove('hidden');
}
$('resumeScreenBtn')?.addEventListener('click', () => toggleScreen());
$('resumeCamBtn')?.addEventListener('click', () => toggleCamera());
$('resumeDismissBtn')?.addEventListener('click', () => {
  appState.restoreMedia = { ...(appState.restoreMedia || {}), screen: false, cam: false };
  saveState();
  $('resumeMediaBar')?.classList.add('hidden');
});
// Try auto-restarting Camera silently (works if permission already granted); show 1-click Resume bar for Screen Share
setTimeout(async () => {
  if (appState.restoreMedia?.cam && !media.camStream && navigator.permissions?.query) {
    try {
      const st = await navigator.permissions.query({ name: 'camera' });
      if (st.state === 'granted') await toggleCamera();
    } catch (_) {}
  }
  updateResumeBar();
}, 450);
$('streamModeSelect').addEventListener('change', (e) => { appState.streamMode = e.target.value; saveState(); });
$('qualityModeSelect').addEventListener('change', (e) => {
  appState.qualityMode = e.target.value;
  saveState();
  applyQualityLabel();
  if (live.active && appState.streamMode === 'browser' && live.ws && live.ws.readyState === WebSocket.OPEN) {
    startRecorderOnWs(pickMimeType().mime);
    showToast(`Stream quality switched to ${currentProfile().label}`, 'ok');
    logEvent('info', 'Quality', `Switched live quality to ${appState.qualityMode} (${currentProfile().label})`);
  }
});

// Plugins & Browser Widgets CRUD
function renderPlugins() {
  const box = $('customWidgetsList');
  const q = ($('pluginSearchInput').value || '').trim().toLowerCase();
  box.innerHTML = '';
  const list = appState.plugins.filter((p) => !q || `${p.name} ${p.type} ${p.url} ${p.css}`.toLowerCase().includes(q));
  if (!list.length) { box.innerHTML = '<p class="muted small">No plugins or widgets saved yet.</p>'; return; }
  for (const w of list) {
    const el = document.createElement('div');
    el.className = 'dest-item';
    el.innerHTML = `
      <div>
        <div class="dest-name">${escapeHtml(w.name)} <span class="status-tag">${escapeHtml(w.type)}</span></div>
        <div class="dest-sub">${escapeHtml(w.url || 'Config preset')} • ${w.w || 480}×${w.h || 270}</div>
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
    const w = appState.plugins.find((x) => x.id === b.dataset.addPlgScene); if (!w) return;
    const s = createSourceByType('widget', { name: w.name, w: Number(w.w) || 480, h: Number(w.h) || 270, props: { url: w.url || '', css: w.css || '' } });
    activeScene().sources.push(s); selectedSourceId = s.id; saveState(); renderSources(); renderInspector(); openView('studio'); openCategory('sources');
  }));
  box.querySelectorAll('[data-edit-plg]').forEach((b) => b.addEventListener('click', () => {
    const w = appState.plugins.find((x) => x.id === b.dataset.editPlg); if (!w) return;
    $('pluginEditId').value = w.id; $('pluginName').value = w.name; $('pluginType').value = w.type || 'browser_source';
    $('pluginUrl').value = w.url || ''; $('pluginW').value = w.w || 480; $('pluginH').value = w.h || 270; $('pluginCss').value = w.css || '';
    $('pluginSubmitBtn').textContent = 'Update'; $('pluginCancelEditBtn').classList.remove('hidden');
  }));
  box.querySelectorAll('[data-copy-plg]').forEach((b) => b.addEventListener('click', () => {
    const w = appState.plugins.find((x) => x.id === b.dataset.copyPlg);
    copyToClipboard(w?.url || '', 'Widget URL');
  }));
  box.querySelectorAll('[data-del-plg]').forEach((b) => b.addEventListener('click', () => {
    appState.plugins = appState.plugins.filter((x) => x.id !== b.dataset.delPlg); saveState(); renderPlugins(); showToast('Plugin removed.', 'info');
  }));
  renderStudioWidgetsList();
}

function renderStudioWidgetsList() {
  const sbox = $('studioWidgetsList');
  if (!sbox) return;
  sbox.innerHTML = '';
  if (!appState.plugins.length) {
    sbox.innerHTML = '<div class="muted tiny">No saved widget URLs yet. Paste a Streamlabs or alerts URL above.</div>';
    return;
  }
  for (const w of appState.plugins) {
    const el = document.createElement('div');
    el.className = 'dock-item';
    el.innerHTML = `
      <div class="dock-item-main">
        ${ICONS.widget}
        <span class="dock-item-title">${escapeHtml(w.name)}</span>
      </div>
      <div class="dock-item-actions">
        <button class="btn btn-xs btn-primary" data-st-add="${w.id}">Add</button>
        <button class="icon-btn" title="Delete" data-st-del="${w.id}">${ICONS.trash}</button>
      </div>
    `;
    sbox.appendChild(el);
  }
  sbox.querySelectorAll('[data-st-add]').forEach((b) => b.addEventListener('click', () => {
    const w = appState.plugins.find((x) => x.id === b.dataset.stAdd);
    if (!w) return;
    const s = createSourceByType('widget', { name: w.name, w: Number(w.w) || 480, h: Number(w.h) || 270, props: { url: w.url || '', css: w.css || '', accent: w.accent || '#6366f1' } });
    activeScene().sources.push(s);
    selectedSourceId = s.id;
    saveState(); renderSources(); renderInspector(); openCategory('sources');
    showToast(`Added "${w.name}" to scene!`, 'ok');
  }));
  sbox.querySelectorAll('[data-st-del]').forEach((b) => b.addEventListener('click', () => {
    appState.plugins = appState.plugins.filter((x) => x.id !== b.dataset.stDel);
    saveState(); renderPlugins(); showToast('Widget removed.', 'info');
  }));
}

$('studioWidgetForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const rawUrl = $('stWidgetUrl').value.trim();
  if (!isSafeHttpUrl(rawUrl)) return showToast('Widget URL must start with https:// or http://', 'warn');
  const entry = {
    id: uid('plg'),
    name: $('stWidgetName').value.trim(),
    type: 'browser_source',
    url: rawUrl,
    w: Math.max(50, Number($('stWidgetW').value) || 480),
    h: Math.max(50, Number($('stWidgetH').value) || 270),
    accent: $('stWidgetColor').value || '#6366f1',
    css: '',
    enabled: true,
  };
  appState.plugins.push(entry);
  saveState();
  $('studioWidgetForm').reset();
  $('stWidgetW').value = '480'; $('stWidgetH').value = '270'; $('stWidgetColor').value = '#6366f1';
  renderPlugins();
  showToast(`Saved "${entry.name}" to library! Click Add to place it in a scene.`, 'ok');
});
$('pluginSearchInput').addEventListener('input', renderPlugins);
$('pluginCancelEditBtn').addEventListener('click', () => {
  $('pluginForm').reset(); $('pluginEditId').value = ''; $('pluginSubmitBtn').textContent = 'Save'; $('pluginCancelEditBtn').classList.add('hidden');
});
$('pluginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const rawUrl = $('pluginUrl').value.trim();
  if (rawUrl && !isSafeHttpUrl(rawUrl)) return showToast('URL must start with https:// or http://', 'warn');
  const editId = $('pluginEditId').value;
  const entry = { id: editId || uid('plg'), name: $('pluginName').value.trim(), type: $('pluginType').value, url: rawUrl, w: Math.max(50, Number($('pluginW').value) || 480), h: Math.max(50, Number($('pluginH').value) || 270), css: $('pluginCss').value.trim(), enabled: true };
  if (editId) { const i = appState.plugins.findIndex((x) => x.id === editId); if (i !== -1) appState.plugins[i] = entry; }
  else appState.plugins.push(entry);
  saveState(); $('pluginForm').reset(); $('pluginEditId').value = ''; $('pluginSubmitBtn').textContent = 'Save'; $('pluginCancelEditBtn').classList.add('hidden');
  renderPlugins(); showToast('Plugin saved!', 'ok');
});

// Backup Export / Import (Full + OBS Collection + Plugins Only)
function setBackupMsg(msg) { const el = $('backupStatusMsg'); if (el) el.textContent = msg; }
function exportFullBackup() {
  const includeKeys = $('backupIncludeKeys').checked;
  const payload = {
    format: 'relaycast_full_backup', version: 3, exportedAt: new Date().toISOString(),
    scenes: appState.scenes, activeSceneId: appState.activeSceneId, programSceneId: appState.programSceneId,
    studioMode: appState.studioMode, layoutLocked: appState.layoutLocked,
    lastView: appState.lastView, lastCategory: appState.lastCategory,
    plugins: appState.plugins, themeId: appState.themeId, audio: appState.audio,
    qualityMode: appState.qualityMode, streamMode: appState.streamMode,
    showWidgetFrames: appState.showWidgetFrames, failover: appState.failover,
    transitionStyle: appState.transitionStyle, autoRecordOnLive: appState.autoRecordOnLive,
    schedules: appState.schedules || [],
    slotMedia: appState.slotMedia, chatUrl: appState.chatUrl, stats: appState.stats,
    fx: appState.fx, defaultLayoutOverrides: appState.defaultLayoutOverrides, customLayouts: appState.customLayouts,
    destinations: includeKeys ? appState.destinations : appState.destinations.map(({ key, ...rest }) => ({ ...rest, key: '' })),
  };
  downloadJson(payload, `relaycast-backup-${new Date().toISOString().slice(0, 10)}.json`);
  const msg = `Exported backup (${appState.scenes.length} scenes, ${appState.plugins.length} plugins${includeKeys ? ', with keys' : ', keys stripped'}).`;
  setBackupMsg(msg); showToast(msg, includeKeys ? 'warn' : 'ok');
}
function exportObsCollection() {
  const sources = [];
  let skippedCount = 0;
  for (const plg of appState.plugins) {
    if (!plg.url) {
      skippedCount++;
      logEvent('warn', 'OBS Export', `Plugin "${plg.name}" skipped (no URL — OBS plugin configs must be installed manually in OBS).`);
      continue;
    }
    sources.push({ id: 'browser_source', name: plg.name, settings: { url: plg.url, width: plg.w || 480, height: plg.h || 270, css: plg.css || '' } });
  }
  for (const sc of appState.scenes) {
    sources.push({ id: 'scene', name: sc.name, settings: { items: sc.sources.map((s) => ({ name: s.name, visible: !!s.visible, locked: !!s.locked, pos: { x: s.x, y: s.y }, bounds: { x: s.w, y: s.h }, rot: s.rotation || 0 })) } });
    for (const s of sc.sources) {
      if (s.type === 'text') sources.push({ id: 'text_ft2_source_v2', name: s.name, settings: { text: s.props?.text || '' } });
      else if (s.type === 'widget' && s.props?.url) sources.push({ id: 'browser_source', name: s.name, settings: { url: s.props.url, width: s.w, height: s.h, css: s.props.css || '' } });
      else if (s.type === 'image' && (s.props?.src || '').startsWith('data:')) {
        skippedCount++;
        logEvent('warn', 'OBS Export', `Image "${s.name}" in "${sc.name}" is embedded locally (data URL) — re-select the image file inside desktop OBS.`);
      } else if (s.type === 'lowerthird') {
        skippedCount++;
        logEvent('warn', 'OBS Export', `Lower-Third "${s.name}" in "${sc.name}" should be added in OBS using the RelayCast widget.html Browser Source URL.`);
      }
    }
  }
  downloadJson({ name: 'RelayCast Export', current_scene: activeScene()?.name || 'Main Live', scene_order: appState.scenes.map((sc) => ({ name: sc.name })), sources }, 'relaycast-obs-scene-collection.json');
  const msg = skippedCount ? `Exported OBS collection (${skippedCount} note(s) logged in Errors tab).` : 'Exported OBS Scene Collection JSON.';
  setBackupMsg(msg); showToast(msg, skippedCount ? 'warn' : 'ok');
}
function importAnyBackupOrObs(data) {
  const merge = $('importMergeMode').checked;
  if (data && data.format === 'relaycast_full_backup') {
    if (Array.isArray(data.scenes) && data.scenes.length) {
      if (merge) {
        const added = data.scenes.map((sc) => ({ ...sc, id: uid('scene') }));
        appState.scenes = [...appState.scenes, ...added];
        appState.activeSceneId = added[0].id;
      } else {
        appState.scenes = data.scenes;
        appState.activeSceneId = data.scenes.some((s) => s.id === data.activeSceneId) ? data.activeSceneId : data.scenes[0].id;
        appState.programSceneId = data.scenes.some((s) => s.id === data.programSceneId) ? data.programSceneId : appState.activeSceneId;
      }
    }
    if (Array.isArray(data.plugins)) {
      const safe = data.plugins.filter((p) => !p.url || isSafeHttpUrl(p.url));
      appState.plugins = merge ? [...appState.plugins, ...safe.map((p) => ({ ...p, id: uid('plg') }))] : safe;
    }
    if (Array.isArray(data.destinations) && data.destinations.length) {
      const valid = data.destinations.filter((d) => /^rtmps?:\/\//i.test(d.server || ''));
      if (valid.length) appState.destinations = merge ? [...appState.destinations, ...valid] : valid;
    }
    if (data.audio) appState.audio = { ...appState.audio, ...data.audio };
    if (data.qualityMode) appState.qualityMode = data.qualityMode;
    if (data.streamMode) appState.streamMode = data.streamMode;
    if (data.themeId) appState.themeId = data.themeId;
    if (typeof data.studioMode === 'boolean') appState.studioMode = data.studioMode;
    if (typeof data.layoutLocked === 'boolean') appState.layoutLocked = data.layoutLocked;
    if (typeof data.showWidgetFrames === 'boolean') appState.showWidgetFrames = data.showWidgetFrames;
    if (data.failover) appState.failover = { ...appState.failover, ...data.failover };
    if (data.transitionStyle) appState.transitionStyle = data.transitionStyle;
    if (typeof data.autoRecordOnLive === 'boolean') appState.autoRecordOnLive = data.autoRecordOnLive;
    if (Array.isArray(data.schedules)) appState.schedules = data.schedules;
    if (data.slotMedia) appState.slotMedia = { ...appState.slotMedia, ...data.slotMedia };
    if (data.fx) appState.fx = { ...appState.fx, ...data.fx };
    if (data.defaultLayoutOverrides) appState.defaultLayoutOverrides = data.defaultLayoutOverrides;
    if (Array.isArray(data.customLayouts)) appState.customLayouts = data.customLayouts;
    if (typeof data.chatUrl === 'string') appState.chatUrl = data.chatUrl;
    if (data.stats) appState.stats = { ...appState.stats, ...data.stats };
    if (data.lastView) appState.lastView = data.lastView;
    if (data.lastCategory) appState.lastCategory = data.lastCategory;
    selectedSourceId = null; saveState(); refreshAllUi(); rehydrateMediaBlobs();
    setBackupMsg('Full backup imported identically.'); showToast('Backup restored!', 'ok');
    return;
  }
  if (data && Array.isArray(data.sources) && (data.scene_order || data.current_scene)) {
    const sourceByName = new Map(data.sources.map((s) => [s.name, s]));
    const importedPlugins = [], importedScenes = [];
    for (const src of data.sources) {
      const k = String(src.id || '').toLowerCase();
      if (k.includes('browser_source')) {
        const u = src.settings?.url || '';
        if (!u || isSafeHttpUrl(u)) importedPlugins.push({ id: uid('plg'), name: String(src.name || 'Browser Source').slice(0, 60), type: 'browser_source', url: u, w: Number(src.settings?.width) || 480, h: Number(src.settings?.height) || 270, css: String(src.settings?.css || ''), enabled: true });
      } else if (k === 'scene') {
        const items = Array.isArray(src.settings?.items) ? src.settings.items : [];
        importedScenes.push({
          id: uid('scene'), name: String(src.name || 'OBS Scene').slice(0, 48),
          sources: items.map((it) => {
            const ref = sourceByName.get(it.name) || {}, rk = String(ref.id || '').toLowerCase();
            let type = 'widget', props = { url: '', css: '' };
            if (rk.includes('text')) { type = 'text'; props = { text: ref.settings?.text || it.name, fontSize: 40, color: '#f8fafc', bgColor: 'transparent', bold: true }; }
            else if (rk.includes('browser')) { const u = ref.settings?.url || ''; props = { url: isSafeHttpUrl(u) ? u : '', css: ref.settings?.css || '' }; }
            else if (rk.includes('dshow') || rk.includes('v4l2') || rk.includes('video_capture')) { type = 'camera'; props = { borderColor: '#6366f1', borderWidth: 2 }; }
            else if (rk.includes('monitor') || rk.includes('window') || rk.includes('display') || rk.includes('xshm')) { type = 'screen'; props = {}; }
            else if (rk.includes('color')) { type = 'color'; props = { color: '#0f172a' }; }
            return { id: uid('src'), type, name: String(it.name || 'Source').slice(0, 48), x: Math.round(it.pos?.x || 0), y: Math.round(it.pos?.y || 0), w: Math.max(40, Math.round(it.bounds?.x || 480)), h: Math.max(30, Math.round(it.bounds?.y || 270)), opacity: 100, rotation: Math.round(it.rot || 0), visible: it.visible !== false, locked: !!it.locked, props };
          }),
        });
      }
    }
    if (importedPlugins.length) appState.plugins = merge ? [...appState.plugins, ...importedPlugins] : importedPlugins;
    if (importedScenes.length) { appState.scenes = merge ? [...appState.scenes, ...importedScenes] : importedScenes; appState.activeSceneId = appState.scenes[0].id; }
    selectedSourceId = null; saveState(); refreshAllUi();
    setBackupMsg(`Imported OBS collection (${importedScenes.length} scenes, ${importedPlugins.length} widgets).`);
    showToast('OBS Scene Collection imported!', 'ok');
    return;
  }
  if (Array.isArray(data)) {
    const safe = data.filter((p) => p && p.name && (!p.url || isSafeHttpUrl(p.url))).map((p) => ({ id: uid('plg'), name: String(p.name).slice(0, 60), type: p.type || 'browser_source', url: p.url || '', w: Number(p.w) || 480, h: Number(p.h) || 270, css: String(p.css || ''), enabled: p.enabled !== false }));
    appState.plugins = merge ? [...appState.plugins, ...safe] : safe;
    saveState(); renderPlugins(); showToast(`Imported ${safe.length} plugins.`, 'ok');
    return;
  }
  throw new Error('Unrecognized JSON format.');
}
async function handleFileImport(input) {
  const f = input.files[0]; input.value = ''; if (!f) return;
  try { importAnyBackupOrObs(JSON.parse(await f.text())); } catch (err) {
    logEvent('error', 'Import', `${f.name}: ${err.message}`);
    showToast(`Import failed: ${err.message}`, 'err');
  }
}

$('topExportBtn').addEventListener('click', exportFullBackup);
$('exportFullBackupBtn').addEventListener('click', exportFullBackup);
$('exportObsCollectionBtn').addEventListener('click', exportObsCollection);
$('exportPluginsOnlyBtn').addEventListener('click', () => { downloadJson(appState.plugins, 'relaycast-plugins.json'); showToast('Plugins exported!', 'ok'); });
$('topImportInput').addEventListener('change', (e) => handleFileImport(e.target));
$('importFullBackupInput').addEventListener('change', (e) => handleFileImport(e.target));
$('importObsCollectionInput').addEventListener('change', (e) => handleFileImport(e.target));
$('importPluginsOnlyInput').addEventListener('change', (e) => handleFileImport(e.target));
$('resetAllDataBtn').addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY); appState = createDefaultState(); selectedSourceId = null; refreshAllUi(); showToast('Studio reset to defaults.', 'info');
});

// Destinations (RTMP / RTMPS)
function fullRtmpUrl(d) {
  const s = (d.server || '').trim(), k = (d.key || '').trim();
  return !k ? s : (s.endsWith('/') ? `${s}${k}` : `${s}/${k}`);
}
function renderDestinations() {
  $('destCount').textContent = String(appState.destinations.length);
  const list = $('destinationsList'), quick = $('quickDestinations');
  list.innerHTML = ''; quick.innerHTML = '';
  if (!appState.destinations.length) {
    const empty = '<p class="muted tiny">No platforms added yet.</p>';
    list.innerHTML = empty; quick.innerHTML = empty;
    updateGoLiveButton(); updateHomeProgress(); return;
  }
  for (const d of appState.destinations) {
    const st = live.targetStatuses.get(d.id) || (d.enabled ? 'ready' : 'off');
    const row = document.createElement('div'); row.className = 'dest-item';
    row.innerHTML = `
      <div class="dest-info"><input type="checkbox" ${d.enabled ? 'checked' : ''} data-toggle="${d.id}" /><div><div class="dest-name">${escapeHtml(d.name)}</div><div class="dest-sub">${escapeHtml(d.server)} • local key</div></div></div>
      <div class="row-gap"><span class="status-tag ${st}">${st}</span><button class="btn btn-xs btn-ghost" data-ren-dest="${d.id}">Rename</button><button class="btn btn-xs btn-danger-ghost" data-del="${d.id}">Delete</button></div>
    `;
    list.appendChild(row);
    const q = document.createElement('div'); q.className = 'dock-item';
    const liveBtns = live.active ? `
      <div class="live-target-actions">
        <button class="btn btn-xs btn-ghost" data-live-restart="${d.id}" title="Restart this platform only">Restart</button>
        <button class="btn btn-xs btn-ghost" data-live-pause="${d.id}" data-paused="${st === 'paused' ? '1' : '0'}">${st === 'paused' ? 'Resume' : 'Pause'}</button>
      </div>` : '';
    q.innerHTML = `<div style="width:100%;"><div class="row-gap space-between"><label class="dock-item-main" style="cursor:pointer;"><input type="checkbox" ${d.enabled ? 'checked' : ''} data-toggle="${d.id}" /><span class="dock-item-title">${escapeHtml(d.name)}</span></label><span class="status-tag ${st}">${st}</span></div>${liveBtns}</div>`;
    quick.appendChild(q);
  }
  quick.querySelectorAll('[data-live-restart]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await vpsFetch('/api/target/restart', { method: 'POST', body: JSON.stringify({ id: btn.dataset.liveRestart }) });
      showToast('Platform restarted without dropping others!', 'ok');
    } catch (err) { showToast(`Restart failed: ${err.message}`, 'err'); }
  }));
  quick.querySelectorAll('[data-live-pause]').forEach((btn) => btn.addEventListener('click', async () => {
    const isPaused = btn.dataset.paused === '1';
    try {
      await vpsFetch('/api/target/toggle', { method: 'POST', body: JSON.stringify({ id: btn.dataset.livePause, enabled: isPaused }) });
      showToast(isPaused ? 'Platform resumed!' : 'Platform paused (others still live).', 'info');
    } catch (err) { showToast(`Toggle failed: ${err.message}`, 'err'); }
  }));
  document.querySelectorAll('[data-toggle]').forEach((cb) => cb.addEventListener('change', (e) => {
    const t = appState.destinations.find((x) => x.id === e.target.dataset.toggle);
    if (t) { t.enabled = e.target.checked; saveState(); renderDestinations(); }
  }));
  document.querySelectorAll('[data-ren-dest]').forEach((btn) => btn.addEventListener('click', () => {
    const t = appState.destinations.find((x) => x.id === btn.dataset.renDest);
    if (!t) return;
    const nameEl = btn.closest('.dest-item')?.querySelector('.dest-name');
    if (!nameEl) return;
    const input = document.createElement('input');
    input.type = 'text'; input.value = t.name; input.autocomplete = 'off';
    input.style.cssText = 'width:160px;padding:2px 6px;font-size:0.82rem;';
    nameEl.replaceWith(input);
    input.focus(); input.select();
    const done = () => {
      if (input.value.trim()) t.name = input.value.trim().slice(0, 60);
      saveState(); renderDestinations();
    };
    input.addEventListener('blur', done);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') input.blur();
      if (ev.key === 'Escape') { input.value = t.name; input.blur(); }
    });
  }));
  document.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', (e) => {
    appState.destinations = appState.destinations.filter((x) => x.id !== e.target.dataset.del);
    saveState(); renderDestinations(); showToast('Platform removed.', 'info');
  }));
  updateGoLiveButton(); updateHomeProgress(); updateLiveHud();
}
$('destPreset').addEventListener('change', (e) => { $('destServer').value = PRESETS[e.target.value] || ''; });
$('addDestForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const server = $('destServer').value.trim();
  if (!/^rtmps?:\/\//i.test(server)) return showToast('Server URL must start with rtmp:// or rtmps://', 'warn');
  appState.destinations.push({ id: uid('dest'), platform: $('destPreset').value, name: $('destName').value.trim(), server, key: $('destKey').value.trim(), enabled: true });
  saveState(); $('destName').value = ''; $('destKey').value = ''; renderDestinations(); showToast('Platform saved locally!', 'ok');
});
$('exportBtn').addEventListener('click', () => { downloadJson(appState.destinations, 'relaycast-keys-backup.json'); showToast('Backup includes plaintext keys — keep private!', 'warn'); });
$('importInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const arr = JSON.parse(await f.text()); if (!Array.isArray(arr)) throw new Error('Expected JSON array');
    appState.destinations = arr; saveState(); renderDestinations(); showToast(`Imported ${arr.length} platforms.`, 'ok');
  } catch (err) { showToast(`Import failed: ${err.message}`, 'err'); }
});

// VPS Pairing & Streaming (Hardened with one-time WS ticket)
async function vpsFetch(endpoint, opts = {}) {
  const base = normalizeVpsUrl(appState.vps.url);
  if (!base || !appState.vps.code) throw new Error('VPS not paired');
  const res = await fetch(`${base}${endpoint}`, {
    ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${appState.vps.code}`, ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
function updateVpsUi(info = null) {
  const pill = $('vpsStatusPill');
  if (appState.vps.connected) {
    pill.classList.add('ok'); $('vpsStatusText').textContent = 'VPS Online';
    $('obsServerField').value = appState.vps.obsServer || 'rtmp://<YOUR_VPS_IP>:1935/live';
    $('obsKeyField').value = appState.vps.obsKey || '';
    if (info && Object.prototype.hasOwnProperty.call(info, 'failoverMedia')) {
      vpsFailoverMedia = info.failoverMedia || null;
    }
    if (info?.system) $('vpsMetaBox').innerHTML = `<strong>Connected</strong> — <code>${escapeHtml(info.system.arch)}</code> (${info.system.cpuCount} vCPU) • ${info.system.freeMemMb} MB RAM free • Disk: ${info.system.diskFreeGb ?? '?'} GB`;
  } else {
    pill.classList.remove('ok'); $('vpsStatusText').textContent = 'Offline';
    $('obsServerField').value = 'Connect VPS first...'; $('obsKeyField').value = 'Connect VPS first...';
    $('vpsMetaBox').innerHTML = '<p class="muted">Not connected yet.</p>';
    vpsFailoverMedia = null;
  }
  listVideoEntries().then((items) => renderFailoverStorageStatus(items)).catch(() => renderFailoverStorageStatus([]));
  updateGoLiveButton(); updateHomeProgress(); updateLiveHud();
}
$('pairForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = normalizeVpsUrl($('vpsUrlInput').value);
  if (!isAllowedVpsUrl(url)) return showToast('VPS URL must use https://', 'warn');
  appState.vps.url = url; appState.vps.code = $('vpsCodeInput').value.trim().toUpperCase();
  try {
    const data = await vpsFetch('/api/pair', { method: 'POST' });
    appState.vps.connected = true; appState.vps.obsServer = data.obs?.rtmpUrl || ''; appState.vps.obsKey = data.obs?.streamKey || '';
    saveState(); updateVpsUi(data); showToast('VPS connected!', 'ok');
  } catch (err) { appState.vps.connected = false; updateVpsUi(); showToast(`Connection failed: ${err.message}`, 'err'); }
});
$('disconnectVpsBtn').addEventListener('click', () => { appState.vps.connected = false; saveState(); updateVpsUi(); showToast('Disconnected.', 'info'); });
$('copyInstallBtn').addEventListener('click', () => copyToClipboard($('vpsInstallCmd').textContent, 'Setup command'));
$('copyObsServerBtn').addEventListener('click', () => copyToClipboard($('obsServerField').value, 'OBS Server'));
$('copyObsKeyBtn').addEventListener('click', () => copyToClipboard($('obsKeyField').value, 'OBS Key'));

function updateWidgetUrlField() {
  const ov = getActiveLowerThird();
  const params = new URLSearchParams({ title: ov.title, subtitle: ov.subtitle, ticker: ov.ticker, show: ov.enabled ? '1' : '0', live: live.active ? '1' : '0' });
  const full = `${new URL('widget.html', window.location.href)}#${params}`;
  $('widgetUrlField').value = full; $('openWidgetLink').href = full;
}
$('copyWidgetUrlBtn').addEventListener('click', () => copyToClipboard($('widgetUrlField').value, 'Widget URL'));
$('syncWidgetBtn').addEventListener('click', () => { pushWidgetUpdate(); showToast('Overlay updated!', 'ok'); });

// Adaptive Quality & Live Relay
function currentProfile() { return appState.qualityMode !== 'auto' ? (PROFILES.find((p) => p.id === appState.qualityMode) || PROFILES[3]) : PROFILES[Math.max(0, Math.min(3, live.profileIdx))]; }
function applyQualityLabel() { const p = currentProfile(); $('qualityText').textContent = `${appState.qualityMode === 'auto' ? 'Auto' : 'Manual'} (${p.label})`; }
function pickMimeType() {
  for (const c of [
    { mime: 'video/webm;codecs=h264,opus', codec: 'h264' },
    { mime: 'video/webm;codecs=avc1,opus', codec: 'h264' },
    { mime: 'video/webm;codecs=vp9,opus', codec: 'vp9' },
    { mime: 'video/webm;codecs=vp8,opus', codec: 'vp8' },
    { mime: 'video/webm', codec: 'vp8' },
  ]) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(c.mime)) return c;
  }
  return { mime: '', codec: 'vp8' };
}
function clearDelayQueue() {
  if (live.delayTimer) { clearInterval(live.delayTimer); live.delayTimer = null; }
  live.delayQueue = [];
  live.delayQueueBytes = 0;
  const el = $('setBufferStatus');
  if (el) el.textContent = 'Queue: Idle (0 chunks buffered)';
}
function flushDelayQueue() {
  if (!live.active || !live.delayQueue?.length || !live.ws || live.ws.readyState !== WebSocket.OPEN) return;
  const delayMs = Math.max(0, Math.min(15, Number(appState.streamDelaySec) || 0)) * 1000;
  const now = Date.now();
  while (live.delayQueue.length && (now - live.delayQueue[0].ts) >= delayMs) {
    const item = live.delayQueue.shift();
    live.delayQueueBytes = Math.max(0, (live.delayQueueBytes || 0) - item.data.size);
    try { live.ws.send(item.data); live.bytesSentWindow += item.data.size; } catch (_) {}
  }
  const el = $('setBufferStatus');
  if (el) {
    const kb = Math.round((live.delayQueueBytes || 0) / 1024);
    el.textContent = live.delayQueue.length
      ? `Queue: ${live.delayQueue.length} chunks buffered (${kb} KB) • Delay ${Math.round(delayMs / 1000)}s`
      : `Queue: Live (${Math.round(delayMs / 1000)}s delay active)`;
  }
}
function hasVisibleHtmlOverlays() {
  return (appState.scenes || []).some((sc) =>
    (sc.sources || []).some((s) =>
      s.visible && (s.type === 'website' || s.type === 'widget') &&
      (s.props?.localHtmlId || (s.props?.url && isSafeHttpUrl(s.props.url)))
    )
  );
}
async function tryCaptureStageWithHtml(fps) {
  const wrap = $('canvasWrap');
  if (!wrap || !navigator.mediaDevices?.getDisplayMedia) return null;
  if (typeof window.CropTarget?.fromElement !== 'function') {
    showToast('HTML Overlay Stage Capture needs Chrome / Edge / Brave (Region Capture). Using canvas capture.', 'warn');
    return null;
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser', frameRate: { ideal: fps, max: fps } },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
    });
    const track = stream.getVideoTracks()[0];
    if (!track) { stream.getTracks().forEach((t) => t.stop()); return null; }
    if (typeof track.cropTo === 'function') {
      const target = await window.CropTarget.fromElement(wrap);
      await track.cropTo(target);
    }
    if ('contentHint' in track) { try { track.contentHint = 'detail'; } catch (_) {} }
    track.addEventListener('ended', () => {
      if (live.stageCaptureStream === stream) {
        live.stageCaptureStream = null;
        if (live.active && appState.streamMode === 'browser') {
          showToast('Stage capture ended — fell back to canvas capture.', 'warn');
          startRecorderOnWs(pickMimeType().mime);
        }
      }
    });
    return stream;
  } catch (_) {
    showToast('Stage capture skipped — falling back to canvas capture (HTML overlays won’t show).', 'warn');
    return null;
  }
}
function startRecorderOnWs(mime) {
  if (live.recorder) { try { live.recorder.stop(); } catch (_) {} live.recorder = null; }
  if (!live.delayQueue) live.delayQueue = [];
  if (!live.delayTimer) live.delayTimer = setInterval(flushDelayQueue, 200);
  const p = currentProfile();
  const outW = appState.verticalMode ? p.height : p.width;
  const outH = appState.verticalMode ? p.width : p.height;
  const captureTarget = (appState.studioMode && programCanvas) ? programCanvas : canvas;
  captureTarget.width = outW; captureTarget.height = outH;
  const stageTrack = live.stageCaptureStream?.getVideoTracks()?.[0];
  const isStageCapturing = !!(stageTrack && stageTrack.readyState === 'live');
  $('canvasWrap')?.classList.toggle('stage-capturing', isStageCapturing);
  const tracks = isStageCapturing
    ? [stageTrack]
    : [...captureTarget.captureStream(p.fps).getVideoTracks()];
  if (tracks[0] && 'contentHint' in tracks[0] && media.screenStream) {
    try { tracks[0].contentHint = 'detail'; } catch (_) {}
  }
  if (media.audioDest?.stream.getAudioTracks().length) media.audioDest.stream.getAudioTracks().forEach((t) => tracks.push(t));
  // Boost VP8 bitrate slightly (e.g. Firefox fallback) so text/camera stay crisp like H.264/VP9
  const isVp8 = /codecs=vp8/i.test(mime || '') || mime === 'video/webm';
  const vBps = isVp8 ? Math.min(7_500_000, Math.round(p.videoBps * 1.25)) : p.videoBps;
  const opts = { videoBitsPerSecond: vBps, audioBitsPerSecond: p.audioBps }; if (mime) opts.mimeType = mime;
  const rec = new MediaRecorder(new MediaStream(tracks), opts);
  rec.ondataavailable = (ev) => {
    if (!live.active || !ev.data?.size || !live.ws) return;
    const delayMs = Math.max(0, Math.min(15, Number(appState.streamDelaySec) || 0)) * 1000;
    if (delayMs > 0 || live.ws.readyState !== WebSocket.OPEN) {
      live.delayQueue.push({ data: ev.data, ts: Date.now() });
      live.delayQueueBytes = (live.delayQueueBytes || 0) + ev.data.size;
      // Cap buffer at ~48 MB while preserving the WebM init header chunk if possible
      while (live.delayQueueBytes > 48 * 1024 * 1024 && live.delayQueue.length > 2) {
        const dropped = live.delayQueue.splice(1, 1)[0];
        live.delayQueueBytes = Math.max(0, live.delayQueueBytes - dropped.data.size);
      }
      if (live.ws.readyState === WebSocket.OPEN) flushDelayQueue();
      return;
    }
    if (appState.qualityMode === 'auto') {
      const buf = live.ws.bufferedAmount;
      // Keep screen-share text readable: floor at 540p30 when sharing screen
      const minIdx = media.screenStream ? 2 : 0;
      if (buf > 2_000_000 && live.profileIdx > minIdx) { live.profileIdx--; live.stableTicks = 0; applyQualityLabel(); startRecorderOnWs(mime); return; }
      if (buf < 250_000 && ++live.stableTicks >= 35 && live.profileIdx < 3) { live.profileIdx++; live.stableTicks = 0; applyQualityLabel(); startRecorderOnWs(mime); return; }
    }
    live.ws.send(ev.data); live.bytesSentWindow += ev.data.size;
  };
  rec.start(500); live.recorder = rec;
}
function updateGoLiveButton() {
  const btn = $('goLiveBtn');
  if (!btn) return;
  const n = appState.destinations.filter((d) => d.enabled).length;
  btn.disabled = live.active;
  btn.title = !appState.vps.connected ? 'Open Go Live / Schedule Setup (connect VPS to go live)' : n === 0 ? 'Open Go Live / Schedule Setup (add a platform to go live)' : 'Open Go Live / Schedule Setup';
}
async function connectBrowserIngestWs(chosenMime) {
  const { ticket } = await vpsFetch('/api/ws-ticket', { method: 'POST' });
  const ws = new WebSocket(`${normalizeVpsUrl(appState.vps.url).replace(/^http/i, 'ws')}/ws/ingest?ticket=${encodeURIComponent(ticket)}`);
  live.ws = ws;
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket failed')); });
  ws.onclose = () => {
    if (!live.active || appState.streamMode !== 'browser') return;
    logEvent('warn', 'Signal Loss', 'Connection dropped! VPS failover screen active — auto-reconnecting...');
    showToast('Signal lost — reconnecting (stream kept alive on VPS)...', 'warn');
    setTimeout(async () => {
      if (!live.active || appState.streamMode !== 'browser') return;
      try {
        await connectBrowserIngestWs(chosenMime);
        logEvent('info', 'Reconnect', 'Browser feed reconnected to VPS!');
        showToast('Reconnected to live stream!', 'ok');
      } catch (err) {
        logEvent('error', 'Reconnect', `Retry failed: ${err.message}`);
      }
    }, Math.max(1, Math.min(15, Number(appState.reconnectDelaySec) || 3)) * 1000);
  };
  startRecorderOnWs(chosenMime);
}

async function goLive() {
  const targets = appState.destinations.filter((d) => d.enabled).map((d) => ({ id: d.id, name: d.name, url: fullRtmpUrl(d) }));
  if (!targets.length) return showToast('Enable at least one platform first.', 'warn');
  const mode = appState.streamMode, chosen = pickMimeType();
  currentFailoverCount = 0;
  try {
    await vpsFetch('/api/stream/start', {
      method: 'POST',
      body: JSON.stringify({
        mode,
        codecHint: mode === 'obs' ? 'h264' : chosen.codec,
        quality: {
          width: appState.verticalMode ? currentProfile().height : currentProfile().width,
          height: appState.verticalMode ? currentProfile().width : currentProfile().height,
          fps: currentProfile().fps,
          videoBps: currentProfile().videoBps,
          videoKbps: Math.round(currentProfile().videoBps / 1000),
        },
        targets,
        failover: appState.failover,
      }),
    });
    if (mode === 'browser') {
      live.profileIdx = 3; applyQualityLabel();
      const wantStageCap = !!$('glCaptureHtmlCheck')?.checked;
      if (wantStageCap) {
        // Ensure we are on Studio view so #canvasWrap is visible for CropTarget
        openView('studio');
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        live.stageCaptureStream = await tryCaptureStageWithHtml(currentProfile().fps);
      }
      // Set live.active = true BEFORE starting MediaRecorder so the crucial first WebM EBML header chunk is NEVER dropped!
      live.active = true;
      await connectBrowserIngestWs(chosen.mime);
    }
    if (appState.autoRecordOnLive && !localRec) {
      try { $('localRecBtn').click(); } catch (_) {}
    }
    if (appState.audio.bgmAutoStart) maybeAutoStartBgm();
    bitrateHistory = [];
    live.active = true; live.startedAt = Date.now(); live.bytesSentWindow = 0; live.lastSendSample = Date.now();
    $('goLiveBtn').classList.add('hidden'); $('stopLiveBtn').classList.remove('hidden'); $('liveTimerPill').classList.remove('hidden');
    $('stageBadge').textContent = mode === 'obs' ? 'OBS LIVE' : 'LIVE'; $('stageBadge').classList.add('live');
    logEvent('info', 'Stream', `Started live (${mode}) to ${targets.length} platform(s). Failover: ${appState.failover.mode}.`);
    openView('studio'); pushWidgetUpdate(); showToast('You are LIVE!', 'ok');
    live.clockTimer = setInterval(() => {
      const s = Math.floor((Date.now() - live.startedAt) / 1000);
      $('liveTimerText').textContent = `LIVE ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      renderStats();
      const dt = (Date.now() - live.lastSendSample) / 1000;
      if (dt >= 2 && mode === 'browser') {
        live.measuredKbps = Math.round((live.bytesSentWindow * 8) / 1000 / dt);
        $('bitrateText').textContent = `${live.measuredKbps} kbps`;
        bitrateHistory.push(live.measuredKbps);
        if (bitrateHistory.length > 40) bitrateHistory.shift();
        if (window.RelayCastHealth) window.RelayCastHealth.drawBitrateSparkline($('bitrateSparkline'), bitrateHistory, currentProfile().videoBps / 1000);
        live.bytesSentWindow = 0; live.lastSendSample = Date.now();
      }
    }, 1000);
    live.statusTimer = setInterval(async () => {
      try {
        const st = await vpsFetch('/api/status');
        if (mode === 'obs') {
          const kb = st.bitrateKbpsIn || 0;
          $('bitrateText').textContent = `${kb} kbps`;
          bitrateHistory.push(kb);
          if (bitrateHistory.length > 40) bitrateHistory.shift();
          if (window.RelayCastHealth) window.RelayCastHealth.drawBitrateSparkline($('bitrateSparkline'), bitrateHistory, currentProfile().videoBps / 1000);
        }
        if (Object.prototype.hasOwnProperty.call(st, 'failoverMedia')) {
          vpsFailoverMedia = st.failoverMedia || null;
        }
        if (st.failover) {
          currentFailoverCount = st.failover.count || 0;
          manualFailoverActive = !!st.failover.manual;
          if ($('manualFailoverBtn')) {
            $('manualFailoverBtn').classList.toggle('active-brb', manualFailoverActive);
            $('manualFailoverBtn').textContent = manualFailoverActive ? 'Return to Live Feed' : 'Send Live to BRB / Failover';
          }
          if (st.failover.active) $('stageBadge').textContent = manualFailoverActive ? 'BRB ACTIVE' : 'FAILOVER ACTIVE';
          else $('stageBadge').textContent = mode === 'obs' ? 'OBS LIVE' : 'LIVE';
        }
        live.targetStatuses.clear(); for (const t of st.targets || []) live.targetStatuses.set(t.id, t.status);
        renderDestinations(); renderStats();
      } catch (_) {}
    }, 2500);
  } catch (err) {
    logEvent('error', 'Go Live', err.message);
    showToast(`Go Live failed: ${err.message}`, 'err');
    await stopLive();
  }
}
async function stopLive() {
  const dur = live.active && live.startedAt ? Math.floor((Date.now() - live.startedAt) / 1000) : 0;
  if (dur > 0) {
    appState.stats.totalLiveSec = (appState.stats.totalLiveSec || 0) + dur;
    appState.stats.lastSessionSec = dur;
    appState.stats.history.unshift({
      date: new Date().toLocaleString(),
      mode: appState.streamMode,
      targets: appState.destinations.filter((d) => d.enabled).length,
      failovers: currentFailoverCount,
      durationSec: dur,
    });
    if (appState.stats.history.length > 20) appState.stats.history.length = 20;
    logEvent('info', 'Stream', `Ended live stream (${formatHms(dur)}).`);
    saveState();
  }
  // Restore full native HD preview canvas resolution after ending a lower-res stream
  if (canvas) { canvas.width = Math.round(BASE_W * PREVIEW_SCALE); canvas.height = Math.round(BASE_H * PREVIEW_SCALE); }
  live.active = false; clearInterval(live.clockTimer); clearInterval(live.statusTimer); clearDelayQueue();
  if (live.recorder) { try { live.recorder.stop(); } catch (_) {} live.recorder = null; }
  if (live.stageCaptureStream) { try { live.stageCaptureStream.getTracks().forEach((t) => t.stop()); } catch (_) {} live.stageCaptureStream = null; }
  $('canvasWrap')?.classList.remove('stage-capturing');
  if (live.ws) { try { live.ws.close(); } catch (_) {} live.ws = null; }
  if (appState.vps.connected) { try { await vpsFetch('/api/stream/stop', { method: 'POST' }); } catch (_) {} }
  live.targetStatuses.clear();
  $('goLiveBtn').classList.remove('hidden'); $('stopLiveBtn').classList.add('hidden'); $('liveTimerPill').classList.add('hidden');
  $('stageBadge').textContent = 'PREVIEW'; $('stageBadge').classList.remove('live'); $('bitrateText').textContent = '0 kbps';
  canvas.width = Math.round(BASE_W * PREVIEW_SCALE); canvas.height = Math.round(BASE_H * PREVIEW_SCALE);
  const ovC = $('stageOverlayCanvas'); if (ovC) { ovC.width = canvas.width; ovC.height = canvas.height; }
  renderDestinations(); updateGoLiveButton(); pushWidgetUpdate(); renderStats(); renderLogs();
}
// Go Live / Schedule Setup Modal (fill Title, Description, Privacy, Thumbnail & choose Now vs Schedule in 1 click!)
let glMode = 'now';
function syncGlThumbUi() {
  const url = appState.meta?.thumbnail || '';
  const img = $('glThumbImg'), hint = $('glThumbHint'), clr = $('glThumbClrBtn');
  if (img) {
    if (url) { img.src = url; img.classList.remove('hidden'); }
    else { img.removeAttribute('src'); img.classList.add('hidden'); }
  }
  if (hint) hint.classList.toggle('hidden', !!url);
  if (clr) clr.disabled = !url;
}
function setGlMode(mode) {
  glMode = mode === 'schedule' ? 'schedule' : 'now';
  document.querySelectorAll('[data-gl-mode]').forEach((b) => b.classList.toggle('active', b.dataset.glMode === glMode));
  $('glScheduleFields')?.classList.toggle('hidden', glMode !== 'schedule');
  const submit = $('glSubmitBtn');
  if (submit) {
    submit.textContent = glMode === 'schedule' ? 'Save Schedule' : 'Go Live Now';
    const readyLive = appState.vps.connected && appState.destinations.some((d) => d.enabled);
    submit.disabled = glMode === 'now' && !readyLive;
  }
  const st = $('glStatusHint');
  if (st) {
    const n = appState.destinations.filter((d) => d.enabled).length;
    if (glMode === 'schedule') st.textContent = 'Saves title, desc, privacy & thumbnail locally.';
    else if (!appState.vps.connected) st.textContent = 'Connect VPS first (VPS tab) to go live.';
    else if (n === 0) st.textContent = 'Enable at least 1 platform (Platforms tab).';
    else st.textContent = `Ready to stream to ${n} platform(s).`;
  }
}
function openGoLiveModal(initialMode = 'now') {
  if (live.active) return;
  const m = (appState.meta ||= {});
  if ($('glTitleInput')) $('glTitleInput').value = m.title || '';
  if ($('glDescInput')) $('glDescInput').value = m.description || '';
  if ($('glPrivacyInput')) $('glPrivacyInput').value = m.privacy || 'public';
  if ($('glCategoryInput')) $('glCategoryInput').value = m.category || '';
  if ($('glTagsInput')) $('glTagsInput').value = m.tags || '';
  if ($('glSceneSelect')) {
    $('glSceneSelect').innerHTML = appState.scenes.map((sc) => `<option value="${escapeHtml(sc.id)}">${escapeHtml(sc.name)}</option>`).join('');
    $('glSceneSelect').value = appState.activeSceneId;
  }
  if ($('glDateInput') && !$('glDateInput').value && window.RelayCastSchedule) {
    $('glDateInput').value = window.RelayCastSchedule.defaultStartLocalValue(2);
  }
  syncGlThumbUi();
  if ($('glCaptureHtmlCheck')) $('glCaptureHtmlCheck').checked = hasVisibleHtmlOverlays();
  if ($('glCaptureHtmlWrap')) $('glCaptureHtmlWrap').classList.toggle('hidden', glMode !== 'now');
  setGlMode(initialMode);
  $('goLiveModal')?.classList.remove('hidden');
}
function closeGoLiveModal() {
  $('goLiveModal')?.classList.add('hidden');
}
function syncMetaFromModal() {
  const m = (appState.meta ||= {});
  if ($('glTitleInput')) m.title = $('glTitleInput').value;
  if ($('glDescInput')) m.description = $('glDescInput').value;
  if ($('glPrivacyInput')) m.privacy = $('glPrivacyInput').value;
  if ($('glCategoryInput')) m.category = $('glCategoryInput').value;
  if ($('glTagsInput')) m.tags = $('glTagsInput').value;
  if ($('metaTitleInput')) $('metaTitleInput').value = m.title || '';
  if ($('metaDescInput')) $('metaDescInput').value = m.description || '';
  if ($('metaPrivacyInput')) $('metaPrivacyInput').value = m.privacy || 'public';
  if ($('metaCategoryInput')) $('metaCategoryInput').value = m.category || '';
  if ($('metaTagsInput')) $('metaTagsInput').value = m.tags || '';
  saveState();
}
function encodeModalThumb(srcEl) {
  const off = document.createElement('canvas'); off.width = 1280; off.height = 720;
  const octx = off.getContext('2d');
  octx.fillStyle = '#090d16'; octx.fillRect(0, 0, 1280, 720);
  const sw = srcEl.naturalWidth || srcEl.videoWidth || srcEl.width || 1280;
  const sh = srcEl.naturalHeight || srcEl.videoHeight || srcEl.height || 720;
  const sr = sw / sh, tr = 1280 / 720;
  let dx = 0, dy = 0, dw = 1280, dh = 720;
  if (sr > tr) { dw = 720 * sr; dx = (1280 - dw) / 2; } else { dh = 1280 / sr; dy = (720 - dh) / 2; }
  octx.drawImage(srcEl, dx, dy, dw, dh);
  let url = off.toDataURL('image/jpeg', 0.86);
  if (url.length > 1_800_000) url = off.toDataURL('image/jpeg', 0.68);
  return url;
}
$('goLiveBtn').addEventListener('click', () => openGoLiveModal('now'));
$('glCloseBtn')?.addEventListener('click', closeGoLiveModal);
$('glCancelBtn')?.addEventListener('click', closeGoLiveModal);
$('goLiveModal')?.addEventListener('click', (e) => { if (e.target.id === 'goLiveModal') closeGoLiveModal(); });
document.querySelectorAll('[data-gl-mode]').forEach((b) => b.addEventListener('click', () => setGlMode(b.dataset.glMode)));
$('glThumbCapBtn')?.addEventListener('click', () => {
  try {
    appState.meta.thumbnail = encodeModalThumb(canvas);
    saveState(); syncGlThumbUi();
    if ($('thumbPreviewImg')) { $('thumbPreviewImg').src = appState.meta.thumbnail; $('thumbPreviewImg').classList.remove('hidden'); }
    $('thumbEmptyHint')?.classList.add('hidden');
    showToast('Captured thumbnail (1280×720)!', 'ok');
  } catch (err) { showToast(`Could not capture: ${err.message}`, 'warn'); }
});
$('glThumbInput')?.addEventListener('change', (e) => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    const im = new Image();
    im.onload = () => {
      appState.meta.thumbnail = encodeModalThumb(im);
      saveState(); syncGlThumbUi();
      if ($('thumbPreviewImg')) { $('thumbPreviewImg').src = appState.meta.thumbnail; $('thumbPreviewImg').classList.remove('hidden'); }
      $('thumbEmptyHint')?.classList.add('hidden');
      showToast('Thumbnail uploaded!', 'ok');
    };
    im.src = String(r.result);
  };
  r.readAsDataURL(f);
});
$('glThumbClrBtn')?.addEventListener('click', () => {
  delete appState.meta.thumbnail;
  saveState(); syncGlThumbUi();
});
$('glCopyBtn')?.addEventListener('click', () => {
  syncMetaFromModal();
  const m = appState.meta;
  copyToClipboard(`Title: ${m.title || ''}\nDescription: ${m.description || ''}\nPrivacy: ${m.privacy || 'public'}\nCategory: ${m.category || ''}\nTags: ${m.tags || ''}`, 'Stream info');
});
$('glSubmitBtn')?.addEventListener('click', () => {
  syncMetaFromModal();
  if (glMode === 'schedule') {
    const title = (appState.meta.title || '').trim();
    const dtVal = $('glDateInput')?.value;
    if (!title) return showToast('Enter a Stream Title first.', 'warn');
    if (!dtVal) return showToast('Pick a Date & Time.', 'warn');
    const startAt = new Date(dtVal).getTime();
    if (!Number.isFinite(startAt)) return showToast('Invalid Date & Time.', 'err');
    if (!Array.isArray(appState.schedules)) appState.schedules = [];
    appState.schedules.push({
      id: uid('sch'),
      title,
      description: (appState.meta.description || '').trim(),
      privacy: appState.meta.privacy || 'public',
      category: (appState.meta.category || '').trim(),
      tags: (appState.meta.tags || '').trim(),
      thumbnail: appState.meta.thumbnail || '',
      startAt,
      sceneId: $('glSceneSelect')?.value || appState.activeSceneId,
      action: $('glActionSelect')?.value || 'notify',
      warned5: false,
      triggered: false,
    });
    saveState();
    closeGoLiveModal();
    // Refresh Pro -> Prep list if mounted
    document.querySelector('[data-cat="pro"]')?.click();
    document.querySelector('[data-pro-sub="prep"]')?.click();
    showToast(`Scheduled "${title}"!`, 'ok');
    return;
  }
  closeGoLiveModal();
  goLive();
});
$('stopLiveBtn').addEventListener('click', stopLive);

function refreshAllUi() {
  $('vpsUrlInput').value = appState.vps.url;
  $('vpsCodeInput').value = appState.vps.code;
  $('streamModeSelect').value = appState.streamMode;
  $('qualityModeSelect').value = appState.qualityMode;
  $('toggleWidgetPreviewBtn').textContent = `Widgets: ${appState.showWidgetFrames ? 'On' : 'Off'}`;
  const theme = COLOR_THEMES.find((t) => t.id === appState.themeId) || COLOR_THEMES[0];
  document.documentElement.style.setProperty('--accent', theme.accent);
  document.documentElement.style.setProperty('--accent-soft', hexToRgba(theme.accent, 0.16));
  renderThemesAndPresets();
  applyAudioUi();
  applyQualityLabel();
  renderScenes();
  updateLiveHud();
  renderSources();
  renderInspector();
  renderPlugins();
  renderDestinations();
  updateWidgetUrlField();
  updateHomeProgress();
  updateLayoutLockUi();
  $('failoverModeSelect').value = appState.failover.mode || 'animated';
  $('failoverTextInput').value = appState.failover.text || 'Reconnecting... Please wait';
  $('failoverTimeoutInput').value = appState.failover.timeoutSec || 6;
  renderStats();
  renderLogs();
  renderVideoLibrary();
  renderBgmLibrary();
  renderSfxPads();
  renderFxControls();
  if ($('bgmVolSlider')) {
    $('bgmVolSlider').value = appState.audio.bgmVol ?? 45;
    $('bgmVolVal').textContent = `${appState.audio.bgmVol ?? 45}%`;
  }
  if ($('bgmLoopCheck')) $('bgmLoopCheck').checked = appState.audio.bgmLoop !== false;
  syncBgmMonitorUi();
  if ($('audioDuckToggle')) $('audioDuckToggle').checked = appState.audio.ducking !== false;
  if ($('noiseCleanToggle')) $('noiseCleanToggle').checked = appState.audio.noiseClean !== false;
  if ($('voicePresetSelect')) $('voicePresetSelect').value = appState.audio.voicePreset || 'podcast';
  if ($('noiseGateSlider')) {
    $('noiseGateSlider').value = appState.audio.noiseGate ?? 8;
    $('noiseGateVal').textContent = `${appState.audio.noiseGate ?? 8}%`;
  }
  updateStudioModeUi();
  refreshMicDevices();
  // Auto-restore microphone if it was ON before refresh and browser already granted permission
  if (appState.audio.micWanted && !media.micStream && navigator.permissions?.query) {
    navigator.permissions.query({ name: 'microphone' }).then((res) => {
      if (res.state === 'granted') toggleMicCapture(true);
    }).catch(() => {});
  }
  if (appState.chatUrl && $('chatUrlInput')) {
    $('chatUrlInput').value = appState.chatUrl;
  }
}
refreshAllUi();
// Restore last active view & studio category so refresh never kicks you back to Home
if (appState.lastView && document.getElementById(`tab-${appState.lastView}`)) {
  openView(appState.lastView);
}
if (appState.lastCategory && document.getElementById(`cat-${appState.lastCategory}`)) {
  openCategory(appState.lastCategory);
}

// Rehydrate IndexedDB photo/GIF blob URLs after refresh (temporary blob: URLs expire on reload)
async function rehydrateMediaBlobs() {
  try {
    for (const sc of appState.scenes) {
      for (const s of sc.sources) {
        if (s.type === 'image' && s.props?.mediaId) {
          const blob = await getVideoBlob(s.props.mediaId);
          if (blob) s.props.src = URL.createObjectURL(blob);
        }
        if (s.type === 'slideshow' && Array.isArray(s.props?.slideIds) && s.props.slideIds.length) {
          const urls = [];
          for (const id of s.props.slideIds) {
            const blob = await getVideoBlob(id);
            if (blob) urls.push(URL.createObjectURL(blob));
          }
          if (urls.length) s.props.slides = urls;
        }
      }
    }
    const foId = appState.slotMedia?.failover;
    if (foId) {
      const blob = await getVideoBlob(foId);
      if (blob && (blob.type || '').startsWith('image/')) {
        const img = new Image();
        img.src = URL.createObjectURL(blob);
        slotImageCache.set(foId, img);
      }
    }
  } catch (_) {}
}
rehydrateMediaBlobs();

// Flush state reliably before tab hide/unload
window.addEventListener('beforeunload', saveState);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveState();
});

// Auto-connect & keep reconnecting to VPS while the tunnel is running
function tryAutoConnectVps() {
  if (!appState.vps.url || !appState.vps.code) return;
  vpsFetch('/api/status')
    .then((data) => {
      const wasOff = !appState.vps.connected;
      appState.vps.connected = true;
      appState.vps.obsServer = data.obs?.rtmpUrl || appState.vps.obsServer || '';
      appState.vps.obsKey = data.obs?.streamKey || appState.vps.obsKey || '';
      saveState();
      updateVpsUi(data);
      if (wasOff) showToast('VPS tunnel connected!', 'ok');
    })
    .catch(() => {
      if (appState.vps.connected) {
        appState.vps.connected = false;
        updateVpsUi();
      }
    });
}

if (appState.vps.url && appState.vps.code) {
  tryAutoConnectVps();
} else {
  updateVpsUi();
}
// Periodically retry pairing while offline so restarting tunnel reconnects automatically
setInterval(() => {
  if (appState.vps.url && appState.vps.code && !appState.vps.connected) {
    tryAutoConnectVps();
  }
}, 15000);

// === PRO STUDIO UPGRADES: Manual BRB, Audio, Latency, Sparkline, VPS Logs, ZIP Bundle, Remote & PWA ===
if ($('failoverUseAudioCheck')) {
  $('failoverUseAudioCheck').checked = appState.failover.useAudio !== false;
  $('failoverUseAudioCheck').addEventListener('change', (e) => {
    appState.failover.useAudio = e.target.checked;
    saveState();
    showToast(e.target.checked ? 'Failover video audio enabled.' : 'Failover video will be silent.', 'info');
  });
}
if ($('autoRecordOnLiveCheck')) {
  $('autoRecordOnLiveCheck').checked = !!appState.autoRecordOnLive;
  $('autoRecordOnLiveCheck').addEventListener('change', (e) => {
    appState.autoRecordOnLive = e.target.checked;
    saveState();
    showToast(e.target.checked ? 'Auto-record enabled on Go Live!' : 'Auto-record disabled.', 'info');
  });
}
if ($('transitionStyleSelect')) {
  $('transitionStyleSelect').value = appState.transitionStyle || 'fade';
  if ($('transitionTypeSelect')) $('transitionTypeSelect').value = appState.transitionStyle || 'fade';
  $('transitionStyleSelect').addEventListener('change', (e) => {
    appState.transitionStyle = e.target.value;
    if ($('transitionTypeSelect')) $('transitionTypeSelect').value = e.target.value;
    saveState();
    showToast(`Transition set to ${e.target.value.toUpperCase()}`, 'info');
  });
  $('transitionTypeSelect')?.addEventListener('change', (e) => {
    appState.transitionStyle = e.target.value;
    $('transitionStyleSelect').value = e.target.value;
    saveState();
  });
}
if ($('manualFailoverBtn')) {
  $('manualFailoverBtn').addEventListener('click', async () => {
    if (!live.active) {
      previewFailover = !previewFailover;
      $('previewFailoverBtn').textContent = previewFailover ? 'Exit Failover Preview' : 'Preview Failover Screen';
      showToast('Go Live first to push BRB to viewers (showing local preview instead).', 'info');
      return;
    }
    try {
      const next = !manualFailoverActive;
      const st = await vpsFetch('/api/failover/manual', {
        method: 'POST',
        body: JSON.stringify({ active: next, mode: appState.failover.mode, text: appState.failover.text, useAudio: appState.failover.useAudio !== false }),
      });
      manualFailoverActive = !!st.failover?.manual;
      $('manualFailoverBtn').classList.toggle('active-brb', manualFailoverActive);
      $('manualFailoverBtn').textContent = manualFailoverActive ? 'Return to Live Feed' : 'Send Live to BRB / Failover';
      showToast(manualFailoverActive ? 'Viewers now see BRB / Failover screen!' : 'Returned to live feed!', 'ok');
    } catch (err) {
      showToast(`Manual BRB failed: ${err.message}`, 'err');
    }
  });
}
if ($('testLatencyBtn')) {
  $('testLatencyBtn').addEventListener('click', async () => {
    const out = $('latencyResultText');
    if (!appState.vps.url) { if (out) out.textContent = 'Enter your VPS HTTPS URL in the VPS tab first.'; return showToast('Configure VPS URL first.', 'warn'); }
    if (out) out.textContent = 'Testing VPS latency (3 pings)...';
    try {
      const res = await window.RelayCastHealth.runVpsLatencyTest(normalizeVpsUrl(appState.vps.url), 3);
      if (out) out.innerHTML = `Avg <strong>${res.avgMs} ms</strong> (jitter ${res.jitterMs} ms) — <strong>${escapeHtml(res.rating)}</strong>`;
      showToast(`VPS ping: ${res.avgMs} ms (${res.rating})`, res.avgMs < 260 ? 'ok' : 'warn');
    } catch (err) {
      if (out) out.textContent = `Test failed: ${err.message}`;
      showToast(`Latency test failed: ${err.message}`, 'err');
    }
  });
}
if (window.RelayCastHealth && $('bitrateSparkline')) {
  window.RelayCastHealth.drawBitrateSparkline($('bitrateSparkline'), bitrateHistory, currentProfile().videoBps / 1000);
}
if ($('quickAlertBtn')) {
  const alertCycle = [
    ['follow', 'New Follower!', 'Welcome to the live stream!'],
    ['like', 'Stream Liked!', 'Thanks for the support!'],
    ['sub', 'New Subscriber!', 'Thank you for subscribing!'],
    ['donation', 'Super Chat!', 'Appreciate the awesome tip!'],
  ];
  let alertIdx = 0;
  $('quickAlertBtn').addEventListener('click', () => {
    const [type, title, sub] = alertCycle[alertIdx % alertCycle.length];
    alertIdx++;
    triggerViewerAlert(type, title, sub);
  });
}
if ($('refreshVpsLogsBtn')) {
  $('refreshVpsLogsBtn').addEventListener('click', async () => {
    const box = $('vpsLogsList');
    if (!appState.vps.connected) {
      if (box) box.innerHTML = '<p class="muted small">Connect your VPS first to inspect relay logs.</p>';
      return showToast('VPS not connected.', 'warn');
    }
    try {
      const data = await vpsFetch('/api/logs');
      const logs = Array.isArray(data.logs) ? data.logs : [];
      if (!logs.length) { box.innerHTML = '<p class="muted small">No VPS relay events yet.</p>'; return; }
      box.innerHTML = logs.map((l) => `
        <div class="log-item ${escapeHtml(l.level || 'info')}">
          <div><strong>[${escapeHtml(l.source || 'vps')}]</strong> ${escapeHtml(l.msg || '')}</div>
          <span class="log-meta">${escapeHtml((l.ts || '').slice(11, 19))}</span>
        </div>`).join('');
      showToast(`Loaded ${logs.length} VPS log events.`, 'ok');
    } catch (err) {
      showToast(`Could not load VPS logs: ${err.message}`, 'err');
    }
  });
}

// IndexedDB Storage Meter & Zero-Dependency Media Bundle (.zip)
async function refreshStorageMeter() {
  if (!window.RelayCastStorage || !$('storageMeterLabel')) return;
  try {
    const entries = await listVideoEntries();
    const rep = await window.RelayCastStorage.computeStorageReport(entries);
    $('storageMeterLabel').textContent = `${rep.usedLabel} / ${rep.quotaLabel} (${rep.count} files)`;
    if ($('storageMeterFill')) $('storageMeterFill').style.width = `${Math.max(rep.count ? 2 : 0, rep.pct)}%`;
    if ($('storageMeterDetail')) {
      const fmt = window.RelayCastStorage.formatBytes;
      $('storageMeterDetail').innerHTML = `Videos: <strong>${fmt(rep.byKind.video)}</strong> • Photos/GIF: <strong>${fmt((rep.byKind.photo || 0) + (rep.byKind.gif || 0))}</strong> • Audio/SFX: <strong>${fmt((rep.byKind.audio || 0) + (rep.byKind.sfx || 0))}</strong> • Gifts: <strong>${fmt(rep.byKind.gift)}</strong>`;
    }
  } catch (_) {}
}
refreshStorageMeter();

if ($('exportZipBundleBtn')) {
  $('exportZipBundleBtn').addEventListener('click', async () => {
    if (!window.RelayCastStorage) return showToast('Backup module missing.', 'err');
    try {
      showToast('Packing settings + local media into .zip bundle...', 'info');
      const includeKeys = $('backupIncludeKeys')?.checked;
      const backupObj = {
        format: 'relaycast_full_backup', version: 3, exportedAt: new Date().toISOString(),
        scenes: appState.scenes, activeSceneId: appState.activeSceneId, programSceneId: appState.programSceneId,
        studioMode: appState.studioMode, layoutLocked: appState.layoutLocked,
        lastView: appState.lastView, lastCategory: appState.lastCategory,
        plugins: appState.plugins, themeId: appState.themeId, audio: appState.audio,
        qualityMode: appState.qualityMode, streamMode: appState.streamMode,
        showWidgetFrames: appState.showWidgetFrames, failover: appState.failover,
        transitionStyle: appState.transitionStyle, autoRecordOnLive: appState.autoRecordOnLive,
        slotMedia: appState.slotMedia, chatUrl: appState.chatUrl, stats: appState.stats,
        fx: appState.fx, defaultLayoutOverrides: appState.defaultLayoutOverrides, customLayouts: appState.customLayouts,
        schedules: appState.schedules || [],
        destinations: includeKeys ? appState.destinations : appState.destinations.map(({ key, ...rest }) => ({ ...rest, key: '' })),
      };
      const entries = await listVideoEntries();
      const files = [
        { name: 'backup.json', data: new TextEncoder().encode(JSON.stringify(backupObj, null, 2)) },
        { name: 'media_manifest.json', data: new TextEncoder().encode(JSON.stringify(entries, null, 2)) },
      ];
      for (const e of entries) {
        const blob = await getVideoBlob(e.id);
        if (!blob) continue;
        const buf = new Uint8Array(await blob.arrayBuffer());
        files.push({ name: `media/${e.id}`, data: buf });
      }
      const zipBlob = window.RelayCastStorage.buildZipBlob(files);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(zipBlob);
      a.download = `relaycast-bundle-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      setBackupMsg(`Exported .zip bundle (${entries.length} media files, ${window.RelayCastStorage.formatBytes(zipBlob.size)}).`);
      showToast('Full Media Bundle (.zip) exported!', 'ok');
    } catch (err) {
      showToast(`ZIP export failed: ${err.message}`, 'err');
    }
  });
}

if ($('importZipBundleInput')) {
  $('importZipBundleInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !window.RelayCastStorage) return;
    try {
      const files = window.RelayCastStorage.parseZipStore(await file.arrayBuffer());
      const dec = new TextDecoder();
      const bFile = files.find((f) => f.name === 'backup.json');
      const mFile = files.find((f) => f.name === 'media_manifest.json');
      if (!bFile) throw new Error('backup.json not found in ZIP bundle');
      const manifest = mFile ? JSON.parse(dec.decode(mFile.data)) : [];
      const db = await openMediaDb();
      let restoredCount = 0;
      for (const meta of manifest) {
        const mf = files.find((f) => f.name === `media/${meta.id}`);
        if (!mf) continue;
        const blob = new Blob([mf.data], { type: meta.type || 'application/octet-stream' });
        await new Promise((resolve, reject) => {
          const tx = db.transaction(MEDIA_STORE, 'readwrite');
          tx.objectStore(MEDIA_STORE).put({ ...meta, blob });
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
        restoredCount++;
      }
      importAnyBackupOrObs(JSON.parse(dec.decode(bFile.data)));
      await renderVideoLibrary();
      await refreshStorageMeter();
      showToast(`Restored settings + ${restoredCount} media file(s) from .zip bundle!`, 'ok');
    } catch (err) {
      showToast(`ZIP import failed: ${err.message}`, 'err');
    }
  });
}

// Touch-Friendly Phone Remote Control Mode (?remote=1)
function renderRemoteOverlay() {
  const grid = $('remoteScenesGrid');
  if (!grid) return;
  grid.innerHTML = '';
  for (const sc of appState.scenes) {
    const b = document.createElement('button');
    b.className = `btn btn-lg ${sc.id === appState.activeSceneId ? 'btn-primary' : 'btn-ghost'}`;
    b.textContent = sc.name;
    b.addEventListener('click', () => {
      appState.activeSceneId = sc.id;
      saveState(); renderScenes(); renderSources(); renderRemoteOverlay();
      showToast(`Switched to ${sc.name}`, 'info');
    });
    grid.appendChild(b);
  }
  if ($('remoteMicBtn')) $('remoteMicBtn').textContent = appState.audio.micMuted ? 'Mic: Muted' : (hasActiveMic() ? 'Mic: LIVE' : 'Mic: Off');
  if ($('remoteCamBtn')) $('remoteCamBtn').textContent = media.camStream ? 'Cam: LIVE' : 'Cam: Off';
  if ($('remoteBrbBtn')) $('remoteBrbBtn').textContent = manualFailoverActive || previewFailover ? 'BRB: ON' : 'BRB / Failover';
  if ($('remoteStatusLine')) $('remoteStatusLine').textContent = `${live.active ? 'LIVE' : 'Standby'} • ${appState.vps.connected ? 'VPS Online' : 'VPS Offline'}`;
}
function openRemoteMode(on) {
  const ov = $('remoteOverlay');
  if (!ov) return;
  ov.classList.toggle('hidden', !on);
  if (on) renderRemoteOverlay();
}
if ($('openRemoteBtn')) $('openRemoteBtn').addEventListener('click', () => openRemoteMode(true));
if ($('exitRemoteBtn')) $('exitRemoteBtn').addEventListener('click', () => openRemoteMode(false));
if ($('remoteMicBtn')) $('remoteMicBtn').addEventListener('click', () => { $('hudMicChip')?.click(); setTimeout(renderRemoteOverlay, 120); });
if ($('remoteCamBtn')) $('remoteCamBtn').addEventListener('click', () => { $('hudCamChip')?.click(); setTimeout(renderRemoteOverlay, 250); });
if ($('remoteBrbBtn')) $('remoteBrbBtn').addEventListener('click', () => { $('manualFailoverBtn')?.click(); setTimeout(renderRemoteOverlay, 200); });
if ($('remoteAlertBtn')) $('remoteAlertBtn').addEventListener('click', () => $('quickAlertBtn')?.click());
if ($('remoteGoLiveBtn')) $('remoteGoLiveBtn').addEventListener('click', () => { if (live.active) stopLive(); else goLive(); setTimeout(renderRemoteOverlay, 400); });
document.querySelectorAll('[data-remote-gift]').forEach((b) => b.addEventListener('click', () => triggerGiftBurst(b.dataset.remoteGift)));
document.querySelectorAll('[data-remote-sfx]').forEach((b) => b.addEventListener('click', () => { if (typeof playSfx === 'function') playSfx(b.dataset.remoteSfx); }));
if (new URLSearchParams(window.location.search).get('remote') === '1') {
  openRemoteMode(true);
}

// Real-time Chroma Key sync for local HTML/folder sandboxed iframes.
// Chromium ignores SVG filter:url(#...) applied from parent onto an <iframe>, so we send
// the chroma settings into sandbox.js via postMessage where the filter runs on the real inner DOM.
function syncIframeChromaFilter(sourceId, entry, p) {
  entry.frame.style.filter = '';
  if (!entry.isLocal) return;
  const payload = getChromaPayload(p);
  const key = `${payload.enabled ? 1 : 0}|${payload.color}|${payload.similarity}|${payload.smoothness}`;
  if (entry.chromaKey === key) return;
  try {
    entry.frame.contentWindow?.postMessage(payload, '*');
    entry.chromaKey = key;
  } catch (_) {}
}

// Universal DOM Move/Resize selection box for all non-iframe sources (Mic, Camera, Screen, Image, Text, Lower-Third, etc.)
function initSourceSelectionBox() {
  const box = $('sourceSelectionBox');
  const resizeH = $('sourceSelResize');
  if (!box) return;
  const startDrag = (ev, mode) => {
    const s = selectedSource();
    if (!s || !s.visible || s.locked || live.active || appState.layoutLocked || previewFailover || drawModeOn || pickingChromaForSourceId) return;
    ev.preventDefault();
    ev.stopPropagation();
    const pt = canvasCoords(ev);
    dragState = { mode, sourceId: s.id, startX: pt.x, startY: pt.y, origX: s.x, origY: s.y, origW: s.w, origH: s.h };
    canvas.classList.add('dragging');
    $('canvasWrap')?.classList.add('dragging-source');
  };
  box.addEventListener('pointerdown', (ev) => {
    if (ev.target === resizeH) return;
    startDrag(ev, 'move');
  });
  resizeH?.addEventListener('pointerdown', (ev) => startDrag(ev, 'resize'));
}
initSourceSelectionBox();

function syncSourceSelectionBox() {
  const box = $('sourceSelectionBox');
  if (!box) return;
  const sel = selectedSource();
  const isIframeType = sel && (sel.type === 'website' || sel.type === 'widget') && !websiteTabStreams.has(sel.id) && ((sel.props?.localHtmlId && localHtmlCache.has(sel.props.localHtmlId)) || (sel.type === 'website' && sel.props?.url && isSafeHttpUrl(sel.props.url)));
  if (!sel || !sel.visible || live.active || previewFailover || drawModeOn || pickingChromaForSourceId || isIframeType) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.classList.toggle('locked', !!(appState.layoutLocked || sel.locked));
  box.style.left = `${(sel.x / BASE_W) * 100}%`;
  box.style.top = `${(sel.y / BASE_H) * 100}%`;
  box.style.width = `${(sel.w / BASE_W) * 100}%`;
  box.style.height = `${(sel.h / BASE_H) * 100}%`;
  box.style.transform = sel.rotation ? `rotate(${sel.rotation}deg)` : '';
}

function removeIframeChromaFilter(_sourceId) {}

// Synchronize live positioned <iframe> overlays for Website URL sources (only when NOT captured to canvas)
function syncWebsiteIframes() {
  const host = $('websiteLayerHost');
  if (!host) return;
  const sc = activeScene();
  const activeIds = new Set();
  const showIframes = !previewFailover && sc;
  if (showIframes) {
    for (let srcIdx = 0; srcIdx < sc.sources.length; srcIdx++) {
      const s = sc.sources[srcIdx];
      if ((s.type !== 'website' && s.type !== 'widget') || !s.visible) continue;
      const p = s.props || {};
      if (websiteTabStreams.has(s.id)) continue;

      const hasLocal = !!p.localHtmlId;
      const hasWeb = s.type === 'website' && !!p.url && isSafeHttpUrl(p.url);
      if (!hasLocal && !hasWeb) continue;

      if (hasLocal && !localHtmlCache.has(p.localHtmlId) && !localHtmlLoading.has(p.localHtmlId)) {
        localHtmlLoading.add(p.localHtmlId);
        getVideoBlob(p.localHtmlId).then(async (blob) => {
          if (blob) localHtmlCache.set(p.localHtmlId, parseCachedLocalBundle(await blob.text()));
        }).finally(() => localHtmlLoading.delete(p.localHtmlId));
        continue;
      }
      if (hasLocal && !localHtmlCache.has(p.localHtmlId)) continue;

      activeIds.add(s.id);
      const modeKey = hasLocal ? `html:${p.localHtmlId}` : `url:${p.url}`;
      let entry = websiteFrameEls.get(s.id);
      if (!entry || entry.key !== modeKey) {
        if (entry) { try { entry.wrap.remove(); } catch (_) {} }
        const wrap = document.createElement('div');
        wrap.className = 'website-embed-wrap';
        const frame = document.createElement('iframe');
        frame.className = 'website-embed-frame';
        let bundle = null;
        if (hasLocal) {
          bundle = localHtmlCache.get(p.localHtmlId);
          // Trusted first-party sandbox.html hosts the overlay inside a nested <iframe sandbox="allow-scripts allow-forms" srcdoc="...">
          // so user JS stays strictly opaque-origin (NO access to stream keys, cookies, or localStorage), while Chromium
          // properly renders SVG chroma filters, animations, and images without blanking.
          frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
          frame.setAttribute('referrerpolicy', 'no-referrer');
          frame.src = 'sandbox.html?v=20261231bm';
        } else {
          frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
          frame.setAttribute('referrerpolicy', 'no-referrer');
          frame.src = p.url;
        }
        wrap.appendChild(frame);
        const moveH = document.createElement('div');
        moveH.className = 'website-drag-handle';
        moveH.textContent = 'Move';
        moveH.title = 'Drag to move website/widget';
        moveH.addEventListener('pointerdown', (ev) => {
          if (live.active || appState.layoutLocked || previewFailover || s.locked) return;
          ev.preventDefault(); ev.stopPropagation();
          const pt = canvasCoords(ev);
          selectedSourceId = s.id;
          dragState = { mode: 'move', sourceId: s.id, startX: pt.x, startY: pt.y, origX: s.x, origY: s.y, origW: s.w, origH: s.h };
          canvas.classList.add('dragging');
          $('canvasWrap')?.classList.add('dragging-source');
          try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
          renderSources(); renderInspector();
        });
        const resizeH = document.createElement('div');
        resizeH.className = 'website-resize-handle';
        resizeH.title = 'Drag to resize website/widget';
        resizeH.addEventListener('pointerdown', (ev) => {
          if (live.active || appState.layoutLocked || previewFailover || s.locked) return;
          ev.preventDefault(); ev.stopPropagation();
          const pt = canvasCoords(ev);
          selectedSourceId = s.id;
          dragState = { mode: 'resize', sourceId: s.id, startX: pt.x, startY: pt.y, origX: s.x, origY: s.y, origW: s.w, origH: s.h };
          canvas.classList.add('dragging');
          $('canvasWrap')?.classList.add('dragging-source');
          try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
          renderSources(); renderInspector();
        });
        wrap.appendChild(moveH);
        wrap.appendChild(resizeH);
        host.appendChild(wrap);
        entry = { wrap, frame, key: modeKey, bundle, isLocal: hasLocal };
        websiteFrameEls.set(s.id, entry);
      }
      const wrap = entry.wrap;
      wrap.style.zIndex = String(10 + srcIdx);
      wrap.classList.toggle('selected-src', selectedSourceId === s.id && !live.active && !appState.layoutLocked && !previewFailover && !s.locked);
      const zoom = Math.max(0.25, Math.min(3, (Number(p.zoom) || 100) / 100));
      wrap.style.left = `${(s.x / BASE_W) * 100}%`;
      wrap.style.top = `${(s.y / BASE_H) * 100}%`;
      wrap.style.width = `${(s.w / BASE_W) * 100}%`;
      wrap.style.height = `${(s.h / BASE_H) * 100}%`;
      wrap.style.opacity = String(Math.max(0, Math.min(1, (s.opacity ?? 100) / 100)));
      wrap.style.transform = s.rotation ? `rotate(${s.rotation}deg)` : '';
      wrap.style.borderRadius = p.shape === 'circle' || p.shape === 'oval' ? '50%' : p.shape === 'pill' ? '999px' : p.shape === 'squircle' ? '28%' : p.shape === 'rect' ? '0' : '12px';
      wrap.style.clipPath = p.shape === 'hexagon' ? 'polygon(24% 0%, 76% 0%, 100% 50%, 76% 100%, 24% 100%, 0% 50%)'
        : p.shape === 'diamond' ? 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)'
        : p.shape === 'octagon' ? 'polygon(22% 0%, 78% 0%, 100% 22%, 100% 78%, 78% 100%, 22% 100%, 0% 78%, 0% 22%)'
        : '';
      wrap.style.border = Number(p.borderWidth) > 0 && !p.chromaEnabled ? `${Math.max(1, Math.round(Number(p.borderWidth) * 0.6))}px solid ${p.borderColor || p.accent || '#38bdf8'}` : 'none';
      wrap.style.mixBlendMode = p.blendBg === 'screen' ? 'screen' : p.blendBg === 'multiply' ? 'multiply' : 'normal';
      wrap.classList.toggle('interactive', !!p.interactive);
      entry.frame.style.width = `${100 / zoom}%`;
      entry.frame.style.height = `${100 / zoom}%`;
      entry.frame.style.transform = `scale(${zoom})`;
      syncIframeChromaFilter(s.id, entry, p);
    }
  }
  for (const [id, entry] of websiteFrameEls.entries()) {
    if (!activeIds.has(id)) {
      try { entry.wrap.remove(); } catch (_) {}
      removeIframeChromaFilter(id);
      websiteFrameEls.delete(id);
    }
  }
}

// Wire 1-click Copy buttons on Home VPS 24/7 & Permanent Tunnel Guide
document.querySelectorAll('.copy-cmd-btn[data-copy-target]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const el = $(btn.dataset.copyTarget);
    if (!el) return;
    copyToClipboard(el.textContent.trim(), 'Command');
    const orig = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = orig; }, 1600);
  });
});

// Register PWA Service Worker (installable desktop/mobile web app, network-first updates)
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// === STREAMER PRO SUITE (16 Options) ===
(function initProSuite() {
  if (!appState.overlays) appState.overlays = createDefaultState().overlays;
  if (!appState.meta) appState.meta = createDefaultState().meta;
  if (!appState.hotkeys) appState.hotkeys = createDefaultState().hotkeys;

  // Sub-tabs
  document.querySelectorAll('#proSubtabs [data-pro-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#proSubtabs .subtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.pro-subpane').forEach((p) => p.classList.toggle('hidden', p.id !== `proSub-${btn.dataset.proSub}`));
      if (btn.dataset.proSub === 'broadcast') refreshProBroadcastLists();
      if (btn.dataset.proSub === 'prep') renderPreStreamChecklist();
    });
  });

  // 1. Goal Bar
  const g = appState.overlays.goal || (appState.overlays.goal = { enabled: false, title: 'Follower Goal', current: 65, target: 100 });
  if ($('ovGoalEnabled')) {
    $('ovGoalEnabled').checked = !!g.enabled;
    $('ovGoalTitle').value = g.title || 'Follower Goal';
    $('ovGoalCur').value = g.current ?? 65;
    $('ovGoalTarget').value = g.target ?? 100;
    const syncGoal = () => { $('ovGoalCur').value = g.current; saveState(); };
    $('ovGoalEnabled').addEventListener('change', (e) => { g.enabled = e.target.checked; saveState(); });
    $('ovGoalTitle').addEventListener('input', (e) => { g.title = e.target.value; saveState(); });
    $('ovGoalCur').addEventListener('input', (e) => { g.current = Math.max(0, Number(e.target.value) || 0); saveState(); });
    $('ovGoalTarget').addEventListener('input', (e) => { g.target = Math.max(1, Number(e.target.value) || 1); saveState(); });
    $('ovGoalMinus').addEventListener('click', () => { g.current = Math.max(0, (g.current || 0) - 1); syncGoal(); });
    $('ovGoalPlus1').addEventListener('click', () => { g.current = (g.current || 0) + 1; syncGoal(); showToast(`Goal: ${g.current}/${g.target}`, 'ok'); });
    $('ovGoalPlus5').addEventListener('click', () => { g.current = (g.current || 0) + 5; syncGoal(); showToast(`Goal: ${g.current}/${g.target}`, 'ok'); });
  }

  // 2. Live Poll
  const pl = appState.overlays.poll || (appState.overlays.poll = { enabled: false, question: 'What next?', optA: 'Gaming', optB: 'Coding', votesA: 12, votesB: 18 });
  if ($('ovPollEnabled')) {
    $('ovPollEnabled').checked = !!pl.enabled;
    $('ovPollQ').value = pl.question || 'What next?';
    $('ovPollA').value = pl.optA || 'Gaming';
    $('ovPollB').value = pl.optB || 'Coding';
    $('ovPollEnabled').addEventListener('change', (e) => { pl.enabled = e.target.checked; saveState(); });
    $('ovPollQ').addEventListener('input', (e) => { pl.question = e.target.value; saveState(); });
    $('ovPollA').addEventListener('input', (e) => { pl.optA = e.target.value; saveState(); });
    $('ovPollB').addEventListener('input', (e) => { pl.optB = e.target.value; saveState(); });
    $('ovPollVoteA').addEventListener('click', () => { pl.votesA = (pl.votesA || 0) + 1; saveState(); });
    $('ovPollVoteB').addEventListener('click', () => { pl.votesB = (pl.votesB || 0) + 1; saveState(); });
    $('ovPollReset').addEventListener('click', () => { pl.votesA = 0; pl.votesB = 0; saveState(); showToast('Poll reset.', 'info'); });
  }

  // 3. Social / Sponsor Rotator
  const rt = appState.overlays.rotator || (appState.overlays.rotator = { enabled: false, intervalSec: 6, items: 'YouTube: @yourchannel\nTikTok: @yourchannel' });
  if ($('ovRotEnabled')) {
    $('ovRotEnabled').checked = !!rt.enabled;
    $('ovRotItems').value = rt.items || '';
    $('ovRotSec').value = rt.intervalSec || 6;
    $('ovRotEnabled').addEventListener('change', (e) => { rt.enabled = e.target.checked; saveState(); });
    $('ovRotItems').addEventListener('input', (e) => { rt.items = e.target.value; saveState(); });
    $('ovRotSec').addEventListener('change', (e) => { rt.intervalSec = Math.max(3, Math.min(30, Number(e.target.value) || 6)); saveState(); });
  }

  // 4. Live Captions (Free STT — Sinhala / English / Tamil)
  if ($('toggleCaptionsBtn') && window.RelayCastOverlays) {
    $('toggleCaptionsBtn').addEventListener('click', () => {
      if (window.RelayCastOverlays.isCaptionsActive()) {
        window.RelayCastOverlays.stopCaptions();
        $('toggleCaptionsBtn').textContent = 'Start';
        showToast('Live captions stopped.', 'info');
      } else {
        try {
          window.RelayCastOverlays.startCaptions($('captionLangSelect')?.value || 'en-US');
          $('toggleCaptionsBtn').textContent = 'Stop';
          showToast('Live captions ON! Speak into your mic.', 'ok');
        } catch (err) {
          showToast(err.message, 'warn');
        }
      }
    });
  }

  // 5. Offline Scannable QR Code
  const qr = appState.overlays.qr || (appState.overlays.qr = { enabled: false, url: 'https://youtube.com', label: 'Scan to Follow', size: 112 });
  if ($('ovQrEnabled')) {
    $('ovQrEnabled').checked = !!qr.enabled;
    $('ovQrUrl').value = qr.url || '';
    $('ovQrLabel').value = qr.label || '';
    $('ovQrSize').value = qr.size || 112;
    $('ovQrEnabled').addEventListener('change', (e) => { qr.enabled = e.target.checked; saveState(); });
    $('ovQrUrl').addEventListener('input', (e) => { qr.url = e.target.value.trim(); saveState(); });
    $('ovQrLabel').addEventListener('input', (e) => { qr.label = e.target.value; saveState(); });
    $('ovQrSize').addEventListener('change', (e) => { qr.size = Math.max(84, Math.min(180, Number(e.target.value) || 112)); saveState(); });
  }

  // 6. Whiteboard Pen
  if ($('toggleDrawModeBtn') && window.RelayCastOverlays) {
    $('toggleDrawModeBtn').addEventListener('click', () => {
      drawModeOn = !drawModeOn;
      $('toggleDrawModeBtn').textContent = drawModeOn ? 'Draw: ON' : 'Draw: Off';
      $('toggleDrawModeBtn').classList.toggle('btn-primary', drawModeOn);
      $('canvasWrap')?.classList.toggle('draw-active', drawModeOn);
      showToast(drawModeOn ? 'Draw Mode ON — draw right on the preview!' : 'Draw Mode OFF', 'info');
    });
    $('drawUndoBtn')?.addEventListener('click', () => window.RelayCastOverlays.undoStroke());
    $('drawClearBtn')?.addEventListener('click', () => { window.RelayCastOverlays.clearStrokes(); showToast('Canvas drawings cleared.', 'info'); });
  }

  // 7. PANIC BUTTON (Toggle ON/OFF: Mute ALL + Black/BRB, click again to restore exact previous state)
  let panicActive = false;
  let panicSnapshot = null;
  function syncPanicBtnUi() {
    const btn = $('panicBtn');
    if (!btn) return;
    btn.textContent = panicActive ? 'PANIC ON — Click to Turn OFF & Resume' : 'PANIC: Mute All & Hide';
    btn.classList.toggle('btn-danger', !panicActive);
    btn.classList.toggle('btn-primary', panicActive);
    btn.setAttribute('aria-pressed', panicActive ? 'true' : 'false');
  }
  if ($('panicBtn')) {
    $('panicBtn').addEventListener('click', () => {
      if (!panicActive) {
        panicSnapshot = {
          micMuted: !!appState.audio.micMuted,
          screenMuted: !!appState.audio.screenMuted,
          bgmPlaying: !!(media.bgmAudio && !media.bgmAudio.paused),
          prevFailover: !!previewFailover,
        };
        panicActive = true;
        appState.audio.micMuted = true;
        appState.audio.screenMuted = true;
        if (media.bgmAudio) media.bgmAudio.pause();
        previewFailover = true;
        if (live.active && appState.vps.connected) {
          vpsFetch('/api/failover/manual', { method: 'POST', body: JSON.stringify({ active: true, mode: 'black', text: 'Be Right Back' }) }).catch(() => {});
        }
        applyAudioUi();
        updateLiveHud();
        syncPanicBtnUi();
        showToast('PANIC ON: All audio muted & screen hidden! Click again to turn OFF.', 'warn');
      } else {
        panicActive = false;
        const snap = panicSnapshot || { micMuted: false, screenMuted: false, bgmPlaying: false, prevFailover: false };
        panicSnapshot = null;
        appState.audio.micMuted = snap.micMuted;
        appState.audio.screenMuted = snap.screenMuted;
        if (snap.bgmPlaying && media.bgmAudio) media.bgmAudio.play().catch(() => {});
        previewFailover = snap.prevFailover;
        if (live.active && appState.vps.connected) {
          vpsFetch('/api/failover/manual', { method: 'POST', body: JSON.stringify({ active: false }) }).catch(() => {});
        }
        applyAudioUi();
        updateLiveHud();
        syncPanicBtnUi();
        showToast('PANIC OFF: Audio & screen restored!', 'ok');
      }
    });
  }

  // 8. Vertical 9:16 Mode Toggle (TikTok / YouTube Shorts / Reels)
  function applyAspectMode(vertical) {
    appState.verticalMode = !!vertical;
    BASE_W = vertical ? 720 : 1280;
    BASE_H = vertical ? 1280 : 720;
    canvas.width = Math.round(BASE_W * PREVIEW_SCALE);
    canvas.height = Math.round(BASE_H * PREVIEW_SCALE);
    const ovC = $('stageOverlayCanvas'); if (ovC) { ovC.width = canvas.width; ovC.height = canvas.height; }
    $('canvasWrap')?.classList.toggle('portrait-mode', !!vertical);
    if ($('toggleVerticalBtn')) {
      $('toggleVerticalBtn').textContent = vertical ? 'Switch to 16:9 Landscape (1280×720)' : 'Switch to 9:16 Portrait (720×1280)';
    }
    saveState();
  }
  if (appState.verticalMode) applyAspectMode(true);
  $('toggleVerticalBtn')?.addEventListener('click', () => {
    applyAspectMode(!appState.verticalMode);
    showToast(appState.verticalMode ? 'Switched to Vertical 9:16 (TikTok / Shorts)!' : 'Switched to Landscape 16:9!', 'ok');
  });

  // 9. Multi-Cam Switcher + Stinger + Playlist lists
  async function refreshProBroadcastLists() {
    // Cameras
    const camSel = $('camDeviceSelect');
    if (camSel && navigator.mediaDevices?.enumerateDevices) {
      try {
        const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        camSel.innerHTML = devs.length
          ? devs.map((d, i) => `<option value="${escapeHtml(d.deviceId)}">${escapeHtml(d.label || `Camera ${i + 1}`)}</option>`).join('')
          : '<option value="">Default Camera</option>';
      } catch (_) {}
    }
    // Stinger videos
    const stSel = $('stingerVideoSelect');
    if (stSel) {
      const items = (await listVideoEntries().catch(() => [])).filter((it) => it.kind === 'video');
      stSel.innerHTML = ['<option value="">None (use Fade/Slide/Zoom)</option>']
        .concat(items.map((it) => `<option value="${escapeHtml(it.id)}" ${it.id === appState.stingerVideoId ? 'selected' : ''}>${escapeHtml(it.name)}</option>`))
        .join('');
    }
    // Playlist target scenes
    const plSel = $('playlistTargetSelect');
    if (plSel) {
      plSel.innerHTML = appState.scenes.map((sc) => `<option value="${escapeHtml(sc.id)}">${escapeHtml(sc.name)}</option>`).join('');
    }
  }
  $('refreshCamsBtn')?.addEventListener('click', refreshProBroadcastLists);
  $('switchCamBtn')?.addEventListener('click', async () => {
    const devId = $('camDeviceSelect')?.value;
    if (!navigator.mediaDevices?.getUserMedia) return showToast('Camera API unavailable.', 'err');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: devId ? { deviceId: { exact: devId } } : true, audio: false });
      if (media.camStream) media.camStream.getTracks().forEach((t) => t.stop());
      media.camStream = stream;
      media.camVideo.srcObject = stream;
      media.camVideo.play().catch(() => {});
      updateLiveHud();
      showToast('Switched camera!', 'ok');
    } catch (err) {
      showToast(`Camera switch failed: ${err.message}`, 'err');
    }
  });
  $('stingerVideoSelect')?.addEventListener('change', (e) => {
    appState.stingerVideoId = e.target.value;
    saveState();
    showToast(e.target.value ? 'Stinger transition selected!' : 'Stinger cleared.', 'info');
  });

  // 10. Instant Replay Buffer (15s)
  $('toggleReplayBufBtn')?.addEventListener('click', () => {
    if (!window.RelayCastPro) return;
    if (window.RelayCastPro.isReplayBufferOn()) {
      window.RelayCastPro.stopReplayBuffer();
      $('toggleReplayBufBtn').textContent = 'Start Buf';
      showToast('Replay buffer stopped.', 'info');
    } else {
      try {
        window.RelayCastPro.startReplayBuffer(canvas, 15);
        $('toggleReplayBufBtn').textContent = 'Stop Buf';
        showToast('Instant Replay buffer recording last 15s!', 'ok');
      } catch (err) { showToast(err.message, 'err'); }
    }
  });
  $('triggerReplayBtn')?.addEventListener('click', () => {
    if (!window.RelayCastPro) return;
    try {
      window.RelayCastPro.triggerInstantReplay($('mediaSink'), 12);
      showToast('Playing Instant Replay!', 'ok');
    } catch (err) { showToast(err.message, 'warn'); }
  });

  // 11. Scheduled Scene Auto-Switch Playlist
  let playlistTimer = null;
  $('togglePlaylistBtn')?.addEventListener('click', () => {
    if (playlistTimer) {
      clearTimeout(playlistTimer); playlistTimer = null;
      $('togglePlaylistBtn').textContent = 'Start Auto-Switch Timer';
      showToast('Auto-switch timer cancelled.', 'info');
      return;
    }
    const targetId = $('playlistTargetSelect')?.value;
    const sec = Math.max(5, Math.min(3600, Number($('playlistSecInput')?.value) || 30));
    const sc = appState.scenes.find((x) => x.id === targetId);
    if (!sc) return showToast('Select a target scene first.', 'warn');
    $('togglePlaylistBtn').textContent = `Cancel (${sec}s → ${sc.name})`;
    playlistTimer = setTimeout(async () => {
      playlistTimer = null;
      if (appState.stingerVideoId && window.RelayCastPro) {
        const blob = await getVideoBlob(appState.stingerVideoId).catch(() => null);
        if (blob) window.RelayCastPro.playStinger(URL.createObjectURL(blob), $('mediaSink'));
      }
      triggerSceneTransition(appState.activeSceneId, sc.id);
      appState.activeSceneId = sc.id;
      appState.programSceneId = sc.id;
      saveState(); renderScenes(); renderSources();
      $('togglePlaylistBtn').textContent = 'Start Auto-Switch Timer';
      showToast(`Auto-switched to "${sc.name}"!`, 'ok');
    }, sec * 1000);
    showToast(`Will switch to "${sc.name}" in ${sec}s`, 'ok');
  });

  // 12. P2P Guest / Co-Host WebRTC (Smooth 2-step Invite Link flow)
  let currentGuestOfferCode = '';
  let currentGuestInviteUrl = '';
  const setGuestPill = (mode, txt) => {
    const p = $('pillGuest');
    if (!p) return;
    p.textContent = txt;
    p.className = `pro-pill ${mode || ''}`.trim();
  };
  $('guestCreateOfferBtn')?.addEventListener('click', async () => {
    if (!window.RelayCastPro) return;
    const btn = $('guestCreateOfferBtn');
    try {
      btn.textContent = 'Creating invite...';
      btn.disabled = true;
      const code = await window.RelayCastPro.createGuestOffer($('mediaSink'));
      currentGuestOfferCode = code;
      currentGuestInviteUrl = `${new URL('guest.html', window.location.href)}#offer=${encodeURIComponent(code)}`;
      if ($('guestOfferBox')) $('guestOfferBox').value = code;
      if ($('guestPreviewLink')) $('guestPreviewLink').href = currentGuestInviteUrl;
      $('guestInviteActions')?.classList.remove('hidden');
      setGuestPill('wait', 'WAIT');
      btn.textContent = 'Regenerate Invite Link';
      copyToClipboard(currentGuestInviteUrl, 'Co-Host Invite Link');
    } catch (err) {
      btn.textContent = 'Create & Copy Invite Link';
      showToast(`Invite error: ${err.message}`, 'err');
    } finally {
      btn.disabled = false;
    }
  });
  $('guestCopyLinkBtn')?.addEventListener('click', () => {
    if (currentGuestInviteUrl) copyToClipboard(currentGuestInviteUrl, 'Co-Host Invite Link');
  });
  $('guestCopyCodeBtn')?.addEventListener('click', () => {
    if (currentGuestOfferCode) copyToClipboard(currentGuestOfferCode, 'Raw Offer Code');
  });
  $('guestPasteBtn')?.addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt && $('guestAnswerBox')) { $('guestAnswerBox').value = txt.trim(); showToast('Reply code pasted!', 'ok'); }
    } catch (_) { showToast('Paste manually with Ctrl+V.', 'info'); }
  });
  $('guestConnectBtn')?.addEventListener('click', async () => {
    const ans = ($('guestAnswerBox')?.value || '').trim();
    if (!ans) return showToast('Paste the co-host Reply Code first.', 'warn');
    try {
      await window.RelayCastPro.applyGuestAnswer(ans);
      $('guestLiveBar')?.classList.remove('hidden');
      setGuestPill('on', 'LIVE');
      showToast('Co-Host connected!', 'ok');
    } catch (err) { showToast(`Connect error: ${err.message}`, 'err'); }
  });
  $('guestMuteBtn')?.addEventListener('click', () => {
    const next = !window.RelayCastPro?.isGuestMuted?.();
    window.RelayCastPro?.setGuestMuted?.(next);
    if ($('guestMuteBtn')) $('guestMuteBtn').textContent = next ? 'Unmute' : 'Mute';
    showToast(next ? 'Co-Host muted.' : 'Co-Host unmuted.', 'info');
  });
  $('guestAddSrcBtn')?.addEventListener('click', () => {
    const sc = activeScene();
    if (!sc) return;
    const s = createSourceByType('guest');
    sc.sources.push(s);
    selectedSourceId = s.id;
    saveState(); renderSources(); renderInspector();
    showToast('Added Co-Host frame to scene!', 'ok');
  });
  $('guestCloseBtn')?.addEventListener('click', () => {
    window.RelayCastPro?.closeGuest();
    currentGuestOfferCode = ''; currentGuestInviteUrl = '';
    if ($('guestOfferBox')) $('guestOfferBox').value = '';
    if ($('guestAnswerBox')) $('guestAnswerBox').value = '';
    $('guestInviteActions')?.classList.add('hidden');
    $('guestLiveBar')?.classList.add('hidden');
    if ($('guestCreateOfferBtn')) $('guestCreateOfferBtn').textContent = 'Create & Copy Invite Link';
    setGuestPill('', 'IDLE');
    showToast('Co-Host disconnected.', 'info');
  });

  // 13. Pre-Stream Metadata & Readiness Checklist
  function renderPreStreamChecklist() {
    const box = $('preStreamCheckBox');
    if (!box) return;
    const checks = [
      [appState.vps.connected, 'VPS connected'],
      [appState.destinations.some((d) => d.enabled), 'Platform enabled'],
      [hasActiveMic(), 'Microphone active'],
      [!!(appState.meta?.title || '').trim(), 'Stream title filled'],
      [!!(appState.meta?.thumbnail || ''), 'Thumbnail ready (1280×720)'],
    ];
    box.innerHTML = checks.map(([ok, lbl]) => `<div>${ok ? '[OK]' : '[  ]'} ${lbl}</div>`).join('');
  }
  if ($('metaTitleInput')) {
    $('metaTitleInput').value = appState.meta.title || '';
    if ($('metaDescInput')) $('metaDescInput').value = appState.meta.description || '';
    if ($('metaPrivacyInput')) $('metaPrivacyInput').value = appState.meta.privacy || 'public';
    $('metaCategoryInput').value = appState.meta.category || '';
    $('metaTagsInput').value = appState.meta.tags || '';
    $('metaTitleInput').addEventListener('input', (e) => { appState.meta.title = e.target.value; saveState(); renderPreStreamChecklist(); });
    $('metaDescInput')?.addEventListener('input', (e) => { appState.meta.description = e.target.value; saveState(); });
    $('metaPrivacyInput')?.addEventListener('change', (e) => { appState.meta.privacy = e.target.value; saveState(); });
    $('metaCategoryInput').addEventListener('input', (e) => { appState.meta.category = e.target.value; saveState(); });
    $('metaTagsInput').addEventListener('input', (e) => { appState.meta.tags = e.target.value; saveState(); });
    $('copyMetaBtn')?.addEventListener('click', () => {
      const txt = `Title: ${appState.meta.title || ''}\nDescription: ${appState.meta.description || ''}\nPrivacy: ${appState.meta.privacy || 'public'}\nCategory: ${appState.meta.category || ''}\nTags: ${appState.meta.tags || ''}`;
      copyToClipboard(txt, 'Stream metadata');
    });
  }

  // 13b. Live Stream Thumbnail Manager (1280x720 JPG < 2 MB, Upload / Capture Preview / Download / Add to Scene)
  function renderThumbnailCard() {
    const img = $('thumbPreviewImg');
    const hint = $('thumbEmptyHint');
    const info = $('thumbSizeInfo');
    const pill = $('pillThumb');
    const dataUrl = appState.meta?.thumbnail || '';
    const hasThumb = !!dataUrl;
    if (img) {
      if (hasThumb) { img.src = dataUrl; img.classList.remove('hidden'); }
      else { img.removeAttribute('src'); img.classList.add('hidden'); }
    }
    if (hint) hint.classList.toggle('hidden', hasThumb);
    if (pill) { pill.textContent = hasThumb ? 'READY' : 'NONE'; pill.classList.toggle('on', hasThumb); }
    if ($('thumbDownloadBtn')) $('thumbDownloadBtn').disabled = !hasThumb;
    if ($('thumbUseSceneBtn')) $('thumbUseSceneBtn').disabled = !hasThumb;
    if ($('thumbClearBtn')) $('thumbClearBtn').disabled = !hasThumb;
    if (info) {
      if (!hasThumb) { info.textContent = ''; }
      else {
        const kb = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4 / 1024);
        info.textContent = `1280×720 JPG • ~${kb} KB ${kb < 2048 ? '(OK for YouTube / FB < 2 MB)' : '(Compress smaller)'}`;
      }
    }
    renderPreStreamChecklist();
  }
  function encode1280x720Thumb(srcEl) {
    const off = document.createElement('canvas');
    off.width = 1280; off.height = 720;
    const octx = off.getContext('2d');
    octx.fillStyle = '#090d16';
    octx.fillRect(0, 0, 1280, 720);
    const sw = srcEl.naturalWidth || srcEl.videoWidth || srcEl.width || 1280;
    const sh = srcEl.naturalHeight || srcEl.videoHeight || srcEl.height || 720;
    const sr = sw / sh, tr = 1280 / 720;
    let dx = 0, dy = 0, dw = 1280, dh = 720;
    if (sr > tr) { dw = 720 * sr; dx = (1280 - dw) / 2; }
    else { dh = 1280 / sr; dy = (720 - dh) / 2; }
    octx.drawImage(srcEl, dx, dy, dw, dh);
    let url = off.toDataURL('image/jpeg', 0.86);
    if (url.length > 1_800_000) url = off.toDataURL('image/jpeg', 0.68);
    return url;
  }
  $('thumbUploadInput')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      const im = new Image();
      im.onload = () => {
        appState.meta.thumbnail = encode1280x720Thumb(im);
        saveState(); renderThumbnailCard();
        showToast('Thumbnail saved (1280×720 JPG)!', 'ok');
      };
      im.onerror = () => showToast('Could not read image file.', 'err');
      im.src = String(reader.result);
    };
    reader.readAsDataURL(f);
  });
  $('thumbCaptureBtn')?.addEventListener('click', () => {
    try {
      appState.meta.thumbnail = encode1280x720Thumb(canvas);
      saveState(); renderThumbnailCard();
      showToast('Captured current preview as 1280×720 thumbnail!', 'ok');
    } catch (err) {
      showToast(`Could not capture preview: ${err.message}`, 'warn');
    }
  });
  $('thumbDownloadBtn')?.addEventListener('click', () => {
    const dataUrl = appState.meta?.thumbnail;
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `relaycast-thumbnail-${Date.now()}.jpg`;
    a.click();
    showToast('Thumbnail downloaded!', 'ok');
  });
  $('thumbUseSceneBtn')?.addEventListener('click', () => {
    const dataUrl = appState.meta?.thumbnail;
    const sc = activeScene();
    if (!dataUrl || !sc) return;
    const src = createSourceByType('image', { name: 'Stream Thumbnail', x: 0, y: 0, w: BASE_W, h: BASE_H, props: { src: dataUrl, fit: 'cover' } });
    sc.sources.push(src);
    selectedSourceId = src.id;
    saveState(); renderSources(); renderInspector();
    showToast('Thumbnail added to current scene!', 'ok');
  });
  $('thumbClearBtn')?.addEventListener('click', () => {
    delete appState.meta.thumbnail;
    saveState(); renderThumbnailCard();
    showToast('Thumbnail cleared.', 'info');
  });
  renderThumbnailCard();

  // 14. Custom Hotkeys Editor + Listener
  const hkGrid = $('hotkeysEditorGrid');
  if (hkGrid) {
    const labels = { panic: 'Panic', brb: 'BRB', mic: 'Mic Mute', alert: 'Alert', goalPlus: 'Goal +1', replay: 'Replay', draw: 'Draw Pen' };
    hkGrid.innerHTML = Object.entries(labels).map(([k, lbl]) =>
      `<label style="display:flex;align-items:center;justify-content:space-between;gap:4px;"><span>${lbl}</span><input type="text" maxlength="1" data-hk="${k}" value="${escapeHtml(appState.hotkeys[k] || '')}" style="width:30px;text-align:center;text-transform:uppercase;padding:2px;" /></label>`
    ).join('');
    hkGrid.querySelectorAll('[data-hk]').forEach((inp) => inp.addEventListener('input', (e) => {
      appState.hotkeys[e.target.dataset.hk] = e.target.value.toLowerCase().slice(0, 1);
      saveState();
    }));
  }
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    const hk = appState.hotkeys || {};
    if (key && key === hk.panic) $('panicBtn')?.click();
    else if (key && key === hk.brb) $('manualFailoverBtn')?.click();
    else if (key && key === hk.mic) $('hudMicChip')?.click();
    else if (key && key === hk.alert) $('quickAlertBtn')?.click();
    else if (key && key === hk.goalPlus) $('ovGoalPlus1')?.click();
    else if (key && key === hk.replay) $('triggerReplayBtn')?.click();
    else if (key && key === hk.draw) $('toggleDrawModeBtn')?.click();
  });

  // Auto-play Stinger transition on scene switch when selected
  const origSceneBtnCheck = $('scenesList');
  if (origSceneBtnCheck) {
    origSceneBtnCheck.addEventListener('click', async () => {
      if (appState.stingerVideoId && window.RelayCastPro) {
        const blob = await getVideoBlob(appState.stingerVideoId).catch(() => null);
        if (blob) window.RelayCastPro.playStinger(URL.createObjectURL(blob), $('mediaSink'));
      }
    }, true);
  }
  $('sourcesSearchInput')?.addEventListener('input', () => renderSources());

  // Sync clean ON/OFF pills on Pro Suite card headers
  function syncProPills() {
    const setPill = (id, on, onTxt = 'ON', offTxt = 'OFF') => {
      const el = $(id);
      if (!el) return;
      el.textContent = on ? onTxt : offTxt;
      el.classList.toggle('on', !!on);
    };
    setPill('pillGoal', !!appState.overlays?.goal?.enabled);
    setPill('pillPoll', !!appState.overlays?.poll?.enabled);
    setPill('pillRot', !!appState.overlays?.rotator?.enabled);
    setPill('pillQr', !!appState.overlays?.qr?.enabled);
    setPill('pillCap', !!window.RelayCastOverlays?.isCaptionsActive?.());
    setPill('pillDraw', !!drawModeOn);
    setPill('pillVert', !!appState.verticalMode, '9:16', '16:9');
  }
  syncProPills();
  ['ovGoalEnabled', 'ovPollEnabled', 'ovRotEnabled', 'ovQrEnabled'].forEach((id) => $(id)?.addEventListener('change', syncProPills));
  ['toggleCaptionsBtn', 'toggleDrawModeBtn', 'toggleVerticalBtn'].forEach((id) => $(id)?.addEventListener('click', () => setTimeout(syncProPills, 60)));

  // === SCHEDULED STREAMS MANAGER ===
  if (!Array.isArray(appState.schedules)) appState.schedules = [];
  const refreshSchedScenes = () => {
    const sel = $('schedSceneSelect');
    if (!sel) return;
    sel.innerHTML = appState.scenes.map((sc) => `<option value="${escapeHtml(sc.id)}">${escapeHtml(sc.name)}</option>`).join('');
  };
  const renderSchedules = () => {
    const list = $('schedList');
    const pill = $('pillSched');
    if (pill) {
      pill.textContent = String(appState.schedules.length);
      pill.classList.toggle('on', appState.schedules.length > 0);
    }
    if (!list) return;
    if (!appState.schedules.length) {
      list.innerHTML = '<div class="muted tiny" style="text-align:center;padding:6px 0;">No upcoming streams scheduled.</div>';
      return;
    }
    const sorted = [...appState.schedules].sort((a, b) => a.startAt - b.startAt);
    list.innerHTML = '';
    sorted.forEach((item) => {
      const cd = window.RelayCastSchedule ? window.RelayCastSchedule.formatCountdown(item.startAt) : { done: false, label: '--' };
      const scName = appState.scenes.find((s) => s.id === item.sceneId)?.name || 'Main Live';
      const priv = String(item.privacy || 'public').toUpperCase();
      const el = document.createElement('div');
      el.className = `sched-item ${cd.done ? 'due' : ''}`;
      el.innerHTML = `
        ${item.thumbnail ? `<img src="${item.thumbnail}" alt="thumb" style="width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;margin-bottom:4px;display:block;" />` : ''}
        <div class="sched-top"><strong>${escapeHtml(item.title)}</strong><span class="sched-cd">${escapeHtml(cd.label)}</span></div>
        ${item.description ? `<div class="muted tiny" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.description)}</div>` : ''}
        <div class="sched-meta">${escapeHtml(new Date(item.startAt).toLocaleString())} • ${escapeHtml(priv)} • ${escapeHtml(scName)} • ${escapeHtml(item.action)}</div>
        <div class="sched-actions">
          <button class="btn btn-xs btn-primary" data-sch-load="${item.id}" style="flex:1;">Load</button>
          <button class="btn btn-xs btn-ghost" data-sch-cd="${item.id}">Timer</button>
          ${item.thumbnail ? `<button class="btn btn-xs btn-ghost" data-sch-dl="${item.id}" title="Download JPG">JPG</button>` : ''}
          <button class="btn btn-xs btn-danger-ghost" data-sch-del="${item.id}">Del</button>
        </div>`;
      list.appendChild(el);
    });
    list.querySelectorAll('[data-sch-del]').forEach((b) => b.addEventListener('click', () => {
      appState.schedules = appState.schedules.filter((x) => x.id !== b.dataset.schDel);
      saveState(); renderSchedules(); showToast('Schedule removed.', 'info');
    }));
    list.querySelectorAll('[data-sch-dl]').forEach((b) => b.addEventListener('click', () => {
      const it = appState.schedules.find((x) => x.id === b.dataset.schDl);
      if (!it?.thumbnail) return;
      const a = document.createElement('a');
      a.href = it.thumbnail;
      a.download = `relaycast-${(it.title || 'thumb').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.jpg`;
      a.click();
    }));
    list.querySelectorAll('[data-sch-load]').forEach((b) => b.addEventListener('click', () => {
      const it = appState.schedules.find((x) => x.id === b.dataset.schLoad);
      if (!it) return;
      appState.meta.title = it.title || '';
      appState.meta.description = it.description || '';
      appState.meta.privacy = it.privacy || 'public';
      appState.meta.category = it.category || '';
      appState.meta.tags = it.tags || '';
      if (it.thumbnail) appState.meta.thumbnail = it.thumbnail;
      if ($('metaTitleInput')) $('metaTitleInput').value = appState.meta.title;
      if ($('metaDescInput')) $('metaDescInput').value = appState.meta.description;
      if ($('metaPrivacyInput')) $('metaPrivacyInput').value = appState.meta.privacy;
      if ($('metaCategoryInput')) $('metaCategoryInput').value = appState.meta.category;
      if ($('metaTagsInput')) $('metaTagsInput').value = appState.meta.tags;
      if (it.sceneId && appState.scenes.some((s) => s.id === it.sceneId)) {
        appState.activeSceneId = it.sceneId;
        renderScenes(); renderSources();
      }
      renderThumbnailCard();
      saveState(); showToast(`Loaded "${it.title}" (title, desc, privacy & thumb)!`, 'ok');
    }));
    list.querySelectorAll('[data-sch-cd]').forEach((b) => b.addEventListener('click', () => {
      const it = appState.schedules.find((x) => x.id === b.dataset.schCd);
      if (!it) return;
      const remSec = Math.max(10, Math.floor((it.startAt - Date.now()) / 1000));
      let cdSrc = activeScene()?.sources.find((s) => s.type === 'countdown');
      if (!cdSrc) {
        cdSrc = createSourceByType('countdown', { name: `Countdown: ${it.title.slice(0, 18)}` });
        activeScene()?.sources.push(cdSrc);
      }
      cdSrc.props.remainingSec = remSec;
      cdSrc.props.targetTime = Date.now() + remSec * 1000;
      cdSrc.props.running = true;
      cdSrc.props.format = remSec >= 3600 ? 'hms' : 'ms';
      cdSrc.props.prefix = 'Starting in ';
      cdSrc.visible = true;
      saveState(); renderSources();
      showToast(`Live countdown set for "${it.title}"!`, 'ok');
    }));
  };
  refreshSchedScenes();
  if ($('schedDateInput') && window.RelayCastSchedule) {
    $('schedDateInput').value = window.RelayCastSchedule.defaultStartLocalValue(2);
  }
  $('prepGoLiveBtn')?.addEventListener('click', () => {
    const mainBtn = $('goLiveBtn');
    if (live.active) return showToast('Already live!', 'info');
    if (mainBtn && mainBtn.disabled) {
      showToast(!appState.vps.connected ? 'Connect your VPS first (VPS tab).' : 'Add & enable at least 1 platform (Platforms tab).', 'warn');
      return;
    }
    goLive();
  });
  $('schedAddBtn')?.addEventListener('click', () => {
    const title = ($('metaTitleInput')?.value || '').trim();
    const dtVal = $('schedDateInput')?.value;
    if (!title) return showToast('Enter a Stream Title first.', 'warn');
    if (!dtVal) return showToast('Pick a Date & Time under Schedule.', 'warn');
    const startAt = new Date(dtVal).getTime();
    if (!Number.isFinite(startAt)) return showToast('Invalid date & time.', 'err');
    appState.schedules.push({
      id: uid('sch'),
      title,
      description: ($('metaDescInput')?.value || '').trim(),
      privacy: $('metaPrivacyInput')?.value || 'public',
      category: ($('metaCategoryInput')?.value || '').trim(),
      tags: ($('metaTagsInput')?.value || '').trim(),
      thumbnail: appState.meta?.thumbnail || '',
      startAt,
      sceneId: $('schedSceneSelect')?.value || appState.activeSceneId,
      action: $('schedActionSelect')?.value || 'notify',
      warned5: false,
      triggered: false,
    });
    saveState(); renderSchedules();
    showToast(`Saved schedule "${title}" with thumb, desc & privacy!`, 'ok');
  });
  $('schedNotifyBtn')?.addEventListener('click', async () => {
    if (!window.RelayCastSchedule) return;
    const perm = await window.RelayCastSchedule.requestNotifyPermission();
    showToast(perm === 'granted' ? 'Desktop reminders enabled!' : `Notification status: ${perm}`, perm === 'granted' ? 'ok' : 'warn');
  });
  renderSchedules();
  // Tick countdowns every 1s & execute scheduled reminders / scene switch / auto go-live
  setInterval(() => {
    if (!appState.schedules?.length) return;
    const now = Date.now();
    let changed = false;
    for (const it of appState.schedules) {
      const rem = it.startAt - now;
      if (!it.warned5 && rem > 0 && rem <= 5 * 60 * 1000) {
        it.warned5 = true; changed = true;
        showToast(`Starting in 5 min: ${it.title}`, 'info');
        window.RelayCastSchedule?.maybeNotify('RelayCast Reminder', `"${it.title}" starts in 5 minutes!`);
      }
      if (!it.triggered && rem <= 0) {
        it.triggered = true; changed = true;
        window.RelayCastSchedule?.maybeNotify('RelayCast Live Time!', `It's time for "${it.title}"!`);
        if (it.action === 'scene' && it.sceneId && appState.scenes.some((s) => s.id === it.sceneId)) {
          appState.activeSceneId = it.sceneId; appState.programSceneId = it.sceneId;
          renderScenes(); renderSources();
          showToast(`Scheduled: switched to "${it.title}" scene!`, 'ok');
        } else if (it.action === 'golive' && !live.active) {
          if (it.sceneId && appState.scenes.some((s) => s.id === it.sceneId)) {
            appState.activeSceneId = it.sceneId; appState.programSceneId = it.sceneId;
            renderScenes(); renderSources();
          }
          if (appState.vps.connected && appState.destinations.some((d) => d.enabled)) {
            goLive();
          } else {
            showToast(`Scheduled "${it.title}" is due! Connect VPS & enable a platform to Go Live.`, 'warn');
          }
        } else {
          showToast(`Scheduled stream DUE NOW: "${it.title}"!`, 'ok');
        }
        try { if (typeof playSfx === 'function') playSfx('ding'); } catch (_) {}
      }
    }
    if (changed) saveState();
    if ($('cat-pro')?.classList.contains('active') && !$('proSub-prep')?.classList.contains('hidden')) {
      renderSchedules();
    }
  }, 1000);
})();

// OBS-Style Studio Settings Modal (Output & Low-Internet Stream Delay)
(() => {
  const modal = $('settingsModal');
  if (!modal) return;
  const setTab = (id) => {
    document.querySelectorAll('[data-set-tab]').forEach((b) => b.classList.toggle('active', b.dataset.setTab === id));
    document.querySelectorAll('[data-set-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.setPane !== id));
  };
  const syncFromState = () => {
    const srcQ = $('qualityModeSelect'), dstQ = $('setQualityMode');
    if (srcQ && dstQ) {
      if (dstQ.options.length !== srcQ.options.length) dstQ.innerHTML = srcQ.innerHTML;
      dstQ.value = appState.qualityMode || 'auto';
    }
    if ($('setStreamMode')) $('setStreamMode').value = appState.streamMode || 'browser';
    if ($('setVerticalMode')) $('setVerticalMode').value = appState.verticalMode ? '1' : '0';
    if ($('setAutoRecord')) $('setAutoRecord').checked = !!appState.autoRecordOnLive;
    const delaySec = Math.max(0, Math.min(15, Number(appState.streamDelaySec) || 0));
    if ($('setStreamDelay')) $('setStreamDelay').value = delaySec;
    if ($('setStreamDelayVal')) $('setStreamDelayVal').textContent = `${delaySec}s`;
    if ($('setReconnectDelay')) $('setReconnectDelay').value = Math.max(1, Math.min(15, Number(appState.reconnectDelaySec) || 3));
    const picked = pickMimeType();
    const p = currentProfile();
    if ($('setCodecInfo')) {
      $('setCodecInfo').textContent = `Active output: ${p.width}×${p.height} @ ${p.fps}fps (${Math.round(p.videoBps / 1000)} kbps) • Encoder: ${(picked.codec || 'vp8').toUpperCase()}. Chrome/Edge/Brave give sharper H.264/VP9 than Firefox VP8.`;
    }
  };
  const openModal = () => { syncFromState(); modal.classList.remove('hidden'); };
  const closeModal = () => modal.classList.add('hidden');

  $('openSettingsBtn')?.addEventListener('click', openModal);
  $('setCloseBtn')?.addEventListener('click', closeModal);
  $('setDoneBtn')?.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeModal(); });
  document.querySelectorAll('[data-set-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.setTab)));

  $('setQualityMode')?.addEventListener('change', (e) => {
    appState.qualityMode = e.target.value;
    if ($('qualityModeSelect')) $('qualityModeSelect').value = e.target.value;
    applyQualityLabel(); saveState(); syncFromState();
  });
  $('setStreamMode')?.addEventListener('change', (e) => {
    appState.streamMode = e.target.value;
    if ($('streamModeSelect')) $('streamModeSelect').value = e.target.value;
    saveState();
  });
  $('setVerticalMode')?.addEventListener('change', (e) => {
    appState.verticalMode = e.target.value === '1';
    if ($('verticalModeToggle')) $('verticalModeToggle').checked = appState.verticalMode;
    saveState();
  });
  $('setAutoRecord')?.addEventListener('change', (e) => {
    appState.autoRecordOnLive = e.target.checked;
    if ($('autoRecordToggle')) $('autoRecordToggle').checked = e.target.checked;
    saveState();
  });
  $('setStreamDelay')?.addEventListener('input', (e) => {
    appState.streamDelaySec = Math.max(0, Math.min(15, Number(e.target.value) || 0));
    if ($('setStreamDelayVal')) $('setStreamDelayVal').textContent = `${appState.streamDelaySec}s`;
    saveState();
  });
  $('setReconnectDelay')?.addEventListener('change', (e) => {
    appState.reconnectDelaySec = Math.max(1, Math.min(15, Number(e.target.value) || 3));
    e.target.value = appState.reconnectDelaySec;
    saveState();
  });
})();
