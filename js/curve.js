// Curved table edges. A wide lens bows the cushions; instead of one global lens number, each of the four edges is a quadratic Bezier
// (two corners + one control point), fitted from the cloth boundary and draggable by the user. The picture is straightened by a Coons
// patch: every output pixel is placed by (u,v) inside the straight corner quad, then sampled where the curved edges say it really is.
// The rest of the pipeline then sees straight cushions and needs no change. Pockets are stored beside the edges for the table profile.

const bez = (p0, p1, p2, t) => { const a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t; return [a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1]]; };

/** edges = { c: [TL,TR,BR,BL], m: [top,right,bottom,left] control points } (image pixels). A straight edge has its control point on the chord midpoint. */
export function straightEdges(quad) {
  const c = quad.map((p) => [p[0], p[1]]), mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return { c, m: [mid(c[0], c[1]), mid(c[1], c[2]), mid(c[3], c[2]), mid(c[0], c[3])] };
}

/** How far each edge bulges at its middle, in pixels (positive = away from the table centre). 0 for a straight edge. */
export function bulge(edges) {
  const { c, m } = edges, ctr = [0, 1, 2, 3].reduce((s, i) => [s[0] + c[i][0] / 4, s[1] + c[i][1] / 4], [0, 0]);
  const ends = [[0, 1], [1, 2], [3, 2], [0, 3]];
  return ends.map(([a, b], i) => { const mid = bez(c[a], m[i], c[b], 0.5), ch = [(c[a][0] + c[b][0]) / 2, (c[a][1] + c[b][1]) / 2], d = [mid[0] - ch[0], mid[1] - ch[1]], o = [ch[0] - ctr[0], ch[1] - ctr[1]], L = Math.hypot(o[0], o[1]) || 1; return (d[0] * o[0] + d[1] * o[1]) / L; });
}

/** The point on the curved table for coordinates (u,v) of the straight quad (0..1 inside). Coons patch over the four Bezier edges. */
export function coons(edges, u, v) {
  const { c, m } = edges, T = bez(c[0], m[0], c[1], u), B = bez(c[3], m[2], c[2], u), L = bez(c[0], m[3], c[3], v), R = bez(c[1], m[1], c[2], v);
  const q = (k) => (1 - v) * T[k] + v * B[k] + (1 - u) * L[k] + u * R[k] - ((1 - u) * (1 - v) * c[0][k] + u * (1 - v) * c[1][k] + (1 - u) * v * c[3][k] + u * v * c[2][k]);
  return [q(0), q(1)];
}

/** Inverse bilinear: (u,v) of image point p inside the straight quad (TL,TR,BR,BL). */
export function quadUV(quad, px, py) {
  const [a, b, c, d] = quad, e = [b[0] - a[0], b[1] - a[1]], f = [d[0] - a[0], d[1] - a[1]], g = [a[0] - b[0] + c[0] - d[0], a[1] - b[1] + c[1] - d[1]], h = [px - a[0], py - a[1]];
  const k2 = g[0] * f[1] - g[1] * f[0], k1 = e[0] * f[1] - e[1] * f[0] + h[0] * g[1] - h[1] * g[0], k0 = h[0] * e[1] - h[1] * e[0];
  let v;
  if (Math.abs(k2) < 1e-6) v = -k0 / k1;
  else { const w = k1 * k1 - 4 * k0 * k2; if (w < 0) return null; const s = Math.sqrt(w), v1 = (-k1 - s) / (2 * k2), v2 = (-k1 + s) / (2 * k2); v = Math.abs(v1 - 0.5) < Math.abs(v2 - 0.5) ? v1 : v2; }
  const den = e[0] + g[0] * v, u = Math.abs(den) > 1e-6 ? (h[0] - f[0] * v) / den : (h[1] - f[1] * v) / (e[1] + g[1] * v);
  return [u, v];
}

/** Lookup table (source pixel for each output pixel) that straightens the curved edges; same shape as lens.js makeUndistortMap. */
export function makeCurveMap(w, h, edges) {
  const map = new Int32Array(w * h), quad = edges.c;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const uv = quadUV(quad, x, y);
    if (!uv) { map[y * w + x] = -1; continue; }
    const u = Math.max(-0.35, Math.min(1.35, uv[0])), v = Math.max(-0.35, Math.min(1.35, uv[1]));
    const p = coons(edges, u, v), sx = Math.round(p[0]), sy = Math.round(p[1]);
    map[y * w + x] = sx < 0 || sy < 0 || sx >= w || sy >= h ? -1 : sy * w + sx;
  }
  return map;
}

/** Fit curved edges to the cloth: the first run of table-coloured pixels met from each side, over the middle of that side, then a parabola
 *  through each. Returns edges (see straightEdges) or null if no table-sized patch of one hue is found. */
export function fitEdges(img) {
  const sc = Math.min(1, 320 / img.width), w = Math.round(img.width * sc), h = Math.round(img.height * sc), px = img.data, hist = new Float32Array(36), hsv = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (Math.min(img.height - 1, Math.round(y / sc)) * img.width + Math.min(img.width - 1, Math.round(x / sc))) * 4, r = px[o], g = px[o + 1], b = px[o + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let hu = 0; if (d) { hu = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hu *= 60; if (hu < 0) hu += 360; }
    const i = (y * w + x) * 3; hsv[i] = hu; hsv[i + 1] = mx ? d / mx : 0; hsv[i + 2] = mx / 255; if (hsv[i + 1] > 0.12 && hsv[i + 2] > 0.35) hist[Math.floor(hu / 10) % 36]++;
  }
  let bi = 0; for (let i = 1; i < 36; i++) if (hist[i] + 0.5 * (hist[(i + 1) % 36] + hist[(i + 35) % 36]) > hist[bi] + 0.5 * (hist[(bi + 1) % 36] + hist[(bi + 35) % 36])) bi = i;
  const ph = bi * 10 + 5, mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { const dh = Math.abs(((hsv[i * 3] - ph + 540) % 360) - 180); mask[i] = dh < 22 && hsv[i * 3 + 1] > 0.1 && hsv[i * 3 + 2] > 0.3 ? 1 : 0; }
  { const lab = new Int32Array(w * h), st = new Int32Array(w * h); let best = 0, bestN = 0, id = 0;      // keep the biggest connected patch: the table
    for (let i0 = 0; i0 < w * h; i0++) { if (!mask[i0] || lab[i0]) continue; id++; let sp = 0, n = 0; st[sp++] = i0; lab[i0] = id;
      while (sp) { const q = st[--sp], qx = q % w; n++; if (qx > 0 && mask[q - 1] && !lab[q - 1]) { lab[q - 1] = id; st[sp++] = q - 1; } if (qx < w - 1 && mask[q + 1] && !lab[q + 1]) { lab[q + 1] = id; st[sp++] = q + 1; } if (q >= w && mask[q - w] && !lab[q - w]) { lab[q - w] = id; st[sp++] = q - w; } if (q < w * h - w && mask[q + w] && !lab[q + w]) { lab[q + w] = id; st[sp++] = q + w; } }
      if (n > bestN) { bestN = n; best = id; } }
    if (bestN < w * h * 0.15) return null;
    for (let i = 0; i < w * h; i++) mask[i] = lab[i] === best ? 1 : 0; }
  const on = (x, y) => mask[y * w + x], run = 5, pts = [[], [], [], []];      // top, right, bottom, left as [position along the side, position across it]
  for (let x = Math.round(w * 0.12); x < w * 0.88; x++) {
    for (let y = 0; y < h - run; y++) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x, y + j) === 1; if (ok) { pts[0].push([x, y]); break; } }
    for (let y = h - 1; y >= run; y--) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x, y - j) === 1; if (ok) { pts[2].push([x, y]); break; } }
  }
  for (let y = Math.round(h * 0.12); y < h * 0.88; y++) {
    for (let x = w - 1; x >= run; x--) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x - j, y) === 1; if (ok) { pts[1].push([y, x]); break; } }
    for (let x = 0; x < w - run; x++) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x + j, y) === 1; if (ok) { pts[3].push([y, x]); break; } }
  }
  const fitPar = (p) => {                       // across = a + b*along + c*along^2, least squares then once more without the worst 20%
    if (p.length < 20) return null;
    const solve = (q) => { const S = [0, 0, 0, 0, 0], T = [0, 0, 0]; for (const [s, t] of q) { const s2 = s * s; S[0]++; S[1] += s; S[2] += s2; S[3] += s2 * s; S[4] += s2 * s2; T[0] += t; T[1] += t * s; T[2] += t * s2; }
      const M = [[S[0], S[1], S[2], T[0]], [S[1], S[2], S[3], T[1]], [S[2], S[3], S[4], T[2]]];
      for (let i = 0; i < 3; i++) { let piv = i; for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r; [M[i], M[piv]] = [M[piv], M[i]]; if (Math.abs(M[i][i]) < 1e-12) return null; for (let r = 0; r < 3; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let k = i; k < 4; k++) M[r][k] -= f * M[i][k]; } }
      return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]]; };
    let f = solve(p); if (!f) return null;
    const res = p.map(([s, t]) => Math.abs(t - (f[0] + f[1] * s + f[2] * s * s))), cut = [...res].sort((a, b) => a - b)[Math.floor(p.length * 0.8)];
    const q = p.filter((_, i) => res[i] <= cut); return solve(q) || f;
  };
  const F = pts.map(fitPar); if (F.some((f) => !f)) return null;
  const ev = (f, s) => f[0] + f[1] * s + f[2] * s * s;
  let x = w * 0.1, y = h * 0.1; const corner = (fa, fb, hor, ver, x0, y0) => { let X = x0, Y = y0; for (let i = 0; i < 30; i++) { Y = ev(fa, X); X = ev(fb, Y); } return [X, Y]; };
  // corners: top/bottom are y(x), left/right are x(y)
  const TL = corner(F[0], F[3], 1, 1, w * 0.1, h * 0.1), TR = corner(F[0], F[1], 1, 1, w * 0.9, h * 0.1), BL = corner(F[2], F[3], 1, 1, w * 0.1, h * 0.9), BR = corner(F[2], F[1], 1, 1, w * 0.9, h * 0.9);
  void x; void y;
  const up = (p) => [p[0] / sc, p[1] / sc], c = [TL, TR, BR, BL].map(up);
  // control point of a quadratic through the chord ends that passes the fitted curve at the middle of the side
  const ctrl = (fa, a, b, horiz) => { const sa = horiz ? a[0] : a[1], sb = horiz ? b[0] : b[1], sm = (sa + sb) / 2, across = ev(fa, sm), m = horiz ? [sm, across] : [across, sm], ch = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; return [2 * m[0] - ch[0], 2 * m[1] - ch[1]]; };
  const m = [ctrl(F[0], TL, TR, true), ctrl(F[1], TR, BR, false), ctrl(F[2], BL, BR, true), ctrl(F[3], TL, BL, false)];
  // the side fits are in 1/sc scale: bring the middle points up too
  return { c, m: m.map(up) };
}
