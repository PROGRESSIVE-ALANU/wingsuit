// Music and video, done properly: ask Windows what is playing, tell it to pause,
// then look again to make sure. No hunting for tiny buttons, no guessing.
const { spawn } = require('child_process');
const path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows keeps a list of everything that is playing (the same list the volume
// pop-up shows). PowerShell can read it. Only single quotes in here.
const SCRIPT = (act) => `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$as=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'})[0]
function Wait-Op($op,$type){$task=$as.MakeGenericMethod($type).Invoke($null,@($op));if(-not $task.Wait(2500)){throw 'timeout'};$task.Result}
$mt=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$pt=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime]
$act='${act}'
$mgr=Wait-Op ($mt::RequestAsync()) $mt
$cur=$mgr.GetCurrentSession()
$all=@();foreach($s in $mgr.GetSessions()){$all+=$s}
if($all.Count -eq 0 -and $cur){$all=@($cur)}
if($act -eq 'pause'){foreach($s in $all){if([string]$s.GetPlaybackInfo().PlaybackStatus -eq 'Playing'){$null=Wait-Op ($s.TryPauseAsync()) ([bool])}}}
elseif($cur){
if($act -eq 'play'){$null=Wait-Op ($cur.TryPlayAsync()) ([bool])}
if($act -eq 'next'){$null=Wait-Op ($cur.TrySkipNextAsync()) ([bool])}
if($act -eq 'previous'){$null=Wait-Op ($cur.TrySkipPreviousAsync()) ([bool])}
}
if($act -ne 'status'){Start-Sleep -Milliseconds 600}
$out=@();foreach($s in $all){$t='';$a='';try{$p=Wait-Op ($s.TryGetMediaPropertiesAsync()) $pt;$t=[string]$p.Title;$a=[string]$p.Artist}catch{}
$out+=[pscustomobject]@{app=[string]$s.SourceAppUserModelId;status=[string]$s.GetPlaybackInfo().PlaybackStatus;title=$t;artist=$a}}
ConvertTo-Json -Compress -InputObject @($out)
`.trim();

const ACTIONS = ['status', 'play', 'pause', 'next', 'previous'];
function askWindows(act, ms = 6000) {
  if (!ACTIONS.includes(act)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    let out = '';
    const p = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SCRIPT(act)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const t = setTimeout(() => p.kill(), ms);
    p.stdout.on('data', (d) => (out += d));
    p.on('error', () => { clearTimeout(t); resolve(null); });
    p.on('close', () => { clearTimeout(t); try { const r = JSON.parse(out.trim()); resolve(Array.isArray(r) ? r : [r]); } catch { resolve(null); } });
  });
}

const nameOf = (id) => /spotify/i.test(id) ? 'Spotify' : /chrome/i.test(id) ? 'Chrome' : /edge/i.test(id) ? 'Edge' : /firefox|308046B0AF4A39CB/i.test(id) ? 'Firefox' : id.split('!')[0].split('_')[0].split('\\').pop().replace(/\.exe$/i, '') || 'an app';

class Music {
  constructor({ spotify, command, windows = askWindows }) { this.spotify = spotify; this.command = command; this.windows = windows; }

  // Spotify writes the song in its window title while playing ("Artist - Song")
  // and goes back to "Spotify Premium" or "Spotify Free" when paused.
  async spotifyNow() {
    const w = await this.spotify().catch(() => null);
    if (!w?.hwnd) return null;
    const playing = !!w.title && !/^spotify( \w+)?$/i.test(w.title.trim());
    const cut = w.title.indexOf(' - ');
    return { hwnd: w.hwnd, app: 'Spotify', playing, ...(playing && cut > 0 ? { artist: w.title.slice(0, cut), song: w.title.slice(cut + 3) } : {}), ...(playing && cut < 0 ? { song: w.title } : {}) };
  }
  tidy(list) { return (list || []).map((s) => ({ app: nameOf(s.app), playing: s.status === 'Playing', song: s.title, artist: s.artist })); }

  async now() {
    const s = await this.spotifyNow();
    if (s?.playing) { const { hwnd, ...rest } = s; return [rest]; }
    const list = await this.windows('status');
    if (list === null) return s ? [{ app: 'Spotify', playing: false }] : null;
    return this.tidy(list);
  }
  report(list) {
    if (list === null) return { unknown: true, note: 'Could not check. Look at the screen, and tell the user you are not certain.' };
    const on = list.filter((x) => x.playing);
    return on.length ? { playing_now: on.map(({ playing, ...x }) => x) } : { playing_now: 'nothing', paused: list.map(({ playing, ...x }) => x) };
  }

  async waitFor(test, ms = 2000) {
    const until = Date.now() + ms;
    let s;
    do { await sleep(150); s = await this.spotifyNow(); if (s && test(s)) return s; } while (Date.now() < until);
    return null;
  }

  async do(action) {
    if (action === 'status') return this.report(await this.now());
    const before = await this.spotifyNow();
    // Spotify first: straight to its window, and the title proves whether it worked.
    if (before && ((action === 'pause' && before.playing) || (action === 'play' && !before.playing) || ((action === 'next' || action === 'previous') && before.playing))) {
      await this.command(before.hwnd, { pause: 14, play: 14, next: 11, previous: 12 }[action]);
      const ok = await this.waitFor((s) => action === 'pause' ? !s.playing : action === 'play' ? s.playing : s.playing && `${s.artist}${s.song}` !== `${before.artist}${before.song}`);
      if (ok && action !== 'pause') return { done: true, ...this.report([ok].map(({ hwnd, ...x }) => x)) };
    }
    const list = this.tidyOrNull(await this.windows(action));
    const spot = await this.spotifyNow();
    const all = list === null ? (spot ? [{ app: 'Spotify', playing: spot.playing, song: spot.song, artist: spot.artist }] : null)
      : list.map((x) => (x.app === 'Spotify' && spot ? { ...x, playing: spot.playing, song: spot.song || x.song, artist: spot.artist || x.artist } : x));
    const r = this.report(all);
    if (r.unknown) return { done: false, ...r };
    const on = r.playing_now !== 'nothing';
    const done = action === 'pause' ? !on : on;
    return { done, ...r, ...(done ? {} : { note: `It did NOT work: ${action === 'pause' ? 'something is still playing' : 'nothing is playing'}. Say so, and try the button on screen.` }) };
  }
  tidyOrNull(l) { return l === null ? null : this.tidy(l); }
}
module.exports = { Music, SCRIPT, askWindows };
