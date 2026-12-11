// Renders the simulated world as an overhead "camera frame": cloth, cushions, rails, pockets, shaded
// spheres that roll (stripes and number discs rotate), contact shadows, lamp falloff, sensor noise,
// plus an occasional cue stick and bridge hand to occlude things.
import { BALLS, WHITE } from './ballset.js';
import { mulberry32, clamp, smoothstep } from './geometry.js';
import { CUSHION_W } from './sim.js';

export const CLOTH = [30, 115, 72];

export class SimCamera {
  constructor(sim, opts = {}) {
    this.sim = sim;
    this.w = opts.w || 960; this.h = opts.h || 540;
    this.tableImgW = opts.tableImgW || 780;     // playing-surface length in image pixels
    this.rotDeg = opts.rotDeg ?? 2.3;
    this.noise = opts.noise ?? 2.6;             // sensor noise sigma (levels)
    this.shadow = opts.shadow ?? 0.22;
    this.cast = opts.cast || [1.0, 0.985, 1.03];
    this.exposureDrift = opts.exposureDrift ?? 0.02;
    this.cloth = opts.cloth || CLOTH;
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.w; this.canvas.height = this.h;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.bg = document.createElement('canvas'); this.bg.width = this.w; this.bg.height = this.h;
    const rng = mulberry32(99);
    this.noiseTab = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) { let s = 0; for (let k = 0; k < 4; k++) s += rng() - 0.5; this.noiseTab[i] = s * 1.732; }
    this.frameNo = 0;
    this.setupTransform();
    this.drawStatic();
  }

  setupTransform() {
    const { L, W } = this.sim.world;
    const s = this.tableImgW / L, th = (this.rotDeg * Math.PI) / 180;
    const a = s * Math.cos(th), b = s * Math.sin(th), c = -s * Math.sin(th), d = s * Math.cos(th);
    const cx = this.w / 2 + 6, cy = this.h / 2 - 4;
    this.M = { a, b, c, d, e: cx - (a * L / 2 + c * W / 2), f: cy - (b * L / 2 + d * W / 2), s };
  }

  worldToImg(x, y) { const M = this.M; return [M.a * x + M.c * y + M.e, M.b * x + M.d * y + M.f]; }

  rebuild() { this.setupTransform(); this.drawStatic(); }

  drawStatic() {
    const { L, W } = this.sim.world, ctx = this.bg.getContext('2d'), M = this.M;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = 'rgb(40,36,33)'; ctx.fillRect(0, 0, this.w, this.h);
    ctx.setTransform(M.a, M.b, M.c, M.d, M.e, M.f);
    const cw = CUSHION_W, wood = 0.085;
    const rr = (x, y, w, h, r) => { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); };
    // wood frame
    const g = ctx.createLinearGradient(0, -cw - wood, 0, W + cw + wood);
    g.addColorStop(0, 'rgb(122,76,44)'); g.addColorStop(1, 'rgb(98,60,34)');
    ctx.fillStyle = g; rr(-cw - wood, -cw - wood, L + 2 * (cw + wood), W + 2 * (cw + wood), 0.05); ctx.fill();
    // cushion top (same cloth, a touch darker) then playing cloth
    const [r, gg, b] = this.cloth;
    ctx.fillStyle = `rgb(${r * 0.94 | 0},${gg * 0.94 | 0},${b * 0.94 | 0})`; ctx.fillRect(-cw, -cw, L + 2 * cw, W + 2 * cw);
    ctx.fillStyle = `rgb(${r},${gg},${b})`; ctx.fillRect(0, 0, L, W);
    ctx.strokeStyle = 'rgba(0,0,0,0.28)'; ctx.lineWidth = 0.0025; ctx.strokeRect(0, 0, L, W);
    // diamonds
    ctx.fillStyle = 'rgb(225,215,190)';
    const dm = (x, y) => { ctx.beginPath(); ctx.arc(x, y, 0.007, 0, 7); ctx.fill(); };
    for (let k = 1; k < 8; k++) if (k !== 4) { dm(L * k / 8, -cw - wood / 2); dm(L * k / 8, W + cw + wood / 2); }
    for (let k = 1; k < 4; k++) { dm(-cw - wood / 2, W * k / 4); dm(L + cw + wood / 2, W * k / 4); }
    // spots
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    for (const fx of [0.25, 0.75]) { ctx.beginPath(); ctx.arc(L * fx, W / 2, 0.004, 0, 7); ctx.fill(); }
    // pockets
    const hole = (x, y, rad) => {
      ctx.fillStyle = 'rgb(70,42,24)'; ctx.beginPath(); ctx.arc(x, y, rad + 0.014, 0, 7); ctx.fill();
      const gr = ctx.createRadialGradient(x, y, 0, x, y, rad); gr.addColorStop(0, 'rgb(2,2,2)'); gr.addColorStop(0.8, 'rgb(6,6,6)'); gr.addColorStop(1, 'rgb(22,18,14)');
      ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(x, y, rad, 0, 7); ctx.fill();
    };
    hole(-0.015, -0.015, 0.072); hole(L + 0.015, -0.015, 0.072); hole(-0.015, W + 0.015, 0.072); hole(L + 0.015, W + 0.015, 0.072);
    hole(L / 2, -0.03, 0.07); hole(L / 2, W + 0.03, 0.07);
    // overhead lamp falloff (image space)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const lg = ctx.createRadialGradient(this.w / 2 + 40, this.h / 2 - 30, 40, this.w / 2 + 40, this.h / 2 - 30, 620);
    lg.addColorStop(0, 'rgba(255,255,235,0.10)'); lg.addColorStop(0.5, 'rgba(0,0,0,0.0)'); lg.addColorStop(1, 'rgba(0,0,0,0.34)');
    ctx.fillStyle = lg; ctx.fillRect(0, 0, this.w, this.h);
  }

  lightAt(px, py) {
    const dx = (px - (this.w / 2 + 40)) / 620, dy = (py - (this.h / 2 - 30)) / 620, d2 = dx * dx + dy * dy;
    return 1.045 - 0.34 * d2 * 1.6;
  }

  render() {
    const sim = this.sim, world = sim.world, ctx = this.ctx, w = this.w, h = this.h, M = this.M;
    this.frameNo++;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.bg, 0, 0);
    const img = ctx.getImageData(0, 0, w, h), d = img.data;
    const R = world.r * M.s;
    const balls = world.balls.filter((b) => !b.pocketed).map((b) => { const [px, py] = this.worldToImg(b.x, b.y); return { b, px, py }; });
    // contact shadows
    if (this.shadow > 0) {
      for (const { px, py } of balls) {
        const sx = px + 0.12 * R, sy = py + 0.2 * R;
        const x0 = Math.max(0, Math.floor(sx - 1.4 * R)), x1 = Math.min(w - 1, Math.ceil(sx + 1.4 * R));
        const y0 = Math.max(0, Math.floor(sy - 1.4 * R)), y1 = Math.min(h - 1, Math.ceil(sy + 1.4 * R));
        for (let y = y0; y <= y1; y++) for (let x = y * w + x0, xx = x0; xx <= x1; xx++, x++) {
          const dd = Math.hypot(xx + 0.5 - sx, y + 0.5 - sy);
          const a = this.shadow * (1 - smoothstep(0.8 * R, 1.3 * R, dd));
          if (a > 0.004) { const i = x * 4; const k = 1 - a; d[i] *= k; d[i + 1] *= k; d[i + 2] *= k; }
        }
      }
    }
    // balls
    const Lx = -0.14, Ly = -0.2, Lz = 0.968, ln = Math.hypot(Lx, Ly, Lz), lx = Lx / ln, ly = Ly / ln, lz = Lz / ln;
    let hx = lx, hy = ly, hz = lz + 1; const hn = Math.hypot(hx, hy, hz); hx /= hn; hy /= hn; hz /= hn;
    for (const { b, px, py } of balls) {
      const def = BALLS[b.id], col = def.color, Rm = b.R, lf = this.lightAt(px, py);
      const x0 = Math.max(0, Math.floor(px - R - 2)), x1 = Math.min(w - 1, Math.ceil(px + R + 2));
      const y0 = Math.max(0, Math.floor(py - R - 2)), y1 = Math.min(h - 1, Math.ceil(py + R + 2));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const ddx = x + 0.5 - px, ddy = y + 0.5 - py, dist = Math.hypot(ddx, ddy);
        const cov = clamp(R - dist + 0.5, 0, 1);
        if (cov <= 0) continue;
        const rho = Math.min(dist / R, 0.999);
        const nx = ddx / R, ny = ddy / R, nz = Math.sqrt(1 - rho * rho);
        const lcx = Rm[0] * nx + Rm[3] * ny + Rm[6] * nz;
        const lcy = Rm[1] * nx + Rm[4] * ny + Rm[7] * nz;
        const lcz = Rm[2] * nx + Rm[5] * ny + Rm[8] * nz;
        let c = col;
        if (def.type === 'stripe') c = Math.abs(lcz) < 0.45 ? col : WHITE;
        if (def.type !== 'cue') {
          const ax = Math.abs(lcx);
          if (ax > 0.86) c = ax > 0.955 ? [20, 20, 22] : WHITE;
        } else if (Math.abs(lcy) > 0.985) c = [170, 40, 40];
        const diff = 0.6 + 0.4 * Math.max(0, nx * lx + ny * ly + nz * lz);
        const sp = Math.pow(Math.max(0, nx * hx + ny * hy + nz * hz), 52) * 0.5;
        const k = diff * lf, i = (y * w + x) * 4;
        const rr = c[0] * k + sp * 255, gg = c[1] * k + sp * 255, bb = c[2] * k + sp * 255;
        d[i] = d[i] * (1 - cov) + rr * cov; d[i + 1] = d[i + 1] * (1 - cov) + gg * cov; d[i + 2] = d[i + 2] * (1 - cov) + bb * cov;
      }
    }
    // colour cast, exposure drift and sensor noise
    const expo = 1 + this.exposureDrift * Math.sin(this.frameNo * 0.011), cast = this.cast, nz = this.noise, tab = this.noiseTab;
    const off = (this.frameNo * 7919) & 65535;
    const k0 = expo * cast[0], k1 = expo * cast[1], k2 = expo * cast[2];
    for (let p = 0, i = 0, n = w * h; p < n; p++, i += 4) {
      d[i] = d[i] * k0 + tab[(p * 3 + off) & 65535] * nz;
      d[i + 1] = d[i + 1] * k1 + tab[(p * 5 + off + 17) & 65535] * nz;
      d[i + 2] = d[i + 2] * k2 + tab[(p * 7 + off + 41) & 65535] * nz;
    }
    ctx.putImageData(img, 0, 0);
    this.drawOccluders();
    return ctx.getImageData(0, 0, w, h);
  }

  drawOccluders() {
    const sim = this.sim, ctx = this.ctx, M = this.M;
    const sh = sim.personShapes();
    if (!sim.stick.on && !sh) return;
    const cue = sim.world.balls[0], st = sim.stick;
    const px = sim.state === 'roll' ? sim.stickX ?? cue.x : cue.x, py = sim.state === 'roll' ? sim.stickY ?? cue.y : cue.y;
    const dx = Math.cos(st.angle), dy = Math.sin(st.angle), nx = -dy, ny = dx, r = sim.world.r;
    ctx.setTransform(M.a, M.b, M.c, M.d, M.e, M.f);
    const tipx = px - dx * (r + st.gap), tipy = py - dy * (r + st.gap);
    const quad = (a0, a1, w0, w1, fill) => {
      const x0 = tipx - dx * a0, y0 = tipy - dy * a0, x1 = tipx - dx * a1, y1 = tipy - dy * a1;
      ctx.fillStyle = fill; ctx.beginPath();
      ctx.moveTo(x0 + nx * w0, y0 + ny * w0); ctx.lineTo(x1 + nx * w1, y1 + ny * w1);
      ctx.lineTo(x1 - nx * w1, y1 - ny * w1); ctx.lineTo(x0 - nx * w0, y0 - ny * w0); ctx.closePath(); ctx.fill();
    };
    if (sim.stick.on) {
      quad(0, 0.012, 0.0055, 0.0058, 'rgb(70,110,150)');   // tip + ferrule
      quad(0.012, 0.75, 0.0058, 0.0105, 'rgb(205,165,105)'); // shaft
      quad(0.75, 1.45, 0.0105, 0.0155, 'rgb(48,34,28)');    // butt
    }
    if (sh) {
      const lean = sim.person.lean;
      const draw = (fn) => { ctx.save(); ctx.shadowColor = `rgba(0,0,0,${0.5 * lean})`; ctx.shadowBlur = 38; ctx.shadowOffsetY = 6; fn(); ctx.restore(); };
      const limb = (arm, col) => { const ddx = arm.x1 - arm.x0, ddy = arm.y1 - arm.y0, l = Math.hypot(ddx, ddy) || 1, qx = -ddy / l * arm.w / 2, qy = ddx / l * arm.w / 2; ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(arm.x0 + qx, arm.y0 + qy); ctx.lineTo(arm.x1 + qx * 0.8, arm.y1 + qy * 0.8); ctx.lineTo(arm.x1 - qx * 0.8, arm.y1 - qy * 0.8); ctx.lineTo(arm.x0 - qx, arm.y0 - qy); ctx.fill(); };
      draw(() => {
        limb(sh.armCue, 'rgb(62,70,96)'); limb(sh.armBridge, 'rgb(62,70,96)');
        ctx.fillStyle = 'rgb(58,64,88)'; ctx.beginPath(); ctx.ellipse(sh.torso.x, sh.torso.y, sh.torso.a, sh.torso.b, sh.torso.rot, 0, 7); ctx.fill();
      });
      // forearms / hands in skin tone
      const hand = sh.hand;
      ctx.fillStyle = 'rgb(218,168,136)';
      ctx.beginPath(); ctx.ellipse(hand.x, hand.y, hand.rx, hand.ry, hand.rot, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.arc(sh.armCue.x1, sh.armCue.y1, 0.04, 0, 7); ctx.fill();
      draw(() => { ctx.fillStyle = 'rgb(38,30,26)'; ctx.beginPath(); ctx.arc(sh.head.x, sh.head.y, sh.head.r, 0, 7); ctx.fill(); });
    }
  }
}
