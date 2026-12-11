# Pool Tracker

An overhead-camera pool table tracker that runs entirely in the browser, so it can be hosted as a static site (GitHub Pages) and used from a phone. It finds the table, locates and identifies every ball, follows them through collisions and through a player leaning over the table, detects rail hits, ball-to-ball contacts and pocketed balls, and runs an 8-ball rules engine (groups, fouls, turns, ball in hand, win/loss).

No server, no build step, no dependencies, and no video leaves the device.

## Try it

* **Simulator** (default tab): a physics simulation plays whole games on a virtual table, and a simulated overhead camera renders each frame with lamp falloff, shadows, sensor noise, a cue stick and a player leaning over the table. The vision pipeline only ever sees the rendered image. A live panel scores it against the simulator's ground truth. Untick *Bot plays* to take shots yourself.
* **Camera**: live camera (rear camera by default on phones).
* **Video file**: run a recorded clip through the same pipeline.

## Host it on GitHub Pages

1. Push this folder to the repository root (`index.html` at the top level).
2. Repository **Settings → Pages → Build and deployment → Deploy from a branch**, branch `main`, folder `/ (root)`.
3. Open `https://<user>.github.io/<repo>/` on your phone. Pages is HTTPS, which browsers require before they allow camera access.

Add it to the home screen for a full-screen app; a small service worker caches the files so it keeps working with poor Wi-Fi.

## Camera setup

* Mount the camera **directly above the table, looking straight down**, high enough that all four cushions are in view (a phone on a clamp or tripod arm works).
* Even overhead light and a plain-coloured cloth work best. Avoid strong reflections.
* Press **Auto-detect table**. It finds the cloth, fits a rectangle and insets it by the cushion width (set *Cushion* in mm if yours differs). Check the green outline sits on the cushion noses and drag the corner handles if not. A slightly tilted camera is fine as long as the corners are right.
* Choose the table size, rack the balls, press **Start / re-rack**. Each ball is identified by colour.
* On a phone choose **Quality → Fast (phones)** if the frame rate drops.

## How it works

| Stage | File | Idea |
| --- | --- | --- |
| Table detection | `js/vision.js` | Hue/saturation mask of the cloth, largest region, minimum-area rectangle, inset by cushion width |
| Warp | `js/vision.js` | Homography to a top-down image (800 px along the table by default) |
| Empty-cloth reference | `js/vision.js` | Per-cell median of cloth-coloured pixels, interpolated: copes with lamp falloff and slow exposure changes |
| Ball finding | `js/vision.js` | Foreground mask, gradient edges, circular Hough transform at the known ball radius, edge-based circle fit for sub-pixel centres |
| Identification | `js/vision.js` | Hue/saturation/white-fraction features against nominal ball colours, Hungarian assignment |
| Tracking | `js/tracker.js` | Hungarian matching with a wide second pass for just-struck balls; rest locking; occluded balls keep their last position |
| Events | `js/tracker.js` | Velocity kinks + closest approach for ball contacts, wall reversal for rails, ray-to-pocket test for pots |
| Rules | `js/rules.js` | WPA-style 8-ball without called pockets |
| Simulator | `js/sim.js`, `js/render.js` | Ball/cushion/jaw physics, bot, rolling shaded spheres, player, stick, shadows, noise |

## Self-test

Serve the folder (`python3 -m http.server`) and open `test.html`. It runs rules/geometry unit tests, then a full simulator → image → vision → tracker → rules run and compares everything with ground truth. Parameters: `?seconds=90&seed=3&table=7ft&noise=6&shadow=0.4&person=1&warp=560`.

Typical result on synthetic footage (9 ft, noise σ≈2.6, player leaning in for ~40% of frames): every visible ball found, about 1 mm position error, 100% identity accuracy, pocketed balls and rules outcomes (fouls, turns, groups) agreeing with ground truth on every shot of every seed tried.

## Limitations (please read)

* **It has been validated on simulated footage only.** Real cameras add lens distortion, glare, motion blur, rolling shutter, compression and ball sets that differ from the nominal colours. Expect to tune.
* Ball identification uses standard ball colours (`js/ballset.js`). A dark green 6 on dark cloth, a stripe seen pole-on (almost all white, easily mistaken for the cue ball) and heavy shadows can mix balls up at the rack. Check the twin view after pressing *Start*.
* The tracker works at the camera's frame rate (about 30 fps). On the break, balls move several diameters per frame and ball-to-ball contacts are not reliable; the rules only use rails and pots there.
* Very soft shots may not register a rail contact; the no-rail foul can then be misjudged.
* Perspective: the table is warped with a homography so a tilted camera works, but the balls are 3-D, so a strongly tilted view shifts ball centres.
* No spin, jump shots or balls leaving the table. Pockets are not called (bar-style). Only 8-ball is implemented.
* The player hiding a ball is handled by coasting its last position. A ball moved by hand while hidden will reappear as a "placed" ball.

## Licence

MIT, see `LICENSE`.
