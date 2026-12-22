// Shot outcomes and how backswing faults lead to them. Used to explain a bad
// shot from the faults found in that swing, and to spot patterns across swings.

// The ones marked `putt` are for putts, the rest for full swings.
export const OUTCOMES = {
  '': { label: 'Not recorded' },
  good: { label: 'Good shot 👍', good: true },
  slice: {
    label: 'Slice', what: 'ball curves hard to the right (for a right-hander)',
    fix: 'Feel the club drop behind you to start the downswing and swing out toward right field; check your grip is not too weak.',
  },
  hook: {
    label: 'Hook', what: 'ball curves hard to the left (for a right-hander)',
    fix: 'Keep your chest turning through impact so the hands do not flip; check your grip is not too strong.',
  },
  push: {
    label: 'Push / block', what: 'ball starts right and stays right',
    fix: 'Shift back to your lead side early in the downswing and keep rotating so the club is not left behind you.',
  },
  pull: {
    label: 'Pull', what: 'ball starts left and stays left',
    fix: 'Start the downswing with the lower body and let the arms drop rather than throwing them out toward the ball.',
  },
  shank: {
    label: 'Shank', what: 'ball shoots sideways off the hosel',
    fix: 'Keep your weight in your heels and your hips back through impact; set up a touch farther from the ball and feel you strike it off the toe.',
  },
  fat: {
    label: 'Fat / chunk', what: 'club hits the ground before the ball',
    fix: 'Get your weight onto your lead side by impact; a towel a few inches behind the ball is a good check. Chris Mayson\'s two-towel drill: one towel behind the ball and one ahead of it; clipping the back towel means you never got into your lead side, clipping the front one means you came in steep.',
  },
  thin: {
    label: 'Thin / topped', what: 'club catches the ball low on the face or on top',
    fix: 'Stay in your posture through impact and keep the chest over the ball instead of standing up.',
  },
  popup: {
    label: 'Pop-up / skied', what: 'ball goes very high and short (often off the top of the driver)',
    fix: 'Shallow the swing out: tee the ball a little lower, keep your head behind it and sweep rather than chop down.',
  },
  made: { label: 'Made it 👍', good: true, putt: true },
  close: { label: 'Tap-in left 👍', good: true, putt: true },
  'putt-left': {
    label: 'Missed left', putt: true, what: 'ball finished left of the hole',
    fix: 'Find out whether it was your line or your read: putt a straight four-footer through two tees just wider than the ball. If it hits the left tee, the face was pointing left at impact.',
  },
  'putt-right': {
    label: 'Missed right', putt: true, what: 'ball finished right of the hole',
    fix: 'Find out whether it was your line or your read: putt a straight four-footer through two tees just wider than the ball. If it hits the right tee, the face was pointing right at impact.',
  },
  'putt-short': {
    label: 'Short', putt: true, what: 'ball stopped before the hole',
    fix: 'Pick a target a foot past the hole and match the length of your stroke to it. Hit the middle of the putter face: off-centre putts come up short.',
  },
  'putt-long': {
    label: 'Long', putt: true, what: 'ball ran well past the hole',
    fix: 'Before the round, roll putts to the far fringe trying to stop each one just short of it. That sets your feel for the speed of the greens.',
  },
};

// finding id -> outcomes it commonly contributes to, with the reason.
// `when` limits the link to how the finding failed (matched against its value text).
const LINKS = [
  { id: 'head-sway', when: /toward target/, outcomes: ['slice', 'pull', 'fat', 'popup'], why: 'A reverse pivot leaves your weight on the lead side at the top, so the downswing goes steep and over the top.' },
  { id: 'head-sway', when: /away from target/, outcomes: ['push', 'fat', 'hook'], why: 'With your head drifting far back you get stuck behind the ball, so the club bottoms out early or you flip it closed.' },
  { id: 'weight-shift', when: /toward target/, outcomes: ['slice', 'pull', 'fat', 'popup'], why: 'Moving toward the target in the backswing (a reverse pivot) makes the downswing steep and over the top.' },
  { id: 'weight-shift', when: /back/, outcomes: ['fat', 'push', 'hook', 'thin'], why: 'Without a proper shift (or with a slide past your trail foot) the low point of the swing moves and the strike gets inconsistent.' },
  { id: 'hip-sway', outcomes: ['fat', 'push', 'hook', 'thin'], why: 'Sliding the hips past your trail foot moves the low point back and leaves the club behind you.' },
  { id: 'arm-lift', outcomes: ['slice', 'pull', 'hook'], why: 'Hands at the wrong height at the top (lifted and steep, or low and around the body) put the club off plane, so you have to reroute it coming down.' },
  { id: 'lead-arm', outcomes: ['slice', 'thin', 'fat'], why: 'A collapsing lead arm narrows the arc, so the clubface and low point are hard to control.' },
  { id: 'spine-angle', when: /upright/, outcomes: ['thin', 'shank', 'push', 'slice'], why: 'Standing up out of posture lifts the club and pushes your hands out toward the ball.' },
  { id: 'spine-angle', when: /bent/, outcomes: ['fat', 'popup', 'pull'], why: 'Bending over more in the backswing makes the downswing steep.' },
  { id: 'hip-depth', outcomes: ['shank', 'push', 'hook', 'thin'], why: 'Hips moving toward the ball crowd your arms, so the hosel moves out toward the ball or you flip to save it.' },
  { id: 'head-height', when: /dropped/, outcomes: ['fat', 'popup'], why: 'Dipping in the backswing lowers the bottom of your swing behind the ball.' },
  { id: 'head-height', when: /rose/, outcomes: ['thin', 'shank'], why: 'Rising in the backswing raises the low point, and dropping back down is hard to time.' },
  { id: 'trail-knee', outcomes: ['thin', 'slice', 'push'], why: 'A locking trail leg lets the hips spin and the posture rise, so the strike gets thin and the path drifts.' },
  { id: 'setup-posture', outcomes: ['shank', 'thin', 'fat'], why: 'Posture at address sets your distance from the ball; too upright or too bent changes where the club bottoms out.' },
  { id: 'impact-tilt', outcomes: ['thin', 'fat', 'hook', 'popup'], why: 'Level shoulders into impact (trail shoulder out, not down) widen the downswing, so you cast the angle and flip: the low point moves back and the face closes fast.' },
  { id: 'trail-arm', outcomes: ['slice', 'pull', 'thin', 'fat'], why: 'A trail elbow and hands working away from your body on the way down throw the club out over the top and release the angle early (cast and flip).' },
  { id: 'tempo', outcomes: ['slice', 'hook', 'fat', 'thin'], why: 'A rushed backswing does not give the body time to finish loading, so the arms take over.' },
];

const PUTT_LINKS = [
  { id: 'putt-head', outcomes: ['putt-left', 'putt-right'], why: 'A head that moves takes the shoulders and the putter path with it, so the ball starts off line.' },
  { id: 'putt-peek', outcomes: ['putt-left', 'putt-right'], why: 'Looking up early turns your shoulders, and the face, before the ball has gone.' },
  { id: 'putt-triangle', outcomes: ['putt-left', 'putt-right', 'putt-short', 'putt-long'], why: 'Active hands change both the face angle and the speed from one putt to the next.' },
  { id: 'putt-body', outcomes: ['putt-left', 'putt-right', 'putt-short'], why: 'Sliding hips move the bottom of the stroke, so you miss the middle of the face.' },
  { id: 'putt-tempo', outcomes: ['putt-short', 'putt-long'], why: 'When the rhythm changes, the same length of stroke rolls the ball a different distance.' },
  { id: 'putt-through', outcomes: ['putt-short', 'putt-long', 'putt-left', 'putt-right'], why: 'Slowing down into the ball, or shoving at it, makes speed and face angle hard to control.' },
  { id: 'putt-posture', outcomes: ['putt-left', 'putt-right'], why: 'Posture sets the shape of the stroke. Too upright and the putter swings around you.' },
  { id: 'putt-hang', outcomes: ['putt-left', 'putt-right'], why: 'Reaching for the ball or crowding it makes your arms steer the putter.' },
];
LINKS.push(...PUTT_LINKS);

const flagged = (f) => f.status === 'fix' || f.status === 'watch';

// Faults in this swing that explain the outcome.
export function explainOutcome(outcome, findings) {
  const o = OUTCOMES[outcome];
  if (!o || !outcome || o.good) return null;
  const causes = [];
  const seen = new Set();
  for (const f of findings) {
    if (!flagged(f) || seen.has(f.id)) continue;
    const link = LINKS.find((l) => l.id === f.id && l.outcomes.includes(outcome) && (!l.when || l.when.test(f.value)));
    if (link) { causes.push({ finding: f, why: link.why }); seen.add(f.id); }
  }
  causes.sort((a, b) => (a.finding.status === 'fix' ? 0 : 1) - (b.finding.status === 'fix' ? 0 : 1));
  return { outcome, label: o.label, what: o.what, fix: o.fix, causes };
}

// Across many swings: which faults show up far more often on bad shots than good ones.
export function patterns(swings) {
  const tagged = swings.filter((s) => s.outcome && s.angles?.some((a) => a.findings?.length));
  const good = tagged.filter((s) => OUTCOMES[s.outcome]?.good);
  const bad = tagged.filter((s) => s.outcome && !OUTCOMES[s.outcome]?.good);
  if (good.length + bad.length < 3 || !bad.length) return { good: good.length, bad: bad.length, items: [] };
  const rate = (list, id) => {
    const withIt = list.filter((s) => s.angles.some((a) => a.findings?.some((f) => f.id === id)));
    if (!withIt.length) return null;
    return { n: withIt.length, k: withIt.filter((s) => s.angles.some((a) => a.findings?.some((f) => f.id === id && flagged(f)))).length };
  };
  const ids = new Set(tagged.flatMap((s) => s.angles.flatMap((a) => (a.findings || []).filter((f) => f.status !== 'info').map((f) => f.id))));
  const titles = Object.fromEntries(tagged.flatMap((s) => s.angles.flatMap((a) => (a.findings || []).map((f) => [f.id, f.title]))));
  const items = [];
  for (const id of ids) {
    const b = rate(bad, id), g = rate(good, id);
    if (!b || b.n < 2) continue;
    const br = b.k / b.n, gr = g ? g.k / g.n : 0;
    if (br - gr >= 0.4 && b.k >= 2) {
      const byOutcome = {};
      for (const s of bad) if (s.angles.some((a) => a.findings?.some((f) => f.id === id && flagged(f)))) byOutcome[s.outcome] = (byOutcome[s.outcome] || 0) + 1;
      items.push({ id, title: titles[id], bad: b, good: g, diff: br - gr, byOutcome });
    }
  }
  items.sort((a, b) => b.diff - a.diff);
  return { good: good.length, bad: bad.length, items: items.slice(0, 4) };
}
