/* RelayCast Module: 10 Premium Real-FFT Voice Wave Animations */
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
    ['shockwave_rings', 'Hex Shockwave Echoes (New)'],
    ['galaxy_vortex', 'Galaxy Vortex Sparkles (New)'],
    ['matrix_pulse', 'Matrix Digital Perimeter (New)'],
  ];

  const EXTRA_WAVE_IDS = new Set(EXTRA_WAVE_OPTIONS.map(([id]) => id));

  function drawExtraVoiceWave(ctx, style, geom) {
    if (!EXTRA_WAVE_IDS.has(style)) return false;
    const { wx, wy, ww, wh, cx, cy, accent, bins, intensity, t, off, isAvatar, avatarRadius, shape } = geom;
    ctx.save();

    if (style === 'aurora_silk') {
      // Multi-layer flowing iridescent silk ribbons hugging/orbiting the frame
      const baseR = Math.max(18, (isAvatar ? avatarRadius + 10 : Math.min(ww, wh) * 0.45) + off);
      for (let layer = 0; layer < 3; layer++) {
        const hue = (t * 2.4 + layer * 95) % 360;
        ctx.beginPath();
        const pts = 48;
        for (let i = 0; i <= pts; i++) {
          const a = (i / pts) * Math.PI * 2;
          const b = bins[(i + layer * 7) % 32];
          const swell = Math.sin(a * (3 + layer) + t * (0.045 - layer * 0.012)) * (6 + intensity * 8);
          const rr = baseR + layer * 5 + b * 24 + swell;
          const px = cx + Math.cos(a) * rr * (isAvatar || shape === 'circle' ? 1 : (ww / Math.max(1, Math.min(ww, wh))) * 0.92);
          const py = cy + Math.sin(a) * rr * (isAvatar || shape === 'circle' ? 1 : (wh / Math.max(1, Math.min(ww, wh))) * 0.92);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        const col = `hsla(${hue}, 95%, 65%, ${0.42 + intensity * 0.45})`;
        ctx.strokeStyle = col;
        ctx.shadowColor = `hsl(${hue}, 95%, 62%)`;
        ctx.shadowBlur = 16 + intensity * 18;
        ctx.lineWidth = 3.5 + intensity * 3;
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'lightning_arc') {
      // Crackling plasma bolts dancing along all 4 edges (or around circle)
      const segs = 28;
      const jitter = (idx, seed) => (Math.sin(t * 1.9 + idx * 3.7 + seed * 11.3) * 0.6 + Math.cos(t * 3.1 - idx * 5.2 + seed) * 0.4);
      const drawBolt = (x1, y1, x2, y2, seed, col, lw) => {
        ctx.beginPath();
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const b = bins[(i + seed * 5) % 32];
          const nx = -(y2 - y1) / Math.hypot(x2 - x1, y2 - y1);
          const ny = (x2 - x1) / Math.hypot(x2 - x1, y2 - y1);
          const amp = (i === 0 || i === segs) ? 0 : jitter(i, seed) * (4 + b * 24);
          const px = x1 + (x2 - x1) * u + nx * amp;
          const py = y1 + (y2 - y1) * u + ny * amp;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = col; ctx.shadowColor = '#38bdf8'; ctx.shadowBlur = 14 + intensity * 18;
        ctx.lineWidth = lw; ctx.stroke();
      };
      const colMain = '#e0f2fe', colGlow = '#38bdf8';
      drawBolt(wx, wy, wx + ww, wy, 1, colGlow, 3.5);
      drawBolt(wx + ww, wy, wx + ww, wy + wh, 2, colGlow, 3.5);
      drawBolt(wx + ww, wy + wh, wx, wy + wh, 3, colGlow, 3.5);
      drawBolt(wx, wy + wh, wx, wy, 4, colGlow, 3.5);
      drawBolt(wx, wy, wx + ww, wy, 5, colMain, 1.5);
      drawBolt(wx + ww, wy, wx + ww, wy + wh, 6, colMain, 1.5);
      drawBolt(wx + ww, wy + wh, wx, wy + wh, 7, colMain, 1.5);
      drawBolt(wx, wy + wh, wx, wy, 8, colMain, 1.5);
      ctx.restore();
      return true;
    }

    if (style === 'fire_flame') {
      // Blazing orange/gold/crimson plasma tongues rising from perimeter powered by FFT bins
      const count = 26;
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const u = i / Math.max(1, count - 1);
        const b = bins[(i * 2) % 32];
        const flicker = Math.abs(Math.sin(t * 0.25 + i * 1.7));
        const len = 6 + (b * 0.8 + flicker * 0.25) * 44;
        const bx = wx + 6 + u * (ww - 12);
        const hue = 12 + b * 36;
        const col = `hsla(${hue}, 100%, ${52 + b * 22}%, ${0.65 + b * 0.35})`;
        // Top flames
        const gT = ctx.createLinearGradient(bx, wy, bx, wy - len);
        gT.addColorStop(0, col); gT.addColorStop(1, 'rgba(239,68,68,0)');
        ctx.strokeStyle = gT; ctx.lineWidth = 6 + b * 5;
        ctx.beginPath(); ctx.moveTo(bx, wy); ctx.lineTo(bx + Math.sin(t * 0.12 + i) * 6, wy - len); ctx.stroke();
        // Bottom embers rising
        const gB = ctx.createLinearGradient(bx, wy + wh, bx, wy + wh - len * 0.9);
        gB.addColorStop(0, col); gB.addColorStop(1, 'rgba(245,158,11,0)');
        ctx.strokeStyle = gB;
        ctx.beginPath(); ctx.moveTo(bx, wy + wh); ctx.lineTo(bx + Math.cos(t * 0.12 + i) * 5, wy + wh - len * 0.9); ctx.stroke();
      }
      ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 2.5; ctx.shadowColor = '#ea580c'; ctx.shadowBlur = 16;
      ctx.strokeRect(wx, wy, ww, wh);
      ctx.restore();
      return true;
    }

    if (style === 'mirror_perimeter') {
      // Bars shooting BOTH inward AND outward simultaneously around the border!
      const hCount = Math.max(12, Math.min(28, Math.floor(ww / 15)));
      const vCount = Math.max(8, Math.min(18, Math.floor(wh / 15)));
      ctx.shadowColor = accent; ctx.shadowBlur = 10;
      for (let i = 0; i < hCount; i++) {
        const bx = wx + 8 + (i / Math.max(1, hCount - 1)) * (ww - 16);
        const b = bins[(i * 2) % 32];
        const len = 3 + b * 28;
        ctx.fillStyle = accent;
        ctx.fillRect(bx - 2, wy - len, 4, len * 2);
        const b2 = bins[(i * 2 + 13) % 32];
        const len2 = 3 + b2 * 28;
        ctx.fillRect(bx - 2, wy + wh - len2, 4, len2 * 2);
      }
      for (let i = 0; i < vCount; i++) {
        const by = wy + 8 + (i / Math.max(1, vCount - 1)) * (wh - 16);
        const b = bins[(i * 3 + 4) % 32];
        const len = 3 + b * 24;
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(wx - len, by - 2, len * 2, 4);
        const b2 = bins[(i * 3 + 17) % 32];
        const len2 = 3 + b2 * 24;
        ctx.fillRect(wx + ww - len2, by - 2, len2 * 2, 4);
      }
      ctx.restore();
      return true;
    }

    if (style === 'prism_star') {
      // Sharp alternating laser rays bursting outward in rainbow prism hues
      const baseR = Math.max(16, (isAvatar ? avatarRadius + 4 : Math.min(ww, wh) * 0.34) + off);
      const count = 40;
      ctx.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + t * 0.018;
        const b = bins[i % 32];
        const longRay = i % 2 === 0 ? 1.35 : 0.72;
        const len = 6 + b * 48 * longRay;
        const hue = (i * 9 + t * 3.5) % 360;
        const col = `hsl(${hue}, 96%, 64%)`;
        ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 10;
        ctx.lineWidth = i % 2 === 0 ? 3.2 : 1.8;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * baseR, cy + Math.sin(a) * baseR);
        ctx.lineTo(cx + Math.cos(a) * (baseR + len), cy + Math.sin(a) * (baseR + len));
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'double_helix') {
      // Glowing DNA strands weaving across the bottom edge with connecting base-pair rungs
      const steps = 28;
      const midY = wy + wh - 16;
      const rungPts = [];
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        const px = wx + 8 + u * (ww - 16);
        const b = bins[i % 32];
        const amp = 8 + b * 34;
        const y1 = midY + Math.sin(u * Math.PI * 4 + t * 0.14) * amp;
        const y2 = midY - Math.sin(u * Math.PI * 4 + t * 0.14) * amp;
        rungPts.push([px, y1, y2, b]);
        ctx.strokeStyle = 'rgba(148,163,184,0.35)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(px, y1); ctx.lineTo(px, y2); ctx.stroke();
      }
      ctx.lineWidth = 3;
      ctx.beginPath();
      rungPts.forEach(([px, y1], i) => { if (i === 0) ctx.moveTo(px, y1); else ctx.lineTo(px, y1); });
      ctx.strokeStyle = accent; ctx.shadowColor = accent; ctx.shadowBlur = 12; ctx.stroke();
      ctx.beginPath();
      rungPts.forEach(([px, , y2], i) => { if (i === 0) ctx.moveTo(px, y2); else ctx.lineTo(px, y2); });
      ctx.strokeStyle = '#ec4899'; ctx.shadowColor = '#ec4899'; ctx.stroke();
      rungPts.forEach(([px, y1, y2]) => {
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(px, y1, 2.5, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(px, y2, 2.5, 0, Math.PI * 2); ctx.fill();
      });
      ctx.restore();
      return true;
    }

    if (style === 'heartbeat_ecg') {
      // Racing medical ECG cardiogram line across the bottom border
      const midY = wy + wh - 18;
      const steps = 64;
      const pulsePos = (t * 0.03) % 1;
      ctx.beginPath();
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        const px = wx + u * ww;
        const dist = Math.abs(u - pulsePos);
        let dy = 0;
        const spikeAmp = 16 + intensity * 46;
        if (dist < 0.03) dy = -Math.cos((dist / 0.03) * Math.PI * 0.5) * spikeAmp;
        else if (dist < 0.055) dy = Math.sin(((dist - 0.03) / 0.025) * Math.PI) * spikeAmp * 0.52;
        else dy = (bins[i % 32] - 0.25) * 8;
        if (i === 0) ctx.moveTo(px, midY + dy); else ctx.lineTo(px, midY + dy);
      }
      ctx.strokeStyle = '#22c55e'; ctx.shadowColor = '#22c55e'; ctx.shadowBlur = 16;
      ctx.lineWidth = 3; ctx.stroke();
      ctx.fillStyle = '#bbf7d0';
      ctx.beginPath(); ctx.arc(wx + pulsePos * ww, midY - (16 + intensity * 46), 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return true;
    }

    if (style === 'shockwave_rings') {
      // Expanding glowing hexagonal shockwave echoes bursting out on voice peaks
      for (let k = 0; k < 3; k++) {
        const prog = ((t * 0.028 + k / 3) % 1);
        const r = Math.max(16, (isAvatar ? avatarRadius : Math.min(ww, wh) * 0.36) + off + prog * (34 + intensity * 38));
        const rot = t * 0.012 + k * 0.25;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = rot + (i / 6) * Math.PI * 2;
          const bx = cx + Math.cos(a) * r, by = cy + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(bx, by); else ctx.lineTo(bx, by);
        }
        ctx.closePath();
        ctx.strokeStyle = k % 2 === 0 ? accent : '#38bdf8';
        ctx.globalAlpha = (1 - prog) * (0.45 + intensity * 0.55);
        ctx.lineWidth = 2.5 + (1 - prog) * 3;
        ctx.shadowColor = accent; ctx.shadowBlur = 14;
        ctx.stroke();
      }
      ctx.restore();
      return true;
    }

    if (style === 'galaxy_vortex') {
      // Spiraling stardust particles orbiting faster and brighter while speaking
      const count = 36;
      const baseR = Math.max(16, (isAvatar ? avatarRadius + 10 : Math.min(ww, wh) * 0.44) + off);
      for (let i = 0; i < count; i++) {
        const b = bins[i % 32];
        const a = (i / count) * Math.PI * 2 + t * (0.045 + (i % 3) * 0.018);
        const spiral = baseR + Math.sin(a * 2 + t * 0.06) * 8 + b * 32;
        const px = cx + Math.cos(a) * spiral;
        const py = cy + Math.sin(a) * spiral;
        const hue = (200 + i * 5 + t * 3) % 360;
        const sr = 2 + b * 6.5;
        ctx.fillStyle = `hsl(${hue}, 96%, 72%)`;
        ctx.shadowColor = `hsl(${hue}, 96%, 64%)`;
        ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(px, py, sr, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      return true;
    }

    if (style === 'matrix_pulse') {
      // Glowing digital green code bars pulsing around perimeter
      const segs = 28;
      ctx.shadowColor = '#22c55e'; ctx.shadowBlur = 10;
      for (let i = 0; i < segs; i++) {
        const u = i / segs;
        const b = bins[i % 32];
        const ph = (t * 0.05 + u) % 1;
        const col = `rgba(34, 197, 94, ${0.35 + b * 0.65})`;
        ctx.fillStyle = col;
        // Top & bottom crawling bars
        ctx.fillRect(wx + ph * ww, wy - 4 - b * 14, 12, 3 + b * 14);
        ctx.fillRect(wx + ((1 - ph) * ww) - 12, wy + wh + 2, 12, 3 + b * 14);
        // Side vertical ticks
        if (i % 2 === 0) {
          ctx.fillRect(wx - 4 - b * 12, wy + ph * wh, 3 + b * 12, 8);
          ctx.fillRect(wx + ww + 2, wy + ((1 - ph) * wh) - 8, 3 + b * 12, 8);
        }
      }
      ctx.strokeStyle = 'rgba(34,197,94,0.85)'; ctx.lineWidth = 2; ctx.strokeRect(wx, wy, ww, wh);
      ctx.restore();
      return true;
    }

    ctx.restore();
    return false;
  }

  global.RelayCastWaves = { EXTRA_WAVE_OPTIONS, drawExtraVoiceWave };
})(window);
