// The "hands". Runs as its own small process so that a frozen app on the PC
// can never freeze Wingsuit. Talks to main.js with {id, op, args} messages.
//   role "input": mouse, keyboard, window focus, double-Esc watch
//   role "look":  asks Windows what is under a point (a button? a password box?)
const koffi = require('koffi');
const role = process.argv[2] || 'input';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');

const POINT = koffi.struct('POINT', { x: 'long', y: 'long' });
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int i)');
const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(intptr_t h)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr_t h, _Out_ uint16_t *s, int n)');
const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32_t *pid)');
const OpenProcess = kernel32.func('intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr_t h)');
const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, _Out_ uint16_t *s, _Inout_ uint32_t *n)');

const wide = (arr, n) => String.fromCharCode(...arr.slice(0, n));
const cursor = () => { const p = {}; GetCursorPos(p); return p; };
const size = () => ({ w: GetSystemMetrics(0), h: GetSystemMetrics(1) });

const foreground = () => about(Number(GetForegroundWindow()));
function about(h) {
  if (!h) return { hwnd: 0, title: '', process: '', pid: 0 };
  const t = new Uint16Array(512);
  const n = GetWindowTextW(h, t, 512);
  const pid = [0];
  GetWindowThreadProcessId(h, pid);
  let exe = '';
  const ph = OpenProcess(0x1000, false, pid[0]); // PROCESS_QUERY_LIMITED_INFORMATION
  if (Number(ph)) {
    const buf = new Uint16Array(1024);
    const len = [1024];
    if (QueryFullProcessImageNameW(ph, 0, buf, len)) exe = wide(buf, len[0]).split('\\').pop().toLowerCase();
    CloseHandle(ph);
  }
  return { hwnd: h, title: wide(t, n), process: exe, pid: pid[0] };
}

const ops = { size, cursor, foreground };

if (role === 'input') {
  const MOUSEINPUT = koffi.struct('MOUSEINPUT', { dx: 'long', dy: 'long', mouseData: 'int32_t', dwFlags: 'uint32_t', time: 'uint32_t', extra: 'uintptr_t' });
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', { wVk: 'uint16_t', wScan: 'uint16_t', dwFlags: 'uint32_t', time: 'uint32_t', extra: 'uintptr_t' });
  const U = koffi.union('INPUT_U', { mi: MOUSEINPUT, ki: KEYBDINPUT });
  const INPUT = koffi.struct('INPUT', { type: 'uint32_t', u: U });
  const SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t n, INPUT *in, int size)');
  const GetAsyncKeyState = user32.func('int16_t __stdcall GetAsyncKeyState(int vk)');
  const SZ = koffi.sizeof(INPUT);
  const GetTopWindow = user32.func('intptr_t __stdcall GetTopWindow(intptr_t h)');
  const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t h, uint32_t cmd)');
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t h)');
  const IsIconic = user32.func('bool __stdcall IsIconic(intptr_t h)');
  const ShowWindow = user32.func('bool __stdcall ShowWindow(intptr_t h, int cmd)');
  const PostMessageW = user32.func('bool __stdcall PostMessageW(intptr_t h, uint32_t msg, intptr_t w, intptr_t l)');
  koffi.struct('POWER', { ac: 'uint8_t', flag: 'uint8_t', percent: 'uint8_t', saver: 'uint8_t', left: 'uint32_t', full: 'uint32_t' });
  const GetSystemPowerStatus = kernel32.func('bool __stdcall GetSystemPowerStatus(_Out_ POWER *p)');
  const DwmGetWindowAttribute = koffi.load('dwmapi.dll').func('int32_t __stdcall DwmGetWindowAttribute(intptr_t h, uint32_t attr, _Out_ uint32_t *v, uint32_t size)');

  const send = (list) => {
    if (SendInput(list.length, list, SZ) !== list.length) throw new Error('Windows blocked the input. The app on screen may be running as administrator.');
  };
  const mouse = (dwFlags, dx = 0, dy = 0, mouseData = 0) => ({ type: 0, u: { mi: { dx, dy, mouseData, dwFlags, time: 0, extra: 0 } } });
  const kb = (wVk, wScan, dwFlags) => ({ type: 1, u: { ki: { wVk, wScan, dwFlags, time: 0, extra: 0 } } });

  // Wingsuit has its own pointer, drawn on the overlay. Windows only has one real
  // one, so for a click we borrow it for a blink and put it straight back.
  let stopping = false;
  let ownEscUntil = 0, ownClickUntil = 0;
  let userClicked = false; // the user clicked something since our last click
  let home = null; // where the user's pointer was, while we are hovering
  const guard = () => { if (stopping) throw new Error('STOPPED'); };
  const abs = (x, y) => { const { w, h } = size(); return mouse(0x8001, Math.round((x * 65535) / Math.max(1, w - 1)), Math.round((y * 65535) / Math.max(1, h - 1))); };
  const place = (x, y) => send([abs(x, y)]);
  const held = () => ((GetAsyncKeyState(1) | GetAsyncKeyState(2)) & 0x8000) !== 0;

  async function borrow(x, y, work) {
    guard();
    // Never grab the mouse while the user is holding a button down.
    for (let i = 0; i < 80 && Date.now() > ownClickUntil && held(); i++) { await sleep(25); guard(); }
    const back = home || cursor();
    home = null;
    ownClickUntil = Date.now() + 60000;
    place(x, y);
    try { await sleep(55); await work(); await sleep(35); }
    finally { place(back.x, back.y); ownClickUntil = Date.now() + 80; userClicked = false; }
  }
  const BTN = { left: [0x2, 0x4], right: [0x8, 0x10], middle: [0x20, 0x40] };

  const VK = {
    enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, del: 0x2e, insert: 0x2d,
    home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, up: 0x26, down: 0x28, left: 0x25, right: 0x27,
    ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, windows: 0x5b, meta: 0x5b, super: 0x5b,
    printscreen: 0x2c, capslock: 0x14, volumeup: 0xaf, volumedown: 0xae, volumemute: 0xad, mute: 0xad, playpause: 0xb3, nexttrack: 0xb0, prevtrack: 0xb1,
    '-': 0xbd, minus: 0xbd, '=': 0xbb, '+': 0xbb, plus: 0xbb, ',': 0xbc, '.': 0xbe, '/': 0xbf, ';': 0xba, "'": 0xde, '[': 0xdb, ']': 0xdd, '\\': 0xdc, '`': 0xc0,
  };
  for (let i = 1; i <= 12; i++) VK['f' + i] = 0x6f + i;
  const EXT = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e, 0x5b, 0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb3]);
  const vkOf = (k) => {
    if (VK[k] !== undefined) return VK[k];
    if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
    throw new Error('Unknown key: ' + k);
  };

  Object.assign(ops, {
    // Hovering has to use the real pointer, so it stays there until the job ends.
    move({ x, y }) { guard(); home = home || cursor(); place(x, y); },
    click({ x, y, button = 'left', count = 1 }) {
      const [d, u] = BTN[button] || BTN.left;
      // Position and press go in together, so a nudge of the mouse can't move the click.
      return borrow(x, y, async () => { for (let i = 0; i < count; i++) { send([abs(x, y), mouse(d), mouse(u)]); await sleep(45); } });
    },
    drag({ x, y, x2, y2 }) {
      return borrow(x, y, async () => {
        send([abs(x, y), mouse(0x2)]);
        try {
          await sleep(90);
          for (let i = 1; i <= 16; i++) { guard(); place(x + ((x2 - x) * i) / 16, y + ((y2 - y) * i) / 16); await sleep(14); }
          await sleep(90);
        } finally { send([mouse(0x4)]); }
      });
    },
    scroll({ x, y, direction = 'down', amount = 3 }) {
      const horiz = direction === 'left' || direction === 'right';
      const sign = direction === 'up' || direction === 'right' ? 1 : -1;
      return borrow(x, y, async () => { for (let i = 0; i < amount; i++) { guard(); send([abs(x, y), mouse(horiz ? 0x1000 : 0x800, 0, 0, sign * 120)]); await sleep(16); } });
    },
    async type({ text }) {
      const start = Number(GetForegroundWindow());
      const own = () => { if (userClicked || Number(GetForegroundWindow()) !== start) throw new Error('The user clicked somewhere else, so typing stopped before it went in the wrong place. Check what was typed, click the right box again and carry on.'); };
      for (let i = 0; i < text.length; i++) {
        if (i % 4 === 0) { guard(); own(); }
        const c = text[i];
        if (c === '\r') continue;
        if (c === '\n') send([kb(0x0d, 0, 0), kb(0x0d, 0, 2)]);
        else if (c === '\t') send([kb(0x09, 0, 0), kb(0x09, 0, 2)]);
        else send([kb(0, c.charCodeAt(0), 4), kb(0, c.charCodeAt(0), 6)]);
        await sleep(text.length > 400 ? 2 : 7);
      }
    },
    async key({ combo }) {
      guard();
      const keys = combo === '+' ? ['+'] : combo.toLowerCase().replace(/\+\+$/, '+plus').split('+').map((s) => s.trim()).filter(Boolean);
      const vks = keys.map(vkOf);
      if (vks.includes(0x1b)) ownEscUntil = Date.now() + 250;
      const down = vks.map((v) => kb(v, 0, EXT.has(v) ? 1 : 0));
      const up = [...vks].reverse().map((v) => kb(v, 0, (EXT.has(v) ? 1 : 0) | 2));
      send([...down, ...up]);
    },
    begin() { stopping = false; userClicked = false; },
    end() { if (home) { place(home.x, home.y); home = null; } },
    stop() { stopping = true; },
    focus({ hwnd }) { return SetForegroundWindow(hwnd); },
    // Open windows, front to back.
    windows() {
      const list = [];
      let h = Number(GetTopWindow(0));
      for (let i = 0; h && i < 3000 && list.length < 40; i++, h = Number(GetWindow(h, 2))) {
        if (!IsWindowVisible(h) || Number(GetWindow(h, 4))) continue; // hidden, or a dialog's helper
        const cloak = [0];
        if (DwmGetWindowAttribute(h, 14, cloak, 4) === 0 && cloak[0]) continue; // parked on another desktop or suspended
        const w = about(h);
        if (w.title && w.title !== 'Program Manager') list.push({ ...w, minimized: IsIconic(h) });
      }
      return list;
    },
    // Spotify's main window. It may be hidden in the tray, but its title still names the song.
    spotify() {
      let best = null, h = Number(GetTopWindow(0));
      for (let i = 0; h && i < 3000; i++, h = Number(GetWindow(h, 2))) {
        if (Number(GetWindow(h, 4))) continue;
        const w = about(h);
        if (w.process !== 'spotify.exe' || !w.title || /^(gdi\+ window|default ime|msctfime ui|ciceroui|chrome_)/i.test(w.title)) continue;
        if (!best || IsWindowVisible(h)) best = w;
        if (IsWindowVisible(h)) break;
      }
      return best;
    },
    // The same message a keyboard's media keys send, but aimed at one window.
    command({ hwnd, cmd }) { return PostMessageW(hwnd, 0x319, hwnd, cmd << 16); },
    async window({ what }) {
      const w = about(Number(GetForegroundWindow()));
      if (!w.hwnd || /^(progman|)$/.test(w.title.toLowerCase())) throw new Error('No window is in front.');
      if (what === 'close') PostMessageW(w.hwnd, 0x10, 0, 0); // politely: the app can still ask about unsaved work
      else ShowWindow(w.hwnd, { minimize: 6, maximize: 3, restore: 9 }[what]);
      await sleep(500);
      const now = about(Number(GetForegroundWindow()));
      return { window: w.title, gone: now.hwnd !== w.hwnd, front: now.title };
    },
    battery() { const p = {}; return GetSystemPowerStatus(p) && p.percent <= 100 ? { percent: p.percent, plugged_in: p.ac === 1 } : null; },
    async front({ hwnd }) {
      if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
      send([kb(0xe8, 0, 0), kb(0xe8, 0, 2)]); // an unused key: Windows only lets the program with the latest input change windows
      SetForegroundWindow(hwnd);
      await sleep(150);
      return Number(GetForegroundWindow()) === hwnd;
    },
  });

  // Watch for the user: double-tap Esc = stop, and a click of their own means
  // the keyboard may now be pointing somewhere else.
  let escDown = false, lastEsc = 0;
  setInterval(() => {
    const k = GetAsyncKeyState(0x1b);
    const down = (k & 0x8000) !== 0;
    const tapped = (k & 1) !== 0; // pressed and released between two checks
    if ((down || tapped) && !escDown && Date.now() > ownEscUntil) {
      if (Date.now() - lastEsc < 500) { process.send({ event: 'esc2' }); lastEsc = 0; } else lastEsc = Date.now();
    }
    escDown = down;
    if (held() && Date.now() > ownClickUntil) userClicked = true;
  }, 25);
}

if (role === 'look') {
  // Windows UI Automation, the same thing screen readers use. Read-only.
  const ole32 = koffi.load('ole32.dll');
  const oleaut32 = koffi.load('oleaut32.dll');
  const CoInitializeEx = ole32.func('int32_t __stdcall CoInitializeEx(void *r, uint32_t f)');
  const CoCreateInstance = ole32.func('int32_t __stdcall CoCreateInstance(const uint8_t *cls, void *outer, uint32_t ctx, const uint8_t *iid, _Out_ void **out)');
  const SysFreeString = oleaut32.func('void __stdcall SysFreeString(void *s)');
  const SysStringLen = oleaut32.func('uint32_t __stdcall SysStringLen(void *s)');
  const P = {
    fromPoint: koffi.proto('int32_t __stdcall UiaFromPoint(void *self, POINT pt, _Out_ void **out)'),
    focused: koffi.proto('int32_t __stdcall UiaFocused(void *self, _Out_ void **out)'),
    int: koffi.proto('int32_t __stdcall UiaInt(void *self, _Out_ int *out)'),
    str: koffi.proto('int32_t __stdcall UiaStr(void *self, _Out_ void **out)'),
    release: koffi.proto('uint32_t __stdcall UiaRelease(void *self)'),
  };
  const PTR = koffi.sizeof('void *');
  const method = (obj, i, proto) => koffi.decode(koffi.decode(koffi.decode(obj, 'void *'), i * PTR, 'void *'), proto);
  const guid = (s) => {
    const h = s.replace(/-/g, ''); const b = Buffer.from(h, 'hex');
    return Buffer.from([b[3], b[2], b[1], b[0], b[5], b[4], b[7], b[6], ...b.slice(8)]);
  };
  CoInitializeEx(null, 0);
  const out = [null];
  const hr = CoCreateInstance(guid('ff48dba4-60ef-4201-aa87-54103eef594e'), null, 1, guid('30cbe57d-d9d0-452a-ab13-7ac5ac4825ee'), out);
  const uia = hr === 0 ? out[0] : null;

  const TYPES = { 50000: 'button', 50002: 'checkbox', 50003: 'dropdown', 50004: 'text box', 50005: 'link', 50006: 'image', 50007: 'list item', 50008: 'list', 50011: 'menu item', 50013: 'radio button', 50019: 'tab', 50020: 'text', 50024: 'tree item', 50025: 'custom', 50026: 'group', 50030: 'document', 50031: 'split button', 50032: 'window', 50033: 'pane' };
  const int = (el, i) => { const v = [0]; return method(el, i, P.int)(el, v) === 0 ? v[0] : 0; };
  const describe = (el) => {
    if (!el) return null;
    try {
      const s = [null];
      let name = '';
      if (method(el, 23, P.str)(el, s) === 0 && s[0]) {
        const n = SysStringLen(s[0]);
        if (n) name = wide(koffi.decode(s[0], koffi.array('uint16_t', n)), n);
        SysFreeString(s[0]);
      }
      return { pid: int(el, 20), type: TYPES[int(el, 21)] || 'item', name: name.trim().slice(0, 200), password: int(el, 35) !== 0 };
    } finally { method(el, 2, P.release)(el); }
  };
  // Speaker volume, read back after every change.
  const A = {
    endpoint: koffi.proto('int32_t __stdcall MmEndpoint(void *self, int flow, int role, _Out_ void **out)'),
    activate: koffi.proto('int32_t __stdcall MmActivate(void *self, const uint8_t *iid, uint32_t ctx, void *p, _Out_ void **out)'),
    setf: koffi.proto('int32_t __stdcall VolSet(void *self, float v, void *ctx)'),
    getf: koffi.proto('int32_t __stdcall VolGet(void *self, _Out_ float *v)'),
    setb: koffi.proto('int32_t __stdcall MuteSet(void *self, int v, void *ctx)'),
  };
  function volume({ level, change, mute }) {
    const made = [];
    const need = (r, o) => { if (r !== 0 || !o[0]) throw new Error('This PC has no speaker Windows can control.'); made.push(o[0]); return o[0]; };
    try {
      let o = [null];
      const en = need(CoCreateInstance(guid('bcde0395-e52f-467c-8e3d-c4579291692e'), null, 1, guid('a95664d2-9614-4f35-a746-de8db63617e6'), o), o);
      o = [null]; const dev = need(method(en, 4, A.endpoint)(en, 0, 1, o), o);
      o = [null]; const v = need(method(dev, 3, A.activate)(dev, guid('5cdf2c82-841e-4546-9722-0cf74078229a'), 1, null, o), o);
      const f = [0], m = [0];
      method(v, 9, A.getf)(v, f);
      let want = Number.isFinite(level) ? level / 100 : Number.isFinite(change) ? f[0] + change / 100 : null;
      if (want !== null) { method(v, 7, A.setf)(v, Math.max(0, Math.min(1, want)), null); if (mute === undefined && want > 0) mute = false; }
      if (mute !== undefined) method(v, 14, A.setb)(v, mute ? 1 : 0, null);
      method(v, 9, A.getf)(v, f); method(v, 15, P.int)(v, m);
      return { volume: Math.round(f[0] * 100), muted: m[0] !== 0 };
    } finally { for (const x of made.reverse()) method(x, 2, P.release)(x); }
  }
  Object.assign(ops, {
    volume,
    ready: () => !!uia,
    at({ x, y }) { if (!uia) return null; const o = [null]; return method(uia, 7, P.fromPoint)(uia, { x, y }, o) === 0 ? describe(o[0]) : null; },
    focused() { if (!uia) return null; const o = [null]; return method(uia, 8, P.focused)(uia, o) === 0 ? describe(o[0]) : null; },
  });
}

process.on('message', async ({ id, op, args }) => {
  try { process.send({ id, ok: true, value: (await ops[op](args || {})) ?? null }); }
  catch (e) { process.send({ id, ok: false, error: e.message }); }
});
process.on('disconnect', () => process.exit(0));
process.send({ event: 'ready' });
