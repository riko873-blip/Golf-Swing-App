// Frame-by-frame swing player: slow motion, frame stepping, jumps to key
// positions, drawing tools (line, angle, circle) and an optional "ghost" of a
// reference swing laid over yours, lined up at address.

const FRAME = 1 / 30;
const SPEEDS = [1, 0.5, 0.25, 0.125];
const JUMPS = [['address', 'Address'], ['top', 'Top'], ['impact', 'Impact'], ['finish', 'Finish']];
const INK = '#facc15';

export function playerHTML() {
  return `<div class="player">
    <div class="stage"><video class="main" playsinline muted preload="auto"></video><video class="ghost" playsinline muted preload="auto" hidden></video><canvas class="ink"></canvas></div>
    <input class="scrub" type="range" min="0" max="1000" value="0" aria-label="Position in video">
    <div class="ctrls">
      <button class="btn small" data-act="back" aria-label="Back one frame">⏮︎</button>
      <button class="btn small" data-act="play" aria-label="Play or pause">▶︎</button>
      <button class="btn small" data-act="fwd" aria-label="Forward one frame">⏭︎</button>
      <select class="speed" aria-label="Speed">${SPEEDS.map((s) => `<option value="${s}">${s === 1 ? '1×' : s === 0.5 ? '½×' : s === 0.25 ? '¼×' : '⅛×'}</option>`).join('')}</select>
      <span class="time small muted">0.00 s</span>
    </div>
    <div class="jumps"></div>
    <div class="tools">
      <span class="small muted">Draw:</span>
      <button class="btn small" data-tool="line">╱ Line</button>
      <button class="btn small" data-tool="angle">∠ Angle</button>
      <button class="btn small" data-tool="circle">◯ Circle</button>
      <button class="btn small" data-act="undo">↶ Undo</button>
      <button class="btn small" data-act="clear">Clear</button>
    </div>
    <div class="ghost-ctrl" hidden>
      <label class="check"><input type="checkbox" class="ghost-on"> <span class="ghost-label">Ghost reference swing</span></label>
      <label class="small">Ghost strength <input type="range" class="ghost-op" min="15" max="85" value="45"></label>
    </div>
  </div>`;
}

// times: {address, top, impact, finish} in seconds of this video.
// ghost: optional async () => ({ blob, times, align: {my, ref}, title })
export async function mountPlayer(root, { blob, times = {}, drawings = [], onDrawings, ghost, putt = false }) {
  const v = root.querySelector('video.main'), g = root.querySelector('video.ghost');
  const canvas = root.querySelector('canvas.ink'), ctx = canvas.getContext('2d');
  const stage = root.querySelector('.stage');
  const url = URL.createObjectURL(blob);
  v.src = url;
  await new Promise((r) => { v.onloadedmetadata = r; v.onerror = r; });
  stage.style.aspectRatio = `${v.videoWidth || 16} / ${v.videoHeight || 9}`;
  let ink = (drawings || []).map((d) => ({ ...d, pts: d.pts.map((p) => [...p]) }));
  let tool = null, pending = null;

  // ---- transport
  const btnPlay = root.querySelector('[data-act=play]');
  const scrub = root.querySelector('.scrub'), timeEl = root.querySelector('.time');
  const setT = (t) => { v.pause(); v.currentTime = Math.max(0, Math.min(v.duration || 0, t)); };
  root.querySelector('[data-act=back]').onclick = () => setT(v.currentTime - FRAME);
  root.querySelector('[data-act=fwd]').onclick = () => setT(v.currentTime + FRAME);
  btnPlay.onclick = () => (v.paused ? v.play() : v.pause());
  v.onplay = () => { btnPlay.textContent = '⏸︎'; loop(); };
  v.onpause = () => { btnPlay.textContent = '▶︎'; syncGhost(true); };
  root.querySelector('.speed').onchange = (e) => { v.playbackRate = +e.target.value; };
  scrub.oninput = () => setT((scrub.value / 1000) * (v.duration || 0));
  v.addEventListener('seeked', () => { tick(); syncGhost(true); });
  const jumps = root.querySelector('.jumps');
  jumps.innerHTML = JUMPS.filter(([k]) => Number.isFinite(times[k])).map(([k, label]) => `<button class="btn small" data-jump-t="${k}">${putt && k === 'top' ? 'Back' : label}</button>`).join('');
  for (const b of jumps.querySelectorAll('[data-jump-t]')) b.onclick = () => setT(times[b.dataset.jumpT]);
  function tick() {
    timeEl.textContent = `${v.currentTime.toFixed(2)} s`;
    if (v.duration) scrub.value = Math.round((v.currentTime / v.duration) * 1000);
  }
  function loop() { tick(); syncGhost(false); if (!v.paused) requestAnimationFrame(loop); }
  if (Number.isFinite(times.address)) v.currentTime = times.address;

  // ---- drawing
  const resize = () => {
    const r = stage.getBoundingClientRect();
    canvas.width = Math.round(r.width * devicePixelRatio); canvas.height = Math.round(r.height * devicePixelRatio);
    draw(); placeGhost();
  };
  new ResizeObserver(resize).observe(stage);
  const P = (p) => [p[0] * canvas.width, p[1] * canvas.height];
  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const lw = Math.max(2, canvas.width / 250);
    ctx.lineWidth = lw; ctx.strokeStyle = INK; ctx.fillStyle = INK; ctx.lineCap = 'round';
    ctx.font = `bold ${Math.round(canvas.width / 22)}px system-ui, sans-serif`;
    for (const d of [...ink, ...(pending ? [pending] : [])]) {
      const pts = d.pts.map(P);
      if (d.type === 'line' && pts.length === 2) { ctx.beginPath(); ctx.moveTo(...pts[0]); ctx.lineTo(...pts[1]); ctx.stroke(); }
      if (d.type === 'circle' && pts.length === 2) { ctx.beginPath(); ctx.arc(...pts[0], Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]), 0, Math.PI * 2); ctx.stroke(); }
      if (d.type === 'angle') {
        for (const p of pts) { ctx.beginPath(); ctx.arc(...p, lw * 1.5, 0, Math.PI * 2); ctx.fill(); }
        if (pts.length >= 2) { ctx.beginPath(); ctx.moveTo(...pts[0]); ctx.lineTo(...pts[1]); if (pts[2]) ctx.lineTo(...pts[2]); ctx.stroke(); }
        if (pts.length === 3) {
          const a1 = Math.atan2(pts[0][1] - pts[1][1], pts[0][0] - pts[1][0]), a2 = Math.atan2(pts[2][1] - pts[1][1], pts[2][0] - pts[1][0]);
          let deg = Math.abs((a2 - a1) * 180 / Math.PI); if (deg > 180) deg = 360 - deg;
          const txt = `${Math.round(deg)}°`;
          ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = lw * 2;
          ctx.strokeText(txt, pts[1][0] + lw * 4, pts[1][1] - lw * 4);
          ctx.fillText(txt, pts[1][0] + lw * 4, pts[1][1] - lw * 4);
          ctx.strokeStyle = INK; ctx.lineWidth = lw;
        }
      }
    }
  }
  const norm = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  const save = () => onDrawings?.(ink.map((d) => ({ type: d.type, pts: d.pts.map((p) => p.map((x) => Math.round(x * 10000) / 10000)) })));
  for (const b of root.querySelectorAll('[data-tool]')) b.onclick = () => {
    tool = tool === b.dataset.tool ? null : b.dataset.tool; pending = null;
    root.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('on', x.dataset.tool === tool));
    canvas.classList.toggle('drawing', !!tool); draw();
  };
  root.querySelector('[data-act=undo]').onclick = () => { pending = null; ink.pop(); draw(); save(); };
  root.querySelector('[data-act=clear]').onclick = () => { pending = null; ink = []; draw(); save(); };
  canvas.addEventListener('pointerdown', (e) => {
    if (!tool) return;
    e.preventDefault(); canvas.setPointerCapture(e.pointerId);
    const p = norm(e);
    if (tool === 'angle') {
      pending ||= { type: 'angle', pts: [] };
      pending.pts.push(p);
      if (pending.pts.length === 3) { ink.push(pending); pending = null; save(); }
    } else pending = { type: tool, pts: [p, p] };
    draw();
  });
  canvas.addEventListener('pointermove', (e) => { if (pending && tool !== 'angle') { pending.pts[1] = norm(e); draw(); } });
  canvas.addEventListener('pointerup', () => {
    if (!pending || tool === 'angle') return;
    const [a, b] = pending.pts;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.01) { ink.push(pending); save(); }
    pending = null; draw();
  });

  // ---- ghost overlay
  let gd = null;
  const gctl = root.querySelector('.ghost-ctrl');
  if (ghost) {
    gctl.hidden = false;
    root.querySelector('.ghost-on').onchange = async (e) => {
      if (e.target.checked && !gd) {
        root.querySelector('.ghost-label').textContent = 'Loading reference…';
        gd = await ghost();
        if (!gd) { root.querySelector('.ghost-label').textContent = 'No reference video for this camera angle'; e.target.checked = false; return; }
        root.querySelector('.ghost-label').textContent = `Ghost: ${gd.title}`;
        g.src = URL.createObjectURL(gd.blob);
        await new Promise((r) => { g.onloadedmetadata = r; g.onerror = r; });
      }
      g.hidden = !e.target.checked; placeGhost(); syncGhost(true);
    };
    root.querySelector('.ghost-op').oninput = (e) => { g.style.opacity = e.target.value / 100; };
    g.style.opacity = 0.45;
  }
  // map a time in my video to the reference video through the matching key positions
  function mapT(t) {
    const keys = JUMPS.map(([k]) => k).filter((k) => Number.isFinite(times[k]) && Number.isFinite(gd.times[k]));
    if (!keys.length) return t;
    if (keys.length === 1) return gd.times[keys[0]] + (t - times[keys[0]]);
    let i = 0; while (i < keys.length - 2 && t > times[keys[i + 1]]) i++;
    const a = keys[i], b = keys[i + 1];
    const span = times[b] - times[a] || 1;
    return gd.times[a] + ((t - times[a]) / span) * (gd.times[b] - gd.times[a]);
  }
  function syncGhost(force) {
    if (!gd || g.hidden || !g.duration) return;
    const want = Math.max(0, Math.min(g.duration, mapT(v.currentTime)));
    if (v.paused) { if (!g.paused) g.pause(); if (force || Math.abs(g.currentTime - want) > 0.02) g.currentTime = want; return; }
    const rate = (mapT(v.currentTime + 0.05) - mapT(v.currentTime)) / 0.05;
    g.playbackRate = Math.max(0.0625, Math.min(4, rate * v.playbackRate));
    if (g.paused) g.play().catch(() => {});
    if (Math.abs(g.currentTime - want) > 0.08) g.currentTime = want;
  }
  function placeGhost() {
    if (!gd || !g.videoWidth) return;
    const W = stage.clientWidth, H = stage.clientHeight;
    const Hg = W * g.videoHeight / g.videoWidth;
    const { my, ref } = gd.align || {};
    let s = 1, tx = 0, ty = 0;
    if (my && ref && ref.bodyH > 0) {
      s = (my.bodyH * H) / (ref.bodyH * Hg);
      tx = my.ax * W - s * ref.ax * W; ty = my.ay * H - s * ref.ay * Hg;
    }
    Object.assign(g.style, { width: `${W}px`, height: `${Hg}px`, transform: `translate(${tx}px, ${ty}px) scale(${s})` });
  }

  return () => { v.pause(); g.pause(); URL.revokeObjectURL(url); if (g.src) URL.revokeObjectURL(g.src); };
}

// Where the golfer stands at address (feet midpoint and body height), normalized.
export function alignInfo(series, addressIdx) {
  const f = series?.[addressIdx];
  if (!f || !f.lm) return null;
  const ax = (f.lm[27][0] + f.lm[28][0]) / 2, ay = (f.lm[27][1] + f.lm[28][1]) / 2;
  return { ax, ay, bodyH: ay - f.lm[0][1] };
}
