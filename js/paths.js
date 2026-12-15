// Split out of app.js. Shared app state is handed in once by initPaths().
let toTop;
export function initPaths(c) { ({ toTop } = c); }
/** Smooth a ball's path for drawing. Detections wobble by a few millimetres, so the raw trail zigzags. Drop the wobble (Douglas-Peucker, a few mm),
 *  keep real bounces and collisions as sharp corners (a turn of more than ~35 degrees), and round everything between them with quadratic curves. */
function smoothPts(pts, eps = 0.006) {
  const P = []; for (const p of pts) { const q = P[P.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.002) P.push([p[0], p[1]]); }
  if (P.length < 3) return P;
  const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1;
  const stack = [[0, P.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1; const dx = P[b][0] - P[a][0], dy = P[b][1] - P[a][1], L = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((P[i][0] - P[a][0]) * dy - (P[i][1] - P[a][1]) * dx) / L; if (d > md) { md = d; mi = i; } }
    if (md > eps && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return P.filter((_, i) => keep[i]);
}
function strokeSmooth(c, pts, eps) {
  const P = smoothPts(pts, eps); if (P.length < 2) return;
  const Q = P.map((p) => toTop(p[0], p[1])); c.beginPath(); c.moveTo(Q[0][0], Q[0][1]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  for (let i = 1; i < Q.length - 1; i++) {
    const a = Q[i - 1], b = Q[i], d = Q[i + 1], u = [b[0] - a[0], b[1] - a[1]], v = [d[0] - b[0], d[1] - b[1]], lu = Math.hypot(...u) || 1, lv = Math.hypot(...v) || 1;
    const turn = Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv))));
    if (turn > 0.6) c.lineTo(b[0], b[1]);                                   // a real bounce or collision: keep the corner
    else { const m1 = mid(a, b), m2 = mid(b, d); c.lineTo(m1[0], m1[1]); c.quadraticCurveTo(b[0], b[1], m2[0], m2[1]); }
  }
  c.lineTo(Q[Q.length - 1][0], Q[Q.length - 1][1]); c.stroke();
}
export { strokeSmooth };
