// Run with: node --test tests/putting.test.mjs
// Builds stick-figure golfers with known strokes and checks what comes back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePutt } from '../js/putting.js';
import { explainOutcome } from '../js/outcomes.js';

const W = 1080, H = 1920, FPS = 30, IN = 9; // 9 px per inch
let seed = 1;
const noise = (a) => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 2 * a; };
const ease = (x) => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, x)))) / 2;

// hands(t) in inches, + = away from target. Trail side is image left for a right-hander.
function faceOn({ dur = 5, hands, head = () => 0, hips = () => 0, arms = () => 0, dir = -1, cam = () => 0, jitter = 1, up = () => 0 }) {
  const frames = [];
  for (let i = 0; i <= dur * FPS; i++) {
    const t = i / FPS, lm = Array.from({ length: 33 }, () => [0.5, 0.5, 0, 1]);
    const put = (k, x, y) => { lm[k] = [(540 + cam(t) + x * IN + noise(jitter)) / W, (1500 - y * IN + noise(jitter)) / H, 0, 1]; };
    // the shoulders rock so the hands swing as a pendulum, plus any extra arm swing
    const theta = (hands(t) - arms(t)) / 22; // radians
    const [c, s] = [Math.cos(theta), Math.sin(theta)];
    const trail = dir, lead = -dir, SH = 50;
    const [trailI, leadI] = dir < 0 ? [[12, 14, 16, 24, 26, 28, 30], [11, 13, 15, 23, 25, 27, 29]] : [[11, 13, 15, 23, 25, 27, 29], [12, 14, 16, 24, 26, 28, 30]];
    const hx = trail * hands(t);
    put(trailI[0], trail * 8 * c, SH + 8 * s); put(leadI[0], lead * 8 * c, SH - 8 * s);
    for (const [ids, side] of [[trailI, trail], [leadI, lead]]) {
      put(ids[2], hx + side, SH - 22 * c + up(t)); put(ids[1], (hx + side * 8) / 2, SH - 12);
      put(ids[3], side * 6 + trail * hips(t), 32.7); put(ids[4], side * 6, 17); put(ids[5], side * 7, 0); put(ids[6], side * 7, -2);
    }
    for (const k of [0, 2, 5, 7, 8]) put(k, trail * head(t), 58);
    frames.push({ t, lm, wlm: null });
  }
  return frames;
}
const stroke = ({ at = 1.5, back = 0.6, fwd = 0.3, len = 7, through = 8 } = {}) => (t) => {
  const x = t - at;
  if (x <= 0) return 0;
  if (x < back) return len * ease(x / back);
  // one smooth swing from the back to the finish that passes the ball `fwd` seconds in
  const p = Math.acos(1 - (2 * len) / (len + through)) / Math.PI;
  return len - (len + through) * ease((x - back) / (fwd / p));
};
const run = (frames, o = {}) => analyzePutt(frames, { width: W, height: H, view: 'auto', handed: 'right', ...o });
const status = (r, id) => r.findings.find((f) => f.id === id)?.status;

test('a clean putt reads as clean', () => {
  const r = run(faceOn({ hands: stroke() }));
  assert.equal(r.error, undefined);
  assert.equal(r.view, 'face-on');
  assert.ok(Math.abs(r.metrics.tempoRatio - 2) < 0.35, `ratio ${r.metrics.tempoRatio}`);
  assert.ok(Math.abs(r.metrics.puttBack - 7) < 0.7 && Math.abs(r.metrics.puttThrough - 8) < 0.8);
  for (const f of r.findings) assert.equal(f.status, 'good', `${f.id}: ${f.value}`);
});

test('left-handed and hand-held drifting camera', () => {
  const r = run(faceOn({ hands: stroke(), dir: 1, cam: (t) => 12 * t }), { handed: 'left' });
  assert.equal(r.error, undefined);
  for (const f of r.findings) assert.equal(f.status, 'good', `${f.id}: ${f.value}`);
});

test('each fault is flagged on its own check', () => {
  const during = (n) => (t) => n * ease((t - 1.5) / 0.9);
  const cases = {
    'putt-tempo': { hands: stroke({ back: 0.35, fwd: 0.35 }) },
    'putt-head': { hands: stroke(), head: during(-3) },
    'putt-body': { hands: stroke(), hips: during(-3) },
    'putt-through': { hands: stroke({ through: 3.5 }) },
    'putt-triangle': { hands: stroke(), arms: stroke() },
  };
  for (const [id, c] of Object.entries(cases)) {
    const r = run(faceOn(c));
    assert.ok(['watch', 'fix'].includes(status(r, id)), `${id} was ${status(r, id)} ${r.error || ''}`);
  }
  const peek = run(faceOn({ hands: stroke(), head: (t) => -5 * ease((t - 2.4) / 0.25) }));
  assert.ok(['watch', 'fix'].includes(status(peek, 'putt-peek')));
  assert.equal(status(peek, 'putt-head'), 'good');
});

test('practice strokes are skipped', () => {
  const practice = (t) => (t > 0.3 && t < 3.3 ? 6 * Math.sin(((t - 0.3) * 2 * Math.PI) / 1.5) : 0);
  const real = stroke({ at: 5 });
  const r = run(faceOn({ dur: 8, hands: (t) => practice(t) + real(t) }));
  assert.ok(r.phases && Math.abs(r.phases.top / FPS - 5.6) < 0.15, `top at ${r.phases?.top / FPS}`);
});

test('no stroke, or a full swing, gives a clear message', () => {
  assert.match(run(faceOn({ hands: () => 0 })).error, /Could not find a putting stroke/);
  const big = stroke({ len: 14, through: 15 });
  assert.match(run(faceOn({ hands: big, up: (t) => Math.abs(big(t)) * 2 })).error, /full swing/);
});

test('key frames set by hand are used', () => {
  const frames = faceOn({ hands: stroke() });
  const r = run(frames, { phases: { address: 44, top: 63, impact: 73 } });
  assert.deepEqual([r.phases.address, r.phases.top, r.phases.impact], [44, 63, 73]);
  assert.ok(run(frames, { phases: { address: 44, top: 63, impact: -1 } }).phases.impact > 63);
});

test('down-the-line checks the setup only', () => {
  const setup = (tilt, reach) => faceOn({ hands: () => 0 }).map((f) => {
    const put = (k, x, y) => { f.lm[k] = [(540 + x * IN + noise(1)) / W, (1500 - y * IN + noise(1)) / H, 0, 1]; };
    const a = (tilt * Math.PI) / 180, sx = -4 + 19 * Math.sin(a), sy = 32.7 + 19 * Math.cos(a);
    for (const [ids, o] of [[[11, 13, 15, 23, 25, 27, 29], 1], [[12, 14, 16, 24, 26, 28, 30], -1]]) {
      put(ids[0], sx + o, sy); put(ids[1], sx + 1, sy - 11); put(ids[2], sx + reach, sy - 22); put(ids[3], -4 + o, 32.7); put(ids[4], 1, 17); put(ids[5], o, 0); put(ids[6], -2, -1);
    }
    for (const k of [0, 2, 5, 7, 8]) put(k, sx + 6, sy + 5);
    return f;
  });
  const ok = run(setup(40, 1));
  assert.equal(ok.view, 'dtl');
  assert.deepEqual(['putt-posture', 'putt-hang', 'putt-eyes'].map((id) => status(ok, id)), ['good', 'good', 'info']);
  // the hidden arm is often misread: it must not move the result
  const guess = setup(40, 1);
  for (const f of guess) { f.lm[15][0] -= 0.1; f.lm[15][3] = 0.4; f.lm[13][3] = 0.4; }
  assert.equal(status(run(guess), 'putt-hang'), 'good');
  assert.equal(status(run(setup(16, 1), { view: 'dtl' }), 'putt-posture'), 'fix');
  assert.equal(status(run(setup(40, 9)), 'putt-hang'), 'fix');
});

test('a missed putt is explained by its faults', () => {
  const r = run(faceOn({ hands: stroke({ through: 3.5 }) }));
  assert.ok(explainOutcome('putt-short', r.findings).causes.some((c) => c.finding.id === 'putt-through'));
  assert.equal(explainOutcome('made', r.findings), null);
});
