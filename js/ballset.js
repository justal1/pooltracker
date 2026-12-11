// Ball definitions: id 0 = cue ball, 1-7 solids, 8 = black, 9-15 stripes.
import { rgb2hsv } from './geometry.js';

export const BALL_R = 0.028575; // 57.15 mm diameter (standard pool ball)

const BASE = {
  1: [244, 196, 24],  // yellow
  2: [24, 70, 170],   // blue
  3: [205, 30, 35],   // red
  4: [95, 40, 130],   // purple
  5: [235, 110, 20],  // orange
  6: [10, 88, 48],    // green (deliberately close to cloth: a hard case)
  7: [120, 30, 35],   // maroon
};

export const BALLS = [];
BALLS.push({ id: 0, name: 'Cue', type: 'cue', color: [240, 238, 228] });
for (let i = 1; i <= 15; i++) {
  if (i === 8) { BALLS.push({ id: 8, name: '8', type: 'eight', color: [18, 18, 20] }); continue; }
  const base = BASE[i <= 7 ? i : i - 8];
  BALLS.push({ id: i, name: String(i), type: i < 8 ? 'solid' : 'stripe', color: base, num: i <= 7 ? i : i - 8 });
}

export const WHITE = [240, 238, 230];

export function ballType(id) {
  if (id === 0) return 'cue';
  if (id === 8) return 'eight';
  return id < 8 ? 'solid' : 'stripe';
}

/** Nominal appearance templates used by the classifier: hue / sat / val of the coloured part. */
export const TEMPLATES = (() => {
  const t = {};
  for (let i = 1; i <= 15; i++) {
    if (i === 8) continue;
    const [h, s, v] = rgb2hsv(...BASE[i <= 7 ? i : i - 8]);
    t[i] = { hue: h, sat: s, val: v * 0.82 }; // shading darkens the average a little
  }
  return t;
})();

export function ballCss(id) {
  if (id === 0) return 'rgb(240,238,228)';
  if (id === 8) return 'rgb(20,20,22)';
  const c = BALLS[id].color;
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
