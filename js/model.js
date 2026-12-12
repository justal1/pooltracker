// The table model: what we BELIEVE about the balls, kept separate from what the camera saw this frame.
// A resting ball stays exactly where it is until there is repeated evidence it moved, so a dropped detection never makes it
// blink. A moving ball keeps rolling on physics when the camera loses it for a frame or two. A ball we have not seen for a
// while is shown as "unsure" rather than deleted. The display and the forecast come from here, never from raw detections.
import { World, REAL_PHYSICS } from './sim.js';
import { mulberry32 } from './geometry.js';
import { BALL_R } from './ballset.js';

const median = (a) => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };

export class TableModel {
  constructor(L, W) { this.L = L; this.W = W; this.reset(); }

  reset() {
    this.t = 0; this.frame = 0; this.fc = null;
    this.balls = Array.from({ length: 16 }, (_, id) => ({ id, x: 0, y: 0, vx: 0, vy: 0, mode: 'absent', unsure: false, missT: 0, obs: [], mh: [], lockN: 0, bareN: 0, conf: 0 }));
    this.stats = { shownDrops: 0 };
  }

  /** Feed one frame: the tracker (its tracks are the observations) and the time. probe(x,y,r) = how much of that disc is not bare cloth. */
  update(tracker, t, probe = null) {
    const dt = this.t ? Math.min(0.25, Math.max(0.004, t - this.t)) : 1 / 30; this.t = t; this.frame++;
    for (const tr of tracker.tracks) {
      const b = this.balls[tr.id];
      if (tr.status === 'pocketed') { if (b.mode === 'rest' || b.mode === 'moving') this.stats.shownDrops++; b.mode = 'pocketed'; b.vx = b.vy = 0; b.unsure = false; continue; }
      if (tr.status !== 'active') { if (b.mode !== 'pocketed') b.mode = 'absent'; continue; }
      if (b.mode === 'absent' || b.mode === 'pocketed') { b.mode = 'rest'; b.x = tr.x; b.y = tr.y; b.vx = b.vy = 0; b.obs = []; b.missT = 0; b.unsure = false; }
      const seen = tr.missing === 0;
      if (seen) {
        b.hidden = false; b.missT = 0; b.bareN = 0; b.unsure = false; b.conf = Math.min(1, b.conf + 0.1);
        if (tr.rest) {
          b.obs.push([tr.x, tr.y]); if (b.obs.length > 9) b.obs.shift();
          const mx = median(b.obs.map((p) => p[0])), my = median(b.obs.map((p) => p[1]));
          if (b.mode !== 'rest') { b.mode = 'rest'; b.x = mx; b.y = my; b.vx = b.vy = 0; b.lockN = 0; }
          else {
            // a resting ball moves only on repeated evidence (>1.2 cm for 4 frames), which also averages out detection jitter
            const d = Math.hypot(mx - b.x, my - b.y);
            if (d > 0.012) { if (++b.lockN >= 4) { b.x = mx; b.y = my; b.lockN = 0; b.obs = b.obs.slice(-3); } } else { b.lockN = 0; b.x += 0.2 * (mx - b.x); b.y += 0.2 * (my - b.y); }
          }
        } else if (b.mode === 'rest' && !this.realMove(b, tr, probe)) {
          // the tracker thinks it twitched, but it has not really gone anywhere: jitter, a shadow, a hand or the cue passing close. Stay put.
          b.obs.length = 0; b.lockN = 0; b.jitter = (b.jitter || 0) + 1;
        } else {
          if (b.mode !== 'moving') b.mh = [];
          b.mode = 'moving'; b.obs.length = 0; b.lockN = 0; b.x = tr.x; b.y = tr.y;
          // velocity: least-squares line through the last few observed positions (much less noisy than a one-step difference,
          // and short enough that it follows a ball that has just hit something)
          const mh = b.mh; mh.push([t, tr.x, tr.y]); if (mh.length > 4) mh.shift();
          if (mh.length >= 3) {
            const n = mh.length, tm = mh.reduce((a, q) => a + q[0], 0) / n; let sxx = 0, sxy = 0, syy = 0;
            for (const q of mh) { const dtq = q[0] - tm; sxx += dtq * dtq; sxy += dtq * (q[1] - mh[0][1]); syy += dtq * (q[2] - mh[0][2]); }
            if (sxx > 1e-6) { b.vx = sxy / sxx; b.vy = syy / sxx; } else { b.vx = tr.svx; b.vy = tr.svy; }
          } else { b.vx = tr.svx; b.vy = tr.svy; }
        }
      } else {
        b.missT += dt; b.conf = Math.max(0, b.conf - 0.02);
        if (b.mode === 'moving') { this.coast(b, dt); if (Math.hypot(b.vx, b.vy) > 0.1 && this.nearPocket(b)) b.hidden = true; }
        else if (b.mode === 'rest') {
          // a resting ball that is not seen is, almost always, still there (hand, shadow, glare): keep it, and only call it
          // unsure after a while, or sooner if the spot is plainly bare cloth
          if (probe && probe(b.x, b.y, BALL_R * 0.7) < 0.15) b.bareN++; else b.bareN = 0;
          if (b.missT > 1.5 || b.bareN > 12) b.unsure = true;
        }
        if (b.mode === 'moving' && b.missT > 0.7) b.unsure = true;
      }
    }
  }

  /** Has a resting ball really started to move? It must have travelled (about a ball radius), or hit fast. Next to a hand or cue
   *  (lots of non-cloth around it) the bar is higher, because that is exactly when detections wobble and fake a ball moving. */
  realMove(b, tr, probe) {
    const dd = Math.hypot(tr.x - b.x, tr.y - b.y), sp = Math.hypot(tr.svx, tr.svy);
    const nearHand = !!probe && probe(b.x, b.y, 2.2 * BALL_R) > 0.4;      // a lone ball fills about 0.2 of that disc; more means a hand, arm or cue beside it
    b.nearHand = nearHand;
    if (nearHand) return dd > 0.05 || (sp > 0.8 && dd > 0.025);
    return dd > 0.025;
  }

  /** Roll a ball on without observations: decelerate, bounce off cushions, settle. */
  coast(b, dt) {
    let sp = Math.hypot(b.vx, b.vy);
    if (sp < 1e-6) { b.mode = 'rest'; return; }
    const nsp = Math.max(0, sp - REAL_PHYSICS.decel(sp) * dt), k = nsp / sp; b.vx *= k; b.vy *= k; sp = nsp;
    b.x += b.vx * dt; b.y += b.vy * dt;
    const r = BALL_R;
    if (b.x < r) { b.x = r; b.vx = Math.abs(b.vx) * REAL_PHYSICS.E; } if (b.x > this.L - r) { b.x = this.L - r; b.vx = -Math.abs(b.vx) * REAL_PHYSICS.E; }
    if (b.y < r) { b.y = r; b.vy = Math.abs(b.vy) * REAL_PHYSICS.E; } if (b.y > this.W - r) { b.y = this.W - r; b.vy = -Math.abs(b.vy) * REAL_PHYSICS.E; }
    if (sp < 0.03) { b.mode = 'rest'; b.vx = b.vy = 0; b.obs = []; }
  }

  /** The balls to draw: everything we believe is on the table. */
  nearPocket(b) { const { L, W } = this; return [[0, 0], [L / 2, 0], [L, 0], [0, W], [L / 2, W], [L, W]].some(([px, py]) => Math.hypot(b.x - px, b.y - py) < 0.075); }
  view() { return this.balls.filter((b) => (b.mode === 'rest' || b.mode === 'moving') && !b.hidden); }
  anyMoving() { return this.balls.some((b) => b.mode === 'moving' && Math.hypot(b.vx, b.vy) > 0.05); }

  /** One physics run from the current beliefs. vel(b) may perturb a moving ball's velocity. Returns paths, resting spots, pots. */
  run(maxT, vel) {
    const w = new World(this.L, this.W, mulberry32(1)); w.events = []; w.phys = this.physics || REAL_PHYSICS;
    w.balls = this.balls.map((b) => { const wb = w.makeBall(b.id, b.x, b.y); wb.pocketed = !(b.mode === 'rest' || b.mode === 'moving'); if (b.mode === 'moving') { const v = vel ? vel(b) : [b.vx, b.vy]; wb.vx = v[0]; wb.vy = v[1]; } return wb; });
    const paths = {}, start = {};
    for (const wb of w.balls) if (!wb.pocketed) { paths[wb.id] = [[wb.x, wb.y]]; start[wb.id] = [wb.x, wb.y]; }
    let t = 0, acc = 0; const dt = 1 / 60;
    while (t < maxT && w.moving()) {
      w.step(dt); t += dt; acc += dt;
      if (acc >= 1 / 30) { acc = 0; for (const wb of w.balls) { const p = paths[wb.id]; if (!p || wb.pocketed) continue; const l = p[p.length - 1]; if (Math.hypot(wb.x - l[0], wb.y - l[1]) > 0.004) p.push([wb.x, wb.y]); } }
    }
    const rest = {}, moved = {};
    for (const wb of w.balls) if (!wb.pocketed && paths[wb.id]) { rest[wb.id] = [wb.x, wb.y]; if (Math.hypot(wb.x - start[wb.id][0], wb.y - start[wb.id][1]) > 0.02) moved[wb.id] = paths[wb.id]; }
    return { paths: moved, rest, pots: w.events.filter((e) => e.type === 'pot'), duration: t };
  }

  /** The central forecast (what the current velocities give). */
  forecast(maxT = 4) { return this.anyMoving() ? this.run(maxT, null) : null; }

  /** Run the physics K more times with the velocities jittered by how well we really know them. Returns the central run plus, for
   *  every ball that may move: the chance it is potted (and where), and the middle of where it ends up. This is what makes a forecast
   *  honest: a shot that only just clips a pocket gets 50%, not a confident yes or no. */
  ensemble(K = 10, maxT = 4, rng = Math.random) {
    if (!this.anyMoving()) return null;
    const main = this.run(maxT, null), runs = [];
    const gauss = () => { let u = 0; for (let i = 0; i < 4; i++) u += rng(); return (u - 2) * 1.73; };
    for (let k = 0; k < K; k++) runs.push(this.run(maxT, (b) => { const sp = Math.hypot(b.vx, b.vy), sg = 0.02 + 0.012 * sp; return [b.vx + sg * gauss(), b.vy + sg * gauss()]; }));
    const all = [main, ...runs], ids = new Set(); for (const r of all) { for (const id in r.rest) ids.add(+id); for (const e of r.pots) ids.add(e.id); }
    const potProb = {}, potPocket = {}, mid = {}, spread = {};
    for (const id of ids) {
      const pots = all.filter((r) => r.pots.some((e) => e.id === id)); potProb[id] = pots.length / all.length;
      if (pots.length) { const cnt = {}; for (const r of pots) { const e = r.pots.find((q) => q.id === id); cnt[e.pocket] = (cnt[e.pocket] || 0) + 1; } potPocket[id] = +Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0]; }
      const pts = all.filter((r) => r.rest[id]).map((r) => r.rest[id]);
      if (pts.length) { const mx = median(pts.map((p) => p[0])), my = median(pts.map((p) => p[1])); mid[id] = [mx, my]; spread[id] = median(pts.map((p) => Math.hypot(p[0] - mx, p[1] - my))); }
    }
    return { main, potProb, potPocket, mid, spread, runs: all.length };
  }
}
