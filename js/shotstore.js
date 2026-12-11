// Full shot history. Lives in IndexedDB (hundreds of MB available, unlike localStorage's ~5 MB), so it can hold years of play.
// A record is ~300-600 bytes: where every ball started and ended, the thinned path of each moving ball, the events, and what we worked out about the shot.
import { TABLES } from './sim.js';

const mm = (v) => Math.round(v * 1000);
const deg = (r) => r * 180 / Math.PI;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const pocketsOf = (L, W) => [[0, 0], [L / 2, 0], [L, 0], [0, W], [L / 2, W], [L, W]];

/** Work out what the player was trying to do and how it went. Returns null when there was no object ball. */
export function analyse(rec, L, W) {
  const obj = rec.firstContact;
  if (obj == null || obj === 0 || !rec.start || !rec.start[0] || !rec.start[obj]) return null;
  const c0 = rec.start[0], o0 = rec.start[obj], P = pocketsOf(L, W);
  const out = { obj, dist: Math.hypot(o0[0] - c0[0], o0[1] - c0[1]) };
  let pk = rec.potPockets && rec.potPockets[obj] !== undefined ? rec.potPockets[obj] : null;
  const tr = rec.trails && rec.trails[obj];
  let dirAng = null;
  if (tr && tr.length > 1) { const far = tr.find((q) => Math.hypot(q[0] - o0[0], q[1] - o0[1]) >= 0.06) || tr[tr.length - 1]; if (Math.hypot(far[0] - o0[0], far[1] - o0[1]) > 0.02) dirAng = Math.atan2(far[1] - o0[1], far[0] - o0[0]); }
  if (pk == null && dirAng != null) {          // aimed at: the pocket the ball set off towards
    let best = null; P.forEach((p, k) => { const d = Math.abs(wrap(Math.atan2(p[1] - o0[1], p[0] - o0[0]) - dirAng)); if (!best || d < best.d) best = { d, k }; });
    if (best && deg(best.d) < 32) pk = best.k;
  }
  if (pk == null) return out;
  const pp = P[pk], cueLine = Math.atan2(o0[1] - c0[1], o0[0] - c0[0]), idealDir = Math.atan2(pp[1] - o0[1], pp[0] - o0[0]);
  const ideal = wrap(idealDir - cueLine);
  out.pk = pk; out.cut = Math.round(Math.abs(deg(ideal))); out.potDist = Math.hypot(pp[0] - o0[0], pp[1] - o0[1]);
  if (!(rec.pots && rec.pots.includes(obj)) && dirAng != null && out.cut >= 5) {
    const actual = wrap(dirAng - cueLine);
    if (Math.sign(actual) === Math.sign(ideal) || Math.abs(actual) < 0.05) { const e = deg(Math.abs(actual)) - deg(Math.abs(ideal)); out.err = +e.toFixed(1); out.miss = e < 0 ? 'thick' : 'thin'; }
    else { out.err = +(deg(Math.abs(actual)) + deg(Math.abs(ideal))).toFixed(1); out.miss = 'thin'; }
  }
  // where the cue ball was pointed vs where it went
  const ct = rec.trails && rec.trails[0];
  if (rec.aim != null && ct && ct.length > 1) { const far = ct.find((q) => Math.hypot(q[0] - c0[0], q[1] - c0[1]) >= 0.08) || ct[1]; out.aimErr = +deg(wrap(Math.atan2(far[1] - c0[1], far[0] - c0[0]) - rec.aim)).toFixed(1); }
  return out;
}

export const TRICKS = [
  ['bank', 'Bank shots', 'Object ball off 1 cushion into the pocket'],
  ['double', 'Doubles', 'Object ball off 2 cushions into the pocket'],
  ['triple', 'Triples', 'Object ball off 3 or more cushions into the pocket'],
  ['plant', 'Plants', 'Cue ball hits one ball, which knocks another in'],
  ['dplant', 'Double plants', 'A chain of two balls before the one that drops'],
  ['kickpot', 'Kick pots', 'Cue ball hit a cushion before the ball that went down'],
  ['around', 'Around the table', 'A ball touched all four cushions in one shot'],
];

/** Normalise stored compact events ['h',a,b,t] / ['r',id,side+1,t] / ['p',id,pocket,t] to {type,...}. */
export function expandEvents(ev) {
  return (ev || []).map((x) => (x[0] === 'h' ? { type: 'hit', a: x[1], b: x[2], t: x[3] } : x[0] === 'r' ? { type: 'rail', id: x[1], side: x[2] - 1, t: x[3] } : { type: 'pot', id: x[1], pocket: x[2], t: x[3] }));
}

/** Trick-shot tags for one shot, from its event sequence. {tags:{bank:n,...}, maxRails, maxChain, kick, pots:[{id,rails,depth}]} */
export function tricks(events, isBreak = false) {
  const e = events.slice().sort((a, b) => a.t - b.t), hits = e.filter((x) => x.type === 'hit'), rails = e.filter((x) => x.type === 'rail'), pots = e.filter((x) => x.type === 'pot');
  const out = { tags: {}, maxRails: 0, maxChain: 0, kick: false, pots: [] }, add = (k) => { out.tags[k] = (out.tags[k] || 0) + 1; };
  const firstCue = hits.find((h) => h.a === 0 || h.b === 0), tA = firstCue ? firstCue.t : Infinity;
  out.kick = !!firstCue && rails.some((r) => r.id === 0 && r.t < tA);
  const sides = {}; for (const r of rails) if (r.side != null && r.side >= 0) (sides[r.id] ||= new Set()).add(r.side);
  for (const id in sides) if (sides[id].size >= 4) add('around');
  if (isBreak) return out;                                       // break pots are luck: no credit
  const seen = new Set();
  for (const p of pots) {
    if (p.id === 0 || seen.has(p.id)) continue; seen.add(p.id);
    const mine = hits.filter((h) => (h.a === p.id || h.b === p.id) && h.t <= p.t + 0.05), last = mine[mine.length - 1];
    const nr = rails.filter((r) => r.id === p.id && r.t > (last ? last.t : -1) && r.t < p.t).length;
    // follow the chain of contacts back to the cue ball
    let depth = 0, X = p.id, T = p.t + 0.05, ok = false;
    for (let guard = 0; guard < 5; guard++) {
      const cand = hits.filter((h) => (h.a === X || h.b === X) && h.t <= T);
      const h = cand[cand.length - 1]; if (!h) break;
      const Y = h.a === X ? h.b : h.a;
      if (Y === 0) { ok = true; break; }
      depth++; X = Y; T = h.t - 0.02;
    }
    if (!ok) depth = 0;
    if (nr === 1) add('bank'); else if (nr === 2) add('double'); else if (nr >= 3) add('triple');
    if (ok && depth === 1) add('plant'); else if (ok && depth >= 2) add('dplant');
    if (out.kick) add('kickpot');
    out.maxRails = Math.max(out.maxRails, nr); out.maxChain = Math.max(out.maxChain, ok ? depth : 0); out.pots.push({ id: p.id, rails: nr, depth: ok ? depth : 0 });
  }
  return out;
}

/** Compact record for storage (millimetres, integers). */
export function toRecord(e, L, W) {
  const rec = e.rec, res = e.res, an = analyse(rec, L, W) || {};
  const pos = (o) => { const r = []; for (const id in o) if (o[id]) r.push(+id, mm(o[id][0]), mm(o[id][1])); return r; };
  const trails = {}; for (const id in (rec.trails || {})) { const f = []; for (const q of rec.trails[id]) f.push(mm(q[0]), mm(q[1])); trails[id] = f; }
  const ev = (rec.events || []).map((x) => (x.type === 'hit' ? ['h', x.a, x.b, Math.round(x.t * 100) / 100] : x.type === 'rail' ? ['r', x.id, (x.side ?? -1) + 1, Math.round(x.t * 100) / 100] : ['p', x.id, x.pocket, Math.round(x.t * 100) / 100]));
  return {
    t: Date.now(), p: e.name, o: e.opp || null, m: e.mode, g: e.gid || null, tb: e.table, vs: e.vs || 1, run: e.run || 0,
    brk: rec.isBreak ? 1 : 0, fc: rec.firstContact == null ? null : rec.firstContact, pots: rec.pots.filter((i) => i !== 0), scr: rec.pots.includes(0) ? 1 : 0, foul: res.foul ? 1 : 0, why: res.foul ? res.reasons || [] : [],
    sp: +(rec.maxSpeed || 0).toFixed(2), dur: +(rec.duration || 0).toFixed(1), rail: rec.railAfterContact ? 1 : 0,
    start: pos(rec.start || {}), end: pos(rec.end || {}), trails, ev, aim: rec.aim != null ? Math.round(deg(rec.aim) * 10) : null,
    obj: an.obj ?? null, pk: an.pk ?? null, cut: an.cut ?? null, d: an.dist != null ? mm(an.dist) : null, pd: an.potDist != null ? mm(an.potDist) : null, miss: an.miss || null, err: an.err ?? null, aimErr: an.aimErr ?? null,
    potted: an.obj != null && rec.pots.includes(an.obj) ? 1 : 0,
    tk: (() => { const t = tricks(rec.events || [], rec.isBreak); return Object.keys(t.tags).length ? t.tags : null; })(),
  };
}
export const startMap = (r) => { const m = {}; for (let i = 0; i < r.start.length; i += 3) m[r.start[i]] = [r.start[i + 1] / 1000, r.start[i + 2] / 1000]; return m; };
export const endMap = (r) => { const m = {}; for (let i = 0; i < r.end.length; i += 3) m[r.end[i]] = [r.end[i + 1] / 1000, r.end[i + 2] / 1000]; return m; };
export const tableOf = (tb) => TABLES[tb] || TABLES['9ft'];

// ---------------------------------------------------------------------------------------------------- storage
export class ShotStore {
  constructor(dbName = 'pooltracker-shots') { this.dbName = dbName; this.mem = []; this.nextId = 1; this.db = null; this.ready = this._open(); }
  _open() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') { this.persistent = false; return resolve(null); }
      let req; try { req = indexedDB.open(this.dbName, 1); } catch (e) { this.persistent = false; return resolve(null); }
      req.onupgradeneeded = () => { const s = req.result.createObjectStore('shots', { keyPath: 'id', autoIncrement: true }); s.createIndex('p', 'p'); s.createIndex('t', 't'); };
      req.onsuccess = () => { this.db = req.result; this.persistent = true; resolve(this.db); };
      req.onerror = req.onblocked = () => { this.persistent = false; resolve(null); };
    });
  }
  async _tx(mode, fn) { await this.ready; if (!this.db) return null; return new Promise((resolve, reject) => { const tx = this.db.transaction('shots', mode), st = tx.objectStore('shots'); let out; try { out = fn(st); } catch (e) { reject(e); return; } tx.oncomplete = () => resolve(out && 'result' in out ? out.result : out); tx.onerror = tx.onabort = () => reject(tx.error); }); }
  async add(r) { await this.ready; if (!this.db) { r.id = this.nextId++; this.mem.push(r); return r.id; } return this._tx('readwrite', (s) => { s.add(r); }); }
  /** All records, optionally for one player, oldest first. */
  async all(player = null) {
    await this.ready; if (!this.db) return this.mem.filter((r) => !player || r.p === player);
    return new Promise((resolve, reject) => { const out = []; const src = this.db.transaction('shots').objectStore('shots'); const req = (player ? src.index('p').openCursor(IDBKeyRange.only(player)) : src.openCursor()); req.onsuccess = () => { const c = req.result; if (c) { out.push(c.value); c.continue(); } else resolve(out.sort((a, b) => a.t - b.t)); }; req.onerror = () => reject(req.error); });
  }
  async count(player = null) { await this.ready; if (!this.db) return this.mem.filter((r) => !player || r.p === player).length; return new Promise((resolve) => { const s = this.db.transaction('shots').objectStore('shots'); const r = player ? s.index('p').count(IDBKeyRange.only(player)) : s.count(); r.onsuccess = () => resolve(r.result); }); }
  async _rewrite(pred, fn) { const rows = await this.all(); await this.ready; if (!this.db) { for (const r of rows) if (pred(r)) fn(r); this.mem = this.mem.filter((r) => !r._del); return; } await this._tx('readwrite', (s) => { for (const r of rows) if (pred(r)) { const o = fn(r); if (o === null) s.delete(r.id); else s.put(r); } }); }
  async removePlayer(name) { if (!this.db) { this.mem = this.mem.filter((r) => r.p !== name && r.o !== name); return; } await this._rewrite((r) => r.p === name || r.o === name, () => null); }
  async rename(a, b) { await this._rewrite((r) => r.p === a || r.o === a, (r) => { if (r.p === a) r.p = b; if (r.o === a) r.o = b; return r; }); }
  async clear() { await this.ready; this.mem = []; if (this.db) await this._tx('readwrite', (s) => { s.clear(); }); }
  async importAll(rows) {
    const have = new Set((await this.all()).map((r) => `${r.t}:${r.p}:${r.sp}`)); let n = 0;
    for (const r of rows) { const k = `${r.t}:${r.p}:${r.sp}`; if (have.has(k)) continue; const c = { ...r }; delete c.id; await this.add(c); n++; }
    return n;
  }
}

// ---------------------------------------------------------------------------------------------------- export
export function toCSV(rows) {
  const cols = ['t', 'p', 'o', 'm', 'tb', 'brk', 'vs', 'run', 'fc', 'obj', 'pk', 'cut', 'd', 'pd', 'sp', 'potted', 'miss', 'err', 'aimErr', 'foul', 'scr', 'dur'];
  const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : v);
  const hdr = ['time', 'player', 'opponent', 'mode', 'table', 'break', 'shot_in_visit', 'run', 'first_contact', 'object_ball', 'pocket', 'cut_deg', 'cue_to_object_mm', 'object_to_pocket_mm', 'speed_ms', 'object_potted', 'miss', 'miss_err_deg', 'aim_err_deg', 'foul', 'scratch', 'duration_s', 'pots', 'cue_start_x_mm', 'cue_start_y_mm', 'cue_end_x_mm', 'cue_end_y_mm'];
  const lines = [hdr.join(',')];
  for (const r of rows) {
    const s = startMap(r), e = endMap(r), c0 = s[0], c1 = e[0];
    lines.push([...cols.map((k) => (k === 't' ? new Date(r.t).toISOString() : esc(r[k]))), esc(r.pots.join(' ')), c0 ? Math.round(c0[0] * 1000) : '', c0 ? Math.round(c0[1] * 1000) : '', c1 ? Math.round(c1[0] * 1000) : '', c1 ? Math.round(c1[1] * 1000) : ''].join(','));
  }
  return lines.join('\n');
}
