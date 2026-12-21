// A place's own ground (digital_twin/visualization/web/ground_tiles.js, 2026-12-17): the drone field draws the tiles
// AeroDT made from the place's ground database over the photograph, only for a place the index lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {GROUND_TILES_ROOT, createGroundTilesProvider, loadGroundTiles} from '../../../../digital_twin/visualization/web/ground_tiles.js';

const C = {
  UrlTemplateImageryProvider: class {constructor(options) {Object.assign(this, options);}},
  Rectangle: {fromDegrees: (w, s, e, n) => ({w, s, e, n})},
  WebMercatorTilingScheme: class {},
  Credit: class {constructor(text) {this.text = text;}},
};
const MANIFEST = {schema_version: 1, place: 'gwanghwamun_square', version: '20261217-abc', format: 'webp', minimum_level: 15, maximum_level: 20,
  bounds: {west: 126.9666, south: 37.5654, east: 126.9870, north: 37.5816}, credit: '지면 DB: OpenStreetMap 기여자, AeroDT'};

test('a manifest becomes a provider of webp tiles inside the place, at its levels, with its version in the address', () => {
  const provider = createGroundTilesProvider(C, 'gwanghwamun_square', MANIFEST);
  assert.equal(provider.url, `${GROUND_TILES_ROOT}/gwanghwamun_square/{z}/{x}/{y}.webp?v=20261217-abc`);
  assert.deepEqual([provider.minimumLevel, provider.maximumLevel], [15, 20]);
  assert.deepEqual(provider.rectangle, {w: 126.9666, s: 37.5654, e: 126.9870, n: 37.5816});
  assert.ok(provider.tilingScheme instanceof C.WebMercatorTilingScheme);
  assert.equal(provider.hasAlphaChannel, true, 'the edge fades into the photograph');
  // What it cannot draw it does not try to.
  for (const broken of [{...MANIFEST, format: 'png'}, {...MANIFEST, version: ''}, {...MANIFEST, bounds: {west: 2, south: 1, east: 1, north: 2}},
    {...MANIFEST, maximum_level: 30}, null]) assert.equal(createGroundTilesProvider(C, 'gwanghwamun_square', broken), null);
  assert.equal(createGroundTilesProvider(C, '../etc', MANIFEST), null, 'a place id never names a path');
});

test('only a place the index lists is asked for its manifest; anything that fails is no ground of its own', async () => {
  const asked = [];
  const fetch = async url => {
    asked.push(url);
    if (url.endsWith('/index.json')) return {ok: true, json: async () => ({places: {gwanghwamun_square: {version: '20261217-abc'}}})};
    if (url.endsWith('/gwanghwamun_square/manifest.json')) return {ok: true, json: async () => MANIFEST};
    return {ok: false};
  };
  assert.ok(await loadGroundTiles(C, 'gwanghwamun_square', {fetch}));
  assert.deepEqual(asked, [`${GROUND_TILES_ROOT}/index.json`, `${GROUND_TILES_ROOT}/gwanghwamun_square/manifest.json`]);
  asked.length = 0;
  assert.equal(await loadGroundTiles(C, 'gwangnaru_rotor', {fetch}), null);
  assert.deepEqual(asked, [`${GROUND_TILES_ROOT}/index.json`], 'no manifest asked for a place that has none');
  assert.equal(await loadGroundTiles(C, 'gwanghwamun_square', {fetch: async () => {throw new Error('offline');}}), null);
  assert.equal(await loadGroundTiles(C, null, {fetch}), null);
});

test('the drone field draws it over the photograph of the place, in both views, in the look of the scene', () => {
  const sky = readFileSync(new URL('../../../../digital_twin/visualization/web/drone_sky.js', import.meta.url), 'utf8');
  assert.match(sky, /place \? bounded\(loadGroundTiles\(C, place, \{signal\}\)\) : null,/);
  assert.match(sky, /const drawn = viewer\.imageryLayers\.addImageryProvider\(own, 2\);/);
  assert.match(sky, /this\.atmospheres\[index\]\.styleLayer\(drawn\);/);
  const scene = readFileSync(new URL('../../../../user_application/web/domains/drone/drone_scene.js', import.meta.url), 'utf8');
  assert.match(scene, /photo: site\.ground_photo, place: site\.id\}/);
});

// 2026-12-17 the user chose the V-World photograph for the drone field again: the place's own tiles are kept, parked
// in the index (not under `places`, so nothing asks for them), and come back by moving the entry back.
test('the tiles of 광화문광장 are kept, parked, and cover the field round its pad', () => {
  const root = new URL('../../../../digital_twin/model_library/visual_assets/environment/ground_tiles/', import.meta.url);
  if (!existsSync(new URL('index.json', root))) return;   // a checkout without the built tiles (they are made locally)
  const index = JSON.parse(readFileSync(new URL('index.json', root), 'utf8'));
  const manifest = JSON.parse(readFileSync(new URL('gwanghwamun_square/manifest.json', root), 'utf8'));
  assert.equal(index.places.gwanghwamun_square, undefined, 'the drone field draws the photograph');
  assert.equal(index.parked.gwanghwamun_square.version, manifest.version);
  const {west, south, east, north} = manifest.bounds;
  // The pad (37.5735, 126.9768) and 700 m round it, the field's range.
  assert.ok(west < 126.9768 - .0079 && east > 126.9768 + .0079 && south < 37.5735 - .0063 && north > 37.5735 + .0063);
  assert.ok(createGroundTilesProvider(C, 'gwanghwamun_square', manifest));
});
