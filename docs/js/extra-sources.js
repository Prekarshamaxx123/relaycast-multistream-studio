/* RelayCast Module: 12 Extra Source Types (Clock, Slideshow, Visualizer, Blur Shield, Social Badge, Live Pill, Progress Bar, Code Card, Stopwatch, Shape/Arrow, Draggable QR, Draggable Guest) */
(function (global) {
  'use strict';

  function rrect(c, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    c.beginPath();
    c.moveTo(x + rad, y);
    c.arcTo(x + w, y, x + w, y + h, rad);
    c.arcTo(x + w, y + h, x, y + h, rad);
    c.arcTo(x, y + h, x, y, rad);
    c.arcTo(x, y, x + w, y, rad);
    c.closePath();
  }

  // Reusable small offscreen canvas for privacy blur / pixelate capture
  const blurCanvas = document.createElement('canvas');
  const blurCtx = blurCanvas.getContext('2d');

  // Slideshow image cache (src/objectUrl -> HTMLImageElement)
  const slideImgCache = new Map();
  function getSlideImg(src) {
    if (!src) return null;
    if (!slideImgCache.has(src)) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = src;
      slideImgCache.set(src, img);
    }
    return slideImgCache.get(src);
  }

  // Stopwatch state map (sourceId -> { running, elapsedMs, startedAt })
  const swState = new Map();
  function getSwMs(id) {
    const st = swState.get(id);
    if (!st) return 0;
    return st.elapsedMs + (st.running ? (Date.now() - st.startedAt) : 0);
  }
  function toggleSw(id) {
    const st = swState.get(id) || { running: false, elapsedMs: 0, startedAt: 0 };
    if (st.running) { st.elapsedMs += Date.now() - st.startedAt; st.running = false; }
    else { st.startedAt = Date.now(); st.running = true; }
    swState.set(id, st);
    return st.running;
  }
  function resetSw(id) { swState.set(id, { running: false, elapsedMs: 0, startedAt: 0 }); }

  function formatStopwatch(ms) {
    const tot = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(tot / 3600);
    const m = Math.floor((tot % 3600) / 60);
    const s = tot % 60;
    const t = Math.floor((ms % 1000) / 100);
    return h > 0
      ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${t}`;
  }

  function createDefaults(type) {
    switch (type) {
      case 'clock':
        return { name: 'Live Clock', x: 980, y: 28, w: 260, h: 78, props: { format24: false, showSeconds: true, showDate: true, style: 'neon', color: '#f8fafc', accent: '#38bdf8', bgColor: 'rgba(10,14,26,0.88)' } };
      case 'slideshow':
        return { name: 'Slideshow', x: 80, y: 80, w: 360, h: 240, props: { slides: [], intervalSec: 4, fit: 'cover', borderRadius: 12 } };
      case 'visualizer':
        return { name: 'Audio Visualizer', x: 340, y: 460, w: 600, h: 110, props: { style: 'mirror_eq', color: '#38bdf8', color2: '#a855f7', sensitivity: 2.0, barCount: 28 } };
      case 'blurbox':
        return { name: 'Privacy Blur', x: 480, y: 260, w: 320, h: 110, props: { mode: 'pixel', strength: 14, label: 'HIDDEN', showLabel: false } };
      case 'badge':
        return { name: 'Social Badge', x: 32, y: 32, w: 250, h: 52, props: { platform: 'youtube', handle: '@yourchannel', accent: '#ef4444', pulse: true } };
      case 'livepill':
        return { name: 'LIVE Pill', x: 32, y: 32, w: 170, h: 42, props: { label: 'LIVE', showTimer: true, color: '#ef4444', bgColor: 'rgba(10,14,26,0.9)' } };
      case 'progress':
        return { name: 'Progress Bar', x: 340, y: 520, w: 600, h: 44, props: { label: 'Starting Soon...', percent: 65, looping: true, color: '#6366f1', color2: '#38bdf8' } };
      case 'codebox':
        return { name: 'Code Card', x: 60, y: 120, w: 500, h: 210, props: { title: 'terminal.sh', code: '$ npm run deploy\n# Building RelayCast...\nconst live = true;', fontSize: 18, accent: '#22c55e' } };
      case 'stopwatch':
        return { name: 'Stopwatch', x: 960, y: 32, w: 260, h: 78, props: { label: 'ELAPSED', color: '#f8fafc', accent: '#a855f7', bgColor: 'rgba(10,14,26,0.9)' } };
      case 'shape':
        return { name: 'Shape / Arrow', x: 420, y: 240, w: 180, h: 120, props: { shapeType: 'arrow', fillColor: '#6366f1', fillOpacity: 25, strokeColor: '#38bdf8', strokeWidth: 5 } };
      case 'qr':
        return { name: 'QR Code', x: 1080, y: 40, w: 160, h: 184, props: { url: 'https://youtube.com', label: 'Scan to Follow' } };
      case 'guest':
        return { name: 'Guest Camera', x: 920, y: 120, w: 320, h: 180, props: { label: 'GUEST', borderColor: '#22c55e', borderWidth: 3, shape: 'rounded' } };
      case 'website':
        return { name: 'Website URL', x: 80, y: 80, w: 480, h: 270, props: { url: '', interactive: false, zoom: 100, blendBg: 'normal', borderColor: '#38bdf8', borderWidth: 2, shape: 'rounded', chromaEnabled: false, chromaColor: '#00ff00', chromaSimilarity: 85, chromaSmoothness: 24 } };
      case 'mic':
        return { name: 'Microphone', x: 32, y: 472, w: 180, h: 96, props: { showVisual: true, showLabel: true, avatarText: 'MIC', shape: 'rounded', borderColor: '#22c55e', borderWidth: 2, waveStyle: 'radial_eq', waveOffset: 0, waveSensitivity: 1.8 } };
      default:
        return null;
    }
  }

  const EXTRA_TYPES = ['clock', 'slideshow', 'visualizer', 'blurbox', 'badge', 'livepill', 'progress', 'codebox', 'stopwatch', 'shape', 'qr', 'guest', 'website', 'mic'];
  function isExtraType(type) { return EXTRA_TYPES.includes(type); }

  function renderExtraSource(ctx, s, helpers) {
    const p = s.props || {};
    const t = (helpers.tickerOffset || 0) * 0.04;

    if (s.type === 'clock') {
      const now = new Date();
      let h = now.getHours();
      const ampm = h >= 12 ? 'PM' : 'AM';
      if (!p.format24) h = h % 12 || 12;
      const timeStr = `${String(h).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}${p.showSeconds !== false ? ':' + String(now.getSeconds()).padStart(2, '0') : ''}${p.format24 ? '' : ' ' + ampm}`;
      const dateStr = now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      ctx.save();
      if (p.style !== 'minimal') {
        ctx.fillStyle = p.bgColor || 'rgba(10,14,26,0.88)';
        rrect(ctx, s.x, s.y, s.w, s.h, p.style === 'pill' ? s.h / 2 : 12); ctx.fill();
        ctx.strokeStyle = p.accent || '#38bdf8'; ctx.lineWidth = p.style === 'neon' ? 2.5 : 1.5;
        if (p.style === 'neon') { ctx.shadowColor = p.accent || '#38bdf8'; ctx.shadowBlur = 14; }
        ctx.stroke(); ctx.shadowBlur = 0;
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = p.color || '#f8fafc';
      const fs = Math.max(16, Math.round(s.h * (p.showDate !== false ? 0.38 : 0.48)));
      ctx.font = `800 ${fs}px "JetBrains Mono", monospace, Inter, sans-serif`;
      ctx.fillText(timeStr, s.x + s.w / 2, s.y + s.h * (p.showDate !== false ? 0.40 : 0.52), s.w - 16);
      if (p.showDate !== false) {
        ctx.fillStyle = p.accent || '#38bdf8';
        ctx.font = `600 ${Math.max(11, Math.round(s.h * 0.19))}px Inter, system-ui, sans-serif`;
        ctx.fillText(dateStr, s.x + s.w / 2, s.y + s.h * 0.74, s.w - 16);
      }
      ctx.restore();
      return true;
    }

    if (s.type === 'slideshow') {
      const list = Array.isArray(p.slides) ? p.slides : [];
      ctx.save();
      rrect(ctx, s.x, s.y, s.w, s.h, Number(p.borderRadius) || 0); ctx.clip();
      if (!list.length) {
        ctx.fillStyle = 'rgba(15,23,42,0.85)'; ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#94a3b8'; ctx.font = '600 14px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('Add Slides in Edit Panel', s.x + s.w / 2, s.y + s.h / 2);
      } else {
        const sec = Math.max(2, Number(p.intervalSec) || 4);
        const idx = Math.floor((Date.now() / 1000) / sec) % list.length;
        const img = getSlideImg(list[idx]);
        if (img && img.complete && img.naturalWidth > 0) {
          if (p.fit === 'contain') {
            ctx.fillStyle = '#070b14'; ctx.fillRect(s.x, s.y, s.w, s.h);
            const vr = img.naturalWidth / img.naturalHeight, tr = s.w / s.h;
            let dw = s.w, dh = s.h, dx = s.x, dy = s.y;
            if (vr > tr) { dh = s.w / vr; dy = s.y + (s.h - dh) / 2; }
            else { dw = s.h * vr; dx = s.x + (s.w - dw) / 2; }
            ctx.drawImage(img, dx, dy, dw, dh);
          } else {
            const vr = img.naturalWidth / img.naturalHeight, tr = s.w / s.h;
            let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
            if (vr > tr) { sw = sh * tr; sx = (img.naturalWidth - sw) / 2; }
            else { sh = sw / tr; sy = (img.naturalHeight - sh) / 2; }
            ctx.drawImage(img, sx, sy, sw, sh, s.x, s.y, s.w, s.h);
          }
        }
        // Subtle dot indicator
        const dotGap = 12, startX = s.x + s.w / 2 - ((list.length - 1) * dotGap) / 2;
        for (let i = 0; i < Math.min(list.length, 10); i++) {
          ctx.beginPath(); ctx.arc(startX + i * dotGap, s.y + s.h - 14, i === idx ? 4 : 2.5, 0, Math.PI * 2);
          ctx.fillStyle = i === idx ? '#fff' : 'rgba(255,255,255,0.45)'; ctx.fill();
        }
      }
      ctx.restore();
      return true;
    }

    if (s.type === 'visualizer') {
      const bins = helpers.sampleSpectrumBins ? helpers.sampleSpectrumBins(Number(p.sensitivity) || 2.0) : new Float32Array(32);
      const count = Math.max(8, Math.min(32, Number(p.barCount) || 28));
      const c1 = p.color || '#38bdf8', c2 = p.color2 || '#a855f7';
      const cMode = p.colorMode || 'gradient';
      const glow = p.glow != null ? Number(p.glow) : 10;
      const colAt = (u) => {
        if (cMode === 'rainbow') return `hsl(${(u * 360 + t * 90) % 360}, 95%, 62%)`;
        if (cMode === 'single') return c1;
        return null; // use gradient
      };
      const grad = ctx.createLinearGradient(s.x, s.y, s.x + s.w, s.y + s.h);
      if (cMode === 'rainbow') {
        grad.addColorStop(0, `hsl(${(t * 70) % 360}, 95%, 62%)`);
        grad.addColorStop(0.5, `hsl(${(t * 70 + 120) % 360}, 95%, 62%)`);
        grad.addColorStop(1, `hsl(${(t * 70 + 240) % 360}, 95%, 62%)`);
      } else if (cMode === 'single') {
        grad.addColorStop(0, c1); grad.addColorStop(1, c1);
      } else {
        grad.addColorStop(0, c1); grad.addColorStop(1, c2);
      }
      ctx.save();
      ctx.fillStyle = grad; ctx.strokeStyle = grad; ctx.shadowColor = cMode === 'rainbow' ? `hsl(${(t * 70) % 360}, 95%, 62%)` : c1; ctx.shadowBlur = glow;
      const st = p.style || 'mirror_eq';
      // Gentle idle ripple so empty mic preview still shows sleek position
      const valAt = (i) => Math.max(bins[i % 32] || 0, 0.08 + Math.abs(Math.sin(t * 2 + i * 0.5)) * 0.14);
      if (st === 'circle') {
        const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
        const baseR = Math.max(16, Math.min(s.w, s.h) * 0.28);
        ctx.lineCap = 'round'; ctx.lineWidth = 4;
        for (let i = 0; i < count; i++) {
          const a = (i / count) * Math.PI * 2 + t * 0.4;
          const len = 4 + valAt(i) * baseR * 0.9;
          const col = colAt(i / count);
          if (col) { ctx.strokeStyle = col; ctx.shadowColor = col; }
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * baseR, cy + Math.sin(a) * baseR);
          ctx.lineTo(cx + Math.cos(a) * (baseR + len), cy + Math.sin(a) * (baseR + len));
          ctx.stroke();
        }
      } else if (st === 'wave') {
        ctx.lineWidth = 3.5; ctx.beginPath();
        const mid = s.y + s.h / 2;
        for (let i = 0; i < count; i++) {
          const px = s.x + (i / (count - 1)) * s.w;
          const py = mid + (i % 2 === 0 ? -1 : 1) * valAt(i) * s.h * 0.42;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.stroke();
      } else if (st === 'ribbon_wave') {
        // Smooth filled sine/FFT ribbon wave
        ctx.beginPath();
        ctx.moveTo(s.x, s.y + s.h);
        for (let i = 0; i < count; i++) {
          const px = s.x + (i / (count - 1)) * s.w;
          const py = s.y + s.h - Math.max(8, valAt(i) * s.h * 0.88);
          if (i === 0) ctx.lineTo(px, py);
          else {
            const prevX = s.x + ((i - 1) / (count - 1)) * s.w;
            const prevY = s.y + s.h - Math.max(8, valAt(i - 1) * s.h * 0.88);
            ctx.quadraticCurveTo(prevX, prevY, (prevX + px) / 2, (prevY + py) / 2);
          }
        }
        ctx.lineTo(s.x + s.w, s.y + s.h);
        ctx.closePath();
        ctx.globalAlpha = 0.72; ctx.fill();
        ctx.globalAlpha = 1; ctx.lineWidth = 2.5; ctx.stroke();
      } else if (st === 'sym_wave') {
        // Butterfly mirrored top/bottom filled waveform
        const mid = s.y + s.h / 2;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const px = s.x + (i / (count - 1)) * s.w;
          const py = mid - valAt(i) * s.h * 0.46;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        for (let i = count - 1; i >= 0; i--) {
          const px = s.x + (i / (count - 1)) * s.w;
          const py = mid + valAt(i) * s.h * 0.46;
          ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.globalAlpha = 0.62; ctx.fill();
        ctx.globalAlpha = 1; ctx.lineWidth = 2; ctx.stroke();
      } else if (st === 'dot_matrix') {
        // Segmented retro LED dot matrix bars
        const step = s.w / count, bw = Math.max(3, step * 0.7);
        const rows = 10, gap = 3, rh = Math.max(3, (s.h - gap * rows) / rows);
        for (let i = 0; i < count; i++) {
          const active = Math.max(1, Math.round(valAt(i) * rows));
          const col = colAt(i / count);
          if (col) { ctx.fillStyle = col; ctx.shadowColor = col; }
          for (let r = 0; r < active; r++) {
            const ry = s.y + s.h - (r + 1) * (rh + gap);
            rrect(ctx, s.x + i * step + (step - bw) / 2, ry, bw, rh, 2); ctx.fill();
          }
        }
      } else if (st === 'double_bars') {
        // Studio bars with floating peak-hold caps
        const step = s.w / count, bw = Math.max(3, step * 0.66);
        for (let i = 0; i < count; i++) {
          const v = valAt(i);
          const bh = Math.max(4, v * s.h * 0.86);
          const bx = s.x + i * step + (step - bw) / 2;
          const col = colAt(i / count);
          if (col) { ctx.fillStyle = col; ctx.shadowColor = col; }
          rrect(ctx, bx, s.y + s.h - bh, bw, bh, 3); ctx.fill();
          const capY = Math.max(s.y + 2, s.y + s.h - bh - 7 - Math.abs(Math.sin(t * 2.5 + i)) * 5);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(bx, capY, bw, 3);
          ctx.fillStyle = grad;
        }
      } else if (st === 'orb_pulse') {
        // Expanding concentric neon bass rings
        const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
        const maxR = Math.max(20, Math.min(s.w, s.h) * 0.48);
        let avg = 0; for (let i = 0; i < 16; i++) avg += valAt(i); avg /= 16;
        for (let k = 0; k < 4; k++) {
          const prog = ((t * 0.35 + k * 0.25) % 1);
          const r = Math.max(8, prog * maxR * (0.65 + avg * 0.55));
          const col = colAt(k / 4);
          if (col) { ctx.strokeStyle = col; ctx.shadowColor = col; }
          ctx.globalAlpha = (1 - prog) * 0.9;
          ctx.lineWidth = 2.5 + (1 - prog) * 4;
          ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.globalAlpha = 0.92;
        ctx.beginPath(); ctx.arc(cx, cy, Math.max(10, maxR * (0.2 + avg * 0.26)), 0, Math.PI * 2); ctx.fill();
      } else if (st === 'spiral_eq') {
        // Spinning galaxy spiral dots driven by live FFT bins
        const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
        const maxR = Math.max(18, Math.min(s.w, s.h) * 0.46);
        for (let i = 0; i < count; i++) {
          const v = valAt(i);
          const a = (i / count) * Math.PI * 4 + t * 1.1;
          const rr = (i / count) * maxR * (0.7 + v * 0.45);
          const col = colAt(i / count);
          if (col) { ctx.fillStyle = col; ctx.shadowColor = col; }
          ctx.beginPath();
          ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 2.5 + v * 6.5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (st === 'bars') {
        const step = s.w / count, bw = Math.max(3, step * 0.68);
        for (let i = 0; i < count; i++) {
          const bh = Math.max(4, valAt(i) * s.h * 0.92);
          const col = colAt(i / count);
          if (col) { ctx.fillStyle = col; ctx.shadowColor = col; }
          rrect(ctx, s.x + i * step + (step - bw) / 2, s.y + s.h - bh, bw, bh, 4); ctx.fill();
        }
      } else {
        // mirror_eq
        const step = s.w / count, bw = Math.max(3, step * 0.68), mid = s.y + s.h / 2;
        for (let i = 0; i < count; i++) {
          const hh = Math.max(3, valAt(i) * s.h * 0.46);
          const col = colAt(i / count);
          if (col) { ctx.fillStyle = col; ctx.shadowColor = col; }
          rrect(ctx, s.x + i * step + (step - bw) / 2, mid - hh, bw, hh * 2, 4); ctx.fill();
        }
      }
      ctx.restore();
      return true;
    }

    if (s.type === 'blurbox') {
      ctx.save();
      const str = Math.max(4, Math.min(36, Number(p.strength) || 14));
      const mode = p.mode || 'pixel';
      if (mode === 'frosted') {
        ctx.fillStyle = `rgba(15, 23, 42, ${Math.min(0.95, 0.55 + str / 80)})`;
        rrect(ctx, s.x, s.y, s.w, s.h, 10); ctx.fill();
        ctx.strokeStyle = 'rgba(148,163,184,0.35)'; ctx.lineWidth = 1.5; ctx.stroke();
      } else {
        // Real downscale-upscale pixelate privacy shield from canvas underneath!
        const srcCanvas = ctx.canvas;
        const sxRatio = srcCanvas.width / (helpers.baseW || 1280);
        const syRatio = srcCanvas.height / (helpers.baseH || 720);
        const px = Math.max(0, Math.round(s.x * sxRatio));
        const py = Math.max(0, Math.round(s.y * syRatio));
        const pw = Math.max(1, Math.round(s.w * sxRatio));
        const ph = Math.max(1, Math.round(s.h * syRatio));
        const tw = Math.max(2, Math.round(pw / str));
        const th = Math.max(2, Math.round(ph / str));
        if (blurCanvas.width !== tw || blurCanvas.height !== th) {
          blurCanvas.width = tw; blurCanvas.height = th;
        }
        try {
          blurCtx.imageSmoothingEnabled = true;
          blurCtx.drawImage(srcCanvas, px, py, pw, ph, 0, 0, tw, th);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(blurCanvas, 0, 0, tw, th, s.x, s.y, s.w, s.h);
          ctx.imageSmoothingEnabled = true;
        } catch (_) {
          ctx.fillStyle = '#0f172a'; ctx.fillRect(s.x, s.y, s.w, s.h);
        }
      }
      if (p.showLabel) {
        ctx.fillStyle = 'rgba(248,250,252,0.85)';
        ctx.font = '700 14px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(p.label || 'HIDDEN', s.x + s.w / 2, s.y + s.h / 2);
      }
      ctx.restore();
      return true;
    }

    if (s.type === 'badge') {
      const platColors = { youtube: '#ef4444', tiktok: '#22d3ee', instagram: '#ec4899', twitch: '#a855f7', discord: '#5865f2', x: '#f8fafc', facebook: '#3b82f6' };
      const platShort = { youtube: 'YT', tiktok: 'TT', instagram: 'IG', twitch: 'TW', discord: 'DC', x: 'X', facebook: 'FB' };
      const col = p.accent || platColors[p.platform] || '#ef4444';
      const pulse = p.pulse !== false ? 1 + Math.sin(t * 3) * 0.02 : 1;
      ctx.save();
      ctx.translate(s.x + s.w / 2, s.y + s.h / 2); ctx.scale(pulse, pulse); ctx.translate(-(s.x + s.w / 2), -(s.y + s.h / 2));
      ctx.fillStyle = 'rgba(10, 14, 26, 0.92)';
      rrect(ctx, s.x, s.y, s.w, s.h, s.h / 2); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();
      const icR = s.h * 0.34;
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(s.x + s.h / 2, s.y + s.h / 2, icR, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = p.platform === 'x' || p.platform === 'tiktok' ? '#090d16' : '#fff';
      ctx.font = `800 ${Math.max(10, Math.round(icR * 0.78))}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(platShort[p.platform] || 'LIVE', s.x + s.h / 2, s.y + s.h / 2 + 1);
      ctx.textAlign = 'left'; ctx.fillStyle = '#f8fafc';
      ctx.font = `700 ${Math.max(12, Math.round(s.h * 0.36))}px Inter, system-ui, sans-serif`;
      ctx.fillText(p.handle || '@yourchannel', s.x + s.h * 0.95, s.y + s.h / 2 + 1, s.w - s.h * 1.15);
      ctx.restore();
      return true;
    }

    if (s.type === 'livepill') {
      const blink = Math.sin(t * 4) > -0.25;
      const col = p.color || '#ef4444';
      const sec = helpers.liveDurationSec || 0;
      const timerTxt = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      ctx.save();
      ctx.fillStyle = p.bgColor || 'rgba(10,14,26,0.9)';
      rrect(ctx, s.x, s.y, s.w, s.h, s.h / 2); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 1.8; ctx.stroke();
      ctx.fillStyle = blink ? col : 'rgba(239,68,68,0.25)';
      ctx.beginPath(); ctx.arc(s.x + 20, s.y + s.h / 2, Math.max(5, s.h * 0.16), 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.font = `800 ${Math.max(11, Math.round(s.h * 0.36))}px Inter, system-ui, sans-serif`;
      ctx.fillText(`${(p.label || 'LIVE').slice(0, 12)}${p.showTimer !== false ? '  ' + timerTxt : ''}`, s.x + 34, s.y + s.h / 2 + 1, s.w - 44);
      ctx.restore();
      return true;
    }

    if (s.type === 'progress') {
      const pct = p.looping ? ((t * 0.35) % 1) : Math.max(0, Math.min(1, (Number(p.percent) || 0) / 100));
      const c1 = p.color || '#6366f1', c2 = p.color2 || '#38bdf8';
      ctx.save();
      if (p.label) {
        ctx.fillStyle = '#f8fafc'; ctx.font = '700 13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left'; ctx.fillText(p.label, s.x + 2, s.y + 13);
        if (!p.looping) { ctx.textAlign = 'right'; ctx.fillStyle = c2; ctx.fillText(`${Math.round(pct * 100)}%`, s.x + s.w - 2, s.y + 13); }
      }
      const by = s.y + (p.label ? 20 : 4), bh = Math.max(10, s.h - (p.label ? 22 : 8));
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)'; rrect(ctx, s.x, by, s.w, bh, bh / 2); ctx.fill();
      const g = ctx.createLinearGradient(s.x, 0, s.x + s.w, 0);
      g.addColorStop(0, c1); g.addColorStop(1, c2);
      ctx.fillStyle = g;
      if (p.looping) {
        const segW = s.w * 0.32;
        const sx = s.x + pct * (s.w - segW);
        rrect(ctx, sx, by, segW, bh, bh / 2); ctx.fill();
      } else if (pct > 0) {
        rrect(ctx, s.x, by, Math.max(bh, s.w * pct), bh, bh / 2); ctx.fill();
      }
      ctx.restore();
      return true;
    }

    if (s.type === 'codebox') {
      ctx.save();
      ctx.fillStyle = 'rgba(10, 14, 24, 0.94)';
      rrect(ctx, s.x, s.y, s.w, s.h, 12); ctx.fill();
      ctx.strokeStyle = 'rgba(148,163,184,0.28)'; ctx.lineWidth = 1.5; ctx.stroke();
      // Header bar + macOS dots
      ctx.fillStyle = 'rgba(30,41,59,0.85)';
      rrect(ctx, s.x, s.y, s.w, 30, 12); ctx.fill();
      ['#ef4444', '#f59e0b', '#22c55e'].forEach((c, i) => {
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(s.x + 16 + i * 16, s.y + 15, 5, 0, Math.PI * 2); ctx.fill();
      });
      ctx.fillStyle = '#94a3b8'; ctx.font = '600 12px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(p.title || 'terminal.sh', s.x + s.w / 2, s.y + 15);
      // Code lines
      const fs = Math.max(12, Math.min(34, Number(p.fontSize) || 18));
      ctx.font = `600 ${fs}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      const lines = String(p.code || '').split('\n');
      lines.forEach((ln, i) => {
        const ly = s.y + 42 + i * (fs + 8);
        if (ly + fs > s.y + s.h - 8) return;
        ctx.fillStyle = ln.trim().startsWith('#') || ln.trim().startsWith('//') ? '#64748b' : ln.trim().startsWith('$') ? (p.accent || '#22c55e') : '#e2e8f0';
        ctx.fillText(ln, s.x + 16, ly, s.w - 32);
      });
      ctx.restore();
      return true;
    }

    if (s.type === 'stopwatch') {
      const txt = formatStopwatch(getSwMs(s.id));
      ctx.save();
      ctx.fillStyle = p.bgColor || 'rgba(10,14,26,0.9)';
      rrect(ctx, s.x, s.y, s.w, s.h, 12); ctx.fill();
      ctx.strokeStyle = p.accent || '#a855f7'; ctx.lineWidth = 2; ctx.stroke();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = p.accent || '#a855f7';
      ctx.font = '700 11px Inter, system-ui, sans-serif';
      ctx.fillText((p.label || 'ELAPSED').toUpperCase(), s.x + s.w / 2, s.y + s.h * 0.25);
      ctx.fillStyle = p.color || '#f8fafc';
      ctx.font = `800 ${Math.max(18, Math.round(s.h * 0.42))}px "JetBrains Mono", monospace`;
      ctx.fillText(txt, s.x + s.w / 2, s.y + s.h * 0.64, s.w - 16);
      ctx.restore();
      return true;
    }

    if (s.type === 'shape') {
      const hex = /^#[0-9a-f]{6}$/i.test(p.fillColor || '') ? p.fillColor : '#6366f1';
      const n = parseInt(hex.slice(1), 16);
      const fillOp = Math.max(0, Math.min(100, Number(p.fillOpacity ?? 25))) / 100;
      const fill = `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${fillOp})`;
      const stroke = p.strokeColor || '#38bdf8';
      const sw = Math.max(1, Number(p.strokeWidth) || 5);
      ctx.save();
      ctx.fillStyle = fill; ctx.strokeStyle = stroke; ctx.lineWidth = sw;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const st = p.shapeType || 'arrow';
      if (st === 'circle' || st === 'ring') {
        const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
        ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(4, s.w / 2 - sw), Math.max(4, s.h / 2 - sw), 0, 0, Math.PI * 2);
        if (st === 'circle') ctx.fill();
        ctx.stroke();
      } else if (st === 'pill') {
        rrect(ctx, s.x + sw / 2, s.y + sw / 2, s.w - sw, s.h - sw, Math.min(s.w, s.h) / 2);
        ctx.fill(); ctx.stroke();
      } else if (st === 'arrow') {
        const yMid = s.y + s.h / 2;
        const head = Math.min(s.w * 0.35, s.h * 0.45);
        ctx.beginPath();
        ctx.moveTo(s.x + sw, yMid);
        ctx.lineTo(s.x + s.w - sw, yMid);
        ctx.moveTo(s.x + s.w - sw - head, yMid - head * 0.8);
        ctx.lineTo(s.x + s.w - sw, yMid);
        ctx.lineTo(s.x + s.w - sw - head, yMid + head * 0.8);
        ctx.stroke();
      } else {
        rrect(ctx, s.x + sw / 2, s.y + sw / 2, s.w - sw, s.h - sw, 10);
        ctx.fill(); ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (s.type === 'qr') {
      if (global.RelayCastOverlays?.encodeQrMatrix) {
        try {
          const mat = global.RelayCastOverlays.encodeQrMatrix(p.url || 'https://youtube.com');
          const pad = 10;
          const labelH = p.label ? 22 : 0;
          const qSize = Math.max(40, Math.min(s.w - pad * 2, s.h - pad * 2 - labelH));
          const qx = s.x + (s.w - qSize) / 2, qy = s.y + pad;
          ctx.save();
          ctx.fillStyle = '#fff'; rrect(ctx, s.x, s.y, s.w, s.h, 12); ctx.fill();
          const cell = qSize / mat.length;
          ctx.fillStyle = '#090d16';
          for (let r = 0; r < mat.length; r++) for (let c = 0; c < mat.length; c++) {
            if (mat[r][c] === 1) ctx.fillRect(qx + c * cell, qy + r * cell, Math.ceil(cell), Math.ceil(cell));
          }
          if (p.label) {
            ctx.fillStyle = '#0f172a'; ctx.font = '700 12px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center'; ctx.fillText(p.label.slice(0, 22), s.x + s.w / 2, s.y + s.h - 8);
          }
          ctx.restore();
        } catch (_) {}
      }
      return true;
    }

    if (s.type === 'guest') {
      const gv = global.RelayCastPro?.getGuestVideo?.();
      ctx.save();
      rrect(ctx, s.x, s.y, s.w, s.h, p.shape === 'rect' ? 0 : p.shape === 'circle' ? Math.min(s.w, s.h) / 2 : 12);
      ctx.clip();
      if (gv) {
        const vr = gv.videoWidth / gv.videoHeight, tr = s.w / s.h;
        let sx = 0, sy = 0, sw = gv.videoWidth, sh = gv.videoHeight;
        if (vr > tr) { sw = sh * tr; sx = (gv.videoWidth - sw) / 2; }
        else { sh = sw / tr; sy = (gv.videoHeight - sh) / 2; }
        ctx.drawImage(gv, sx, sy, sw, sh, s.x, s.y, s.w, s.h);
      } else {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)'; ctx.fillRect(s.x, s.y, s.w, s.h);
        ctx.fillStyle = '#94a3b8'; ctx.font = '600 13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('Waiting for Guest (Pro → Prep)', s.x + s.w / 2, s.y + s.h / 2);
      }
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = p.borderColor || '#22c55e'; ctx.lineWidth = Number(p.borderWidth) || 3;
      rrect(ctx, s.x, s.y, s.w, s.h, p.shape === 'rect' ? 0 : p.shape === 'circle' ? Math.min(s.w, s.h) / 2 : 12);
      ctx.stroke();
      if (p.label) {
        ctx.fillStyle = 'rgba(0,0,0,0.68)'; ctx.fillRect(s.x + 8, s.y + s.h - 26, Math.min(s.w - 16, 90), 20);
        ctx.fillStyle = '#fff'; ctx.font = '700 11px Inter, system-ui, sans-serif'; ctx.textAlign = 'left';
        ctx.fillText(p.label.slice(0, 12), s.x + 14, s.y + s.h - 12);
      }
      ctx.restore();
      return true;
    }

    if (s.type === 'website') {
      const cap = helpers.websiteTabStreams?.get(s.id);
      if (cap && cap.video && cap.video.readyState >= 2 && cap.video.videoWidth > 0) {
        ctx.save();
        rrect(ctx, s.x, s.y, s.w, s.h, p.shape === 'rect' ? 0 : p.shape === 'circle' ? Math.min(s.w, s.h) / 2 : 12);
        ctx.clip();
        if (p.chromaEnabled && helpers.getChromaKeyedCanvas) {
          const keyed = helpers.getChromaKeyedCanvas(cap.video, p.chromaColor || '#00ff00', p.chromaSimilarity ?? 85, p.chromaSmoothness ?? 24);
          ctx.drawImage(keyed, s.x, s.y, s.w, s.h);
        } else {
          ctx.drawImage(cap.video, s.x, s.y, s.w, s.h);
        }
        ctx.restore();
      } else if (!p.url && !p.localHtmlId && !helpers.isExportFrame) {
        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        rrect(ctx, s.x, s.y, s.w, s.h, p.shape === 'rect' ? 0 : 12); ctx.fill();
        ctx.strokeStyle = p.borderColor || '#38bdf8'; ctx.lineWidth = 2; ctx.setLineDash([7, 5]); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = '#e0f2fe'; ctx.font = '700 15px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('Website URL Source', s.x + s.w / 2, s.y + s.h / 2 - 12);
        ctx.fillStyle = '#94a3b8'; ctx.font = '500 12px Inter, system-ui, sans-serif';
        ctx.fillText('Paste URL or Load Folder in Edit panel', s.x + s.w / 2, s.y + s.h / 2 + 12);
        ctx.restore();
      }
      if (Number(p.borderWidth) > 0 && !p.chromaEnabled) {
        ctx.save();
        ctx.strokeStyle = p.borderColor || '#38bdf8'; ctx.lineWidth = Number(p.borderWidth);
        rrect(ctx, s.x, s.y, s.w, s.h, p.shape === 'rect' ? 0 : p.shape === 'circle' ? Math.min(s.w, s.h) / 2 : 12);
        ctx.stroke();
        ctx.restore();
      }
      return true;
    }

    if (s.type === 'mic') {
      if (p.showVisual === false) return true;
      const micOn = !!helpers.micActive;
      const micMuted = !!helpers.micMuted;
      const accent = micMuted ? '#ef4444' : (micOn ? (p.borderColor || '#22c55e') : '#64748b');
      const level = helpers.getDisplayVoiceLevel ? helpers.getDisplayVoiceLevel() : 0;
      const shape = p.shape || 'rounded';
      const iconStyle = p.micIcon || 'classic';
      const compactShape = shape === 'circle' || shape === 'diamond' || shape === 'hexagon' || shape === 'octagon';
      const showLbl = p.showLabel !== false && !compactShape;
      const cx = s.x + s.w / 2;
      const cy = s.y + s.h / 2;
      const my = cy - (showLbl ? 8 : 0);

      // Draw card background clipped to exact selected shape
      ctx.save();
      if (helpers.applyShapeClip) {
        helpers.applyShapeClip(ctx, s.x, s.y, s.w, s.h, shape);
      } else {
        const rad = shape === 'rect' ? 0 : shape === 'pill' ? Math.min(s.w, s.h) * 0.48 : 14;
        rrect(ctx, s.x, s.y, s.w, s.h, rad);
        ctx.clip();
      }
      ctx.fillStyle = 'rgba(10, 14, 26, 0.90)';
      ctx.fillRect(s.x, s.y, s.w, s.h);
      ctx.restore();

      // Stroke exact selected shape outline
      if (Number(p.borderWidth ?? 2) > 0) {
        ctx.save();
        ctx.strokeStyle = accent;
        ctx.lineWidth = Math.max(1.5, Number(p.borderWidth ?? 2));
        if (helpers.strokeShapeOutline) {
          helpers.strokeShapeOutline(ctx, s.x, s.y, s.w, s.h, shape);
        } else {
          rrect(ctx, s.x, s.y, s.w, s.h, shape === 'rect' ? 0 : 14);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Draw real shape-aware voice wave with custom wave colors/glow/thickness
      if (p.waveStyle && p.waveStyle !== 'off' && helpers.drawVoiceWaveBorder) {
        helpers.drawVoiceWaveBorder(s.x, s.y, s.w, s.h, accent, level, p.waveStyle, shape, true, Math.max(16, Math.min(s.w, s.h) * 0.28), p.waveOffset ?? 0, p.waveSensitivity ?? 1.8, {
          color1: p.waveColor || accent,
          color2: p.waveColor2 || '#38bdf8',
          colorMode: p.waveColorMode || 'single',
          glow: p.waveGlow ?? 14,
          thickness: p.waveWidth ?? 1,
          hasCustomColor: !!p.waveColor,
        });
      }

      // Center icon circle badge
      const r = Math.max(14, Math.min(s.w, s.h) * (compactShape ? 0.30 : 0.25));
      ctx.save();
      if (p.showIconBg !== false) {
        ctx.beginPath(); ctx.arc(cx, my, r, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.globalAlpha = micOn && !micMuted ? 0.95 : 0.35;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Selectable Mic Icon renderer (10 crisp vector icons + custom image upload)
      const k = r / 22;
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.8, 2.2 * k);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (iconStyle === 'image' && p.micIconSrc && helpers.getImage) {
        const img = helpers.getImage(p.micIconSrc);
        if (img && img.complete && img.naturalWidth > 0) {
          const diam = r * 1.76;
          const nw = img.naturalWidth, nh = img.naturalHeight;
          const scale = Math.max(diam / nw, diam / nh);
          const sw = diam / scale, sh = diam / scale;
          const sx = (nw - sw) / 2, sy = (nh - sh) / 2;
          ctx.save();
          ctx.beginPath(); ctx.arc(cx, my, r * 0.88, 0, Math.PI * 2); ctx.clip();
          ctx.drawImage(img, sx, sy, sw, sh, cx - r * 0.88, my - r * 0.88, diam, diam);
          ctx.restore();
        } else {
          ctx.font = `700 ${Math.round(r * 0.62)}px Inter, system-ui, sans-serif`;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('IMG', cx, my + 1);
        }
      } else if (iconStyle === 'custom') {
        const txt = String(p.micIconText || 'MIC').trim().slice(0, 3).toUpperCase();
        ctx.font = `800 ${Math.round(r * 0.68)}px Inter, system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(txt, cx, my + 1);
      } else if (iconStyle === 'condenser') {
        ctx.beginPath(); ctx.roundRect(cx - 5.5 * k, my - 10 * k, 11 * k, 14 * k, 5.5 * k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 4 * k, my - 5 * k); ctx.lineTo(cx + 4 * k, my - 5 * k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 4 * k, my - 1.5 * k); ctx.lineTo(cx + 4 * k, my - 1.5 * k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 8.5 * k, my - 2 * k); ctx.lineTo(cx - 8.5 * k, my + 3 * k); ctx.arc(cx, my + 3 * k, 8.5 * k, Math.PI, 0, true); ctx.lineTo(cx + 8.5 * k, my - 2 * k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx, my + 11.5 * k); ctx.lineTo(cx, my + 14.5 * k); ctx.moveTo(cx - 5 * k, my + 14.5 * k); ctx.lineTo(cx + 5 * k, my + 14.5 * k); ctx.stroke();
      } else if (iconStyle === 'podcast') {
        ctx.beginPath(); ctx.arc(cx - 1 * k, my - 4 * k, 6.5 * k, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(10,14,26,0.55)'; ctx.lineWidth = Math.max(1.2, 1.4 * k);
        ctx.beginPath(); ctx.moveTo(cx - 6 * k, my - 4 * k); ctx.lineTo(cx + 4 * k, my - 4 * k); ctx.stroke();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(1.8, 2.2 * k);
        ctx.beginPath(); ctx.moveTo(cx - 1 * k, my + 2.5 * k); ctx.lineTo(cx - 1 * k, my + 11 * k); ctx.lineTo(cx + 8 * k, my + 11 * k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 6 * k, my + 11 * k); ctx.lineTo(cx - 1 * k, my + 11 * k); ctx.stroke();
      } else if (iconStyle === 'headset') {
        ctx.beginPath(); ctx.arc(cx, my + 1 * k, 9 * k, Math.PI, 0, false); ctx.stroke();
        ctx.beginPath(); ctx.roundRect(cx - 11.5 * k, my + 1 * k, 4.5 * k, 8 * k, 2 * k); ctx.fill();
        ctx.beginPath(); ctx.roundRect(cx + 7 * k, my + 1 * k, 4.5 * k, 8 * k, 2 * k); ctx.fill();
        ctx.beginPath(); ctx.moveTo(cx + 8 * k, my + 8.5 * k); ctx.quadraticCurveTo(cx + 6 * k, my + 12.5 * k, cx + 1 * k, my + 12 * k); ctx.stroke();
      } else if (iconStyle === 'wave') {
        const amp = micOn && !micMuted ? Math.min(1, 0.25 + level * 2.2) : 0.35;
        const bars = [0.42, 0.78, 1.0, 0.72, 0.45];
        for (let i = 0; i < bars.length; i++) {
          const bh = Math.max(4 * k, 18 * k * bars[i] * (0.5 + amp * 0.65));
          const bx = cx + (i - 2) * 5 * k;
          ctx.beginPath(); ctx.moveTo(bx, my - bh / 2); ctx.lineTo(bx, my + bh / 2);
          ctx.lineWidth = Math.max(2, 2.8 * k); ctx.stroke();
        }
      } else if (iconStyle === 'speaker') {
        ctx.beginPath();
        ctx.moveTo(cx - 9 * k, my - 4 * k); ctx.lineTo(cx - 4 * k, my - 4 * k);
        ctx.lineTo(cx + 2 * k, my - 9 * k); ctx.lineTo(cx + 2 * k, my + 9 * k);
        ctx.lineTo(cx - 4 * k, my + 4 * k); ctx.lineTo(cx - 9 * k, my + 4 * k); ctx.closePath();
        ctx.fill();
        ctx.beginPath(); ctx.arc(cx + 2.5 * k, my, 5 * k, -0.8, 0.8); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx + 2.5 * k, my, 9 * k, -0.8, 0.8); ctx.stroke();
      } else if (iconStyle === 'radio') {
        ctx.beginPath(); ctx.arc(cx, my - 1 * k, 2.6 * k, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cx, my - 1 * k, 6.5 * k, -0.9, 0.9); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, my - 1 * k, 6.5 * k, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, my - 1 * k, 10.5 * k, -0.9, 0.9); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, my - 1 * k, 10.5 * k, Math.PI - 0.9, Math.PI + 0.9); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx, my + 2 * k); ctx.lineTo(cx, my + 12 * k); ctx.stroke();
      } else if (iconStyle === 'music') {
        ctx.beginPath(); ctx.moveTo(cx - 2 * k, my + 6 * k); ctx.lineTo(cx - 2 * k, my - 9 * k); ctx.lineTo(cx + 8 * k, my - 11 * k); ctx.lineTo(cx + 8 * k, my + 3 * k); ctx.stroke();
        ctx.beginPath(); ctx.ellipse(cx - 5 * k, my + 6.5 * k, 4 * k, 3 * k, -0.25, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(cx + 5 * k, my + 3.5 * k, 4 * k, 3 * k, -0.25, 0, Math.PI * 2); ctx.fill();
      } else {
        // classic studio mic
        ctx.beginPath(); ctx.roundRect(cx - 4.5 * k, my - 9.5 * k, 9 * k, 13.5 * k, 4.5 * k); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, my - 1 * k, 7.5 * k, 0, Math.PI); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx, my + 6.5 * k); ctx.lineTo(cx, my + 10.5 * k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 4 * k, my + 10.5 * k); ctx.lineTo(cx + 4 * k, my + 10.5 * k); ctx.stroke();
      }

      if (micMuted) {
        ctx.strokeStyle = '#fca5a5'; ctx.lineWidth = Math.max(2.2, 2.8 * k);
        ctx.beginPath(); ctx.moveTo(cx - 10 * k, my - 10 * k); ctx.lineTo(cx + 10 * k, my + 10 * k); ctx.stroke();
      }

      if (showLbl) {
        ctx.fillStyle = micMuted ? '#fca5a5' : (micOn ? '#f8fafc' : '#94a3b8');
        ctx.font = '700 11px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(micMuted ? 'MIC MUTED' : (micOn ? (p.avatarText || 'MIC LIVE') : 'MIC OFF'), cx, s.y + s.h - 7, s.w - 14);
      }
      ctx.restore();
      return true;
    }

    return false;
  }

  global.RelayCastExtraSources = {
    EXTRA_TYPES,
    isExtraType,
    createDefaults,
    renderExtraSource,
    toggleSw,
    resetSw,
  };
})(window);
