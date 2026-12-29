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
//
// Nobody waits for it, so it keeps out of the way of what somebody does wait for. It starts once the view is at rest
// and its ground has come (or after a while, whatever the view does), reads its heights a few tiles at a time, works
// between pictures and hands the levels to a worker (terrain_water_worker.js). The picture it has stays, whole, until
// the next one is finished: the street lamps stand on it too (night_roads.js).
import {GROUND_DETAIL, GroundDetail} from './ground_detail.js';
import {inTurns} from './in_turns.js';
import {WATER_LEVELS, waterLevelSteps} from './terrain_water_levels.js';
export {flatCells, waterLevelField} from './terrain_water_levels.js';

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
  ...WATER_LEVELS,     // what counts as water, how far its bank reaches and the step of the picture's red
  sampleLevel: 12,     // terrain tiles the samples are read from (76 m between heights)
  rebaseM: 60000,      // the frame the ripples are fixed to is moved once the eye is this far from it
  settleMs: 1200,      // after a picture, or a change of terrain, before another is started
  retryMs: 8000,       // after one that failed
  restMs: 1000,        // the view at rest and its ground loaded for this long before one is started
  longestMs: 8000,     // or this long after it was first wanted: a view that never rests has water too
  places: 3,           // terrain tiles read at once: half of what the packaged terrain works on (local_terrain_provider.js)
  // The first water comes up to its level in this time, from this far below it: past the highest ground either surface
  // takes for water (shoreM above; night_street_shader.js waterAt), so it starts from none. What is drawn depends on how far the
  // ground stands above the level, which makes the rise a fade, alike everywhere.
  riseMs: 320, riseM: 5.2,
  // Fallback for a scene without a supplied station or preset.
  wind: Object.freeze({from_deg: 270, speed_mps: 3}),
});

const inBounds = (bounds, longitude, latitude) => bounds.some(([west, south, east, north]) =>
  longitude >= west && longitude <= east && latitude >= south && latitude <= north);

// The points inside the bounds by the terrain tile each lies in: [{points, where}], `where` their places in the list.
function* byTile(scheme, bounds, points, level) {
  const degrees = 180 / Math.PI, tiles = new Map(), at = {x: 0, y: 0};
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (inBounds(bounds, point.longitude * degrees, point.latitude * degrees) && scheme.positionToTileXY(point, level, at)) {
      const key = at.y * 2 ** 26 + at.x;
      let tile = tiles.get(key);
      if (!tile) tiles.set(key, tile = {points: [], where: []});
      tile.points.push(point); tile.where.push(i);
    }
    if (i % 512 === 511) yield;
  }
  return [...tiles.values()];
}

// Heights of the terrain at `points` (Cartographic), or null from terrain this cannot read cheaply.
// Only the packaged terrain is read (local_terrain_provider.js): its tiles are grids of heights from
// this server. Outside what it covers, and from World Terrain alone, each height would be a search
// through a mesh, and the samples are left unknown instead.
// Asked in one go, the engine's sampler sorts all points and takes every place the terrain has, and the ground in view
// waits behind some 56 tiles. So it is asked tile by tile, `places` of them at once, for as long as `current` says that
// the answer is still wanted.
export async function sampleFieldHeights(C, provider, points,
  {level = TERRAIN_WATER.sampleLevel, places = TERRAIN_WATER.places, wait, current = () => true} = {}) {
  const metadata = provider?.metadata, bounds = metadata?.bounds;
  if (!Array.isArray(bounds) || !bounds.length || typeof C.sampleTerrain !== 'function') return null;
  const heights = new Float32Array(points.length).fill(NaN);
  const at = Math.max(metadata.min_level ?? 0, Math.min(level, metadata.max_level ?? level));
  const waiting = await inTurns(byTile(provider.tilingScheme, bounds, points, at), {rest: wait});
  const read = async () => {
    for (let tile; current() && (tile = waiting.shift());) {
      const sampled = await C.sampleTerrain(provider, at, tile.points);
      for (let k = 0; k < tile.where.length; k++) {
        const height = sampled[k]?.height;
        if (Number.isFinite(height)) heights[tile.where[k]] = height;
      }
    }
  };
  try {await Promise.all(Array.from({length: places}, read));}
  finally {waiting.length = 0;}   // one that failed: the others stop as well
  return heights;
}

const createWorker = () => new Worker(new URL('./terrain_water_worker.js', import.meta.url), {type: 'module'});
// The levels of a grid from a worker of its own, let go of with its answer: a survey is made every few kilometres.
function levelsAway(create, heights, columns, rows, {flatM, reachCells, stepM, mostlyFlat}, patienceMs = 10000) {
  let worker, timer;
  return new Promise((resolve, reject) => {
    worker = create();
    timer = setTimeout(() => reject(new Error('No answer from the water worker')), patienceMs);
    worker.onmessage = ({data}) => (data?.field ? resolve(data.field) : reject(new Error('Water worker failed')));
    worker.onerror = event => {event.preventDefault?.(); reject(new Error('Water worker unavailable'));};
    // The page keeps its own grid: the lamps read it, and the steps can still be taken here if the worker fails.
    const sent = heights.slice();
    worker.postMessage({heights: sent, columns, rows, settings: {flatM, reachCells, stepM, mostlyFlat}}, [sent.buffer]);
  }).finally(() => {clearTimeout(timer); worker?.terminate();});
}
export async function waterLevels(heights, columns, rows, settings = TERRAIN_WATER,
  {create = typeof Worker === 'function' ? createWorker : null, wait} = {}) {
  if (create) {
    try {return await levelsAway(create, heights, columns, rows, settings);} catch {/* the same steps, here */}
  }
  return inTurns(waterLevelSteps(heights, columns, rows, settings), {rest: wait});
}

function canvasPicture(pixels, columns, rows) {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = columns; canvas.height = rows;
  canvas.getContext('2d').putImageData(new ImageData(pixels, columns, rows), 0, 0);
  return canvas;
}

export class TerrainWater {
  // `still` keeps the ripples from moving (the page's reduced motion). `busy` says whether the view is moving or still
  // waits for its ground. `sample`, `levels`, `picture`, `wait`, `clock` and `Surface` are how the terrain is read, the
  // levels worked out, the picture made, a turn given up (in_turns.js), the time told and the surface drawn; they are
  // given so this can be run without a browser.
  constructor(C, viewer, {still = false, busy = () => false, settings = TERRAIN_WATER, sample = sampleFieldHeights, levels = waterLevels,
    picture = canvasPicture, wait, clock = () => performance.now(), Surface = GroundDetail} = {}) {
    Object.assign(this, {C, viewer, still, busy, settings, sample, levels, picture, wait, clock, Surface});
    this.enabled = false;
    this.surface = null;      // the enabled scene's material; its water mask arrives independently
    this.frame = null;        // the east-north-up frame the ripples and the picture are fixed to
    this.origin = null;
    this.field = null;        // {east, north, water}: the picture it has, by its middle over the frame
    this.laid = null;         // what the surface was last told
    this.provider = null;
    this.building = false; this.token = 0; this.readyAt = 0;
    this.restAt = 0;          // when the view will have been at rest for long enough
    this.wantedAt = null;     // since when another picture is wanted
    this.rising = null;       // {base, from}: the first water on its way up to its level
    this.light = null; this.wind = settings.wind;
    this.flatMap = false;
    this.last = null;         // {ms, water, samples} of the last picture made, for whoever measures
    this.twin = null;         // another picture of the same ground (a flight room's second camera): one survey serves both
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
    this.wantedAt = null; this.rising = null;
    this.surface?.setWaterField(null);
  }

  // The first water on its way up to its level (settings.riseM); the surface reads where it is.
  rise(now) {
    const {rising, laid, settings} = this;
    if (!rising || !laid) return;
    const left = Math.max(0, Math.min(1, 1 - (now - (rising.from ??= now)) / settings.riseMs));
    laid.base = rising.base - settings.riseM * left;
    this.surface?.setWaterField(laid);
    if (!left) this.rising = null;
    this.viewer.scene.requestRender?.();
  }

  // Where the eye is over the frame, metres east and north of its origin.
  eyeOverFrame(position, frame = this.frame) {
    const offset = this.scratch.offset;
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
    this.seenAt = now;
    const {C, viewer, settings} = this, scene = viewer.scene, camera = viewer.camera;
    if (this.busy()) this.restAt = now + settings.restMs;
    // The surface is worked out for a globe: on the flat map it is put away.
    const flatMap = Boolean(C.SceneMode) && scene.mode !== C.SceneMode.SCENE3D;
    if (flatMap !== this.flatMap) {
      this.flatMap = flatMap;
      this.surface?.setWaterField(flatMap ? null : this.laid);
    }
    if (!flatMap) this.rise(now);
    if (this.laid && this.frame && !flatMap) this.surface.update(Number.isFinite(seconds) ? seconds : now / 1000);
    const eye = camera.positionCartographic;
    // Nothing is wanted here, and what was wanted before counts from its return again (longestMs).
    if (flatMap || !eye || !(eye.height < settings.maxEyeM)) {this.wantedAt = null; return;}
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
    if (this.field && Math.hypot(east - this.field.east, north - this.field.north) < settings.recentreM) {this.wantedAt = null; return;}
    if (this.twin && this.share(this.twin, now)) {this.wantedAt = null; return;}
    // Wanted, but the view's own ground and the hand on it come first.
    this.wantedAt ??= now;
    if (now < this.restAt && now - this.wantedAt < settings.longestMs) return;
    this.wantedAt = null;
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

  // What the twin has found is taken as it is, where this eye is well inside it, and while it is still looking there this
  // one waits. A twin nobody draws has stopped following its eye and is not waited for.
  share(twin, now) {
    const near = field => {
      const [east, north] = this.eyeOverFrame(this.viewer.camera.positionWC, twin.frame);
      return Math.hypot(east - field.east, north - field.north) < this.settings.recentreM;
    };
    if (!twin.enabled || !twin.frame || twin.provider?.metadata?.version !== this.provider?.metadata?.version) return false;
    if (twin.field && near(twin.field)) {
      this.token++; this.rising = null;
      Object.assign(this, {frame: twin.frame, origin: twin.origin, field: twin.field, survey: twin.survey});
      this.laid = twin.laid && {...twin.laid, base: twin.rising?.base ?? twin.laid.base};
      if (!this.flatMap) this.surface?.setWaterField(this.laid);
      return true;
    }
    return twin.building && now - (twin.seenAt ?? -Infinity) < 1000;
  }

  // The points of the survey, row by row from its south-west corner.
  * points(frame, west, south) {
    const {C} = this, {cells, cellM} = this.settings, {point, world} = this.scratch, points = [];
    for (let row = 0; row < cells; row++) {
      for (let col = 0; col < cells; col++) {
        point.x = west + (col + .5) * cellM; point.y = south + (row + .5) * cellM; point.z = 0;
        C.Matrix4.multiplyByPoint(frame, point, world);
        points.push(C.Cartographic.fromCartesian(world));
      }
      yield;
    }
    return points;
  }

  // Sample the terrain round `centre` and lay what water is found. Resolves to the field made, or
  // null when another build has taken its place or the terrain cannot be read.
  async build(token, centre, frame, provider) {
    const {C, settings, wait} = this, {cells, cellM} = settings, size = cells * cellM;
    const west = centre.east - size / 2, south = centre.north - size / 2;
    const current = () => token === this.token;
    const points = await inTurns(this.points(frame, west, south), {rest: wait});
    if (!current()) return null;
    const heights = await this.sample(C, provider, points, {level: settings.sampleLevel, places: settings.places, wait, current});
    if (!current() || !heights) return null;
    const field = await this.levels(heights, cells, cells, settings, {wait});
    if (!current()) return null;
    // A nearby luminaire can query this completed grid without requesting
    // another tile or synchronously reading depth from the rendered scene.
    this.survey = {frame, cells, cellM, west, south, heights, pixels: field.pixels, base: field.base, span: field.span};
    if (!field.pixels) {
      this.laid = null;
      this.surface?.setWaterField(null);
      return field;
    }
    // The picture before it had the same water where the two overlap. Only where there was none does it come up, and it
    // is laid where its way up begins: a picture may be drawn before the next update (globe.js, on the way to the flat map).
    this.rising = !this.laid && this.enabled ? {base: field.base} : null;
    this.laid = {image: this.picture(field.pixels, cells, cells), west, south, size, base: field.base - (this.rising ? settings.riseM : 0), span: field.span};
    if (!this.flatMap) this.surface?.setWaterField(this.laid);
    return field;
  }

  destroy() {
    this.setEnabled(false);
  }
}
