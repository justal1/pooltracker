// Tournament: a few names, round robin or knockout, results recorded as games finish. Saved in this browser.
// The tournament is a pure function of (names in order, format, best-of, results in order): undo just replays all but the last result.
const KEY = 'pb.tournament', HKEY = 'pb.tournaments';
const BYE = null;

export function load() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch (e) { return null; } }
export function save(t) { try { if (t) localStorage.setItem(KEY, JSON.stringify(t)); else localStorage.removeItem(KEY); } catch (e) { /* ignore */ } }
export function history() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch (e) { return []; } }
/** Keep a finished tournament in the history (once). */
export function archive(t) {
  if (!t || !t.done || t.saved) return; t.saved = true;
  try { const h = history(); h.unshift({ name: t.name, format: t.format, champion: t.champion, players: t.names.length, date: Date.now(), matches: t.results.length }); localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 30))); } catch (e) { /* ignore */ }
}

/** Names match regardless of case and spacing ("ann " = "Ann"). */
export const norm = (s) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').toLowerCase();
export const openFixtures = (t) => (t && !t.done ? t.fixtures.filter((f) => f.winner == null && f.b !== BYE) : []);
/** The open fixture between two names, in either order, and the two names as the tournament spells them. */
export function findOpen(t, a, b) {
  const x = norm(a), y = norm(b);
  return openFixtures(t).find((f) => (norm(f.a) === x && norm(f.b) === y) || (norm(f.a) === y && norm(f.b) === x)) || null;
}
/** A tournament as plain data for a file. */
export const exportJSON = (t) => JSON.stringify({ app: 'pocketbilliards-tournament', v: 1, name: t.name, format: t.format, best: t.best, names: t.names, results: t.results }, null, 1);
/** Rebuild a tournament from an exported file (replaying its results). Returns null if the file is not one. */
export function restore(text) {
  let o; try { o = JSON.parse(text); } catch (e) { return null; }
  if (!o || o.app !== 'pocketbilliards-tournament' || !Array.isArray(o.names) || o.names.length < 2 || !['rr', 'ko'].includes(o.format)) return null;
  const t = build(String(o.name || 'Tournament').slice(0, 60), o.names.map(String), o.format, Math.max(1, Math.min(9, +o.best || 1)));
  for (const r of Array.isArray(o.results) ? o.results : []) { if (!r || !record(t, String(r.a), String(r.b), String(r.winner), { pots: r.pots, fouls: r.fouls })) return null; }
  return t;
}

export function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/** Round robin pairings by the circle method. */
function robin(names) {
  const p = names.slice(); if (p.length % 2) p.push(BYE); const n = p.length, out = [];
  for (let r = 0; r < n - 1; r++) {
    for (let i = 0; i < n / 2; i++) { const a = p[i], b = p[n - 1 - i]; if (a !== BYE && b !== BYE) out.push(fx(a, b, r + 1)); }
    p.splice(1, 0, p.pop());
  }
  return out;
}
const fx = (a, b, round) => ({ a, b, round, winner: null, w: { [a]: 0, [b]: 0 } });
function pairUp(list, round) {
  const out = []; for (let i = 0; i < list.length; i += 2) out.push(i + 1 < list.length ? fx(list[i], list[i + 1], round) : { a: list[i], b: BYE, round, winner: list[i], w: {} });   // odd one out: a bye
  return out;
}
function advance(t) {
  if (t.format !== 'ko') return;
  for (;;) {
    const cur = t.fixtures.filter((f) => f.round === t.round);
    if (!cur.length || cur.some((f) => f.winner == null)) return;
    const win = cur.map((f) => f.winner);
    if (win.length === 1) { t.done = true; t.champion = win[0]; return; }
    t.round++; t.fixtures.push(...pairUp(win, t.round));
  }
}
function build(name, names, format, best) {
  const t = { name: name || 'Tournament', format, best: best || 1, names, fixtures: [], results: [], created: Date.now(), done: false, champion: null, round: 1 };
  if (format === 'rr') t.fixtures = robin(names); else { t.fixtures = pairUp(names, 1); advance(t); }
  return t;
}
/** Create a tournament. best = games a player needs to win a match. */
export function create(name, names, format, best = 1, doShuffle = false) {
  names = [...new Set(names.map((s) => s.trim()).filter(Boolean))];
  if (names.length < 2) return null;
  return build(name, doShuffle ? shuffle(names) : names, format, best);
}
export const nextFixture = (t) => (t && !t.done ? t.fixtures.find((f) => f.winner == null && f.b !== BYE) || null : null);

/** Record one finished game. extra = {pots:{name:n}, fouls:{name:n}}. Returns the fixture, or null if no open fixture matched. */
export function record(t, a, b, winner, extra = {}) {
  const f = t && !t.done && findOpen(t, a, b);
  if (!f) return null;
  winner = norm(winner) === norm(f.a) ? f.a : norm(winner) === norm(f.b) ? f.b : null;
  if (!winner) return null;
  const canon = (m) => Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [norm(k) === norm(f.a) ? f.a : norm(k) === norm(f.b) ? f.b : k, v])); extra = { pots: canon(extra.pots), fouls: canon(extra.fouls) };
  f.w[winner] = (f.w[winner] || 0) + 1; if (f.w[winner] >= t.best) f.winner = winner;
  t.results.push({ a: f.a, b: f.b, winner, pots: extra.pots || {}, fouls: extra.fouls || {}, t: Date.now() });
  if (t.format === 'rr') { if (t.fixtures.every((x) => x.winner != null)) { t.done = true; const s = standings(t); t.champion = s[0] ? s[0].name : null; } } else advance(t);
  return f;
}
/** Undo the last recorded game: rebuild and replay everything before it. */
export function undo(t) {
  if (!t || !t.results.length) return t;
  const keep = t.results.slice(0, -1), n = build(t.name, t.names, t.format, t.best); n.created = t.created;
  for (const r of keep) { record(n, r.a, r.b, r.winner, { pots: r.pots, fouls: r.fouls }); n.results[n.results.length - 1].t = r.t; }
  return n;
}

/** Round robin table: played, won, lost, frame difference, balls potted, last five results. Ties: wins, frame difference, head to head, balls potted. */
export function standings(t) {
  const row = Object.fromEntries(t.names.map((n) => [n, { name: n, p: 0, w: 0, l: 0, fw: 0, fl: 0, pots: 0, form: [] }]));
  for (const f of t.fixtures) {
    if (f.b === BYE) continue; const A = row[f.a], B = row[f.b]; if (!A || !B) continue;
    const wa = f.w[f.a] || 0, wb = f.w[f.b] || 0; A.fw += wa; A.fl += wb; B.fw += wb; B.fl += wa;
    if (f.winner) { A.p++; B.p++; if (f.winner === f.a) { A.w++; B.l++; } else { B.w++; A.l++; } }
  }
  for (const r of t.results) for (const [n, v] of Object.entries(r.pots || {})) if (row[n]) row[n].pots += v;
  // form: one W or L per finished match, in the order the matches were decided
  const seen = new Set();
  for (const r of t.results) {
    const f = t.fixtures.find((x) => x.a === r.a && x.b === r.b);
    if (!f || !f.winner || seen.has(f) || (f.w[r.winner] || 0) < t.best) continue; seen.add(f);
    row[f.a].form.push(f.winner === f.a ? 'W' : 'L'); row[f.b].form.push(f.winner === f.b ? 'W' : 'L');
  }
  const h2h = (x, y) => { const f = t.fixtures.find((q) => q.winner && ((q.a === x && q.b === y) || (q.a === y && q.b === x))); return f ? (f.winner === x ? -1 : 1) : 0; };
  return Object.values(row).sort((x, y) => y.w - x.w || (y.fw - y.fl) - (x.fw - x.fl) || h2h(x.name, y.name) || y.pots - x.pots || x.name.localeCompare(y.name));
}

export const roundName = (t, r) => { if (t.format !== 'ko') return `Round ${r}`; const last = Math.max(...t.fixtures.map((f) => f.round)); return r === last && t.done ? 'Final' : r === last && t.fixtures.filter((f) => f.round === r).length === 1 ? 'Final' : `Round ${r}`; };

/** The tournament as plain text, for pasting into a chat. */
export function summary(t) {
  const L = [`${t.name} (${t.format === 'rr' ? 'round robin' : 'knockout'}${t.best > 1 ? `, first to ${t.best}` : ''})`];
  if (t.done) L.push(`Winner: ${t.champion}`);
  if (t.format === 'rr') { L.push('', 'Standings'); standings(t).forEach((r, i) => L.push(`${i + 1}. ${r.name}  P${r.p} W${r.w} L${r.l}  ${r.fw - r.fl >= 0 ? '+' : ''}${r.fw - r.fl}`)); }
  L.push('', 'Matches'); for (const f of t.fixtures) if (f.b !== BYE) L.push(`${roundName(t, f.round)}: ${f.a} v ${f.b}${f.winner ? ` — ${f.winner} won${t.best > 1 ? ` (${f.w[f.a] || 0}–${f.w[f.b] || 0})` : ''}` : ''}`);
  return L.join('\n');
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** The panel body for a running or finished tournament. */
export function view(t) {
  const nx = nextFixture(t), score = (f, n) => (f.w && t.best > 1 ? `<i>${f.w[n] || 0}</i>` : '');
  let h = `<div class="tn-head"><b>${esc(t.name)}</b> <span class="dim">${t.format === 'rr' ? 'round robin' : 'knockout'}${t.best > 1 ? ` · first to ${t.best}` : ''} · ${t.names.length} players</span></div>`;
  if (t.done) h += `<div class="tn-champ"><div class="tn-cup">🏆</div><div>${esc(t.champion || 'Nobody')}</div><span>wins ${esc(t.name)}</span></div>`;
  else if (nx) {
    h += `<div class="tn-now"><div class="tn-kick">${esc(roundName(t, nx.round))}${t.fixtures.filter((f) => f.winner == null && f.b !== BYE).length > 1 ? ` · ${t.fixtures.filter((f) => f.winner == null && f.b !== BYE).length} matches left` : ' · last match'}</div>
      <div class="tn-vs"><div class="tn-p">${esc(nx.a)}${score(nx, nx.a)}</div><div class="tn-v">vs</div><div class="tn-p">${esc(nx.b)}${score(nx, nx.b)}</div></div>
      <button class="btn pri" id="tnPlay">Set up this game</button></div>`;
  }
  if (t.format === 'rr') {
    h += '<table class="tn"><tr><th></th><th>Player</th><th>P</th><th>W</th><th>L</th><th>+/−</th><th>Potted</th><th>Form</th></tr>' + standings(t).map((r, i) =>
      `<tr class="${i === 0 && r.p ? 'lead' : ''}"><td>${i + 1}</td><td>${esc(r.name)}</td><td>${r.p}</td><td>${r.w}</td><td>${r.l}</td><td>${r.fw - r.fl > 0 ? '+' : ''}${r.fw - r.fl}</td><td>${r.pots}</td><td>${r.form.slice(-5).map((x) => `<b class="fm ${x}">${x}</b>`).join('')}</td></tr>`).join('') + '</table>';
    h += '<div class="tn-fx">' + [...new Set(t.fixtures.map((f) => f.round))].map((r) => `<div class="tn-r"><span class="dim">Round ${r}</span>` + t.fixtures.filter((f) => f.round === r).map((f) => matchRow(t, f)).join('') + '</div>').join('') + '</div>';
  } else {
    const rounds = [...new Set(t.fixtures.map((f) => f.round))];
    h += '<div class="bracket">' + rounds.map((r) => `<div class="br-col"><div class="br-t">${esc(roundName(t, r))}</div>` + t.fixtures.filter((f) => f.round === r).map((f) => f.b === BYE
      ? `<div class="br-m bye"><div class="br-n w">${esc(f.a)}</div><div class="br-n dim">bye</div></div>`
      : `<div class="br-m ${f.winner ? 'done' : ''} ${f === nx ? 'now' : ''}"><div class="br-n ${f.winner === f.a ? 'w' : f.winner ? 'x' : ''}">${esc(f.a)}${score(f, f.a)}</div><div class="br-n ${f.winner === f.b ? 'w' : f.winner ? 'x' : ''}">${esc(f.b)}${score(f, f.b)}</div>${f.winner ? '' : `<div class="br-w"><button class="lnk" data-win="${esc(f.a)}|${esc(f.b)}|a">${esc(f.a)} won</button><button class="lnk" data-win="${esc(f.a)}|${esc(f.b)}|b">${esc(f.b)} won</button></div>`}</div>`).join('') + '</div>').join('') + '</div>';
  }
  return h;
}
function matchRow(t, f) {
  return `<div class="${f.winner ? 'done' : ''}"><span class="${f.winner === f.a ? 'w' : ''}">${esc(f.a)}</span> v <span class="${f.winner === f.b ? 'w' : ''}">${esc(f.b)}</span>${t.best > 1 ? ` <span class="dim">${f.w[f.a] || 0}–${f.w[f.b] || 0}</span>` : ''}${f.winner ? ' ✓' : ` <button class="lnk" data-win="${esc(f.a)}|${esc(f.b)}|a">${esc(f.a)} won</button><button class="lnk" data-win="${esc(f.a)}|${esc(f.b)}|b">${esc(f.b)} won</button>`}</div>`;
}
/** Past tournaments. */
export function historyView() {
  const h = history(); if (!h.length) return '';
  return '<div class="tn-hist"><div class="dim" style="margin-bottom:4px">Past tournaments</div>' + h.slice(0, 6).map((x) => `<div>🏆 <b>${esc(x.champion || '–')}</b> <span class="dim">${esc(x.name)} · ${x.players} players · ${fmtDate(x.date)}</span></div>`).join('') + '</div>';
}
