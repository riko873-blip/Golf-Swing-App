# Golf Swing Coach

A mobile web app for analyzing your golf backswing from video.

- **Upload or record** one or more camera angles of the same swing (face-on, down-the-line, or anything else; the angle is auto-detected).
- **Pose estimation on your phone** with Google MediaPipe Pose Landmarker. Videos never leave your device.
- **Automatic key frames**: address, halfway back, and top of the backswing. Adjust them by hand if needed.
- **Written coaching feedback with photo evidence**: each finding has an annotated still (angles, reference lines, address-vs-top comparisons), a target, and a drill.
- **Preview and trim** each clip before analysis.
- **Coaching styles**: *Chris Mayson* (default, from his lessons with Jerome Rufin: short and wide backswing, lead arm stretched, hips stable with no sway, head and spine steady, arms don't lift; "wide, press, pivot"), *Lift and shift* ( tuned toward the ideas of Chris Mayson, Craig Hanson and Dr. Rob Neal: arms lift high, weight shifts into the trail side, getting a little taller going back is fine, dipping and early extension are flagged, head may drift back, lead heel may lift) or *Classic* (centered turn).
- **Shot results**: tag each swing (good shot, slice, hook, push, pull, shank, fat, thin, pop-up). The app links that miss to the faults found in the swing and, after a few tagged swings, shows which faults go with your bad shots.
- **Frame-by-frame player**: slow motion (down to ⅛×), frame stepping and one-tap jumps to address, top, impact and finish, with **drawing tools** (line, angle with degrees, circle) saved with the swing, and a **ghost overlay** of your reference swing lined up at address and timed to your key positions.
- **Tempo ratio**: backswing vs downswing time (tour average about 3 : 1), which reads the same in slow motion.
- **Practice mode**: film a whole range session (live camera or upload). Every swing is found, cut into its own clip and saved; in live mode the app speaks one thing to work on after each shot.
- **Downswing checks** from Craig Hanson & Dr. Rob Neal's "Why 95% of Amateurs Cast and Flip at Impact" (a key coaching reference): trail shoulder down and forward into impact, trail arm reconnecting and hands staying close to the legs.
- **Each check over time** and a **drill library** (Mayson and Hanson/Neal drills linked to the checks they fix, with the ones for your recent faults first).
- **Reference swings**: mark any swing (for example a pro clip you have) as a reference. It stays out of your stats, and each of your swings gets a one-tap side-by-side comparison with it. Reference clips live only in your own library, never in this repo.
- **Putting**: switch the home page to *Putting* to film and analyze putts, with their own checks, drills, putt results (made, short, long, missed left or right), goals and stats, kept apart from your full swings.
- **Swing library** stored on the device (IndexedDB), with backup export/import, and optional **sync through your own home server** so phone and computer share one library.
- **Scores tab**: snap a photo of your paper scorecard and it is read hole by hole (par, score, putts; pick your row if several players are on the card). Check and fix every number next to the photo before saving. Stats: average and best rounds, putts, doubles, a trend line, and The Scoring Method percentages with what to practise next. Rounds can also be typed in by hand.
- **Play tab**: track a round hole by hole on the course (score, putts, and The Scoring Method's two games: reach the scoring zone in regulation, then get down in 3), with Will Robins' Scoring Method rules and Chris Mayson's swing keys on the same page.
- Installable as a home-screen app (PWA) and works offline after the first load.

## What it checks

| Check | View |
|---|---|
| Lead arm straightness at the top | any |
| Head movement (side to side) | face-on / other |
| Head height | any |
| Arm lift (hand height at the top) | any |
| Weight shift into the trail side (lift and shift) / hip sway (classic) | face-on |
| Trail shoulder down at impact (shoulder tilt; Craig Hanson & Dr. Rob Neal) | face-on, clip through impact |
| Trail arm reconnects coming down (elbow and hands close to the body at delivery) | down-the-line, clip through impact |
| Lead heel (info) | face-on |
| Shoulder and hip turn (estimate, not scored) | face-on |
| Posture at address, keeping spine angle | down-the-line |
| Hip depth (early extension) | down-the-line |
| Trail knee flex | any |
| Backswing tempo | any |

Measurements are estimates from a single camera per angle. Rotation in particular is hard to read from 2D video, so turn angles are shown for reference only.

### Putting checks

| Check | View | Good |
|---|---|---|
| Tempo (backstroke : stroke to the ball) | face-on | 1.6–2.5 : 1 |
| Head still to impact | face-on | under 1.3 in |
| Head down just after impact | face-on | under 1.3 in |
| Quiet lower body | face-on | under 1 in |
| Shoulders and arms as one (triangle keeps its shape) | face-on | within 8° |
| Through-stroke vs backstroke length | face-on | 0.85–2 times |
| Posture (forward tilt) | down-the-line | 28–52° |
| Arms hanging under the shoulders | down-the-line | −2.5 to 4 in |
| Eye line over the ball (photo only, not scored) | down-the-line | judge by eye |

The tempo target comes from [TrackMan](https://support.trackmangolf.com/hc/en-us/articles/39762233521691-Parameters-Tempo-Putting) (tour players 1.9–2.1) and [GolfWRX](https://www.golfwrx.com/158893/charting-the-putting-stroke-differences-in-different-handicap-golfers/) (about 650 ms back, 300 ms forward). The other limits are starting points set from general coaching and how steady the pose tracking is, not published standards. The putter and ball are not tracked: impact is when the hands return to where they started, and face angle, path and strike are not measured.

## Home server (Raspberry Pi + Tailscale)

`server/golf_sync_server.py` is a small standard-library Python server that serves the app and stores the swing library. On the Pi:

```sh
bash <(curl -fsSL https://raw.githubusercontent.com/riko873-blip/Golf-Swing-App/main/server/install-homepi.sh)
```

It installs a `golf-swing-coach` systemd service bound to localhost, publishes it on your tailnet with `tailscale serve` (HTTPS), and prints the address and access code. Open that address on each device, then in **Settings → Sync with home server** enter the access code. Re-run the script to update. Data lives in `/mnt/storage/golf-swings` when that drive exists, otherwise `~/golf-swings`. The app is always published on its own HTTPS port (https://<pi>:8787); the script never touches the main tailnet address or other `tailscale serve` entries, and re-running it only updates the app.

### Rounds from a Garmin watch

A watch app can add finished rounds with `POST /api/watch/rounds`. It uses its own code (`GSC_WATCH_TOKEN`, created by the installer in `~/.config/golf-swing-coach.env`), which can only add rounds and read the courses you send to the watch: it cannot read, change or delete anything else. To play a course on the watch, find it on the Play tab, pick the tees and tap **Send to watch**; the finished round comes back with that course, its yardages and its rating. Sending the same round twice keeps the first copy, so later edits in the app are safe. Without a watch code the endpoint is off.

### Scorecard reading

Reading a scorecard photo runs on the home server, so nothing leaves your home. Set it up once on the Pi with `bash ~/Golf-Swing-App/server/setup-local-reader.sh`: it runs [Ollama](https://ollama.com) in Docker (localhost only, capped at 4 GB RAM) with the free `qwen2.5vl:3b` vision model (about 3 GB). A card takes a minute or more on a Pi 5; the app waits and then shows every number next to the photo for you to check.

Optional and paid: with an Anthropic API key (`server/set-api-key.sh`) cards are read by Claude instead, in seconds. Without either, scores can still be typed in or tracked on the Play tab.

## Running locally

It is a static site with no build step:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Camera recording and installing need HTTPS (GitHub Pages provides it).

## Layout

- `js/analysis.js` – phase detection and swing metrics (pure functions, no DOM)
- `js/putting.js` – putting stroke detection and checks (pure functions; `node --test tests/putting.test.mjs`)
- `js/pose.js` – runs MediaPipe over a video and picks the golfer if several people are in frame
- `js/render.js` – draws annotated evidence images
- `js/db.js` – IndexedDB storage and backup
- `js/app.js` – UI
- `vendor/mediapipe` – `@mediapipe/tasks-vision` 1.4.0 (Apache-2.0), `models/` – pose_landmarker_full (Apache-2.0)
