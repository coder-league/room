'use strict';
/* room: one controller for the phone (android app) and the ipad (home screen web app) */

// ------------------------------------------------------------ helpers
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const store = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// ------------------------------------------------------------ haptics
const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const Haptics = native && window.Capacitor.registerPlugin ? window.Capacitor.registerPlugin('Haptics') : null;
function tick() { if (Haptics) Haptics.impact({ style: 'LIGHT' }).catch(() => {}); else if (navigator.vibrate) navigator.vibrate(6); }
function thud() { if (Haptics) Haptics.impact({ style: 'MEDIUM' }).catch(() => {}); else if (navigator.vibrate) navigator.vibrate(14); }
if (native) document.documentElement.classList.add('native');
if (native && window.Capacitor.registerPlugin) {
  const SB = window.Capacitor.registerPlugin('StatusBar');
  SB.setStyle({ style: 'DARK' }).catch(() => {});
  SB.setOverlaysWebView({ overlay: true }).catch(() => {});
}

// ------------------------------------------------------------ dot matrix numbers
const NS = 'http://www.w3.org/2000/svg';
function dotPath(text, fixed) {
  let d = '', x = 0;
  const chars = String(text).split('');
  if (fixed) x = (fixed - chars.length) * 14; // right align numbers in a fixed number of cells
  for (const c of chars) {
    const g = GLYPHS[c]; if (!g) continue;
    for (const [px, py] of g.p) d += `M${(x + px) * 10 + 5} ${py * 10 + 5}h0`;
    x += g.w + 1;
  }
  return { d, w: Math.max(10, (x - 1) * 10) };
}
function dots(text, height, fixed) {
  const svg = document.createElementNS(NS, 'svg');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('fill', 'none');
  p.setAttribute('stroke-width', height < 45 ? 8.8 : 7.6);
  svg.append(p); svg.style.display = 'block'; svg.setAttribute('aria-hidden', 'true');
  svg.set = t => {
    const r = dotPath(t, fixed);
    if (svg._t === t) return; svg._t = t;
    p.setAttribute('d', r.d); svg.setAttribute('viewBox', `0 0 ${r.w} 190`);
    svg.setAttribute('height', height); svg.setAttribute('width', Math.round(r.w * height / 190));
  };
  svg.set(text);
  return svg;
}

// ------------------------------------------------------------ connection to the pc hub
const demo = /[?&]demo/.test(location.search);
let hubAddr = native ? store.get('hub', '') : location.host;
let S = { lights: [], player: null, devices: [], apps: [], recents: [], bedside: { view: 'lyrics', bg: 'album', warmth: 40 }, weather: null, place: '', pcVolume: null };
let ws = null, online = false, retry = 600;
const listeners = [];
const onState = fn => listeners.push(fn);
function emit() { for (const fn of listeners) fn(S); }
function connect() {
  if (demo) { S = DEMO; online = true; emit(); return; }
  if (!hubAddr) return;
  try { ws = new WebSocket(`ws://${hubAddr}/ws`); } catch { return setTimeout(connect, retry); }
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.t === 'state') { S = mergeLocal(m.s); emit(); } };
  ws.onopen = () => { online = true; retry = 600; emit(); };
  ws.onclose = () => { online = false; emit(); retry = Math.min(retry * 1.6, 5000); setTimeout(connect, retry); };
}
function send(m) {
  if (demo) return demoSend(m);
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
}
// keep what the finger is doing right now, even if an older server update arrives
const holds = {};
function hold(key, ms = 900) { holds[key] = Date.now() + ms; }
function mergeLocal(n) {
  const now = Date.now();
  if (holds.lights > now) n.lights = S.lights;
  if (holds.vol > now && n.player && S.player) n.player.volume = S.player.volume;
  if (holds.play > now && n.player && S.player) n.player.playing = S.player.playing;
  if (holds.pcvol > now) n.pcVolume = S.pcVolume;
  if (holds.bedside > now) n.bedside = S.bedside;
  return n;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && ws && ws.readyState > 1) connect(); });
const artUrl = u => u ? (demo ? 'assets/tv-hero.jpg' : `http://${hubAddr}/api/art?u=${encodeURIComponent(u)}`) : null;

// ------------------------------------------------------------ tick bar (swipe dial with detents)
function tickBar({ label, get, set, readout, step = 5, key }) {
  const ticks = Array.from({ length: 41 }, () => h('div', { class: 't' }));
  const needle = h('div', { class: 'needle' });
  const track = h('div', { class: 'bt' }, ticks, needle);
  const ro = readout === 'dots' ? dots('0', 34, 3) : (readout ? h('span', { style: 'font-size:15px' }, readout) : h('span'));
  const el = h('div', { class: 'bar', 'data-noswipe': '' }, h('div', { class: 'bh' }, h('span', { class: 'bl' }, label), ro), track);
  let shown = get() ?? 0, target = shown, dragging = false, raf = 0, last = Math.round(shown / step) * step;
  function paint(v) {
    for (let i = 0; i < 41; i++) {
      const at = i * 2.5, d = Math.abs(at - v), t = ticks[i];
      t.style.height = (i % 4 === 0 ? 24 : 14) + 'px';
      t.style.opacity = at <= v ? Math.max(.45, .9 - d / 90) : .24;
    }
    needle.style.transform = `translateX(${(v / 100) * track.clientWidth}px)`;
    if (readout === 'dots') ro.set(String(Math.round(v / step) * step));
  }
  function animate() {
    cancelAnimationFrame(raf);
    const stepf = () => {
      shown += (target - shown) * 0.22;
      if (Math.abs(target - shown) < 0.05) shown = target; else raf = requestAnimationFrame(stepf);
      paint(shown);
    };
    raf = requestAnimationFrame(stepf);
  }
  let x0 = 0, v0 = 0, moved = false;
  track.addEventListener('pointerdown', e => {
    track.setPointerCapture(e.pointerId); dragging = true; moved = false; x0 = e.clientX; v0 = target;
  });
  track.addEventListener('pointermove', e => {
    if (!dragging) return;
    const dx = e.clientX - x0; if (Math.abs(dx) > 4) moved = true;
    if (!moved) return;
    target = clamp(v0 + dx / track.clientWidth * 100, 0, 100);
    shown = target; cancelAnimationFrame(raf); paint(shown);
    const snapped = Math.round(target / step) * step;
    if (snapped !== last) { last = snapped; tick(); hold(key); set(snapped); }
  });
  const end = e => {
    if (!dragging) return; dragging = false;
    if (!moved) { // tap jumps to that spot
      const r = track.getBoundingClientRect();
      target = clamp((e.clientX - r.left) / r.width * 100, 0, 100);
    }
    target = Math.round(target / step) * step;
    if (target !== last) { last = target; tick(); }
    hold(key); set(target); animate();
  };
  track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
  el.update = () => {
    const v = get();
    el.classList.toggle('off', v == null);
    if (dragging || v == null || holds[key] > Date.now()) return;
    if (v !== target) { target = v; last = v; animate(); }
  };
  requestAnimationFrame(() => paint(shown));
  addEventListener('resize', () => paint(shown));
  return el;
}

// ------------------------------------------------------------ album cover drawn in cream dots
function halftone() {
  const box = h('div', { class: 'cover' });
  const none = h('div', { class: 'none' }, 'nothing playing');
  box.append(none);
  let current = null, token = 0;
  function draw(img) {
    const r = box.getBoundingClientRect(); if (!r.width || !r.height) return null;
    const dpr = devicePixelRatio || 1, W = r.width, H = r.height;
    const c = h('canvas'); c.width = W * dpr; c.height = H * dpr; c.style.opacity = 0;
    const g = c.getContext('2d'); g.scale(dpr, dpr);
    const p = clamp(Math.round(Math.min(W, H) / 34), 7, 14);
    const cols = Math.ceil(W / p), rows = Math.ceil(H / p);
    const s = h('canvas'); s.width = cols; s.height = rows;
    const sg = s.getContext('2d', { willReadFrequently: true });
    const scale = Math.max(cols / img.width, rows / img.height);
    const iw = img.width * scale, ih = img.height * scale;
    sg.drawImage(img, (cols - iw) / 2, (rows - ih) / 2, iw, ih);
    const px = sg.getImageData(0, 0, cols, rows).data;
    g.fillStyle = '#f6e8d4';
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4;
      const lum = (px[i] * .299 + px[i + 1] * .587 + px[i + 2] * .114) / 255;
      const rad = p * .5 * Math.pow(lum, .75);
      if (rad > .6) { g.beginPath(); g.arc(x * p + p / 2, y * p + p / 2, rad, 0, 6.2832); g.fill(); }
    }
    return c;
  }
  box.set = url => {
    if (url === current) return; current = url; const my = ++token;
    if (!url) { box.querySelectorAll('canvas').forEach(c => c.remove()); none.style.display = ''; return; }
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (my !== token) return;
      const c = draw(img); if (!c) { current = null; return; }
      none.style.display = 'none';
      const old = [...box.querySelectorAll('canvas')];
      box.append(c); requestAnimationFrame(() => { c.style.opacity = 1; old.forEach(o => { o.style.opacity = 0; setTimeout(() => o.remove(), 800); }); });
      box._img = img;
    };
    img.src = url;
  };
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (box._img) { const u = current; current = null; box.set(u); } }, 200); });
  return box;
}

// ------------------------------------------------------------ sheets
const scrim = h('div', { class: 'scrim', onclick: () => closeSheets() });
const sheets = [];
function sheet(build) {
  const el = h('div', { class: 'g sheet' }); sheets.push(el); el.build = build; return el;
}
function openSheet(el, ...a) { el.replaceChildren(...[].concat(el.build(...a))); scrim.classList.add('on'); el.classList.add('on'); tick(); }
function closeSheets() { scrim.classList.remove('on'); sheets.forEach(s => s.classList.remove('on')); document.activeElement && document.activeElement.blur && document.activeElement.blur(); }
let toastEl;
function toast(t) {
  if (!toastEl) { toastEl = h('div', { class: 'g toast' }); document.body.append(toastEl); }
  toastEl.textContent = t; toastEl.classList.add('on'); clearTimeout(toast._t); toast._t = setTimeout(() => toastEl.classList.remove('on'), 2600);
}

// device picker
const devSheet = sheet(() => {
  send({ t: 'devices' });
  const list = h('div', { class: 'list' }, (S.devices.length ? S.devices : [{ name: 'no devices found', id: null }]).map(d =>
    h('button', { class: 'k' + (S.player && d.id === S.player.deviceId ? ' s' : ''), onclick: () => { if (d.id) { send({ t: 'device', id: d.id }); tick(); } closeSheets(); } }, h('span', {}, d.name), h('span', { style: 'font-weight:500;font-size:13px' }, d.type || ''))));
  return [h('div', { class: 'sh' }, 'play on'), list];
});

// keyboard for the pc
const kbSheet = sheet(mode => {
  const field = h('input', { class: 'field', type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: mode === 'site' ? 'go' : 'send', placeholder: mode === 'site' ? 'site or search' : 'type on your pc' });
  let prev = '';
  field.addEventListener('input', () => {
    if (mode === 'site') return;
    const cur = field.value; let i = 0;
    while (i < prev.length && i < cur.length && prev[i] === cur[i]) i++;
    for (let n = prev.length - i; n > 0; n--) send({ t: 'key', k: 'back' });
    if (cur.length > i) send({ t: 'text', s: cur.slice(i) });
    prev = cur;
  });
  field.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return; e.preventDefault();
    if (mode === 'site') {
      const v = field.value.trim(); if (!v) return;
      const url = /^https?:\/\//.test(v) ? v : (/^[^\s]+\.[a-z]{2,}(\/.*)?$/i.test(v) ? 'https://' + v : 'https://www.google.com/search?q=' + encodeURIComponent(v));
      send({ t: 'launch', app: url }); closeSheets(); return;
    }
    send({ t: 'key', k: 'enter' }); field.value = ''; prev = ''; tick();
  });
  const key = (label, k) => h('button', { class: 'k', onpointerdown: e => e.preventDefault(), onclick: () => { send({ t: 'key', k }); tick(); if (k === 'back' && prev) { prev = prev.slice(0, -1); field.value = prev; } } }, label);
  setTimeout(() => field.focus(), 60);
  return [h('div', { class: 'sh' }, mode === 'site' ? 'open a site' : 'keyboard'), field,
    mode === 'site' ? null : h('div', { class: 'keys' }, key('esc', 'esc'), key('tab', 'tab'), key('delete', 'back'), key('left', 'left'), key('right', 'right'), key('enter', 'enter'))];
});

// hub address (android app)
const setupSheet = sheet(() => {
  const field = h('input', { class: 'field', type: 'text', inputmode: 'url', placeholder: '192.168.4.20:8787', value: hubAddr });
  const save = () => { let v = field.value.trim().replace(/^https?:\/\//, '').replace(/\/$/, ''); if (v && !/:\d+$/.test(v)) v += ':8787'; store.set('hub', v); location.reload(); };
  return [h('div', { class: 'sh' }, 'pc address'), h('p', { style: 'margin:0 4px;font-size:14px;line-height:1.4' }, 'the hub window on your pc shows it, next to "app".'), field, h('button', { class: 'k s', onclick: save }, 'save')];
});

// ------------------------------------------------------------ building blocks
function clock(height) {
  const el = dots('00:00', height);
  const upd = () => { const d = new Date(); el.set(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')); };
  upd(); setInterval(upd, 5000);
  return el;
}
function tempDots(height) {
  const el = dots('--°', height);
  onState(s => el.set(s.weather ? s.weather.temp + '°' : '--°'));
  return el;
}
function placeLine(cls) {
  const el = h('span', { class: cls });
  onState(s => { el.textContent = !online ? (hubAddr ? 'looking for your pc' : 'not set up') : s.place; });
  return el;
}
function longPress(el, fn) {
  let t; el.addEventListener('pointerdown', () => { t = setTimeout(() => { thud(); fn(); }, 650); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => el.addEventListener(ev, () => clearTimeout(t)));
}

function lightsGrid() {
  const grid = h('div', { class: 'lights' });
  let sig = '';
  onState(s => {
    const nsig = s.lights.map(l => l.id).join();
    if (nsig !== sig) {
      sig = nsig;
      grid.replaceChildren(...s.lights.map(l => {
        const b = h('button', { class: 'k light', onclick: () => { const x = S.lights.find(y => y.id === l.id); x.on = !x.on; hold('lights', 1500); send({ t: 'light', id: x.id, on: x.on }); tick(); emit(); } }, h('span', { class: 'st' }), h('span', { class: 'nm' }));
        b.dataset.id = l.id; return b;
      }));
      if (!s.lights.length) grid.append(h('div', { class: 'k', style: 'grid-column:1/-1;opacity:.6' }, online ? (s.ha === 'ok' ? 'no lights found' : 'home assistant: ' + (s.ha || '')) : 'lights'));
    }
    for (const b of grid.children) {
      const l = s.lights.find(x => x.id === b.dataset.id); if (!l) continue;
      b.classList.toggle('s', l.on); b.classList.toggle('offline', !!l.offline);
      b.children[0].textContent = l.offline ? 'offline' : (l.on ? 'on' : 'off');
      b.children[1].textContent = l.name;
    }
  });
  return grid;
}
function brightnessBar() {
  const get = () => { const on = S.lights.filter(l => l.on && l.dimmable && l.brightness != null); return on.length ? Math.round(on.reduce((a, l) => a + l.brightness, 0) / on.length / 5) * 5 : (S.lights.length ? 0 : null); };
  const b = tickBar({ label: 'brightness', key: 'bright', readout: 'dots', get, set: v => { S.lights.forEach(l => { if (l.on && l.dimmable) l.brightness = v; }); hold('lights'); send({ t: 'bright', v }); } });
  onState(b.update); return b;
}

function musicCard({ outputs }) {
  const cover = halftone();
  const tt = h('div', { class: 'tt' }), ar = h('div', { class: 'ar' });
  const song = h('div', { class: 'song', onclick: () => { if (!outputs) openSheet(devSheet); } }, tt, ar);
  const playBtn = h('button', { class: 'k s', onclick: () => { if (!S.player) return; S.player.playing = !S.player.playing; hold('play', 1500); send({ t: S.player.playing ? 'play' : 'pause' }); thud(); emit(); } }, 'pause');
  const prev = h('button', { class: 'k', onclick: () => { send({ t: 'prev' }); tick(); } }, 'back');
  const next = h('button', { class: 'k', onclick: () => { send({ t: 'next' }); tick(); } }, 'next');
  const vol = tickBar({ label: 'volume', key: 'vol', readout: 'dots', get: () => S.player && S.player.canVolume ? S.player.volume : null, set: v => { if (S.player) S.player.volume = v; send({ t: 'vol', v }); } });
  const outs = outputs ? h('div', { class: 'outs', 'data-noswipe': '' }) : null;
  const card = h('div', { class: 'g music' }, cover, song, h('div', { class: 'transport' }, prev, playBtn, next), vol, outs);
  let lastId = null, outSig = '';
  onState(s => {
    const p = s.player;
    cover.set(p && p.art ? artUrl(p.art) : null);
    const id = p ? p.id + p.title : null;
    if (id !== lastId) { lastId = id; song.classList.remove('swap'); void song.offsetWidth; if (p) song.classList.add('swap'); }
    tt.textContent = p && p.title ? p.title : (online && s.spotify === 'not linked' ? 'spotify not linked' : online && s.spotify === 'busy' ? 'spotify is busy' : 'nothing playing');
    ar.textContent = p && p.title ? `${p.artist}, on ${p.device}` : (s.spotify === 'busy' ? (s.spotifyUntil ? 'spotify is back at ' + new Date(s.spotifyUntil).toTimeString().slice(0, 5) : 'back soon') : p && p.device ? `ready on ${p.device}` : 'pick a song on spotify');
    playBtn.textContent = p && p.playing ? 'pause' : 'play';
    vol.update();
    if (outs) {
      const list = s.devices.length ? s.devices : (p && p.device ? [{ id: p.deviceId, name: p.device }] : []);
      const sig = list.map(d => d.id + d.name).join() + (p && p.deviceId);
      if (sig !== outSig) {
        outSig = sig;
        outs.replaceChildren(...list.map(d => h('button', { class: 'k' + (p && d.id === p.deviceId ? ' s' : ''), onclick: () => { send({ t: 'device', id: d.id }); tick(); } }, d.name)));
      }
    }
  });
  return card;
}

function trackpad() {
  const touch = h('div', { class: 'touch' });
  const hint = h('span', { class: 'hint' });
  const pad = h('div', { class: 'pad', 'data-noswipe': '' }, touch, hint);
  // mouse: drag moves the cursor. arrows: swipe to move between tiles, tap to select (youtube tv)
  let mode = 'mouse', manual = null;
  const modeBtns = ['mouse', 'arrows'].map(m => h('button', { class: 'k', onclick: () => { manual = m; setMode(m); tick(); } }, m));
  const modeRow = h('div', { class: 'seg', style: 'grid-template-columns:1fr 1fr' }, modeBtns);
  const playBtn = h('button', { class: 'k', onclick: () => { send({ t: mode === 'arrows' ? 'key' : 'fullscreen', k: 'playpause' }); tick(); } });
  function setMode(m) {
    mode = m;
    modeBtns.forEach((b, i) => b.classList.toggle('s', ['mouse', 'arrows'][i] === m));
    hint.textContent = m === 'arrows' ? 'swipe to move, tap to select' : 'drag to move, tap to click, two fingers to scroll';
    playBtn.textContent = m === 'arrows' ? 'play' : 'full';
    pad.classList.toggle('arrows', m === 'arrows');
  }
  setMode('mouse');
  let lastTv = null;
  onState(st => { if (st.tvApp !== lastTv) { lastTv = st.tvApp; manual = null; } if (!manual && st.remoteMode && st.remoteMode !== mode) setMode(st.remoteMode); });

  const pts = new Map();
  let acc = { x: 0, y: 0, sx: 0, sy: 0 }, sw = { x: 0, y: 0 }, raf = 0, start = 0, travel = 0, maxPts = 0;
  const STEP = 64; // finger travel per arrow press
  const flush = () => {
    raf = 0;
    const mx = Math.trunc(acc.x), my = Math.trunc(acc.y);
    if (mx || my) { send({ t: 'move', dx: mx, dy: my }); acc.x -= mx; acc.y -= my; }
    const sy = Math.trunc(acc.sy / 12) * 12, sx = Math.trunc(acc.sx / 12) * 12;
    if (sy || sx) { send({ t: 'scroll', dy: sy, dx: sx }); acc.sy -= sy; acc.sx -= sx; }
  };
  const queue = () => { if (!raf) raf = requestAnimationFrame(flush); };
  const arrow = k => { send({ t: 'key', k }); tick(); };
  pad.addEventListener('pointerdown', e => {
    pad.setPointerCapture(e.pointerId);
    if (!pts.size) { start = performance.now(); travel = 0; maxPts = 0; sw = { x: 0, y: 0 }; }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    maxPts = Math.max(maxPts, pts.size);
    const r = pad.getBoundingClientRect(); touch.style.left = (e.clientX - r.left) + 'px'; touch.style.top = (e.clientY - r.top) + 'px'; touch.classList.add('on');
  });
  pad.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId); if (!p) return;
    const now = performance.now(), dx = e.clientX - p.x, dy = e.clientY - p.y, dt = Math.max(1, now - p.t);
    p.x = e.clientX; p.y = e.clientY; p.t = now; travel += Math.abs(dx) + Math.abs(dy);
    const r = pad.getBoundingClientRect(); touch.style.left = (e.clientX - r.left) + 'px'; touch.style.top = (e.clientY - r.top) + 'px';
    if (mode === 'arrows') {
      sw.x += dx; sw.y += dy;
      // one axis at a time, so a slightly crooked swipe still goes straight
      if (Math.abs(sw.x) > Math.abs(sw.y)) { while (Math.abs(sw.x) >= STEP) { arrow(sw.x > 0 ? 'right' : 'left'); sw.x -= Math.sign(sw.x) * STEP; } sw.y *= .5; }
      else { while (Math.abs(sw.y) >= STEP) { arrow(sw.y > 0 ? 'down' : 'up'); sw.y -= Math.sign(sw.y) * STEP; } sw.x *= .5; }
      return;
    }
    if (pts.size >= 2) { acc.sy += dy * 4 / pts.size; acc.sx += -dx * 4 / pts.size; }
    else { const speed = Math.hypot(dx, dy) / dt, gain = 1.4 + Math.min(speed * 2.2, 4); acc.x += dx * gain; acc.y += dy * gain; }
    queue();
  });
  const up = e => {
    if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId);
    if (pts.size) return;
    touch.classList.remove('on');
    const quick = performance.now() - start < 260;
    if (mode === 'arrows') {
      if (travel < 14 && quick) { send({ t: 'key', k: 'enter' }); thud(); }
      else if (quick && travel < STEP * 1.2 && travel > 24) { // a short flick still counts as one press
        if (Math.abs(sw.x) > Math.abs(sw.y)) arrow(sw.x > 0 ? 'right' : 'left'); else arrow(sw.y > 0 ? 'down' : 'up');
      }
      return;
    }
    if (quick && travel < 12) { send({ t: 'click', b: maxPts >= 2 ? 'r' : 'l' }); thud(); }
  };
  pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
  const keys = h('div', { class: 'row4' },
    h('button', { class: 'k', onclick: () => { send({ t: 'browser-back' }); tick(); } }, 'back'),
    h('button', { class: 'k s', onclick: () => { send({ t: 'home' }); thud(); } }, 'home'),
    playBtn,
    h('button', { class: 'k', onclick: () => openSheet(kbSheet, 'type') }, 'type'));
  const sizeLbl = h('button', { class: 'k', style: 'pointer-events:none' }, 'text size');
  const sizeRow = h('div', { class: 'row4', style: 'grid-template-columns:1fr 2fr 1fr;display:none' },
    h('button', { class: 'k', onclick: () => { send({ t: 'size', d: -1 }); thud(); toast('smaller, reloading'); } }, '-'),
    sizeLbl,
    h('button', { class: 'k', onclick: () => { send({ t: 'size', d: 1 }); thud(); toast('bigger, reloading'); } }, '+'));
  onState(st => { sizeRow.style.display = st.tvApp === 'netflix' ? '' : 'none'; sizeLbl.textContent = 'text size ' + (st.tvSize || 2.5) + 'x'; });
  return h('div', { class: 'g padwrap' }, modeRow, pad, keys, sizeRow);
}
function appTiles() {
  const grid = h('div', { class: 'apps' });
  let sig = '';
  onState(s => {
    const list = s.apps.slice(0, 3), nsig = list.map(a => a.name).join();
    if (nsig === sig) return; sig = nsig;
    grid.replaceChildren(...list.map(a => h('button', { class: 'k', onclick: () => { send({ t: 'launch', app: a.name }); thud(); toast('opening ' + a.name); } }, a.name)),
      h('button', { class: 'k ghost', onclick: () => openSheet(kbSheet, 'site') }, 'open site'));
  });
  return grid;
}
function pcVolumeBar(label) {
  const b = tickBar({ label, key: 'pcvol', readout: 'dots', get: () => S.pcVolume, set: v => { S.pcVolume = v; send({ t: 'pcvol', v }); } });
  onState(b.update); return b;
}

function seg(options, key, cols) {
  const el = h('div', { class: 'seg', style: `grid-template-columns:repeat(${cols},1fr)` });
  const btns = options.map(o => h('button', { class: 'k', onclick: () => { S.bedside[key] = o; hold('bedside', 1500); send({ t: 'bedside', v: { [key]: o } }); tick(); emit(); } }, o));
  el.append(...btns);
  onState(s => btns.forEach((b, i) => b.classList.toggle('s', s.bedside[key] === options[i])));
  return el;
}
function bedsidePreview() {
  const a = h('div', { class: 'd' }), b = h('div'), c = h('div', { class: 'd' });
  const el = h('div', { class: 'preview' }, a, b, c);
  const BG = { album: 'linear-gradient(160deg,#4a2c18,#1a110b 60%,#2b1c11)', glow: 'radial-gradient(circle at 30% 30%,#7a4a26,#1a110b 70%)', cream: '#e9d8bf', black: '#050403' };
  onState(s => {
    const p = s.player;
    a.textContent = p && p.title ? (p.artist || '').split(',')[0] : 'the line before';
    b.textContent = p && p.title ? p.title : 'the line playing now';
    c.textContent = s.bedside.view === 'cover' ? 'cover view' : 'lyrics view';
    el.style.background = BG[s.bedside.bg] || BG.album;
    el.style.color = s.bedside.bg === 'cream' ? '#2a1b10' : '';
  });
  return el;
}
function warmthBar() {
  const b = tickBar({ label: 'warmth', key: 'bedside', readout: h('span', { style: 'font-size:15px' }, 'candle to daylight'), get: () => S.bedside.warmth, set: v => { S.bedside.warmth = v; send({ t: 'bedside', v: { warmth: v } }); } });
  onState(b.update); return b;
}

// ------------------------------------------------------------ phone: swipe between pages
function phone(root) {
  const head = h('div', { class: 'head' }, clock(64), h('div', { class: 'wx' }, tempDots(30), placeLine('place')));
  longPress(head, () => openSheet(setupSheet));

  const room = h('div', { class: 'page' },
    h('div', { style: 'flex:1;min-height:0;display:flex' }, musicCard({})),
    h('div', { style: 'flex:none', class: 'lightsWrap' }, lightsGrid()),
    h('div', { class: 'g', style: 'padding:14px 20px;flex:none' }, brightnessBar()));
  room.querySelector('.music').style.flex = '1';
  room.querySelector('.lights').style.gridAutoRows = '75px';
  const pc = h('div', { class: 'page' }, h('div', { class: 'title' }, 'on your pc'), appTiles(), trackpad(),
    h('div', { class: 'g', style: 'padding:14px 20px;flex:none' }, pcVolumeBar('pc volume')));
  const bed = h('div', { class: 'page' }, h('div', { class: 'title' }, 'bedside screen'), bedsidePreview(),
    h('div', { class: 'g', style: 'padding:14px;display:flex;flex-direction:column;gap:10px;flex:none' }, seg(['lyrics', 'cover'], 'view', 2), seg(['album', 'glow', 'cream', 'black'], 'bg', 4)),
    h('div', { class: 'g', style: 'padding:14px 20px;flex:none' }, warmthBar()));
  const pages = [room, pc, bed];
  const track = h('div', { class: 'track' }, pages);
  const vp = h('div', { class: 'viewport' }, track);
  const pill = h('div', { class: 'pill' });
  const names = ['room', 'pc', 'bedside'];
  const tabBtns = names.map((n, i) => h('button', { onclick: () => go(i) }, n));
  const tabs = h('nav', { class: 'g tabs' }, pill, tabBtns);
  root.append(head, vp, tabs);

  let idx = +store.get('page', 0) || 0;
  const W = () => vp.clientWidth;
  function place(x, anim) {
    track.classList.toggle('anim', anim); pill.classList.toggle('anim', anim);
    track.style.transform = `translate3d(${x}px,0,0)`;
    const f = -x / W(); pill.style.transform = `translateX(${f * 100}%)`;
    tabBtns.forEach((b, i) => b.classList.toggle('on', Math.abs(f - i) < .5));
  }
  function go(i, fromSwipe) {
    const n = clamp(i, 0, 2); if (n !== idx || fromSwipe) tick();
    idx = n; store.set('page', idx); place(-idx * W(), true);
  }
  place(-idx * W(), false);
  addEventListener('resize', () => place(-idx * W(), false));

  // swipe: decide direction after a few pixels, follow the finger, fling with velocity
  let sx = 0, sy = 0, dir = 0, id = null, hist = [];
  vp.addEventListener('pointerdown', e => {
    if (e.target.closest('[data-noswipe]') || e.pointerType === 'mouse' && e.button) return;
    id = e.pointerId; sx = e.clientX; sy = e.clientY; dir = 0; hist = [[e.clientX, performance.now()]];
  });
  vp.addEventListener('pointermove', e => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (!dir) {
      if (Math.abs(dx) > 9 && Math.abs(dx) > Math.abs(dy) * 1.2) { dir = 1; vp.setPointerCapture(id); }
      else if (Math.abs(dy) > 9) { id = null; return; }
      else return;
    }
    hist.push([e.clientX, performance.now()]); if (hist.length > 6) hist.shift();
    let x = -idx * W() + dx;
    const min = -2 * W();
    if (x > 0) x = x * .32; else if (x < min) x = min + (x - min) * .32; // rubber band at the ends
    place(x, false);
  });
  const end = e => {
    if (e.pointerId !== id) return; id = null;
    if (dir !== 1) return;
    const dx = e.clientX - sx;
    const [hx, ht] = hist[0], v = (e.clientX - hx) / Math.max(1, performance.now() - ht);
    let n = idx;
    if (v < -.35 || dx < -W() * .35) n = idx + 1; else if (v > .35 || dx > W() * .35) n = idx - 1;
    go(n, true);
  };
  vp.addEventListener('pointerup', end); vp.addEventListener('pointercancel', end);
  // stop clicks firing after a swipe
  vp.addEventListener('click', e => { if (dir === 1) { e.stopPropagation(); e.preventDefault(); dir = 0; } }, true);
}

// ------------------------------------------------------------ ipad: three columns, remote slides in
function tablet(root) {
  document.documentElement.classList.add('wide');
  const clockCard = h('div', { class: 'g clockcard' }, clock(76), h('div', { class: 'sub' }, h('span', {}, dateLine()), tempDots(30)));
  longPress(clockCard, () => openSheet(setupSheet));
  const col1 = h('div', { class: 'col' }, clockCard, lightsGrid(), h('div', { class: 'g', style: 'padding:16px 20px;flex:none' }, brightnessBar()));
  const col2 = h('div', { class: 'col' }, musicCard({ outputs: true }));
  col2.firstChild.style.flex = '1';
  const col3 = h('div', { class: 'g bside' }, h('span', { class: 'sh' }, 'bedside screen'), bedsidePreview(), seg(['lyrics', 'cover'], 'view', 2), seg(['album', 'glow', 'cream', 'black'], 'bg', 2), h('div', { style: 'padding:0 4px' }, warmthBar()));
  root.append(col1, col2, col3);

  const handle = h('button', { class: 'handle', 'aria-label': 'pc remote' }, h('span', { class: 'g' }, h('i')));
  const panel = h('div', { class: 'g panel' }, h('span', { class: 'sh' }, 'pc remote'), appTiles(), trackpad(), h('div', { class: 'g', style: 'padding:12px 18px;flex:none;border-radius:24px' }, pcVolumeBar('pc volume')));
  panel.querySelector('.apps').style.gridAutoRows = '64px';
  const drawer = h('aside', { class: 'drawer' }, handle, panel);
  const shade = h('div', { class: 'scrim', style: 'z-index:21' });
  document.body.append(shade, drawer);
  const SHUT = 420;
  let open = false;
  function set(x, anim) {
    drawer.classList.toggle('anim', anim); shade.style.transition = anim ? '' : 'none';
    drawer.style.transform = `translateX(${x}px)`;
    shade.style.opacity = 1 - x / SHUT; shade.style.pointerEvents = x < SHUT / 2 ? 'auto' : 'none';
  }
  function toggle(o) { open = o; set(open ? 0 : SHUT, true); tick(); }
  set(SHUT, false);
  shade.addEventListener('click', () => toggle(false));
  let sx = 0, base = 0, moved = false, hist = [], pid = null;
  const down = e => { pid = e.pointerId; e.currentTarget.setPointerCapture(pid); sx = e.clientX; base = open ? 0 : SHUT; moved = false; hist = [[e.clientX, performance.now()]]; };
  const move = e => { if (e.pointerId !== pid) return; const dx = e.clientX - sx; if (Math.abs(dx) > 6) moved = true; if (!moved) return; hist.push([e.clientX, performance.now()]); if (hist.length > 6) hist.shift(); set(clamp(base + dx, -20, SHUT), false); };
  const up = e => {
    if (e.pointerId !== pid) return; pid = null;
    if (!moved) return toggle(!open);
    const [hx, ht] = hist[0], v = (e.clientX - hx) / Math.max(1, performance.now() - ht);
    const x = base + (e.clientX - sx);
    toggle(v < -.3 ? true : v > .3 ? false : x < SHUT / 2);
  };
  handle.addEventListener('pointerdown', down); handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  const title = panel.querySelector('.sh');
  title.style.touchAction = 'none';
  title.addEventListener('pointerdown', down); title.addEventListener('pointermove', move); title.addEventListener('pointerup', up);
  if (/[?&]remote/.test(location.search)) { open = true; set(0, false); }
}
function dateLine() {
  const el = h('span');
  const upd = () => { const d = new Date(); el.textContent = d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '') + (S.place ? ', ' + S.place : ''); };
  upd(); setInterval(upd, 60000); onState(upd);
  return el;
}

// ------------------------------------------------------------ start
function setupScreen(root) {
  const field = h('input', { class: 'field', type: 'text', inputmode: 'url', placeholder: '192.168.4.20:8787' });
  const go = () => { let v = field.value.trim().replace(/^https?:\/\//, '').replace(/\/$/, ''); if (!v) return; if (!/:\d+$/.test(v)) v += ':8787'; store.set('hub', v); location.reload(); };
  root.append(h('div', { class: 'g setup' }, h('div', { class: 'title', style: 'padding:0' }, 'room'), h('p', {}, 'type your pc address. the hub window on your pc shows it next to "app".'), field, h('button', { class: 'k s', onclick: go }, 'connect')));
}
function start() {
  document.body.prepend(h('div', { class: 'bg' }));
  const root = $('#app');
  document.body.append(scrim, ...sheets);
  if (native && !hubAddr) return setupScreen(root);
  const wide = Math.min(innerWidth, innerHeight) >= 700;
  wide ? tablet(root) : phone(root);
  connect(); emit();
  let lastWide = wide;
  addEventListener('resize', () => { const w = Math.min(innerWidth, innerHeight) >= 700; if (w !== lastWide) location.reload(); });
}

// ------------------------------------------------------------ demo data for previews (?demo)
const DEMO = {
  lights: [{ id: 'a', name: 'table', on: true, dimmable: true, brightness: 70 }, { id: 'b', name: 'workbench', on: true, dimmable: true, brightness: 70 }, { id: 'c', name: 'table lamp', on: false, dimmable: true, brightness: 70 }, { id: 'd', name: 'small lamp', on: false }],
  player: { id: 'x', title: 'low ember', artist: 'mara vey', art: 'demo', playing: true, device: 'pc', deviceId: 'pc', volume: 45, canVolume: true },
  devices: [{ id: 'm', name: 'marshall', type: 'speaker' }, { id: 'pc', name: 'pc', type: 'computer' }, { id: 'p', name: 'phone', type: 'smartphone' }],
  apps: [{ name: 'netflix' }, { name: 'youtube' }, { name: 'twitch' }], recents: [], weather: { temp: 24 }, place: 'tarneit', pcVolume: 30,
  bedside: { view: 'lyrics', bg: 'album', warmth: 40 }, spotify: 'ok', ha: 'ok',
};
function demoSend(m) {
  if (m.t === 'device') { S.player.deviceId = m.id; S.player.device = S.devices.find(d => d.id === m.id).name; emit(); }
  if (m.t === 'bedside') { Object.assign(S.bedside, m.v); emit(); }
}
start();
