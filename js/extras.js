// Progress per check over time, and the drill library.
import { analyzed, statusIn } from './home.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = { good: '✓', watch: '!', fix: '✕' };
const LABEL = { good: 'Good', watch: 'Watch', fix: 'Fix' };
const fmt = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });

// Check titles as they appear in your latest swings.
function titles(swings) {
  const t = {};
  for (const s of swings.slice().reverse()) for (const a of s.angles || []) for (const f of a.findings || []) t[f.id] = f.title;
  return t;
}

export function progressHTML(swings, kind = 'full', n = 20) {
  const noun = kind === 'putt' ? 'putt' : 'swing';
  const list = analyzed(swings).slice(0, n).reverse(); // oldest first
  if (!list.length) return `<p class="card muted">Analyze a few ${noun}s to see how each check changes over time.</p>`;
  const T = titles(list);
  const rows = Object.keys(T).map((id) => {
    const marks = list.map((s) => ({ s, st: statusIn(s, id) }));
    const seen = marks.filter((m) => m.st);
    if (!seen.length) return null;
    const last5 = seen.slice(-5), prev5 = seen.slice(-10, -5);
    const g = (a) => a.filter((m) => m.st === 'good').length;
    const now = g(last5) / last5.length, before = prev5.length ? g(prev5) / prev5.length : null;
    const dir = before == null ? '' : now > before + 0.15 ? '▲ improving' : now < before - 0.15 ? '▼ slipping' : '● steady';
    return { id, title: T[id], marks, now, dir, last5: [g(last5), last5.length], bad: last5.filter((m) => m.st !== 'good').length };
  }).filter(Boolean).sort((a, b) => b.bad - a.bad || a.title.localeCompare(b.title));
  return `<p class="muted small">Each row is one check across your last ${list.length} analyzed ${noun}s, oldest on the left. Tap a mark to open that ${noun}. Reference swings are not included.</p>
  <div class="legend small"><span class="mk good">${ICON.good}</span> Good <span class="mk watch">${ICON.watch}</span> Watch <span class="mk fix">${ICON.fix}</span> Fix <span class="mk none"></span> Not measured</div>
  ${rows.map((r) => `<section class="card prog-row">
    <div class="prog-head"><b>${esc(r.title)}</b><span class="small muted">${r.dir ? `${r.dir} · ` : ''}good in ${r.last5[0]} of last ${r.last5[1]}</span></div>
    <div class="marks">${r.marks.map((m) => m.st
      ? `<a class="mk ${m.st}" href="#/swing/${m.s.id}" title="${esc(`${fmt(m.s.createdAt)} · ${m.s.title}: ${LABEL[m.st]}`)}" aria-label="${esc(`${fmt(m.s.createdAt)} ${m.s.title}: ${LABEL[m.st]}`)}">${ICON[m.st]}</a>`
      : `<span class="mk none" title="${esc(`${fmt(m.s.createdAt)}: not measured from this angle`)}"></span>`).join('')}</div>
    <a class="small" href="#/drills?for=${esc(r.id)}">Drills for this</a>
  </section>`).join('')}`;
}

// Drills, paraphrased from Chris Mayson's public lessons and general coaching.
export const DRILLS = [
  { id: 'wide-stop', name: 'Wide and stop', checks: ['lead-arm', 'arm-lift'], how: 'Swing back keeping your hands as far from your chest as you can, and stop the moment your turn stops. Feel a stretch across the back of the lead shoulder, never a collapse.', src: 'Chris Mayson' },
  { id: 'nine-oclock', name: 'Lead arm to 9 o’clock', checks: ['arm-lift', 'lead-arm'], how: 'Rehearse to the top with the lead arm only reaching about parallel to the ground, the trail arm folding in front of you. Let the turn, not the arms, take the club there.', src: 'Chris Mayson' },
  { id: 'trail-foot-club', name: 'Club behind the trail foot', checks: ['hip-sway', 'weight-shift', 'head-sway'], how: 'Lay a club on the ground just outside your trail foot. Turn back without your trail hip moving past it, then press into the lead foot and rotate.', src: 'Chris Mayson' },
  { id: 'heel-stick', name: 'Stick inside the trail heel', checks: ['hip-sway', 'head-sway', 'spine-angle'], how: 'Push an alignment stick into the ground just inside your trail heel, hold a club across your chest and turn back: the trail hip should turn over the stick, not drift outside it.', src: 'Chris Mayson (FOGOLF)' },
  { id: 'feet-together', name: 'Feet-together turns', checks: ['head-sway', 'hip-sway', 'finish-hold'], how: 'Hit half-swings with your feet touching. Any sway or lunge and you lose balance, so you learn to turn around a steady centre.', src: 'Chris Mayson' },
  { id: 'slow-press', name: 'Slow turn, pause, press', checks: ['tempo', 'tempo-ratio'], how: 'Make a slow turn to the top, pause for a beat, then press into the lead foot and rotate through. Hit five balls this way before speeding up.', src: 'Chris Mayson' },
  { id: 'three-beat', name: '3-beat rhythm', checks: ['tempo-ratio', 'tempo'], how: 'Swing to "one-two" on the way back and "three" at impact. A metronome or tempo app at about 70–80 bpm makes it easy to hear.', src: 'General coaching' },
  { id: 'two-towel', name: 'Two-towel drill', checks: ['finish-weight', 'hip-sway', 'weight-shift'], how: 'Lay one towel about a club-head behind the ball and one about the same distance ahead. Clip the back towel and you never got into your lead side; clip the front one and you came in steep or swayed.', src: 'Chris Mayson (Golf Digest)' },
  { id: 'hold-five', name: 'Hold the finish for five', checks: ['finish-hold', 'finish-weight', 'finish-tall'], how: 'Hit balls at 80% speed and hold every finish, balanced on your lead leg, for a slow count of five. Speed up only when you can hold it.', src: 'Chris Mayson (Australian Golf Digest)' },
  { id: 'tall-finish', name: 'Tall finish rehearsal', checks: ['finish-tall', 'hip-depth'], how: 'Rehearse finishes with your belt buckle and chest facing the target and your body stacked tall over your lead leg, trail foot up on its toe.', src: 'Chris Mayson (FOGOLF)' },
  { id: 'shoulder-down', name: 'Trail shoulder down, then forward', checks: ['impact-tilt', 'trail-arm'], how: 'Put your lead hand in front of your trail shoulder and make slow downswings with the trail arm only. Feel the shoulder move straight down first, then forward, staying away from your chin, never out toward the ball.', src: 'Craig Hanson & Dr. Rob Neal' },
  { id: 'hand-on-hand', name: 'Lead hand pressing on trail hand', checks: ['impact-tilt'], how: 'Lay your lead hand on top of your trail hand and press down as you rehearse into impact. The downward pressure keeps your shoulders working down and under instead of up and out.', src: 'Craig Hanson & Dr. Rob Neal' },
  { id: 'towel-pull', name: 'Towel pull: forward, not out', checks: ['trail-arm', 'impact-tilt'], how: 'Hold a towel like a club and pull it down and forward toward the target, never out to the side. Feel the trail elbow come back to your side and the grip end brush your trail thigh, then let it unhinge fast past your lead leg.', src: 'Craig Hanson & Dr. Rob Neal' },
  { id: 'toe-up-top', name: 'Toe ahead of the heel at the top', checks: ['trail-arm'], how: 'Check in a mirror at the top: the clubface should sit with the toe slightly in front of the heel (a strong, slightly closed face). From there you can rotate through without having to flip the face square with your hands.', src: 'Craig Hanson & Dr. Rob Neal' },
  { id: 'spine-club', name: 'Club along the spine', checks: ['setup-posture', 'spine-angle', 'head-height'], how: 'Hold a club against your back so it touches your head, upper back and tailbone. Hinge from the hips into posture and make slow turns keeping all three points on the club.', src: 'General coaching' },
  { id: 'chair-butt', name: 'Backside to the chair', checks: ['hip-depth', 'spine-angle'], how: 'Set up with your backside just touching a chair or golf bag. Keep it in contact through the backswing and down to impact so your hips do not thrust toward the ball (early extension).', src: 'General coaching' },
  { id: 'head-wall', name: 'Head steady against a wall', checks: ['head-height', 'head-sway'], how: 'Without a club, set up with your head lightly touching a wall (or a shaft held by a friend) and turn to the top. Your head should stay in contact without pressing or lifting off.', src: 'General coaching' },
  { id: 'knee-flex', name: 'Hold the trail knee flex', checks: ['trail-knee'], how: 'Make backswings keeping the flex in your trail knee as you turn, feeling the trail hip turn back behind you rather than the leg straightening.', src: 'General coaching' },
  { id: 'putt-one-two', name: 'One-two count', checks: ['putt-tempo'], how: 'Say "one" at the end of the backstroke and "two" at the ball. Hit five putts each from 5, 15 and 30 feet with the same count, changing only the length of the stroke.', src: 'General coaching' },
  { id: 'putt-metronome', name: 'Metronome putting', checks: ['putt-tempo', 'putt-through'], how: 'Set a metronome app to about 75–80 bpm. Start back on one click, reach the end of the backstroke on the next and let the putter swing through to the one after.', src: 'General coaching' },
  { id: 'putt-wall', name: 'Forehead on the wall', checks: ['putt-head', 'putt-peek'], how: 'Set up indoors with your forehead just touching a wall and make strokes along the skirting board. Keep the same light touch from start to finish.', src: 'General coaching' },
  { id: 'putt-coin', name: 'See the coin', checks: ['putt-peek', 'putt-head'], how: 'Put a coin under the ball. Hit the putt and look at the coin before you lift your head. Inside six feet, listen for the ball to drop instead of watching it.', src: 'General coaching' },
  { id: 'putt-knees', name: 'Headcover between the knees', checks: ['putt-body', 'putt-head'], how: 'Hold a headcover between your knees and hit ten putts without dropping it. The hips stay out of the stroke.', src: 'General coaching' },
  { id: 'putt-seesaw', name: 'Shoulder see-saw', checks: ['putt-triangle', 'putt-head'], how: 'Hold a club across your chest under both armpits and rock your shoulders so it tips like a see-saw. Then putt with the same feel: a shoulder rock, not a shoulder turn, and no help from the hands.', src: 'General coaching' },
  { id: 'putt-tees', name: 'Tee to tee', checks: ['putt-through', 'putt-tempo'], how: 'Put one tee a putter-length behind the ball and another the same distance ahead. Swing from tee to tee so the through-stroke always matches the backstroke.', src: 'General coaching' },
  { id: 'putt-gate', name: 'Two-tee gate', checks: ['putt-triangle', 'putt-head', 'putt-hang'], how: 'Push two tees into the green just wider than the ball, a foot in front of it on a straight putt. Roll ten in a row through the gate: it tells you straight away whether the ball starts on line.', src: 'General coaching' },
  { id: 'putt-hang-clap', name: 'Hang and clap', checks: ['putt-hang', 'putt-posture'], how: 'Get into your posture without a putter and let your arms go limp. Clap your hands together where they hang and take your grip there.', src: 'General coaching' },
  { id: 'putt-ball-drop', name: 'Ball drop from the eyes', checks: ['putt-eyes', 'putt-posture'], how: 'In your putting stance, hold a ball at the bridge of your nose and let it drop. It should land on the ball on the ground or just inside it. Move your feet until it does.', src: 'General coaching' },
];

export const drillKind = (d) => (d.id.startsWith('putt-') ? 'putt' : 'full');

export function drillsHTML(swings, focusId, kind = 'full') {
  const noun = kind === 'putt' ? 'putts' : 'swings';
  const list = analyzed(swings).slice(0, 5);
  const T = titles(analyzed(swings));
  const recent = (id) => { const st = list.map((s) => statusIn(s, id)).filter(Boolean); return st.length ? st.filter((x) => x !== 'good').length / st.length : 0; };
  const need = (d) => Math.max(0, ...d.checks.map(recent));
  const ordered = DRILLS.filter((d) => drillKind(d) === kind).sort((a, b) => (focusId ? (b.checks.includes(focusId) - a.checks.includes(focusId)) : 0) || need(b) - need(a));
  const card = (d) => `<section class="card drill-card ${focusId && d.checks.includes(focusId) ? 'hl' : ''}">
    <h3>${esc(d.name)} ${need(d) >= 0.4 ? '<span class="pill watch">For you</span>' : ''}</h3>
    <p>${esc(d.how)}</p>
    <p class="small muted">Helps: ${d.checks.map((c) => esc(T[c] || c.replace(/-/g, ' '))).join(', ')} · ${esc(d.src)}</p>
  </section>`;
  return `<p class="muted small">${focusId ? `Drills for <b>${esc(T[focusId] || focusId)}</b> first, then the rest. ` : ''}Drills marked “For you” work on checks flagged in your recent ${noun}.</p>${ordered.map(card).join('')}`;
}
