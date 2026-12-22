import { db, uid, exportLibrary, importLibrary } from './db.js';
import { analyzeSwing, summarize, findSwings, VIEWS, STYLES } from './analysis.js';
import { analyzePutt, isPutt, kindOf } from './putting.js';
import * as sync from './sync.js';
import { OUTCOMES, explainOutcome, patterns } from './outcomes.js';
import { dashboardHTML, filterSwings, analyzed } from './home.js';
import { COLORS, renderFinding, renderKeyFrames, toBlob } from './render.js';
import { navBar, viewScores, viewRound, viewPlay, viewCard } from './golf.js';
import { icon, brandMark } from './icons.js';

const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS_LABEL = { good: 'Good', watch: 'Watch', fix: 'Fix', info: 'Estimate', unknown: '?' };
const CLUBS = ['Driver', 'Fairway wood', 'Hybrid', 'Long iron', 'Mid iron', 'Short iron', 'Wedge', 'Other'];
const urls = new Set();
const objURL = (b) => { const u = URL.createObjectURL(b); urls.add(u); return u; };
const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

let settings = { handed: 'right', keepVideos: true, style: 'mayson', goals: [] };
const filters = { club: '', outcome: '', days: 0 };
let libKind = 'full'; // which side of the library is showing: full swings or putts
const home = () => (libKind === 'putt' ? '#/?kind=putt' : '#/');
let pose = null; // lazily imported so the library opens instantly
const getPose = () => (pose ||= import('./pose.js'));

async function loadSettings() {
  const s = await db.getSetting('settings');
  if (s) settings = { ...settings, ...s };
  // one-time switch to the Chris Mayson style (Erik's chosen coach)
  if (!settings.styleV2) { settings.style = 'mayson'; settings.styleV2 = true; await db.setSetting('settings', settings); }
}

// ---------- routing
window.addEventListener('hashchange', route);
async function route() {
  urls.forEach((u) => URL.revokeObjectURL(u)); urls.clear();
  if (practiceStop && !location.hash.startsWith('#/practice')) { const f = practiceStop; practiceStop = null; f(); }
  const [path, query] = (location.hash.slice(1) || '/').split('?');
  const params = new URLSearchParams(query || '');
  const parts = path.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  try {
    if (!parts.length) { libKind = params.get('kind') === 'putt' ? 'putt' : 'full'; return await viewLibrary(); }
    if (parts[0] === 'new') return await viewNew(params.get('swing'), params.get('kind'));
    if (parts[0] === 'swing' && parts[1]) return await viewSwing(parts[1]);
    if (parts[0] === 'settings') return await viewSettings();
    if (parts[0] === 'compare') return await viewCompare(params);
    if (parts[0] === 'connect') return await viewConnect(params);
    if (parts[0] === 'progress') return await viewExtra('progress', params);
    if (parts[0] === 'drills') return await viewExtra('drills', params);
    if (parts[0] === 'practice') return await viewPractice();
    if (parts[0] === 'scores') return await viewScores(golfCtx());
    if (parts[0] === 'round' && parts[1]) return await viewRound(golfCtx(), parts[1]);
    if (parts[0] === 'play') return await viewPlay(golfCtx(), params);
    if (parts[0] === 'card') return await viewCard(golfCtx(), params);
    location.hash = '#/';
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="card error"><h2>Something went wrong</h2><p>${esc(e.message)}</p><a class="btn" href="#/">Back to library</a></div>`;
  }
}

const golfCtx = () => ({ app, topbar, syncBadge, wireSyncBtn, objURL, alertMsg });

function topbar(title, { back, right = '' } = {}) {
  return `<header class="topbar">
    ${back ? `<a class="icon-btn" href="${back}" aria-label="Back">${icon('back')}</a>` : brandMark()}
    <h1>${esc(title)}</h1>
    <div class="right">${right}</div>
  </header>`;
}

// ---------- library
async function viewLibrary() {
  const putt = libKind === 'putt', noun = putt ? 'putt' : 'swing', newHref = putt ? '#/new?kind=putt' : '#/new';
  const swings = (await db.listSwings()).filter((s) => kindOf(s) === libKind);
  if (OUTCOMES[filters.outcome] && !!OUTCOMES[filters.outcome].putt !== putt) filters.outcome = '';
  if (putt) filters.club = '';
  const mine = swings.filter((s) => !s.reference);
  const clubs = [...new Set(swings.map((s) => s.club).filter(Boolean))];
  app.innerHTML = `${topbar(putt ? 'My Putts' : 'My Swings', { right: `${syncBadge()}<a class="icon-btn" href="#/settings" aria-label="Settings">${icon('settings')}</a>` })}
  <main>
    <nav class="kind-switch" aria-label="What to show"><a href="#/" class="${putt ? '' : 'on'}"${putt ? '' : ' aria-current="page"'}>Full swing</a><a href="#/?kind=putt" class="${putt ? 'on' : ''}"${putt ? ' aria-current="page"' : ''}>Putting</a></nav>
    ${mine.length ? dashboardHTML(mine, settings.goals || [], libKind) : `<a class="btn primary block" href="${newHref}">${icon('record')} Record a ${noun}</a>
    <div class="card empty">
      <h2>No ${noun}s yet</h2>
      <p>${putt ? 'Record or upload a video of a putt. Face-on measures your stroke (tempo, head, shoulders, follow-through). Down-the-line checks your setup.' : 'Record or upload a video of your swing. Add more than one angle of the same swing (face-on and down-the-line work best) for a fuller picture.'}</p>
      ${filmingTips(putt)}
    </div>`}
    ${swings.length && !sync.state.enabled ? `<a class="card sync-off" href="#/settings"><b>⚠︎ Sync is off on this device.</b> These ${noun}s are only on this device and won't show on your other devices. Tap to connect to your home server.</a>` : ''}
    ${patternsCard(mine, putt)}
    ${swings.length ? `<div class="list-head"><h2>All ${noun}s</h2><a class="btn small" href="${newHref}">${icon('plus')} New</a></div>
    <div class="filters">
      ${putt ? '' : `<select id="fClub" aria-label="Club"><option value="">All clubs</option>${clubs.map((c) => `<option ${filters.club === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`}
      <select id="fOutcome" aria-label="Shot result"><option value="">All results</option><option value="bad">${putt ? 'Missed putts' : 'Bad shots'}</option>${Object.entries(OUTCOMES).filter(([k, o]) => k && !!o.putt === putt).map(([k, o]) => `<option value="${k}">${o.label}</option>`).join('')}<option value="none">Not tagged</option></select>
      <select id="fDays" aria-label="Date"><option value="0">Any date</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select>
    </div>` : ''}
    <ul class="swing-list" id="list"></ul>
  </main>${navBar('swings')}`;
  app.querySelector('main').classList.add('with-nav', 'lib');
  wireSyncBtn();
  const renderList = async () => {
    const list = filterSwings(swings, filters);
    $('#list').innerHTML = list.length ? list.map((s) => `
      <li><a class="swing-item" href="#/swing/${s.id}">
        <div class="thumb" data-key="${esc(s.angles?.[0]?.thumbKey || '')}"></div>
        <div class="meta">
          <div class="title">${esc(s.title)}</div>
          <div class="sub">${fmtDate(s.createdAt)}${s.club ? ` · ${esc(s.club)}` : ''}${s.distance ? ` · ${esc(s.distance)} ft` : ''} · ${s.angles?.length || 0} angle${s.angles?.length === 1 ? '' : 's'}</div>
          <div class="headline">${s.reference ? '<span class="chip ref">★ Reference</span> ' : ''}${s.outcome ? `<span class="chip ${OUTCOMES[s.outcome]?.good ? 'good' : 'bad'}">${esc(OUTCOMES[s.outcome]?.label || s.outcome)}</span> ` : ''}${esc(s.summary?.headline || 'Not analyzed')}</div>
        </div>
        ${Number.isFinite(s.summary?.score) ? `<div class="score" style="--c:${scoreColor(s.summary.score)};--p:${s.summary.score}">${s.summary.score}</div>` : ''}
      </a></li>`).join('') : (swings.length ? `<li class="muted small">No ${noun}s match these filters.</li>` : '');
    for (const el of app.querySelectorAll('.thumb[data-key]')) {
      const k = el.dataset.key; if (!k) continue;
      const b = await db.getBlob(k); if (b) el.style.backgroundImage = `url(${objURL(b)})`;
    }
  };
  if ($('#fOutcome')) {
    $('#fOutcome').value = filters.outcome; $('#fDays').value = String(filters.days);
    if ($('#fClub')) $('#fClub').onchange = (e) => { filters.club = e.target.value; renderList(); };
    $('#fOutcome').onchange = (e) => { filters.outcome = e.target.value; renderList(); };
    $('#fDays').onchange = (e) => { filters.days = +e.target.value; renderList(); };
  }
  wireGoalButtons();
  for (const g of app.querySelectorAll('.spark .pt')) g.addEventListener('click', () => { $('.spark-tip').textContent = g.dataset.tip; });
  for (const g of app.querySelectorAll('.spark .pt')) g.addEventListener('mouseenter', () => { $('.spark-tip').textContent = g.dataset.tip; });
  await renderList();
}

function wireGoalButtons() {
  for (const b of app.querySelectorAll('[data-goal]')) b.addEventListener('click', async () => {
    settings.goals = [...(settings.goals || []).filter((g) => g.id !== b.dataset.goal), { id: b.dataset.goal, title: b.dataset.title, n: 4, m: 5 }];
    await db.setSetting('settings', settings);
    alertMsg(`Goal set: ${b.dataset.title} good in 4 of your last 5 ${b.dataset.goal.startsWith('putt-') ? 'putts' : 'swings'}.`);
    route();
  });
  for (const b of app.querySelectorAll('[data-ungoal]')) b.addEventListener('click', async () => {
    settings.goals = (settings.goals || []).filter((g) => g.id !== b.dataset.ungoal);
    await db.setSetting('settings', settings);
    route();
  });
}

// ---------- practice mode: one long session, every swing found and saved
let practiceStop = null;
async function viewPractice() {
  app.innerHTML = `${topbar('Practice mode', { back: '#/' })}
  <main>
    <section class="card">
      <p class="small">Prop your phone up, film your whole range session, and the app finds every swing, saves each one and (live) tells you one thing after each shot.</p>
      <div class="row2">
        <label>Club <select id="pClub">${CLUBS.map((c) => `<option>${c}</option>`).join('')}</select></label>
        <label>Camera angle <select id="pView">${Object.entries(VIEWS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      </div>
      <label class="check"><input type="checkbox" id="pSpeak" checked> Speak feedback after each swing</label>
      <button class="btn primary block" id="pLive">● Start live session</button>
      <label class="btn block">Upload a session video<input type="file" id="pFile" accept="video/*" hidden></label>
    </section>
    <section class="card" id="pStage" hidden>
      <div class="live-wrap"><video id="pCam" playsinline muted autoplay></video><div class="live-badge" id="pBadge">● REC</div></div>
      <p id="pSay" class="live-say">Get into position. Swings are detected automatically.</p>
      <button class="btn block" id="pEnd">■ Stop and save swings</button>
    </section>
    <div id="pProg"></div>
  </main>`;
  const P = await getPose();
  const opts = () => ({ club: $('#pClub').value, view: $('#pView').value });
  $('#pFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const o = opts();
    const prog = progressBox('Finding your swings…');
    try {
      prog.set('loading pose model…', 0);
      const video = await P.loadVideo(f);
      const dur = video.duration;
      const frames = await P.trackVideo(video, { fps: 8, maxFrames: Math.ceil(dur * 8) + 2, onProgress: (p) => prog.set('scanning the session…', p) });
      const segs = findSwings(frames, video.videoWidth, video.videoHeight);
      URL.revokeObjectURL(video.src);
      await saveSession(f, segs, o, prog);
    } catch (err) { console.error(err); prog.set(`⚠️ ${err.message}`); }
  });
  $('#pLive').addEventListener('click', () => startLive(P, opts()).catch((err) => { console.error(err); alertMsg(`Camera: ${err.message}`); }));
}

function progressBox(title) {
  const box = $('#pProg');
  box.innerHTML = `<div class="card"><h3>${esc(title)}</h3><div class="bar"><div class="bar-label"><span>…</span></div><div class="bar-track"><div class="bar-fill"></div></div></div><ul class="small" id="pList"></ul></div>`;
  box.scrollIntoView({ behavior: 'smooth' });
  return {
    set: (t, p) => { box.querySelector('span').textContent = t; if (p != null) box.querySelector('.bar-fill').style.width = `${Math.round(p * 100)}%`; },
    add: (html) => { const li = document.createElement('li'); li.innerHTML = html; $('#pList').appendChild(li); },
  };
}

async function saveSession(file, segs, o, prog) {
  if (!segs.length) { prog.set('No swings found. Make sure your whole body is in the frame and the hands go above the shoulders.', 1); return; }
  const P = await getPose();
  const stamp = new Date().toLocaleDateString([], { month: 'short', day: 'numeric' });
  for (const [i, sg] of segs.entries()) {
    const label = `Swing ${i + 1} of ${segs.length}`;
    const swing = { id: uid(), createdAt: Date.now() + i, title: `Practice ${stamp} · ${i + 1}`, club: o.club, handed: settings.handed, style: settings.style, outcome: '', notes: 'From practice mode', practice: true, angles: [] };
    const angle = { id: uid(), viewChoice: o.view, fileName: file.name || 'practice' };
    let clip = null;
    if (settings.keepVideos) { prog.set(`${label}: cutting the clip…`, i / segs.length); clip = await P.cutClip(file, sg.start, sg.end).catch(() => null); }
    if (!clip) angle.trim = { start: sg.start, end: sg.end };
    await processAngle(swing, angle, clip || file, (t, p) => prog.set(`${label}: ${t}`, (i + (p || 0)) / segs.length), undefined, { keepVideo: !!clip });
    swing.angles.push(angle);
    swing.summary = summarize(swing.angles.filter((x) => !x.error));
    await db.putSwing(swing);
    prog.add(angle.error ? `${label}: ⚠️ ${esc(angle.error)}` : `<a href="#/swing/${swing.id}">${esc(swing.title)}</a> · score ${swing.summary.score ?? '–'}`);
  }
  prog.set(`Done: ${segs.length} swing${segs.length === 1 ? '' : 's'} saved to your library.`, 1);
}

function say(text) {
  $('#pSay') && ($('#pSay').textContent = text);
  if (!$('#pSpeak')?.checked || !window.speechSynthesis) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

async function startLive(P, o) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false });
  const cam = $('#pCam'); cam.srcObject = stream;
  $('#pStage').hidden = false; $('#pLive').disabled = true;
  await cam.play().catch(() => {});
  await P.getLandmarker();
  const mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((m) => window.MediaRecorder?.isTypeSupported(m));
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6e6 } : undefined);
  const chunks = []; rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const t0 = performance.now();
  rec.start(1000);
  try { await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  const buf = [], segs = [];
  let running = true, lastEnd = 0, lastCheck = 0;
  say('Recording. Swing whenever you are ready.');
  const loop = async () => {
    if (!running) return;
    if (cam.readyState >= 2) {
      const t = (performance.now() - t0) / 1000;
      const p = await P.detectLive(cam);
      buf.push({ t, lm: p?.lm || null, wlm: p?.wlm || null });
      while (buf.length && buf[0].t < t - 8) buf.shift();
      if (t - lastCheck > 0.5) {
        lastCheck = t;
        const win = buf.filter((f) => f.t > lastEnd);
        const found = findSwings(win, cam.videoWidth, cam.videoHeight)[0];
        if (found && t - found.impact > 1.2) {
          lastEnd = found.impact + 1.0;
          const sg = { start: found.start, end: Math.min(found.end, t) };
          segs.push(sg);
          const frames = buf.filter((f) => f.t >= sg.start && f.t <= sg.end);
          const res = analyzeSwing(frames, { width: cam.videoWidth, height: cam.videoHeight, handed: settings.handed, style: settings.style, view: o.view });
          say(liveLine(segs.length, res));
        }
      }
    }
    requestAnimationFrame(loop);
  };
  loop();
  practiceStop = async () => {
    running = false;
    const done = new Promise((r) => { rec.onstop = r; });
    rec.stop(); await done;
    stream.getTracks().forEach((tr) => tr.stop());
    $('#pStage').hidden = true;
    const file = new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] });
    const prog = progressBox(`Saving ${segs.length} swing${segs.length === 1 ? '' : 's'}…`);
    await saveSession(file, segs, o, prog);
  };
  $('#pEnd').onclick = () => { const f = practiceStop; practiceStop = null; f?.(); };
}

function liveLine(n, res) {
  if (!res || res.error) return `Swing ${n}. I could not see you clearly. Keep your whole body in the frame.`;
  const ratio = res.findings.find((f) => f.id === 'tempo-ratio');
  const worst = res.findings.filter((f) => f.status === 'fix' || f.status === 'watch').sort((a, b) => (a.status === 'fix' ? 0 : 1) - (b.status === 'fix' ? 0 : 1) || a.priority - b.priority)[0];
  const tempo = ratio && res.metrics.tempoRatio ? ` Tempo ${res.metrics.tempoRatio.toFixed(1)} to 1.` : '';
  return worst ? `Swing ${n}. ${worst.title}: ${worst.status === 'fix' ? 'needs work' : 'watch it'}.${tempo}` : `Swing ${n}. Looks good.${tempo}`;
}

// ---------- progress per check, drill library
async function viewExtra(kind, params) {
  const X = await import('./extras.js');
  const k = params.get('kind') === 'putt' || params.get('for')?.startsWith('putt-') ? 'putt' : 'full';
  const mine = (await db.listSwings()).filter((s) => !s.reference && kindOf(s) === k);
  app.innerHTML = `${topbar(kind === 'progress' ? 'Each check over time' : k === 'putt' ? 'Putting drills' : 'Drill library', { back: k === 'putt' ? '#/?kind=putt' : '#/' })}
  <main>${kind === 'progress' ? X.progressHTML(mine, k) : X.drillsHTML(mine, params.get('for'), k)}</main>`;
}

// ---------- compare two swings
async function viewCompare(params) {
  const every = analyzed(await db.listSwings());
  const picked = every.find((s) => s.id === (params.get('b') || params.get('a')));
  const kind = picked ? kindOf(picked) : params.get('kind') === 'putt' ? 'putt' : 'full';
  const all = every.filter((s) => kindOf(s) === kind); // a putt is only ever compared with a putt
  if (all.length < 2) { location.hash = home(); return; }
  const best = all.slice().sort((a, b) => b.summary.score - a.summary.score)[0];
  const latest = all.find((s) => !s.reference) || all[0];
  const B = all.find((s) => s.id === params.get('b')) || latest;
  const viewsOf = (sw) => new Set(sw.angles.filter((x) => !x.error).map((x) => x.view));
  const shares = (sw) => [...viewsOf(sw)].some((v) => viewsOf(B).has(v));
  // default A: your best-scoring swing filmed from the same angle as B
  const A = all.find((s) => s.id === params.get('a'))
    || (!B.reference && all.find((s) => s.reference && s.id !== B.id && shares(s)))
    || all.filter((s) => s.id !== B.id && shares(s)).sort((a, b) => b.summary.score - a.summary.score)[0]
    || (best.id !== B.id ? best : all.find((s) => s.id !== B.id));
  const opt = (sel) => all.map((s) => `<option value="${s.id}" ${s.id === sel.id ? 'selected' : ''}>${s.reference ? '★ ' : ''}${esc(s.title)} · ${fmtDate(s.createdAt)} · ${s.summary.score}${s.outcome ? ` · ${esc(OUTCOMES[s.outcome]?.label || '')}` : ''}</option>`).join('');
  const views = [...new Set(A.angles.filter((a) => !a.error).map((a) => a.view))].filter((v) => B.angles.some((b) => !b.error && b.view === v));
  const rowsFor = (view) => {
    const fa = A.angles.find((a) => a.view === view)?.findings || [], fb = B.angles.find((a) => a.view === view)?.findings || [];
    const ids = [...new Set([...fa, ...fb].map((f) => f.id))];
    return ids.map((id) => {
      const x = fa.find((f) => f.id === id), y = fb.find((f) => f.id === id);
      const cell = (f) => (f ? `<span class="pill ${f.status}">${STATUS_LABEL[f.status]}</span> ${esc(f.value)}` : '–');
      return `<tr><th>${esc((x || y).title)}</th><td>${cell(x)}</td><td>${cell(y)}</td></tr>`;
    }).join('');
  };
  app.innerHTML = `${topbar(kind === 'putt' ? 'Compare putts' : 'Compare swings', { back: kind === 'putt' ? '#/?kind=putt' : '#/' })}
  <main>
    <div class="card">
      <label>${kind === 'putt' ? 'Putt' : 'Swing'} A <select id="cA">${opt(A)}</select></label>
      <label>${kind === 'putt' ? 'Putt' : 'Swing'} B <select id="cB">${opt(B)}</select></label>
    </div>
    ${views.length ? views.map((v) => {
      const ka = A.angles.find((a) => a.view === v), kb = B.angles.find((a) => a.view === v);
      return `<section class="card"><h2>${esc(VIEWS[v])} view</h2>
        <figure class="cmp"><figcaption><b>A</b> · ${A.reference ? '★ ' : ''}${esc(A.title)} (${A.summary.score})</figcaption><img data-key="${esc(ka.keyFramesKey || '')}" alt="Swing A key positions"></figure>
        <figure class="cmp"><figcaption><b>B</b> · ${B.reference ? '★ ' : ''}${esc(B.title)} (${B.summary.score})</figcaption><img data-key="${esc(kb.keyFramesKey || '')}" alt="Swing B key positions"></figure>
        <table class="cmp-table"><thead><tr><th>Check</th><th>A</th><th>B</th></tr></thead><tbody>${rowsFor(v)}</tbody></table>
      </section>`;
    }).join('') : '<p class="card muted">These two have no camera angle in common. Pick ones filmed from the same angle.</p>'}
  </main>`;
  const go = () => { location.hash = `#/compare?a=${$('#cA').value}&b=${$('#cB').value}`; };
  $('#cA').onchange = go; $('#cB').onchange = go;
  for (const el of app.querySelectorAll('img[data-key]')) { const b = await db.getBlob(el.dataset.key); if (b) el.src = objURL(b); }
}

function patternsCard(swings, putt) {
  const p = patterns(swings);
  const tagged = p.good + p.bad;
  if (!swings.length) return '';
  if (!p.items.length) {
    return tagged < 3 ? `<p class="muted small hint">💡 ${putt ? 'Tag how each putt finished (made, short, missed left…) and after a few putts' : "Tag each swing's shot result (good shot, slice, shank…) and after a few swings"} the app will show which faults go with your misses.</p>` : '';
  }
  return `<section class="card patterns"><h2>Your patterns</h2>
    <p class="muted small">From ${p.bad} bad and ${p.good} good tagged ${putt ? 'putts' : 'shots'}.</p>
    <ul>${p.items.map((i) => `<li><b>${esc(i.title)}</b> was flagged in ${i.bad.k} of ${i.bad.n} misses (${Object.entries(i.byOutcome).map(([k, n]) => `${n} ${esc(OUTCOMES[k]?.label.toLowerCase() || k)}`).join(', ')})${i.good ? ` but only ${i.good.k} of ${i.good.n} good ones` : ''}.</li>`).join('')}</ul>
    <p class="small">Start with the first one: it is the fault most tied to your misses.</p></section>`;
}

function syncBadge() {
  const st = sync.state;
  if (!st.enabled) return '';
  const icon = { syncing: '⟳', ok: '✓', error: '⚠︎' }[st.status] || '⟳';
  return `<button class="sync-badge ${esc(st.status)}" id="syncBtn" title="${esc(st.message)}">${icon} <span>${esc(st.status === 'ok' ? 'Synced' : st.status === 'syncing' ? 'Syncing' : st.status === 'error' ? 'Offline' : '')}</span></button>`;
}
sync.onState(() => {
  const el = document.getElementById('syncBtn');
  if (el) el.outerHTML = syncBadge();
  wireSyncBtn();
  const s = document.getElementById('syncStatus');
  if (s) s.textContent = sync.state.message;
});
function wireSyncBtn() {
  const el = document.getElementById('syncBtn');
  if (el) el.onclick = () => { if (sync.state.status === 'error') alertMsg(sync.state.message); sync.sync().catch(() => {}); };
}
const alertMsg = (m) => { const d = document.createElement('div'); d.className = 'toast'; d.textContent = m; document.body.appendChild(d); setTimeout(() => d.remove(), 4000); };
window.addEventListener('rounds-synced', () => {
  const h = location.hash || '';
  if (h.startsWith('#/scores') || (h.startsWith('#/play') && !document.activeElement?.matches('input, textarea'))) route();
});
window.addEventListener('swings-synced', () => {
  const h = location.hash || '#/';
  if (h === '#/' || h === '#' || h.startsWith('#/?') || h.startsWith('#/swing/')) route();
});

const scoreColor = (s) => (s >= 75 ? COLORS.good : s >= 50 ? COLORS.watch : COLORS.fix);

function filmingTips(putt) {
  if (putt) return `<details class="tips"><summary>How to film a putt</summary><ul>
    <li><b>Face-on is the main angle:</b> phone straight in front of your chest, about 3 m away, at waist height. It measures the stroke.</li>
    <li><b>Down-the-line</b> checks your setup: phone behind the ball, pointing along the target line, ball in the picture.</li>
    <li><b>Whole body in frame</b>, head to feet, and prop the phone up so it stays still. Don't pan to follow the ball.</li>
    <li>Stay still over the ball for a second, then putt and hold your finish until the ball stops.</li>
    <li>Putt from 10 feet or more. On tap-ins the stroke is too small to measure well.</li>
    <li>Trim off practice strokes and walking. 60 fps or slow motion gives a sharper tempo reading.</li>
  </ul></details>`;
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
async function viewNew(existingId, kindParam) {
  const existing = existingId ? await db.getSwing(existingId) : null;
  const putt = existing ? isPutt(existing) : kindParam === 'putt', noun = putt ? 'putt' : 'swing';
  const rows = [];
  app.innerHTML = `${topbar(existing ? 'Add angles' : `New ${noun}`, { back: existing ? `#/swing/${existing.id}` : putt ? '#/?kind=putt' : '#/' })}
  <main>
    ${existing ? '' : `<nav class="kind-switch" aria-label="Type of shot"><a href="#/new" class="${putt ? '' : 'on'}">Full swing</a><a href="#/new?kind=putt" class="${putt ? 'on' : ''}">Putting</a></nav>`}
    <form id="f" class="card">
      ${existing ? `<p class="muted">Adding videos to <b>${esc(existing.title)}</b>.</p>` : `
      <label>Name <input name="title" placeholder="${putt ? 'e.g. Practice green, uphill' : 'e.g. Range session, 7 iron'}" value="${esc(`${putt ? 'Putt' : 'Swing'} ${new Date().toLocaleDateString()}`)}"></label>
      <div class="row2">
        ${putt ? '<label>Length of putt (feet) <input name="distance" type="number" inputmode="numeric" min="1" max="150" placeholder="e.g. 15"></label>' : `<label>Club <select name="club">${CLUBS.map((c) => `<option>${c}</option>`).join('')}</select></label>`}
        <label>Hand <select name="handed"><option value="right" ${settings.handed === 'right' ? 'selected' : ''}>Right-handed</option><option value="left" ${settings.handed === 'left' ? 'selected' : ''}>Left-handed</option></select></label>
      </div>
      <label>${putt ? 'Putt' : 'Shot'} result <select name="outcome">${outcomeOptions('', putt)}</select></label>
      <label>Notes <textarea name="notes" rows="2" placeholder="${putt ? 'Break, green speed, how it felt' : "Ball flight, how it felt, what you're working on"}"></textarea></label>
      <label class="check"><input type="checkbox" name="reference"> Reference ${noun}: a pro or model ${noun} to compare yours against (kept out of your stats)</label>`}
      <h3>Videos of this ${noun}</h3>
      <p class="muted small">One video per camera angle. ${putt ? 'Face-on measures the stroke: include a still second at address and the whole follow-through. Down-the-line checks your setup.' : 'Each clip should show the swing from address to at least the top of the backswing.'}</p>
      <div id="angles"></div>
      <button type="button" class="btn" id="addAngle">＋ Add another angle</button>
      <button type="submit" class="btn primary block" id="go" disabled>Analyze ${noun}</button>
    </form>
    ${filmingTips(putt)}
    <div id="progress"></div>
  </main>`;
  const anglesEl = $('#angles');
  const addRow = () => {
    const id = uid();
    const row = document.createElement('div');
    row.className = 'angle-row';
    row.innerHTML = `
      <div class="row-head">
        <div class="file-btns">
          <label class="btn small">Choose video<input type="file" accept="video/*" hidden></label>
          <label class="btn small">Record<input type="file" accept="video/*" capture="environment" hidden></label>
        </div>
        <select class="view">${Object.entries(VIEWS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <button type="button" class="link remove">Remove</button>
      </div>
      <div class="trim"><p class="muted small">No video chosen yet.</p></div>`;
    const r = { id, el: row, file: null, start: 0, end: null };
    rows.push(r);
    for (const inp of row.querySelectorAll('input[type=file]')) {
      inp.addEventListener('change', () => {
        const f = inp.files[0]; if (!f) return;
        r.file = f;
        setupTrim(row.querySelector('.trim'), f, r);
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
      id: uid(), createdAt: Date.now(), title: fd.get('title') || (putt ? 'Putt' : 'Swing'), club: putt ? 'Putter' : fd.get('club'),
      ...(putt ? { kind: 'putt', distance: +fd.get('distance') || null } : {}),
      handed: fd.get('handed') || settings.handed, style: settings.style, outcome: fd.get('outcome') || '', notes: fd.get('notes') || '', reference: !!fd.get('reference'), angles: [],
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
      const angle = { id: uid(), viewChoice: r.el.querySelector('.view').value, fileName: r.file.name, trim: { start: r.start, end: r.end } };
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
    swing.summary = summarize(swing.angles.filter((a) => !a.error), kindOf(swing));
    await db.putSwing(swing);
    location.hash = `#/swing/${swing.id}`;
  });
}

function outcomeOptions(sel, putt = false) {
  return Object.entries(OUTCOMES).filter(([k, o]) => !k || !!o.putt === putt).map(([k, o]) => `<option value="${k}" ${k === (sel || '') ? 'selected' : ''}>${o.label}</option>`).join('');
}

// Preview a chosen video and pick the part to analyze.
function setupTrim(box, file, r) {
  box.innerHTML = `
    <video class="trim-video" src="${objURL(file)}" playsinline muted controls preload="auto"></video>
    <div class="trim-sliders">
      <label>Start <input type="range" class="t-start" min="0" step="0.01" value="0"></label>
      <label>End <input type="range" class="t-end" min="0" step="0.01" value="0"></label>
    </div>
    <div class="row2"><button type="button" class="btn small set-start">Start here</button><button type="button" class="btn small set-end">End here</button></div>
    <p class="small trim-info muted"></p>`;
  const v = box.querySelector('video'), s = box.querySelector('.t-start'), e = box.querySelector('.t-end');
  const info = () => {
    const len = r.end - r.start;
    box.querySelector('.trim-info').innerHTML = `Analyzing <b>${r.start.toFixed(2)}s – ${r.end.toFixed(2)}s</b> (${len.toFixed(1)}s of ${v.duration.toFixed(1)}s). ${len > 8 ? 'Tip: trim to just address → finish for sharper results.' : ''}`;
  };
  v.addEventListener('loadedmetadata', () => {
    const d = v.duration || 0;
    s.max = e.max = d; e.value = d; r.start = 0; r.end = d;
    info();
  }, { once: true });
  const setStart = (t) => { r.start = Math.max(0, Math.min(t, r.end - 0.3)); s.value = r.start; info(); };
  const setEnd = (t) => { r.end = Math.min(v.duration, Math.max(t, r.start + 0.3)); e.value = r.end; info(); };
  s.addEventListener('input', () => { setStart(+s.value); v.currentTime = r.start; });
  e.addEventListener('input', () => { setEnd(+e.value); v.currentTime = r.end; });
  box.querySelector('.set-start').addEventListener('click', () => setStart(v.currentTime));
  box.querySelector('.set-end').addEventListener('click', () => setEnd(v.currentTime));
  // loop playback inside the trimmed range
  v.addEventListener('timeupdate', () => { if (!v.paused && (v.currentTime > r.end || v.currentTime < r.start - 0.05)) v.currentTime = r.start; });
  v.addEventListener('play', () => { if (v.currentTime >= r.end - 0.05 || v.currentTime < r.start) v.currentTime = r.start; });
}

async function captureKeyImages(video, frames, phases) {
  const { seek, grab } = await getPose();
  const imgs = {}, fr = {};
  for (const k of ['address', 'mid', 'top', 'delivery', 'impact', 'after', 'finish']) {
    const idx = phases[k];
    if (idx == null || idx < 0 || !frames[idx]) continue;
    await seek(video, frames[idx].t);
    imgs[k] = grab(video, 1280);
    fr[k] = frames[idx];
  }
  return { imgs, fr };
}

// Measure one angle with the checks that fit: putting stroke or full swing.
function measure(swing, frames, opts) {
  const o = { handed: swing.handed, ...opts };
  return isPutt(swing) ? analyzePutt(frames, o) : analyzeSwing(frames, { ...o, style: swing.style || 'lift-shift' });
}

// Track, analyze and render images for one angle. Mutates `angle`.
async function processAngle(swing, angle, file, set, customPhases, { keepVideo = true, reuse = false } = {}) {
  const P = await getPose();
  set('loading pose model…', 0);
  await P.getLandmarker();
  const video = await P.loadVideo(file);
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) throw new Error('Could not read the video size.');
  let frames;
  if (reuse && angle.seriesKey) {
    frames = JSON.parse(await (await db.getBlob(angle.seriesKey)).text());
  } else {
    set('tracking your body…', 0);
    frames = await P.trackVideo(video, { start: angle.trim?.start || 0, end: angle.trim?.end ?? undefined, putt: isPutt(swing), onProgress: (p) => set('tracking your body…', p * 0.9) });
  }
  set('measuring…', 0.92);
  const res = measure(swing, frames, { width: w, height: h, view: angle.viewChoice, phases: customPhases });
  Object.assign(angle, { width: w, height: h, duration: video.duration });
  angle.warning = video.duration > 12 ? 'This clip is long, so frames were sampled sparsely. For sharper key frames, trim the video to just the stroke or swing.' : null;
  if (res.error && reuse) throw new Error(res.error); // keep the earlier result
  if (res.error) { angle.error = res.error; angle.findings = []; return; }
  delete angle.error;
  set('drawing photo evidence…', 0.95);
  const { imgs, fr } = await captureKeyImages(video, frames, res.phases);
  const old = [angle.keyFramesKey, angle.thumbKey, ...(angle.findings || []).map((f) => f.imageKey)].filter(Boolean);
  // new keys on every render so synced copies are replaced, not mixed up
  const p = `${swing.id}:${angle.id}:${Date.now().toString(36)}`;
  for (const f of res.findings) {
    const c = renderFinding(f, imgs, fr, w, h, { putt: isPutt(swing) });
    f.imageKey = `${p}:f:${f.id}`;
    await db.putBlob(f.imageKey, await toBlob(c));
  }
  const kf = renderKeyFrames(imgs, fr, w, h, { putt: isPutt(swing) });
  if (kf) { angle.keyFramesKey = `${p}:keyframes`; await db.putBlob(angle.keyFramesKey, await toBlob(kf)); }
  const cover = imgs.top || imgs.address;
  if (cover) {
    const t = document.createElement('canvas'); const s = 160 / Math.max(cover.width, cover.height);
    t.width = cover.width * s; t.height = cover.height * s;
    t.getContext('2d').drawImage(cover, 0, 0, t.width, t.height);
    angle.thumbKey = `${p}:thumb`; await db.putBlob(angle.thumbKey, await toBlob(t, 0.7));
  }
  for (const k of old) await db.deleteBlob(k);
  if (!reuse) {
    angle.seriesKey = `${p}:series`;
    await db.putBlob(angle.seriesKey, new Blob([JSON.stringify(frames)], { type: 'application/json' }));
    if (settings.keepVideos && keepVideo && !angle.videoKey) { angle.videoKey = `${p}:video`; await db.putBlob(angle.videoKey, file); }
  }
  Object.assign(angle, {
    view: res.view, phases: res.phases, metrics: res.metrics,
    times: { address: frames[res.phases.address]?.t, mid: frames[res.phases.mid]?.t, top: frames[res.phases.top]?.t, impact: res.phases.impact > 0 ? frames[res.phases.impact]?.t : null, finish: res.phases.finish > 0 ? frames[res.phases.finish]?.t : null },
    findings: res.findings,
  });
  URL.revokeObjectURL(video.src);
}

// ---------- swing detail
async function viewSwing(id) {
  const sw = await db.getSwing(id);
  if (!sw) { location.hash = '#/'; return; }
  const putt = isPutt(sw), noun = putt ? 'putt' : 'swing', back = putt ? '#/?kind=putt' : '#/';
  const s = sw.summary || summarize(sw.angles, kindOf(sw));
  const good = sw.angles.filter((a) => !a.error);
  let refLink = '';
  if (!sw.reference && good.length) {
    const views = new Set(good.map((a) => a.view));
    const ref = (await db.listSwings()).find((x) => x.reference && kindOf(x) === kindOf(sw) && x.summary && x.angles?.some((a) => !a.error && views.has(a.view)));
    if (ref) refLink = `<a class="btn block" href="#/compare?a=${ref.id}&b=${sw.id}">★ Compare with ${esc(ref.title)}</a>`;
  }
  app.innerHTML = `${topbar(sw.title, { back, right: `<button class="icon-btn" id="share" aria-label="Share report">${icon('share')}</button><button class="icon-btn" id="del" aria-label="Delete">${icon('trash')}</button>` })}
  <main>
    <p class="muted">${fmtDate(sw.createdAt)}${sw.club ? ` · ${esc(sw.club)}` : ''}${sw.distance ? ` · ${esc(sw.distance)} ft` : ''} · ${sw.handed === 'left' ? 'Left' : 'Right'}-handed${putt ? '' : ` · coached for ${esc(STYLES[sw.style || 'lift-shift'])}`}</p>
    ${sw.notes ? `<p class="notes">${esc(sw.notes)}</p>` : ''}
    ${good.length ? `<button class="btn block" id="share2">${icon('share')} Share report</button>` : ''}
    ${sw.reference ? `<p class="card ref-note">★ This is a <b>reference ${noun}</b>. It is kept out of your stats and is the default model in Compare.</p>` : `<label class="outcome-pick">${putt ? 'Putt' : 'Shot'} result <select id="outcome">${outcomeOptions(sw.outcome, putt)}</select></label>
    ${outcomeCard(sw)}`}
    ${refLink}
    <label class="check"><input type="checkbox" id="isRef" ${sw.reference ? 'checked' : ''}> Use as a reference ${noun}</label>
    <section class="card summary">
      <div class="sum-head">
        ${Number.isFinite(s.score) ? `<div class="score big" style="--c:${scoreColor(s.score)};--p:${s.score}">${s.score}</div>` : ''}
        <div><h2>${esc(s.headline)}</h2>
        <div class="counts">${['fix', 'watch', 'good'].map((k) => `<span class="pill ${k}">${s.counts?.[k] || 0} ${STATUS_LABEL[k]}</span>`).join('')}</div></div>
      </div>
      ${s.priorities?.length ? `<h3>Work on</h3><ol>${s.priorities.map((f) => `<li><a href="#" data-jump="${f.angleId}:${f.id}">${esc(f.title)}</a> <span class="muted small">(${esc(f.value)}, ${esc(VIEWS[f.view] || f.view)})</span></li>`).join('')}</ol>` : ''}
      ${s.hints?.length ? `<p class="muted small">💡 ${s.hints.map(esc).join(' ')}</p>` : ''}
      ${s.strengths?.length ? `<h3>Doing well</h3><ul>${s.strengths.map((f) => `<li>${esc(f.title)}</li>`).join('')}</ul>` : ''}
    </section>
    ${good.length > 1 ? `<nav class="tabs">${good.map((a, i) => `<a href="#" data-jump="${a.id}">${esc(VIEWS[a.view])}${good.filter((b) => b.view === a.view).length > 1 ? ` ${i + 1}` : ''}</a>`).join('')}</nav>` : ''}
    ${sw.angles.map((a) => angleSection(sw, a)).join('')}
    <a class="btn block" href="#/new?swing=${sw.id}">＋ Add another angle of this ${noun}</a>
    <p class="disclaimer">Measurements come from AI pose estimation on a single camera per angle. Treat them as a guide, and check the photos: if a key frame looks wrong, use “Adjust key frames”.</p>
  </main>`;

  for (const el of app.querySelectorAll('img[data-key]')) {
    const b = await db.getBlob(el.dataset.key); if (b) el.src = objURL(b);
  }
  for (const el of app.querySelectorAll('[data-jump]')) el.addEventListener('click', (e) => {
    e.preventDefault(); document.getElementById(`a-${el.dataset.jump.replace(':', '-')}`)?.scrollIntoView({ behavior: 'smooth' });
  });
  for (const b of [$('#share'), $('#share2')]) b?.addEventListener('click', async () => {
    const btns = [$('#share'), $('#share2')].filter(Boolean);
    btns.forEach((x) => { x.disabled = true; });
    alertMsg('Building report…');
    try {
      const { shareReport } = await import('./report.js');
      const r = await shareReport(sw);
      if (r === 'downloaded') alertMsg('Report saved as an image.');
    } catch (e) { console.error(e); alertMsg(`Could not build the report: ${e.message}`); }
    btns.forEach((x) => { x.disabled = false; });
  });
  $('#isRef')?.addEventListener('change', async (e) => { sw.reference = e.target.checked; await db.putSwing(sw); route(); });
  $('#outcome')?.addEventListener('change', async (e) => { sw.outcome = e.target.value; await db.putSwing(sw); route(); });
  $('#del')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${sw.title}" and all its videos and images?`)) return;
    await db.deleteSwing(sw.id); location.hash = back;
  });
  for (const a of sw.angles) wireAngle(sw, a);
  wireGoalButtons();
}

function outcomeCard(sw) {
  const findings = sw.angles.filter((a) => !a.error).flatMap((a) => (a.findings || []).map((f) => ({ ...f, angleId: a.id })));
  const ex = explainOutcome(sw.outcome, findings);
  if (!ex) return OUTCOMES[sw.outcome]?.good ? `<section class="card outcome good"><h2>👍 Good ${isPutt(sw) ? 'putt' : 'shot'}</h2><p class="small muted">Tagging good ${isPutt(sw) ? 'putts' : 'shots'} lets the app compare them with your misses over time.</p></section>` : '';
  return `<section class="card outcome">
    <h2>${isPutt(sw) ? 'Why this putt missed' : `Why this ${esc(ex.label.toLowerCase())}?`}</h2>
    <p class="muted small">${esc(ex.label)}: ${esc(ex.what)}.</p>
    ${ex.causes.length ? `<p>${isPutt(sw) ? 'Faults in this stroke' : 'Backswing faults in this swing'} that commonly cause it:</p><ol>${ex.causes.map((c) => `
      <li><a href="#" data-jump="${c.finding.angleId}:${c.finding.id}"><b>${esc(c.finding.title)}</b></a> <span class="pill ${c.finding.status}">${STATUS_LABEL[c.finding.status]}</span><br>
      <span class="small">${esc(c.why)}</span>${c.finding.drill ? `<div class="drill small"><b>Fix:</b> ${esc(c.finding.drill)}</div>` : ''}</li>`).join('')}</ol>`
    : isPutt(sw) ? '<p>Nothing in this stroke stands out as the cause, so the miss most likely came from the read, the aim or the strike.</p>' : '<p>Nothing in this backswing stands out as the cause, so the miss most likely came from the downswing, setup or grip.</p>'}
    <div class="drill"><b>${isPutt(sw) ? 'Next check' : 'Downswing / setup check'}:</b> ${esc(ex.fix)}</div>
  </section>`;
}

function angleSection(sw, a) {
  const putt = isPutt(sw), setupOnly = putt && a.view === 'dtl';
  if (a.error) return `<section class="card angle" id="a-${a.id}"><h2>${esc(a.fileName || 'Video')}</h2><p class="error">⚠️ ${esc(a.error)}</p>
    <button class="btn small" data-remove-angle="${a.id}">Remove this video</button></section>`;
  return `<section class="angle" id="a-${a.id}">
    <h2 class="angle-title">${esc(VIEWS[a.view])} view <span class="muted small">${a.viewChoice === 'auto' ? '(auto-detected)' : ''}</span></h2>
    ${a.warning ? `<p class="muted small">⚠️ ${esc(a.warning)}</p>` : ''}
    ${a.keyFramesKey ? `<figure class="card keyframes"><img data-key="${a.keyFramesKey}" alt="${setupOnly ? 'Your setup' : putt ? 'Address, end of backstroke, impact and finish' : 'Address, halfway back and top of backswing'}"><figcaption>${setupOnly ? 'Your setup over the ball. This angle checks the setup only: film face-on to measure the stroke.' : `Key positions found in your video. ${putt ? 'Backstroke' : 'Backswing'} time ${a.metrics?.backswingTime?.toFixed(2) ?? '–'} s.`}</figcaption></figure>` : ''}
    ${a.videoKey ? `<details class="card player-box" data-player="${a.id}"><summary>${icon('swings')} Watch frame by frame, draw${sw.reference ? '' : ', ghost the reference'}</summary><div class="player-slot"></div></details>` : ''}
    ${(a.findings || []).map((f) => `
      <article class="card finding ${f.status}" id="a-${a.id}-${f.id}">
        <header><span class="pill ${f.status}">${STATUS_LABEL[f.status]}</span><h3>${esc(f.title)}</h3><span class="value">${esc(f.value)}</span></header>
        ${f.imageKey ? `<img data-key="${f.imageKey}" alt="Annotated frame for ${esc(f.title)}" loading="lazy">` : ''}
        <p>${esc(f.text)}</p>
        <p class="muted small">Target: ${esc(f.target)}</p>
        ${f.drill ? `<div class="drill"><b>Drill:</b> ${esc(f.drill)} <a class="small" href="#/drills?for=${esc(f.id)}">More drills</a></div>` : ''}
        ${f.status === 'fix' || f.status === 'watch' ? ((settings.goals || []).some((g) => g.id === f.id) ? '<p class="small muted">🎯 This is one of your goals.</p>' : `<button class="link" data-goal="${esc(f.id)}" data-title="${esc(f.title)}">🎯 Make this a goal</button>`) : ''}
        ${f.note ? `<p class="muted small">${esc(f.note)}</p>` : ''}
      </article>`).join('')}
    <details class="card adjust" data-angle="${a.id}">
      <summary>Adjust key frames or camera angle</summary>
      <div class="adjust-body">
        ${putt ? '' : `<label>Coaching style <select class="style">${Object.entries(STYLES).map(([k, v]) => `<option value="${k}" ${k === (sw.style || 'lift-shift') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`}
        <label>Camera angle <select class="view">${Object.entries(VIEWS).map(([k, v]) => `<option value="${k}" ${k === (a.viewChoice === 'auto' ? 'auto' : a.view) ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        ${a.videoKey ? `<video class="adj-video" playsinline muted controls preload="metadata"></video>
        <div class="row2"><button class="btn small" data-set="address">Set address here</button>${setupOnly ? '' : `<button class="btn small" data-set="top">${putt ? 'Set end of backstroke here' : 'Set top here'}</button>${putt ? '<button class="btn small" data-set="impact">Set impact here</button>' : ''}`}</div>
        <p class="muted small">Address <b class="t-address">${a.times?.address?.toFixed(2)}s</b>${setupOnly ? '' : ` · ${putt ? 'Back' : 'Top'} <b class="t-top">${a.times?.top?.toFixed(2)}s</b>${putt ? ` · Impact <b class="t-impact">${a.times?.impact?.toFixed(2)}s</b>` : ''}`}</p>`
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
    sw.summary = summarize(sw.angles.filter((x) => !x.error), kindOf(sw));
    await db.putSwing(sw); route();
  });
  const pbox = app.querySelector(`details[data-player="${a.id}"]`);
  if (pbox) pbox.addEventListener('toggle', async () => {
    if (!pbox.open || pbox.dataset.mounted) return;
    pbox.dataset.mounted = '1';
    const slot = pbox.querySelector('.player-slot');
    slot.innerHTML = '<p class="muted small">Loading video…</p>';
    const blob = await db.getBlob(a.videoKey);
    if (!blob) { slot.innerHTML = '<p class="muted small">The video is not available on this device.</p>'; return; }
    const { playerHTML, mountPlayer, alignInfo } = await import('./player.js');
    slot.innerHTML = playerHTML();
    const series = async (x) => { try { return JSON.parse(await (await db.getBlob(x.seriesKey)).text()); } catch { return null; } };
    const ghost = sw.reference ? null : async () => {
      const refs = (await db.listSwings()).filter((x) => x.reference && x.id !== sw.id && kindOf(x) === kindOf(sw));
      for (const r of refs) {
        const ra = (r.angles || []).find((x) => !x.error && x.view === a.view && x.videoKey);
        if (!ra) continue;
        const gb = await db.getBlob(ra.videoKey); if (!gb) continue;
        const [ms, rs] = await Promise.all([series(a), series(ra)]);
        return { blob: gb, times: ra.times || {}, title: r.title, align: { my: alignInfo(ms, a.phases?.address), ref: alignInfo(rs, ra.phases?.address) } };
      }
      return null;
    };
    await mountPlayer(slot.querySelector('.player'), {
      blob, times: a.times || {}, drawings: a.drawings || [], ghost, putt: isPutt(sw),
      onDrawings: async (d) => { a.drawings = d; await db.putSwing(sw); },
    });
  });
  const box = app.querySelector(`details.adjust[data-angle="${a.id}"]`);
  if (!box) return;
  let times = { ...a.times };
  box.addEventListener('toggle', async () => {
    const v = box.querySelector('video');
    if (box.open && v && !v.src && a.videoKey) {
      const b = await db.getBlob(a.videoKey);
      if (b) { v.src = objURL(b); v.addEventListener('loadedmetadata', () => { v.currentTime = times.top ?? times.address ?? 0; }, { once: true }); }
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
      if (!isPutt(sw)) sw.style = box.querySelector('select.style').value;
      const series = JSON.parse(await (await db.getBlob(a.seriesKey)).text());
      const nearest = (t) => series.reduce((best, f, i) => (f.lm && Math.abs(f.t - t) < Math.abs(series[best].t - t) ? i : best), a.phases.address);
      const ad = nearest(times.address);
      let phases;
      if (isPutt(sw)) {
        // A new camera angle means a different set of checks, so find the key frames again.
        const newView = a.viewChoice !== 'auto' && a.viewChoice !== a.view;
        const moved = ['address', 'top', 'impact'].some((k) => times[k] !== a.times?.[k]);
        if (!newView && moved) {
          phases = { address: ad, top: times.top == null ? -1 : nearest(times.top), impact: times.impact === a.times?.impact || times.impact == null ? -1 : nearest(times.impact) };
          if (a.view !== 'dtl' && phases.top <= ad) throw new Error('The end of the backstroke must come after address.');
          if (phases.impact >= 0 && phases.impact <= phases.top) throw new Error('Impact must come after the end of the backstroke.');
        }
      } else {
        const tp = nearest(times.top);
        if (tp <= ad) throw new Error('The top must come after address.');
        phases = { ...a.phases, address: ad, top: tp, mid: Math.round((ad + tp) / 2) };
      }
      const file = a.videoKey ? await db.getBlob(a.videoKey) : null;
      if (!file) {
        // no video: recompute numbers only; keep existing images
        const res = measure(sw, series, { width: a.width, height: a.height, view: a.viewChoice, phases: isPutt(sw) ? undefined : a.phases });
        if (res.error) throw new Error(res.error);
        const imgs = Object.fromEntries((a.findings || []).map((f) => [f.id, f.imageKey]));
        Object.assign(a, { view: res.view, metrics: res.metrics, findings: res.findings.map((f) => ({ ...f, imageKey: imgs[f.id] })) });
      } else {
        await processAngle(sw, a, file, (t) => { status.textContent = t; }, phases, { reuse: true });
      }
      sw.summary = summarize(sw.angles.filter((x) => !x.error), kindOf(sw));
      await db.putSwing(sw);
      route();
    } catch (e) { status.textContent = `⚠️ ${e.message}`; btn.disabled = false; }
  });
}

// ---------- settings
// Opened from a pairing link: #/connect?code=...[&server=...]
async function viewConnect(params) {
  const code = params.get('code') || '';
  const server = params.get('server') || sync.appBase();
  history.replaceState(null, '', '#/settings'); // keep the code out of history
  app.innerHTML = `${topbar('Connecting…', { back: '#/settings' })}<main><p class="card">Connecting to your home server…</p></main>`;
  try {
    await sync.connect(server, code);
    alertMsg('Connected. Your swings will sync with your home server.');
  } catch (e) {
    alertMsg(`Could not connect: ${e.message}`);
  }
  location.hash = '#/settings';
  route();
}

// Videos the coaching is based on (Erik's picks). Key references first.
const COACH_REFS = [
  ['★ Craig Hanson & Dr. Rob Neal: Why 95% of amateurs cast and flip at impact (trail shoulder down and forward, trail arm reconnects, hands close to the legs)', 'LiDBZTne5To'],
  ['★ Jerome Rufin lessons with Chris Mayson (wide, press, pivot)', 'HQNKUS_BSGY'],
  ['Jerome Rufin with Chris Mayson, lesson 2', 'nyb11lvrSP0'],
  ['Jerome Rufin with Chris Mayson, lesson 3', 'dUIwPdZJmzs'],
  ['Jerome Rufin with Chris Mayson, lesson 4', 'VIjwmKgtiyA'],
  ['Jerome Rufin with Chris Mayson, lesson 5', 'G3QNDLEo2Gw'],
  ['Jerome Rufin with Chris Mayson, short game', 'dCQYomGMq7g'],
];

async function viewSettings() {
  const est = (await navigator.storage?.estimate?.()) || {};
  const mb = (n) => (n / 1048576).toFixed(0);
  app.innerHTML = `${topbar('Settings', { back: home() })}
  <main>
    <section class="card">
      <label>I swing <select id="handed"><option value="right">Right-handed</option><option value="left">Left-handed</option></select></label>
      <label>Coaching style <select id="style">${Object.entries(STYLES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <p class="muted small">Chris Mayson: a short, wide backswing with the lead arm stretched, hips stable (no sway), head and spine steady, no lifting the arms; push into the lead foot to start down. Lift and shift: arms lift high and weight shifts into the trail side. Classic: a centered turn with a steady head.</p>
      <details class="refs"><summary class="small">Coaching references the checks are built on</summary>
        <ul class="small">${COACH_REFS.map(([t, id]) => `<li><a href="https://youtu.be/${id}" target="_blank" rel="noopener">${esc(t)}</a></li>`).join('')}</ul>
      </details>
      <label class="check"><input type="checkbox" id="keep"> Keep original videos (lets you re-check key frames later; uses more space)</label>
    </section>
    <section class="card">
      <h3>Sync with home server</h3>
      <p class="muted small">Keep the same swing library on your phone and computer through your home server. ${sync.state.enabled ? `Connected to <b>${esc(sync.state.serverUrl)}</b>.` : ''}</p>
      ${sync.state.enabled ? `
        <p class="small" id="syncStatus">${esc(sync.state.message)}</p>
        <div class="row2"><button class="btn" id="syncNow">Sync now</button><button class="btn" id="syncOff">Disconnect</button></div>
        <button class="btn block" id="pair">📱 Connect another device</button>
        <div id="pairBox" hidden>
          <p class="small">Scan this with your phone's camera (or open the link on your computer). It connects that device in one tap.</p>
          <div class="qr" id="qr"></div>
          <input id="pairLink" readonly>
          <p class="small muted">This link contains your access code. Only open it on your own devices.</p>
        </div>` : `
        <label>Server address <input id="srv" type="url" inputmode="url" autocapitalize="off" placeholder="https://homepi.your-tailnet.ts.net" value="${esc(sync.state.serverUrl)}"></label>
        <label>Access code <input id="tok" type="password" autocomplete="current-password"></label>
        <button class="btn primary block" id="syncOn">Connect</button>
        <p class="small error" id="syncStatus"></p>`}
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
    <p class="disclaimer">Golf Swing Coach runs pose estimation on your device with Google MediaPipe. Videos only leave this device if you connect your own home server.</p>
  </main>`;
  $('#handed').value = settings.handed;
  $('#keep').checked = settings.keepVideos;
  $('#style').value = settings.style;
  $('#style').addEventListener('change', (e) => { settings.style = e.target.value; save(); });
  $('#syncOn')?.addEventListener('click', async (e) => {
    e.target.disabled = true; $('#syncStatus').textContent = 'Connecting…';
    try { await sync.connect($('#srv').value, $('#tok').value); route(); } catch (err) { $('#syncStatus').textContent = `⚠️ ${err.message}`; e.target.disabled = false; }
  });
  $('#pair')?.addEventListener('click', async () => {
    const link = sync.pairLink();
    const { default: qrcode } = await import('../vendor/qrcode/qrcode.js');
    const q = qrcode(0, 'M'); q.addData(link); q.make();
    $('#qr').innerHTML = q.createSvgTag({ cellSize: 5, margin: 4, scalable: true });
    $('#pairLink').value = link;
    $('#pairBox').hidden = false; $('#pair').hidden = true;
  });
  $('#syncNow')?.addEventListener('click', () => sync.sync().catch(() => {}));
  $('#syncOff')?.addEventListener('click', async () => { await sync.disconnect(); route(); });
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
    try { const n = await importLibrary(e.target.files[0]); $('#bstatus').textContent = `Imported ${n} item${n === 1 ? "" : "s"} (swings and rounds).`; } catch (err) { $('#bstatus').textContent = `⚠️ ${err.message}`; }
  });
}

// ---------- boot
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js');
loadSettings().then(async () => { await sync.init(); route(); });
