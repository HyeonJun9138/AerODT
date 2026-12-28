// The water's levels away from the thread that draws the map: a grid of heights comes in, the picture of levels goes
// back (terrain_water_levels.js). Both arrays are handed over and not copied. One grid per worker (terrain_water.js).
import {waterLevelField} from './terrain_water_levels.js';

self.onmessage = ({data: {heights, columns, rows, settings}}) => {
  try {
    const field = waterLevelField(heights, columns, rows, settings);
    self.postMessage({field}, field.pixels ? [field.pixels.buffer] : []);
  } catch {
    self.postMessage({error: true});
  }
};
