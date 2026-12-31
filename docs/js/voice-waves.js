/* RelayCast Module: Shape-Aware & Custom-Color Real-FFT Voice Wave Animations */
(function (global) {
  'use strict';

  const EXTRA_WAVE_OPTIONS = [
    ['aurora_silk', 'Aurora Silk Ribbon (New)'],
    ['lightning_arc', 'Electric Lightning Arcs (New)'],
    ['fire_flame', 'Fire Flame Aura (New)'],
    ['mirror_perimeter', 'Dual In+Out Border EQ (New)'],
    ['prism_star', 'Prism Starburst Rays (New)'],
    ['double_helix', 'DNA Double Helix (New)'],
    ['heartbeat_ecg', 'Heartbeat ECG Pulse (New)'],
    ['shockwave_rings', 'Shape Shockwave Echoes (New)'],
    ['galaxy_vortex', 'Galaxy Vortex Sparkles (New)'],
    ['matrix_pulse', 'Matrix Digital Perimeter (New)'],
  ];

  const EXTRA_WAVE_IDS = new Set(EXTRA_WAVE_OPTIONS.map(([id]) => id));

  function parseHex(hex) {
    const clean = String(hex || '#6366f1').replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const n = parseInt(full, 16);
    if (!Number.isFinite(n)) return [99, 102, 241];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mixHex(c1, c2, u) {
    const [r1, g1, b1] = parseHex(c1);
    const [r2, g2, b2] = parseHex(c2);
    const f = Math.max(0, Math.min(1, u));
    return `rgb(${Math.round(r1 + (r2 - r1) * f)}, ${Math.round(g1 + (g2 - g1) * f)}, ${Math.round(b1 + (b2 - b1) * f)})`;
  }

  function resolveWaveColor(opts, u, t, fallback1, fallback2) {
    const c1 = opts?.color1 || fallback1 || '#6366f1';
    const c2 = opts?.color2 || fallback2 || '#38bdf8';
    const mode = opts?.colorMode || 'single';
    if (mode === 'rainbow') return `hsl(${(u * 360 + t * 3.5) % 360}, 95%, 62%)`;
    if (mode === 'gradient') return mixHex(c1, c2, 0.5 + 0.5 * Math.sin((u * Math.PI * 2) + t * 0.04));
    return c1;
  }

  function samplePolygon(verts, u) {
    const n = verts.length;
    const lens = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
      const a = verts[i], b = verts[(i + 1) % n];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      lens.push(len); total += len;
    }
    let d = (((u % 1) + 1) % 1) * total;
    for (let i = 0; i < n; i++) {
      if (d <= lens[i] || i === n - 1) {
        const a = verts[i], b = verts[(i + 1) % n];
        const f = lens[i] > 0 ? d / lens[i] : 0;
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const len = lens[i] || 1;
        // Outward normal for clockwise vertices in screen coordinates (y-down): (dy, -dx)/len
        return { px: a[0] + dx * f, py: a[1] + dy * f, nx: dy / len, ny: -dx / len };
      }
      d -= lens[i];
    }
    return { px: verts[0][0], py: verts[0][1], nx: 0, ny: -1 };
  }

  function sampleRoundedRect(x, y, w, h, rad, u) {
    const r = Math.max(0, Math.min(rad, Math.min(w, h) / 2));
    const sw = Math.max(0, w - r * 2);
    const sh = Math.max(0, h - r * 2);
    const arcLen = Math.PI * r / 2;
    const segs = [
      { type: 'line', len: sw, x1: x + r, y1: y, x2: x + w - r, y2: y, nx: 0, ny: -1 },
      { type: 'arc', len: arcLen, cx: x + w - r, cy: y + r, a0: -Math.PI / 2, a1: 0 },
      { type: 'line', len: sh, x1: x + w, y1: y + r, x2: x + w, y2: y + h - r, nx: 1, ny: 0 },
      { type: 'arc', len: arcLen, cx: x + w - r, cy: y + h - r, a0: 0, a1: Math.PI / 2 },
      { type: 'line', len: sw, x1: x + w - r, y1: y + h, x2: x + r, y2: y + h, nx: 0, ny: 1 },
      { type: 'arc', len: arcLen, cx: x + r, cy: y + h - r, a0: Math.PI / 2, a1: Math.PI },
      { type: 'line', len: sh, x1: x, y1: y + h - r, x2: x, y2: y + r, nx: -1, ny: 0 },
      { type: 'arc', len: arcLen, cx: x + r, cy: y + r, a0: Math.PI, a1: Math.PI * 1.5 },
    ];
    const total = segs.reduce((s, g) => s + g.len, 0) || 1;
    let d = (((u % 1) + 1) % 1) * total;
    for (let i = 0; i < segs.length; i++) {
      const g = segs[i];
      if (d <= g.len || i === segs.length - 1) {
        const f = g.len > 0 ? Math.max(0, Math.min(1, d / g.len)) : 0;
        if (g.type === 'line') {
          return { px: g.x1 + (g.x2 - g.x1) * f, py: g.y1 + (g.y2 - g.y1) * f, nx: g.nx, ny: g.ny };
        }
        const a = g.a0 + (g.a1 - g.a0) * f;
        const nx = Math.cos(a), ny = Math.sin(a);
        return { px: g.cx + nx * r, py: g.cy + ny * r, nx, ny };
      }
      d -= g.len;
    }
    return { px: x + r, py: y, nx: 0, ny: -1 };
  }

  // Unified perimeter sampler returning exact point (px, py) and outward unit normal (nx, ny) for ANY shape!
  function sampleShapePerimeter(x, y, w, h, shape, u) {
    const cx = x + w / 2, cy = y + h / 2;
    const hw = w / 2, hh = h / 2;
    const m = Math.min(w, h);
    if (shape === 'circle') {
      const r = m / 2;
      const a = u * Math.PI * 2 - Math.PI / 2;
      const nx = Math.cos(a), ny = Math.sin(a);
      return { px: cx + nx * r, py: cy + ny * r, nx, ny };
    }
    if (shape === 'oval') {
      const a = u * Math.PI * 2 - Math.PI / 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nxRaw = ca / Math.max(1, hw), nyRaw = sa / Math.max(1, hh);
      const nl = Math.hypot(nxRaw, nyRaw) || 1;
      return { px: cx + ca * hw, py: cy + sa * hh, nx: nxRaw / nl, ny: nyRaw / nl };
    }
    if (shape === 'pill') return sampleRoundedRect(x, y, w, h, m * 0.48, u);
    if (shape === 'rounded') return sampleRoundedRect(x, y, w, h, m * 0.14, u);
    if (shape === 'squircle') return sampleRoundedRect(x, y, w, h, m * 0.30, u);
    if (shape === 'hexagon') {
      const inset = Math.min(w * 0.24, hh * 0.6);
      return samplePolygon([
        [x + inset, y], [x + w - inset, y], [x + w, cy],
        [x + w - inset, y + h], [x + inset, y + h], [x, cy],
      ], u);
    }
    if (shape === 'octagon') {
      const cut = m * 0.22;
      return samplePolygon([
        [x + cut, y], [x + w - cut, y], [x + w, y + cut], [x + w, y + h - cut],
        [x + w - cut, y + h], [x + cut, y + h], [x, y + h - cut], [x, y + cut],
      ], u);
    }
    if (shape === 'diamond') {
      return samplePolygon([[cx, y], [x + w, cy], [cx, y + h], [x, cy]], u);
    }
    return sampleRoundedRect(x, y, w, h, 0, u);
  }

  function tracePerimeterPath(ctx, x, y, w, h, shape, steps = 64) {
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const pt = sampleShapePerimeter(x, y, w, h, shape, i / steps);
      if (i === 0) ctx.moveTo(pt.px, pt.py); else ctx.lineTo(pt.px, pt.py);
    }
    ctx.closePath();
  }

  function drawExtraVoiceWave(ctx, style, geom) {
    if (!EXTRA_WAVE_IDS.has(style)) return false;
    const { wx, wy, ww, wh, cx, cy, accent, bins, intensity, t, off, isAvatar, avatarRadius, shape, waveOpts } = geom;
    const c1 = waveOpts?.color1 || accent || '#6366f1';
    const c2 = waveOpts?.color2 || '#38bdf8';
    const mode = waveOpts?.colorMode || 'single';
    const glow = waveOpts?.glow != null ? Number(waveOpts.glow) : 14;
    const lwScale = Math.max(0.4, Math.min(3, Number(waveOpts?.thickness) || 1));
    const colAt = (u) => resolveWaveColor({ color1: c1, color2: c2, colorMode: mode }, u, t, c1, c2);
    const useCustomColor = mode === 'gradient' || mode === 'rainbow' || !!waveOpts?.hasCustomColor;
    ctx.save();

    if (style === 'aurora_silk') {
      // Multi-layer flowing iridescent silk ribbons hugging the exact frame shape
      for (let layer = 0; layer < 3; layer++) {
        ctx.beginPath();
        const pts = 56;
        for (let i = 0; i <= pts; i++) {
          const u = i / pts;
          const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
          const b = bins[(i + layer * 7) % 32];
          const swell = Math.sin(u * Math.PI * 2 * (3 + layer) + t * (0.045 - layer * 0.012)) * (5 + intensity * 7);
          const dist = layer * 5 + b * 24 + swell;
          const px = pt.px + pt.nx * dist;
          const py = pt.py + pt.ny * dist;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        const col = useCustomColor ? colAt(layer / 3) : `hsl(${(t * 2.4 + layer * 95) % 360}, 95%, 65%)`;
        ctx.globalAlpha = 0.45 + intensity * 0.45;
        ctx.strokeStyle = col;
        ctx.shadowColor = col;
        ctx.shadowBlur = glow + intensity * 12;
        ctx.lineWidth = (3.2 + intensity * 2.6) * lwScale;
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'lightning_arc') {
      // Crackling plasma bolts hugging the ACTUAL shape perimeter!
      const segs = 64;
      const jitter = (idx, seed) => (Math.sin(t * 1.9 + idx * 3.7 + seed * 11.3) * 0.6 + Math.cos(t * 3.1 - idx * 5.2 + seed) * 0.4);
      const glowCol = useCustomColor ? colAt(0.2) : '#38bdf8';
      const coreCol = mode === 'rainbow' ? colAt(0.6) : '#e0f2fe';
      for (let pass = 0; pass < 2; pass++) {
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
          const b = bins[(i + pass * 11) % 32];
          const amp = jitter(i, pass + 1) * (3 + b * 20);
          const px = pt.px + pt.nx * amp;
          const py = pt.py + pt.ny * amp;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = pass === 0 ? glowCol : coreCol;
        ctx.shadowColor = glowCol;
        ctx.shadowBlur = glow + intensity * 14;
        ctx.lineWidth = (pass === 0 ? 3.5 : 1.5) * lwScale;
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'fire_flame') {
      // Blazing flames erupting outward from the ACTUAL shape perimeter!
      const count = 42;
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const u = i / count;
        const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
        const b = bins[(i * 2) % 32];
        const flicker = Math.abs(Math.sin(t * 0.25 + i * 1.7));
        const len = 5 + (b * 0.8 + flicker * 0.25) * 34;
        const sway = Math.sin(t * 0.14 + i) * 5;
        const tx = pt.px + pt.nx * len - pt.ny * sway;
        const ty = pt.py + pt.ny * len + pt.nx * sway;
        const baseCol = useCustomColor ? colAt(u) : `hsl(${12 + b * 36}, 100%, ${52 + b * 22}%)`;
        const g = ctx.createLinearGradient(pt.px, pt.py, tx, ty);
        g.addColorStop(0, baseCol); g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.strokeStyle = g;
        ctx.lineWidth = (5 + b * 5) * lwScale;
        ctx.beginPath(); ctx.moveTo(pt.px, pt.py); ctx.lineTo(tx, ty); ctx.stroke();
      }
      const rim = useCustomColor ? colAt(0.5) : '#fb923c';
      ctx.strokeStyle = rim; ctx.lineWidth = 2.4 * lwScale; ctx.shadowColor = rim; ctx.shadowBlur = glow;
      tracePerimeterPath(ctx, wx, wy, ww, wh, shape);
      ctx.stroke();
      ctx.restore();
      return true;
    }

    if (style === 'mirror_perimeter') {
      // Bars shooting BOTH inward AND outward perpendicular to the ACTUAL shape perimeter!
      const count = shape === 'circle' || shape === 'oval' ? 40 : 44;
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const u = i / count;
        const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
        const b = bins[(i * 2) % 32];
        const len = 3 + b * 24;
        const col = mode === 'single' ? (i % 2 === 0 ? c1 : c2) : colAt(u);
        ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = Math.max(0, glow * 0.7);
        ctx.lineWidth = 3.5 * lwScale;
        ctx.beginPath();
        ctx.moveTo(pt.px - pt.nx * len, pt.py - pt.ny * len);
        ctx.lineTo(pt.px + pt.nx * len, pt.py + pt.ny * len);
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'prism_star') {
      // Alternating laser rays bursting outward along the ACTUAL shape perimeter!
      const count = 40;
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const u = (i / count + t * 0.0025) % 1;
        const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
        const b = bins[i % 32];
        const longRay = i % 2 === 0 ? 1.35 : 0.72;
        const len = 5 + b * 40 * longRay;
        const col = useCustomColor ? colAt(u) : `hsl(${(i * 9 + t * 3.5) % 360}, 96%, 64%)`;
        ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow * 0.8;
        ctx.lineWidth = (i % 2 === 0 ? 3.2 : 1.8) * lwScale;
        ctx.beginPath();
        ctx.moveTo(pt.px, pt.py);
        ctx.lineTo(pt.px + pt.nx * len, pt.py + pt.ny * len);
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'double_helix') {
      // Glowing DNA strands weaving around the ACTUAL shape perimeter!
      const steps = 48;
      const pts1 = [], pts2 = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
        const b = bins[i % 32];
        const amp = 4 + b * 18;
        const wave = Math.sin(u * Math.PI * 10 + t * 0.14) * amp;
        pts1.push([pt.px + pt.nx * wave, pt.py + pt.ny * wave]);
        pts2.push([pt.px - pt.nx * wave, pt.py - pt.ny * wave]);
        if (i % 2 === 0 && i < steps) {
          ctx.strokeStyle = 'rgba(226,232,240,0.35)'; ctx.lineWidth = 1.2 * lwScale;
          ctx.beginPath(); ctx.moveTo(pts1[i][0], pts1[i][1]); ctx.lineTo(pts2[i][0], pts2[i][1]); ctx.stroke();
        }
      }
      ctx.lineWidth = 2.6 * lwScale;
      ctx.beginPath(); pts1.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)); ctx.closePath();
      ctx.strokeStyle = colAt(0.15); ctx.shadowColor = colAt(0.15); ctx.shadowBlur = glow; ctx.stroke();
      ctx.beginPath(); pts2.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)); ctx.closePath();
      const s2 = mode === 'single' ? c2 : colAt(0.65);
      ctx.strokeStyle = s2; ctx.shadowColor = s2; ctx.stroke();
      ctx.restore();
      return true;
    }

    if (style === 'heartbeat_ecg') {
      // Racing ECG pulse traveling around the ACTUAL shape perimeter!
      const steps = 64;
      const pulsePos = (t * 0.015) % 1;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
        let dist = Math.abs(u - pulsePos);
        if (dist > 0.5) dist = 1 - dist;
        let dy = 0;
        const spikeAmp = 10 + intensity * 30;
        if (dist < 0.035) dy = Math.cos((dist / 0.035) * Math.PI * 0.5) * spikeAmp;
        else if (dist < 0.065) dy = -Math.sin(((dist - 0.035) / 0.03) * Math.PI) * spikeAmp * 0.52;
        else dy = (bins[i % 32] - 0.25) * 6;
        const px = pt.px + pt.nx * dy, py = pt.py + pt.ny * dy;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      const col = useCustomColor ? colAt(pulsePos) : '#22c55e';
      ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow;
      ctx.lineWidth = 2.8 * lwScale; ctx.stroke();
      const head = sampleShapePerimeter(wx, wy, ww, wh, shape, pulsePos);
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(head.px + head.nx * (10 + intensity * 30), head.py + head.ny * (10 + intensity * 30), 3.8 * lwScale, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return true;
    }

    if (style === 'shockwave_rings') {
      // Expanding glowing echoes matching the ACTUAL selected shape!
      for (let k = 0; k < 3; k++) {
        const prog = ((t * 0.028 + k / 3) % 1);
        const expand = prog * (22 + intensity * 32);
        tracePerimeterPath(ctx, wx - expand, wy - expand, ww + expand * 2, wh + expand * 2, shape);
        const col = mode === 'single' ? (k % 2 === 0 ? c1 : c2) : colAt(k / 3 + prog * 0.2);
        ctx.strokeStyle = col;
        ctx.globalAlpha = (1 - prog) * (0.45 + intensity * 0.55);
        ctx.lineWidth = (2.4 + (1 - prog) * 2.8) * lwScale;
        ctx.shadowColor = col; ctx.shadowBlur = glow;
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'galaxy_vortex') {
      // Spiraling stardust particles orbiting along the ACTUAL shape perimeter!
      const count = 36;
      for (let i = 0; i < count; i++) {
        const b = bins[i % 32];
        const u = (i / count + t * 0.006) % 1;
        const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
        const push = 4 + Math.sin(u * Math.PI * 4 + t * 0.06) * 5 + b * 24;
        const px = pt.px + pt.nx * push;
        const py = pt.py + pt.ny * push;
        const col = useCustomColor ? colAt(u) : `hsl(${(200 + i * 5 + t * 3) % 360}, 96%, 72%)`;
        const sr = (2 + b * 5.8) * lwScale;
        ctx.fillStyle = col; ctx.shadowColor = col; ctx.shadowBlur = glow * 0.85;
        ctx.beginPath(); ctx.arc(px, py, sr, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      return true;
    }

    if (style === 'matrix_pulse') {
      // Glowing digital ticks crawling smoothly along the ACTUAL shape perimeter!
      const segs = 32;
      const baseCol = useCustomColor ? colAt(0.25) : '#22c55e';
      ctx.shadowColor = baseCol; ctx.shadowBlur = glow * 0.8;
      ctx.lineCap = 'round';
      for (let i = 0; i < segs; i++) {
        const u = (i / segs + t * 0.008) % 1;
        const pt = sampleShapePerimeter(wx, wy, ww, wh, shape, u);
        const b = bins[i % 32];
        const len = 3 + b * 18;
        ctx.strokeStyle = useCustomColor ? colAt(u) : `rgba(34, 197, 94, ${0.35 + b * 0.65})`;
        ctx.lineWidth = 3.5 * lwScale;
        ctx.beginPath();
        ctx.moveTo(pt.px + pt.nx * 2, pt.py + pt.ny * 2);
        ctx.lineTo(pt.px + pt.nx * (2 + len), pt.py + pt.ny * (2 + len));
        ctx.stroke();
      }
      ctx.strokeStyle = baseCol; ctx.lineWidth = 2 * lwScale;
      tracePerimeterPath(ctx, wx, wy, ww, wh, shape);
      ctx.stroke();
      ctx.restore();
      return true;
    }

    ctx.restore();
    return false;
  }

  global.RelayCastWaves = {
    EXTRA_WAVE_OPTIONS,
    drawExtraVoiceWave,
    sampleShapePerimeter,
    tracePerimeterPath,
    resolveWaveColor,
  };
})(window);
