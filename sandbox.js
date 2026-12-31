/* RelayCast isolated local HTML/CSS/JS bundle runner.
 * Runs inside <iframe sandbox="allow-scripts allow-forms"> (opaque null origin — NO allow-same-origin).
 * Keeps parent studio CSP strict (script-src 'self') while allowing local overlays' JS, CSS, images, fonts, audio, video, and JSON to run.
 */
(function () {
  'use strict';

  let rendered = false;

  function normPath(raw) {
    let s = String(raw || '').trim();
    // Strip hash and query for local asset lookup
    const noHash = s.split('#')[0];
    const noQuery = noHash.split('?')[0];
    try { s = decodeURIComponent(noQuery); } catch (_) { s = noQuery; }
    s = s.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = [];
    for (const seg of s.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { parts.pop(); continue; }
      parts.push(seg);
    }
    return parts.join('/');
  }

  function dirOf(path) {
    const p = normPath(path);
    const i = p.lastIndexOf('/');
    return i >= 0 ? p.slice(0, i + 1) : '';
  }

  function isExternalOrSpecial(raw) {
    const s = String(raw || '').trim();
    if (!s || s.startsWith('#')) return true;
    return /^(?:https?:|data:|blob:|mailto:|tel:|javascript:|about:|\/\/)/i.test(s);
  }

  function resolveKey(raw, baseDir, fileMap) {
    if (isExternalOrSpecial(raw)) return null;
    const candidate = normPath((raw.startsWith('/') ? '' : baseDir) + raw);
    if (fileMap.has(candidate)) return candidate;
    // Fallback: try from bundle root if relative lookup missed
    const fromRoot = normPath(raw);
    if (fileMap.has(fromRoot)) return fromRoot;
    // Case-insensitive fallback (common on Windows-created overlays)
    const lower = candidate.toLowerCase();
    for (const k of fileMap.keys()) {
      if (k.toLowerCase() === lower) return k;
    }
    const lowerRoot = fromRoot.toLowerCase();
    for (const k of fileMap.keys()) {
      if (k.toLowerCase() === lowerRoot) return k;
    }
    return null;
  }

  function parseDataUrl(dataUrl) {
    const s = String(dataUrl || '');
    if (!s.startsWith('data:')) return null;
    const comma = s.indexOf(',');
    if (comma < 0) return null;
    const header = s.slice(5, comma);
    const isB64 = /;base64\b/i.test(header);
    const mime = header.split(';')[0] || 'application/octet-stream';
    return { mime, isB64, body: s.slice(comma + 1) };
  }

  function dataUrlToText(dataUrl) {
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return '';
    if (!parsed.isB64) {
      try { return decodeURIComponent(parsed.body); } catch (_) { return parsed.body; }
    }
    const bin = atob(parsed.body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  function dataUrlToBlob(dataUrl, fallbackMime) {
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return new Blob([], { type: fallbackMime || 'application/octet-stream' });
    const mime = parsed.mime || fallbackMime || 'application/octet-stream';
    if (!parsed.isB64) {
      let txt = parsed.body;
      try { txt = decodeURIComponent(txt); } catch (_) {}
      return new Blob([txt], { type: mime });
    }
    const bin = atob(parsed.body);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function getMime(path, entry) {
    if (entry && entry.mime && entry.mime !== 'application/octet-stream') return entry.mime;
    const ext = (path.split('.').pop() || '').toLowerCase();
    const map = {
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
    return map[ext] || 'application/octet-stream';
  }

  function safeEncodeDataUrl(mime, text) {
    return `data:${mime};charset=utf-8,` + encodeURIComponent(text)
      .replace(/'/g, '%27')
      .replace(/"/g, '%22')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29');
  }

  function rewriteCss(cssText, baseDir, fileMap, seenCss) {
    let out = String(cssText || '');
    // Inline @import rules recursively
    out = out.replace(/@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)\s*([^;]*);/gi,
      (full, _q1, u1, _q2, u2, media) => {
        const ref = (u1 || u2 || '').trim();
        const key = resolveKey(ref, baseDir, fileMap);
        if (!key || seenCss.has(key)) return full;
        seenCss.add(key);
        const asset = fileMap.get(key);
        const imported = rewriteCss(asset.text, dirOf(key), fileMap, seenCss);
        return media && media.trim() ? `@media ${media.trim()} {\n${imported}\n}` : imported;
      });
    // Rewrite url(...) references to data URIs (works reliably across document.write + CSS blobs)
    out = out.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, q, ref) => {
      const trimmed = String(ref || '').trim();
      const key = resolveKey(trimmed, baseDir, fileMap);
      if (!key) return full;
      const hash = trimmed.includes('#') ? '#' + trimmed.split('#').slice(1).join('#') : '';
      const asset = fileMap.get(key);
      return `url("${asset.dataUrl}${hash}")`;
    });
    return out;
  }

  function rewriteJsModuleImports(code, baseDir, fileMap, moduleUrlCache) {
    const rewriteSpec = (spec) => {
      const key = resolveKey(spec, baseDir, fileMap);
      if (!key) return spec;
      return buildModuleDataUrl(key, fileMap, moduleUrlCache);
    };
    let out = String(code || '');
    // 1) import/export ... from 'spec'
    out = out.replace(/(\b(?:import|export)\s+[^;\n]*?\s+from\s+)(['"])([^'"]+)\2/g,
      (full, pre, q, spec) => `${pre}${q}${rewriteSpec(spec)}${q}`);
    // 2) side-effect import 'spec'
    out = out.replace(/(\bimport\s+)(['"])([^'"]+)\2/g,
      (full, pre, q, spec) => `${pre}${q}${rewriteSpec(spec)}${q}`);
    // 3) dynamic import('spec')
    out = out.replace(/(\bimport\s*\(\s*)(['"])([^'"]+)\2(\s*\))/g,
      (full, pre, q, spec, post) => `${pre}${q}${rewriteSpec(spec)}${q}${post}`);
    return out;
  }

  function buildModuleDataUrl(key, fileMap, moduleUrlCache) {
    if (moduleUrlCache.has(key)) return moduleUrlCache.get(key);
    // Reserve placeholder to break circular imports gracefully
    const placeholder = `data:text/javascript;charset=utf-8,`;
    moduleUrlCache.set(key, placeholder);
    const asset = fileMap.get(key);
    const rewritten = rewriteJsModuleImports(asset.text, dirOf(key), fileMap, moduleUrlCache);
    const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(rewritten).replace(/'/g, '%27').replace(/"/g, '%22');
    moduleUrlCache.set(key, url);
    return url;
  }

  function rewriteSrcset(srcset, baseDir, fileMap) {
    return String(srcset || '').split(',').map((item) => {
      const trimmed = item.trim();
      if (!trimmed) return item;
      const sp = trimmed.search(/\s/);
      const url = sp >= 0 ? trimmed.slice(0, sp) : trimmed;
      const desc = sp >= 0 ? trimmed.slice(sp) : '';
      const key = resolveKey(url, baseDir, fileMap);
      return key ? `${fileMap.get(key).dataUrl}${desc}` : trimmed;
    }).join(', ');
  }

  function buildStorageShim() {
    // Opaque null-origin sandbox throws SecurityError on localStorage/sessionStorage.
    // Provide an in-memory shim only when the native API throws so overlay animations never crash.
    return `(function(){
      function __makeMemStorage(){
        var m = Object.create(null);
        return {
          getItem: function(k){ k = String(k); return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
          setItem: function(k, v){ m[String(k)] = String(v); },
          removeItem: function(k){ delete m[String(k)]; },
          clear: function(){ m = Object.create(null); },
          key: function(i){ var ks = Object.keys(m); return i >= 0 && i < ks.length ? ks[i] : null; },
          get length(){ return Object.keys(m).length; }
        };
      }
      ['localStorage','sessionStorage'].forEach(function(name){
        try { var s = window[name]; void s.length; }
        catch(_) {
          try { Object.defineProperty(window, name, { configurable: true, value: __makeMemStorage() }); } catch(__){}
        }
      });
    })();`;
  }

  function buildChromaBridge(initialChroma) {
    // Runs inside the overlay document itself.
    // Instead of applying filter:url(#...) to <body> (which stalls Chromium's GPU compositor
    // on translate3d / will-change animations like tickers, clocks, and popups!),
    // remove matching background colors via CSS transparency so everything stays native 60FPS.
    const initJson = JSON.stringify(initialChroma || null).replace(/</g, '\\u003c');
    return `(function(){
      var STYLE_ID = 'rc-chroma-inner-style';
      var ATTR = 'data-rc-chroma-bg';
      function parseHex(hex){
        var c = String(hex || '#00ff00').replace('#','');
        if (c.length === 3) c = c[0]+c[0]+c[1]+c[1]+c[2]+c[2];
        var n = parseInt(c, 16);
        if (isNaN(n)) return { r: 0, g: 255, b: 0 };
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
      }
      function parseCssRgb(str){
        var m = String(str || '').match(/rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?/i);
        if (!m) return null;
        var a = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (a < 0.05) return null;
        return { r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]), a: a };
      }
      function rgbDist(a, b){
        var dr = a.r - b.r, dg = a.g - b.g, db = a.b - b.b;
        return Math.sqrt(dr * dr + dg * dg + db * db);
      }
      function ensureStyle(){
        var st = document.getElementById(STYLE_ID);
        if (st) return st;
        st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent =
          '[' + ATTR + '="1"] {' +
          ' background: transparent !important;' +
          ' background-color: transparent !important;' +
          ' background-image: none !important;' +
          '}';
        (document.head || document.documentElement).appendChild(st);
        return st;
      }
      function clearTagged(){
        document.querySelectorAll('[' + ATTR + ']').forEach(function(el){
          var prevBg = el.getAttribute('data-rc-prev-bg');
          var prevBgC = el.getAttribute('data-rc-prev-bgc');
          var prevBgI = el.getAttribute('data-rc-prev-bgi');
          if (prevBg) el.style.setProperty('background', prevBg, el.getAttribute('data-rc-prev-bg-p') || '');
          else el.style.removeProperty('background');
          if (prevBgC) el.style.setProperty('background-color', prevBgC, el.getAttribute('data-rc-prev-bgc-p') || '');
          else el.style.removeProperty('background-color');
          if (prevBgI) el.style.setProperty('background-image', prevBgI, el.getAttribute('data-rc-prev-bgi-p') || '');
          else el.style.removeProperty('background-image');
          el.removeAttribute(ATTR);
          el.removeAttribute('data-rc-prev-bg'); el.removeAttribute('data-rc-prev-bg-p');
          el.removeAttribute('data-rc-prev-bgc'); el.removeAttribute('data-rc-prev-bgc-p');
          el.removeAttribute('data-rc-prev-bgi'); el.removeAttribute('data-rc-prev-bgi-p');
        });
      }
      function checkEl(el, keyRgb, threshold){
        if (!el || el.nodeType !== 1) return;
        var tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'PATH') return;
        var cs = getComputedStyle(el);
        var bg = parseCssRgb(cs.backgroundColor);
        if (bg && rgbDist(bg, keyRgb) <= threshold) {
          el.setAttribute('data-rc-prev-bg', el.style.getPropertyValue('background'));
          el.setAttribute('data-rc-prev-bg-p', el.style.getPropertyPriority('background'));
          el.setAttribute('data-rc-prev-bgc', el.style.getPropertyValue('background-color'));
          el.setAttribute('data-rc-prev-bgc-p', el.style.getPropertyPriority('background-color'));
          el.setAttribute('data-rc-prev-bgi', el.style.getPropertyValue('background-image'));
          el.setAttribute('data-rc-prev-bgi-p', el.style.getPropertyPriority('background-image'));
          el.setAttribute(ATTR, '1');
          el.style.setProperty('background', 'transparent', 'important');
          el.style.setProperty('background-color', 'transparent', 'important');
          el.style.setProperty('background-image', 'none', 'important');
        }
      }
      function scanAndClearBg(keyRgb, threshold){
        clearTagged();
        if (!document.documentElement) return;
        // Only remove backgrounds whose computed color actually matches the selected Key Color
        checkEl(document.documentElement, keyRgb, threshold);
        if (document.body) {
          checkEl(document.body, keyRgb, threshold);
          var els = document.body.querySelectorAll('*');
          for (var i = 0; i < els.length; i++) checkEl(els[i], keyRgb, threshold);
        }
      }
      function applyChroma(cfg){
        var on = !!(cfg && cfg.enabled);
        if (!on) {
          clearTagged();
          return;
        }
        ensureStyle();
        var keyRgb = parseHex(cfg.color);
        var sim = Number(cfg.similarity != null ? cfg.similarity : 85);
        scanAndClearBg(keyRgb, Math.max(10, sim));
      }
      var __lastCfg = ${initJson};
      function applyWhenReady(){
        if (__lastCfg) applyChroma(__lastCfg);
      }
      if (document.body) applyWhenReady();
      document.addEventListener('DOMContentLoaded', applyWhenReady);
      window.addEventListener('load', applyWhenReady);
      window.addEventListener('message', function(ev){
        if (ev.source !== window.parent) return;
        if (!ev.data || ev.data.type !== 'rc-chroma') return;
        __lastCfg = ev.data;
        applyChroma(__lastCfg);
      });
    })();`;
  }

  function buildFetchShim(fileMap, entryDir) {
    // Only include non-HTML/CSS/JS or JSON/data assets + everything for dynamic fetch/XHR/img fallback
    const mapObj = {};
    for (const [k, v] of fileMap.entries()) {
      mapObj[k] = { m: v.mime, d: v.dataUrl };
    }
    const serialized = JSON.stringify(mapObj).replace(/</g, '\\u003c');
    const dirJson = JSON.stringify(entryDir).replace(/</g, '\\u003c');
    return buildStorageShim() + `(function(){
      var __MAP=${serialized};
      var __BASE=${dirJson};
      function __norm(r){
        var s=String(r||'').trim().split('#')[0].split('?')[0];
        try{s=decodeURIComponent(s);}catch(e){}
        s=s.replace(/\\\\/g,'/').replace(/^\\/+/, '');
        var p=[]; s.split('/').forEach(function(g){if(!g||g==='.')return;if(g==='..')p.pop();else p.push(g);});
        return p.join('/');
      }
      function __lookup(u){
        var s=String(u||'').trim();
        if(!s||/^(?:https?:|data:|blob:|mailto:|tel:|javascript:|#)/i.test(s)) return null;
        var c=__norm((s[0]==='/'?'':__BASE)+s);
        if(__MAP[c]) return __MAP[c];
        var r=__norm(s);
        if(__MAP[r]) return __MAP[r];
        var cl=c.toLowerCase(), rl=r.toLowerCase();
        for(var k in __MAP){var kl=k.toLowerCase(); if(kl===cl||kl===rl) return __MAP[k];}
        return null;
      }
      function __toBytes(d){
        var s=String(d||'');
        if(s.slice(0,5)!=='data:') return new Uint8Array(0);
        var idx=s.indexOf(',');
        if(idx<0) return new Uint8Array(0);
        var hdr=s.slice(5,idx), body=s.slice(idx+1);
        if(!/;base64\b/i.test(hdr)){try{body=decodeURIComponent(body);}catch(e){} return new TextEncoder().encode(body);}
        var b=atob(body), u=new Uint8Array(b.length);
        for(var i=0;i<b.length;i++) u[i]=b.charCodeAt(i);
        return u;
      }
      var _origFetch=window.fetch;
      if(typeof _origFetch==='function'){
        window.fetch=function(input,init){
          var u=typeof input==='string'?input:(input&&input.url||'');
          var hit=__lookup(u);
          if(hit){
            var bytes=__toBytes(hit.d);
            return Promise.resolve(new Response(bytes,{status:200,headers:{'Content-Type':hit.m}}));
          }
          return _origFetch.apply(this,arguments);
        };
      }
      var _OrigXHR=window.XMLHttpRequest;
      if(typeof _OrigXHR==='function'){
        var _open=_OrigXHR.prototype.open;
        _OrigXHR.prototype.open=function(method,url){
          var hit=__lookup(url);
          if(hit && (!method || /^get$/i.test(method))){
            return _open.call(this, method, hit.d, true);
          }
          return _open.apply(this,arguments);
        };
      }
      // Intercept dynamic JS img.src / new Image().src / video.src / audio.src / setAttribute('src', ...)
      function __resolveAttr(v){
        var hit=__lookup(v);
        return hit ? hit.d : v;
      }
      [window.HTMLImageElement, window.HTMLMediaElement, window.HTMLSourceElement].forEach(function(Ctor){
        if(!Ctor || !Ctor.prototype) return;
        var desc=Object.getOwnPropertyDescriptor(Ctor.prototype,'src');
        if(desc && desc.set){
          Object.defineProperty(Ctor.prototype,'src',{
            configurable:true,
            enumerable:desc.enumerable,
            get:desc.get,
            set:function(v){ return desc.set.call(this, __resolveAttr(v)); }
          });
        }
      });
      var _origSetAttr=Element.prototype.setAttribute;
      Element.prototype.setAttribute=function(name,val){
        var ln=String(name||'').toLowerCase();
        if(ln==='src' || ln==='poster' || ln==='href'){
          var tag=String(this.tagName||'').toLowerCase();
          if(tag==='img' || tag==='source' || tag==='video' || tag==='audio' || tag==='image' || tag==='use' || tag==='link'){
            val=__resolveAttr(val);
          }
        }
        return _origSetAttr.call(this, name, val);
      };
      // Intercept CSSStyleDeclaration.setProperty + background/backgroundImage setters + MutationObserver
      function __rewriteStyleUrls(val){
        if(typeof val!=='string' || val.indexOf('url(')<0) return val;
        return val.replace(/url\\(\\s*(['"]?)([^'")]+)\\1\\s*\\)/gi, function(full,q,ref){
          var hit=__lookup(ref);
          return hit ? 'url("'+hit.d+'")' : full;
        });
      }
      if(window.CSSStyleDeclaration && CSSStyleDeclaration.prototype){
        var _origSetProp=CSSStyleDeclaration.prototype.setProperty;
        if(typeof _origSetProp==='function'){
          CSSStyleDeclaration.prototype.setProperty=function(prop,val,prio){
            return _origSetProp.call(this, prop, __rewriteStyleUrls(val), prio);
          };
        }
        ['backgroundImage','background','listStyleImage','maskImage','borderImageSource'].forEach(function(prop){
          try{
            var pd=Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, prop);
            if(pd && pd.set){
              Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
                configurable:true, enumerable:pd.enumerable, get:pd.get,
                set:function(v){ return pd.set.call(this, __rewriteStyleUrls(v)); }
              });
            }
          }catch(_){}
        });
      }
      function __patchElAttrs(el){
        if(!el || !el.getAttribute) return;
        var st=el.getAttribute('style');
        if(st && st.indexOf('url(')>=0){
          var ns=__rewriteStyleUrls(st);
          if(ns!==st) _origSetAttr.call(el,'style',ns);
        }
        var tag=String(el.tagName||'').toLowerCase();
        if(tag==='img'||tag==='source'||tag==='video'||tag==='audio'){
          var src=el.getAttribute('src');
          if(src){ var nr=__resolveAttr(src); if(nr!==src) _origSetAttr.call(el,'src',nr); }
        }
        if(tag==='video'){
          var ps=el.getAttribute('poster');
          if(ps){ var np=__resolveAttr(ps); if(np!==ps) _origSetAttr.call(el,'poster',np); }
        }
        if(tag==='image'||tag==='use'){
          var hf=el.getAttribute('href');
          if(hf){ var nh=__resolveAttr(hf); if(nh!==hf) _origSetAttr.call(el,'href',nh); }
        }
      }
      function __patchSubtree(node){
        if(!node || node.nodeType!==1) return;
        __patchElAttrs(node);
        if(node.querySelectorAll){
          node.querySelectorAll('[style],img[src],source[src],video[src],video[poster],audio[src],image[href],use[href]').forEach(__patchElAttrs);
        }
      }
      if(typeof MutationObserver==='function'){
        var _mo=new MutationObserver(function(muts){
          for(var i=0;i<muts.length;i++){
            var m=muts[i];
            if(m.type==='attributes'){
              __patchElAttrs(m.target);
            } else if(m.type==='childList' && m.addedNodes){
              for(var j=0;j<m.addedNodes.length;j++) __patchSubtree(m.addedNodes[j]);
            }
          }
        });
        try{
          if(document.documentElement) _mo.observe(document.documentElement,{attributes:true,attributeFilter:['style','src','poster','href'],childList:true,subtree:true});
        }catch(_){}
        document.addEventListener('DOMContentLoaded',function(){
          try{
            if(document.documentElement) _mo.observe(document.documentElement,{attributes:true,attributeFilter:['style','src','poster','href'],childList:true,subtree:true});
          }catch(_){}
        });
      }
    })();`;
  }

  let innerFrame = null;

  function renderBundle(payload, initialChroma) {
    let html = '';
    let entryPath = 'index.html';
    const rawFiles = (payload && payload.files) || {};

    if (payload && typeof payload === 'object' && payload.__rcBundle === 1) {
      html = String(payload.html || '');
      entryPath = normPath(payload.entryName || 'index.html');
    } else if (typeof payload === 'string') {
      html = payload;
    } else if (payload && typeof payload.html === 'string') {
      html = payload.html;
      entryPath = normPath(payload.entryName || 'index.html');
    }

    const baseDir = dirOf(entryPath);
    const fileMap = new Map();
    for (const [k, info] of Object.entries(rawFiles)) {
      const key = normPath(k);
      if (!key || !info) continue;
      const mime = getMime(key, info);
      const isText = /\.(?:html?|css|m?js|cjs|json|svg|xml|txt)$/i.test(key)
        || /^(?:text\/|application\/(?:(?:x-)?javascript|ecmascript|json|xml)|image\/svg\+xml)/i.test(mime);
      let dataUrl = info.dataUrl || '';
      let text = typeof info.text === 'string' ? info.text : '';
      if (!dataUrl && text) {
        dataUrl = safeEncodeDataUrl(mime, text);
      } else if (!text && dataUrl && isText) {
        text = dataUrlToText(dataUrl);
      }
      fileMap.set(key, { mime, dataUrl, text });
    }

    // Parse HTML safely without executing scripts prematurely
    const parser = new DOMParser();
    const doc = parser.parseFromString(html || '<!doctype html><html><body></body></html>', 'text/html');

    // Inline <style> blocks url(...) / @import
    doc.querySelectorAll('style').forEach((styleEl) => {
      styleEl.textContent = rewriteCss(styleEl.textContent || '', baseDir, fileMap, new Set());
    });

    // Inline style="..." url(...)
    doc.querySelectorAll('[style]').forEach((el) => {
      const val = el.getAttribute('style');
      if (val && /url\(/i.test(val)) {
        el.setAttribute('style', rewriteCss(val, baseDir, fileMap, new Set()));
      }
    });

    // Resolve <link> stylesheets & asset links
    doc.querySelectorAll('link[href]').forEach((link) => {
      const href = link.getAttribute('href') || '';
      const rel = (link.getAttribute('rel') || '').toLowerCase();
      const key = resolveKey(href, baseDir, fileMap);
      if (!key) return;
      const asset = fileMap.get(key);
      if (rel.includes('stylesheet') || asset.mime === 'text/css') {
        const styleEl = doc.createElement('style');
        const media = link.getAttribute('media');
        if (media) styleEl.setAttribute('media', media);
        styleEl.textContent = rewriteCss(asset.text, dirOf(key), fileMap, new Set([key]));
        link.replaceWith(styleEl);
      } else {
        link.setAttribute('href', asset.dataUrl);
      }
    });

    // Resolve media/image/svg attributes
    const attrPairs = [
      ['img[src]', 'src'], ['source[src]', 'src'], ['video[src]', 'src'],
      ['video[poster]', 'poster'], ['audio[src]', 'src'], ['track[src]', 'src'],
      ['embed[src]', 'src'], ['object[data]', 'data'],
      ['image[href]', 'href'], ['image[xlink\\:href]', 'xlink:href'],
      ['use[href]', 'href'], ['use[xlink\\:href]', 'xlink:href'],
    ];
    for (const [sel, attr] of attrPairs) {
      doc.querySelectorAll(sel).forEach((el) => {
        const val = el.getAttribute(attr);
        if (!val) return;
        const hash = val.includes('#') ? '#' + val.split('#').slice(1).join('#') : '';
        const key = resolveKey(val, baseDir, fileMap);
        if (key) el.setAttribute(attr, fileMap.get(key).dataUrl + hash);
      });
    }
    doc.querySelectorAll('[srcset]').forEach((el) => {
      el.setAttribute('srcset', rewriteSrcset(el.getAttribute('srcset'), baseDir, fileMap));
    });

    // Resolve <script src="..."> (both classic & ES modules)
    const moduleUrlCache = new Map();
    doc.querySelectorAll('script').forEach((sc) => {
      const src = sc.getAttribute('src');
      const type = (sc.getAttribute('type') || '').toLowerCase();
      if (src) {
        const key = resolveKey(src, baseDir, fileMap);
        if (!key) return;
        const asset = fileMap.get(key);
        const replacement = doc.createElement('script');
        for (const attr of Array.from(sc.attributes)) {
          if (attr.name.toLowerCase() === 'src' || attr.name.toLowerCase() === 'integrity') continue;
          replacement.setAttribute(attr.name, attr.value);
        }
        if (type === 'module') {
          replacement.setAttribute('src', buildModuleDataUrl(key, fileMap, moduleUrlCache));
        } else {
          // Inline classic JS preserves exact synchronous execution order;
          // decode dataUrl fallback in case an older saved bundle lacked .text (e.g. application/x-javascript).
          const rawJs = asset.text || (asset.dataUrl ? dataUrlToText(asset.dataUrl) : '');
          // If original script had defer, delay execution until DOMContentLoaded so DOM elements exist.
          const isDefer = sc.hasAttribute('defer');
          const safeCode = rawJs.replace(/<\/script/gi, '<\\/script');
          if (isDefer) {
            replacement.removeAttribute('defer');
            replacement.textContent = `(function(){var __run=function(){\n${safeCode}\n};if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',__run);}else{__run();}})();`;
          } else {
            replacement.textContent = safeCode;
          }
        }
        sc.replaceWith(replacement);
      } else if (type === 'module' && sc.textContent) {
        sc.textContent = rewriteJsModuleImports(sc.textContent, baseDir, fileMap, moduleUrlCache);
      }
    });

    // Inject storage shim + inner chroma bridge (+ fetch / XHR / dynamic asset resolver) at the very top of <head>
    const head = doc.head || doc.insertBefore(doc.createElement('head'), doc.body);
    const shim = doc.createElement('script');
    shim.textContent = (fileMap.size > 0 ? buildFetchShim(fileMap, baseDir) : buildStorageShim()) + buildChromaBridge(initialChroma);
    head.insertBefore(shim, head.firstChild);

    const finalHtml = '<!doctype html>\n' + doc.documentElement.outerHTML;
    // Render inside a full-bleed srcdoc iframe instead of document.open()/document.write()
    // because Chromium renders document.write() blank inside opaque-origin sandboxes
    // (allow-scripts allow-forms without allow-same-origin), AND keeps sandbox.html's relaxed CSP
    // while keeping the parent studio's strict CSP and stream keys completely isolated.
    document.body.innerHTML = '';
    document.body.style.cssText = 'margin:0;padding:0;width:100vw;height:100vh;overflow:hidden;background:transparent;';
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent;display:block;';
    frame.srcdoc = finalHtml;
    document.body.appendChild(frame);
    innerFrame = frame;
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent) return;
    const data = ev.data;
    if (!data) return;
    if (data.type === 'rc-chroma') {
      try { innerFrame?.contentWindow?.postMessage(data, '*'); } catch (_) {}
      return;
    }
    if (rendered || data.type !== 'rc-render-local') return;
    rendered = true;
    try {
      renderBundle(data.bundle, data.chroma || null);
    } catch (err) {
      document.body.innerHTML = `<pre style="color:#fca5a5;background:#1e1b2e;padding:12px;font:12px monospace;white-space:pre-wrap;">Local HTML error: ${String(err && err.message || err)}</pre>`;
    }
  });

  // Notify parent that sandbox is ready for the bundle payload
  try { window.parent.postMessage({ type: 'rc-sandbox-ready' }, '*'); } catch (_) {}
})();
