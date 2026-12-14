// RoomWatch: learns what the room around the table looks like (walls, floor, furniture, anything that does not move) and reports the player.
// It works on a coarse grid over the whole camera picture, outside the table. A person is a person-sized patch of cells that differs from the
// learned room. "near" means that patch touches the area next to the table. When someone steps up to the table from further away the balls have
// stopped, so the pipeline can close the last shot. Inert (valid=false) when the camera shows hardly any room.
const GW = 64;

function inPoly(q, x, y) {
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (c !== 0) { if (s === 0) s = c > 0 ? 1 : -1; else if ((c > 0 ? 1 : -1) !== s) return false; }
  }
  return true;
}

export class RoomWatch {
  constructor() { this.reset(); }
  reset() {
    this.key = ''; this.bg = null; this.t0 = null; this.lastT = null;
    this.onN = 0; this.offN = 0; this.nOn = 0; this.nOff = 0; this.present = false; this.near = false;
    this.lastNearT = -99; this.info = { valid: false, present: false, near: false, area: 0, cx: 0, cy: 0, cover: false, events: [] };
  }
  setup(w, h, quad) {
    const key = `${w}x${h}:${quad.map((p) => p.map(Math.round).join(',')).join(';')}`;
    if (key === this.key) return;
    this.key = key; this.GW = GW; this.GH = Math.max(8, Math.round(GW * h / w)); this.w = w; this.h = h;
    const n = this.GW * this.GH, cx = quad.reduce((a, p) => a + p[0], 0) / 4, cy = quad.reduce((a, p) => a + p[1], 0) / 4;
    const wide = quad.map((p) => [cx + (p[0] - cx) * 1.45, cy + (p[1] - cy) * 1.45]);
    this.cls = new Uint8Array(n);            // 0 on the table, 1 next to it, 2 elsewhere
    let outside = 0;
    for (let j = 0; j < this.GH; j++) for (let i = 0; i < this.GW; i++) {
      const x = (i + 0.5) * w / this.GW, y = (j + 0.5) * h / this.GH;
      const c = inPoly(quad, x, y) ? 0 : inPoly(wide, x, y) ? 1 : 2;
      this.cls[j * this.GW + i] = c; if (c) outside++;
    }
    this.outsideFrac = outside / n; this.bg = null; this.t0 = null;
  }
  sample(img) {
    const { GW, GH } = this, d = img.data, w = img.width, h = img.height, out = new Float32Array(GW * GH * 3);
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) {
        const x = Math.min(w - 1, Math.floor((i + (dx + 0.5) / 3) * w / GW)), y = Math.min(h - 1, Math.floor((j + (dy + 0.5) / 3) * h / GH)), p = (y * w + x) * 4;
        r += d[p]; g += d[p + 1]; b += d[p + 2];
      }
      const o = (j * GW + i) * 3; out[o] = r / 9; out[o + 1] = g / 9; out[o + 2] = b / 9;
    }
    return out;
  }
  update(img, quad, t) {
    const events = [];
    if (!quad || !img) { this.info = { ...this.info, valid: false, events }; return this.info; }
    this.setup(img.width, img.height, quad);
    if (this.outsideFrac < 0.15) { this.info = { valid: false, present: false, near: false, area: 0, cx: 0, cy: 0, cover: false, events }; return this.info; }
    const { GW, GH, cls } = this, n = GW * GH, cur = this.sample(img);
    if (!this.bg) { this.bg = cur.slice(); this.t0 = t; this.lastT = t; this.lastNearT = t; this.info = { valid: true, present: false, near: false, area: 0, cx: 0, cy: 0, cover: false, events }; return this.info; }
    const dt = Math.max(0.001, Math.min(0.5, t - this.lastT)); this.lastT = t;
    const lum = (a, o) => 0.3 * a[o] + 0.59 * a[o + 1] + 0.11 * a[o + 2];
    // exposure drift: the typical brightness ratio of the room, taken out before comparing
    const ratios = []; for (let c = 0; c < n; c += 5) if (cls[c]) { const b = lum(this.bg, c * 3); if (b > 25) ratios.push(lum(cur, c * 3) / b); }
    ratios.sort((a, b) => a - b); const gain = Math.min(1.6, Math.max(0.6, ratios.length ? ratios[ratios.length >> 1] : 1));
    const fg = new Uint8Array(n); let nOut = 0, nFg = 0;
    for (let c = 0; c < n; c++) {
      if (!cls[c]) continue; nOut++;
      const o = c * 3; let m = 0; for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(cur[o + k] / gain - this.bg[o + k]));
      if (m > 30 + 0.12 * lum(this.bg, o)) { fg[c] = 1; nFg++; }
    }
    const cover = nFg > 0.55 * nOut;      // the lens is covered or the lights changed: that is not a person in the room
    // connected patches of changed cells
    let best = null;
    if (!cover) {
      const seen = new Uint8Array(n), minCells = Math.max(8, 0.005 * n);
      for (let s = 0; s < n; s++) {
        if (!fg[s] || seen[s]) continue;
        const st = [s]; seen[s] = 1; let area = 0, sx = 0, sy = 0, near = false;
        while (st.length) {
          const c = st.pop(), i = c % GW, j = (c / GW) | 0; area++; sx += i; sy += j; if (cls[c] === 1) near = true;
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= GW || b >= GH) continue; const q = b * GW + a; if (fg[q] && !seen[q]) { seen[q] = 1; st.push(q); } }
        }
        if (area >= minCells && (!best || area > best.area)) best = { area, cx: sx / area / GW, cy: sy / area / GH, near };
        else if (area >= minCells && best && near && !best.near) best.near = true;
      }
    }
    // debounce: on after 3 frames, off after 12
    const rawP = !!best, rawN = !!(best && best.near);
    this.onN = rawP ? this.onN + 1 : 0; this.offN = rawP ? 0 : this.offN + 1;
    if (!this.present && this.onN >= 3) this.present = true; else if (this.present && this.offN >= 12) this.present = false;
    this.nOn = rawN ? this.nOn + 1 : 0; this.nOff = rawN ? 0 : this.nOff + 1;
    const wasNear = this.near;
    if (!this.near && this.nOn >= 3) this.near = true; else if (this.near && this.nOff >= 12) this.near = false;
    if (this.near && !wasNear && t - this.lastNearT >= 1.5) events.push('arrive');
    if (!this.near && wasNear) events.push('leave');
    if (this.near) this.lastNearT = t;
    // learn the room: unchanged cells quickly (a few seconds), changed cells (a person standing still) very slowly
    if (!cover) {
      const aB = 1 - Math.exp(-dt / 4), aF = 1 - Math.exp(-dt / 150), learn = t - this.t0 < 1.0 ? 0.3 : 0;
      for (let c = 0; c < n; c++) { if (!cls[c]) continue; const a = learn || (fg[c] ? aF : aB), o = c * 3; for (let k = 0; k < 3; k++) this.bg[o + k] += a * (cur[o + k] / (fg[c] ? 1 : gain) - this.bg[o + k]); }
    }
    this.info = { valid: true, present: this.present, near: this.near, area: best ? best.area / n : 0, cx: best ? best.cx : 0, cy: best ? best.cy : 0, cover, events };
    return this.info;
  }
}
