// Self-test: unit tests for rules/geometry, then a full simulator -> camera image -> vision -> tracker -> rules run
// compared against the simulator's ground truth. Results are written into <pre id="out"> as text.
import { Game, buildShotRecord } from './rules.js';
import { hungarian, solveHomography, applyH, mulberry32 } from './geometry.js';
import { SimGame, TABLES } from './sim.js';
import { SimCamera } from './render.js';
import { Pipeline } from './pipeline.js';
import { classify } from './vision.js';

const q = new URLSearchParams(location.search);
const P = (k, d) => (q.has(k) ? +q.get(k) : d);
const out = document.getElementById('out');
const lines = [];
const say = (s) => { lines.push(s); out.textContent = lines.join('\n'); };
let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; say('  FAIL: ' + msg); } };

// ---------------------------------------------------------------- unit tests
function unit() {
  say('== unit tests');
  const h = hungarian([[4, 1, 3], [2, 0, 5], [3, 2, 2]], 3, 3);
  ok(h.join() === '1,0,2', 'hungarian ' + h.join());
  const H = solveHomography([[0, 0], [1, 0], [1, 1], [0, 1]], [[10, 10], [50, 12], [48, 60], [8, 55]]);
  const p = applyH(H, 1, 1); ok(Math.abs(p[0] - 48) < 1e-6 && Math.abs(p[1] - 60) < 1e-6, 'homography');

  const rec = (o) => buildShotRecord(o.events || [], !!o.isBreak);
  const pot = (id, t = 1) => ({ type: 'pot', t, id, pocket: 0 });
  const hit = (a, b, t = 0.5) => ({ type: 'hit', t, a, b });
  const rail = (id, t = 0.8) => ({ type: 'rail', t, id });
  const brk = (rails) => { const e = [hit(0, 1, 0.1)]; for (const id of rails) e.push(rail(id, 0.2)); return e; };

  let g = new Game(); let r;
  r = g.evaluate(rec({ isBreak: true, events: brk([1, 2]) }));
  ok(r.foul && r.ballInHand && g.current === 1, 'weak break should foul');
  g = new Game();
  r = g.evaluate(rec({ isBreak: true, events: [...brk([1, 2, 3, 4]), pot(5)] }));
  ok(!r.foul && r.continues && g.current === 0 && g.tableOpen, 'legal break with pot continues, table open');
  r = g.evaluate(rec({ events: [hit(0, 10), pot(10), rail(0)] }));
  ok(!r.foul && r.assigned && g.players[0].group === 'stripes' && g.players[1].group === 'solids' && g.current === 0, 'group assignment');
  r = g.evaluate(rec({ events: [hit(0, 3), rail(3)] }));
  ok(r.foul && r.reasons[0].includes('Wrong ball first') && g.current === 1 && g.ballInHand, 'wrong first ball');
  r = g.evaluate(rec({ events: [hit(0, 4), pot(4), rail(0)] }));
  ok(!r.foul && r.continues && g.current === 1, 'p1 solids legal pot continues');
  r = g.evaluate(rec({ events: [hit(0, 4), rail(0)] }));
  ok(!r.foul && !r.continues && g.current === 0, 'miss passes turn');
  r = g.evaluate(rec({ events: [hit(0, 11), pot(0)] }));
  ok(r.foul && r.reasons.includes('Cue ball potted'), 'scratch');
  g.current = 1;
  r = g.evaluate(rec({ events: [hit(0, 6)] }));
  ok(r.foul && r.reasons.includes('No rail after contact'), 'no rail');
  r = g.evaluate(rec({ events: [] }));
  ok(r.foul && r.reasons[0] === 'No ball contacted', 'no contact');
  // win: p0 clears stripes then pots 8
  g = new Game(); g.breakDone = true; g.tableOpen = false; g.players[0].group = 'stripes'; g.players[1].group = 'solids';
  for (const i of [9, 10, 11, 12, 13, 14, 15]) g.down.add(i);
  r = g.evaluate(rec({ events: [hit(0, 8), pot(8), rail(0)] }));
  ok(r.gameOver && g.winner === 0, '8 ball win');
  g = new Game(); g.breakDone = true; g.tableOpen = false; g.players[0].group = 'stripes'; g.players[1].group = 'solids';
  r = g.evaluate(rec({ events: [hit(0, 9), pot(9), pot(8), rail(0)] }));
  ok(r.gameOver && g.winner === 1, '8 ball early loses');
  g = new Game();
  r = g.evaluate(rec({ isBreak: true, events: [...brk([1, 2, 3, 4]), pot(8)] }));
  ok(r.rerack && !r.gameOver, '8 on break re-racks');
  say(fails ? `   unit: ${fails} failure(s)` : '   unit: all passed');
}

// ---------------------------------------------------------------- integration
function sortedEq(a, b) { return JSON.stringify([...a].sort((x, y) => x - y)) === JSON.stringify([...b].sort((x, y) => x - y)); }
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : 'n/a');
function stats(arr) {
  if (!arr.length) return 'n/a';
  const s = arr.slice().sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return `mean ${mean.toFixed(2)}  p95 ${s[Math.floor(s.length * 0.95)].toFixed(2)}  max ${s[s.length - 1].toFixed(2)}  (n=${s.length})`;
}

async function integration() {
  const table = q.get('table') || '9ft', seconds = P('seconds', 60), seed = P('seed', 1);
  say(`== simulator run: table=${table} seconds=${seconds} seed=${seed} noise=${P('noise', 2.6)} shadow=${P('shadow', 0.22)}`);
  const sim = new SimGame({ table, seed, mistakes: P('mistakes', 0.07), skill: P('skill', 1), person: P('person', 1) });
  const DR = q.has('drill') ? { ball: 5, pocket: P('pocket', 1), zone: { x: P('zx', 1.45), y: P('zy', 0.5), r: 0.15 } } : null;
  if (DR) {
    const w = sim.world, b = w.balls[DR.ball], c = w.balls[0];
    c.x = P('cx', 0.5); c.y = P('cy', 0.7); b.x = P('bx', 1.0); b.y = P('by', 0.45);
    sim.isBreak = false; sim.drillTarget = { ball: DR.ball, pocket: DR.pocket }; sim.drillHome = { cue: [c.x, c.y], ball: [b.x, b.y] };
  }
  const cam = new SimCamera(sim, { noise: P('noise', 2.6), shadow: P('shadow', 0.22), rotDeg: P('rot', 2.3) });
  const pipe = new Pipeline(table, { vision: q.has('warp') ? { warpW: P('warp', 800) } : {} });
  if (q.has('drop')) pipe.dropRate = P('drop', 0.1);
  if (q.has('phys')) { const [pa, pb, pe] = q.get('phys').split(',').map(Number); sim.world.phys = { a: pa, b: pb, E: pe, decel(s) { return this.a + this.b * s; } }; window.__tp = { a: pa, b: pb, E: pe }; }
  const dt = 1 / 30, r = sim.world.r;

  let img = cam.render();
  const cal = pipe.calibrate(img);
  ok(!!cal, 'auto-detect found the table');
  if (!cal) return;
  // calibration accuracy vs known corners
  const L = sim.world.L, W = sim.world.W;
  const truthQuad = [[0, 0], [L, 0], [L, W], [0, W]].map(([x, y]) => cam.worldToImg(x, y));
  const cornerErr = cal.quad.map((p, i) => Math.hypot(p[0] - truthQuad[i][0], p[1] - truthQuad[i][1]));
  say(`   detected quad ${JSON.stringify(cal.quad.map((p) => p.map((v) => +v.toFixed(1))))}\n   truth quad    ${JSON.stringify(truthQuad.map((p) => p.map((v) => +v.toFixed(1))))} aspectErr ${cal.aspectErr}`);
  say(`   calibration corner error px: ${cornerErr.map((e) => e.toFixed(2)).join(', ')}  (confidence ${cal.confidence.toFixed(2)})`);
  ok(Math.max(...cornerErr) < 4, 'calibration within 4px');

  const st = pipe.start(img, 0);
  if (DR) pipe.setDrill(DR);
  // identity accuracy at the rack
  let idOk = 0;
  for (const tr of pipe.tracker.tracks) {
    if (tr.status !== 'active') continue;
    const tb = sim.world.balls[tr.id];
    if (Math.hypot(tb.x - tr.x, tb.y - tr.y) < r) idOk++;
  }
  say(`   rack hough: edges=${pipe.vision.ne} votes=${pipe.vision.houghVotes} T=${pipe.vision.T.toFixed(1)}`);
  for (const b of sim.world.balls) {
    let bd = null, bdist = 1e9; for (const d of st.dets) { const dd = Math.hypot(d.x - b.x, d.y - b.y); if (dd < bdist) { bdist = dd; bd = d; } }
    if (!bd) continue;
    const top = Array.from(bd.scores).map((v, i) => [v, i]).sort((a, c) => c[0] - a[0]).slice(0, 3).map(([v, i]) => `${i}:${v.toFixed(2)}`).join(' ');
    const f = bd.feat; const trk = pipe.tracker.tracks.find((t) => t.status === 'active' && Math.hypot(t.x - bd.x, t.y - bd.y) < 0.001);
    if (!trk || trk.id !== b.id) say(`   ID MISMATCH truth ${b.id} got ${trk ? trk.id : '-'} | top ${top} | white ${f.white.toFixed(2)} dark ${f.dark.toFixed(2)} chroma ${f.chroma.toFixed(2)} hue ${f.hue.toFixed(0)} sat ${f.sat.toFixed(2)} val ${f.val.toFixed(2)}`);
  }
  say(`   rack: ${st.dets.length} balls detected, ${idOk}/16 identities correct at init`);
  ok(st.dets.length === 16 && idOk >= 15, 'rack identification');
  const conf = [];
  for (const tr of pipe.tracker.tracks) { if (tr.status !== 'active') continue; const tb = sim.world.balls[tr.id]; void tb; }

  const M = { aimBug: [], aimFrames: 0, aimDet: 0, aimErr: [], hidden: 0, hiddenKept: 0, hiddenLost: 0, personFrames: 0, votes: [], bests: [], recallRest: [0, 0], recallMove: [0, 0], recallOccl: [0, 0], errRest: [], errMove: [], idRest: [0, 0], idMove: [0, 0], extra: 0, frames: 0, tRender: 0, tProc: 0 };
  const potsTruth = [], potsTrk = [], dbgTrk = [], spur = [], idLog = [];
  let t = 0;
  const nudges = [], dists = []; let nextNudge = P('nudge', 0) ? P('nudge', 0) : 1e9;
  const frames = Math.round(seconds / dt);
  for (let f = 1; f <= frames; f++) {
    sim.step(dt); t += dt;
    if (t > nextNudge && sim.state === 'idle' && sim.stateT < 0.3) {
      const ws = sim.world.balls.filter((b) => b.id > 0 && !b.pocketed);
      const b = ws[Math.floor(sim.rng() * ws.length)];
      for (let k = 0; k < 20 && b; k++) {
        const a = sim.rng() * 6.283, d = 0.03 + 0.03 * sim.rng(), ox = b.x, oy = b.y;
        const nx = ox + Math.cos(a) * d, ny = oy + Math.sin(a) * d;
        if (nx < 0.08 || ny < 0.08 || nx > sim.world.L - 0.08 || ny > sim.world.W - 0.08) continue;
        if (sim.world.balls.some((o) => o !== b && !o.pocketed && Math.hypot(o.x - nx, o.y - ny) < 0.07)) continue;
        sim.nudge(b.id, nx - ox, ny - oy); nudges.push({ t, id: b.id, from: [ox, oy], to: [nx, ny] }); break;
      }
      nextNudge = t + P('nudge', 8);
    }
    let t0 = performance.now();
    img = cam.render();
    let t1 = performance.now();
    const o = pipe.process(img, t);
    if (q.has('noaudit')) pipe.auditing = false;
    if (q.has('inject')) {
      const J = (window.__inj ||= { next: 14, n: 0, items: [] }), T = pipe.tracker, rr = pipe.tracker.r;
      if (pipe.tracker.started && !sim.world.moving() && !sim.person.on && t > J.next) {
        const act = T.tracks.filter((tr) => tr.status === 'active' && tr.rest && tr.id > 0 && tr.missing === 0), gone = T.tracks.filter((tr) => tr.status === 'pocketed' && tr.id > 0 && tr.id !== 8);
        const kind = J.n % 2 === 0 ? 'phantom' : 'swap';
        if (kind === 'phantom' && gone.length) {
          const tr = gone[0]; let x, y, ok = false; for (let k = 0; k < 80 && !ok; k++) { x = 0.25 + 1.4 * Math.random() * (sim.world.L / 2.54); y = 0.2 + 0.85 * Math.random() * (sim.world.W / 1.27); ok = sim.world.balls.every((b) => b.pocketed || Math.hypot(b.x - x, b.y - y) > 0.2); }
          if (ok) { Object.assign(tr, { status: 'active', x, y, restX: x, restY: y, rest: true, svx: 0, svy: 0, rv: [0, 0], rvPrev: [0, 0], prev: [x, y], hist: [[x, y]], missing: 0, lastT: t, pocket: -1 }); J.items.push({ kind, id: tr.id, t0: t, done: null }); J.n++; J.next = t + 14; }
        } else if (kind === 'swap' && act.length >= 6) {
          const a = act[Math.floor(Math.random() * act.length)]; const b = act.filter((x) => x !== a && Math.hypot(x.x - a.x, x.y - a.y) > 0.25)[0];
          if (b) { for (const k of ['x', 'y', 'restX', 'restY']) { const tmp = a[k]; a[k] = b[k]; b[k] = tmp; } a.prev = [a.x, a.y]; b.prev = [b.x, b.y]; a.hist = [[a.x, a.y]]; b.hist = [[b.x, b.y]]; J.items.push({ kind, id: a.id, id2: b.id, t0: t, done: null }); J.n++; J.next = t + 14; }
        } else J.next = t + 3;
      }
      for (const it of J.items) if (it.done === null) {
        if (it.kind === 'phantom') { if (T.tracks[it.id].status !== 'active') it.done = t - it.t0; }
        else { const A = T.tracks[it.id], B = T.tracks[it.id2], ta = sim.world.balls[it.id], tb = sim.world.balls[it.id2]; if (A.status === 'active' && B.status === 'active' && Math.hypot(A.x - ta.x, A.y - ta.y) < rr && Math.hypot(B.x - tb.x, B.y - tb.y) < rr) it.done = t - it.t0; }
      }
    }
    for (const e of o.events) if (e.type === 'disturbed') dists.push({ t, id: e.id, from: e.from, to: e.to });
    if (q.has('debug') && t > P('d0', 0.6) && t < P('d1', 1.3)) { const c = pipe.tracker.tracks[0], tb = sim.world.balls[0]; const dd = o.dets.filter((d) => Math.hypot(d.x - tb.x, d.y - tb.y) < 0.06); dbgTrk.push(`T ${t.toFixed(2)} cue trk(${(c.x*1000).toFixed(1)},${(c.y*1000).toFixed(1)}) rest=${c.rest} miss=${c.missing} sv=${Math.hypot(c.svx,c.svy).toFixed(2)} truth(${(tb.x*1000).toFixed(1)},${(tb.y*1000).toFixed(1)}) dets near: ${dd.map((d) => '(' + (d.x*1000).toFixed(1) + ',' + (d.y*1000).toFixed(1) + ' ' + d.cov.toFixed(2) + ')').join(' ')} state=${sim.state}`); }
    if (q.has('debug')) { for (const e of o.events) if (e.type !== 'shotEnd') dbgTrk.push(`T ${t.toFixed(2)} trk ${e.type} ${e.a ?? e.id ?? ''} ${e.b ?? ''} (evt t=${(e.t ?? 0).toFixed(2)})${e.type === 'pot' ? ` at (${(e.x*1000).toFixed(0)},${(e.y*1000).toFixed(0)}) speed ${e.speed.toFixed(2)} missing ${e.missing} state=${sim.state}` : ''}`); for (const e of sim.world.events) if (e._seen !== 1) { e._seen = 1; dbgTrk.push(`T ${t.toFixed(2)} TRUTH ${e.type} ${e.a ?? e.id} ${e.b ?? ''} (t=${(e.t).toFixed(2)}, v=${(e.v||0).toFixed(2)})`); } }
    const t2 = performance.now();
    M.tRender += t1 - t0; M.tProc += t2 - t1; M.frames++;
    // per-frame comparison
    const truth = sim.world.balls.filter((b) => !b.pocketed);
    const dets = o.dets;
    if (sim.person.on) M.personFrames++;
    const pairs = [];
    for (let i = 0; i < truth.length; i++) for (let j = 0; j < dets.length; j++) pairs.push([Math.hypot(truth[i].x - dets[j].x, truth[i].y - dets[j].y), i, j]);
    pairs.sort((a, b) => a[0] - b[0]);
    const ut = new Set(), ud = new Set(); const matchT = new Map();
    for (const [d, i, j] of pairs) { if (d > 0.9 * r) break; if (ut.has(i) || ud.has(j)) continue; ut.add(i); ud.add(j); matchT.set(i, d); }
    truth.forEach((b, i) => {
      const moving = Math.hypot(b.vx, b.vy) > 0.02;
      const hid = sim.occludes(b.x, b.y, r * 0.45);
      if (hid) { M.hidden++; const trk = pipe.tracker.tracks[b.id]; if (trk.status === 'active' && Math.hypot(trk.x - b.x, trk.y - b.y) < r) M.hiddenKept++; if (trk.status === 'pocketed') M.hiddenLost++; }
      const k = hid ? M.recallOccl : moving ? M.recallMove : M.recallRest;
      k[1]++; if (ut.has(i)) { k[0]++; (moving ? M.errMove : M.errRest).push(matchT.get(i) * 1000); }
    });
    // what is DRAWN: the old display (every active track) versus the table model, scored against the truth
    { const mm = new Map(pipe.model.view().map((b) => [b.id, b]));
      truth.forEach((b) => {
        const moving = Math.hypot(b.vx, b.vy) > 0.02, key = sim.occludes(b.x, b.y, r * 0.45) ? 'occl' : moving ? 'move' : 'rest';
        const tr = pipe.tracker.tracks[b.id], mb = mm.get(b.id);
        const slot = (M.disp ||= { old: { rest: [0, 0], move: [0, 0], occl: [0, 0] }, mod: { rest: [0, 0], move: [0, 0], occl: [0, 0] }, errOld: [], errMod: [], phantom: 0, shownFrames: 0 });
        slot.old[key][1]++; slot.mod[key][1]++;
        if (tr.status === 'active' && tr.missing === 0 && Math.hypot(tr.x - b.x, tr.y - b.y) < r) { slot.old[key][0]++; if (key === 'rest') slot.errOld.push(Math.hypot(tr.x - b.x, tr.y - b.y) * 1000); }
        if (mb) { const e = Math.hypot(mb.x - b.x, mb.y - b.y); if (e < r) { slot.mod[key][0]++; if (key === 'rest') slot.errMod.push(e * 1000); } }
      });
      const slot = M.disp; if (slot) { slot.phantom += [...mm.values()].filter((b) => sim.world.balls[b.id].pocketed).length; slot.shownFrames++; } }
    // forecast quality: sample the model's forecast while balls move, then score it when the real balls have stopped
    { const FQ = (M.fq ||= { pend: [], bins: { '<0.5s': [], '0.5-1s': [], '1-2s': [], '>2s': [], 'break': [] }, settles: 0, tp: 0, fp: 0, fn: 0, n: 0, wasMoving: false });
      const moving = sim.world.moving();
      if (moving && pipe.model.anyMoving() && M.frames % 6 === 0) {
        const fc = pipe.model.forecast(6), en = pipe.model.ensemble(10, 6, mulberry32(M.frames));
        if (fc) FQ.pend.push({ t, fc, en, start: pipe.model.balls.map((b) => [b.x, b.y, b.mode]), potted: new Set(sim.world.balls.filter((b) => b.pocketed).map((b) => b.id)) });
      }
      if (FQ.wasMoving && !moving && FQ.pend.length) {
        for (const f of FQ.pend) {
          const predicted = new Set(f.fc.pots.map((e) => e.id)), actual = new Set(sim.world.balls.filter((b) => b.pocketed && !f.potted.has(b.id)).map((b) => b.id));
          for (const id of predicted) { if (actual.has(id)) FQ.tp++; else FQ.fp++; } for (const id of actual) if (!predicted.has(id)) FQ.fn++;
          { const E = (FQ.en ||= { tp: 0, fp: 0, fn: 0, bins: { '<0.5s': [], '0.5-1s': [], '1-2s': [], '>2s': [], 'break': [] }, calib: [[0, 0], [0, 0], [0, 0], [0, 0]] }), pe = new Set(Object.keys(f.en.potProb).filter((k) => f.en.potProb[k] >= 0.5).map(Number));
            for (const id of pe) { if (actual.has(id)) E.tp++; else E.fp++; } for (const id of actual) if (!pe.has(id)) E.fn++;
            for (const k in f.en.potProb) { const pr = f.en.potProb[k], bk = Math.min(3, Math.floor(pr * 4)); if (pr > 0) { E.calib[bk][1]++; if (actual.has(+k)) E.calib[bk][0]++; } } }
          const ahead = t - f.t, bin = FQ.settles === 0 ? 'break' : ahead < 0.5 ? '<0.5s' : ahead < 1 ? '0.5-1s' : ahead < 2 ? '1-2s' : '>2s';
          for (const b of sim.world.balls) {
            if (b.pocketed) continue; const st = f.start[b.id], pr = f.fc.rest[b.id]; if (!pr || st[2] === 'absent') continue;
            const moved = Math.hypot(b.x - st[0], b.y - st[1]) > 0.02 || Math.hypot(pr[0] - st[0], pr[1] - st[1]) > 0.02; if (!moved) continue;
            FQ.bins[bin].push(Math.hypot(b.x - pr[0], b.y - pr[1]) * 1000); FQ.n++;
            { const md = f.en.mid[b.id]; if (md) FQ.en.bins[bin].push(Math.hypot(b.x - md[0], b.y - md[1]) * 1000); }
          }
        }
        FQ.pend = []; FQ.settles++;
      }
      FQ.wasMoving = moving; }
    M.extra += dets.length - ud.size;
    if (sim.state === 'aim' || sim.state === 'stroke') { M.aimFrames++; const ai = pipe.aimInfo; if (ai) { M.aimDet++; let e = Math.abs(((ai.angle - sim.stick.angle + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * 180 / Math.PI; M.aimErr.push(e); if (e > 20 && q.has('aimbug') && M.aimBug.length < 14) M.aimBug.push(`t=${t.toFixed(2)} state=${sim.state} est=${(ai.angle*180/Math.PI).toFixed(0)} truth=${(sim.stick.angle*180/Math.PI).toFixed(0)} conf=${ai.conf} tip=${(ai.tip*1000)|0}mm cue=(${(sim.world.balls[0].x*1000)|0},${(sim.world.balls[0].y*1000)|0}) lean=${sim.person.lean.toFixed(2)}`); } }
    dets.forEach((d, j) => { if (ud.has(j)) { M.votes.push(d.votes); M.bests.push(d.best); } });
    if (q.has('spur')) dets.forEach((d, j) => { if (!ud.has(j) && spur.length < 25) spur.push(`t=${t.toFixed(2)} (${(d.x*1000).toFixed(0)},${(d.y*1000).toFixed(0)}) votes=${Math.round(d.votes)} cov=${d.cov.toFixed(2)} best=${d.best.toFixed(2)} white=${d.feat.white.toFixed(2)} state=${sim.state}`); });
    // ID accuracy of tracks
    for (const tr of pipe.tracker.tracks) {
      if (tr.status !== 'active' || tr.missing > 0) continue;
      let bi = -1, bd = 1e9;
      for (const b of truth) { const d = Math.hypot(b.x - tr.x, b.y - tr.y); if (d < bd) { bd = d; bi = b.id; } }
      if (bd > 1.5 * r) continue;
      const k = tr.rest ? M.idRest : M.idMove; k[1]++; if (bi === tr.id) k[0]++; else if (q.has('idbug') && idLog.length < 12) idLog.push(`t=${t.toFixed(2)} track ${tr.id} sits on truth ball ${bi} at (${(tr.x*1000)|0},${(tr.y*1000)|0}) rest=${tr.rest} state=${sim.state} person=${sim.person.on}`);
    }
    for (const e of sim.world.events) if (e.type === 'pot' && !potsTruth.some((p) => p.t === e.t && p.id === e.id)) potsTruth.push(e);
    if (f % 600 === 0) await new Promise((res) => setTimeout(res, 0));
    if (f % 300 === 0) say(`   …${(f * dt).toFixed(0)}s sim, shots truth=${sim.truthLog.length} tracker=${pipe.results.length}`);
  }

  if (q.has('debug')) for (const l of dbgTrk.slice(0, P('dbgn', 120))) say('   ' + l);
  for (const l of spur) say('   SPUR ' + l);
  for (const l of idLog) say('   IDBUG ' + l);
  say('-- detection / tracking');
  say(`   recall at rest      ${pct(M.recallRest[0], M.recallRest[1])}  (${M.recallRest[0]}/${M.recallRest[1]})`);
  say(`   recall moving       ${pct(M.recallMove[0], M.recallMove[1])}  (${M.recallMove[0]}/${M.recallMove[1]})`);
  say(`   player in view ${(100 * M.personFrames / M.frames).toFixed(0)}% of frames; ball-frames hidden by player/stick/hand: ${M.hidden}; still detected anyway ${pct(M.recallOccl[0], M.recallOccl[1])}`);
  say(`   hidden balls whose track kept the right place: ${pct(M.hiddenKept, M.hidden)}; hidden balls wrongly marked potted: ${M.hiddenLost}`);
  { const v = M.votes.slice().sort((a, b) => a - b), bs = M.bests.slice().sort((a, b) => a - b); say(`   hough votes of true balls: min ${v[0]|0} p1 ${v[Math.floor(v.length*0.01)]|0} p5 ${v[Math.floor(v.length*0.05)]|0} median ${v[v.length>>1]|0}; class score min ${bs[0].toFixed(2)} p1 ${bs[Math.floor(bs.length*0.01)].toFixed(2)} p5 ${bs[Math.floor(bs.length*0.05)].toFixed(2)}`); }
  say(`   spurious detections ${(M.extra / M.frames).toFixed(3)} per frame`);
  if (M.disp) { const D = M.disp, p = (k) => pct(k[0], k[1]); say('-- what is drawn: old (solid only while the track is currently seen) vs table model, ball shown at the right place'); say(`   at rest   old ${p(D.old.rest)}   model ${p(D.mod.rest)}`); say(`   moving    old ${p(D.old.move)}   model ${p(D.mod.move)}`); say(`   hidden    old ${p(D.old.occl)}   model ${p(D.mod.occl)}`); say(`   rest position error mm: old ${stats(D.errOld)} | model ${stats(D.errMod)}`); say(`   potted balls still drawn by the model: ${D.phantom} ball-frames (${(D.phantom / D.shownFrames).toFixed(3)} per frame)`); }
  if (M.fq && M.fq.n) { const F = M.fq; say('-- forecast: predicted resting spot of each moving ball vs where it really stopped (mm), by how far ahead the forecast looked'); for (const k of Object.keys(F.bins)) if (F.bins[k].length) say(`   ${k.padEnd(7)} ${stats(F.bins[k])}`); say(`   pots predicted (single run): right ${F.tp}, wrong ${F.fp}, missed ${F.fn}`); if (F.en) { for (const k of Object.keys(F.en.bins)) if (F.en.bins[k].length) say(`   ensemble ${k.padEnd(7)} ${stats(F.en.bins[k])}`); say(`   pots predicted (ensemble >=50%): right ${F.en.tp}, wrong ${F.en.fp}, missed ${F.en.fn}`); say(`   pot probability calibration (said 0-25/25-50/50-75/75-100% -> actually potted): ${F.en.calib.map((c) => c[1] ? Math.round(100 * c[0] / c[1]) + '% of ' + c[1] : '-').join(' | ')}`); } }
  if (pipe.fitter) { const fr = pipe.fitter.result(), tp = window.__tp || { a: 0.085, b: 0.04, E: 0.65 }; say(`-- table calibration (physics fitted from the tracked motion)\n   true  a=${tp.a} b=${tp.b} E=${tp.E}\n   fit   a=${fr.a.toFixed(3)} E=${fr.E.toFixed(2)}   from ${fr.nDecel} straight legs, ${fr.nBounce} cushion bounces (decel ${fr.okDecel ? 'ok' : 'too little data'}, bounce ${fr.okBounce ? 'ok' : 'too little data'})`); }
  if (window.__inj) { const items = window.__inj.items, rep = (k) => { const a = items.filter((i) => i.kind === k), d = a.filter((i) => i.done !== null); return `${k}: injected ${a.length}, repaired ${d.length}${d.length ? ` (took ${d.map((i) => i.done.toFixed(1)).join('s, ')}s)` : ''}`; }; say(`-- table audit (faults injected into the tracker at rest)\n   ${rep('phantom')}\n   ${rep('swap')}\n   audit actions: ${pipe.audit.actions.map((a) => a.kind).join(', ') || 'none'}`); }
  say(`   position error mm, rest:   ${stats(M.errRest)}`);
  say(`   position error mm, moving: ${stats(M.errMove)}`);
  say(`   track identity correct: rest ${pct(M.idRest[0], M.idRest[1])}, moving ${pct(M.idMove[0], M.idMove[1])}`);
  for (const l of M.aimBug) say('   AIMBUG ' + l);
  say(`   aim (stick) detected in ${pct(M.aimDet, M.aimFrames)} of aiming frames; angle error deg: ${stats(M.aimErr)}`);
  { const hit = nudges.filter((n) => dists.some((d) => d.id === n.id && d.t > n.t && d.t < n.t + 3 && Math.hypot(d.to[0] - n.to[0], d.to[1] - n.to[1]) < 0.01 && Math.hypot(d.from[0] - n.from[0], d.from[1] - n.from[1]) < 0.01));
    const fp = dists.filter((d) => !nudges.some((n) => n.id === d.id && d.t > n.t && d.t < n.t + 3));
    say(`   disturbed balls: ${hit.length}/${nudges.length} nudges detected with the right from/to; false alarms ${fp.length}`);
    for (const d of fp.slice(0, 6)) say(`   FALSE-DISTURB t=${d.t.toFixed(2)} ball ${d.id} (${(d.from[0]*1000)|0},${(d.from[1]*1000)|0}) -> (${(d.to[0]*1000)|0},${(d.to[1]*1000)|0})`); }
  if (DR) {
    const d = pipe.drill, L = sim.drillLog || [];
    const tMade = L.filter((x) => x.potted).length, tZone = L.filter((x) => x.cue && Math.hypot(x.cue[0] - DR.zone.x, x.cue[1] - DR.zone.y) <= DR.zone.r).length;
    const n = Math.min(L.length, d.hist.length);
    let agree = 0; for (let i = 0; i < n; i++) { const a = d.hist[i], t = L[i]; const tz = !!(t.cue && Math.hypot(t.cue[0] - DR.zone.x, t.cue[1] - DR.zone.y) <= DR.zone.r); if (a.potted === t.potted && a.inZone === tz) agree++; }
    say(`   drill truth cue stops: ${L.slice(0, 6).map((x) => x.cue ? '(' + x.cue[0].toFixed(2) + ',' + x.cue[1].toFixed(2) + ')' : 'pot').join(' ')}`);
    say(`   drill: attempts truth ${L.length} / tracker ${d.attempts}; potted truth ${tMade} / tracker ${d.made}; in zone truth ${tZone} / tracker ${d.zoneHits}; per-attempt agreement ${agree}/${n}; cut ${d.hist[0] ? d.hist[0].cut : '-'} deg`);
  }
  say(`   time per frame: render ${(M.tRender / M.frames).toFixed(1)} ms (sim only), vision+tracker ${(M.tProc / M.frames).toFixed(1)} ms`);

  say('-- shots and rules');
  const nT = sim.truthLog.length, nK = pipe.results.length;
  say(`   shots: truth ${nT}, tracker ${nK}`);
  let fcOk = 0, potOk = 0, railOk = 0, snapOk = 0, n = Math.min(nT, nK);
  const gT = new Game(); const gK = new Game();
  void gT; void gK;
  for (let i = 0; i < n; i++) {
    const a = sim.truthLog[i].rec, b = pipe.results[i].rec;
    if (a.firstContact === b.firstContact) fcOk++; else say(`   shot ${i + 1}: first contact truth=${a.firstContact} tracker=${b.firstContact}`);
    if (sortedEq(a.pots, b.pots)) potOk++; else say(`   shot ${i + 1}: pots truth=[${a.pots}] tracker=[${b.pots}]`);
    if (a.railAfterContact === b.railAfterContact) railOk++; else say(`   shot ${i + 1}: rail-after-contact truth=${a.railAfterContact} tracker=${b.railAfterContact}`);
    const ra = sim.truthLog[i].res, rb = pipe.results[i].res;
    if (ra.foul === rb.foul && ra.next === rb.next) snapOk++; else say(`   shot ${i + 1}: outcome truth foul=${ra.foul} next=${ra.next} [${ra.message}] vs tracker foul=${rb.foul} next=${rb.next} [${rb.message}]`);
  }
  say(`   first contact correct ${pct(fcOk, n)}, pocketed set correct ${pct(potOk, n)}, rail-after-contact correct ${pct(railOk, n)}`);
  say(`   rules outcome (foul + whose turn) agrees ${pct(snapOk, n)}`);
  ok(nK >= nT - 1 && nK <= nT + 1, 'shot counts match');
  say(fails ? `RESULT: ${fails} failure(s)` : 'RESULT: all checks passed');

  // visuals for the screenshot
  const raw = document.createElement('canvas'); raw.width = cam.w; raw.height = cam.h; raw.getContext('2d').putImageData(img, 0, 0);
  raw.style.width = '480px';
  const warp = document.createElement('canvas'); warp.width = pipe.vision.ww; warp.height = pipe.vision.wh;
  warp.getContext('2d').putImageData(new ImageData(pipe.vision.data, pipe.vision.ww, pipe.vision.wh), 0, 0);
  const wc = warp.getContext('2d'); wc.strokeStyle = '#0f0'; wc.lineWidth = 2;
  for (const d of pipe.lastDets) { wc.beginPath(); wc.arc(d.px, d.py, pipe.vision.r, 0, 7); wc.stroke(); }
  warp.style.width = '480px';
  const mk = document.createElement('canvas'); mk.width = pipe.vision.ww; mk.height = pipe.vision.wh;
  const mi = new ImageData(pipe.vision.ww, pipe.vision.wh); for (let i = 0; i < pipe.vision.fg2.length; i++) { const v = pipe.vision.fg2[i] ? 255 : 0, w = 0; mi.data[i * 4] = v; mi.data[i * 4 + 1] = v ? w : 0; mi.data[i * 4 + 2] = 0; mi.data[i * 4 + 3] = 255; }
  mk.getContext('2d').putImageData(mi, 0, 0); mk.style.width = '480px';
  document.body.append(raw, warp, mk);
  document.title = 'DONE ' + (fails ? 'FAIL' : 'OK');
}

(async () => {
  try {
    unit();
    if (!q.has('unitonly')) await integration();
  } catch (e) { say('EXCEPTION: ' + e.stack); document.title = 'DONE EXC'; }
})();
