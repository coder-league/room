'use strict';
/* what the pc monitor shows: a launcher, and an idle screen after a few quiet minutes */
const NS = 'http://www.w3.org/2000/svg';
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) { const v = attrs[k]; if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
  for (const c of kids.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
function dots(text, height) {
  const svg = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
  p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('fill', 'none'); p.setAttribute('stroke-width', height < 45 ? 8.8 : 7.6);
  svg.append(p); svg.style.display = 'block';
  svg.set = t => {
    if (svg._t === t) return; svg._t = t;
    let d = '', x = 0;
    for (const c of String(t)) { const g = GLYPHS[c]; if (!g) continue; for (const [px, py] of g.p) d += `M${(x + px) * 10 + 5} ${py * 10 + 5}h0`; x += g.w + 1; }
    const w = Math.max(10, (x - 1) * 10);
    p.setAttribute('d', d); svg.setAttribute('viewBox', `0 0 ${w} 190`); svg.setAttribute('height', height); svg.setAttribute('width', Math.round(w * height / 190));
  };
  svg.set(text); return svg;
}
const vw = n => Math.round(innerWidth * n / 100);
const demo = /[?&]demo/.test(location.search);
let S = null, ws = null;
function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
function connect() {
  if (demo) { S = DEMO; render(); return; }
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.t === 'state') { S = m.s; render(); } };
  ws.onclose = () => setTimeout(connect, 1500);
}
const ART = ['assets/tv-a.jpg', 'assets/tv-b.jpg', 'assets/tv-c.jpg', 'assets/tv-d.jpg'];
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 2 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : (Math.round(m / 1440) === 1 ? 'yesterday' : Math.round(m / 1440) + ' days ago'); };
function clockText() { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }

// ---------- home
const home = document.getElementById('home'), idle = document.getElementById('idle');
const clk = dots('00:00', vw(3.1)), tmp = dots('--°', vw(2.5));
const clkBig = dots('00:00', vw(11.7)), tmpBig = dots('--°', vw(3.1));
setInterval(() => { clk.set(clockText()); clkBig.set(clockText()); }, 4000); clk.set(clockText()); clkBig.set(clockText());

const nav = h('div', { class: 'nav' });
const hero = h('div', { class: 'hero', style: 'background-image:url(assets/tv-hero.jpg)' });
const tiles = h('div', { class: 'tiles' });
const recent = h('div', { class: 'recent' });
home.append(h('div', { class: 'top' }, nav, h('div', { class: 'time' }, tmp, clk)), hero, tiles, recent);

const open = name => { send({ t: 'launch', app: name }); };
let sig = '';
function renderHome() {
  const apps = S.apps || [], rec = S.recents || [];
  const nsig = JSON.stringify([apps.map(a => a.name), rec.map(r => r.url + r.at)]);
  if (nsig === sig) return; sig = nsig;
  nav.replaceChildren(h('button', { class: 'k s', tabindex: 0 }, 'home'), ...apps.slice(0, 4).map(a => h('button', { class: 'k', onclick: () => open(a.name) }, a.name)));
  const first = rec[0] || (apps[0] && { name: apps[0].name, url: apps[0].url });
  const next = apps.find(a => first && a.name !== first.name);
  hero.replaceChildren(h('div', { class: 'txt' },
    h('span', { class: 'small' }, rec[0] ? 'last opened ' + ago(rec[0].at) : 'ready when you are'),
    h('span', { class: 'big' }, first ? first.name : 'room'),
    h('div', { class: 'btns' },
      first ? h('button', { class: 'k s', onclick: () => open(first.url && !apps.find(a => a.name === first.name) ? first.url : first.name) }, 'open') : null,
      next ? h('button', { class: 'k', onclick: () => open(next.name) }, next.name) : null)));
  tiles.style.gridTemplateColumns = `repeat(${Math.max(1, Math.min(5, apps.length))},minmax(0,1fr))`;
  tiles.replaceChildren(...apps.slice(0, 5).map(a => h('button', { class: 'k', onclick: () => open(a.name) }, a.name)));
  const four = rec.slice(0, 4);
  while (four.length < 4 && apps[four.length]) four.push({ name: apps[four.length].name, at: null });
  recent.replaceChildren(...four.map((r, i) => h('button', { class: 'k rc', style: `background-image:url(${ART[i % 4]})`, onclick: () => open(r.url && !apps.find(a => a.name === r.name) ? r.url : r.name) },
    h('span', {}, h('b', {}, r.name), h('i', {}, r.at ? 'opened ' + ago(r.at) : 'not opened yet')))));
  focusables(); setFocus(fi);
}

// ---------- idle
const npImg = h('img', { alt: '' }), npT = h('b'), npA = h('i');
const np = h('div', { class: 'g np' }, npImg, h('div', {}, npT, npA));
const dateEl = h('span');
idle.append(h('div', { class: 'art' }), h('div', { class: 'fade' }),
  h('div', { class: 'low' }, h('div', { class: 'when' }, clkBig, h('div', { class: 'date' }, tmpBig, dateEl)), np));
function renderIdle() {
  const p = S.player;
  np.style.opacity = p && p.title && p.playing ? 1 : 0;
  if (p && p.title) { npT.textContent = p.title; npA.textContent = p.artist; const src = p.art ? '/api/art?u=' + encodeURIComponent(p.art) : ''; if (npImg.dataset.src !== src) { npImg.dataset.src = src; npImg.src = src || 'assets/tv-hero.jpg'; } }
  dateEl.textContent = new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '').toLowerCase() + (S.place ? ', ' + S.place : '');
}

function render() {
  tmp.set(S.weather ? S.weather.temp + '°' : '--°'); tmpBig.set(S.weather ? S.weather.temp + '°' : '--°');
  renderHome(); renderIdle();
  const isIdle = S.tv === 'idle';
  home.classList.toggle('on', !isIdle); idle.classList.toggle('on', isIdle);
}

// ---------- remote friendly focus: arrows move, enter opens, mouse hover follows
let items = [], fi = 0;
function focusables() { items = [...home.querySelectorAll('.k')]; }
function setFocus(i) { items.forEach(e => e.classList.remove('focus')); fi = Math.max(0, Math.min(items.length - 1, i)); if (items[fi]) items[fi].classList.add('focus'); }
function moveFocus(dx, dy) {
  const cur = items[fi]; if (!cur) return setFocus(0);
  const a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = -1, score = Infinity;
  items.forEach((e, i) => {
    if (i === fi) return; const b = e.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const ddx = bx - ax, ddy = by - ay;
    if (dx && Math.sign(ddx) !== dx) return; if (dy && Math.sign(ddy) !== dy) return;
    if (dx && Math.abs(ddx) < 4) return; if (dy && Math.abs(ddy) < 4) return;
    const s = dx ? Math.abs(ddx) + Math.abs(ddy) * 3 : Math.abs(ddy) + Math.abs(ddx) * 3;
    if (s < score) { score = s; best = i; }
  });
  if (best >= 0) setFocus(best);
}
addEventListener('keydown', e => {
  send({ t: 'tv-touch' });
  const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (m) { e.preventDefault(); moveFocus(...m); }
  if (e.key === 'Enter' && items[fi]) items[fi].click();
});
home.addEventListener('mouseover', e => { const k = e.target.closest('.k'); if (k) { const i = items.indexOf(k); if (i >= 0) setFocus(i); } });
addEventListener('mousemove', () => send({ t: 'tv-touch' }));

const DEMO = { apps: [{ name: 'netflix' }, { name: 'youtube' }, { name: 'twitch' }, { name: 'spotify' }], recents: [{ name: 'netflix', url: 'x', at: Date.now() - 7200000 }, { name: 'youtube', url: 'y', at: Date.now() - 86400000 }], weather: { temp: 24 }, place: 'tarneit', player: { title: 'low ember', artist: 'mara vey', playing: true }, tv: /idle/.test(location.search) ? 'idle' : 'home' };
connect();
