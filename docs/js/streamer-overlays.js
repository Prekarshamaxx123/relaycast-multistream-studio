/* RelayCast Module: Creator Overlays (Goal Bar, Live Poll, Social Rotator, Live Captions, Offline QR, Whiteboard Pen) */
(function (global) {
  'use strict';

  // ===== 1. OFFLINE PURE-JS QR CODE ENCODER (Byte Mode, EC Level L, Versions 1..4 -> up to 78 bytes) =====
  // Compact Reed-Solomon GF(256) with poly 0x11d
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGf() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x; GF_LOG[x] = i;
      x <<= 1; if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();
  function gfMul(a, b) { return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]; }
  function rsGenPoly(deg) {
    let poly = [1];
    for (let i = 0; i < deg; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
      }
      poly = next;
    }
    return poly;
  }
  function rsEncode(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const rem = new Uint8Array(data.length + ecLen);
    rem.set(data);
    for (let i = 0; i < data.length; i++) {
      const factor = rem[i];
      if (factor !== 0) {
        for (let j = 0; j < gen.length; j++) rem[i + j] ^= gfMul(gen[j], factor);
      }
    }
    return rem.slice(data.length);
  }
  const QR_SPECS = [
    null,
    { size: 21, dataCw: 19, ecCw: 7, maxBytes: 17, align: [] },
    { size: 25, dataCw: 34, ecCw: 10, maxBytes: 32, align: [6, 18] },
    { size: 29, dataCw: 55, ecCw: 15, maxBytes: 53, align: [6, 22] },
    { size: 33, dataCw: 80, ecCw: 20, maxBytes: 78, align: [6, 26] },
  ];
  function encodeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || '').slice(0, 78));
    let ver = 1;
    while (ver <= 4 && bytes.length > QR_SPECS[ver].maxBytes) ver++;
    if (ver > 4) ver = 4;
    const spec = QR_SPECS[ver];
    const trimmed = bytes.slice(0, spec.maxBytes);

    // Bit buffer: Mode 0100 (byte) + 8-bit length + payload + terminator + pad
    const bits = [];
    const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(trimmed.length, 8);
    for (const b of trimmed) pushBits(b, 8);
    const totalDataBits = spec.dataCw * 8;
    pushBits(0, Math.min(4, totalDataBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0; for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      dataCw.push(v);
    }
    const pads = [0xec, 0x11];
    let pi = 0;
    while (dataCw.length < spec.dataCw) { dataCw.push(pads[pi & 1]); pi++; }
    const ecCw = rsEncode(Uint8Array.from(dataCw), spec.ecCw);
    const allCw = [...dataCw, ...ecCw];
    const finalBits = [];
    for (const cw of allCw) { for (let i = 7; i >= 0; i--) finalBits.push((cw >>> i) & 1); }

    const N = spec.size;
    const m = Array.from({ length: N }, () => new Int8Array(N).fill(-1));
    const fixed = Array.from({ length: N }, () => new Uint8Array(N));
    const setF = (r, c, v) => { if (r >= 0 && c >= 0 && r < N && c < N) { m[r][c] = v ? 1 : 0; fixed[r][c] = 1; } };

    // Finder patterns + separators
    const finder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setF(r0 + r, c0 + c, dark);
      }
    };
    finder(0, 0); finder(0, N - 7); finder(N - 7, 0);

    // Alignment pattern (bottom-right for v2..4)
    if (spec.align.length >= 2) {
      const ar = spec.align[1], ac = spec.align[1];
      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {
        const dark = Math.max(Math.abs(r), Math.abs(c)) === 2 || (r === 0 && c === 0);
        setF(ar + r, ac + c, dark);
      }
    }
    // Timing patterns
    for (let i = 8; i < N - 8; i++) {
      if (!fixed[6][i]) setF(6, i, i % 2 === 0);
      if (!fixed[i][6]) setF(i, 6, i % 2 === 0);
    }
    // Dark module & reserve format info
    setF(4 * ver + 9, 8, 1);
    for (let i = 0; i < 9; i++) {
      if (!fixed[8][i]) setF(8, i, 0);
      if (!fixed[i][8]) setF(i, 8, 0);
    }
    for (let i = 0; i < 8; i++) {
      if (!fixed[8][N - 1 - i]) setF(8, N - 1 - i, 0);
      if (!fixed[N - 1 - i][8]) setF(N - 1 - i, 8, 0);
    }

    // Place data bits in zig-zag with mask 0: (r + c) % 2 === 0
    let bi = 0, dirUp = true;
    for (let col = N - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      for (let step = 0; step < N; step++) {
        const r = dirUp ? (N - 1 - step) : step;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (!fixed[r][c]) {
            const bit = bi < finalBits.length ? finalBits[bi++] : 0;
            m[r][c] = ((r + c) % 2 === 0) ? (bit ^ 1) : bit;
          }
        }
      }
      dirUp = !dirUp;
    }

    // Format info for EC Level L (01) + Mask 0 (000) -> BCH + XOR 0x5412 = 0x77c4
    const fmt = 0x77c4;
    const fBit = (i) => (fmt >>> i) & 1;
    const coords1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
    const coords2 = [[N-1,8],[N-2,8],[N-3,8],[N-4,8],[N-5,8],[N-6,8],[N-7,8],[8,N-8],[8,N-7],[8,N-6],[8,N-5],[8,N-4],[8,N-3],[8,N-2],[8,N-1]];
    for (let i = 0; i < 15; i++) {
      const bit = fBit(14 - i);
      m[coords1[i][0]][coords1[i][1]] = bit;
      m[coords2[i][0]][coords2[i][1]] = bit;
    }
    return m;
  }

  function roundedRect(c, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rad, y);
    c.arcTo(x + w, y, x + w, y + h, rad);
    c.arcTo(x + w, y + h, x, y + h, rad);
    c.arcTo(x, y + h, x, y, rad);
    c.arcTo(x, y, x + w, y, rad);
    c.closePath();
  }

  // ===== 2. LIVE CAPTIONS (Browser SpeechRecognition — Free, Sinhala/English/Tamil) =====
  let recognition = null;
  let captionActive = false;
  let lastCaptionText = '';
  let lastCaptionAt = 0;

  function startCaptions(lang = 'si-LK', onUpdate = () => {}) {
    const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) throw new Error('SpeechRecognition is not supported in this browser (use Chrome/Edge).');
    stopCaptions();
    captionActive = true;
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev) => {
      let txt = '';
      for (let i = Math.max(0, ev.results.length - 2); i < ev.results.length; i++) {
        txt += ev.results[i][0].transcript + ' ';
      }
      lastCaptionText = txt.trim().slice(-110);
      lastCaptionAt = Date.now();
      onUpdate(lastCaptionText);
    };
    rec.onerror = () => {};
    rec.onend = () => {
      if (captionActive) {
        try { rec.start(); } catch (_) {}
      }
    };
    recognition = rec;
    rec.start();
  }

  function stopCaptions() {
    captionActive = false;
    if (recognition) {
      try { recognition.onend = null; recognition.stop(); } catch (_) {}
      recognition = null;
    }
    lastCaptionText = '';
  }

  // ===== 3. WHITEBOARD / ANNOTATION PEN =====
  const strokes = []; // [{ color, width, points: [{x, y}] }]
  function addStroke(color, width, x, y) {
    strokes.push({ color, width, points: [{ x, y }] });
  }
  function extendStroke(x, y) {
    const last = strokes[strokes.length - 1];
    if (last) last.points.push({ x, y });
  }
  function undoStroke() { strokes.pop(); }
  function clearStrokes() { strokes.length = 0; }

  // ===== 4. CANVAS RENDERER FOR ALL OVERLAYS =====
  const qrCache = new Map();
  function getQr(url) {
    if (!qrCache.has(url)) qrCache.set(url, encodeQrMatrix(url));
    return qrCache.get(url);
  }

  function renderOverlays(ctx, W, H, state, accentColor = '#6366f1') {
    const ov = state.overlays || {};
    const now = Date.now();

    // Goal Bar (top-left compact card)
    if (ov.goal?.enabled) {
      const cur = Math.max(0, Number(ov.goal.current) || 0);
      const tgt = Math.max(1, Number(ov.goal.target) || 100);
      const pct = Math.min(1, cur / tgt);
      const x = 28, y = 24, bw = Math.min(340, W - 56), bh = 58;
      ctx.save();
      ctx.fillStyle = 'rgba(10, 14, 26, 0.88)';
      roundedRect(ctx, x, y, bw, bh, 12); ctx.fill();
      ctx.strokeStyle = accentColor; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#f8fafc'; ctx.font = '700 13px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left'; ctx.fillText((ov.goal.title || 'Follower Goal').slice(0, 26), x + 14, y + 22);
      ctx.textAlign = 'right'; ctx.fillStyle = '#a5b4fc';
      ctx.fillText(`${cur} / ${tgt} (${Math.round(pct * 100)}%)`, x + bw - 14, y + 22);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
      roundedRect(ctx, x + 14, y + 32, bw - 28, 14, 7); ctx.fill();
      if (pct > 0) {
        const g = ctx.createLinearGradient(x + 14, 0, x + bw - 14, 0);
        g.addColorStop(0, accentColor); g.addColorStop(1, '#38bdf8');
        ctx.fillStyle = g;
        roundedRect(ctx, x + 14, y + 32, Math.max(14, (bw - 28) * pct), 14, 7); ctx.fill();
      }
      ctx.restore();
    }

    // Live Poll Card (top-right card)
    if (ov.poll?.enabled) {
      const a = Math.max(0, Number(ov.poll.votesA) || 0);
      const b = Math.max(0, Number(ov.poll.votesB) || 0);
      const total = Math.max(1, a + b);
      const pa = a + b === 0 ? 0.5 : a / total;
      const pb = a + b === 0 ? 0.5 : b / total;
      const bw = Math.min(310, W - 56), bh = 114, x = W - bw - 28, y = 24;
      ctx.save();
      ctx.fillStyle = 'rgba(10, 14, 26, 0.9)';
      roundedRect(ctx, x, y, bw, bh, 12); ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.7)'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#38bdf8'; ctx.font = '800 10px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left'; ctx.fillText('LIVE POLL', x + 14, y + 18);
      ctx.fillStyle = '#f8fafc'; ctx.font = '700 13px Inter, system-ui, sans-serif';
      ctx.fillText((ov.poll.question || 'Which next?').slice(0, 32), x + 14, y + 36);
      // Option A
      ctx.fillStyle = 'rgba(99, 102, 241, 0.25)'; roundedRect(ctx, x + 14, y + 46, bw - 28, 22, 6); ctx.fill();
      ctx.fillStyle = '#6366f1'; roundedRect(ctx, x + 14, y + 46, Math.max(8, (bw - 28) * pa), 22, 6); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = '600 12px Inter, system-ui, sans-serif';
      ctx.fillText(`A: ${(ov.poll.optA || 'Option A').slice(0, 18)}`, x + 22, y + 61);
      ctx.textAlign = 'right'; ctx.fillText(`${a} (${Math.round(pa * 100)}%)`, x + bw - 22, y + 61);
      // Option B
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(236, 72, 153, 0.25)'; roundedRect(ctx, x + 14, y + 76, bw - 28, 22, 6); ctx.fill();
      ctx.fillStyle = '#ec4899'; roundedRect(ctx, x + 14, y + 76, Math.max(8, (bw - 28) * pb), 22, 6); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillText(`B: ${(ov.poll.optB || 'Option B').slice(0, 18)}`, x + 22, y + 91);
      ctx.textAlign = 'right'; ctx.fillText(`${b} (${Math.round(pb * 100)}%)`, x + bw - 22, y + 91);
      ctx.restore();
    }

    // Social / Sponsor Rotator Badge (mid-right/bottom-left)
    if (ov.rotator?.enabled) {
      const items = String(ov.rotator.items || '').split('\n').map((s) => s.trim()).filter(Boolean);
      if (items.length) {
        const sec = Math.max(3, Number(ov.rotator.intervalSec) || 6);
        const idx = Math.floor((now / 1000) / sec) % items.length;
        const txt = items[idx].slice(0, 36);
        const bw = Math.min(280, Math.max(150, txt.length * 8.5 + 36)), bh = 38;
        const x = 28, y = ov.goal?.enabled ? 94 : 24;
        ctx.save();
        ctx.fillStyle = 'rgba(10, 14, 26, 0.9)';
        roundedRect(ctx, x, y, bw, bh, 99); ctx.fill();
        ctx.strokeStyle = accentColor; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.fillStyle = accentColor; ctx.beginPath(); ctx.arc(x + 18, y + bh / 2, 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#f8fafc'; ctx.font = '700 13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(txt, x + 30, y + bh / 2 + 1, bw - 42);
        ctx.restore();
      }
    }

    // Offline Scannable QR Code Badge (right side above PiP or bottom-right)
    if (ov.qr?.enabled && ov.qr.url) {
      try {
        const mat = getQr(ov.qr.url);
        const qSize = Math.max(84, Math.min(180, Number(ov.qr.size) || 112));
        const pad = 10;
        const boxW = qSize + pad * 2;
        const boxH = qSize + pad * 2 + (ov.qr.label ? 22 : 0);
        const x = W - boxW - 24;
        const y = ov.poll?.enabled ? 150 : 24;
        ctx.save();
        ctx.fillStyle = '#ffffff';
        roundedRect(ctx, x, y, boxW, boxH, 10); ctx.fill();
        const cell = qSize / mat.length;
        ctx.fillStyle = '#090d16';
        for (let r = 0; r < mat.length; r++) {
          for (let c = 0; c < mat.length; c++) {
            if (mat[r][c] === 1) ctx.fillRect(x + pad + c * cell, y + pad + r * cell, Math.ceil(cell), Math.ceil(cell));
          }
        }
        if (ov.qr.label) {
          ctx.fillStyle = '#0f172a'; ctx.font = '700 11px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center'; ctx.fillText(ov.qr.label.slice(0, 18), x + boxW / 2, y + qSize + pad + 17);
        }
        ctx.restore();
      } catch (_) {}
    }

    // Live Auto-Captions / Subtitles (auto-hides after 6s of silence)
    if (captionActive && lastCaptionText && (now - lastCaptionAt < 6500)) {
      ctx.save();
      ctx.font = '700 24px Inter, system-ui, sans-serif';
      const maxW = W - 120;
      const measured = Math.min(maxW, ctx.measureText(lastCaptionText).width + 44);
      const bx = (W - measured) / 2, by = H - 150;
      ctx.fillStyle = 'rgba(5, 8, 18, 0.88)';
      roundedRect(ctx, bx, by, measured, 48, 10); ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(lastCaptionText, W / 2, by + 24, maxW - 12);
      ctx.restore();
    }

    // Whiteboard / Annotation Pen Strokes
    if (strokes.length) {
      ctx.save();
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const st of strokes) {
        if (st.points.length < 2) continue;
        ctx.strokeStyle = st.color || '#f43f5e';
        ctx.lineWidth = st.width || 5;
        ctx.shadowColor = st.color || '#f43f5e'; ctx.shadowBlur = 4;
        ctx.beginPath();
        ctx.moveTo(st.points[0].x, st.points[0].y);
        for (let i = 1; i < st.points.length; i++) ctx.lineTo(st.points[i].x, st.points[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  global.RelayCastOverlays = {
    encodeQrMatrix,
    startCaptions,
    stopCaptions,
    isCaptionsActive: () => captionActive,
    addStroke,
    extendStroke,
    undoStroke,
    clearStrokes,
    renderOverlays,
  };
})(window);
