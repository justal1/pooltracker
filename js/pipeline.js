// Glue: frame -> calibration/warp -> detection -> tracker -> rules. Used by the app and by the tests.
import { TableVision } from './vision.js';
import { applyH } from './geometry.js';
import { Tracker } from './tracker.js';
import { Game } from './rules.js';
import { TABLES } from './sim.js';
import { AimTracker } from './aim.js';
import { completeRack } from './rack.js';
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
      quad = info.quad;
    }
    this.vision.setQuad(quad);
    this.vision.warp(img);
    this.vision.updateCloth();
    if (info) this.refineEdges(img);          // only an automatic outline is refined: a quad the user set or loaded is left alone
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
    if (BALLSET.name === 'uk' && rk.fit && rk.fit.matched >= 12 && dets.length >= 14) {       // a racked table: the cue ball is the one ball that is not part of the cluster
      const lone = dets.filter((d) => !d.weak && dets.filter((o) => o !== d && Math.hypot(o.x - d.x, o.y - d.y) < 3.4 * this.tracker.r).length < 2);
      if (lone.length === 1 && lone[0].feat && lone[0].feat.white >= 0.35) cueDet = lone[0];
    }
    if (BALLSET.name === 'uk') ukRelabel(dets, cueDet);
    const ids = this.tracker.init(dets, t, rk.fit && rk.fit.matched >= 12 ? rk.centre : -1); this.startCount = ids.length; this.tracker.markCueAmbiguity(BALLSET.name === 'uk' && !cueDet);       // known from the rack (the lone ball): nothing to guess this.model.reset(); this.audit.reset();
    this.game.reset();
    this.results = []; this.log = [];
    this.practice = { shots: 0, pots: 0, streak: 0, best: 0, scratches: 0, cleared: null };
    if (this.drill) { this.drill.attempts = 0; this.drill.made = 0; this.drill.zoneHits = 0; this.drill.last = null; }
    this.stats = { shots: 0, pots: 0, fouls: 0, maxSpeed: 0, hits: 0 };
    this.started = true; this.pendingRack = false; this.lastDets = dets; this.sceneRef = null; this.held = false; this.settle = 0;
    this.addLog(t, `Tracking started: ${ids.length} balls identified`);
    return { dets, ids };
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
    if (v.bigMoving) dets = dets.filter((d) => !d.big && !d.hand);       // a person or a bag walking over the table is not a set of balls
    this.lastDets = dets;
    this.tracker.restScale = v.par ? 2.4 : 1;        // tilted view: stopped balls wobble by millimetres, not tenths of one
    // stay quiet until the picture has actually stopped changing: while the exposure settles, ball centres slide by centimetres and would look like shots
    if (this.compSeen) { this.qwait = 90; this.compSeen = false; }
    else if (this.qwait > 0) {
      const snap = this.tracker.tracks.filter((tr) => tr.status === 'active').map((tr) => [tr.id, tr.x, tr.y]);
      (this._qh ||= []).push(snap); if (this._qh.length > 10) this._qh.shift();
      let drift = 0; if (this._qh.length >= 10) for (const [id, x, y] of this._qh[0]) { const q = this._qh[9].find((a) => a[0] === id); if (q) drift = Math.max(drift, Math.hypot(q[1] - x, q[2] - y)); }
      this.qwait = this._qh.length >= 10 && drift < 0.004 && Math.abs((this.sceneRatio || 1) - 1) < 0.03 ? 0 : this.qwait - 1;
    } else this._qh = null;
    this.tracker.quiet = !!(this.settle || this.qwait > 0);
    const events = this.tracker.update(dets, t, (x, y, r) => Math.max(v.fgAt(x, y, r), v.presentAt(x, y, r)));
    this.model.update(this.tracker, t, (x, y, r) => Math.max(v.fgAt(x, y, r), v.presentAt(x, y, r)));
    if (this.fitting !== false) this.fitter.observe(this.tracker, t);
    if (room && room.valid && this.started && room.events.includes('arrive')) this.tracker.playerArrived(events, t);     // someone stepped up to the table: whatever was rolling has stopped
    if (this.started && !this.settle && this.frameNo % 15 === 0) this.tracker.checkBlack(events, t);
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
        const ids = this.tracker.init(rk2.dets, t, rk2.fit && rk2.fit.matched >= 12 ? rk2.centre : -1); this.startCount = ids.length; this.model.reset(); this.audit.reset(); this.game.reset(); this.pendingRack = false; this.gameNo++; this.restartIdx = this.results.length;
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
function ukRelabel(dets, cueDet = null) {
  const white = dets.filter((d) => d.feat && !d.weak && d.feat.white >= 0.4 && Math.max(d.scores[0], d.scores[9]) > 0.15 && Math.max(...d.scores.slice(1, 8)) < 0.3);
  if (!white.length) return;
  white.sort((a, b) => (a.feat.cream + a.feat.warm) - (b.feat.cream + b.feat.warm));
  if (cueDet) { const k = white.indexOf(cueDet); if (k >= 0) white.splice(k, 1); white.unshift(cueDet); }
  white.forEach((d, i) => { d.scores = new Float32Array(16); if (i === 0) d.scores[0] = 1; else for (let k = 9; k <= 15; k++) d.scores[k] = 0.9; d.best = 1; });
}
