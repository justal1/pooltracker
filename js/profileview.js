// Full-page profile view: leaderboard, then one player's form, shooting, discipline, head-to-head, records, badges, history.
import { TRICKS } from './shotstore.js';
import { BALLS, ballCss } from './ballset.js';
import { CATS, TOTAL_BADGES } from './badges.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (v, d = 0) => (v == null ? '–' : (v * 100).toFixed(d) + '%');
const num = (v, d = 1) => (v == null ? '–' : v.toFixed(d));
const dur = (s) => (!s ? '–' : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m` : `${Math.max(1, Math.round(s / 60))} min`);
const dt = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' });

function spark(vals, { w = 260, h = 56, min = 0, max = 1, color = 'var(--accent)' } = {}) {
  const pts = vals.map((v, i) => (v == null ? null : [vals.length < 2 ? w / 2 : 4 + (i / (vals.length - 1)) * (w - 8), h - 4 - ((Math.min(max, Math.max(min, v)) - min) / (max - min || 1)) * (h - 8)])).filter(Boolean);
  if (pts.length < 2) return `<div class="empty">Not enough data yet</div>`;
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const last = pts[pts.length - 1];
  return `<svg viewBox="0 0 ${w} ${h}" class="spark" preserveAspectRatio="none"><path d="${d} L${last[0].toFixed(1)} ${h} L${pts[0][0].toFixed(1)} ${h} Z" fill="${color}" opacity=".12"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3" fill="${color}"/></svg>`;
}
const bar = (label, made, n, extra = '') => `<div class="brow"><span class="bl">${esc(label)}</span><span class="bt"><i style="width:${n ? Math.round(100 * made / n) : 0}%"></i></span><span class="bn">${n ? `${made}/${n} · ${Math.round(100 * made / n)}%` : '–'}${extra}</span></div>`;
const card = (title, body, cls = '') => `<section class="pcard ${cls}"><h3>${esc(title)}</h3>${body}</section>`;
const stat = (k, v, sub = '') => `<div class="st"><b>${v}</b><span>${esc(k)}</span>${sub ? `<em>${sub}</em>` : ''}</div>`;
const chips = (form) => (form.length ? form.map((r) => `<i class="fc ${r === 'W' ? 'w' : 'l'}">${r}</i>`).join('') : '<span class="empty">No finished games yet</span>');

export function renderProfileView(root, PROF, sel) {
  const all = PROF.allSummaries();
  if (!all.length) { root.innerHTML = '<div class="pad"><p class="hint">No players yet. Type names into the Game panel and play (or practise): every shot is logged here, in this browser only.</p></div>'; return; }
  const cur = all.find((p) => p.name === sel) || all[0];
  const lb = all.slice().sort((a, b) => b.games - a.games || b.shots - a.shots);
  const board = `<table class="prof lb"><tr><th>Player</th><th>Games</th><th>Win</th><th>Form</th><th>Shots</th><th>Pot %</th><th>Foul %</th><th>Best run</th><th>Last played</th></tr>${lb.map((p) => `<tr data-pick="${esc(p.name)}" class="${p.name === cur.name ? 'sel' : ''}"><td>${esc(p.name)}</td><td>${p.games}</td><td>${pct(p.winPct)}</td><td>${chips(p.form.slice(-5))}</td><td>${p.shots}</td><td>${pct(p.potPct)}</td><td>${pct(p.foulPct)}</td><td>${p.longestRun}</td><td>${p.lastPlayed ? dt(p.lastPlayed) : '–'}</td></tr>`).join('')}</table>`;

  const p = cur, cards = [];
  // ---------------- overview
  cards.push(card('Overview', `<div class="stats">${stat('Games', p.games, p.unfinished ? `${p.unfinished} unfinished` : '')}${stat('Won', p.wins)}${stat('Lost', p.losses)}${stat('Win rate', pct(p.winPct))}${stat('Current streak', p.streak ? `${p.streak.n}${p.streak.type}` : '–')}${stat('Best win streak', p.bestWinStreak)}</div>
    <div class="sub">Last 10 games</div><div class="chiprow">${chips(p.form)}</div>
    <div class="sub">Pot % per game (last ${p.perGame.length || 0})</div>${spark(p.perGame.map((g) => g.pct))}
    <div class="meta">Player since ${p.created ? dt(p.created) : '–'} · ${p.activeDays} active day${p.activeDays === 1 ? '' : 's'}</div>`, 'span2'));
  // ---------------- shooting
  cards.push(card('Shooting', `<div class="stats">${stat('Shots', p.shots)}${stat('Balls potted', p.balls)}${stat('Pot rate', pct(p.potPct), 'shots that potted')}${stat('Balls / visit', num(p.ballsPerVisit, 2))}${stat('Longest run', p.longestRun)}${stat('First shot of a visit', pct(p.openerPct), 'pot rate')}</div>
    <div class="sub">Pot rate by power</div>${p.bands.map((b) => bar(b.label, b.made, b.n, b.fouls ? ` · ${b.fouls} foul${b.fouls > 1 ? 's' : ''}` : '')).join('')}
    <div class="sub">Rolling pot rate (last 20 shots, most recent ${p.rolling.length})</div>${spark(p.rolling)}
    ${p.trend ? `<div class="meta">Early shots ${pct(p.trend.early)} → recent shots ${pct(p.trend.late)} ${p.trend.late > p.trend.early + 0.03 ? '<b class="up">improving</b>' : p.trend.late < p.trend.early - 0.03 ? '<b class="down">slipping</b>' : '<b>steady</b>'}</div>` : ''}`));
  // ---------------- discipline
  const maxR = p.foulReasons.length ? p.foulReasons[0][1] : 1;
  cards.push(card('Discipline', `<div class="stats">${stat('Fouls', p.fouls)}${stat('Foul rate', pct(p.foulPct, 1))}${stat('Scratches', p.scratches, pct(p.scratchPct, 1) + ' of shots')}${stat('Moved a ball', p.handFouls)}</div>
    <div class="sub">Where the fouls come from</div>${p.foulReasons.length ? p.foulReasons.map(([w, n]) => bar(w, n, Math.max(n, maxR) || 1, '')).join('') : '<div class="empty">No fouls recorded</div>'}`));
  // ---------------- breaks & speed
  cards.push(card('Break and pace', `<div class="stats">${stat('Breaks', p.breaks)}${stat('Balls on break', num(p.breakPots, 2), 'average')}${stat('Break pots', pct(p.breakPotPct))}${stat('Break fouls', p.breakFouls)}${stat('Average speed', p.avgSpeed ? num(p.avgSpeed) + ' m/s' : '–')}${stat('Fastest', p.fastest ? num(p.fastest) + ' m/s' : '–', p.fastest ? `${Math.round(p.fastest * 2.237)} mph` : '')}</div>
    <div class="sub">Time per shot</div><div class="meta">${p.avgShotTime ? num(p.avgShotTime) + ' s average from strike to rest' : '–'}</div>`));
  // ---------------- balls
  const maxBall = Math.max(1, ...Object.values(p.ballCounts));
  cards.push(card('Balls potted', `<div class="balls">${Array.from({ length: 15 }, (_, i) => i + 1).map((id) => { const n = p.ballCounts[id] || 0, def = BALLS[id]; const c = ballCss(id); const bg = def.type === 'stripe' ? `linear-gradient(#f2efe6 0 25%, ${c} 25% 75%, #f2efe6 75%)` : c; return `<div class="bb" title="Ball ${id}: ${n}"><span class="ball" style="background:${bg}" data-n="${id}"></span><i style="height:${Math.round(34 * n / maxBall)}px"></i><b>${n}</b></div>`; }).join('')}</div>`));
  // ---------------- trick shots
  { const tk = p.tk || {}, total = TRICKS.reduce((a, t) => a + (tk[t[0]] || 0), 0);
    cards.push(card('Trick shots', `<div class="stats">${TRICKS.map((t) => stat(t[1], tk[t[0]] || 0, t[2])).join('')}${stat('Most cushions on a pot', p.maxRails || 0, 'one ball, before it dropped')}${stat('Longest chain', p.maxChain ? p.maxChain + 1 + ' balls' : '–', 'cue ball to the ball that dropped')}</div>${total ? '' : '<p class="hint">None yet: try a bank off a cushion, or knock one ball into another.</p>'}`)); }
  // ---------------- head to head
  cards.push(card('Head to head', p.h2h.length ? `<table class="prof"><tr><th>Opponent</th><th>Played</th><th>Won</th><th>Lost</th><th>Record</th><th>Last</th></tr>${p.h2h.map((h) => `<tr><td>${esc(h.opp)}</td><td>${h.played}</td><td>${h.won}</td><td>${h.lost}</td><td>${bar('', h.won, h.played).replace('<span class="bl"></span>', '')}</td><td>${dt(h.last)}</td></tr>`).join('')}</table>` : '<div class="empty">No finished games against anyone yet</div>', 'span2'));
  // ---------------- activity
  const maxA = Math.max(1, ...p.activity.map((d) => d.n));
  cards.push(card('Last 14 days', `<div class="act">${p.activity.map((d) => `<div title="${d.day.toLocaleDateString()}: ${d.n} shots"><i style="height:${Math.round(44 * d.n / maxA)}px"></i><span>${d.day.getDate()}</span></div>`).join('')}</div>`));
  // ---------------- practice and drills
  const dr = PROF.drillBuckets(p.name), pr = p.practice;
  cards.push(card('Practice and drills', `<div class="stats">${stat('Practice shots', pr.shots)}${stat('Potted', pr.potted)}${stat('Pot rate', pct(pr.potPct))}${stat('Best streak', pr.best)}${stat('Scratches', pr.scratches)}${stat('Days practised', pr.days)}</div>
    ${dr.n ? `<div class="sub">Drill shots: ${p.drills.made}/${dr.n} potted (${pct(p.drills.pct)}), best clean streak ${p.drills.best}${dr.zoneN ? `, cue ball in the zone ${dr.zoneMade}/${dr.zoneN}` : ''}</div>
      ${dr.cut.filter((x) => x.n).map((x) => bar(x.label, x.made, x.n)).join('')}${dr.dist.filter((x) => x.n).map((x) => bar(x.label, x.made, x.n)).join('')}
      <div class="sub">Last ${dr.recent.length} drill shots</div><div class="chiprow">${dr.recent.map((m) => `<i class="fc ${m ? 'w' : 'l'}">${m ? '✓' : '✗'}</i>`).join('')}</div>${p.drills.early != null ? `<div class="meta">First half ${pct(p.drills.early)} → second half ${pct(p.drills.late)}</div>` : ''}` : '<div class="empty">No drill shots yet. Set one up in the Drill panel.</div>'}`, 'span2'));
  // ---------------- records & badges
  const rc = p.records;
  cards.push(card('Personal records', `<div class="stats">${stat('Longest run', rc.longestRun, 'balls in a visit')}${stat('Most balls in a game', rc.mostPots)}${stat('Fastest shot', rc.fastest ? num(rc.fastest) + ' m/s' : '–')}${stat('Best break', rc.bestBreak, 'balls')}${stat('Quickest win', rc.quickestWin == null || rc.quickestWin > 1e8 ? '–' : rc.quickestWin + ' shots')}${stat('Clean wins', rc.cleanWins, 'no fouls')}</div>`));
  cards.push(card('Badges', `<div class="bsum2">${badgeSummary(PROF, p.name)} · every ladder keeps going, up to thousands of hours</div>` + badgePanel(PROF, p.name), 'span3'));
  cards.push(card('Shot history and analysis', `<div id="shotAn" data-player="${esc(p.name)}"><div class="empty">Loading shot history…</div></div>`, 'span3'));
  // ---------------- game history
  cards.push(card('Game history', p.gameList.length ? `<table class="prof"><tr><th>Date</th><th>Opponent</th><th></th><th>Balls (you–them)</th><th>Shots</th><th>Fouls</th><th>Length</th><th>Table</th></tr>${p.gameList.slice(0, 30).map((g) => `<tr><td>${dt(g.t)}</td><td>${esc(g.opp)}</td><td><i class="fc ${g.result === 'W' ? 'w' : g.result === 'L' ? 'l' : ''}">${g.result}</i></td><td>${g.pots}–${g.oppPots}</td><td>${g.shots || '–'}</td><td>${g.fouls}</td><td>${dur(g.dur)}</td><td>${esc(g.table || '')}</td></tr>`).join('')}</table>${p.gameList.length > 30 ? `<div class="meta">Showing the latest 30 of ${p.gameList.length}</div>` : ''}` : '<div class="empty">No games recorded yet</div>', 'span3'));

  root.innerHTML = `<div class="pad"><div class="sub" style="margin-top:0">All players (click one to open)</div>${board}
    <div class="pvhead"><h3>${esc(cur.name)}</h3><span class="sp"></span><button class="btn sm" data-act="rename">Rename</button><button class="btn sm" data-act="delete">Delete player</button></div>
    <div class="pgrid">${cards.join('')}</div></div>`;
}

const fmtVal = (f, v) => (v == null ? '–' : f.fmt ? f.fmt(v) : Math.round(v).toLocaleString());
const tierTitle = (f) => (f.level ? f.tiers[f.level - 1].name : 'Locked');

function badgeSummary(PROF, name) {
  const ev = PROF.badgeStatus(name), earned = ev.reduce((a, f) => a + f.level, 0);
  return `<span class="bsum">${earned} / ${TOTAL_BADGES} earned</span>`;
}
function tile(f) {
  const pips = f.tiers.map((t) => `<i class="pip ${t.cls} ${t.done ? 'on' : ''}" title="${esc(t.name)}: ${esc(fmtVal(f, t.at))}${f.low ? ' or better' : ''}"></i>`).join('');
  const nextTxt = f.next ? (f.value == null ? `Needs ${f.need || 'more play'}` : `${fmtVal(f, f.value)} → ${fmtVal(f, f.next.at)} for ${f.next.name}`) : 'Maxed out';
  return `<div class="tile ${f.level ? 'got' : ''} ${f.level === f.n ? 'max' : ''}" title="${esc(f.desc)}">
    <div class="th"><b>${esc(f.title)}</b><em class="${f.level ? f.tiers[f.level - 1].cls : ''}">${esc(tierTitle(f))}</em></div>
    <div class="td">${esc(f.desc)}</div><div class="pips">${pips}</div>
    <div class="bt"><i style="width:${Math.round(f.progress * 100)}%"></i></div><div class="tn">${esc(nextTxt)}</div></div>`;
}
function badgePanel(PROF, name) {
  const ev = PROF.badgeStatus(name);
  const nextUp = ev.filter((f) => f.next && f.value != null && f.progress > 0).sort((a, b) => b.progress - a.progress).slice(0, 6);
  let html = nextUp.length ? `<div class="sub" style="margin-top:0">Next up</div><div class="tiles">${nextUp.map(tile).join('')}</div>` : '';
  CATS.forEach((c, ci) => {
    const fam = ev.filter((f) => f.cat === ci), got = fam.reduce((a, f) => a + f.level, 0), tot = fam.reduce((a, f) => a + f.n, 0);
    html += `<details class="bcat" ${ci < 2 ? 'open' : ''}><summary><b>${esc(c)}</b><span>${got} / ${tot}</span></summary><div class="tiles">${fam.map(tile).join('')}</div></details>`;
  });
  return html;
}
