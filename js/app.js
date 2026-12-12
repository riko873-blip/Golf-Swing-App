import { db, uid, exportLibrary, importLibrary } from './db.js';
import { analyzeSwing, summarize, VIEWS } from './analysis.js';
import { COLORS, renderFinding, renderKeyFrames, toBlob } from './render.js';

const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS_LABEL = { good: 'Good', watch: 'Watch', fix: 'Fix', info: 'Estimate', unknown: '?' };
const CLUBS = ['Driver', 'Fairway wood', 'Hybrid', 'Long iron', 'Mid iron', 'Short iron', 'Wedge', 'Other'];
const urls = new Set();
const objURL = (b) => { const u = URL.createObjectURL(b); urls.add(u); return u; };
const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

let settings = { handed: 'right', keepVideos: true };
let pose = null; // lazily imported so the library opens instantly
const getPose = () => (pose ||= import('./pose.js'));

async function loadSettings() {
  const s = await db.getSetting('settings');
  if (s) settings = { ...settings, ...s };
}

// ---------- routing
window.addEventListener('hashchange', route);
async function route() {
  urls.forEach((u) => URL.revokeObjectURL(u)); urls.clear();
  const [path, query] = (location.hash.slice(1) || '/').split('?');
  const params = new URLSearchParams(query || '');
  const parts = path.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  try {
    if (!parts.length) return await viewLibrary();
    if (parts[0] === 'new') return await viewNew(params.get('swing'));
    if (parts[0] === 'swing' && parts[1]) return await viewSwing(parts[1]);
    if (parts[0] === 'settings') return await viewSettings();
    location.hash = '#/';
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="card error"><h2>Something went wrong</h2><p>${esc(e.message)}</p><a class="btn" href="#/">Back to library</a></div>`;
  }
}

function topbar(title, { back, right = '' } = {}) {
  return `<header class="topbar">
    ${back ? `<a class="icon-btn" href="${back}" aria-label="Back">‹</a>` : '<span class="logo">⛳</span>'}
    <h1>${esc(title)}</h1>
    <div class="right">${right}</div>
  </header>`;
}

// ---------- library
async function viewLibrary() {
  const swings = await db.listSwings();
  app.innerHTML = `${topbar('My Swings', { right: '<a class="icon-btn" href="#/settings" aria-label="Settings">⚙︎</a>' })}
  <main>
    <a class="btn primary block" href="#/new">＋ New swing</a>
    ${swings.length ? '' : `<div class="card empty">
      <h2>No swings yet</h2>
      <p>Record or upload a video of your swing. Add more than one angle of the same swing (face-on and down-the-line work best) for a fuller picture.</p>
      ${filmingTips()}
    </div>`}
    <ul class="swing-list">${swings.map((s) => `
      <li><a class="swing-item" href="#/swing/${s.id}">
        <div class="thumb" data-key="${esc(s.angles?.[0]?.thumbKey || '')}"></div>
        <div class="meta">
          <div class="title">${esc(s.title)}</div>
          <div class="sub">${fmtDate(s.createdAt)}${s.club ? ` · ${esc(s.club)}` : ''} · ${s.angles?.length || 0} angle${s.angles?.length === 1 ? '' : 's'}</div>
          <div class="headline">${esc(s.summary?.headline || 'Not analyzed')}</div>
        </div>
        ${Number.isFinite(s.summary?.score) ? `<div class="score" style="--c:${scoreColor(s.summary.score)}">${s.summary.score}</div>` : ''}
      </a></li>`).join('')}
    </ul>
  </main>`;
  for (const el of app.querySelectorAll('.thumb[data-key]')) {
    const k = el.dataset.key; if (!k) continue;
    const b = await db.getBlob(k); if (b) el.style.backgroundImage = `url(${objURL(b)})`;
  }
}

const scoreColor = (s) => (s >= 75 ? COLORS.good : s >= 50 ? COLORS.watch : COLORS.fix);

function filmingTips() {
  return `<details class="tips"><summary>How to film for the best analysis</summary><ul>
    <li><b>Whole body in frame</b>, head to feet, with some space above your hands at the top.</li>
    <li><b>Camera at hip height</b>, phone held still or on a tripod, about 3–4 m away.</li>
    <li><b>Face-on:</b> camera straight in front of your chest, square to you.</li>
    <li><b>Down-the-line:</b> camera behind your hands, pointing along your target line.</li>
    <li>Good light, plain background, fitted clothes. Slow-motion (120/240 fps) gives smoother key frames.</li>
    <li>Start recording a second before you address the ball. Short clips analyze faster.</li>
  </ul></details>`;
}

// ---------- new swing / add angles
async function viewNew(existingId) {
  const existing = existingId ? await db.getSwing(existingId) : null;
  const rows = [];
  app.innerHTML = `${topbar(existing ? 'Add angles' : 'New swing', { back: existing ? `#/swing/${existing.id}` : '#/' })}
  <main>
    <form id="f" class="card">
      ${existing ? `<p class="muted">Adding videos to <b>${esc(existing.title)}</b>.</p>` : `
      <label>Name <input name="title" placeholder="e.g. Range session, 7 iron" value="${esc(`Swing ${new Date().toLocaleDateString()}`)}"></label>
      <div class="row2">
        <label>Club <select name="club">${CLUBS.map((c) => `<option>${c}</option>`).join('')}</select></label>
        <label>Hand <select name="handed"><option value="right" ${settings.handed === 'right' ? 'selected' : ''}>Right-handed</option><option value="left" ${settings.handed === 'left' ? 'selected' : ''}>Left-handed</option></select></label>
      </div>
      <label>Notes <textarea name="notes" rows="2" placeholder="Ball flight, how it felt, what you're working on"></textarea></label>`}
      <h3>Videos of this swing</h3>
      <p class="muted small">One video per camera angle. Each clip should show the swing from address to at least the top of the backswing.</p>
      <div id="angles"></div>
      <button type="button" class="btn" id="addAngle">＋ Add another angle</button>
      <button type="submit" class="btn primary block" id="go" disabled>Analyze swing</button>
    </form>
    ${filmingTips()}
    <div id="progress"></div>
  </main>`;
  const anglesEl = $('#angles');
  const addRow = () => {
    const id = uid();
    const row = document.createElement('div');
    row.className = 'angle-row';
    row.innerHTML = `
      <div class="preview"><span>No video</span></div>
      <div class="ctl">
        <div class="file-btns">
          <label class="btn small">Choose video<input type="file" accept="video/*" hidden></label>
          <label class="btn small">Record<input type="file" accept="video/*" capture="environment" hidden></label>
        </div>
        <select class="view">${Object.entries(VIEWS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <button type="button" class="link remove">Remove</button>
      </div>`;
    const r = { id, el: row, file: null };
    rows.push(r);
    for (const inp of row.querySelectorAll('input[type=file]')) {
      inp.addEventListener('change', () => {
        const f = inp.files[0]; if (!f) return;
        r.file = f;
        row.querySelector('.preview').innerHTML = `<video src="${objURL(f)}#t=0.1" muted playsinline preload="metadata"></video><span>${esc(f.name)}</span>`;
        $('#go').disabled = !rows.some((x) => x.file);
      });
    }
    row.querySelector('.remove').addEventListener('click', () => {
      rows.splice(rows.indexOf(r), 1); row.remove();
      $('#go').disabled = !rows.some((x) => x.file);
    });
    anglesEl.appendChild(row);
  };
  addRow();
  $('#addAngle').addEventListener('click', addRow);

  $('#f').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const todo = rows.filter((r) => r.file);
    if (!todo.length) return;
    ev.target.querySelectorAll('input,select,textarea,button').forEach((e) => { e.disabled = true; });
    const swing = existing || {
      id: uid(), createdAt: Date.now(), title: fd.get('title') || 'Swing', club: fd.get('club'),
      handed: fd.get('handed') || settings.handed, notes: fd.get('notes') || '', angles: [],
    };
    const prog = $('#progress');
    prog.innerHTML = `<div class="card"><h3>Analyzing…</h3><p class="muted small">This runs on your phone; keep this screen open. Roughly 10–40 seconds per video.</p><div id="bars"></div></div>`;
    prog.scrollIntoView({ behavior: 'smooth' });
    const bars = $('#bars');
    navigator.storage?.persist?.();
    for (const [i, r] of todo.entries()) {
      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.innerHTML = `<div class="bar-label">Angle ${i + 1}: <span>loading pose model…</span></div><div class="bar-track"><div class="bar-fill"></div></div>`;
      bars.appendChild(bar);
      const set = (txt, p) => { bar.querySelector('span').textContent = txt; if (p != null) bar.querySelector('.bar-fill').style.width = `${Math.round(p * 100)}%`; };
      const angle = { id: uid(), viewChoice: r.el.querySelector('.view').value, fileName: r.file.name };
      try {
        await processAngle(swing, angle, r.file, set);
        swing.angles.push(angle);
        set(angle.error ? `⚠️ ${angle.error}` : `done (${VIEWS[angle.view]})`, 1);
      } catch (e) {
        console.error(e);
        set(`⚠️ ${e.message}`, 1);
        angle.error = e.message;
        swing.angles.push(angle);
      }
    }
    swing.summary = summarize(swing.angles.filter((a) => !a.error));
    await db.putSwing(swing);
    location.hash = `#/swing/${swing.id}`;
  });
}

async function captureKeyImages(video, frames, phases) {
  const { seek, grab } = await getPose();
  const imgs = {}, fr = {};
  for (const k of ['address', 'mid', 'top']) {
    const idx = phases[k];
    if (idx == null || idx < 0 || !frames[idx]) continue;
    await seek(video, frames[idx].t);
    imgs[k] = grab(video, 1280);
    fr[k] = frames[idx];
  }
  return { imgs, fr };
}

// Track, analyze and render images for one angle. Mutates `angle`.
async function processAngle(swing, angle, file, set, customPhases) {
  const P = await getPose();
  set('loading pose model…', 0);
  await P.getLandmarker();
  const video = await P.loadVideo(file);
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) throw new Error('Could not read the video size.');
  let frames;
  if (customPhases && angle.seriesKey) {
    frames = JSON.parse(await (await db.getBlob(angle.seriesKey)).text());
  } else {
    set('tracking your body…', 0);
    frames = await P.trackVideo(video, { onProgress: (p) => set('tracking your body…', p * 0.9) });
  }
  set('measuring…', 0.92);
  const res = analyzeSwing(frames, { width: w, height: h, handed: swing.handed, view: angle.viewChoice, phases: customPhases });
  Object.assign(angle, { width: w, height: h, duration: video.duration });
  angle.warning = video.duration > 12 ? 'This clip is long, so frames were sampled sparsely. For sharper key frames, trim the video to just the swing.' : null;
  if (res.error) { angle.error = res.error; angle.findings = []; return; }
  delete angle.error;
  set('drawing photo evidence…', 0.95);
  const { imgs, fr } = await captureKeyImages(video, frames, res.phases);
  const p = `${swing.id}:${angle.id}`;
  for (const f of res.findings) {
    const c = renderFinding(f, imgs, fr, w, h);
    f.imageKey = `${p}:f:${f.id}`;
    await db.putBlob(f.imageKey, await toBlob(c));
  }
  const kf = renderKeyFrames(imgs, fr, w, h);
  if (kf) { angle.keyFramesKey = `${p}:keyframes`; await db.putBlob(angle.keyFramesKey, await toBlob(kf)); }
  if (imgs.top) {
    const t = document.createElement('canvas'); const s = 160 / Math.max(imgs.top.width, imgs.top.height);
    t.width = imgs.top.width * s; t.height = imgs.top.height * s;
    t.getContext('2d').drawImage(imgs.top, 0, 0, t.width, t.height);
    angle.thumbKey = `${p}:thumb`; await db.putBlob(angle.thumbKey, await toBlob(t, 0.7));
  }
  if (!customPhases) {
    angle.seriesKey = `${p}:series`;
    await db.putBlob(angle.seriesKey, new Blob([JSON.stringify(frames)], { type: 'application/json' }));
    if (settings.keepVideos && !angle.videoKey) { angle.videoKey = `${p}:video`; await db.putBlob(angle.videoKey, file); }
  }
  Object.assign(angle, {
    view: res.view, phases: res.phases, metrics: res.metrics,
    times: { address: frames[res.phases.address]?.t, mid: frames[res.phases.mid]?.t, top: frames[res.phases.top]?.t },
    findings: res.findings,
  });
  URL.revokeObjectURL(video.src);
}

// ---------- swing detail
async function viewSwing(id) {
  const sw = await db.getSwing(id);
  if (!sw) { location.hash = '#/'; return; }
  const s = sw.summary || summarize(sw.angles);
  const good = sw.angles.filter((a) => !a.error);
  app.innerHTML = `${topbar(sw.title, { back: '#/', right: `<button class="icon-btn" id="del" aria-label="Delete">🗑</button>` })}
  <main>
    <p class="muted">${fmtDate(sw.createdAt)}${sw.club ? ` · ${esc(sw.club)}` : ''} · ${sw.handed === 'left' ? 'Left' : 'Right'}-handed</p>
    ${sw.notes ? `<p class="notes">${esc(sw.notes)}</p>` : ''}
    <section class="card summary">
      <div class="sum-head">
        ${Number.isFinite(s.score) ? `<div class="score big" style="--c:${scoreColor(s.score)}">${s.score}</div>` : ''}
        <div><h2>${esc(s.headline)}</h2>
        <div class="counts">${['fix', 'watch', 'good'].map((k) => `<span class="pill ${k}">${s.counts?.[k] || 0} ${STATUS_LABEL[k]}</span>`).join('')}</div></div>
      </div>
      ${s.priorities?.length ? `<h3>Work on</h3><ol>${s.priorities.map((f) => `<li><a href="#" data-jump="${f.angleId}:${f.id}">${esc(f.title)}</a> <span class="muted small">(${esc(f.value)}, ${esc(VIEWS[f.view] || f.view)})</span></li>`).join('')}</ol>` : ''}
      ${s.hints?.length ? `<p class="muted small">💡 ${s.hints.map(esc).join(' ')}</p>` : ''}
      ${s.strengths?.length ? `<h3>Doing well</h3><ul>${s.strengths.map((f) => `<li>${esc(f.title)}</li>`).join('')}</ul>` : ''}
    </section>
    ${good.length > 1 ? `<nav class="tabs">${good.map((a, i) => `<a href="#" data-jump="${a.id}">${esc(VIEWS[a.view])}${good.filter((b) => b.view === a.view).length > 1 ? ` ${i + 1}` : ''}</a>`).join('')}</nav>` : ''}
    ${sw.angles.map((a) => angleSection(sw, a)).join('')}
    <a class="btn block" href="#/new?swing=${sw.id}">＋ Add another angle of this swing</a>
    <p class="disclaimer">Measurements come from AI pose estimation on a single camera per angle. Treat them as a guide, and check the photos: if a key frame looks wrong, use “Adjust key frames”.</p>
  </main>`;

  for (const el of app.querySelectorAll('img[data-key]')) {
    const b = await db.getBlob(el.dataset.key); if (b) el.src = objURL(b);
  }
  for (const el of app.querySelectorAll('[data-jump]')) el.addEventListener('click', (e) => {
    e.preventDefault(); document.getElementById(`a-${el.dataset.jump.replace(':', '-')}`)?.scrollIntoView({ behavior: 'smooth' });
  });
  $('#del').addEventListener('click', async () => {
    if (!confirm(`Delete "${sw.title}" and all its videos and images?`)) return;
    await db.deleteSwing(sw.id); location.hash = '#/';
  });
  for (const a of sw.angles) wireAngle(sw, a);
}

function angleSection(sw, a) {
  if (a.error) return `<section class="card angle" id="a-${a.id}"><h2>${esc(a.fileName || 'Video')}</h2><p class="error">⚠️ ${esc(a.error)}</p>
    <button class="btn small" data-remove-angle="${a.id}">Remove this video</button></section>`;
  return `<section class="angle" id="a-${a.id}">
    <h2 class="angle-title">${esc(VIEWS[a.view])} view <span class="muted small">${a.viewChoice === 'auto' ? '(auto-detected)' : ''}</span></h2>
    ${a.warning ? `<p class="muted small">⚠️ ${esc(a.warning)}</p>` : ''}
    ${a.keyFramesKey ? `<figure class="card keyframes"><img data-key="${a.keyFramesKey}" alt="Address, halfway back and top of backswing"><figcaption>Key positions found in your video. Backswing time ${a.metrics?.backswingTime?.toFixed(2) ?? '–'} s.</figcaption></figure>` : ''}
    ${(a.findings || []).map((f) => `
      <article class="card finding ${f.status}" id="a-${a.id}-${f.id}">
        <header><span class="pill ${f.status}">${STATUS_LABEL[f.status]}</span><h3>${esc(f.title)}</h3><span class="value">${esc(f.value)}</span></header>
        ${f.imageKey ? `<img data-key="${f.imageKey}" alt="Annotated frame for ${esc(f.title)}" loading="lazy">` : ''}
        <p>${esc(f.text)}</p>
        <p class="muted small">Target: ${esc(f.target)}</p>
        ${f.drill ? `<div class="drill"><b>Drill:</b> ${esc(f.drill)}</div>` : ''}
        ${f.note ? `<p class="muted small">${esc(f.note)}</p>` : ''}
      </article>`).join('')}
    <details class="card adjust" data-angle="${a.id}">
      <summary>Adjust key frames or camera angle</summary>
      <div class="adjust-body">
        <label>Camera angle <select class="view">${Object.entries(VIEWS).map(([k, v]) => `<option value="${k}" ${k === (a.viewChoice === 'auto' ? 'auto' : a.view) ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        ${a.videoKey ? `<video class="adj-video" playsinline muted controls preload="metadata"></video>
        <div class="row2"><button class="btn small" data-set="address">Set address here</button><button class="btn small" data-set="top">Set top here</button></div>
        <p class="muted small">Address <b class="t-address">${a.times?.address?.toFixed(2)}s</b> · Top <b class="t-top">${a.times?.top?.toFixed(2)}s</b></p>`
        : '<p class="muted small">The original video was not kept, so only the camera angle can be changed.</p>'}
        <button class="btn primary small reanalyze">Re-analyze</button>
        <span class="status muted small"></span>
      </div>
    </details>
  </section>`;
}

function wireAngle(sw, a) {
  const rm = app.querySelector(`[data-remove-angle="${a.id}"]`);
  if (rm) rm.addEventListener('click', async () => {
    sw.angles = sw.angles.filter((x) => x !== a);
    sw.summary = summarize(sw.angles.filter((x) => !x.error));
    await db.putSwing(sw); route();
  });
  const box = app.querySelector(`details.adjust[data-angle="${a.id}"]`);
  if (!box) return;
  let times = { ...a.times };
  box.addEventListener('toggle', async () => {
    const v = box.querySelector('video');
    if (box.open && v && !v.src && a.videoKey) {
      const b = await db.getBlob(a.videoKey);
      if (b) { v.src = objURL(b); v.addEventListener('loadedmetadata', () => { v.currentTime = times.top ?? 0; }, { once: true }); }
    }
  });
  for (const btn of box.querySelectorAll('[data-set]')) btn.addEventListener('click', () => {
    const v = box.querySelector('video');
    times[btn.dataset.set] = v.currentTime;
    box.querySelector(`.t-${btn.dataset.set}`).textContent = `${v.currentTime.toFixed(2)}s`;
  });
  box.querySelector('.reanalyze').addEventListener('click', async () => {
    const status = box.querySelector('.status');
    const btn = box.querySelector('.reanalyze'); btn.disabled = true;
    try {
      a.viewChoice = box.querySelector('select.view').value;
      const series = JSON.parse(await (await db.getBlob(a.seriesKey)).text());
      const nearest = (t) => series.reduce((best, f, i) => (f.lm && Math.abs(f.t - t) < Math.abs(series[best].t - t) ? i : best), a.phases.address);
      const ad = nearest(times.address), tp = nearest(times.top);
      if (tp <= ad) throw new Error('The top must come after address.');
      const phases = { ...a.phases, address: ad, top: tp, mid: Math.round((ad + tp) / 2) };
      const file = a.videoKey ? await db.getBlob(a.videoKey) : null;
      if (!file) {
        // no video: recompute numbers only; keep existing images
        const res = analyzeSwing(series, { width: a.width, height: a.height, handed: sw.handed, view: a.viewChoice, phases: a.phases });
        const imgs = Object.fromEntries((a.findings || []).map((f) => [f.id, f.imageKey]));
        Object.assign(a, { view: res.view, metrics: res.metrics, findings: res.findings.map((f) => ({ ...f, imageKey: imgs[f.id] })) });
      } else {
        for (const f of a.findings || []) if (f.imageKey) await db.deleteBlob(f.imageKey);
        await processAngle(sw, a, file, (t) => { status.textContent = t; }, phases);
      }
      sw.summary = summarize(sw.angles.filter((x) => !x.error));
      await db.putSwing(sw);
      route();
    } catch (e) { status.textContent = `⚠️ ${e.message}`; btn.disabled = false; }
  });
}

// ---------- settings
async function viewSettings() {
  const est = (await navigator.storage?.estimate?.()) || {};
  const mb = (n) => (n / 1048576).toFixed(0);
  app.innerHTML = `${topbar('Settings', { back: '#/' })}
  <main>
    <section class="card">
      <label>I swing <select id="handed"><option value="right">Right-handed</option><option value="left">Left-handed</option></select></label>
      <label class="check"><input type="checkbox" id="keep"> Keep original videos (lets you re-check key frames later; uses more space)</label>
    </section>
    <section class="card">
      <h3>Backup</h3>
      <p class="muted small">Your swings are stored only on this device${est.usage ? ` (using about ${mb(est.usage)} MB)` : ''}. Save a backup file to keep them safe or move them to another phone or computer.</p>
      <div class="row2"><button class="btn" id="exp">Export (photos & results)</button><button class="btn" id="expv">Export with videos</button></div>
      <label class="btn block">Import backup<input type="file" id="imp" accept="application/json,.json" hidden></label>
      <p class="status muted small" id="bstatus"></p>
    </section>
    <section class="card">
      <h3>Install on your phone</h3>
      <p class="small"><b>iPhone:</b> open this page in Safari, tap Share, then “Add to Home Screen”.<br><b>Android:</b> in Chrome, tap ⋮ then “Install app” or “Add to Home screen”.</p>
      ${filmingTips()}
    </section>
    <p class="disclaimer">Golf Swing Coach runs pose estimation on your device with Google MediaPipe. Videos never leave your phone.</p>
  </main>`;
  $('#handed').value = settings.handed;
  $('#keep').checked = settings.keepVideos;
  const save = () => db.setSetting('settings', settings);
  $('#handed').addEventListener('change', (e) => { settings.handed = e.target.value; save(); });
  $('#keep').addEventListener('change', (e) => { settings.keepVideos = e.target.checked; save(); });
  const dl = async (includeVideos) => {
    $('#bstatus').textContent = 'Preparing backup…';
    const blob = await exportLibrary({ includeVideos });
    const name = `golf-swings-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Golf swing backup' }); $('#bstatus').textContent = ''; return; } catch { /* fall through to download */ }
    }
    const a = document.createElement('a'); a.href = objURL(blob); a.download = name; a.click();
    $('#bstatus').textContent = `Saved ${name} (${(blob.size / 1048576).toFixed(1)} MB).`;
  };
  $('#exp').addEventListener('click', () => dl(false));
  $('#expv').addEventListener('click', () => dl(true));
  $('#imp').addEventListener('change', async (e) => {
    try { const n = await importLibrary(e.target.files[0]); $('#bstatus').textContent = `Imported ${n} swing${n === 1 ? '' : 's'}.`; } catch (err) { $('#bstatus').textContent = `⚠️ ${err.message}`; }
  });
}

// ---------- boot
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js');
loadSettings().then(route);
