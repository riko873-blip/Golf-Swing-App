// Pure putting-stroke analysis: no DOM, no MediaPipe. Same input as analysis.js
// (pose frames sampled from one video) and the same output shape, so the rest of
// the app (photo evidence, scores, goals, compare) works on putts unchanged.
//
// Face-on videos measure the stroke. Down-the-line videos measure the setup only:
// from there the hands move straight at the camera, so timing can't be read.
// The putter and ball are not tracked. Impact is taken as the moment the hands
// come back to where they started.
import { L, px, sideIdx, cleanFrames, detectView } from './analysis.js';

const EYES = [2, 5];
const LEG_INCHES = 32.7; // hip joint to ankle of an average adult, used to turn pixels into inches
const deg = (r) => (r * 180) / Math.PI;
const median = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
const lower = (v, good, watch) => (!Number.isFinite(v) ? 'unknown' : v <= good ? 'good' : v <= watch ? 'watch' : 'fix');
const range = (v, [gl, gh], [wl, wh]) => (!Number.isFinite(v) ? 'unknown' : v >= gl && v <= gh ? 'good' : v >= wl && v <= wh ? 'watch' : 'fix');
const inch = (v) => `${v.toFixed(1)} in`;

export const isPutt = (sw) => sw?.kind === 'putt';
export const kindOf = (sw) => (isPutt(sw) ? 'putt' : 'full');

// Everything is measured from the feet, which don't move in a putt, so a
// hand-held camera drifting a little does not look like the golfer moving.
function bodyTracks(frames, w, h) {
  const mid = (f, ids) => {
    const ps = ids.map((i) => px(f, i, w, h));
    return [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length];
  };
  const get = (fn) => frames.map((f) => (f?.lm ? fn(f) : null));
  const feet = smooth2(get((f) => mid(f, [L.L_ANK, L.R_ANK])), 3);
  const rel = (ids, k = 1) => smooth2(get((f) => mid(f, ids)), k).map((p, i) => (p && feet[i] ? [p[0] - feet[i][0], p[1] - feet[i][1]] : null));
  return {
    feet, hands: rel([L.L_WR, L.R_WR]), head: rel([L.NOSE, L.L_EAR, L.R_EAR], 2), hips: rel([L.L_HIP, L.R_HIP], 2), shoulders: rel([L.L_SH, L.R_SH]),
    lSh: rel([L.L_SH], 2), rSh: rel([L.R_SH], 2),
    stance: get((f) => Math.abs(px(f, L.L_ANK, w, h)[0] - px(f, L.R_ANK, w, h)[0])),
  };
}

// Moving average of points; a missing frame stays missing.
function smooth2(pts, k) {
  return pts.map((p, i) => {
    if (!p) return null;
    let x = 0, y = 0, n = 0;
    for (let j = Math.max(0, i - k); j <= Math.min(pts.length - 1, i + k); j++) if (pts[j]) { x += pts[j][0]; y += pts[j][1]; n++; }
    return [x / n, y / n];
  });
}

const legLength = (frames, tr) => median(frames.map((_, i) => (tr.hips[i] ? -tr.hips[i][1] : null)).filter((v) => v > 0)) || 1;

// Turning points of a noisy signal: a new high or low only counts once the
// signal has come back by `gap`, so jitter is ignored.
function turningPoints(d, gap) {
  const out = [];
  let hi = -1, lo = -1, dir = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] == null) continue;
    if (hi < 0) { hi = lo = i; continue; }
    if (d[i] > d[hi]) hi = i;
    if (d[i] < d[lo]) lo = i;
    if (dir >= 0 && d[hi] - d[i] > gap) { if (dir > 0 || hi > 0) out.push({ i: hi, high: true }); dir = -1; lo = i; } else if (dir <= 0 && d[i] - d[lo] > gap) { if (dir < 0) out.push({ i: lo, high: false }); dir = 1; hi = i; }
  }
  if (dir > 0) out.push({ i: hi, high: true }); else if (dir < 0) out.push({ i: lo, high: false });
  return out;
}

// Walk back from the end of the backstroke to where the hands were last still.
function strokeStart(d, t, top) {
  let vmax = 0;
  for (let i = top - 1; i > 0; i--) {
    if (d[i] == null || d[i - 1] == null) return d[i] == null ? i + 1 : i;
    const v = (d[i] - d[i - 1]) / Math.max(1e-6, t[i] - t[i - 1]);
    vmax = Math.max(vmax, v);
    if (d[top] - d[i] > 0.8 && v < 0.12 * vmax) return i;
  }
  return 0;
}

// Time at which the hands pass `level` on the way forward, between frames.
function crossing(d, t, top, end, level) {
  for (let i = top + 1; i <= end; i++) {
    if (d[i] == null || d[i - 1] == null || d[i] > level) continue;
    const span = d[i - 1] - d[i];
    const time = t[i] - (span > 0 ? (level - d[i]) / span : 0) * (t[i] - t[i - 1]);
    return { i: time - t[i - 1] < t[i] - time ? Math.max(top + 1, i - 1) : i, time };
  }
  return null;
}

// d is hand position in inches, + = away from the target.
export function detectStroke(d, t, { stance, feet }, unit) {
  const pts = turningPoints(d, 1);
  const found = [];
  pts.forEach((p, n) => {
    const next = pts[n + 1];
    if (!p.high || !next) return;
    const start = strokeStart(d, t, p.i);
    const back = d[p.i] - d[start], through = d[start] - d[next.i];
    if (back < 1.2 || through < 0.5) return;
    if (t[p.i] - t[start] < 0.15 || through > 4 * back) return;
    let valid = 0, stepped = false;
    for (let i = start; i <= next.i; i++) {
      if (d[i] == null) continue;
      valid++;
      if (Math.abs(stance[i] - stance[start]) > 4 * unit) stepped = true; // feet moved
      if (feet[i] && feet[i - 1] && Math.abs(feet[i][0] - feet[i - 1][0]) > 2 * unit) stepped = true; // walking, or the camera swung round
    }
    if (stepped || valid < 0.8 * (next.i - start + 1)) return;
    const imp = crossing(d, t, p.i, next.i, d[start]);
    if (!imp) return;
    // a real putt starts from a still address; a practice stroke usually swings freely
    let still = 0, n0 = 0;
    for (let i = start; i >= 0 && t[start] - t[i] <= 0.4; i--) { n0++; if (d[i] != null && Math.abs(d[i] - d[start]) < 0.6) still++; }
    found.push({ address: start, top: p.i, impact: imp.i, finish: next.i, impactTime: imp.time, still: t[start] - t[0] < 0.1 ? 0.5 : still / n0 });
  });
  if (!found.length) return null;
  // the last stroke from a still address wins: practice strokes come first
  const best = Math.max(...found.map((s) => s.still));
  return found.filter((s) => s.still >= best - 0.25).pop();
}

// Down-the-line: the stillest half second in putting posture is the setup.
function detectSetup(frames, tr, unit, w, h) {
  let best = -1, bestMove = Infinity;
  for (let i = 0; i < frames.length; i++) {
    if (!frames[i]?.lm || spineTilt(frames[i], w, h) < 15) continue;
    let move = 0, n = 0;
    for (let j = i; j < frames.length && frames[j].t - frames[i].t <= 0.5; j++) {
      if (!tr.hands[j]) { n = 0; break; }
      move = Math.max(move, Math.hypot(tr.hands[j][0] - tr.hands[i][0], tr.hands[j][1] - tr.hands[i][1]) + Math.hypot(tr.head[j][0] - tr.head[i][0], tr.head[j][1] - tr.head[i][1]));
      n = j - i + 1;
    }
    if (n < 3 || tr.hands[i][1] < (tr.hips[i][1] + tr.shoulders[i][1]) / 2) continue;
    if (move / unit < bestMove - 0.1) { bestMove = move / unit; best = i + Math.floor(n / 2); }
  }
  return best;
}

function spineTilt(f, w, h) {
  const m = (a, b) => { const p = px(f, a, w, h), q = px(f, b, w, h); return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; };
  const sh = m(L.L_SH, L.R_SH), hp = m(L.L_HIP, L.R_HIP);
  return deg(Math.atan2(Math.abs(sh[0] - hp[0]), hp[1] - sh[1]));
}

export function analyzePutt(rawFrames, opts) {
  const { width: w, height: h, handed = 'right' } = opts;
  const frames = cleanFrames(rawFrames, w, h);
  if (frames.filter((f) => f.lm).length < 5) return { error: 'Could not find a golfer in enough frames. Make sure your whole body is in view and well lit.' };
  const tr = bodyTracks(frames, w, h);
  const unit = legLength(frames, tr) / LEG_INCHES; // pixels per inch
  let view = opts.view && opts.view !== 'auto' ? opts.view : null;
  if (!view) {
    // most common reading over the clip, so one odd frame can't pick the wrong checks
    const votes = {};
    for (const f of frames) if (f.lm) { const v = detectView(f, w, h); votes[v] = (votes[v] || 0) + 1; }
    view = Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0];
  }
  const res = view === 'dtl' ? setupChecks(frames, tr, unit, opts) : strokeChecks(frames, tr, unit, view, handed, opts);
  if (res.error) return res;
  const rank = { fix: 0, watch: 1, good: 2, info: 3, unknown: 4 };
  res.findings.sort((a, b) => rank[a.status] * 100 + a.priority - (rank[b.status] * 100 + b.priority));
  return { view, ...res };
}

// ---------- face-on: the stroke
function strokeChecks(frames, tr, unit, view, handed, { width: w, height: h, phases: given }) {
  const s = sideIdx(handed);
  const t = frames.map((f) => f.t);
  // Which way is "back": the trail foot's side, over the whole clip.
  const trailDir = Math.sign(median(frames.filter((f) => f.lm).map((f) => f.lm[s.trailAnk][0] - f.lm[s.leadAnk][0]))) || 1;
  const d = tr.hands.map((p) => (p ? (p[0] * trailDir) / unit : null));

  let ph;
  if (given) {
    const { address, top } = given;
    let finish = top;
    for (let i = top + 1, low = Infinity; i < d.length; i++) {
      if (d[i] == null) continue;
      if (d[i] < low) { low = d[i]; finish = i; } else if (d[i] > low + 1) break;
    }
    const imp = given.impact > top ? { i: given.impact, time: t[given.impact] } : crossing(d, t, top, finish, d[address]);
    if (!imp || d[address] == null || d[top] == null || d[imp.i] == null) return { error: 'Could not follow the stroke from those key frames. Check the address, end of backstroke and impact times.' };
    ph = { address, top, impact: imp.i, impactTime: imp.time, finish: Math.max(finish, imp.i) };
  } else {
    ph = detectStroke(d, t, tr, unit);
    if (!ph) return { error: 'Could not find a putting stroke in this video. Film face-on with your whole body in view and the camera still, from address until the putter stops. For a down-the-line video, choose that camera angle.' };
  }
  if (tr.hands[ph.top][1] < (tr.hips[ph.top][1] + tr.shoulders[ph.top][1]) / 2) return { error: 'This looks like a full swing, not a putt. Add it under Full swing instead.' };

  const at = (track, i) => track[i] || track[ph.address];
  const maxMove = (track, from, to, base = from) => {
    let m = 0, frame = from;
    for (let i = from; i <= to; i++) {
      if (!track[i]) continue;
      const v = Math.hypot(track[i][0] - at(track, base)[0], track[i][1] - at(track, base)[1]) / unit;
      if (v > m) { m = v; frame = i; }
    }
    return { m, frame };
  };
  const findings = [];
  const metrics = {};

  // --- Tempo
  const back = t[ph.top] - t[ph.address], fwd = ph.impactTime - t[ph.top];
  const ratio = back / fwd;
  const step = (t[t.length - 1] - t[0]) / Math.max(1, t.length - 1);
  const rough = step > 0.05;
  Object.assign(metrics, { backswingTime: back, downswingTime: fwd, tempoRatio: ratio });
  {
    const st = rough ? 'info' : range(ratio, [1.6, 2.5], [1.3, 3]);
    findings.push({
      id: 'putt-tempo', title: 'Putting tempo', value: `${ratio.toFixed(1)} : 1 (${back.toFixed(2)} s back, ${fwd.toFixed(2)} s to the ball)`, status: st, frame: 'top', priority: 2,
      target: 'about 2 : 1, where tour players sit (backstroke twice as long as the stroke to the ball)',
      text: st === 'good' ? 'Your backstroke takes about twice as long as the stroke into the ball, the rhythm good putters share. It is what makes distance control repeatable.'
        : st === 'info' ? 'This clip was sampled sparsely, so treat the ratio as a rough guide.'
          : ratio < 1.6 ? 'Your backstroke is quick compared with the stroke through the ball. A snatched backstroke is hard to repeat, so the speed of your putts varies.'
            : 'Your backstroke is slow and the stroke into the ball is quick. That is a hit rather than a swing, and distance control suffers.',
      drill: st === 'good' || st === 'info' ? null : 'Putt to a steady "one-two" count: "one" at the end of the backstroke, "two" at the ball. Keep the same count for short and long putts and change only the length of the stroke.',
      overlays: [],
      note: rough ? 'Trim the video to just the stroke for a better reading.' : 'The ratio is the same in slow motion. At 30 frames a second it can be off by about 0.2.',
    });
  }

  // --- Head and lower body
  const steady = (id, title, track, limits, priority, what, texts, drill, overlays) => {
    const { m } = maxMove(track, ph.address, ph.impact);
    const st = lower(m, ...limits);
    metrics[id] = m;
    findings.push({ id, title, value: `moved about ${inch(m)}`, status: st, frame: 'compare', pair: ['address', 'impact'], priority, target: `less than about ${limits[0]} in of ${what} movement before the ball is gone`, text: texts[st === 'good' ? 0 : 1], drill: st === 'good' ? null : drill, overlays, note: 'Inches assume an average adult height, and are measured from your feet.' });
  };
  steady('putt-head', 'Head still to impact', tr.head, [1.3, 2.3], 1, 'head',
    ['Your head stays still while the putter swings underneath it, so the putter can come back to where it started.',
      'Your head moves during the stroke. When the head goes, the shoulders and the putter path go with it, so the ball starts off line.'],
    'Putt with your forehead lightly touching a wall and the putter swinging along the skirting board. No contact lost, no extra pressure.',
    [{ type: 'refV', from: 'address', pt: L.NOSE, label: 'address head line', feet: true }, { type: 'point', pt: L.NOSE }]);
  steady('putt-body', 'Quiet lower body', tr.hips, [1, 2], 3, 'hips',
    ['Your hips stay quiet and the stroke comes from above them.',
      'Your hips move during the stroke. The lower body has no job in a putt, and any slide shifts the bottom of the stroke.'],
    'Hold a headcover or ball between your knees and hit ten putts without dropping it. Feel your weight stay slightly on your lead foot throughout.',
    [{ type: 'refV', from: 'address', ptMid: [L.L_HIP, L.R_HIP], label: 'address hip line', feet: true }, { type: 'point', ptMid: [L.L_HIP, L.R_HIP] }]);

  // --- Looking up early: head movement just after the ball has gone
  {
    const until = ph.impactTime + 0.7 * fwd;
    let end = ph.impact;
    while (end + 1 < frames.length && t[end + 1] <= until) end++;
    if (end > ph.impact && tr.head[end]) {
      const { m, frame } = maxMove(tr.head, ph.impact, end);
      ph.after = frame > ph.impact ? frame : end;
      const st = lower(m, 1.3, 2.5);
      metrics.puttPeek = m;
      findings.push({
        id: 'putt-peek', title: 'Eyes down through the ball', value: `head moved about ${inch(m)} just after impact`, status: st, frame: 'compare', pair: ['impact', 'after'], priority: 4,
        target: 'head stays down until the ball is well on its way',
        text: st === 'good' ? 'You keep your head down through the strike instead of looking up to follow the ball.' : 'Your head comes up to follow the ball right after impact. The move usually starts just before the strike, which opens the shoulders and the face.',
        drill: st === 'good' ? null : 'On putts inside six feet, listen for the ball to drop before you look. Put a coin under the ball and see the coin before you lift your head.',
        overlays: [{ type: 'point', pt: L.NOSE }],
      });
    }
  }

  // --- Shoulders and hands as one unit: the angle between the shoulder line and
  // the line down to the hands stays the same when the shoulders do the work.
  {
    const lead = s.leadSh === L.L_SH ? tr.lSh : tr.rSh, trail = s.leadSh === L.L_SH ? tr.rSh : tr.lSh;
    const parts = (i) => {
      if (!lead[i] || !tr.hands[i]) return null;
      const line = Math.atan2(trail[i][1] - lead[i][1], trail[i][0] - lead[i][0]);
      const arm = Math.atan2(tr.hands[i][1] - tr.shoulders[i][1], tr.hands[i][0] - tr.shoulders[i][0]);
      return { line, arm };
    };
    const diff = (a, b) => { let x = a - b; while (x > Math.PI) x -= 2 * Math.PI; while (x < -Math.PI) x += 2 * Math.PI; return deg(x); };
    const p0 = parts(ph.address);
    let off = 0;
    for (let i = ph.address; i <= ph.impact; i++) { const p = parts(i); if (p) off = Math.max(off, Math.abs(diff(p.line - p.arm, p0.line - p0.arm))); }
    const pT = parts(ph.top);
    const rock = pT ? Math.abs(diff(pT.line, p0.line)) : NaN;
    Object.assign(metrics, { puttTriangle: off, shoulderRock: rock });
    const st = lower(off, 8, 14);
    findings.push({
      id: 'putt-triangle', title: 'Shoulders and arms as one', value: `triangle changed ${Math.round(off)}°`, status: st, frame: 'compare', priority: 2,
      target: 'the triangle of shoulders and hands keeps its shape (within about 8°)',
      text: st === 'good' ? `Your shoulders rock the putter back and through (about ${Math.round(rock)}° going back) and the triangle keeps its shape. That is a simple stroke to repeat.` : `Your hands and arms swing on their own instead of being carried by your shoulders (which rock only about ${Math.round(rock)}° going back). Handsy strokes are hard to repeat under pressure.`,
      drill: st === 'good' ? null : 'Hold a club across your chest under both armpits and rock your shoulders so it tips like a see-saw. Then putt with the same feel, keeping the armpits lightly closed.',
      overlays: [{ type: 'triangle', pts: [s.leadSh, s.trailSh], ptMid: [L.L_WR, L.R_WR], status: st }],
      note: 'This follows your shoulders and hands. The putter itself is not tracked, so a small flick of the wrists alone may not show.',
    });
  }

  // --- Through-stroke length
  {
    const b = d[ph.top] - d[ph.address], th = d[ph.address] - d[ph.finish];
    const cut = ph.finish >= frames.length - 2; // clip ends mid follow-through
    const q = th / b;
    Object.assign(metrics, { puttBack: b, puttThrough: th, puttThroughRatio: q });
    const st = cut ? 'info' : range(q, [0.85, 2], [0.65, 2.7]);
    findings.push({
      id: 'putt-through', title: 'Through-stroke', value: `hands ${inch(b)} back, ${inch(th)} through`, status: st, frame: 'compare', pair: ['top', 'finish'], priority: 3,
      target: 'through at least as far as you went back',
      text: st === 'info' ? 'The clip ends before the putter stops, so the follow-through is cut short here.'
        : st === 'good' ? 'You swing through about as far as you go back, or a little farther, so the putter is still moving freely at the ball.'
          : q < 0.85 ? 'Your follow-through is shorter than your backstroke. The putter is slowing down into the ball, which leaves putts short and lets the face twist.'
            : 'Your backstroke is short for the length of your follow-through, so you have to push the putter at the ball. Speed gets hard to judge.',
      drill: st === 'good' || st === 'info' ? null : 'Put a tee in the ground one putter-length behind the ball and another the same distance ahead. Swing from tee to tee, letting the longer putts come from a wider gap.',
      overlays: [{ type: 'refV', from: 'address', ptMid: [L.L_WR, L.R_WR], label: 'hands at address', feet: true }, { type: 'point', ptMid: [L.L_WR, L.R_WR] }],
      note: 'This is how far your hands travel. The putter head travels farther.',
    });
  }
  return { phases: { ...ph, mid: -1, delivery: -1 }, metrics, findings };
}

// ---------- down-the-line: the setup
function setupChecks(frames, tr, unit, { width: w, height: h, phases: given }) {
  const i = given ? given.address : detectSetup(frames, tr, unit, w, h);
  const f = frames[i];
  if (!f?.lm) return { error: 'Could not find your putting setup in this video. Film from behind the ball along the target line, whole body in view, and stay still over the ball for a second.' };
  const P = (ids) => ids.map((k) => px(f, k, w, h)).reduce((a, p) => [a[0] + p[0] / ids.length, a[1] + p[1] / ids.length], [0, 0]);
  // The far arm is hidden behind the near one and its wrist is mostly a guess,
  // so use only the arm the camera sees.
  const seen = (el, wr) => (f.lm[el][3] ?? 1) + (f.lm[wr][3] ?? 1);
  const [nearSh, nearWr] = seen(L.L_EL, L.L_WR) > seen(L.R_EL, L.R_WR) ? [L.L_SH, L.L_WR] : [L.R_SH, L.R_WR];
  const hands = P([nearWr]), sh = P([nearSh]), hips = P([L.L_HIP, L.R_HIP]), eyes = P(EYES);
  const ball = Math.sign(hands[0] - hips[0]) || 1; // which way the ball is
  const tilt = spineTilt(f, w, h);
  const reach = ((hands[0] - sh[0]) * ball) / unit, eyeOut = ((eyes[0] - hands[0]) * ball) / unit;
  const metrics = { puttTilt: tilt, handsFromShoulders: reach, eyesFromHands: eyeOut };
  const findings = [];
  {
    const st = range(tilt, [28, 52], [20, 60]);
    findings.push({
      id: 'putt-posture', title: 'Putting posture', value: `${Math.round(tilt)}° forward tilt`, status: st, frame: 'address', priority: 1,
      target: 'about 30–50° of forward bend from the hips',
      text: st === 'good' ? 'You bend from the hips enough for your arms to hang and your shoulders to rock.' : tilt < 28 ? 'You stand tall over the ball. The more upright you are, the more the shoulders turn around you instead of rocking, and the putter swings in to out.' : 'You are bent well over the ball. That is hard to hold still, and it crowds your arms.',
      drill: st === 'good' ? null : 'Stand tall, hold the putter out in front, then push your hips back until your arms hang straight down. Soften your knees and lower the putter to the ground.',
      overlays: [{ type: 'spine' }, { type: 'vline', ptMid: [L.L_HIP, L.R_HIP], label: 'vertical' }],
    });
  }
  {
    const st = range(reach, [-2.5, 4], [-4.5, 7]);
    findings.push({
      id: 'putt-hang', title: 'Arms hanging', value: Math.abs(reach) < 1 ? 'hands under shoulders' : `hands ${inch(Math.abs(reach))} ${reach > 0 ? 'outside' : 'inside'} your shoulders`, status: st, frame: 'address', priority: 2,
      target: 'hands hanging almost directly under your shoulders',
      text: st === 'good' ? 'Your hands hang under your shoulders, so the putter can swing without your arms steering it.' : reach > 0 ? 'You are reaching for the ball. With the hands out in front, the arms have to hold the putter up and the stroke curves more.' : 'Your hands are tucked in close to your body, so there is little room for the arms to swing.',
      drill: st === 'good' ? null : 'Get into your posture without a putter and let your arms go limp. Clap your hands together where they hang, and take your grip there.',
      overlays: [{ type: 'vline', pt: nearSh, label: 'under shoulders' }, { type: 'point', pt: nearWr }],
    });
  }
  findings.push({
    id: 'putt-eyes', title: 'Eye line', value: 'check the photo', status: 'info', frame: 'address', priority: 3,
    target: 'the line from your eyes falls on the ball, or just inside it',
    text: 'The dashed line drops straight down from your eyes. It should land on the ball or slightly on your side of it. If it lands past the ball you will tend to see the line wrong and pull putts.',
    drill: 'Hold a ball at the bridge of your nose over your putting stance and let it drop. It should land on, or just inside, the ball on the ground.',
    wide: true, // the ball has to be in the picture
    overlays: [{ type: 'vline', ptMid: EYES, label: 'eye line' }],
    note: 'Not scored: the ball is not tracked, so you need to judge this one by eye.',
  });
  return { phases: { address: i, top: -1, impact: -1, finish: -1, mid: -1, delivery: -1 }, metrics, findings };
}
