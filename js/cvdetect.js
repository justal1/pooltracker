// Ball detection with OpenCV.js: Lab-colour foreground against the empty-cloth reference, then HoughCircles over a radius
// RANGE (so the ball size is measured from the image rather than assumed from the table size).
import { classify } from './vision.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** vis: a calibrated TableVision after warp()+updateCloth(). Returns {dets, rEst, T}. dets match TableVision.detect() output. */
export function cvDetect(cv, vis, opts = {}) {
  const { ww, wh, data, ref, r, s, pocketMask } = vis, n = ww * wh;
  const lo = opts.lo ?? 0.7, hi = opts.hi ?? 1.5;
  const rgba = new cv.Mat(wh, ww, cv.CV_8UC4), rgb = new cv.Mat(), refM = new cv.Mat(wh, ww, cv.CV_8UC3), labA = new cv.Mat(), labB = new cv.Mat();
  rgba.data.set(data); refM.data.set(ref);
  cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
  cv.cvtColor(rgb, labA, cv.COLOR_RGB2Lab); cv.cvtColor(refM, labB, cv.COLOR_RGB2Lab);
  // colour distance to the empty cloth, in Lab (perceptual: separates green-on-green far better than raw RGB)
  const A = labA.data, B = labB.data, de = new Float32Array(n);
  for (let p = 0, o = 0; p < n; p++, o += 3) { const dl = (A[o] - B[o]) * 0.7, da = A[o + 1] - B[o + 1], db = A[o + 2] - B[o + 2]; de[p] = Math.sqrt(dl * dl + da * da + db * db); }
  const sorted = de.filter((_, i) => i % 61 === 0).sort(); const med = sorted[sorted.length >> 1];
  const T = clamp(5 * med, opts.tMin ?? 9, 60);
  const fg = new cv.Mat(wh, ww, cv.CV_8UC1), F = fg.data;
  for (let p = 0; p < n; p++) F[p] = de[p] > T && !(pocketMask[p] && data[p * 4] + data[p * 4 + 1] + data[p * 4 + 2] < 150) ? 255 : 0;
  const k3 = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3)), k5 = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));
  cv.morphologyEx(fg, fg, cv.MORPH_CLOSE, k5); cv.morphologyEx(fg, fg, cv.MORPH_OPEN, k3);
  // image for the Hough stage: grey inside the (slightly grown) foreground, flat elsewhere, so cloth texture makes no edges
  const gray = new cv.Mat(), grown = new cv.Mat(), g2 = new cv.Mat(), blur = new cv.Mat();
  cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY); cv.dilate(fg, grown, k5);
  g2.create(wh, ww, cv.CV_8UC1); g2.setTo(new cv.Scalar(40));
  gray.copyTo(g2, grown); cv.GaussianBlur(g2, blur, new cv.Size(3, 3), 0);
  const circles = new cv.Mat();
  const param2 = Math.max(7, (opts.p2 ?? 0.32) * 2 * Math.PI * r);
  cv.HoughCircles(blur, circles, cv.HOUGH_GRADIENT, 1, 1.5 * r, opts.canny ?? 90, param2, Math.floor(lo * r), Math.ceil(hi * r));
  const cand = [];
  for (let i = 0; i < circles.cols; i++) cand.push({ cx: circles.data32F[i * 3], cy: circles.data32F[i * 3 + 1], rr: circles.data32F[i * 3 + 2] });
  // keep circles that are filled with foreground
  const dets = [];
  for (const c of cand) {
    let inside = 0, tot = 0;
    const x0 = Math.max(0, Math.floor(c.cx - c.rr)), x1 = Math.min(ww - 1, Math.ceil(c.cx + c.rr)), y0 = Math.max(0, Math.floor(c.cy - c.rr)), y1 = Math.min(wh - 1, Math.ceil(c.cy + c.rr));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const dx = x + 0.5 - c.cx, dy = y + 0.5 - c.cy; if (dx * dx + dy * dy <= 0.64 * c.rr * c.rr) { tot++; if (F[y * ww + x]) inside++; } }
    const cov = tot ? inside / tot : 0;
    if (cov >= 0.8) dets.push({ px: c.cx, py: c.cy, rr: c.rr, cov, votes: 0 });
  }
  for (const m of [rgba, rgb, refM, labA, labB, fg, k3, k5, gray, grown, g2, blur, circles]) m.delete();
  // radius estimate: median of circles that are clearly separate balls
  const rs = dets.map((d) => d.rr).sort((a, b) => a - b), rEst = rs.length ? rs[rs.length >> 1] : r;
  for (const d of dets) {
    d.x = d.px / s; d.y = d.py / s;
    d.feat = vis.features(d.px, d.py); d.scores = classify(d.feat);
    let mx = 0; for (let i = 0; i < 16; i++) if (d.scores[i] > mx) mx = d.scores[i]; d.best = mx;
  }
  return { dets, rEst, T };
}
