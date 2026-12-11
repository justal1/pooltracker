// The table model: what we BELIEVE about the balls, kept separate from what the camera saw this frame.
// A resting ball stays exactly where it is until there is repeated evidence it moved, so a dropped detection never makes it
// blink. A moving ball keeps rolling on physics when the camera loses it for a frame or two. A ball we have not seen for a
// while is shown as "unsure" rather than deleted. The display and the forecast come from here, never from raw detections.
import { World } from './sim.js';
import { mulberry32 } from './geometry.js';
import { BALL_R } from './ballset.js';

const median = (a) => { const s = a.slice().sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; };
const DECEL = 0.22;            // m/s^2 rolling resistance on cloth (matches the simulator closely enough to coast a few frames)

export class TableModel {
  constructor(L, W) { this.L = L; this.W = W; this.reset(); }

  reset() {
    this.t = 0; this.frame = 0; this.fc = null;
    this.balls = Array.from({ length: 16 }, (_, id) => ({ id, x: 0, y: 0, vx: 0, vy: 0, mode: 'absent', unsure: false, missT: 0, obs: [], lockN: 0, bareN: 0, conf: 0 }));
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
        } else {
          b.mode = 'moving'; b.obs.length = 0; b.lockN = 0; b.x = tr.x; b.y = tr.y; b.vx = tr.svx; b.vy = tr.svy;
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

  /** Roll a ball on without observations: decelerate, bounce off cushions, settle. */
  coast(b, dt) {
    let sp = Math.hypot(b.vx, b.vy);
    if (sp < 1e-6) { b.mode = 'rest'; return; }
    const nsp = Math.max(0, sp - DECEL * dt), k = nsp / sp; b.vx *= k; b.vy *= k; sp = nsp;
    b.x += b.vx * dt; b.y += b.vy * dt;
    const r = BALL_R;
    if (b.x < r) { b.x = r; b.vx = Math.abs(b.vx) * 0.85; } if (b.x > this.L - r) { b.x = this.L - r; b.vx = -Math.abs(b.vx) * 0.85; }
    if (b.y < r) { b.y = r; b.vy = Math.abs(b.vy) * 0.85; } if (b.y > this.W - r) { b.y = this.W - r; b.vy = -Math.abs(b.vy) * 0.85; }
    if (sp < 0.03) { b.mode = 'rest'; b.vx = b.vy = 0; b.obs = []; }
  }

  /** The balls to draw: everything we believe is on the table. */
  nearPocket(b) { const { L, W } = this; return [[0, 0], [L / 2, 0], [L, 0], [0, W], [L / 2, W], [L, W]].some(([px, py]) => Math.hypot(b.x - px, b.y - py) < 0.075); }
  view() { return this.balls.filter((b) => (b.mode === 'rest' || b.mode === 'moving') && !b.hidden); }
  anyMoving() { return this.balls.some((b) => b.mode === 'moving' && Math.hypot(b.vx, b.vy) > 0.05); }

  /** Run the physics forward from the current beliefs. Returns paths (straight legs between contacts), resting spots and pots. */
  forecast(maxT = 4) {
    if (!this.anyMoving()) return null;
    const w = new World(this.L, this.W, mulberry32(1)); w.events = [];
    w.balls = this.balls.map((b) => { const wb = w.makeBall(b.id, b.x, b.y); wb.pocketed = !(b.mode === 'rest' || b.mode === 'moving'); if (b.mode === 'moving') { wb.vx = b.vx; wb.vy = b.vy; } return wb; });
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
}
