// Settled-table audit. Between shots, when every ball has stopped and nothing is reaching over the table, take a consensus of
// several frames and reconcile what we believe against what is plainly there: a "ball" sitting on bare cloth is a phantom, a ball
// that moved while unseen is put where it is, and two balls that are clearly the wrong way round are swapped back.
import { trackSim } from './tracker.js';

const SETTLE = 0.6, FRAMES = 10;

export class TableAudit {
  constructor() { this.reset(); this.runs = 0; this.actions = []; }
  reset() { this.win = []; this.bare = {}; this.calmSince = null; this.done = false; }

  update(pipe, dets, t) {
    const T = pipe.tracker, v = pipe.vision, R = T.r;
    const busy = !!T.shot || T.tracks.some((tr) => tr.status === 'active' && !tr.rest) || dets.some((d) => d.hand);
    if (busy || !pipe.started) { this.reset(); return []; }
    if (this.calmSince == null) this.calmSince = t;
    if (this.done || t - this.calmSince < SETTLE) return [];
    // something other than balls on the cloth (an arm, a cue lying across it)? then wait: it hides balls and fakes others
    if (this.unexplained(v, dets) > 2.0) { this.win = []; this.bare = {}; return []; }
    this.win.push(dets.map((d) => ({ x: d.x, y: d.y, feat: d.feat, scores: d.scores })));
    for (const tr of T.tracks) if (tr.status === 'active') { const bare = v.fgAt(tr.x, tr.y, 0.8 * R) < 0.12 && v.presentAt(tr.x, tr.y, 0.8 * R) < 0.12; this.bare[tr.id] = (this.bare[tr.id] || 0) + (bare ? 1 : 0); }
    if (this.win.length < FRAMES) return [];
    this.done = true; this.runs++;
    return this.reconcile(T, t, R);
  }

  /** Foreground area on the playing surface not accounted for by the balls (an arm or cue leaning in), in ball areas. */
  unexplained(v, dets) {
    const { ww, wh, fg2, s, r, L, W } = v, ball = Math.PI * r * r, m = 0.02 * s, x1 = L * s - m, y1 = W * s - m; let n = 0;
    for (let j = Math.ceil(m); j < y1; j += 2) for (let i = Math.ceil(m); i < x1; i += 2) if (fg2[j * ww + i]) n++;
    return Math.max(0, n * 4 - dets.length * 1.45 * ball) / ball;
  }

  consensus(R) {
    const w = this.win, out = [], first = w[w.length - 1];
    for (const d of first) {
      const pts = [d]; let ok = true;
      for (const f of w) { if (f === first) continue; const m = f.filter((q) => Math.hypot(q.x - d.x, q.y - d.y) < 0.6 * R).sort((a, b) => Math.hypot(a.x - d.x, a.y - d.y) - Math.hypot(b.x - d.x, b.y - d.y))[0]; if (m) pts.push(m); }
      if (pts.length < 0.7 * w.length) ok = false;
      if (ok) out.push({ x: pts.reduce((a, q) => a + q.x, 0) / pts.length, y: pts.reduce((a, q) => a + q.y, 0) / pts.length, feat: d.feat, scores: d.scores });
    }
    return out;
  }

  reconcile(T, t, R) {
    const cons = this.consensus(R), tracks = T.tracks.filter((tr) => tr.status === 'active'), events = [];
    // one-to-one nearest matching between tracks and consensus balls
    const pairs = []; for (const tr of tracks) for (let k = 0; k < cons.length; k++) { const d = Math.hypot(tr.x - cons[k].x, tr.y - cons[k].y); if (d < 0.9 * R) pairs.push([d, tr, k]); }
    pairs.sort((a, b) => a[0] - b[0]);
    const mt = new Map(), mc = new Map();
    for (const [, tr, k] of pairs) if (!mt.has(tr) && !mc.has(k)) { mt.set(tr, k); mc.set(k, tr); }
    const unsupported = tracks.filter((tr) => !mt.has(tr)), spare = cons.map((c, k) => k).filter((k) => !mc.has(k));
    // 1. a ball we show that is not there: move it to a spare ball that looks like it, else take it off if its spot is plainly bare cloth
    for (const tr of unsupported) {
      const bareFrac = (this.bare[tr.id] || 0) / this.win.length;
      let bk = -1, bs = 0.3; for (const k of spare) { const sc = trackSim(tr, cons[k]); if (sc > bs) { bs = sc; bk = k; } }
      if (bk >= 0 && (bareFrac >= 0.9 || tr.missing > 3)) { const c = cons[bk], from = [tr.x, tr.y]; T.auditMove(tr.id, c, t); spare.splice(spare.indexOf(bk), 1); events.push({ type: 'audit', kind: 'move', id: tr.id, t, from, to: [c.x, c.y] }); continue; }
      if (bareFrac >= 0.9) { T.auditRemove(tr.id); events.push({ type: 'audit', kind: 'remove', id: tr.id, t }); }
    }
    // 2. identities that are plainly crossed over: each looks far more like the other's spot than its own
    const sup = [...mt.entries()].filter(([tr]) => tr.status === 'active');
    for (let a = 0; a < sup.length; a++) for (let b = a + 1; b < sup.length; b++) {
      const [ta, ka] = sup[a], [tb, kb] = sup[b], ca = cons[ka], cb = cons[kb];
      if (ta.status !== 'active' || tb.status !== 'active') continue;
      const aa = trackSim(ta, ca), bb = trackSim(tb, cb), ab = trackSim(ta, cb), ba = trackSim(tb, ca);
      if (ab > 0.45 && ba > 0.45 && aa < 0.2 && bb < 0.2) { T.auditSwap(ta.id, tb.id, cb, ca); events.push({ type: 'audit', kind: 'swap', a: ta.id, b: tb.id, t }); }
    }
    for (const e of events) this.actions.push(e);
    return events;
  }
}
