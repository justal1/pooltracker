// Glue: frame -> calibration/warp -> detection -> tracker -> rules. Used by the app and by the tests.
import { TableVision } from './vision.js';
import { applyH } from './geometry.js';
import { Tracker } from './tracker.js';
import { Game } from './rules.js';
import { TABLES } from './sim.js';
import { AimTracker } from './aim.js';
import { completeRack, rackSites } from './rack.js';
import { BALLSET, setBallSet } from './ballset.js';
import { classify } from './vision.js';
import { TableModel } from './model.js';
import { PhysicsFitter } from './calib.js';
import { TableAudit } from './audit.js';
import { RoomWatch } from './room.js';
import { BALL_R } from './ballset.js';

export class Pipeline {
  constructor(tableName = '9ft', opts = {}) {
    this.opts = opts;
    this.setTable(tableName);
    this.game = new Game(opts.names);
    this.gameNo = 0; this.restartIdx = 0;
    this.mode = 'match';     // 'match' = two-player 8-ball, 'practice' = solo, no rules
    this.practice = { shots: 0, pots: 0, streak: 0, best: 0, scratches: 0, cleared: null };
    this.drill = null;       // { ball, pocket, zone: {x, y, r} | null, attempts, made, zoneHits, last }
    this.frameNo = 0;
    this.aimTracker = new AimTracker();
    this.aimInfo = null;
    this.results = [];      // rules outcomes
    this.log = [];          // human-readable events
    this.pendingRack = false;
    this.lastDets = []; this.unknown = [];
    this.stats = { shots: 0, pots: 0, fouls: 0, maxSpeed: 0, hits: 0 };
  }

  setTable(name) {
    const { L, W } = TABLES[name];
    this.tableName = name; this.L = L; this.W = W;
    this.vision = new TableVision(L, W, this.opts.vision || {});
    this.tracker = new Tracker(L, W, this.opts.tracker || {}); this.tracker.priorApp = this.priorApp || null;
    this.model = new TableModel(L, W);
    this.fitter = new PhysicsFitter(L, W, this.tracker.r); this.audit = new TableAudit(); this.room = new RoomWatch(); this.roomEvents = [];
    this.calibrated = false; this.started = false;
  }

  /** Change the working resolution of the top-down warp (smaller = faster on phones). */
  setQuality(warpW) {
    this.opts.vision = { ...(this.opts.vision || {}), warpW };
    const quad = this.vision.quad, cushion = this.vision.cushion;
    this.vision = new TableVision(this.L, this.W, { ...this.opts.vision, cushion });
    if (quad) this.vision.setQuad(quad);
    this.started = false;
  }

  /** Find the table in the frame and set up warping + cloth reference. */
  calibrate(img, quad = null) {
    let info = null;
    if (!quad) {
      info = this.vision.autoDetect(img);
      if (!info) return null;
      quad = this.vision.quadIsOuter && info.outer ? info.outer : info.quad;
    }
    this.vision.setQuad(quad);
    this.vision.warp(img);
    this.vision.updateCloth();
    if (info && !this.vision.quadIsOuter) this.refineEdges(img);          // only an automatic outline is refined: a quad the user set or loaded is left alone
    this.calibrated = true;
    return info || { quad, confidence: 1 };
  }

  /** (Re)initialise identities from the current frame, e.g. a freshly racked table. */
  /** Auto ball set: a spots-and-stripes set has exactly one white ball. Three or more white-looking balls means reds and yellows
   *  (the cream yellows read as white under bright light). Rescore the detections under the chosen set. */
  pickBallSet(dets) {
    const live = dets.filter((d) => d.feat && !d.weak);
    // spots and stripes have blue, green and purple balls; a reds-and-yellows set never does
    const other = live.filter((d) => d.feat.chroma > 0.25 && ((d.feat.hue > 215 && d.feat.hue < 305) || (d.feat.hue > 95 && d.feat.hue < 165))).length;
    const whites = live.filter((d) => classify(d.feat, 'us')[0] > 0.5).length;
    const reds = live.filter((d) => d.feat.chroma > 0.1 && (d.feat.hue > 315 || d.feat.hue < 12)).length;
    const pick = other >= 2 ? 'us' : (whites >= 3 || (reds >= 2 && other === 0)) ? 'uk' : (other === 0 && BALLSET.name === 'uk') ? 'uk' : 'us';
    this.autoSet = pick;
    if (pick === BALLSET.name) return;
    setBallSet(pick);
    for (const d of dets) if (d.feat) { d.scores = classify(d.feat); let mx = 0; for (const v of d.scores) if (v > mx) mx = v; d.best = mx; d.weak = mx < 0.08; }
  }

  /** Tilted views only: nudge each edge of the table outline until the warped view's border meets the cloth (no cushion face inside it). */
  refineEdges(img) {
    const v = this.vision; if (!v.quad) return null;
    v.par = undefined; v.warp(img); if (!v.buildParallax()) return null;         // overhead views are already accurate to under a pixel
    const log = [];
    for (let it = 0; it < 2; it++) {
      v.warp(img); const e = v.edgeStrips(), big = Math.max(e.l, e.r, e.t, e.b); log.push(e);
      if (big < 2) break;
      const { ww, wh } = v, cap = (x) => Math.min(x, 0.1 * ww), L = cap(e.l), R = cap(e.r), T = Math.min(e.t, 0.15 * wh), B = Math.min(e.b, 0.15 * wh);
      v.setQuad([[L, T], [ww - R, T], [ww - R, wh - B], [L, wh - B]].map(([x, y]) => applyH(v.H, x, y)));
    }
    v.warp(img); v.updateCloth(); this.edgeLog = log; return log;
  }

  /** Is the picture still of the table, at about the brightness we calibrated at? Returns {ok, comp}: ok=false means hold everything;
   *  comp=true means exposure has drifted and the picture was rescaled to match. */
  sceneCheck(v) {
    const { ww, wh, data } = v, n = ww * wh, R = [], G = [], B = [];
    for (let p = 0; p < n; p += 37) { const o = p * 4; R.push(data[o]); G.push(data[o + 1]); B.push(data[o + 2]); }
    const med = (a) => Float32Array.from(a).sort()[a.length >> 1], m = [med(R), med(G), med(B)], sum = (m[0] + m[1] + m[2]) || 1, cr = [m[0] / sum, m[1] / sum];
    if (!this.sceneRef) { this.sceneRef = { m, cr, sum }; return { ok: true, comp: false }; }
    const ref = this.sceneRef, ratio = sum / ref.sum, dc = Math.hypot(cr[0] - ref.cr[0], cr[1] - ref.cr[1]);
    this.sceneRatio = ratio;
    if (dc > 0.045 || ratio < 0.5 || ratio > 2.0) return { ok: false, comp: false };       // covered, or something that is not cloth fills the view
    if (ratio < 0.9 || ratio > 1.1) {
      const g = [ref.m[0] / (m[0] || 1), ref.m[1] / (m[1] || 1), ref.m[2] / (m[2] || 1)];
      for (let p = 0; p < n; p++) { const o = p * 4; data[o] = Math.min(255, data[o] * g[0]); data[o + 1] = Math.min(255, data[o + 1] * g[1]); data[o + 2] = Math.min(255, data[o + 2] * g[2]); }
      return { ok: true, comp: true };
    }
    ref.m = ref.m.map((q, i) => q + 0.01 * (m[i] - q)); ref.sum = ref.m[0] + ref.m[1] + ref.m[2]; ref.cr = [ref.m[0] / ref.sum, ref.m[1] / ref.sum];
    return { ok: true, comp: false };
  }

  /** Remember what the empty table looks like (cloth, lighting, glare) so the foreground mask is measured against it. */
  captureEmpty(img) { this.vision.warp(img); this.vision.updateCloth(); return this.vision.captureEmpty(); }
  /** Look at the table without starting: how many balls, whether a hand/cue is in view, and whether the balls are the same as the last look. */
  probeStart(img) {
    this.vision.warp(img); this.vision.updateCloth();
    const dets = this.vision.detect().filter((d) => !d.weak), hands = dets.filter((d) => d.hand).length, prev = this.probePrev || [];
    const still = prev.length === dets.length && dets.every((d) => prev.some((q) => Math.hypot(q.x - d.x, q.y - d.y) < 0.012));
    this.probePrev = dets.map((d) => ({ x: d.x, y: d.y }));
    return { n: dets.length, hands, still };
  }

  start(img, t) {
    this.room.reset(); this.roomEvents = [];
    this.vision.warp(img);
    this.vision.updateCloth();
    let dets = this.vision.detect();
    if (this.ballSetMode === 'auto') this.pickBallSet(dets);
    const rk = completeRack(dets, this.vision, BALL_R); dets = rk.dets; this.rackFit = rk.fit; this.rackWhy = rk.why;
    let cueDet = null;
    if (BALLSET.name === 'uk' && rk.fit && rk.fit.matched >= 10 && dets.length >= 14) {       // a racked table: the cue ball is the one ball that is not part of the cluster
      const lone = dets.filter((d) => !d.weak && dets.filter((o) => o !== d && Math.hypot(o.x - d.x, o.y - d.y) < 3.4 * this.tracker.r).length < 2);
      if (lone.length === 1 && lone[0].feat && lone[0].feat.white >= 0.35) cueDet = lone[0];
    }
    if (BALLSET.name === 'uk') ukRelabel(dets, cueDet);
    const ids = this.tracker.init(dets, t, rk.fit && rk.fit.matched >= 10 ? rk.centre : -1); this.startCount = ids.length; this.tracker.markCueAmbiguity(BALLSET.name === 'uk' && !cueDet);       // known from the rack (the lone ball): nothing to guess this.model.reset(); this.audit.reset();
    this.game.reset(); this.rackAcc = {}; this.rackLocked = false; this.protos = null; this.lrn = this.noLearn ? null : (this.lrnSeed || null); this.lrnFresh = false; this.rackSeen = 0; this.jit = null; this.restAuto = 0; this.grpRun = {};
    this.results = []; this.log = [];
    this.practice = { shots: 0, pots: 0, streak: 0, best: 0, scratches: 0, cleared: null };
    if (this.drill) { this.drill.attempts = 0; this.drill.made = 0; this.drill.zoneHits = 0; this.drill.last = null; }
    this.stats = { shots: 0, pots: 0, fouls: 0, maxSpeed: 0, hits: 0 };
    this.started = true; this.pendingRack = false; this.lastDets = dets; this.sceneRef = null; this.held = false; this.settle = 0;
    this.addLog(t, `Tracking started: ${ids.length} balls identified`);
    return { dets, ids };
  }

  /** How much does a resting ball seem to move from frame to frame in THIS camera (noise, compression, a swaying mount)? Measured on the still rack
   *  before the first shot, from the raw detections; the rest threshold is then set just above it. */
  measureJitter() {
    const T = this.tracker; if (T.shot || T.bigMoving) return;
    const acc = this.jit || (this.jit = { prev: {}, steps: [] });
    for (let i = 0; i <= 15; i++) { const tr = T.tracks[i], d = tr.det; if (tr.status !== 'active' || tr.missing > 0 || !d || d.weak || d.synthetic) { delete acc.prev[i]; continue; } const pv = acc.prev[i]; if (pv && pv[2] === d) continue; if (pv) acc.steps.push(Math.hypot(d.x - pv[0], d.y - pv[1])); acc.prev[i] = [d.x, d.y, d]; }
    if (acc.steps.length >= 400) {
      const a = acc.steps.sort((x, y) => x - y), p80 = a[Math.floor(a.length * 0.8)];
      this.restAuto = Math.max(1, Math.min(6, +(1.3 * p80 / 0.0022).toFixed(2)));
      this.addLog(0, `Camera steadiness measured: balls seem to shift ${(p80 * 1000).toFixed(1)} mm per frame when still; rest threshold x${this.restAuto}.`);
    }
  }

  /** A camera hung from a lamp sways, so every resting ball seems to move together by a pixel or two each frame, and nothing ever counts as "still".
   *  The balls known to be resting give the shared shift: take the median of how far each sits from its rest spot (only when most of them agree,
   *  so a real shot never counts), and subtract it from every detection before tracking. */
  stabilise(dets) {
    const T = this.tracker, s = this.vision.s, pairs = [];
    for (const d of dets) {
      if (d.hand || d.big || d.weak) continue;
      let best = null, bd = 0.03;
      for (const tr of T.tracks) { if (tr.status !== 'active' || tr.missing > 0 || tr.restX === undefined) continue; const dist = Math.hypot(d.x - tr.restX, d.y - tr.restY); if (dist < bd) { bd = dist; best = tr; } }
      if (best) pairs.push([d.x - best.restX, d.y - best.restY]);
    }
    this.swayMag = 0; if (pairs.length < 8) return;
    const med = (k) => { const a = pairs.map((q) => q[k]).sort((x, y) => x - y); return a[a.length >> 1]; }, mx = med(0), my = med(1);
    if (pairs.filter((q) => Math.hypot(q[0] - mx, q[1] - my) < 0.003).length < 0.8 * pairs.length) return;      // the balls disagree: something really moved
    this.swayMag = Math.hypot(mx, my); if (this.swayMag < 0.0004 || this.swayMag > 0.008) return;
    for (const d of dets) { d.x -= mx; d.y -= my; if (d.px !== undefined) { d.px -= mx * s; d.py -= my * s; } }
  }

  /** Learn the colours again from the last rack read (the balls as they stood before the break). False when there was no usable rack. */
  relearn() {
    const T = this.tracker, ids = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15].filter((i) => this.rackAcc[i] && this.rackAcc[i].n >= 3 && this.rackAcc[i].c);
    if (ids.length < 14 || !this.rackFit || !this.rackAcc[8]) return false;
    const was = this.noLearn; this.noLearn = false; this.learnColours(this.rackSplit(ids), ids); this.noLearn = was; return !!this.lrn;
  }

  /** Which 7 of the 14 object balls are red, from the accumulated colour scores: top 7 by score, then the two back corners of the triangle must differ. */
  rackSplit(ids) {
    const T = this.tracker;
    const m = {}; for (const i of ids) m[i] = (this.rackAcc[i].r - this.rackAcc[i].y) / this.rackAcc[i].n;
    const order = [...ids].sort((a, b) => m[b] - m[a]), red = new Set(order.slice(0, 7));
    // back corners (sites 10 and 14 of the triangle) must be one red, one yellow
    const f = this.rackFit, sites = rackSites(f.apex[0], f.apex[1], f.angleDeg * Math.PI / 180, T.r), corner = [10, 14].map((k) => ids.reduce((b, i) => (Math.hypot(T.tracks[i].restX - sites[k][0], T.tracks[i].restY - sites[k][1]) < Math.hypot(T.tracks[b].restX - sites[k][0], T.tracks[b].restY - sites[k][1]) ? i : b), ids[0]));
    if (corner[0] !== corner[1] && red.has(corner[0]) === red.has(corner[1])) {
      // flip the less certain corner and the least certain ball of the other colour, so the split stays 7 / 7
      const weak = Math.abs(m[corner[0]]) < Math.abs(m[corner[1]]) ? corner[0] : corner[1], was = red.has(weak);
      const other = ids.filter((i) => red.has(i) !== was && !corner.includes(i)).sort((a, b) => Math.abs(m[a]) - Math.abs(m[b]))[0];
      if (other !== undefined) { if (was) { red.delete(weak); red.add(other); } else { red.add(weak); red.delete(other); } }
    }
    return red;
  }

  /** UK rack: read every ball's colour over all the calm frames before the break, then decide red/yellow for the 14 balls together:
   *  exactly 7 of each, and the two back corners of the triangle differ. A washed-out frame can't fool it, because one ball's score is an average. */
  rackRead(events, t) {
    const T = this.tracker;
    if (events.some((e) => e.type === 'shotStart') || T.shot) {
      const ids = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15].filter((i) => this.rackAcc[i] && this.rackAcc[i].n >= 3 && T.tracks[i].status === 'active');
      if (ids.length < 7 && !events.some((e) => e.type === 'shotStart' && this.rackSeen > 20)) { this.rackSeen = (this.rackSeen || 0) + 1; return; }       // a "shot" in the first few frames after Start is the player settling, not the break: keep reading
      this.rackLocked = true;
      this.lrnWhy = 'ids' + ids.length; if (ids.length !== 14) return;
      const red = this.rackSplit(ids);
      const proto = (list) => { const m = new Float32Array(7); let n = 0; for (const i of list) { const a = this.rackAcc[i]; if (!a || !a.nv) continue; for (let k = 0; k < 7; k++) m[k] += a.v[k] / a.nv; n++; } if (n) for (let k = 0; k < 7; k++) m[k] /= n; return m; };
      const k8 = this.rackAcc[8], vk = new Float32Array(7); if (k8 && k8.n) for (let k = 0; k < 7; k++) vk[k] = k8.v[k] / k8.n;
      const R = proto([...red]), Y = proto(ids.filter((i) => !red.has(i)));
      if (k8 && k8.n >= 3) this.protos = { r: R, y: Y, k: vk, sd: Float32Array.from([0.25, 0.25, 0.2, 0.2, 0.2, 0.2, 0.15]) };
      this.learnColours(red, ids);
      const wrongRed = ids.filter((i) => i > 8 && red.has(i)), wrongYel = ids.filter((i) => i < 8 && !red.has(i));
      for (let k = 0; k < Math.min(wrongRed.length, wrongYel.length); k++) T.swapTracks(wrongRed[k], wrongYel[k]);
      if (wrongRed.length) { events.push({ type: 'rackFix', t, swaps: wrongRed.length }); this.addLog(t, `Rack colours settled: ${wrongRed.length} ball${wrongRed.length > 1 ? 's' : ''} relabelled from the whole pre-break view`); }
      return;
    }
    const dbg = this.rkc || (this.rkc = { calls: 0, moving: 0, ok: 0 }); dbg.calls++;
    if (T.anyMoving()) { dbg.moving++; return; }
    dbg.ok++;
    for (let i = 1; i <= 15; i++) {
      if (i === 8) continue; const tr = T.tracks[i];
      if (tr.status !== 'active' || tr.missing > 0 || !tr.det || !tr.det.feat) continue;
      const sc = classify(tr.det.feat, 'uk'), a = this.rackAcc[i] || (this.rackAcc[i] = { r: 0, y: 0, n: 0 });
      a.r += sc[1]; a.y += sc[9]; a.n++;
      if (tr.det.rgb) { a.c = a.c || [0, 0, 0, 0]; a.c[0] += tr.det.rgb[0]; a.c[1] += tr.det.rgb[1]; a.c[2] += tr.det.rgb[2]; a.c[3]++; }
    }
    const c8 = T.tracks[8];
    if (c8.status === 'active' && c8.missing === 0 && c8.det && c8.det.feat) { const a = this.rackAcc[8] || (this.rackAcc[8] = { n: 0, v: new Float32Array(7) }); a.n++; if (c8.det.rgb) { const q = c8.det.rgb.mean || c8.det.rgb; a.c = a.c || [0, 0, 0, 0]; a.c[0] += q[0]; a.c[1] += q[1]; a.c[2] += q[2]; a.c[3]++; } const v = featVec(c8.det.feat); for (let k = 0; k < 7; k++) a.v[k] += v[k]; }
    for (let i = 1; i <= 15; i++) { const a = this.rackAcc[i]; const tr = T.tracks[i]; if (i === 8 || !a || tr.status !== 'active' || tr.missing > 0 || !tr.det || !tr.det.feat) continue; a.v = a.v || new Float32Array(7); const v = featVec(tr.det.feat); for (let k = 0; k < 7; k++) a.v[k] += v[k]; a.nv = (a.nv || 0) + 1; }
    // learn this video's colours as soon as the still rack has been read for long enough: do not wait for the break, which may be late or missed
    if (!this.lrnFresh && this.frameNo % 15 === 0) {
      const ids = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15].filter((i) => this.rackAcc[i] && this.rackAcc[i].n >= 15 && T.tracks[i].status === 'active');
      if (ids.length === 14 && this.rackAcc[8] && this.rackAcc[8].n >= 15) this.learnColours(this.rackSplit(ids), ids);
    }
  }

  /** Learn this video's own red / yellow / black colours from the settled rack (7 reds, 7 yellows, the 8 in the middle), so a different light, camera or
   *  exposure moves the prototypes instead of breaking fixed thresholds. Colour is compared as two opponent axes (R-B and (R+B)/2-G), which barely
   *  change with brightness. Needs 5 balls of each group with usable samples, and the three groups well apart, or the fixed rules stay in charge. */
  learnColours(red, ids) {
    if (this.noLearn) { this.lrn = null; return; }
    const mean = (list) => { let a = 0, b = 0, n = 0; for (const i of list) { const q = this.rackAcc[i] && this.rackAcc[i].c; if (!q || q[3] < 3) continue; const R = q[0] / q[3], G = q[1] / q[3], B = q[2] / q[3]; a += R - B; b += (R + B) / 2 - G; n++; } return n >= 5 ? [a / n, b / n, n] : null; };
    const R = mean([...red]), Y = mean(ids.filter((i) => !red.has(i))), q8 = this.rackAcc[8] && this.rackAcc[8].c;
    this.lrn = null; this.lrnWhy = 'R' + (R ? R.map(Math.round) : 'x') + ' Y' + (Y ? Y.map(Math.round) : 'x') + ' k8' + (q8 ? q8[3] : 'x');
    if (!R || !Y || !q8 || q8[3] < 3) return;
    const K = [q8[0] / q8[3] - q8[2] / q8[3], (q8[0] + q8[2]) / q8[3] / 2 - q8[1] / q8[3], 1], d = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1]);
    if (d(R, Y) < 25 || d(R, K) < 25 || d(Y, K) < 25) return;                       // groups not clearly apart in this light: keep the fixed rules
    this.lrn = { R, Y, K }; this.lrnFresh = true; this.addLog(0, `Learned this video's ball colours from the rack (${R[2]} red, ${Y[2]} yellow).`);
  }

  /** After the break the red/yellow/black numbers can end up on the wrong balls (they scatter faster than the frame rate can follow).
   *  The rack gave us each group's colour; a settled ball that looks like the other group for many frames in a row swaps numbers with
   *  a ball in the opposite situation. Reds and yellows are interchangeable inside a group, so only the group matters. */
  regroup(events, t) {
    if (this.noRegroup) return;
    const T = this.tracker;
    if (T.shot || T.bigMoving) { this.grpRun = {}; return; }
    // the cue ball wearing a yellow's number: the cue is plain white with no cream tint (a blown-out yellow still has some), and a ball that looks
    // like that, resting, while the cue track is lost or is itself on a tinted ball, IS the cue ball
    const cueLike = (tr) => tr.status === 'active' && tr.missing === 0 && tr.rest && tr.det && tr.det.feat && !tr.det.weak && tr.det.feat.cream < 0.75 && tr.det.feat.white > 0.8;       // (the spots and the light on this part of the table raise the cue's cream a little: yellows stay above 0.78 and far less white)
    if (!this.noCueFix) {
      const cr = this.cueRun || (this.cueRun = {}), c0 = T.tracks[0];
      const c0bad = c0.status === 'active' && (c0.missing > 8 || (c0.missing === 0 && c0.rest && c0.det && c0.det.feat && !c0.det.weak && (c0.det.raw === 'R' || c0.det.raw === 'K' || !cueLike(c0))));
      for (let i = 1; i <= 15; i++) { if (i === 8) continue; cr[i] = c0bad && cueLike(T.tracks[i]) ? (cr[i] || 0) + 1 : 0; }
      const i = Object.keys(cr).map(Number).find((k) => cr[k] >= 8);
      if (i !== undefined && this.frameNo - (this.lastCueSwap || -999) > 90) { this.lastCueSwap = this.frameNo; T.swapTracks(0, i); this.cueRun = {}; events.push({ type: 'regroup', t, a: 0, b: i, cue: true }); this.addLog(t, `The white ball had been numbered ${i}: it is the cue ball.`); return; }
    }
    const group = (i) => (i === 0 ? 'w' : i === 8 ? 'k' : i < 8 ? 'r' : 'y'), want = {}, run = this.grpRun || (this.grpRun = {});
    for (let i = 0; i <= 15; i++) {
      const tr = T.tracks[i];
      if (tr.status !== 'active' || tr.missing > 0 || !tr.rest || !tr.det || !tr.det.feat || tr.det.weak) { run[i] = 0; continue; }
      const rg = tr.det.raw, sc = classify(tr.det.feat, 'uk'), g = rg ? (rg === 'K' ? 'k' : rg === 'R' ? 'r' : (rg === 'P' && cueLike(tr)) ? 'w' : 'y') : (sc[8] > 0.6 ? 'k' : sc[1] > 0.6 ? 'r' : sc[9] > 0.45 ? 'y' : sc[0] > 0.6 ? 'w' : null);
      if (g && g !== group(i)) { run[i] = (run[i] || 0) + 1; want[i] = g; } else run[i] = 0;
    }
    // a ball whose number belongs to the wrong group, with nobody visible to swap with: swap with a lost track of the right group
    // (a ball that was potted or hidden), so the visible ball gets a number from its own group
    const lost = (g) => T.tracks.filter((q) => q.id !== 8 && group(q.id) === g && q.status === 'active' && q.missing > 8).sort((a, b) => b.missing - a.missing);
    const ready = Object.keys(want).map(Number).filter((i) => run[i] >= 6);
    // the black ball is wearing another number: it takes the 8 (whoever had the 8 then gets checked in the next rounds)
    for (const i of ready) {
      if (want[i] === 'k' || group(i) === 'k') continue;
      const mate = ready.find((j) => j !== i && group(j) === want[i] && want[j] === group(i));
      if (mate !== undefined) continue;
      const ghost = lost(want[i])[0];
      if (ghost && ghost.id !== i) { T.swapTracks(i, ghost.id); run[i] = 0; events.push({ type: 'regroup', t, a: i, b: ghost.id, ghost: true }); return; }
    }
    const t8 = T.tracks[8], isSlate = isSlateFeat;
    const blk = ready.find((i) => want[i] === 'k' && i !== 8 && run[i] >= 12);
    if (blk !== undefined && t8.status === 'active' && !(t8.missing === 0 && t8.det && isSlate(t8.det.feat)) && this.frameNo - (this.lastBlkSwap || -999) > 120) {
      this.lastBlkSwap = this.frameNo; T.swapTracks(8, blk); run[8] = run[blk] = 0; events.push({ type: 'regroup', t, a: 8, b: blk }); return; }
    for (const g of ['r', 'y', 'k', 'w']) for (const h of ['r', 'y', 'k', 'w']) {
      if (g >= h) continue;
      const a = ready.filter((i) => group(i) === g && want[i] === h), b = ready.filter((i) => group(i) === h && want[i] === g);
      for (let k = 0; k < Math.min(a.length, b.length); k++) { T.swapTracks(a[k], b[k]); run[a[k]] = run[b[k]] = 0; events.push({ type: 'regroup', t, a: a[k], b: b[k] }); }
    }
  }

  /** Start a drill: pot `ball` in `pocket` (0-5), optionally leaving the cue ball inside zone {x,y,r}. Needs the balls to be tracked. */
  setDrill(spec) {
    if (!spec) { this.drill = null; return null; }
    const T = this.tracker.tracks, cue = T[0], b = T[spec.ball];
    if (!b || b.status !== 'active' || cue.status !== 'active') return null;
    const pos = () => ({ cue: [cue.x, cue.y], ball: [b.x, b.y] });
    this.drill = { ball: spec.ball, pocket: spec.pocket, zone: spec.zone || null, attempts: 0, made: 0, zoneHits: 0, both: 0, streak: 0, last: null, hist: [], home: pos(), setup: pos() };
    this.mode = 'practice';
    return this.drill;
  }
  drillGeom(d) {
    const [cx, cy] = d.setup.cue, [bx, by] = d.setup.ball, [px, py] = this.tracker.pockets[d.pocket];
    const a1 = Math.atan2(by - cy, bx - cx), a2 = Math.atan2(py - by, px - bx);
    const cut = Math.abs(((a2 - a1 + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * 180 / Math.PI;
    return { cut: Math.round(cut), cueDist: Math.hypot(bx - cx, by - cy), potDist: Math.hypot(px - bx, py - by) };
  }

  /** Solo practice: no turns, no fouls. Counts pots and streaks, and scores a called drill if one is set. */
  practiceShot(rec, t) {
    const st = this.practice, pots = rec.pots.filter((i) => i !== 0), scratch = rec.pots.includes(0);
    st.shots++; st.pots += pots.length;
    if (pots.length && !scratch) { st.streak++; st.best = Math.max(st.best, st.streak); } else st.streak = 0;
    if (scratch) st.scratches++;
    let msg = pots.length ? `Potted ${pots.join(', ')}${scratch ? ' (cue ball scratched)' : ''}` : scratch ? 'Cue ball scratched' : rec.firstContact == null ? 'Missed everything' : `Hit ${rec.firstContact}, nothing dropped`;
    const d = this.drill; let attempt = null;
    if (d) {
      d.attempts++;
      const potted = rec.pots.includes(d.ball) && (d.pocket == null || rec.potPockets[d.ball] === d.pocket);
      if (potted) d.made++;
      let inZone = null;
      if (d.zone) { const cue = this.tracker.tracks[0]; inZone = cue.status === 'active' && Math.hypot(cue.x - d.zone.x, cue.y - d.zone.y) <= d.zone.r; if (inZone) d.zoneHits++; }
      if (potted && inZone !== false) { d.both++; d.streak++; } else d.streak = 0;
      d.last = { potted, inZone };
      attempt = { ...this.drillGeom(d), potted, inZone, t: Date.now() };
      d.hist.push(attempt); if (d.hist.length > 60) d.hist.shift();
      msg += ` · drill: ${potted ? 'ball potted' : 'ball not potted'}${inZone === null ? '' : inZone ? ', cue ball in the zone' : ', cue ball missed the zone'}`;
    }
    const left = this.tracker.tracks.filter((x) => x.id > 0 && x.status === 'active').length;
    let cleared = false;
    if (left === 0 && this.tracker.tracks.some((x) => x.id > 0)) { st.cleared = st.shots; cleared = true; msg += ` · table cleared in ${st.shots} shots`; this.pendingRack = true; }
    return { shooter: 0, foul: scratch, reasons: scratch ? ['Cue ball potted'] : [], continues: pots.length > 0, ballInHand: scratch, rerack: false, gameOver: cleared, winner: null, message: msg, pots: rec.pots.slice(), drillAttempt: attempt };
  }

  /** Count the moved ball(s) as a foul by the player at the table. */
  foulDisturbed(t = this.tracker.t) {
    if (this.mode === 'practice' || !this.tracker.disturbed.length) return null;
    const ids = this.tracker.disturbed.map((d) => (d.id === 0 ? 'cue ball' : 'ball ' + d.id)).join(', ');
    const res = this.game.manualFoul(`${ids} moved`);
    const rec = { isBreak: false, firstContact: null, pots: [], potPockets: {}, railAfterContact: false, railBalls: [], events: [], maxSpeed: 0, duration: 0, manual: true };
    this.results.push({ rec, res }); this.stats.fouls++;
    this.addLog(t, res.message, 'foul');
    this.tracker.disturbed = [];
    return res;
  }

  addLog(t, text, kind = 'info') { this.log.push({ t, text, kind }); if (this.log.length > 400) this.log.shift(); }

  process(img, t) {
    this.curImg = img;
    this.frameNo++;
    const v = this.vision;
    v.warp(img);
    const room = v.quad ? this.room.update(img, v.quad, t) : null;      // the room around the table: where is the player?
    this.playerInfo = room;
    for (const e of room ? room.events : []) (this.roomEvents ||= []).push([t, e]);
    // the player covers the lens, or the phone's auto-exposure lurches: nothing we would read off this picture is the table
    const sc = this.started ? this.sceneCheck(v) : { ok: true, comp: false };
    if (!sc.ok) {
      this.held = true; this.settle = 18; this.heldFrames = (this.heldFrames || 0) + 1;
      return { dets: [], events: [], results: [], held: true };
    }
    if (this.held) { this.held = false; this.tracker.reanchor = true; this.tracker.stillFrames = 0; this.tracker.cand = {}; this.audit.reset(); this.addLog(t, `View clear again after ${(this.heldFrames / 30).toFixed(1)} s: carrying on from what was on the table`, 'info'); this.heldFrames = 0; }
    if (sc.comp) { this.settle = Math.max(this.settle || 0, 36); this.compSeen = true; }
    else if (this.settle > 0) this.settle--;
    if (this.frameNo % 150 === 0 && !this.tracker.anyMoving() && !this.settle) v.updateCloth();
    let dets = v.detect();
    if (this.dropRate) dets = dets.filter(() => Math.random() >= this.dropRate);     // stress test: pretend the camera misses some balls each frame
    this.tracker.bigMoving = !!v.bigMoving;
    if (BALLSET.name === 'uk') for (const d of dets) { const p = v.tableToImg(d.x, d.y); if (d.hand || d.big) { d.raw = null; continue; } d.rgb = rawRGB(img, p[0], p[1]); d.raw = rawGroup(img, p[0], p[1], this.lrn, d.rgb); }
    if (BALLSET.name === 'uk' && this.started && !this.tracker.shot && !this.tracker.anyMoving() && !v.bigMoving) {
      // the black's big highlight often makes the detector doubt it ("weak"), though it is a solid, well-covered round blob: accept it
      for (const d of dets) if (!d.hand && !d.big && (d.raw === 'K' || isSlateFeat(d.feat)) && (!d.weak || ((d.cov || 0) >= 0.9 && (d.votes || 0) >= 100))) { d.weak = false; d.scores = new Float32Array(16); d.scores[8] = 0.9; d.best = 0.9; d.slate = true; }
    }
    if (v.bigMoving) dets = dets.filter((d) => !d.big && !d.hand);       // a person or a bag walking over the table is not a set of balls
    this.lastDets = dets;
    this.tracker.restScale = this.restManual > 0 ? this.restManual : this.restAuto || (v.par ? 2.4 : 1);       // manual setting, else measured from this camera's own jitter, else the tilted/overhead default
    // stay quiet until the picture has actually stopped changing: while the exposure settles, ball centres slide by centimetres and would look like shots
    if (this.compSeen) { this.qwait = 90; this.compSeen = false; }
    else if (this.qwait > 0) {
      const snap = this.tracker.tracks.filter((tr) => tr.status === 'active').map((tr) => [tr.id, tr.x, tr.y]);
      (this._qh ||= []).push(snap); if (this._qh.length > 10) this._qh.shift();
      let drift = 0; if (this._qh.length >= 10) for (const [id, x, y] of this._qh[0]) { const q = this._qh[9].find((a) => a[0] === id); if (q) drift = Math.max(drift, Math.hypot(q[1] - x, q[2] - y)); }
      this.qwait = this._qh.length >= 10 && drift < 0.004 && Math.abs((this.sceneRatio || 1) - 1) < 0.03 ? 0 : this.qwait - 1;
    } else this._qh = null;
    this.tracker.quiet = !!(this.settle || this.qwait > 0);
    if (this.started && !this.noSway && this.restAuto >= 1.3) this.stabilise(dets);      // a camera that hangs and sways: take out the shift every ball shares
    // the cue ball has just vanished from where it was resting (struck: at speed it is a smear, not a circle): offer the tracker the smear as the cue ball in flight
    let trackDets = dets;
    const cue0 = this.tracker.tracks[0];
    if (this.started && !this.settle && !v.bigMoving && cue0.status === 'active' && cue0.missing <= 6 && !this.noStreaks && (cue0.missing >= 1 || !dets.some((d) => !d.weak && Math.hypot(d.x - cue0.x, d.y - cue0.y) < 1.2 * this.tracker.r))) {
      const sk = v.findStreaks([cue0.restX * v.s, cue0.restY * v.s]).filter((q) => Math.hypot(q.x - cue0.x, q.y - cue0.y) < 1.0 && !dets.some((d) => !d.weak && Math.hypot(d.x - q.x, d.y - q.y) < 0.8 * this.tracker.r));
      if (sk.length) { this.streakLog = (this.streakLog || 0) + 1; trackDets = dets.concat(sk.slice(0, 1)); (this.streakEvents ||= []).push([t, sk[0].len / v.s]); }
    }
    const events = this.tracker.update(trackDets, t, (x, y, r) => Math.max(v.fgAt(x, y, r), v.presentAt(x, y, r)));
    if (this.started && !this.restAuto && !this.restManual) this.measureJitter();
    this.model.update(this.tracker, t, (x, y, r) => Math.max(v.fgAt(x, y, r), v.presentAt(x, y, r)));
    if (this.fitting !== false) this.fitter.observe(this.tracker, t);
    if (room && room.valid && this.started && room.events.includes('arrive')) this.tracker.playerArrived(events, t);     // someone stepped up to the table: whatever was rolling has stopped
    if (this.started && !this.settle && this.frameNo % 3 === 0) this.tracker.checkBlack(events, t);
    if (this.started && BALLSET.name === 'uk' && this.rackFit && !this.rackLocked) this.rackRead(events, t);
    else if (this.started && BALLSET.name === 'uk' && !this.settle && this.frameNo % 2 === 0) this.regroup(events, t);
    if (this.auditing !== false && !this.settle && !v.bigMoving) for (const e of this.audit.update(this, dets, t)) {
      events.push(e);
      if (e.kind === 'remove') this.addLog(t, `Table check: ball ${e.id === 0 ? '(cue)' : e.id} is not on the table (nothing there), removed`, 'info');
      else if (e.kind === 'move') this.addLog(t, `Table check: ball ${e.id === 0 ? '(cue)' : e.id} was not where I thought, moved it`, 'info');
      else if (e.kind === 'swap') this.addLog(t, `Table check: balls ${e.a} and ${e.b} were the wrong way round, swapped`, 'info');
    }
    // balls seen but not (yet) claimed by any track. Hands and fingers flicker and move; a real ball sits still, so only report
    // an unidentified ball once it has stayed put for ~0.3 s
    {
      const R = this.tracker.r, prev = this._unk || [], next = [];
      for (const d of dets) {
        if (d.hand) continue;          // part of a hand, arm or cue, not a ball
        if (this.tracker.tracks.some((tr) => tr.status === 'active' && tr.missing === 0 && Math.hypot(tr.x - d.x, tr.y - d.y) < 1.3 * R)) continue;
        const p = prev.find((q) => Math.hypot(q.x - d.x, q.y - d.y) < 0.7 * R);
        next.push({ x: d.x, y: d.y, n: p ? p.n + 1 : 1 });
      }
      // the count of balls only goes down: an unidentified ball can only be one of the balls we expect but cannot currently see
      const T = this.tracker.tracks, expected = (this.startCount || 0) - T.filter((tr) => tr.status === 'pocketed').length;
      const visible = T.filter((tr) => tr.status === 'active' && tr.missing === 0).length;
      this._unk = next; this.unknown = next.filter((q) => q.n >= 9).sort((a, b) => b.n - a.n).slice(0, Math.max(0, expected - visible) + 3);   // loose cap: a few spare, so an obvious ball is never left unmarked
    }
    // where is the player aiming? only meaningful while the cue ball sits still and is visible
    const cue = this.tracker.tracks[0];
    this.aimInfo = this.aimTracker.update(v, cue.status === 'active' && cue.missing === 0 && cue.rest && !this.tracker.shot ? { x: cue.x, y: cue.y } : null, this.curImg, t);
    if (this.drill && !this.tracker.shot && (this.tracker.stillFrames || 0) >= 10) {
      const T = this.tracker.tracks, c = T[0], b = T[this.drill.ball];
      if (c.status === 'active' && b.status === 'active' && !c.missing && !b.missing) this.drill.setup = { cue: [c.x, c.y], ball: [b.x, b.y] };
    }
    if (this.aimInfo) this.lastAim = { angle: this.aimInfo.angle, t };
    const out = { dets, events, results: [] };
    for (const e of events) {
      if (e.type === 'hit') { this.stats.hits++; }
      if (e.type === 'pot') { this.stats.pots++; this.addLog(e.t, `Ball ${e.id === 0 ? '(cue)' : e.id} potted, pocket ${e.pocket}`, 'pot'); }
      if (e.type === 'blackFix') this.addLog(e.t, `Black ball: the one tracked as the 8 was bright and ball ${e.from} is the dark one, so I swapped them`, 'info');
      if (e.type === 'cueBound') this.addLog(e.t, 'Cue ball identified: it is the white ball that was struck first', 'info');
      if (e.type === 'idfix') this.addLog(e.t, `Corrected ball identities: ${e.ids.map((i) => (i === 0 ? 'cue' : i)).join(', ')}`, 'info');
      if (e.type === 'disturbed') {
        const handOk = e.id === 0 && (this.mode === 'practice' || this.game.ballInHand || this.tracker.breakPending);
        if (this.mode === 'practice') { this.tracker.disturbed = []; }
        else if (handOk) { this.tracker.disturbed = this.tracker.disturbed.filter((d) => d.id !== 0); }
        else this.addLog(e.t, `Ball ${e.id === 0 ? '(cue)' : e.id} moved ${(Math.hypot(e.to[0] - e.from[0], e.to[1] - e.from[1]) * 100).toFixed(0)} cm without a shot`, 'foul');
        if (this.mode !== 'practice') this.stats.disturbed = (this.stats.disturbed || 0) + (handOk ? 0 : 1);
      }
      if (e.type === 'restored') this.addLog(e.t, `Ball ${e.id === 0 ? '(cue)' : e.id} put back`, 'info');
      if (e.type === 'cueFix') this.addLog(e.t, `The struck ball is the cue ball (was tracking it as ${e.from}): identities swapped`, 'info');
      if (e.type === 'placed') this.addLog(e.t, `Ball ${e.id === 0 ? '(cue)' : e.id} placed on table`, 'info');
      if (e.type === 'shotEnd') {
        if (this.lastAim && this.lastAim.t >= e.t - e.rec.duration - 2) e.rec.aim = this.lastAim.angle;
        const res = this.mode === 'practice' ? this.practiceShot(e.rec, e.t) : this.game.evaluate(e.rec);
        this.results.push({ rec: e.rec, res });
        out.results.push({ rec: e.rec, res });
        this.stats.shots++; if (res.foul) this.stats.fouls++;
        this.stats.maxSpeed = Math.max(this.stats.maxSpeed, e.rec.maxSpeed || 0);
        this.addLog(e.t, res.message + (res.foul ? '' : ''), res.foul ? 'foul' : res.gameOver ? 'win' : 'shot');
        if (res.rerack || res.gameOver) this.pendingRack = true;
      }
    }
    // auto-restart when a new rack appears after a finished game
    if (this.pendingRack && !this.tracker.shot && dets.length >= 15) {
      const inRack = dets.filter((d) => d.x > 0.62 * this.L && Math.abs(d.y - this.W / 2) < 0.22).length;
      if (inRack >= 14) {
        const rk2 = completeRack(dets, this.vision, BALL_R);
        const ids = this.tracker.init(rk2.dets, t, rk2.fit && rk2.fit.matched >= 10 ? rk2.centre : -1); this.startCount = ids.length; this.model.reset(); this.audit.reset(); this.game.reset(); this.pendingRack = false; this.gameNo++; this.restartIdx = this.results.length;
        this.stats.shots = 0;
        this.addLog(t, `New rack detected (${ids.length} balls); new game`, 'info');
        out.restarted = true;
      }
    }
    return out;
  }
}


/** UK set: the cue ball and the yellows are all "white" under strong light. There is exactly one cue ball, so among the whitish balls the
 *  coolest (least cream) one is the cue and the rest are yellows. */
/** Colour group of a ball from the raw camera pixels under its centre (before any contrast enhancement or warping blurs a highlight into it).
 *  K black (a slate: green well above red, blue above red), R red (violet-pink: red and blue both above green), Y yellow (red well above blue),
 *  P pale (bright, no tint: a pale yellow or the cue ball), null if unsure. */
export function rawRGB(img, px, py) {
  // mean colour of the middle of the ball
  const w = img.width, h = img.height, cx = Math.round(px), cy = Math.round(py), rad = Math.max(3, Math.round(w / 275));
  if (cx - rad < 0 || cy - rad < 0 || cx + rad >= w || cy + rad >= h) return null;
  const R = [], G = [], B = [];
  for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) { if (dx * dx + dy * dy > rad * rad) continue; const o = ((cy + dy) * w + cx + dx) * 4; R.push(img.data[o]); G.push(img.data[o + 1]); B.push(img.data[o + 2]); }
  const med = (a) => { const m = a.reduce((t, v) => t + v, 0) / a.length; a.sort((x, y) => x - y); return [a[a.length >> 1], m]; };
  const r = med(R), g = med(G), b = med(B), out = [r[1], g[1], b[1]]; out.mean = out;       // the MEAN: a median was tried for the spotted cue ball but the white 8 on the black ball then wins it and it reads pale
  return out;
}
export function rawGroup(img, px, py, lrn, rgb) {
  rgb = rgb || rawRGB(img, px, py); if (!rgb) return null;
  const [R, G, B] = rgb, [mR, mG, mB] = rgb.mean || rgb;
  if (lrn) {                       // nearest learned colour, but only when clearly nearer than the runner-up and not a bright pale ball
    const o = [R - B, (R + B) / 2 - G], om = [mR - mB, (mR + mB) / 2 - mG], ds = ['K', 'R', 'Y'].map((g) => { const v = g === 'K' ? om : o; return [g, Math.hypot(v[0] - lrn[g][0], v[1] - lrn[g][1])]; }).sort((a, b) => a[1] - b[1]);
    if (!(R > 200 && G > 200 && B > 185) && ds[0][1] < 0.6 * ds[1][1]) return ds[0][0];
  }
  if (mG - mR > 35 && mB > mR + 40) return 'K';
  if ((R + B) / 2 - G >= 12) return 'R';
  if (R - B > 30) return 'Y';
  if (R > 200 && G > 200 && B > 185) return 'P';
  return null;
}

/** The black ball as it looks here: dark slate in nearly the cloth's own hue, no cream, not blown out. */
function isSlateFeat(f) {
  return !!f && f.lr !== undefined && classify(f, 'uk')[8] > 0.6;
}

/** A ball's colour as a small vector: hue-weighted saturation (x, y), chroma, white, cream, brightness, darkness. */
function featVec(f) {
  const h = (f.hue || 0) * Math.PI / 180;
  return Float32Array.from([Math.cos(h) * f.sat, Math.sin(h) * f.sat, f.chroma, f.white, f.cream, f.val, f.dark]);
}

function ukRelabel(dets, cueDet = null) {
  const white = dets.filter((d) => d.feat && !d.weak && d.feat.white >= 0.4 && Math.max(d.scores[0], d.scores[9]) > 0.15 && Math.max(...d.scores.slice(1, 8)) < 0.3);
  if (!white.length) return;
  white.sort((a, b) => (a.feat.cream + a.feat.warm) - (b.feat.cream + b.feat.warm));
  if (cueDet) { const k = white.indexOf(cueDet); if (k >= 0) white.splice(k, 1); white.unshift(cueDet); }
  white.forEach((d, i) => { d.scores = new Float32Array(16); if (i === 0) d.scores[0] = 1; else for (let k = 9; k <= 15; k++) d.scores[k] = 0.9; d.best = 1; });
}
