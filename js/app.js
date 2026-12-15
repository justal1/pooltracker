// UI wiring: sources (simulator / camera / video file), calibration handles, twin view, game panel.
import { BugCapture } from './bugcap.js';
import { SimGame, TABLES, REAL_PHYSICS, setPhysics } from './sim.js';
import { profiles, learnBalls, scaleCheck } from './calib.js';
import { SimCamera } from './render.js';
import { Pipeline } from './pipeline.js';
import { BALLS, ballCss, BALL_R, BALLSET, setBallSet, ballLabel } from './ballset.js';
import { straighten } from './geometry.js';
import { predictAim } from './predict.js';
import { Profiles } from './profiles.js';
import { renderProfileView } from './profileview.js';
import { ShotStore, toRecord, toCSV, tricks as shotTricks } from './shotstore.js';
import { ClipRecorder, download, clipName } from './clips.js';
import { renderShotAnalysis, replayShot } from './shotview.js';
import { introWanted, playIntro } from './intro.js';
import { makeUndistortMap, undistort, hwZoomRange, setHwZoom, findUltraWide, fitLensK } from './lens.js';
import { straightEdges, makeCurveMap, coons, quadUV } from './curve.js';
import { PRESETS } from './presets.js';
import { initFun } from './fun.js';
import * as TN from './tournament.js';
import * as THEME from './themes.js';
const SHOTS = new ShotStore();
const PROF = new Profiles();

const $ = (id) => document.getElementById(id);
const DT = 1 / 30;
const MARGIN = 34;                 // px of rail drawn around the table on the top canvas
const TW = 1000;                   // table length in top-canvas px

const S = {
  mode: 'sim', paused: false, speed: 1, view: 'twin',
  table: '7ft', quality: 800,
  sim: null, cam: null, pipe: null,
  img: null, simT: 0, acc: 0, last: performance.now(),
  video: $('vid'), stream: null, flip: false,
  capCanvas: document.createElement('canvas'), warpCanvas: document.createElement('canvas'), maskCanvas: document.createElement('canvas'),
  fpsN: 0, fpsT: performance.now(), fps: 0, procMs: 0,
  logCount: -1, uiTick: 0,
  drag: -1, aim: null, lastFrameT: 0, nextGrab: 0,
};
const raw = $('raw'), top = $('top'), rctx = raw.getContext('2d'), tctx = top.getContext('2d');
const CLIP = new ClipRecorder(raw, top);
const BUG = new BugCapture();
const APP_VERSION = 'v10';
S.capCtx = S.capCanvas.getContext('2d', { willReadFrequently: true });

// ------------------------------------------------------------------------------------------ setup
function tableDims() { return TABLES[S.table]; }
function topSize() { const { L, W } = tableDims(); const th = Math.round(TW * W / L); top.width = TW + 2 * MARGIN; top.height = th + 2 * MARGIN; return th; }
const scaleTop = () => TW / tableDims().L;

function makePipe() {
  S.pipe = new Pipeline(S.table, { vision: { warpW: S.quality, cushion: (+$('numCushion').value || 50) / 1000 } });
  S.pipe.game.players[0].name = $('nm0').value; S.pipe.game.players[1].name = $('nm1').value;
  S.logCount = -1;
  S.pipe.ballSetMode = S.setMode || 'auto';
  S.pipe.priorApp = S.priorApp || null; S.pipe.tracker.priorApp = S.priorApp || null;
}

function setupSim() {
  S.mode = 'sim';
  S.sim = new SimGame({ table: S.table, seed: (Math.random() * 1e6) | 0, autoplay: $('chkAuto').checked, person: $('chkPerson').checked ? 1 : 0 });
  S.cam = new SimCamera(S.sim, { noise: +$('rngNoise').value, shadow: +$('rngShadow').value });
  makePipe();
  S.simT = 0; S.acc = 0;
  S.img = S.cam.render();
  const cal = S.pipe.calibrate(S.img);
  if (cal) S.pipe.start(S.img, 0);
  topSize(); updateMode();
}

function setMode(m) {
  if (m === S.mode && m === 'sim' && S.sim) return;
  stopCamera();
  S.mode = m; S.paused = false;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  $('tabSim').hidden = m !== 'sim'; $('btnOpenSim').hidden = m === 'sim'; $('btnCloseSim').hidden = m !== 'sim'; $('guideDemo').hidden = m === 'sim';
  if (m === 'sim') setupSim();
  else {
    S.sim = null; S.cam = null; makePipe(); topSize(); S.img = null;
    rctx.clearRect(0, 0, raw.width, raw.height);
    $('rawMsg').textContent = m === 'camera' ? '▶  Tap here to start the camera' : S.videoLoaded ? '' : '📁  Tap here to choose a video file';
    updateMode();
  }
  syncTap();
}

function updateMode() {
  const sim = S.mode === 'sim';
  document.querySelectorAll('.simonly').forEach((e) => e.classList.toggle('hide', !sim));
  document.querySelectorAll('.camonly, .vidonly').forEach((e) => e.classList.toggle('hide', !((e.classList.contains('camonly') && S.mode === 'camera') || (e.classList.contains('vidonly') && S.mode === 'video'))));       // a row marked for both shows in either mode
  $('camHint').classList.toggle('hide', sim);
  $('chSync').classList.toggle('hide', !sim);
  $('rawMsg').textContent = sim ? '' : $('rawMsg').textContent;
  if (sim) $('rawMsg').textContent = '';
}

// ------------------------------------------------------------------------------------------ camera / video
async function startCamera() {
  const say = (m) => { $('rawMsg').textContent = m; };
  if (!window.isSecureContext) { say('The camera only works on a secure (HTTPS) page. Open the https:// address, not http:// or a file.'); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    say(/FBAN|FBAV|Instagram|WhatsApp|Line\/|Snapchat|MicroMessenger|; wv\)/i.test(navigator.userAgent)
      ? 'This in-app browser blocks the camera. Open the link in Safari or Chrome instead (menu, then "Open in browser").' : 'This browser does not support camera access.');
    return;
  }
  stopCamera(); say('Starting the camera… allow access if your phone asks.');
  const id = $('selCam').value;
  const tries = [
    id ? { audio: false, video: { deviceId: { exact: id }, width: { ideal: 1280 }, height: { ideal: 720 } } } : { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
    { audio: false, video: { facingMode: { ideal: 'environment' } } },
    { audio: false, video: true },                       // some phones reject any constraint at all
  ];
  let lastErr = null;
  for (const c of tries) {
    try { S.stream = await navigator.mediaDevices.getUserMedia(c); lastErr = null; break; } catch (e) { lastErr = e; if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; }
  }
  if (!S.stream) {
    const n = lastErr && lastErr.name;
    say(n === 'NotAllowedError' || n === 'SecurityError' ? 'Camera permission was blocked. On iPhone: Settings, Safari, Camera, Allow (or the aA button, Website Settings). On Android: tap the lock icon by the address, Permissions, Camera.'
      : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'No usable camera was found.' : n === 'NotReadableError' ? 'The camera is busy: close other apps or tabs that are using it, then try again.'
      : 'Could not open the camera: ' + (lastErr ? lastErr.message || n : 'unknown error'));
    return;
  }
  try {
    S.video.srcObject = S.stream;
    // iOS can leave play() pending forever; don't let that freeze the button
    await Promise.race([S.video.play(), new Promise((r) => setTimeout(r, 4000))]);
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const sel = $('selCam'); sel.innerHTML = '';
    devs.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `Camera ${i + 1}`; sel.appendChild(o); });
    const cur = S.stream.getVideoTracks()[0].getSettings().deviceId; if (cur) sel.value = cur;
    sel.classList.toggle('hide', devs.length < 2);
  } catch (e) { /* the picture still works without the device list */ }
  try { if ('wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen'); } catch (e) { /* ignore */ }
  say(''); S.nextGrab = 0; S.firstFrame = true;
  $('btnCam').textContent = 'Stop camera';
  try { setupZoom(); } catch (e) { /* zoom is optional */ }
  syncTap();
}
// ------------------------------------------------------------------------------------------ zoom and wide-angle lens
function setupZoom() {
  const tr = S.stream && S.stream.getVideoTracks()[0], rng = tr && hwZoomRange(tr);
  S.hwRange = rng; S.hwActive = false; S.zoom = 1;
  $('zoomRange').classList.toggle('hide', !rng);
  if (rng) { $('zoomRange').min = rng.min; $('zoomRange').max = Math.min(rng.max, 8); $('zoomRange').step = rng.step; $('zoomRange').value = Math.max(1, rng.min); }
  document.querySelectorAll('#zoomSeg button').forEach((b) => b.classList.toggle('on', b.dataset.z === '1'));
  $('zoomNote').textContent = rng ? `lens zoom ${rng.min.toFixed(1)}–${Math.min(rng.max, 8).toFixed(0)}×` : 'digital zoom (this camera has no lens zoom)';
}
async function applyZoom(z) {
  const tr = S.stream && S.stream.getVideoTracks()[0];
  if (S.hwRange && tr) {
    const v = Math.min(S.hwRange.max, Math.max(S.hwRange.min, z)); S.hwActive = true; S.zoom = 1;
    try { await setHwZoom(tr, v); $('zoomRange').value = v; $('zoomNote').textContent = `lens zoom ${v.toFixed(1)}×`; S.firstFrame = true; return; } catch (e) { S.hwActive = false; }
  }
  S.zoom = z; S.hwActive = false; $('zoomNote').textContent = z > 1 ? `digital ${z.toFixed(1)}× (crops the picture)` : 'digital zoom (this camera has no lens zoom)'; S.firstFrame = true;
}
async function wideMode() {
  const hint = $('wideHint'); hint.classList.remove('hide');
  let devs = []; try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch (e) { /* ignore */ }
  const uw = findUltraWide(devs);
  if (uw && $('selCam').value !== uw.deviceId) { $('selCam').value = uw.deviceId; await startCamera(); hint.textContent = 'Using the ultra-wide lens. Its picture is curved, so fisheye straightening is on: adjust the slider until the cushions look straight.'; }
  else if (S.hwRange && S.hwRange.min < 1) { await applyZoom(S.hwRange.min); hint.textContent = `Zoomed the lens out to ${S.hwRange.min.toFixed(1)}×. Fisheye straightening is on: adjust the slider until the cushions look straight.`; }
  else hint.textContent = 'No separate ultra-wide lens was found (iPhones only offer it in the Camera app). Fisheye straightening is on in case your lens is curved; otherwise mount the phone a little higher so the whole table fits at 1×.';
  $('fishRow').classList.remove('hide'); $('fishOn').checked = true; S.fish = { on: true, k: +$('fishK').value }; S.firstFrame = true;
}
function wireLens() {
  S.fish = { on: false, k: 0.3 };
  document.querySelectorAll('#zoomSeg button').forEach((b) => b.onclick = () => { document.querySelectorAll('#zoomSeg button').forEach((o) => o.classList.toggle('on', o === b)); applyZoom(+b.dataset.z); });
  $('zoomRange').oninput = () => applyZoom(+$('zoomRange').value);
  $('btnWide').onclick = wideMode;
  $('fishOn').onchange = () => { S.fish.on = $('fishOn').checked; S.fishOff = !S.fish.on; S.firstFrame = true; };
  wireSetup();
  if ($('btnCurveReset')) $('btnCurveReset').onclick = () => { if (S.curve) setCurveOn(true); };
  if ($('curveOn')) $('curveOn').onchange = () => { setCurveOn($('curveOn').checked); if ($('curveOn').checked) { S.fish.on = false; $('fishOn').checked = false; S.fishOff = true; } };
  $('fishK').oninput = () => { S.fish.k = +$('fishK').value; S.firstFrame = true; };
}

function syncTap() { const cv = $('raw').parentElement; cv.classList.toggle('tap', (S.mode === 'camera' && !S.stream) || (S.mode === 'video' && !S.videoLoaded)); }
function stopCamera() {
  if (S.stream) { S.stream.getTracks().forEach((t) => t.stop()); S.stream = null; }
  if (S.wake) { try { S.wake.release(); } catch (e) { /* ignore */ } S.wake = null; }
  S.video.srcObject = null; $('btnCam').textContent = 'Start camera'; syncTap();
}

function loadVideo(file) {
  if (!file) return;
  stopCamera();
  S.video.src = URL.createObjectURL(file); S.video.loop = true; S.video.muted = true; S.video.playbackRate = +$('selVidSpeed').value || 1; S.videoLoaded = true; S.stepAll = false; $('chkVidAll').checked = false; watchFrames(); S.autoStart = true; if (S.pipe) S.pipe.started = false; syncTap();
  S.video.play().then(() => { $('rawMsg').textContent = ''; S.firstFrame = true; });
}

/** Copy the current video frame into an ImageData at the chosen working width. */
/** Contrast option for pale cloth: white balls on light-blue or bright cloth barely differ from it. Darkening the mid-tones (a gamma curve
 *  fitted to the cloth's own brightness) pulls the cloth down while white stays white, so balls stand out from it. Off / Auto / Strong. */
function enhance(img) {
  const mode = $('selEnh') ? $('selEnh').value : 'off'; if (mode === 'off') { S.enhG = 1; return img; }
  const target = mode === 'strong' ? 0.42 : 0.6, e = S.enh || (S.enh = { n: 0, g: 1, lut: null });
  if (e.n++ % 20 === 0 || !e.lut) {
    const w = img.width, h = img.height, d = img.data, vs = [];
    for (let y = Math.floor(h * 0.3); y < h * 0.7; y += 4) for (let x = Math.floor(w * 0.3); x < w * 0.7; x += 4) { const i = (y * w + x) * 4; vs.push(Math.max(d[i], d[i + 1], d[i + 2])); }
    vs.sort((a, b) => a - b); const v = Math.min(0.98, Math.max(0.05, vs[vs.length >> 1] / 255));
    const g = v > target ? Math.min(3, Math.log(target) / Math.log(v)) : 1;
    e.g = e.lut ? e.g + (g - e.g) * 0.4 : g; e.lut = new Uint8ClampedArray(256); for (let k = 0; k < 256; k++) e.lut[k] = Math.round(255 * Math.pow(k / 255, e.g));
  }
  S.enhG = e.g;
  const d = img.data, lut = e.lut; for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  return img;
}

function grabVideo() {
  const v = S.video;
  if (!v.videoWidth || v.readyState < 2) return null;
  const w = Math.min(v.videoWidth, 960), h = Math.round(w * v.videoHeight / v.videoWidth);
  const c = S.capCanvas; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const x = S.capCtx;
  // digital zoom (only when the camera has no hardware zoom): crop the middle of the frame
  const z = S.hwActive ? 1 : Math.max(1, S.zoom || 1), sw = v.videoWidth / z, sh = v.videoHeight / z, sx = (v.videoWidth - sw) / 2, sy = (v.videoHeight - sh) / 2;
  if (S.flip) { x.save(); x.translate(w, h); x.rotate(Math.PI); x.drawImage(v, sx, sy, sw, sh, 0, 0, w, h); x.restore(); } else x.drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
  const img = x.getImageData(0, 0, w, h);
  S.srcImg = null;
  if (S.curve) {                       // this table's curved cushions (set by the user): straighten them, keep the original for the camera view
    const key = `${w}x${h}:${JSON.stringify(S.curve)}`; if (S.curveKey !== key) { S.curveMap = makeCurveMap(w, h, scaleEdges(S.curve, w, h)); S.curveKey = key; }
    S.srcImg = img; return enhance(undistort(img, S.curveMap));
  }
  if (S.fish && S.fish.on) {            // wide-angle lens: undo the barrel distortion so the cushions are straight again
    const key = `${w}x${h}@${S.fish.k}`; if (S.fishKey !== key) { S.fishMap = makeUndistortMap(w, h, S.fish.k); S.fishKey = key; }
    return enhance(undistort(img, S.fishMap));
  }
  return enhance(img);
}

/** S.curve is kept as fractions of the picture so it survives a size change; makeCurveMap wants pixels. */
function scaleEdges(e, w, h) { const f = (p) => [p[0] * w, p[1] * h]; return { c: e.c.map(f), m: e.m.map(f) }; }
function setCurveOn(on) {
  if (!on) { S.curve = null; S.curveKey = null; S.srcImg = null; S.firstFrame = true; return; }
  const q = S.pipe && S.pipe.vision.quad, w = (S.srcImg || S.img || {}).width, h = (S.srcImg || S.img || {}).height; if (!q || !w) return;
  const e = straightEdges(q); S.curve = { c: e.c.map((p) => [p[0] / w, p[1] / h]), m: e.m.map((p) => [p[0] / w, p[1] / h]) }; S.curveKey = null; S.firstFrame = true;
}

// ------------------------------------------------------------------------------------------ calibration
function autoDetect(fresh) {
  if (!S.img) return;
  if (S.pipe) S.pipe.vision.quadIsOuter = !!S.setup.outer;
  if (fresh === true) S.profQuad = null;       // the Auto-detect button always looks again
  if (S.mode !== 'sim' && !S.fish.on && !S.fishOff && !S.curve) {      // a curved-cushion picture (wide lens): measure the barrel distortion and straighten it, unless the user switched that off
    const lens = fitLensK(S.img);
    if (lens.ok) {
      lens.k = Math.min(0.2, +(lens.k * 0.6).toFixed(2));       // the straightest fit over-corrects (corners stretched, pockets pushed out of view): use a gentler 60%, capped
      S.fish = { on: true, k: lens.k }; S.fishKey = null; $('fishRow').classList.remove('hide'); $('fishOn').checked = true; $('fishK').value = lens.k;
      S.img = undistort(S.img, S.fishMap = makeUndistortMap(S.img.width, S.img.height, lens.k)); S.fishKey = `${S.img.width}x${S.img.height}@${lens.k}`;
      flash(`The cushions looked curved, so the picture was straightened automatically (lens strength ${lens.k.toFixed(2)}). Adjust the slider if they still look bent.`);
    }
  }
  if (S.profQuad && S.mode !== 'sim') {        // a saved table profile fixes the camera view: use it, and let the user nudge the corners as usual
    const w = S.img.width, h = S.img.height, cal0 = S.pipe.calibrate(S.img, S.profQuad.map(([x, y]) => [x * w, y * h]));
    if (cal0) { flash(`Using the saved view of “${profiles.active()}”. Press Auto-detect table to look again.`); S.pipe.started = false; return; }
  }
  const cal = S.pipe.calibrate(S.img);
  if (S.mode !== 'sim') {            // can't see the whole table at this zoom? point at the wide / fisheye option
    const q = cal && S.pipe.vision.quad, w = S.img.width, h = S.img.height, edge = q && q.some((p) => p[0] < w * 0.01 || p[0] > w * 0.99 || p[1] < h * 0.01 || p[1] > h * 0.99);
    if (!cal || edge || (cal.confidence != null && cal.confidence < 0.5)) { const hn = $('wideHint'); hn.classList.remove('hide'); if (!hn.textContent) hn.textContent = "Can't see the whole table? Tap Wide / fisheye to use the ultra-wide lens, or lower the Zoom to 1×."; }
  }
  if (!cal) {
    // default: a centred rectangle the user can drag into place
    const w = S.img.width, h = S.img.height;
    const quad = [[w * .12, h * .15], [w * .88, h * .15], [w * .88, h * .85], [w * .12, h * .85]];
    S.pipe.calibrate(S.img, quad);
    $('rawMsg').textContent = '';
    flash('Could not find the table automatically. Drag the four green corners onto the cushion noses.');
  } else flash(cal.confidence > 0.6 ? 'Table found. Nudge the corners if the edges look off.' : 'Table found, but the shape looks odd; check the corners.');
  if (S.curve) setCurveOn(true);          // a new table outline: the curved edges start straight again
  S.pipe.started = false;
}
let flashT = 0;
function flash(msg) { $('banner').textContent = msg; $('banner').className = 'banner hand'; flashT = performance.now() + 6000; }

function startTracking() {
  if (!S.img) return;
  if (!S.pipe.calibrated) autoDetect();
  const t = S.mode === 'sim' ? S.simT : S.video.currentTime || performance.now() / 1000;
  const r = S.pipe.start(S.img, t);
  S.logCount = -1;
  flash(`Tracking ${r.ids.length} balls. ${r.ids.length < 16 ? 'Balls not seen are treated as already potted.' : 'Full rack identified.'}`);
}

// ------------------------------------------------------------------------------------------ main loop
function frameSim(now) {
  const real = Math.min(100, now - S.last) * S.speed;
  S.acc += real;
  let steps = 0;
  while (S.acc >= DT * 1000 && steps < 4) {
    S.acc -= DT * 1000; steps++;
    S.sim.step(DT); S.simT += DT;
    S.img = S.cam.render();
    const t0 = performance.now();
    if (S.pipe.started) handle(S.pipe.process(S.img, S.simT));
    S.procMs = 0.9 * S.procMs + 0.1 * (performance.now() - t0);
    tick();
  }
  if (S.acc > 400) S.acc = 0;
}

/** Ask the browser to tell us about every frame it shows, with the frame's own time: then each frame of the file is read once, at any playback speed. */
function watchFrames() {
  const v = S.video;
  if (S.rvfc || !v.requestVideoFrameCallback) return;
  S.rvfc = true;
  const cb = (_now, md) => {
    S.vfNew = true; S.vfT = md.mediaTime;
    if (S.vfLast != null) { const d = md.mediaTime - S.vfLast; if (d > 0.002 && d < 0.5) S.vfDt = S.vfDt ? 0.8 * S.vfDt + 0.2 * d : d; }
    S.vfLast = md.mediaTime; v.requestVideoFrameCallback(cb);
  };
  v.requestVideoFrameCallback(cb);
}

function frameVideo(now) {
  const v = S.video;
  if (S.mode === 'camera' && !S.stream) return;
  const byFrame = S.mode === 'video' && S.rvfc;      // a video file is read frame by frame, as the browser shows them
  if (S.mode === 'video' && v.paused && !S.firstFrame && !(byFrame && S.vfNew)) return;
  if (byFrame) { if (!S.vfNew && !S.firstFrame) return; } else if (now < S.nextGrab) return;
  const img = grabVideo(); if (!img) return;
  S.vfNew = false;
  const first = S.firstFrame; S.firstFrame = false;
  if (!S.img || S.img.width !== img.width || S.img.height !== img.height) { S.img = img; autoDetect(); } else S.img = img;
  S.nextGrab = now + (S.procMs > 28 ? S.procMs * 1.1 : 30);
  const t = S.mode === 'video' ? (byFrame && S.vfT != null ? S.vfT : v.currentTime) / (+$('selVidSlo').value || 1) : now / 1000;
  const t0 = performance.now();
  if (S.pipe.started) {
    if (S.mode === 'video' && S.pipe.tracker.t !== null && t < S.pipe.tracker.t - 0.3) { S.pipe.start(img, t); flash('Video looped: tracking restarted.'); }
    else handle(S.pipe.process(img, t));
  }
  S.procMs = 0.9 * S.procMs + 0.1 * (performance.now() - t0);
  if (first && !S.pipe.calibrated) autoDetect();
  // a freshly loaded video starts tracking by itself, but only once the table is found and the balls are set out and still with no hand
  // or cue in view; starting on a scene in motion misnames balls (wrong cue ball) and leaves phantoms
  if (S.autoStart && S.mode === 'video' && !S.pipe.started) {
    S.autoN = (S.autoN || 0) + 1;
    if (S.pipe.calibrated && S.autoN % 6 === 0) {
      const pr = S.pipe.probeStart(S.img);
      S.autoOk = pr.n >= 5 && pr.hands === 0 && pr.still ? (S.autoOk || 0) + 1 : 0;
      if (S.autoOk >= 4) { S.autoStart = false; S.autoN = 0; S.autoOk = 0; startTracking(); }
    }
  } else if (S.pipe.started || S.mode !== 'video') { S.autoStart = false; S.autoN = 0; S.autoOk = 0; }
  if (S.stepAll && S.mode === 'video') {       // "Every frame": go on to the next frame as soon as this one is done
    const dt = S.vfDt || 1 / 30;
    if (v.currentTime + dt >= v.duration - 0.01) { S.stepAll = false; $('chkVidAll').checked = false; flash('Reached the end of the video.'); }
    else v.currentTime += dt;
  }
  tick();
}

function handle(out) {
  const now = performance.now();
  calAutoRefine(); if (S.cal && (S.calTick = (S.calTick || 0)) >= 0 && now - (S.calUi || 0) > 400) { S.calUi = now; calRollStatus(); }
  for (const e of out.events || []) { if (e.type === 'shotStart') { S.shotT0 = now; S.shotT1 = null; } if (e.type === 'shotEnd') S.shotT1 = now; if (e.type === 'pot' && S.fun) S.fun.pot(e); }
  if (out.results.length) S.clipCaption = out.results[out.results.length - 1].res.message;
  if (out.results.length) renderGame(true);
}

function tick() { S.fpsN++; applySetup(); }

// ------------------------------------------------------------------------------------------ camera & detection setup (per table, saved in the profile)
S.setup = { rest: 0, sway: true, learn: true, outer: false };
function applySetup() {
  const p = S.pipe; if (!p) return;
  p.vision.quadIsOuter = !!S.setup.outer;
  p.lrnSeed = S.setup.learn && S.setup.lrn ? S.setup.lrn : null;
  if (p.started && !p.lrn && p.lrnSeed && !p.lrnFresh) p.lrn = p.lrnSeed;
  p.restManual = S.setup.rest > 0 ? S.setup.rest : 0; p.noSway = !S.setup.sway; p.noLearn = !S.setup.learn;
  if (p.lrn && p.lrnFresh) S.setup.lrn = { R: p.lrn.R.map((v) => +v.toFixed(1)), Y: p.lrn.Y.map((v) => +v.toFixed(1)), K: p.lrn.K.map((v) => +v.toFixed(1)) };
  const now = performance.now(); if (now < (S.setupNoteT || 0)) return; S.setupNoteT = now + 700;
  const n = $('setupNote'), rv = $('restVal'); if (!n) return;
  rv.textContent = S.setup.rest > 0 ? `×${S.setup.rest.toFixed(1)}` : p.restAuto ? `auto ×${p.restAuto}` : 'auto (not measured yet)';
  const bits = [];
  if (p.restAuto) bits.push(`camera jitter measured: rest threshold ×${p.restAuto}${p.swayMag ? `, sway removed ${(p.swayMag * 1000).toFixed(1)} mm` : ''}`);
  if (p.lrn && p.lrnFresh) bits.push(`colours learned from the rack (${p.lrn.R[2]} red, ${p.lrn.Y[2]} yellow)`);
  else if (p.lrn) bits.push('colours: using the ones saved with this table (they update when the rack is read)');
  else if (S.setup.learn && p.started) bits.push('colours: using the fixed rules (the rack was not seen clearly enough to learn)');
  n.textContent = bits.join(' · ');
}
function setupToUi() {
  $('selRest').value = S.setup.rest > 0 ? 'manual' : 'auto'; $('rngRest').disabled = !(S.setup.rest > 0); if (S.setup.rest > 0) $('rngRest').value = S.setup.rest;
  $('chkOuter').checked = !!S.setup.outer; $('chkSway').checked = !!S.setup.sway; $('selLearn').value = S.setup.learn ? 'auto' : 'off';
}
function wireSetup() {
  const rest = () => { if ($('selRest').value === 'manual') { $('rngRest').disabled = false; S.setup.rest = +$('rngRest').value; } else { $('rngRest').disabled = true; S.setup.rest = 0; } S.setupNoteT = 0; };
  $('selRest').onchange = rest; $('rngRest').oninput = rest;
  $('chkSway').onchange = () => { S.setup.sway = $('chkSway').checked; };
  $('chkOuter').onchange = () => {                       // the playing edge moves, so the table is re-measured and tracking must be started again
    S.setup.outer = $('chkOuter').checked; if (!S.pipe) return; S.pipe.vision.quadIsOuter = S.setup.outer;
    if (S.img && S.pipe.vision.quad) { S.pipe.calibrate(S.img, S.pipe.vision.quad); S.pipe.started = false; flash(S.setup.outer ? 'The outline now counts as the outside of the cushions. Press Start / re-rack again.' : 'The outline now counts as the playing edge. Press Start / re-rack again.'); }
  };
  $('selLearn').onchange = () => { S.setup.learn = $('selLearn').value === 'auto'; if (!S.setup.learn && S.pipe) S.pipe.lrn = null; };
  $('btnRelearn').onclick = () => { const ok = S.pipe && S.pipe.relearn(); flash(ok ? 'Colours learned again from the rack.' : 'Needs the racked balls: set the rack, press Start / re-rack, wait a few seconds, then try again.'); S.setupNoteT = 0; };
  setupToUi();
}

function loop(now) {
  requestAnimationFrame(loop);
  if (!S.paused) {
    if (S.mode === 'sim' && S.sim) frameSim(now);
    else if (S.mode !== 'sim') frameVideo(now);
  }
  S.last = now;
  draw();
  CLIP.tick(now);
  if (S.pipe && S.pipe.started) BUG.tick(now, S.img, bugSnap);
  if (now - S.fpsT > 1000) { S.fps = S.fpsN * 1000 / (now - S.fpsT); S.fpsN = 0; S.fpsT = now; }
  if (++S.uiTick % 6 === 0) updateUI(now);
}

// ------------------------------------------------------------------------------------------ drawing
function toTop(x, y) { const s = scaleTop(); return [MARGIN + x * s, MARGIN + y * s]; }
function fromTop(px, py) { const s = scaleTop(); return [(px - MARGIN) / s, (py - MARGIN) / s]; }

function draw() {
  drawRaw();
  drawTop();
}

/** Drag handles on the curved view: the four corners, then the middle of each curved edge (top, right, bottom, left), in picture pixels. */
function curveHandles() {
  const q = S.pipe.vision.quad, w = (S.srcImg || S.img).width, h = (S.srcImg || S.img).height; if (!S.curve) return q.map((p) => p.slice());
  const E = scaleEdges(S.curve, w, h), ends = [[0, 1], [1, 2], [3, 2], [0, 3]];
  return [...E.c, ...ends.map(([a, b], i) => [(E.c[a][0] + 2 * E.m[i][0] + E.c[b][0]) / 4, (E.c[a][1] + 2 * E.m[i][1] + E.c[b][1]) / 4])];
}
function drawRaw() {
  if (!S.img) return;
  const img = S.img;
  if (raw.width !== img.width || raw.height !== img.height) { raw.width = img.width; raw.height = img.height; }
  rctx.putImageData(S.srcImg || img, 0, 0);
  const q = S.pipe.vision.quad; if (!q) return;
  const k = img.width / 960;
  rctx.lineWidth = 2 * k; rctx.strokeStyle = '#4ed699'; rctx.beginPath();
  const E = S.curve && scaleEdges(S.curve, img.width, img.height);
  if (E) { rctx.moveTo(...E.c[0]); const ord = [[0, 1, 0], [1, 2, 1], [2, 3, 2], [3, 0, 3]]; for (const [a, b, ei] of ord) rctx.quadraticCurveTo(E.m[ei][0], E.m[ei][1], E.c[b][0], E.c[b][1]); }
  else q.forEach((p, i) => (i ? rctx.lineTo(p[0], p[1]) : rctx.moveTo(p[0], p[1])));
  rctx.closePath(); rctx.stroke();
  if (E) curveHandles().forEach((h, i) => { if (i < 4) return; rctx.beginPath(); rctx.rect(h[0] - 7 * k, h[1] - 7 * k, 14 * k, 14 * k); rctx.fillStyle = i === S.drag ? '#fff' : 'rgba(255,211,107,.9)'; rctx.fill(); rctx.strokeStyle = '#04140c'; rctx.stroke(); });
  const pq = S.pipe.vision.playQuad;
  if (pq && $('ovCush') && $('ovCush').checked) {      // the playing edge (where the cushion meets the cloth), inside the outline when the outline includes the cushion
    const pt = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], map = (x) => { if (!E) return x; const uv = quadUV(E.c, x[0], x[1]); return uv ? coons(E, uv[0], uv[1]) : x; };
    rctx.beginPath(); rctx.strokeStyle = 'rgba(255,211,107,.95)'; rctx.lineWidth = 2.5 * k; rctx.setLineDash([]);
    let first = true; for (let e = 0; e < 4; e++) for (let n = 0; n <= 24; n++) { const x = map(pt(pq[e], pq[(e + 1) % 4], n / 24)); first ? rctx.moveTo(x[0], x[1]) : rctx.lineTo(x[0], x[1]); first = false; }
    rctx.closePath(); rctx.stroke();
  }
  q.forEach((p, i) => { rctx.beginPath(); rctx.arc(p[0], p[1], 8 * k, 0, 7); rctx.fillStyle = i === S.drag ? '#fff' : 'rgba(78,214,153,.85)'; rctx.fill(); rctx.strokeStyle = '#04140c'; rctx.stroke(); });
  const pr = S.pred;
  if (pr && S.pipe.aimInfo) {
    const cue = S.pipe.tracker.tracks[0], v = S.pipe.vision, a = pr.angle, end = pr.res.main.ghost || [cue.x + Math.cos(a) * 1.2, cue.y + Math.sin(a) * 1.2];
    const p0 = v.tableToImg(cue.x, cue.y), p1 = v.tableToImg(end[0], end[1]);
    rctx.strokeStyle = '#ffd36b'; rctx.lineWidth = 2.5 * k; rctx.setLineDash([8 * k, 6 * k]); rctx.beginPath(); rctx.moveTo(p0[0], p0[1]); rctx.lineTo(p1[0], p1[1]); rctx.stroke(); rctx.setLineDash([]);
  }
  // pockets-line hint: draw the playing-area diagonals faintly
  rctx.strokeStyle = 'rgba(78,214,153,.25)'; rctx.lineWidth = 1 * k; rctx.beginPath(); rctx.moveTo(q[0][0], q[0][1]); rctx.lineTo(q[2][0], q[2][1]); rctx.moveTo(q[1][0], q[1][1]); rctx.lineTo(q[3][0], q[3][1]); rctx.stroke();
}

function ballDisc(c, x, y, r, id, alpha = 1) {
  const def = BALLS[id]; c.save(); c.globalAlpha = alpha;
  c.beginPath(); c.arc(x, y, r, 0, 7); c.clip();
  if (def.type === 'stripe' && !def.plain) { c.fillStyle = '#f2efe6'; c.fillRect(x - r, y - r, 2 * r, 2 * r); c.fillStyle = ballCss(id); c.fillRect(x - r, y - r * 0.52, 2 * r, r * 1.04); }
  else { c.fillStyle = ballCss(id); c.fillRect(x - r, y - r, 2 * r, 2 * r); }
  const g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
  g.addColorStop(0, 'rgba(255,255,255,.45)'); g.addColorStop(0.35, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,.38)');
  c.fillStyle = g; c.fillRect(x - r, y - r, 2 * r, 2 * r);
  c.restore();
  if (id > 0) {
    c.save(); c.globalAlpha = alpha; c.fillStyle = '#fff'; c.beginPath(); c.arc(x, y, r * 0.5, 0, 7); c.fill();
    c.fillStyle = '#111'; c.font = `bold ${Math.round(r * 0.62)}px system-ui,sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(id), x, y + r * 0.04); c.restore();
  }
}

const POCKET_NAMES = ['top-left', 'top-middle', 'top-right', 'bottom-left', 'bottom-middle', 'bottom-right'];
const angDiff = (a, b) => Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);

/** Prediction for the current stick direction, recomputed only when the aim, the balls or the power change. */
function getPrediction(now) {
  const pipe = S.pipe, ai = pipe.aimInfo, cue = pipe.tracker.tracks[0];
  if (!$('chkAim').checked || !ai || cue.status !== 'active' || cue.missing > 0 || pipe.tracker.shot) { S.pred = null; return null; }
  const speed = +$('selPower').value;
  // the aim angle is re-estimated from the picture every frame and twitches by a degree or two: follow it smoothly (a real re-aim, a jump of ~20 degrees that persists, is followed after half a second)
  let sm = S.aimSm;
  if (!sm || now - sm.t > 1500) sm = S.aimSm = { angle: ai.angle, t: now, jumpT: 0 };
  else {
    let d = ai.angle - sm.angle; d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > 0.35) { sm.jumpT = sm.jumpT || now; if (now - sm.jumpT > 500) { sm.angle = ai.angle; sm.jumpT = 0; } } else { sm.jumpT = 0; sm.angle += d * 0.15; }
    sm.t = now;
  }
  const aimAng = sm.angle;
  const sig = pipe.tracker.tracks.map((t) => (t.status === 'active' ? `${(t.x * 500) | 0},${(t.y * 500) | 0}` : 'x')).join('|');
  const p = S.pred;
  if (p && p.sig === sig && p.speed === speed && (angDiff(p.angle, aimAng) < 0.003 || now - p.t < 150)) return p;
  const { L, W } = tableDims();
  const res = predictAim(L, W, pipe.tracker.tracks, aimAng, speed);
  S.pred = { angle: aimAng, sig, speed, t: now, res, conf: ai.conf };
  return S.pred;
}

/** The detected cue stick, drawn in the twin: tip just behind the cue ball, running back along the detected line. */
function drawCueStick(c, r) {
  const pipe = S.pipe, ai = pipe.aimInfo, cue0 = pipe.tracker.tracks[0], now = performance.now(), ps = S.stick;
  const live = ai && $('chkAim').checked && !S.drillSetup && cue0.status === 'active' && cue0.missing === 0 && !pipe.tracker.shot;
  if (live) {
    // smooth the pose so it glides rather than twitches: a reading far from the shown angle must persist before it is followed
    const gapNew = Math.min(0.4, Math.max(0.012, ai.tip || 0.02));
    if (!ps || now - ps.seen > 1500) S.stick = { angle: ai.angle, gap: gapNew, seen: now, alpha: 0, bx: cue0.x, by: cue0.y };
    else {
      let d = ai.angle - ps.angle; d = Math.atan2(Math.sin(d), Math.cos(d));
      if (Math.abs(d) > 0.35) { ps.jumpT = ps.jumpT || now; if (now - ps.jumpT > 500) { ps.angle = ai.angle; ps.jumpT = 0; } }
      else { ps.jumpT = 0; ps.angle += d * 0.2; }
      ps.gap += (gapNew - ps.gap) * 0.25; ps.seen = now; ps.bx = cue0.x; ps.by = cue0.y;
    }
    S.stick.alpha = Math.min(1, S.stick.alpha + 0.12); S.stick.fade = now;
  }
  const st = S.stick;
  if (!st) return;
  if (!live) { st.alpha = Math.max(0, st.alpha - (now - (st.fade || now)) / 450); st.fade = now; }       // after the strike it stays put and fades out
  if (st.alpha <= 0.01) return;
  const gap = st.gap, len = 0.75, ca = Math.cos(st.angle), sa = Math.sin(st.angle), conf = ai ? ai.conf : 40;
  const cue = { x: st.bx, y: st.by };
  const [x0, y0] = toTop(cue.x - ca * gap, cue.y - sa * gap), [x1, y1] = toTop(cue.x - ca * (gap + len), cue.y - sa * (gap + len));
  const nx = -(y1 - y0), ny = x1 - x0, nl = Math.hypot(nx, ny) || 1, wt = r * 0.32, wb = r * 0.62;
  c.save(); c.lineCap = 'round';
  c.globalAlpha = st.alpha * (0.6 + 0.4 * Math.min(1, conf / 40 || 0.6));
  c.fillStyle = '#d9b27a'; c.strokeStyle = 'rgba(0,0,0,.55)'; c.lineWidth = 1.2;
  c.beginPath(); c.moveTo(x0 + nx / nl * wt, y0 + ny / nl * wt); c.lineTo(x1 + nx / nl * wb, y1 + ny / nl * wb); c.lineTo(x1 - nx / nl * wb, y1 - ny / nl * wb); c.lineTo(x0 - nx / nl * wt, y0 - ny / nl * wt); c.closePath(); c.fill(); c.stroke();
  c.fillStyle = '#5aa0d8'; const tx = x0 + (x1 - x0) * 0.025, ty = y0 + (y1 - y0) * 0.025;     // blue chalked tip
  c.beginPath(); c.arc(x0, y0, wt * 1.05, 0, 7); c.fill();
  c.strokeStyle = 'rgba(0,0,0,.35)'; c.lineWidth = wb * 0.5; c.beginPath(); c.moveTo(x0 + (x1 - x0) * 0.78, y0 + (y1 - y0) * 0.78); c.lineTo(x1, y1); c.stroke();   // dark butt
  c.restore();
}

function drawPrediction(c, pred, s, r) {
  const { main, lo, hi } = pred.res;
  const line = (pts, style, w, dash) => { if (!pts || pts.length < 2) return; c.strokeStyle = style; c.lineWidth = w; c.setLineDash(dash || []); strokeSmooth(c, pts, 0.004); c.setLineDash([]); };
  c.save(); c.lineJoin = 'round'; c.lineCap = 'round';
  const swath = (pts, style) => { c.save(); c.globalAlpha = 0.3; line(pts, style, 2 * r); c.restore(); };       // the path as wide as the ball: where its edges will run
  // uncertainty cone: the cue ball's path up to contact and the first object ball's path, at +/- the aim error
  for (const v of [lo, hi]) {
    if (v.paths[0]) line(v.paths[0].slice(0, v.firstT !== null ? Math.max(2, Math.round(v.firstT * 30) + 1) : 40), 'rgba(255,255,255,.22)', 2);
    if (v.firstContact !== null && v.paths[v.firstContact]) line(v.paths[v.firstContact].slice(0, 45), 'rgba(255,255,255,.2)', 2);
  }
  // other balls knocked about
  for (const id in main.paths) { if (+id === 0 || +id === main.firstContact) continue; line(main.paths[id], 'rgba(255,255,255,.45)', 2, [3, 5]); }
  // object ball and cue ball
  if (main.firstContact !== null) { const col = ballCss(main.firstContact) === 'rgb(20,20,22)' ? '#888' : ballCss(main.firstContact); swath(main.paths[main.firstContact], col); line(main.paths[main.firstContact], col, 2); }
  swath(main.paths[0], '#ffffff'); line(main.paths[0], 'rgba(255,255,255,.9)', 2, [9, 6]);
  // where every ball that moves is predicted to stop
  for (const id in main.paths) {
    const pts = main.paths[id]; if (+id === 0 || pts.length < 3) continue;
    const e = pts[pts.length - 1], [ex, ey] = toTop(e[0], e[1]);
    c.strokeStyle = +id === main.firstContact ? 'rgba(255,255,255,.85)' : 'rgba(255,255,255,.5)'; c.lineWidth = 2; c.setLineDash([3, 3]); c.beginPath(); c.arc(ex, ey, r, 0, 7); c.stroke(); c.setLineDash([]);
    c.fillStyle = 'rgba(255,255,255,.75)'; c.font = `bold ${Math.round(r * 0.9)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(id, ex, ey);
  }
  // ghost ball where the cue ball meets the object ball
  if (main.ghost) { const [gx, gy] = toTop(main.ghost[0], main.ghost[1]); c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(gx, gy, r, 0, 7); c.stroke(); c.fillStyle = 'rgba(255,255,255,.18)'; c.fill(); }
  // pots
  for (const e of main.events) if (e.type === 'pot' && e.id !== 0) {
    const pk = [[0, 0], [tableDims().L / 2, 0], [tableDims().L, 0], [0, tableDims().W], [tableDims().L / 2, tableDims().W], [tableDims().L, tableDims().W]][e.pocket];
    const [px, py] = toTop(pk[0], pk[1]); c.strokeStyle = '#7dffb2'; c.lineWidth = 4; c.beginPath(); c.arc(px, py, 0.1 * s, 0, 7); c.stroke();
  }
  if (main.cueEnd) { const [ex, ey] = toTop(main.cueEnd[0], main.cueEnd[1]); c.strokeStyle = 'rgba(255,255,255,.8)'; c.lineWidth = 2; c.setLineDash([3, 3]); c.beginPath(); c.arc(ex, ey, r, 0, 7); c.stroke(); c.setLineDash([]); }
  else if (main.events.some((e) => e.type === 'pot' && e.id === 0)) { c.fillStyle = '#ff8a80'; c.font = 'bold 22px system-ui'; c.fillText('scratch', MARGIN + 12, MARGIN + 54); }
  c.restore();
  // caption
  const pots = main.events.filter((e) => e.type === 'pot' && e.id !== 0);
  const txt = main.firstContact === null ? 'Aim assist: no ball in the line of aim' : `Aim assist: hits ${main.firstContact}${pots.length ? ` · likely pots ${pots.map((e) => e.id).join(', ')} (${POCKET_NAMES[pots[0].pocket]})` : ' · no pot'}`;
  c.fillStyle = 'rgba(0,0,0,.6)'; c.fillRect(MARGIN + 6, MARGIN + 6, c.measureText(txt).width + 24, 30);
  c.fillStyle = '#e4efe8'; c.font = '600 17px system-ui'; c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillText(txt, MARGIN + 18, MARGIN + 21);
}

// ------------------------------------------------------------------------------------------ drill mode
const POCKET_XY = (k) => { const { L, W } = tableDims(); return [[0, 0], [L / 2, 0], [L, 0], [0, W], [L / 2, W], [L, W]][k]; };
function drillMsg() {
  const st = S.drillSetup;
  $('drillHint').textContent = !st ? 'Pick a ball, a pocket, and where the cue ball should end up. Each shot is scored for the pot and the position, and the results build up by cut angle and distance.'
    : st.step === 1 ? 'Step 1 of 3: click the ball you want to pot.' : st.step === 2 ? `Step 2 of 3: click the pocket for ball ${st.ball}.` : 'Step 3 of 3: click where the cue ball should stop, or press “No position zone”.';
  $('drillSkip').hidden = !st || st.step !== 3;
  $('drillSet').textContent = S.pipe && S.pipe.drill ? 'Change' : 'Set up';
}
function drillClick(x, y) {
  const st = S.drillSetup, tr = S.pipe.tracker;
  if (st.step === 1) {
    let best = null; for (const t of tr.tracks) if (t.id > 0 && t.status === 'active') { const d = Math.hypot(t.x - x, t.y - y); if (!best || d < best.d) best = { d, id: t.id }; }
    if (best && best.d < 0.12) { st.ball = best.id; st.step = 2; }
  } else if (st.step === 2) {
    let bk = 0, bd = 1e9; for (let k = 0; k < 6; k++) { const [px, py] = POCKET_XY(k), d = Math.hypot(px - x, py - y); if (d < bd) { bd = d; bk = k; } }
    st.pocket = bk; st.step = 3;
  } else if (st.step === 3) finishDrill({ x, y, r: +$('drillR').value });
  drillMsg();
}
function finishDrill(zone) {
  const st = S.drillSetup; S.drillSetup = null;
  const d = S.pipe.setDrill({ ball: st.ball, pocket: st.pocket, zone });
  if (!d) { flash('That ball is not on the table right now'); drillMsg(); return; }
  $('chkPractice').checked = true; S.pipe.mode = 'practice';
  if (S.sim) { S.sim.drillTarget = { ball: st.ball, pocket: st.pocket }; S.sim.drillHome = { cue: d.home.cue.slice(), ball: d.home.ball.slice() }; S.sim.isBreak = false; }
  S.profDirty = true; drillMsg(); renderDrill();
}
function drawDrill(c, r) {
  const d = S.pipe.drill, st = S.drillSetup;
  c.save(); c.lineCap = 'round';
  if (st && st.ball != null) { const t = S.pipe.tracker.tracks[st.ball], [x, y] = toTop(t.x, t.y); c.strokeStyle = '#ffd36b'; c.lineWidth = 3; c.beginPath(); c.arc(x, y, r * 1.5, 0, 7); c.stroke(); }
  if (st && st.pocket != null) { const [px, py] = toTop(...POCKET_XY(st.pocket)); c.strokeStyle = '#ffd36b'; c.lineWidth = 4; c.beginPath(); c.arc(px, py, r * 2.6, 0, 7); c.stroke(); }
  if (d) {
    const [bx, by] = toTop(...d.setup.ball), [px, py] = toTop(...POCKET_XY(d.pocket)), [cx, cy] = toTop(...d.setup.cue);
    c.strokeStyle = 'rgba(255,211,107,.85)'; c.lineWidth = 2.5; c.setLineDash([8, 6]); c.beginPath(); c.moveTo(bx, by); c.lineTo(px, py); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.35)'; c.beginPath(); c.moveTo(cx, cy); c.lineTo(bx, by); c.stroke(); c.setLineDash([]);
    c.strokeStyle = '#ffd36b'; c.lineWidth = 4; c.beginPath(); c.arc(px, py, r * 2.6, 0, 7); c.stroke();
    if (d.zone) {
      const [zx, zy] = toTop(d.zone.x, d.zone.y), zr = d.zone.r * scaleTop();
      c.strokeStyle = '#7dffb2'; c.fillStyle = 'rgba(125,255,178,.12)'; c.lineWidth = 3; c.setLineDash([10, 6]); c.beginPath(); c.arc(zx, zy, zr, 0, 7); c.fill(); c.stroke(); c.setLineDash([]);
      c.fillStyle = '#7dffb2'; c.font = '600 14px system-ui'; c.textAlign = 'center'; c.fillText('cue ball stops here', zx, zy - zr - 8);
    }
    // where the balls started, if someone has to put them back
    for (const [id, pos] of [[0, d.home.cue], [d.ball, d.home.ball]]) {
      const t = S.pipe.tracker.tracks[id]; if (t.status === 'active' && Math.hypot(t.x - pos[0], t.y - pos[1]) < 0.012) continue;
      const [x, y] = toTop(pos[0], pos[1]); c.strokeStyle = '#ffb347'; c.fillStyle = 'rgba(255,179,71,.15)'; c.lineWidth = 2.5; c.setLineDash([5, 4]); c.beginPath(); c.arc(x, y, r * 1.15, 0, 7); c.fill(); c.stroke(); c.setLineDash([]);
      c.fillStyle = '#ffb347'; c.font = `bold ${Math.round(r * 0.95)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(ballLabel(id), x, y);
    }
  }
  c.restore();
}
const potPct = (m, n) => (n ? `${m}/${n} · ${Math.round(100 * m / n)}%` : '–');
function renderDrill() {
  const d = S.pipe.drill, rows = [];
  if (d) {
    rows.push(['Drill', `ball ${d.ball} → ${POCKET_NAMES[d.pocket]} pocket`]);
    rows.push(['Potted', potPct(d.made, d.attempts)]);
    if (d.zone) { rows.push(['Position', potPct(d.zoneHits, d.attempts)]); }
    rows.push(['Pot + position', potPct(d.both, d.attempts)], ['Current streak', d.streak]);
    if (d.last) rows.push(['Last attempt', `${d.last.potted ? 'potted' : 'missed'}${d.last.inZone === null ? '' : d.last.inZone ? ', in the zone' : ', outside the zone'}`, d.last.potted && d.last.inZone !== false ? 'good' : 'badv']);
  }
  kv($('drillStats'), rows);
  const b = PROF.drillBuckets($('nm0').value.trim());
  kv($('drillBuckets'), b.n ? [['All-time pot rate', `${b.n} drill shots`], ...b.cut.filter((x) => x.n).map((x) => [x.label, potPct(x.made, x.n)]), ...b.dist.filter((x) => x.n).map((x) => [x.label, potPct(x.made, x.n)])] : []);
}
function wireDrill() {
  $('drillSet').onclick = () => { if (!S.pipe.started) { flash('Press Start first'); return; } S.drillSetup = { step: 1 }; drillMsg(); };
  $('drillSkip').onclick = () => { if (S.drillSetup && S.drillSetup.step === 3) finishDrill(null); };
  $('drillClear').onclick = () => { S.drillSetup = null; S.pipe.setDrill(null); if (S.sim) { S.sim.drillTarget = null; S.sim.drillHome = null; } drillMsg(); renderDrill(); };
  drillMsg();
}

/** Smooth a ball's path for drawing. Detections wobble by a few millimetres, so the raw trail zigzags. Drop the wobble (Douglas-Peucker, a few mm),
 *  keep real bounces and collisions as sharp corners (a turn of more than ~35 degrees), and round everything between them with quadratic curves. */
function smoothPts(pts, eps = 0.006) {
  const P = []; for (const p of pts) { const q = P[P.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.002) P.push([p[0], p[1]]); }
  if (P.length < 3) return P;
  const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1;
  const stack = [[0, P.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1; const dx = P[b][0] - P[a][0], dy = P[b][1] - P[a][1], L = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((P[i][0] - P[a][0]) * dy - (P[i][1] - P[a][1]) * dx) / L; if (d > md) { md = d; mi = i; } }
    if (md > eps && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return P.filter((_, i) => keep[i]);
}
function strokeSmooth(c, pts, eps) {
  const P = smoothPts(pts, eps); if (P.length < 2) return;
  const Q = P.map((p) => toTop(p[0], p[1])); c.beginPath(); c.moveTo(Q[0][0], Q[0][1]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  for (let i = 1; i < Q.length - 1; i++) {
    const a = Q[i - 1], b = Q[i], d = Q[i + 1], u = [b[0] - a[0], b[1] - a[1]], v = [d[0] - b[0], d[1] - b[1]], lu = Math.hypot(...u) || 1, lv = Math.hypot(...v) || 1;
    const turn = Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv))));
    if (turn > 0.6) c.lineTo(b[0], b[1]);                                   // a real bounce or collision: keep the corner
    else { const m1 = mid(a, b), m2 = mid(b, d); c.lineTo(m1[0], m1[1]); c.quadraticCurveTo(b[0], b[1], m2[0], m2[1]); }
  }
  c.lineTo(Q[Q.length - 1][0], Q[Q.length - 1][1]); c.stroke();
}

function drawTop() {
  const { L, W } = tableDims(), s = scaleTop(), th = Math.round(W * s), c = tctx;
  const pipe = S.pipe, tr = pipe.tracker, r = BALL_R * s;
  c.clearRect(0, 0, top.width, top.height);
  // rails
  const TC = S.tc || (S.tc = THEME.apply(THEME.current(), false));
  c.fillStyle = TC.rail; c.beginPath(); c.roundRect(0, 0, top.width, top.height, 22); c.fill();
  if (S.view === 'twin') {
    const g = c.createRadialGradient(top.width / 2, top.height / 2, 60, top.width / 2, top.height / 2, top.width * 0.6);
    const hu = (performance.now() / 40) % 360; if (S.fun && S.fun.party) { g.addColorStop(0, `hsl(${hu} 70% 38%)`); g.addColorStop(1, `hsl(${(hu + 70) % 360} 75% 26%)`); } else { g.addColorStop(0, TC.feltA); g.addColorStop(1, TC.feltB); }
    c.fillStyle = g; c.fillRect(MARGIN, MARGIN, TW, th);
  } else if (S.view === 'cam' && pipe.calibrated) {
    const v = pipe.vision, wc = S.warpCanvas; if (wc.width !== v.ww || wc.height !== v.wh) { wc.width = v.ww; wc.height = v.wh; }
    wc.getContext('2d').putImageData(new ImageData(v.data, v.ww, v.wh), 0, 0); c.drawImage(wc, MARGIN, MARGIN, TW, th);
  } else if (S.view === 'mask' && pipe.calibrated) {
    const v = pipe.vision, mc = S.maskCanvas; if (mc.width !== v.ww || mc.height !== v.wh) { mc.width = v.ww; mc.height = v.wh; }
    const id = new ImageData(v.ww, v.wh), f = v.fg2;
    for (let i = 0; i < f.length; i++) { const o = i * 4; id.data[o] = f[i] ? 230 : 8; id.data[o + 1] = f[i] ? 240 : 14; id.data[o + 2] = f[i] ? 230 : 10; id.data[o + 3] = 255; }
    mc.getContext('2d').putImageData(id, 0, 0); c.drawImage(mc, MARGIN, MARGIN, TW, th);
  } else { c.fillStyle = TC.feltB; c.fillRect(MARGIN, MARGIN, TW, th); }
  // pockets
  c.fillStyle = '#050505';
  // same geometry as the camera render: corner cups sit just outside the corner, side cups are set back into the rail so they only bite ~4 cm in
  for (const [x, y, rad] of [[-0.015, -0.015, 0.072], [L + 0.015, -0.015, 0.072], [-0.015, W + 0.015, 0.072], [L + 0.015, W + 0.015, 0.072], [L / 2, -0.03, 0.07], [L / 2, W + 0.03, 0.07]]) { const [px, py] = toTop(x, y); c.beginPath(); c.arc(px, py, rad * s, 0, 7); c.fill(); }
  c.strokeStyle = 'rgba(255,255,255,.18)'; c.lineWidth = 2; c.strokeRect(MARGIN, MARGIN, TW, th);
  if ($('ovCush') && $('ovCush').checked) {      // the cushions: a shaded band (the cushion's own width, outside the cloth) and a bold line where it meets the cloth
    const cw = Math.max(0.02, Math.min(0.09, (pipe.vision && pipe.vision.cushion) || 0.05)) * s;
    c.save(); c.beginPath(); c.rect(0, 0, top.width, top.height); c.rect(MARGIN, MARGIN, TW, th);
    c.clip('evenodd'); c.fillStyle = 'rgba(255,211,107,.20)'; c.fillRect(MARGIN - cw, MARGIN - cw, TW + 2 * cw, th + 2 * cw); c.restore();
    c.strokeStyle = 'rgba(255,211,107,.85)'; c.lineWidth = 3; c.lineJoin = 'round'; c.strokeRect(MARGIN, MARGIN, TW, th);
    c.strokeStyle = 'rgba(255,211,107,.35)'; c.lineWidth = 1.5; c.strokeRect(MARGIN - cw, MARGIN - cw, TW + 2 * cw, th + 2 * cw);
  }
  if (S.view === 'twin') { c.fillStyle = 'rgba(255,255,255,.18)'; for (const fx of [0.25, 0.75]) { c.beginPath(); c.arc(MARGIN + fx * TW, MARGIN + th / 2, 3, 0, 7); c.fill(); } }

  // clip table area for overlays
  const showTrails = $('ovTrails').checked, showVel = $('ovVel').checked, showDets = $('ovDets').checked;
  // trails stay while the shot is live, then fade out: after a long roll they otherwise pile up into a tangle
  const trailAge = tr.shot ? 0 : S.shotT1 ? (performance.now() - S.shotT1) / 1000 : 99, trailA = trailAge < 2.5 ? 1 : Math.max(0, 1 - (trailAge - 2.5) / 2.5);
  if (showTrails && trailA > 0) {
    c.lineWidth = Math.max(3, 2 * r); c.lineJoin = 'round';       // a trail is as wide as the ball itself
    for (const id in tr.trails) {
      const pts = tr.trailFor(+id); if (pts.length < 2) continue;
      c.strokeStyle = S.fun && S.fun.party ? `hsl(${((+id) * 47 + performance.now() / 12) % 360} 95% 62%)` : id === '0' ? 'rgba(255,255,255,.75)' : ballCss(+id); c.globalAlpha = 0.42 * trailA; c.lineCap = 'round'; c.lineJoin = 'round';
      strokeSmooth(c, pts); c.globalAlpha = 1;
    }
  }
  if (showDets) { c.strokeStyle = '#7dffb2'; c.lineWidth = 1.5; for (const d of pipe.lastDets) { const [x, y] = toTop(d.x, d.y); c.beginPath(); c.arc(x, y, r * 1.12, 0, 7); c.stroke(); } }
  for (const d of S.pipe.tracker.disturbed) {
    const [fx, fy] = toTop(d.from[0], d.from[1]), [tx, ty] = toTop(d.to[0], d.to[1]);
    c.save(); c.strokeStyle = '#ffb347'; c.fillStyle = 'rgba(255,179,71,.15)'; c.lineWidth = 2.5;
    c.setLineDash([5, 4]); c.beginPath(); c.moveTo(tx, ty); c.lineTo(fx, fy); c.stroke();
    c.beginPath(); c.arc(fx, fy, r * 1.15, 0, 7); c.fill(); c.stroke(); c.setLineDash([]);
    c.fillStyle = '#ffb347'; c.font = `bold ${Math.round(r * 0.95)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(ballLabel(d.id), fx, fy);
    c.restore();
  }
  drawDrill(c, r);
  const pred = S.drillSetup ? null : getPrediction(performance.now());
  if (pred) drawPrediction(c, pred, s, r);
  drawCueStick(c, r);
  // balls come from the table MODEL (what we believe), never straight from this frame's detections, so nothing blinks
  const mdl = pipe.model;
  for (const bl of mdl.view()) {
    const [x, y] = toTop(bl.x, bl.y), unsure = bl.unsure;
    if (S.view === 'twin') ballDisc(c, x, y, r, bl.id, unsure ? 0.45 : 1);
    else { c.fillStyle = 'rgba(0,0,0,.55)'; c.beginPath(); c.arc(x, y - r * 1.5, r * 0.7, 0, 7); c.fill(); c.fillStyle = '#fff'; c.font = `bold ${Math.round(r * 0.9)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(bl.id === 0 ? 'Q' : ballLabel(bl.id), x, y - r * 1.5 + 1); }
    if (unsure) { c.setLineDash([4, 4]); c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 1.5; c.beginPath(); c.arc(x, y, r * 1.05, 0, 7); c.stroke(); c.setLineDash([]); if (bl.missT > 3) { c.fillStyle = '#fff'; c.font = `bold ${Math.round(r)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('?', x, y); } }
    if (showVel && bl.mode === 'moving' && !unsure) { const k = 0.15; c.strokeStyle = '#ffd36b'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(x, y); c.lineTo(x + bl.vx * k * s, y + bl.vy * k * s); c.stroke(); }
  }
  // where the moving balls are going: the physics run forward from the model. The path is the central run; the chance of each pot comes
  // from an ensemble (the same physics with the velocities jittered by how well we know them), which is honest about close calls
  if ($('ovFc').checked && mdl.anyMoving()) {
    if (S.fcFrame !== mdl.frame && (!S.fc || mdl.frame - (S.fcFrame || 0) >= (S.fcEvery || 6))) {
      const t0 = performance.now(); S.fc = mdl.ensemble(S.fcK || 8, 4); S.fcFrame = mdl.frame;
      const ms = performance.now() - t0; document.documentElement.dataset.fcms = Math.round(ms) + 'ms K' + (S.fcK || 8); S.fcEvery = ms > 60 ? 14 : ms > 30 ? 9 : 6; S.fcK = ms > 90 ? 4 : 8;        // slow phone: forecast less often, with fewer runs
    }
    const en = S.fc, fc = en && en.main;
    if (fc) {
      c.save(); c.lineWidth = 2; c.setLineDash([3, 5]); c.lineCap = 'round';
      for (const id in fc.paths) {
        const pts = fc.paths[id]; if (pts.length < 2) continue;
        c.strokeStyle = id === '0' ? 'rgba(255,255,255,.7)' : ballCss(+id); c.globalAlpha = 0.75; c.beginPath();
        pts.forEach((p, i) => { const [px, py] = toTop(p[0], p[1]); i ? c.lineTo(px, py) : c.moveTo(px, py); }); c.stroke();
        if ((en.spread[id] ?? 1) < 0.05 && !(id in en.potProb && en.potProb[id] >= 0.5)) { const e = pts[pts.length - 1], [ex, ey] = toTop(e[0], e[1]); c.setLineDash([]); c.globalAlpha = 0.9; c.beginPath(); c.arc(ex, ey, r * 0.95, 0, 7); c.stroke(); c.setLineDash([3, 5]); }   // only where the end spot is well known
      }
      c.restore();
      for (const id in en.potProb) {
        const pr = en.potProb[id]; if (pr < 0.25) continue;
        const pts = fc.paths[id] || []; const e = pts.length ? pts[pts.length - 1] : (mdl.balls[id] ? [mdl.balls[id].x, mdl.balls[id].y] : null); if (!e) continue;
        const [ex, ey] = toTop(e[0], e[1]); c.font = `bold ${Math.round(r * 1.05)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle';
        const label = `POT ${Math.round(pr * 100)}%`, w = c.measureText(label).width + 8;
        c.fillStyle = 'rgba(0,0,0,.6)'; c.fillRect(ex - w / 2, ey - r * 2.4, w, r * 1.4); c.fillStyle = pr >= 0.66 ? '#7dffb2' : pr >= 0.4 ? '#ffd36b' : '#ff9a8a'; c.fillText(label, ex, ey - r * 1.7);
      }
    }
  } else S.fc = null;
  // a ball the detector can see but that no track has claimed yet: still show it, as a plain ball marked "?"
  if (pipe.started) for (const d of pipe.unknown) {
    const [x, y] = toTop(d.x, d.y);
    if (S.view === 'twin') { c.fillStyle = '#9aa3a8'; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); }
    c.setLineDash([3, 3]); c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(x, y, r * 1.12, 0, 7); c.stroke(); c.setLineDash([]);
    c.fillStyle = 'rgba(0,0,0,.6)'; c.beginPath(); c.arc(x, y - r * 1.5, r * 0.7, 0, 7); c.fill();
    c.fillStyle = '#ffd36b'; c.font = `bold ${Math.round(r * 0.95)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('?', x, y - r * 1.5);
  }
  // ground truth (simulator)
  if (S.sim && $('ovTruth').checked) { c.setLineDash([5, 4]); c.strokeStyle = '#ff6b6b'; c.lineWidth = 1.5; for (const b of S.sim.world.balls) { if (b.pocketed) continue; const [x, y] = toTop(b.x, b.y); c.beginPath(); c.arc(x, y, r * 1.2, 0, 7); c.stroke(); } c.setLineDash([]); }
  // manual aim
  if (S.aim && S.sim) {
    const cb = S.sim.world.balls[0], [x0, y0] = toTop(cb.x, cb.y), [x1, y1] = toTop(S.aim[0], S.aim[1]);
    c.strokeStyle = 'rgba(255,255,255,.8)'; c.lineWidth = 2; c.setLineDash([6, 5]); c.beginPath(); c.moveTo(x0, y0); c.lineTo(x0 - (x1 - x0) * 3, y0 - (y1 - y0) * 3); c.stroke(); c.setLineDash([]);
    c.strokeStyle = '#ffd36b'; c.lineWidth = 4; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
  }
  // game over / ball in hand overlay
  const g = pipe.game;
  if (g.over) { c.fillStyle = 'rgba(0,0,0,.5)'; c.fillRect(MARGIN, MARGIN, TW, th); c.fillStyle = '#ffd36b'; c.font = 'bold 44px system-ui'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(`${g.players[g.winner].name} wins`, top.width / 2, top.height / 2); }
}

// ------------------------------------------------------------------------------------------ game / stats UI
function ballIcon(id, down) { const sp = document.createElement('span'); sp.className = 'ball' + (id === 0 ? ' cue' : '') + (down ? ' down' : ''); sp.dataset.n = id; const def = BALLS[id]; const col = ballCss(id); sp.style.background = def.type === 'stripe' && !def.plain ? `linear-gradient(#f2efe6 0 25%, ${col} 25% 75%, #f2efe6 75%)` : col; return sp; }

function renderGame() {
  const g = S.pipe.game;
  for (let i = 0; i < 2; i++) {
    const p = g.players[i];
    $('pl' + i).classList.toggle('turn', g.current === i && !g.over);
    $('gr' + i).textContent = (g.breakDone ? '' : 'Break · ') + (p.group ? (BALLSET.name === 'uk' ? (p.group === 'solids' ? 'Reds' : 'Yellows') : (p.group === 'solids' ? 'Solids (1–7)' : 'Stripes (9–15)')) : 'Open table') + (g.winner === i ? ' · winner' : '');
    const rk = $('rk' + i); rk.innerHTML = '';
    if (p.group) { for (const id of g.groupIds(p.group)) rk.appendChild(ballIcon(id, g.down.has(id))); rk.appendChild(ballIcon(8, g.down.has(8))); }
  }
  const last = S.pipe.results[S.pipe.results.length - 1];
  const moved = S.pipe.mode === 'practice' ? [] : S.pipe.tracker.disturbed;
  $('movedBox').hidden = !moved.length || !S.pipe.started;
  if (performance.now() > flashT) {
    const b = $('banner');
    if (moved.length && S.pipe.started) { b.className = 'banner hand'; b.textContent = `Ball ${moved.map((d) => (d.id === 0 ? '(cue)' : d.id)).join(', ')} moved without a shot — put it back on the ghost marker, or count it as a foul.`; }
    else if (!S.pipe.started) { b.textContent = 'Press “Start / re-rack” to identify the balls.'; b.className = 'banner'; }
    else if (!last) { b.textContent = `${g.players[g.current].name} to break.`; b.className = 'banner'; }
    else {
      const res = last.res; b.className = 'banner' + (res.gameOver ? ' win' : res.foul ? ' foul' : '');
      b.textContent = res.message + (res.ballInHand && !res.gameOver ? ` · ${g.players[g.current].name} has ball in hand` : '');
    }
  }
  const cue = S.pipe.tracker.tracks[0];
  $('cueStatus').textContent = !S.pipe.started ? '' : cue.status === 'active' ? (cue.missing > 3 ? 'Cue ball hidden' : 'Cue ball on table') : cue.status === 'pocketed' ? 'Cue ball potted: ball in hand' : 'Cue ball not seen';
}

function renderLog() {
  const log = S.pipe.log; if (log.length === S.logCount) return; S.logCount = log.length;
  const box = $('log'); box.innerHTML = '';
  for (let i = log.length - 1; i >= Math.max(0, log.length - 80); i--) {
    const e = log[i], d = document.createElement('div'), tm = document.createElement('time');
    const sec = Math.max(0, e.t | 0); tm.textContent = `${(sec / 60) | 0}:${String(sec % 60).padStart(2, '0')}`;
    const sp = document.createElement('span'); sp.className = e.kind; sp.textContent = e.text; d.append(tm, sp); box.appendChild(d);
  }
  renderGame();
}

function kv(el, rows) { el.innerHTML = ''; for (const [k, v, cls] of rows) { const a = document.createElement('span'), b = document.createElement('span'); a.textContent = k; b.textContent = v; if (cls) b.className = cls; el.append(a, b); } }

// Every shot and every game is logged against the names in the Game panel (see profiles.js for what is derived from it).
function finishGame(winnerIdx, how) {
  const g = S.cg; S.cg = null; if (!g || !g.shots) return;
  if (S.fun && winnerIdx != null && g.names[winnerIdx]) S.fun.win(g.names[winnerIdx]);
  if (winnerIdx != null && g.names[winnerIdx] && S.tourn) tournResult(g.names[0], g.names[1], g.names[winnerIdx], { pots: Object.fromEntries(Object.entries(g.per || {}).map(([n, v]) => [n, v.pots])), fouls: Object.fromEntries(Object.entries(g.per || {}).map(([n, v]) => [n, v.fouls])) });
  earned(PROF.recordGame({ id: g.id, t: g.t0, dur: Math.round((Date.now() - g.t0) / 1000), table: g.table, names: g.names, winner: winnerIdx == null ? null : g.names[winnerIdx], how: how || '', shots: g.shots, per: g.per }));
  S.profDirty = true;
}
function tournResult(a, b, winner, extra) {
  const t = S.tourn; if (!t || !TN.record(t, a, b, winner, extra)) return false;
  TN.save(t); if (t.done) { TN.archive(t); TN.save(t); if (S.fun) S.fun.win(t.champion); flash(`${t.champion} wins ${t.name}!`); } else { flash('Result added to the tournament.'); loadNextFixture(false); }
  renderTourn(); return true;
}
/** Put the next pair's names into the game panel. */
function loadNextFixture(announce = true) {
  const f = TN.nextFixture(S.tourn); if (!f) return;
  $('nm0').value = f.a; $('nm1').value = f.b; for (const i of [0, 1]) S.pipe.game.players[i].name = $('nm' + i).value; renderGame();
  if (announce) flash(`${f.a} vs ${f.b}: ready. Press Start / re-rack.`);
}
function renderTourn() {
  const t = S.tourn, d = S.tnDraft || (S.tnDraft = []); $('tnSetup').style.display = t ? 'none' : ''; const b = $('tnBody'), strip = $('tnStrip'), nx = t && TN.nextFixture(t);
  strip.hidden = !nx; if (nx) { strip.innerHTML = `<span>🏆 <b>${nx.a}</b> vs <b>${nx.b}</b> <span class="dim">· ${t.name}</span></span><button class="btn sm" id="tnStripGo">Set up</button>`; $('tnStripGo').onclick = () => loadNextFixture(); }
  if (!t) {
    b.innerHTML = '';
    $('tnChips').innerHTML = d.map((n, i) => `<span class="tn-chip">${n.replace(/</g, '&lt;')}<button data-rm="${i}" aria-label="Remove ${n.replace(/"/g, '')}">×</button></span>`).join('') + (d.length ? `<button class="lnk" id="tnClear">clear</button>` : '');
    $('tnChips').querySelectorAll('[data-rm]').forEach((el) => { el.onclick = () => { d.splice(+el.dataset.rm, 1); renderTourn(); }; });
    const cl = $('tnClear'); if (cl) cl.onclick = () => { d.length = 0; renderTourn(); };
    $('tnStart').disabled = d.length < 2; $('tnStart').textContent = d.length < 2 ? 'Add at least 2 players' : `Start tournament (${d.length} players)`;
    $('tnHist').innerHTML = TN.historyView();
    return;
  }
  b.innerHTML = TN.view(t) + `<div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap"><button class="btn sm" id="tnUndo" ${t.results.length ? '' : 'disabled'}>Undo last result</button><button class="btn sm" id="tnCopy">Copy results</button><button class="btn sm" id="tnEnd">${t.done ? 'Close' : 'End tournament'}</button></div>`;
  const pl = $('tnPlay'); if (pl) pl.onclick = () => loadNextFixture();
  b.querySelectorAll('[data-win]').forEach((el) => { el.onclick = () => { const [a, c, w] = el.dataset.win.split('|'); tournResult(a, c, w === 'a' ? a : c, {}); }; });
  $('tnUndo').onclick = () => { S.tourn = TN.undo(t); TN.save(S.tourn); renderTourn(); flash('Last result undone.'); };
  $('tnCopy').onclick = () => { const txt = TN.summary(t); (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => flash('Results copied.'), () => { prompt('Copy the results:', txt); }); };
  $('tnEnd').onclick = () => { if (t.done || confirm('End this tournament and clear its results?')) { if (t.done) TN.archive(t); S.tourn = null; TN.save(null); renderTourn(); } };
}
function earned(list) { if (list && list.length && S.fun) S.fun.achieve(list); if (list && list.length) { const b = list[list.length - 1]; flash(`Badge earned · ${b.name}: ${b.title}${list.length > 1 ? ` (+${list.length - 1} more)` : ''}`); } }
function showProfiles() {
  renderProfileView($('profBody'), PROF, S.profSel);
  const el = $('shotAn'); if (!el) return;
  el._f = S.shotF ||= { mode: 'all', result: 'all', range: 'all', opp: 'all' }; el._per = S.shotPer || 15;
  renderShotAnalysis(el, SHOTS, el.dataset.player).catch((e) => { el.innerHTML = `<div class="empty">Could not load shot history: ${e.message}</div>`; });
}
function saveShot(e) { const { L, W } = tableDims(); SHOTS.add(toRecord(e, L, W)).catch(() => {}); }
function creditProfiles() {
  const pipe = S.pipe;
  if (S.profPipe !== pipe) { finishGame(null, 'abandoned'); S.profPipe = pipe; S.profIdx = 0; S.profGameNo = pipe.gameNo; S.profDirty = true; S.drillSetup = null; drillMsg(); }
  if (pipe.gameNo !== S.profGameNo) { finishGame(null, 'abandoned'); S.profGameNo = pipe.gameNo; }
  pipe.mode = $('chkPractice').checked ? 'practice' : 'match';
  const names = [$('nm0').value.trim(), $('nm1').value.trim()];
  for (; S.profIdx < pipe.results.length; S.profIdx++) {
    const x = pipe.results[S.profIdx];
    if (pipe.mode === 'practice') {
      if (!x.rec.manual) { const ev = { name: names[0], mode: 'p', table: S.table, rec: x.rec, res: x.res }; earned(PROF.recordShot(ev)); saveShot(ev); }
      if (x.rec.manual) continue;
      if (x.res.drillAttempt) earned(PROF.recordDrill(names[0], x.res.drillAttempt));
    } else {
      if (!S.cg) S.cg = { id: 'g' + Date.now() + Math.random().toString(36).slice(2, 6), t0: Date.now(), names: names.slice(), table: S.table, shots: 0, per: {}, visit: null };
      const g = S.cg, who = x.res.shooter, name = g.names[who], opp = g.names[1 - who];
      const per = (g.per[name] ||= { shots: 0, pots: 0, fouls: 0, scratches: 0, run: 0, breakPots: 0 });
      const balls = x.rec.pots.filter((i) => i !== 0).length;
      if (x.rec.manual) { per.fouls++; g.visit = null; earned(PROF.recordShot({ name, opp, mode: 'm', gid: g.id, table: S.table, rec: x.rec, res: x.res, vs: 1, run: 0 })); }
      else {
        if (!g.visit || g.visit.who !== who) g.visit = { who, n: 0, run: 0 };
        g.visit.n++; g.visit.run += balls;
        per.shots++; per.pots += balls; g.shots++;
        if (x.res.foul) per.fouls++; if (x.rec.pots.includes(0)) per.scratches++;
        per.run = Math.max(per.run, g.visit.run); if (x.rec.isBreak) per.breakPots += balls;
        { const ev = { name, opp, mode: 'm', gid: g.id, table: S.table, rec: x.rec, res: x.res, vs: g.visit.n, run: g.visit.run }; earned(PROF.recordShot(ev)); saveShot(ev); }
        if (x.res.foul || !x.res.continues) g.visit = null;
      }
      if (x.res.gameOver) finishGame(x.res.winner, x.res.message);
    }
    if (x.rec && !x.rec.manual && x.rec.pots.some((i) => i !== 0)) {        // cheer for fancy shots
        const t = shotTricks(x.rec.events || [], x.rec.isBreak).tags, say = [];
        if (t.triple) say.push('TRIPLE!'); else if (t.double) say.push('DOUBLE!'); else if (t.bank) say.push('BANK SHOT!');
        if (t.dplant) say.push('DOUBLE PLANT!'); else if (t.plant) say.push('PLANT!');
        if (t.kickpot) say.push('KICK AND POT!');
        if (t.around) say.push('AROUND THE TABLE!');
        if (say.length) flash(say.join('  '));
      }
    S.profDirty = true;
  }
  if (S.profDirty || S.profShown !== names.join('|')) {
    S.profDirty = false; S.profShown = names.join('|'); renderProfiles(); renderDrill();
    if (!$('profView').hidden) showProfiles();
  }
}
const pct = (v) => (v == null ? '–' : Math.round(v * 100) + '%');
function renderProfiles() {
  $('knownPlayers').innerHTML = PROF.names().map((n) => `<option value="${n.replace(/"/g, '&quot;')}">`).join('');
  const all = PROF.allSummaries();
  if (!all.length) { $('profTable').className = 'hint'; $('profTable').textContent = 'Play a game and the names above build up a profile, saved in this browser only.'; }
  else {
    $('profTable').className = '';
    const rows = all.slice().sort((a, b) => b.games - a.games || b.shots - a.shots).slice(0, 6);
    $('profTable').innerHTML = '<table class="prof"><tr><th>Player</th><th>Games</th><th>Won</th><th>Pot %</th><th>Foul %</th><th>Run</th></tr>' + rows.map((r) => `<tr><td></td><td>${r.games}</td><td>${r.games ? pct(r.winPct) : '–'}</td><td>${pct(r.potPct)}</td><td>${pct(r.foulPct)}</td><td>${r.longestRun}</td></tr>`).join('') + '</table>';
    $('profTable').querySelectorAll('tr').forEach((tr, i) => { if (i) tr.firstChild.textContent = rows[i - 1].name; });
  }
  const a = $('nm0').value.trim(), b = $('nm1').value.trim(), rows = [];
  if (a && b && a !== b && PROF.data.players[a]) { const [wa, wb] = PROF.headToHead(a, b); rows.push([`${a} v ${b}`, `${wa} – ${wb}`]); }
  const pa = a && PROF.stats(a); if (pa && pa.streak) rows.push([`${a} streak`, `${pa.streak.n}${pa.streak.type}`]);
  kv($('profGames'), rows);
  const ps = S.pipe.practice;
  kv($('practiceStats'), S.pipe.mode === 'practice' ? [['Practice session', `${ps.shots} shots · ${ps.pots} potted · streak ${ps.streak} (best ${ps.best})`]] : []);
}

function updateUI(now) {
  document.body.classList.toggle('tracking', !!(S.pipe && S.pipe.started));
  const pipe = S.pipe, tr = pipe.tracker;
  $('chFps').innerHTML = `fps <b>${S.fps.toFixed(0)}</b> · ${S.procMs.toFixed(0)} ms`;
  const n = tr.tracks.filter((t) => t.status === 'active').length, vis = tr.tracks.filter((t) => t.status === 'active' && t.missing === 0).length;
  $('chBalls').innerHTML = `balls <b>${vis}${n > vis ? ` (+${n - vis} hidden)` : ''}</b>`;
  const cal = pipe.vision.quad; $('chCal').className = 'chip ' + (pipe.calibrated ? 'ok' : 'bad'); $('chCal').innerHTML = `table <b>${pipe.calibrated ? 'calibrated' : 'not found'}</b>`;
  if (flashT && now > flashT) { flashT = 0; renderGame(); }
  renderLog();
  renderGame();
  const st = pipe.stats, last = pipe.results[pipe.results.length - 1];
  kv($('stats'), [['Shots', st.shots], ['Balls potted', st.pots], ['Fouls', st.fouls], ['Fastest ball', st.maxSpeed ? `${st.maxSpeed.toFixed(1)} m/s (${(st.maxSpeed * 2.237).toFixed(0)} mph)` : '–'], ['Table', `${S.table} · warp ${pipe.vision.ww}px`], ['Detection threshold', pipe.vision.T ? pipe.vision.T.toFixed(0) : '–']]);
  if (last) {
    const r = last.rec;
    kv($('lastShot'), [['Hit first', r.isBreak ? 'break' : r.firstContact == null ? 'nothing' : r.firstContact], ['Potted', r.pots.length ? r.pots.map((i) => (i === 0 ? 'cue' : i)).join(', ') : 'none'], ['Rails hit by', r.railBalls.length + ' ball(s)'], ['Peak speed', (r.maxSpeed || 0).toFixed(1) + ' m/s'], ['Duration', (r.duration || 0).toFixed(1) + ' s'], ['Result', last.res.foul ? last.res.reasons.join('; ') || 'foul' : 'legal', last.res.foul ? 'badv' : 'good']]);
  }
  creditProfiles(); clipStatus();
  if (S.sim) updateMetrics();
}

function updateMetrics() {
  const sim = S.sim, pipe = S.pipe, r = sim.world.r, tr = pipe.tracker;
  const truth = sim.world.balls.filter((b) => !b.pocketed);
  let ok = 0, errs = 0, errN = 0, hidden = 0, idOk = 0, idN = 0;
  for (const b of truth) {
    if (sim.occludes(b.x, b.y, r * 0.45)) hidden++;
    const t = tr.tracks[b.id];
    if (t.status === 'active') { idN++; if (Math.hypot(t.x - b.x, t.y - b.y) < r) idOk++; }
    let best = 1e9; for (const d of pipe.lastDets) best = Math.min(best, Math.hypot(d.x - b.x, d.y - b.y));
    if (best < r) { ok++; errs += best; errN++; }
  }
  const a = sim.truth.snapshot(), bsn = pipe.game.snapshot();
  const idle = !tr.shot && sim.state === 'idle';
  const same = a.current === bsn.current && JSON.stringify(a.groups) === JSON.stringify(bsn.groups) && a.over === bsn.over && a.down.join() === bsn.down.join();
  if (idle) S.syncOk = same;
  const chip = $('chSync'); chip.className = 'chip ' + (S.syncOk === false ? 'bad' : 'ok'); chip.innerHTML = `rules vs truth <b>${S.syncOk === false ? 'differ' : 'in sync'}</b>`;
  const nT = sim.truthLog.length, nK = pipe.results.slice(pipe.restartIdx || 0).filter((r) => !r.rec.manual).length;
  kv($('metrics'), [
    ['Balls on table', truth.length], ['Detected now', `${ok} of ${truth.length - hidden} visible`, ok >= truth.length - hidden ? 'good' : 'badv'],
    ['Hidden by player', hidden], ['Position error', errN ? (errs / errN * 1000).toFixed(1) + ' mm' : '–'],
    ['Tracks in the right place', `${idOk}/${idN}`, idOk === idN ? 'good' : 'badv'],
    ['Shots (truth / tracker)', `${nT} / ${nK}`, Math.abs(nT - nK) <= 1 ? 'good' : 'badv'],
    ['Rules state', S.syncOk === false ? 'differs from truth' : 'matches truth', S.syncOk === false ? 'badv' : 'good'],
  ]);
}

// ------------------------------------------------------------------------------------------ events
function wireMoved() {
  $('btnFoulMoved').onclick = () => { S.pipe.foulDisturbed(); renderGame(); };
  $('btnIgnoreMoved').onclick = () => { S.pipe.tracker.disturbed = []; renderGame(); };
  $('btnNudge').onclick = () => {
    const sim = S.sim; if (!sim) return;
    const w = sim.world, ws = w.balls.filter((b) => b.id > 0 && !b.pocketed); if (!ws.length) return;
    for (let k = 0; k < 40; k++) {
      const b = ws[Math.floor(Math.random() * ws.length)], a = Math.random() * 6.283, d = 0.03 + 0.03 * Math.random(), nx = b.x + Math.cos(a) * d, ny = b.y + Math.sin(a) * d;
      if (nx < 0.08 || ny < 0.08 || nx > w.L - 0.08 || ny > w.W - 0.08 || w.balls.some((o) => o !== b && !o.pocketed && Math.hypot(o.x - nx, o.y - ny) < 0.07)) continue;
      sim.nudge(b.id, nx - b.x, ny - b.y); flash(`Nudged ball ${b.id}`); break;
    }
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function saveClip(t0, t1, tag, caption) {
  if (S.clipBusy) { flash('Already saving a clip'); return; }
  S.clipBusy = true;
  try {
    const wait = t1 - performance.now(); if (wait > 0 && wait < 3000) { $('clipStatus').textContent = 'Catching the end of the shot…'; await sleep(wait); }
    const out = await CLIP.save(t0, t1, { caption, onProgress: (u) => { $('clipStatus').textContent = `Encoding clip… ${Math.round(u * 100)}% (runs at real time, keep this tab open)`; } });
    if (!out || out.error) { flash(out ? out.error : 'Nothing to save'); return; }
    download(clipName(out.ext, tag), out.blob); flash(`Saved ${tag} (${(out.blob.size / 1e6).toFixed(1)} MB ${out.ext.toUpperCase()})`);
  } catch (e) { flash('Could not save clip: ' + e.message); } finally { S.clipBusy = false; }
}
// ---------------------------------------------------------------------------------------------- problem reports
function bugSnap() {
  const p = S.pipe, tk = p.tracker.tracks, r = (v) => Math.round(v * 1000) / 1000;
  return { sh: p.tracker.shot ? 1 : 0, tr: tk.map((t) => [t.id, r(t.x), r(t.y), t.status[0], t.missing, t.rest ? 1 : 0, t.unsure ? 1 : 0]) };
}
async function saveReport() {
  const p = S.pipe; if (!p || BUG.frames.length < 3) { flash('Nothing recorded yet: start tracking first.'); $('bugStatus').textContent = 'Nothing recorded yet. Start tracking, play a bit, then flag again.'; return; }
  const note = $('bugNote').value.trim(), v = p.vision;
  $('bugStatus').textContent = 'Packing…';
  const meta = { app: APP_VERSION, created: new Date().toISOString(), note, mode: S.mode, table: S.table, quality: S.quality, cushion: v.cushion, quad: v.quad || null,
    physics: { a: REAL_PHYSICS.a, b: REAL_PHYSICS.b, E: REAL_PHYSICS.E }, imgW: S.img && S.img.width, imgH: S.img && S.img.height,
    started: p.started, banner: ($('banner').textContent || '').trim(), log: p.log.slice(-80), profile: (JSON.parse(localStorage.getItem('pb.table.active') || 'null')) };
  const blob = await BUG.bundle(meta); if (!blob) { $('bugStatus').textContent = 'Not enough frames yet.'; return; }
  const name = `pooltracker-report-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.zip`, file = new File([blob], name, { type: 'application/zip' });
  const mb = (blob.size / 1e6).toFixed(1);
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: 'PocketBilliards problem report' }); $('bugStatus').textContent = `Shared (${mb} MB).`; return; } catch (e) { if (e.name === 'AbortError') { $('bugStatus').textContent = 'Cancelled.'; return; } } }
  download(name, blob); $('bugStatus').textContent = `Saved ${name} (${mb} MB).`; flash(`Report saved (${mb} MB)`);
}
function wireBug() {
  if (new URLSearchParams(location.search).has('bugtest')) setTimeout(async () => {        // self-test: fake a 3 s buffer, bundle it, expose the zip
    const im = S.img; for (let i = 0; i < 30; i++) { BUG.lastImg = null; BUG.lastT = 0; BUG.tick(1000 + i * 100, new ImageData(new Uint8ClampedArray(im.data), im.width, im.height), bugSnap); await new Promise((r) => setTimeout(r, 40)); }
    await new Promise((r) => setTimeout(r, 400));
    const blob = await BUG.bundle({ app: 'test', note: 'selftest' }), u8 = new Uint8Array(await blob.arrayBuffer()); let bin = ''; for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode(...u8.subarray(i, i + 8192));
    const pre = document.createElement('pre'); pre.id = 'bugzip'; pre.textContent = btoa(bin); document.body.appendChild(pre);
  }, 2500);
  { const a = $('selEnh'), b = $('selEnh2'); const sync = (from, to) => () => { to.value = from.value; try { localStorage.setItem('pb.enh', from.value); } catch (e) { /* ignore */ } };
    try { const v = localStorage.getItem('pb.enh'); if (v) { a.value = v; b.value = v; } } catch (e) { /* ignore */ }
    a.onchange = sync(a, b); b.onchange = sync(b, a); }
  { const sel = $('selSet'); try { const v = localStorage.getItem('pb.set'); if (v) sel.value = v; } catch (e) { /* ignore */ }
    const apply = () => { S.setMode = sel.value; try { localStorage.setItem('pb.set', sel.value); } catch (e) { /* ignore */ } if (sel.value !== 'auto') setBallSet(sel.value); if (S.pipe) S.pipe.ballSetMode = sel.value; if (S.pipe && S.pipe.started) renderGame(); };
    sel.onchange = apply; S.setMode = sel.value; if (sel.value !== 'auto') setBallSet(sel.value); }
  $('btnEmpty').onclick = () => {
    if (!S.img || !S.pipe) { flash('Load the video or start the camera first.'); return; }
    if (!S.pipe.calibrated) autoDetect();
    const ok = S.pipe.captureEmpty(S.img);
    $('emptyMsg').textContent = ok ? ' saved: the mask now compares against this' : '';
    flash(ok ? 'Empty table saved. Make sure no balls were on it.' : 'Could not capture: calibrate the table first.');
  };
  $('bugSave').onclick = saveReport; $('bugFab').onclick = saveReport;
  $('bugOn').onchange = () => { BUG.enabled = $('bugOn').checked; if (!BUG.enabled) BUG.clear(); };
}

function wireClips() {
  $('clipLayout').onchange = () => { if (!CLIP.setLayout($('clipLayout').value)) { $('clipLayout').value = CLIP.layout; flash('Stop the recording first'); } };
  $('clipBuf').onchange = () => { CLIP.enabled = $('clipBuf').checked; if (!CLIP.enabled) { CLIP.frames = []; CLIP.bytes = 0; } };
  $('clipShot').onclick = () => {
    const now = performance.now(), t0 = (S.shotT0 ?? now - 8000) - 2000, t1 = S.shotT1 ? S.shotT1 + 1500 : now;
    saveClip(t0, t1, 'shot', S.clipCaption || '');
  };
  $('clip10').onclick = () => saveClip(performance.now() - 10000, performance.now(), 'last-10s', '');
  $('clip20').onclick = () => saveClip(performance.now() - 20000, performance.now(), 'last-20s', '');
  $('clipLive').onclick = async () => {
    if (!CLIP.live) { const r = CLIP.startLive(); if (r !== true) { flash(r); return; } $('clipLive').textContent = '■ Stop and save'; $('clipLive').classList.add('rec'); return; }
    $('clipLive').textContent = '● Record session'; $('clipLive').classList.remove('rec');
    const out = await CLIP.stopLive(); if (out) { download(clipName(out.ext, 'session'), out.blob); flash(`Saved session (${(out.blob.size / 1e6).toFixed(1)} MB ${out.ext.toUpperCase()})`); }
  };
  if (!window.MediaRecorder) { for (const id of ['clipShot', 'clip10', 'clip20', 'clipLive']) $(id).disabled = true; $('clipStatus').textContent = 'This browser cannot record video.'; }
}
function bugStatusText() { const e = $('bugStatus'); if (e && !e.textContent.startsWith('Saved') && !e.textContent.startsWith('Shared')) e.textContent = BUG.enabled ? `Ready: ${BUG.seconds.toFixed(0)} s buffered (${(BUG.bytes / 1e6).toFixed(0)} MB).` : 'Buffer off.'; }
function clipStatus() {
  bugStatusText();
  if (S.clipBusy || !window.MediaRecorder) return;
  const live = CLIP.live ? `Recording session: ${((performance.now() - CLIP.liveT0) / 1000).toFixed(0)} s. ` : '';
  $('clipStatus').textContent = live + (CLIP.enabled ? `Buffer holds ${CLIP.seconds.toFixed(0)} s (${(CLIP.bytes / 1e6).toFixed(0)} MB). Clips are made in your browser and never uploaded.` : 'Replay buffer is off, so only live recording is available.');
}

function wireProfiles() {
  const openView = () => { $('profView').hidden = false; showProfiles(); $('profView').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const download = (name, text, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); };
  $('profBody').addEventListener('change', (e) => { const f = e.target.closest('[data-f]'); if (f) { (S.shotF ||= { mode: 'all', result: 'all', range: 'all', opp: 'all' })[f.dataset.f] = f.value; S.shotPer = 15; showProfiles(); } });
  $('profBody').addEventListener('click', async (e) => {
    const sh = e.target.closest('[data-sh]'), row = e.target.closest('[data-shot]'), el = $('shotAn');
    if (row && el && el._all) { const r = el._all.find((x) => String(x.id ?? el._all.indexOf(x)) === row.dataset.shot); if (r) replayShot(el, r); }
    if (!sh || !el) return;
    const who = el.dataset.player, stamp = new Date().toISOString().slice(0, 10);
    if (sh.dataset.sh === 'more') { S.shotPer = (S.shotPer || 15) + 15; showProfiles(); }
    if (sh.dataset.sh === 'csv') download(`pooltracker-shots-${who}-${stamp}.csv`, toCSV(el._rows || await SHOTS.all(who)), 'text/csv');
    if (sh.dataset.sh === 'json') download(`pooltracker-shots-${who}-${stamp}.json`, JSON.stringify({ app: 'pooltracker-shots', version: 1, shots: el._rows || await SHOTS.all(who) }), 'application/json');
    if (sh.dataset.sh === 'import') $('shotFile').click();
    if (sh.dataset.sh === 'again' && el._cur) replayShot(el, el._cur);
    if (sh.dataset.sh === 'vid' && el._cur) { sh.disabled = true; const out = await replayShot(el, el._cur, { record: true }); sh.disabled = false; if (out && out.blob) { download(clipName(out.ext, 'replay'), out.blob); flash(`Saved replay (${(out.blob.size / 1e6).toFixed(1)} MB ${out.ext.toUpperCase()})`); } else flash(out && out.error ? out.error : 'Could not record the replay'); }
  });
  $('shotFile').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const d = JSON.parse(await f.text()); if (!Array.isArray(d.shots)) throw new Error('no shots in that file'); const n = await SHOTS.importAll(d.shots); flash(`Imported ${n} shot${n === 1 ? '' : 's'}`); S.profDirty = true; } catch (err) { flash('Import failed: ' + err.message); } e.target.value = ''; };
  $('profOpen').onclick = openView; $('profClose').onclick = () => { $('profView').hidden = true; };
  $('profBody').addEventListener('click', (e) => {
    const tr = e.target.closest('[data-pick]'), act = e.target.closest('[data-act]');
    if (tr) { S.profSel = tr.dataset.pick; showProfiles(); }
    if (act) {
      const cur = S.profSel || PROF.names()[0];
      if (act.dataset.act === 'rename') { const n = prompt(`Rename ${cur} to:`, cur); if (n && PROF.rename(cur, n)) { SHOTS.rename(cur, n.trim()); S.profSel = n.trim(); S.profDirty = true; } }
      if (act.dataset.act === 'delete' && confirm(`Delete ${cur} and every shot and game recorded for them?`)) { PROF.remove(cur); SHOTS.removePlayer(cur); S.profSel = null; S.profDirty = true; }
    }
  });
  $('profExport').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([PROF.exportJSON()], { type: 'application/json' })); a.download = 'pooltracker-profiles.json'; a.click(); };
  $('profImport').onclick = () => $('profFile').click();
  $('profFile').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const r = PROF.importJSON(await f.text()); flash(`Profiles imported: ${r.added} new player${r.added === 1 ? '' : 's'}${r.kept ? `, ${r.kept} already here (kept your local totals)` : ''}`); } catch (err) { flash('Import failed: ' + err.message); } e.target.value = ''; S.profDirty = true; };
  $('profClear').onclick = () => { if (confirm('Delete all saved player profiles and history from this browser?')) { PROF.clear(); SHOTS.clear(); S.profDirty = true; } };
  $('chkPractice').onchange = () => { S.pipe.mode = $('chkPractice').checked ? 'practice' : 'match'; S.profDirty = true; renderGame(); };
  for (const i of [0, 1]) $('nm' + i).addEventListener('change', () => { S.profDirty = true; });
}


// ---------------------------------------------------------------------------------------------- table calibration
function calKv() {
  const p = REAL_PHYSICS, act = profiles.active(), n = S.priorApp ? Object.keys(S.priorApp).length : 0;
  kv($('calKv'), [['Table profile', act || 'none saved'], ['Table size', S.table.replace('ft', ' ft')], ['Rolling friction', `${p.a.toFixed(3)} m/s² (+${p.b.toFixed(2)}·speed)`], ['Cushion bounce', `${Math.round(p.E * 100)}% of speed kept`], ['Ball colours learned', n ? `${n} balls` : 'not yet']]);
  const sel = $('calList'), all = profiles.all(); sel.innerHTML = '';
  for (const name of Object.keys(all)) { const o = document.createElement('option'); o.value = name; o.textContent = name; sel.appendChild(o); }
  if (act && all[act]) sel.value = act;
}
function calApply(name) {
  const p = profiles.get(name); if (!p) return false;
  if (p.table && TABLES[p.table] && p.table !== S.table) { S.table = p.table; $('selTable').value = p.table; if (S.mode === 'sim') setupSim(); else makePipe(); }
  setPhysics(p.physics); S.priorApp = p.balls && Object.keys(p.balls).length ? p.balls : null;
  if (S.pipe) { S.pipe.priorApp = S.priorApp; S.pipe.tracker.priorApp = S.priorApp; }
  if (p.set) { const sel = $('selSet'); if (sel && sel.value !== p.set) { sel.value = p.set; sel.onchange && sel.onchange(); } }
  S.profQuad = p.quad || null; if (p.quad) S.flip = !!p.flip;
  S.setup = { rest: 0, sway: true, learn: true, outer: false, ...(p.setup || {}) }; setupToUi(); if (S.pipe) S.pipe.vision.quadIsOuter = !!S.setup.outer;
  if (p.quad) { if (p.fish > 0) { S.fish = { on: true, k: p.fish }; S.fishOff = false; $('fishRow').classList.remove('hide'); $('fishOn').checked = true; $('fishK').value = p.fish; } else { S.fish = { on: false, k: S.fish ? S.fish.k : 0.3 }; S.fishOff = true; $('fishOn').checked = false; } S.fishKey = null; S.firstFrame = true; }
  S.curve = p.curve || null; S.curveKey = null; if ($('curveOn')) $('curveOn').checked = !!S.curve;
  if (S.profQuad && S.img && S.pipe) { const w = S.img.width, h = S.img.height; S.pipe.calibrate(S.img, S.profQuad.map(([x, y]) => [x * w, y * h])); S.pipe.started = false; }
  profiles.setActive(name); $('calName').value = name; calKv(); return true;
}
function calSaveProfile() {
  const name = ($('calName').value || '').trim() || 'My table';
  // the camera view too (the four cushion corners as fractions of the picture) and the ball set, so a fixed camera over one table needs no set-up next time
  const q = S.pipe && S.pipe.vision.quad, w = S.img && S.img.width, h = S.img && S.img.height;
  const view = q && w ? { quad: q.map(([x, y]) => [+(x / w).toFixed(4), +(y / h).toFixed(4)]), flip: !!S.flip, setup: { ...S.setup }, fish: S.fish && S.fish.on ? +S.fish.k : 0, curve: S.curve ? { c: S.curve.c.map((p) => p.map((v) => +v.toFixed(4))), m: S.curve.m.map((p) => p.map((v) => +v.toFixed(4))) } : null } : {};
  profiles.save(name, { table: S.table, set: S.setMode || 'auto', physics: { a: +REAL_PHYSICS.a.toFixed(4), b: REAL_PHYSICS.b, E: +REAL_PHYSICS.E.toFixed(3) }, balls: S.priorApp || {}, ...view });
  profiles.setActive(name); $('calName').value = name; calKv(); flash(`Saved “${name}”`);
}
function calRollStatus() {
  const f = S.pipe && S.pipe.fitter; if (!f || !S.cal) return;
  const r = f.result(), msg = $('calRollMsg');
  msg.innerHTML = `Straight rolls measured: <b>${r.nDecel}</b> (need 6) · cushion bounces: <b>${r.nBounce}</b> (need 3)` + (r.okDecel && r.okBounce ? ' <span class="ok">· enough data, press Apply results</span>' : r.okDecel ? ' · now bounce the ball off a cushion' : '');
}
function calAutoRefine() {
  if (!$('calAuto').checked || !S.pipe || !S.pipe.fitter) return;
  S.calTick = (S.calTick || 0) + 1; if (S.calTick % 120) return;
  const r = S.pipe.fitter.result(); if (!r.okDecel && !r.okBounce) return;
  const p = REAL_PHYSICS, before = [p.a, p.E];
  setPhysics({ a: r.okDecel ? r.a : undefined, E: r.okBounce ? r.E : undefined });
  if (Math.abs(p.a - before[0]) > 0.002 || Math.abs(p.E - before[1]) > 0.01) { calKv(); const act = profiles.active(); if (act) profiles.save(act, { physics: { a: +p.a.toFixed(4), b: p.b, E: +p.E.toFixed(3) } }); }
}
function wireCal() {
  $('calSave').onclick = calSaveProfile;
  $('calLoad').onclick = () => { const n = $('calList').value; if (n && calApply(n)) flash(`Loaded “${n}”`); };
  $('calCopy').onclick = async () => {
    const name = ($('calName').value || '').trim() || profiles.active(), p = name && profiles.get(name); if (!p) { flash('Save the table first (Save table), then copy it.'); return; }
    const { created, updated, ...rest } = p, text = JSON.stringify(rest);
    try { await navigator.clipboard.writeText(text); flash(`Copied “${name}”. Paste it into a message, or into Paste on another browser.`); } catch (e) { window.prompt('Copy this text (Ctrl/Cmd+C):', text); }
  };
  $('calPaste').onclick = () => {
    const text = window.prompt('Paste the copied table settings here:'); if (!text) return;
    try { const o = JSON.parse(text); if (!o || typeof o !== 'object' || !o.table) throw new Error('not a table'); const name = String(o.name || $('calName').value || 'Pasted table').slice(0, 40); delete o.name; profiles.save(name, o); calApply(name); flash(`Added “${name}”.`); }
    catch (e) { flash('That did not look like copied table settings.'); }
  };
  $('calDel').onclick = () => { const n = $('calList').value; if (n) { profiles.remove(n); if (profiles.active() === n) profiles.setActive(''); calKv(); } };
  $('calSize').onclick = () => {
    if (!S.pipe.started) { $('calSizeMsg').textContent = 'Press Start first, with the balls racked.'; return; }
    const r = scaleCheck(S.pipe.tracker.tracks, S.table, S.pipe.tracker.r); S.sizeCheck = r;
    $('calSizeMsg').innerHTML = `<span class="${r.ok === true ? 'ok' : r.ok === false ? 'bad' : ''}">${r.note}</span>`;
    $('calSizeFix').classList.toggle('hide', !(r.ok === false && r.suggest && r.suggest !== S.table));
    if (r.ok === false && r.suggest) $('calSizeFix').textContent = `Switch to ${r.suggest.replace('ft', ' ft')}`;
  };
  $('calSizeFix').onclick = () => { const r = S.sizeCheck; if (!r || !r.suggest) return; $('selTable').value = r.suggest; $('selTable').onchange(); $('calSizeFix').classList.add('hide'); $('calSizeMsg').textContent = `Switched to ${r.suggest.replace('ft', ' ft')}. Press Start again and re-check.`; };
  $('calRoll').onclick = () => { if (!S.pipe.started) { $('calRollMsg').textContent = 'Press Start first.'; return; } S.cal = { t0: performance.now() }; S.pipe.fitter.reset(); calRollStatus(); };
  $('calApply').onclick = () => {
    const r = S.pipe.fitter.result();
    if (!r.okDecel && !r.okBounce) { $('calRollMsg').innerHTML = '<span class="bad">Not enough rolls measured yet.</span> Hit the cue ball a few more times.'; return; }
    setPhysics({ a: r.okDecel ? r.a : undefined, E: r.okBounce ? r.E : undefined }); S.cal = null; calKv();
    $('calRollMsg').innerHTML = `<span class="ok">Applied:</span> rolling friction ${REAL_PHYSICS.a.toFixed(3)} m/s²${r.okDecel ? '' : ' (default, not enough rolls)'}, cushions keep ${Math.round(REAL_PHYSICS.E * 100)}%${r.okBounce ? '' : ' (default, no bounce seen)'}. Press “Save table” to keep it.`;
  };
  $('calBalls').onclick = () => {
    if (!S.pipe.started) { $('calBallsMsg').textContent = 'Press Start first, with the balls racked.'; return; }
    const b = learnBalls(S.pipe.tracker), n = Object.keys(b).length;
    if (n < 8) { $('calBallsMsg').innerHTML = '<span class="bad">Only ' + n + ' balls are tracked right now. Rack the balls and start again.</span>'; return; }
    S.priorApp = b; S.pipe.priorApp = b; S.pipe.tracker.priorApp = b; calKv(); $('calBallsMsg').innerHTML = `<span class="ok">Learned ${n} balls.</span> Press “Save table” to keep them.`;
  };
  { const qp = new URLSearchParams(location.search).get('calprofile');          // dev/test hook: ?calprofile=9ft,0.12,0.7
    if (qp) { const [t, a, E] = qp.split(','); profiles.save('Test table', { table: t, physics: { a: +a, b: 0.04, E: +E }, balls: {} }); profiles.setActive('Test table'); } }
  for (const [n, v] of Object.entries(PRESETS)) if (!profiles.get(n)) profiles.save(n, v);       // built-in tables: added once, never over a table the user saved
  const act = profiles.active(); if (act && profiles.get(act)) calApply(act); else calKv();
}

// ---------------------------------------------------------------------------------------------- guide, status strip, phone navigation
function guideState() {
  if (S.mode === 'sim' && new URLSearchParams(location.search).has('guidesim')) return S.pipe && S.pipe.started ? { done: true } : null;   // test hook
  if (S.mode === 'sim' || !S.pipe) return null;
  if (S.pipe.started) return { done: true };
  if (S.mode === 'camera' && !S.stream) return { n: 1, text: 'Hold the phone (or mount the camera) straight above the table so all four cushions are in view.', btn: 'Start camera', act: () => startCamera() };
  if (S.mode === 'video' && !S.videoLoaded) return { n: 1, text: 'Pick a video of a pool table filmed from directly above.', btn: 'Choose video', act: () => $('fileVid').click() };
  if (!S.pipe.calibrated) return { n: 2, text: 'Find the table. Line the green outline up with the cushion edges, dragging the corner handles if it is off.', btn: 'Find table', act: () => autoDetect() };
  return { n: 3, text: 'Set the balls out (a full rack works best), keep hands clear, then start.', btn: 'Rack & start', act: () => $('btnStart').click() };
}
function renderGuide() {
  const g = guideState(), guide = $('guide'), strip = $('strip');
  if (!g) { guide.hidden = true; strip.hidden = true; return; }
  if (g.done) {
    guide.hidden = true; strip.hidden = false;
    const t = ($('banner').textContent || '').trim(); $('stripText').textContent = t && t !== 'Waiting to start…' ? t : 'Tracking the table';
    if (!S.viewAuto) { S.viewAuto = true; setView('top'); }          // once play starts, the clean table view is the one to watch
    return;
  }
  S.viewAuto = false; strip.hidden = true; guide.hidden = false; S.guideAct = g.act;
  $('guideStep').textContent = `Step ${g.n} of 3`; $('guideText').textContent = g.text; $('guideBtn').textContent = g.btn;
}
function setView(v) { document.body.dataset.view = v; document.querySelectorAll('#mvSeg button').forEach((b) => b.classList.toggle('on', b.dataset.v === v)); }
function setSection(sec) { document.body.dataset.sec = sec; document.querySelectorAll('#botnav button').forEach((b) => b.classList.toggle('on', b.dataset.sec === sec)); window.scrollTo(0, 0); }
function wireNav() {
  document.querySelectorAll('#botnav button').forEach((b) => b.addEventListener('click', () => setSection(b.dataset.sec)));
  document.querySelectorAll('#mvSeg button').forEach((b) => b.addEventListener('click', () => { S.viewAuto = true; setView(b.dataset.v); }));
  $('guideBtn').onclick = () => { if (S.guideAct) S.guideAct(); setTimeout(renderGuide, 250); };
  $('strip').onclick = () => setSection('play');
  $('stripRack').onclick = (e) => { e.stopPropagation(); $('btnStart').click(); };
  { const qp = new URLSearchParams(location.search); setSection(['play', 'setup', 'people', 'more'].includes(qp.get('sec')) ? qp.get('sec') : 'play'); setView(qp.get('view') === 'top' ? 'top' : 'cam'); }
  setInterval(renderGuide, 400); renderGuide();
}

function wire() {
  wireNav(); wireBug(); wireCal(); wireProfiles(); wireMoved(); wireDrill(); wireClips();
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  const openSim = () => { setMode('sim'); setSection('play'); };
  $('guideDemo').onclick = openSim; $('btnOpenSim').onclick = openSim; $('btnCloseSim').onclick = () => { setMode('camera'); setSection('play'); };
  document.querySelectorAll('#viewSeg button').forEach((b) => b.addEventListener('click', () => { S.view = b.dataset.v; document.querySelectorAll('#viewSeg button').forEach((x) => x.classList.toggle('on', x === b)); }));
  $('btnAuto').onclick = () => autoDetect(true);
  $('btnStart').onclick = () => { if (S.mode === 'sim') { S.sim.newGame(); S.simT = 0; S.img = S.cam.render(); S.pipe = new Pipeline(S.table, { vision: { warpW: S.quality, cushion: 0.05 } }); S.pipe.calibrate(S.img); S.pipe.start(S.img, 0); S.pipe.game.players[0].name = $('nm0').value; S.pipe.game.players[1].name = $('nm1').value; } else startTracking(); };
  $('selTable').onchange = () => {
    S.table = $('selTable').value;
    if (S.mode === 'sim') setupSim(); else { makePipe(); topSize(); if (S.img) autoDetect(); }
  };
  $('selQuality').onchange = () => { S.quality = +$('selQuality').value; S.pipe.setQuality(S.quality); if (S.img) { S.pipe.calibrate(S.img, S.pipe.vision.quad); if (S.mode === 'sim') S.pipe.start(S.img, S.simT); } };
  $('numCushion').onchange = () => { S.pipe.vision.cushion = (+$('numCushion').value || 0) / 1000; };
  $('btnPause').onclick = () => { S.paused = !S.paused; $('btnPause').textContent = S.paused ? 'Resume' : 'Pause'; };
  $('selSpeed').onchange = () => { S.speed = +$('selSpeed').value; };
  $('chkAuto').onchange = () => { if (S.sim) S.sim.autoplay = $('chkAuto').checked; };
  $('chkPerson').onchange = () => { if (S.sim) S.sim.personAmount = $('chkPerson').checked ? 1 : 0; };
  $('btnNewSim').onclick = setupSim;
  $('rngNoise').oninput = () => { if (S.cam) S.cam.noise = +$('rngNoise').value; };
  $('rngShadow').oninput = () => { if (S.cam) S.cam.shadow = +$('rngShadow').value; };
  $('btnCam').onclick = () => (S.stream ? stopCamera() : startCamera());
  $('raw').parentElement.addEventListener('click', () => { if (S.mode === 'camera' && !S.stream) startCamera(); else if (S.mode === 'video' && !S.videoLoaded) $('fileVid').click(); });   // tapping the empty view starts the camera / opens the file picker
  $('selCam').onchange = startCamera;
  wireLens();
  THEME.picker($('themePick'), (id) => { S.tc = THEME.apply(id); });
  S.tourn = TN.load(); renderTourn();
  const addName = () => { const v = $('tnAdd').value.trim(); if (v && !S.tnDraft.some((n) => n.toLowerCase() === v.toLowerCase())) S.tnDraft.push(v); $('tnAdd').value = ''; renderTourn(); $('tnAdd').focus(); };
  $('tnAddBtn').onclick = addName; $('tnAdd').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addName(); } };
  $('tnStart').onclick = () => { if ($('tnAdd').value.trim()) addName(); const t = TN.create($('tnName').value.trim(), S.tnDraft, $('tnFormat').value, +$('tnBest').value, $('tnShuffle').checked); if (!t) return flash('Add at least two different names.'); S.tourn = t; S.tnDraft = []; TN.save(t); renderTourn(); loadNextFixture(); };
  S.fun = initFun({
    pocketPos: (k) => { const { L, W } = tableDims(), pk = [[0, 0], [L / 2, 0], [L, 0], [0, W], [L / 2, W], [L, W]][k]; if (!pk) return null; const [px, py] = toTop(pk[0], pk[1]), b = top.getBoundingClientRect(); return { x: b.left + px * b.width / top.width, y: b.top + py * b.height / top.height }; },
    ballColor: (id) => ballCss(+id), uk: () => BALLSET.name === 'uk',
  });
  try { const f = JSON.parse(localStorage.getItem('pb.fun') || '{}'); $('chkParty').checked = !!f.party; $('chkSound').checked = !!f.sound; S.fun.setParty(!!f.party); } catch (e) { /* ignore */ }
  const saveFun = () => { try { localStorage.setItem('pb.fun', JSON.stringify({ party: $('chkParty').checked, sound: $('chkSound').checked })); } catch (e) { /* ignore */ } };
  $('chkParty').onchange = () => { S.fun.setParty($('chkParty').checked); saveFun(); };
  $('chkSound').onchange = () => { S.fun.setSound($('chkSound').checked); saveFun(); };
  $('btnFun').onclick = () => S.fun.preview();
  $('logo').onclick = () => playIntro();
  $('btnFlip').onclick = () => { S.flip = !S.flip; S.img = null; };
  $('fileVid').onchange = (e) => loadVideo(e.target.files[0]);
  $('btnVidPlay').onclick = () => { S.stepAll = false; $('chkVidAll').checked = false; if (S.video.paused) S.video.play(); else S.video.pause(); };
  $('selVidSpeed').onchange = () => { S.video.playbackRate = +$('selVidSpeed').value || 1; };
  // seek bar: drag to move through the video; the tracker is told the picture jumped so it re-reads the table instead of seeing a "shot"
  const fmt = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`; let seeking = false;
  const seek = $('vidSeek');
  seek.addEventListener('pointerdown', () => { seeking = true; }); seek.addEventListener('pointerup', () => { seeking = false; }); seek.addEventListener('change', () => { seeking = false; });
  seek.oninput = () => { const d = S.video.duration; if (!d || !isFinite(d)) return; S.video.currentTime = (+seek.value / 1000) * d; $('vidTime').textContent = `${fmt(S.video.currentTime)} / ${fmt(d)}`; if (S.pipe && S.pipe.started) { S.pipe.settle = Math.max(S.pipe.settle || 0, 36); S.pipe.sceneRef = null; } };
  setInterval(() => { const d = S.video.duration; if (S.mode !== 'video' || !d || !isFinite(d)) return; if (!seeking) seek.value = Math.round(1000 * S.video.currentTime / d); $('vidTime').textContent = `${fmt(S.video.currentTime)} / ${fmt(d)}`; }, 250);
  $('btnVidStep').onclick = () => { S.stepAll = false; $('chkVidAll').checked = false; S.video.pause(); S.video.currentTime = Math.min(S.video.duration || 1e9, S.video.currentTime + (S.vfDt || 1 / 30)); };
  $('chkVidAll').onchange = () => { S.stepAll = $('chkVidAll').checked; if (S.stepAll) { S.video.pause(); S.video.currentTime += S.vfDt || 1 / 30; } };
  for (const i of [0, 1]) $('nm' + i).oninput = () => { S.pipe.game.players[i].name = $('nm' + i).value; renderGame(); };
  $('btnExport').onclick = () => {
    const data = { exported: new Date().toISOString(), table: S.table, results: S.pipe.results.map((x) => ({ shot: x.rec, outcome: { foul: x.res.foul, reasons: x.res.reasons, message: x.res.message } })), log: S.pipe.log };
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, (k, v) => (k === 'events' ? undefined : v), 2)], { type: 'application/json' })); a.download = 'pool-session.json'; a.click();
  };

  // corner dragging on the camera view
  const rawPt = (e) => { const b = raw.getBoundingClientRect(); return [(e.clientX - b.left) * raw.width / b.width, (e.clientY - b.top) * raw.height / b.height]; };
  raw.addEventListener('pointerdown', (e) => {
    const q = S.pipe.vision.quad; if (!q) return;
    const [x, y] = rawPt(e); let best = -1, bd = 36 * raw.width / 960;
    curveHandles().forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) { S.drag = best; raw.setPointerCapture(e.pointerId); }
  });
  raw.addEventListener('pointermove', (e) => {
    if (S.drag < 0) return; const pt = rawPt(e), w = raw.width, h = raw.height;
    if (S.drag >= 4) {              // an edge midpoint: the curve passes through the handle, so the control point is twice as far out as the handle is from the chord
      const i = S.drag - 4, [a, b] = [[0, 1], [1, 2], [3, 2], [0, 3]][i], c = S.curve.c; S.curve.m[i] = [2 * pt[0] / w - (c[a][0] + c[b][0]) / 2, 2 * pt[1] / h - (c[a][1] + c[b][1]) / 2]; return;
    }
    const q = S.pipe.vision.quad.map((p) => p.slice()); q[S.drag] = pt; S.pipe.vision.setQuad(q);
    if (S.curve) { const old = S.curve.c[S.drag], nw = [pt[0] / w, pt[1] / h]; S.curve.c[S.drag] = nw; S.curve.m = S.curve.m.map((m, i) => { const [a, b] = [[0, 1], [1, 2], [3, 2], [0, 3]][i]; return a === S.drag || b === S.drag ? [m[0] + (nw[0] - old[0]) / 2, m[1] + (nw[1] - old[1]) / 2] : m; }); }
  });
  const endDrag = () => { if (S.drag < 0) return; S.drag = -1; if (S.img) { S.pipe.calibrate(S.img, S.pipe.vision.quad); if (S.mode === 'sim') S.pipe.start(S.img, S.simT); } };
  raw.addEventListener('pointerup', endDrag); raw.addEventListener('pointercancel', endDrag);

  // manual shots in the simulator
  const topPt = (e) => { const b = top.getBoundingClientRect(); return fromTop((e.clientX - b.left) * top.width / b.width, (e.clientY - b.top) * top.height / b.height); };
  top.addEventListener('pointerdown', (e) => {
    if (S.drillSetup) { const [x, y] = topPt(e); drillClick(x, y); return; }
    if (!S.sim || S.sim.autoplay) return;
    const [x, y] = topPt(e), cb = S.sim.world.balls[0];
    if (cb.pocketed || (S.sim.truth.ballInHand && Math.hypot(x - cb.x, y - cb.y) > 0.3)) { if (S.sim.state === 'idle') S.sim.placeCue(x, y); return; }
    if (Math.hypot(x - cb.x, y - cb.y) < 0.35) { S.aim = [x, y]; top.setPointerCapture(e.pointerId); }
  });
  top.addEventListener('pointermove', (e) => { if (S.aim) S.aim = topPt(e); });
  top.addEventListener('pointerup', () => {
    if (!S.aim) return; const cb = S.sim.world.balls[0], dx = cb.x - S.aim[0], dy = cb.y - S.aim[1], len = Math.hypot(dx, dy);
    if (len > 0.03) S.sim.playerShot(Math.atan2(dy, dx), Math.min(8, len * 12));
    S.aim = null;
  });
  document.addEventListener('visibilitychange', async () => { if (!document.hidden && S.stream && 'wakeLock' in navigator) { try { S.wake = await navigator.wakeLock.request('screen'); } catch (e) { /* ignore */ } } });
}

wire();
setupSim();
{
  // the camera page is the front door; ?mode=sim (or any of the simulator test hooks) keeps the simulator
  const q = new URLSearchParams(location.search), m = q.get('mode'), hooks = ['ff', 'nudge', 'profiles', 'cliptest', 'drill', 'hold'].some((k) => q.has(k));
  if (m === 'camera' || m === 'video') setMode(m); else if (!m && !hooks) setMode('camera');
  else { document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.mode === 'sim')); $('tabSim').hidden = false; $('btnOpenSim').hidden = true; $('btnCloseSim').hidden = false; $('guideDemo').hidden = true; }   // staying on the simulator: show and highlight its tab
}
if ('serviceWorker' in navigator && location.protocol.startsWith('http') && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') navigator.serviceWorker.register('sw.js').catch(() => {});
window.__pool = S; // for debugging and tests
// ?ff=SECONDS runs the simulator ahead before the first frame is shown (handy for screenshots and tests)
{
  const ff = +new URLSearchParams(location.search).get('ff') || 0;
  for (let i = 0; i < ff * 30 && S.sim; i++) { S.sim.step(DT); S.simT += DT; S.img = S.cam.render(); if (S.pipe.started) S.pipe.process(S.img, S.simT); }
  if (new URLSearchParams(location.search).has('nudge') && S.sim) {   // demo/test: shove a ball between shots
    const step = () => { S.sim.step(DT); S.simT += DT; S.img = S.cam.render(); if (S.pipe.started) S.pipe.process(S.img, S.simT); };
    for (let i = 0; i < 900 && !(S.sim.state === 'idle' && S.sim.stateT < 0.1); i++) step();
    $('btnNudge').click(); for (let i = 0; i < 16; i++) step();
  }
  if (ff) { S.paused = new URLSearchParams(location.search).has('hold'); updateUI(performance.now()); }
}
if (new URLSearchParams(location.search).has('profiles')) $('profOpen').click();
if (new URLSearchParams(location.search).has('cliptest')) setTimeout(async () => {   // self-test: encode the last 2.5 s and report each stage in the title
  document.title = `CLIP stage1 frames=${CLIP.frames.length} mime=${JSON.stringify((window.MediaRecorder && ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm'].map((m) => MediaRecorder.isTypeSupported(m))))}`;
  if (!new URLSearchParams(location.search).get('cliptest').includes('enc')) return;
  try { const out = await CLIP.save(performance.now() - 2500, performance.now()); document.title += out && out.blob ? ` | OK ${out.ext} ${out.blob.size} bytes` : ' | FAIL ' + (out && out.error); } catch (e) { document.title += ' | ERR ' + e.message; }
}, 4000);
requestAnimationFrame(loop);
if (new URLSearchParams(location.search).has('autocam')) setTimeout(() => startCamera(), 300);   // dev/test hook (needs a fake device)
if (introWanted()) playIntro();
