/* RelayCast Module: Scheduled Streams Manager (100% localStorage + Live Countdown + Auto-Scene / Auto-GoLive / Alerts) */
(function (global) {
  'use strict';

  function formatCountdown(targetMs) {
    const diff = targetMs - Date.now();
    if (diff <= 0) return { done: true, label: 'DUE NOW' };
    const s = Math.floor(diff / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (d > 0) return { done: false, label: `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m` };
    if (h > 0) return { done: false, label: `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s` };
    return { done: false, label: `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` };
  }

  function defaultStartLocalValue(hoursAhead = 2) {
    const dt = new Date(Date.now() + hoursAhead * 3600 * 1000);
    dt.setSeconds(0, 0);
    const pad = (n) => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  }

  function maybeNotify(title, body) {
    if ('Notification' in global && Notification.permission === 'granted') {
      try { new Notification(title, { body }); } catch (_) {}
    }
  }

  function requestNotifyPermission() {
    if (!('Notification' in global)) return Promise.resolve('unsupported');
    if (Notification.permission !== 'default') return Promise.resolve(Notification.permission);
    return Notification.requestPermission().catch(() => 'denied');
  }

  global.RelayCastSchedule = {
    formatCountdown,
    defaultStartLocalValue,
    maybeNotify,
    requestNotifyPermission,
  };
})(window);
