// Built-in table profiles, added to the saved-tables list the first time the app runs (never over a table the user saved under the same name).
// K: the Kier table, filmed from directly above on a hanging camera that sways a little: UK reds and yellows, 7 ft, curved cushions drawn by hand, and the outline goes round the OUTSIDE of the cushions (setup.outer).
// quad = the four cushion corners as fractions of the picture; curve = the same corners plus one Bezier control point per edge (top, right, bottom,
// left); setup.lrn = the red / yellow / black colour learned from the rack (it is replaced as soon as the app reads a rack for itself).
export const PRESETS = {
  K: {
    table: '7ft', set: 'uk', physics: { a: 0.1313, b: 0.04, E: 0.62 }, balls: {}, flip: false,
    quad: [[0.1493, 0.1817], [0.8868, 0.1728], [0.8835, 0.8356], [0.1554, 0.8648]],
    fish: 0,
    curve: { c: [[0.1493, 0.1817], [0.8868, 0.1728], [0.8835, 0.8356], [0.1554, 0.8648]], m: [[0.524, 0.0778], [0.9045, 0.5], [0.5359, 0.9767], [0.1304, 0.5475]] },
    setup: { rest: 0, sway: true, learn: true, outer: true, lrn: { R: [140, 100.9, 7], Y: [40.1, -20, 7], K: [16.3, 5.5, 1] } },
  },
};
