import test from 'node:test';
import assert from 'node:assert/strict';
import {KeptCity, KEPT_CITY, pictureBytes, unloadInTurns, UNLOAD_TURN_MS} from '../../../visualization/web/kept_city.js';

const MB = 1024 * 1024, LEAST = 192 * MB, MOST = 768 * MB;
const east = (metres, latitude = 37.5) => ({longitude: 127 + metres / (111320 * Math.cos(latitude * Math.PI / 180)), latitude});
function place(used = 200 * MB) {
  const city = new KeptCity(LEAST, MOST), amounts = [];
  let now = 0;
  const pass = (seconds, at = () => ({}), extra = {}) => {
    for (const end = now + seconds * 1000; now < end; now += 200) {
      const {eye = east(0), focus = east(1500)} = at(now / 1000);
      amounts.push(city.step({now, eye, focus, range: 5000, used, ...extra}));
    }
    return city.bytes;
  };
  return {city, pass, amounts};
}

test('a view that stays keeps what turning about it needs, within its limits', () => {
  assert.equal(place().pass(4), LEAST);
  assert.equal(place().pass(15), 500 * MB);
  assert.equal(place(20 * MB).pass(15), LEAST);
  assert.equal(place(500 * MB).pass(60), MOST);
});

test('turning on the spot, circling a point and zooming to it are one place', () => {
  const turning = seconds => ({focus: {longitude: 127 + .02 * Math.cos(seconds / 3), latitude: 37.5 + .016 * Math.sin(seconds / 3)}});
  const circling = seconds => ({eye: turning(seconds).focus, focus: east(0)});
  const zooming = seconds => ({eye: east(-4000 + 80 * seconds), focus: east(0)});
  for (const move of [turning, circling, zooming]) assert.equal(place().pass(30, move), 500 * MB, move.name);
});

test('a flight across the city keeps no more than before, at 60 and at 18 times 60 metres a second', () => {
  for (const speed of [60, 1080]) {
    const {pass, amounts} = place();
    pass(60, seconds => ({eye: east(speed * seconds), focus: east(speed * seconds + 1500)}));
    assert.ok(amounts.every(bytes => bytes === LEAST), `${speed} m/s`);
  }
});

test('leaving a place gives back what it kept, a little at a pass', () => {
  const {pass, amounts} = place(); pass(20);
  assert.equal(amounts.at(-1), 500 * MB);
  const away = amounts.length;
  pass(5, seconds => ({eye: east(60 * (seconds - 20)), focus: east(60 * (seconds - 20) + 1500)}));
  assert.equal(amounts.at(-1), 500 * MB, 'still within reach of it');
  pass(40, seconds => ({eye: east(60 * (seconds - 20)), focus: east(60 * (seconds - 20) + 1500)}));
  assert.equal(amounts.at(-1), LEAST);
  for (let i = away; i < amounts.length; i++) assert.ok(amounts[i - 1] - amounts[i] <= KEPT_CITY.leaveBytes);
});

test('a side whose tiles are still coming does not make the city smaller; a closer view does, slowly', () => {
  const {city, pass} = place(); pass(20);
  const step = extra => city.step({now: 60000, eye: east(0), focus: east(1500), range: 5000, used: 20 * MB, ...extra});
  assert.equal(step({loading: true}), 500 * MB);
  assert.equal(step({}), 500 * MB - KEPT_CITY.shrinkBytes);
});

test('a lean display goes back to the least, and starts from there', () => {
  const {pass} = place(); pass(20);
  assert.equal(pass(10, undefined, {tight: true}), LEAST);
  assert.equal(pass(3), LEAST); assert.equal(pass(20), 500 * MB);
});

test('the picture weighs what its tiles weigh', () => {
  const tile = {content: {geometryByteLength: 1, texturesByteLength: 20, batchTableByteLength: 300}};
  assert.equal(pictureBytes({_selectedTiles: [tile, tile, {content: undefined}, {content: {}}]}), 642);
  assert.equal(pictureBytes(undefined), 0);
});

// Cesium3DTilesetCache.unloadTiles of 1.143: a list that ends at the tiles of this frame's picture.
function cache(cost, {version = '1.143.0', tiles = 100} = {}) {
  const time = {now: 0};
  class Cesium3DTilesetCache {
    constructor() {this.list = Array.from({length: tiles}, (_, i) => i); this._trimTiles = false;}
    unloadTiles(tileset, unload) {
      const trim = this._trimTiles; this._trimTiles = false;
      while (this.list.length && (tileset.totalMemoryUsageInBytes > tileset.cacheBytes || trim)) unload(tileset, this.list.shift());
    }
  }
  const C = {VERSION: version, Cesium3DTilesetCache}, city = {aerodtPhotoRequests: true, cacheBytes: 10, totalMemoryUsageInBytes: tiles, gone: []};
  const unload = (tileset, tile) => {assert.equal(tileset, city); time.now += cost; city.gone.push(tile); city.totalMemoryUsageInBytes--;};
  return {C, city, unload, time};
}

test('a quarter that is left goes over several frames, the longest unseen first, down to what is kept', () => {
  const {C, city, unload, time} = cache(.25); unloadInTurns(C, {clock: () => time.now});
  const list = new C.Cesium3DTilesetCache();
  let frames = 0;
  for (; city.totalMemoryUsageInBytes > 10 && frames < 100; frames++) {
    const before = time.now; list.unloadTiles(city, unload);
    assert.ok(time.now - before <= UNLOAD_TURN_MS + .25);
  }
  assert.equal(frames, Math.ceil(90 * .25 / UNLOAD_TURN_MS));
  assert.deepEqual(city.gone, Array.from({length: 90}, (_, i) => i));
  list.unloadTiles(city, unload); assert.equal(city.gone.length, 90);
});

test('a tile dearer than the whole turn still goes, one a frame', () => {
  const {C, city, unload, time} = cache(9); unloadInTurns(C, {clock: () => time.now});
  const list = new C.Cesium3DTilesetCache();
  for (let i = 1; i <= 5; i++) {list.unloadTiles(city, unload); assert.equal(city.gone.length, i);}
});

test('memory asked back at once comes back at once; other tilesets and engines keep their own way', () => {
  const trimmed = cache(1); unloadInTurns(trimmed.C, {clock: () => trimmed.time.now});
  const list = new trimmed.C.Cesium3DTilesetCache(); list._trimTiles = true;
  list.unloadTiles(trimmed.city, trimmed.unload); assert.equal(trimmed.city.gone.length, 100);
  const osm = cache(1), handle = unloadInTurns(osm.C, {clock: () => osm.time.now}); osm.city.aerodtPhotoRequests = undefined;
  new osm.C.Cesium3DTilesetCache().unloadTiles(osm.city, osm.unload); assert.equal(osm.city.gone.length, 90);
  assert.equal(unloadInTurns(osm.C), handle); handle.release(); assert.equal(osm.C.Cesium3DTilesetCache.prototype.aerodtUnloadTurns, undefined);
  assert.equal(unloadInTurns(cache(1, {version: '1.144.0'}).C), null); assert.equal(unloadInTurns({VERSION: '1.143.0'}), null);
});
