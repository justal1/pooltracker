// Deeper analysis from the full shot history: heatmaps, pocket / cut / distance tables, thick-or-thin tendency, aim accuracy, shot browser with replay.
import { startMap, endMap, tableOf, toCSV } from './shotstore.js';
import { BALLS, ballCss } from './ballset.js';
import { recordCanvas } from './clips.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const POCKETS = ['Top left', 'Top middle', 'Top right', 'Bottom left', 'Bottom middle', 'Bottom right'];
const pct = (m, n) => (n ? `${Math.round(100 * m / n)}%` : '–');
const dt = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const brow = (label, made, n, extra = '') => `<div class="brow"><span class="bl">${esc(label)}</span><span class="bt"><i style="width:${n ? Math.round(100 * made / n) : 0}%"></i></span><span class="bn">${n ? `${made}/${n} · ${Math.round(100 * made / n)}%` : '–'}${extra}</span></div>`;

const FILTER_DEFAULT = { mode: 'all', result: 'all', range: 'all', opp: 'all' };

export async function renderShotAnalysis(el, store, name) {
  const F = el._f || (el._f = { ...FILTER_DEFAULT }), all = await store.all(name);
  if (el.dataset.player !== name) return;       // user clicked another player while loading
  if (!all.length) { el.innerHTML = `<div class="empty">No shot history yet for ${esc(name)}. Every shot from now on is saved here in full: where each ball started, its path, where the cue ball ended up. Play a few and come back.</div>`; return; }
  const opps = [...new Set(all.map((r) => r.o).filter(Boolean))].sort();
  const now = Date.now(), cutoff = F.range === 'all' ? 0 : now - +F.range * 864e5;
  const rows = all.filter((r) => (F.mode === 'all' || r.m === F.mode) && (!cutoff || r.t >= cutoff) && (F.opp === 'all' || r.o === F.opp)
    && (F.result === 'all' || (F.result === 'potted' && r.pots.length) || (F.result === 'missed' && !r.pots.length && !r.foul) || (F.result === 'foul' && r.foul)));
  const att = rows.filter((r) => r.obj != null), pk = att.filter((r) => r.pk != null);

  const sel = (id, opts, cur) => `<select data-f="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const head = `<div class="filters">
    <label>Show ${sel('mode', [['all', 'games and practice'], ['m', 'games only'], ['p', 'practice only']], F.mode)}</label>
    <label>${sel('result', [['all', 'every shot'], ['potted', 'potted something'], ['missed', 'missed'], ['foul', 'fouls']], F.result)}</label>
    <label>${sel('range', [['all', 'all time'], ['7', 'last 7 days'], ['30', 'last 30 days'], ['90', 'last 90 days'], ['365', 'last year']], F.range)}</label>
    ${opps.length ? `<label>vs ${sel('opp', [['all', 'anyone'], ...opps.map((o) => [o, o])], F.opp)}</label>` : ''}
    <span class="sp"></span><span class="meta" style="margin:0">${rows.length.toLocaleString()} of ${all.length.toLocaleString()} shots</span>
    <button class="btn sm" data-sh="csv">Export CSV</button><button class="btn sm" data-sh="json">Export JSON</button><button class="btn sm" data-sh="import">Import</button></div>`;

  // ---- tables
  const bucket = (defs, key, set) => defs.map(([label, lo, hi]) => { const g = set.filter((r) => r[key] != null && r[key] >= lo && r[key] < hi); return brow(label, g.filter((r) => r.potted).length, g.length); }).join('');
  const byPocket = POCKETS.map((l, k) => { const g = pk.filter((r) => r.pk === k); return brow(l, g.filter((r) => r.potted).length, g.length); }).join('');
  const byCut = bucket([['Straight (0–15°)', 0, 15], ['Easy cut (15–30°)', 15, 30], ['Medium cut (30–45°)', 30, 45], ['Hard cut (45–60°)', 45, 60], ['Very thin (60°+)', 60, 181]], 'cut', pk);
  const tot = pk.map((r) => ({ ...r, tl: (r.d + (r.pd || 0)) / 1000 }));
  const byLen = bucket([['Short (< 1 m)', 0, 1], ['Medium (1–1.5 m)', 1, 1.5], ['Long (1.5–2 m)', 1.5, 2], ['Very long (2 m+)', 2, 99]], 'tl', tot);
  const misses = pk.filter((r) => r.miss), thick = misses.filter((r) => r.miss === 'thick'), thin = misses.filter((r) => r.miss === 'thin');
  const avg = (a) => (a.length ? a.reduce((x, y) => x + Math.abs(y), 0) / a.length : 0);
  const miss = misses.length ? `<div class="stats"><div class="st"><b>${pct(thick.length, misses.length)}</b><span>missed thick</span><em>${thick.length} shots, ${avg(thick.map((r) => r.err)).toFixed(1)}° off</em></div><div class="st"><b>${pct(thin.length, misses.length)}</b><span>missed thin</span><em>${thin.length} shots, ${avg(thin.map((r) => r.err)).toFixed(1)}° off</em></div></div><div class="meta">${thick.length > thin.length * 1.4 ? 'You tend to hit the ball too full: aim a touch thinner.' : thin.length > thick.length * 1.4 ? 'You tend to hit the ball too thin: aim a touch fuller.' : 'No strong lean either way.'} Straight shots are left out, since thick and thin only means something on a cut.</div>` : '<div class="empty">Needs a few missed cuts to say anything</div>';
  const ae = rows.filter((r) => r.aimErr != null), aeMean = ae.length ? ae.reduce((a, r) => a + r.aimErr, 0) / ae.length : 0;
  const aim = ae.length >= 5 ? `<div class="stats"><div class="st"><b>${avg(ae.map((r) => r.aimErr)).toFixed(1)}°</b><span>average aim error</span><em>${ae.length} shots with a visible stick</em></div><div class="st"><b>${aeMean > 0 ? '+' : ''}${aeMean.toFixed(2)}°</b><span>bias</span><em>${Math.abs(aeMean) < 0.3 ? 'none to speak of' : aeMean > 0 ? 'drifts clockwise (on screen)' : 'drifts anticlockwise (on screen)'}</em></div><div class="st"><b>${pct(ae.filter((r) => Math.abs(r.aimErr) <= 1).length, ae.length)}</b><span>within 1°</span></div></div>` : '<div class="empty">Appears once the camera has seen the cue stick on a few shots</div>';
  const strokes = rows.filter((r) => !r.brk && r.sp > 0), bands = [['Soft (< 1.5 m/s)', 0, 1.5], ['Medium (1.5–3)', 1.5, 3], ['Hard (3 m/s +)', 3, 99]];
  const bySpeed = bands.map(([l, lo, hi]) => { const g = strokes.filter((r) => r.obj != null && r.sp >= lo && r.sp < hi); return brow(l, g.filter((r) => r.potted).length, g.length); }).join('');

  const card = (t, b, c = '') => `<section class="pcard ${c}"><h3>${t}</h3>${b}</section>`;
  const grid = `<div class="pgrid" style="margin-top:12px">
    ${card('Where you pot from', '<canvas data-heat="obj"></canvas><div class="meta">Colour is pot rate for the object ball’s starting spot (green potted, red missed), brighter where you have more shots.</div>', 'span2')}
    ${card('Where the cue ball ends up', '<canvas data-heat="cue"></canvas><div class="meta">Brighter where the cue ball finishes more often.</div>', 'span2')}
    ${card('Pot rate by pocket', byPocket || '<div class="empty">No data</div>')}
    ${card('By cut angle', byCut || '<div class="empty">No data</div>')}
    ${card('By shot length', byLen || '<div class="empty">No data</div>')}
    ${card('By power', bySpeed || '<div class="empty">No data</div>')}
    ${card('Thick or thin?', miss)}
    ${card('Aim accuracy', aim)}
  </div>`;

  // ---- shot list
  const per = el._per || 15;
  const list = rows.slice().reverse().slice(0, per);
  const listHtml = `<div class="sub">Shot history (newest first, click a shot to replay its path)</div><table class="prof shots"><tr><th>When</th><th></th><th>Hit</th><th>Target</th><th>Cut</th><th>Dist</th><th>Speed</th><th>Result</th></tr>${list.map((r) => {
    const out = r.foul ? `<span class="bad">foul${r.why && r.why[0] ? ': ' + esc(r.why[0]) : ''}</span>` : r.pots.length ? `<span class="ok">potted ${r.pots.join(', ')}</span>` : r.miss ? `missed ${r.miss}` : 'missed';
    return `<tr data-shot="${r.id ?? all.indexOf(r)}"><td>${dt(r.t)}</td><td>${r.m === 'p' ? 'practice' : r.brk ? 'break' : 'game'}</td><td>${r.fc == null ? '–' : r.fc}</td><td>${r.pk != null ? POCKETS[r.pk] : '–'}</td><td>${r.cut != null ? r.cut + '°' : '–'}</td><td>${r.d != null ? (r.d / 1000).toFixed(2) + ' m' : '–'}</td><td>${r.sp ? r.sp.toFixed(1) + ' m/s' : '–'}</td><td>${out}</td></tr>`;
  }).join('')}</table>${rows.length > per ? `<button class="btn sm" data-sh="more" style="margin-top:8px">Show more</button>` : ''}
  <div class="replay" hidden><canvas></canvas><div class="meta" id="replayInfo"></div><button class="btn sm" data-sh="vid" style="margin-top:6px">Save replay as video</button> <button class="btn sm" data-sh="again" style="margin-top:6px">Play again</button></div>`;

  el.innerHTML = head + grid + listHtml;
  el._rows = rows; el._all = all;
  const t = tableOf(rows.length ? rows[0].tb : '9ft');
  drawHeat(el.querySelector('[data-heat=obj]'), pk.length ? pk : att, 'obj', t);
  drawHeat(el.querySelector('[data-heat=cue]'), rows, 'cue', t);
}

// ------------------------------------------------------------------------------------------------ drawing
function tableCanvas(cv, L, W, wpx = 520) {
  const dpr = window.devicePixelRatio || 1, h = Math.round(wpx * W / L), pad = 14;
  const cw = Math.round((wpx + pad * 2) * dpr), chh = Math.round((h + pad * 2) * dpr);
  if (cv.width !== cw) cv.width = cw; if (cv.height !== chh) cv.height = chh;
  cv.style.width = '100%'; cv.style.maxWidth = (wpx + pad * 2) + 'px'; cv.style.aspectRatio = `${wpx + pad * 2} / ${h + pad * 2}`;
  const c = cv.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.scale(dpr, dpr);
  c.fillStyle = '#4b2f1d'; c.beginPath(); c.roundRect(0, 0, wpx + pad * 2, h + pad * 2, 10); c.fill();
  c.fillStyle = '#1f6b49'; c.fillRect(pad, pad, wpx, h);
  c.fillStyle = '#05100b'; for (const [x, y] of [[0, 0], [0.5, 0], [1, 0], [0, 1], [0.5, 1], [1, 1]]) { c.beginPath(); c.arc(pad + x * wpx, pad + y * h, 9, 0, 7); c.fill(); }
  return { c, X: (m) => pad + (m / L) * wpx, Y: (m) => pad + (m / W) * h, s: wpx / L };
}
function drawHeat(cv, rows, kind, t) {
  const { L, W } = t, g = tableCanvas(cv, L, W), GX = 25, GY = Math.round(GX * W / L), cell = Array.from({ length: GX * GY }, () => ({ n: 0, made: 0 }));
  for (const r of rows) {
    const p = kind === 'obj' ? (r.obj != null ? startMap(r)[r.obj] : null) : endMap(r)[0];
    if (!p) continue; const ix = Math.min(GX - 1, Math.max(0, Math.floor(p[0] / L * GX))), iy = Math.min(GY - 1, Math.max(0, Math.floor(p[1] / W * GY))), c = cell[iy * GX + ix];
    c.n++; if (r.potted) c.made++;
  }
  const max = Math.max(1, ...cell.map((c) => c.n)), cw = (L / GX) * g.s, ch = (W / GY) * g.s;
  cell.forEach((c, i) => {
    if (!c.n) return; const x = g.X((i % GX) * L / GX), y = g.Y(Math.floor(i / GX) * W / GY), a = 0.25 + 0.6 * Math.sqrt(c.n / max);
    if (kind === 'obj') { const q = c.made / c.n; g.c.fillStyle = `hsla(${Math.round(q * 120)},85%,50%,${a})`; } else g.c.fillStyle = `rgba(255,255,255,${0.15 + 0.7 * Math.sqrt(c.n / max)})`;
    g.c.fillRect(x, y, cw - 1, ch - 1);
  });
}

// ------------------------------------------------------------------------------------------------ replay
let replayTimer = 0;
export function replayShot(el, r, opts = {}) {
  el._cur = r;
  const box = el.querySelector('.replay'), cv = box.querySelector('canvas'); box.hidden = false;
  const t = tableOf(r.tb), { L, W } = t, st = startMap(r), en = endMap(r);
  const paths = {}; for (const id in r.trails) { const f = r.trails[id], p = []; for (let i = 0; i < f.length; i += 2) p.push([f[i] / 1000, f[i + 1] / 1000]); if (p.length > 1) paths[id] = p; }
  const info = [];
  info.push(r.m === 'p' ? 'Practice' : r.brk ? 'Break' : 'Game shot'); if (r.fc != null) info.push(`hit ${r.fc} first`);
  if (r.pk != null) info.push(`aimed at the ${POCKETS[r.pk].toLowerCase()} pocket`); if (r.cut != null) info.push(`${r.cut}° cut`);
  info.push(r.pots.length ? `potted ${r.pots.join(', ')}` : 'nothing potted'); if (r.miss) info.push(`missed ${r.miss} (${Math.abs(r.err).toFixed(0)}° off)`); if (r.foul) info.push('foul: ' + (r.why[0] || ''));
  box.querySelector('#replayInfo').textContent = info.join(' · ');
  cancelAnimationFrame(replayTimer); const t0 = performance.now(), DUR = 2800;
  const draw = (u) => {
    const g = tableCanvas(cv, L, W, 620), c = g.c, rad = 0.028575 * g.s;
    const ball = (id, x, y, a = 1) => { c.globalAlpha = a; c.fillStyle = ballCss(id); c.beginPath(); c.arc(g.X(x), g.Y(y), rad, 0, 7); c.fill(); if (BALLS[id].type === 'stripe') { c.fillStyle = '#f2efe6'; c.fillRect(g.X(x) - rad, g.Y(y) - rad * 0.45, rad * 2, rad * 0.9); c.fillStyle = ballCss(id); c.beginPath(); c.arc(g.X(x), g.Y(y), rad * 0.55, 0, 7); c.fill(); } c.fillStyle = 'rgba(255,255,255,.9)'; c.font = `bold ${Math.round(rad * 0.95)}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; if (id) c.fillText(id, g.X(x), g.Y(y)); c.globalAlpha = 1; };
    // trails up to u, ball positions at u
    const pos = {};
    for (const id in st) pos[id] = st[id];
    for (const id in paths) {
      const p = paths[id], f = Math.min(1, u) * (p.length - 1), i = Math.floor(f), a = p[i], b = p[Math.min(p.length - 1, i + 1)], k = f - i;
      c.strokeStyle = +id === 0 ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.35)'; c.lineWidth = 2; c.beginPath(); c.moveTo(g.X(p[0][0]), g.Y(p[0][1])); for (let j = 1; j <= i; j++) c.lineTo(g.X(p[j][0]), g.Y(p[j][1])); c.lineTo(g.X(a[0] + (b[0] - a[0]) * k), g.Y(a[1] + (b[1] - a[1]) * k)); c.stroke();
      pos[id] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    }
    if (u >= 1) for (const id in st) if (!paths[id]) pos[id] = en[id] || st[id];
    for (const id in pos) { if (u >= 1 && !en[id] && paths[id]) continue; ball(+id, pos[id][0], pos[id][1], u >= 1 && !en[id] ? 0.25 : 1); }
    if (r.aim != null && st[0] && u < 0.15) { const a = r.aim / 10 * Math.PI / 180; c.strokeStyle = '#ffd36b'; c.setLineDash([6, 5]); c.lineWidth = 2; c.beginPath(); c.moveTo(g.X(st[0][0]), g.Y(st[0][1])); c.lineTo(g.X(st[0][0] + Math.cos(a) * 0.9), g.Y(st[0][1] + Math.sin(a) * 0.9)); c.stroke(); c.setLineDash([]); }
  };
  draw(0); const rec = opts.record ? recordCanvas(cv, { hold: 500 }) : null;
  if (rec && rec.error) return Promise.resolve(rec);
  return new Promise((resolve) => {
    const loop = (now) => { const u = Math.min(1, (now - t0) / DUR); draw(u); if (u < 1 && document.body.contains(cv)) replayTimer = requestAnimationFrame(loop); else resolve(rec ? rec.stop() : null); };
    replayTimer = requestAnimationFrame(loop); if (!opts.record) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}
export { toCSV };
