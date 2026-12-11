// Badge catalogue. Built for people with their own table: ladders run from a first shot to thousands of hours.
// Everything is computed from a player's lifetime counters (profiles.js), which never expire, unlike the capped shot log.

export const LADDER = ['Rookie', 'Regular', 'Local', 'Club', 'Veteran', 'Expert', 'Master', 'Grandmaster', 'Legend', 'Icon', 'Myth', 'Immortal'];
export const CATS = ['Time at the table', 'Winning', 'Shooting', 'Runs and breaks', 'Discipline', 'Practice and drills', 'Rivalries', 'Habits'];

const N = (v) => Math.round(v).toLocaleString();
const hrs = (v) => (v < 10 ? v.toFixed(1) : N(v)) + ' h';
const P = (v) => v.toFixed(0) + '%';
const D = (v) => N(v) + ' day' + (v === 1 ? '' : 's');

/** [category, id, title, description, value(X), tiers[], options]
 *  options: fmt(value), unit, min:'sample needed' (value is null until met), low:true (lower value is better) */
const F = (cat, id, title, desc, value, tiers, o = {}) => ({ cat, id, title, desc, value, tiers, ...o });

export const FAMILIES = [
  // -------------------------------------------------------------------------------- time at the table
  F(0, 'hours', 'Table time', 'Hours spent shooting at the table', (X) => X.hours, [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000], { fmt: hrs }),
  F(0, 'sessions', 'Sessions', 'Separate visits to the table (45 minutes apart counts as a new one)', (X) => X.L.sessions, [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500]),
  F(0, 'days', 'Days played', 'Different days you have played', (X) => X.L.days.length, [1, 5, 10, 25, 50, 100, 200, 365, 500, 1000, 2000], { fmt: D }),
  F(0, 'daystreak', 'Daily habit', 'Longest run of consecutive days at the table', (X) => X.dayStreak, [2, 3, 5, 7, 14, 21, 30, 60, 100, 200, 365], { fmt: D }),
  F(0, 'marathon', 'Marathon session', 'Longest single session', (X) => X.L.longestSession / 3600, [0.5, 1, 2, 3, 4, 6, 8, 12], { fmt: hrs }),
  F(0, 'tenure', 'Tenure', 'Time since your first recorded shot', (X) => X.tenureDays, [1, 7, 30, 90, 180, 365, 730, 1095, 1825, 3650], { fmt: (v) => (v >= 365 ? (v / 365).toFixed(1) + ' years' : D(v)) }),
  F(0, 'shots', 'Shot volume', 'Recorded shots in games', (X) => X.L.shots, [10, 100, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000]),
  F(0, 'balls', 'Balls potted', 'Balls potted in games', (X) => X.L.balls, [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000]),
  F(0, 'tables', 'Table sizes', 'Different table sizes played on', (X) => Object.keys(X.L.tables).length, [1, 2, 3]),

  // -------------------------------------------------------------------------------- winning
  F(1, 'games', 'Games played', 'Finished games', (X) => X.L.games, [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500]),
  F(1, 'wins', 'Wins', 'Games won', (X) => X.L.wins, [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500]),
  F(1, 'winstreak', 'Win streak', 'Most games won in a row', (X) => X.L.winBest, [2, 3, 4, 5, 7, 10, 15, 20, 30, 50]),
  F(1, 'winrate', 'Win rate', 'Win percentage (needs 20 finished games)', (X) => (X.L.games >= 20 ? X.winPct * 100 : null), [50, 55, 60, 65, 70, 75, 80, 85, 90], { fmt: P, need: '20 games' }),
  F(1, 'eight', 'Eight-ball finisher', 'Games won by potting the 8', (X) => X.L.eightWins, [1, 5, 10, 25, 50, 100, 250, 500]),
  F(1, 'cleanwins', 'Clean win', 'Games won without a single foul', (X) => X.L.cleanWins, [1, 3, 5, 10, 25, 50, 100, 250, 500]),
  F(1, 'quick', 'Quick finish', 'Fewest shots to win a game (lower is better)', (X) => X.L.quickestWin, [40, 30, 25, 20, 16, 14, 12, 10], { low: true, fmt: (v) => N(v) + ' shots' }),
  F(1, 'long', 'Long game', 'Longest game you have played, in shots', (X) => X.L.longestGame, [30, 50, 75, 100, 150, 200]),
  F(1, 'tablesWon', 'Home advantage', 'Different table sizes you have won on', (X) => Object.keys(X.L.tablesWon).length, [1, 2, 3]),

  // -------------------------------------------------------------------------------- shooting
  F(2, 'potrate', 'Pot rate', 'Shots that pot a ball (needs 100 shots)', (X) => (X.L.shots >= 100 ? X.potPct * 100 : null), [30, 35, 40, 45, 50, 55, 60, 65, 70, 75], { fmt: P, need: '100 shots' }),
  F(2, 'perVisit', 'Visit value', 'Balls per visit to the table (needs 50 visits)', (X) => (X.L.visits >= 50 ? X.perVisit : null), [1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4], { fmt: (v) => v.toFixed(2), need: '50 visits' }),
  F(2, 'hard', 'Heavy hitter', 'Balls potted on hard shots (3 m/s and up)', (X) => X.L.hardMade, [1, 10, 25, 50, 100, 250, 500, 1000, 2500]),
  F(2, 'medium', 'Bread and butter', 'Balls potted at medium pace', (X) => X.L.medMade, [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000]),
  F(2, 'soft', 'Soft touch', 'Balls potted on gentle shots (under 1.5 m/s)', (X) => X.L.softMade, [1, 10, 25, 50, 100, 250, 500, 1000, 2500]),
  F(2, 'eightpots', 'Eight-baller', 'Times you have potted the 8 ball', (X) => X.L.byBall[8] || 0, [1, 5, 10, 25, 50, 100, 250, 500]),
  F(2, 'fullset', 'Full set', 'Every ball from 1 to 15 potted at least this many times', (X) => Math.min(...Array.from({ length: 15 }, (_, i) => X.L.byBall[i + 1] || 0)), [1, 3, 5, 10, 25, 50, 100, 250]),
  F(2, 'speed', 'Speed demon', 'Fastest ball recorded (m/s)', (X) => X.L.fastest, [3, 4, 5, 6, 7, 8, 9], { fmt: (v) => v.toFixed(1) + ' m/s' }),
  F(2, 'banks', 'Bank robber', 'Balls banked off one cushion into a pocket', (X) => X.L.tk.bank || 0, [1, 5, 10, 25, 50, 100, 250, 500, 1000]),
  F(2, 'doubles', 'Double trouble', 'Balls potted off two cushions', (X) => X.L.tk.double || 0, [1, 3, 5, 10, 25, 50, 100, 250]),
  F(2, 'triples', 'Triple threat', 'Balls potted off three or more cushions', (X) => X.L.tk.triple || 0, [1, 2, 5, 10, 25, 50, 100]),
  F(2, 'plants', 'Plant whisperer', 'Plants: one ball knocks another in', (X) => X.L.tk.plant || 0, [1, 5, 10, 25, 50, 100, 250, 500]),
  F(2, 'dplants', 'Chain reaction', 'Double plants: two balls between the cue ball and the pot', (X) => X.L.tk.dplant || 0, [1, 2, 5, 10, 25, 50, 100]),
  F(2, 'kickpots', 'Kick and pot', 'Pots after the cue ball hit a cushion first', (X) => X.L.tk.kickpot || 0, [1, 5, 10, 25, 50, 100]),
  F(2, 'around', 'Around the world', 'A ball touched all four cushions in one shot', (X) => X.L.tk.around || 0, [1, 3, 5, 10, 25, 50, 100]),
  F(2, 'hotHand', 'Hot hand', 'Most shots in a row that potted a ball', (X) => X.L.potBest, [2, 3, 4, 5, 7, 10, 15, 20, 30]),

  // -------------------------------------------------------------------------------- runs and breaks
  F(3, 'run', 'Longest run', 'Most balls potted in one visit', (X) => X.L.maxRun, [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15]),
  F(3, 'run3', 'Hat-tricks', 'Visits with 3 or more balls', (X) => X.L.run3, [1, 5, 10, 25, 50, 100, 250, 500, 1000]),
  F(3, 'run5', 'Cleaning up', 'Visits with 5 or more balls', (X) => X.L.run5, [1, 3, 5, 10, 25, 50, 100, 250, 500]),
  F(3, 'run7', 'Seven up', 'Visits with 7 or more balls', (X) => X.L.run7, [1, 3, 5, 10, 25, 50, 100, 250]),
  F(3, 'runout', 'Run out', 'Visits with 8 or more balls (clearing the table)', (X) => X.L.run8, [1, 2, 3, 5, 10, 25, 50, 100]),
  F(3, 'breaks', 'Break shots', 'Breaks taken', (X) => X.L.breaks, [1, 10, 25, 50, 100, 250, 500, 1000, 2500]),
  F(3, 'breakballs', 'Break pots', 'Balls potted on the break', (X) => X.L.breakPots, [1, 10, 25, 50, 100, 250, 500, 1000]),
  F(3, 'bigbreak', 'Big break', 'Most balls potted on a single break', (X) => X.L.maxBreak, [1, 2, 3, 4, 5, 6, 7]),
  F(3, 'breakrate', 'Break accuracy', 'Breaks that pot at least one ball (needs 20 breaks)', (X) => (X.L.breaks >= 20 ? 100 * X.L.breakPotShots / X.L.breaks : null), [30, 40, 50, 60, 70, 80, 90], { fmt: P, need: '20 breaks' }),

  // -------------------------------------------------------------------------------- discipline
  F(4, 'cleanshots', 'Foul-free streak', 'Most shots in a row without a foul', (X) => X.L.cleanBest, [5, 10, 25, 50, 100, 200, 500, 1000, 2500]),
  F(4, 'noscratch', 'No scratch', 'Most shots in a row without potting the cue ball', (X) => X.L.noScrBest, [10, 25, 50, 100, 250, 500, 1000, 2500, 5000]),
  F(4, 'foulrate', 'Fair play', 'Foul rate, lower is better (needs 200 shots)', (X) => (X.L.shots >= 200 ? X.foulPct * 100 : null), [12, 10, 8, 6, 5, 4, 3, 2, 1], { low: true, fmt: (v) => v.toFixed(1) + '%', need: '200 shots' }),
  F(4, 'scrrate', 'Cue ball control', 'Scratch rate, lower is better (needs 200 shots)', (X) => (X.L.shots >= 200 ? 100 * X.L.scratches / X.L.shots : null), [6, 5, 4, 3, 2, 1.5, 1], { low: true, fmt: (v) => v.toFixed(1) + '%', need: '200 shots' }),
  F(4, 'cleangames', 'Spotless', 'Games finished with zero fouls (win or lose)', (X) => X.L.cleanGames, [1, 3, 5, 10, 25, 50, 100, 250, 500]),

  // -------------------------------------------------------------------------------- practice and drills
  F(5, 'pshots', 'Practice shots', 'Shots taken in solo practice', (X) => X.L.pShots, [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000]),
  F(5, 'ppotted', 'Practice pots', 'Balls potted in solo practice', (X) => X.L.pBalls, [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000]),
  F(5, 'pstreak', 'Practice streak', 'Most practice shots potted in a row', (X) => X.L.pBest, [3, 5, 8, 10, 15, 20, 30, 50, 75, 100]),
  F(5, 'pclears', 'Table clears', 'Solo tables cleared', (X) => X.L.pClears, [1, 3, 5, 10, 25, 50, 100, 250, 500]),
  F(5, 'pdays', 'Practice days', 'Different days you practised', (X) => X.L.pDays.length, [1, 5, 10, 25, 50, 100, 250, 500], { fmt: D }),
  F(5, 'dshots', 'Drill shots', 'Shots taken in drills', (X) => X.L.dN, [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000]),
  F(5, 'dstreak', 'Repeatable', 'Most drill shots in a row that potted and landed in the zone', (X) => X.L.dBest, [3, 5, 8, 10, 15, 20, 30, 50]),
  F(5, 'dhard', 'Thin cuts', 'Drill balls potted on cuts of 45° or more', (X) => X.L.dHardMade, [1, 5, 10, 25, 50, 100, 250, 500, 1000]),
  F(5, 'dlong', 'Long pots', 'Drill balls potted from 2 m or more of total travel', (X) => X.L.dLongMade, [1, 5, 10, 25, 50, 100, 250, 500, 1000]),
  F(5, 'dzone', 'Position play', 'Drill shots where the cue ball stopped in the zone', (X) => X.L.dZoneMade, [5, 25, 50, 100, 250, 500, 1000, 2500]),
  F(5, 'dboth', 'Pot and position', 'Drill shots that potted and landed in the zone', (X) => X.L.dBoth, [5, 25, 50, 100, 250, 500, 1000, 2500]),
  F(5, 'drate', 'Drill accuracy', 'Drill pot rate (needs 50 drill shots)', (X) => (X.L.dN >= 50 ? 100 * X.L.dMade / X.L.dN : null), [40, 50, 60, 70, 80, 90], { fmt: P, need: '50 drill shots' }),

  // -------------------------------------------------------------------------------- rivalries
  F(6, 'opponents', 'Opponents beaten', 'Different players you have beaten', (X) => X.beaten, [1, 2, 3, 5, 8, 12, 20, 50]),
  F(6, 'rivalry', 'Rivalry', 'Most games against one opponent', (X) => X.mostPlayed, [3, 5, 10, 25, 50, 100, 250, 500]),
  F(6, 'dominance', 'Dominance', 'Most wins over one opponent', (X) => X.mostWonVs, [2, 3, 5, 10, 25, 50, 100, 250]),
  F(6, 'sweep', 'Clean sweep', 'Players you have a winning record against (3+ games each)', (X) => X.winningVs, [1, 2, 3, 5, 8, 12]),

  // -------------------------------------------------------------------------------- habits
  F(7, 'night', 'Night owl', 'Shots taken between midnight and 5am', (X) => X.L.night, [1, 10, 50, 100, 250, 500, 1000, 2500]),
  F(7, 'early', 'Early bird', 'Shots taken between 5am and 8am', (X) => X.L.early, [1, 10, 50, 100, 250, 500, 1000]),
  F(7, 'weekend', 'Weekend warrior', 'Shots taken on a Saturday or Sunday', (X) => X.L.weekend, [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000]),
  F(7, 'evening', 'After hours', 'Shots taken between 6pm and midnight', (X) => X.L.evening, [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000]),
];

export const TOTAL_BADGES = FAMILIES.reduce((a, f) => a + f.tiers.length, 0);

/** Name of tier i of n, spread across the ladder so long ladders reach Immortal and short ones top out earlier. */
export function tierName(i, n) {
  const step = Math.min(1.6, (LADDER.length - 1) / Math.max(n - 1, 1));
  return LADDER[Math.min(LADDER.length - 1, Math.round(i * step))];
}
export const tierClass = (i, n) => 't' + Math.min(5, Math.floor((i / Math.max(1, n - 1)) * 5.999));

/** Extra values derived from the lifetime counters. */
export function extras(L, now = Date.now()) {
  const days = L.days || [];
  let best = days.length ? 1 : 0, run = 1;
  for (let i = 1; i < days.length; i++) { const a = dayToDate(days[i - 1]), b = dayToDate(days[i]); if (Math.round((b - a) / 864e5) === 1) { run++; best = Math.max(best, run); } else run = 1; }
  const opp = Object.entries(L.opp || {});
  return {
    L, hours: L.secs / 3600, dayStreak: best, tenureDays: L.firstT ? Math.floor((now - L.firstT) / 864e5) : 0,
    winPct: L.games ? L.wins / L.games : 0, potPct: L.shots ? L.potShots / L.shots : 0, foulPct: L.shots ? L.fouls / L.shots : 0, perVisit: L.visits ? L.balls / L.visits : 0,
    beaten: opp.filter(([, o]) => o.w > 0).length, mostPlayed: Math.max(0, ...opp.map(([, o]) => o.p)), mostWonVs: Math.max(0, ...opp.map(([, o]) => o.w)),
    winningVs: opp.filter(([, o]) => o.p >= 3 && o.w > o.p - o.w).length,
  };
}
function dayToDate(d) { return new Date(Math.floor(d / 10000), Math.floor((d % 10000) / 100) - 1, d % 100).getTime(); }

/** Evaluate every family. Returns [{...family, value, level, next, progress, tiers:[{at,done,name}]}]. */
export function evaluate(L, now = Date.now()) {
  const X = extras(L, now);
  return FAMILIES.map((f) => {
    const raw = f.value(X), value = raw == null || Number.isNaN(raw) ? null : raw;
    const n = f.tiers.length;
    const tiers = f.tiers.map((at, i) => ({ at, name: tierName(i, n), cls: tierClass(i, n), done: value != null && (f.low ? value <= at : value >= at) }));
    const level = tiers.filter((t) => t.done).length, next = tiers[level] || null;
    let progress = 0;
    if (value != null && next) {
      if (f.low) { const prev = level ? tiers[level - 1].at : Math.max(next.at * 2, next.at + 10); progress = Math.max(0, Math.min(1, (prev - value) / (prev - next.at))); }
      else { const prev = level ? tiers[level - 1].at : 0; progress = Math.max(0, Math.min(1, (value - prev) / (next.at - prev))); }
    } else if (!next) progress = 1;
    return { ...f, value, level, next, progress, tiers, n };
  });
}
export const badgeIds = (evald) => evald.flatMap((f) => f.tiers.map((t, i) => (t.done ? `${f.id}:${i}` : null)).filter(Boolean));
export const badgeTitle = (id) => { const [fid, i] = id.split(':'); const f = FAMILIES.find((x) => x.id === fid); return f ? `${f.title}: ${tierName(+i, f.tiers.length)}` : id; };
