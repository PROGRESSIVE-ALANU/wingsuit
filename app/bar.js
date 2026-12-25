const $ = (s) => document.querySelector(s);
const send = (type, data = {}) => wing.bar({ type, ...data });
const line = $('#line'), doing = $('#doing'), ask = $('#ask'), input = $('#text');

// ---------- size: the window is always exactly as big as what it shows ----------
new ResizeObserver(() => { const r = $('#root').getBoundingClientRect(); send('size', { width: r.width, height: r.height }); }).observe($('#root'));

// ---------- microphone and screen ----------
let mic, screenStream, micCtx, video, muted = false, micLevel = 0;
async function openSenses() {
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: { ideal: 'all' }, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch { say('No microphone found, so type to me instead', true); }
  if (state === 'idle') return closeSenses();
  if (mic) {
    micCtx = new AudioContext({ sampleRate: 16000 });
    await micCtx.audioWorklet.addModule('mic-worklet.js');
    const node = new AudioWorkletNode(micCtx, 'mic', { numberOfOutputs: 0 });
    node.port.onmessage = ({ data }) => {
      micLevel = muted ? 0 : data.level;
      if (!muted) send('mic', { data: b64(data.pcm) });
    };
    micCtx.createMediaStreamSource(mic).connect(node);
  }
}
async function openScreen({ width, height }) {
  // Ask for the exact screen size: any padding or stretching would throw off where clicks land.
  screenStream = await navigator.mediaDevices.getDisplayMedia({ video: { width: { max: width }, height: { max: height }, frameRate: { max: 10 } }, audio: false });
  video = document.createElement('video');
  video.srcObject = screenStream; video.muted = true;
  await video.play();
  if (Math.abs(video.videoWidth / video.videoHeight - width / height) > 0.02) throw new Error('wrong shape');
}
function closeSenses() {
  for (const s of [mic, screenStream]) s?.getTracks().forEach((t) => t.stop());
  micCtx?.close();
  mic = screenStream = micCtx = video = null; micLevel = 0;
}
function b64(buffer) {
  const b = new Uint8Array(buffer); let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}

// ---------- frames ----------
const canvas = new OffscreenCanvas(16, 16), tiny = new OffscreenCanvas(96, 54);
const c2d = canvas.getContext('2d'), t2d = tiny.getContext('2d', { willReadFrequently: true });
let lastTiny = null;
function changed() {
  t2d.drawImage(video, 0, 0, 96, 54);
  const now = t2d.getImageData(0, 0, 96, 54).data;
  let n = 0;
  if (lastTiny) for (let i = 0; i < now.length; i += 4) if (Math.abs(now[i] - lastTiny[i]) + Math.abs(now[i + 1] - lastTiny[i + 1]) + Math.abs(now[i + 2] - lastTiny[i + 2]) > 18) n++;
  const first = !lastTiny;
  lastTiny = now;
  return first || n > 1;
}
wing.onGrab(async ({ id, force, crop }) => {
  let data = null;
  try {
    for (let i = 0; i < 25 && !(video && video.videoWidth); i++) await new Promise((r) => setTimeout(r, 100));
    if (video && (changed() || force)) {
      const W = video.videoWidth, H = video.videoHeight;
      let sx = 0, sy = 0, sw = W, sh = H;
      if (crop) {
        const cl = (v) => Math.max(0, Math.min(1000, Number(v) || 0));
        sx = (cl(crop.x) / 1000) * W; sy = (cl(crop.y) / 1000) * H;
        sw = Math.max(80, Math.min(W - sx, (cl(crop.w) / 1000) * W)); sh = Math.max(60, Math.min(H - sy, (cl(crop.h) / 1000) * H));
      }
      const k = crop ? Math.min(3, 1536 / sw) : Math.min(1, 1536 / sw);
      canvas.width = Math.round(sw * k); canvas.height = Math.round(sh * k);
      c2d.imageSmoothingQuality = 'high';
      c2d.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      data = b64(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 })).arrayBuffer());
    }
  } catch {}
  send('grabbed', { id, data });
});

// ---------- speaker ----------
let out, analyser, nextAt = 0, playing = new Set();
function play(data) {
  if (!out) { out = new AudioContext({ sampleRate: 24000 }); analyser = out.createAnalyser(); analyser.fftSize = 256; analyser.connect(out.destination); }
  const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const pcm = new Int16Array(raw.buffer, 0, raw.length >> 1);
  if (!pcm.length) return;
  const buf = out.createBuffer(1, pcm.length, 24000), ch = buf.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
  const src = out.createBufferSource();
  src.buffer = buf; src.connect(analyser);
  nextAt = Math.max(nextAt, out.currentTime + 0.05);
  src.start(nextAt); nextAt += buf.duration;
  playing.add(src); src.onended = () => playing.delete(src);
}
function hush() { for (const s of playing) try { s.stop(); } catch {} playing.clear(); nextAt = 0; }

// ---------- words on the bar ----------
let state = 'idle', saying = '', hearing = '', fresh = true;
function say(text, wrap = false) { line.className = wrap ? 'wrap' : ''; line.textContent = text; }
const tail = (s, n = 58) => (s.length > n ? '…' + s.slice(-n).replace(/^\S*\s/, '') : s);

wing.onUi((m) => {
  switch (m.type) {
    case 'state':
      if (m.state !== 'idle' && state === 'idle') {
        state = m.state;
        openSenses();
        openScreen(m.screen).catch(() => send('trouble', { message: 'Couldn’t read the screen. Try again.' }));
      }
      state = m.state;
      document.body.dataset.state = state;
      $('#orb').setAttribute('aria-label', state === 'idle' ? 'Start talking' : 'Stop');
      if (state === 'idle') { closeSenses(); lastTiny = null; setMute(false); doing.hidden = true; ask.hidden = true; say(m.message || 'Press the mic and tell me what to do', !!m.message); }
      if (state === 'connecting') say(m.again ? 'Reconnecting…' : 'Connecting…');
      if (state === 'live') say('I can see your screen. What do you need?');
      saying = hearing = '';
      break;
    case 'audio': play(m.data); break;
    case 'hush': hush(); saying = ''; break;
    case 'heard': if (fresh) { hearing = ''; fresh = false; } hearing += m.text; line.className = ''; line.innerHTML = '<span class="me"></span>'; line.firstChild.textContent = tail(hearing.trim()); saying = ''; break;
    case 'said': saying += m.text; fresh = true; say(tail(saying.trim())); break;
    case 'turn': saying = ''; fresh = true; break;
    case 'step': doing.textContent = m.text; doing.hidden = !m.text; break;
    case 'ask':
      $('#ask-q').textContent = m.reason + '?';
      ask.querySelector('.where').textContent = m.where ? 'in ' + m.where : '';
      ask.querySelector('pre').textContent = m.detail || ''; ask.querySelector('pre').hidden = !m.detail;
      ask.hidden = false;
      break;
    case 'asked': ask.hidden = true; break;
  }
});

// ---------- buttons ----------
function setMute(on) {
  muted = on; $('#mute').setAttribute('aria-pressed', on); $('#mute .slash').setAttribute('visibility', on ? 'visible' : 'hidden');
  $('#mute').title = on ? 'Unmute microphone' : 'Mute microphone'; send('mute', { on });
}
$('#orb').onclick = $('#stop').onclick = () => send('toggle');
$('#mute').onclick = () => setMute(!muted);
$('#gear').onclick = () => send('settings');
$('#hide').onclick = () => send('hide');
$('#quit').onclick = () => send('quit');
$('#yes').onclick = () => send('answer', { yes: true });
$('#no').onclick = () => send('answer', { yes: false });
input.onpointerdown = () => send('focus');
input.onblur = () => send('blur');
input.onkeydown = (e) => {
  if (e.key === 'Enter') { const text = input.value; input.value = ''; input.blur(); send('text', { text }); if (text.trim()) { hearing = ''; line.className = ''; say(tail(text)); } }
  if (e.key === 'Escape') { input.value = ''; input.blur(); send('text', { text: '' }); }
};

// ---------- the round meter: orange when Wingsuit talks, green when it hears you ----------
const g = $('#orb canvas').getContext('2d'), bins = new Uint8Array(128);
let smooth = 0;
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
(function meter() {
  requestAnimationFrame(meter);
  if (state === 'idle') return;
  const talking = playing.size > 0;
  let level = Math.min(1, micLevel * 7);
  if (talking) { analyser.getByteFrequencyData(bins); level = Math.min(1, bins.slice(2, 40).reduce((a, b) => a + b, 0) / 38 / 150); }
  smooth += (level - smooth) * 0.3;
  const t = still ? 0 : performance.now() / 1000;
  g.clearRect(0, 0, 88, 88);
  g.fillStyle = state === 'connecting' ? '#A9BAB5' : talking ? '#FF6B2C' : muted ? '#5D736E' : '#8FD6B4';
  for (let i = 0; i < 5; i++) {
    const wave = 0.5 + 0.5 * Math.sin(t * (state === 'connecting' ? 5 : 7) + i * 1.1);
    const h = 8 + (state === 'connecting' ? wave * 12 : smooth * (0.45 + 0.55 * wave) * [22, 36, 46, 36, 22][i]);
    g.beginPath(); g.roundRect(16 + i * 12, 44 - h / 2, 7, h, 3.5); g.fill();
  }
})();
