# Golf Swing Coach

A mobile web app for analyzing your golf backswing from video.

- **Upload or record** one or more camera angles of the same swing (face-on, down-the-line, or anything else; the angle is auto-detected).
- **Pose estimation on your phone** with Google MediaPipe Pose Landmarker. Videos never leave your device.
- **Automatic key frames**: address, halfway back, and top of the backswing. Adjust them by hand if needed.
- **Written coaching feedback with photo evidence**: each finding has an annotated still (angles, reference lines, address-vs-top comparisons), a target, and a drill.
- **Swing library** stored on the device (IndexedDB), with backup export/import.
- Installable as a home-screen app (PWA) and works offline after the first load.

## What it checks

| Check | View |
|---|---|
| Lead arm straightness at the top | any |
| Head movement (side to side) | face-on / other |
| Head height | any |
| Hip and trail-knee sway | face-on |
| Shoulder and hip turn (estimate, not scored) | face-on |
| Posture at address, keeping spine angle | down-the-line |
| Hip depth (early extension) | down-the-line |
| Trail knee flex | any |
| Backswing tempo | any |

Measurements are estimates from a single camera per angle. Rotation in particular is hard to read from 2D video, so turn angles are shown for reference only.

## Running locally

It is a static site with no build step:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Camera recording and installing need HTTPS (GitHub Pages provides it).

## Layout

- `js/analysis.js` – phase detection and swing metrics (pure functions, no DOM)
- `js/pose.js` – runs MediaPipe over a video and picks the golfer if several people are in frame
- `js/render.js` – draws annotated evidence images
- `js/db.js` – IndexedDB storage and backup
- `js/app.js` – UI
- `vendor/mediapipe` – `@mediapipe/tasks-vision` 1.4.0 (Apache-2.0), `models/` – pose_landmarker_full (Apache-2.0)
