// PocketBilliards: a deliberately cheesy arcade intro. A rack sits under a flickering neon title; tap and the cue ball breaks it,
// balls drop in the pockets with little score popups, and an 8-bit jingle plays. Skippable, once per session, off for tests.
import { BALLS, ballCss } from './ballset.js';

const TAGLINES = [
  "Rack 'em. Track 'em. Pocket 'em.",
  'Now with 100% more balls.',
  'Please keep your cue to yourself.',
  'Eight ball, corner pocket (hopefully).',
  "It's not the size of your cue, it's the camera on the ceiling.",
  'Fouls detected. Feelings not included.',
  'Chalk up another one!',
];

export function introWanted() {
  const q = new URLSearchParams(location.search);
  if (q.has('nointro') || q.get('intro') === '0') return false;
  if (q.has('intro')) return true;                       // ?intro=1 forces it
  if (navigator.webdriver) return false;                 // headless test runs
  for (const k of ['ff', 'nudge', 'profiles', 'cliptest', 'drill', 'hold']) if (q.has(k)) return false;
  try { if (sessionStorage.getItem('pb.intro') === '1') return false; } catch (e) { /* private mode */ }
  return true;
}

class Sound {
  constructor() { this.ctx = null; this.last = 0; }
  start() { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { this.ctx = null; } }
  tone(f, t0, dur, type = 'square', vol = 0.06, f2 = null) {
    const a = this.ctx; if (!a) return; const o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.setValueAtTime(f, a.currentTime + t0); if (f2) o.frequency.exponentialRampToValueAtTime(f2, a.currentTime + t0 + dur);
    g.gain.setValueAtTime(vol, a.currentTime + t0); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + t0 + dur);
    o.connect(g); g.connect(a.destination); o.start(a.currentTime + t0); o.stop(a.currentTime + t0 + dur + 0.02);
  }
  noise(dur, vol = 0.2, t0 = 0) {
    const a = this.ctx; if (!a) return; const n = Math.floor(a.sampleRate * dur), b = a.createBuffer(1, n, a.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
    const s = a.createBufferSource(), g = a.createGain(), f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
    s.buffer = b; g.gain.value = vol; s.connect(f); f.connect(g); g.connect(a.destination); s.start(a.currentTime + t0);
  }
  whack() { this.noise(0.25, 0.5); this.tone(90, 0, 0.18, 'sine', 0.25, 40); }
  click(speed) { const now = performance.now(); if (now - this.last < 35) return; this.last = now; this.tone(900 + Math.random() * 500, 0, 0.04, 'triangle', Math.min(0.07, 0.015 + speed * 0.0001)); }
  plink() { this.tone(660, 0, 0.12, 'square', 0.05, 330); this.tone(990, 0.07, 0.14, 'square', 0.04, 440); }
  jingle() { [262, 330, 392, 523, 392, 523, 659].forEach((f, i) => this.tone(f, i * 0.11, 0.16, 'square', 0.05)); this.tone(784, 0.8, 0.5, 'square', 0.05); }
}

/** Show the intro; resolves when the player starts or skips. */
export function playIntro() {
  return new Promise((resolve) => {
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const root = document.createElement('div'); root.id = 'intro';
    root.innerHTML = `<canvas></canvas>
      <div class="in-title"><div class="in-t1" id="inT1"></div><div class="in-t2" id="inT2"></div></div>
      <div class="in-tag" id="inTag"></div>
      <button class="in-go" id="inGo">&#9654; TAP TO BREAK</button>
      <button class="in-skip" id="inSkip">Skip</button>`;
    document.body.appendChild(root);
    const cv = root.querySelector('canvas'), ctx = cv.getContext('2d'), snd = new Sound();
    let W = 0, H = 0, dpr = 1, br = 14;
    const fit = () => { dpr = Math.min(2, window.devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px'; br = Math.max(11, Math.min(W, H) / 26); };
    fit(); addEventListener('resize', fit);

    // balls racked as a triangle with the apex pointing down at the cue ball
    const order = [1, 9, 2, 10, 8, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15];
    const balls = []; let k = 0, this_apexY = H * 0.72;
    const rackAt = () => { balls.length = 0; k = 0; const cx = W / 2, cy = H * 0.72, g = br * 2.04; this_apexY = cy; for (let row = 0; row < 5; row++) for (let i = 0; i <= row; i++) balls.push({ id: order[k++], x: cx + (i - row / 2) * g, y: cy - row * g * 0.866, vx: 0, vy: 0, alive: true }); balls.push({ id: 0, x: W / 2, y: H * 0.9, vx: 0, vy: 0, alive: true }); };
    rackAt();
    const pockets = () => [[0, 0], [W / 2, -br * 0.2], [W, 0], [0, H], [W / 2, H + br * 0.2], [W, H]];
    const pops = []; let score = 0, phase = 'wait', t = 0, shake = 0, tagI = 0, tagT = 0, finished = false, startedAt = 0;

    const t1 = root.querySelector('#inT1'), t2 = root.querySelector('#inT2'), tag = root.querySelector('#inTag'), go = root.querySelector('#inGo');
    const typeIn = (el, text, per, done) => { let i = 0; el.textContent = ''; const id = setInterval(() => { el.textContent = text.slice(0, ++i); if (i >= text.length) { clearInterval(id); done && done(); } }, per); return id; };
    typeIn(t1, 'POCKET', reduce ? 1 : 110, () => typeIn(t2, 'BILLIARDS', reduce ? 1 : 85));

    const finish = () => {
      if (finished) return; finished = true; try { sessionStorage.setItem('pb.intro', '1'); } catch (e) { /* ignore */ }
      root.classList.add('out'); removeEventListener('resize', fit);
      setTimeout(() => { root.remove(); resolve(); }, 450);
    };
    root.querySelector('#inSkip').onclick = (e) => { e.stopPropagation(); finish(); };

    const brk = () => {
      if (phase !== 'wait') return; phase = 'break'; snd.start(); snd.whack(); shake = 14; startedAt = t;
      const cue = balls[balls.length - 1]; cue.vx = (Math.random() - 0.5) * 60; cue.vy = -H * 1.9;
      go.classList.add('hide'); tag.classList.add('show'); tag.textContent = TAGLINES[0];
    };
    root.addEventListener('pointerdown', () => { if (phase === 'wait') brk(); else if (phase === 'ready') finish(); });
    go.onclick = (e) => { e.stopPropagation(); if (phase === 'wait') brk(); else if (phase === 'ready') finish(); };
    if (new URLSearchParams(location.search).has('introbreak')) setTimeout(brk, 1500);   // dev/test: break without a tap
    if (reduce) { phase = 'ready'; go.innerHTML = '&#9654; START'; tag.classList.add('show'); tag.textContent = TAGLINES[0]; }

    const popup = (x, y, txt) => pops.push({ x, y, txt, life: 1 });
    const step = (dt) => {
      const hit = pockets(), pr = br * 1.75;
      for (const b of balls) { if (!b.alive) continue; b.x += b.vx * dt; b.y += b.vy * dt; b.vx *= 0.9935; b.vy *= 0.9935; if (Math.hypot(b.vx, b.vy) < 6) b.vx = b.vy = 0; }
      for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
        const a = balls[i], c = balls[j]; if (!a.alive || !c.alive) continue;
        const dx = c.x - a.x, dy = c.y - a.y, d = Math.hypot(dx, dy), m = 2 * br; if (d >= m || d < 1e-6) continue;
        const nx = dx / d, ny = dy / d, ov = (m - d) / 2; a.x -= nx * ov; a.y -= ny * ov; c.x += nx * ov; c.y += ny * ov;
        const rv = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny; if (rv < 0) { a.vx += rv * nx; a.vy += rv * ny; c.vx -= rv * nx; c.vy -= rv * ny; snd.click(-rv); }
      }
      for (const b of balls) {
        if (!b.alive) continue;
        for (const [px, py] of hit) if (Math.hypot(b.x - px, b.y - py) < pr) {
          b.alive = false; if (b.id === 0) { popup(px, py, 'SCRATCH!'); score -= 50; } else { score += 100; popup(px, py, '+100'); } snd.plink(); shake = Math.max(shake, 5); break;
        }
        if (!b.alive) continue;
        if (b.x < br) { b.x = br; b.vx = Math.abs(b.vx) * 0.9; } if (b.x > W - br) { b.x = W - br; b.vx = -Math.abs(b.vx) * 0.9; }
        if (b.y < br) { b.y = br; b.vy = Math.abs(b.vy) * 0.9; } if (b.y > H - br) { b.y = H - br; b.vy = -Math.abs(b.vy) * 0.9; }
      }
    };

    const drawBall = (b) => {
      const def = BALLS[b.id], r = br; ctx.save(); ctx.translate(b.x, b.y); ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.clip();
      if (def.type === 'stripe') { ctx.fillStyle = '#f2efe6'; ctx.fillRect(-r, -r, 2 * r, 2 * r); ctx.fillStyle = ballCss(b.id); ctx.fillRect(-r, -r * 0.52, 2 * r, r * 1.04); }
      else { ctx.fillStyle = ballCss(b.id); ctx.fillRect(-r, -r, 2 * r, 2 * r); }
      const g = ctx.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r); g.addColorStop(0, 'rgba(255,255,255,.55)'); g.addColorStop(0.35, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,.4)');
      ctx.fillStyle = g; ctx.fillRect(-r, -r, 2 * r, 2 * r); ctx.restore();
      if (b.id > 0) { ctx.save(); ctx.translate(b.x, b.y); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, 0, r * 0.42, 0, 7); ctx.fill(); ctx.fillStyle = '#111'; ctx.font = `bold ${Math.round(r * 0.6)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(b.id, 0, 1); ctx.restore(); }
    };

    let last = performance.now(), raf = 0;
    const frame = (now) => {
      if (finished) return; raf = requestAnimationFrame(frame);
      const dt = Math.min(0.033, (now - last) / 1000); last = now; t += dt;
      if (phase !== 'wait' || !reduce) for (let s = 0; s < 3; s++) step(dt / 3);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const bg = ctx.createRadialGradient(W / 2, H * 0.45, 20, W / 2, H * 0.5, Math.max(W, H) * 0.75); bg.addColorStop(0, '#2a0f55'); bg.addColorStop(0.6, '#120626'); bg.addColorStop(1, '#05010d');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      // synthwave floor grid
      ctx.save(); ctx.strokeStyle = 'rgba(255,60,200,.22)'; ctx.lineWidth = 1; const hy = H * 0.62;
      for (let i = -12; i <= 12; i++) { ctx.beginPath(); ctx.moveTo(W / 2 + i * 8, hy); ctx.lineTo(W / 2 + i * W * 0.14, H); ctx.stroke(); }
      for (let i = 0; i < 9; i++) { const y = hy + ((i + (t * 0.6) % 1) / 9) ** 2 * (H - hy); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
      ctx.restore();
      const sx = shake > 0 ? (Math.random() - 0.5) * shake : 0, sy = shake > 0 ? (Math.random() - 0.5) * shake : 0; shake = Math.max(0, shake - 40 * dt);
      ctx.save(); ctx.translate(sx, sy);
      // pockets
      ctx.fillStyle = '#000'; for (const [px, py] of pockets()) { ctx.beginPath(); ctx.arc(px, py, br * 1.75, 0, 7); ctx.fill(); ctx.strokeStyle = 'rgba(0,255,230,.55)'; ctx.lineWidth = 2; ctx.stroke(); }
      for (const b of balls) if (b.alive) { ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(b.x + 3, b.y + 5, br, br * 0.8, 0, 0, 7); ctx.fill(); drawBall(b); }
      if (phase === 'wait') { const cue = balls[balls.length - 1]; ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.setLineDash([6, 6]); ctx.beginPath(); ctx.moveTo(cue.x, cue.y - br * 1.4); ctx.lineTo(cue.x, this_apexY + br * 1.5); ctx.stroke(); ctx.setLineDash([]); }
      for (const p of pops) { p.life -= dt * 0.8; p.y -= 40 * dt; ctx.globalAlpha = Math.max(0, p.life); ctx.fillStyle = p.txt[0] === '+' ? '#7dffb2' : '#ff6b6b'; ctx.font = `bold ${Math.round(br * 1.5)}px system-ui`; ctx.textAlign = 'center'; ctx.fillText(p.txt, Math.min(W - 40, Math.max(40, p.x)), Math.min(H - 20, Math.max(40, p.y))); ctx.globalAlpha = 1; }
      ctx.restore();
      while (pops.length && pops[0].life <= 0) pops.shift();
      // score
      if (phase !== 'wait') { ctx.fillStyle = '#ffd36b'; ctx.font = `bold ${Math.round(br * 1.1)}px ui-monospace, monospace`; ctx.textAlign = 'left'; ctx.fillText('SCORE ' + String(Math.max(0, score)).padStart(5, '0'), 14, H - 16); }
      // rotate taglines, and move on when the table has calmed down
      if (phase === 'break') {
        tagT += dt; if (tagT > 1.7) { tagT = 0; tagI = (tagI + 1) % TAGLINES.length; tag.textContent = TAGLINES[tagI]; }
        const calm = !balls.some((b) => b.alive && Math.hypot(b.vx, b.vy) > 8);
        if (t - startedAt > 2.2 && (calm || t - startedAt > 6)) { phase = 'ready'; snd.jingle(); go.innerHTML = '&#9654; PRESS START'; go.classList.remove('hide'); }
      }
      if (phase === 'ready' && t - startedAt > 16) finish();
    };
    raf = requestAnimationFrame(frame);
  });
}
