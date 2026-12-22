// Front-page dashboard: today's focus, goals, progress trend, shot results,
// practice streak. Pure functions over the swing list that return HTML.
import { OUTCOMES } from './outcomes.js';
import { icon } from './icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 86400000;
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
const flagged = (f) => f.status === 'fix' || f.status === 'watch';
const graded = (f) => f.status === 'fix' || f.status === 'watch' || f.status === 'good';
const findingsOf = (s) => (s.angles || []).filter((a) => !a.error).flatMap((a) => a.findings || []);
export const analyzed = (swings) => swings.filter((s) => Number.isFinite(s.summary?.score));

// Worst status for a check across a swing's angles (a swing can measure it twice).
export function statusIn(sw, id) {
  const fs = findingsOf(sw).filter((f) => f.id === id && graded(f));
  if (!fs.length) return null;
  return fs.some((f) => f.status === 'fix') ? 'fix' : fs.some((f) => f.status === 'watch') ? 'watch' : 'good';
}

export function focus(swings) {
  const recent = analyzed(swings).slice(0, 5);
  if (!recent.length) return null;
  const tally = new Map();
  for (const sw of recent) {
    const seen = new Set();
    for (const f of findingsOf(sw)) {
      if (!flagged(f) || seen.has(f.id)) continue;
      seen.add(f.id);
      const t = tally.get(f.id) || { id: f.id, title: f.title, score: 0, count: 0, drill: null };
      t.score += f.status === 'fix' ? 2 : 1; t.count++;
      t.drill ||= f.drill; t.target ||= f.target;
      tally.set(f.id, t);
    }
  }
  const top = [...tally.values()].sort((a, b) => b.score - a.score)[0];
  return top ? { ...top, of: recent.length } : { none: true, of: recent.length };
}

export function goalProgress(goal, swings) {
  const withIt = analyzed(swings).filter((s) => statusIn(s, goal.id)).slice(0, goal.m);
  const good = withIt.filter((s) => statusIn(s, goal.id) === 'good').length;
  return { good, of: withIt.length, met: good >= goal.n };
}

export function trend(swings) {
  const chron = analyzed(swings).slice(0, 20).reverse();
  const ids = new Map();
  for (const sw of analyzed(swings).slice().reverse()) {
    for (const f of findingsOf(sw)) if (graded(f) && !ids.has(f.id)) ids.set(f.id, f.title);
  }
  const moves = [];
  for (const [id, title] of ids) {
    const seq = analyzed(swings).slice().reverse().map((s) => statusIn(s, id)).filter(Boolean).slice(-10);
    if (seq.length < 4) continue;
    const half = Math.floor(seq.length / 2);
    const older = seq.slice(0, half), newer = seq.slice(half);
    const rate = (a) => a.filter((x) => x === 'good').length / a.length;
    const d = rate(newer) - rate(older);
    if (Math.abs(d) >= 0.25) moves.push({ id, title, d, newer: [newer.filter((x) => x === 'good').length, newer.length], older: [older.filter((x) => x === 'good').length, older.length] });
  }
  moves.sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  return { points: chron.map((s) => ({ id: s.id, t: s.createdAt, score: s.summary.score, title: s.title })), improving: moves.filter((m) => m.d > 0).slice(0, 2), slipping: moves.filter((m) => m.d < 0).slice(0, 2) };
}

export function shotStats(swings) {
  const tagged = swings.filter((s) => s.outcome).slice(0, 10);
  const counts = {};
  for (const s of tagged) counts[s.outcome] = (counts[s.outcome] || 0) + 1;
  const good = tagged.filter((s) => OUTCOMES[s.outcome]?.good).length;
  return { n: tagged.length, good, pct: tagged.length ? Math.round((100 * good) / tagged.length) : null, counts };
}

export function practice(swings, now = Date.now()) {
  const days = new Set(swings.map((s) => dayKey(s.createdAt)));
  const weekDays = new Set(swings.filter((s) => now - s.createdAt < 7 * DAY).map((s) => dayKey(s.createdAt)));
  let streak = 0;
  let t = now;
  if (!days.has(dayKey(t))) t -= DAY; // a streak survives until the end of today
  while (days.has(dayKey(t))) { streak++; t -= DAY; }
  return { week: weekDays.size, weekSwings: swings.filter((s) => now - s.createdAt < 7 * DAY).length, streak, total: swings.length };
}

// ---------- HTML

function sparkline(points, noun) {
  if (points.length < 2) return `<p class="muted small">Analyze a few more ${noun}s to see your trend.</p>`;
  const W = 320, H = 120, L = 28, R = 10, T = 10, B = 18;
  const x = (i) => L + (i * (W - L - R)) / (points.length - 1);
  const y = (v) => T + ((100 - v) * (H - T - B)) / 100;
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.score).toFixed(1)}`).join('');
  const grid = [0, 50, 100].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${v}</text>`).join('');
  const last = points[points.length - 1];
  const fmt = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Score over your last ${points.length} ${noun}s, latest ${last.score}">
    ${grid}
    <path d="${path}" class="line"/>
    ${points.map((p, i) => `<g class="pt" data-tip="${esc(`${fmt(p.t)} · ${p.title}: ${p.score}`)}"><circle cx="${x(i)}" cy="${y(p.score)}" r="12" class="hit"/><circle cx="${x(i)}" cy="${y(p.score)}" r="4" class="dot"/></g>`).join('')}
    <text x="${x(points.length - 1)}" y="${y(last.score) - 9}" class="lbl" text-anchor="end">${last.score}</text>
  </svg>
  <div class="spark-tip muted small" aria-live="polite">Tap a point for details.</div>
  <details class="small"><summary class="muted">Table</summary><table class="mini">${points.slice().reverse().map((p) => `<tr><td>${fmt(p.t)}</td><td>${esc(p.title)}</td><td>${p.score}</td></tr>`).join('')}</table></details>`;
}

export function dashboardHTML(swings, allGoals, kind = 'full') {
  const putt = kind === 'putt', noun = putt ? 'putt' : 'swing', newHref = putt ? '#/new?kind=putt' : '#/new';
  const goals = allGoals.filter((g) => g.id.startsWith('putt-') === putt);
  const q = putt ? '?kind=putt' : '';
  if (!swings.length) return '';
  const fc = focus(swings);
  const tr = trend(swings);
  const sh = shotStats(swings);
  const pr = practice(swings);
  const parts = [];

  parts.push(`<section class="card focus">
    <div class="eyebrow">Today's focus</div>
    ${fc && !fc.none ? `<h2>${esc(fc.title)}</h2>
      <p class="small muted">Flagged in ${fc.count} of your last ${fc.of} ${noun}${fc.of === 1 ? '' : 's'}. Target: ${esc(fc.target)}.</p>
      ${fc.drill ? `<div class="drill small"><b>Drill:</b> ${esc(fc.drill)}</div>` : ''}
      <div class="row2"><a class="btn primary" href="${newHref}">${icon('record')} Record a ${noun}</a>${goals.some((g) => g.id === fc.id) ? `<span class="btn ghost">${icon('target')} Goal set</span>` : `<button class="btn" data-goal="${esc(fc.id)}" data-title="${esc(fc.title)}">${icon('target')} Make it a goal</button>`}</div>`
    : `<h2>Nothing flagged lately 👏</h2><p class="small muted">Your last ${fc?.of || 0} ${noun}s look solid. Keep recording to stay on track.</p><a class="btn primary block" href="${newHref}">${icon('record')} Record a ${noun}</a>`}
  </section>`);

  if (goals.length) {
    parts.push(`<section class="card goals"><div class="eyebrow">Goals</div>${goals.map((g) => {
      const p = goalProgress(g, swings);
      const pct = Math.min(100, Math.round((100 * p.good) / g.n));
      return `<div class="goal"><div class="goal-head"><b>${esc(g.title)}</b> ${p.met ? '<span class="pill good">✓ Met</span>' : ''}<button class="link" data-ungoal="${esc(g.id)}" aria-label="Remove goal">Remove</button></div>
        <div class="small muted">Good in ${g.n} of your last ${g.m} ${noun}s that measure it · now ${p.good} of ${p.of}</div>
        <div class="bar-track" role="progressbar" aria-valuenow="${p.good}" aria-valuemax="${g.n}"><div class="bar-fill" style="width:${pct}%"></div></div></div>`;
    }).join('')}</section>`);
  }

  parts.push(`<div class="tiles home-tiles">
    <div class="tile"><div class="eyebrow">${putt ? 'Good putts' : 'Good shots'}</div><div class="hero">${sh.pct == null ? '–' : `${sh.pct}%`}</div>
      <div class="small muted">${sh.n ? `${sh.good} of last ${sh.n} tagged` : `Tag ${putt ? 'putt' : 'shot'} results to track`}</div>
      ${sh.n ? `<div class="chips">${Object.entries(sh.counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="chip ${OUTCOMES[k]?.good ? 'good' : 'bad'}">${esc(OUTCOMES[k]?.label.replace(/ 👍$/, '') || k)} ${n}</span>`).join('')}</div>` : ''}</div>
    <div class="tile"><div class="eyebrow">Practice</div><div class="hero">${pr.streak}<span class="unit"> day${pr.streak === 1 ? '' : 's'}</span></div>
      <div class="small muted">streak · ${pr.week} session${pr.week === 1 ? '' : 's'} (${pr.weekSwings} ${noun}${pr.weekSwings === 1 ? '' : 's'}) this week</div></div>
  </div>`);

  parts.push(`<section class="card trend"><div class="eyebrow">Progress</div>
    ${sparkline(tr.points, noun)}
    ${tr.improving.length || tr.slipping.length ? `<ul class="moves small">
      ${tr.improving.map((m) => `<li>▲ <b>${esc(m.title)}</b> improving: good in ${m.newer[0]} of ${m.newer[1]} recent ${noun}s (was ${m.older[0]} of ${m.older[1]})</li>`).join('')}
      ${tr.slipping.map((m) => `<li>▼ <b>${esc(m.title)}</b> slipping: good in ${m.newer[0]} of ${m.newer[1]} recent ${noun}s (was ${m.older[0]} of ${m.older[1]})</li>`).join('')}
    </ul>` : ''}
    <div class="row-btns">${analyzed(swings).length >= 2 ? '<a class="btn small" href="#/compare${q}">⇆ Compare</a>' : ''}<a class="btn small" href="#/progress${q}">📈 Each check</a><a class="btn small" href="#/drills${q}">🏋️ Drills</a>${putt ? '' : '<a class="btn small" href="#/practice">🎯 Practice mode</a>'}</div>
  </section>`);
  return parts.join('');
}

export function filterSwings(swings, f) {
  const now = Date.now();
  return swings.filter((s) => (!f.club || s.club === f.club)
    && (!f.outcome || (f.outcome === 'bad' ? s.outcome && !OUTCOMES[s.outcome]?.good : f.outcome === 'none' ? !s.outcome : s.outcome === f.outcome))
    && (!f.days || now - s.createdAt < f.days * DAY));
}
