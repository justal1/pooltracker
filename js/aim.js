// Finds the cue stick in the top-down mask and works out where the player is aiming.
// The stick shows up as a thin straight foreground strip behind the cue ball. Arms, hands and torsos are
// thick, balls are round, so "thin" (foreground on the ray, background a few pixels either side) isolates it.

export class AimTracker {
  constructor() { this.hist = []; this.angle = null; this.misses = 0; this.conf = 0; }

  reset() { this.hist = []; this.angle = null; this.misses = 0; this.conf = 0; }

  /** vision: TableVision after detect(); cue: {x, y} in metres or null. Returns {angle, conf, tip} or null. */
  update(vision, cue) {
    const found = cue ? scan(vision, cue.x * vision.s, cue.y * vision.s) : null;
    if (found) {
      this.hist.push(found.angle); if (this.hist.length > 8) this.hist.shift();
      this.conf = found.score; this.tip = found.tipDist / vision.s; this.misses = 0;
    } else if (++this.misses > 6) { this.hist = []; this.angle = null; this.conf = 0; }
    // robust estimate: the angle with the most agreeing recent detections (within 8 degrees); needs 3 of them
    const tol = 8 * Math.PI / 180, ang = (a, b) => Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    let best = null;
    for (const a of this.hist) {
      const group = this.hist.filter((b) => ang(a, b) < tol);
      if (!best || group.length > best.length) best = group;
    }
    if (!best || best.length < 3) { if (this.misses > 6 || !best) this.angle = null; return this.angle === null ? null : { angle: this.angle, conf: this.conf, tip: this.tip }; }
    let sx = 0, sy = 0; for (const a of best) { sx += Math.cos(a); sy += Math.sin(a); }
    this.angle = Math.atan2(sy, sx);
    return { angle: this.angle, conf: this.conf, tip: this.tip };
  }
}

function scan(v, cx, cy) {
  const { ww, wh, fg2, s } = v;
  const rpx = v.r, d0 = rpx * 1.15, d1 = Math.min(1.25 * s, 900);
  const lat = Math.max(4, 0.021 * s);                  // lateral clearance in px that a thin stick must have
  const at = (x, y) => { const i = x | 0, j = y | 0; return i >= 0 && j >= 0 && i < ww && j < wh ? fg2[j * ww + i] : 0; };
  let best = null;
  const evalAngle = (th) => {
    const ux = Math.cos(th), uy = Math.sin(th), nx = -uy, ny = ux;
    let count = 0, first = -1, run = 0, bestRun = 0, gap = 0;
    for (let d = d0; d < d1; d += 1.5) {
      const px = cx + ux * d, py = cy + uy * d;
      const thin = at(px, py) && !at(px + nx * lat, py + ny * lat) && !at(px - nx * lat, py - ny * lat);
      if (thin) { count++; if (first < 0) first = d; run++; gap = 0; if (run > bestRun) bestRun = run; }
      else if (++gap > 4) run = 0;
    }
    return { th, count, first, bestRun };
  };
  for (let deg = 0; deg < 360; deg += 1) {
    const e = evalAngle(deg * Math.PI / 180);
    if (e.count >= 10 && e.bestRun * 1.5 >= 0.08 * s && e.first >= 0 && e.first < 0.2 * s && (!best || e.count > best.count)) best = e;
  }
  if (!best) return null;
  // refine around the best coarse angle
  let ref = best;
  for (let k = -10; k <= 10; k++) {
    const e = evalAngle(best.th + k * 0.1 * Math.PI / 180);
    if (e.count > ref.count) ref = e;
  }
  // the stick lies behind the ball; the player aims the opposite way
  return { angle: ref.th + Math.PI, score: ref.count, tipDist: ref.first };
}
