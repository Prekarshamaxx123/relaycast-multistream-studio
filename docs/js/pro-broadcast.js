/* RelayCast Module: Pro Broadcaster Helpers (Instant Replay Buffer, Stinger Player, Scene Playlist, Hotkeys, Guest WebRTC) */
(function (global) {
  'use strict';

  // ===== 1. INSTANT REPLAY BUFFER (Rolling last ~15 seconds from canvas) =====
  let replayRec = null;
  let replayChunks = []; // [{ ts, blob }]
  let replayVideoEl = null;
  let replayActiveUntil = 0;

  function startReplayBuffer(canvasEl, windowSec = 15) {
    stopReplayBuffer();
    if (!canvasEl || !canvasEl.captureStream || typeof MediaRecorder === 'undefined') {
      throw new Error('Replay buffer requires MediaRecorder support.');
    }
    const stream = canvasEl.captureStream(24);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_200_000 });
    replayChunks = [];
    rec.ondataavailable = (ev) => {
      if (!ev.data || !ev.data.size) return;
      const now = Date.now();
      replayChunks.push({ ts: now, blob: ev.data });
      const cutoff = now - (windowSec * 1000 + 4000);
      // Keep first chunk (WebM EBML header) + recent chunks inside window
      while (replayChunks.length > 2 && replayChunks[1].ts < cutoff) {
        replayChunks.splice(1, 1);
      }
    };
    rec.start(1000);
    replayRec = rec;
  }

  function stopReplayBuffer() {
    if (replayRec) {
      try { replayRec.stop(); } catch (_) {}
      replayRec = null;
    }
    replayChunks = [];
  }

  function triggerInstantReplay(sinkEl, durationSec = 12) {
    if (!replayChunks.length) throw new Error('Replay buffer is empty. Enable Replay Buffer first!');
    const blob = new Blob(replayChunks.map((c) => c.blob), { type: 'video/webm' });
    if (replayVideoEl) {
      try { replayVideoEl.pause(); } catch (_) {}
      if (replayVideoEl.dataset.objUrl) URL.revokeObjectURL(replayVideoEl.dataset.objUrl);
      replayVideoEl.remove();
    }
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true;
    const url = URL.createObjectURL(blob);
    v.dataset.objUrl = url;
    v.src = url;
    v.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;';
    (sinkEl || document.body).appendChild(v);
    v.play().catch(() => {});
    replayVideoEl = v;
    replayActiveUntil = Date.now() + durationSec * 1000;
  }

  function stopInstantReplay() {
    replayActiveUntil = 0;
    if (replayVideoEl) {
      try { replayVideoEl.pause(); } catch (_) {}
      if (replayVideoEl.dataset.objUrl) URL.revokeObjectURL(replayVideoEl.dataset.objUrl);
      replayVideoEl.remove();
      replayVideoEl = null;
    }
  }

  function drawReplayIfActive(ctx, W, H) {
    if (!replayVideoEl || Date.now() >= replayActiveUntil) return false;
    if (replayVideoEl.readyState >= 2 && replayVideoEl.videoWidth > 0) {
      ctx.save();
      ctx.drawImage(replayVideoEl, 0, 0, W, H);
      // Crisp REPLAY pill
      ctx.fillStyle = 'rgba(239, 68, 68, 0.92)';
      ctx.fillRect(24, 24, 154, 38);
      ctx.fillStyle = '#fff';
      ctx.font = '800 18px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText('INSTANT REPLAY', 36, 43);
      ctx.restore();
      return true;
    }
    return false;
  }

  // ===== 2. STINGER TRANSITION VIDEO PLAYER =====
  let stingerEl = null;
  let stingerUntil = 0;
  function playStinger(videoBlobUrl, sinkEl) {
    if (!videoBlobUrl) return;
    if (stingerEl) { try { stingerEl.pause(); stingerEl.remove(); } catch (_) {} }
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true;
    v.src = videoBlobUrl;
    v.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;';
    (sinkEl || document.body).appendChild(v);
    stingerEl = v;
    stingerUntil = Date.now() + 3000;
    v.onended = () => { stingerUntil = 0; };
    v.play().catch(() => { stingerUntil = 0; });
  }
  function drawStingerIfActive(ctx, W, H) {
    if (!stingerEl || Date.now() >= stingerUntil) return;
    if (stingerEl.readyState >= 2 && stingerEl.videoWidth > 0) {
      ctx.drawImage(stingerEl, 0, 0, W, H);
    }
  }

  // ===== 3. P2P GUEST / CO-HOST WEBRTC HELPER (Zero external signaling server!) =====
  let guestPc = null;
  let guestVideoEl = null;
  function ensureGuestVideo(sinkEl) {
    if (!guestVideoEl) {
      guestVideoEl = document.createElement('video');
      guestVideoEl.playsInline = true;
      guestVideoEl.autoplay = true;
      guestVideoEl.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;';
      (sinkEl || document.body).appendChild(guestVideoEl);
    }
    return guestVideoEl;
  }
  async function createGuestOffer(sinkEl, onIceDone) {
    closeGuest();
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    guestPc = pc;
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.ontrack = (ev) => {
      const v = ensureGuestVideo(sinkEl);
      v.srcObject = ev.streams[0] || new MediaStream([ev.track]);
      v.play().catch(() => {});
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const t = setTimeout(resolve, 2500);
      pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); } };
    });
    const code = btoa(unescape(encodeURIComponent(JSON.stringify(pc.localDescription))));
    if (onIceDone) onIceDone(code);
    return code;
  }
  async function applyGuestAnswer(encodedAnswer) {
    if (!guestPc) throw new Error('Create a Guest Offer first.');
    const desc = JSON.parse(decodeURIComponent(escape(atob(encodedAnswer.trim()))));
    await guestPc.setRemoteDescription(desc);
  }
  function closeGuest() {
    if (guestPc) { try { guestPc.close(); } catch (_) {} guestPc = null; }
    if (guestVideoEl) { guestVideoEl.srcObject = null; }
  }
  function getGuestVideo() { return (guestVideoEl && guestVideoEl.srcObject && guestVideoEl.readyState >= 2) ? guestVideoEl : null; }
  function setGuestMuted(m) { if (guestVideoEl) guestVideoEl.muted = !!m; }
  function isGuestMuted() { return guestVideoEl ? !!guestVideoEl.muted : false; }

  // ===== 4. DEFAULT HOTKEYS =====
  const DEFAULT_HOTKEYS = {
    panic: 'p',
    brb: 'b',
    mic: 'm',
    alert: 'a',
    goalPlus: 'g',
    replay: 'r',
    draw: 'd',
  };

  global.RelayCastPro = {
    startReplayBuffer,
    stopReplayBuffer,
    isReplayBufferOn: () => !!replayRec,
    triggerInstantReplay,
    stopInstantReplay,
    drawReplayIfActive,
    playStinger,
    drawStingerIfActive,
    createGuestOffer,
    applyGuestAnswer,
    closeGuest,
    getGuestVideo,
    setGuestMuted,
    isGuestMuted,
    DEFAULT_HOTKEYS,
  };
})(window);
