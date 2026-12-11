// Predicts where the balls will go for a given aim, by running the simulator's physics on the tracked table.
// Straight-roll physics only (no spin, centre-ball hit), so treat it as "where it will likely go".
import { World } from './sim.js';
import { mulberry32 } from './geometry.js';

function worldFrom(L, W, tracks) {
  const w = new World(L, W, mulberry32(1));
  w.events = [];
  w.balls = tracks.map((t) => {
    const b = w.makeBall(t.id, t.x, t.y);
    b.pocketed = t.status !== 'active';
    return b;
  });
  return w;
}

/** One deterministic run. Returns paths per ball id plus the events. */
export function predictOnce(L, W, tracks, angle, speed, maxT = 5) {
  const w = worldFrom(L, W, tracks);
  w.hit(speed, angle);
  const paths = {};
  for (const b of w.balls) if (!b.pocketed) paths[b.id] = [[b.x, b.y]];
  let t = 0, tAcc = 0;
  const dt = 1 / 60;
  while (t < maxT && w.moving()) {
    w.step(dt); t += dt; tAcc += dt;
    if (tAcc >= 1 / 30) {
      tAcc = 0;
      for (const b of w.balls) {
        if (b.pocketed && !paths[b.id]) continue;
        const p = paths[b.id]; if (!p) continue;
        const last = p[p.length - 1];
        if (!b.pocketed && Math.hypot(b.x - last[0], b.y - last[1]) > 0.004) p.push([b.x, b.y]);
      }
    }
  }
  const hits = w.events.filter((e) => e.type === 'hit').sort((a, b) => a.t - b.t);
  const first = hits.find((e) => e.a === 0 || e.b === 0);
  const pots = w.events.filter((e) => e.type === 'pot');
  // cue-ball position at first contact (the "ghost ball")
  let ghost = null;
  if (first) { const p = paths[0]; ghost = p.reduce((best, q) => best, p[0]); }
  const cueEnd = w.balls[0].pocketed ? null : [w.balls[0].x, w.balls[0].y];
  return { paths, events: w.events, firstContact: first ? (first.a === 0 ? first.b : first.a) : null, firstT: first ? first.t : null, pots, cueEnd, ghost, duration: t };
}

/** Central prediction plus two aim-error variants, so the caller can draw a cone of likely outcomes. */
export function predictAim(L, W, tracks, angle, speed, spread = 0.011) {
  const main = predictOnce(L, W, tracks, angle, speed);
  const lo = predictOnce(L, W, tracks, angle - spread, speed, 3);
  const hi = predictOnce(L, W, tracks, angle + spread, speed, 3);
  // ghost-ball spot: where the cue ball stood at first contact (path point nearest the contact time)
  if (main.firstT !== null) {
    const p = main.paths[0]; const idx = Math.min(p.length - 1, Math.round(main.firstT * 30));
    main.ghost = p[idx];
  }
  return { main, lo, hi };
}
