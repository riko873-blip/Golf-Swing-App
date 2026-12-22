// Draws annotated still frames ("photo evidence") for findings.
import { L } from './analysis.js';

export const COLORS = { good: '#22c55e', watch: '#f59e0b', fix: '#ef4444', unknown: '#94a3b8', info: '#38bdf8', accent: '#38bdf8', accent2: '#e879f9', ref: '#ffffff' };

const BONES = [
  [L.L_SH, L.R_SH], [L.L_SH, L.L_EL], [L.L_EL, L.L_WR], [L.R_SH, L.R_EL], [L.R_EL, L.R_WR],
  [L.L_SH, L.L_HIP], [L.R_SH, L.R_HIP], [L.L_HIP, L.R_HIP],
  [L.L_HIP, L.L_KNEE], [L.L_KNEE, L.L_ANK], [L.R_HIP, L.R_KNEE], [L.R_KNEE, L.R_ANK],
];

// Crop box (in source pixels) around the golfer in one or more frames.
export function cropBox(frames, w, h, pad = 0.3) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const f of frames) {
    if (!f || !f.lm) continue;
    for (const p of f.lm) {
      if ((p[3] ?? 1) < 0.3) continue;
      x0 = Math.min(x0, p[0] * w); x1 = Math.max(x1, p[0] * w);
      y0 = Math.min(y0, p[1] * h); y1 = Math.max(y1, p[1] * h);
    }
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w, h };
  const bw = x1 - x0, bh = y1 - y0;
  x0 -= bw * pad; x1 += bw * pad; y0 -= bh * pad * 0.6; y1 += bh * pad * 0.4;
  // keep a portrait-ish aspect so the figure isn't squashed into a sliver
  const minW = (y1 - y0) * 0.6;
  if (x1 - x0 < minW) { const c = (x0 + x1) / 2; x0 = c - minW / 2; x1 = c + minW / 2; }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(w, x1); y1 = Math.min(h, y1);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function panel(ctx, img, box, dx, dy, dw, dh) {
  ctx.drawImage(img, box.x, box.y, box.w, box.h, dx, dy, dw, dh);
}

function mapper(box, dx, dy, dw, dh, w, h) {
  return (p) => [dx + ((p[0] * w - box.x) / box.w) * dw, dy + ((p[1] * h - box.y) / box.h) * dh];
}

function ptOf(frame, spec, map) {
  if (Array.isArray(spec)) {
    const a = map(frame.lm[spec[0]]), b = map(frame.lm[spec[1]]);
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }
  return map(frame.lm[spec]);
}

function line(ctx, a, b, color, width, dash) {
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
  ctx.restore();
}

function dot(ctx, p, r, color) {
  ctx.save(); ctx.fillStyle = color; ctx.strokeStyle = '#000'; ctx.lineWidth = r / 3;
  ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.restore();
}

function label(ctx, text, p, color, size) {
  ctx.save();
  ctx.font = `600 ${size}px system-ui, -apple-system, sans-serif`;
  const m = ctx.measureText(text);
  const padX = size * 0.4, bh = size * 1.4;
  let x = p[0] + size * 0.6, y = p[1] - bh / 2;
  x = Math.min(x, ctx.canvas.width - m.width - padX * 2 - 4); x = Math.max(4, x);
  y = Math.max(4, Math.min(y, ctx.canvas.height - bh - 4));
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, m.width + padX * 2, bh, size * 0.3) : ctx.rect(x, y, m.width + padX * 2, bh); ctx.fill();
  ctx.fillStyle = color; ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, y + bh / 2);
  ctx.restore();
}

export function drawSkeleton(ctx, frame, map, scale, color = 'rgba(255,255,255,0.75)') {
  if (!frame || !frame.lm) return;
  for (const [a, b] of BONES) {
    if ((frame.lm[a][3] ?? 1) < 0.3 || (frame.lm[b][3] ?? 1) < 0.3) continue;
    line(ctx, map(frame.lm[a]), map(frame.lm[b]), color, 2.5 * scale);
  }
  for (const i of [L.NOSE, ...new Set(BONES.flat())]) dot(ctx, map(frame.lm[i]), 3.5 * scale, '#fff');
}

function drawOverlays(ctx, overlays, frame, refFrame, map, s, panelRect) {
  const feet = (f) => ptOf(f, [L.L_ANK, L.R_ANK], map);
  for (const o of overlays) {
    const col = COLORS[o.color] || COLORS[o.status] || COLORS.accent;
    if (o.type === 'angle') {
      const [a, b, c] = o.pts.map((i) => map(frame.lm[i]));
      line(ctx, a, b, col, 6 * s); line(ctx, b, c, col, 6 * s);
      const a1 = Math.atan2(a[1] - b[1], a[0] - b[0]), a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
      let d = a2 - a1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 3 * s; ctx.beginPath();
      ctx.arc(b[0], b[1], 22 * s, a1, a1 + d, d < 0); ctx.stroke(); ctx.restore();
      dot(ctx, b, 6 * s, col);
      if (o.label) label(ctx, o.label, b, col, 18 * s);
    } else if (o.type === 'line') {
      const [a, b] = o.pts.map((i) => map(frame.lm[i]));
      // extend the segment a little so the tilt is easy to read
      const dx = b[0] - a[0], dy = b[1] - a[1];
      line(ctx, [a[0] - dx * 0.25, a[1] - dy * 0.25], [b[0] + dx * 0.25, b[1] + dy * 0.25], col, 5 * s);
      if (o.label) label(ctx, o.label, [b[0] + dx * 0.25, b[1] + dy * 0.25], col, 15 * s);
    } else if (o.type === 'triangle') {
      const [a, b] = o.pts.map((i) => map(frame.lm[i])), c = ptOf(frame, o.ptMid, map);
      line(ctx, a, b, col, 5 * s); line(ctx, b, c, col, 5 * s); line(ctx, c, a, col, 5 * s);
    } else if (o.type === 'point') {
      dot(ctx, ptOf(frame, o.ptMid || o.pt, map), 8 * s, COLORS.accent);
    } else if (o.type === 'refV' || o.type === 'refH') {
      const src = o.from === 'address' && refFrame ? refFrame : frame;
      const p = ptOf(src, o.ptMid || o.pt, map).slice();
      // measured from the feet, so a drifting hand-held camera doesn't shift the line
      if (o.feet && src !== frame) { const a = feet(src), b = feet(frame); p[0] += b[0] - a[0]; p[1] += b[1] - a[1]; }
      if (o.type === 'refV') line(ctx, [p[0], panelRect.y], [p[0], panelRect.y + panelRect.h], COLORS.ref, 2.5 * s, [10 * s, 8 * s]);
      else line(ctx, [panelRect.x, p[1]], [panelRect.x + panelRect.w, p[1]], COLORS.ref, 2.5 * s, [10 * s, 8 * s]);
      if (o.label && src !== frame) label(ctx, o.label, [o.type === 'refV' ? p[0] : panelRect.x, o.type === 'refV' ? panelRect.y + 20 * s : p[1]], '#fff', 13 * s);
    } else if (o.type === 'vline') {
      const p = ptOf(frame, o.ptMid || o.pt, map);
      line(ctx, [p[0], panelRect.y], [p[0], panelRect.y + panelRect.h], COLORS.accent2, 3 * s, [6 * s, 6 * s]);
      if (o.label) label(ctx, o.label, [p[0], panelRect.y + panelRect.h - 30 * s], COLORS.accent2, 14 * s);
    } else if (o.type === 'spine' || o.type === 'ghostSpine') {
      const src = o.type === 'ghostSpine' ? refFrame : frame;
      if (!src || (o.type === 'ghostSpine' && src === frame)) continue;
      const hp = ptOf(src, [L.L_HIP, L.R_HIP], map), sh = ptOf(src, [L.L_SH, L.R_SH], map);
      const dx = sh[0] - hp[0], dy = sh[1] - hp[1];
      const end = [hp[0] + dx * 1.35, hp[1] + dy * 1.35];
      if (o.type === 'spine') line(ctx, hp, end, COLORS.accent, 6 * s);
      else { line(ctx, hp, end, COLORS.ref, 3 * s, [10 * s, 8 * s]); if (o.label) label(ctx, o.label, end, '#fff', 13 * s); }
    }
  }
}

function caption(ctx, text, x, y, size) {
  ctx.save();
  ctx.font = `700 ${size}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  const m = ctx.measureText(text);
  ctx.fillRect(x, y, m.width + size, size * 1.6);
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x + size / 2, y + size * 0.8);
  ctx.restore();
}

const PUTT_CAPTIONS = { top: 'BACK', after: 'JUST AFTER' };

// imgs: { address, mid, top } canvases (full frame). frames: { address, mid, top } pose frames.
export function renderFinding(finding, imgs, frames, w, h, { panelH = 720, putt = false } = {}) {
  const pair = (finding.pair || ['address', 'top']).filter((k) => imgs[k]);
  const which = finding.frame === 'compare' && pair.length ? pair : [imgs[finding.frame] ? finding.frame : imgs.top ? 'top' : 'address'];
  const box = cropBox(which.map((k) => frames[k]), w, h, finding.wide ? 0.8 : undefined);
  const pw = Math.round((panelH * box.w) / box.h);
  const gap = which.length > 1 ? 8 : 0;
  const c = document.createElement('canvas');
  c.width = pw * which.length + gap * (which.length - 1);
  c.height = panelH;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height);
  const s = panelH / 720;
  // source images may be downscaled relative to w,h: scale box accordingly
  which.forEach((k, i) => {
    const img = imgs[k];
    const sx = img.width / w, sy = img.height / h;
    const dx = i * (pw + gap);
    panel(ctx, img, { x: box.x * sx, y: box.y * sy, w: box.w * sx, h: box.h * sy }, dx, 0, pw, panelH);
    const map = mapper(box, dx, 0, pw, panelH, w, h);
    ctx.save(); ctx.beginPath(); ctx.rect(dx, 0, pw, panelH); ctx.clip();
    drawSkeleton(ctx, frames[k], map, s);
    drawOverlays(ctx, finding.overlays || [], frames[k], frames.address, map, s, { x: dx, y: 0, w: pw, h: panelH });
    ctx.restore();
    caption(ctx, (putt && PUTT_CAPTIONS[k]) || { address: 'ADDRESS', top: 'TOP', delivery: 'DELIVERY', impact: 'IMPACT', finish: 'FINISH' }[k] || 'MID-BACKSWING', dx + 10 * s, 10 * s, 18 * s);
  });
  return c;
}

// Overview strip: address, mid, top with skeletons.
export function renderKeyFrames(imgs, frames, w, h, { panelH = 600, putt = false } = {}) {
  const keys = ['address', 'mid', 'top', 'impact', 'finish'].filter((k) => imgs[k] && frames[k] && frames[k].lm);
  if (!keys.length) return null;
  {
    const box = cropBox(keys.map((k) => frames[k]), w, h);
    const pw = Math.round((panelH * box.w) / box.h), gap = 8, s = panelH / 720;
    const c = document.createElement('canvas');
    c.width = pw * keys.length + gap * (keys.length - 1); c.height = panelH;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height);
    keys.forEach((k, i) => {
      const img = imgs[k], sx = img.width / w, sy = img.height / h, dx = i * (pw + gap);
      panel(ctx, img, { x: box.x * sx, y: box.y * sy, w: box.w * sx, h: box.h * sy }, dx, 0, pw, panelH);
      drawSkeleton(ctx, frames[k], mapper(box, dx, 0, pw, panelH, w, h), s, COLORS.accent);
      caption(ctx, (putt && PUTT_CAPTIONS[k]) || { address: 'ADDRESS', top: 'TOP', impact: 'IMPACT', finish: 'FINISH' }[k] || 'HALFWAY BACK', dx + 10 * s, 10 * s, 18 * s);
    });
    return c;
  }
}

export function toBlob(canvas, q = 0.85) {
  return new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
}
