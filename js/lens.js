// Phone-camera helpers: straighten a wide-angle ("fisheye") picture, and pick/drive zoom.
// Barrel distortion: a point at true normalised radius ru lands at rd = ru * (1 - k*ru^2). To undo it, every output pixel
// samples the source at that smaller radius, which pulls the bowed cushions straight again.

/** Lookup table (source pixel index for each output pixel) for a w x h frame and strength k (0 = off, ~0.3 = typical ultra-wide). */
export function makeUndistortMap(w, h, k) {
  const map = new Int32Array(w * h), cx = (w - 1) / 2, cy = (h - 1) / 2, norm = Math.hypot(cx, cy);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (x - cx) / norm, dy = (y - cy) / norm, r2 = dx * dx + dy * dy, f = 1 - k * r2;
    const sx = Math.round(cx + dx * f * norm), sy = Math.round(cy + dy * f * norm);
    map[y * w + x] = (sx < 0 || sy < 0 || sx >= w || sy >= h) ? -1 : sy * w + sx;
  }
  return map;
}

/** Apply a map from makeUndistortMap to ImageData (returns a new ImageData). */
export function undistort(img, map) {
  const out = new ImageData(img.width, img.height), s = new Uint32Array(img.data.buffer), d = new Uint32Array(out.data.buffer);
  for (let i = 0; i < map.length; i++) d[i] = map[i] < 0 ? 0xff000000 : s[map[i]];
  return out;
}

/** The inverse model, used to test the correction: where does a straight-world point at radius ru appear? */
export function distortRadius(ru, k) { return ru * (1 - k * ru * ru); }

/** What zoom the camera can do in hardware. Returns {min,max,step} or null (iOS Safari and most desktops: null). */
export function hwZoomRange(track) {
  try { const c = track.getCapabilities && track.getCapabilities(); if (c && c.zoom && c.zoom.max > c.zoom.min) return { min: c.zoom.min, max: c.zoom.max, step: c.zoom.step || 0.1 }; } catch (e) { /* unsupported */ }
  return null;
}

export async function setHwZoom(track, z) { await track.applyConstraints({ advanced: [{ zoom: z }] }); }

/** Ultra-wide back cameras usually say so in their label ("Back Ultra Wide Camera", "camera2 2, facing back" with 0.5x...). */
export function findUltraWide(devices) {
  const back = devices.filter((d) => !/front|user|selfie/i.test(d.label || ''));
  return back.find((d) => /ultra.?wide|0[.,]5|wide.?angle/i.test(d.label || '')) || null;
}

/** Find the fisheye strength k (see makeUndistortMap) that makes the table's four edges straight. Looks at the cloth only: the biggest patch of one
 *  saturated hue, its boundary on each side, and how far that boundary wanders from a straight line once corrected. Returns {k, gain, ok}:
 *  gain = how many times straighter the edges get (ok when the edges really were curved and one k fixes them). Works on any ImageData. */
export function fitLensK(img, kmax = 0.6) {
  const sc = Math.min(1, 320 / img.width), w = Math.round(img.width * sc), h = Math.round(img.height * sc), px = img.data;
  // cloth hue = the most common hue among clearly coloured, not-dark pixels
  const hist = new Float32Array(36), hsv = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (Math.min(img.height - 1, Math.round(y / sc)) * img.width + Math.min(img.width - 1, Math.round(x / sc))) * 4, r = px[o], g = px[o + 1], b = px[o + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let hu = 0;
    if (d) { hu = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hu *= 60; if (hu < 0) hu += 360; }
    const i = (y * w + x) * 3; hsv[i] = hu; hsv[i + 1] = mx ? d / mx : 0; hsv[i + 2] = mx / 255;
    if (hsv[i + 1] > 0.12 && hsv[i + 2] > 0.35) hist[Math.floor(hu / 10) % 36]++;
  }
  let bi = 0; for (let i = 1; i < 36; i++) if (hist[i] + 0.5 * (hist[(i + 1) % 36] + hist[(i + 35) % 36]) > hist[bi] + 0.5 * (hist[(bi + 1) % 36] + hist[(bi + 35) % 36])) bi = i;
  const ph = bi * 10 + 5, mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { const dh = Math.abs(((hsv[i * 3] - ph + 540) % 360) - 180); mask[i] = dh < 22 && hsv[i * 3 + 1] > 0.1 && hsv[i * 3 + 2] > 0.3 ? 1 : 0; }
  // keep only the biggest connected patch of cloth colour (the table), so a blue wall or a bag in the same hue cannot pose as an edge
  { const lab = new Int32Array(w * h), st = new Int32Array(w * h); let best = 0, bestN = 0, id = 0;
    for (let i0 = 0; i0 < w * h; i0++) { if (!mask[i0] || lab[i0]) continue; id++; let sp = 0, n = 0; st[sp++] = i0; lab[i0] = id;
      while (sp) { const q = st[--sp], qx = q % w; n++; if (qx > 0 && mask[q - 1] && !lab[q - 1]) { lab[q - 1] = id; st[sp++] = q - 1; } if (qx < w - 1 && mask[q + 1] && !lab[q + 1]) { lab[q + 1] = id; st[sp++] = q + 1; } if (q >= w && mask[q - w] && !lab[q - w]) { lab[q - w] = id; st[sp++] = q - w; } if (q < w * h - w && mask[q + w] && !lab[q + w]) { lab[q + w] = id; st[sp++] = q + w; } }
      if (n > bestN) { bestN = n; best = id; } }
    for (let i = 0; i < w * h; i++) mask[i] = lab[i] === best ? 1 : 0; }
  const cx = (w - 1) / 2, cy = (h - 1) / 2, norm = Math.hypot(cx, cy);
  const corrected = (k) => {        // the mask after undoing barrel distortion of strength k
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = (x - cx) / norm, dy = (y - cy) / norm, f = 1 - k * (dx * dx + dy * dy), sx = Math.round(cx + dx * f * norm), sy = Math.round(cy + dy * f * norm);
      m[y * w + x] = sx < 0 || sy < 0 || sx >= w || sy >= h ? 0 : mask[sy * w + sx];
    }
    return m;
  };
  const fitLine = (pts) => {         // least squares v = a + b*u, then the RMS of the best 80% of the residuals, relative to the picture size
    if (pts.length < 12) return null;
    let su = 0, sv = 0, suu = 0, suv = 0; for (const [u, v] of pts) { su += u; sv += v; suu += u * u; suv += u * v; }
    const n = pts.length, den = n * suu - su * su; if (!den) return null;
    const b = (n * suv - su * sv) / den, a = (sv - b * su) / n, res = pts.map(([u, v]) => Math.abs(v - (a + b * u))).sort((p, q) => p - q);
    const keep = res.slice(0, Math.floor(n * 0.8)); return Math.sqrt(keep.reduce((s, e) => s + e * e, 0) / keep.length) / Math.max(w, h);
  };
  const edges = (m) => {             // first run of cloth met scanning inwards from each side, over the middle of that side
    const run = 5, on = (x, y) => m[y * w + x], out = [[], [], [], []];
    for (let y = Math.round(h * 0.12); y < h * 0.88; y++) {
      for (let x = 0; x < w - run; x++) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x + j, y) === 1; if (ok) { out[0].push([y, x]); break; } }
      for (let x = w - 1; x >= run; x--) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x - j, y) === 1; if (ok) { out[1].push([y, x]); break; } }
    }
    for (let x = Math.round(w * 0.12); x < w * 0.88; x++) {
      for (let y = 0; y < h - run; y++) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x, y + j) === 1; if (ok) { out[2].push([x, y]); break; } }
      for (let y = h - 1; y >= run; y--) { let ok = true; for (let j = 0; j < run && ok; j++) ok = on(x, y - j) === 1; if (ok) { out[3].push([x, y]); break; } }
    }
    return out;
  };
  const cost = (k) => { const e = edges(k ? corrected(k) : mask).map(fitLine); return e.some((v) => v === null) ? Infinity : e.reduce((s, v) => s + v, 0); };
  const c0 = cost(0); let bestK = 0, bestC = c0; const curve = [[0, c0]];
  for (let k = 0.02; k <= kmax + 1e-9; k += 0.02) { const c = cost(k); curve.push([+k.toFixed(2), c]); if (c < bestC) { bestC = c; bestK = k; } }
  const gain = bestC > 0 ? c0 / bestC : 1;
  return { curve, k: +bestK.toFixed(2), gain: +gain.toFixed(2), ok: bestK >= 0.04 && gain > 3, cost0: c0, cost: bestC };
}
