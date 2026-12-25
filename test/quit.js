// Closing must really close it, whatever it is doing. Checks that no process is left.
const { spawn, execSync } = require('child_process'); const fs = require('fs'), os = require('os'), path = require('path'); const { WebSocketServer } = require('ws');
const S = (ms) => new Promise((r) => setTimeout(r, ms));
new WebSocketServer({ port: 8766 }).on('connection', (c) => c.on('message', (b) => { if (JSON.parse(b).setup) { c.send('{"setupComplete":{}}'); setTimeout(() => c.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'a', name: 'act', args: { steps: [{ action: 'type', text: 'x'.repeat(900) }] } }] } })), 600); } }));
(async () => { let bad = 0;
  for (const mode of ['idle', 'live and typing', 'settings open', 'hidden then shown', 'no key yet']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wq-')); if (mode !== 'no key yet') fs.writeFileSync(dir + '/settings.json', JSON.stringify({ key: 'k'.repeat(39), sealed: false }));
    const app = spawn(require('electron'), ['.', '--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--remote-debugging-port=9334'], { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WINGSUIT_TEST: '1', WINGSUIT_TEST_URL: 'ws://127.0.0.1:8766', WINGSUIT_TEST_DATA: dir, WINGSUIT_TEST_NATIVE: path.join(__dirname, 'fake-native.js'), WINGSUIT_TEST_LOG: dir + '/n.log' } });
    let code = null, out = ''; app.on('exit', (c) => (code = c)); app.stdout.on('data', (d) => (out += d)); app.stderr.on('data', (d) => (out += d)); await S(3500);
    const ev = async (x) => { const t = (await (await fetch('http://127.0.0.1:9334/json')).json()).find((p) => p.url.endsWith('bar.html')); const s = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (s.onopen = r)); const p = new Promise((r) => { s.onmessage = (e) => r(JSON.parse(e.data).result?.result?.value); s.onclose = r; }); s.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: x, returnByValue: true } })); const v = await p; s.close(); return v; };
    let note = ''; if (mode.startsWith('live')) { await ev("document.querySelector('#orb').click()"); await S(3000); note = await ev("state + ' / X visible: ' + (document.querySelector('#quit').offsetWidth > 0)"); }
    if (mode.startsWith('settings')) { await ev("document.querySelector('#gear').click()"); await S(1200); }
    if (mode.startsWith('hidden')) { await ev("document.querySelector('#hide').click()"); await S(500); const h = execSync('xdotool search --onlyvisible --name Wingsuit 2>/dev/null | wc -l').toString().trim(); await ev("document.querySelector('#orb').click()"); await S(1500); note = 'windows while hidden: ' + h + ', started again: ' + (await ev('state')); }
    await ev("document.querySelector('#quit').click()"); await S(2000);
    const left = execSync(`pgrep -fc "${dir}|fake-native" || true`).toString().trim(); const good = code === 0 && !/Uncaught|destroyed/.test(out); if (!good) bad++;
    console.log(good ? 'ok  ' : 'FAIL', mode, 'exit', code, note, good ? '' : out.slice(-600)); try { app.kill('SIGKILL'); } catch {} await S(400);
    const kids = execSync('ps -eo args | grep "[f]ake-native.js" | wc -l').toString().trim(); if (kids !== '0') { bad++; console.log('FAIL helpers left:', kids); }
  } console.log(bad ? 'some failed' : 'all closed'); process.exit(bad); })();
