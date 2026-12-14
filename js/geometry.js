// Small geometry / colour / assignment helpers. No dependencies.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gauss(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Solve the 3x3 homography H (h33=1) mapping src[i] -> dst[i] for 4 point pairs. */
export function solveHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const h = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * h[k];
    h[r] = s / A[r][r];
  }
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function applyH(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

export function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  const up = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  lo.pop(); up.pop();
  return lo.concat(up);
}

/** Minimum-area bounding rectangle of a convex hull. Returns 4 corners ordered TL,TR,BR,BL where
 *  TL->TR is the long side. */
export function minAreaRect(hull) {
  let best = null;
  const n = hull.length;
  for (let i = 0; i < n; i++) {
    const a = hull[i], b = hull[(i + 1) % n];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 1e-9) continue;
    const ux = ex / len, uy = ey / len, vx = -uy, vy = ux;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const pu = p[0] * ux + p[1] * uy, pv = p[0] * vx + p[1] * vy;
      if (pu < minU) minU = pu; if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv; if (pv > maxV) maxV = pv;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) best = { area, ux, uy, vx, vy, minU, maxU, minV, maxV };
  }
  if (!best) return null;
  const { ux, uy, vx, vy, minU, maxU, minV, maxV } = best;
  const pt = (u, v) => [u * ux + v * vx, u * uy + v * vy];
  let c = [pt(minU, minV), pt(maxU, minV), pt(maxU, maxV), pt(minU, maxV)]; // clockwise in image coords
  // make edge c0->c1 the long one
  const l01 = Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]);
  const l12 = Math.hypot(c[2][0] - c[1][0], c[2][1] - c[1][1]);
  if (l12 > l01) c = [c[1], c[2], c[3], c[0]];
  // choose among the two 180-degree equivalents the one whose TL is nearest the image origin
  if (c[2][0] + c[2][1] < c[0][0] + c[0][1]) c = [c[2], c[3], c[0], c[1]];
  return c;
}

export function polyArea(p) {
  let s = 0;
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
}

/** Assignment problem. cost is nr x nc (array of arrays). Returns rowToCol (-1 = unassigned). */
export function hungarian(cost, nr, nc) {
  const n = Math.max(nr, nc);
  if (n === 0) return [];
  const a = [];
  for (let i = 0; i < n; i++) {
    const row = new Float64Array(n);
    for (let j = 0; j < n; j++) row[j] = i < nr && j < nc ? cost[i][j] : 0;
    a.push(row);
  }
  const u = new Float64Array(n + 1), v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1), way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Infinity);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = a[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out = new Array(nr).fill(-1);
  for (let j = 1; j <= n; j++) {
    const r = p[j] - 1;
    if (r >= 0 && r < nr && j - 1 < nc) out[r] = j - 1;
  }
  return out;
}

export function rgb2hsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return [h, mx === 0 ? 0 : d / mx, mx];
}

export function hueDist(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Closest distance between two points moving linearly over [0,dt]. Returns {d, tau}. */
export function closestApproach(ax, ay, avx, avy, bx, by, bvx, bvy, dt) {
  const dx = ax - bx, dy = ay - by, wx = avx - bvx, wy = avy - bvy;
  const ww = wx * wx + wy * wy;
  let tau = ww > 1e-12 ? -(dx * wx + dy * wy) / ww : 0;
  tau = clamp(tau, 0, dt);
  return { d: Math.hypot(dx + wx * tau, dy + wy * tau), tau };
}

/** Douglas-Peucker: the indices of the points that must be kept for the path to stay within eps metres of the original. */
function dpIndices(pts, eps, lo = 0, hi = pts.length - 1) {
  const keep = new Set([lo, hi]), stack = [[lo, hi]];
  while (stack.length) {
    const [a, b] = stack.pop(); let worst = -1, wd = eps;
    const dx = pts[b][0] - pts[a][0], dy = pts[b][1] - pts[a][1], len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - pts[a][0]) * dy - (pts[i][1] - pts[a][1]) * dx) / len; if (d > wd) { wd = d; worst = i; } }
    if (worst > 0) { keep.add(worst); stack.push([a, worst], [worst, b]); }
  }
  return [...keep].sort((x, y) => x - y);
}

/** Fit one straight line per leg between the breakpoints (robustly: points far off the line are dropped and it is refitted), then put
 *  each corner where neighbouring legs intersect. */
function fitLegs(pts, idx, cornerCross = 0.12, cornerReach = 0.06) {
  const n = pts.length, lines = [];
  for (let k = 0; k + 1 < idx.length; k++) {
    let seg = pts.slice(idx[k], idx[k + 1] + 1), mx = 0, my = 0, ux = 1, uy = 0;
    for (let pass = 0; pass < 2; pass++) {
      mx = 0; my = 0; for (const p of seg) { mx += p[0]; my += p[1]; } mx /= seg.length; my /= seg.length;
      let sxx = 0, sxy = 0, syy = 0; for (const p of seg) { const x = p[0] - mx, y = p[1] - my; sxx += x * x; sxy += x * y; syy += y * y; }
      const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); ux = Math.cos(th); uy = Math.sin(th);
      if (pass === 0 && seg.length >= 6) {
        const res = seg.map((p) => Math.abs(-(p[0] - mx) * uy + (p[1] - my) * ux)), srt = res.slice().sort((x, y) => x - y), mad = srt[srt.length >> 1], lim = Math.max(0.008, 3 * 1.48 * mad);
        const kept = seg.filter((p, i) => res[i] <= lim); if (kept.length >= 4 && kept.length < seg.length) seg = kept; else break;
      } else break;
    }
    const a = pts[idx[k]], b = pts[idx[k + 1]]; if (ux * (b[0] - a[0]) + uy * (b[1] - a[1]) < 0) { ux = -ux; uy = -uy; }
    lines.push({ mx, my, ux, uy, ok: seg.length >= 3 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.02 });
  }
  const proj = (L, p) => { const t = (p[0] - L.mx) * L.ux + (p[1] - L.my) * L.uy; return [L.mx + L.ux * t, L.my + L.uy * t]; };
  const out = [lines[0].ok ? proj(lines[0], pts[idx[0]]) : [pts[idx[0]][0], pts[idx[0]][1]]];
  for (let k = 1; k < idx.length - 1; k++) {
    const A = lines[k - 1], B = lines[k], v = pts[idx[k]], cross = A.ux * B.uy - A.uy * B.ux;
    let q = [v[0], v[1]];
    if (A.ok && B.ok && Math.abs(cross) > cornerCross) {                // a real corner: where the two legs meet
      const t = ((B.mx - A.mx) * B.uy - (B.my - A.my) * B.ux) / cross, c = [A.mx + A.ux * t, A.my + A.uy * t];
      if (Math.hypot(c[0] - v[0], c[1] - v[1]) < cornerReach) q = c;
    }
    out.push(q);
  }
  const last = lines[lines.length - 1]; out.push(last.ok ? proj(last, pts[n - 1]) : [pts[n - 1][0], pts[n - 1][1]]);
  return out;
}

/** Turn a jittery tracked path into what the ball really did: straight legs with corners only where it hit something.
 *  Douglas-Peucker finds the corners (eps metres of allowed wobble), then each leg is refitted by least squares. */
export function straighten(pts, eps = 0.012) {
  if (pts.length < 3) return pts.map((p) => [p[0], p[1]]);
  return fitLegs(pts, dpIndices(pts, eps));
}

/** Same, but physics decides where the corners are: a ball rolls dead straight until it touches a ball or a cushion, so corners are
 *  allowed only at the times the event log says something happened (pts are [x, y, t]; evTimes the times of this ball's hits, rail
 *  bounces and pot). A clearly unexplained bend (more than 3 cm) still gets a corner, in case an event was missed. Everything
 *  between events is one robust straight line, so detection wobble cannot make a path zigzag. */
export function straightenEvents(pts, evTimes, eps = 0.03) {
  const n = pts.length; if (n < 3) return pts.map((p) => [p[0], p[1]]);
  const bp = new Set([0, n - 1]);
  for (const te of evTimes) { let bi = -1, bd = 0.15; for (let i = 0; i < n; i++) { const d = Math.abs(pts[i][2] - te); if (d < bd) { bd = d; bi = i; } } if (bi > 0 && bi < n - 1) bp.add(bi); }
  let idx = [...bp].sort((x, y) => x - y);
  const more = new Set(idx);
  for (let k = 0; k + 1 < idx.length; k++) for (const i of dpIndices(pts, eps, idx[k], idx[k + 1])) more.add(i);
  idx = [...more].sort((x, y) => x - y);
  return fitLegs(pts, idx, 0.05, 0.08);
}



/** Reduce a convex polygon to 4 sides by repeatedly dropping the edge whose removal adds the least area (neighbouring edges are extended
 *  until they meet). The result circumscribes the hull, so for a table seen in perspective it is the four cushion lines, whatever the tilt.
 *  Returns 4 points in the hull's winding order, or null. */
export function quadFromHull(hull) {
  let P = hull.slice(); if (P.length < 4) return null;
  const inter = (a, b, c, d) => {                       // line a->b with line c->d
    const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]], den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den; return [a[0] + t * r[0], a[1] + t * r[1]];
  };
  while (P.length > 4) {
    const n = P.length; let bi = -1, ba = Infinity, bx = null;
    for (let i = 0; i < n; i++) {
      const p0 = P[(i - 1 + n) % n], p1 = P[i], p2 = P[(i + 1) % n], p3 = P[(i + 2) % n];
      const X = inter(p0, p1, p3, p2); if (!X) continue;
      // the new corner must lie beyond the dropped edge (outside), otherwise the polygon would fold in
      const cr = (p2[0] - p1[0]) * (X[1] - p1[1]) - (p2[1] - p1[1]) * (X[0] - p1[0]);
      const orient = Math.sign(P.reduce((s, q, k) => { const r = P[(k + 1) % n]; return s + (q[0] * r[1] - r[0] * q[1]); }, 0)) || 1;
      if (cr * orient > 0) continue;
      const area = Math.abs(cr) / 2; if (area < ba) { ba = area; bi = i; bx = X; }
    }
    if (bi < 0) return null;
    const j = (bi + 1) % n; const Q = []; for (let k = 0; k < n; k++) { if (k === bi) Q.push(bx); else if (k !== j) Q.push(P[k]); } P = Q;
  }
  return P;
}
