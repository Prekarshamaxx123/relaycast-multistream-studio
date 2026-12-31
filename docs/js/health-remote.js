/* RelayCast Modular Helper: Live Bitrate Sparkline & Low-Internet Latency Tester */
(function (global) {
  'use strict';

  function drawBitrateSparkline(canvasEl, samples, targetKbps = 2500) {
    if (!canvasEl) return;
    const c = canvasEl.getContext('2d');
    const w = canvasEl.width, h = canvasEl.height;
    c.clearRect(0, 0, w, h);

    // Subtle dark chart background & gridlines
    c.fillStyle = 'rgba(15, 23, 42, 0.72)';
    c.fillRect(0, 0, w, h);
    c.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    c.lineWidth = 1;
    for (let y = 0.25; y < 1; y += 0.25) {
      c.beginPath(); c.moveTo(0, h * y); c.lineTo(w, h * y); c.stroke();
    }

    const list = Array.isArray(samples) ? samples : [];
    if (list.length < 2) {
      c.fillStyle = 'rgba(148, 163, 184, 0.7)';
      c.font = '500 10px Inter, system-ui, sans-serif';
      c.textAlign = 'center';
      c.fillText('Waiting for live bitrate samples...', w / 2, h / 2 + 3);
      return;
    }

    const maxVal = Math.max(targetKbps * 1.15, ...list, 600);
    const step = w / Math.max(1, list.length - 1);
    const last = list[list.length - 1] || 0;
    const strokeCol = last >= targetKbps * 0.7 ? '#34d399' : last >= targetKbps * 0.35 ? '#fbbf24' : '#f87171';

    // Area fill
    c.beginPath();
    c.moveTo(0, h);
    list.forEach((v, i) => {
      const py = h - 4 - Math.min(1, v / maxVal) * (h - 10);
      c.lineTo(i * step, py);
    });
    c.lineTo((list.length - 1) * step, h);
    c.closePath();
    const grad = c.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, last >= targetKbps * 0.7 ? 'rgba(52,211,153,0.35)' : last >= targetKbps * 0.35 ? 'rgba(251,191,36,0.35)' : 'rgba(248,113,113,0.35)');
    grad.addColorStop(1, 'rgba(15,23,42,0.0)');
    c.fillStyle = grad;
    c.fill();

    // Line stroke
    c.beginPath();
    list.forEach((v, i) => {
      const py = h - 4 - Math.min(1, v / maxVal) * (h - 10);
      if (i === 0) c.moveTo(0, py); else c.lineTo(i * step, py);
    });
    c.strokeStyle = strokeCol;
    c.lineWidth = 2;
    c.stroke();

    // Latest value badge
    c.fillStyle = strokeCol;
    c.font = '700 10px Inter, system-ui, sans-serif';
    c.textAlign = 'right';
    c.fillText(`${Math.round(last)} kbps`, w - 6, 12);
  }

  async function runVpsLatencyTest(baseUrl, rounds = 3) {
    const clean = String(baseUrl || '').replace(/\/+$/, '');
    if (!clean) throw new Error('VPS URL missing');
    const times = [];
    for (let i = 0; i < rounds; i++) {
      const t0 = performance.now();
      const res = await fetch(`${clean}/api/health`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      times.push(Math.round(performance.now() - t0));
    }
    const avgMs = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
    const minMs = Math.min(...times);
    const maxMs = Math.max(...times);
    const jitterMs = maxMs - minMs;
    const rating = avgMs < 120 && jitterMs < 60
      ? 'Excellent'
      : avgMs < 260 && jitterMs < 120
        ? 'Good (4G/Fiber OK)'
        : avgMs < 480
          ? 'Low-Internet Safe (use Auto/480p)'
          : 'Unstable — enable Failover!';
    return { avgMs, minMs, maxMs, jitterMs, rating };
  }

  global.RelayCastHealth = { drawBitrateSparkline, runVpsLatencyTest };
})(window);
