// Pure swing-analysis logic: no DOM, no MediaPipe. Testable in Node.
// Input is a series of pose frames sampled from one video:
//   { t: seconds, lm: [[x,y,z,vis] x33] | null, wlm: [[x,y,z] x33] | null }
// lm are normalized image coords (0..1), wlm are MediaPipe world coords in metres.

export const L = {
  NOSE: 0, L_EAR: 7, R_EAR: 8, L_HEEL: 29, R_HEEL: 30,
  L_SH: 11, R_SH: 12, L_EL: 13, R_EL: 14, L_WR: 15, R_WR: 16,
  L_HIP: 23, R_HIP: 24, L_KNEE: 25, R_KNEE: 26, L_ANK: 27, R_ANK: 28,
};

export const DEFAULT_STYLE = 'mayson';
export const STYLES = {
  mayson: 'Chris Mayson (wide, press, pivot)',
  'lift-shift': 'Lift and shift',
  classic: 'Classic (centered turn)',
};

export const VIEWS = {
  auto: 'Auto-detect',
  'face-on': 'Face-on',
  dtl: 'Down-the-line',
  other: 'Other angle',
};

const deg = (r) => (r * 180) / Math.PI;
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, ((a[2] ?? 0) + (b[2] ?? 0)) / 2];
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function angle3(a, b, c) {
  // angle ABC in degrees, works for 2D or 3D points
  const is3 = a.length >= 3 && b.length >= 3 && c.length >= 3;
  const u = [a[0] - b[0], a[1] - b[1], is3 ? a[2] - b[2] : 0];
  const v = [c[0] - b[0], c[1] - b[1], is3 ? c[2] - b[2] : 0];
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const nu = Math.hypot(...u), nv = Math.hypot(...v);
  if (!nu || !nv) return NaN;
  return deg(Math.acos(Math.max(-1, Math.min(1, dot / (nu * nv)))));
}


// Convert a frame's normalized landmarks to pixel-proportional coords so that
// distances are not distorted by the video's aspect ratio.
export function px(frame, i, w, h) {
  const p = frame.lm[i];
  return [p[0] * w, p[1] * h];
}

export function sideIdx(handed) {
  const lead = handed === 'left' ? 'R' : 'L';
  const trail = lead === 'L' ? 'R' : 'L';
  const pick = (s, n) => L[`${s}_${n}`];
  return {
    leadSh: pick(lead, 'SH'), leadEl: pick(lead, 'EL'), leadWr: pick(lead, 'WR'),
    trailSh: pick(trail, 'SH'), trailEl: pick(trail, 'EL'), trailWr: pick(trail, 'WR'),
    leadHip: pick(lead, 'HIP'), trailHip: pick(trail, 'HIP'),
    leadKnee: pick(lead, 'KNEE'), trailKnee: pick(trail, 'KNEE'),
    leadAnk: pick(lead, 'ANK'), trailAnk: pick(trail, 'ANK'),
    leadHeel: pick(lead, 'HEEL'), trailHeel: pick(trail, 'HEEL'),
  };
}

function smooth(arr, k = 2) {
  return arr.map((_, i) => {
    let s = 0, n = 0;
    for (let j = i - k; j <= i + k; j++) if (j >= 0 && j < arr.length && Number.isFinite(arr[j])) { s += arr[j]; n++; }
    return n ? s / n : NaN;
  });
}

function fillGaps(arr) {
  const out = arr.slice();
  let last = NaN;
  for (let i = 0; i < out.length; i++) { if (Number.isFinite(out[i])) last = out[i]; else out[i] = last; }
  last = NaN;
  for (let i = out.length - 1; i >= 0; i--) { if (Number.isFinite(out[i])) last = out[i]; else out[i] = last; }
  return out;
}

export function torsoLen(frame, w, h) {
  const sh = mid(px(frame, L.L_SH, w, h), px(frame, L.R_SH, w, h));
  const hp = mid(px(frame, L.L_HIP, w, h), px(frame, L.R_HIP, w, h));
  return dist2(sh, hp);
}

// Find address (A) and top of backswing (T) frame indices.
export function detectPhases(frames, w, h) {
  const valid = frames.map((f) => !!(f && f.lm));
  const nValid = valid.filter(Boolean).length;
  if (nValid < 5) return null;

  const hx = fillGaps(frames.map((f) => (f && f.lm ? (f.lm[L.L_WR][0] + f.lm[L.R_WR][0]) / 2 * w : NaN)));
  const hy = fillGaps(frames.map((f) => (f && f.lm ? (f.lm[L.L_WR][1] + f.lm[L.R_WR][1]) / 2 * h : NaN)));
  const shy = fillGaps(frames.map((f) => (f && f.lm ? (f.lm[L.L_SH][1] + f.lm[L.R_SH][1]) / 2 * h : NaN)));
  const sy = smooth(hy, 2), sx = smooth(hx, 2);
  const torsos = frames.filter((f) => f && f.lm).map((f) => torsoLen(f, w, h)).sort((a, b) => a - b);
  const torso = torsos[Math.floor(torsos.length / 2)] || 1;

  // Top: first local minimum of hand height (smallest y = highest hands) above
  // the shoulders, followed by a clear drop (the downswing). Fallback: global min.
  let top = -1;
  for (let i = 2; i < sy.length - 2; i++) {
    if (!valid[i]) continue;
    const isMin = sy[i] <= sy[i - 1] && sy[i] <= sy[i + 1] && sy[i] <= sy[i - 2] && sy[i] <= sy[i + 2];
    if (!isMin || sy[i] > shy[i] + 0.1 * torso) continue;
    // must drop by at least half a torso afterwards
    let maxAfter = -Infinity;
    for (let j = i + 1; j < sy.length; j++) maxAfter = Math.max(maxAfter, sy[j]);
    // must have risen from at least half a torso below
    let maxBefore = -Infinity;
    for (let j = 0; j < i; j++) maxBefore = Math.max(maxBefore, sy[j]);
    if (maxAfter - sy[i] > 0.5 * torso && maxBefore - sy[i] > 0.5 * torso) {
      // refine: take the true min within a small neighbourhood plateau
      let best = i;
      for (let j = i; j < Math.min(sy.length, i + 4); j++) if (valid[j] && sy[j] < sy[best]) best = j;
      top = best;
      break;
    }
  }
  if (top < 0) {
    let best = -1;
    for (let i = 0; i < sy.length; i++) if (valid[i] && (best < 0 || sy[i] < sy[best])) best = i;
    top = best;
  }
  if (top <= 0) return null;

  // Address: lowest hands before the top, then the last still frame after it.
  let low = -1;
  for (let i = 0; i < top; i++) if (valid[i] && (low < 0 || sy[i] > sy[low])) low = i;
  if (low < 0) return null;
  let address = low;
  for (let i = low; i < top; i++) {
    if (!valid[i]) continue;
    if (Math.hypot(sx[i] - sx[low], sy[i] - sy[low]) < 0.08 * torso) address = i; else break;
  }

  // Mid-backswing: between A and T, frame where hands are closest to shoulder... we
  // use "hands at hip height" as the lead-arm-parallel-ish checkpoint.
  const hipY = (f) => (f.lm[L.L_HIP][1] + f.lm[L.R_HIP][1]) / 2 * h;
  let midIdx = -1, bestD = Infinity;
  for (let i = address + 1; i < top; i++) {
    if (!valid[i]) continue;
    const target = (hipY(frames[i]) + shy[i]) / 2;
    const d = Math.abs(sy[i] - target);
    if (d < bestD) { bestD = d; midIdx = i; }
  }

  const risen = sy[low] - sy[top];
  const confidence = Math.max(0, Math.min(1, (risen / torso - 0.5) / 1.0)) * (nValid / frames.length);
  // Finish: after the top, hands drop to impact (lowest point), then rise again
  // and come to rest. Only present if the clip runs past the swing.
  let impact = -1, finish = -1, held = 0;
  for (let i = top + 1; i < sy.length; i++) {
    if (!valid[i]) continue;
    if (impact < 0 || sy[i] > sy[impact]) impact = i;
    if (frames[i].t - frames[top].t > 1.2) break;
  }
  if (impact > top && sy[impact] - sy[top] > 0.8 * torso) {
    // Finish = the longest stretch after impact where the hands stay up and the
    // body (hips and head) stays put. Measuring the body rather than the hands
    // lets the club and arms relax without counting as "coming out of it".
    const body = (f) => [(f.lm[L.L_HIP][0] + f.lm[L.R_HIP][0]) / 2 * w, hipY(f), f.lm[L.NOSE][0] * w, f.lm[L.NOSE][1] * h];
    const up = (i) => valid[i] && sy[i] < shy[i] + 0.3 * torso;
    for (let i = impact + 2; i < sy.length; i++) {
      if (!up(i)) continue;
      const b0 = body(frames[i]);
      let j = i;
      for (let k = i + 1; k < frames.length; k++) {
        if (!valid[k]) continue;
        const b = body(frames[k]);
        if (Math.hypot(b[0] - b0[0], b[1] - b0[1]) / torso > 0.15 || Math.hypot(b[2] - b0[2], b[3] - b0[3]) / torso > 0.2 || !up(k)) break;
        j = k;
      }
      const dur = frames[j].t - frames[i].t;
      if (finish < 0 || dur > held + 0.05) { finish = i; held = dur; }
    }
  }
  // Delivery: on the way down, the first frame where the hands reach the middle
  // of the hips-to-shoulders band again (about lead arm parallel, "P6").
  let delivery = -1;
  if (impact > top) {
    for (let i = top + 1; i < impact; i++) {
      if (!valid[i]) continue;
      if (sy[i] >= (hipY(frames[i]) + shy[i]) / 2) { delivery = i; break; }
    }
  }
  return { address, top, mid: midIdx, torso, confidence, impact: impact > top ? impact : -1, delivery, finish, finishHeld: held, clipEnd: frames[frames.length - 1].t };
}

export function detectView(frame, w, h) {
  if (!frame || !frame.lm) return 'other';
  const shw = dist2(px(frame, L.L_SH, w, h), px(frame, L.R_SH, w, h));
  const t = torsoLen(frame, w, h) || 1;
  const r = shw / t;
  if (r > 0.6) return 'face-on';
  if (r < 0.42) return 'dtl';
  return 'other';
}

function grade(value, good, watch, higherIsBetter = true) {
  if (!Number.isFinite(value)) return 'unknown';
  if (higherIsBetter) return value >= good ? 'good' : value >= watch ? 'watch' : 'fix';
  return value <= good ? 'good' : value <= watch ? 'watch' : 'fix';
}

function rangeGrade(v, [gLo, gHi], [wLo, wHi]) {
  if (!Number.isFinite(v)) return 'unknown';
  if (v >= gLo && v <= gHi) return 'good';
  if (v >= wLo && v <= wHi) return 'watch';
  return 'fix';
}

const r0 = (v) => (Number.isFinite(v) ? Math.round(v) : '–');
const pct = (v) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '–');

// Build findings for one video. Each finding references a key frame and
// a list of overlays that the renderer draws as photo evidence.
// Drop frames where the "person" is not a clear, whole-body detection
// (MediaPipe will occasionally hallucinate a body in a close-up of a ball).
export function cleanFrames(frames, w, h) {
  const KEY = [L.L_SH, L.R_SH, L.L_HIP, L.R_HIP, L.L_KNEE, L.R_KNEE, L.L_ANK, L.R_ANK, L.L_WR, L.R_WR];
  return frames.map((f) => {
    if (!f || !f.lm) return { t: f?.t, lm: null, wlm: null };
    const vis = KEY.reduce((s, i) => s + (f.lm[i][3] ?? 1), 0) / KEY.length;
    const ys = [L.NOSE, L.L_ANK, L.R_ANK].map((i) => f.lm[i][1] * h);
    const bodyH = Math.max(...ys) - Math.min(...ys);
    return vis >= 0.5 && bodyH >= 0.2 * h ? f : { t: f.t, lm: null, wlm: null };
  });
}

export function analyzeSwing(rawFrames, opts) {
  const { width: w, height: h, handed = 'right', style = DEFAULT_STYLE } = opts;
  const LS = style === 'lift-shift';
  const frames = cleanFrames(rawFrames, w, h);
  const phases = opts.phases || detectPhases(frames, w, h);
  if (phases && !opts.phases && phases.confidence < 0.15) return { error: 'Could not find a clear backswing in this video. Make sure your whole body is in view, the camera is still, and the clip includes address and the top of your backswing.' };
  if (!phases || !frames[phases.address]?.lm || !frames[phases.top]?.lm) return { error: 'Could not find a golfer in enough frames. Make sure your whole body is in view and well lit.' };
  const fA = frames[phases.address], fT = frames[phases.top];
  let view = opts.view && opts.view !== 'auto' ? opts.view : detectView(fA, w, h);
  const s = sideIdx(handed);
  const torso = torsoLen(fA, w, h) || phases.torso;
  const P = (f, i) => px(f, i, w, h);
  const W = (f, i) => (f.wlm ? f.wlm[i] : null);
  const findings = [];
  const metrics = {};

  // --- Lead arm at the top (3D if available)
  const leadArm = W(fT, s.leadSh)
    ? angle3(W(fT, s.leadSh), W(fT, s.leadEl), W(fT, s.leadWr))
    : angle3(P(fT, s.leadSh), P(fT, s.leadEl), P(fT, s.leadWr));
  metrics.leadArm = leadArm;
  {
    // face-on, the lead arm is squeezed across the chest at the top and partly
    // hidden, so the elbow reading is less reliable: use looser limits there
    const st = view === 'face-on' ? grade(leadArm, 150, 130) : grade(leadArm, 155, 140);
    findings.push({
      id: 'lead-arm', title: 'Lead arm at the top', value: `${r0(leadArm)}°`, status: st, frame: 'top', priority: 3,
      target: '155° or straighter',
      text: st === 'good'
        ? 'Your lead arm stays long and fairly straight at the top, which keeps your swing arc wide and consistent.'
        : `Your lead elbow is bending to about ${r0(leadArm)}° at the top. A collapsing lead arm narrows your arc and makes the strike less consistent.`,
      drill: st === 'good' ? null : 'Make slow half-backswings with a towel under your trail armpit, feeling your lead arm stay "long" as your chest turns. Only go as far back as you can keep the arm extended.',
      overlays: [{ type: 'angle', pts: [s.leadSh, s.leadEl, s.leadWr], label: `${r0(leadArm)}°`, status: st }],
    });
  }

  // --- Shoulder and hip turn. Only measured face-on, where the shoulder line's
  // apparent width shrinks as you turn (width = cos(turn) x address width).
  // Down-the-line the lead shoulder is hidden at the top and depth estimates are
  // too unreliable to give a number.
  if (view === 'face-on') {
    const turnOf = (a, b) => {
      // narrowest apparent width between address and top (the top frame itself is
      // often misread when the arms are overhead)
      const wA = dist2(P(fA, a), P(fA, b));
      let wMin = Infinity;
      for (let i = phases.address; i <= phases.top; i++) if (frames[i]?.lm) wMin = Math.min(wMin, dist2(P(frames[i], a), P(frames[i], b)));
      return deg(Math.acos(Math.max(0, Math.min(1, wMin / (wA || 1)))));
    };
    const shTurn = turnOf(L.L_SH, L.R_SH), hipTurn = turnOf(L.L_HIP, L.R_HIP);
    const xf = shTurn - hipTurn;
    Object.assign(metrics, { shTurn, hipTurn, xFactor: xf });
    const shTxt = shTurn >= 80 ? `≈${r0(shTurn)}° or more` : `≈${r0(shTurn)}°`;
    const st = 'info';
    findings.push({
      id: 'shoulder-turn', title: 'Shoulder turn', value: shTxt, status: st, frame: 'compare', priority: 2,
      target: 'about 85–100° (back facing the target)',
      text: shTurn >= 75
        ? `Your shoulders look to make a full turn (${shTxt}), coiling your back toward the target.`
        : `The camera estimate puts your shoulder turn around ${r0(shTurn)}°. Pose models tend to under-read rotation, so check the photo: at the top your back should face the target and your lead shoulder should be under your chin.`,
      drill: shTurn >= 75 ? null : 'If the photo confirms a short turn: cross a club over your chest, take your golf posture and turn until the shaft points at or past the ball. Let your lead heel or knee move a little if you need to.',
      overlays: [{ type: 'line', pts: [L.L_SH, L.R_SH], label: 'shoulders', color: 'accent' }, { type: 'line', pts: [L.L_HIP, L.R_HIP], label: 'hips', color: 'accent2' }],
      note: 'Shown for reference and not scored: rotation is the hardest thing to measure from one camera, and readings are often 20–30° low.',
    });
    const hs = 'info';
    findings.push({
      id: 'hip-turn', title: 'Hip turn and coil', value: `≈${r0(hipTurn)}° hips`, status: hs, frame: 'compare', priority: 4,
      target: 'hips about 35–50°, clearly less than the shoulders',
      text: hipTurn >= 25 && hipTurn <= 55
        ? `Your hips turn about ${r0(hipTurn)}° while your shoulders turn more, building coil between them.`
        : hipTurn < 25
          ? `Your hips barely turn (about ${r0(hipTurn)}°). Restricting the hips too much can strain your back and shorten your shoulder turn.`
          : `Your hips turn about ${r0(hipTurn)}°, close to your shoulders, so there is little coil between them.`,
      note: 'Shown for reference and not scored (single-camera rotation estimate).',
      drill: hipTurn >= 25 && hipTurn <= 55 ? null : hipTurn < 25
        ? 'Let your trail hip pocket move back behind you as you turn, keeping the trail knee flexed.'
        : 'Feel your lead knee point toward the ball (not across it) during the backswing, so the hips resist while the shoulders keep turning.',
      overlays: [{ type: 'line', pts: [L.L_HIP, L.R_HIP], label: 'hips', color: 'accent2' }],
    });
  }

  // --- Arm lift: how high the hands get above the shoulders at the top, and
  // how far the lead arm is raised from the torso.
  {
    const handsT = mid(P(fT, L.L_WR), P(fT, L.R_WR)), shT = mid(P(fT, L.L_SH), P(fT, L.R_SH));
    const lift = (shT[1] - handsT[1]) / torso; // + = hands above shoulders
    const elev = W(fT, s.leadSh) ? angle3(W(fT, s.leadHip), W(fT, s.leadSh), W(fT, s.leadWr)) : NaN;
    Object.assign(metrics, { handLift: lift, leadArmElevation: elev });
    const worse = (a, b) => (['fix', 'watch', 'good'].find((x) => x === a || x === b) || a);
    let st = LS ? grade(lift, 0.3, 0.1) : grade(lift, 0.15, -0.05);
    if (LS && Number.isFinite(elev)) st = worse(st, grade(elev, 80, 65));
    findings.push({
      id: 'arm-lift', title: LS ? 'The lift: hands at the top' : 'Hand height at the top',
      value: `${lift >= 0 ? 'above' : 'below'} shoulders by ${pct(Math.abs(lift))} of torso${Number.isFinite(elev) ? `, lead arm raised ${r0(elev)}°` : ''}`,
      status: st, frame: 'top', priority: LS ? 1 : 6,
      target: LS ? 'hands well above the trail shoulder (30%+ of torso) and the lead arm lifted about 90° from the torso' : 'hands at or above shoulder height',
      text: st === 'good'
        ? (LS ? 'You lift your arms well: your hands finish high above your trail shoulder, giving you a tall, wide backswing with plenty of room to drop the club into the slot.' : 'Your hands reach a full height at the top.')
        : LS
          ? 'Your hands stay low at the top, so the arms are mostly turning around your body instead of lifting. The "lift" half of the move is missing, which flattens the swing and costs height and speed.'
          : 'Your hands finish low at the top, a short or very flat backswing.',
      drill: st === 'good' ? null : 'Take your posture, turn your chest halfway back, then simply raise both arms straight up until your hands are above your trail shoulder. Repeat 10 times slowly, then blend the turn and lift into one motion.',
      overlays: [{ type: 'refH', from: 'top', ptMid: [L.L_SH, L.R_SH], label: 'shoulder height' }, { type: 'point', ptMid: [L.L_WR, L.R_WR] }, ...(LS ? [{ type: 'angle', pts: [s.leadHip, s.leadSh, s.leadWr], label: Number.isFinite(elev) ? `${r0(elev)}°` : '', status: st }] : [])],
    });
  }

  // --- Head movement (2D, normalized by torso length)
  const hA = P(fA, L.NOSE), hT = P(fT, L.NOSE);
  const headDx = (hT[0] - hA[0]) / torso, headDy = (hT[1] - hA[1]) / torso;
  Object.assign(metrics, { headDx, headDy });
  if (view !== 'dtl') {
    const lat = Math.abs(headDx);
    // direction relative to target: trail side is where the trail ankle is
    const trailDir = Math.sign(P(fA, s.trailAnk)[0] - P(fA, s.leadAnk)[0]) || 1;
    const towardTarget = headDx * trailDir < 0;
    const reverse = towardTarget && lat > 0.08;
    let st;
    if (reverse) st = lat > 0.15 ? 'fix' : 'watch';
    else if (LS) st = lat <= 0.35 ? 'good' : lat <= 0.5 ? 'watch' : 'fix';
    else st = grade(lat, 0.12, 0.22, false);
    findings.push({
      id: 'head-sway', title: 'Head movement (side to side)', value: `${pct(lat)} of torso ${lat > 0.03 ? (towardTarget ? 'toward target' : 'away from target') : ''}`.trim(), status: st, frame: 'compare', priority: 1,
      target: LS ? 'head may drift back with the shift (up to ~35% of torso), never toward the target' : 'under ~12% of your torso length; a small shift away from the target is fine',
      text: reverse
        ? 'Your head moves toward the target during the backswing. That is the classic "reverse pivot": your weight ends up on your lead side at the top and you tend to hit steep or thin.'
        : st === 'good'
          ? (LS && lat > 0.08 ? 'Your head travels back with your weight shift, which is exactly what the shift is meant to do.' : 'Your head stays steady as you turn, a solid center for the swing.')
          : LS
            ? 'Your head travels a long way back. Shifting is the goal, but this much tends to leave you stuck behind the ball on the way down.'
            : 'Your head drifts away from the target during the backswing. Some shift is normal, but this much makes it hard to return to the ball consistently.',
      drill: st === 'good' ? null : reverse
        ? 'Feel your chest and head move a few inches toward your trail foot as you start back, so at the top your lead shoulder is over the ball, not past it.'
        : 'Set up with an alignment stick in the ground just outside your trail ear and make backswings without your head touching it.',
      overlays: [{ type: 'refV', from: 'address', pt: L.NOSE, label: 'address head line' }, { type: 'point', pt: L.NOSE }],
    });
  }
  {
    const vert = headDy; // + = dropped (moved down), - = rose
    const rise = -vert;
    // Lift and shift: feeling taller/lighter going back is intended (it makes room
    // to squat in transition); dipping down is the fault.
    const st = LS
      ? (rise >= 0 ? (rise <= 0.15 ? 'good' : rise <= 0.25 ? 'watch' : 'fix') : (vert <= 0.06 ? 'good' : vert <= 0.12 ? 'watch' : 'fix'))
      : grade(Math.abs(vert), 0.08, 0.15, false);
    findings.push({
      id: 'head-height', title: LS ? 'Height in the backswing' : 'Head height', value: Math.abs(vert) < 0.03 ? 'steady' : `${vert > 0 ? 'dropped' : 'rose'} ${pct(Math.abs(vert))} of torso`, status: st, frame: 'compare', priority: LS ? 3 : 5,
      target: LS ? 'stay level or get a little taller (up to ~15% of torso); do not dip' : 'within ~8% of your torso length',
      text: st === 'good'
        ? (LS && rise > 0.03 ? 'You get a little taller as you lift and shift, which leaves room to squat into the ground in transition.' : 'Your head height stays level from address to the top.')
        : vert > 0
          ? (LS ? 'You sink down during the backswing. Dipping uses up the squat you need in transition, so you tend to stand up (early extend) through impact.' : 'Your head dips during the backswing, usually from extra knee bend or a tilting spine. Expect fat shots if you have to stand back up through impact.')
          : (LS ? 'You rise a lot during the backswing. Some height is the idea, but this much is hard to get back down from in time, so strikes get thin.' : 'Your head rises during the backswing, a sign you are standing up out of your posture. That often leads to thin or topped shots.'),
      drill: st === 'good' ? null : vert > 0
        ? 'Rehearse backswings feeling "tall and light" in your trail leg, as if your belt buckle rises an inch, then squat slightly to start down.'
        : 'Rehearse backswings in front of a mirror with a strip of tape at the top of your head; let it rise only a little above the tape at the top.',
      overlays: [{ type: 'refH', from: 'address', pt: L.NOSE, label: 'address head height' }, { type: 'point', pt: L.NOSE }],
    });
  }

  // --- Hip / knee sway (face-on)
  if (view === 'face-on') {
    const trailDir = Math.sign(P(fA, s.trailAnk)[0] - P(fA, s.leadAnk)[0]) || 1;
    const hipT = mid(P(fT, L.L_HIP), P(fT, L.R_HIP));
    const trailAnkT = P(fT, s.trailAnk);
    const trailKneeT = P(fT, s.trailKnee);
    const hipPast = ((hipT[0] - trailAnkT[0]) * trailDir) / torso; // >0 = hips outside trail foot
    const kneePast = ((trailKneeT[0] - trailAnkT[0]) * trailDir) / torso;
    const hipShift = ((hipT[0] - mid(P(fA, L.L_HIP), P(fA, L.R_HIP))[0]) * trailDir) / torso;
    Object.assign(metrics, { hipShift, kneePast, hipPast });
    const swaying = hipPast > -0.05 || kneePast > 0.08;
    const stance = Math.abs(P(fA, s.trailAnk)[0] - P(fA, s.leadAnk)[0]) || torso;
    const shift = ((hipT[0] - mid(P(fA, L.L_HIP), P(fA, L.R_HIP))[0]) * trailDir) / stance; // fraction of stance width
    metrics.hipShiftStance = shift;
    if (LS) {
      const st = hipPast > 0.05 || kneePast > 0.15 ? 'fix' : swaying ? 'watch' : shift < -0.05 ? 'fix' : shift < 0.05 ? 'watch' : 'good';
      findings.push({
        id: 'weight-shift', title: 'The shift: weight into your trail side', value: `hips moved ${pct(shift)} of stance width ${shift >= 0 ? 'back' : 'toward target'}`, status: st, frame: 'compare', priority: 1,
        target: 'hips move back about 5–30% of your stance, staying inside the trail foot',
        text: st === 'good'
          ? 'You shift into your trail side: your hips move back over your trail leg while staying inside your trail foot. That loads the trail side the way lift-and-shift wants.'
          : shift < -0.05
            ? 'Your hips move toward the target in the backswing, the opposite of the shift. Your weight ends up on your lead side at the top (a reverse pivot).'
            : swaying
              ? 'You shift, but your hips or trail knee slide past your trail foot. Keep the shift inside the trail foot so you can push back off it.'
              : 'Your hips stay centered, so there is little shift into your trail side. You will not have much to push off on the way down.',
        drill: st === 'good' ? null : swaying
          ? 'Put an alignment stick vertically just outside your trail foot and shift back until your trail hip is over your trail heel without touching the stick.'
          : 'Make "step-back" rehearsals: as you take the club back, feel your belt buckle and chest move over your trail knee, with most of your pressure in your trail heel at the top.',
        overlays: [{ type: 'refV', from: 'address', ptMid: [L.L_HIP, L.R_HIP], label: 'address hip center' }, { type: 'vline', pt: s.trailAnk, label: 'trail foot' }, { type: 'point', ptMid: [L.L_HIP, L.R_HIP] }],
      });
      // lead heel: allowed (and common) in this style, so information only
      const heelLift = (P(fA, s.leadHeel)[1] - P(fT, s.leadHeel)[1]) / torso;
      metrics.leadHeelLift = heelLift;
      findings.push({
        id: 'lead-heel', title: 'Lead heel', value: heelLift > 0.04 ? 'lifted' : 'stayed down', status: 'info', frame: 'top', priority: 8,
        target: 'either is fine; letting it lift helps a bigger shift and turn',
        text: heelLift > 0.04
          ? 'Your lead heel comes off the ground as you load into your trail side. That is fine with this style, just replant it to start the downswing.'
          : 'Your lead heel stays down. If you feel restricted, letting it lift a little makes the shift and lift easier.',
        drill: null,
        overlays: [{ type: 'point', pt: s.leadHeel }],
      });
    } else {
      const st = swaying ? (hipPast > 0.05 || kneePast > 0.15 ? 'fix' : 'watch') : hipShift > 0.3 ? 'watch' : 'good';
      findings.push({
        id: 'hip-sway', title: 'Hip and trail knee sway', value: `hips shifted ${pct(Math.max(0, hipShift))} of torso`, status: st, frame: 'top', priority: 2,
        target: 'hips and trail knee stay inside your trail foot',
        text: st === 'good'
          ? 'Your hips turn instead of sliding, staying inside your trail foot at the top.'
          : 'Your hips or trail knee slide outside your trail foot instead of turning. Sliding moves the low point of your swing and robs you of power.',
        drill: st === 'good' ? null : 'Put an alignment stick or umbrella vertically just outside your trail foot. Make backswings without your hip touching it; feel the trail hip turn back, not slide sideways.',
        overlays: [{ type: 'vline', pt: s.trailAnk, label: 'trail foot' }, { type: 'line', pts: [s.trailHip, s.trailKnee] }, { type: 'line', pts: [s.trailKnee, s.trailAnk] }],
      });
    }
  }

  // --- Posture (down-the-line)
  if (view === 'dtl') {
    const spine = (f) => {
      const sh = mid(P(f, L.L_SH), P(f, L.R_SH)), hp = mid(P(f, L.L_HIP), P(f, L.R_HIP));
      return deg(Math.atan2(Math.abs(sh[0] - hp[0]), hp[1] - sh[1]));
    };
    const sA = spine(fA), sT = spine(fT), loss = sA - sT;
    Object.assign(metrics, { spineAddress: sA, spineTop: sT });
    const st0 = rangeGrade(sA, [28, 48], [20, 55]);
    findings.push({
      id: 'setup-posture', title: 'Posture at address', value: `${r0(sA)}° forward tilt`, status: st0, frame: 'address', priority: 6,
      target: 'about 30–45° of forward bend from the hips',
      text: st0 === 'good'
        ? 'You bend from the hips with an athletic forward tilt at address.'
        : sA < 28
          ? 'You stand quite upright at address. Bending more from the hips gives your arms room to swing and helps you turn on plane.'
          : 'You are bent over a lot at address, which can make it hard to turn and stay in posture.',
      drill: st0 === 'good' ? null : 'Hold a club against your spine (touching your head, upper back and tailbone) and hinge from the hips until the club head is over the ball.',
      overlays: [{ type: 'spine' }, { type: 'vline', ptMid: [L.L_HIP, L.R_HIP], label: 'vertical' }],
    });
    const okUp = LS ? 8 : 5, watchUp = LS ? 13 : 10;
    const postureSt = loss >= 0 ? (loss <= okUp ? 'good' : loss <= watchUp ? 'watch' : 'fix') : (-loss <= 5 ? 'good' : -loss <= 10 ? 'watch' : 'fix');
    findings.push({
      id: 'spine-angle', title: 'Keeping your posture', value: loss > 0 ? `${r0(loss)}° more upright at top` : `${r0(-loss)}° more bent at top`, status: postureSt, frame: 'compare', priority: 2,
      target: LS ? 'within about 8° of address (a little taller is fine)' : 'spine angle within 5° of address',
      text: postureSt === 'good'
        ? 'You hold your forward tilt from address to the top, a key to a repeatable strike.'
        : loss > 0
          ? 'You stand up out of your address posture during the backswing. Losing your spine angle usually means thin or blocked shots.'
          : 'You bend further over during the backswing, which often leads to a steep downswing and fat shots.',
      drill: postureSt === 'good' ? null : 'Set up with your backside lightly touching a chair or wall behind you, and keep it touching until you reach the top.',
      overlays: [{ type: 'spine' }, { type: 'ghostSpine', from: 'address', label: 'address spine' }],
    });

    const dirBall = Math.sign(mid(P(fA, L.L_WR), P(fA, L.R_WR))[0] - mid(P(fA, L.L_HIP), P(fA, L.R_HIP))[0]) || 1;
    const hipMove = ((mid(P(fT, L.L_HIP), P(fT, L.R_HIP))[0] - mid(P(fA, L.L_HIP), P(fA, L.R_HIP))[0]) * dirBall) / torso;
    metrics.hipTowardBall = hipMove;
    const he = grade(hipMove, 0.07, 0.14, false);
    findings.push({
      id: 'hip-depth', title: 'Hip depth (early extension)', value: hipMove > 0.02 ? `hips moved ${pct(hipMove)} of torso toward ball` : 'hips held depth', status: he, frame: 'compare', priority: LS ? 1 : 3,
      target: 'hips stay back, not moving toward the ball',
      text: he === 'good'
        ? 'Your hips keep their depth, staying back as you turn.'
        : 'Your hips move toward the ball during the backswing. This crowds your arms and often leads to pushes, hooks or shanks.',
      drill: he === 'good' ? null : 'Set up with your backside touching a wall. As you turn back, keep your trail glute against the wall.',
      overlays: [{ type: 'refV', from: 'address', ptMid: [L.L_HIP, L.R_HIP], label: 'address hip line' }],
    });
  }

  // --- Trail knee
  const kneeAng = (f) => (W(f, s.trailHip) ? angle3(W(f, s.trailHip), W(f, s.trailKnee), W(f, s.trailAnk)) : angle3(P(f, s.trailHip), P(f, s.trailKnee), P(f, s.trailAnk)));
  const kA = kneeAng(fA), kT = kneeAng(fT);
  Object.assign(metrics, { trailKneeAddress: kA, trailKneeTop: kT });
  {
    const straighten = kT - kA;
    // lift-and-shift lets the trail leg straighten some as you load into it
    const st = LS
      ? (straighten > 30 || kT > 176 ? 'fix' : straighten > 20 ? 'watch' : 'good')
      : (straighten > 20 || kT > 172 ? 'fix' : straighten > 12 ? 'watch' : 'good');
    findings.push({
      id: 'trail-knee', title: 'Trail knee flex', value: `${r0(kA)}° at address → ${r0(kT)}° at top`, status: st, frame: 'compare', priority: 4,
      target: 'keep most of your address knee flex',
      text: st === 'good'
        ? 'You keep flex in your trail knee, giving you a stable base to turn against.'
        : LS
          ? 'Your trail leg straightens a lot as you shift. Some straightening is fine in this style, but a locked trail knee leaves nothing to push off with.'
          : 'Your trail leg straightens during the backswing. A little is fine, but locking it lets your hips over-rotate and you lose your posture.',
      drill: st === 'good' ? null : 'Squeeze a ball or headcover between your knees while making backswings; keep the trail knee flexed and pointing slightly in.',
      overlays: [{ type: 'angle', pts: [s.trailHip, s.trailKnee, s.trailAnk], label: `${r0(kT)}°`, status: st }],
    });
  }

  // --- Head between the knees at the top (face-on)
  if (view === 'face-on') {
    const kx = [P(fT, L.L_KNEE)[0], P(fT, L.R_KNEE)[0]];
    const nx = P(fT, L.NOSE)[0], lo = Math.min(...kx), hi = Math.max(...kx);
    metrics.headOutsideKnees = nx < lo ? (lo - nx) / torso : nx > hi ? (nx - hi) / torso : 0;
  }

  // --- Finish (only when the clip includes it)
  const fF = phases.finish > 0 ? frames[phases.finish] : null;
  if (fF && fF.lm) {
    const held = phases.finishHeld;
    const tail = phases.clipEnd - fF.t;
    metrics.finishHeld = held;
    if (tail >= 0.6) {
      const st = held >= 1.5 || held >= tail - 0.1 ? 'good' : held >= 0.6 ? 'watch' : 'fix';
      findings.push({
        id: 'finish-hold', title: 'Balanced, held finish', value: `held ${held.toFixed(1)} s`, status: st, frame: 'finish', priority: 4,
        target: 'hold your finish, balanced, for a few seconds',
        text: st === 'good' ? 'You hold a balanced finish, a sign you swung within yourself and stayed in control.' : 'You come out of your finish quickly. If you cannot hold it, you were probably out of balance or rushed from the top.',
        drill: st === 'good' ? null : 'Hit balls at 80% speed and hold every finish for a slow count of five before moving. Speed up only when you can hold it.',
        overlays: [{ type: 'spine' }],
      });
    }
    if (view === 'face-on') {
      const trailDir = Math.sign(P(fA, s.trailAnk)[0] - P(fA, s.leadAnk)[0]) || 1;
      const stance = Math.abs(P(fA, s.trailAnk)[0] - P(fA, s.leadAnk)[0]) || torso;
      const hipF = mid(P(fF, L.L_HIP), P(fF, L.R_HIP));
      const fromLead = ((hipF[0] - P(fF, s.leadAnk)[0]) * trailDir) / stance; // 0 = over lead foot, 1 = over trail foot
      metrics.finishHipFromLead = fromLead;
      const st = fromLead <= 0.25 ? 'good' : fromLead <= 0.45 ? 'watch' : 'fix';
      findings.push({
        id: 'finish-weight', title: 'Weight on your lead side at the finish', value: `hips ${Math.round((1 - Math.min(1, Math.max(0, fromLead))) * 100)}% of the way to your lead foot`, status: st, frame: 'finish', priority: 3,
        target: 'hips stacked over your lead foot at the finish',
        text: st === 'good' ? 'You finish with your hips over your lead foot: you pushed into it and rotated through.' : 'You finish with weight hanging back on your trail side, so you are not getting into your lead foot through the ball (often fat or thin strikes).',
        drill: st === 'good' ? null : 'From the top, feel a push down and toward the target into your lead foot, then rotate around your lead hip until your trail foot is up on its toe.',
        overlays: [{ type: 'vline', pt: s.leadAnk, label: 'lead foot' }, { type: 'point', ptMid: [L.L_HIP, L.R_HIP] }],
      });
    } else if (view === 'dtl') {
      const sh = mid(P(fF, L.L_SH), P(fF, L.R_SH)), hp = mid(P(fF, L.L_HIP), P(fF, L.R_HIP));
      const tilt = deg(Math.atan2(Math.abs(sh[0] - hp[0]), hp[1] - sh[1]));
      metrics.finishTilt = tilt;
      const st = tilt <= 20 ? 'good' : tilt <= 30 ? 'watch' : 'fix';
      findings.push({
        id: 'finish-tall', title: 'Tall finish', value: `${r0(tilt)}° from vertical`, status: st, frame: 'finish', priority: 5,
        target: 'chest up, body extended and tall at the finish',
        text: st === 'good' ? 'You finish tall and extended with your chest up.' : 'You stay bent over at the finish, often because the chest stays down and the hips hang back instead of rotating through.',
        drill: st === 'good' ? null : 'Rehearse finishes where your belt buckle and chest face the target and you stand tall on your lead leg.',
        overlays: [{ type: 'spine' }, { type: 'vline', ptMid: [L.L_HIP, L.R_HIP], label: 'vertical' }],
      });
    }
  }

  // --- Tempo
  const bsTime = fT.t - fA.t;
  metrics.backswingTime = bsTime;
  {
    const st = rangeGrade(bsTime, [0.6, 1.2], [0.45, 1.5]);
    findings.push({
      id: 'tempo', title: 'Backswing tempo', value: `${bsTime.toFixed(2)} s`, status: st, frame: 'mid', priority: 7,
      target: 'about 0.7–1.0 s for a full swing',
      text: st === 'good'
        ? 'Your backswing takes a smooth, unhurried amount of time.'
        : bsTime < 0.6
          ? 'Your backswing is quick. Rushing makes it hard to complete your turn and sequence the downswing.'
          : 'Your backswing is slow. That is fine if it feels natural, but some golfers lose rhythm with a very slow takeaway.',
      drill: st === 'good' ? null : 'Count "one-two" on the way back and "three" through impact (a 3-to-1 rhythm). A metronome app at about 70–80 bpm helps.',
      overlays: [],
      note: 'Timing depends on the video frame rate; slow-motion clips will read slower than real time.',
    });
  }

  // --- Tempo ratio (backswing : downswing). The ratio does not change in slow motion.
  if (phases.impact > phases.top) {
    // Measure from the first move of the hands, to the end of the top plateau
    // (the transition), to the moment the hands are back down at impact level.
    const hy = (f) => (f && f.lm ? (f.lm[L.L_WR][1] + f.lm[L.R_WR][1]) / 2 * h : null);
    const hxy = (f) => [(f.lm[L.L_WR][0] + f.lm[L.R_WR][0]) / 2 * w, hy(f)];
    const tor = phases.torso;
    const a0 = hxy(fA);
    let start = phases.address;
    for (let i = phases.address + 1; i < phases.top; i++) {
      if (!frames[i]?.lm) continue;
      const q = hxy(frames[i]);
      if (Math.hypot(q[0] - a0[0], q[1] - a0[1]) > 0.08 * tor) break;
      start = i;
    }
    let trans = phases.top;
    const yTop = hy(fT);
    for (let i = phases.top + 1; i < phases.impact; i++) {
      const y = hy(frames[i]); if (y == null) continue;
      if (y > yTop + 0.12 * tor) break;
      trans = i;
    }
    let peak = -Infinity;
    for (let i = trans; i <= phases.impact; i++) { const y = hy(frames[i]); if (y != null) peak = Math.max(peak, y); }
    let imp = phases.impact;
    for (let i = trans + 1; i <= phases.impact; i++) { const y = hy(frames[i]); if (y != null && y >= peak - 0.12 * tor) { imp = i; break; } }
    const bsT = frames[trans].t - frames[start].t;
    const ds = frames[imp].t - frames[trans].t;
    const step = (frames[frames.length - 1].t - frames[0].t) / Math.max(1, frames.length - 1);
    if (ds > 0.05) {
      const ratio = bsT / ds;
      metrics.downswingTime = ds; metrics.tempoRatio = ratio;
      const rough = step > 0.05;
      const st = rough ? 'info' : rangeGrade(ratio, [2.4, 3.8], [2.0, 4.4]);
      findings.push({
        id: 'tempo-ratio', title: 'Tempo ratio', value: `${ratio.toFixed(1)} : 1 (${bsT.toFixed(2)} s back, ${ds.toFixed(2)} s down)`, status: st, frame: 'top', priority: 6,
        target: 'about 3 : 1, the tour average (backswing three times as long as the downswing)',
        text: st === 'good' || st === 'info'
          ? 'Your backswing and downswing are in a tour-like rhythm.'
          : ratio < 2.4
            ? 'Your backswing is short in time compared with your downswing: a quick, snatchy takeaway or a lazy downswing.'
            : 'You take much longer going back than coming down. Often a slow, deliberate takeaway followed by a hit from the top.',
        drill: st === 'good' || st === 'info' ? null : 'Swing to a 3-beat rhythm: "one-two" back, "three" at impact. A tempo or metronome app at about 70–80 bpm helps.',
        overlays: [],
        note: rough ? 'This clip was sampled sparsely, so the ratio is approximate. Trim to just the swing for an exact reading.' : 'The ratio is the same in slow motion, so slow-mo clips work here.',
      });
    }
  }

  // --- Downswing and impact (Craig Hanson & Dr. Rob Neal, "Why 95% of Amateurs
  // Cast and Flip at Impact"): the trail shoulder works down and forward, the
  // trail arm reconnects to the side and the hands stay close to the legs, so
  // the downswing is narrower than the backswing and the angle is stored.
  // Wording is our own paraphrase. Only when the clip runs through impact.
  const fI = phases.impact > phases.top ? frames[phases.impact] : null;
  if (fI && fI.lm && view === 'face-on') {
    const tS = P(fI, s.trailSh), lS = P(fI, s.leadSh);
    const tilt = deg(Math.atan2(tS[1] - lS[1], Math.abs(tS[0] - lS[0]) || 1e-6)); // + = trail shoulder lower
    metrics.impactShoulderTilt = tilt;
    const st = tilt >= 24 ? 'good' : tilt >= 18 ? 'watch' : 'fix';
    findings.push({
      id: 'impact-tilt', title: 'Trail shoulder down at impact', value: `shoulders tilted ${r0(tilt)}°`, status: st, frame: 'impact', priority: 2,
      target: 'about 28° with irons (tour average); amateurs who cast are nearer 17°',
      text: st === 'good'
        ? 'Your trail shoulder works down and under into impact, the side bend that lets you compress the ball instead of casting.'
        : 'Your shoulders stay level into impact: the trail shoulder goes out instead of down. That widens the downswing and throws away the angle, the classic cast and flip.',
      drill: st === 'good' ? null : 'Put your lead hand in front of your trail shoulder (or on top of your trail hand) and make slow downswings, feeling the trail shoulder move straight down first, then forward, away from your chin.',
      overlays: [{ type: 'line', pts: [s.leadSh, s.trailSh], label: `${r0(tilt)}°`, status: st }],
      note: 'Impact is the frame where the hands are lowest, so a sparsely sampled clip can be a frame off. Trim to just the swing for the best reading.',
    });
  }
  const fD = phases.delivery > phases.top ? frames[phases.delivery] : null;
  if (fD && fD.lm && view === 'dtl') {
    // ball side = where the hands are at address, relative to the hips
    const ballDir = Math.sign(mid(P(fA, L.L_WR), P(fA, L.R_WR))[0] - mid(P(fA, L.L_HIP), P(fA, L.R_HIP))[0]) || 1;
    const sh = mid(P(fD, L.L_SH), P(fD, L.R_SH)), hp = mid(P(fD, L.L_HIP), P(fD, L.R_HIP));
    const tDel = torsoLen(fD, w, h) || torso;
    const lineX = (y) => hp[0] + ((sh[0] - hp[0]) * (y - hp[1])) / ((sh[1] - hp[1]) || 1e-6);
    const el = P(fD, s.trailEl), hands = mid(P(fD, L.L_WR), P(fD, L.R_WR));
    const elGap = ((el[0] - lineX(el[1])) * ballDir) / tDel;
    const thigh = mid(P(fD, s.trailHip), P(fD, s.trailKnee));
    const handGap = ((hands[0] - thigh[0]) * ballDir) / tDel;
    Object.assign(metrics, { deliveryElbowGap: elGap, deliveryHandGap: handGap });
    const worse = (a, b) => (['fix', 'watch', 'good'].find((x) => x === a || x === b) || a);
    const st = worse(elGap <= 0.35 ? 'good' : elGap <= 0.5 ? 'watch' : 'fix', handGap <= 0.6 ? 'good' : handGap <= 0.8 ? 'watch' : 'fix');
    findings.push({
      id: 'trail-arm', title: 'Trail arm reconnects coming down', value: `elbow ${pct(Math.max(0, elGap))}, hands ${pct(Math.max(0, handGap))} of torso out from your body`, status: st, frame: 'delivery', priority: 2,
      target: 'trail elbow back at your side and hands close to your trail thigh (the grip end brushes past the legs)',
      text: st === 'good'
        ? 'Your trail arm reconnects to your side and the hands come down close to your legs, so the downswing is narrower than the backswing and the angle stays stored.'
        : 'Your trail elbow and hands work out away from your body on the way down. That gap is a speed leak: the swing gets wide, the angle is thrown early and you have to flip at impact.',
      drill: st === 'good' ? null : 'Towel under the trail armpit: make slow downswings keeping it there to hip height, feeling the grip end brush your trail thigh and the trail forearm point at (or just outside) the ball. Pull the towel forward, not out to the side.',
      overlays: [{ type: 'spine' }, { type: 'angle', pts: [s.trailSh, s.trailEl, s.trailWr], label: 'trail arm', status: st }],
      note: 'Measured where the hands come back down to about hip height.',
    });
  }

  if (style === 'mayson') applyMayson(findings, metrics, view);
  findings.sort((a, b) => order(a) - order(b));
  return { view, phases, metrics, findings };
}

// Chris Mayson's model (from his lessons with Jerome Rufin): a short, wide
// backswing with the lead arm stretched on a big circle, the body turning
// around a stable center (no sway, head and spine angle steady), arms that do
// not lift or pick the club up, and the push into the lead foot saved for the
// start of the downswing ("wide, press, pivot"). Wording is our own paraphrase.
function applyMayson(findings, m, view) {
  const by = (id) => findings.find((f) => f.id === id);
  const set = (f, patch) => f && Object.assign(f, patch);

  const arm = by('lead-arm');
  if (arm) {
    const st = view === 'face-on' ? grade(m.leadArm, 150, 130) : grade(m.leadArm, 155, 140);
    set(arm, {
      title: 'Width: lead arm stretched', status: st, priority: 1,
      target: 'lead arm long, hands on a big circle away from your chest',
      text: st === 'good'
        ? 'Your lead arm stays stretched on a wide circle, the width that lets your body pull the club to the top.'
        : 'Your lead arm folds at the top, so the swing gets narrow. Width is the first thing to fix: a wide, stretched lead arm lets the body wind up instead of the hands taking over.',
      drill: st === 'good' ? null : '"Wide and stop": swing back keeping the hands as far from your chest as you can, and stop the moment your turn stops. Feel a stretch across the back of your lead shoulder, never a collapse.',
    });
  }

  const lift = by('arm-lift');
  if (lift) {
    const v = m.handLift, e = m.leadArmElevation;
    let st = v <= 0.45 ? 'good' : v <= 0.6 ? 'watch' : 'fix';
    if (Number.isFinite(e) && e > 115 && st === 'good') st = 'watch';
    set(lift, {
      title: 'Arm height (short and wide)', status: st, priority: 2,
      target: 'hands not far above your shoulders; the swing gets its length from width and turn, not from lifting',
      text: st === 'good'
        ? 'Your arms stay in front of you without lifting, keeping the backswing short and wide.'
        : 'Your arms lift (pick the club up) at the top. Lifting kills the width, steepens the club and makes the strike inconsistent.',
      drill: st === 'good' ? null : 'Rehearse to the top with the lead arm only reaching about 9 o\'clock, the trail arm folding in front of you. Let the turn, not the arms, take it there.',
      overlays: lift.overlays.filter((o) => o.type !== 'angle'),
    });
  }

  const sway = by('head-sway');
  if (sway) {
    const lat = Math.abs(m.headDx), out = m.headOutsideKnees || 0;
    let st = sway.status === 'fix' || lat > 0.2 ? 'fix' : lat > 0.1 ? 'watch' : 'good';
    if (out > 0.08) st = 'fix'; else if (out > 0 && st === 'good') st = 'watch';
    set(sway, {
      status: st, title: 'Head centered', priority: 2,
      target: 'head stays centered, between your knees, at the top',
      text: st === 'good' ? 'Your head stays centered while you turn, a stable axis to swing around.' : 'Your head moves off its spot as you go back. Picture a nail running through your head down your spine: turn around it rather than drifting.',
      drill: st === 'good' ? null : 'Feet together, club across your shoulders: turn back and through slowly, keeping your head over the same spot on the floor.',
    });
  }

  const ht = by('head-height');
  if (ht) {
    const d = m.headDy;
    const st = d > 0 ? (d <= 0.06 ? 'good' : d <= 0.12 ? 'watch' : 'fix') : (-d <= 0.1 ? 'good' : -d <= 0.18 ? 'watch' : 'fix');
    set(ht, {
      status: st, title: 'Head and spine level', priority: 3,
      target: 'no dipping down/forward or standing up',
      text: st === 'good' ? 'You keep your head height and spine inclination as you turn.' : d > 0
        ? 'Your head and spine move down (and often forward) in the backswing. That sends the club across the line and makes you stall through impact.'
        : 'You stand up in the backswing, changing your spine inclination.',
      drill: st === 'good' ? null : 'Set up, hinge to your posture and do slow turns to the top keeping the same spine inclination; stop when your trail hip and lead shoulder stop.',
    });
  }

  const hips = by('hip-sway') || by('weight-shift');
  if (hips && view === 'face-on') {
    const shift = Math.max(0, m.hipShift ?? 0), past = m.hipPast ?? -1, knee = m.kneePast ?? 0;
    const st = past > 0 || knee > 0.15 || shift > 0.25 ? 'fix' : past > -0.05 || knee > 0.08 || shift > 0.15 ? 'watch' : 'good';
    set(hips, {
      id: 'hip-sway', title: 'Stable hips (no sway)', status: st, priority: 1,
      value: `hips slid ${Math.round(shift * 100)}% of torso`,
      target: 'hips turn in place; no slide toward the trail foot',
      text: st === 'good' ? 'Your hips turn around your center without sliding, so you can push straight into the lead foot to start down.' : 'Your pelvis slides (sways) toward your trail side instead of turning. Swaying moves the bottom of the swing and makes you stall coming down.',
      drill: st === 'good' ? null : 'Lay a club on the mat just behind your trail foot and keep it there as reference: turn back without your trail hip moving outside that foot, then "press" into the lead foot and rotate. Another check: a stick just inside your trail heel and a club across your chest; turn back so the trail hip does not drift outside the stick.',
    });
  }
  const heel = findings.findIndex((f) => f.id === 'lead-heel');
  if (heel >= 0) findings.splice(heel, 1);

  const tempo = by('tempo');
  if (tempo) {
    const t = m.backswingTime;
    const st = t >= 0.75 && t <= 1.4 ? 'good' : t >= 0.6 && t <= 1.7 ? 'watch' : 'fix';
    set(tempo, {
      status: st, target: 'an unhurried turn to the top (about 0.75–1.4 s)',
      text: st === 'good' ? 'Your backswing is an unhurried turn to the top.' : t < 0.75 ? 'Your backswing is rushed, so the arms run off on their own. Make a slow turn to the top and let the body take the club there.' : 'Your backswing is very slow; keep it smooth but let it flow.',
      drill: st === 'good' ? null : 'Slow turn to the top, pause, then "press" into the lead foot and rotate. Hit five balls this way before speeding up.',
    });
  }
}

const statusRank = { fix: 0, watch: 1, good: 2, info: 3, unknown: 4 };
function order(f) { return statusRank[f.status] * 100 + f.priority; }

// Combine findings from several angles of the same swing into one summary.
export function summarize(angleResults, kind = 'full') {
  const putt = kind === 'putt';
  const all = [];
  for (const a of angleResults) for (const f of a.findings || []) all.push({ ...f, view: a.view, angleId: a.id });
  all.sort((a, b) => order(a) - order(b));
  const fixes = all.filter((f) => f.status === 'fix');
  const watches = all.filter((f) => f.status === 'watch');
  const goods = all.filter((f) => f.status === 'good');
  const seen = new Set();
  const uniq = (arr) => arr.filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)));
  const priorities = uniq([...fixes, ...watches]).slice(0, 3);
  const strengths = uniq(goods).slice(0, 3);
  const graded = fixes.length + watches.length + goods.length;
  const score = graded ? Math.round((100 * (goods.length + 0.5 * watches.length)) / graded) : null;
  let headline;
  if (!graded) headline = 'No analysis yet.';
  else if (!fixes.length && !watches.length) headline = `Solid ${putt ? 'putt' : 'backswing'}: nothing major to fix in these angles.`;
  else headline = `Main focus: ${priorities[0].title.toLowerCase()}.`;
  const hints = [];
  if (angleResults.length && !angleResults.some((a) => a.view === 'face-on')) hints.push(putt ? 'Add a face-on video of this putt to measure your stroke: tempo, head, shoulders and follow-through.' : 'Add a face-on video of this swing to measure shoulder turn, hip turn and sway.');
  if (angleResults.length && !angleResults.some((a) => a.view === 'dtl')) hints.push(putt ? 'Add a down-the-line video of this putt to check your posture, arm hang and eye line.' : 'Add a down-the-line video of this swing to check your posture and hip depth.');
  return { headline, priorities, strengths, score, hints, counts: { fix: fixes.length, watch: watches.length, good: goods.length } };
}

// Practice sessions: find each swing in a long series of frames.
// Returns [{ start, end, top, impact }] in seconds.
export function findSwings(rawFrames, w, h) {
  const frames = cleanFrames(rawFrames, w, h);
  const out = [];
  let from = 0;
  for (let guard = 0; guard < 200 && from < frames.length - 10; guard++) {
    const slice = frames.slice(from);
    const ph = detectPhases(slice, w, h);
    if (!ph || ph.impact < 0 || ph.confidence < 0.15) break;
    const tTop = slice[ph.top].t, tImp = slice[ph.impact].t;
    const tAddr = Math.max(slice[ph.address].t, tTop - 2.5);
    out.push({ start: Math.max(0, tAddr - 0.6), end: tImp + 2.2, top: tTop, impact: tImp });
    // continue after this swing's finish
    let next = from + ph.impact;
    while (next < frames.length && frames[next].t < tImp + 1.5) next++;
    from = next;
  }
  return out;
}
