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
