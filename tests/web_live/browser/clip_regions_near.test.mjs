import test from 'node:test';
import assert from 'node:assert/strict';
import {installNearRegions, nearRegionsShader, regionsNear} from '../../../visualization/web/clip_regions_near.js';

// Cesium 1.143's quick arc tangent, which its shader and its packed extents both use.
const quick = x => x * (-.1784 * Math.abs(x) - .0663 * x * x + 1.0301);
function arcTangent(x, y) {
  const most = Math.max(Math.abs(x), Math.abs(y)), least = Math.min(Math.abs(x), Math.abs(y));
  let t = quick(least / most);
  if (Math.abs(y) > Math.abs(x)) t = Math.PI / 2 - t;
  if (x < 0) t = Math.PI - t;
  return y < 0 ? -t : t;
}
const quickPlace = p => [arcTangent(Math.hypot(p.x, p.y), p.z), arcTangent(p.x, p.y)];
const LOOP = 'for (int regionIndex = 0; regionIndex < CLIPPING_POLYGON_REGIONS_LENGTH; regionIndex++)';
const SHADER = `void modelClippingPolygonsStage(ProcessedAttributes attributes)\n{\n    ${LOOP}\n    {\n        // a region\n    }\n}`;
function dice(seed = 11) {let value = seed; return () => (value = value * 48271 % 2147483647) / 2147483647;}
// Regions of 60 to 400 m over the city, packed as the engine packs them.
function regions(count, next, span = .12) {
  const extents = new Float32Array(count * 4);
  for (let k = 0; k < count; k++) {
    const latitude = (37.45 + span * next()) * Math.PI / 180, longitude = (126.9 + span * 1.4 * next()) * Math.PI / 180;
    const [south, west] = quickPlace({x: Math.cos(latitude) * Math.cos(longitude), y: Math.cos(latitude) * Math.sin(longitude), z: Math.sin(latitude)});
    extents.set([south, west, 1 / ((60 + 340 * next()) / 6371000), 1 / ((60 + 340 * next()) / 6371000)], k * 4);
  }
  return extents;
}

test('only the one loop of the engine is changed, and nothing else than that shader', () => {
  const made = nearRegionsShader(SHADER);
  assert.equal(made, SHADER.replace(LOOP, 'for (int regionIndex = u_aerodtClipRegions.x; regionIndex < u_aerodtClipRegions.y; regionIndex++)'));
  assert.equal(nearRegionsShader('void other() {}'), null);
  assert.equal(nearRegionsShader(SHADER + SHADER), null, 'two such loops: another shader');
  assert.equal(nearRegionsShader(undefined), null);
});

test('no corner of a tile can lie in a region the tile was not told of', () => {
  const next = dice(), count = 33, extents = regions(count, next);
  let told = 0, none = 0, met = 0;
  for (let k = 0; k < 3000; k++) {
    const latitude = (37.44 + .14 * next()) * Math.PI / 180, longitude = (126.88 + .2 * next()) * Math.PI / 180, away = 6371000 + 200 * next();
    const center = {x: away * Math.cos(latitude) * Math.cos(longitude), y: away * Math.cos(latitude) * Math.sin(longitude), z: away * Math.sin(latitude)};
    const radius = 20 + 500 * next(), range = regionsNear({center, radius}, extents, count, arcTangent);
    assert.ok(range.x >= 0 && range.y <= count && range.x <= range.y);
    told += range.y - range.x; if (range.x === range.y) none++;
    for (let corner = 0; corner < 40; corner++) {
      const [x, y, z] = [next() - .5, next() - .5, next() - .5], long = Math.hypot(x, y, z) / radius;
      const [north, east] = quickPlace({x: center.x + x / long, y: center.y + y / long, z: center.z + z / long});
      for (let index = 0; index < count; index++) {
        const up = (north - extents[index * 4]) * extents[index * 4 + 2], right = (east - extents[index * 4 + 1]) * extents[index * 4 + 3];
        if (up < 0 || up > 1 || right < 0 || right > 1) continue;
        met++;
        assert.ok(index >= range.x && index < range.y, `region ${index} of ${range.x}..${range.y}`);
      }
    }
  }
  assert.ok(met > 200, `${met} corners in a region`);
  assert.ok(none > 1000, 'most tiles meet none');
  assert.ok(told / 3000 < count / 3, `${told / 3000} regions a tile`);
});

test('a tile whose place cannot be read goes through every region', () => {
  const extents = regions(5, dice()), every = {x: 0, y: 5}, away = {x: 6371000, y: 0, z: 0};
  assert.deepEqual(regionsNear(undefined, extents, 5, arcTangent), every);
  assert.deepEqual(regionsNear({center: away, radius: NaN}, extents, 5, arcTangent), every);
  assert.deepEqual(regionsNear({center: away, radius: 100}, undefined, 5, arcTangent), every);
  assert.deepEqual(regionsNear({center: away, radius: 100}, extents.subarray(0, 8), 5, arcTangent), every);
  assert.deepEqual(regionsNear({center: {x: 5, y: 5, z: 6371000}, radius: 100}, extents, 5, arcTangent), every, 'over the pole');
  assert.deepEqual(regionsNear({center: {x: -6371000, y: 40, z: 0}, radius: 100}, extents, 5, arcTangent), every, 'over the date line');
});

function engine(text = SHADER) {
  const C = {Cartesian2: class {constructor(x = 0, y = 0) {this.x = x; this.y = y;}}, Math: {fastApproximateAtan2: arcTangent},
    ShaderDestination: {VERTEX: 0, FRAGMENT: 1}, SceneMode: {SCENE2D: 2, SCENE3D: 3}};
  C.ModelClippingPolygonsPipelineStage = {process(renderResources, model) {
    renderResources.shaderBuilder.addVertexLines(text);
    renderResources.uniformMap = {...renderResources.uniformMap, u_clippingExtents: () => model.clippingPolygons.extentsTexture};
  }};
  return C;
}
function tile(collection, latitude = 37.5, longitude = 127) {
  const [a, b] = [latitude * Math.PI / 180, longitude * Math.PI / 180], away = 6371000;
  const center = {x: away * Math.cos(a) * Math.cos(b), y: away * Math.cos(a) * Math.sin(b), z: away * Math.sin(a)};
  return {clippingPolygons: collection, boundingSphere: {center, radius: 150}, modelMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, center.x, center.y, center.z, 1]};
}
function builder() {
  const lines = [], uniforms = [];
  return {lines, uniforms, addVertexLines(text) {lines.push(text);}, addUniform(...uniform) {uniforms.push(uniform);}};
}
const draw = (C, model, mode = 3) => {
  const resources = {shaderBuilder: builder(), uniformMap: {u_before: () => 1}};
  C.ModelClippingPolygonsPipelineStage.process(resources, model, {mode});
  return resources;
};

test('each tile of the marked cut-outs gets its own two numbers and keeps the shared program', () => {
  const C = engine(), kit = installNearRegions(C), extents = regions(8, dice(), .1);
  assert.equal(installNearRegions(C), kit, 'installed once');
  const cut = {aerodtAlwaysClip: true, inverse: false, extentsCount: 8, _extentsFloat32View: extents};
  const one = tile(cut), two = tile(cut, 37.9, 127.4), first = draw(C, one), second = draw(C, two);
  assert.deepEqual(first.shaderBuilder.lines, second.shaderBuilder.lines, 'the same text for every tile');
  assert.match(first.shaderBuilder.lines[0], /u_aerodtClipRegions\.x/);
  assert.deepEqual(first.shaderBuilder.uniforms, [['ivec2', 'u_aerodtClipRegions', 0]]);
  assert.ok(first.uniformMap.u_before && first.uniformMap.u_clippingExtents);
  const range = first.uniformMap.u_aerodtClipRegions();
  assert.deepEqual({...range}, regionsNear(one.boundingSphere, extents, 8, arcTangent));
  assert.deepEqual({...second.uniformMap.u_aerodtClipRegions()}, {x: 0, y: 0}, 'far from all of them');
  assert.equal(first.uniformMap.u_aerodtClipRegions(), range, 'worked out once');
  assert.equal(kit.stats.answers, 2);
  // Other outlines in the same collection: a new packing, a new answer.
  cut._extentsFloat32View = regions(8, dice(91), .1);
  first.uniformMap.u_aerodtClipRegions();
  assert.equal(kit.stats.answers, 3);
  // And changed in place, in the very same packing (clip_tileset.js).
  cut._extentsFloat32View.set(regions(8, dice(17), .1));
  cut.aerodtRevision = 1;
  assert.deepEqual({...first.uniformMap.u_aerodtClipRegions()}, regionsNear(one.boundingSphere, cut._extentsFloat32View, 8, arcTangent));
  assert.equal(kit.stats.answers, 4);
  first.uniformMap.u_aerodtClipRegions();
  assert.equal(kit.stats.answers, 4);
  kit.off = true;
  assert.deepEqual({...second.uniformMap.u_aerodtClipRegions()}, {x: 0, y: 8});
});

test('a look at the map between a cut and its packing does not leave a tile with the regions it had before', () => {
  // The engine packs the new regions into the same list at the start of the next picture. A press on the map before that
  // (a pick packs nothing) works a tile's regions out from the old ones.
  const C = engine();
  installNearRegions(C);
  const packing = seed => regions(8, dice(seed), .1), cut = {aerodtAlwaysClip: true, inverse: false, extentsCount: 8, _extentsFloat32View: packing(11), _totalPositions: 40};
  const one = tile(cut, 37.497, 126.99), near = draw(C, one).uniformMap.u_aerodtClipRegions, before = {...near()};
  cut._totalPositions = -1; cut.aerodtRevision = 1;   // cutTileset, in place
  assert.deepEqual({...near()}, before, 'the picture is still cut at the old ones');
  cut._extentsFloat32View.set(packing(17)); cut._totalPositions = 44;   // the engine's update
  const after = regionsNear(one.boundingSphere, cut._extentsFloat32View, 8, arcTangent);
  assert.notDeepEqual({...after}, before, 'a tile whose regions change');
  assert.deepEqual({...near()}, {...after});
});

test('other collections, a flat map and another shader stay as the engine has them', () => {
  const C = engine();
  installNearRegions(C);
  const cut = {inverse: false, extentsCount: 3, _extentsFloat32View: regions(3, dice())};
  assert.deepEqual(draw(C, tile(cut)).shaderBuilder.lines, [SHADER]);
  assert.deepEqual(draw(C, tile({...cut, aerodtAlwaysClip: true, inverse: true})).shaderBuilder.lines, [SHADER]);
  const flat = draw(C, tile({...cut, aerodtAlwaysClip: true}), 2);
  assert.deepEqual({...flat.uniformMap.u_aerodtClipRegions()}, {x: 0, y: 3});
  const other = engine('void somethingElse() {}');
  installNearRegions(other);
  const drawn = draw(other, tile({...cut, aerodtAlwaysClip: true}));
  assert.deepEqual([drawn.shaderBuilder.lines, drawn.shaderBuilder.uniforms, 'u_aerodtClipRegions' in drawn.uniformMap], [['void somethingElse() {}'], [], false]);
  assert.equal(installNearRegions({}), null);
});
