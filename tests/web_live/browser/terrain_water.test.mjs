// The water the map's terrain holds, given a water's surface (visualization/web/
// terrain_water.js, ground_detail.js): how water is told from land, how its levels are laid out as
// a picture, when the picture is made again, and that far-off water is rough water and not a mirror.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TERRAIN_WATER, TerrainWater, flatCells, sampleFieldHeights, waterLevelField, waterLevels} from '../../../visualization/web/terrain_water.js';
import {waterLevelSteps} from '../../../visualization/web/terrain_water_levels.js';
import {GROUND_DETAIL, GROUND_DETAIL_SOURCE, GroundDetail} from '../../../visualization/web/ground_detail.js';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

// A grid of heights, row by row from the south-west: a river four rows wide across the middle that
// steps down half a metre half way along (as the Han does), rough land either side of it.
const COLUMNS = 24, ROWS = 16, RIVER = [6, 7, 8, 9], HIGH = 27.16, LOW = 26.64, STEP_AT = 12;
function country({river = true} = {}) {
  const heights = new Float32Array(COLUMNS * ROWS);
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLUMNS; col++) {
      const land = 31 + ((row * 7 + col * 13) % 9) * .4 + Math.abs(row - 7.5) * .8;
      heights[row * COLUMNS + col] = river && RIVER.includes(row) ? (col < STEP_AT ? LOW : HIGH) : land;
    }
  }
  return heights;
}
const pixel = (field, row, col) => {const o = ((field.rows - 1 - row) * field.columns + col) * 4; return [...field.pixels.slice(o, o + 4)];};
const level = (field, row, col) => field.base + pixel(field, row, col)[0] / 255 * field.span;

test('water is the ground that is level with all of its neighbours, and nothing else is', () => {
  const {water, count} = flatCells(country(), COLUMNS, ROWS);
  // The two middle rows of the river, less the two columns either side of the step.
  const expected = [];
  for (const row of [7, 8]) for (let col = 1; col < COLUMNS - 1; col++) if (col !== STEP_AT - 1 && col !== STEP_AT) expected.push(row * COLUMNS + col);
  assert.deepEqual([...water].flatMap((w, i) => (w ? [i] : [])), expected);
  assert.equal(count, expected.length);
  // A sample that is not known has no say, and neither have its neighbours.
  const holed = country(); holed[7 * COLUMNS + 5] = NaN;
  const around = flatCells(holed, COLUMNS, ROWS).water;
  for (const col of [4, 5, 6]) assert.equal(around[7 * COLUMNS + col], 0, `beside the hole, column ${col}`);
  assert.equal(around[7 * COLUMNS + 8], 1);
  // A looser limit takes the step for water too.
  assert.ok(flatCells(country(), COLUMNS, ROWS, .6).count > count);
  assert.equal(flatCells(country({river: false}), COLUMNS, ROWS).count, 0, 'rough land has none');
});

test('the picture tells each place its water\'s level, the bank within reach, and the higher level across a step', () => {
  const field = waterLevelField(country(), COLUMNS, ROWS);
  assert.ok(field.pixels && field.water > 0);
  assert.equal(field.span, 255 * TERRAIN_WATER.stepM);
  assert.ok(field.base <= LOW && field.base > LOW - TERRAIN_WATER.stepM - 1e-6, `the lowest water is the bottom of the scale (${field.base})`);
  // On the water: its own level, to a step of the scale, and marked as water.
  assert.ok(Math.abs(level(field, 7, 3) - LOW) <= TERRAIN_WATER.stepM / 2 + 1e-6);
  assert.ok(Math.abs(level(field, 8, 20) - HIGH) <= TERRAIN_WATER.stepM / 2 + 1e-6);
  assert.equal(pixel(field, 7, 3)[1], 255);
  assert.equal(pixel(field, 7, 3)[3], 255, 'opaque: a canvas keeps its colours only where it is');
  // The two columns at the step are not level with their neighbours. Both are told the upper
  // stretch's level, so the ground there is water whichever side of the step it turns out to be.
  for (const col of [STEP_AT - 1, STEP_AT]) {
    assert.ok(Math.abs(level(field, 7, col) - HIGH) <= TERRAIN_WATER.stepM / 2 + 1e-6, `column ${col} is told ${level(field, 7, col)}`);
    assert.equal(pixel(field, 7, col)[1], 255);
  }
  // The lower stretch keeps its own level right up to the step.
  assert.ok(Math.abs(level(field, 7, STEP_AT - 2) - LOW) <= TERRAIN_WATER.stepM / 2 + 1e-6);
  // The bank: the river's outer rows and the land within reach of it are told the level beside them;
  // land further off is not near any water.
  const reach = TERRAIN_WATER.reachCells;
  assert.equal(pixel(field, 8 + reach, 3)[1], 255);
  assert.ok(Math.abs(level(field, 8 + reach, 3) - LOW) <= TERRAIN_WATER.stepM / 2 + 1e-6);
  assert.equal(pixel(field, 8 + reach + 1, 3)[1], 0, 'past the reach');
  assert.ok(Math.abs(level(field, 8 + reach + 1, 3) - LOW) <= TERRAIN_WATER.stepM / 2 + 1e-6, 'but with a level to blend towards');
  assert.equal(pixel(field, 15, 3)[1], 0);
  // South is at the bottom of the picture: the grid's first row is the picture's last.
  const south = waterLevelField(country().map((h, i) => (Math.floor(i / COLUMNS) < 3 ? 20 : 40 + (i % 5))), COLUMNS, ROWS);
  assert.equal(south.pixels[((ROWS - 1 - 1) * COLUMNS + 5) * 4 + 1], 255, 'water in the south rows is in the bottom rows');
  assert.equal(south.pixels[(1 * COLUMNS + 5) * 4 + 1], 0);
});

test('no water is found in rough land, in ground that is flat everywhere, or in nothing', () => {
  assert.equal(waterLevelField(country({river: false}), COLUMNS, ROWS).pixels, null);
  // An ellipsoid is level everywhere: that is no terrain, not a sea.
  const flat = waterLevelField(new Float32Array(COLUMNS * ROWS).fill(0), COLUMNS, ROWS);
  assert.equal(flat.pixels, null);
  assert.equal(flat.water, 0);
  assert.equal(waterLevelField(new Float32Array(COLUMNS * ROWS).fill(NaN), COLUMNS, ROWS).pixels, null);
  assert.equal(waterLevelField(null, COLUMNS, ROWS).pixels, null);
  assert.equal(waterLevelField(country(), 2, 2).pixels, null);
  // Water too far above the lowest to be told in one picture is left out, and the rest stays.
  const lake = country();
  for (const row of [12, 13, 14]) for (const col of [18, 19, 20]) lake[row * COLUMNS + col] = LOW + 80;
  const both = waterLevelField(lake, COLUMNS, ROWS);
  assert.equal(pixel(both, 13, 19)[1], 0, 'the high lake is not told');
  assert.equal(pixel(both, 7, 3)[1], 255);
});

test('only the packaged terrain is read, and only where it covers', async () => {
  const points = [[127.05, 37.52], [127.06, 37.52], [133.5, 37.5], [127.07, 41]].map(([lon, lat]) => ({longitude: lon * Math.PI / 180, latitude: lat * Math.PI / 180}));
  const asked = [];
  const C = {sampleTerrain: async (provider, tiles, inside) => {asked.push([tiles, inside.length]); inside.forEach((point, k) => {point.height = 27 + k;}); inside[1].height = undefined; return inside;}};
  const packaged = {metadata: {bounds: [[126, 37, 127, 38], [127, 37, 128, 38]], min_level: 6, max_level: 14},
    tilingScheme: {positionToTileXY: (point, level, at) => Object.assign(at, {x: 1, y: 1})}};
  const heights = await sampleFieldHeights(C, packaged, points, {level: 12, wait: async () => {}});
  assert.deepEqual(asked, [[12, 2]], 'the two inside its bounds, at the level asked');
  assert.equal(heights[0], 27);
  assert.ok(Number.isNaN(heights[1]), 'a height that did not come is not known');
  assert.ok(Number.isNaN(heights[2]) && Number.isNaN(heights[3]), 'outside what it covers');
  // The level is kept within what the package holds.
  asked.length = 0;
  await sampleFieldHeights(C, {...packaged, metadata: {...packaged.metadata, max_level: 10}}, points, {level: 12, wait: async () => {}});
  assert.equal(asked[0][0], 10);
  // World Terrain alone, an ellipsoid, or nothing: not read at all.
  for (const other of [{}, {metadata: {}}, {metadata: {bounds: []}}, null]) assert.equal(await sampleFieldHeights(C, other, points), null);
  assert.equal(asked.length, 1);
});

test('the heights are read tile by tile, a few at a time, and not for a survey nobody wants any more', async () => {
  // Forty points over ten tiles, two of them side by side in the list but not in the same tile.
  const points = Array.from({length: 40}, (_, i) => ({longitude: (127 + (i % 10) * .01) * Math.PI / 180, latitude: 37.5 * Math.PI / 180, i}));
  const provider = {metadata: {bounds: [[126, 37, 128, 38]], min_level: 6, max_level: 14},
    tilingScheme: {positionToTileXY: (point, level, at) => Object.assign(at, {x: point.i % 10, y: 3})}};
  let out = 0, most = 0;
  const asked = [], open = [];
  const C = {sampleTerrain: (from, level, inside) => {
    asked.push(inside.map(point => point.i)); out++; most = Math.max(most, out);
    return new Promise(resolve => open.push(() => {out--; for (const point of inside) point.height = 100 + point.i; resolve(inside);}));
  }};
  const step = async () => {for (let k = 0; k < 20; k++) await Promise.resolve();};
  const reading = sampleFieldHeights(C, provider, points, {level: 12, wait: async () => {}});
  await step();
  assert.equal(out, TERRAIN_WATER.places, 'half of the places the packaged terrain works on are left to the view');
  while (open.length) {open.shift()(); await step();}
  const heights = await reading;
  assert.equal(most, TERRAIN_WATER.places);
  assert.equal(asked.length, 10, 'each tile once');
  for (const tile of asked) assert.equal(new Set(tile.map(i => i % 10)).size, 1, 'with the points that lie in it');
  assert.deepEqual([...heights], points.map(point => 100 + point.i), 'each height at its own place');
  // Other terrain came meanwhile: what is on its way finishes, and no more is asked for.
  asked.length = 0;
  let wanted = true;
  const given = sampleFieldHeights(C, provider, points, {level: 12, wait: async () => {}, current: () => wanted});
  await step();
  wanted = false;
  while (open.length) {open.shift()(); await step();}
  await given;
  assert.equal(asked.length, TERRAIN_WATER.places);
});

test('the levels are the same numbers whoever works them out: in one piece, in turns, or a worker', async () => {
  // Hills with a river, a lake in them and a hole: enough that every branch has its say.
  const side = 96, heights = new Float32Array(side * side);
  for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) {
    const bank = Math.abs(row - 40 - 9 * Math.sin(col / 11));
    heights[row * side + col] = bank < 5 ? 25.1 + Math.floor(col / 24) * .53 : 26 + bank * .7 + ((row * 31 + col * 17) % 13) * .21;
  }
  for (let row = 70; row < 80; row++) for (let col = 60; col < 75; col++) heights[row * side + col] = 47.33;
  heights[45 * side + 30] = NaN;
  const whole = waterLevelField(heights, side, side);
  assert.ok(whole.water > 300 && whole.pixels.some((value, i) => i % 4 === 1 && !value), 'water, and land beside it');
  let turns = 0;
  const steps = waterLevelSteps(heights, side, side);
  let last = steps.next();
  for (; !last.done; last = steps.next()) turns++;
  assert.ok(turns >= 6 * side / 8 - 6, `it may be left ${turns} times`);
  assert.deepEqual(last.value, whole);
  // The worker itself, with the page's side of it: arrays handed over, the page's own grid kept.
  const page = {}, sent = [];
  globalThis.self = page;
  await import('../../../visualization/web/terrain_water_worker.js');
  const workers = [];
  const create = () => {
    const worker = {ended: 0, terminate() {this.ended++;}, postMessage(data, transfer) {
      sent.push(transfer);
      page.postMessage = (answer, back) => {sent.push(back); queueMicrotask(() => worker.onmessage({data: structuredClone(answer, {transfer: back})}));};
      page.onmessage({data: structuredClone(data, {transfer})});
    }};
    workers.push(worker);
    return worker;
  };
  try {
    assert.deepEqual(await waterLevels(heights, side, side, TERRAIN_WATER, {create}), whole);
    assert.deepEqual(sent.map(list => list.length), [1, 1], 'nothing of either grid is copied on the way');
    assert.equal(heights.length, side * side, 'the page still has the heights: the street lamps stand on them');
    assert.equal(workers[0].ended, 1, 'and the worker is let go');
    // Dry land has no picture to hand over.
    assert.equal((await waterLevels(new Float32Array(side * side).fill(NaN), side, side, TERRAIN_WATER, {create})).pixels, null);
  } finally {delete globalThis.self;}
  // No worker, one that cannot start and one that fails: the same steps are taken here.
  const refused = () => {throw new Error('blocked');};
  const broken = () => ({terminate() {}, postMessage() {queueMicrotask(() => this.onerror({}));}});
  const failed = () => ({terminate() {}, postMessage() {queueMicrotask(() => this.onmessage({data: {error: true}}));}});
  for (const other of [null, refused, broken, failed]) {
    assert.deepEqual(await waterLevels(heights, side, side, TERRAIN_WATER, {create: other, wait: async () => {}}), whole);
  }
});

// Enough of Cesium for the layer: a world that is a plane (a radian is R metres), frames that are
// east, north and up of a point of it, and an eye over it.
const R = 6371000;
class Cartesian3 {
  constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
  static fromRadians(longitude, latitude, height = 0) {return new Cartesian3(longitude * R, latitude * R, height);}
}
const fakeC = {Cartesian3,
  Transforms: {eastNorthUpToFixedFrame: origin => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, origin.x, origin.y, origin.z, 1]},
  Matrix4: {multiplyByPoint: (m, p, out) => Object.assign(out, {x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12], y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13], z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14]})},
  Cartographic: {fromCartesian: c => ({longitude: c.x / R, latitude: c.y / R, height: c.z})},
  SceneMode: {SCENE3D: 3, SCENE2D: 2}};
const SETTINGS = {...TERRAIN_WATER, cells: 16, cellM: 125, snapM: 250, recentreM: 600, rebaseM: 20000};
// The river runs east and west through the world's origin, 700 m wide, 27.16 m.
const worldHeight = point => (Math.abs(point.latitude * R) <= 350 ? 27.16 : 33 + ((Math.round(point.longitude * R / 125) * 7 + Math.round(point.latitude * R / 125) * 3) % 5 + 5) % 5 * .5);
function layer({sample, settings = SETTINGS, busy, levels} = {}) {
  const made = [], asked = [];
  class Surface {
    constructor(C, viewer, frame, options) {Object.assign(this, {viewer, frame, options, fields: [], updates: [], lights: [], winds: [], destroyed: false}); made.push(this);}
    setWaterField(field) {this.fields.push(field);}
    setLight(light) {this.lights.push(light);}
    setWind(wind) {this.winds.push(wind);}
    update(seconds) {this.updates.push(seconds);}
    destroy() {this.destroyed = true;}
  }
  const viewer = {terrainProvider: {name: 'packaged'}, scene: {mode: 3},
    camera: {positionWC: new Cartesian3(0, 0, 300), positionCartographic: {longitude: 0, latitude: 0, height: 300}}};
  let time = 0;
  const water = new TerrainWater(fakeC, viewer, {settings, Surface, busy, levels, wait: async () => {}, clock: () => time,
    picture: (pixels, columns, rows) => ({pixels, columns, rows}),
    sample: sample ?? (async (C, provider, points) => {asked.push(points.length); return Float32Array.from(points, worldHeight);})});
  const eye = (east, north, height = 300) => {
    viewer.camera.positionWC = new Cartesian3(east, north, height);
    viewer.camera.positionCartographic = {longitude: east / R, latitude: north / R, height};
  };
  const settle = async () => {for (let k = 0; k < 60; k++) await Promise.resolve();};
  return {water, viewer, made, asked, eye, settle, at: ms => {time = ms; water.update(ms);}};
}

test('nothing is sampled or drawn until the page asks for the water, and it is put away again', async () => {
  const {water, viewer, made, asked, settle, at} = layer();
  at(0); await settle();
  assert.equal(asked.length, 0);
  assert.equal(made.length, 0);
  water.setEnabled(true);
  const prepared = made[0];
  assert.ok(prepared,'the enabled scene can compile its material before the first water survey finishes');
  assert.ok(!prepared.fields.some(Boolean));
  at(100); await settle();
  assert.equal(asked.length, 0, 'the terrain has just been met: it waits a moment first');
  at(100 + SETTINGS.settleMs); await settle();
  assert.deepEqual(asked, [16 * 16]);
  assert.equal(made.length, 1);
  assert.ok(water.field.water > 0);
  // The surface is the water's alone, with the UAM map's reach and bank, on the layer's own frame.
  const surface = made[0];
  assert.equal(surface,prepared,'arriving water is a uniform update on the already visible ground');
  assert.equal(surface.options.settings.strength, 0, 'no lumps of the ground from the air');
  assert.deepEqual(surface.options.settings.waterFarM, SETTINGS.farM);
  assert.deepEqual(surface.options.settings.shoreM, SETTINGS.shoreM);
  assert.equal(surface.options.still, false);
  assert.equal(surface.frame(), water.frame);
  assert.deepEqual(surface.winds, [SETTINGS.wind]);
  const field = surface.fields.at(-1);
  assert.deepEqual([field.west, field.south, field.size], [-1000, -1000, 2000], 'centred on the eye, in metres over the frame');
  assert.deepEqual([field.image.columns, field.image.rows], [16, 16]);
  // Each picture of the map tells it the time.
  at(5000 - SETTINGS.riseMs); at(5000);
  assert.ok(field.base <= 27.16 && field.base > 27 && field.span === 255 * SETTINGS.stepM);
  assert.equal(surface.updates.at(-1), 5);
  water.setEnabled(false);
  assert.equal(surface.destroyed, true);
  assert.equal(water.surface, null);
  assert.equal(water.field, null);
  at(9000); await settle();
  assert.equal(asked.length, 1, 'off: nothing more is asked of the terrain');
  assert.equal(viewer.scene.mode, 3);
});

test('another picture is made when the eye has moved off the one it has, and not before', async () => {
  const {water, made, asked, eye, settle, at} = layer();
  water.setEnabled(true);
  at(0); at(SETTINGS.settleMs); await settle();
  assert.equal(asked.length, 1);
  eye(500, 100);
  at(10000); await settle();
  assert.equal(asked.length, 1, 'within reach of the middle of the one it has');
  eye(900, 0);
  at(20000); await settle();
  assert.equal(asked.length, 2);
  assert.deepEqual([water.field.east, water.field.north], [1000, 0], 'centred on the nearest multiple of the snap');
  assert.equal(made.length, 1, 'the same surface is told the new picture');
  assert.equal(made[0].fields.at(-1).west, 0);
  // Too soon after one is no time for another, wherever the eye is.
  eye(3000, 0);
  at(20000 + SETTINGS.settleMs - 1); await settle();
  assert.equal(asked.length, 2);
  at(20000 + SETTINGS.settleMs + 1); await settle();
  assert.equal(asked.length, 3);
  // From high up none of the water's surface is drawn, and none is looked for.
  eye(9000, 0, SETTINGS.maxEyeM + 1);
  at(60000); await settle();
  assert.equal(asked.length, 3);
});

test('a survey waits for the view to rest and its ground to come, and comes in the end whatever the view does', async () => {
  let working = true;
  const {water, asked, eye, settle, at} = layer({busy: () => working});
  water.setEnabled(true);
  at(0); at(SETTINGS.settleMs);
  for (let ms = 1300; ms < 4000; ms += 100) at(ms);
  await settle();
  assert.equal(asked.length, 0, 'in the middle of an arrival the ground in view has the height tiles to itself');
  working = false;
  at(4000); at(3900 + SETTINGS.restMs - 1); await settle();
  assert.equal(asked.length, 0, 'a moment without work is not rest');
  at(3900 + SETTINGS.restMs); await settle();
  assert.equal(asked.length, 1);
  // Within reach of the middle of the one it has nothing is wanted, however long the view is at work.
  working = true;
  for (let ms = 10000; ms < 40000; ms += 500) at(ms);
  await settle();
  assert.equal(asked.length, 1);
  // Off it, a view that never rests is given another after a while.
  eye(900, 0);
  at(40000); at(40000 + SETTINGS.longestMs - 1); await settle();
  assert.equal(asked.length, 1);
  at(40000 + SETTINGS.longestMs); await settle();
  assert.equal(asked.length, 2);
  // Time spent high up, where nothing is wanted, is not waiting: a view that comes down at work is given its while.
  eye(1900, 0);
  at(60000);
  eye(1900, 0, SETTINGS.maxEyeM + 1);
  at(60100);
  eye(1900, 0);
  at(90000); await settle();
  assert.equal(asked.length, 2, 'not in the middle of the way down');
  at(90000 + SETTINGS.longestMs); await settle();
  assert.equal(asked.length, 3);
});

test('the first water fades in, and the picture it has stays whole until the next is finished', async () => {
  const answers = [];
  const levels = (heights, columns, rows, settings) => new Promise(resolve => answers.push(() => resolve(waterLevelField(heights, columns, rows, settings))));
  const {water, made, eye, settle, at} = layer({levels});
  water.setEnabled(true);
  at(0); at(SETTINGS.settleMs); await settle();
  assert.equal(water.laid, null);
  assert.equal(water.survey, null, 'the lamps have nothing until there is all of it');
  answers.shift()(); await settle();
  const surface = made[0], first = water.laid, level = water.survey.base;
  // What is drawn as water stands less than 5.1 m above the level (terrain_water.js riseM): at first nothing does.
  const above = () => level - surface.fields.at(-1).base;
  assert.ok(above() > 5.1, 'nor in a picture drawn before the next update: it would come, go and come again');
  at(3000);
  assert.ok(Math.abs(above() - SETTINGS.riseM) < 1e-9 && above() > 5.1);
  let before = above();
  for (let ms = 3040; ms < 3000 + SETTINGS.riseMs; ms += 40) {
    at(ms);
    assert.ok(above() < before && before - above() < 1, 'a little in each picture');
    before = above();
  }
  at(3000 + SETTINGS.riseMs);
  assert.equal(above(), 0);
  assert.equal(water.survey.base, level, 'the lamps are told the true level all along');
  const told = surface.fields.length;
  at(4000);
  assert.equal(surface.fields.length, told, 'and then nothing more is told');
  assert.ok(SETTINGS.riseMs >= 120 && SETTINGS.riseMs <= 320);
  // The next one: what the surface and the lamps have is untouched until it is finished, then all of it is new at once.
  const grid = water.survey;
  eye(900, 0);
  at(20000); await settle();
  assert.equal(answers.length, 1, 'it is being worked out');
  at(20033);
  assert.equal(water.laid, first);
  assert.equal(water.survey, grid);
  assert.equal(surface.fields.at(-1), first);
  answers.shift()(); await settle();
  assert.notEqual(water.laid, first);
  assert.notEqual(water.survey, grid);
  assert.equal(surface.fields.at(-1), water.laid);
  at(20066);
  assert.equal(water.laid.base, water.survey.base, 'the water was there already: it does not come up again');
});

test('a second eye on the same scene is told to the surface, and nothing is looked for from it', async () => {
  // Found live 2026-12-17 (runs/20261217-night-rain-deck): the cockpit's camera view draws the map's scene once more
  // from a lens. The surface kept the operator's eye for that picture; an update from the lens would have started a
  // picture of levels round the lens and another back round the operator.
  const {water, viewer, made, asked, eye, settle, at} = layer();
  water.bind(1);
  assert.equal(made.length, 0, 'off: nothing');
  water.setEnabled(true);
  water.bind(1);
  assert.equal(made[0].updates.length, 0, 'no water laid yet: nothing to place');
  at(0); at(SETTINGS.settleMs); await settle();
  assert.equal(asked.length, 1);
  const surface = made[0], told = surface.updates.length;
  eye(5000, 0);
  water.bind(7);
  assert.equal(surface.updates.length, told + 1);
  assert.equal(surface.updates.at(-1), 7, 'the surface reads the eye where the camera now is');
  await settle();
  assert.equal(asked.length, 1, 'far off the picture it has, and still no other is started');
  assert.equal(water.building, false);
  assert.equal(surface.fields.filter(Boolean).length, 1);
  eye(0, 0);
  water.bind();
  assert.equal(surface.updates.length, told + 2, 'and back');
  viewer.scene.mode = 2;
  at(SETTINGS.settleMs + 10);
  const flat = surface.updates.length;
  water.bind(9);
  assert.equal(surface.updates.length, flat, 'the flat map has no surface to place');
});

test('other terrain, the flat map and a moved frame each take the old picture away', async () => {
  const {water, viewer, made, asked, eye, settle, at} = layer();
  water.setEnabled(true);
  at(0); at(SETTINGS.settleMs); await settle();
  const surface = made[0], laid = surface.fields.at(-1);
  assert.ok(laid);
  // The flat map: the surface is put away, and comes back with the globe.
  viewer.scene.mode = 2;
  at(5000);
  assert.equal(surface.fields.at(-1), null);
  const updates = surface.updates.length;
  at(6000); await settle();
  assert.equal(surface.updates.length, updates, 'nothing is worked out for a flat map');
  assert.equal(asked.length, 1);
  viewer.scene.mode = 3;
  at(7000);
  assert.equal(surface.fields.at(-1), laid);
  // Other terrain: what was found says nothing about it.
  viewer.terrainProvider = {name: 'another'};
  at(8000);
  assert.equal(surface.fields.at(-1), null);
  assert.equal(water.field, null);
  at(8000 + SETTINGS.settleMs); await settle();
  assert.equal(asked.length, 2);
  assert.ok(surface.fields.at(-1)?.image);
  // Far from where the frame stands, the frame is moved to the eye and the picture made over it.
  const first = water.frame;
  eye(SETTINGS.rebaseM + 500, 0);
  at(30000); await settle();
  assert.notEqual(water.frame, first);
  assert.equal(water.frame[12], SETTINGS.rebaseM + 500);
  assert.deepEqual([water.field.east, water.field.north], [0, 0]);
});

test('dry terrain, unavailable data and a failed survey keep the water field inactive', async () => {
  const dry = layer({sample: async (C, provider, points) => Float32Array.from(points, (p, i) => 40 + (i % 7))});
  dry.water.setEnabled(true);
  dry.at(0); dry.at(SETTINGS.settleMs); await dry.settle();
  assert.ok(!dry.made[0].fields.some(Boolean),'dry terrain has no water effect');
  assert.equal(dry.made[0].updates.length,0);
  assert.deepEqual(dry.water.field, {east: 0, north: 0, water: 0});
  let calls = 0;
  const unread = layer({sample: async () => {calls++; return null;}});
  unread.water.setEnabled(true);
  unread.at(0); unread.at(SETTINGS.settleMs); await unread.settle();
  unread.at(60000); await unread.settle();
  assert.equal(calls, 1, 'not asked again from the same place');
  assert.ok(!unread.made[0].fields.some(Boolean));
  assert.equal(unread.made[0].updates.length,0);
  let tries = 0;
  const failing = layer({sample: async () => {tries++; throw new Error('no reply');}});
  failing.water.setEnabled(true);
  failing.at(0); failing.at(SETTINGS.settleMs); await failing.settle();
  assert.equal(tries, 1);
  assert.equal(failing.water.building, false);
  failing.at(SETTINGS.settleMs + SETTINGS.retryMs - 1); await failing.settle();
  assert.equal(tries, 1, 'not hammered');
  failing.at(SETTINGS.settleMs + SETTINGS.retryMs + 1); await failing.settle();
  assert.equal(tries, 2);
  // The look given before any water was found reaches the surface when it is made.
  const lit = layer();
  lit.water.setLight({light: {vector: [0, 0, 1]}});
  lit.water.setEnabled(true);
  lit.at(0); lit.at(SETTINGS.settleMs); await lit.settle();
  assert.deepEqual(lit.made[0].lights, [{light: {vector: [0, 0, 1]}}]);
  lit.water.setLight({light: {vector: [1, 0, 0]}});
  assert.equal(lit.made[0].lights.length, 2);
});

test('the picture always covers what the surface draws, and the map is asked for little', () => {
  const S = TERRAIN_WATER, half = S.cells * S.cellM / 2;
  // The eye may be the re-centring distance and half a snap off the middle before another is started.
  assert.ok(half - S.recentreM - S.snapM / 2 > S.farM[1], 'the sheen ends inside the picture');
  assert.ok(S.farM[0] < S.farM[1] && S.maxEyeM > S.farM[1], 'above its reach nothing is looked for');
  assert.ok(S.cells * S.cells <= 70000, 'one picture is a few tens of thousands of samples');
  assert.ok(S.flatM < .25, 'well under the half metre the river steps by');
  assert.ok(S.shoreM[0] < S.shoreM[1]);
});

// The surface itself (ground_detail.js): the level read from the picture, and far-off water.
class Material {constructor(options) {this.source = options.fabric.source; this.uniforms = options.fabric.uniforms;}}
Material.DefaultImageId = 'czm_defaultImage';
const surfaceC = {Cartesian3: class {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}}, Material};

test('the surface takes a field of levels, and goes back to the one level when it is taken away', () => {
  const detail = new GroundDetail(surfaceC, {scene: {globe: {}}}, () => null);
  const u = detail.material.uniforms;
  assert.equal(u.waterLevels, 'czm_defaultImage');
  assert.equal(u.fieldM.z, 0, 'no field until one is laid');
  const image = {};
  assert.equal(detail.setWaterField({image, west: -16000, south: -12000, size: 32000, base: 25.1, span: 25.5}), true);
  assert.equal(u.waterLevels, image);
  assert.deepEqual([u.fieldM.x, u.fieldM.y, u.fieldM.z], [-16000, -12000, 1 / 32000]);
  assert.deepEqual([u.fieldLevelM.x, u.fieldLevelM.y], [25.1, 25.5]);
  for (const bad of [null, undefined, {}, {image, west: 0, south: 0, size: 0, base: 25, span: 25.5}, {image, west: NaN, south: 0, size: 100, base: 25, span: 25.5},
    {west: 0, south: 0, size: 100, base: 25, span: 25.5}]) {
    detail.setWaterField({image, west: 0, south: 0, size: 100, base: 25, span: 25.5});
    assert.equal(detail.setWaterField(bad), false);
    assert.equal(u.fieldM.z, 0);
  }
  const source = GROUND_DETAIL_SOURCE;
  assert.match(source, /if \(fieldM\.z > 0\.0\) \{\s+vec2 spot = \(ground - fieldM\.xy\) \* fieldM\.z;\s+vec4 told = texture\(waterLevels, spot\);\s+float level = fieldLevelM\.x \+ told\.r \* fieldLevelM\.y;/);
  assert.match(source, /wet = \(1\.0 - smoothstep\(level \+ shoreM\.x, level \+ shoreM\.y, materialInput\.height\)\)\s+\* smoothstep\(0\.35, 0\.65, told\.g\) \* within \* \(1\.0 - smoothstep\(shoreM\.z, farM\.x, away\)\);/,
    'water at the level told for the place, where water is near, inside the picture; no limit below');
  // Where the ground is, is worked out before what is on it, and still fixed to the ground.
  assert.ok(source.indexOf('vec2 ground = ') < source.indexOf('float wet = '));
  assert.ok(source.indexOf('if (fieldM.z > 0.0)') < source.indexOf('if (reach <= 0.0 && wet <= 0.0)'));
});

test('far-off water is rough water, not a mirror of the horizon, and a tile\'s skirt is not water seen close', () => {
  const source = GROUND_DETAIL_SOURCE;
  // What cannot be drawn of the ripples: the same three lengths and shares the ripples have.
  assert.match(source, /float aerodtUnseen\(float pixel\) \{\s+return 1\.0 - \(0\.46 \* aerodtSeen\(2\.9, pixel\) \+ 0\.33 \* aerodtSeen\(0\.95, pixel\) \+ 0\.21 \* aerodtSeen\(0\.31, pixel\)\);/);
  const ripples = source.slice(source.indexOf('float aerodtRipples'), source.indexOf('vec4 aerodtOver'));
  for (const [share, size] of [['0.46', '2.9'], ['0.33', '0.95'], ['0.21', '0.31']]) {
    assert.ok(ripples.includes(`* ${share} * aerodtSeen(${size}, pixel)`), `the ripples of ${size} m are ${share} of them`);
  }
  // Slicks and roughened patches lie in streaks along the wind and fade out before they alias.
  assert.match(source, /float aerodtCalm\(vec2 water, float pixel\)/);
  assert.match(source, /mix\(0\.5, streak, aerodtSeen\(25\.0, pixel\)\) \* 0\.55 \+ mix\(0\.5, reach, aerodtSeen\(90\.0, pixel\)\) \* 0\.45;/);
  // The mirror is capped by the roughness that cannot be drawn, and rough water mirrors higher sky.
  assert.match(source, /float chop = unseen \* windM\.z \* \(1\.15 - 0\.75 \* aerodtCalm\(water, grain\)\);/);
  assert.match(source, /mirror = min\(mirror, mix\(1\.0, clamp\(0\.62 - 0\.3 \* chop, 0\.2, 0\.7\), unseen\)\);/);
  assert.match(source, /pow\(clamp\(back\.z \+ 0\.2 \* chop, 0\.0, 1\.0\), 0\.55\)/);
  // With every ripple drawn (close to) the cap is 1: the water near the eye is as it was.
  const cap = (chop, unseen) => 1 + (Math.min(.7, Math.max(.2, .62 - .3 * chop)) - 1) * unseen;
  assert.equal(cap(0, 0), 1);
  assert.ok(cap(.9, 1) < .45 && cap(.3, 1) > cap(.9, 1), 'a slick mirrors more than roughened water, neither all of the sky');
  // A pixel of water never covers less than level water does at its distance and glance.
  assert.match(source, /float grain = max\(pixel, away \* 2\.0 \/ \(czm_projection\[1\]\[1\] \* czm_viewport\.w\) \/ max\(abs\(from\.z\), 0\.03\)\);/);
  const water = source.slice(source.indexOf('if (wet > 0.0) {'), source.indexOf('if (reach > 0.0) {'));
  assert.ok(water.indexOf('vec3 from = ') < water.indexOf('float grain = '));
  const after = water.slice(water.indexOf(';', water.indexOf('float grain = ')));
  assert.equal(after.match(/\bpixel\b/g)?.length ?? 0, 0, 'the water is worked out by its grain from there on');
  assert.ok(after.match(/\bgrain\b/g).length >= 5);
  // The height of the ripples is written once and asked in turn at the four sides of the point.
  assert.equal(water.match(/aerodtRipples\(/g).length, 1);
  assert.equal(source.slice(source.indexOf('if (reach > 0.0) {')).match(/aerodtLumps\(/g).length, 1);
  assert.ok(!('fieldBelowM' in GROUND_DETAIL));
});

test('the UAM map has the layer, lights it with its sky, updates it each frame and lets go of it', () => {
  const globe = read('visualization/web/globe.js');
  const world = read('visualization/web/world_layers.js');
  assert.match(globe, /this\.world=new WorldLayers\(C,v,\{\.\.\.mapWorld\(this,\{still:reducedMotion\}\)/);
  assert.match(globe, /busy:\(\)=>Boolean\(globe\.approach\|\|globe\.renderBudget\?\.moving\|\|globe\.cameraGlide\?\.gliding\|\|globe\.viewer\.camera\._currentFlight\|\|\s+globe\.pendingTiles>=globe\.detail\?\.drained\)/);
  assert.match(world, /this\.water = new parts\.water\(C, viewer, \{still, busy: \(\) => this\.page\.busy\(\)\}\)/);
  assert.match(world, /const parameters = this\.air\.apply\([^\n]+\n[^\n]+\n\s+this\.water\?\.setLight\(parameters\);/);
  assert.match(globe, /setTerrainWater\(enabled\) \{\s*this\.world\.setWater\(enabled\);\s*this\.viewer\.scene\.requestRender\(\);\s*\}/);
  assert.match(world, /setWater\(enabled\) \{\s*this\.water\?\.setEnabled\(enabled\);\s*this\.streets\?\.setLight\(enabled && this\.air\?\.active \? this\.air\.shown \?\? this\.air\.parameters : null\);\s*\}/);
  // After the arrival's early return: nothing is sampled while the camera is flown in.
  const frame = globe.slice(globe.indexOf('\n  frame() {'));
  assert.ok(frame.indexOf('if(this.entryActive){') < frame.indexOf('this.world?.update(now,'));
  // Even an orbit or a cockpit slew can change the eye after the aircraft
  // moved. All camera-relative effects must see that final pose, every draw.
  assert.ok(frame.indexOf('this.glideCamera(now);') < frame.indexOf('this.world?.update(now,'));
  assert.ok(frame.indexOf('this.world?.update(now,') < frame.indexOf('if(now-this.lastSurface<200)return;'));
  assert.ok(world.indexOf('    this.water?.update(now);') < world.indexOf('streets.update(now, flat, this.water);'));
  assert.match(globe, /this\.world\?\.destroy\(\);/);
  assert.match(world, /this\.water\?\.setEnabled\(false\);\s+this\.air\?\.destroy\(\);/);
  // The page asks for it in the UAM domain's realistic look only: other domains keep their map.
  const app = read('platform/web/app.js');
  assert.match(app, /globe\.setSceneLook\(drawn,sceneTier\(\)\);\s+\/\/[^\n]+\n\s+globe\.setTerrainWater\(activeDomain==='uam'&&drawn\.style==='realistic'\);/);
});

test('street fixtures may reuse only the live survey, including terrain far from water',async()=>{
  const {water,asked,settle,at}=layer();
  water.setEnabled(true);
  at(1);at(1+SETTINGS.settleMs);await settle();
  const grid=water.survey;
  assert.equal(grid.heights.length,256);assert.equal(grid.cells,16);
  assert.equal(grid.cellM,SETTINGS.cellM);
  assert.equal(grid.frame,water.frame);
  assert.equal(grid.pixels.length,1024);
  assert.deepEqual(asked,[256]);
  for(const [i,h] of grid.heights.entries()){
    if(!Number.isFinite(h))continue;
    const b=grid.pixels[((15-Math.floor(i/16))*16+i%16)*4+2];
    assert.equal(b,Math.max(1,Math.min(255,Math.round(h-grid.base)+16)));
  }
  water.setEnabled(false);assert.equal(water.survey,null);
});

test('station wind drives the backup surface and the atmosphere owns time while paused',async()=>{
 const {water,made,settle,at}=layer();
 water.setLight({precipitation:{wind:[3,-4]}});
 water.setEnabled(true);const surface=made[0];
 const wind=surface.winds.at(-1);
 assert.equal(wind.speed_mps,5);
 assert.ok(Math.abs(wind.from_deg-323.130102)<.0001);
 at(0);at(0+SETTINGS.settleMs);await settle();
 water.update(9001,1.25);water.update(12000,1.25);
 assert.deepEqual(surface.updates.slice(-2),[1.25,1.25]);
 water.setLight({precipitation:{wind:[0,0]}});
 assert.equal(surface.winds.at(-1).speed_mps,0);
 water.setLight({precipitation:{wind:[-3,0]}});
 assert.equal(surface.winds.at(-1).from_deg,90);
 water.setEnabled(false);
});
