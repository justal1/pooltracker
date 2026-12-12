// Finds the cue stick in the top-down mask and works out where the player is aiming.
// The stick shows up as a thin straight foreground strip behind the cue ball. Arms, hands and torsos are
// thick, balls are round, so "thin" (foreground on the ray, background a few pixels either side) isolates it.

export class AimTracker {
  constructor() { this.hist = []; this.histT = []; this.angle = null; this.misses = 0; this.conf = 0; }

  reset() { this.stable = null; this.chal = null; this.hist = []; this.histT = []; this.angle = null; this.misses = 0; this.conf = 0; }

  /** vision: TableVision after detect(); cue: {x, y} in metres or null. Returns {angle, conf, tip} or null. */
  update(vision, cue, img = null, t = 0) {
    const inner = cue ? scan(vision, cue.x * vision.s, cue.y * vision.s) : null;
    // the stick runs out over the cushion and rail, where the warped table image cannot see it: look for it in the camera picture itself
    let raw = null;
    if (cue && img && this.rawOn !== false) raw = scanRaw(img, vision, cue.x, cue.y);
    this.dbg = { inner: inner ? inner.angle : null, raw: raw ? raw.angle : null };
    // both detectors see the same stick: when they agree, use both (independent errors average out); when they do not, trust the one that
    // has the cloth model behind it, and otherwise whichever one found something
    const angDiff = (a, b) => Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    let found = inner || raw; this.src = inner ? 'table' : raw ? 'image' : null;
    if (inner && raw && angDiff(inner.angle, raw.angle) < 10 * Math.PI / 180) {
      found = { angle: Math.atan2(Math.sin(inner.angle) + Math.sin(raw.angle), Math.cos(inner.angle) + Math.cos(raw.angle)), score: Math.max(inner.score, raw.score), tipDist: inner.tipDist }; this.src = 'both';
    }
    if (found) {
      this.inst = { angle: found.angle, t };
      this.hist.push(found.angle); this.histT.push(t); if (this.hist.length > 8) { this.hist.shift(); this.histT.shift(); }
      this.conf = found.score; this.tip = found.tipDist / vision.s; this.misses = 0;
    } else if (++this.misses > 6) { this.hist = []; this.histT = []; this.angle = null; this.conf = 0; this.stable = null; this.chal = null; }
    // the player walks round the table and the stick swings: readings older than 0.6 s say nothing about where it points now
    while (this.histT.length && t - this.histT[0] > 0.6) { this.hist.shift(); this.histT.shift(); }
    // robust estimate: the angle with the most agreeing recent detections (within 8 degrees); needs 3 of them
    const tol = 8 * Math.PI / 180, ang = (a, b) => Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    let best = null;
    for (const a of this.hist) {
      const group = this.hist.filter((b) => ang(a, b) < tol);
      if (!best || group.length > best.length) best = group;
    }
    if (!best || best.length < 3) { if (this.misses > 6 || !best) this.angle = null; return this.angle === null ? null : { angle: this.angle, conf: this.conf, tip: this.tip }; }
    let sx = 0, sy = 0; for (const a of best) { sx += Math.cos(a); sy += Math.sin(a); }
    let cand = Math.atan2(sy, sx);
    // inertia: an aim that has held steady for a while is not overturned by a different reading that lasts under ~1 s. At the end of the
    // stroke, with the stick moving and the tip at the ball, the detector can latch onto some other thin line (a sleeve, the far edge).
    const st = this.stable, SWITCH = 25 * Math.PI / 180;
    if (st && t - st.since >= 0.8 && ang(cand, st.angle) > SWITCH) {
      if (!this.chal || ang(cand, this.chal.angle) > tol) this.chal = { angle: cand, since: t };
      if (t - this.chal.since < 0.9) cand = st.angle;           // not yet convincing: keep the steady aim
      else { this.stable = { angle: cand, since: this.chal.since }; this.chal = null; }
    } else {
      this.chal = null;
      if (!st || ang(cand, st.angle) > tol) this.stable = { angle: cand, since: t }; else this.stable = { angle: cand, since: st.since };
    }
    this.angle = cand;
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

/** The stick seen in the raw camera image, as a thin line (centre unlike both sides, the two sides alike) running out from the cue ball,
 *  straight across the cushion and over the rail. Rays are cast in the image itself, so nothing has to be inside the table. */
function scanRaw(img, v, cx, cy) {
  const sw = img.width, sh = img.height, D = img.data;
  const b = v.tableToImg(cx, cy), p1 = v.tableToImg(cx + 0.1, cy), p2 = v.tableToImg(cx, cy + 0.1);
  if (!(b[0] > 0 && b[0] < sw && b[1] > 0 && b[1] < sh)) return null;
  const pxm = (Math.hypot(p1[0] - b[0], p1[1] - b[1]) + Math.hypot(p2[0] - b[0], p2[1] - b[1])) / 0.2;
  const rpx = 0.0286 * pxm, side = Math.max(3, 0.022 * pxm), step = Math.max(1, 0.004 * pxm), s0 = rpx * 1.25, s1 = 1.5 * pxm;
  const need = 0.12 * pxm, T = 30;
  const px = (x, y) => { const i = Math.round(x), j = Math.round(y); if (i < 0 || j < 0 || i >= sw || j >= sh) return null; const o = (j * sw + i) * 4; return [D[o], D[o + 1], D[o + 2]]; };
  const dist = (a, c) => Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
  const evalAngle = (ph) => {
    const ux = Math.cos(ph), uy = Math.sin(ph), nx = -uy, ny = ux;
    let count = 0, first = -1, run = 0, bestRun = 0, gap = 0, total = 0;
    for (let d = s0; d < s1; d += step) {
      const x = b[0] + ux * d, y = b[1] + uy * d, c = px(x, y); if (!c) break;
      const a = px(x + nx * side, y + ny * side), e = px(x - nx * side, y - ny * side); if (!a || !e) break;
      total++;
      const m = [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2, (a[2] + e[2]) / 2], ridge = dist(c, m), sides = dist(a, e);
      if (ridge > T && sides < 0.6 * ridge + 10) { count++; if (first < 0) first = d; run++; gap = 0; if (run > bestRun) bestRun = run; } else if (++gap > 4) run = 0;
    }
    return { ph, count, first, bestRun: bestRun * step, total };
  };
  let best = null;
  for (let deg = 0; deg < 360; deg += 1) {
    const e = evalAngle(deg * Math.PI / 180);
    if (e.bestRun >= need && e.first >= 0 && e.first < 0.22 * pxm && (!best || e.count > best.count)) best = e;
  }
  if (!best) return null;
  let ref = best;
  for (let k = -10; k <= 10; k++) { const e = evalAngle(best.ph + k * 0.1 * Math.PI / 180); if (e.count > ref.count) ref = e; }
  // ground angle from the stretch close to the tip (the stick is nearly at ball height there, so little parallax)
  const q = [b[0] + Math.cos(ref.ph) * 0.16 * pxm, b[1] + Math.sin(ref.ph) * 0.16 * pxm], w0 = v.imgToWarp(b[0], b[1]), w1 = v.imgToWarp(q[0], q[1]);
  const th = Math.atan2(w1[1] - w0[1], w1[0] - w0[0]);
  return { angle: th + Math.PI, score: ref.count, tipDist: (ref.first / pxm) * v.s };
}
