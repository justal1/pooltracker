// Split out of app.js. Shared app state is handed in once by initPrediction().
import { predictAim } from './predict.js';
import { ballCss } from './ballset.js';
import { strokeSmooth } from './paths.js';
let $, MARGIN, S, tableDims, toTop, top;
export function initPrediction(c) { ({ $, MARGIN, S, tableDims, toTop, top } = c); }
const POCKET_NAMES = ['top-left', 'top-middle', 'top-right', 'bottom-left', 'bottom-middle', 'bottom-right'];
const angDiff = (a, b) => Math.abs(((a - b + Math.PI * 3) % (Math.PI * 2)) - Math.PI);

/** Prediction for the current stick direction, recomputed only when the aim, the balls or the power change. */
function getPrediction(now) {
  const pipe = S.pipe, ai = pipe.aimInfo, cue = pipe.tracker.tracks[0];
  if (!$('chkAim').checked || !ai || cue.status !== 'active' || cue.missing > 0 || pipe.tracker.shot) { S.pred = null; return null; }
  const speed = +$('selPower').value;
  // the aim angle is re-estimated from the picture every frame and twitches by a degree or two: follow it smoothly (a real re-aim, a jump of ~20 degrees that persists, is followed after half a second)
  let sm = S.aimSm;
  if (!sm || now - sm.t > 1500) sm = S.aimSm = { angle: ai.angle, t: now, jumpT: 0 };
  else {
    let d = ai.angle - sm.angle; d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > 0.35) { sm.jumpT = sm.jumpT || now; if (now - sm.jumpT > 500) { sm.angle = ai.angle; sm.jumpT = 0; } } else { sm.jumpT = 0; sm.angle += d * 0.15; }
    sm.t = now;
  }
  const aimAng = sm.angle;
  const sig = pipe.tracker.tracks.map((t) => (t.status === 'active' ? `${(t.x * 500) | 0},${(t.y * 500) | 0}` : 'x')).join('|');
  const p = S.pred;
  if (p && p.sig === sig && p.speed === speed && (angDiff(p.angle, aimAng) < 0.003 || now - p.t < 150)) return p;
  const { L, W } = tableDims();
  const res = predictAim(L, W, pipe.tracker.tracks, aimAng, speed);
  S.pred = { angle: aimAng, sig, speed, t: now, res, conf: ai.conf };
  return S.pred;
}

/** The detected cue stick, drawn in the twin: tip just behind the cue ball, running back along the detected line. */
function drawCueStick(c, r) {
  const pipe = S.pipe, ai = pipe.aimInfo, cue0 = pipe.tracker.tracks[0], now = performance.now(), ps = S.stick;
  const live = ai && $('chkAim').checked && !S.drillSetup && cue0.status === 'active' && cue0.missing === 0 && !pipe.tracker.shot;
  if (live) {
    // smooth the pose so it glides rather than twitches: a reading far from the shown angle must persist before it is followed
    const gapNew = Math.min(0.4, Math.max(0.012, ai.tip || 0.02));
    if (!ps || now - ps.seen > 1500) S.stick = { angle: ai.angle, gap: gapNew, seen: now, alpha: 0, bx: cue0.x, by: cue0.y };
    else {
      let d = ai.angle - ps.angle; d = Math.atan2(Math.sin(d), Math.cos(d));
      if (Math.abs(d) > 0.35) { ps.jumpT = ps.jumpT || now; if (now - ps.jumpT > 500) { ps.angle = ai.angle; ps.jumpT = 0; } }
      else { ps.jumpT = 0; ps.angle += d * 0.2; }
      ps.gap += (gapNew - ps.gap) * 0.25; ps.seen = now; ps.bx = cue0.x; ps.by = cue0.y;
    }
    S.stick.alpha = Math.min(1, S.stick.alpha + 0.12); S.stick.fade = now;
  }
  const st = S.stick;
  if (!st) return;
  if (!live) { st.alpha = Math.max(0, st.alpha - (now - (st.fade || now)) / 450); st.fade = now; }       // after the strike it stays put and fades out
  if (st.alpha <= 0.01) return;
  const gap = st.gap, len = 0.75, ca = Math.cos(st.angle), sa = Math.sin(st.angle), conf = ai ? ai.conf : 40;
  const cue = { x: st.bx, y: st.by };
  const [x0, y0] = toTop(cue.x - ca * gap, cue.y - sa * gap), [x1, y1] = toTop(cue.x - ca * (gap + len), cue.y - sa * (gap + len));
  const nx = -(y1 - y0), ny = x1 - x0, nl = Math.hypot(nx, ny) || 1, wt = r * 0.32, wb = r * 0.62;
  c.save(); c.lineCap = 'round';
  c.globalAlpha = st.alpha * (0.6 + 0.4 * Math.min(1, conf / 40 || 0.6));
  c.fillStyle = '#d9b27a'; c.strokeStyle = 'rgba(0,0,0,.55)'; c.lineWidth = 1.2;
  c.beginPath(); c.moveTo(x0 + nx / nl * wt, y0 + ny / nl * wt); c.lineTo(x1 + nx / nl * wb, y1 + ny / nl * wb); c.lineTo(x1 - nx / nl * wb, y1 - ny / nl * wb); c.lineTo(x0 - nx / nl * wt, y0 - ny / nl * wt); c.closePath(); c.fill(); c.stroke();
  c.fillStyle = '#5aa0d8'; const tx = x0 + (x1 - x0) * 0.025, ty = y0 + (y1 - y0) * 0.025;     // blue chalked tip
  c.beginPath(); c.arc(x0, y0, wt * 1.05, 0, 7); c.fill();
  c.strokeStyle = 'rgba(0,0,0,.35)'; c.lineWidth = wb * 0.5; c.beginPath(); c.moveTo(x0 + (x1 - x0) * 0.78, y0 + (y1 - y0) * 0.78); c.lineTo(x1, y1); c.stroke();   // dark butt
  c.restore();
}

function drawPrediction(c, pred, s, r) {
  const { main, lo, hi } = pred.res;
  const line = (pts, style, w, dash) => { if (!pts || pts.length < 2) return; c.strokeStyle = style; c.lineWidth = w; c.setLineDash(dash || []); strokeSmooth(c, pts, 0.004); c.setLineDash([]); };
  c.save(); c.lineJoin = 'round'; c.lineCap = 'round';
  const swath = (pts, style) => { c.save(); c.globalAlpha = 0.3; line(pts, style, 2 * r); c.restore(); };       // the path as wide as the ball: where its edges will run
  // uncertainty cone: the cue ball's path up to contact and the first object ball's path, at +/- the aim error
  for (const v of [lo, hi]) {
    if (v.paths[0]) line(v.paths[0].slice(0, v.firstT !== null ? Math.max(2, Math.round(v.firstT * 30) + 1) : 40), 'rgba(255,255,255,.22)', 2);
    if (v.firstContact !== null && v.paths[v.firstContact]) line(v.paths[v.firstContact].slice(0, 45), 'rgba(255,255,255,.2)', 2);
  }
  // other balls knocked about
  for (const id in main.paths) { if (+id === 0 || +id === main.firstContact) continue; line(main.paths[id], 'rgba(255,255,255,.45)', 2, [3, 5]); }
  // object ball and cue ball
  if (main.firstContact !== null) { const col = ballCss(main.firstContact) === 'rgb(20,20,22)' ? '#888' : ballCss(main.firstContact); swath(main.paths[main.firstContact], col); line(main.paths[main.firstContact], col, 2); }
  swath(main.paths[0], '#ffffff'); line(main.paths[0], 'rgba(255,255,255,.9)', 2, [9, 6]);
  // where every ball that moves is predicted to stop
  for (const id in main.paths) {
    const pts = main.paths[id]; if (+id === 0 || pts.length < 3) continue;
    const e = pts[pts.length - 1], [ex, ey] = toTop(e[0], e[1]);
    c.strokeStyle = +id === main.firstContact ? 'rgba(255,255,255,.85)' : 'rgba(255,255,255,.5)'; c.lineWidth = 2; c.setLineDash([3, 3]); c.beginPath(); c.arc(ex, ey, r, 0, 7); c.stroke(); c.setLineDash([]);
    c.fillStyle = 'rgba(255,255,255,.75)'; c.font = `bold ${Math.round(r * 0.9)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(id, ex, ey);
  }
  // ghost ball where the cue ball meets the object ball
  if (main.ghost) { const [gx, gy] = toTop(main.ghost[0], main.ghost[1]); c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(gx, gy, r, 0, 7); c.stroke(); c.fillStyle = 'rgba(255,255,255,.18)'; c.fill(); }
  // pots
  for (const e of main.events) if (e.type === 'pot' && e.id !== 0) {
    const pk = [[0, 0], [tableDims().L / 2, 0], [tableDims().L, 0], [0, tableDims().W], [tableDims().L / 2, tableDims().W], [tableDims().L, tableDims().W]][e.pocket];
    const [px, py] = toTop(pk[0], pk[1]); c.strokeStyle = '#7dffb2'; c.lineWidth = 4; c.beginPath(); c.arc(px, py, 0.1 * s, 0, 7); c.stroke();
  }
  if (main.cueEnd) { const [ex, ey] = toTop(main.cueEnd[0], main.cueEnd[1]); c.strokeStyle = 'rgba(255,255,255,.8)'; c.lineWidth = 2; c.setLineDash([3, 3]); c.beginPath(); c.arc(ex, ey, r, 0, 7); c.stroke(); c.setLineDash([]); }
  else if (main.events.some((e) => e.type === 'pot' && e.id === 0)) { c.fillStyle = '#ff8a80'; c.font = 'bold 22px system-ui'; c.fillText('scratch', MARGIN + 12, MARGIN + 54); }
  c.restore();
  // caption
  const pots = main.events.filter((e) => e.type === 'pot' && e.id !== 0);
  const txt = main.firstContact === null ? 'Aim assist: no ball in the line of aim' : `Aim assist: hits ${main.firstContact}${pots.length ? ` · likely pots ${pots.map((e) => e.id).join(', ')} (${POCKET_NAMES[pots[0].pocket]})` : ' · no pot'}`;
  c.fillStyle = 'rgba(0,0,0,.6)'; c.fillRect(MARGIN + 6, MARGIN + 6, c.measureText(txt).width + 24, 30);
  c.fillStyle = '#e4efe8'; c.font = '600 17px system-ui'; c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillText(txt, MARGIN + 18, MARGIN + 21);
}
export { POCKET_NAMES, drawCueStick, drawPrediction, getPrediction };
