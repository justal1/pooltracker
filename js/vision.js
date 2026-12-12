// Computer vision for an overhead, evenly lit pool table. Pure JS, no libraries.
//   1. autoDetect: find the cloth, fit a rectangle, inset by the cushion width -> playing-surface quad
//   2. warp: homography to a top-down image (WARP_W px for the table length)
//   3. updateCloth: learn a per-pixel "empty cloth" reference (handles lamp falloff and vignetting)
//   4. detect: foreground mask -> distance transform -> ball-sized peaks -> sub-pixel centres -> colour features
import { solveHomography, applyH, convexHull, minAreaRect, clamp, smoothstep, rgb2hsv, hueDist } from './geometry.js';
import { TEMPLATES } from './ballset.js';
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
    const dst = [[0, 0], [this.ww, 0], [this.ww, this.wh], [0, this.wh]];
    this.H = solveHomography(dst, this.quad);       // warp -> image
    this.Hinv = solveHomography(this.quad, dst);    // image -> warp
    this.clothReady = false;
  }

  warpToImg(u, v) { return applyH(this.H, u, v); }
  imgToWarp(x, y) { return applyH(this.Hinv, x, y); }
  tableToImg(x, y) { return this.warpToImg(x * this.s, y * this.s); }

  // ---------------------------------------------------------------------------------- calibration
  autoDetect(img) {
    const w = img.width, h = img.height, d = img.data;
    const w2 = w >> 1, h2 = h >> 1;
    // centre colour
    const sample = [];
    for (let y = Math.floor(h * 0.4); y < h * 0.6; y += 3) for (let x = Math.floor(w * 0.4); x < w * 0.6; x += 3) { const i = (y * w + x) * 4; sample.push([d[i], d[i + 1], d[i + 2]]); }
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
    // largest connected component
    const lab = new Int32Array(w2 * h2); let best = 0, bestId = 0, id = 0;
    const stack = new Int32Array(w2 * h2);
    for (let p0 = 0; p0 < mask.length; p0++) {
      if (!mask[p0] || lab[p0]) continue;
      id++; let sp = 0, cnt = 0; stack[sp++] = p0; lab[p0] = id;
      while (sp) {
        const p = stack[--sp]; cnt++;
        const x = p % w2, y = (p / w2) | 0;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
        if (x < w2 - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w2] && !lab[p - w2]) { lab[p - w2] = id; stack[sp++] = p - w2; }
        if (y < h2 - 1 && mask[p + w2] && !lab[p + w2]) { lab[p + w2] = id; stack[sp++] = p + w2; }
      }
      if (cnt > best) { best = cnt; bestId = id; }
    }
    if (best < w2 * h2 * 0.08) return null;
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
    const rect = minAreaRect(hull);
    if (!rect) return null;
    const [TL, TR, BR, BL] = shrinkRect(rect, bias);
    const lenU = Math.hypot(TR[0] - TL[0], TR[1] - TL[1]), lenV = Math.hypot(BL[0] - TL[0], BL[1] - TL[1]);
    const c = this.cushion;
    const aspect = lenU / lenV, expect = (this.L + 2 * c) / (this.W + 2 * c);
    const aspectErr = Math.abs(aspect / expect - 1);
    const u = [(TR[0] - TL[0]) / lenU, (TR[1] - TL[1]) / lenU], v = [(BL[0] - TL[0]) / lenV, (BL[1] - TL[1]) / lenV];
    const iu = c * lenU / (this.L + 2 * c), iv = c * lenV / (this.W + 2 * c);
    const quad = [
      [TL[0] + u[0] * iu + v[0] * iv, TL[1] + u[1] * iu + v[1] * iv],
      [TR[0] - u[0] * iu + v[0] * iv, TR[1] - u[1] * iu + v[1] * iv],
      [BR[0] - u[0] * iu - v[0] * iv, BR[1] - u[1] * iu - v[1] * iv],
      [BL[0] + u[0] * iu - v[0] * iv, BL[1] + u[1] * iu - v[1] * iv],
    ];
    return { quad, aspectErr, confidence: clamp(1 - aspectErr * 3, 0, 1) };
  }

  // -------------------------------------------------------------------------------------- warping
  warp(img) {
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

  // ------------------------------------------------------------------------------------ detection
  detect() {
    const { ww, wh, data, ref, fg, fg2, pocketMask, r, s } = this, n = ww * wh;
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
      if (cov < 0.8 || tot < 0.45 * (tot + masked)) continue;
      if (out.every((o) => Math.hypot(o.px - cx, o.py - cy) > 1.5 * r)) out.push({ px: cx, py: cy, cov, votes: pk[2] });
    }
    // pocket cups and jaws look like dark balls from above, and no ball can rest inside a pocket mouth
    {
      const { L, W } = this, P = [[0, 0, 0.1], [L / 2, 0, 0.08], [L, 0, 0.1], [0, W, 0.1], [L / 2, W, 0.08], [L, W, 0.1]];
      for (let i = out.length - 1; i >= 0; i--) { const x = out[i].px / s, y = out[i].py / s; if (P.some(([px, py, rad]) => Math.hypot(x - px, y - py) < rad) && this.features(out[i].px, out[i].py).dark >= 0.12) { this.inPockets = (this.inPockets || 0) + 1; out.splice(i, 1); } }
    }
    for (const d of out) {
      d.x = d.px / s; d.y = d.py / s;
      d.feat = this.features(d.px, d.py);
      d.scores = classify(d.feat);
      let mx = 0; for (let i = 0; i < 16; i++) if (d.scores[i] > mx) mx = d.scores[i];
      d.best = mx;
    }
    // a ball whose colour matches no textbook template is still a ball (odd sets, lamp colour): keep it, flag it weak, and let the
    // tracker identify it from how that ball looked earlier
    for (const d of out) d.weak = d.best < 0.08;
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
          if (x < 0 || y < 0 || x >= W2 || y >= H2) continue; const o = (y * W2 + x) * 4; n++;
          const [h, sa, v] = rgb2hsv(D[o], D[o + 1], D[o + 2]);
          if (h >= 0 && h <= 42 && sa >= 0.18 && sa <= 0.62 && v > 0.5) k++;
        }
        return n ? k / n : 0;
      };
      for (let i = out.length - 1; i >= 0; i--) if (inner(out[i]) && skinRing(out[i].px, out[i].py) > 0.28) { this.rejected = (this.rejected || 0) + 1; out.splice(i, 1); }
    }
    // ...but skin and sleeves are not balls: drop weak detections that look like skin, or that sit inside a big non-cloth blob (an arm)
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
    this.fat = fatKept; this.ne = ne;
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
      d.intr = Math.max(0, extra / ball); d.hand = d.intr > 2.2;
    }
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

  features(cx, cy) {
    const { ww, wh, data, r } = this, rr = r * 0.88;
    let n = 0, white = 0, dark = 0, chroma = 0, tint = 0;
    const hist = new Float32Array(36), hs = [];
    const x0 = Math.max(0, Math.floor(cx - rr)), x1 = Math.min(ww - 1, Math.ceil(cx + rr)), y0 = Math.max(0, Math.floor(cy - rr)), y1 = Math.min(wh - 1, Math.ceil(cy + rr));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy; if (dx * dx + dy * dy > rr * rr) continue;
      const o = (y * ww + x) * 4; const [h, sa, v] = rgb2hsv(data[o], data[o + 1], data[o + 2]);
      n++;
      if (sa >= 0.2 && v > 0.25) tint++;
      if (sa < 0.28 && v > 0.62) white++;
      else if (v < 0.22) dark++;
      else if (sa >= 0.35) { chroma++; hist[Math.floor(h / 10) % 36] += sa; hs.push(h, sa, v); }
    }
    if (!n) return { white: 0, dark: 0, chroma: 0, tint: 0, hue: 0, sat: 0, val: 0 };
    let bi = 0, bv = -1;
    for (let i = 0; i < 36; i++) { const v = hist[(i + 35) % 36] * 0.5 + hist[i] + hist[(i + 1) % 36] * 0.5; if (v > bv) { bv = v; bi = i; } }
    const ph = bi * 10 + 5;
    let sc = 0, sn_ = 0, ss = 0, sv = 0, sn = 0;
    for (let k = 0; k < hs.length; k += 3) if (hueDist(hs[k], ph) < 30) { const a = hs[k] * Math.PI / 180; sc += Math.cos(a); sn_ += Math.sin(a); ss += hs[k + 1]; sv += hs[k + 2]; sn++; }
    let hue = ph;
    if (sn) { hue = Math.atan2(sn_, sc) * 180 / Math.PI; if (hue < 0) hue += 360; }
    return { white: white / n, dark: dark / n, chroma: chroma / n, tint: tint / n, hue, sat: sn ? ss / sn : 0, val: sn ? sv / sn : 0 };
  }
}

/** Likelihood-ish score (0..1) for each of the 16 ball classes. */
export function classify(f) {
  const sc = new Float32Array(16);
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
