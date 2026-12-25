// Wingsuit: talk to your PC and watch it do things, live.
//   main.js     runs the session and the steps (this file)
//   live.js     the connection to Gemini Live
//   native.js   mouse, keyboard, and "what is under the pointer"
//   pc.js       knows the folders, files and programs on this PC
//   music.js    plays, pauses and checks what is playing
//   gate.js     decides which steps need a human click first
//   bar.html    the little bar: microphone, speaker, screen capture, buttons
//   overlay.html  marks drawn on top of the screen
//   setup.html  first-run page for the key
const { app, BrowserWindow, ipcMain, screen, session, desktopCapturer, globalShortcut, safeStorage, shell, Tray, Menu } = require('electron');
const { fork } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Live } = require('./live');
const { check, safeApp, safeUrl } = require('./gate');
const { PC } = require('./pc');
const { Music } = require('./music');

const TEST = !app.isPackaged && process.env.WINGSUIT_TEST === '1';
const SHORTCUT = 'Control+Shift+Space';
const IDLE_MS = 8 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const file = (n) => path.join(__dirname, n);

if (TEST) app.setPath('userData', process.env.WINGSUIT_TEST_DATA);
if (!app.requestSingleInstanceLock()) app.quit();
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// Take everything the speakers play (Spotify, YouTube…) out of the microphone, not just our own voice.
app.commandLine.appendSwitch('enable-features', 'SystemLoopbackAsAecReference:forced_on/true');

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const defaults = { model: 'gemini-3.8-live', voice: 'Puck', key: '' };
function loadSettings() {
  try {
    const s = { ...defaults, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
    s.key = s.key ? (s.sealed ? safeStorage.decryptString(Buffer.from(s.key, 'base64')) : s.key) : '';
    return s;
  } catch { return { ...defaults }; }
}
function saveSettings(s) {
  const sealed = safeStorage.isEncryptionAvailable();
  const key = s.key && sealed ? safeStorage.encryptString(s.key).toString('base64') : s.key;
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify({ model: s.model, voice: s.voice, key, sealed }));
}
let settings;

// ---------- the two helper processes ----------
class Helper {
  constructor(role, onEvent) { this.role = role; this.onEvent = onEvent; this.n = 0; this.waiting = new Map(); this.start(); }
  start() {
    const script = TEST ? process.env.WINGSUIT_TEST_NATIVE : file('native.js');
    this.p = fork(script, [this.role], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const p = this.p;
    this.born = Date.now();
    p.on('message', (m) => {
      if (m.event) return this.onEvent?.(m.event);
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      m.ok ? w.resolve(m.value) : w.reject(new Error(m.error));
    });
    p.on('error', () => {});
    p.on('exit', () => {
      if (p !== this.p) return;
      for (const w of this.waiting.values()) w.reject(new Error('The mouse and keyboard helper stopped.'));
      this.waiting.clear();
      if (!quitting) setTimeout(() => this.start(), Date.now() - this.born < 2000 ? 3000 : 200);
    });
  }
  call(op, args) {
    return new Promise((resolve, reject) => {
      const id = ++this.n;
      this.waiting.set(id, { resolve, reject });
      try { this.p.send({ id, op, args }, (e) => { if (e) { this.waiting.delete(id); reject(e); } }); } catch (e) { this.waiting.delete(id); reject(e); }
    });
  }
}
let quitting = false;
let hands, eyes;

// Close means gone: stop the session, end the helpers, and leave right away.
// Nothing is allowed to hold this up, so it doesn't wait for windows to agree.
function quit() {
  if (quitting) return;
  quitting = true;
  try { live?.end(); } catch {}
  for (const h of [hands, eyes]) try { h.p.kill(); } catch {}
  try { tray?.destroy(); } catch {}
  app.exit(0);
}

// Ask what is on screen at a point, but never wait long: a frozen app must not freeze us.
async function look(op, args) {
  const late = Symbol('late');
  const r = await Promise.race([eyes.call(op, args).catch(() => late), sleep(700).then(() => late)]);
  if (r !== late) { look.misses = 0; return { value: r, failed: r === null }; }
  if ((look.misses = (look.misses || 0) + 1) >= 3) { look.misses = 0; try { eyes.p.kill(); } catch {} }
  return { value: null, failed: true };
}

// ---------- windows ----------
let bar, overlay, setup, tray;
const showBar = () => { if (alive(bar)) { placeBar(); bar.showInactive(); } };
function makeTray() {
  tray = new Tray(file('tray.png'));
  tray.setToolTip('Wingsuit');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Wingsuit', click: showBar },
    { label: 'Settings', click: () => openSetup() },
    { type: 'separator' },
    { label: 'Quit Wingsuit', click: quit },
  ]));
  tray.on('click', showBar);
}
const page = (win, name) => win.loadFile(file(name));
const prefs = { preload: file('preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' };
const lockDown = (win) => {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
};

let barAt = 'bottom';
let barSize = { width: 520, height: 76 };
function placeBar() {
  const { workArea: a } = screen.getPrimaryDisplay();
  const { width, height } = barSize;
  bar.setBounds({ x: Math.round(a.x + (a.width - width) / 2), y: barAt === 'bottom' ? a.y + a.height - height - 14 : a.y + 14, width, height });
}
function makeWindows() {
  const common = { frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, skipTaskbar: true, hasShadow: false, show: false, backgroundColor: '#00000000' };
  const d = screen.getPrimaryDisplay();
  overlay = new BrowserWindow({ ...common, ...d.bounds, focusable: false, webPreferences: prefs });
  overlay.setIgnoreMouseEvents(true);
  bar = new BrowserWindow({ ...common, ...barSize, focusable: false, title: 'Wingsuit', webPreferences: prefs });
  for (const w of [overlay, bar]) {
    w.setAlwaysOnTop(true, 'screen-saver');
    if (!TEST) w.setContentProtection(true); // keeps our own windows out of what the AI sees
    lockDown(w);
  }
  page(overlay, 'overlay.html');
  page(bar, 'bar.html');
  bar.once('ready-to-show', () => { placeBar(); if (settings.key) bar.showInactive(); });
  bar.on('closed', quit);
  screen.on('display-metrics-changed', () => { overlay.setBounds(screen.getPrimaryDisplay().bounds); placeBar(); });
}
function openSetup(note) {
  if (setup) { setup.focus(); if (note) setup.webContents.send('note', note); return; }
  bar.hide(); // it floats above everything, so get it off the page
  const room = screen.getPrimaryDisplay().workArea.height - 44;
  setup = new BrowserWindow({ width: 576, height: Math.min(700, room), useContentSize: true, resizable: false, maximizable: false, autoHideMenuBar: true, backgroundColor: '#F3F1EA', title: 'Wingsuit', webPreferences: prefs });
  setup.removeMenu();
  lockDown(setup);
  page(setup, 'setup.html');
  setup.webContents.once('did-finish-load', () => note && setup?.webContents.send('note', note));
  setup.on('closed', () => { setup = null; if (quitting) return; if (!settings.key) quit(); else showBar(); });
}
const alive = (w) => w && !w.isDestroyed();
const ui = (type, data = {}) => alive(bar) && bar.webContents.send('ui', { type, ...data });
const draw = (type, data = {}) => alive(overlay) && overlay.webContents.send('draw', { type, ...data });

// ---------- this PC ----------
let pc;
function learnPC() {
  const folders = {};
  // Windows knows the real places, even when OneDrive has moved them.
  for (const [label, key] of [['Downloads', 'downloads'], ['Desktop', 'desktop'], ['Documents', 'documents'], ['Pictures', 'pictures'], ['Videos', 'videos'], ['Music', 'music'], ['Home', 'home']])
    try { let p = app.getPath(key); if (key !== 'home' && p === app.getPath('home')) p = path.join(p, label); if (fs.existsSync(p)) folders[label] = p; } catch {}
  for (const v of ['OneDriveConsumer', 'OneDriveCommercial', 'OneDrive']) {
    const p = process.env[v];
    if (p && fs.existsSync(p) && !Object.values(folders).includes(p)) folders[v === 'OneDriveCommercial' ? 'OneDrive for school or work' : 'OneDrive'] = p;
  }
  const menus = [process.env.APPDATA, process.env.ProgramData].filter(Boolean).map((d) => path.join(d, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  pc = new PC({ folders, startMenus: menus });
}
const aboutPC = () => `Folders you can open by name: ${Object.keys(pc.folders).join(', ')}.`;

// Opening something directly, instead of clicking to it.
async function openPath(p) {
  if (TEST) { console.log('OPENPATH', p); return; }
  const err = await shell.openPath(p);
  if (err) throw new Error('Windows could not open it: ' + err);
}
async function openItem(a, me) {
  const it = pc.place(a.item);
  if (!it) return { error: `Nothing called "${a.item}". Use find_files first, then pass the id it gives you.` };
  const name = pc.nice(it.path);
  if (a.show_in_folder && !it.dir) { if (TEST) console.log('SHOW', it.path); else shell.showItemInFolder(it.path); }
  else {
    if (!it.dir && pc.runs(it.path)) {
      const yes = await ask({ reason: `Run “${path.basename(it.path)}”`, where: pc.nice(path.dirname(it.path)), detail: '' });
      if (me.stopped) return { result: me.stopped };
      if (!yes) return { error: 'The user said no to running that. Ask what they want instead.' };
    }
    await openPath(it.path);
  }
  await sleep(900);
  await frame(true);
  return { result: 'Opened ' + name };
}
async function windowsTool(a) {
  const list = (await hands.call('windows')).filter((w) => w.pid !== process.pid);
  const show = list.map((w) => ({ title: w.title.slice(0, 120), program: w.process.replace(/\.exe$/, ''), ...(w.minimized ? { minimized: true } : {}) }));
  if (!a.switch_to) return { front_to_back: show };
  const words = String(a.switch_to).toLowerCase().split(/\s+/).filter(Boolean);
  const hit = list.find((w) => words.every((x) => `${w.title} ${w.process}`.toLowerCase().includes(x)));
  if (!hit) return { error: `No open window matches "${a.switch_to}".`, front_to_back: show };
  const ok = await hands.call('front', { hwnd: hit.hwnd });
  await sleep(250);
  await frame(true);
  return ok ? { result: 'Now in front: ' + hit.title } : { error: 'Windows would not bring it forward. Click its icon on the taskbar.' };
}

let music;
let musicUntil = 0; // for a while after music comes up, every action also reports what is playing
const SETTINGS = { home: '', wifi: 'network-wifi', bluetooth: 'bluetooth', display: 'display', 'night light': 'nightlight', sound: 'sound', wallpaper: 'personalization-background', colors: 'colors', taskbar: 'taskbar', battery: 'batterysaver', storage: 'storagesense', updates: 'windowsupdate', apps: 'appsfeatures', 'startup apps': 'startupapps', 'default apps': 'defaultapps', notifications: 'notifications', mouse: 'mousetouchpad', touchpad: 'devices-touchpad', keyboard: 'easeofaccess-keyboard', printers: 'printers', time: 'dateandtime', language: 'regionlanguage', accessibility: 'easeofaccess-display', 'microphone privacy': 'privacy-microphone', 'camera privacy': 'privacy-webcam', about: 'about' };

async function musicTool(a) {
  musicUntil = Date.now() + 120000;
  if (a.action === 'search') {
    const q = String(a.query || '').trim().slice(0, 120);
    if (!q) return { error: 'Say what to search for.' };
    const hasApp = TEST || !!app.getApplicationNameForProtocol('spotify:');
    const url = hasApp ? 'spotify:search:' + encodeURIComponent(q) : 'https://open.spotify.com/search/' + encodeURIComponent(q);
    if (TEST) console.log('OPEN', url); else await shell.openExternal(url);
    await sleep(hasApp ? 2200 : 3500);
    await frame(true);
    return { result: `Spotify${hasApp ? '' : ' (website)'} is showing results for "${q}". NOTHING HAS STARTED YET. Click play on the result whose title and artist match, then use music status.`, ...music.report(await music.now()) };
  }
  if (!['status', 'pause', 'play', 'next', 'previous'].includes(a.action)) return { error: 'Unknown music action.' };
  const r = await music.do(a.action);
  if (a.action !== 'status') await frame(true);
  return r;
}

async function controlTool(a, me) {
  const act = a.action;
  if (act === 'volume' || act === 'mute' || act === 'unmute') {
    const r = await Promise.race([eyes.call('volume', { level: a.level, change: a.change, ...(act === 'volume' ? {} : { mute: act === 'mute' }) }), sleep(2500).then(() => null)]);
    return r || { error: 'Windows did not answer. Try the volume keys instead.' };
  }
  if (act === 'open_settings') {
    const page = SETTINGS[a.page || 'home'];
    if (page === undefined) return { error: 'No settings page called ' + a.page };
    if (TEST) console.log('OPEN ms-settings:' + page); else await shell.openExternal('ms-settings:' + page);
    await sleep(1500); await frame(true);
    return { result: `Asked Windows to open ${a.page || 'home'} settings. Check the newest frame.` };
  }
  if (act === 'show_desktop') { await hands.call('begin'); await hands.call('key', { combo: 'win+d' }); await sleep(600); await frame(true); return { result: 'Pressed Win+D. Check the newest frame.' }; }
  if (act === 'battery_and_storage') {
    const disks = [];
    for (const d of ['C:\\', 'D:\\']) try { const s = await fs.promises.statfs(d); disks.push({ drive: d[0], free_gb: Math.round(s.bavail * s.bsize / 1e9), total_gb: Math.round(s.blocks * s.bsize / 1e9) }); } catch {}
    return { battery: (await hands.call('battery').catch(() => null)) || 'no battery', disks };
  }
  const what = { minimize: 'minimize', maximize: 'maximize', restore: 'restore', close_window: 'close' }[act];
  if (!what) return { error: 'Unknown action.' };
  const front = await hands.call('foreground');
  if (front.pid === process.pid) return { error: 'That is Wingsuit’s own window. Leave it to the user.' };
  if (what === 'close') {
    const yes = await ask({ reason: `Close “${front.title.slice(0, 60)}”`, where: '', detail: '' });
    if (me.stopped) return { result: me.stopped };
    if (!yes) return { error: 'The user said no to closing it.' };
    if ((await hands.call('foreground')).hwnd !== front.hwnd) return { error: 'A different window is in front now, so nothing was closed. Look again.' };
  }
  const r = await hands.call('window', { what });
  await frame(true);
  if (what === 'close' && !r.gone) return { done: false, note: `"${r.window}" is still open. It may be asking about unsaved work: look, and let the user decide.` };
  return { done: true, window: r.window, now_in_front: r.front };
}

// ---------- session ----------
let live = null;
let pausedMic = false;
let lastTouch = 0;
let idleTimer;
const touch = () => { lastTouch = Date.now(); };

function start() {
  if (live) return;
  if (!settings.key) return openSetup();
  live = new Live({ key: settings.key, model: settings.model, voice: settings.voice, about: aboutPC(), url: TEST ? process.env.WINGSUIT_TEST_URL : undefined });
  const me = live;
  showBar();
  const on = (name, fn) => live.on(name, (...a) => { if (me === live) fn(...a); });
  touch();
  const d = screen.getPrimaryDisplay();
  ui('state', { state: 'connecting', screen: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) } });
  on('ready', () => {
    ui('state', { state: 'live' });
    overlay.showInactive();
    draw('frame', { on: true });
    frame(true);
  });
  on('reconnecting', () => ui('state', { state: 'connecting', again: true }));
  on('audio', (data) => { touch(); ui('audio', { data }); });
  on('interrupted', () => ui('hush'));
  on('said', (text) => ui('said', { text }));
  on('heard', (text) => {
    touch();
    ui('heard', { text });
    heard = (heard + text).slice(-60);
    clearTimeout(heardTimer);
    heardTimer = setTimeout(() => { heard = ''; }, 1500);
    if (/^\W*(stop|wait|hold on|hang on|cancel|no,? no|never ?mind)\b/i.test(heard)) { halt('The user said to stop.'); heard = ''; }
  });
  on('turn', () => ui('turn'));
  on('calls', (calls) => { touch(); for (const c of calls) queue(c); });
  on('cancel', (ids) => { for (const id of ids) cancelled.add(id); if (job && ids.includes(job.id)) halt('Cancelled.'); });
  on('goaway', async () => { for (let i = 0; i < 40 && job; i++) await sleep(200); if (me === live) live.renew(); });
  on('failed', ({ kind, message }) => { stop(message); if (kind === 'key') openSetup(message); });
  live.connect();
  clearInterval(idleTimer);
  idleTimer = setInterval(() => { if (Date.now() - lastTouch > IDLE_MS) stop('Stopped after a while with nothing to do.'); }, 5000);
}
let heard = '';
let heardTimer;

function stop(message = '') {
  halt('Session ended.');
  live?.end();
  live = null;
  clearInterval(idleTimer);
  cancelled.clear();
  draw('frame', { on: false });
  draw('clear');
  overlay?.hide();
  if (barAt !== 'bottom') { barAt = 'bottom'; placeBar(); }
  ui('hush');
  ui('state', { state: 'idle', message });
}

// ---------- what the AI sees ----------
// Google takes at most one frame a second, so frames go out once a second while
// things change, and right after every action.
let lastFrame = 0;
let grabbing = Promise.resolve();
const grabs = new Map();
let grabId = 0;
function grab(opts) {
  return new Promise((resolve) => {
    const id = ++grabId;
    grabs.set(id, resolve);
    bar.webContents.send('grab', { id, ...opts });
    setTimeout(() => { if (grabs.delete(id)) resolve(null); }, 3000);
  });
}
function frame(force = false, crop = null) {
  grabbing = grabbing.then(async () => {
    if (!live?.ready) return false;
    const wait = lastFrame + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    const jpeg = await grab({ force, crop });
    if (!jpeg || !live?.ready) return false;
    live.frame(jpeg);
    lastFrame = Date.now();
    return true;
  }).catch(() => false);
  return grabbing;
}
setInterval(() => { if (live?.ready && !job && Date.now() - lastFrame > 1000) frame(Date.now() - lastFrame > 5000); }, 500);

// ---------- what the AI does ----------
let job = null; // the call running right now
let chain = Promise.resolve();
const cancelled = new Set();
let asking = null;
let lastTyped = '';

function queue(call) {
  const owner = live;
  chain = chain.then(async () => {
    if (owner !== live || cancelled.delete(call.id)) return;
    let result;
    try { result = await run(call); } catch (e) { result = { error: e.message }; }
    if (owner === live && !cancelled.delete(call.id)) live.reply(call, result);
  });
}
function halt(why) {
  if (job) { job.stopped = why; hands.call('stop').catch(() => {}); }
  asking?.(false);
}
function ask(card) {
  return new Promise((resolve) => {
    const done = (yes) => { if (asking !== done) return; asking = null; clearTimeout(t); ui('asked'); resolve(yes); };
    const t = setTimeout(() => done(false), 60000);
    asking = done;
    ui('ask', card);
  });
}

async function run(call) {
  const a = call.args || {};
  if (call.name === 'point_at') {
    const secs = Math.min(30, Math.max(2, a.seconds || 8));
    draw('marks', { marks: (a.marks || []).slice(0, 12), seconds: secs });
    return { result: 'Shown on screen for ' + secs + ' seconds.' };
  }
  if (call.name === 'look_closer') {
    const ok = await frame(true, { x: a.x, y: a.y, w: a.w, h: a.h });
    return ok ? { result: 'The newest video frame is the close-up. Later frames show the full screen again.' } : { error: 'Could not capture the screen.' };
  }
  const DO = {
    music: [{ search: 'Searching Spotify for ' + (a.query || ''), pause: 'Pausing', play: 'Playing', next: 'Next song', previous: 'Previous song', status: 'Checking what’s playing' }[a.action] || 'Music', () => musicTool(a)],
    pc_control: [({ volume: 'Volume', mute: 'Muting', unmute: 'Unmuting', open_settings: 'Opening settings', battery_and_storage: 'Checking the PC' }[a.action]) || String(a.action || '').replace(/_/g, ' '), (me) => controlTool(a, me)],
    find_files: ['Looking for ' + (a.query || a.kind || 'files'), () => pc.find(a)],
    list_folder: ['Looking in ' + (pc.place(a.folder) ? pc.nice(pc.place(a.folder).path) : a.folder), () => pc.list(a.folder)],
    open_item: ['Opening ' + (pc.place(a.item) ? path.basename(pc.place(a.item).path) : a.item), (me) => openItem(a, me)],
    open_windows: ['Checking open windows', () => windowsTool(a)],
  }[call.name];
  if (DO) {
    job = { id: call.id, stopped: null };
    const me = job;
    ui('step', { text: DO[0] });
    try { const r = await DO[1](me); return me.stopped ? { result: 'Stopped. ' + me.stopped } : r; }
    finally { if (job === me) job = null; ui('step', { text: '' }); }
  }
  if (call.name !== 'act') return { error: 'There is no tool called ' + call.name };

  const steps = (Array.isArray(a.steps) ? a.steps : []).slice(0, 25);
  if (!steps.length) return { error: 'No steps given.' };
  job = { id: call.id, stopped: null };
  const me = job;
  const done = [];
  let trouble = null;
  try {
    const { w, h } = await hands.call('size');
    await hands.call('begin');
    for (const s of steps) {
      if (me.stopped) break;
      ui('step', { text: s.why || describe(s) });
      try { done.push(await doStep(s, w, h, me)); }
      catch (e) { trouble = e.message; break; }
      if (me.stopped) break;
      await sleep(s.action === 'key' || s.action === 'type' ? 60 : 130);
    }
  } finally {
    await hands.call('end').catch(() => {});
    if (job === me) job = null;
  }
  ui('step', { text: '' });
  if (me.stopped) return { result: `Stopped after ${done.length} of ${steps.length} steps. ${me.stopped}` };
  await sleep(350); // let the screen settle, then show the AI what happened
  await frame(true);
  const playing = Date.now() < musicUntil ? music.report(await music.now()) : {};
  if (trouble) return { done, error: trouble, ...playing };
  return { done, ...playing };
}

const describe = (s) => ({ click: 'Click', double_click: 'Double-click', right_click: 'Right-click', move: 'Move the mouse', drag: 'Drag', scroll: 'Scroll', type: 'Type', key: `Press ${s.key || ''}`, open_app: `Open ${s.text || ''}`, open_url: `Go to ${s.text || ''}`, wait: 'Wait' }[s.action] || s.action);
const POINTED = new Set(['click', 'double_click', 'right_click', 'move', 'drag', 'scroll']);
const ACTS = new Set([...POINTED, 'type', 'key', 'open_app', 'open_url', 'wait']);

async function dodgeBar(x, y) {
  const spot = screen.screenToDipPoint ? screen.screenToDipPoint({ x, y }) : { x, y };
  const b = bar.getBounds();
  if (spot.x < b.x - 8 || spot.x > b.x + b.width + 8 || spot.y < b.y - 8 || spot.y > b.y + b.height + 8) return;
  barAt = barAt === 'bottom' ? 'top' : 'bottom';
  placeBar();
  await sleep(120);
}

async function context(s, x, y) {
  const window = await hands.call('foreground').catch(() => ({}));
  const ctx = { window, typed: lastTyped };
  if (POINTED.has(s.action) && s.action !== 'move' && s.action !== 'scroll') {
    const r = await look('at', { x, y });
    ctx.target = r.value; ctx.lookFailed = r.failed;
  }
  if (s.action === 'type' || s.action === 'key') ctx.focused = (await look('focused')).value;
  return ctx;
}

async function doStep(s, w, h, me) {
  if (!ACTS.has(s.action)) throw new Error('Unknown action: ' + s.action);
  if (s.action === 'wait') { const until = Date.now() + Math.min(5000, Math.max(50, s.amount || 500)); while (Date.now() < until && !me.stopped) await sleep(50); return 'waited'; }

  const px = (v, max) => { if (!Number.isFinite(v) || v < 0 || v > 1000) throw new Error('Positions must be between 0 and 1000.'); return Math.min(max - 1, Math.round((v / 1000) * max)); };
  let x, y, x2, y2;
  if (POINTED.has(s.action)) {
    x = px(s.x, w); y = px(s.y, h);
    if (s.action === 'drag') { x2 = px(s.to_x, w); y2 = px(s.to_y, h); await dodgeBar(x2, y2); }
    await dodgeBar(x, y);
  }

  const ctx = await context(s, x, y);
  if (ctx.window.pid === process.pid || ctx.target?.pid === process.pid) throw new Error('That is Wingsuit’s own window. Leave it to the user.');
  const verdict = check(s, ctx);
  if (verdict.verdict === 'refuse') throw new Error(verdict.reason);
  if (verdict.verdict === 'ask') {
    if (x !== undefined) draw('target', { x: s.x, y: s.y });
    const yes = await ask({ reason: verdict.reason, detail: (verdict.detail || '').slice(0, 600), where: ctx.window.title || '' });
    if (me.stopped) throw new Error(me.stopped);
    if (!yes) throw new Error('The user said no to this step. Ask what they want instead.');
    // The screen may have changed while the card was up. Only press what was approved.
    const now = await context(s, x, y);
    if ((now.target?.name || '') !== (ctx.target?.name || '') || now.window.hwnd !== ctx.window.hwnd) throw new Error('The screen changed while waiting for the user. Look again before continuing.');
    await hands.call('begin'); // forget the click the user made on the card
  }

  if (x !== undefined && s.action !== 'drag') { draw('pointer', { x: s.x, y: s.y }); await sleep(200); }
  const hit = ctx.target?.name ? ` on ${ctx.target.type} "${ctx.target.name.slice(0, 80)}"` : '';
  switch (s.action) {
    case 'click': case 'double_click': case 'right_click':
      draw('tap', { x: s.x, y: s.y });
      await hands.call('click', { x, y, button: s.action === 'right_click' ? 'right' : 'left', count: s.action === 'double_click' ? 2 : 1 });
      return s.action.replace('_', ' ') + hit;
    case 'move': await hands.call('move', { x, y }); return 'moved';
    case 'drag': draw('pointer', { x: s.x, y: s.y }); await sleep(200); draw('pointer', { x: s.to_x, y: s.to_y }); await hands.call('drag', { x, y, x2, y2 }); return 'dragged' + hit;
    case 'scroll': await hands.call('scroll', { x, y, direction: s.direction, amount: Math.min(20, Math.max(1, Math.round(s.amount || 3))) }); return 'scrolled ' + (s.direction || 'down');
    case 'type': {
      const text = String(s.text || '').slice(0, 5000);
      await hands.call('type', { text });
      lastTyped = text;
      return `typed ${text.length} characters${ctx.focused?.name ? ` into "${ctx.focused.name.slice(0, 60)}"` : ''}`;
    }
    case 'key': await hands.call('key', { combo: String(s.key || '') }); return 'pressed ' + s.key;
    case 'open_app': {
      if (!safeApp(s.text)) throw new Error('That is not an app name.');
      if (pc.place(s.text)?.dir) { await openPath(pc.place(s.text).path); await sleep(900); return 'opened the folder ' + s.text; }
      const { match, close } = await pc.app(s.text);
      if (match) { await openPath(match.path); await sleep(1500); return 'opened ' + match.name; }
      // Not in the Start menu's shortcuts (Store apps aren't): search for it the way a person would.
      await hands.call('key', { combo: 'win' });
      await sleep(650);
      if (me.stopped) throw new Error(me.stopped);
      await hands.call('type', { text: s.text });
      await sleep(1000);
      if (me.stopped) throw new Error(me.stopped);
      await hands.call('key', { combo: 'enter' });
      await sleep(1200);
      return `searched the Start menu for "${s.text}" and pressed enter. Check that the right thing opened.${close.length ? ' Installed apps with similar names: ' + close.join(', ') : ''}`;
    }
    case 'open_url': {
      const url = safeUrl(s.text);
      if (!url) throw new Error('Only full http or https addresses can be opened.');
      if (TEST) console.log('OPEN', url); else await shell.openExternal(url);
      await sleep(1200);
      return 'opened ' + url;
    }
  }
}

// ---------- messages from our windows ----------
const from = (win) => (e) => win() && e.sender === win().webContents;
const isBar = from(() => bar), isSetup = from(() => setup);
let cameFrom = 0;

ipcMain.on('bar', async (e, m) => {
  if (!isBar(e)) return;
  if (m.type === 'mic') { if (!pausedMic) live?.audio(m.data); }
  else if (m.type === 'grabbed') { const r = grabs.get(m.id); grabs.delete(m.id); r?.(m.data); }
  else if (m.type === 'size') { barSize = { width: Math.min(900, Math.ceil(m.width)), height: Math.min(700, Math.ceil(m.height)) }; placeBar(); }
  else if (m.type === 'toggle') live ? stop() : start();
  else if (m.type === 'mute') { pausedMic = m.on; if (m.on) live?.audioEnd(); }
  else if (m.type === 'answer') asking?.(m.yes === true);
  else if (m.type === 'trouble') stop(m.message);
  else if (m.type === 'settings') openSetup();
  else if (m.type === 'quit') quit();
  else if (m.type === 'hide') { if (!live) bar.hide(); }
  else if (m.type === 'focus') {
    // Remember which window the user was in, so typing goes back there afterwards.
    cameFrom = (await hands.call('foreground').catch(() => ({}))).hwnd || 0;
    bar.setFocusable(true); bar.focus();
  } else if (m.type === 'blur') bar.setFocusable(false);
  else if (m.type === 'text') {
    const text = String(m.text || '').trim().slice(0, 4000);
    bar.setFocusable(false);
    if (cameFrom) await hands.call('focus', { hwnd: cameFrom }).catch(() => {});
    if (!text) return;
    if (!live) start();
    for (let i = 0; i < 80 && live && !live.ready; i++) await sleep(100);
    if (!live?.ready) return;
    touch();
    halt('The user typed a new instruction.');
    ui('hush');
    live.text(text);
  }
});
ipcMain.handle('setup', (e, m) => {
  if (!isSetup(e)) return null;
  if (m.type === 'get') return { hasKey: !!settings.key, voice: settings.voice };
  if (m.type === 'getkey') { shell.openExternal('https://aistudio.google.com/apikey'); return null; }
  if (m.type === 'save') {
    const key = String(m.key || '').trim();
    if (key) settings.key = key;
    if (!settings.key) return { error: 'Paste your key first.' };
    if (/\s/.test(settings.key) || settings.key.length < 20) { settings.key = ''; return { error: 'That doesn’t look like a whole key. Copy it again from Google.' }; }
    if (/^[A-Z][a-z]+$/.test(m.voice || '')) settings.voice = m.voice;
    saveSettings(settings);
    if (live) stop();
    ui('state', { state: 'idle' });
    setup.close();
    return { ok: true };
  }
});

app.on('second-instance', () => { if (setup) setup.focus(); else showBar(); });
app.on('window-all-closed', quit);
app.on('before-quit', quit);

app.whenReady().then(() => {
  settings = loadSettings();
  learnPC();
  const mine = (wc) => wc && bar && wc === bar.webContents;
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(mine(wc) && ['media', 'display-capture'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => !!mine(wc) && ['media', 'display-capture'].includes(perm));
  session.defaultSession.setDisplayMediaRequestHandler(async (req, cb) => {
    const list = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const id = String(screen.getPrimaryDisplay().id);
    const source = list.find((s) => s.display_id === id) || list[0];
    cb(source ? { video: source } : {});
  });
  hands = new Helper('input', (event) => {
    if (event === 'esc2' && live) stop('Stopped.');
  });
  eyes = new Helper('look');
  music = new Music({ spotify: () => hands.call('spotify'), command: (hwnd, cmd) => hands.call('command', { hwnd, cmd }), ...(TEST ? { windows: async () => null } : {}) });
  makeWindows();
  makeTray();
  if (!settings.key) openSetup();
  globalShortcut.register(SHORTCUT, () => (live ? stop('Stopped.') : start()));
});
