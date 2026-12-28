// The levels of the water in a grid of terrain heights (terrain_water.js), and nothing of the page: the same steps run
// in a worker (terrain_water_worker.js) or, where there is none, between pictures.
//
// In one piece they are 29 ms on a fast desktop and 100 ms on an office computer, so they are written as steps that may
// be left after every few rows (in_turns.js). The numbers do not depend on who runs them or how often they are left.
import {atOnce} from './in_turns.js';

export const WATER_LEVELS = Object.freeze({
  flatM: .06,          // a sample and its eight neighbours within this are water
  mostlyFlat: .6,      // more of the grid flat than this is no terrain at all (an ellipsoid): no water
  reachCells: 3,       // the bank this many samples from water is still told the water's level
  stepM: .1,           // one step of the picture's red
});
// Rows between two places where the work may be left: about a tenth of a millisecond on a fast desktop.
const ROWS = 8;

// Which samples of a grid of heights (row by row from the south-west) are water: those that are
// level with all eight of their neighbours. The edge of the grid has no neighbours to ask.
export function* flatCellSteps(heights, columns, rows, flatM = WATER_LEVELS.flatM) {
  const water = new Uint8Array(columns * rows);
  let count = 0;
  for (let row = 1; row < rows - 1; row++) {
    for (let col = 1; col < columns - 1; col++) {
      let low = Infinity, high = -Infinity, known = true;
      for (let dr = -1; dr <= 1 && known; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const height = heights[(row + dr) * columns + col + dc];
          if (!Number.isFinite(height)) {known = false; break;}
          if (height < low) low = height;
          if (height > high) high = height;
        }
      }
      if (known && high - low <= flatM) {water[row * columns + col] = 1; count++;}
    }
    if (row % ROWS === 0) yield;
  }
  return {water, count};
}
export const flatCells = (...grid) => atOnce(flatCellSteps(...grid));

// The picture of water levels for a grid of heights: {columns, rows, water, base, span, pixels}.
// `water` is how many samples are water; with none, or with terrain that is flat everywhere,
// `pixels` is null. Otherwise `pixels` is RGBA, the top row the grid's northernmost:
//   red    the water's level there, in steps of `stepM` above `base`;
//   green  255 on the water and on the bank within `reachCells` of it, 0 elsewhere.
//   blue   metres above base - 16 (0 is unknown) for the city light projection.
// A sample that is not water is told the highest level of the water within reach of it. Highest,
// because where the river steps down the samples on both sides of the step are not flat, and the
// ground there may be at either level: told the higher one, the lower side is water a little below
// its level, which the surface takes for water; told the lower one, the upper side would be dry land.
export function* waterLevelSteps(heights, columns, rows,
  {flatM = WATER_LEVELS.flatM, reachCells = WATER_LEVELS.reachCells, stepM = WATER_LEVELS.stepM, mostlyFlat = WATER_LEVELS.mostlyFlat} = {}) {
  const none = {columns, rows, water: 0, base: 0, span: 255 * stepM, pixels: null};
  if (!(columns >= 3) || !(rows >= 3) || !heights || heights.length < columns * rows) return none;
  const {water, count} = yield* flatCellSteps(heights, columns, rows, flatM);
  if (!count || count > (columns - 2) * (rows - 2) * mostlyFlat) return none;
  const total = columns * rows;
  let levels = new Float32Array(total).fill(NaN);
  const near = new Uint8Array(total);   // 1 on the water and within reach of it
  let lowest = Infinity;
  for (let i = 0; i < total; i++) if (water[i]) {levels[i] = heights[i]; near[i] = 1; if (heights[i] < lowest) lowest = heights[i];}
  // One pass more than the reach, so the picture has a level to blend towards past where water is near.
  for (let pass = 1; pass <= reachCells + 1; pass++) {
    const next = Float32Array.from(levels);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const i = row * columns + col;
        if (water[i]) continue;
        let best = levels[i];
        for (let dr = -1; dr <= 1; dr++) {
          const r = row + dr;
          if (r < 0 || r >= rows) continue;
          for (let dc = -1; dc <= 1; dc++) {
            const c = col + dc;
            if (c < 0 || c >= columns) continue;
            const level = levels[r * columns + c];
            if (level > best || (Number.isNaN(best) && Number.isFinite(level))) best = level;
          }
        }
        if (Number.isFinite(best)) {
          next[i] = best;
          if (pass <= reachCells && Number.isNaN(levels[i])) near[i] = 1;
        }
      }
      if (row % ROWS === 0) yield;
    }
    levels = next;
  }
  const base = Math.floor(lowest / stepM) * stepM, span = 255 * stepM;
  const pixels = new Uint8ClampedArray(total * 4);
  let shown = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const i = row * columns + col, o = ((rows - 1 - row) * columns + col) * 4;
      const step = Number.isFinite(levels[i]) ? Math.round((levels[i] - base) / stepM) : 0;
      // Water too far above the lowest to be told in one picture (a reservoir in the hills) is left out.
      const told = near[i] && step <= 255;
      pixels[o] = Math.min(255, Math.max(0, step));
      pixels[o + 1] = told ? 255 : 0;
      pixels[o + 2] = Number.isFinite(heights[i]) ? Math.max(1, Math.round(heights[i] - base) + 16) : 0;
      pixels[o + 3] = 255;
      if (told && water[i]) shown++;
    }
    if (row % ROWS === 0) yield;
  }
  return {columns, rows, water: shown, base, span, pixels: shown ? pixels : null};
}
export const waterLevelField = (...grid) => atOnce(waterLevelSteps(...grid));
