// The lie of the ground given to the globe's vertices (visualization/web/terrain_relief.js): that a slope is told the
// right way round, that a tile made from its parent takes the parent's lie, and that everything else about a mesh, and
// everything that is not the packaged terrain's grid, stays as the engine made it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {FEWEST_CORNERS, TILT_STEPS, childTilts, groundTilts, layTilts, quarterSide, withRelief} from '../../../visualization/web/terrain_relief.js';

const SIZE = 5, near = (a, b, by = 1e-3) => Math.abs(a - b) <= by;
// A grid of heights, north row first.
const grid = height => Float32Array.from({length: SIZE * SIZE}, (_, i) => height(i % SIZE, SIZE - 1 - Math.floor(i / SIZE)));
class Cartesian2 {constructor(x = 0, y = 0) {this.x = x; this.y = y;}}
// The engine's encoding as far as this reads it: x, y, z, height, u, v, web Mercator t, and then the normal.
class Encoding {
  constructor() {this.hasVertexNormals = false; this.hasGeodeticSurfaceNormals = false; this._calculateStrideAndOffsets();}
  _calculateStrideAndOffsets() {this._offsetVertexNormal = 7; this.stride = this.hasVertexNormals ? 8 : 7;}
  decodeTextureCoordinates(buffer, index, out) {out.x = buffer[index * this.stride + 4]; out.y = buffer[index * this.stride + 5]; return out;}
}
const decode = packed => {
  let x = Math.floor(packed / 256) / 255 * 2 - 1, y = packed % 256 / 255 * 2 - 1;
  const z = 1 - Math.abs(x) - Math.abs(y);
  if (z < 0) [x, y] = [(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1)];
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
};
function mesh() {
  const encoding = new Encoding(), edge = [[0, 1], [0, 0], [1, 0]], rows = [];
  for (let row = 0; row < SIZE; row++) for (let col = 0; col < SIZE; col++) rows.push([row + .5, col, 9, 40, col / (SIZE - 1), 1 - row / (SIZE - 1), .25]);
  for (const [u, v] of edge) rows.push([1, 2, 3, -20, u, v, .5]);   // a few of the skirt's
  return {encoding, vertices: Float32Array.from(rows.flat()), stride: 7, told: 0, updateExaggeration() {this.told++;}};
}
const DEGREE = Math.PI / 180, rectangle = {west: 127 * DEGREE, east: 127.02 * DEGREE, south: 37.5 * DEGREE, north: 37.52 * DEGREE};
// The normal at a vertex, in east, north and up of its own place.
function lie(made, index, longitude, latitude) {
  const n = decode(made.vertices[index * made.stride + 7]), [a, b] = [longitude * DEGREE, latitude * DEGREE];
  const east = [-Math.sin(a), Math.cos(a), 0], north = [-Math.sin(b) * Math.cos(a), -Math.sin(b) * Math.sin(a), Math.cos(b)];
  const up = [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)], dot = v => v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  return [dot(east), dot(north), dot(up)];
}

test('a plane has one lie all over, edges and corners too, and flat ground none', () => {
  const tilts = groundTilts(grid((x, y) => 100 + 3 * x - 2 * y), SIZE, SIZE, 15, 20);
  for (let i = 0; i < SIZE * SIZE; i++) {
    assert.ok(near(tilts[i * 2] / TILT_STEPS, 3 / 15), 'rises to the east');
    assert.ok(near(tilts[i * 2 + 1] / TILT_STEPS, -2 / 20), 'falls to the north');
  }
  assert.ok(groundTilts(grid(() => 27.16), SIZE, SIZE, 15, 20).every(v => v === 0));
  // A cliff is kept inside what the store can hold.
  assert.ok(groundTilts(grid(x => x * 1e5), SIZE, SIZE, 15, 20).every(v => Math.abs(v) <= 32767));
});

test('a quarter of a tile takes the lie of that quarter, and between two vertices what lies between', () => {
  const tilts = Int16Array.from({length: SIZE * SIZE * 2}, (_, i) => i % 2 ? 0 : (Math.floor(i / 2) % SIZE) * 100 + Math.floor(i / 2 / SIZE) * 1000);
  const at = (child, row, col) => child[(row * SIZE + col) * 2];
  const northWest = childTilts(tilts, SIZE, SIZE, 0, 1), southEast = childTilts(tilts, SIZE, SIZE, 1, 0);
  assert.equal(at(northWest, 0, 0), 0);
  assert.equal(at(northWest, 0, 1), 50);
  assert.equal(at(northWest, 4, 4), 2200, 'the middle of the parent');
  assert.equal(at(southEast, 0, 0), 2200, 'the same place, asked of the other quarter');
  assert.equal(at(southEast, 4, 4), 4400);
});

test('the mesh carries the normal the engine has room for, its skirt that of its edge, and nothing else is moved', () => {
  const made = mesh(), before = Float32Array.from(made.vertices);
  const tilts = groundTilts(grid(x => x * 5), SIZE, SIZE, 10, 10);   // up to the east, 27 degrees
  assert.equal(layTilts({Cartesian2}, made, tilts, SIZE, SIZE, rectangle), true);
  assert.equal(made.stride, 8); assert.equal(made.encoding.stride, 8); assert.equal(made.encoding.hasVertexNormals, true);
  assert.equal(made.told, 1, 'the search for the ground under a ray is told of the new vertices');
  for (let i = 0; i < before.length / 7; i++) for (let k = 0; k < 7; k++) assert.equal(made.vertices[i * 8 + k], before[i * 7 + k]);
  const [e, n, u] = lie(made, 2 * SIZE + 2, 127.01, 37.51);
  assert.ok(near(e, -.447, .012) && near(n, 0, .012) && near(u, .894, .012), `a slope that rises to the east faces west (${[e, n, u]})`);
  const skirt = made.vertices[(SIZE * SIZE) * 8 + 7];
  assert.equal(skirt, made.vertices[7], 'the skirt at the north west corner');
  assert.equal(layTilts({Cartesian2}, made, tilts, SIZE, SIZE, rectangle), false, 'once only');
});

test('a slope to the north faces north', () => {
  const made = mesh();
  layTilts({Cartesian2}, made, groundTilts(grid((x, y) => -y * 5), SIZE, SIZE, 10, 10), SIZE, SIZE, rectangle);
  const [e, n, u] = lie(made, 2 * SIZE + 2, 127.01, 37.51);
  assert.ok(near(e, 0, .012) && near(n, .447, .012) && near(u, .894, .012), String([e, n, u]));
});

test('a tile made from its parent keeps the parent\'s own corners, and so the very same surface', async () => {
  const side = 17, height = (x, y) => 40 + 9 * Math.sin(x * .7) + 5 * Math.cos(y * 1.1);
  class HeightmapTerrainData {
    constructor({buffer, width, height, childTileMask, createdByUpsampling = false}) {
      Object.assign(this, {_buffer: buffer, _width: width, _height: height, _childTileMask: childTileMask, _createdByUpsampling: createdByUpsampling, _structure: {heightScale: 1, heightOffset: 0, stride: 1, elementsPerHeight: 1}});
    }
    createMesh() {
      const kept = this._buffer; this._buffer = undefined;
      return Promise.resolve(this._mesh = {vertices: kept, stride: 1, encoding: {decodeHeight: (vertices, i) => vertices[i]}});
    }
    upsample() {this.asked = true; return Promise.resolve(new HeightmapTerrainData({buffer: new Float32Array(this._width * this._height), width: this._width, height: this._height, childTileMask: 0, createdByUpsampling: true}));}
  }
  const scheme = {tileXYToRectangle: () => rectangle}, C = {HeightmapTerrainData, Cartesian2}, options = {x: 0, y: 0, level: 14, tilingScheme: scheme};
  // North row first; `y` counts from the north here.
  const whole = Float32Array.from({length: side * side}, (_, i) => height(i % side, Math.floor(i / side)));
  let tile = withRelief(C, new HeightmapTerrainData({buffer: whole.slice(), width: side, height: side, childTileMask: 15}));
  assert.equal(await tile.upsample(scheme, 0, 0, 14, 0, 0, 15).then(t => t._width), side, 'without a mesh the engine\'s own way is taken');
  await tile.createMesh(options);
  // The four quarters: column even is west, row even is north.
  for (const [childX, childY] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const child = await tile.upsample(scheme, 0, 0, 14, childX, childY, 15);
    assert.deepEqual([child._width, child._height, child._childTileMask, child._createdByUpsampling], [9, 9, 0, true]);
    for (let row = 0; row < 9; row++) for (let col = 0; col < 9; col++)
      assert.equal(child._buffer[row * 9 + col], whole[(row + 8 * childY) * side + col + 8 * childX], `${childX} ${childY}: ${row} ${col}`);
  }
  // Down the levels the corners stay the same ones until they would be too few; from there on the engine goes on.
  const sides = [];
  for (let level = 14; level < 18; level++) {
    if (!tile._mesh) await tile.createMesh({...options, level});
    sides.push(tile._width);
    tile = await tile.upsample(scheme, 0, 0, level, 0, 0, level + 1);
  }
  assert.deepEqual(sides, [17, 9, 5, 5]);
  assert.equal(quarterSide(65), 33); assert.equal(quarterSide(FEWEST_CORNERS), 0); assert.equal(quarterSide(64), 0);
  // A grid kept in another way than plain heights is the engine's to read.
  const scaled = new HeightmapTerrainData({buffer: whole.slice(), width: side, height: side, childTileMask: 15}); scaled._structure.heightScale = 5;
  const other = withRelief(C, scaled); await other.createMesh(options); await other.upsample(scheme, 0, 0, 14, 0, 0, 15);
  assert.equal(scaled.asked, true);
});

test('a tile and the ones made from it are given relief; a tile that cannot be is the engine\'s own', async () => {
  class Tile {
    constructor(heights) {this._buffer = heights; this._width = this._height = SIZE;}
    createMesh() {const made = this.made = mesh(); this._buffer = undefined; return Promise.resolve(made);}
    upsample() {return Promise.resolve(new Tile(grid(() => 7)));}
  }
  const options = {x: 0, y: 0, level: 3, tilingScheme: {tileXYToRectangle: () => rectangle}};
  const tile = withRelief({Cartesian2}, new Tile(grid(x => x * 90)));
  assert.equal(await tile.createMesh(options), tile.made);
  assert.equal(tile.made.encoding.hasVertexNormals, true);
  // The child's own heights are flat here: its lie is the parent's all the same.
  const child = await tile.upsample(options.tilingScheme, 0, 0, 3, 1, 1, 4), own = await child.createMesh(options);
  const [e, , u] = lie(own, 2 * SIZE + 2, 127.01, 37.51), [parent, , parentUp] = lie(tile.made, 2 * SIZE + 2, 127.01, 37.51);
  assert.ok(e < -.1 && near(e / u, parent / parentUp, .03), `${e / u} against ${parent / parentUp}`);
  // Without heights, without an encoding this knows, or without a mesh at all.
  assert.equal(withRelief({Cartesian2}, null), null);
  const plain = {upsample() {}}; assert.equal(withRelief({Cartesian2}, plain), plain);
  const odd = withRelief({Cartesian2}, Object.assign(new Tile(new Float32Array(3)), {}));
  assert.equal((await odd.createMesh(options)).encoding.hasVertexNormals, false);
  const later = withRelief({Cartesian2}, Object.assign(new Tile(grid(() => 1)), {createMesh: () => undefined}));
  assert.equal(later.createMesh(options), undefined, 'a tile put off by the engine is asked again');
});
