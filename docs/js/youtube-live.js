/* RelayCast Module: Direct YouTube Live Control (Title, Description, Privacy, Thumbnail)
 * Uses pure client-side Google OAuth 2.0 + official YouTube Data API v3.
 * Access token lives ONLY in sessionStorage (cleared when browser tab closes).
 * Zero third-party CDNs, zero backend secrets.
 */
(function (global) {
  'use strict';

  const CLIENT_ID_KEY = 'relaycast_yt_client_id_v1';
  const TOKEN_KEY = 'relaycast_yt_token_v1';
  const EXPIRES_KEY = 'relaycast_yt_token_exp_v1';
  const SCOPE = 'https://www.googleapis.com/auth/youtube';
  const YT_API = 'https://www.googleapis.com/youtube/v3';
  const YT_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';

  const $ = (id) => document.getElementById(id);
  const toast = (m, t = 'info') => (typeof global.showToast === 'function' ? global.showToast(m, t) : null);

  function redirectUri() {
    return window.location.origin + window.location.pathname;
  }

  function getToken() {
    try {
      const tok = sessionStorage.getItem(TOKEN_KEY) || '';
      const exp = Number(sessionStorage.getItem(EXPIRES_KEY) || 0);
      if (!tok || Date.now() >= exp) return '';
      return tok;
    } catch (_) {
      return '';
    }
  }

  function setToken(tok, expiresInSec) {
    try {
      if (!tok) {
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(EXPIRES_KEY);
      } else {
        sessionStorage.setItem(TOKEN_KEY, tok);
        sessionStorage.setItem(EXPIRES_KEY, String(Date.now() + Math.max(60, (Number(expiresInSec) || 3600) - 60) * 1000));
      }
    } catch (_) {}
  }

  function captureOAuthHashIfPresent() {
    const hash = window.location.hash || '';
    if (!hash.includes('access_token=')) return false;
    const params = new URLSearchParams(hash.replace(/^#/, ''));
    const tok = params.get('access_token');
    const exp = params.get('expires_in');
    const state = params.get('state') || '';
    if (tok && state === 'rc_yt_oauth') {
      setToken(tok, exp);
      // Clean sensitive token from URL bar immediately
      try { history.replaceState(null, '', window.location.pathname + window.location.search); } catch (_) {}
      // If opened inside popup, notify opener and close
      if (window.opener && window.opener !== window) {
        try { window.opener.postMessage({ type: 'rc-yt-oauth-ok', token: tok, expiresIn: exp }, window.location.origin); } catch (_) {}
        try { window.close(); } catch (_) {}
      }
      return true;
    }
    return false;
  }

  async function ytFetch(url, opts = {}) {
    const tok = getToken();
    if (!tok) throw new Error('Connect YouTube first.');
    const headers = Object.assign({ Authorization: `Bearer ${tok}` }, opts.headers || {});
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    if (res.status === 401) {
      setToken('');
      syncUi();
      throw new Error('YouTube session expired. Click Connect YouTube again.');
    }
    if (!res.ok) {
      let msg = `YouTube API error (${res.status})`;
      try {
        const j = await res.json();
        msg = j?.error?.message || msg;
      } catch (_) {}
      throw new Error(msg);
    }
    return res.json();
  }

  function dataUrlToBlob(dataUrl) {
    const comma = dataUrl.indexOf(',');
    const hdr = dataUrl.slice(5, comma);
    const mime = hdr.split(';')[0] || 'image/jpeg';
    const bstr = atob(dataUrl.slice(comma + 1));
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
    return new Blob([u8], { type: mime });
  }

  function getMeta() {
    const m = (global.appState && global.appState.meta) || {};
    return {
      title: String(m.title || '').trim(),
      description: String(m.description || '').trim(),
      privacy: ['public', 'unlisted', 'private'].includes(m.privacy) ? m.privacy : 'public',
      thumbnail: String(m.thumbnail || ''),
    };
  }

  function syncUi() {
    const tok = getToken();
    const ok = !!tok;
    const pill = $('pillYt');
    if (pill) { pill.textContent = ok ? 'ON' : 'OFF'; pill.classList.toggle('on', ok); }
    if ($('ytConnectBtn')) $('ytConnectBtn').classList.toggle('hidden', ok);
    if ($('ytDisconnectBtn')) $('ytDisconnectBtn').classList.toggle('hidden', !ok);
    if ($('ytLoadBroadcastsBtn')) $('ytLoadBroadcastsBtn').disabled = !ok;
    if ($('ytCreateBroadcastBtn')) $('ytCreateBroadcastBtn').disabled = !ok;
    if ($('ytPushMetaBtn')) $('ytPushMetaBtn').disabled = !ok;
    if ($('ytRedirectUriText')) $('ytRedirectUriText').textContent = redirectUri();
  }

  async function loadBroadcasts() {
    const sel = $('ytBroadcastSelect');
    if (!sel) return;
    sel.innerHTML = '<option value="">Loading...</option>';
    try {
      const [active, upcoming] = await Promise.all([
        ytFetch(`${YT_API}/liveBroadcasts?part=id,snippet,status&broadcastStatus=active&maxResults=10`).catch(() => ({ items: [] })),
        ytFetch(`${YT_API}/liveBroadcasts?part=id,snippet,status&broadcastStatus=upcoming&maxResults=10`).catch(() => ({ items: [] })),
      ]);
      const items = [...(active.items || []), ...(upcoming.items || [])];
      if (!items.length) {
        sel.innerHTML = '<option value="">No active/upcoming broadcasts</option>';
        toast('No active/upcoming YouTube broadcasts found — click Create Broadcast!', 'info');
        return;
      }
      sel.innerHTML = items.map((b) => {
        const st = b.status?.lifeCycleStatus || '';
        const priv = b.status?.privacyStatus || '';
        const title = (b.snippet?.title || 'Untitled').replace(/[<>&"]/g, '');
        return `<option value="${b.id}" data-title="${title}">${st === 'live' ? '[LIVE] ' : ''}${title} (${priv})</option>`;
      }).join('');
      toast(`Loaded ${items.length} YouTube broadcast(s).`, 'ok');
    } catch (err) {
      sel.innerHTML = '<option value="">Error loading</option>';
      toast(err.message, 'err');
    }
  }

  async function uploadThumbnail(videoId, dataUrl) {
    if (!videoId || !dataUrl.startsWith('data:image/')) return false;
    const blob = dataUrlToBlob(dataUrl);
    await ytFetch(`${YT_UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'image/jpeg' },
      body: blob,
    });
    return true;
  }

  async function pushMetaAndThumb() {
    const sel = $('ytBroadcastSelect');
    const id = sel?.value || '';
    if (!id) return toast('Select a YouTube broadcast first (or click Create Broadcast).', 'warn');
    const meta = getMeta();
    if (!meta.title) return toast('Enter a Stream Title first.', 'warn');
    const btn = $('ytPushMetaBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Updating...'; }
    try {
      await ytFetch(`${YT_API}/liveBroadcasts?part=id,snippet,status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          snippet: {
            title: meta.title.slice(0, 100),
            description: meta.description.slice(0, 5000),
            scheduledStartTime: new Date(Date.now() + 60_000).toISOString(),
          },
          status: { privacyStatus: meta.privacy },
        }),
      });
      let thumbDone = false;
      if (meta.thumbnail) {
        thumbDone = await uploadThumbnail(id, meta.thumbnail);
      }
      toast(thumbDone
        ? `YouTube updated (${meta.privacy}) + thumbnail uploaded!`
        : `YouTube updated (${meta.privacy})!`, 'ok');
      await loadBroadcasts();
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      if (btn) { btn.disabled = !getToken(); btn.textContent = 'Push Title, Desc, Privacy & Thumb'; }
    }
  }

  async function createBroadcast() {
    const meta = getMeta();
    if (!meta.title) return toast('Enter a Stream Title in Title & Checklist first.', 'warn');
    const btn = $('ytCreateBroadcastBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Creating...'; }
    try {
      const created = await ytFetch(`${YT_API}/liveBroadcasts?part=id,snippet,status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snippet: {
            title: meta.title.slice(0, 100),
            description: meta.description.slice(0, 5000),
            scheduledStartTime: new Date(Date.now() + 60_000).toISOString(),
          },
          status: { privacyStatus: meta.privacy },
        }),
      });
      let thumbMsg = '';
      if (created?.id && meta.thumbnail) {
        try { await uploadThumbnail(created.id, meta.thumbnail); thumbMsg = ' + thumbnail'; } catch (_) {}
      }
      toast(`Created YouTube Live (${meta.privacy})${thumbMsg}!`, 'ok');
      await loadBroadcasts();
      if (created?.id && $('ytBroadcastSelect')) $('ytBroadcastSelect').value = created.id;
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      if (btn) { btn.disabled = !getToken(); btn.textContent = '+ Create Live'; }
    }
  }

  function init() {
    captureOAuthHashIfPresent();

    const cidInput = $('ytClientIdInput');
    if (cidInput) {
      try { cidInput.value = localStorage.getItem(CLIENT_ID_KEY) || ''; } catch (_) {}
      cidInput.addEventListener('input', () => {
        try { localStorage.setItem(CLIENT_ID_KEY, cidInput.value.trim()); } catch (_) {}
      });
    }

    $('ytCopyRedirectBtn')?.addEventListener('click', () => {
      if (typeof global.copyToClipboard === 'function') global.copyToClipboard(redirectUri(), 'Redirect URI');
    });

    $('ytConnectBtn')?.addEventListener('click', () => {
      const cid = (cidInput?.value || '').trim();
      if (!cid) return toast('Paste your Google OAuth Client ID first (see Setup below).', 'warn');
      try { localStorage.setItem(CLIENT_ID_KEY, cid); } catch (_) {}
      const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: cid,
        redirect_uri: redirectUri(),
        response_type: 'token',
        scope: SCOPE,
        state: 'rc_yt_oauth',
        include_granted_scopes: 'true',
        prompt: 'select_account',
      }).toString();
      const pop = window.open(authUrl, 'rc_yt_oauth', 'width=520,height=640');
      if (!pop) toast('Popup blocked — allow popups for this site and retry.', 'warn');
    });

    $('ytDisconnectBtn')?.addEventListener('click', () => {
      setToken('');
      if ($('ytBroadcastSelect')) $('ytBroadcastSelect').innerHTML = '<option value="">Connect YouTube first</option>';
      syncUi();
      toast('YouTube disconnected.', 'info');
    });

    $('ytLoadBroadcastsBtn')?.addEventListener('click', loadBroadcasts);
    $('ytCreateBroadcastBtn')?.addEventListener('click', createBroadcast);
    $('ytPushMetaBtn')?.addEventListener('click', pushMetaAndThumb);

    window.addEventListener('message', (ev) => {
      if (ev.origin !== window.location.origin || !ev.data || ev.data.type !== 'rc-yt-oauth-ok') return;
      setToken(ev.data.token, ev.data.expiresIn);
      syncUi();
      toast('YouTube connected!', 'ok');
      loadBroadcasts();
    });

    syncUi();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
