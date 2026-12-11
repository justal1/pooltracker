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

/** Turn a jittery tracked path into what the ball really did: straight legs with corners only where it hit something.
 *  Douglas-Peucker finds the corners (eps metres of allowed wobble), then each leg is refitted by least squares and
 *  corners are placed where neighbouring legs intersect. */
export function straighten(pts, eps = 0.012) {
  const n = pts.length; if (n < 3) return pts.map((p) => p.slice());
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let worst = -1, wd = eps;
    const dx = pts[b][0] - pts[a][0], dy = pts[b][1] - pts[a][1], len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - pts[a][0]) * dy - (pts[i][1] - pts[a][1]) * dx) / len; if (d > wd) { wd = d; worst = i; } }
    if (worst > 0) { keep[worst] = 1; stack.push([a, worst], [worst, b]); }
  }
  const idx = []; for (let i = 0; i < n; i++) if (keep[i]) idx.push(i);
  // least-squares line through each leg: point + unit direction
  const lines = [];
  for (let k = 0; k + 1 < idx.length; k++) {
    const seg = pts.slice(idx[k], idx[k + 1] + 1); let mx = 0, my = 0; for (const p of seg) { mx += p[0]; my += p[1]; } mx /= seg.length; my /= seg.length;
    let sxx = 0, sxy = 0, syy = 0; for (const p of seg) { const x = p[0] - mx, y = p[1] - my; sxx += x * x; sxy += x * y; syy += y * y; }
    let th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
    const a = pts[idx[k]], b = pts[idx[k + 1]]; if (ux * (b[0] - a[0]) + uy * (b[1] - a[1]) < 0) { ux = -ux; uy = -uy; }
    lines.push({ mx, my, ux, uy, ok: seg.length >= 3 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.02 });
  }
  const proj = (L, p) => { const t = (p[0] - L.mx) * L.ux + (p[1] - L.my) * L.uy; return [L.mx + L.ux * t, L.my + L.uy * t]; };
  const out = [lines[0].ok ? proj(lines[0], pts[idx[0]]) : pts[idx[0]].slice()];
  for (let k = 1; k < idx.length - 1; k++) {
    const A = lines[k - 1], B = lines[k], v = pts[idx[k]], cross = A.ux * B.uy - A.uy * B.ux;
    let q = v.slice();
    if (A.ok && B.ok && Math.abs(cross) > 0.12) {                       // a real corner: where the two legs meet
      const t = ((B.mx - A.mx) * B.uy - (B.my - A.my) * B.ux) / cross, c = [A.mx + A.ux * t, A.my + A.uy * t];
      if (Math.hypot(c[0] - v[0], c[1] - v[1]) < 0.06) q = c;
    }
    out.push(q);
  }
  const last = lines[lines.length - 1]; out.push(last.ok ? proj(last, pts[n - 1]) : pts[n - 1].slice());
  return out;
}
