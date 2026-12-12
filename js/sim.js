// Pool physics + a bot that plays whole games, so the tracker can be tested without a real table.
// World units: metres. Origin = top-left cushion nose of the playing surface, x along the long side.
import { BALL_R } from './ballset.js';
import { mulberry32, gauss, clamp } from './geometry.js';
import { Game, buildShotRecord } from './rules.js';

export const TABLES = {
  '9ft': { L: 2.54, W: 1.27 },
  '8ft': { L: 2.24, W: 1.12 },
  '7ft': { L: 1.98, W: 0.99 },
  '6ft': { L: 1.83, W: 0.915 },
};
/** Rolling deceleration (m/s^2) at speed s: cloth friction plus a little speed-dependent drag. Shared so the model can coast the same way. */
export const rollDecel = (s) => 0.15 + 0.35 * s;
/** Physics measured from the real overhead clips: balls decelerate at about 0.08 m/s^2 (the simulator default is 3x stickier) and cushions return about 0.65 of the speed. */
export const REAL_PHYSICS = { a: 0.07, b: 0.04, E: 0.62, decel(s) { return this.a + this.b * s; } };
/** Use a table's calibrated numbers (rolling deceleration a + b*speed in m/s^2, and cushion restitution E) everywhere at once. */
export function setPhysics(p) { if (p && p.a > 0) REAL_PHYSICS.a = p.a; if (p && p.b >= 0) REAL_PHYSICS.b = p.b; if (p && p.E > 0 && p.E < 1) REAL_PHYSICS.E = p.E; }
export const SIM_PHYSICS = { decel: rollDecel, E: 0.78 };
export const DEFAULT_PHYSICS = { a: 0.07, b: 0.04, E: 0.62 };
export const CUSHION_W = 0.05; // width of the cushion top that is visible outside the nose line

export const CM = 0.075;   // corner pocket mouth: jaw tips sit this far from the corner along each rail
export const SM = 0.065;   // side pocket half-mouth
const TIP_R = 0.006;

export function tableGeom(L, W) {
  const pockets = [
    { x: 0, y: 0, kind: 'corner', sx: 1, sy: 1 },
    { x: L / 2, y: 0, kind: 'side', sx: 0, sy: 1 },
    { x: L, y: 0, kind: 'corner', sx: -1, sy: 1 },
    { x: 0, y: W, kind: 'corner', sx: 1, sy: -1 },
    { x: L / 2, y: W, kind: 'side', sx: 0, sy: -1 },
    { x: L, y: W, kind: 'corner', sx: -1, sy: -1 },
  ];
  const tips = [
    [CM, 0], [0, CM], [L - CM, 0], [L, CM], [CM, W], [0, W - CM], [L - CM, W], [L, W - CM],
    [L / 2 - SM, 0], [L / 2 + SM, 0], [L / 2 - SM, W], [L / 2 + SM, W],
  ];
  const hSegs = [[CM, L / 2 - SM], [L / 2 + SM, L - CM]]; // active cushion spans on top/bottom rails
  const vSegs = [[CM, W - CM]];
  return { L, W, pockets, tips, hSegs, vSegs };
}

const inSeg = (v, segs) => { for (const s of segs) if (v >= s[0] && v <= s[1]) return true; return false; };

function identity() { return [1, 0, 0, 0, 1, 0, 0, 0, 1]; }
function rotMul(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
    o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}
function rodrigues(ax, ay, az, ang) {
  const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
  return [t * ax * ax + c, t * ax * ay - s * az, t * ax * az + s * ay,
    t * ax * ay + s * az, t * ay * ay + c, t * ay * az - s * ax,
    t * ax * az - s * ay, t * ay * az + s * ax, t * az * az + c];
}
function randomRot(rng) {
  // random orientation via three rodrigues
  let R = identity();
  for (let i = 0; i < 3; i++) {
    let x = gauss(rng), y = gauss(rng), z = gauss(rng); const n = Math.hypot(x, y, z) || 1;
    R = rotMul(rodrigues(x / n, y / n, z / n, rng() * 6.283), R);
  }
  return R;
}

export class World {
  constructor(L, W, rng) {
    this.geom = tableGeom(L, W);
    this.L = L; this.W = W; this.rng = rng; this.t = 0;
    this.balls = [];
    this.events = [];
    this.r = BALL_R; this.phys = REAL_PHYSICS;
    this.rack();
  }

  rack() {
    const { L, W } = this, r = this.r, rng = this.rng;
    this.events = [];
    const ids = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15];
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    // 8 in the middle of row 3 (index 4 in raster order); back-row corners (indices 10 and 14) one solid, one stripe
    const order = new Array(15);
    order[4] = 8;
    const rest = ids;
    let ci = rest.findIndex((x) => x < 8); const a = rest.splice(ci, 1)[0];
    ci = rest.findIndex((x) => x > 8); const b = rest.splice(ci, 1)[0];
    if (rng() < 0.5) { order[10] = a; order[14] = b; } else { order[10] = b; order[14] = a; }
    let k = 0;
    for (let i = 0; i < 15; i++) if (order[i] === undefined) order[i] = rest[k++];
    this.balls = [];
    this.balls.push(this.makeBall(0, 0.25 * L, W / 2));
    const dx = r * Math.sqrt(3) + 0.0004, dy = r + 0.0003;
    let idx = 0;
    for (let row = 0; row < 5; row++) {
      for (let j = 0; j <= row; j++) {
        const x = 0.75 * L + row * dx + (rng() - 0.5) * 0.0003;
        const y = W / 2 + (j - row / 2) * 2 * dy + (rng() - 0.5) * 0.0003;
        this.balls.push(this.makeBall(order[idx++], x, y));
      }
    }
    this.balls.sort((p, q) => p.id - q.id);
    this.t = 0;
  }

  makeBall(id, x, y) {
    return { id, x, y, vx: 0, vy: 0, pocketed: false, R: randomRot(this.rng), dx: 0, dy: 0 };
  }

  onTable() { return this.balls.filter((b) => !b.pocketed); }
  moving() { return this.balls.some((b) => !b.pocketed && (b.vx !== 0 || b.vy !== 0)); }
  maxSpeed() { let m = 0; for (const b of this.balls) if (!b.pocketed) m = Math.max(m, Math.hypot(b.vx, b.vy)); return m; }

  hit(cueSpeed, angle) {
    const c = this.balls[0];
    c.vx = Math.cos(angle) * cueSpeed; c.vy = Math.sin(angle) * cueSpeed;
  }

  step(dt) {
    const h = 1 / 600, n = Math.max(1, Math.ceil(dt / h)), hh = dt / n;
    for (const b of this.balls) { b.dx = 0; b.dy = 0; }
    for (let i = 0; i < n; i++) { this.sub(hh); this.t += hh; }
    // orientation update (rolling without slipping)
    for (const b of this.balls) {
      if (b.pocketed) continue;
      const d = Math.hypot(b.dx, b.dy);
      if (d > 1e-7) b.R = rotMul(rodrigues(-b.dy / d, b.dx / d, 0, d / this.r), b.R);
    }
  }

  sub(h) {
    const r = this.r, g = this.geom, balls = this.balls, t = this.t;
    for (const b of balls) {
      if (b.pocketed) continue;
      const s = Math.hypot(b.vx, b.vy);
      if (s > 0) {
        const dec = this.phys.decel(s) * h;
        if (s <= dec) { b.vx = 0; b.vy = 0; }
        else { const k = (s - dec) / s; b.vx *= k; b.vy *= k; }
        b.x += b.vx * h; b.y += b.vy * h; b.dx += b.vx * h; b.dy += b.vy * h;
      }
    }
    // ball-ball
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i]; if (a.pocketed) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j]; if (b.pocketed) continue;
        const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 >= 4 * r * r || d2 === 0) continue;
        const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
        const vrel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        const ov = 2 * r - d;
        if (vrel > 0) {
          const jimp = 0.5 * (1 + 0.94) * vrel;
          a.vx -= jimp * nx; a.vy -= jimp * ny; b.vx += jimp * nx; b.vy += jimp * ny;
          this.events.push({ type: 'hit', t, a: a.id, b: b.id, v: vrel });
        }
        a.x -= nx * ov / 2; a.y -= ny * ov / 2; b.x += nx * ov / 2; b.y += ny * ov / 2;
      }
    }
    for (const b of balls) {
      if (b.pocketed) continue;
      // jaw tips
      for (const tp of g.tips) {
        const dx = b.x - tp[0], dy = b.y - tp[1], d2 = dx * dx + dy * dy, rr = r + TIP_R;
        if (d2 < rr * rr && d2 > 0) {
          const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, vn = b.vx * nx + b.vy * ny;
          if (vn < 0) { b.vx -= 1.7 * vn * nx; b.vy -= 1.7 * vn * ny; this.events.push({ type: 'rail', t, id: b.id, v: -vn }); }
          b.x = tp[0] + nx * rr; b.y = tp[1] + ny * rr;
        }
      }
      // cushions
      const E = this.phys.E;
      if (b.y < r && inSeg(b.x, g.hSegs)) { if (b.vy < 0) { this.rail(b, -b.vy, t); b.vy = -b.vy * E; b.vx *= 0.985; } b.y = r; }
      if (b.y > this.W - r && inSeg(b.x, g.hSegs)) { if (b.vy > 0) { this.rail(b, b.vy, t); b.vy = -b.vy * E; b.vx *= 0.985; } b.y = this.W - r; }
      if (b.x < r && inSeg(b.y, g.vSegs)) { if (b.vx < 0) { this.rail(b, -b.vx, t); b.vx = -b.vx * E; b.vy *= 0.985; } b.x = r; }
      if (b.x > this.L - r && inSeg(b.y, g.vSegs)) { if (b.vx > 0) { this.rail(b, b.vx, t); b.vx = -b.vx * E; b.vy *= 0.985; } b.x = this.L - r; }
      // pockets
      for (let p = 0; p < 6; p++) {
        const pk = g.pockets[p]; let inside = false;
        if (pk.kind === 'corner') {
          const ax = pk.sx === 1 ? b.x : this.L - b.x, ay = pk.sy === 1 ? b.y : this.W - b.y;
          inside = ax + ay < CM * 0.92;
        } else {
          const ay = pk.sy === 1 ? b.y : this.W - b.y;
          inside = ay < 0 && Math.abs(b.x - this.L / 2) < SM;
        }
        if (inside) { b.pocketed = true; b.vx = b.vy = 0; this.events.push({ type: 'pot', t, id: b.id, pocket: p }); break; }
      }
      // safety: should never leave the table
      if (!b.pocketed && (b.x < -0.2 || b.x > this.L + 0.2 || b.y < -0.2 || b.y > this.W + 0.2)) {
        b.x = clamp(b.x, r, this.L - r); b.y = clamp(b.y, r, this.W - r); b.vx = b.vy = 0;
      }
    }
  }

  rail(b, v, t) { if (v > 0.02) this.events.push({ type: 'rail', t, id: b.id, v }); }
}

// ---------------------------------------------------------------------------------------------

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export class SimGame {
  constructor(opts = {}) {
    this.tableName = opts.table || '9ft';
    this.seed = opts.seed ?? 1;
    this.autoplay = opts.autoplay ?? true;
    this.skill = opts.skill ?? 1;           // 1 = decent amateur, 0 = wild
    this.mistakes = opts.mistakes ?? 0.07;  // chance of deliberately playing a wrong ball
    this.personAmount = opts.person ?? 1;   // 0 = no player in view, 1 = leans over the table for every shot
    this.newGame();
  }

  newGame() {
    this.drillTarget = null; this.drillHome = null; this.respotPending = false; this.drillLog = [];
    const { L, W } = TABLES[this.tableName];
    this.rng = mulberry32(this.seed);
    this.world = new World(L, W, this.rng);
    this.truth = new Game();
    this.truthLog = [];
    this.state = 'idle'; this.stateT = 0;
    this.shotNo = 0; this.isBreak = true;
    this.stick = { on: false, angle: 0, gap: 0.1 };
    this.hand = { on: false, x: 0, y: 0 };
    this.person = { on: false, lean: 0, angle: 0, hx: 0, hy: 0, cx: 0, cy: 0 };
    this.personAmount = this.personAmount ?? 1;
    this.plan = null;
    this.stillT = 0;
    this.lastResult = null;
    this.rerackAt = null;
    this.world.events = [];
  }

  get L() { return this.world.L; }
  get W() { return this.world.W; }

  /** Advance simulated time by dt seconds. */
  step(dt) {
    const w = this.world;
    this.stateT += dt;
    this.updatePerson(dt);
    switch (this.state) {
      case 'idle':
        if (this.rerackAt !== null) { if (this.stateT > this.rerackAt) { const s = this.seed + 1; this.seed = s; this.newGame(); } break; }
        if (this.drillHome && this.respotPending && this.stateT > 1.4) { this.respotDrill(); this.respotPending = false; }
        if (this.stateT > (this.drillHome ? 2.6 : 0.7) && this.autoplay) { this.plan = this.chooseShot(); this.to('aim'); }
        break;
      case 'aim': {
        const p = this.plan, c = w.balls[0];
        this.stick = { on: true, angle: p.angle, gap: 0.09 + 0.045 * Math.sin(this.stateT * 6.2) + Math.max(0, 0.35 - this.stateT) * 0.3 };
        const back = 0.24;
        this.hand = { on: true, x: c.x - Math.cos(p.angle) * back, y: c.y - Math.sin(p.angle) * back };
        if (this.stateT > 1.5) this.to('stroke');
        break;
      }
      case 'stroke': {
        const p = this.plan, c = w.balls[0];
        const u = this.stateT;
        this.stick.on = true; this.stick.angle = p.angle;
        this.stick.gap = u < 0.2 ? 0.1 + 0.04 * (u / 0.2) : Math.max(0, 0.14 * (1 - (u - 0.2) / 0.1));
        this.hand = { on: true, x: c.x - Math.cos(p.angle) * 0.24, y: c.y - Math.sin(p.angle) * 0.24 };
        if (u >= 0.3) {
          w.events = []; w.hit(p.speed, p.angle);
          this.stickX = c.x; this.stickY = c.y;
          this.to('roll');
        }
        break;
      }
      case 'roll': {
        w.step(dt);
        if (this.stateT > 0.5) { this.stick.on = false; this.hand.on = false; }
        else { this.stick.gap = 0; this.stick.on = true; }
        if (!w.moving()) this.stillT += dt; else this.stillT = 0;
        if (this.stillT > 0.5 || this.stateT > 40) this.to('settle');
        break;
      }
      case 'settle':
        if (this.stateT > 0.6) this.finishShot();
        break;
    }
  }

  updatePerson(dt) {
    const p = this.person, amt = this.personAmount;
    if (amt <= 0) { p.on = false; p.lean = 0; return; }
    let target = 0;
    if (this.state === 'aim') { target = 1; p.angle = this.plan.angle; const c = this.world.balls[0]; p.cx = c.x; p.cy = c.y; p.hx = c.x - Math.cos(p.angle) * 0.24; p.hy = c.y - Math.sin(p.angle) * 0.24; }
    else if (this.state === 'stroke') target = 1;
    else if (this.state === 'roll') target = this.stateT < 0.7 ? 1 : 0;
    const rate = target > p.lean ? 1.2 : 1.4;                 // lean in over ~0.8 s, stand up over ~0.7 s
    p.lean = Math.max(0, Math.min(1, p.lean + Math.sign(target - p.lean) * rate * dt * (target === p.lean ? 0 : 1)));
    if (Math.abs(p.lean - target) < rate * dt) p.lean = target;
    p.on = p.lean > 0.01;
  }

  /** Geometry of the player (world metres) for the renderer and for occlusion tests. null if absent. */
  personShapes() {
    const p = this.person; if (!p.on) return null;
    // everything is anchored to where the cue ball sat when the player lined up, so a struck ball cannot drag the body along
    const cx = p.cx, cy = p.cy, a = p.angle, dx = Math.cos(a), dy = Math.sin(a), px = -dy, py = dx, lean = p.lean * this.personAmount, r = this.world.r;
    const head = { x: cx - dx * (0.85 - 0.3 * lean) + px * 0.05, y: cy - dy * (0.85 - 0.3 * lean) + py * 0.05, r: 0.09 };
    const A = [head.x - dx * 0.27 - px * 0.03, head.y - dy * 0.27 - py * 0.03];           // chest centre
    const gap = this.state === 'roll' ? 0 : this.stick.gap;
    const tx = cx - dx * (r + gap), ty = cy - dy * (r + gap);
    return {
      torso: { x: A[0], y: A[1], a: 0.22, b: 0.12, rot: a + Math.PI / 2 },
      head,
      armBridge: { x0: A[0] + px * 0.2 + dx * 0.1, y0: A[1] + py * 0.2 + dy * 0.1, x1: p.hx, y1: p.hy, w: 0.07 },
      armCue: { x0: A[0] - px * 0.2 + dx * 0.04, y0: A[1] - py * 0.2 + dy * 0.04, x1: tx - dx * 0.78 + px * 0.02, y1: ty - dy * 0.78 + py * 0.02, w: 0.07 },
      hand: { x: p.hx, y: p.hy, rx: 0.055, ry: 0.042, rot: a },
    };
  }

  /** Is the table point (x, y) hidden behind the player, stick or hand right now? */
  occludes(x, y, margin = 0) {
    const sh = this.personShapes();
    const segD = (x0, y0, x1, y1) => segDist(x, y, x0, y0, x1, y1);
    if (sh) {
      const t = sh.torso, ca = Math.cos(t.rot), sa = Math.sin(t.rot);
      const ex = (x - t.x) * ca + (y - t.y) * sa, ey = -(x - t.x) * sa + (y - t.y) * ca;
      if ((ex / (t.a + margin)) ** 2 + (ey / (t.b + margin)) ** 2 < 1) return true;
      if (Math.hypot(x - sh.head.x, y - sh.head.y) < sh.head.r + margin) return true;
      for (const arm of [sh.armBridge, sh.armCue]) if (segD(arm.x0, arm.y0, arm.x1, arm.y1) < arm.w / 2 + margin) return true;
      const h = sh.hand, hc = Math.cos(h.rot), hs = Math.sin(h.rot), hx = (x - h.x) * hc + (y - h.y) * hs, hy = -(x - h.x) * hs + (y - h.y) * hc;
      if ((hx / (h.rx + margin)) ** 2 + (hy / (h.ry + margin)) ** 2 < 1) return true;
    }
    if (this.stick.on) {
      const c = this.world.balls[0], a = this.stick.angle, dx = Math.cos(a), dy = Math.sin(a);
      const bx = (this.state === 'roll' ? this.stickX : c.x) ?? c.x, by = (this.state === 'roll' ? this.stickY : c.y) ?? c.y;
      const tx = bx - dx * (this.world.r + this.stick.gap), ty = by - dy * (this.world.r + this.stick.gap);
      if (segD(tx, ty, tx - dx * 1.4, ty - dy * 1.4) < 0.008 + margin) return true;
    }
    return false;
  }

  /** Test / demo hook: something shoves a ball (a sleeve, a hand). Only between shots. */
  nudge(id, dx, dy) { const b = this.world.balls[id]; if (!b || b.pocketed) return false; b.x = Math.min(this.world.L - 0.04, Math.max(0.04, b.x + dx)); b.y = Math.min(this.world.W - 0.04, Math.max(0.04, b.y + dy)); return true; }

  to(s) { this.state = s; this.stateT = 0; if (s === 'roll') this.stillT = 0; }

  finishShot() {
    const w = this.world;
    const rec = buildShotRecord(w.events, this.isBreak);
    const res = this.truth.evaluate(rec);
    this.lastResult = { rec, res, shot: ++this.shotNo };
    this.truthLog.push(this.lastResult);
    this.isBreak = false;
    for (const e of w.events) if (e.type === 'pot') w.balls[e.id].pocketed = true;
    this.plan = null;
    this.to('idle');
    if (this.drillHome) {
      const c = w.balls[0], db = w.balls[this.drillTarget.ball];
      (this.drillLog ||= []).push({ cue: c.pocketed ? null : [c.x, c.y], potted: db.pocketed && rec.potPockets[db.id] === this.drillTarget.pocket });
      this.respotPending = true; return;
    }
    if (res.gameOver || res.rerack) { this.rerackAt = 4; return; }
    if (res.ballInHand && (this.autoplay || !this.world.balls[0].pocketed)) { if (this.autoplay) this.placeCueBot(); }
  }

  /** Drill practice: put the cue ball and the drill ball back where they started. */
  respotDrill() {
    const h = this.drillHome, w = this.world;
    for (const [id, pos] of [[0, h.cue], [this.drillTarget.ball, h.ball]]) { const b = w.balls[id]; b.x = pos[0]; b.y = pos[1]; b.vx = b.vy = 0; b.pocketed = false; }
    this.isBreak = false;
  }

  /** Ball in hand: put the cue ball somewhere sensible. */
  placeCueBot() {
    const w = this.world, c = w.balls[0], r = w.r;
    for (let k = 0; k < 60; k++) {
      const x = 0.1 + this.rng() * (w.L - 0.2), y = 0.1 + this.rng() * (w.W - 0.2);
      if (w.balls.every((b) => b.id === 0 || b.pocketed || Math.hypot(b.x - x, b.y - y) > 3 * r)) {
        c.x = x; c.y = y; c.vx = c.vy = 0; c.pocketed = false; return;
      }
    }
  }

  placeCue(x, y) {
    const w = this.world, c = w.balls[0];
    if (w.balls.some((b) => b.id !== 0 && !b.pocketed && Math.hypot(b.x - x, b.y - y) < 2.1 * w.r)) return false;
    c.x = clamp(x, w.r, w.L - w.r); c.y = clamp(y, w.r, w.W - w.r); c.vx = c.vy = 0; c.pocketed = false;
    return true;
  }

  /** Manual shot from the UI. */
  playerShot(angle, speed) {
    if (this.state !== 'idle' || this.world.balls[0].pocketed) return false;
    this.plan = { angle, speed: clamp(speed, 0.3, 8.5) };
    this.to('aim'); this.stateT = 1.0; // shorter aim
    return true;
  }

  chooseShot() {
    const w = this.world, rng = this.rng, r = w.r, g = w.geom;
    const cue = w.balls[0];
    if (this.isBreak) {
      const head = w.balls.find((b) => b.id !== 0 && !b.pocketed);
      const hx = 0.75 * w.L, hy = w.W / 2;
      void head;
      cue.y = w.W / 2 + (rng() - 0.5) * 0.25;
      const ang = Math.atan2(hy - cue.y, hx - cue.x) + gauss(rng) * 0.012;
      return { angle: ang, speed: 6.5 + rng() * 1.5, kind: 'break' };
    }
    if (this.drillTarget) {
      const tb = w.balls[this.drillTarget.ball], pk = g.pockets[this.drillTarget.pocket];
      const ax = pk.kind === 'corner' ? pk.x + pk.sx * 0.03 : pk.x, ay = pk.y;
      const tdx = ax - tb.x, tdy = ay - tb.y, td = Math.hypot(tdx, tdy);
      const gx = tb.x - (tdx / td) * 2 * r, gy = tb.y - (tdy / td) * 2 * r;
      return { angle: Math.atan2(gy - cue.y, gx - cue.x), speed: 1.6 + rng() * 1.2, kind: 'drill' };
    }
    const on = w.onTable().filter((b) => b.id !== 0);
    let targets = this.truth.legalTargets(on.map((b) => b.id));
    if (rng() < this.mistakes && on.length > 1) {
      const wrong = on.filter((b) => !targets.includes(b.id));
      if (wrong.length) targets = [wrong[Math.floor(rng() * wrong.length)].id];
    }
    const cands = [];
    for (const tid of targets) {
      const tb = w.balls[tid];
      for (const pk of g.pockets) {
        const ax = pk.kind === 'corner' ? pk.x + pk.sx * 0.03 : pk.x, ay = pk.kind === 'corner' ? pk.y + pk.sy * 0.03 : pk.y + pk.sy * 0.0;
        const tdx = ax - tb.x, tdy = ay - tb.y, td = Math.hypot(tdx, tdy);
        const gx = tb.x - (tdx / td) * 2 * r, gy = tb.y - (tdy / td) * 2 * r;
        if (gx < r || gx > w.L - r || gy < r || gy > w.W - r) continue;
        const cdx = gx - cue.x, cdy = gy - cue.y, cd = Math.hypot(cdx, cdy);
        if (cd < 1e-6) continue;
        const cosCut = (cdx * tdx + cdy * tdy) / (cd * td);
        if (cosCut < 0.35) continue;
        let clear = true;
        for (const o of on) {
          if (o.id === tid) continue;
          if (segDist(o.x, o.y, cue.x, cue.y, gx, gy) < 2 * r * 0.98 || segDist(o.x, o.y, tb.x, tb.y, ax, ay) < 2 * r * 0.98) { clear = false; break; }
        }
        if (!clear) continue;
        cands.push({ tid, angle: Math.atan2(cdy, cdx), score: cosCut * 2 - (cd + td) * 0.6, dist: cd + td });
      }
    }
    if (!cands.length) {
      // no clean pot: just hit the nearest legal ball medium-soft
      let best = null;
      for (const tid of targets) { const tb = w.balls[tid]; const d = Math.hypot(tb.x - cue.x, tb.y - cue.y); if (!best || d < best.d) best = { d, tb }; }
      if (!best) best = { d: 1, tb: on[0] };
      return { angle: Math.atan2(best.tb.y - cue.y, best.tb.x - cue.x) + gauss(rng) * 0.01, speed: 1.2 + rng(), kind: 'push' };
    }
    cands.sort((a, b) => b.score - a.score);
    const pick = cands[Math.min(cands.length - 1, Math.floor(rng() * rng() * 3))];
    const sigma = 0.0045 / Math.max(0.2, this.skill);
    let speed = clamp(1.0 + 0.95 * pick.dist, 1.1, 4.8) * (1 + gauss(rng) * 0.05);
    if (rng() < 0.04) speed = 0.45 + rng() * 0.3; // very soft: may not reach a rail
    return { angle: pick.angle + gauss(rng) * sigma, speed, kind: 'pot', target: pick.tid };
  }
}
