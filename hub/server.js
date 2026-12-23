// room hub: runs on the PC. Serves the app, talks to Home Assistant and Spotify,
// drives the monitor browser, and moves the mouse / types for the remote.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');

const ROOT = __dirname;
const WEB = path.join(ROOT, '..', 'web');
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJSON(file, value) { fs.writeFileSync(file, JSON.stringify(value, null, 2)); }

const CONFIG_FILE = path.join(ROOT, 'config.json');
if (!fs.existsSync(CONFIG_FILE)) fs.copyFileSync(path.join(ROOT, 'config.example.json'), CONFIG_FILE);
const config = readJSON(CONFIG_FILE, {});
const PORT = config.port || 8787;
const LOG_FILE = path.join(DATA, 'hub.log');
const log = (...a) => {
  const d = new Date(), line = d.toLocaleDateString('en-AU') + ' ' + d.toTimeString().slice(0, 8) + ' ' + a.join(' ');
  try { console.log(line); } catch {}
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch {}
};
// never let one bad moment stop the hub
process.on('uncaughtException', e => log('error (kept running):', e && e.stack || e));
process.on('unhandledRejection', e => log('error (kept running):', e && e.message || e));
process.stdout.on('error', () => {});

// ---------------------------------------------------------------- shared state
const state = {
  lights: [],            // [{id, name, on, dimmable, brightness}]
  ha: 'connecting',      // connecting | ok | no token | error
  player: null,          // {title, artist, art, playing, device, deviceId, volume, canVolume}
  devices: [],           // spotify connect devices
  spotify: 'not linked', // not linked | ok | busy
  weather: null,         // {temp, code}
  place: (config.weather && config.weather.place) || '',
  pcVolume: null,        // 0..100
  apps: config.apps || [],
  recents: readJSON(path.join(DATA, 'recents.json'), []),
  bedside: Object.assign({ view: 'lyrics', bg: 'album', warmth: 40 }, readJSON(path.join(DATA, 'bedside.json'), {})),
  tv: 'home',            // home | idle | app
  remoteMode: 'mouse',   // mouse | arrows
  tvApp: null,
  tvSize: 2.5,
};

const clients = new Set();
let pushTimer = null;
function push() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const msg = JSON.stringify({ t: 'state', s: state });
    for (const c of clients) if (c.readyState === 1) c.send(msg);
  }, 30);
}

// ---------------------------------------------------------------- Windows input + volume
let win = null;
let winBuf = '';
function startWin() {
  if (process.platform !== 'win32') { log('not on Windows: mouse, keyboard and pc volume are off'); return; }
  win = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'win.ps1')], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  win.stdout.on('data', d => {
    winBuf += d.toString();
    let i;
    while ((i = winBuf.indexOf('\n')) >= 0) {
      const line = winBuf.slice(0, i).trim(); winBuf = winBuf.slice(i + 1);
      if (line.startsWith('vol ')) { const v = Math.round(parseFloat(line.slice(4)) * 100); if (v !== state.pcVolume) { state.pcVolume = v; push(); } }
      else if (line) log('win:', line);
    }
  });
  win.stderr.on('data', d => log('win error:', d.toString().trim()));
  win.on('exit', code => { log('input helper stopped', code, 'restarting'); win = null; setTimeout(startWin, 2000); });
}
setInterval(() => { if (clients.size) winCmd('getvol'); }, 4000);
function winCmd(line) { if (win && win.stdin.writable) win.stdin.write(line + '\n'); }
const KEYS = { enter: 13, back: 8, tab: 9, esc: 27, space: 32, left: 37, up: 38, right: 39, down: 40, f11: 122, playpause: 179, home: 36, end: 35, del: 46 };

// ---------------------------------------------------------------- Home Assistant
const HA = config.homeAssistant || {};
let haWs = null, haId = 1;
const haPending = new Map();
function haSend(msg) {
  return new Promise((res, rej) => {
    if (!haWs || haWs.readyState !== 1) return rej(new Error('home assistant offline'));
    const id = haId++; msg.id = id; haPending.set(id, { res, rej });
    haWs.send(JSON.stringify(msg));
    setTimeout(() => { if (haPending.has(id)) { haPending.delete(id); rej(new Error('timeout')); } }, 8000);
  });
}
function lightFromEntity(e, name) {
  const dimmable = e.entity_id.startsWith('light.') && Array.isArray(e.attributes.supported_color_modes) && e.attributes.supported_color_modes.some(m => m !== 'onoff');
  return {
    id: e.entity_id,
    name: (name || e.attributes.friendly_name || e.entity_id).toLowerCase(),
    on: e.state === 'on',
    dimmable,
    brightness: e.attributes.brightness != null ? Math.round(e.attributes.brightness / 2.55) : null,
    offline: e.state === 'unavailable',
  };
}
function setLightsFrom(entities) {
  const wanted = config.lights || [];
  const byId = new Map(entities.map(e => [e.entity_id, e]));
  if (wanted.length) {
    // if home assistant renamed a light's id, find it again by its name
    const pool = entities.filter(e => /^(light|switch)\./.test(e.entity_id));
    const used = new Set(wanted.filter(w => byId.has(w.entity)).map(w => w.entity));
    const fname = e => String(e.attributes.friendly_name || '').toLowerCase();
    const found = wanted.map(w => {
      if (byId.has(w.entity)) return byId.get(w.entity);
      const n = String(w.name || '').toLowerCase(); if (!n) return null;
      const free = pool.filter(e => !used.has(e.entity_id));
      const hit = free.find(e => fname(e) === n) || free.find(e => fname(e).startsWith(n)) || free.find(e => e.entity_id.includes(n.replace(/\s+/g, '_')));
      if (hit) { used.add(hit.entity_id); log(`light "${w.name}": ${w.entity} is gone, using ${hit.entity_id} (${fname(hit)}). update "entity" in config.json to fix this for good`); }
      else log(`light "${w.name}": ${w.entity} not found. home assistant has: ` + pool.map(e => e.entity_id + ' (' + fname(e) + ')').join(', '));
      return hit || null;
    });
    state.lights = wanted.map((w, i) => found[i] && lightFromEntity(found[i], w.name)).filter(Boolean);
  } else {
    state.lights = entities.filter(e => /^(light|switch)\./.test(e.entity_id)).map(e => lightFromEntity(e));
  }
  push();
}
function connectHA() {
  if (!HA.token || HA.token.startsWith('PASTE')) { state.ha = 'no token'; log('home assistant: add your token to hub/config.json'); return; }
  const url = (HA.url || 'http://homeassistant.local:8123').replace(/^http/, 'ws') + '/api/websocket';
  try { haWs = new WebSocket(url); } catch (e) { state.ha = 'error'; setTimeout(connectHA, 5000); return; }
  haWs.onmessage = async ev => {
    const m = JSON.parse(ev.data);
    if (m.type === 'auth_required') haWs.send(JSON.stringify({ type: 'auth', access_token: HA.token }));
    else if (m.type === 'auth_invalid') { state.ha = 'bad token'; log('home assistant: token rejected'); push(); }
    else if (m.type === 'auth_ok') {
      state.ha = 'ok'; connectHA.warned = false; log('home assistant connected');
      try {
        const all = await haSend({ type: 'get_states' });
        if (!(config.lights || []).length) {
          log('no lights listed in config.json, showing every light and switch. Found:');
          all.filter(e => /^(light|switch)\./.test(e.entity_id)).forEach(e => log('  ', e.entity_id, '=', e.attributes.friendly_name));
        }
        setLightsFrom(all);
        await haSend({ type: 'subscribe_events', event_type: 'state_changed' });
      } catch (e) { log('home assistant:', e.message); }
    } else if (m.type === 'result' && haPending.has(m.id)) {
      const p = haPending.get(m.id); haPending.delete(m.id);
      m.success ? p.res(m.result) : p.rej(new Error(m.error && m.error.message));
    } else if (m.type === 'event' && m.event.event_type === 'state_changed') {
      const ns = m.event.data.new_state; if (!ns) return;
      const i = state.lights.findIndex(l => l.id === ns.entity_id);
      if (i >= 0) { state.lights[i] = lightFromEntity(ns, state.lights[i].name); push(); }
    }
  };
  haWs.onclose = () => { if (state.ha === 'ok') log('home assistant disconnected'); else if (!connectHA.warned) { connectHA.warned = true; log('home assistant: cannot reach ' + (HA.url || 'homeassistant.local') + ', check the url in hub/config.json'); } state.ha = 'connecting'; push(); setTimeout(connectHA, 4000); };
  haWs.onerror = () => {};
}
function haService(domain, service, data) {
  return haSend({ type: 'call_service', domain, service, service_data: data }).catch(e => log('light:', e.message));
}
function setLight(id, on) {
  const l = state.lights.find(x => x.id === id); if (!l) return;
  l.on = on; push();
  haService(id.split('.')[0], on ? 'turn_on' : 'turn_off', { entity_id: id });
}
let brightTimer = null, brightValue = null;
function setBrightness(v) {
  brightValue = v;
  state.lights.forEach(l => { if (l.on && l.dimmable) l.brightness = v; }); push();
  if (brightTimer) return;
  brightTimer = setTimeout(() => {
    brightTimer = null;
    const ids = state.lights.filter(l => l.on && l.dimmable).map(l => l.id);
    if (ids.length) haService('light', 'turn_on', { entity_id: ids, brightness_pct: Math.max(1, brightValue) });
  }, 180);
}

// ---------------------------------------------------------------- Spotify
const SP = config.spotify || {};
const SP_FILE = path.join(DATA, 'spotify.json');
const REDIRECT = `http://127.0.0.1:${PORT}/spotify/callback`;
let sp = readJSON(SP_FILE, null);
if (sp) state.spotify = 'ok';
let spRaw = null, spRawAt = 0; // last answer from spotify, shared with the lyrics page
let spVerifier = null;
const b64url = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function spToken() {
  if (!sp) return null;
  if (Date.now() < sp.exp - 30000) return sp.access;
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: sp.refresh, client_id: SP.clientId }),
  });
  if (!r.ok) { if (r.status === 400) { sp = null; fs.rmSync(SP_FILE, { force: true }); state.spotify = 'not linked'; push(); } throw new Error('spotify refresh ' + r.status); }
  const j = await r.json();
  sp = { access: j.access_token, refresh: j.refresh_token || sp.refresh, exp: Date.now() + j.expires_in * 1000 };
  writeJSON(SP_FILE, sp);
  return sp.access;
}
async function spApi(p, opts = {}) {
  if (Date.now() < spBackoff) throw new Error('spotify rate limit'); // asking again during a timeout makes it longer
  const t = await spToken(); if (!t) throw new Error('spotify not linked');
  const r = await fetch('https://api.spotify.com/v1' + p, Object.assign({}, opts, { headers: Object.assign({ Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, opts.headers || {}) }));
  if (r.status === 204) return null;
  if (r.status === 429) { const wait = +r.headers.get('retry-after') || 30; spBackoff = Date.now() + wait * 1000; state.spotifyUntil = spBackoff; writeJSON(WAIT_FILE, { until: spBackoff }); if (state.spotify !== 'busy') { state.spotify = 'busy'; push(); log(`spotify says slow down, waiting ${wait}s`); } throw new Error('spotify rate limit'); }
  const text = await r.text();
  if (!r.ok) throw new Error('spotify ' + r.status + ' ' + text.slice(0, 120));
  return text ? JSON.parse(text) : null;
}
// spotify's quota for personal apps is small and secret, so ask as little as possible:
// once when a song should end, after a button press, and at most every 20 seconds otherwise.
const WAIT_FILE = path.join(DATA, 'spotify-wait.json');
let spBackoff = readJSON(WAIT_FILE, { until: 0 }).until || 0, lastDevices = 0;
if (Date.now() < spBackoff) { state.spotify = 'busy'; log('spotify asked us to wait until ' + new Date(spBackoff).toTimeString().slice(0, 5)); }
state.spotifyUntil = spBackoff;
async function pollSpotify() {
  if (!sp || Date.now() < spBackoff) return;
  try {
    const d = await spApi('/me/player?additional_types=episode');
    state.spotify = 'ok'; state.spotifyUntil = 0; spRaw = d; spRawAt = Date.now();
    if (!d || !d.item) {
      state.player = d && d.device ? Object.assign(state.player || {}, { playing: false, device: d.device.name.toLowerCase(), deviceId: d.device.id }) : null;
    } else {
      const it = d.item, imgs = it.album ? it.album.images : (it.images || []);
      state.player = {
        id: it.id,
        title: it.name,
        artist: it.artists ? it.artists.map(a => a.name).join(', ') : (it.show ? it.show.name : ''),
        art: imgs && imgs.length ? imgs[0].url : null,
        playing: d.is_playing,
        device: d.device ? d.device.name.toLowerCase() : '',
        deviceId: d.device ? d.device.id : null,
        volume: d.device ? d.device.volume_percent : null,
        canVolume: d.device ? d.device.supports_volume !== false : false,
        progress: d.progress_ms, duration: it.duration_ms, at: Date.now(),
      };
    }
    push();
  } catch (e) { if (!/rate limit/.test(e.message)) log(e.message); }
}
async function pollDevices() {
  const j = await spApi('/me/player/devices');
  state.devices = (j.devices || []).map(d => ({ id: d.id, name: d.name.toLowerCase(), type: d.type.toLowerCase(), active: d.is_active }));
}
let soonTimer = null;
function spSoon() { clearTimeout(soonTimer); soonTimer = setTimeout(pollSpotify, 700); }
async function spCommand(fn) { try { await fn(); } catch (e) { log(e.message); } spSoon(); }
let volTimer = null, volValue = null;
function spVolume(v) {
  volValue = v; if (state.player) state.player.volume = v; push();
  if (volTimer) return;
  volTimer = setTimeout(() => { volTimer = null; spCommand(() => spApi('/me/player/volume?volume_percent=' + volValue, { method: 'PUT' })); }, 200);
}
function nextPollIn() {
  const p = state.player;
  if (!clients.size) return 60000;
  if (p && p.playing && p.duration) {
    const left = p.duration - (p.progress + (Date.now() - p.at));
    return Math.max(1500, Math.min(20000, left + 800)); // check right after the song ends
  }
  return 20000;
}
(function loop() { pollSpotify().finally(() => setTimeout(loop, nextPollIn())); })();

// ---------------------------------------------------------------- weather
async function pollWeather() {
  const w = config.weather || {}; if (w.lat == null) return;
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${w.lat}&longitude=${w.lon}&current=temperature_2m,weather_code,is_day&timezone=auto`);
    const j = await r.json();
    state.weather = { temp: Math.round(j.current.temperature_2m), code: j.current.weather_code, day: !!j.current.is_day }; push();
  } catch (e) { log('weather:', e.message); }
}
pollWeather(); setInterval(pollWeather, 10 * 60 * 1000);

// ---------------------------------------------------------------- the monitor browser
// Each kind of screen gets its own browser window, so it can have its own size and identity:
//  main:    the launcher and normal sites
//  youtube: youtube's tv version (big, made for a remote)
//  netflix: netflix drawn 1.6x bigger so it reads from bed
// youtube only serves its tv version to tvs and consoles, so the youtube window says it is one.
// if youtube rejects one identity, the hub tries the next and remembers the one that worked.
const TV_UAS = [
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.0 Safari/537.36 Cobalt/21.lts.2.289852-gold (unlike Gecko) v8/8.8.278.8-jit gles Starboard/12, Samsung_TV_2021/1.0 (Samsung, QN90A, Wired)',
  'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36',
  'Mozilla/5.0 (Nintendo Switch; WifiWebAuthApplet) AppleWebKit/609.4 (KHTML, like Gecko) NF/6.0.2.21.3 NintendoBrowser/5.1.0.22474',
  'Mozilla/5.0 (PS4; Leanback Shell) Gecko/20100101 Firefox/65.0 LeanbackShell/01.00.01.75 Sony PS4/ (PS4, , no, CH)',
  'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 76.0.3809.146/6.0 TV Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/48.0.2564.82 Safari/537.36 Edge/20.02',
  'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager',
];
const UA_FILE = path.join(DATA, 'youtube-ua4.json');
let uaIndex = readJSON(UA_FILE, { i: 0 }).i % TV_UAS.length;
const SIZE_FILE = path.join(DATA, 'sizes.json');
const sizes = readJSON(SIZE_FILE, {});
state.tvSize = Math.max(1.5, Math.min(3.5, sizes.netflix || 2.5));
const sizeOf = name => Math.max(1.5, Math.min(3.5, sizes[name] || (name === 'netflix' ? 2.5 : 1)));
const PROFILES = {
  main: { port: 9333, dir: 'browser', args: () => [] },
  youtube: { port: 9334, dir: 'browser-youtube', args: () => [] },
  netflix: { port: 9335, dir: 'browser-netflix', args: () => [`--force-device-scale-factor=${sizeOf('netflix')}`] },
};
const BIG = { youtube: 'https://www.youtube.com/tv', netflix: 'https://www.netflix.com/browse' };
function profileFor(app) {
  if (config.bigScreen === false) return 'main';
  return BIG[app.name] ? app.name : 'main';
}
function findBrowser() {
  if (config.browser && config.browser !== 'auto') return config.browser;
  const c = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  ];
  return c.find(p => fs.existsSync(p));
}
async function cdpTargets(port = PROFILES.main.port) {
  const r = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(800) });
  return (await r.json()).filter(t => t.type === 'page');
}
function cdpRun(wsUrl, calls) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl); let id = 0, done = 0; const out = [];
    const timer = setTimeout(() => { try { ws.close(); } catch {} rej(new Error('browser timeout')); }, 4000);
    ws.onopen = () => calls.forEach(([method, params]) => ws.send(JSON.stringify({ id: ++id, method, params: params || {} })));
    ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id) { out[m.id - 1] = m.result; if (++done === calls.length) { clearTimeout(timer); ws.close(); res(out); } } };
    ws.onerror = () => { clearTimeout(timer); rej(new Error('browser connection')); };
  });
}
async function launchBrowser(profile, url) {
  const exe = findBrowser(); if (!exe) { log('no Edge or Chrome found'); return; }
  const p = PROFILES[profile];
  spawn(exe, [
    `--app=${url}`, '--start-fullscreen', `--remote-debugging-port=${p.port}`,
    `--user-data-dir=${path.join(DATA, p.dir)}`, '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required', ...p.args(),
  ], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 250)); try { if ((await cdpTargets(p.port)).length) return; } catch {} }
}
async function closeProfile(profile) {
  try {
    const v = await (await fetch(`http://127.0.0.1:${PROFILES[profile].port}/json/version`, { signal: AbortSignal.timeout(600) })).json();
    await cdpRun(v.webSocketDebuggerUrl, [['Browser.close']]).catch(() => {});
  } catch {}
}
// send a key straight to the page in the monitor browser, so it works whichever window has focus
async function pageKey(key, code, vk) {
  try {
    const t = (await cdpTargets(PROFILES[activeProfile].port))[0]; if (!t) return false;
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await cdpRun(t.webSocketDebuggerUrl, [['Input.dispatchKeyEvent', { type: 'keyDown', text: key, ...base }], ['Input.dispatchKeyEvent', { type: 'keyUp', ...base }]]);
    return true;
  } catch { return false; }
}
// make the whole browser window full screen, so the taskbar is hidden
async function windowFullscreen(profile) {
  try {
    const port = PROFILES[profile].port;
    const t = (await cdpTargets(port))[0]; if (!t) return;
    const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(800) })).json();
    const r = await cdpRun(v.webSocketDebuggerUrl, [['Browser.getWindowForTarget', { targetId: t.id }]]);
    await cdpRun(v.webSocketDebuggerUrl, [['Browser.setWindowBounds', { windowId: r[0].windowId, bounds: { windowState: 'fullscreen' } }]]);
  } catch {}
}
const tvUa = () => config.youtubeUserAgent || TV_UAS[uaIndex];
// like the "youtube tv" browser extensions: only the request for youtube.com/tv says it is a tv.
// the page itself still sees the real browser, so its scripts do not choke on a fake tizen or console.
let ytWs = null;
async function ytAttach() {
  let targets; try { targets = await cdpTargets(PROFILES.youtube.port); } catch { return false; }
  if (!targets.length) return false;
  if (ytWs) { try { ytWs.close(); } catch {} ytWs = null; }
  return new Promise(res => {
    const ws = new WebSocket(targets[0].webSocketDebuggerUrl); let id = 0;
    const call = (method, params) => { try { ws.send(JSON.stringify({ id: ++id, method, params: params || {} })); } catch {} };
    const timer = setTimeout(() => res(false), 3000);
    ws.onopen = () => { ytWs = ws; call('Fetch.enable', { patterns: [{ urlPattern: '*://*.youtube.com/tv*', resourceType: 'Document' }] }); clearTimeout(timer); res(true); };
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.method !== 'Fetch.requestPaused') return;
      const headers = Object.entries(m.params.request.headers || {}).filter(([k]) => !/^(user-agent|sec-ch-ua.*)$/i.test(k)).map(([name, value]) => ({ name, value }));
      headers.push({ name: 'User-Agent', value: tvUa() });
      call('Fetch.continueRequest', { requestId: m.params.requestId, headers });
    };
    ws.onclose = () => { if (ytWs === ws) ytWs = null; };
    ws.onerror = () => { clearTimeout(timer); res(false); };
  });
}
async function ytGo() {
  const t = (await cdpTargets(PROFILES.youtube.port).catch(() => []))[0];
  if (!t) return;
  if (!ytWs) await ytAttach();
  await cdpRun(t.webSocketDebuggerUrl, [['Page.navigate', { url: BIG.youtube }], ['Page.bringToFront']]).catch(e => log(e.message));
}
let activeProfile = 'main';
async function showOnMonitor(url, profile = 'main') {
  winCmd('wake');
  // close the big-screen windows we're not using, so only one thing is on the monitor
  for (const name of Object.keys(PROFILES)) if (name !== 'main' && name !== profile) closeProfile(name);
  activeProfile = profile;
  const port = PROFILES[profile].port;
  let targets = [];
  try { targets = await cdpTargets(port); } catch {}
  if (profile === 'youtube') {
    // open blank first so the tv identity is in place before the first request
    if (!targets.length) { ytWs = null; await launchBrowser('youtube', 'about:blank'); }
    await ytAttach(); await ytGo();
    winCmd('focus youtube');
    setTimeout(() => windowFullscreen('youtube'), 1500);
    if (!config.youtubeUserAgent) checkYoutubeTv(0);
    return;
  }
  if (!targets.length) {
    await launchBrowser(profile, url);
    targets = await cdpTargets(port).catch(() => []);
    if (targets.length) await cdpRun(targets[0].webSocketDebuggerUrl, [['Page.bringToFront']]).catch(() => {});
  } else {
    for (const x of targets.slice(1)) fetch(`http://127.0.0.1:${port}/json/close/${x.id}`).catch(() => {});
    await cdpRun(targets[0].webSocketDebuggerUrl, [['Page.navigate', { url }], ['Page.bringToFront']]).catch(e => log(e.message));
  }
  winCmd('focus ' + profile);
  setTimeout(() => windowFullscreen(profile), 1500);
}
// is youtube really showing its tv version? check the address and look for the desktop site's markers
async function ytLooksRight() {
  try {
    const t = (await cdpTargets(PROFILES.youtube.port))[0]; if (!t) return null;
    const r = await cdpRun(t.webSocketDebuggerUrl, [['Runtime.evaluate', { expression: "location.href + '|' + !!document.querySelector('ytd-app')", returnByValue: true }]]);
    const [href, desktop] = String(r[0].result.value).split('|');
    return { href, ok: /youtube\.com\/tv/.test(href) && desktop !== 'true' };
  } catch { return null; }
}
async function checkYoutubeTv(tries) {
  const mine = ++ytCheck;
  for (const wait of [5000, 6000, 8000]) {
    await new Promise(r => setTimeout(r, wait));
    if (mine !== ytCheck || activeProfile !== 'youtube') return;
    const v = await ytLooksRight();
    if (!v) return;
    if (!v.ok) {
      log('youtube is showing', v.href.slice(0, 60), 'with identity', uaIndex + 1);
      if (tries >= TV_UAS.length - 1) { log('youtube would not show its tv version with any identity'); return; }
      uaIndex = (uaIndex + 1) % TV_UAS.length;
      await ytGo();
      return checkYoutubeTv(tries + 1);
    }
  }
  writeJSON(UA_FILE, { i: uaIndex });
  log('youtube tv version is showing, identity', uaIndex + 1);
}
let ytCheck = 0, ytBounced = 0;
// signing in sends the browser to the normal youtube home page. whenever youtube is open and
// lands anywhere on youtube.com outside /tv, take it back to the tv version (signed in this time)
setInterval(async () => {
  if (activeProfile !== 'youtube' || Date.now() - ytBounced < 8000) return;
  try {
    const t = (await cdpTargets(PROFILES.youtube.port))[0];
    if (t && /^https?:\/\/([a-z]+\.)?youtube\.com\//.test(t.url) && !/youtube\.com\/tv/.test(t.url)) { ytBounced = Date.now(); log('youtube left the tv version, going back'); await ytGo(); }
  } catch {}
}, 3000);
const CURSOR = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><path d="M5 3 L5 31 L12 25 L17 36 L22 34 L17 23 L27 23 Z" fill="#f1e6d3" stroke="#2a1b10" stroke-width="2.4" stroke-linejoin="round"/></svg>');
const BIG_STYLE = `(()=>{if(document.getElementById('room-big'))return;const s=document.createElement('style');s.id='room-big';s.textContent='html{scrollbar-width:none}::-webkit-scrollbar{display:none}*{cursor:url("data:image/svg+xml,${CURSOR}") 5 3,auto!important}';(document.head||document.documentElement).appendChild(s)})()`;
setInterval(() => { if (activeProfile === 'netflix') browserEval(BIG_STYLE); }, 4000);
async function setSize(delta) {
  if (activeProfile !== 'netflix') return;
  const next = Math.max(1.5, Math.min(3.5, Math.round((sizeOf('netflix') + delta) * 2) / 2));
  if (next === sizeOf('netflix')) return;
  sizes.netflix = next; writeJSON(SIZE_FILE, sizes); state.tvSize = next; push();
  log('netflix text size', next);
  await closeProfile('netflix');
  await new Promise(r => setTimeout(r, 1200));
  await launchBrowser('netflix', BIG.netflix);
  winCmd('focus netflix');
}
async function browserEval(expr) {
  try { const t = (await cdpTargets(PROFILES[activeProfile].port))[0]; if (t) await cdpRun(t.webSocketDebuggerUrl, [['Runtime.evaluate', { expression: expr }]]); } catch {}
}
const TV_URL = `http://127.0.0.1:${PORT}/tv`;
function openApp(name) {
  const app = state.apps.find(a => a.name === name) || (/^https?:\/\//.test(name) ? { name: new URL(name).hostname.replace(/^www\./, ''), url: name } : null);
  if (!app) return;
  const profile = profileFor(app);
  state.tv = 'app'; state.tvApp = app.name; state.remoteMode = profile === 'youtube' ? 'arrows' : 'mouse'; touchTv();
  state.recents = [{ name: app.name, url: app.url, at: Date.now() }, ...state.recents.filter(r => r.url !== app.url)].slice(0, 8);
  writeJSON(path.join(DATA, 'recents.json'), state.recents);
  push();
  showOnMonitor(profile === 'main' ? app.url : BIG[profile], profile);
}
function goHome() { state.tv = 'home'; state.tvApp = null; state.remoteMode = 'mouse'; touchTv(); push(); showOnMonitor(TV_URL, 'main'); }
let tvIdleTimer = null;
function touchTv() {
  clearTimeout(tvIdleTimer);
  if (state.tv === 'idle') { state.tv = 'home'; push(); }
  tvIdleTimer = setTimeout(() => { if (state.tv === 'home') { state.tv = 'idle'; push(); } }, 3 * 60 * 1000);
}

// ---------------------------------------------------------------- commands from the app
function handle(m, ws) {
  switch (m.t) {
    case 'light': return setLight(m.id, !!m.on);
    case 'bright': return setBrightness(Math.max(0, Math.min(100, m.v | 0)));
    case 'play': return spCommand(() => spApi('/me/player/play', { method: 'PUT' }));
    case 'pause': return spCommand(() => spApi('/me/player/pause', { method: 'PUT' }));
    case 'next': return spCommand(() => spApi('/me/player/next', { method: 'POST' }));
    case 'prev': return spCommand(() => spApi('/me/player/previous', { method: 'POST' }));
    case 'vol': return spVolume(Math.max(0, Math.min(100, m.v | 0)));
    case 'device': return spCommand(() => spApi('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [m.id], play: true }) }).then(() => { lastDevices = 0; }));
    case 'devices': if (Date.now() - lastDevices < 10000) return; lastDevices = Date.now(); return spCommand(pollDevices);
    case 'pcvol': state.pcVolume = m.v; push(); return winCmd('vol ' + (Math.max(0, Math.min(100, m.v)) / 100).toFixed(2));
    case 'launch': return openApp(m.app);
    case 'home': return goHome();
    case 'browser-back': if (activeProfile === 'youtube') { winCmd('key 27'); return; } return browserEval('history.length>1?history.back():0');
    case 'size': touchTv(); return setSize(m.d > 0 ? 0.5 : -0.5);
    case 'fullscreen': pageKey('f', 'KeyF', 70).then(ok => { if (!ok) winCmd('key 70'); }); return; // the f key: full screen on netflix and youtube
    case 'move': touchTv(); return winCmd(`move ${Math.round(m.dx)} ${Math.round(m.dy)}`);
    case 'click': touchTv(); return winCmd('click ' + (m.b === 'r' ? 'r' : 'l'));
    case 'scroll': return winCmd(`scroll ${Math.round(m.dy)} ${Math.round(m.dx || 0)}`);
    case 'text': touchTv(); return winCmd('text ' + Buffer.from(String(m.s), 'utf8').toString('base64'));
    case 'key': touchTv(); if (KEYS[m.k]) winCmd('key ' + KEYS[m.k]); return;
    case 'wake': return winCmd('wake');
    case 'bedside': Object.assign(state.bedside, m.v); writeJSON(path.join(DATA, 'bedside.json'), state.bedside); return push();
    case 'tv-touch': return touchTv();
  }
}

// ---------------------------------------------------------------- web server
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const ROUTES = { '/': 'index.html', '/tv': 'tv.html', '/lyrics': 'lyrics.html' };
function send(res, code, body, type) { res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' }); res.end(body); }
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }); return res.end(); }
  if (u.pathname === '/api/state') return send(res, 200, JSON.stringify(state), TYPES['.json']);
  if (u.pathname === '/api/art') {
    const src = u.searchParams.get('u') || '';
    if (!/^https:\/\/i\.scdn\.co\//.test(src)) return send(res, 400, 'bad');
    try { const r = await fetch(src); res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=86400' }); return res.end(Buffer.from(await r.arrayBuffer())); }
    catch { return send(res, 502, 'art'); }
  }
  if (u.pathname === '/api/sp/player') { // the lyrics page reads the hub's copy instead of asking spotify itself
    if (!spRaw) return send(res, 204, '');
    const d = Object.assign({}, spRaw);
    if (d.is_playing && d.progress_ms != null) d.progress_ms += Date.now() - spRawAt;
    return send(res, 200, JSON.stringify(d), TYPES['.json']);
  }
  if (u.pathname === '/api/sp/token') { // for the bedside lyrics page
    try { return send(res, 200, JSON.stringify({ token: await spToken() }), TYPES['.json']); } catch (e) { return send(res, 503, JSON.stringify({ error: e.message }), TYPES['.json']); }
  }
  if (u.pathname === '/spotify/login') {
    if (!SP.clientId) return send(res, 500, 'add spotify.clientId to hub/config.json');
    spVerifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(spVerifier).digest());
    res.writeHead(302, { Location: 'https://accounts.spotify.com/authorize?' + new URLSearchParams({ client_id: SP.clientId, response_type: 'code', redirect_uri: REDIRECT, code_challenge_method: 'S256', code_challenge: challenge, scope: 'user-read-playback-state user-modify-playback-state user-read-currently-playing' }) });
    return res.end();
  }
  if (u.pathname === '/spotify/callback') {
    const code = u.searchParams.get('code');
    if (!code || !spVerifier) return send(res, 400, 'start again at /spotify/login');
    const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: SP.clientId, code_verifier: spVerifier }) });
    const j = await r.json();
    if (!r.ok) return send(res, 400, 'spotify said: ' + JSON.stringify(j));
    sp = { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + j.expires_in * 1000 };
    writeJSON(SP_FILE, sp); state.spotify = 'ok'; pollSpotify();
    return send(res, 200, '<body style="font:20px sans-serif;background:#180f0d;color:#f6e8d4;display:grid;place-items:center;height:90vh">spotify is linked. you can close this.</body>', TYPES['.html']);
  }
  // static files from /web
  let p = ROUTES[u.pathname] || decodeURIComponent(u.pathname.slice(1));
  const file = path.join(WEB, path.normalize(p));
  if (!file.startsWith(WEB)) return send(res, 403, 'no');
  fs.readFile(file, (err, buf) => err ? send(res, 404, 'not found') : send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream'));
});
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', ws => {
  clients.add(ws);
  ws.send(JSON.stringify({ t: 'state', s: state }));
  ws.on('message', d => { try { handle(JSON.parse(d), ws); } catch (e) { log('bad message', e.message); } });
  ws.on('close', () => clients.delete(ws));
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  log(`room hub running`);
  ips.forEach(ip => log(`  app:     http://${ip}:${PORT}`));
  log(`  monitor: ${TV_URL}`);
  ips.forEach(ip => log(`  lyrics:  http://${ip}:${PORT}/lyrics  (for the bedside iPad)`));
  if (!sp) log(`spotify: on this PC open http://127.0.0.1:${PORT}/spotify/login`);
  startWin();
  connectHA();
  touchTv();
  if (config.openMonitorOnStart !== false) setTimeout(() => showOnMonitor(TV_URL).catch(() => {}), 1500);
});
