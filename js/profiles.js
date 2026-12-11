// Player profiles and history, stored in the browser (localStorage). Nothing leaves the device.
// Everything is derived from two logs (every shot, every game) so any statistic can be recomputed later.
const KEY = 'pooltracker.profiles.v1';
import { tricks } from './shotstore.js';
import { evaluate, badgeIds, badgeTitle } from './badges.js';
const MAX_SHOTS = 6000, MAX_GAMES = 500, MAX_DRILLS = 600;
export const bandOf = (sp) => (sp < 1.5 ? 'soft' : sp < 3 ? 'medium' : 'hard');
export const BANDS = [['soft', 'Soft (< 1.5 m/s)'], ['medium', 'Medium (1.5–3 m/s)'], ['hard', 'Hard (3 m/s +)']];
const normWhy = (w) => String(w).replace(/\s*\(.*?\)/g, '').replace(/\d+/g, '').replace(/\s+/g, ' ').trim() || 'Foul';
const day = (t) => { const d = new Date(t); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };


// ---------------------------------------------------------------------------------------------------- lifetime counters
// The shot log is capped so it fits in browser storage; these never expire, so badges survive thousands of hours of play.
const blankLife = () => ({ tk: {}, maxRails: 0, maxChain: 0, shots: 0, potShots: 0, balls: 0, fouls: 0, scratches: 0, visits: 0, maxRun: 0, run3: 0, run5: 0, run7: 0, run8: 0, hardMade: 0, medMade: 0, softMade: 0, fastest: 0,
  breaks: 0, breakPots: 0, breakPotShots: 0, maxBreak: 0, potCur: 0, potBest: 0, cleanCur: 0, cleanBest: 0, noScrCur: 0, noScrBest: 0, byBall: {},
  secs: 0, sessions: 0, sessSecs: 0, longestSession: 0, lastT: 0, firstT: 0, days: [], night: 0, early: 0, weekend: 0, evening: 0,
  games: 0, wins: 0, losses: 0, winCur: 0, winBest: 0, cleanWins: 0, cleanGames: 0, eightWins: 0, quickestWin: 0, longestGame: 0, opp: {}, tables: {}, tablesWon: {},
  pShots: 0, pBalls: 0, pCur: 0, pBest: 0, pClears: 0, pDays: [],
  dN: 0, dMade: 0, dCur: 0, dBest: 0, dZoneN: 0, dZoneMade: 0, dBoth: 0, dHardMade: 0, dLongMade: 0 });
const MAXK = new Set(['maxRun', 'maxBreak', 'potBest', 'cleanBest', 'noScrBest', 'longestSession', 'fastest', 'winBest', 'longestGame', 'pBest', 'dBest', 'lastT']);
const addDay = (arr, d) => { if (!arr.length || arr[arr.length - 1] < d) arr.push(d); else if (!arr.includes(d)) { arr.push(d); arr.sort((a, b) => a - b); } };

function tick(L, t, practice) {                // table time, sessions and habits from a shot timestamp
  const gap = L.lastT ? t - L.lastT : Infinity;
  L.secs += gap < 10 * 60e3 ? gap / 1000 : 30;
  if (gap > 45 * 60e3) { L.sessions++; L.sessSecs = 0; } else L.sessSecs += gap / 1000;
  L.longestSession = Math.max(L.longestSession, L.sessSecs);
  if (!L.firstT) L.firstT = t; L.lastT = Math.max(L.lastT, t);
  const d = new Date(t), h = d.getHours(), wd = d.getDay(), dk = day(t);
  addDay(L.days, dk); if (practice) addDay(L.pDays, dk);
  if (h < 5) L.night++; else if (h < 8) L.early++; else if (h >= 18) L.evening++;
  if (wd === 0 || wd === 6) L.weekend++;
}
function applyShot(L, s) {
  tick(L, s.t, s.m === 'p');
  if (s.m === 'p') {
    L.pShots++; L.pBalls += s.pots;
    if (s.pots > 0 && !s.scr) { L.pCur++; L.pBest = Math.max(L.pBest, L.pCur); } else L.pCur = 0;
    if (s.clr) L.pClears++;
    return;
  }
  if (s.man) { L.fouls++; L.cleanCur = 0; return; }
  L.shots++; if (s.vs === 1) L.visits++;
  L.balls += s.pots; for (const id of s.ids || []) L.byBall[id] = (L.byBall[id] || 0) + 1;
  if (s.pots > 0) { L.potShots++; L.potCur++; L.potBest = Math.max(L.potBest, L.potCur); L.maxRun = Math.max(L.maxRun, s.run); if (s.run === 3) L.run3++; if (s.run === 5) L.run5++; if (s.run === 7) L.run7++; if (s.run === 8) L.run8++; } else L.potCur = 0;
  if (s.pots > 0 && !s.brk) { const b = bandOf(s.sp); if (b === 'hard') L.hardMade += s.pots; else if (b === 'medium') L.medMade += s.pots; else L.softMade += s.pots; }
  if (s.foul) { L.fouls++; L.cleanCur = 0; } else { L.cleanCur++; L.cleanBest = Math.max(L.cleanBest, L.cleanCur); }
  if (s.tk) { L.tk ||= {}; for (const k in s.tk) L.tk[k] = (L.tk[k] || 0) + s.tk[k]; L.maxRails = Math.max(L.maxRails || 0, s.mr || 0); L.maxChain = Math.max(L.maxChain || 0, s.mc || 0); }
  if (s.scr) { L.scratches++; L.noScrCur = 0; } else { L.noScrCur++; L.noScrBest = Math.max(L.noScrBest, L.noScrCur); }
  if (s.brk) { L.breaks++; L.breakPots += s.pots; if (s.pots > 0) L.breakPotShots++; L.maxBreak = Math.max(L.maxBreak, s.pots); }
  L.fastest = Math.max(L.fastest, s.sp || 0);
}
function applyGame(L, g, name) {
  if (!g.winner) return;                       // abandoned games count toward shots, not toward results
  const opp = g.a === name ? g.b : g.a, per = (g.per && g.per[name]) || {}, won = g.winner === name;
  L.games++; L.tables[g.tb] = (L.tables[g.tb] || 0) + 1; const o = (L.opp[opp] ||= { p: 0, w: 0 }); o.p++;
  L.longestGame = Math.max(L.longestGame, g.shots || 0);
  if (!per.fouls) L.cleanGames++;
  if (won) {
    L.wins++; o.w++; L.winCur++; L.winBest = Math.max(L.winBest, L.winCur); L.tablesWon[g.tb] = (L.tablesWon[g.tb] || 0) + 1;
    if (!per.fouls) L.cleanWins++; if (/pots the 8/i.test(g.how || '')) L.eightWins++;
    if (per.shots) L.quickestWin = L.quickestWin ? Math.min(L.quickestWin, per.shots) : per.shots;
  } else { L.losses++; L.winCur = 0; }
}
function applyDrill(L, d) {
  L.dN++; if (d.potted) L.dMade++;
  if (d.potted && d.zone !== 0) { L.dCur++; L.dBest = Math.max(L.dBest, L.dCur); } else L.dCur = 0;
  if (d.zone !== null && d.zone !== undefined) { L.dZoneN++; if (d.zone) L.dZoneMade++; }
  if (d.potted && d.zone === 1) L.dBoth++;
  if (d.potted && d.cut >= 45) L.dHardMade++;
  if (d.potted && d.d >= 2) L.dLongMade++;
}
function mergeLife(a, b) {
  const o = JSON.parse(JSON.stringify(a));
  for (const k of Object.keys(b)) {
    const x = o[k], y = b[k];
    if (Array.isArray(y)) o[k] = [...new Set([...(x || []), ...y])].sort((p, q) => p - q);
    else if (y && typeof y === 'object') { o[k] = x || {}; for (const [kk, v] of Object.entries(y)) o[k][kk] = typeof v === 'object' ? { p: ((o[k][kk] || {}).p || 0) + v.p, w: ((o[k][kk] || {}).w || 0) + v.w } : (o[k][kk] || 0) + v; }
    else if (k === 'firstT') o[k] = x && y ? Math.min(x, y) : x || y;
    else if (k === 'quickestWin') o[k] = x && y ? Math.min(x, y) : x || y;
    else if (MAXK.has(k)) o[k] = Math.max(x || 0, y || 0);
    else if (/Cur$/.test(k)) o[k] = x || 0;
    else o[k] = (x || 0) + (y || 0);
  }
  return o;
}

export class Profiles {
  constructor(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
    this.storage = storage; this.data = { version: 2, players: {}, games: [], shots: [] }; this.rev = 0; this._c = new Map();
    try { const raw = storage && storage.getItem(KEY); if (raw) this.data = JSON.parse(raw); } catch (e) { /* corrupt: start fresh */ }
    const d = this.data; d.version = 2; d.players = d.players || {}; d.games = d.games || []; d.shots = d.shots || [];
    for (const g of d.games) if (!g.id) g.id = 'g' + g.t;
  }
  save() { this.rev++; this._c.clear(); try { this.storage && this.storage.setItem(KEY, JSON.stringify(this.data)); } catch (e) { /* quota / private mode */ } }
  names() { return Object.keys(this.data.players).sort((a, b) => a.localeCompare(b)); }
  ensure(name) { name = (name || '').trim(); if (!name) return null; return this.data.players[name] || (this.data.players[name] = { created: Date.now(), drills: [] }); }

  // ----------------------------------------------------------------------------------------------- recording
  /** e: {name, opp, mode 'm'|'p', gid, table, rec, res, vs, run}. vs = shot number within this visit, run = balls potted in the visit so far. */
  recordShot(e) {
    if (!this.ensure(e.name)) return;
    const rec = e.rec, res = e.res, pots = rec.pots.filter((i) => i !== 0);
    const entry = { t: Date.now(), p: e.name, o: e.opp || null, m: e.mode, g: e.gid || null, tb: e.table, pots: pots.length, ids: pots, foul: res.foul ? 1 : 0, why: res.foul ? (res.reasons || []).map(normWhy) : [], scr: rec.pots.includes(0) ? 1 : 0,
      brk: rec.isBreak ? 1 : 0, sp: +(rec.maxSpeed || 0).toFixed(2), dur: +(rec.duration || 0).toFixed(1), fc: rec.firstContact == null ? null : rec.firstContact, vs: e.vs || 1, run: e.run || 0, man: rec.manual ? 1 : 0, clr: e.mode === 'p' && res.gameOver ? 1 : 0 };
    { const tk = tricks(rec.events || [], rec.isBreak); if (Object.keys(tk.tags).length) { entry.tk = tk.tags; entry.mr = tk.maxRails; entry.mc = tk.maxChain; } }
    this.life(e.name); applyShot(this.data.players[e.name].life, entry);
    this.data.shots.push(entry);
    if (this.data.shots.length > MAX_SHOTS) this.data.shots.splice(0, this.data.shots.length - MAX_SHOTS);
    this.save(); return this.newBadges(e.name);
  }
  /** g: {id, t, dur, table, names:[a,b], winner:name|null, how, shots, per:{name:{shots,pots,fouls,scratches,run,breakPots}}} */
  recordGame(g) {
    for (const n of g.names) this.ensure(n);
    this.data.games.push({ id: g.id, t: g.t, dur: g.dur, tb: g.table, a: g.names[0], b: g.names[1], winner: g.winner || null, how: g.how || '', shots: g.shots, per: g.per });
    if (this.data.games.length > MAX_GAMES) this.data.games.splice(0, this.data.games.length - MAX_GAMES);
    const rec = this.data.games[this.data.games.length - 1], out = [];
    for (const n of g.names) { applyGame(this.life(n), rec, n); }
    this.save(); for (const n of g.names) out.push(...this.newBadges(n)); return out;
  }
  recordDrill(name, a) {
    const p = this.ensure(name); if (!p || !a) return;
    (p.drills ||= []).push({ cut: a.cut, d: +(a.cueDist + a.potDist).toFixed(2), potted: a.potted ? 1 : 0, zone: a.inZone === null ? null : a.inZone ? 1 : 0, t: a.t });
    if (p.drills.length > MAX_DRILLS) p.drills.splice(0, p.drills.length - MAX_DRILLS);
    applyDrill(this.life(name), p.drills[p.drills.length - 1]);
    this.save(); return this.newBadges(name);
  }
  /** Lifetime counters for a player, rebuilt from the logs the first time (older saves had none). */
  life(name) {
    const p = this.ensure(name); if (!p) return null;
    if (!p.life) {
      const L = p.life = blankLife();
      for (const s of this.data.shots.filter((x) => x.p === name).sort((a, b) => a.t - b.t)) applyShot(L, s);
      for (const g of this.data.games.filter((x) => x.a === name || x.b === name).sort((a, b) => a.t - b.t)) applyGame(L, g, name);
      for (const d of p.drills || []) applyDrill(L, d);
    }
    return p.life;
  }
  /** Badge tiers earned since we last looked. The first look just records what is already earned, so nobody gets a flood. */
  newBadges(name) {
    const p = this.ensure(name); if (!p) return [];
    const ids = badgeIds(evaluate(this.life(name)));
    if (!p.earned) { p.earned = Object.fromEntries(ids.map((i) => [i, Date.now()])); return []; }
    const fresh = ids.filter((i) => !p.earned[i]); for (const i of fresh) p.earned[i] = Date.now();
    return fresh.map((id) => ({ name, id, title: badgeTitle(id) }));
  }
  badgeStatus(name) { this.life(name); return evaluate(this.life(name)); }
  earnedAt(name) { return (this.data.players[name] && this.data.players[name].earned) || {}; }
  /** Pot % by cut angle and by total distance, all time. */
  drillBuckets(name) {
    const ds = (this.data.players[name] && this.data.players[name].drills) || [];
    const mk = (defs, key) => defs.map(([label, lo, hi]) => { const g = ds.filter((x) => x[key] >= lo && x[key] < hi); return { label, n: g.length, made: g.filter((x) => x.potted).length }; });
    const zs = ds.filter((x) => x.zone !== null);
    return { n: ds.length, zoneN: zs.length, zoneMade: zs.filter((x) => x.zone).length, recent: ds.slice(-20).map((x) => x.potted),
      cut: mk([['Straight (0–15°)', 0, 15], ['Easy cut (15–30°)', 15, 30], ['Medium cut (30–45°)', 30, 45], ['Hard cut (45°+)', 45, 181]], 'cut'), dist: mk([['Short (< 1 m)', 0, 1], ['Medium (1–2 m)', 1, 2], ['Long (2 m+)', 2, 99]], 'd') };
  }

  // ----------------------------------------------------------------------------------------------- management
  rename(oldN, newN) {
    newN = (newN || '').trim(); if (!newN || newN === oldN || !this.data.players[oldN]) return false;
    const d = this.data, o = d.players[oldN], t = d.players[newN];
    if (t) { if (o.life || t.life) { t.life = mergeLife(this.life(newN), this.life(oldN)); t.earned = { ...(o.earned || {}), ...(t.earned || {}) }; } t.drills = [...(t.drills || []), ...(o.drills || [])].sort((a, b) => a.t - b.t); t.created = Math.min(t.created || Date.now(), o.created || Date.now()); } else d.players[newN] = o;
    delete d.players[oldN];
    for (const s of d.shots) { if (s.p === oldN) s.p = newN; if (s.o === oldN) s.o = newN; }
    for (const g of d.games) { if (g.a === oldN) g.a = newN; if (g.b === oldN) g.b = newN; if (g.winner === oldN) g.winner = newN; if (g.per && g.per[oldN]) { g.per[newN] = g.per[newN] ? mergePer(g.per[newN], g.per[oldN]) : g.per[oldN]; delete g.per[oldN]; } }
    this.save(); return true;
  }
  remove(name) {
    const d = this.data; delete d.players[name];
    d.shots = d.shots.filter((s) => s.p !== name && s.o !== name); d.games = d.games.filter((g) => g.a !== name && g.b !== name);
    this.save();
  }
  clear() { this.data = { version: 2, players: {}, games: [], shots: [] }; this.save(); }
  exportJSON() { return JSON.stringify({ app: 'pooltracker', ...this.data }, null, 1); }
  importJSON(text) {
    const d = JSON.parse(text); if (!d || typeof d.players !== 'object') throw new Error('not a pooltracker profile file');
    let added = 0, kept = 0;
    for (const [n, p] of Object.entries(d.players)) { const had = !!this.data.players[n]; const m = this.ensure(n); if (!had && p.life) { m.life = p.life; m.earned = p.earned; added++; } else if (had) kept++; m.drills = dedupe([...(m.drills || []), ...(p.drills || [])], (x) => x.t + ':' + x.cut).sort((a, b) => a.t - b.t).slice(-MAX_DRILLS); m.created = Math.min(m.created || Date.now(), p.created || Date.now()); }
    this.data.games = dedupe([...this.data.games, ...(d.games || [])].map((g) => ({ ...g, id: g.id || 'g' + g.t })), (g) => g.id).sort((a, b) => a.t - b.t).slice(-MAX_GAMES);
    this.data.shots = dedupe([...this.data.shots, ...(d.shots || [])], (s) => `${s.t}:${s.p}:${s.sp}:${s.pots}:${s.vs}`).sort((a, b) => a.t - b.t).slice(-MAX_SHOTS);
    this.save(); return { added, kept };
  }

  // ----------------------------------------------------------------------------------------------- analysis
  allSummaries() { return this.names().map((n) => this.stats(n)); }

  stats(name) {
    const key = name + '@' + this.rev; if (this._c.has(key)) return this._c.get(key);
    const st = compute(this.data, name); this._c.set(key, st); return st;
  }
  headToHead(a, b) { const h = this.stats(a).h2h.find((x) => x.opp === b); return h ? [h.won, h.lost] : [0, 0]; }
}

const mergePer = (a, b) => { const o = { ...a }; for (const k of Object.keys(b)) o[k] = k === 'run' ? Math.max(a[k] || 0, b[k]) : (a[k] || 0) + b[k]; return o; };
function dedupe(arr, keyFn) { const seen = new Set(), out = []; for (const x of arr) { const k = keyFn(x); if (!seen.has(k)) { seen.add(k); out.push(x); } } return out; }
const ratio = (a, b) => (b ? a / b : null);

function compute(data, name) {
  const me = data.players[name]; if (!me) return null;
  const sh = data.shots.filter((s) => s.p === name);
  const M = sh.filter((s) => s.m === 'm' && !s.man), P = sh.filter((s) => s.m === 'p');
  const manualFouls = sh.filter((s) => s.m === 'm' && s.man);
  const games = data.games.filter((g) => g.a === name || g.b === name).sort((a, b) => a.t - b.t);
  const fin = games.filter((g) => g.winner);
  const out = { name, created: me.created, lastPlayed: sh.length ? sh[sh.length - 1].t : null };

  // --- results and streaks
  const res = fin.map((g) => (g.winner === name ? 'W' : 'L'));
  let cur = 0, curType = null, bestW = 0, run = 0;
  for (const r of res) { if (r === curType) cur++; else { curType = r; cur = 1; } if (r === 'W') { run = curType === 'W' ? cur : 0; bestW = Math.max(bestW, run); } }
  out.games = games.length; out.finished = fin.length; out.wins = res.filter((r) => r === 'W').length; out.losses = fin.length - out.wins; out.unfinished = games.length - fin.length;
  out.winPct = ratio(out.wins, fin.length); out.streak = fin.length ? { type: curType, n: cur } : null; out.bestWinStreak = bestW; out.form = res.slice(-10);
  out.gameList = games.slice().reverse().map((g) => { const opp = g.a === name ? g.b : g.a, mine = (g.per && g.per[name]) || {}, theirs = (g.per && g.per[opp]) || {}; return { t: g.t, opp, result: g.winner ? (g.winner === name ? 'W' : 'L') : '–', table: g.tb, shots: g.shots, dur: g.dur, pots: mine.pots || 0, oppPots: theirs.pots || 0, fouls: mine.fouls || 0, how: g.how }; });

  // --- shooting
  const potShots = M.filter((s) => s.pots > 0), visits = M.filter((s) => s.vs === 1).length;
  out.shots = M.length; out.potShots = potShots.length; out.balls = M.reduce((a, s) => a + s.pots, 0); out.potPct = ratio(potShots.length, M.length);
  out.visits = visits; out.ballsPerVisit = ratio(out.balls, visits); out.longestRun = M.reduce((a, s) => Math.max(a, s.run), 0);
  const openers = M.filter((s) => s.vs === 1 && !s.brk); out.openerPct = ratio(openers.filter((s) => s.pots > 0).length, openers.length);
  out.runs = [2, 3, 4, 5].map((n) => [n, M.filter((s) => s.run === n && s.pots > 0).length]);
  out.bands = BANDS.map(([k, label]) => { const g = M.filter((s) => bandOf(s.sp) === k && !s.brk); return { k, label, n: g.length, made: g.filter((s) => s.pots > 0).length, fouls: g.filter((s) => s.foul).length }; });
  out.avgSpeed = ratio(M.reduce((a, s) => a + s.sp, 0), M.length); out.fastest = M.reduce((a, s) => Math.max(a, s.sp), 0);
  out.avgShotTime = ratio(M.reduce((a, s) => a + s.dur, 0), M.length);
  const br = M.filter((s) => s.brk); out.breaks = br.length; out.breakPots = ratio(br.reduce((a, s) => a + s.pots, 0), br.length); out.breakPotPct = ratio(br.filter((s) => s.pots > 0).length, br.length); out.breakFouls = br.filter((s) => s.foul).length;

  // --- discipline
  const fouls = M.filter((s) => s.foul).length + manualFouls.length;
  out.fouls = fouls; out.foulPct = ratio(fouls, M.length + manualFouls.length); out.scratches = M.filter((s) => s.scr).length; out.scratchPct = ratio(out.scratches, M.length); out.handFouls = manualFouls.length;
  const why = {}; for (const s of M) for (const w of s.why) why[w] = (why[w] || 0) + 1; if (manualFouls.length) why['Ball moved by hand'] = manualFouls.length;
  out.foulReasons = Object.entries(why).sort((a, b) => b[1] - a[1]);
  out.firstContactWrong = M.filter((s) => s.why.some((w) => /wrong ball/i.test(w))).length;

  // --- ball preference: which balls you pot most
  const byBall = {}; for (const s of M) for (const id of s.ids) byBall[id] = (byBall[id] || 0) + 1;
  out.ballCounts = byBall;
  out.tk = {}; out.maxRails = 0; out.maxChain = 0;
  for (const s of M) if (s.tk) { for (const k in s.tk) out.tk[k] = (out.tk[k] || 0) + s.tk[k]; out.maxRails = Math.max(out.maxRails, s.mr || 0); out.maxChain = Math.max(out.maxChain, s.mc || 0); }

  // --- trends
  out.perGame = games.slice(-14).map((g) => { const m = (g.per && g.per[name]) || {}; return { t: g.t, pct: ratio(m.pots || 0, m.shots || 0), shots: m.shots || 0, pots: m.pots || 0, won: g.winner === name }; });
  const dayN = {}; for (const s of sh) { const k = day(s.t); dayN[k] = (dayN[k] || 0) + 1; }
  const days = []; const now = new Date(); for (let i = 13; i >= 0; i--) { const d = new Date(now); d.setDate(d.getDate() - i); days.push({ day: d, n: dayN[day(d.getTime())] || 0 }); }
  out.activity = days; out.activeDays = Object.keys(dayN).length;
  const roll = []; for (let i = 0; i < M.length; i++) { const w = M.slice(Math.max(0, i - 19), i + 1); roll.push(ratio(w.filter((s) => s.pots > 0).length, w.length)); }
  out.rolling = roll.slice(-60);
  const half = Math.floor(M.length / 2); out.trend = M.length >= 20 ? { early: ratio(M.slice(0, half).filter((s) => s.pots > 0).length, half), late: ratio(M.slice(half).filter((s) => s.pots > 0).length, M.length - half) } : null;

  // --- opponents
  const oppMap = {};
  for (const g of fin) { const o = g.a === name ? g.b : g.a; (oppMap[o] ||= { opp: o, played: 0, won: 0, lost: 0, last: 0 }); const x = oppMap[o]; x.played++; if (g.winner === name) x.won++; else x.lost++; x.last = g.t; }
  out.h2h = Object.values(oppMap).sort((a, b) => b.played - a.played);

  // --- records
  const wonGames = fin.filter((g) => g.winner === name && g.shots);
  out.records = {
    longestRun: out.longestRun, fastest: out.fastest, bestWinStreak: bestW,
    mostPots: games.reduce((a, g) => Math.max(a, (g.per && g.per[name] && g.per[name].pots) || 0), 0),
    quickestWin: wonGames.length ? wonGames.reduce((a, g) => Math.min(a, (g.per && g.per[name] && g.per[name].shots) || 1e9), 1e9) : null,
    cleanWins: fin.filter((g) => g.winner === name && g.per && g.per[name] && !g.per[name].fouls).length,
    bestBreak: br.reduce((a, s) => Math.max(a, s.pots), 0),
  };

  // --- practice and drills
  const pp = P.filter((s) => s.pots > 0); let streak = 0, best = 0; for (const s of P) { if (s.pots > 0 && !s.scr) { streak++; best = Math.max(best, streak); } else streak = 0; }
  out.practice = { shots: P.length, potted: P.reduce((a, s) => a + s.pots, 0), potPct: ratio(pp.length, P.length), best, scratches: P.filter((s) => s.scr).length, days: new Set(P.map((s) => day(s.t))).size };
  out.drills = drillStats(me);

  out.life = data.players[name].life || null;
  return out;
}

function drillStats(me) {
  const d = me.drills || []; if (!d.length) return { n: 0 };
  let best = 0, s = 0; for (const x of d) { if (x.potted && x.zone !== 0) { s++; best = Math.max(best, s); } else s = 0; }
  const half = Math.floor(d.length / 2);
  return { n: d.length, made: d.filter((x) => x.potted).length, pct: d.filter((x) => x.potted).length / d.length, best, early: half >= 5 ? d.slice(0, half).filter((x) => x.potted).length / half : null, late: half >= 5 ? d.slice(half).filter((x) => x.potted).length / (d.length - half) : null };
}
