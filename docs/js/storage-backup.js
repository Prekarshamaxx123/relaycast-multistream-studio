/* RelayCast Modular Helper: IndexedDB Storage Meter & Zero-Dependency ZIP Bundle Backup */
(function (global) {
  'use strict';

  // Standard CRC32 table for valid .zip archives (STORE method, zero external dependencies)
  const CRC_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
  }
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function writeU16(view, off, val) { view.setUint16(off, val & 0xffff, true); }
  function writeU32(view, off, val) { view.setUint32(off, val >>> 0, true); }

  function buildZipBlob(files) {
    // files: Array<{ name: string, data: Uint8Array }>
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const f of files) {
      const nameBytes = enc.encode(f.name);
      const data = f.data;
      const crc = crc32(data);
      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      writeU32(lv, 0, 0x04034b50); // local file header sig
      writeU16(lv, 4, 20);         // version needed
      writeU16(lv, 6, 0x0800);     // UTF-8 flag
      writeU16(lv, 8, 0);          // method: STORE
      writeU16(lv, 10, 0); writeU16(lv, 12, 0);
      writeU32(lv, 14, crc);
      writeU32(lv, 18, data.length);
      writeU32(lv, 22, data.length);
      writeU16(lv, 26, nameBytes.length);
      writeU16(lv, 28, 0);
      lh.set(nameBytes, 30);
      localParts.push(lh, data);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      writeU32(cv, 0, 0x02014b50); // central dir sig
      writeU16(cv, 4, 20); writeU16(cv, 6, 20);
      writeU16(cv, 8, 0x0800); writeU16(cv, 10, 0);
      writeU16(cv, 12, 0); writeU16(cv, 14, 0);
      writeU32(cv, 16, crc);
      writeU32(cv, 20, data.length);
      writeU32(cv, 24, data.length);
      writeU16(cv, 28, nameBytes.length);
      writeU16(cv, 30, 0); writeU16(cv, 32, 0);
      writeU16(cv, 34, 0); writeU16(cv, 36, 0);
      writeU32(cv, 38, 0);
      writeU32(cv, 42, offset);
      ch.set(nameBytes, 46);
      centralParts.push(ch);

      offset += lh.length + data.length;
    }

    const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    writeU32(ev, 0, 0x06054b50);
    writeU16(ev, 4, 0); writeU16(ev, 6, 0);
    writeU16(ev, 8, files.length);
    writeU16(ev, 10, files.length);
    writeU32(ev, 12, centralSize);
    writeU32(ev, 16, offset);
    writeU16(ev, 20, 0);

    return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
  }

  function parseZipStore(buffer) {
    const u8 = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const dec = new TextDecoder();
    const out = [];
    let pos = 0;
    while (pos + 30 <= u8.length) {
      const sig = view.getUint32(pos, true);
      if (sig !== 0x04034b50) break;
      const method = view.getUint16(pos + 8, true);
      const compSize = view.getUint32(pos + 18, true);
      const nameLen = view.getUint16(pos + 26, true);
      const extraLen = view.getUint16(pos + 28, true);
      const name = dec.decode(u8.subarray(pos + 30, pos + 30 + nameLen));
      const dataStart = pos + 30 + nameLen + extraLen;
      const dataEnd = dataStart + compSize;
      if (dataEnd > u8.length) break;
      if (method === 0) {
        out.push({ name, data: u8.slice(dataStart, dataEnd) });
      }
      pos = dataEnd;
    }
    return out;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function computeStorageReport(entries) {
    const byKind = { video: 0, photo: 0, gif: 0, audio: 0, sfx: 0, gift: 0 };
    let usedBytes = 0;
    for (const e of entries || []) {
      const k = e.kind || 'video';
      const sz = Number(e.size) || 0;
      byKind[k] = (byKind[k] || 0) + sz;
      usedBytes += sz;
    }
    let quotaBytes = 0;
    if (navigator.storage && navigator.storage.estimate) {
      try {
        const est = await navigator.storage.estimate();
        quotaBytes = est.quota || 0;
      } catch (_) {}
    }
    const pct = quotaBytes > 0 ? Math.min(100, Math.round((usedBytes / quotaBytes) * 1000) / 10) : 0;
    return { usedBytes, quotaBytes, pct, count: (entries || []).length, byKind, usedLabel: formatBytes(usedBytes), quotaLabel: quotaBytes ? formatBytes(quotaBytes) : 'Unknown' };
  }

  global.RelayCastStorage = { buildZipBlob, parseZipStore, formatBytes, computeStorageReport };
})(window);
