// Runs MediaPipe Pose Landmarker over a video file, entirely in the browser.
import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';

const BASE = new URL('..', import.meta.url).href;
let landmarkerPromise = null;
let clock = 0; // VIDEO mode needs strictly increasing timestamps across videos

async function create(delegate) {
  const fileset = await FilesetResolver.forVisionTasks(BASE + 'vendor/mediapipe/wasm');
  return PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: BASE + 'models/pose_landmarker_full.task', delegate },
    runningMode: 'VIDEO',
    numPoses: 2,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}

export function getLandmarker() {
  if (!landmarkerPromise) {
    landmarkerPromise = create('GPU').catch((e) => {
      console.warn('GPU delegate failed, falling back to CPU', e);
      return create('CPU');
    });
    landmarkerPromise.catch(() => { landmarkerPromise = null; });
  }
  return landmarkerPromise;
}

export function loadVideo(blob) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.preload = 'auto';
    v.src = URL.createObjectURL(blob);
    v.onloadedmetadata = () => {
      // iOS Safari will not decode frames for seeking until playback has started once
      const p = v.play();
      if (p) p.then(() => v.pause()).catch(() => {});
      resolve(v);
    };
    v.onerror = () => reject(new Error('This video format could not be opened in the browser. Try exporting it as MP4 (H.264).'));
  });
}

export function seek(video, t) {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    video.currentTime = Math.min(Math.max(0, t), Math.max(0, video.duration - 0.001));
    setTimeout(done, 1500); // never hang on a missed event
  });
}

export function grab(video, maxSide = 640) {
  const s = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(video.videoWidth * s);
  c.height = Math.round(video.videoHeight * s);
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  return c;
}

const round = (n) => Math.round(n * 10000) / 10000;

// Sample the clip and return per-frame landmarks.
export async function trackVideo(video, { onProgress, maxFrames = 300, fps = 30, start = 0, end } = {}) {
  const lm = await getLandmarker();
  const stop = Math.min(end ?? video.duration, video.duration);
  const span = Math.max(0, stop - start);
  const step = Math.max(1 / fps, span / maxFrames);
  const raw = [];
  for (let t = start; t <= stop + 1e-6; t += step) {
    await seek(video, t);
    const canvas = grab(video);
    clock += Math.max(1, Math.round(step * 1000));
    let res;
    try { res = lm.detectForVideo(canvas, clock); } catch (e) { console.warn(e); res = null; }
    const poses = [];
    for (let k = 0; k < (res?.landmarks?.length || 0); k++) {
      const p = res.landmarks[k], w = res.worldLandmarks?.[k];
      poses.push({
        lm: p.map((q) => [round(q.x), round(q.y), round(q.z), round(q.visibility ?? 1)]),
        wlm: w ? w.map((q) => [round(q.x), round(q.y), round(q.z)]) : null,
      });
    }
    raw.push({ t: round(video.currentTime), poses });
    onProgress && onProgress(Math.min(1, (t - start) / (span || 1)));
  }
  return selectGolfer(raw);
}

// When more than one person is visible (a friend, a caddie), follow each person
// across frames and keep the one whose hands travel the most: the golfer.
export function selectGolfer(raw) {
  const hip = (p) => [(p.lm[23][0] + p.lm[24][0]) / 2, (p.lm[23][1] + p.lm[24][1]) / 2];
  const tracks = [];
  raw.forEach((fr, i) => {
    const used = new Set();
    for (const p of fr.poses) {
      const c = hip(p);
      let best = null, bd = 0.15; // max hip jump between samples (normalized units)
      for (const tr of tracks) {
        if (used.has(tr) || !tr.last) continue;
        const d = Math.hypot(c[0] - tr.last[0], c[1] - tr.last[1]);
        if (d < bd) { bd = d; best = tr; }
      }
      if (!best) { best = { frames: new Array(raw.length).fill(null), last: null }; tracks.push(best); }
      used.add(best);
      best.frames[i] = p; best.last = c;
    }
  });
  let pick = null, score = -1;
  for (const tr of tracks) {
    const ys = tr.frames.filter(Boolean).map((p) => (p.lm[15][1] + p.lm[16][1]) / 2);
    if (ys.length < 3) continue;
    const s = (Math.max(...ys) - Math.min(...ys)) * Math.sqrt(ys.length);
    if (s > score) { score = s; pick = tr; }
  }
  return raw.map((fr, i) => {
    const p = pick && pick.frames[i];
    return { t: fr.t, lm: p ? p.lm : null, wlm: p ? p.wlm : null };
  });
}
