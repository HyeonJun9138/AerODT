// The water the map's terrain holds, found and given the surface real water has (ground_detail.js):
// the sky mirrored at a glancing look, the sun's glitter, ripples before the wind.
//
// The drone field has a river beside it and tells the surface one level (2026-11-21). The map a UAM
// flies over has the whole of the Han under it, and the terrain does not hold that as one level:
// measured in the packaged bare-earth terrain, the river is flat stretches (within 2 cm over 300 m)
// that step down along its length, 28.3 m at the east of Seoul to 25.1 m at the west in six steps.
// One level leaves every other stretch dry, or floods the banks of the lower ones.
//
// What does tell the river from the land beside it is that flatness: 4.2% of a 37 by 12 km grid over
// Seoul is flat to 6 cm with its eight neighbours, and that 4.2% is the river (and a lake or two).
// So this samples the terrain on a grid round the eye, calls the flat samples water, and lays their
// levels out as a picture the surface reads at each point of the ground: red is the level, green
// whether water is near. The picture follows the eye (another is made once the eye is 5 km from the
// middle of the one it has) and is made again when the terrain is changed.
//
// Presentation only. Nothing here knows a river from a reservoir, and nothing that flies reads it.
// Terrain that cannot be sampled cheaply (anything but the packaged terrain) is given no water.
import {GROUND_DETAIL, GroundDetail} from './ground_detail.js';

export const TERRAIN_WATER = Object.freeze({
  cellM: 125,          // one sample, and one texel of the picture
  cells: 256,          // along each side: 32 km square
  recentreM: 5000,     // another picture once the eye is this far from the middle of the one it has
  snapM: 2000,         // pictures are centred on multiples of this, so two of them share their samples
  maxEyeM: 12000,      // above this none of the water's surface is drawn, and none is looked for
  // The sheen fades out between these distances from the eye: inside what the picture always covers
  // (16 km from its middle, less the 5 km the eye may be off it and the kilometre of the snap).
  farM: Object.freeze([7000, 9500]),
  // Ground up to the first of these above the water's level is water, and bank from the second.
  // Wider than beside a drone field: the terrain's bank is a mesh some 20 to 40 m to a side that
  // starts inside the river the photograph shows, and a hard line up its first triangles is a saw.
  shoreM: Object.freeze([.25, 2.2]),
  flatM: .06,          // a sample and its eight neighbours within this are water
  mostlyFlat: .6,      // more of the grid flat than this is no terrain at all (an ellipsoid): no water
  reachCells: 3,       // the bank this many samples from water is still told the water's level
  stepM: .1,           // one step of the picture's red
  sampleLevel: 12,     // terrain tiles the samples are read from (76 m between heights)
  rebaseM: 60000,      // the frame the ripples are fixed to is moved once the eye is this far from it
  settleMs: 1200,      // after a picture, or a change of terrain, before another is started
  retryMs: 8000,       // after one that failed
  // Fallback for a scene without a supplied station or preset.
  wind: Object.freeze({from_deg: 270, speed_mps: 3}),
});

// Which samples of a grid of heights (row by row from the south-west) are water: those that are
// level with all eight of their neighbours. The edge of the grid has no neighbours to ask.
export function flatCells(heights, columns, rows, flatM = TERRAIN_WATER.flatM) {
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
  }
  return {water, count};
}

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
export function waterLevelField(heights, columns, rows,
  {flatM = TERRAIN_WATER.flatM, reachCells = TERRAIN_WATER.reachCells, stepM = TERRAIN_WATER.stepM, mostlyFlat = TERRAIN_WATER.mostlyFlat} = {}) {
  const none = {columns, rows, water: 0, base: 0, span: 255 * stepM, pixels: null};
  if (!(columns >= 3) || !(rows >= 3) || !heights || heights.length < columns * rows) return none;
  const {water, count} = flatCells(heights, columns, rows, flatM);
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
  }
  return {columns, rows, water: shown, base, span, pixels: shown ? pixels : null};
}

const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const inBounds = (bounds, longitude, latitude) => bounds.some(([west, south, east, north]) =>
  longitude >= west && longitude <= east && latitude >= south && latitude <= north);

// Heights of the terrain at `points` (Cartographic), or null from terrain this cannot read cheaply.
// Only the packaged terrain is read (local_terrain_provider.js): its tiles are grids of heights from
// this server. Outside what it covers, and from World Terrain alone, each height would be a search
// through a mesh, and the samples are left unknown instead.
export async function sampleFieldHeights(C, provider, points, {level = TERRAIN_WATER.sampleLevel, wait = pause} = {}) {
  const metadata = provider?.metadata, bounds = metadata?.bounds;
  if (!Array.isArray(bounds) || !bounds.length || typeof C.sampleTerrain !== 'function') return null;
  const degrees = 180 / Math.PI, inside = [], where = [];
  for (let i = 0; i < points.length; i++) {
    if (inBounds(bounds, points[i].longitude * degrees, points[i].latitude * degrees)) {inside.push(points[i]); where.push(i);}
    if (i % 8192 === 8191) await wait();
  }
  const heights = new Float32Array(points.length).fill(NaN);
  if (!inside.length) return heights;
  const tiles = Math.max(metadata.min_level ?? 0, Math.min(level, metadata.max_level ?? level));
  const sampled = await C.sampleTerrain(provider, tiles, inside);
  for (let k = 0; k < where.length; k++) {
    const height = sampled[k]?.height;
    if (Number.isFinite(height)) heights[where[k]] = height;
  }
  return heights;
}

function canvasPicture(pixels, columns, rows) {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = columns; canvas.height = rows;
  canvas.getContext('2d').putImageData(new ImageData(pixels, columns, rows), 0, 0);
  return canvas;
}

export class TerrainWater {
  // `still` keeps the ripples from moving (the page's reduced motion). `sample`, `picture`, `wait`,
  // `clock` and `Surface` are how the terrain is read, the picture made, a turn given up, the time
  // told and the surface drawn; they are given so this can be run without a browser.
  constructor(C, viewer, {still = false, settings = TERRAIN_WATER, sample = sampleFieldHeights, picture = canvasPicture,
    wait = pause, clock = () => performance.now(), Surface = GroundDetail} = {}) {
    Object.assign(this, {C, viewer, still, settings, sample, picture, wait, clock, Surface});
    this.enabled = false;
    this.surface = null;      // the enabled scene's material; its water mask arrives independently
    this.frame = null;        // the east-north-up frame the ripples and the picture are fixed to
    this.origin = null;
    this.field = null;        // {east, north, water}: the picture it has, by its middle over the frame
    this.laid = null;         // what the surface was last told
    this.provider = null;
    this.building = false; this.token = 0; this.readyAt = 0;
    this.light = null; this.wind = settings.wind;
    this.flatMap = false;
    this.last = null;         // {ms, water, samples} of the last picture made, for whoever measures
    this.scratch = {offset: new C.Cartesian3(), point: new C.Cartesian3(), world: new C.Cartesian3()};
  }

  // Off: the globe is left as it was found, and nothing is sampled.
  setEnabled(enabled) {
    enabled = Boolean(enabled);
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.drop();
    if (enabled) {
      // Installing a globe material changes every terrain shader. Do it with
      // the UAM scene settings so the usual loading-screen warmup includes it;
      // wet/dry surveys only change uniforms on the already drawable surface.
      const settings = this.settings;
      this.surface = new this.Surface(this.C, this.viewer, () => this.frame,
        {still: this.still, settings: {...GROUND_DETAIL, strength: 0, waterFarM: settings.farM, shoreM: settings.shoreM}});
      this.surface.setWaterField(null);
      if (this.light) this.surface.setLight(this.light);
      this.surface.setWind(this.wind);
    } else {
      this.surface?.destroy(); this.surface = null; this.frame = null; this.provider = null;
    }
    this.readyAt = 0;
  }

  // The scene's look (scene_look.js lookParameters): the sky the water mirrors and the sun that glitters on it.
  setLight(parameters) {
    this.light = parameters ?? this.light;
    if (this.light) this.surface?.setLight(this.light);
    const velocity = this.light?.precipitation?.wind;
    if (velocity?.length === 2 && velocity.every(Number.isFinite)) {
      const [east, north] = velocity;
      const speed = Math.hypot(east, north);
      this.setWind({speed_mps: speed, from_deg: speed ? (360 + Math.atan2(-east, -north) * 180 / Math.PI) % 360 : 0});
    } else this.setWind(this.settings.wind);
  }

  // {from_deg, speed_mps}: the ripples travel before it.
  setWind(wind) {
    this.wind = wind ?? this.settings.wind;
    this.surface?.setWind(this.wind);
  }

  // Forget the picture it has, and any being made.
  drop() {
    this.token++;
    this.building = false;
    this.field = null; this.laid = null; this.survey = null;
    this.surface?.setWaterField(null);
  }

  // Where the eye is over the frame, metres east and north of its origin.
  eyeOverFrame(position) {
    const C = this.C, frame = this.frame, offset = this.scratch.offset;
    offset.x = position.x - frame[12]; offset.y = position.y - frame[13]; offset.z = position.z - frame[14];
    return [offset.x * frame[0] + offset.y * frame[1] + offset.z * frame[2],
      offset.x * frame[4] + offset.y * frame[5] + offset.z * frame[6]];
  }

  // The surface told where the eye is, and nothing looked for or started: for a second picture of
  // the same scene from another eye (the cockpit's camera view, shared_view_camera.js), and for the
  // first one again once the camera is back. Drawn with the first eye's numbers, the water's ripples
  // and its mask lay turned and shifted in the second picture.
  bind(seconds = this.viewer.scene.aerodtAtmosphere?.values?.view?.z) {
    if (!this.enabled || !this.laid || !this.frame || this.flatMap) return;
    this.surface.update(Number.isFinite(seconds) ? seconds : this.clock() / 1000);
  }

  // Before each picture of the map: the surface is told where the eye is and the time, and another
  // picture of levels is started if the eye has moved off the one it has. `now` is milliseconds.
  update(now = this.clock(), seconds = this.viewer.scene.aerodtAtmosphere?.values?.view?.z) {
    if (!this.enabled) return;
    const {C, viewer, settings} = this, scene = viewer.scene, camera = viewer.camera;
    // The surface is worked out for a globe: on the flat map it is put away.
    const flatMap = Boolean(C.SceneMode) && scene.mode !== C.SceneMode.SCENE3D;
    if (flatMap !== this.flatMap) {
      this.flatMap = flatMap;
      this.surface?.setWaterField(flatMap ? null : this.laid);
    }
    if (this.laid && this.frame && !flatMap) this.surface.update(Number.isFinite(seconds) ? seconds : now / 1000);
    const eye = camera.positionCartographic;
    if (flatMap || !eye || !(eye.height < settings.maxEyeM)) return;
    const provider = viewer.terrainProvider;
    if (provider !== this.provider) {
      // Other ground: what was found in the old one says nothing about it.
      this.provider = provider;
      this.drop();
      this.readyAt = now + settings.settleMs;
    }
    if (this.building || now < this.readyAt) return;
    if (this.frame) {
      const [east, north] = this.eyeOverFrame(camera.positionWC);
      if (Math.hypot(east, north) > settings.rebaseM) {this.frame = null; this.drop();}
    }
    if (!this.frame) {
      this.origin = C.Cartesian3.fromRadians(eye.longitude, eye.latitude, 0);
      this.frame = C.Transforms.eastNorthUpToFixedFrame(this.origin);
    }
    const [east, north] = this.eyeOverFrame(camera.positionWC);
    if (this.field && Math.hypot(east - this.field.east, north - this.field.north) < settings.recentreM) return;
    const snap = value => Math.round(value / settings.snapM) * settings.snapM;
    const centre = {east: snap(east), north: snap(north)}, token = ++this.token, frame = this.frame;
    this.building = true;
    const started = now;
    this.build(token, centre, frame, provider).then(made => {
      if (token !== this.token) return;
      // Terrain that could not be read counts as looked at: it is not asked again from the same place.
      this.field = {...centre, water: made?.water ?? 0};
      this.last = {ms: Math.round(this.clock() - started), water: made?.water ?? 0, samples: settings.cells * settings.cells};
      this.readyAt = this.clock() + settings.settleMs;
    }, () => {
      if (token === this.token) this.readyAt = this.clock() + settings.retryMs;
    }).finally(() => {if (token === this.token) this.building = false;});
  }

  // Sample the terrain round `centre` and lay what water is found. Resolves to the field made, or
  // null when another build has taken its place or the terrain cannot be read.
  async build(token, centre, frame, provider) {
    const {C, settings} = this, {cells, cellM} = settings, size = cells * cellM;
    const west = centre.east - size / 2, south = centre.north - size / 2;
    const {point, world} = this.scratch, points = [];
    for (let row = 0; row < cells; row++) {
      for (let col = 0; col < cells; col++) {
        point.x = west + (col + .5) * cellM; point.y = south + (row + .5) * cellM; point.z = 0;
        C.Matrix4.multiplyByPoint(frame, point, world);
        points.push(C.Cartographic.fromCartesian(world));
      }
      // A sixteenth of the grid at a time, so no picture of the map waits on this.
      if (row % 16 === 15) {await this.wait(); if (token !== this.token) return null;}
    }
    const heights = await this.sample(C, provider, points, {level: settings.sampleLevel, wait: this.wait});
    if (token !== this.token || !heights) return null;
    await this.wait();
    const field = waterLevelField(heights, cells, cells, settings);
    if (token !== this.token) return null;
    // A nearby luminaire can query this completed grid without requesting
    // another tile or synchronously reading depth from the rendered scene.
    this.survey = {frame, cells, cellM, west, south, heights, pixels: field.pixels, base: field.base, span: field.span};
    if (!field.pixels) {
      this.laid = null;
      this.surface?.setWaterField(null);
      return field;
    }
    this.laid = {image: this.picture(field.pixels, cells, cells), west, south, size, base: field.base, span: field.span};
    if (!this.flatMap) this.surface?.setWaterField(this.laid);
    return field;
  }

  destroy() {
    this.setEnabled(false);
  }
}
