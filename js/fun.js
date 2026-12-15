// The fun layer: confetti and call-outs when a ball drops, achievement pop-ups with emblems, a colourful "party" theme, optional sounds.
// Self-contained: app.js only calls pot(), achieve(), win(), setParty(), setSound() and preview().
import { FAMILIES, tierName, tierClass } from './badges.js';

// ---- emblem art ------------------------------------------------------------------------------------------------------------------------------
// tier colours, low to high: bronze, silver, gold, ice, amethyst, rose
const TIER = [['#e0a070', '#7a4a26'], ['#eef2f6', '#7a8794'], ['#ffe27a', '#b8860b'], ['#9ff0ff', '#2a7ea8'], ['#d7a6ff', '#5b2a9c'], ['#ff9be0', '#9c2a6e']];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
// one icon per badge category (24x24, drawn in the tier's dark colour on a light plate)
const ICON = [
  '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M12 7v5.5l3.6 2.1" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',                       // time: clock
  '<path d="M7 4h10v4.5a5 5 0 0 1-10 0z M7 6H4v1.5a3.5 3.5 0 0 0 3.3 3.5 M17 6h3v1.5a3.5 3.5 0 0 1-3.3 3.5 M12 13.5V17 M8.5 20h7 M10 17h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',   // winning: trophy
  '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4.6" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',                 // shooting: target
  '<path d="M12.5 3c.6 3.2-2.3 4.6-3.4 7.2-.9 2.1-.3 3.5.6 4.4C8.4 14 7 12.5 7 10.3 4.9 12.4 4 14.7 4 16.6 4 19.6 7.4 21 12 21s8-1.4 8-4.9c0-3.4-2.4-5.2-3.6-7.6-.6 1.4-1.2 2.1-2.1 2.6.5-3-.2-6.4-1.8-8.1z" fill="currentColor"/>',            // runs: flame
  '<path d="M12 3l7 2.8v5.4c0 4.4-2.9 8-7 9.8-4.1-1.8-7-5.4-7-9.8V5.8z M8.6 12.2l2.5 2.5 4.4-4.9" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>',                                     // discipline: shield and tick
  '<path d="M5 9v6 M8 7v10 M16 7v10 M19 9v6 M8 12h8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',                                                                                                         // practice: weights
  '<path d="M5 5l9 9 M19 5l-9 9 M4 14l3 3 M20 14l-3 3 M12 14l-4 6 M12 14l4 6" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>',                                                                                  // rivalries: crossed swords
  '<path d="M12 3.2l2.5 5.3 5.8.8-4.2 4.1 1 5.8-5.1-2.7-5.1 2.7 1-5.8-4.2-4.1 5.8-.8z" fill="currentColor"/>',                                                                                                                                  // habits: star
];

let uid = 0;
/** An emblem as an SVG string: a faceted hexagon in the tier's colours, a stars ring that fills up with the tier, the category icon, and a roman-numeral ribbon. */
export function emblem(cat, tierIdx, tiers) {
  const cls = +tierClass(tierIdx, tiers).slice(1), [hi, lo] = TIER[cls], id = 'e' + (++uid);
  const stars = Math.min(5, cls + 1), numeral = ROMAN[Math.min(11, tierIdx)] || String(tierIdx + 1);
  const star = (cx, cy) => `<path transform="translate(${cx} ${cy}) scale(.34)" d="M0-5l1.5 3.3 3.5.4-2.6 2.4.7 3.5L0 2.8l-3.1 1.8.7-3.5-2.6-2.4 3.5-.4z" fill="${hi}" stroke="${lo}" stroke-width=".9"/>`;
  const row = []; for (let k = 0; k < stars; k++) row.push(star(60 + (k - (stars - 1) / 2) * 13, 17));
  return `<svg class="emb" viewBox="0 0 120 130" aria-hidden="true">
  <defs>
    <linearGradient id="${id}g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hi}"/><stop offset=".55" stop-color="${lo}"/><stop offset="1" stop-color="${hi}"/></linearGradient>
    <radialGradient id="${id}p" cx=".4" cy=".3" r=".9"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe6ee"/></radialGradient>
    <clipPath id="${id}c"><path d="M60 8l44 25v50L60 108 16 83V33z"/></clipPath>
  </defs>
  <path d="M60 4l50 28v56L60 116 10 88V32z" fill="${lo}" opacity=".55"/>
  <path d="M60 8l44 25v50L60 108 16 83V33z" fill="url(#${id}g)" stroke="${lo}" stroke-width="2"/>
  <g clip-path="url(#${id}c)"><path class="shine" d="M-20 140L40 -10l22 0L2 140z" fill="#fff" opacity=".42"/></g>
  <path d="M60 15l37 21v42L60 99 23 78V36z" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.4"/>
  <circle cx="60" cy="58" r="27" fill="url(#${id}p)" stroke="${lo}" stroke-width="2.4"/>
  <g transform="translate(43.5 41.5) scale(1.38)" style="color:${lo}">${ICON[cat % ICON.length]}</g>
  ${row.join('')}
  <path d="M26 96h68l-8 11 8 11H26l8-11z" fill="${lo}" stroke="#0007" stroke-width="1"/>
  <text x="60" y="113" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="14" fill="${hi}" letter-spacing="1">${numeral}</text>
</svg>`;
}

/** Everything a badge id ("family:tier") needs to be shown. */
export function describeBadge(id) {
  const [fid, i] = String(id).split(':'), f = FAMILIES.find((x) => x.id === fid), n = f ? f.tiers.length : 1, ti = +i || 0;
  return f ? { title: f.title, tier: tierName(ti, n), desc: f.desc, cat: f.cat, ti, n, art: emblem(f.cat, ti, n) } : { title: String(id), tier: '', desc: '', cat: 0, ti: 0, n: 1, art: emblem(0, 0, 1) };
}

// ---- the fun layer ---------------------------------------------------------------------------------------------------------------------------
export function initFun(o) {
  // o.pocketPos(pocketIndex) -> {x, y} in page pixels, o.ballColor(id) -> css colour, o.uk() -> true for reds and yellows
  const cv = document.createElement('canvas'); cv.id = 'fx'; cv.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:60';
  document.body.appendChild(cv); const g = cv.getContext('2d');
  const fit = () => { const d = Math.min(2, window.devicePixelRatio || 1); cv.width = Math.round(innerWidth * d); cv.height = Math.round(innerHeight * d); g.setTransform(d, 0, 0, d, 0, 0); };
  fit(); addEventListener('resize', fit);
  const calm = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);      // the device asks for less motion
  const parts = [], pops = []; let raf = 0, last = 0, party = false, sound = false, combo = { n: 0, t: 0 };
  const RAIN = (k) => `hsl(${(k * 47) % 360} 95% 60%)`;

  function burst(x, y, { n = 28, colors = ['#fff', '#ffd24a'], power = 1, up = true } = {}) {
    if (calm()) n = Math.ceil(n * 0.2);
    for (let k = 0; k < n; k++) {
      const a = (up ? -Math.PI / 2 : 0) + (Math.random() - 0.5) * (up ? 2.6 : 6.28), v = (180 + Math.random() * 380) * power;
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 14, w: 5 + Math.random() * 7, h: 3 + Math.random() * 5, c: colors[(Math.random() * colors.length) | 0], life: 1.3 + Math.random() * 0.9, age: 0, round: Math.random() < 0.3 });
    }
    kick();
  }
  function pop(text, x, y, color = '#fff', size = 30) { pops.push({ text, x, y, color, size, age: 0, life: 1.5 }); kick(); }
  function kick() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } }
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now; g.clearRect(0, 0, innerWidth, innerHeight);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]; p.age += dt; if (p.age > p.life || p.y > innerHeight + 40) { parts.splice(i, 1); continue; }
      p.vy += 900 * dt; p.vx *= 0.992; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      g.save(); g.globalAlpha = Math.min(1, (p.life - p.age) * 2.2); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.c;
      if (p.round) { g.beginPath(); g.arc(0, 0, p.w / 2, 0, 7); g.fill(); } else g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore();
    }
    for (let i = pops.length - 1; i >= 0; i--) {
      const q = pops[i]; q.age += dt; if (q.age > q.life) { pops.splice(i, 1); continue; }
      const k = q.age / q.life, sc = calm() ? 1 : k < 0.15 ? 0.5 + (k / 0.15) * 0.9 : 1.4 - Math.min(0.4, (k - 0.15)), y = calm() ? q.y : q.y - 70 * Math.sqrt(k);
      g.save(); g.globalAlpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1; g.translate(q.x, y); g.scale(sc, sc); g.font = `900 ${q.size}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.65)'; g.lineJoin = 'round'; g.strokeText(q.text, 0, 0); g.fillStyle = q.color; g.fillText(q.text, 0, 0); g.restore();
    }
    raf = parts.length || pops.length ? requestAnimationFrame(loop) : 0;
  }

  // ---- sounds (tiny synth, only when switched on) ----
  let ac = null;
  function tone(freq, t0, dur, type = 'sine', vol = 0.13) {
    if (!sound) return; ac = ac || new (window.AudioContext || window.webkitAudioContext)(); const t = ac.currentTime + t0, osc = ac.createOscillator(), gn = ac.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t); gn.gain.setValueAtTime(0.0001, t); gn.gain.exponentialRampToValueAtTime(vol, t + 0.012); gn.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gn).connect(ac.destination); osc.start(t); osc.stop(t + dur + 0.05);
  }
  const sPot = (k = 0) => { [523, 659, 784, 1047].slice(0, 2 + Math.min(2, k)).forEach((f, i) => tone(f * (1 + k * 0.06), i * 0.07, 0.22, 'triangle')); };
  const sScratch = () => { tone(220, 0, 0.18, 'sawtooth', 0.09); tone(165, 0.14, 0.3, 'sawtooth', 0.09); };
  const sAchieve = () => { [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => tone(f, i * 0.09, 0.4, 'triangle', 0.12)); tone(2093, 0.6, 0.8, 'sine', 0.07); };

  // ---- achievement pop-up ----
  const queue = []; let showing = false;
  function next() {
    if (showing || !queue.length) return; showing = true; const b = queue.shift(), d = describeBadge(b.id);
    const el = document.createElement('div'); el.className = 'ach' + (party ? ' party' : '');
    el.innerHTML = `<div class="ach-emb">${d.art}</div><div class="ach-txt"><div class="ach-kick">${b.name ? `${esc(b.name)} · ` : ''}ACHIEVEMENT UNLOCKED</div><div class="ach-title">${esc(d.title)}</div><div class="ach-tier">${esc(d.tier)}</div><div class="ach-desc">${esc(d.desc)}</div></div>`;
    document.body.appendChild(el); requestAnimationFrame(() => el.classList.add('in'));
    const r = el.getBoundingClientRect(), cls = +tierClass(d.ti, d.n).slice(1);
    setTimeout(() => burst(r.left + 70, r.top + 70, { n: 40 + cls * 14, colors: [TIER[cls][0], TIER[cls][1], '#fff', '#ffd24a'], power: 1.15, up: false }), 350);
    sAchieve();
    setTimeout(() => { el.classList.remove('in'); el.classList.add('out'); setTimeout(() => { el.remove(); showing = false; next(); }, 450); }, 5200);
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  return {
    /** A ball dropped. ev = {id, pocket}. */
    pot(ev) {
      const now = performance.now(), at = o.pocketPos(ev.pocket) || { x: innerWidth / 2, y: innerHeight / 2 };
      if (ev.id === 0) { pop('Scratch!', at.x, at.y, '#ff8a80', 30); burst(at.x, at.y, { n: 14, colors: ['#ff8a80', '#999'], power: 0.6 }); sScratch(); combo = { n: 0, t: 0 }; return; }
      combo = now - combo.t < 2500 ? { n: combo.n + 1, t: now } : { n: 1, t: now };
      const uk = o.uk(), col = o.ballColor(ev.id), word = uk ? (ev.id === 8 ? 'EIGHT!' : ev.id < 8 ? 'RED!' : 'YELLOW!') : `${ev.id}!`;
      const big = ev.id === 8 || combo.n > 1, colors = party ? [RAIN(0), RAIN(2), RAIN(4), RAIN(6), '#fff'] : [col, '#fff', '#ffd24a', col];
      burst(at.x, at.y, { n: (party ? 90 : 34) + combo.n * 12, colors, power: big ? 1.25 : 1 });
      pop(combo.n > 1 ? ['', '', 'DOUBLE!', 'TRIPLE!', 'QUAD!'][Math.min(4, combo.n)] || `x${combo.n}!` : word, at.x, at.y - 10, party ? RAIN(calm() ? 3 : Math.floor(now / 400)) : (ev.id === 8 ? '#ffd24a' : '#fff'), big ? 40 : 32);
      sPot(combo.n);
    },
    /** A game ended. */
    win(name) {
      const cx = innerWidth / 2, cy = innerHeight * 0.38; for (let k = 0; k < 6; k++) setTimeout(() => burst(cx + (Math.random() - 0.5) * innerWidth * 0.7, cy + (Math.random() - 0.5) * 120, { n: 60, colors: [RAIN(k), RAIN(k + 3), '#fff', '#ffd24a'], power: 1.2, up: false }), k * 180);
      pop(`${name || 'Winner'} wins!`, cx, cy, '#ffd24a', 54); sAchieve();
    },
    /** badges = [{name, id}]: queue an emblem pop-up for each. */
    achieve(badges) { for (const b of badges || []) queue.push(b); next(); },
    setParty(on) { party = !!on; document.body.classList.toggle('party', party); },
    setSound(on) { sound = !!on; if (sound) { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); tone(784, 0, 0.12, 'triangle'); } },
    get party() { return party; },
    get calm() { return calm(); },
    /** Show everything once, so the person can see what it looks like. */
    preview() {
      const w = innerWidth, h = innerHeight; this.pot({ id: 3, pocket: 1 }); setTimeout(() => this.pot({ id: 11, pocket: 4 }), 500); setTimeout(() => this.pot({ id: 8, pocket: 2 }), 1000);
      setTimeout(() => this.achieve([{ name: 'You', id: 'wins:3' }, { name: 'You', id: 'potrate:6' }]), 1500); void w; void h;
    },
    describe: describeBadge,
  };
}
