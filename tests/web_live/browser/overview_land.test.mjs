import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import {HIGH_M, LAND_CORNER_GLSL, LAND_FROM_M, LAND_GLSL, LAND_MAP, LAND_REGIONS, LAND_ROOT, OverviewLand, highShare, landColours, landEye, landPlace, landShare} from '../../../visualization/web/overview_land.js';
import {GROUND_GRIDS} from '../../../visualization/web/ground_grids.js';
import {OVERVIEW_HEIGHTS} from '../../../visualization/web/overview_share.js';
import {SEASON_PALETTE} from '../../../visualization/web/season_palette.js';

const HOME = new URL('../../../', import.meta.url);
const tool = readFileSync(new URL('tools/visual_assets/build_overview_land.py', HOME), 'utf8');
const files = new URL('models/visual_assets' + LAND_ROOT.replace('/visual-assets', ''), HOME);
class Cartesian3 {
  constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
  static fromElements(x, y, z, to) {return Object.assign(to ?? new Cartesian3(), {x, y, z});}
  static fromDegrees(lon, lat) {return new Cartesian3(lon, lat, 0);}
}
class Texture {
  constructor(options) {Object.assign(this, options); this.laid = []; Texture.made.push(this);}
  copyFrom(options) {this.laid.push(options);}
  generateMipmap() {this.small = true;}
  destroy() {this.gone = true;}
  isDestroyed() {return Boolean(this.gone);}
  static made = [];
}
const C = {Cartesian3, Texture, Cartesian4: class {constructor(x, y, z, w) {Object.assign(this, {x, y, z, w});}},
  Sampler: class {constructor(o) {Object.assign(this, o);}}, PixelFormat: {}, PixelDatatype: {}, TextureWrap: {}, TextureMinificationFilter: {}, TextureMagnificationFilter: {},
  Transforms: {eastNorthUpToFixedFrame: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]}};
const at = (longitude, latitude, height) => ({longitude: longitude * Math.PI / 180, latitude: latitude * Math.PI / 180, height});
const settle = async () => {for (let i = 0; i < 12; i++) await new Promise(setImmediate);};
const SKY = {x: 0, y: 0, z: 1, w: 0};
function land({ok = true, phone = false, side = phone ? LAND_MAP.side / 2 : LAND_MAP.side} = {}) {
  const asked = [], scene = {context: {defaultTexture: 'none'}, requestRender() {}};
  globalThis.createImageBitmap = async (blob, options) => ({width: options.resizeWidth ?? side, height: options.resizeHeight ?? side, close() {}});
  return {asked, map: new OverviewLand(C, scene, {phone, read: async url => {asked.push(url); return {ok, blob: async () => ({})};}})};
}

test('the picture is asked for on the way up, and the land is told by it once it is there', async () => {
  const {map, asked} = land();
  map.update(at(126.93, 37.4, LAND_FROM_M - 100), 1, 'winter', SKY, 1);
  assert.deepEqual(asked, [], 'a flight near the ground has no use for it');
  assert.ok(LAND_FROM_M < OVERVIEW_HEIGHTS[0], 'it has the time to arrive before it is looked at');
  map.update(at(126.93, 37.4, 24000), 1, 'winter', SKY, 1);
  assert.deepEqual(asked, [LAND_ROOT + 'capital_cover.webp', LAND_ROOT + 'capital_lie.webp']);
  assert.equal(map.values.u_landLook.x, 0, 'until then the ground is the photograph');
  assert.equal(map.uniforms.u_landMap(), 'none');
  await settle();
  map.update(at(126.93, 37.4, 24000), 1, 'winter', SKY, 1);
  assert.equal(map.values.u_landLook.x, 1);
  const made = map.uniforms.u_landMap();
  assert.equal(made.small, true); assert.deepEqual(made.laid.map(o => o.xOffset), [0, LAND_MAP.side]);
  map.update(at(126.93, 37.4, 2400), 1, 'winter', SKY, 1);
  assert.equal(map.values.u_landLook.x, 0, 'nothing of it under 2.5 km');
  map.update(at(126.93, 37.4, 24000), 0, 'winter', SKY, 1);
  assert.equal(map.values.u_landLook.x, 0, 'a drawn map keeps its own inks');
  map.clear(); assert.equal(made.gone, true); assert.equal(map.uniforms.u_landMap(), 'none');
});

test('one region is shown until the other is there', async () => {
  const {map, asked} = land(), go = (lon, lat) => map.update(at(lon, lat, 20000), 1, 'summer', SKY, 1);
  go(126.98, 37.5); await settle(); go(126.98, 37.5);
  const first = map.texture; assert.ok(first);
  go(129.3, 35.5); assert.equal(asked.length, 4); assert.equal(map.texture, first); assert.equal(map.values.u_landLook.x, 1);
  await settle(); go(129.3, 35.5);
  assert.notEqual(map.texture, first); assert.equal(first.gone, true, 'only one of them is held');
  go(128.2, 36.5); await settle(); go(128.2, 36.5);
  assert.equal(asked.length, 4, 'half way between them nothing is changed to and fro');
});

test('a second picture of the scene from close to the ground is not told by it', async () => {
  const {map} = land(), scene = map.scene, high = at(126.98, 37.5, 20000);
  scene.camera = {positionCartographic: high};
  map.update(high, 1, 'winter', SKY, 1); await settle(); map.update(high, 1, 'winter', SKY, 1);
  assert.equal(map.uniforms.u_landLook().x, 1);
  scene.camera = {positionCartographic: at(126.98, 37.5, 300)};
  assert.equal(map.uniforms.u_landLook().x, 0, 'the camera under an aircraft sees the ground as it is near by');
  scene.camera = {positionCartographic: high};
  assert.equal(map.uniforms.u_landLook().x, 1, 'and the eye of the map its own');
});

test('the flat map is as high as it is wide', () => {
  const scene = {mode: 2, camera: {positionCartographic: at(127, 37.5, 9e6), frustum: {left: -4000, right: 4000}}};
  assert.equal(landEye({SceneMode: {SCENE2D: 2}}, scene).height, 8000);
  assert.equal(landEye({SceneMode: {SCENE2D: 2}}, {...scene, mode: 3}).height, 9e6);
  assert.ok(landShare(landEye({SceneMode: {SCENE2D: 2}}, scene)) < .3, 'its photograph stays for longer than from a height of 8 km');
  assert.equal(landShare({height: 8000}), 1);
  assert.equal(landShare({height: 14000, flat: true}), 1);
  assert.equal(landEye({}, {}), undefined);
});

test('seen from space there is the photograph of the Earth alone, and the picture has no rim', () => {
  assert.equal(highShare(150000), 0); assert.equal(highShare(HIGH_M[0]), 0); assert.equal(highShare(HIGH_M[1]), 1); assert.equal(highShare(6e7), 1); assert.equal(highShare(NaN), 0);
  const {map} = land(), {scene} = map;
  scene.camera = {positionCartographic: at(127, 37.5, 120000)}; assert.equal(map.uniforms.u_landHigh(), 0);
  scene.camera = {positionCartographic: at(127, 37.5, 4000000)}; assert.equal(map.uniforms.u_landHigh(), 1);
  // Half the picture's width at that height is less than half the land it holds.
  assert.ok(HIGH_M[1] * Math.tan(Math.PI / 6) < LAND_MAP.reach);
});

test('without the files, or with files of another size, the ground stays as it is', async () => {
  for (const wrong of [{ok: false}, {side: 512}]) {
    const {map, asked} = land(wrong), go = () => map.update(at(126.98, 37.5, 30000), 1, 'winter', SKY, 1);
    for (let i = 0; i < 4; i++) {go(); await settle();}
    assert.equal(map.values.u_landLook.x, 0); assert.equal(map.texture, null); assert.equal(asked.length, 2, 'and they are not asked for again and again');
  }
});

for (const problem of ['cancel', 'wrong size', 'missing piece', 'allocation', 'copy', 'mipmap']) {
  test('overview releases both halves and a partial texture on '+problem,async t=>{
    const previous=globalThis.createImageBitmap;
    t.after(()=>{if(previous)globalThis.createImageBitmap=previous;else delete globalThis.createImageBitmap;});
    const {map}=land();
    let received=0,closed=0,made=0,freed=0;
    globalThis.createImageBitmap=async()=>{
      const n=++received;
      if(n===1&&problem==='missing piece')throw new Error('missing');
      if(n===2)await new Promise(setImmediate);
      let done=false;
      return {width:problem==='wrong size'&&n===1?1:map.side,height:map.side,close(){assert.ok(!done);done=true;closed++;}};
    };
    map.C={...C,Texture:class{
      constructor(){if(problem==='allocation')throw new Error(problem);made++;}
      copyFrom(){if(problem==='copy')throw new Error(problem);}
      generateMipmap(){if(problem==='mipmap')throw new Error(problem);}
      destroy(){freed++;}
    }};
    map.load(LAND_REGIONS[0]);
    const pending=[...map.maps.values()][0];
    if(problem==='cancel'){await new Promise(setImmediate);map.clear();}
    await pending.ready;await settle();
    assert.equal(received,2);
    assert.equal(closed,problem==='missing piece'?1:2);
    assert.equal(freed,made);
    assert.equal(pending.texture,null);
    map.clear();assert.equal(freed,made);
  });
}

test('a phone keeps a quarter of the picture', async () => {
  const {map} = land({phone: true}); map.update(at(127, 37.5, 9000), 1, 'winter', SKY, 1); await settle();
  map.update(at(127, 37.5, 9000), 1, 'winter', SKY, 1);
  assert.equal(map.texture.width, LAND_MAP.side); assert.equal(map.texture.height, LAND_MAP.side / 2);
});

test('the tool and the browser lay the picture by the same rule', () => {
  const number = name => Number(tool.match(new RegExp(`^${name} = ([\\d.]+)`, 'm'))[1]);
  assert.deepEqual([number('SIZE'), number('NEAR'), number('REACH'), number('STEEPEST')], [LAND_MAP.side, LAND_MAP.near, LAND_MAP.reach, LAND_MAP.steepest]);
  for (const {name, grid} of LAND_REGIONS) {
    const [, lon, lat] = tool.match(new RegExp(`"${name}": \\{"grid": \\(([\\d.]+), ([\\d.]+)\\)`));
    assert.deepEqual([Number(lon), Number(lat)], [...GROUND_GRIDS[grid]]);
  }
  assert.deepEqual(landPlace(0, 0), [.5, .5]);
  const [east, north] = landPlace(LAND_MAP.reach, LAND_MAP.reach);
  assert.ok(Math.abs(east - 1) < 1e-9 && Math.abs(north) < 1e-9, 'the rim is where it is said to be, north on top');
  // A pixel in the middle is finer than a city block, and there is one for every place up to the rim.
  const step = metres => 1 / ((landPlace(metres + 1, 0)[0] - landPlace(metres, 0)[0]) * LAND_MAP.side);
  assert.ok(step(0) < 45 && step(20000) < 95 && step(60000) < 260, [step(0), step(20000), step(60000)].join());
});

test('each season has its colours from the palette, and they come in slowly', () => {
  for (const season of Object.keys(SEASON_PALETTE)) {
    const colours = landColours(season);
    for (const rgb of Object.values(colours)) assert.ok(rgb.every(v => v > 20 && v < 215), season);
    const light = ([r, g, b]) => .2126 * r + .7152 * g + .0722 * b;
    assert.ok(light(colours.pine) < light(colours.wood) && light(colours.wood) < light(colours.straw), season);
  }
  const {wood, straw} = landColours('winter');
  assert.ok(wood[1] <= wood[0] && Math.max(...wood) - Math.min(...wood) < 24, 'a bare wood is a grey brown');
  assert.ok(straw[0] > straw[1] && straw[1] > straw[2], 'and paddies are straw');
  const {map} = land(); map.update(at(127, 37.5, 9000), 1, 'winter', SKY, 1);
  const before = map.values.u_landWood.y;
  assert.equal(map.update(at(127, 37.5, 9000), 1, 'summer', SKY, .02), true);
  assert.ok(Math.abs(map.values.u_landWood.y - before) <= .0201);
});

test('the overview reads its pictures without a slope, and says what every value is', () => {
  assert.ok(!/dFd[xy]|fwidth|texture\(|pow\(/.test(LAND_GLSL));
  const {map} = land();
  const told = [...(LAND_GLSL + LAND_CORNER_GLSL).matchAll(/uniform\s+\w+\s+(\w+)/g)].map(m => m[1]).sort();
  assert.deepEqual(Object.keys(map.uniforms).sort(), told);
});

test('the files are small, and no photograph is in what they are made of', () => {
  let bytes = 0;
  for (const {name} of LAND_REGIONS) for (const part of ['cover', 'lie']) {
    const path = new URL(`${name}_${part}.webp`, files), head = readFileSync(path).subarray(0, 12);
    assert.equal(head.subarray(0, 4).toString(), 'RIFF'); assert.equal(head.subarray(8, 12).toString(), 'WEBP');
    bytes += statSync(path).size;
  }
  assert.ok(bytes < 5e6, `${bytes} bytes`);
  const sources = JSON.parse(readFileSync(new URL('sources.json', files), 'utf8'));
  assert.ok(JSON.stringify(sources).includes('OpenStreetMap')); assert.ok(!/V-?World|Esri|World Imagery/i.test(JSON.stringify(sources.sources)));
});
