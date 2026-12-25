// What Wingsuit knows about this PC: where the usual folders are, how to find
// a file by name, and which programs are installed. Names only: it never reads
// what is inside a file. The AI gets short ids (f1, f2…) and can only open
// something that was found here, never a path it made up.
const fs = require('fs');
const path = require('path');

const SKIP = /^(node_modules|\.git|\.venv|venv|__pycache__|\$recycle\.bin|appdata|site-packages)$/i;
// Opening these runs a program, so the user is asked first.
const RUNS = /\.(exe|msi|msix|appx|appinstaller|bat|cmd|com|scr|pif|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|lnk|url|reg|cpl|msc|py|pyw|sh|iso|img|vhdx?|chm|rdp|application|settingcontent-ms|library-ms|search-ms)$/i;
const KINDS = {
  document: /\.(pdf|docx?|txt|md|rtf|odt|pages|tex)$/i,
  spreadsheet: /\.(xlsx?|csv|tsv|ods)$/i,
  slides: /\.(pptx?|key|odp)$/i,
  image: /\.(png|jpe?g|gif|webp|heic|bmp|svg)$/i,
  video: /\.(mp4|mov|mkv|avi|webm)$/i,
  audio: /\.(mp3|wav|m4a|flac|ogg)$/i,
  code: /\.(py|js|ts|cpp|c|h|java|ipynb|html|css|json|rs|go)$/i,
  archive: /\.(zip|rar|7z|tar|gz)$/i,
};
const plain = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/([a-z])(\d)/g, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const FILLER = new Set(['my', 'the', 'a', 'an', 'file', 'files', 'folder', 'of', 'in', 'on', 'for', 'from', 'called', 'named']);

const ago = (t) => {
  const d = Math.floor((Date.now() - t) / 86400000);
  return d < 1 ? 'today' : d < 2 ? 'yesterday' : d < 60 ? d + ' days ago' : new Date(t).toISOString().slice(0, 10);
};
const size = (b) => (b < 1e6 ? Math.max(1, Math.round(b / 1e3)) + ' KB' : b < 1e9 ? (b / 1e6).toFixed(1) + ' MB' : (b / 1e9).toFixed(1) + ' GB');

class PC {
  // folders: { Downloads: 'C:\\Users\\…\\Downloads', … }   startMenus: folders holding program shortcuts
  constructor({ folders, startMenus }) {
    this.folders = folders; this.startMenus = startMenus;
    this.ids = new Map(); this.n = 0; this.appList = null;
  }

  id(p, dir) {
    for (const [k, v] of this.ids) if (v.path === p) return k;
    const k = 'f' + ++this.n;
    this.ids.set(k, { path: p, dir });
    if (this.ids.size > 500) this.ids.delete(this.ids.keys().next().value);
    return k;
  }

  // A folder by its everyday name ("downloads", "my documents") or an id from an earlier search.
  place(name) {
    const raw = String(name || '').trim();
    if (this.ids.has(raw)) return this.ids.get(raw);
    const q = plain(raw).split(' ').filter((w) => !FILLER.has(w)).join(' ');
    if (!q) return null;
    for (const [label, p] of Object.entries(this.folders)) {
      const l = plain(label);
      if (l === q || l === q + 's' || l + 's' === q) return { path: p, dir: true };
    }
    return null;
  }

  nice(p) {
    const roots = Object.entries(this.folders).sort((a, b) => b[1].length - a[1].length);
    for (const [label, root] of roots) if (p === root || p.startsWith(root + path.sep)) return [label, ...p.slice(root.length).split(path.sep).filter(Boolean)].join(' > ');
    return p;
  }

  async row(p, dir) {
    const s = await fs.promises.stat(p).catch(() => null);
    if (!s) return null;
    return { id: this.id(p, dir), name: path.basename(p), in: this.nice(path.dirname(p)), ...(dir ? { folder: true } : { size: size(s.size) }), changed: ago(s.mtimeMs), t: s.mtimeMs };
  }

  async list(folder, limit = 25) {
    const at = this.place(folder);
    if (!at) return { error: `No folder called "${folder}". Known folders: ${Object.keys(this.folders).join(', ')}. For any other folder use find_files first.` };
    if (!at.dir) return { error: 'That is a file, not a folder.' };
    let all;
    try { all = await fs.promises.readdir(at.path, { withFileTypes: true }); } catch { return { error: 'That folder could not be opened.' }; }
    all = all.filter((e) => !/^(desktop\.ini|thumbs\.db|\.|~\$)/i.test(e.name));
    const total = all.length;
    const rows = [];
    for (let i = 0; i < Math.min(total, 12000); i += 200) rows.push(...(await Promise.all(all.slice(i, i + 200).map((e) => this.row(path.join(at.path, e.name), e.isDirectory())))));
    const items = rows.filter(Boolean).sort((a, b) => b.t - a.t).slice(0, limit).map(({ t, ...r }) => r);
    return { folder: this.nice(at.path), total, newest_first: items };
  }

  async find({ query = '', kind = '', folder = '' }, ms = 3500) {
    const words = plain(query).split(' ').filter((w) => w && !FILLER.has(w));
    const type = KINDS[kind];
    if (!words.length && !type) return { error: 'Say part of the name, or a kind of file.' };
    let roots = Object.entries(this.folders).filter(([l]) => l !== 'Home').map(([, p]) => p);
    if (this.folders.Home) roots.push(this.folders.Home);
    if (folder) {
      const at = this.place(folder);
      if (!at?.dir) return { error: `No folder called "${folder}". Leave folder empty to search everywhere.` };
      roots = [at.path];
    }
    const stop = Date.now() + ms, seen = new Set(), hits = [];
    let level = roots, cut = false;
    // Nearest folders first, so the obvious file turns up before the clock runs out.
    for (let depth = 0; level.length && depth < 9; depth++) {
      const next = [];
      for (let i = 0; i < level.length; i += 16) {
        if (Date.now() > stop) { cut = true; break; }
        await Promise.all(level.slice(i, i + 16).map(async (dir) => {
          if (seen.has(dir)) return;
          seen.add(dir);
          let list; try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
          for (const e of list) {
            const isDir = e.isDirectory();
            if (!isDir && !e.isFile()) continue; // no links: they can loop
            const p = path.join(dir, e.name);
            if (isDir && !SKIP.test(e.name) && !e.name.startsWith('.')) next.push(p);
            if (type && (isDir || !type.test(e.name))) continue;
            const n = plain(e.name);
            const got = words.filter((w) => n.includes(w)).length;
            if (words.length && got < Math.max(1, Math.ceil(words.length * 0.6))) continue;
            const whole = words.length && ` ${n} `.includes(` ${words.join(' ')} `) ? 2 : 0;
            hits.push({ p, isDir, score: got * 3 + whole - depth * 0.4 });
          }
        }));
      }
      if (cut) break;
      level = next;
    }
    hits.sort((a, b) => b.score - a.score);
    const rows = (await Promise.all(hits.slice(0, 60).map(async (h) => { const r = await this.row(h.p, h.isDir); return r && { ...r, score: h.score }; }))).filter(Boolean);
    rows.sort((a, b) => b.score - a.score || b.t - a.t);
    return { found: rows.slice(0, 12).map(({ t, score, ...r }) => r), ...(hits.length > 12 ? { more: hits.length - 12 } : {}), ...(cut ? { note: 'Ran out of time before checking every folder. Name a folder to look deeper.' } : {}) };
  }

  runs(p) { return RUNS.test(p); }

  async apps() {
    if (this.appList && Date.now() - this.appAt < 60000) return this.appList;
    const out = new Map();
    const walk = async (dir, depth) => {
      let list; try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < 4) await walk(p, depth + 1); }
        else if (/\.lnk$/i.test(e.name) && !/uninstall|readme|release notes|\bhelp\b|website|documentation/i.test(e.name)) out.set(e.name.slice(0, -4), p);
      }
    };
    for (const d of this.startMenus) await walk(d, 0);
    this.appList = [...out].map(([name, p]) => ({ name, path: p })); this.appAt = Date.now();
    return this.appList;
  }

  // "vs code" → Visual Studio Code. Returns one clear match, or close names to choose from.
  async app(want) {
    const NICK = { 'vs code': 'visual studio code', vscode: 'visual studio code', chrome: 'google chrome', edge: 'microsoft edge', 'file manager': 'file explorer' };
    let q = plain(want); q = NICK[q] || q;
    const words = q.split(' ');
    const scored = (await this.apps()).map((a) => {
      const n = plain(a.name);
      const s = n === q ? 100 : n.startsWith(q + ' ') ? 80 - n.length / 10 : words.every((w) => ` ${n} `.includes(` ${w} `)) ? 60 - n.length / 10 : words.every((w) => n.includes(w)) ? 30 - n.length / 10 : 0;
      return { ...a, s };
    }).filter((a) => a.s > 0).sort((a, b) => b.s - a.s);
    return { match: scored[0]?.s >= 50 ? scored[0] : null, close: scored.slice(0, 6).map((a) => a.name) };
  }
}
module.exports = { PC, KINDS };
