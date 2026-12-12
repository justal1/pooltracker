// Per-table calibration: fit the physics of THIS table from how balls really move, check the table size against the balls themselves,
// remember how each ball in this set looks, and store it all as a named profile.
import { DEFAULT_PHYSICS } from './sim.js';
import { TABLES } from './sim.js';

const median = (a) => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const mad = (a) => { const m = median(a); return median(a.map((x) => Math.abs(x - m))) * 1.4826; };

/** Douglas-Peucker indices (metres of allowed wobble). */
function dp(pts, eps) {
  const n = pts.length, keep = new Set([0, n - 1]), stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let worst = -1, wd = eps;
    const dx = pts[b].x - pts[a].x, dy = pts[b].y - pts[a].y, len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i].x - pts[a].x) * dy - (pts[i].y - pts[a].y) * dx) / len; if (d > wd) { wd = d; worst = i; } }
    if (worst > 0) { keep.add(worst); stack.push([a, worst], [worst, b]); }
  }
  return [...keep].sort((x, y) => x - y);
}

/** Least-squares s(t) = s0 + v0 (t - tc) - d (t - tc)^2 / 2 for distance travelled along a straight leg. Returns v at tc, the decel d, and the rms miss. */
function fitLeg(seg, tc) {
  const ux = seg[seg.length - 1].x - seg[0].x, uy = seg[seg.length - 1].y - seg[0].y, L = Math.hypot(ux, uy) || 1e-9, dx = ux / L, dy = uy / L;
  // normal equations for [1, u, u^2/2] with u = t - tc
  let S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], B = [0, 0, 0];
  const ss = seg.map((p) => (p.x - seg[0].x) * dx + (p.y - seg[0].y) * dy);
  seg.forEach((p, i) => { const u = p.t - tc, f = [1, u, 0.5 * u * u]; for (let r = 0; r < 3; r++) { B[r] += f[r] * ss[i]; for (let c = 0; c < 3; c++) S[r][c] += f[r] * f[c]; } });
  // solve 3x3
  const M = S.map((r, i) => [...r, B[i]]);
  for (let i = 0; i < 3; i++) {
    let piv = i; for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    if (Math.abs(M[piv][i]) < 1e-12) return null; [M[i], M[piv]] = [M[piv], M[i]];
    for (let r = i + 1; r < 3; r++) { const f = M[r][i] / M[i][i]; for (let c = i; c < 4; c++) M[r][c] -= f * M[i][c]; }
  }
  const x = [0, 0, 0]; for (let i = 2; i >= 0; i--) { let v = M[i][3]; for (let c = i + 1; c < 3; c++) v -= M[i][c] * x[c]; x[i] = v / M[i][i]; }
  const [s0, v0, a2] = x; let rss = 0; seg.forEach((p, i) => { const u = p.t - tc, e = ss[i] - (s0 + v0 * u + 0.5 * a2 * u * u); rss += e * e; });
  return { v: v0, d: -a2, rms: Math.sqrt(rss / seg.length), dir: [dx, dy], len: L };
}

/** Watches the tracked balls and estimates this table's rolling deceleration (a + b*v) and cushion restitution E from real motion. */
export class PhysicsFitter {
  constructor(L, W, r) { this.L = L; this.W = W; this.r = r; this.buf = {}; this.decel = []; this.bounce = []; this.legs = 0; }

  observe(tracker, t) {
    for (const tr of tracker.tracks) {
      const b = this.buf[tr.id] || (this.buf[tr.id] = []);
      const live = tr.status === 'active' && !tr.rest && tr.missing === 0;
      if (live) {
        const last = b[b.length - 1];
        if (last && t - last.t > 0.12) { this.flush(tr.id, tracker); }
        (this.buf[tr.id] ||= []).push({ t, x: tr.x, y: tr.y });
      } else if (b.length) this.flush(tr.id, tracker);
    }
  }

  flush(id, tracker) {
    const pts = this.buf[id]; this.buf[id] = [];
    if (!pts || pts.length < 8) return;
    const idx = dp(pts, 0.012), legs = [];
    for (let k = 0; k + 1 < idx.length; k++) {
      // trim a few samples either side of each corner: positions right at an impact are blurred and ambiguous
      const a = idx[k] + (k > 0 ? 2 : 1), b = idx[k + 1] - (k + 2 < idx.length ? 2 : 1), seg = pts.slice(Math.max(0, a), b + 1);
      if (seg.length < 8) { legs.push(null); continue; }
      const tc = (seg[0].t + seg[seg.length - 1].t) / 2, f = fitLeg(seg, tc);
      if (!f || f.len < 0.15 || f.rms > 0.006 || f.v < 0.12) { legs.push(null); continue; }
      legs.push({ f, tc, t0: seg[0].t, t1: seg[seg.length - 1].t, seg });
    }
    for (const L of legs) if (L && L.f.d > -0.1 && L.f.d < 0.5) { this.decel.push([L.f.v, L.f.d]); this.legs++; }
    // bounces: two good legs meeting at a corner next to a cushion, with no other ball close by
    const others = tracker.tracks.filter((q) => q.id !== id && q.status === 'active');
    for (let k = 0; k + 1 < legs.length; k++) {
      const A = legs[k], B = legs[k + 1]; if (!A || !B) continue;
      const c = pts[idx[k + 1]], r = this.r, near = 0.03 + r;
      let n = null;
      if (c.x < near || c.x > this.L - near) n = [1, 0]; else if (c.y < near || c.y > this.W - near) n = [0, 1];
      if (!n || others.some((q) => Math.hypot(q.x - c.x, q.y - c.y) < 0.12)) continue;
      const tcorner = c.t, vA = A.f.v - A.f.d * (tcorner - A.tc), vB = B.f.v - B.f.d * (tcorner - B.tc);   // speeds at the corner time
      const nA = Math.abs(A.f.dir[0] * n[0] + A.f.dir[1] * n[1]) * vA, nB = Math.abs(B.f.dir[0] * n[0] + B.f.dir[1] * n[1]) * vB;
      // the normal component must actually reverse
      const sA = A.f.dir[0] * n[0] + A.f.dir[1] * n[1], sB = B.f.dir[0] * n[0] + B.f.dir[1] * n[1];
      if (sA * sB >= 0 || nA < 0.3 || nB < 0.05) continue;
      const e = nB / nA; if (e > 0.3 && e < 1.0) this.bounce.push(e);
    }
  }

  /** Current estimate. Falls back to the defaults for anything there is not enough data for, and says how sure it is. */
  result(prior = DEFAULT_PHYSICS) {
    const out = { a: prior.a, b: prior.b, E: prior.E, nDecel: this.decel.length, nBounce: this.bounce.length, okDecel: false, okBounce: false, spreadA: null, spreadE: null };
    if (this.decel.length >= 6) {
      const b = prior.b, as = this.decel.map(([v, d]) => d - b * v);
      const m = median(as), s = mad(as); const keep = as.filter((x) => Math.abs(x - m) < 2.5 * Math.max(s, 0.01));
      out.a = Math.max(0.03, Math.min(0.3, median(keep))); out.spreadA = s / Math.sqrt(keep.length); out.okDecel = true;
    }
    if (this.bounce.length >= 3) {
      const m = median(this.bounce), s = mad(this.bounce); const keep = this.bounce.filter((x) => Math.abs(x - m) < 2.5 * Math.max(s, 0.03));
      out.E = Math.max(0.4, Math.min(0.9, median(keep))); out.spreadE = s / Math.sqrt(keep.length); out.okBounce = true;
    }
    return out;
  }
  reset() { this.buf = {}; this.decel = []; this.bounce = []; this.legs = 0; }
}

// --------------------------------------------------------------------------------------------- table size from the balls themselves
/** Balls that touch are 2r apart (57.15 mm ball: 114.3 mm centre to centre). Measure the typical touching distance in the table's own
 *  units; if it is not 114 mm, the chosen table size is wrong, and we can say which one it probably is. Needs a rack or clusters. */
export function scaleCheck(tracks, tableName, r) {
  const act = tracks.filter((t) => t.status === 'active' && t.missing === 0), nn = [];
  for (const a of act) { let best = 1e9; for (const b of act) if (b !== a) best = Math.min(best, Math.hypot(a.x - b.x, a.y - b.y)); if (best < 2.6 * r) nn.push(best); }
  if (nn.length < 8) return { ok: null, note: 'Rack the balls (or leave several touching) so the size can be checked against them.' };
  const ratio = median(nn) / (2 * r), L = TABLES[tableName] ? TABLES[tableName].L : null;
  const trueL = L ? L / ratio : null; let best = null, bd = 1e9;
  if (trueL) for (const k in TABLES) { const d = Math.abs(TABLES[k].L - trueL); if (d < bd) { bd = d; best = k; } }
  const good = Math.abs(ratio - 1) < 0.06;
  return { ok: good, ratio, suggest: best, note: good ? `Balls measure ${(ratio * 100).toFixed(0)}% of true size: the ${tableName} setting looks right.` : `Touching balls measure ${(ratio * 100).toFixed(0)}% of a real ball here, so the table size looks wrong. It looks more like a ${best.replace('ft', ' ft')} table.` };
}

// --------------------------------------------------------------------------------------------- profiles
const KEY = 'pb.tables', ACTIVE = 'pb.table.active';
export const profiles = {
  all() { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { return {}; } },
  get(name) { return this.all()[name] || null; },
  save(name, patch) { const all = this.all(); const cur = all[name] || { name, created: Date.now() }; all[name] = { ...cur, ...patch, name, updated: Date.now() }; try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) { /* storage full or blocked */ } return all[name]; },
  remove(name) { const all = this.all(); delete all[name]; try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) { /* ignore */ } },
  active() { try { return localStorage.getItem(ACTIVE) || ''; } catch (e) { return ''; } },
  setActive(name) { try { localStorage.setItem(ACTIVE, name); } catch (e) { /* ignore */ } },
};

/** Remember how each tracked ball looks (a profile for this ball set under this light). */
export function learnBalls(tracker) {
  const out = {}; for (const tr of tracker.tracks) if (tr.status === 'active' && tr.app && tr.missing === 0) { const a = tr.app; out[tr.id] = { white: +a.white.toFixed(3), dark: +a.dark.toFixed(3), chroma: +a.chroma.toFixed(3), hue: +a.hue.toFixed(1) }; }
  return out;
}
