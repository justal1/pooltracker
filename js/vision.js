// Computer vision for an overhead, evenly lit pool table. Pure JS, no libraries.
//   1. autoDetect: find the cloth, fit a rectangle, inset by the cushion width -> playing-surface quad
//   2. warp: homography to a top-down image (WARP_W px for the table length)
//   3. updateCloth: learn a per-pixel "empty cloth" reference (handles lamp falloff and vignetting)
//   4. detect: foreground mask -> distance transform -> ball-sized peaks -> sub-pixel centres -> colour features
import { solveHomography, applyH, convexHull, minAreaRect, quadFromHull, clamp, smoothstep, rgb2hsv, hueDist } from './geometry.js';
import { TEMPLATES, BALLSET } from './ballset.js';
import { CUSHION_W } from './sim.js';

export const WARP_W = 800;
const BALL_R = 0.028575;

function shrinkRect(c, b) {
  const [TL, TR, BR, BL] = c;
  const ux = TR[0] - TL[0], uy = TR[1] - TL[1], vx = BL[0] - TL[0], vy = BL[1] - TL[1];
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
  const u = [ux / lu * b, uy / lu * b], v = [vx / lv * b, vy / lv * b];
  return [
    [TL[0] + u[0] + v[0], TL[1] + u[1] + v[1]], [TR[0] - u[0] + v[0], TR[1] - u[1] + v[1]],
    [BR[0] - u[0] - v[0], BR[1] - u[1] - v[1]], [BL[0] + u[0] - v[0], BL[1] + u[1] - v[1]],
  ];
}

function median(arr, n) {
  const a = arr.subarray(0, n).slice().sort();
  return a[n >> 1];
}

export class TableVision {
  constructor(L = 2.54, W = 1.27, opts = {}) {
    this.cushion = opts.cushion ?? CUSHION_W;
    this.warpW = opts.warpW || WARP_W;
    this.thrMin = opts.thrMin ?? 24;
    this.setTable(L, W);
    this.quad = null;
  }

  setTable(L, W) {
    this.L = L; this.W = W;
    this.s = this.warpW / L;                 // warp px per metre
    this.ww = this.warpW; this.wh = Math.round(W * this.s);
    this.r = BALL_R * this.s;                // ball radius in warp px
    const n = this.ww * this.wh;
    this.data = new Uint8ClampedArray(n * 4);
    this.ref = new Uint8ClampedArray(n * 3);
    this.fg = new Uint8Array(n);
    this.fg2 = new Uint8Array(n);
    this.pocketMask = this.buildPocketMask();
    this.clothReady = false;
    if (this.quad) this.setQuad(this.quad);
  }

  buildPocketMask() {
    const { ww, wh, s, L, W } = this, m = new Uint8Array(ww * wh);
    const cr = 0.062, sr = 0.046;
    for (let j = 0; j < wh; j++) for (let i = 0; i < ww; i++) {
      const x = (i + 0.5) / s, y = (j + 0.5) / s;
      const ax = Math.min(x, L - x), ay = Math.min(y, W - y);
      if (Math.hypot(ax, ay) < cr || Math.hypot(x - L / 2, ay) < sr) m[j * ww + i] = 1;
    }
    return m;
  }

  /** quad: 4 image points (TL,TR,BR,BL) of the playing surface (cushion nose to cushion nose). */
  setQuad(quad) {
    this.quad = quad.map((p) => [p[0], p[1]]);
    // quadIsOuter: the outline marks the OUTSIDE of the cushions (cushion plus cloth); the playing edge is one cushion width inside it, through the perspective
    let q = this.quad;
    if (this.quadIsOuter) {
      const c = this.cushion, Lo = this.L + 2 * c, Wo = this.W + 2 * c, Ho = solveHomography([[0, 0], [Lo, 0], [Lo, Wo], [0, Wo]], this.quad);
      q = [[c, c], [Lo - c, c], [Lo - c, Wo - c], [c, Wo - c]].map(([x, y]) => applyH(Ho, x, y));
    }
    this.playQuad = q;
    const dst = [[0, 0], [this.ww, 0], [this.ww, this.wh], [0, this.wh]];
    this.H = solveHomography(dst, q);       // warp -> image
    this.Hinv = solveHomography(q, dst);    // image -> warp
    this.clothReady = false; this.par = undefined; this.emptyRef = null;
  }


  /** From a tilted or low camera every ball drags a dark shadow that is cloth-coloured but darker, and the blob finder reports it as a
   *  second "ball". A cloth-hued, darker, unwhite detection sitting right next to a real-looking one is that shadow: drop it. */
  dropShadows(out) {
    const hsv = this.clothHSV; if (!hsv || out.length < 2) return;
    const near = 3.6 * this.r, isShadow = (d) => {
      const f = d.feat; return f && hueDist(f.hue, hsv[0]) < 42 && f.white < 0.5 && f.dark < 0.35 && f.val < hsv[2] - 0.07 && f.sat > 0.2;
    };
    const sh = out.map(isShadow);
    for (let i = out.length - 1; i >= 0; i--) {
      if (!sh[i]) continue;
      let friend = false;
      for (let j = 0; j < out.length; j++) if (j !== i && !sh[j] && Math.hypot(out[j].px - out[i].px, out[j].py - out[i].py) < near) { friend = true; break; }
      if (friend) { this.rejected = (this.rejected || 0) + 1; out.splice(i, 1); }
    }
  }

  /** The warp stretches a tilted view unevenly (a far-end ball becomes a wide ellipse, its shadow lands 3+ radii away), so "no two balls
   *  closer than 1.5 radii" is checked in warp pixels but is not true to the picture. Redo it in picture space, with the ball's local
   *  size there. Overhead views are unaffected: picture and warp distances scale together. */
  dropImageDuplicates(out) {
    if (out.length < 2) return;
    const H = this.H, pt = out.map((d) => applyH(H, d.px, d.py));
    const rImg = out.map((d, i) => {
      const a = applyH(H, d.px + 1, d.py), b = applyH(H, d.px, d.py + 1), p = pt[i];
      const det = Math.abs((a[0] - p[0]) * (b[1] - p[1]) - (a[1] - p[1]) * (b[0] - p[0]));
      return this.r * Math.sqrt(det);
    });
    const drop = new Set();
    // a rack or a cluster of touching balls is full of close pairs that are all real: only an ISOLATED pair (a ball and its own shadow or smear) is a duplicate
    const near = out.map((_, i) => out.reduce((c, _q, j) => c + (j !== i && Math.hypot(pt[i][0] - pt[j][0], pt[i][1] - pt[j][1]) < 2.7 * Math.min(rImg[i], rImg[j]) ? 1 : 0), 0));
    for (let i = 0; i < out.length; i++) {
      if (drop.has(i)) continue;
      for (let j = i + 1; j < out.length; j++) {
        if (drop.has(j) || near[i] > 1 || near[j] > 1) continue;
        if (Math.hypot(pt[i][0] - pt[j][0], pt[i][1] - pt[j][1]) < 2.15 * Math.min(rImg[i], rImg[j])) {
          // keep the stronger: a real-looking (non-weak) one, then more edge votes
          const body = (d) => (d.feat ? d.feat.white + d.feat.chroma : 0);        // the ball itself is brighter / more coloured than its shadow
          const keepI = (out[i].weak === out[j].weak) ? (Math.abs(body(out[i]) - body(out[j])) > 0.1 ? body(out[i]) > body(out[j]) : (out[i].votes || 0) >= (out[j].votes || 0)) : !out[i].weak;
          drop.add(keepI ? j : i); if (!keepI) break;
        }
      }
    }
    if (drop.size) { this.rejected = (this.rejected || 0) + drop.size; for (let i = out.length - 1; i >= 0; i--) if (drop.has(i)) out.splice(i, 1); }
  }

  /** A tilted camera sees a ball's centre (a ball-radius above the cloth) displaced away from where it touches the table. The warp assumes
   *  everything lies on the cloth plane, so correct each detection: rebuild the camera from the table outline (focal length guessed from the
   *  picture width), project the plane at ball-centre height, and map the detection back through it. Does nothing for an overhead view. */
  fixParallax(out) {
    if (this.par === undefined) this.par = this.buildParallax();
    const P = this.par; if (!P || !out.length) return;
    for (const d of out) {
      const [ix, iy] = applyH(this.H, d.x * this.s, d.y * this.s);        // where the detection sits in the picture
      const w = P[6] * ix + P[7] * iy + P[8]; if (Math.abs(w) < 1e-9) continue;
      const nx = (P[0] * ix + P[1] * iy + P[2]) / w, ny = (P[3] * ix + P[4] * iy + P[5]) / w;
      if (!isFinite(nx) || !isFinite(ny) || Math.hypot(nx - d.x, ny - d.y) > 0.08) continue;
      d.x0 = d.x; d.y0 = d.y; d.x = nx; d.y = ny;
    }
  }
  buildParallax() {
    const q = this.playQuad || this.quad, w = this.imgW; if (!q || !w) return null;
    const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const tilt = Math.max(Math.abs(len(q[0], q[1]) / len(q[3], q[2]) - 1), Math.abs(len(q[1], q[2]) / len(q[0], q[3]) - 1));
    if (tilt < 0.06) return null;                                         // close enough to overhead
    const s = this.s, f = 0.8 * w, cx = w / 2, cy = this.imgH / 2;
    const Hm = [this.H[0] * s, this.H[1] * s, this.H[2], this.H[3] * s, this.H[4] * s, this.H[5], this.H[6] * s, this.H[7] * s, this.H[8]];
    const Ki = (v) => [(v[0] - cx * v[2]) / f, (v[1] - cy * v[2]) / f, v[2]];
    const c1 = Ki([Hm[0], Hm[3], Hm[6]]), c2 = Ki([Hm[1], Hm[4], Hm[7]]), c3 = Ki([Hm[2], Hm[5], Hm[8]]);
    const lam = 2 / (Math.hypot(...c1) + Math.hypot(...c2)), r1 = c1.map((v) => v * lam), r2 = c2.map((v) => v * lam), t = c3.map((v) => v * lam);
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // which way is "up" (towards the camera) in table coordinates: the camera centre is -R^T t, and its height along r3 is -r3.t
    const up = -dot(r3, t) >= 0 ? 1 : -1, z = up * 0.028575;
    this.foot = [-(r1[0] * t[0] + r1[1] * t[1] + r1[2] * t[2]), -(r2[0] * t[0] + r2[1] * t[1] + r2[2] * t[2])];       // camera position straight down on the cloth (metres)
    const col3 = [t[0] + z * r3[0], t[1] + z * r3[1], t[2] + z * r3[2]];
    const K = (v) => [f * v[0] + cx * v[2], f * v[1] + cy * v[2], v[2]];
    const a = K(r1), b = K(r2), c = K(col3);
    const Hr = [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];     // table (X,Y,1) -> picture, for a point at ball-centre height
    const det = Hr[0] * (Hr[4] * Hr[8] - Hr[5] * Hr[7]) - Hr[1] * (Hr[3] * Hr[8] - Hr[5] * Hr[6]) + Hr[2] * (Hr[3] * Hr[7] - Hr[4] * Hr[6]);
    if (!isFinite(det) || Math.abs(det) < 1e-12) return null;
    return [(Hr[4] * Hr[8] - Hr[5] * Hr[7]) / det, (Hr[2] * Hr[7] - Hr[1] * Hr[8]) / det, (Hr[1] * Hr[5] - Hr[2] * Hr[4]) / det,
      (Hr[5] * Hr[6] - Hr[3] * Hr[8]) / det, (Hr[0] * Hr[8] - Hr[2] * Hr[6]) / det, (Hr[2] * Hr[3] - Hr[0] * Hr[5]) / det,
      (Hr[3] * Hr[7] - Hr[4] * Hr[6]) / det, (Hr[1] * Hr[6] - Hr[0] * Hr[7]) / det, (Hr[0] * Hr[4] - Hr[1] * Hr[3]) / det];   // picture -> table at ball height
  }

  warpToImg(u, v) { return applyH(this.H, u, v); }
  imgToWarp(x, y) { return applyH(this.Hinv, x, y); }
  tableToImg(x, y) { return this.warpToImg(x * this.s, y * this.s); }

  // ---------------------------------------------------------------------------------- calibration
  autoDetect(img) {
    const w = img.width, h = img.height, d = img.data;
    const w2 = w >> 1, h2 = h >> 1;
    // centre colour
    // the cloth is the dominant coloured thing in the middle of the picture: take the commonest hue there (saturation-weighted, so a
    // grey wall, white balls and wood do not outvote it), then the median colour of the pixels in that hue bin
    const bins = new Float32Array(36), pix = [];
    for (let y = Math.floor(h * 0.3); y < h * 0.7; y += 3) for (let x = Math.floor(w * 0.3); x < w * 0.7; x += 3) {
      const i = (y * w + x) * 4, [hh, ss, vv] = rgb2hsv(d[i], d[i + 1], d[i + 2]); if (vv < 0.16) continue;
      bins[Math.floor(hh / 10) % 36] += Math.min(1, ss / 0.3); pix.push([d[i], d[i + 1], d[i + 2], hh]);
    }
    let bb = 0; for (let k = 0; k < 36; k++) { const sm = bins[k] + 0.5 * (bins[(k + 35) % 36] + bins[(k + 1) % 36]); if (sm > (bins[bb] + 0.5 * (bins[(bb + 35) % 36] + bins[(bb + 1) % 36]))) bb = k; }
    const hc = bb * 10 + 5, sample = pix.filter((p) => hueDist(p[3], hc) < 18);
    if (sample.length < 20) return null;
    const ch = (k) => { const a = Float32Array.from(sample, (p) => p[k]).sort(); return a[a.length >> 1]; };
    const c0 = [ch(0), ch(1), ch(2)];
    const [h0, s0] = rgb2hsv(c0[0], c0[1], c0[2]);
    // hue/saturation (not chromaticity): additive lamp light shifts chromaticity but barely moves hue
    const mask = new Uint8Array(w2 * h2);
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
      const i = ((y * 2) * w + x * 2) * 4;
      const [hh, ss, vv] = rgb2hsv(d[i], d[i + 1], d[i + 2]);
      if (vv > 0.16 && ss > 0.4 * s0 && hueDist(hh, h0) < 28) mask[y * w2 + x] = 1;
    }
    // connected components of cloth-coloured pixels; the table is the one that owns the middle of the picture AND has pockets at its corners
    const lab = new Int32Array(w2 * h2), comps = [], stack = new Int32Array(w2 * h2); let id = 0;
    for (let p0 = 0; p0 < mask.length; p0++) {
      if (!mask[p0] || lab[p0]) continue;
      id++; let sp = 0, cnt = 0, mass = 0; stack[sp++] = p0; lab[p0] = id;
      while (sp) {
        const p = stack[--sp]; cnt++;
        const x = p % w2, y = (p / w2) | 0;
        { const dx = (x / w2 - 0.5) / 0.28, dy = (y / h2 - 0.5) / 0.28; mass += Math.exp(-(dx * dx + dy * dy)); }
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
        if (x < w2 - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w2] && !lab[p - w2]) { lab[p - w2] = id; stack[sp++] = p - w2; }
        if (y < h2 - 1 && mask[p + w2] && !lab[p + w2]) { lab[p + w2] = id; stack[sp++] = p + w2; }
      }
      if (cnt > w2 * h2 * 0.05) comps.push({ id, cnt, mass });
    }
    if (!comps.length) return null;
    comps.sort((a, b) => b.mass - a.mass);
    const vCloth = rgb2hsv(c0[0], c0[1], c0[2])[2];
    let result = null;
    for (const comp of comps.slice(0, 3)) {
      const r = this.fitComponent(img, lab, comp.id, w2, h2);
      if (!r) continue;
      const pockets = this.pocketScore(img, r.outer, vCloth);
      r.pockets = pockets; r.score = comp.mass / comps[0].mass + 1.5 * pockets;     // pockets are the giveaway: a wall has none
      if (!result || r.score > result.score) result = r;
    }
    if (!result) return null;
    const { quad, aspectErr, persp, pockets } = result;
    return { quad, aspectErr, persp, pockets, confidence: clamp(1 - aspectErr * 3 + 0.25 * pockets, persp ? 0.3 : 0, 1) };
  }

  /** Dark spots at the six pocket positions of a candidate table outline (4 corners + the middle of each long side). Returns 0..1. */
  pocketScore(img, outer, vCloth) {
    const c = this.cushion, Lo = this.L + 2 * c, Wo = this.W + 2 * c, w = img.width, h = img.height, d = img.data;
    const H = solveHomography([[0, 0], [Lo, 0], [Lo, Wo], [0, Wo]], outer);
    const spots = [[0.6 * c, 0.6 * c], [Lo - 0.6 * c, 0.6 * c], [Lo - 0.6 * c, Wo - 0.6 * c], [0.6 * c, Wo - 0.6 * c], [Lo / 2, 0.5 * c], [Lo / 2, Wo - 0.5 * c]];
    let dark = 0;
    for (const [u, v] of spots) {
      let sum = 0, n = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const [x, y] = applyH(H, u + a * 0.5 * c, v + b * 0.5 * c), xi = Math.round(x), yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= w || yi >= h) continue;
        const i = (yi * w + xi) * 4; sum += Math.max(d[i], d[i + 1], d[i + 2]) / 255; n++;
      }
      if (n >= 5 && sum / n < 0.62 * vCloth) dark++;
    }
    return dark / 6;
  }

  /** Fit the table outline to one cloth component: a rectangle if the camera is overhead, else a four-sided perspective shape. */
  fitComponent(img, lab, bestId, w2, h2) {
    const h = img.height, w = img.width;
    // boundary points in full-res coordinates. A mask sample at (2x,2y) stands for the pixel [2x,2x+1], and the true
    // edge lies in the unsampled gap, so the near edge is 2*lo-0.5 and the far edge is 2*hi+1.5 (unbiased).
    const pts = [];
    for (let y = 0; y < h2; y++) {
      let lo = -1, hi = -1;
      for (let x = 0; x < w2; x++) if (lab[y * w2 + x] === bestId) { if (lo < 0) lo = x; hi = x; }
      if (lo >= 0) pts.push([lo * 2 - 0.5, y * 2 + 0.5], [hi * 2 + 1.5, y * 2 + 0.5]);
    }
    for (let x = 0; x < w2; x++) {
      let lo = -1, hi = -1;
      for (let y = 0; y < h2; y++) if (lab[y * w2 + x] === bestId) { if (lo < 0) lo = y; hi = y; }
      if (lo >= 0) pts.push([x * 2 + 0.5, lo * 2 - 0.5], [x * 2 + 0.5, hi * 2 + 1.5]);
    }
    const hull = convexHull(pts);
    const bias = 0.00125 * w; // mask includes half-blended edge pixels: pull every edge in a little
    const c = this.cushion, Lo = this.L + 2 * c, Wo = this.W + 2 * c, expect = Lo / Wo;
    const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    // Candidate 1: a rectangle (camera straight overhead). Candidate 2: a general quadrilateral (camera tilted: the table is a trapezoid).
    // Either way the long side may run up the picture (a portrait view), so the corners are relabelled to put the long side first.
    const label = (q) => {                                   // q: 4 points in winding order -> [TL,TR,BR,BL] with TL->TR the long side
      let k = 0; const top = (len(q[0], q[1]) + len(q[3], q[2])) / 2, side = (len(q[1], q[2]) + len(q[0], q[3])) / 2;
      if ((top < side) === (expect > 1)) k = 1;
      return [q[k % 4], q[(k + 1) % 4], q[(k + 2) % 4], q[(k + 3) % 4]];
    };
    const insetQuad = (outer) => {                           // pull each corner in by the cushion width, through the perspective map
      const H = solveHomography([[0, 0], [Lo, 0], [Lo, Wo], [0, Wo]], outer);
      return [[c, c], [Lo - c, c], [Lo - c, Wo - c], [c, Wo - c]].map(([x, y]) => applyH(H, x, y));
    };
    let outer = null, aspectErr = 1, persp = false;
    const rect = minAreaRect(hull);
    if (rect) {
      const R = label(shrinkRect(rect, bias));
      const e = Math.abs((len(R[0], R[1]) / len(R[0], R[3])) / expect - 1);
      if (e < 0.15) { outer = R; aspectErr = e; }
    }
    if (!outer) {
      const Q = quadFromHull(hull);
      if (!Q) return null;
      const R = label(Q.map((p) => p.slice()));
      const top = (len(R[0], R[1]) + len(R[3], R[2])) / 2, side = (len(R[1], R[2]) + len(R[0], R[3])) / 2;
      // perspective bends edge lengths, so judge the shape loosely; also require a convex, reasonably large four-sided table
      aspectErr = Math.abs((top / side) / expect - 1) * 0.5; persp = true; outer = R;
    }
    return { quad: insetQuad(outer), outer, aspectErr, persp };
  }

  // -------------------------------------------------------------------------------------- warping
  warp(img) {
    this.imgW = img.width; this.imgH = img.height; this.src = img;
    const sw = img.width, sh = img.height, src = img.data, out = this.data, H = this.H, ww = this.ww, wh = this.wh;
    for (let j = 0; j < wh; j++) {
      const v = j + 0.5;
      for (let i = 0; i < ww; i++) {
        const u = i + 0.5;
        const den = H[6] * u + H[7] * v + H[8];
        let x = (H[0] * u + H[1] * v + H[2]) / den - 0.5, y = (H[3] * u + H[4] * v + H[5]) / den - 0.5;
        if (x < 0) x = 0; else if (x > sw - 1.001) x = sw - 1.001;
        if (y < 0) y = 0; else if (y > sh - 1.001) y = sh - 1.001;
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
        const p00 = (y0 * sw + x0) * 4, p10 = p00 + 4, p01 = p00 + sw * 4, p11 = p01 + 4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const o = (j * ww + i) * 4;
        out[o] = src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11;
        out[o + 1] = src[p00 + 1] * w00 + src[p10 + 1] * w10 + src[p01 + 1] * w01 + src[p11 + 1] * w11;
        out[o + 2] = src[p00 + 2] * w00 + src[p10 + 2] * w10 + src[p01 + 2] * w01 + src[p11 + 2] * w11;
        out[o + 3] = 255;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------------- empty-cloth reference
  /** Per-cell median of cloth-coloured pixels, bilinearly upsampled. Balls/hands are excluded by colour. */
  updateCloth() {
    const { ww, wh, data } = this, CELL = 40;
    const sr = [], sg = [], sb = [];
    for (let j = 0; j < wh; j += 4) for (let i = 0; i < ww; i += 4) { const o = (j * ww + i) * 4; sr.push(data[o]); sg.push(data[o + 1]); sb.push(data[o + 2]); }
    const med = (a) => Float32Array.from(a).sort()[a.length >> 1];
    const m0 = [med(sr), med(sg), med(sb)], sum0 = m0[0] + m0[1] + m0[2];
    this.clothHSV = rgb2hsv(m0[0], m0[1], m0[2]);
    const cr0 = m0[0] / sum0, cg0 = m0[1] / sum0;
    const gx = Math.ceil(ww / CELL), gy = Math.ceil(wh / CELL);
    const grid = new Float32Array(gx * gy * 3), valid = new Uint8Array(gx * gy);
    const br = new Float32Array(CELL * CELL), bg = new Float32Array(CELL * CELL), bb = new Float32Array(CELL * CELL);
    for (let cy = 0; cy < gy; cy++) for (let cx = 0; cx < gx; cx++) {
      let n = 0, tot = 0;
      for (let j = cy * CELL; j < Math.min(wh, (cy + 1) * CELL); j += 2) for (let i = cx * CELL; i < Math.min(ww, (cx + 1) * CELL); i += 2) {
        tot++;
        const o = (j * ww + i) * 4, r = data[o], g = data[o + 1], b = data[o + 2], sum = r + g + b;
        if (sum < 30) continue;
        const dr = r / sum - cr0, dg = g / sum - cg0;
        if (dr * dr + dg * dg < 0.0009 && sum > 0.55 * sum0 && sum < 1.5 * sum0) { br[n] = r; bg[n] = g; bb[n] = b; n++; }
      }
      const k = cy * gx + cx;
      if (n >= 0.25 * tot && n > 12) { grid[k * 3] = median(br, n); grid[k * 3 + 1] = median(bg, n); grid[k * 3 + 2] = median(bb, n); valid[k] = 1; }
    }
    // fill invalid cells from valid neighbours
    for (let iter = 0; iter < 40; iter++) {
      let any = false;
      const nv = valid.slice(), ng = grid.slice();
      for (let cy = 0; cy < gy; cy++) for (let cx = 0; cx < gx; cx++) {
        const k = cy * gx + cx; if (valid[k]) continue;
        let n = 0, a = 0, b = 0, c = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= gx || y >= gy) continue;
          const q = y * gx + x; if (valid[q]) { n++; a += grid[q * 3]; b += grid[q * 3 + 1]; c += grid[q * 3 + 2]; }
        }
        if (n) { ng[k * 3] = a / n; ng[k * 3 + 1] = b / n; ng[k * 3 + 2] = c / n; nv[k] = 1; any = true; }
      }
      grid.set(ng); valid.set(nv);
      if (!any) break;
    }
    // bilinear upsample
    const ref = this.ref;
    for (let j = 0; j < wh; j++) {
      const fy = clamp((j + 0.5) / CELL - 0.5, 0, gy - 1), y0 = Math.min(gy - 2, fy | 0), ty = fy - y0;
      for (let i = 0; i < ww; i++) {
        const fx = clamp((i + 0.5) / CELL - 0.5, 0, gx - 1), x0 = Math.min(gx - 2, fx | 0), tx = fx - x0;
        const a = (y0 * gx + x0) * 3, b = a + 3, c = a + gx * 3, d = c + 3, o = (j * ww + i) * 3;
        for (let k = 0; k < 3; k++) {
          ref[o + k] = (grid[a + k] * (1 - tx) + grid[b + k] * tx) * (1 - ty) + (grid[c + k] * (1 - tx) + grid[d + k] * tx) * ty;
        }
      }
    }
    this.clothReady = true;
  }

  /** A fast ball is not a circle: at 14 fps a struck ball smears into a streak about a ball wide and several balls long. The circle finder never sees it, so
   *  find it in the mask instead: an elongated, ball-wide, whitish blob that does not touch the table's edge (the cue stick comes in from the edge and is much
   *  thinner). Returns pseudo-detections at the streak's middle, for the tracker to offer to a cue ball that has just vanished. */
  findStreaks(ref = null) {
    const { ww, wh, r } = this, n = ww * wh, D = 2 * r;
    if (!this.fg2 || !this.data) return [];
    // take the thin things (the cue stick is ~6 px wide, the smear of a struck ball a ball wide) out of the mask first: an opening with a 5 px window.
    // Otherwise the smear stays joined to the stick tip and the whole shape looks like something that came in from the edge.
    const K = 5, hK = 2, A1 = this.op1 && this.op1.length === n ? this.op1 : (this.op1 = new Uint8Array(n)), A2 = this.op2 && this.op2.length === n ? this.op2 : (this.op2 = new Uint8Array(n));
    const slide = (src, dst, along, erode) => {
      const outer = along === 0 ? wh : ww, inner = along === 0 ? ww : wh, stp = along === 0 ? 1 : ww, rowStep = along === 0 ? ww : 1;
      for (let o = 0; o < outer; o++) {
        const base = o * rowStep; let cnt = 0;
        for (let i = 0; i < inner + hK; i++) {
          if (i < inner) cnt += src[base + i * stp] ? 1 : 0;
          if (i - K >= 0) cnt -= src[base + (i - K) * stp] ? 1 : 0;
          const c = i - hK; if (c >= 0 && c < inner) dst[base + c * stp] = erode ? (cnt === K ? 1 : 0) : (cnt > 0 ? 1 : 0);
        }
      }
    };
    // only the white part of the foreground: the smear of the (white) cue ball is bright, the stick shaft it is joined to is dark
    const A0 = this.op0 && this.op0.length === n ? this.op0 : (this.op0 = new Uint8Array(n)), dta = this.data, f0 = this.fg2;
    for (let p = 0; p < n; p++) { if (!f0[p]) { A0[p] = 0; continue; } const o = p * 4, a = dta[o], b = dta[o + 1], c = dta[o + 2], mxv = a > b ? (a > c ? a : c) : (b > c ? b : c), mnv = a < b ? (a < c ? a : c) : (b < c ? b : c); A0[p] = mxv > 170 && (mxv - mnv) < 0.22 * mxv ? 1 : 0; }
    slide(A0, A1, 0, true); slide(A1, A2, 1, true); slide(A2, A1, 0, false); slide(A1, A2, 1, false);
    const fg2 = A2;
    const vis = this.vis3 && this.vis3.length === n ? this.vis3 : (this.vis3 = new Uint8Array(n)); vis.fill(0);
    const out = [];
    for (let s0 = 0; s0 < n; s0 += 2) {
      if (!fg2[s0] || vis[s0]) continue;
      const idx = [s0]; vis[s0] = 1;
      let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, mnx = 1e9, mxx = -1, mny = 1e9, mxy = -1;
      for (let k = 0; k < idx.length; k++) {
        const p = idx[k], x = p % ww, y = (p / ww) | 0;
        sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; if (x < mnx) mnx = x; if (x > mxx) mxx = x; if (y < mny) mny = y; if (y > mxy) mxy = y;
        if (x > 0 && fg2[p - 1] && !vis[p - 1]) { vis[p - 1] = 1; idx.push(p - 1); }
        if (x < ww - 1 && fg2[p + 1] && !vis[p + 1]) { vis[p + 1] = 1; idx.push(p + 1); }
        if (y > 0 && fg2[p - ww] && !vis[p - ww]) { vis[p - ww] = 1; idx.push(p - ww); }
        if (y < wh - 1 && fg2[p + ww] && !vis[p + ww]) { vis[p + ww] = 1; idx.push(p + ww); }
      }
      const A = idx.length; if (this.skDebug && A > 0.4 * D * D) this.skDebug.push(`A=${A} bbox=${mnx},${mny}-${mxx},${mxy}`);
      if (A < 0.6 * D * D || A > 14 * D * D) continue;
      if (mnx <= 2 || mny <= 2 || mxx >= ww - 3 || mxy >= wh - 3) continue;          // enters from the table's edge: the stick or an arm, not a ball
      const mx = sx / A, my = sy / A, cxx = sxx / A - mx * mx, cyy = syy / A - my * my, cxy = sxy / A - mx * my;
      const tr = cxx + cyy, det = Math.sqrt(Math.max(0, (cxx - cyy) * (cxx - cyy) / 4 + cxy * cxy)), l1 = tr / 2 + det, l2 = Math.max(0.01, tr / 2 - det);
      const len = Math.sqrt(12 * l1), wid = Math.sqrt(12 * l2);
      if (this.skDebug) this.skDebug.push(`   len=${len.toFixed(0)} wid=${wid.toFixed(0)} D=${D.toFixed(0)} fill=${(A / (len * wid)).toFixed(2)}`);
      if (len < 2.4 * D || wid < 0.35 * D || wid > 1.6 * D || len / wid < 3 || A < 0.45 * len * wid) continue;
      let wcount = 0;
      for (let k = 0; k < idx.length; k += 3) { const o = idx[k] * 4, mxv = Math.max(this.data[o], this.data[o + 1], this.data[o + 2]), mnv = Math.min(this.data[o], this.data[o + 1], this.data[o + 2]); if (mxv > 158 && (mxv - mnv) < 0.3 * mxv) wcount++; }
      const white = wcount / Math.ceil(A / 3); if (white < 0.4) continue;
      const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      // the ball is at the leading end by the time the exposure closes: the end away from where it started (ref, in warp px), pulled in by a radius
      let ex = mx, ey = my;
      if (ref) { const dx = Math.cos(ang), dy = Math.sin(ang), e1 = [mx + dx * len / 2, my + dy * len / 2], e2 = [mx - dx * len / 2, my - dy * len / 2], far = Math.hypot(e1[0] - ref[0], e1[1] - ref[1]) > Math.hypot(e2[0] - ref[0], e2[1] - ref[1]) ? e1 : e2, ux = (mx - far[0]) / (len / 2), uy = (my - far[1]) / (len / 2); ex = far[0] + ux * r; ey = far[1] + uy * r; }
      out.push({ px: ex, py: ey, len, wid, ang, white, area: A });
    }
    out.sort((a, b) => b.len - a.len);
    const s = this.s;
    return out.slice(0, 3).map((q) => {
      const feat = this.features(q.px, q.py);
      const scores = new Float32Array(16); scores[0] = 0.85;
      return { px: q.px, py: q.py, x: q.px / s, y: q.py / s, feat, scores, best: 0.85, cov: 0.2, weak: false, votes: 0, streak: true, len: q.len, ang: q.ang };
    });
  }

  /** How deep (in warped pixels) is the strip of non-cloth along each border of the warped view? A tilted camera sees the cushion face and rail edge
   *  inside a quad that was drawn on the picture's cloth blob; the warped view shows exactly how far that is off, because the cloth must reach every border.
   *  For each side, bands of the border are compared with the cloth just inside (12-16% in): depth = where the pixels first match that cloth. */
  edgeStrips() {
    const { ww, wh, data } = this, out = {};
    const px = (x, y) => { const o = (y * ww + x) * 4; return [data[o], data[o + 1], data[o + 2]]; };
    const sides = {
      l: { n: wh, depthMax: Math.round(0.12 * ww), at: (a, d) => px(d, a) },
      r: { n: wh, depthMax: Math.round(0.12 * ww), at: (a, d) => px(ww - 1 - d, a) },
      t: { n: ww, depthMax: Math.round(0.2 * wh), at: (a, d) => px(a, d) },
      b: { n: ww, depthMax: Math.round(0.2 * wh), at: (a, d) => px(a, wh - 1 - d) },
    };
    for (const k in sides) {
      const { n, depthMax, at } = sides[k], found = [], bands = 12;
      for (let bnd = 2; bnd < bands - 2; bnd++) {                // skip the ends of the side (pockets, corners)
        const a0 = Math.round(bnd * n / bands), a1 = Math.round((bnd + 1) * n / bands);
        const refc = [[], [], []]; for (let a = a0; a < a1; a += 2) for (let d = Math.round(depthMax * 1.1); d < Math.round(depthMax * 1.5); d += 2) { const c = at(a, d); for (let q = 0; q < 3; q++) refc[q].push(c[q]); }
        const med = (arr) => Float32Array.from(arr).sort()[arr.length >> 1], rc = [med(refc[0]), med(refc[1]), med(refc[2])];
        let depth = 0;
        for (let d = 0; d < depthMax; d++) {
          let ok = 0, tot = 0;
          for (let a = a0; a < a1; a += 2) { const c = at(a, d); tot++; const dist = Math.hypot(c[0] - rc[0], c[1] - rc[1], c[2] - rc[2]), sum = rc[0] + rc[1] + rc[2]; if (dist < 0.09 * sum) ok++; }
          if (ok >= 0.85 * tot) { depth = d; break; } else depth = d + 1;
        }
        found.push(depth >= depthMax ? -1 : depth);
      }
      const good = found.filter((d) => d >= 0).sort((a, b) => a - b);
      out[k] = good.length >= 4 ? good[good.length >> 1] : 0;
    }
    return out;
  }

  /** Keep the current cloth model as the "empty table" reference. Call it on a frame with no balls (or few), after warp() + updateCloth(). */
  captureEmpty() { if (!this.clothReady) return false; this.emptyRef = Float32Array.from(this.ref); this.emptyN = 0; return true; }
  clearEmpty() { this.emptyRef = null; }
  /** The empty-table reference, scaled to the current exposure: the phone's auto-exposure and the room lights drift, the cloth's pattern does not. */
  effectiveRef() {
    const E = this.emptyRef; if (!E) return this.ref;
    const { ww, wh, data } = this, n = ww * wh, g = [[], [], []];
    for (let p = 0; p < n; p += 37) { const o = p * 4, q = p * 3; for (let k = 0; k < 3; k++) { const e = E[q + k]; if (e > 20) { const rt = data[o + k] / e; if (rt > 0.6 && rt < 1.6) g[k].push(rt); } } }
    const gain = g.map((a) => { if (a.length < 50) return 1; a.sort((x, y) => x - y); return a[a.length >> 1]; });
    const R = this.effRef || (this.effRef = new Float32Array(n * 3));
    for (let p = 0, m = n * 3; p < m; p += 3) { R[p] = E[p] * gain[0]; R[p + 1] = E[p + 1] * gain[1]; R[p + 2] = E[p + 2] * gain[2]; }
    return R;
  }

  // ------------------------------------------------------------------------------------ detection
  detect() {
    const { ww, wh, data, fg, fg2, pocketMask, r, s } = this, n = ww * wh;
    const ref = this.effectiveRef();
    // adaptive threshold from the typical cloth residual
    const ds = [];
    for (let p = 0; p < n; p += 61) { const o = p * 4, q = p * 3; const a = data[o] - ref[q], b = data[o + 1] - ref[q + 1], c = data[o + 2] - ref[q + 2]; ds.push(Math.sqrt(a * a + b * b + c * c)); }
    ds.sort((a, b) => a - b);
    const medD = ds[ds.length >> 1];
    const T = clamp(6.5 * medD, this.thrMin, 70); this.T = T;
    const T2 = T * T;
    for (let p = 0; p < n; p++) {
      const o = p * 4, q = p * 3; const a = data[o] - ref[q], b = data[o + 1] - ref[q + 1], c = data[o + 2] - ref[q + 2];
      fg[p] = a * a + b * b + c * c > T2 && !(pocketMask[p] && Math.max(data[o], data[o + 1], data[o + 2]) < 60) ? 1 : 0;
    }
    // colour, not just brightness: cloth is cloth if it has the table's hue and a decent share of its saturation, however the light has dimmed or washed it out
    // (shadows, the cushion face and lamp falloff stay on the cloth's hue/saturation line). A ball is anything else: another hue (reds, yellows), a collapse of
    // saturation to white, or far darker than the cloth (black). Works the same for blue, green or any other cloth.
    if (this.par === undefined) this.par = this.buildParallax();
    if (this.par && this.clothHSV && !this.noColourMask) {      // tilted views only: the overhead footage and simulator measured better without it
      const hC = this.clothHSV[0];
      for (let p = 0; p < n; p++) {
        const o = p * 4, q = p * 3, R = data[o], G = data[o + 1], B = data[o + 2];
        const mx = R > G ? (R > B ? R : B) : (G > B ? G : B), mn = R < G ? (R < B ? R : B) : (G < B ? G : B);
        if (mx < 25) continue;
        const sat = (mx - mn) / mx, rmx = Math.max(ref[q], ref[q + 1], ref[q + 2]), rmn = Math.min(ref[q], ref[q + 1], ref[q + 2]), sRef = rmx ? (rmx - rmn) / rmx : 0;
        const vr = mx / (rmx || 1);
        if (sat < 0.12 && sRef < 0.12) continue;          // grey cloth: no colour to go on
        let h = 0; const d = mx - mn;
        if (d > 0) { h = mx === R ? ((G - B) / d) % 6 : mx === G ? (B - R) / d + 2 : (R - G) / d + 4; h *= 60; if (h < 0) h += 360; }
        const dh = hueDist(h, hC);
        const clothLike = sat > 0.45 * sRef && vr > 0.74 && dh < 28;
        if (fg[p]) { if (clothLike && sat > 0.2) fg[p] = 0; }
        else if (sat > 0.22 && vr > 0.3 && dh > 42) fg[p] = 1;         // plainly another colour, even if about as bright as the cloth
      }
    }
    // tilted camera: the visible cushion face and ball shadows are cloth-coloured but darker. They are not balls, so they are not foreground.
    if (this.par === undefined) this.par = this.buildParallax();
    if (this.par && this.clothHSV && !this.noDarkCloth) {
      const [ch, cs, cv] = this.clothHSV;
      const bw = Math.round(2.4 * r);       // the visible cushion face lies in a band along the table edge; a ball's own (dark blue) shell elsewhere must stay
      for (let p = 0; p < n; p++) {
        if (!fg[p]) continue;
        const px = p % ww, py = (p / ww) | 0; if (px >= bw && px < ww - bw && py >= bw && py < wh - bw) continue;
        const o = p * 4, [h, sa, v] = rgb2hsv(data[o], data[o + 1], data[o + 2]);
        if (hueDist(h, ch) < 35 && sa > 0.45 * cs && v < cv * 0.93 && v > 0.42) fg[p] = 0;
      }
    }
    // majority filter: fills specks inside balls and removes isolated noise
    fg2.fill(0);
    for (let j = 1; j < wh - 1; j++) for (let i = 1; i < ww - 1; i++) {
      const p = j * ww + i;
      const c = fg[p - ww - 1] + fg[p - ww] + fg[p - ww + 1] + fg[p - 1] + fg[p] + fg[p + 1] + fg[p + ww - 1] + fg[p + ww] + fg[p + ww + 1];
      fg2[p] = c >= 5 ? 1 : 0;
    }
    const fatKept = [];

    // ---- gradient edges near foreground (per-channel Sobel, dominant channel wins)
    const near = this.near || (this.near = new Uint8Array(n));
    const tmp = this.tmp || (this.tmp = new Uint8Array(n));
    const R4 = 4;
    for (let j = 0; j < wh; j++) {            // horizontal dilation
      let cnt = 0; const row = j * ww;
      for (let i = 0; i < Math.min(ww, R4); i++) cnt += fg2[row + i];
      for (let i = 0; i < ww; i++) {
        if (i + R4 < ww) cnt += fg2[row + i + R4];
        if (i - R4 - 1 >= 0) cnt -= fg2[row + i - R4 - 1];
        tmp[row + i] = cnt > 0 ? 1 : 0;
      }
    }
    for (let i = 0; i < ww; i++) {            // vertical dilation
      let cnt = 0;
      for (let j = 0; j < Math.min(wh, R4); j++) cnt += tmp[j * ww + i];
      for (let j = 0; j < wh; j++) {
        if (j + R4 < wh) cnt += tmp[(j + R4) * ww + i];
        if (j - R4 - 1 >= 0) cnt -= tmp[(j - R4 - 1) * ww + i];
        near[j * ww + i] = cnt > 0 ? 1 : 0;
      }
    }
    const gT = 1.7 * T, gT2 = gT * gT;
    let ne = 0;
    const ex = this.ex || (this.ex = new Float32Array(120000)), ey = this.ey || (this.ey = new Float32Array(120000));
    const egx = this.egx || (this.egx = new Float32Array(120000)), egy = this.egy || (this.egy = new Float32Array(120000));
    for (let j = 1; j < wh - 1; j++) for (let i = 1; i < ww - 1; i++) {
      const p = j * ww + i; if (!near[p]) continue;
      let bg2 = 0, bx = 0, by = 0;
      for (let c = 0; c < 3; c++) {
        const o = p * 4 + c, up = o - ww * 4, dn = o + ww * 4;
        const gx = (data[up + 4] + 2 * data[o + 4] + data[dn + 4]) - (data[up - 4] + 2 * data[o - 4] + data[dn - 4]);
        const gy = (data[dn - 4] + 2 * data[dn] + data[dn + 4]) - (data[up - 4] + 2 * data[up] + data[up + 4]);
        const m = gx * gx + gy * gy;
        if (m > bg2) { bg2 = m; bx = gx; by = gy; }
      }
      if (bg2 > gT2 * 0.25 && ne < 120000) { const m = Math.sqrt(bg2); ex[ne] = i + 0.5; ey[ne] = j + 0.5; egx[ne] = bx / m; egy[ne] = by / m; ne++; }
    }
    // ---- circular Hough transform with the known ball radius
    const acc = this.acc || (this.acc = new Float32Array(n)), acc2 = this.acc2 || (this.acc2 = new Float32Array(n));
    acc.fill(0);
    const radii = [r - 0.8, r, r + 0.8];
    for (let k = 0; k < ne; k++) {
      for (const rr of radii) for (let sg = -1; sg <= 1; sg += 2) {
        const cx = ex[k] + sg * egx[k] * rr, cy = ey[k] + sg * egy[k] * rr;
        const ix = cx | 0, iy = cy | 0;
        if (cx >= 1 && cy >= 1 && ix < ww - 1 && iy < wh - 1) acc[iy * ww + ix] += 1;
      }
    }
    for (let j = 1; j < wh - 1; j++) for (let i = 1; i < ww - 1; i++) {
      const p = j * ww + i;
      acc2[p] = acc[p - ww - 1] + acc[p - ww] + acc[p - ww + 1] + acc[p - 1] + acc[p] + acc[p + 1] + acc[p + ww - 1] + acc[p + ww] + acc[p + ww + 1];
    }
    const full = 2 * Math.PI * r * 2.2 * 2.0;       // rough votes at a perfect centre
    const vthr = (this.houghFrac ?? 0.3) * full;
    const cands = [];
    for (let j = 2; j < wh - 2; j++) for (let i = 2; i < ww - 2; i++) {
      const p = j * ww + i, v = acc2[p];
      if (v < vthr) continue;
      if (v < acc2[p - 1] || v < acc2[p + 1] || v < acc2[p - ww] || v < acc2[p + ww] || v < acc2[p - ww - 1] || v < acc2[p - ww + 1] || v < acc2[p + ww - 1] || v < acc2[p + ww + 1]) continue;
      // sub-pixel centre of mass of the accumulator
      let sx = 0, sy = 0, sw = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const w = acc[p + dj * ww + di]; sx += w * (i + di + 0.5); sy += w * (j + dj + 0.5); sw += w; }
      cands.push([sx / sw, sy / sw, v]);
    }
    cands.sort((a, b) => b[2] - a[2]);
    this.houghVotes = cands.slice(0, 20).map((c) => Math.round(c[2]));
    const peaks = [], sep = 1.5 * r;
    for (const c of cands) {
      if (peaks.length >= 40) break;
      if (fatKept.some((f) => Math.hypot(f[0] - c[0], f[1] - c[1]) < f[2] + 2.0 * r)) continue;
      if (peaks.some((q) => Math.hypot(q[0] - c[0], q[1] - c[1]) < sep)) continue;
      peaks.push(c);
    }
    this.dbgFails = [];
    this.dbgStage = { cands: cands.length, peaks: peaks.length, fat: fatKept.length, vthr: Math.round(vthr), top: this.houghVotes.slice(0, 8) };
    // ---- edge-based circle fit (fixed radius) for sub-pixel centres, then verify with mask coverage
    const out = [];
    for (const pk of peaks) {
      let cx = pk[0], cy = pk[1];
      for (let it = 0; it < 4; it++) {
        let sx = 0, sy = 0, cnt = 0;
        for (let k = 0; k < ne; k++) {
          const dx = ex[k] - cx, dy = ey[k] - cy;
          if (dx > r + 2 || dx < -r - 2 || dy > r + 2 || dy < -r - 2) continue;
          const dist = Math.hypot(dx, dy);
          if (Math.abs(dist - r) > 1.7 || dist < 1e-6) continue;
          if (Math.abs(egx[k] * dx + egy[k] * dy) / dist < 0.8) continue;
          sx += (dist - r) * dx / dist; sy += (dist - r) * dy / dist; cnt++;
        }
        if (cnt < 8) break;
        cx += sx / cnt; cy += sy / cnt;
      }
      let inside = 0, tot = 0, masked = 0;
      const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(ww - 1, Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(wh - 1, Math.ceil(cy + r));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (dx * dx + dy * dy <= 0.64 * r * r) { if (pocketMask[y * ww + x] && Math.max(data[(y * ww + x) * 4], data[(y * ww + x) * 4 + 1], data[(y * ww + x) * 4 + 2]) < 60) { masked++; continue; } tot++; if (fg2[y * ww + x]) inside++; }
      }
      const cov = tot ? inside / tot : 0;
      if (cov < 0.8 || tot < 0.45 * (tot + masked)) { (this.dbgFails ||= []).push([Math.round(cx), Math.round(cy), +cov.toFixed(2)]); continue; }
      if (out.every((o) => Math.hypot(o.px - cx, o.py - cy) > 1.5 * r)) out.push({ px: cx, py: cy, cov, votes: pk[2] });
    }
    this.dbgStage.covOk = out.length; this.dbgStage.fails = this.dbgFails;
    // pocket cups and jaws look like dark balls from above, and no ball can rest inside a pocket mouth
    {
      const { L, W } = this, P = [[0, 0, 0.1], [L / 2, 0, 0.08], [L, 0, 0.1], [0, W, 0.1], [L / 2, W, 0.08], [L, W, 0.1]];
      for (let i = out.length - 1; i >= 0; i--) { const x = out[i].px / s, y = out[i].py / s; if (P.some(([px, py, rad]) => Math.hypot(x - px, y - py) < rad) && this.features(out[i].px, out[i].py).dark >= 0.12) { this.inPockets = (this.inPockets || 0) + 1; out.splice(i, 1); } }
    }
    for (const d of out) {
      d.x = d.px / s; d.y = d.py / s;
      d.feat = this.features(d.px, d.py); d.feat.cream = this.creamAt(d.px, d.py);
      d.scores = classify(d.feat);
      let mx = 0; for (let i = 0; i < 16; i++) if (d.scores[i] > mx) mx = d.scores[i];
      d.best = mx;
    }
    // a ball whose colour matches no textbook template is still a ball (odd sets, lamp colour): keep it, flag it weak, and let the
    // tracker identify it from how that ball looked earlier
    for (const d of out) {          // weak = matches no textbook ball in EITHER set (the set is not known until Start, and reds look like skin under the US colours)
      d.weak = d.best < 0.08;
      if (d.weak && d.feat && !(d.feat.hue >= 0 && d.feat.hue <= 42 && d.feat.sat >= 0.2 && d.feat.sat <= 0.62 && d.feat.white < 0.3)) { const alt = classify(d.feat, BALLSET.name === 'uk' ? 'us' : 'uk'); let m = 0; for (let i = 0; i < 16; i++) if (alt[i] > m) m = alt[i]; if (m >= 0.5) { d.weak = false; d.altSet = true; } }
    }
    this.dbgStage.pre = out.length;
    if (this.par === undefined) this.par = this.buildParallax();
    if (this.par) { if (!this.noShadowDrop) this.dropShadows(out); if (!this.noDedupe) this.dropImageDuplicates(out); }        // tilted camera only: an overhead view has neither smeared balls nor long shadows
    this.markIntrusions(out);
    // rails, cushions and pocket jaws look like "not cloth" and wood looks like skin, so the hand tests only apply away from the edges
    const inner = (d) => d.x > 0.12 && d.x < this.L - 0.12 && d.y > 0.12 && d.y < this.W - 0.12;
    // anything with skin right next to it is on a hand or wrist (watch, knuckle, glove), not a ball on the cloth
    {
      const { data: D, ww: W2, wh: H2 } = this;
      const skinRing = (cx, cy) => {
        let n = 0, k = 0;
        for (let a = 0; a < 24; a++) for (const m of [1.45, 1.85]) {
          const x = Math.round(cx + Math.cos(a * Math.PI / 12) * r * m), y = Math.round(cy + Math.sin(a * Math.PI / 12) * r * m);
          if (x < 0 || y < 0 || x >= W2 || y >= H2) continue;
          if (out.some((q) => (q.px !== cx || q.py !== cy) && Math.hypot(q.px - x, q.py - y) < 1.2 * r)) continue;        // that sample is another ball (a rack), not skin
          const o = (y * W2 + x) * 4; n++;
          const [h, sa, v] = rgb2hsv(D[o], D[o + 1], D[o + 2]);
          if (h >= 0 && h <= 42 && sa >= 0.18 && sa <= 0.62 && v > 0.5) k++;
        }
        return n ? k / n : 0;
      };
      for (let i = out.length - 1; i >= 0; i--) if (inner(out[i]) && skinRing(out[i].px, out[i].py) > 0.28) { this.rejected = (this.rejected || 0) + 1; out.splice(i, 1); }
    }
    // ...but skin and sleeves are not balls: drop weak detections that look like skin, or that sit inside a big non-cloth blob (an arm)
    this.dbgStage.afterSkin = out.length;
    {
      const { fg2: F, ww: W_, wh: H_ } = this, rr = Math.round(1.8 * r);
      const frac = (cx, cy) => { let a = 0, t = 0; for (let y = Math.max(0, Math.round(cy) - rr); y <= Math.min(H_ - 1, Math.round(cy) + rr); y++) for (let x = Math.max(0, Math.round(cx) - rr); x <= Math.min(W_ - 1, Math.round(cx) + rr); x++) { const dx = x - cx, dy = y - cy; if (dx * dx + dy * dy <= rr * rr) { t++; if (F[y * W_ + x]) a++; } } return t ? a / t : 0; };
      for (let i = out.length - 1; i >= 0; i--) {
        const d = out[i]; if (!d.weak) continue; const f = d.feat;
        const skin = f.white < 0.15 && f.dark < 0.1 && f.hue >= 0 && f.hue <= 42 && f.sat >= 0.2 && f.sat <= 0.62 && f.val > 0.5;
        if (inner(d) && (skin || frac(d.px, d.py) > 0.62)) { this.rejected = (this.rejected || 0) + 1; out.splice(i, 1); }
      }
    }
    if (this.requireColour === true) for (let i = out.length - 1; i >= 0; i--) if (out[i].weak) { this.rejected = (this.rejected || 0) + 1; out.splice(i, 1); }
    this.dbgStage.afterArm = out.length;
    this.fat = fatKept; this.ne = ne;
    this.fixParallax(out);
    return out;
  }

  /** A ball is a small blob of non-cloth pixels; a hand, arm, glove or cue is a big one. For every detection, measure how much
   *  extra non-cloth area its connected blob has beyond the balls inside it (a rack is just many balls, so no extra; a ball under a
   *  hand sits in a huge blob). Only the playing surface counts, so the rails never add to it. d.intr is the extra in ball-areas;
   *  d.hand is set when there is clearly more than a ball's worth of something else attached. */
  markIntrusions(out) {
    const { ww, wh, fg2, s, r } = this, n = ww * wh, ball = Math.PI * r * r;
    const lab = this.lab || (this.lab = new Int32Array(n)); lab.fill(0);
    const stack = this.stk || (this.stk = new Int32Array(n)), L = this.L, W = this.W, m = 0.02 * s;
    const info = [null]; let next = 1;
    const inner = (x, y) => x >= m && y >= m && x < L * s - m && y < W * s - m;
    const labelAt = (d) => {
      const cx = Math.round(d.px), cy = Math.round(d.py);
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
        const x = cx + dx, y = cy + dy; if (x < 1 || y < 1 || x >= ww - 1 || y >= wh - 1) continue; const p = y * ww + x;
        if (!fg2[p]) continue; if (lab[p]) return lab[p];
        const id = next++; let sp = 0, area = 0; stack[sp++] = p; lab[p] = id;
        while (sp) {
          const q = stack[--sp], qx = q % ww, qy = (q / ww) | 0; if (inner(qx, qy)) area++;
          if (qx > 0 && fg2[q - 1] && !lab[q - 1]) { lab[q - 1] = id; stack[sp++] = q - 1; }
          if (qx < ww - 1 && fg2[q + 1] && !lab[q + 1]) { lab[q + 1] = id; stack[sp++] = q + 1; }
          if (qy > 0 && fg2[q - ww] && !lab[q - ww]) { lab[q - ww] = id; stack[sp++] = q - ww; }
          if (qy < wh - 1 && fg2[q + ww] && !lab[q + ww]) { lab[q + ww] = id; stack[sp++] = q + ww; }
        }
        info[id] = { area, n: 0 }; return id;
      }
      return 0;
    };
    for (const d of out) { d.lab = labelAt(d); if (d.lab) info[d.lab].n++; }
    for (const d of out) {
      if (!d.lab) { d.intr = 0; d.hand = false; continue; }
      const c = info[d.lab], extra = c.area - c.n * ball * 1.45;     // each ball plus its shadow/rim is about 1.2-1.45 ball areas
      d.intr = Math.max(0, extra / ball); d.hand = d.intr > 2.2; d.big = d.intr > 3.5;        // part of something much bigger than a ball (a body, a bag)
    }
    // is something much bigger than a ball moving about on the table? the foreground not explained by balls, and how much of the mask changed since last frame
    const L2 = this.L * s, W2 = this.W * s, x0 = Math.ceil(m), y0 = Math.ceil(m), x1 = Math.floor(L2 - m), y1 = Math.floor(W2 - m);
    let fgN = 0, xor = 0; const pf = this.prevFg2 && this.prevFg2.length === n ? this.prevFg2 : null;
    for (let j = y0; j < y1; j += 2) for (let i = x0; i < x1; i += 2) { const p = j * ww + i; if (fg2[p]) fgN++; if (pf && pf[p] !== fg2[p]) xor++; }
    this.prevFg2 = (this.prevFg2 && this.prevFg2.length === n) ? this.prevFg2 : new Uint8Array(n); this.prevFg2.set(fg2);
    const unexplained = Math.max(0, fgN * 4 - out.length * 1.45 * ball) / ball, change = xor * 4 / ball;
    this.bigMoving = !!pf && unexplained > 14 && change > 4;
    this.bigInfo = { unexplained, change };
  }

  /** Fraction of non-cloth (foreground) pixels in a disc at table coords (metres). Used to tell "hidden" from "potted". */
  fgAt(x, y, rm) {
    const { ww, wh, fg2, s } = this, cx = x * s, cy = y * s, r = rm * s;
    let n = 0, f = 0;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(ww - 1, Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(wh - 1, Math.ceil(cy + r));
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const dx = i + 0.5 - cx, dy = j + 0.5 - cy; if (dx * dx + dy * dy <= r * r) { n++; f += fg2[j * ww + i]; } }
    return n ? f / n : 0;
  }

  /** Like fgAt but ignores the pocket mask and requires the pixels to be brighter than a pocket hole:
   *  true when a ball is sitting in or beside a pocket mouth where detection is switched off. */
  presentAt(x, y, rm) {
    const { ww, wh, data, ref, s } = this, T2 = (this.T || 24) ** 2, cx = x * s, cy = y * s, r = rm * s;
    let n = 0, f = 0;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(ww - 1, Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(wh - 1, Math.ceil(cy + r));
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const dx = i + 0.5 - cx, dy = j + 0.5 - cy; if (dx * dx + dy * dy > r * r) continue;
      n++;
      const o = (j * ww + i) * 4, q = (j * ww + i) * 3, a = data[o] - ref[q], b = data[o + 1] - ref[q + 1], c = data[o + 2] - ref[q + 2];
      if (a * a + b * b + c * c > T2 && Math.max(data[o], data[o + 1], data[o + 2]) > 70) f++;
    }
    return n ? f / n : 0;
  }

  /** Fraction of a ball's footprint (in the camera picture, not the warped copy) that is warm and not blown out. A cream/yellow ball keeps a
   *  warm tint on its shaded underside even when its lit side clips to white; a white ball's shade is grey-blue. */
  creamAt(px, py) {
    const img = this.src, H = this.H; if (!img) return 0;
    const p = applyH(H, px, py), a = applyH(H, px + 1, py), b = applyH(H, px, py + 1);
    const rI = this.r * Math.sqrt(Math.abs((a[0] - p[0]) * (b[1] - p[1]) - (a[1] - p[1]) * (b[0] - p[0])));
    if (!(rI > 2)) return 0;
    const R = rI * 1.5, W = img.width, Hh = img.height, d = img.data;
    let c = 0;
    for (let y = Math.max(0, Math.floor(p[1] - R)); y <= Math.min(Hh - 1, Math.ceil(p[1] + R)); y++) for (let x = Math.max(0, Math.floor(p[0] - R)); x <= Math.min(W - 1, Math.ceil(p[0] + R)); x++) {
      const dx = x - p[0], dy = y - p[1]; if (dx * dx + dy * dy > R * R) continue;
      const o = (y * W + x) * 4, r = d[o], g = d[o + 1], bl = d[o + 2];
      if (r > 120 && bl < 252 && Math.abs(g - r) < 22 && (r + g) / 2 - bl > 6) c++;
    }
    return c / (Math.PI * rI * rI);
  }

  features(cx, cy) {
    const { ww, wh, data, r } = this, rr = r * 0.88, cr2 = r * r * 1.5;
    let n = 0, white = 0, dark = 0, chroma = 0, tint = 0, wsum = 0, wn = 0, dim = 0, lsat = 0, ln = 0, cream = 0;
    const hist = new Float32Array(36), hs = [], pr = [];
    const cr = r * 1.22, x0 = Math.max(0, Math.floor(cx - cr)), x1 = Math.min(ww - 1, Math.ceil(cx + cr)), y0 = Math.max(0, Math.floor(cy - cr)), y1 = Math.min(wh - 1, Math.ceil(cy + cr));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy, d2 = dx * dx + dy * dy;
      if (d2 > cr2) continue;
      const o = (y * ww + x) * 4;
      if (d2 > rr * rr) continue;
      const [h, sa, v] = rgb2hsv(data[o], data[o + 1], data[o + 2]);
      n++; if (d2 <= r * r * 0.36) pr.push(data[o], data[o + 1], data[o + 2]);
      if (v > 0.6) { wsum += ((data[o] + data[o + 1]) / 2 - data[o + 2]) / 255; wn++; }       // warmth of the lit part: cream/yellow > 0 > bluish white
      if (v < 0.42) dim++;
      if (v > 0.72) { lsat += sa; ln++; }
      if (sa >= 0.2 && v > 0.25) tint++;
      if (sa < 0.28 && v > 0.62) white++;
      else if (v < 0.22) dark++;
      else if (sa >= 0.35) { chroma++; hist[Math.floor(h / 10) % 36] += sa; hs.push(h, sa, v); }
    }
    // the ball's real surface colour: the mean over the middle of its disc (a pale yellow has hardly any strongly saturated pixels, so the bucketed hue above says nothing about it)
    let lr = 0, lg = 0, lb = 0;
    if (pr.length) { for (let k = 0; k < pr.length; k += 3) { lr += pr[k]; lg += pr[k + 1]; lb += pr[k + 2]; } const c = pr.length / 3; lr /= c; lg /= c; lb /= c; }
    const mr = lr, mg = lg, mb = lb;
    if (!n) return { white: 0, dark: 0, chroma: 0, tint: 0, hue: 0, sat: 0, val: 0, warm: 0, dim: 0, lsat: 0, cream: 0 };
    let bi = 0, bv = -1;
    for (let i = 0; i < 36; i++) { const v = hist[(i + 35) % 36] * 0.5 + hist[i] + hist[(i + 1) % 36] * 0.5; if (v > bv) { bv = v; bi = i; } }
    const ph = bi * 10 + 5;
    let sc = 0, sn_ = 0, ss = 0, sv = 0, sn = 0;
    for (let k = 0; k < hs.length; k += 3) if (hueDist(hs[k], ph) < 30) { const a = hs[k] * Math.PI / 180; sc += Math.cos(a); sn_ += Math.sin(a); ss += hs[k + 1]; sv += hs[k + 2]; sn++; }
    let hue = ph;
    if (sn) { hue = Math.atan2(sn_, sc) * 180 / Math.PI; if (hue < 0) hue += 360; }
    return { white: white / n, dark: dark / n, chroma: chroma / n, tint: tint / n, hue, sat: sn ? ss / sn : 0, val: sn ? sv / sn : 0, warm: wn ? wsum / wn : 0, dim: dim / n, lsat: ln ? lsat / ln : 0, cream: cream / (Math.PI * rr * rr), chue: this.clothHSV ? hueDist(hue, this.clothHSV[0]) : 180, lr, lg, lb, mr, mg, mb };
  }
}

/** Likelihood-ish score (0..1) for each of the 16 ball classes. */
export function classify(f, set = BALLSET.name) {
  const sc = new Float32Array(16);
  if (set === 'uk' && f.lr !== undefined && f.lr + f.lg + f.lb > 0) {
    // The real surface colour is trustworthy for red (violet-pink here) and for the black (dark slate blue). Pale yellows and the cue ball all blow out
    // to near white, so for those the older, subtler cues (cream, warmth) stay in charge: if they were flattened, the tracker could no longer tell them apart.
    const sc2 = classifyUkLegacy(f), [h, sa, v] = rgb2hsv(f.lr, f.lg, f.lb);
    const violet = (h >= 215 && h <= 360) || h <= 25;
    const red = violet ? smoothstep(0.14, 0.28, sa) * (1 - smoothstep(0.85, 0.97, v) * (1 - smoothstep(0.2, 0.3, sa))) : 0;
    const black = (1 - red) * (h >= 183 && h <= 218 ? 1 : 0) * smoothstep(0.12, 0.2, sa) * (1 - smoothstep(0.68, 0.8, v)) * (1 - smoothstep(135, 160, f.mr));
    const warm = smoothstep(20, 42, f.lr - f.lb);
    for (let i = 1; i <= 7; i++) sc[i] = Math.max(sc2[i], red * 0.9) * (1 - black);
    for (let i = 9; i <= 15; i++) sc[i] = sc2[i] * (1 - red) * (1 - black) + 0.9 * warm * (1 - red) * (1 - black) * (1 - sc2[i]);
    sc[8] = Math.max(sc2[8] * (1 - red), black);
    sc[0] = sc2[0] * (1 - black);
    return sc;
  }
  if (set === 'uk') return classifyUkLegacy(f);
  sc[0] = smoothstep(0.5, 0.78, f.white) * (1 - smoothstep(0.015, 0.06, f.chroma));
  sc[8] = smoothstep(0.4, 0.65, f.dark) * (1 - smoothstep(0.15, 0.3, f.chroma));
  const colourOK = smoothstep(0.015, 0.09, f.chroma) * (1 - sc[0]) * (1 - sc[8]);
  const pStripe = smoothstep(0.15, 0.27, f.white);
  for (let i = 1; i <= 7; i++) {
    const t = TEMPLATES[i];
    const hd = hueDist(f.hue, t.hue) / 17, sd = (f.sat - t.sat) / 0.33, vd = (f.val - t.val) / 0.2;
    const m = Math.exp(-(hd * hd + sd * sd + vd * vd)) * colourOK;
    sc[i] = m * (1 - pStripe);
    sc[i + 8] = m * pStripe;
  }
  return sc;
}

function classifyUkLegacy(f) {
  const sc = new Float32Array(16);
    // reds (pink-red to red hues), yellows (cream to yellow: warm lit surface), black, white
    const redHue = 1 - smoothstep(18, 45, Math.min(hueDist(f.hue, 345), 90)), warmHue = 1 - smoothstep(18, 40, hueDist(f.hue, 48));
    const colour = smoothstep(0.0005, 0.004, f.chroma) * smoothstep(0.25, 0.35, f.sat);       // reds are often mostly pink highlight: even a little real chroma counts
    const red = redHue * colour;
    const yellow = Math.max(warmHue * colour, Math.max(smoothstep(0.045, 0.12, f.warm), smoothstep(0.02, 0.06, f.cream)) * smoothstep(0.3, 0.55, f.white + f.chroma)) * (1 - red);
    // a black ball under a bright light is not dark: its shell is a dark slate that picks up the colour of the cloth, plus a big blown-out highlight.
    // So: strongly coloured in (nearly) the cloth's own hue, with little white. Nothing else on the table looks like that, apart from shadows, which are not balls.
    const slate = f.chue === undefined ? 0 : (1 - smoothstep(25, 45, f.chue)) * smoothstep(0.4, 0.6, f.chroma) * (1 - smoothstep(0.35, 0.55, f.white));
    sc[8] = Math.max(smoothstep(0.35, 0.6, f.dark), smoothstep(0.2, 0.45, f.dim) * (1 - smoothstep(0.1, 0.25, f.chroma)), slate) * (1 - yellow) * (1 - red);
    sc[0] = smoothstep(0.5, 0.78, f.white) * (1 - smoothstep(0.02, 0.07, f.warm)) * (1 - smoothstep(0.02, 0.06, f.cream)) * (1 - smoothstep(0.1, 0.3, f.chroma)) * (1 - red);
    for (let i = 1; i <= 7; i++) { sc[i] = red * 0.9; sc[i + 8] = yellow * 0.9; }
    return sc;
}
