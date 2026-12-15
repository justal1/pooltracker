// Multi-ball tracker: identity-preserving assignment, rest locking, collision / rail / pocket detection,
// and shot segmentation. Positions are in metres in table coordinates.
import { hungarian, closestApproach, clamp, straighten, straightenEvents, hueDist } from './geometry.js';
import { BALL_R, BALLSET } from './ballset.js';
import { classify } from './vision.js';
import { buildShotRecord } from './rules.js';

// how different two balls look, from the colour features the vision stage already computes (0 = same, ~1 = very different)
function featDist(a, b) {
  if (!a || !b) return 1;
  const both = Math.min(a.chroma, b.chroma);
  return Math.abs(a.white - b.white) + Math.abs(a.dark - b.dark) + 0.5 * Math.abs(a.chroma - b.chroma) + (both > 0.15 ? hueDist(a.hue, b.hue) / 60 : 0);
}
const learn = (tr, f) => {                    // each ball remembers how it actually looks, so tracking works with any ball set and lighting
  if (!tr.app) { tr.app = { ...f }; return; }
  const k = 0.12, a = tr.app; if (f.cream !== undefined) a.cream = a.cream === undefined ? f.cream : a.cream + 0.06 * (f.cream - a.cream); if (f.chue !== undefined) a.chue = a.chue === undefined ? f.chue : a.chue + k * (f.chue - a.chue); a.white += k * (f.white - a.white); a.dark += k * (f.dark - a.dark); a.chroma += k * (f.chroma - a.chroma);
  let dh = f.hue - a.hue; if (dh > 180) dh -= 360; if (dh < -180) dh += 360; if (Math.min(a.chroma, f.chroma) > 0.15) a.hue = (a.hue + k * dh + 360) % 360;
};
/** Appearance match 0..1 for this track against this detection: the better of "looks like the textbook ball" and "looks like itself a moment ago". */
/** A clearly coloured (cream) cue ball cannot be a ball of a far-off hue, however well the positions line up: at a collision the two merge and the cue's track would grab the object ball. Cue only: on a full rack, motion blur shifts hues enough to veto real matches. */
const colourClash = (tr, d) => !!(tr.id === 0 && tr.app && d.feat && Math.min(tr.app.chroma, d.feat.chroma) > 0.25 && hueDist(tr.app.hue, d.feat.hue) > 60);
/** UK set: the cue ball and the yellows all read as white, so the warmth of the shaded underside is what keeps them apart. A ball with no warm shade
 *  is not the same ball as one with plenty (and vice versa), however alike they look otherwise. */
const creamClash = (tr, d) => {
  if (BALLSET.name !== 'uk' || !tr.app || !d.feat || tr.app.cream === undefined || d.feat.cream === undefined) return 1;
  const a = tr.app.cream, b = d.feat.cream, lo = Math.min(a, b), hi = Math.max(a, b);
  return lo < 0.03 && hi > 0.15 && tr.app.white > 0.6 && d.feat.white > 0.6 ? 0.15 : 1;
};
const sim = (tr, d) => creamClash(tr, d) * Math.max(d.scores[tr.id], tr.app ? Math.exp(-featDist(tr.app, d.feat) / 0.22) : 0);
export const trackSim = sim;

const REST_EPS = 0.0022;      // ~0.7 px: below this a resting ball is considered unmoved
const MOVE_EPS = 0.004;       // ~1.3 px displacement from the rest spot starts motion
const MISS_FRAMES = 4;
const POT_CONFIRM = 12;     // frames a ball must stay invisible before it is declared potted (~0.4 s)

export class Tracker {
  constructor(L, W, opts = {}) {
    this.L = L; this.W = W; this.r = BALL_R;
    this.endHold = opts.endHold ?? 0.6;     // seconds of stillness that end a shot
    this.pockets = [[0, 0], [L / 2, 0], [L, 0], [0, W], [L / 2, W], [L, W]];
    this.reset();
  }

  reset() {
    this.tracks = [];
    for (let id = 0; id < 16; id++) this.tracks.push(this.blank(id));
    this.t = null; this.started = false;
    this.shot = null; this.shotCount = 0; this.breakPending = true;
    this.disturbed = []; this.anchor = {}; this.reanchor = true;
    this.lastShot = null;
    this.trails = {};
    this.pairCool = new Map();
  }

  blank(id) {
    return { id, status: 'absent', x: 0, y: 0, vx: 0, vy: 0, svx: 0, svy: 0, rv: [0, 0], rvPrev: [0, 0], prev: null, rest: true, restX: 0, restY: 0, restN: 0, hist: [], missing: 0, lastT: 0, conf: 0, pocket: -1 };
  }

  get active() { return this.tracks.filter((t) => t.status === 'active'); }

  /** Assign identities from the first detections (e.g. a freshly racked table). */
  init(dets, t = 0, pin8 = -1) {
    this.reset(); this.cuePinned = -1;
    // a calibrated ball set: how each ball of THIS set looked when it was taught counts as much as the textbook colours
    if (this.priorApp) for (const d of dets) { if (!d.feat) continue; const sc = Float32Array.from(d.scores); for (const id in this.priorApp) sc[id] = Math.max(sc[id], Math.exp(-featDist(this.priorApp[id], d.feat) / 0.22)); d.scores = sc; }
    const ids = 16, cost = [];
    // at the rack the cue ball is the white ball that is NOT part of the cluster (a stripe seen pole-on can look just as white)
    const crowded = dets.map((d) => dets.filter((o) => o !== d && Math.hypot(o.x - d.x, o.y - d.y) < 3.4 * this.r).length >= 3);
    for (let i = 0; i < ids; i++) { const row = []; for (let j = 0; j < dets.length; j++) row.push(-Math.log(Math.max(dets[j].scores[i], 0.02)) + (i === 0 && crowded[j] && dets.length >= 12 ? 1.6 : 0)); cost.push(row); }
    // odd cue ball (cream, lamp-tinted): if nothing looks like the textbook white ball, the whitest, least coloured ball is the cue
    if (!dets.some((d) => d.scores[0] >= 0.5)) {
      let bj = -1, bv = 0.35; dets.forEach((d, j) => { const v = d.feat ? d.feat.white - 1.5 * d.feat.chroma : -1; if (v > bv) { bv = v; bj = j; } });
      if (bj >= 0) { for (let j = 0; j < dets.length; j++) cost[0][j] = j === bj ? 0 : 50; for (let i = 1; i < ids; i++) cost[i][bj] = 50; this.cuePinned = bj; }
    }
    if (pin8 >= 0 && pin8 < dets.length) { for (let j = 0; j < dets.length; j++) cost[8][j] = j === pin8 ? 0 : 50; for (let i = 0; i < ids; i++) if (i !== 8) cost[i][pin8] = 50; }
    let a = hungarian(cost, ids, dets.length);
    // A legal rack is exactly 7 solids + 7 stripes + the 8 + the cue ball. Use that: split the other 14 by how much white they show,
    // then give each group its 7 colours one-to-one by hue. Much harder to confuse than matching ball by ball.
    if (pin8 >= 0 && a[0] >= 0 && a[8] >= 0 && dets.length >= 16) {
      const rest = dets.map((d, j) => j).filter((j) => j !== a[0] && j !== a[8]);
      if (rest.length === 14 && rest.every((j) => dets[j].feat)) {
        rest.sort((x, y) => dets[y].feat.white - dets[x].feat.white);
        const REF = [[55, 0.95], [225, 0.65], [358, 0.85], [265, 0.6], [26, 0.95], [170, 0.47], [352, 0.6]];   // hue, value of balls 1-7 (stripes 9-15 share them)
        const b = a.slice();
        for (const [grp, base] of [[rest.slice(0, 7), 9], [rest.slice(7), 1]]) {
          const c = REF.map(([h, v]) => grp.map((j) => { const f = dets[j].feat; return (f.chroma > 0.05 ? hueDist(f.hue, h) / 40 : 3) + 0.6 * Math.abs((f.val || 0.7) - v); }));
          const g = hungarian(c, 7, 7);
          for (let k = 0; k < 7; k++) if (g[k] >= 0) b[base + k] = grp[g[k]];
        }
        a = b;
      }
    }
    const out = [];
    const take = (id, d, conf) => {
      Object.assign(this.tracks[id], { status: 'active', x: d.x, y: d.y, restX: d.x, restY: d.y, rest: true, lastT: t, prev: [d.x, d.y], conf, hist: [[d.x, d.y]], app: d.feat ? { ...d.feat } : null });
      out.push(id);
    };
    const usedD = new Set();
    for (let id = 0; id < ids; id++) {
      const j = a[id];
      if (j >= 0 && (dets[j].scores[id] >= 0.08 || (id === 8 && j === pin8) || (id === 0 && j === this.cuePinned))) { take(id, dets[j], Math.max(dets[j].scores[id], 0.3)); usedD.add(j); }
    }
    // a full rack has all 16 balls: pair any leftovers one-to-one even if the appearance match is weak
    const freeIds = []; for (let id = 0; id < ids; id++) if (this.tracks[id].status !== 'active') freeIds.push(id);
    const freeD = []; dets.forEach((d, j) => { if (!usedD.has(j)) freeD.push(j); });
    if (freeIds.length && freeD.length && freeIds.length === freeD.length) {
      const c2 = freeIds.map((id) => freeD.map((j) => -Math.log(Math.max(dets[j].scores[id], 1e-4))));
      const a2 = hungarian(c2, freeIds.length, freeD.length);
      freeIds.forEach((id, i) => { if (a2[i] >= 0) take(id, dets[freeD[a2[i]]], 0.05); });
    } else if (freeIds.length && freeD.length && freeD.length < freeIds.length) {
      // the cue ball always exists: if it has not been found, it is the leftover ball that shows clearly the most white
      // compared with the others (a cream cue ball is too yellow for the plain white template)
      if (freeIds.includes(0)) {
        let bj = -1, bv = 0.12; for (const j of freeD) { const f = dets[j].feat; if (!f) continue; const v = f.white - 0.5 * f.dark; if (v > bv && freeD.every((o) => o === j || !dets[o].feat || dets[o].feat.white < f.white - 0.08)) { bv = v; bj = j; } }
        if (bj >= 0) { take(0, dets[bj], 0.3); this.cuePinned = bj; freeD.splice(freeD.indexOf(bj), 1); freeIds.splice(freeIds.indexOf(0), 1); }
      }
      if (freeD.length && freeIds.length) {
      // fewer balls than names left (a partial set, or the cue ball is not on the table): a ball whose colour clearly points at
      // one of the missing names (even a weak match, e.g. a yellowish green ball on green cloth) gets that name
      const c2 = freeD.map((j) => freeIds.map((id) => -Math.log(Math.max(dets[j].scores[id], 1e-4))));
      const a2 = hungarian(c2, freeD.length, freeIds.length);
      freeD.forEach((j, i) => {
        const id = a2[i] >= 0 ? freeIds[a2[i]] : -1; if (id < 0) return;
        const sc = dets[j].scores; let best = 0; for (const o of freeIds) if (sc[o] > best) best = sc[o];
        if (sc[id] >= 0.02 && sc[id] >= best * 0.999) take(id, dets[j], 0.05);
      });
      }
    }
    this.t = t; this.started = true;
    return out;
  }

  /** The path ball `id` took this shot, as straight legs with corners only where an event (ball contact, cushion, pot) puts them. */
  trailFor(id, events = this.shot && this.shot.events) {
    const pts = this.trails[id]; if (!pts || pts.length < 2) return [];
    const ev = (events || []).filter((e) => e.id === id || e.a === id || e.b === id).map((e) => e.t);
    return straightenEvents(pts, ev);
  }

  gate(tr, dt) {
    const sp = Math.hypot(tr.svx, tr.svy);
    return (tr.rest ? 1.05 : 1.9) * this.r + 1.5 * sp * dt + 0.35 * this.r * Math.min(tr.missing, 6);
  }

  update(dets, t, fgProbe = null) {
    this.frameCount = (this.frameCount || 0) + 1; if (this.cand) for (const k in this.cand) if (this.frameCount - this.cand[k].seen > 3) delete this.cand[k];
    const events = [];
    if (!this.started) return events;
    let dt = t - this.t; if (!(dt > 0.004)) dt = 1 / 30; dt = Math.min(dt, 0.25);
    const r = this.r;
    const act = this.tracks.filter((tr) => tr.status === 'active');
    const BIG = 50;
    const cost = act.map((tr) => dets.map((d) => {
      const px = tr.x + tr.svx * dt * (tr.rest ? 0 : 1), py = tr.y + tr.svy * dt * (tr.rest ? 0 : 1);
      const dist = Math.hypot(d.x - px, d.y - py), gate = this.gate(tr, dt);
      if (dist > gate || colourClash(tr, d)) return BIG;
      return dist / gate + 2.5 * (-Math.log(Math.max(sim(tr, d), 0.03)) / 3.5);
    }));
    const asg = hungarian(cost, act.length, dets.length);
    const usedDet = new Set();
    const matched = [];
    const leftT = [];
    act.forEach((tr, i) => {
      const j = asg[i];
      if (j >= 0 && cost[i][j] < BIG) { usedDet.add(j); matched.push([tr, dets[j]]); } else leftT.push(tr);
    });
    // stage 2: a resting ball that was just hit can jump several diameters in one frame, so match the
    // leftovers with a wide gate and a strong appearance requirement
    const leftD = dets.map((d, j) => j).filter((j) => !usedDet.has(j));
    if (leftT.length && leftD.length) {
      const GATE = 0.55;
      const c2 = leftT.map((tr) => leftD.map((j) => {
        const d = dets[j], dist = Math.hypot(d.x - tr.x, d.y - tr.y), sc = sim(tr, d);
        if (dist > GATE || sc < 0.25 || colourClash(tr, d)) return BIG;
        return 0.6 * dist / GATE + 2 * (-Math.log(Math.max(sc, 0.03)) / 3.5);
      }));
      const a2 = hungarian(c2, leftT.length, leftD.length);
      const still = [];
      leftT.forEach((tr, i) => {
        const jj = a2[i];
        if (jj >= 0 && c2[i][jj] < BIG) { usedDet.add(leftD[jj]); matched.push([tr, dets[leftD[jj]]]); } else still.push(tr);
      });
      for (const tr of still) tr.missing++;
    } else for (const tr of leftT) tr.missing++;
    for (const [tr, d] of matched) this.observe(tr, d, t, dt);

    // relocation: unmatched detections that look like a missing / pocketed / absent ball (ball in hand, re-spot)
    dets.forEach((d, j) => {
      if (usedDet.has(j) || d.hand || this.bigMoving) return;      // a detection inside a hand/arm/cue blob (or while anything big moves) must not bring a ball back
      let k = 0, bs = 0; for (let i = 0; i < 16; i++) if (d.scores[i] > bs) { bs = d.scores[i]; k = i; }
      if (bs < 0.5) return;
      if (fgProbe && fgProbe(d.x, d.y, 1.8 * this.r) > 0.7) return;     // surrounded by non-cloth: a watch or knuckle on an arm, not a ball that reappeared
      const tr = this.tracks[k];
      const missingActive = tr.status === 'active' && tr.missing >= 1;
      if ((tr.status === 'pocketed' && (k === 0 || k === 8)) || tr.status === 'absent' || missingActive) {
        if (usedDet.has(-1 - k)) return;
        // trust the video: a ball only (re)appears once the SAME thing has sat in the SAME place for a few frames, on real image evidence.
        // One frame of glare, a shadow or a knuckle is not a ball.
        const cd = (this.cand ||= {}), c0 = cd[k];
        if (c0 && Math.hypot(c0.x - d.x, c0.y - d.y) < 0.02) { c0.n++; c0.seen = this.frameCount; c0.x = d.x; c0.y = d.y; } else cd[k] = { x: d.x, y: d.y, n: 1, seen: this.frameCount };
        if (cd[k].n < 6 || (fgProbe && fgProbe(d.x, d.y, 0.7 * this.r) < 0.3)) return;
        delete cd[k];
        tr.status = 'active'; tr.x = d.x; tr.y = d.y; tr.restX = d.x; tr.restY = d.y; tr.rest = true; tr.svx = tr.svy = 0; tr.rv = [0, 0]; tr.rvPrev = [0, 0];
        tr.prev = [d.x, d.y]; tr.hist = [[d.x, d.y]]; tr.missing = 0; tr.lastT = t; tr.pocket = -1; tr.conf = bs;
        usedDet.add(j); usedDet.add(-1 - k);
        events.push({ type: 'placed', t, id: k, x: d.x, y: d.y });
      }
    });

    // missing tracks: pocketed, or just hidden? A potted ball leaves bare cloth / the pocket mouth behind;
    // a hidden one (arm, head, hand) leaves something that is not cloth where it was heading.
    for (const tr of this.tracks) {
      if (tr.status !== 'active' || tr.missing < MISS_FRAMES || this.quiet) continue;
      if (fgProbe) {
        const sp = Math.hypot(tr.svx, tr.svy);
        const ax = tr.x + (sp > 0.05 ? tr.svx / sp * this.r * 1.2 : 0), ay = tr.y + (sp > 0.05 ? tr.svy / sp * this.r * 1.2 : 0);
        // the pocket mouth is dark, which reads as "something there": near a pocket it cannot count as a hand or arm hiding the ball
        const inMouth = (x, y) => this.pockets.some(([px, py]) => Math.hypot(x - px, y - py) < 0.11);
        if ((!inMouth(tr.x, tr.y) && fgProbe(tr.x, tr.y, this.r * 0.7) > 0.5) || (!inMouth(ax, ay) && fgProbe(ax, ay, this.r * 0.7) > 0.5)) { tr.occluded = true; tr.clearN = 0; }
        else if (tr.occluded && ++tr.clearN >= 4) tr.occluded = false;   // whatever hid it has moved away and it is not there
      }
      if (tr.occluded || tr.rest || tr.missing < POT_CONFIRM) continue;
      const pk = this.pocketTest(tr);
      if (pk >= 0 && tr.id !== 0 && !this.shot && this.tracks[0].status === 'active' && this.tracks[0].missing < 5 && t - (this.lastCueMove ?? -99) > 3.0) continue;   // nothing was struck: a hand or stick hid it, it did not drop
      if (pk >= 0) {
        const speed = Math.hypot(tr.svx, tr.svy);
        tr.status = 'pocketed'; tr.pocket = pk; tr.svx = tr.svy = 0; if (tr.id === 0) this.lastCueMove = t;
        events.push({ type: 'pot', t: tr.lastT, id: tr.id, pocket: pk, x: tr.x, y: tr.y, speed, missing: tr.missing });
        if (!this.shot) this.startShot(t, events, 'pot');
      }
    }

    this.resolveCueAmbiguity(events, t);
    if ((!this.quiet && !this.bigMoving) || this.shot) this.detectContacts(events, t, dt);
    this.shotLogic(events, t, dt);
    this.repairIdentities(events, t);
    this.checkDisturbance(events, t);
    this.t = t;
    for (const e of events) if (this.shot && (e.type === 'hit' || e.type === 'rail' || e.type === 'pot')) this.shot.events.push(e);
    return events;
  }

  observe(tr, d, t, dt) {
    const gap = Math.max(1, tr.missing + 1);
    const nx = d.x, ny = d.y;
    const prev = tr.prev || [nx, ny];
    tr.rvPrev = tr.rv;
    tr.rv = [(nx - prev[0]) / (dt * gap), (ny - prev[1]) / (dt * gap)];
    if (tr.id === 0 && Math.hypot(tr.rv[0], tr.rv[1]) > 0.5) this.lastCueMove = t;      // every real pot follows the cue ball being struck
    tr.prev = [nx, ny];
    tr.conf = 0.8 * tr.conf + 0.2 * d.scores[tr.id];
    tr.missing = 0; tr.lastT = t; tr.occluded = false; tr.det = d;
    if (d.feat && d.cov > 0.9 && !d.synthetic) learn(tr, d.feat);
    const spd = Math.hypot(nx - prev[0], ny - prev[1]) / (dt * gap);
    if (this.quiet && !(tr.id === 0 && spd > 1.2)) {       // (a fast cue ball is a stroke, whatever the picture is doing)
      // just after the view came back / the exposure settled: the picture is the truth, and nothing that happens now is a shot
      tr.rest = true; tr.restX = nx; tr.restY = ny; tr.x = nx; tr.y = ny; tr.svx = tr.svy = 0; tr.rv = [0, 0]; tr.rvPrev = [0, 0]; tr.hist = [[nx, ny]]; tr.prev = [nx, ny];
      return;
    }
    if (tr.rest) {
      const RS = this.restScale || 1;       // noisier detections (a tilted camera) need proportionally looser still/moving thresholds
      if (Math.hypot(nx - tr.restX, ny - tr.restY) < MOVE_EPS * RS) {
        // stay locked on the rest spot, refine it slowly
        tr.rest = true; tr.x = tr.restX; tr.y = tr.restY; tr.svx = tr.svy = 0; tr.rv = [0, 0];
        if (Math.hypot(nx - tr.restX, ny - tr.restY) > REST_EPS * RS) { tr.restX += (nx - tr.restX) * 0.05; tr.restY += (ny - tr.restY) * 0.05; }
        tr.hist = [[nx, ny]];
        return;
      }
      tr.rest = false; tr.restN = 0;
      tr.rvPrev = [0, 0];
    }
    tr.x = nx; tr.y = ny;
    tr.svx = 0.7 * tr.rv[0] + 0.3 * tr.svx; tr.svy = 0.7 * tr.rv[1] + 0.3 * tr.svy;
    tr.hist.push([nx, ny]); if (tr.hist.length > 5) tr.hist.shift();
    // settle?
    const h = tr.hist;
    if (h.length >= 4) {
      let still = true;
      for (let i = h.length - 3; i < h.length; i++) if (Math.hypot(h[i][0] - h[i - 1][0], h[i][1] - h[i - 1][1]) > REST_EPS * (this.restScale || 1)) still = false;
      if (still) {
        tr.rest = true; tr.restX = (h[h.length - 1][0] + h[h.length - 2][0] + h[h.length - 3][0]) / 3; tr.restY = (h[h.length - 1][1] + h[h.length - 2][1] + h[h.length - 3][1]) / 3;
        tr.x = tr.restX; tr.y = tr.restY; tr.svx = tr.svy = 0; tr.rv = [0, 0]; tr.hist = [[tr.x, tr.y]];
      }
    }
  }

  pocketTest(tr) {
    const sp = Math.hypot(tr.svx, tr.svy);
    let best = -1, bd = 1e9;
    for (let k = 0; k < 6; k++) {
      const [px, py] = this.pockets[k], corner = k % 3 !== 1;
      const reach = corner ? 0.095 : 0.085;
      const direct = Math.hypot(tr.x - px, tr.y - py);
      let score = direct < (tr.missing >= 30 ? 0.075 : 0.075) ? direct : 1e9;
      if (sp > 0.2) {
        const ca = closestApproach(tr.x, tr.y, tr.svx, tr.svy, px, py, 0, 0, 0.8);
        if (ca.d < reach) score = Math.min(score, ca.d + 0.001);
      }
      if (score < bd) { bd = score; best = k; }
    }
    return bd < 1e8 ? best : -1;
  }

  /** A real collision pushes the two balls apart along the line through their centres: their velocity changes are opposed and
   *  roughly along that line. Two balls that merely wobbled at once (noise at a low frame rate) fail this. */
  impulseOk(A, B) {
    const da = [A.rv[0] - A.rvPrev[0], A.rv[1] - A.rvPrev[1]], db = [B.rv[0] - B.rvPrev[0], B.rv[1] - B.rvPrev[1]];
    const na = Math.hypot(da[0], da[1]), nb = Math.hypot(db[0], db[1]);
    if (na < 1e-6 || nb < 1e-6) return true;
    if ((da[0] * db[0] + da[1] * db[1]) / (na * nb) > 0.3) return false;               // both pushed the same way: not a collision
    const dx = B.x - A.x, dy = B.y - A.y, dn = Math.hypot(dx, dy);
    if (dn < 1e-6) return true;
    const ca = Math.abs(da[0] * dx + da[1] * dy) / (na * dn), cb = Math.abs(db[0] * dx + db[1] * dy) / (nb * dn);
    return Math.max(ca, cb) > 0.4;                                                       // at least one is pushed roughly along the centre line
  }

  detectContacts(events, t, dt) {
    const r = this.r;
    const mv = this.tracks.filter((tr) => tr.status === 'active' && tr.missing === 0 && tr.prev);
    // kink = velocity changed abruptly this frame
    const kink = (tr) => {
      const a = tr.rv, b = tr.rvPrev;
      const dv = Math.hypot(a[0] - b[0], a[1] - b[1]);
      return dv > Math.max(0.28, 0.2 * Math.max(Math.hypot(a[0], a[1]), Math.hypot(b[0], b[1])));
    };
    const kinked = mv.filter(kink);
    // ball-ball hits: both balls kinked, trajectories within contact range during the last frame interval
    for (let i = 0; i < kinked.length; i++) for (let j = i + 1; j < kinked.length; j++) {
      const A = kinked[i], B = kinked[j];
      // positions at the start of this interval
      const ax = A.prev[0] - A.rv[0] * dt, ay = A.prev[1] - A.rv[1] * dt;   // = previous observed position
      const bx = B.prev[0] - B.rv[0] * dt, by = B.prev[1] - B.rv[1] * dt;
      const ca = closestApproach(A.rest ? A.x : ax, A.rest ? A.y : ay, A.rvPrev[0], A.rvPrev[1], B.rest ? B.x : bx, B.rest ? B.y : by, B.rvPrev[0], B.rvPrev[1], dt);
      if (ca.d > 2 * r + 0.75 * r) continue;
      if (!this.noImpulse && !this.impulseOk(A, B)) continue;
      const key = Math.min(A.id, B.id) * 16 + Math.max(A.id, B.id);
      if ((this.pairCool.get(key) ?? -9) > t - 0.12) continue;
      const rel = Math.hypot(A.rvPrev[0] - B.rvPrev[0], A.rvPrev[1] - B.rvPrev[1]);
      if (!this.shot && (rel < 0.45 || this.inJaws(A) || this.inJaws(B) || (rel < 1.2 && t - (this.lastCueMove ?? -99) > 1.5))) continue;      // a slow contact with nobody having struck the cue ball is jitter or a nudge, not a shot      // touching balls in a rack jitter under video compression; a real opening hit is fast
      this.pairCool.set(key, t);
      events.push({ type: 'hit', t: t - dt + ca.tau, a: A.id, b: B.id, v: rel });
      if (!this.shot) this.startShot(t, events, 'hit');
    }
    // fallback: a ball that kinked with no visible partner, while a resting ball right on its path has just vanished
    // (struck into a pocket, or hidden): attribute the contact to that ball
    const paired = new Set(events.filter((e) => e.type === 'hit' && e.t >= t - dt - 1e-6).flatMap((e) => [e.a, e.b]));
    for (const A of kinked) {
      if (paired.has(A.id)) continue;
      const ax = A.prev[0] - A.rv[0] * dt, ay = A.prev[1] - A.rv[1] * dt;
      let best = null;
      for (const B of this.tracks) {
        if (B === A || B.status !== 'active' || B.missing < 1 || B.missing > 3 || !B.rest) continue;
        const ca = closestApproach(A.rest ? A.x : ax, A.rest ? A.y : ay, A.rvPrev[0], A.rvPrev[1], B.x, B.y, 0, 0, dt);
        if (ca.d <= 2 * r + 0.75 * r && (!best || ca.d < best.d)) best = { B, d: ca.d, tau: ca.tau };
      }
      if (best) {
        const key = Math.min(A.id, best.B.id) * 16 + Math.max(A.id, best.B.id);
        if ((this.pairCool.get(key) ?? -9) > t - 0.12) continue;
        if (!this.shot && (Math.hypot(A.rvPrev[0], A.rvPrev[1]) < 0.45 || this.inJaws(A) || this.inJaws(best.B))) continue;
        this.pairCool.set(key, t);
        events.push({ type: 'hit', t: t - dt + best.tau, a: A.id, b: best.B.id, v: Math.hypot(A.rvPrev[0], A.rvPrev[1]), inferred: true });
        if (!this.shot) this.startShot(t, events, 'hit');
      }
    }
    // rails
    const walls = [[1, 0, 0], [-1, 0, this.L], [0, 1, 0], [0, -1, this.W]];
    for (const tr of mv) {
      const a = tr.rv, b = tr.rvPrev;
      for (const [wi, [nx, ny, off]] of walls.entries()) {
        const vnPrev = b[0] * nx + b[1] * ny, vnNow = a[0] * nx + a[1] * ny;
        if (vnPrev < -0.06 && vnNow > 0.015) {
          const px = tr.prev[0] - tr.rv[0] * dt, py = tr.prev[1] - tr.rv[1] * dt;
          const dist = nx !== 0 ? (nx > 0 ? px : this.L - px) : (ny > 0 ? py : this.W - py);
          if (dist - r < -vnPrev * dt * 1.4 + 0.012) events.push({ type: 'rail', t: t - dt / 2, id: tr.id, v: -vnPrev, side: wi });
        }
      }
    }
  }

  /** When everything has been still for a while, check each ball's colour against its identity and undo swaps
   *  that happened in the chaos of a break or a pile-up. */
  repairIdentities(events, t) {
    if (this.shot || this.anyMoving()) { this.stillFrames = 0; return; }
    this.stillFrames = (this.stillFrames || 0) + 1;
    if (this.stillFrames < 8 || this.stillFrames % 6 !== 0) return;
    const T = this.tracks.filter((tr) => tr.status === 'active' && tr.missing === 0 && tr.det);
    if (T.length < 2) return;
    const cost = T.map((a) => T.map((b) => -Math.log(Math.max(b.det.scores[a.id], 0.02))));
    const opt = hungarian(cost, T.length, T.length);
    let gain = 0; const moves = [];
    T.forEach((a, i) => { const j = opt[i]; if (j !== i) { gain += cost[i][i] - cost[i][j]; moves.push([i, j]); } });
    if (!moves.length || gain < 3) return;
    // every ball that would change must have strong evidence for its new identity and weak for its old one
    for (const [i, j] of moves) if (T[j].det.scores[T[i].id] < 0.3 || T[i].det.scores[T[i].id] > 0.2) return;
    const snap = T.map((a) => ({ x: a.x, y: a.y, restX: a.restX, restY: a.restY, prev: a.prev, hist: a.hist, det: a.det }));
    for (const [i, j] of moves) Object.assign(T[i], snap[j]);
    events.push({ type: 'idfix', t, ids: moves.map(([i]) => T[i].id) });
  }

  /** A ball that ends up somewhere new while no shot happened was moved by hand, sleeve, etc. Remember where it was. */
  /** Exchange everything two tracks know except their numbers (used when we find out we had two balls the wrong way round). */
  swapTracks(i, j) {
    const a = this.tracks[i], b = this.tracks[j];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { if (k === 'id') continue; const x = a[k]; a[k] = b[k]; b[k] = x; }
    delete this.anchor[i]; delete this.anchor[j]; this.reanchor = true;
  }

  /** Table audit: put ball `id` where a settled detection really is (it moved while it could not be seen). */
  auditMove(id, c, t) {
    const tr = this.tracks[id]; Object.assign(tr, { status: 'active', x: c.x, y: c.y, restX: c.x, restY: c.y, rest: true, svx: 0, svy: 0, rv: [0, 0], rvPrev: [0, 0], prev: [c.x, c.y], hist: [[c.x, c.y]], missing: 0, lastT: t });
    if (c.feat) tr.app = { ...c.feat }; delete this.anchor[id]; this.reanchor = true;
  }
  /** Table audit: nothing is there (bare cloth, table clear): the ball is not on the table. Not a pot: no pocket saw it. */
  auditRemove(id) { const tr = this.tracks[id]; tr.status = 'absent'; tr.missing = 0; tr.rest = true; tr.audited = true; delete this.anchor[id]; this.reanchor = true; }
  /** Table audit: two balls are plainly the wrong way round. Swap who is where, and re-learn how each looks. */
  /** UK reds-and-yellows under bright light: the cue ball and the yellows all look white, so who is the cue ball is a guess at the start.
   *  The first white ball to move is the one the player struck: if it is not the one we called the cue, swap their identities. */
  markCueAmbiguity(on) {
    this.cueAmbig = null; if (!on) return;
    const ids = this.tracks.filter((tr) => tr.status === 'active' && tr.app).filter((tr) => { const sc = classify(tr.app, 'uk'); return (sc[0] > 0.5 || sc[9] > 0.5) && sc[1] < 0.3; }).map((tr) => tr.id);
    if (ids.length >= 2 && ids.includes(0)) this.cueAmbig = new Set(ids);
  }
  resolveCueAmbiguity(events, t) {
    if (!this.cueAmbig || this.shot) { if (this.shot) this.cueAmbig = null; return; }
    const sp = (tr) => Math.hypot(tr.svx, tr.svy);
    const mover = [...this.cueAmbig].map((id) => this.tracks[id]).filter((tr) => tr.status === 'active' && tr.missing === 0 && sp(tr) > 0.3).sort((a, b) => sp(b) - sp(a))[0];
    if (!mover) return;
    if (mover.id !== 0 && this.tracks[0].status === 'active') { this.swapTracks(0, mover.id); events.push({ type: 'cueBound', t, id: mover.id }); }
    this.cueAmbig = null;
  }

  /** The black 8 is the one ball that is dark. If the track we call the 8 looks plainly bright while exactly one other resting ball looks black, the two
   *  identities got swapped somewhere (a rack that hid the 8, a collision at the break): put them back. Only acts on a clear, unique difference. */
  checkBlack(events, t) {
    if (this.shot || this.anyMoving() || (this.stillFrames || 0) < 8 || BALLSET.name !== 'uk') { this.blkRun = 0; return; }
    const T = this.tracks, e8 = T[8];
    if (e8.status !== 'active' || !e8.rest) { this.blkRun = 0; return; }
    const seen = e8.missing === 0 && !!e8.app;                    // an 8 that cannot be seen (a ghost track) is no evidence for being the black
    // on a settled table only: the black is a dark slate in nearly the cloth's own hue, with no cream in it (looser than the live classifier, which must not call a cue ball black)
    const ss = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
    const bk = (tr) => { const f = tr.app; if (!f || f.chue === undefined) return 0; return Math.max(classify(f, 'uk')[8], (1 - ss(38, 62, f.chue)) * ss(0.12, 0.25, f.chroma) * (1 - ss(0.1, 0.25, f.cream)) * (1 - ss(0.6, 0.75, f.val)) * (1 - ss(0.7, 0.9, f.white))); };
    const cand = T.filter((tr) => tr.id !== 8 && tr.id !== 0 && tr.status === 'active' && tr.missing === 0 && tr.rest && tr.app).sort((a, b) => bk(b) - bk(a));
    if (!cand.length) { this.blkRun = 0; return; }
    const best = cand[0], second = cand[1] ? bk(cand[1]) : 0;
    if ((!seen || bk(e8) < 0.2) && bk(best) > 0.6 && bk(best) - second > 0.4) {
      this.blkRun = (this.blkRun || 0) + 1;
      if (this.blkRun >= 3) { this.blkRun = 0; this.swapTracks(8, best.id); events.push({ type: 'blackFix', t, from: best.id }); }
    } else this.blkRun = 0;
  }

  auditSwap(i, j, ci, cj) { this.swapTracks(i, j); const a = this.tracks[i], b = this.tracks[j]; if (ci && ci.feat) a.app = { ...ci.feat }; if (cj && cj.feat) b.app = { ...cj.feat }; }

  /** A ball resting in a pocket mouth is half hidden by the jaws and flickers in and out; its events are not trustworthy. */
  inJaws(tr) { return this.pockets.some(([px, py]) => Math.hypot(tr.x - px, tr.y - py) < 0.1); }

  checkDisturbance(events, t) {
    if (this.shot) { this.reanchor = true; this.disturbed = []; return; }
    if (this.bigMoving) { this.stillFrames = 0; return; }
    for (const e of events) if (e.type === 'placed') delete this.anchor[e.id];
    if (this.anyMoving() || (this.stillFrames || 0) < 10) return;
    const act = this.tracks.filter((tr) => tr.status === 'active');
    if (act.some((tr) => tr.missing > 0)) return;          // something is hidden: wait until everything can be seen
    if (this.reanchor) { this.anchor = {}; this.reanchor = false; }
    for (const tr of act) {
      if (this.inJaws(tr)) continue;
      const a = this.anchor[tr.id], cur = [tr.restX, tr.restY];
      const dis = this.disturbed.find((d) => d.id === tr.id);
      if (dis && Math.hypot(cur[0] - dis.from[0], cur[1] - dis.from[1]) < 0.007) {
        this.disturbed = this.disturbed.filter((d) => d !== dis); this.anchor[tr.id] = cur.slice();
        events.push({ type: 'restored', t, id: tr.id }); continue;
      }
      if (!a) { this.anchor[tr.id] = cur; continue; }
      if (Math.hypot(cur[0] - a[0], cur[1] - a[1]) > 0.008) {
        if (dis) dis.to = cur; else this.disturbed.push({ id: tr.id, from: a.slice(), to: cur.slice(), t });
        this.anchor[tr.id] = cur;
        events.push({ type: 'disturbed', t, id: tr.id, from: a.slice(), to: cur.slice() });
      }
    }
  }

  anyMoving() { return this.tracks.some((tr) => tr.status === 'active' && tr.missing === 0 && !tr.rest); }

  startShot(t, events, why) {
    // where every ball was resting before this shot (a ball that has just started to move still has its old rest spot)
    const start = {}; for (const tr of this.tracks) if (tr.status === 'active') start[tr.id] = [tr.restX, tr.restY];
    this.shot = { t0: t, events: [], stillT: 0, maxSpeed: 0, id: ++this.shotCount, isBreak: this.breakPending, start };
    this.trails = {};
    events.push({ type: 'shotStart', t, why });
  }

  shotLogic(events, t, dt) {
    const c0 = this.tracks[0];
    if (this.quiet && !(c0.status === 'active' && c0.missing === 0 && Math.hypot(c0.rv[0], c0.rv[1]) > 1.2)) { if (!this.shot || true) this.shot = null; this.cueRun = 0; this.struckRun = 0; return; }
    const moving = this.tracks.filter((tr) => tr.status === 'active' && tr.missing === 0 && !tr.rest);
    // human moving balls by hand is not a shot: require the cue ball to be moving fast, or a hit/pot (handled elsewhere)
    if (!this.shot) {
      // The stick only ever strikes the cue ball. If a ball takes off fast while everything else (including the ball we call
      // "cue") is still, that ball IS the cue ball whatever colour it looks: swap identities with track 0.
      const fast = moving.filter((tr) => Math.hypot(tr.rv[0], tr.rv[1]) > 0.8 && !this.inJaws(tr));
      const c0 = this.tracks[0];
      if (fast.length === 1 && moving.length === 1 && fast[0].id !== 0 && c0.status === 'active' && c0.missing === 0 && c0.rest) {
        this.struckId = this.struckId === fast[0].id ? this.struckId : fast[0].id; this.struckRun = this.struckId === fast[0].id ? (this.struckRun || 0) + 1 : 1;
        if (this.struckRun >= 2) { const from = fast[0].id; this.swapTracks(0, from); events.push({ type: 'cueFix', t, from }); this.struckRun = 0; this.cueRun = 2; }
      } else this.struckRun = 0;
      const cue = this.tracks[0];
      // a struck ball keeps moving on the next frame; a ball picked up and placed by hand does not
      // a stroke sends the cue ball somewhere (10 cm or more) or fast (1.5 m/s). A couple of centimetres of shuffling is the player placing it or nudging it with a hand or the stick.
      const cueTravel = Math.hypot(cue.x - cue.restX, cue.y - cue.restY), cueSpeed = Math.hypot(cue.rv[0], cue.rv[1]);
      if (cue.status === 'active' && cue.missing === 0 && !cue.rest && cueSpeed > 0.25 && (cueTravel >= 0.10 || cueSpeed > 1.5)) this.cueRun = (this.cueRun || 0) + 1; else this.cueRun = 0;
      if (this.cueRun >= 2) { this.cueRun = 0; this.startShot(t, events, 'cue'); }
    }
    if (!this.shot) return;
    for (const tr of moving) {
      const sp = Math.hypot(tr.svx, tr.svy); if (sp > this.shot.maxSpeed) this.shot.maxSpeed = sp;
      if (tr.missing === 0) (this.trails[tr.id] ||= []).push([tr.x, tr.y, t]);       // only where the ball was actually seen: coasting guesses are not evidence
    }
    // a ball only holds the shot open if it is really travelling: a detection that flickers between moving and still (a ball at a cushion) is not a roll
    if (moving.some((o) => Math.hypot(o.svx, o.svy) > 0.08 || o.missing > 0)) this.shot.stillT = 0; else this.shot.stillT += dt;
    // a "shot" that has run far longer than any roll, with every ball slow, is one ball flickering between moving and still (a jittery detection): close it and call every ball still
    if (t - this.shot.t0 > 14 && !moving.some((o) => Math.hypot(o.svx, o.svy) > 0.35)) { this.playerArrived(events, t); return; }
    // a quick follow-up: the cue ball has sat still for a moment while other balls were still rolling, and now takes off again. That is a second stroke,
    // so close this shot and open the next one rather than letting both merge into one record.
    const c = this.tracks[0], ok = c.status === 'active' && c.missing === 0, sh = this.shot;
    if (ok && !c.rest && Math.hypot(c.rv[0], c.rv[1]) > 0.3) sh.cueMoved = true;          // only stillness AFTER the cue has run in this shot counts
    if (sh.cueMoved && ok && c.rest) sh.cueStillT = (sh.cueStillT || 0) + dt; else if (ok && !c.rest && !(Math.hypot(c.rv[0], c.rv[1]) > 0.8)) sh.cueStillT = 0;
    if (sh.cueMoved && (sh.cueStillT || 0) >= 0.15 && ok && !c.rest && Math.hypot(c.rv[0], c.rv[1]) > 0.8 && !moving.some((o) => o.id !== 0 && Math.hypot(o.x - c.x, o.y - c.y) < 0.2)) {     // not bumped by a rolling ball
      this.cueFast = (this.cueFast || 0) + 1;
      if (this.cueFast >= 2) { this.cueFast = 0; this.finishShot(events, t); this.startShot(t, events, 'cue'); return; }
    } else this.cueFast = 0;
    if (this.shot.stillT >= this.endHold) this.finishShot(events, t);
  }

  /** The room camera saw the player step up to the table from further away. Nobody walks up to a table with balls still rolling, so whatever the
   *  picture seems to show moving is over: close the last shot and call every ball still. */
  playerArrived(events, t) {
    if (this.shot) this.finishShot(events, t);
    for (const tr of this.tracks) if (tr.status === 'active' && !tr.rest) { tr.rest = true; tr.restX = tr.x; tr.restY = tr.y; tr.svx = tr.svy = 0; tr.rv = [0, 0]; tr.rvPrev = [0, 0]; tr.restN = 0; }
    this.cueRun = 0; this.cueFast = 0; this.stillFrames = 0;
  }

  finishShot(events, t) {
    {
      const rec = buildShotRecord(this.shot.events, this.shot.isBreak);
      rec.maxSpeed = this.shot.maxSpeed; rec.duration = t - this.shot.t0; rec.id = this.shot.id;
      rec.start = this.shot.start; rec.end = {}; for (const tr of this.tracks) rec.end[tr.id] = tr.status === 'active' ? [tr.x, tr.y] : null;
      rec.trails = {}; for (const id in this.trails) if (this.trails[id].length > 1) rec.trails[id] = this.trailFor(+id, this.shot.events);   // balls roll straight between contacts: drop the detection wobble
      // Fast rolls blur and are lost between frames, so the first touch is sometimes never seen. But a ball that dropped, or that now sits somewhere else,
      // was struck: infer the first contact from that instead of accusing the player of hitting nothing.
      if (rec.firstContact == null) {
        const potted = rec.pots.filter((i) => i !== 0);
        let who = potted.length ? potted[0] : null;
        if (who == null) {
          const c0 = rec.start[0]; let bd = 1e9;
          for (const id in rec.start) { if (+id === 0 || !rec.end[id]) continue; const mv = Math.hypot(rec.end[id][0] - rec.start[id][0], rec.end[id][1] - rec.start[id][1]); if (mv > 0.03 && c0) { const d0 = Math.hypot(rec.start[id][0] - c0[0], rec.start[id][1] - c0[1]); if (d0 < bd) { bd = d0; who = +id; } } }
        }
        if (who != null) { rec.firstContact = who; rec.inferredContact = true; rec.railAfterContact = true; }
      }
      this.lastShot = rec;
      events.push({ type: 'shotEnd', t, rec });
      this.shot = null; this.breakPending = false;
    }
  }
}
