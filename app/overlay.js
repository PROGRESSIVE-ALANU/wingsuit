const marks = document.getElementById('marks');
const X = (v) => (v / 1000) * innerWidth, Y = (v) => (v / 1000) * innerHeight;
let timer;
const dot = (cls, m) => { const d = document.createElement('div'); d.className = cls; d.style.left = X(m.x) + 'px'; d.style.top = Y(m.y) + 'px'; return d; };
const NS = 'http://www.w3.org/2000/svg';
function shape(svg, tag, attrs) {
  for (const [stroke, width] of [['#12211F', 9], ['#FF6B2C', 5]]) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    e.setAttribute('fill', 'none'); e.setAttribute('stroke', stroke); e.setAttribute('stroke-width', width);
    e.setAttribute('stroke-linecap', 'round'); e.setAttribute('stroke-linejoin', 'round');
    svg.append(e);
  }
}
function tag(text, x, y) {
  if (!text) return;
  const t = document.createElement('div'); t.className = 'tag'; t.textContent = String(text).slice(0, 120);
  marks.append(t);
  t.style.left = Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, x)) + 'px';
  t.style.top = Math.max(8, Math.min(innerHeight - t.offsetHeight - 8, y)) + 'px';
}
const pointer = document.getElementById('pointer');
const aim = (m) => { pointer.style.transform = `translate(${X(m.x) - 3}px, ${Y(m.y) - 2}px)`; };
aim({ x: 500, y: 850 });
wing.onDraw((m) => {
  if (m.type === 'pointer') aim(m);
  if (m.type === 'frame') pointer.classList.toggle('on', m.on);
  if (m.type === 'frame') document.getElementById('frame').classList.toggle('on', m.on);
  if (m.type === 'clear') { clearTimeout(timer); marks.replaceChildren(); }
  if (m.type === 'tap') { marks.querySelectorAll('.target').forEach((e) => e.remove()); const d = dot('tap', m); document.body.append(d); setTimeout(() => d.remove(), 600); }
  if (m.type === 'target') { marks.replaceChildren(dot('target', m)); clearTimeout(timer); timer = setTimeout(() => marks.replaceChildren(), 60000); }
  if (m.type === 'marks') {
    clearTimeout(timer); marks.replaceChildren();
    const svg = document.createElementNS(NS, 'svg'); marks.append(svg);
    for (const k of m.marks) {
      const x = X(k.x), y = Y(k.y);
      if (k.shape === 'circle') { const r = Math.max(24, X(k.w || 50) / 2); shape(svg, 'circle', { cx: x, cy: y, r }); tag(k.text, x + r + 10, y - 18); }
      else if (k.shape === 'box') { const w = X(k.w || 100), h = Y(k.h || 60); shape(svg, 'rect', { x, y, width: w, height: h, rx: 8 }); tag(k.text, x, y + h + 10); }
      else if (k.shape === 'arrow') {
        const dx = x > innerWidth * 0.75 ? -1 : 1, dy = y > innerHeight * 0.7 ? -1 : 1, L = 84;
        shape(svg, 'path', { d: `M${x + dx * L} ${y + dy * L} L${x + dx * 6} ${y + dy * 6} M${x + dx * 34} ${y + dy * 6} L${x + dx * 6} ${y + dy * 6} L${x + dx * 6} ${y + dy * 34}` });
        tag(k.text, dx > 0 ? x + L + 8 : x - L - 200, y + dy * L - 10);
      } else tag(k.text, x, y);
    }
    timer = setTimeout(() => marks.replaceChildren(), m.seconds * 1000);
  }
});
