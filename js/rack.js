// Completing a rack. A fresh rack is 15 balls touching in a triangle, which low-resolution footage can't always separate:
// the detector may find only 8-10 of them. But we know the shape, so fit the triangle to the balls we did find and
// put the missing ones where the triangle says they must be. Colours are then read at those spots like any other ball.
import { classify } from './vision.js';

/** Positions of the 15 sites of a triangle whose apex is at (ax, ay) and which opens along angle a. Spacing 2r plus a little rack slack. */
export function rackSites(ax, ay, a, r) {
  const gap = 2 * r * 1.02, ux = Math.cos(a), uy = Math.sin(a), px = -uy, py = ux, out = [];
  for (let k = 0; k < 5; k++) for (let i = 0; i <= k; i++) out.push([ax + ux * k * Math.sqrt(3) / 2 * gap + px * (i - k / 2) * gap, ay + uy * k * Math.sqrt(3) / 2 * gap + py * (i - k / 2) * gap]);
  return out;
}

/** dets: detections from TableVision. Returns {dets, added, fit} where dets has synthetic detections appended for rack sites nobody found. */
export function completeRack(dets, vision, r) {
  const crowded = dets.filter((d) => dets.filter((o) => o !== d && Math.hypot(o.x - d.x, o.y - d.y) < 3.4 * r).length >= 2);
  if (crowded.length < 7 || crowded.length > 26) return { dets, added: 0, fit: null, why: 'crowded ' + crowded.length };
  // centre of the cluster, to limit where the apex can be
  const cx = crowded.reduce((a, d) => a + d.x, 0) / crowded.length, cy = crowded.reduce((a, d) => a + d.y, 0) / crowded.length;
  let best = null;
  for (let deg = 0; deg < 360; deg += 3) {
    const a = deg * Math.PI / 180, ref = rackSites(0, 0, a, r), rcx = ref.reduce((q, p) => q + p[0], 0) / 15, rcy = ref.reduce((q, p) => q + p[1], 0) / 15;
    for (const b of crowded) for (let s = 0; s < 15; s++) {
      const ax = b.x - ref[s][0], ay = b.y - ref[s][1];
      if (Math.hypot(ax + rcx - cx, ay + rcy - cy) > 0.2) continue;   // the rack must be where the cluster is
      let m = 0, err = 0;
      for (let k = 0; k < 15; k++) { const sx = ax + ref[k][0], sy = ay + ref[k][1]; let bd = 1e9; for (const d of crowded) { const e = Math.hypot(d.x - sx, d.y - sy); if (e < bd) bd = e; } if (bd < 0.55 * r) { m++; err += bd; } }
      if (!best || m > best.m || (m === best.m && err < best.err)) best = { m, err, a, ax, ay };
    }
  }
  if (!best || best.m < 7 || (best.m < 0.85 * crowded.length && best.m < 12)) return { dets, added: 0, fit: null, why: 'matched ' + (best ? best.m : 0) + ' of ' + crowded.length + ' err ' + (best ? best.err.toFixed(3) : '') };
  // refine the lattice position with the matched balls
  let sx = 0, sy = 0, n = 0; const ref = rackSites(best.ax, best.ay, best.a, r);
  for (const site of ref) { let bd = null, be = 0.55 * r; for (const d of crowded) { const e = Math.hypot(d.x - site[0], d.y - site[1]); if (e < be) { be = e; bd = d; } } if (bd) { sx += bd.x - site[0]; sy += bd.y - site[1]; n++; } }
  const fin = rackSites(best.ax + sx / n, best.ay + sy / n, best.a, r);
  // detections inside the rack that sit on no ball site are echoes (a ball's smear or shadow, a stick's glint): a rack has exactly 15 balls
  const onSite = (d) => fin.some((q) => Math.hypot(d.x - q[0], d.y - q[1]) < 0.8 * r), inRack = (d) => fin.some((q) => Math.hypot(d.x - q[0], d.y - q[1]) < 1.6 * r);
  const out = dets.filter((d) => onSite(d) || !inRack(d)); let added = 0;
  for (const site of fin) {
    if (dets.some((d) => Math.hypot(d.x - site[0], d.y - site[1]) < 0.9 * r)) continue;
    const px = site[0] * vision.s, py = site[1] * vision.s, feat = vision.features(px, py), scores = classify(feat);
    let mx = 0; for (let i = 0; i < 16; i++) mx = Math.max(mx, scores[i]);
    out.push({ px, py, x: site[0], y: site[1], cov: 1, votes: 0, feat, scores, best: mx, synthetic: true }); added++;
  }
  // the 8 ball sits in the middle of the third row of a legal rack: report which detection that is
  // A triangle looks the same from all three corners, so take the apex to be the corner pointing toward the middle of the table
  // (racks point at the break end); the 8 is then half way from the apex to the middle of the opposite side.
  const cs = [fin[0], fin[10], fin[14]], mx = vision.L / 2, my = vision.W / 2;
  cs.sort((a, b) => Math.hypot(a[0] - mx, a[1] - my) - Math.hypot(b[0] - mx, b[1] - my));
  const ap = cs[0], mid = [(cs[1][0] + cs[2][0]) / 2, (cs[1][1] + cs[2][1]) / 2], p8 = [ap[0] + 0.5 * (mid[0] - ap[0]), ap[1] + 0.5 * (mid[1] - ap[1])];
  let centre = -1, cd = 0.6 * r; out.forEach((d, i) => { const e = Math.hypot(d.x - p8[0], d.y - p8[1]); if (e < cd) { cd = e; centre = i; } });
  return { dets: out, added, centre, fit: { matched: best.m, angleDeg: Math.round(best.a * 180 / Math.PI), apex: [best.ax + sx / n, best.ay + sy / n] } };
}
