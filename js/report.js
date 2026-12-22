// Builds a shareable image report of one swing (annotated photos + feedback),
// split into pages so phones can render and send it.
import { db } from './db.js';
import { VIEWS, STYLES } from './analysis.js';
import { COLORS } from './render.js';
import { OUTCOMES, explainOutcome } from './outcomes.js';
import { isPutt } from './putting.js';

const W = 1000, PAD = 44, MAX_PAGE = 7000;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const BG = '#0b1220', CARD = '#131c2e', TEXT = '#e5ecf6', MUTED = '#8ea0bd';
const STATUS = { good: 'GOOD', watch: 'WATCH', fix: 'FIX', info: 'ESTIMATE' };

function wrap(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const t = line ? `${line} ${word}` : word;
      if (ctx.measureText(t).width > maxW && line) { out.push(line); line = word; } else line = t;
    }
    out.push(line);
  }
  return out;
}

const measure = document.createElement('canvas').getContext('2d');

// A block knows its height and how to draw itself at y.
function textBlock(text, { size = 26, weight = 400, color = TEXT, gap = 10, indent = 0, lh = 1.35 } = {}) {
  measure.font = `${weight} ${size}px ${FONT}`;
  const lines = wrap(measure, text, W - PAD * 2 - indent);
  const h = lines.length * size * lh + gap;
  return { h, draw(ctx, y) { ctx.font = `${weight} ${size}px ${FONT}`; ctx.fillStyle = color; ctx.textBaseline = 'top'; lines.forEach((l, i) => ctx.fillText(l, PAD + indent, y + i * size * lh)); } };
}

function imageBlock(img, maxH = 620) {
  const s = Math.min((W - PAD * 2) / img.width, maxH / img.height);
  const w = img.width * s, h = img.height * s;
  return { h: h + 16, draw(ctx, y) { ctx.drawImage(img, PAD + (W - PAD * 2 - w) / 2, y, w, h); } };
}

function pillBlock(status, title, value) {
  const size = 30;
  measure.font = `800 18px ${FONT}`;
  const label = STATUS[status] || '';
  const pw = measure.measureText(label).width + 20;
  measure.font = `700 ${size}px ${FONT}`;
  const tw = measure.measureText(title).width;
  measure.font = `600 22px ${FONT}`;
  const vw = measure.measureText(value || '').width;
  const twoLines = PAD + pw + 14 + tw + 20 + vw > W - PAD;
  return {
    h: size * 1.6 + 8 + (twoLines ? 32 : 0),
    draw(ctx, y) {
      ctx.font = `800 18px ${FONT}`;
      ctx.fillStyle = COLORS[status] || MUTED;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(PAD, y + 8, pw, 30, 15) : ctx.rect(PAD, y + 8, pw, 30); ctx.fill();
      ctx.fillStyle = '#0b1220'; ctx.textBaseline = 'middle'; ctx.fillText(label, PAD + 10, y + 24);
      ctx.font = `700 ${size}px ${FONT}`; ctx.fillStyle = TEXT; ctx.textBaseline = 'top';
      ctx.fillText(title, PAD + pw + 14, y + 6);
      ctx.font = `600 22px ${FONT}`; ctx.fillStyle = MUTED;
      if (twoLines) ctx.fillText(value || '', PAD + pw + 14, y + 6 + size * 1.3);
      else { ctx.textAlign = 'right'; ctx.fillText(value || '', W - PAD, y + 12); ctx.textAlign = 'left'; }
    },
  };
}

const spacer = (h) => ({ h, draw() {} });
const rule = () => ({ h: 30, draw(ctx, y) { ctx.fillStyle = '#23304a'; ctx.fillRect(PAD, y + 14, W - PAD * 2, 2); } });

async function loadImg(key) {
  const b = key && (await db.getBlob(key));
  if (!b) return null;
  try { return await createImageBitmap(b); } catch { return null; }
}

export async function buildReport(sw) {
  const blocks = [];
  const s = sw.summary || {};
  const date = new Date(sw.createdAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  blocks.push(spacer(PAD - 10));
  blocks.push(textBlock(isPutt(sw) ? '⛳ Putting Report' : '⛳ Golf Swing Report', { size: 24, weight: 700, color: COLORS.good, gap: 6 }));
  blocks.push(textBlock(sw.title, { size: 44, weight: 800, gap: 6 }));
  blocks.push(textBlock([date, sw.club, `${sw.handed === 'left' ? 'Left' : 'Right'}-handed`, isPutt(sw) ? 'Putting' : `coached for ${STYLES[sw.style || 'lift-shift']}`].filter(Boolean).join(' · '), { size: 22, color: MUTED, gap: 18 }));
  if (sw.outcome) blocks.push(textBlock(`${isPutt(sw) ? 'Putt' : 'Shot'} result: ${OUTCOMES[sw.outcome]?.label || sw.outcome}`, { size: 26, weight: 700, color: OUTCOMES[sw.outcome]?.good ? COLORS.good : COLORS.fix, gap: 12 }));
  if (sw.notes) blocks.push(textBlock(`Notes: ${sw.notes}`, { size: 24, color: MUTED, gap: 14 }));
  if (Number.isFinite(s.score)) blocks.push(textBlock(`Score ${s.score}/100 — ${s.headline}`, { size: 30, weight: 700, gap: 10 }));
  if (s.priorities?.length) {
    blocks.push(textBlock('Work on:', { size: 24, weight: 700, color: MUTED, gap: 4 }));
    s.priorities.forEach((f, i) => blocks.push(textBlock(`${i + 1}. ${f.title} (${f.value})`, { size: 26, gap: 4, indent: 10 })));
    blocks.push(spacer(8));
  }
  if (s.strengths?.length) blocks.push(textBlock(`Doing well: ${s.strengths.map((f) => f.title).join(', ')}`, { size: 24, color: COLORS.good, gap: 10 }));

  const findings = sw.angles.filter((a) => !a.error).flatMap((a) => (a.findings || []).map((f) => ({ ...f, angleId: a.id })));
  const ex = explainOutcome(sw.outcome, findings);
  if (ex) {
    blocks.push(rule());
    blocks.push(textBlock(isPutt(sw) ? 'Why this putt missed' : `Why this ${ex.label.toLowerCase()}?`, { size: 32, weight: 800, gap: 8 }));
    if (ex.causes.length) ex.causes.forEach((c) => blocks.push(textBlock(`• ${c.finding.title}: ${c.why}`, { size: 24, gap: 6 })));
    else blocks.push(textBlock(isPutt(sw) ? 'Nothing in the stroke stands out, so the miss most likely came from the read, the aim or the strike.' : 'Nothing in the backswing stands out, so the miss most likely came from the downswing, setup or grip.', { size: 24, gap: 6 }));
    blocks.push(textBlock(`Check: ${ex.fix}`, { size: 24, color: COLORS.accent, gap: 8 }));
  }

  for (const a of sw.angles.filter((x) => !x.error)) {
    blocks.push(rule());
    blocks.push(textBlock(`${VIEWS[a.view] || a.view} view`, { size: 34, weight: 800, gap: 10 }));
    const kf = await loadImg(a.keyFramesKey);
    if (kf) blocks.push(imageBlock(kf, 420));
    const graded = (a.findings || []).filter((f) => f.status === 'fix' || f.status === 'watch');
    for (const f of graded) {
      blocks.push(spacer(10));
      blocks.push(pillBlock(f.status, f.title, f.value));
      const img = await loadImg(f.imageKey);
      if (img) blocks.push(imageBlock(img, 560));
      blocks.push(textBlock(f.text, { size: 24, gap: 6 }));
      blocks.push(textBlock(`Target: ${f.target}`, { size: 21, color: MUTED, gap: 6 }));
      if (f.drill) blocks.push(textBlock(`Drill: ${f.drill}`, { size: 23, color: COLORS.accent, gap: 10 }));
    }
    const rest = (a.findings || []).filter((f) => f.status === 'good' || f.status === 'info');
    if (rest.length) {
      blocks.push(spacer(6));
      blocks.push(textBlock('Other checks:', { size: 24, weight: 700, color: MUTED, gap: 4 }));
      for (const f of rest) blocks.push(textBlock(`${f.status === 'good' ? '✓' : '≈'} ${f.title}: ${f.value}`, { size: 23, color: f.status === 'good' ? COLORS.good : MUTED, gap: 2, indent: 10 }));
    }
  }
  blocks.push(spacer(20));
  blocks.push(textBlock('Measurements are AI pose estimates from video, a guide rather than exact numbers.', { size: 19, color: MUTED, gap: PAD }));

  // paginate
  const pages = [[]];
  let h = 0;
  for (const b of blocks) {
    if (h + b.h > MAX_PAGE && pages[pages.length - 1].length) { pages.push([spacer(PAD)]); h = PAD; }
    pages[pages.length - 1].push(b); h += b.h;
  }
  const files = [];
  const base = `${sw.title} ${new Date(sw.createdAt).toISOString().slice(0, 10)}`.replace(/[\\/:*?"<>|]/g, '-');
  for (const [i, page] of pages.entries()) {
    const c = document.createElement('canvas');
    c.width = W; c.height = Math.ceil(page.reduce((n, b) => n + b.h, 0)) + (i < pages.length - 1 ? 50 : 0);
    const ctx = c.getContext('2d');
    ctx.fillStyle = BG; ctx.fillRect(0, 0, c.width, c.height);
    let y = 0;
    for (const b of page) { b.draw(ctx, y); y += b.h; }
    if (pages.length > 1) {
      ctx.font = `600 18px ${FONT}`; ctx.fillStyle = MUTED; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
      ctx.fillText(`page ${i + 1} of ${pages.length}`, W - PAD, c.height - 12); ctx.textAlign = 'left';
    }
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    files.push(new File([blob], `${base}${pages.length > 1 ? ` (${i + 1})` : ''}.jpg`, { type: 'image/jpeg' }));
  }
  return files;
}

export async function shareReport(sw) {
  const files = await buildReport(sw);
  const title = `${isPutt(sw) ? 'Putt' : 'Golf swing'}: ${sw.title}`;
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files, title, text: sw.summary?.headline || title }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'cancelled'; }
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  return 'downloaded';
}
