// Golf rounds: the Scores tab (scan or type a scorecard, review, stats) and
// the Play tab (hole-by-hole tracking on the course with The Scoring Method,
// plus Chris Mayson's swing keys). Rounds sync through the home server like swings.
import { db, uid } from './db.js';
import * as sync from './sync.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDay = (s) => (s ? new Date(`${s}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '');
const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);
const signed = (n) => (n > 0 ? `+${n}` : n === 0 ? 'E' : `${n}`);

// ---------- The Scoring Method (Will Robins) settings
export const GEARS = {
  1: { yards: 100, down: 3, label: 'Gear 1: within 100 yds, down in 3' },
  2: { yards: 50, down: 2, label: 'Gear 2: within 50 yds, down in 2' },
};
const gearOf = (r) => GEARS[r.gear] || GEARS[1];
const regShots = (par) => Math.max(1, (par || 4) - 2);

// ---------- rules shown on the Play tab
const SCORING_METHOD = `
<p class="muted small">From Will Robins' <i>The Scoring Method</i>. It splits every hole into two small games, and you score each one with a ✓ or ✗ instead of chasing par.</p>
<ol class="rules">
  <li><b>Game 1: Enter the Scoring Zone in regulation.</b> Get within <b>100 yards</b> of the hole with no penalty: in <b>1 shot on a par 3</b>, <b>2 on a par 4</b>, <b>3 on a par 5</b>. ✓ if you made it, ✗ if not, <b>O</b> for a penalty, lost ball or unplayable.</li>
  <li><b>Game 2: Get down from the Scoring Zone in 3.</b> From inside 100 yards, hole out in 3 shots or fewer (for example a wedge on and two putts). ✓ or ✗.</li>
  <li><b>Two ticks on every hole is bogey golf or better</b>, with no doubles. Any short putt or good pitch turns a tick into a par.</li>
  <li><b>Penalties are the biggest leak.</b> Keep the ball in play first: a red O costs more than a short drive ever will.</li>
  <li><b>Pick the tee club you can keep in play</b>, not the longest one. Driver where it's wide; hybrid or long iron where it's tight. Have one <b>go-to club</b> you trust off the tee.</li>
  <li><b>Before the round, circle the holes where bogey is fine</b> (long, tight or hard holes) and play them for a sure ✓✓.</li>
  <li><b>After a bad shot, take the safe option</b>: chip back to the fairway and still enter the zone in regulation where you can.</li>
  <li><b>Track putts</b> and how many putts inside 4 feet you missed.</li>
  <li><b>Practise what the card says.</b> Low Game 1 ✓s: work on your go-to tee club and keeping it in play. Low Game 2 ✓s: wedges inside 100 yards, chipping close and putting.</li>
  <li><b>Next gear:</b> once you tick both games on most holes, shrink the zone to <b>50 yards and down in 2</b>.</li>
</ol>`;

const MAYSON = `
<p class="muted small">From Chris Mayson's lessons with Jerome Rufin (the swing you picked as your model) and his Golf Digest and FOGOLF tips. One thought per shot on the course; save the rest for the range.</p>
<ol class="rules">
  <li><b>Wide, press, pivot.</b> Your three words: a wide takeaway, press into the lead foot to start down, then turn through.</li>
  <li><b>Short and wide backswing.</b> Lead arm stretched; stop when the turn is done. Don't add arm swing to make it longer.</li>
  <li><b>Arms don't lift.</b> The arms stay in front of your chest and the body turn takes them back.</li>
  <li><b>Hips stay stable: no sway.</b> Turn around your trail hip instead of sliding off the ball.</li>
  <li><b>Head between your knees.</b> Keep it centred and don't let it drift outside your knees.</li>
  <li><b>Keep your spine angle.</b> Feel a little taller and lighter going back, then squat into the ground in transition. Don't stand up through the ball (early extension).</li>
  <li><b>Finish tall on your lead foot</b>, trail heel up, and <b>hold it for 5 seconds</b>. If you can't hold it, you swung too hard.</li>
  <li><b>Warm-up:</b> a few swings with a towel under each armpit (the two-towel drill) to keep arms and body connected.</li>
</ol>`;

// ---------- navigation between the main tabs
export function navBar(active) {
  const t = (href, icon, label, key) => `<a href="${href}" class="${active === key ? 'on' : ''}"><span>${icon}</span>${label}</a>`;
  return `<nav class="bottom-nav">${t('#/', '🏌️', 'Swings', 'swings')}${t('#/play', '⛳', 'Play', 'play')}${t('#/scores', '📋', 'Scores', 'scores')}</nav>`;
}

// ---------- round helpers
const played = (r) => r.holes.filter((h) => h.score > 0);
export const isComplete = (r) => r.status !== 'playing' && r.holes.length && r.holes.every((h) => h.score > 0);
const total = (r) => sum(played(r).map((h) => h.score));
const toPar = (r) => sum(played(r).map((h) => h.score - (h.par || 0)));
const putts = (r) => (r.holes.some((h) => h.putts > 0) ? sum(r.holes.map((h) => h.putts)) : null);

function newHoles(n, pars) {
  return Array.from({ length: n }, (_, i) => ({ par: pars?.[i] || 4, score: 0, putts: 0, sz: '', down: '' }));
}

async function knownCourses() {
  const rounds = await db.listRounds();
  const by = new Map();
  for (const r of rounds) if (r.course && !by.has(r.course.toLowerCase())) by.set(r.course.toLowerCase(), r);
  return by; // newest round per course
}
async function parsFor(course, n) {
  const r = (await knownCourses()).get((course || '').trim().toLowerCase());
  return r && r.holes.length === n ? r.holes.map((h) => h.par) : null;
}

export function roundStats(rounds) {
  const done = rounds.filter(isComplete);
  const r18 = done.filter((r) => r.holes.length === 18);
  const r9 = done.filter((r) => r.holes.length === 9);
  const avg = (xs) => (xs.length ? Math.round((sum(xs) / xs.length) * 10) / 10 : null);
  const holes = done.slice(0, 10).flatMap((r) => r.holes);
  const sz = holes.filter((h) => h.sz);
  const dn = holes.filter((h) => h.down);
  const rp = done.slice(0, 10).map(putts).filter((p) => p != null);
  return {
    count: done.length,
    avg18: avg(r18.slice(0, 5).map(total)), best18: r18.length ? Math.min(...r18.map(total)) : null,
    avg9: avg(r9.slice(0, 5).map(total)), best9: r9.length ? Math.min(...r9.map(total)) : null,
    putts18: avg(done.slice(0, 10).filter((r) => r.holes.length === 18 && putts(r) != null).map(putts)),
    anyPutts: rp.length > 0,
    szPct: sz.length >= 9 ? Math.round((100 * sz.filter((h) => h.sz === 'y').length) / sz.length) : null,
    downPct: dn.length >= 9 ? Math.round((100 * dn.filter((h) => h.down === 'y').length) / dn.length) : null,
    penalties: holes.filter((h) => h.sz === 'o').length,
    doubles: avg(done.slice(0, 5).map((r) => r.holes.filter((h) => h.score >= h.par + 2).length)),
    trend: done.slice(0, 12).reverse().map((r) => ({ id: r.id, toPar: toPar(r), score: total(r), n: r.holes.length, date: r.date, course: r.course })),
  };
}

function sparkline(points) {
  if (points.length < 2) return '';
  const W = 320, H = 80, P = 10;
  const ys = points.map((p) => p.toPar * (18 / p.n)); // 9-hole rounds scaled to 18
  const lo = Math.min(...ys), hi = Math.max(...ys), span = Math.max(4, hi - lo);
  const x = (i) => P + (i * (W - 2 * P)) / (points.length - 1);
  const y = (v) => P + ((v - lo) * (H - 2 * P)) / span; // lowest (best) score at the top
  const d = ys.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Score to par over your last ${points.length} rounds">
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round"/>
    ${points.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(ys[i]).toFixed(1)}" r="4" fill="var(--accent)"><title>${esc(fmtDay(p.date))} ${esc(p.course || '')}: ${p.score} (${signed(p.toPar)})</title></circle>`).join('')}
  </svg><div class="muted small">Score to par, oldest → newest (higher on the chart = better; 9-hole rounds doubled)</div>`;
}

function statsCard(s) {
  if (!s.count) return '';
  const tile = (v, l) => (v == null ? '' : `<div class="tile"><b>${v}</b><span>${l}</span></div>`);
  let tip = '';
  if (s.szPct != null && s.downPct != null) {
    tip = s.szPct < s.downPct
      ? `Game 1 (reaching the scoring zone) is your leak: practise your go-to tee club and keeping it in play.`
      : `Game 2 (getting down from inside ${GEARS[1].yards} yds) is your leak: practise wedges, chipping close and lag putting.`;
  }
  return `<section class="card">
    <h2>Your scoring</h2>
    <div class="tiles">
      ${tile(s.avg18, 'avg 18 (last 5)')}${tile(s.best18, 'best 18')}${tile(s.avg9, 'avg 9 (last 5)')}${tile(s.best9, 'best 9')}
      ${tile(s.putts18, 'putts / 18')}${tile(s.szPct != null ? `${s.szPct}%` : null, 'zone in reg.')}${tile(s.downPct != null ? `${s.downPct}%` : null, 'down in 3')}
      ${tile(s.doubles, 'doubles+ / round')}${tile(s.penalties || null, 'penalties (10 rds)')}
    </div>
    ${sparkline(s.trend)}
    ${tip ? `<p class="small"><b>Practice next:</b> ${tip}</p>` : ''}
  </section>`;
}

// ---------- photo helpers
async function shrinkPhoto(file, max = 2000) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return await new Promise((res) => c.toBlob((b) => res(b || file), 'image/jpeg', 0.85));
  } catch { return file; }
}

// A round being reviewed before its first save (from a scan or "enter by hand").
let draft = null;

// ---------- Scores tab
export async function viewScores(ctx) {
  const { app, topbar } = ctx;
  const rounds = await db.listRounds();
  const live = rounds.find((r) => r.status === 'playing');
  const s = roundStats(rounds);
  app.innerHTML = `${topbar('My Scores', { right: `${ctx.syncBadge()}<a class="icon-btn" href="#/settings" aria-label="Settings">⚙︎</a>` })}
  <main class="with-nav">
    ${live ? `<a class="card live" href="#/play"><b>⛳ Round in progress</b> at ${esc(live.course || 'your course')}: hole ${Math.min(live.current + 1, live.holes.length)}. Tap to continue.</a>` : ''}
    <div class="row2">
      <label class="btn primary scan-btn">📷 Scan scorecard<input type="file" id="scanFile" accept="image/*" hidden></label>
      <button class="btn" id="manual">＋ Enter by hand</button>
    </div>
    <p class="muted small">Take a photo of your paper scorecard. The app reads every hole, then you check it and fix anything before saving.${sync.state.enabled ? '' : ' Reading needs the home server, so connect it in Settings first; until then you can type the scores in.'}</p>
    <div id="scanStatus"></div>
    ${statsCard(s)}
    ${rounds.length ? `<h2>Rounds</h2><ul class="swing-list">${rounds.map((r) => roundItem(r)).join('')}</ul>` : `<div class="card empty"><h2>No rounds yet</h2><p>Scan your last scorecard, type one in, or start a round on the Play tab.</p></div>`}
  </main>${navBar('scores')}`;
  ctx.wireSyncBtn();
  $('#manual').onclick = async () => {
    draft = { id: uid(), createdAt: Date.now(), date: today(), course: '', tees: '', holes: newHoles(18), status: 'done', source: 'manual', gear: 1 };
    location.hash = '#/round/new';
  };
  $('#scanFile').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    await scanPhoto(ctx, file);
  };
}

function roundItem(r) {
  const n = played(r).length;
  const tp = toPar(r);
  const c = tp <= 0 ? 'var(--good)' : tp <= n * 0.6 ? 'var(--accent)' : tp <= n * 1.2 ? 'var(--watch)' : 'var(--fix)';
  return `<li><a class="swing-item" href="#/round/${esc(r.id)}">
    <div class="meta">
      <div class="title">${esc(r.course || 'Unnamed course')}</div>
      <div class="sub">${fmtDay(r.date)} · ${r.holes.length} holes${r.tees ? ` · ${esc(r.tees)} tees` : ''}${r.status === 'playing' ? ' · <b>in progress</b>' : ''}</div>
      <div class="headline">${n ? `${signed(tp)} to par${putts(r) != null ? ` · ${putts(r)} putts` : ''}` : 'No scores yet'}</div>
    </div>
    ${n ? `<div class="score" style="--c:${c}">${total(r)}</div>` : ''}
  </a></li>`;
}

async function scanPhoto(ctx, file) {
  const st = $('#scanStatus');
  st.innerHTML = '<div class="card"><b>Reading your scorecard…</b><p class="muted small">This takes about 10–30 seconds.</p><div class="bar-track"><div class="bar-fill indeterminate"></div></div></div>';
  const photo = await shrinkPhoto(file);
  const id = uid();
  draft = { id, createdAt: Date.now(), date: today(), course: '', tees: '', holes: newHoles(18), status: 'done', source: 'scan', gear: 1, photoKey: `${id}:card`, _photo: photo };
  try {
    const res = await sync.readScorecard(photo);
    await applyScan(draft, res);
  } catch (e) {
    draft.scanError = e.message;
  }
  location.hash = '#/round/new';
}

async function applyScan(r, res) {
  const n = res.holes === 9 ? 9 : 18;
  const known = res.course ? await parsFor(res.course, n) : null;
  r.course = res.course || '';
  r.tees = res.tees || '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(res.date || '')) r.date = res.date;
  r.holes = newHoles(n, res.pars.map((p, i) => p || known?.[i] || 4));
  const me = (await db.getSetting('golfer')) || '';
  const players = res.players || [];
  let pick = players.findIndex((p) => me && p.name.trim().toLowerCase() === me.toLowerCase());
  if (pick < 0) pick = 0;
  r.scan = { players, pick, unclear: res.unclear || [], notes: res.notes || '' };
  usePlayer(r, pick);
}

function usePlayer(r, i) {
  const p = r.scan?.players?.[i];
  r.scan && (r.scan.pick = i);
  r.holes.forEach((h, k) => { h.score = p?.scores?.[k] || 0; h.putts = p?.putts?.[k] || 0; });
}

// ---------- review / edit a round
export async function viewRound(ctx, id) {
  const { app, topbar } = ctx;
  let r;
  if (id === 'new') { r = draft; if (!r) { location.hash = '#/scores'; return; } } else {
    r = await db.getRound(id);
    if (!r) { location.hash = '#/scores'; return; }
  }
  const isNew = id === 'new';
  const courses = [...(await knownCourses()).values()].map((x) => x.course);
  const photo = r._photo || (r.photoKey ? await db.getBlob(r.photoKey) : null);
  const unclear = new Set((r.scan?.unclear || []).filter((u) => u.player === r.scan.pick || u.player === -1).map((u) => `${u.player === -1 ? 'par' : 'score'}-${u.hole - 1}`));
  const players = r.scan?.players || [];

  app.innerHTML = `${topbar(isNew ? 'Check your scorecard' : (r.course || 'Round'), { back: '#/scores', right: isNew ? '' : '<button class="icon-btn" id="del" aria-label="Delete round">🗑</button>' })}
  <main>
    ${r.scanError ? `<div class="card error-soft"><b>Couldn't read it automatically.</b> ${esc(r.scanError)}</div>` : ''}
    ${isNew && r.scan ? `<p class="card small">Check every number against the photo. Cells the reader wasn't sure about are <span class="unsure-key">outlined in amber</span>.${r.scan.notes ? ` <i>${esc(r.scan.notes)}</i>` : ''}</p>` : ''}
    ${photo ? `<img class="card-photo" id="photo" alt="Scorecard photo" src="${ctx.objURL(photo)}"><p class="muted small center">Tap the photo to make it bigger.</p>` : ''}
    ${isNew && players.length > 1 ? `<label>Which row is you?<select id="player">${players.map((p, i) => `<option value="${i}" ${i === r.scan.pick ? 'selected' : ''}>${esc(p.name || `Player ${i + 1}`)} (${sum(p.scores)})</option>`).join('')}</select></label>` : ''}
    <label>Course<input id="course" list="courses" value="${esc(r.course)}" placeholder="Course name" autocomplete="off"><datalist id="courses">${courses.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
    <div class="row2">
      <label>Date<input id="date" type="date" value="${esc(r.date)}"></label>
      <label>Tees<input id="tees" value="${esc(r.tees)}" placeholder="e.g. White"></label>
    </div>
    <div class="row2">
      <label>Holes<select id="nHoles"><option value="18" ${r.holes.length === 18 ? 'selected' : ''}>18</option><option value="9" ${r.holes.length === 9 ? 'selected' : ''}>9</option></select></label>
      <label>Scoring Method<select id="gear">${Object.entries(GEARS).map(([k, g]) => `<option value="${k}" ${String(r.gear || 1) === k ? 'selected' : ''}>${g.label}</option>`).join('')}</select></label>
    </div>
    <div class="table-wrap"><table class="card-grid" id="grid"></table></div>
    <p class="muted small">Zone = reached the scoring zone in regulation (✓, ✗ or O for a penalty). Down = holed out from there in ${gearOf(r).down} or fewer. Tap to change. Both are optional.</p>
    <label>Notes<textarea id="notes" rows="2" placeholder="Weather, what worked, what to practise">${esc(r.notes || '')}</textarea></label>
    <button class="btn primary block" id="save">${isNew ? 'Save round' : 'Save changes'}</button>
    <p id="saveMsg" class="small"></p>
  </main>`;

  const grid = $('#grid');
  const cyc = { sz: ['', 'y', 'n', 'o'], down: ['', 'y', 'n'] };
  const mark = { '': '·', y: '✓', n: '✗', o: 'O' };
  const draw = () => {
    const n = r.holes.length;
    const half = (a, b) => r.holes.slice(a, b);
    const row = (h, i) => {
      const d = h.score ? h.score - h.par : null;
      const cls = d == null ? '' : d <= -1 ? 'birdie' : d === 0 ? 'par' : d === 1 ? 'bogey' : 'double';
      return `<tr>
        <th>${i + 1}</th>
        <td><input class="num ${unclear.has(`par-${i}`) ? 'unsure' : ''}" data-i="${i}" data-f="par" inputmode="numeric" value="${h.par || ''}"></td>
        <td><input class="num score-in ${cls} ${unclear.has(`score-${i}`) ? 'unsure' : ''}" data-i="${i}" data-f="score" inputmode="numeric" value="${h.score || ''}"></td>
        <td><input class="num" data-i="${i}" data-f="putts" inputmode="numeric" value="${h.putts || ''}"></td>
        <td><button class="tick ${h.sz}" data-i="${i}" data-f="sz">${mark[h.sz]}</button></td>
        <td><button class="tick ${h.down}" data-i="${i}" data-f="down">${mark[h.down]}</button></td>
      </tr>`;
    };
    const tot = (label, hs) => `<tr class="tot"><th>${label}</th><td>${sum(hs.map((h) => h.par))}</td><td>${sum(hs.map((h) => h.score)) || ''}</td><td>${sum(hs.map((h) => h.putts)) || ''}</td><td>${hs.filter((h) => h.sz === 'y').length || ''}</td><td>${hs.filter((h) => h.down === 'y').length || ''}</td></tr>`;
    grid.innerHTML = `<thead><tr><th>Hole</th><th>Par</th><th>Score</th><th>Putts</th><th>Zone</th><th>Down</th></tr></thead><tbody>
      ${half(0, Math.min(9, n)).map((h, i) => row(h, i)).join('')}
      ${n === 18 ? tot('Out', half(0, 9)) + half(9, 18).map((h, i) => row(h, i + 9)).join('') + tot('In', half(9, 18)) : ''}
      ${tot('Total', r.holes)}
    </tbody>`;
  };
  draw();
  grid.addEventListener('change', (e) => {
    const el = e.target; if (!el.dataset.f) return;
    const v = parseInt(el.value, 10);
    r.holes[+el.dataset.i][el.dataset.f] = Number.isFinite(v) && v > 0 ? Math.min(v, el.dataset.f === 'par' ? 6 : 20) : 0;
    unclear.delete(`${el.dataset.f}-${el.dataset.i}`);
    draw();
  });
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('button.tick'); if (!b) return;
    const h = r.holes[+b.dataset.i], f = b.dataset.f, list = cyc[f];
    h[f] = list[(list.indexOf(h[f]) + 1) % list.length];
    draw();
  });
  $('#photo')?.addEventListener('click', (e) => e.target.classList.toggle('big'));
  $('#player')?.addEventListener('change', (e) => { usePlayer(r, +e.target.value); viewRound(ctx, id); });
  $('#nHoles').onchange = (e) => {
    const n = +e.target.value;
    r.holes = n < r.holes.length ? r.holes.slice(0, n) : r.holes.concat(newHoles(n - r.holes.length));
    draw();
  };
  $('#course').onchange = async (e) => {
    // fill pars from the last time you played this course (only while they are still blank / default)
    const p = await parsFor(e.target.value, r.holes.length);
    if (p && r.holes.every((h) => h.par === 4 || !h.par)) { r.holes.forEach((h, i) => { h.par = p[i]; }); draw(); }
  };
  $('#gear').onchange = (e) => { r.gear = +e.target.value; };
  $('#del')?.addEventListener('click', async () => {
    if (!confirm('Delete this round?')) return;
    await db.deleteRound(r.id); location.hash = '#/scores';
  });
  $('#save').onclick = async () => {
    r.course = $('#course').value.trim();
    r.date = $('#date').value || today();
    r.tees = $('#tees').value.trim();
    r.notes = $('#notes').value.trim();
    if (!r.holes.some((h) => h.score > 0)) { $('#saveMsg').textContent = 'Enter at least one score first.'; return; }
    if (r.status === 'playing' && r.holes.every((h) => h.score > 0)) r.status = 'done';
    if (r._photo) { await db.putBlob(r.photoKey, r._photo); delete r._photo; }
    if (r.scan) {
      const me = r.scan.players[r.scan.pick]?.name;
      if (me && r.scan.players.length > 1) await db.setSetting('golfer', me);
      delete r.scan.unclear;
    }
    delete r.scanError;
    await db.putRound(r);
    draft = null;
    location.hash = '#/scores';
  };
}

// ---------- Play tab
export async function viewPlay(ctx, params) {
  const { app, topbar } = ctx;
  const rounds = await db.listRounds();
  const live = rounds.find((r) => r.status === 'playing');
  const tab = params?.get('rules') || '';
  const rulesHTML = `
    <details class="card rules-card" ${!live || tab === 'sm' ? 'open' : ''}><summary><h2>The Scoring Method</h2></summary>${SCORING_METHOD}</details>
    <details class="card rules-card" ${!live || tab === 'cm' ? 'open' : ''}><summary><h2>Chris Mayson's swing keys</h2></summary>${MAYSON}</details>`;
  if (live) return playHole(ctx, live, rulesHTML);

  const courses = [...(await knownCourses()).values()].map((x) => x.course);
  app.innerHTML = `${topbar('Play', { right: `${ctx.syncBadge()}<a class="icon-btn" href="#/settings" aria-label="Settings">⚙︎</a>` })}
  <main class="with-nav">
    <section class="card">
      <h2>Start a round</h2>
      <label>Course<input id="course" list="courses" placeholder="Course name" autocomplete="off"><datalist id="courses">${courses.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
      <div class="row2">
        <label>Holes<select id="nHoles"><option>18</option><option>9</option></select></label>
        <label>Tees<input id="tees" placeholder="e.g. White"></label>
      </div>
      <label>Scoring Method<select id="gear">${Object.entries(GEARS).map(([k, g]) => `<option value="${k}">${g.label}</option>`).join('')}</select></label>
      <button class="btn primary block" id="start">⛳ Start round</button>
      <p class="muted small">Pars fill in from the last time you played the course, and you can change them hole by hole.</p>
    </section>
    ${rulesHTML}
  </main>${navBar('play')}`;
  ctx.wireSyncBtn();
  $('#start').onclick = async () => {
    const n = +$('#nHoles').value;
    const course = $('#course').value.trim();
    const id = uid();
    const r = { id, createdAt: Date.now(), date: today(), course, tees: $('#tees').value.trim(), holes: newHoles(n, await parsFor(course, n)), status: 'playing', source: 'play', gear: +$('#gear').value, current: 0 };
    await db.putRound(r);
    viewPlay(ctx);
  };
}

function playHole(ctx, r, rulesHTML) {
  const { app, topbar } = ctx;
  const i = Math.min(r.current || 0, r.holes.length - 1);
  const h = r.holes[i];
  const g = gearOf(r);
  const shown = h.score || h.par;
  const sofar = played(r);
  const btn = (f, v, label, cls = '') => `<button class="seg ${h[f] === v ? 'on' : ''} ${cls}" data-f="${f}" data-v="${v}">${label}</button>`;
  app.innerHTML = `${topbar(r.course || 'Round in progress', { right: `${ctx.syncBadge()}` })}
  <main class="with-nav play">
    <div class="hole-dots">${r.holes.map((x, k) => `<button class="dot ${k === i ? 'cur' : ''} ${x.score ? 'done' : ''}" data-go="${k}">${k + 1}</button>`).join('')}</div>
    <section class="card hole-card">
      <div class="hole-head"><h2>Hole ${i + 1}</h2>
        <div class="par-pick">Par ${[3, 4, 5].map((p) => `<button class="seg small ${h.par === p ? 'on' : ''}" data-par="${p}">${p}</button>`).join('')}</div></div>
      <div class="stepper"><span>Score</span><button data-step="score" data-d="-1">−</button><b class="${h.score ? '' : 'muted'}">${shown}</b><button data-step="score" data-d="1">＋</button></div>
      <div class="stepper"><span>Putts</span><button data-step="putts" data-d="-1">−</button><b>${h.putts || 0}</b><button data-step="putts" data-d="1">＋</button></div>
      <div class="sm-game"><div><b>Game 1:</b> within ${g.yards} yds in ${regShots(h.par)} shot${regShots(h.par) > 1 ? 's' : ''}, no penalty?</div>
        <div class="segs">${btn('sz', 'y', '✓ Yes', 'y')}${btn('sz', 'n', '✗ No', 'n')}${btn('sz', 'o', 'O Penalty', 'o')}</div></div>
      <div class="sm-game"><div><b>Game 2:</b> down in ${g.down} or fewer from there?</div>
        <div class="segs">${btn('down', 'y', '✓ Yes', 'y')}${btn('down', 'n', '✗ No', 'n')}</div></div>
      <div class="row2">
        <button class="btn" id="prev" ${i === 0 ? 'disabled' : ''}>‹ Hole ${i}</button>
        ${i < r.holes.length - 1 ? `<button class="btn primary" id="next">Hole ${i + 2} ›</button>` : '<button class="btn primary" id="finish">Finish round</button>'}
      </div>
    </section>
    <div class="card running small">
      <b>${sofar.length ? `${total(r)} (${signed(toPar(r))})` : 'No holes yet'}</b> after ${sofar.length} hole${sofar.length === 1 ? '' : 's'}
      · Game 1 ✓ ${r.holes.filter((x) => x.sz === 'y').length} · Game 2 ✓ ${r.holes.filter((x) => x.down === 'y').length}${r.holes.some((x) => x.sz === 'o') ? ` · O ${r.holes.filter((x) => x.sz === 'o').length}` : ''}
    </div>
    ${rulesHTML}
    <p class="center"><button class="link" id="edit">Edit the whole card</button> · <button class="link" id="abandon">Delete this round</button></p>
  </main>${navBar('play')}`;
  ctx.wireSyncBtn();

  const save = async () => { await db.putRound(r); playHole(ctx, r, rulesHTML); };
  const commitScore = () => { if (!h.score) h.score = h.par; };
  app.querySelectorAll('[data-step]').forEach((b) => b.onclick = () => {
    const f = b.dataset.step, d = +b.dataset.d;
    const cur = f === 'score' ? (h.score || h.par) : (h.putts || 0);
    h[f] = Math.max(f === 'score' ? 1 : 0, Math.min(f === 'score' ? 15 : 6, cur + d));
    save();
  });
  app.querySelectorAll('[data-par]').forEach((b) => b.onclick = () => { h.par = +b.dataset.par; save(); });
  app.querySelectorAll('.seg[data-f]').forEach((b) => b.onclick = () => { h[b.dataset.f] = h[b.dataset.f] === b.dataset.v ? '' : b.dataset.v; save(); });
  app.querySelectorAll('[data-go]').forEach((b) => b.onclick = () => { r.current = +b.dataset.go; save(); });
  $('#prev').onclick = () => { r.current = i - 1; save(); };
  $('#next') && ($('#next').onclick = () => { commitScore(); r.current = i + 1; save(); });
  $('#finish') && ($('#finish').onclick = async () => {
    commitScore();
    const missing = r.holes.map((x, k) => (x.score ? null : k + 1)).filter(Boolean);
    if (missing.length && !confirm(`No score on hole${missing.length > 1 ? 's' : ''} ${missing.join(', ')}. Finish anyway?`)) return;
    r.status = 'done';
    await db.putRound(r);
    location.hash = `#/round/${r.id}`;
  });
  $('#edit').onclick = () => { location.hash = `#/round/${r.id}`; };
  $('#abandon').onclick = async () => { if (confirm('Delete this round and its scores?')) { await db.deleteRound(r.id); viewPlay(ctx); } };
}
