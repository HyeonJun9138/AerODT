import test from 'node:test';
import assert from 'node:assert/strict';
import {installGridPick} from '../../../visualization/web/terrain_grid_pick.js';

// The parts of Cesium 1.143 the module reads, with their real arithmetic: a ray against a triangle, the way from a
// point to its longitude, latitude and height, and a tile's own pick, which here tries every triangle there is.
const A = 6378137, B = 6356752.314245179, RAD = Math.PI / 180;
function cesium() {
  class Cartesian3 {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}}
  class Cartographic {constructor(longitude = 0, latitude = 0, height = 0) {Object.assign(this, {longitude, latitude, height});}}
  class Ray {
    constructor(origin, direction) {this.origin = origin; this.direction = direction;}
    static getPoint(ray, t, result = new Cartesian3()) {
      result.x = ray.origin.x + ray.direction.x * t; result.y = ray.origin.y + ray.direction.y * t; result.z = ray.origin.z + ray.direction.z * t;
      return result;
    }
  }
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], less = (a, b) => [a.x - b.x, a.y - b.y, a.z - b.z];
  const rayTriangleParametric = (ray, p0, p1, p2, cull) => {
    const e0 = less(p1, p0), e1 = less(p2, p0), d = [ray.direction.x, ray.direction.y, ray.direction.z], p = cross(d, e1), det = dot(e0, p);
    if (cull ? det < 1e-6 : Math.abs(det) < 1e-6) return undefined;
    const s = less(ray.origin, p0), u = dot(s, p) / det;
    if (u < 0 || u > 1) return undefined;
    const q = cross(s, e0), v = dot(d, q) / det;
    return v < 0 || u + v > 1 ? undefined : dot(e1, q) / det;
  };
  const e2 = 1 - B * B / (A * A);
  const cartesianToCartographic = (at, result = new Cartographic()) => {
    const across = Math.hypot(at.x, at.y);
    let latitude = Math.atan2(at.z, across * (1 - e2)), n = A, height = 0;
    for (let k = 0; k < 12; k++) {
      n = A / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2);
      height = Math.abs(latitude) < 1 ? across / Math.cos(latitude) - n : at.z / Math.sin(latitude) - n * (1 - e2);
      latitude = Math.atan2(at.z, across * (1 - e2 * n / (n + height)));
    }
    return Object.assign(result, {longitude: Math.atan2(at.y, at.x), latitude, height});
  };
  const asked = {mesh: 0, look: 0};
  class TerrainMesh {
    pick(ray, cull) {
      asked.mesh++;
      let near = Infinity;
      const corner = k => this.encoding.decodePosition(this.vertices, this.indices[k]);
      for (let k = 0; k < this.indices.length; k += 3) {
        const t = rayTriangleParametric(ray, corner(k), corner(k + 1), corner(k + 2), cull);
        if (!(t >= 0) || t >= near) continue;
        // Under a tile's lowest ground its skirts hang behind the neighbour's ground.
        if (k >= this.indexCountWithoutSkirts && cartesianToCartographic(Ray.getPoint(ray, t)).height < this.minimumHeight) continue;
        near = t;
      }
      return near === Infinity ? undefined : Ray.getPoint(ray, near);
    }
  }
  class Globe {
    constructor(...meshes) {this.meshes = meshes;}
    pickWorldCoordinates(ray, scene, cull) {
      asked.look++;
      let best, near = Infinity;
      for (const mesh of this.meshes) {
        const at = mesh.pick(ray, cull, scene.mode);
        const away = at ? Math.hypot(at.x - ray.origin.x, at.y - ray.origin.y, at.z - ray.origin.z) : Infinity;
        if (away < near) {near = away; best = at;}
      }
      return best;
    }
  }
  return {Cartesian3, Cartographic, Ray, TerrainMesh, Globe, asked, SceneMode: {SCENE2D: 2, SCENE3D: 3},
    IntersectionTests: {rayTriangleParametric}, Ellipsoid: {WGS84: {radii: new Cartesian3(A, A, B), cartesianToCartographic}}};
}
function place(C, longitude, latitude, height) {
  const e2 = 1 - B * B / (A * A), n = A / Math.sqrt(1 - e2 * Math.sin(latitude) ** 2);
  return new C.Cartesian3((n + height) * Math.cos(latitude) * Math.cos(longitude), (n + height) * Math.cos(latitude) * Math.sin(longitude), (n * (1 - e2) + height) * Math.sin(latitude));
}
// A tile as HeightmapTessellator makes it: rows from the north, two triangles to a cell, then the four skirts.
function tile(C, {west = 127.05, south = 37.5, size = .02, side = 17, height = (x, y) => 40 + 35 * Math.sin(x * 9) * Math.cos(y * 7), skirt = 60} = {}) {
  const cells = side - 1, r = {west: west * RAD, south: south * RAD, east: (west + size) * RAD, north: (south + size) * RAD};
  const points = [], heights = [], indices = [];
  const put = (column, row, down = 0) => {
    const at = height(column / cells, row / cells);
    if (!down) heights.push(at);
    points.push(place(C, r.west + (r.east - r.west) * column / cells, r.north - (r.north - r.south) * row / cells, at - down));
  };
  for (let row = 0; row < side; row++) for (let column = 0; column < side; column++) put(column, row);
  for (let row = 0; row < cells; row++) for (let column = 0; column < cells; column++) {
    const first = row * side + column;
    indices.push(first, first + side, first + 1, first + 1, first + side, first + side + 1);
  }
  const plain = indices.length, walk = Array.from({length: side}, (_, k) => k), corners = points.length;
  for (const edge of [walk.map(k => [0, cells - k]), walk.map(k => [cells - k, cells]), walk.map(k => [cells, k]), walk.map(k => [k, 0])]) {
    edge.forEach(([column, row], k) => {
      const hung = points.length, on = row * side + column;
      put(column, row, skirt);
      if (k === cells) return;
      const next = edge[k + 1][1] * side + edge[k + 1][0];
      indices.push(on, next, hung, hung, next, hung + 1);
    });
  }
  const mesh = new C.TerrainMesh(), middle = points[(side * side - 1) / 2];
  return Object.assign(mesh, {vertices: points, indices, rectangle: r, vertexCountWithoutSkirts: corners, indexCountWithoutSkirts: plain,
    minimumHeight: Math.min(...heights), maximumHeight: Math.max(...heights),
    boundingSphere3D: {center: middle, radius: Math.max(...points.map(p => Math.hypot(p.x - middle.x, p.y - middle.y, p.z - middle.z)))},
    encoding: {exaggeration: 1, decodePosition: (buffer, index, result = new C.Cartesian3()) => Object.assign(result, buffer[index])}});
}
function dice(seed = 7) {let value = seed; return () => (value = value * 48271 % 2147483647) / 2147483647;}
const towards = (C, from, to) => {
  const x = to.x - from.x, y = to.y - from.y, z = to.z - from.z, long = Math.hypot(x, y, z);
  return new C.Ray(from, new C.Cartesian3(x / long, y / long, z / long));
};
// How a height is asked: from deep under a place straight up.
const plumb = (C, longitude, latitude) => towards(C, place(C, longitude, latitude, -11000), place(C, longitude, latitude, 0));

test('heights and looks are the same as with every triangle tried, from a few cells', () => {
  const C = cesium(), meshes = [tile(C), tile(C, {west: 127.07, height: (x, y) => 25 + 90 * x * y})], globe = new C.Globe(...meshes), scene = {mode: 3};
  const next = dice(), rays = [];
  for (let k = 0; k < 250; k++) rays.push(plumb(C, (127.049 + .042 * next()) * RAD, (37.499 + .022 * next()) * RAD));
  for (let k = 0; k < 350; k++) {
    const to = place(C, (127.051 + .038 * next()) * RAD, (37.501 + .018 * next()) * RAD, 20 * next());
    rays.push(towards(C, place(C, (127.04 + .06 * next()) * RAD, (37.49 + .04 * next()) * RAD, 150 + 1400 * next()), to));
  }
  const engine = rays.map(ray => globe.pickWorldCoordinates(ray, scene, false));
  const kit = installGridPick(C);
  assert.ok(kit); assert.equal(installGridPick(C), kit, 'installed once');
  C.asked.mesh = 0;
  const mine = rays.map(ray => globe.pickWorldCoordinates(ray, scene, false));
  assert.deepEqual(mine, engine);
  assert.ok(engine.filter(Boolean).length > 450, 'most of the questions have an answer');
  assert.equal(kit.stats.grid, 1200);
  // 17 by 17 corners are 512 triangles and as many again of skirts; a height needs one cell, a look a handful.
  assert.ok(kit.stats.cells / rays.length < 12, `${kit.stats.cells / rays.length} cells a question`);
  assert.deepEqual(kit.engine(() => globe.pickWorldCoordinates(rays[3], scene, false)), engine[3], 'the engine can still be asked');
});

test('a look over the edge of a tile stops at its skirt', () => {
  const C = cesium(), mesh = tile(C, {height: () => 80}), kit = installGridPick(C);
  mesh.minimumHeight = 0;                       // lower ground somewhere else in the tile
  const from = place(C, 127.03 * RAD, 37.51 * RAD, 50), ray = towards(C, from, place(C, 127.06 * RAD, 37.51 * RAD, 45));
  const at = mesh.pick(ray, false, 3), hit = C.Ellipsoid.WGS84.cartesianToCartographic(at);
  assert.ok(Math.abs(hit.longitude / RAD - 127.05) < 1e-4, 'the west side');
  assert.ok(hit.height < 80 && hit.height > 20);
  assert.deepEqual(at, kit.whole.call(mesh, ray, false, 3));
});

test('a look that lands just beside a tile does not find the skirt hanging behind its neighbour\'s ground', () => {
  // Level ground on both sides of a seam. The look comes down from the east onto the eastern tile, a fiftieth of a
  // cell from the seam, and goes on under the ground into the skirt of the western one. That tile may be asked first
  // (the engine asks in the order of the tiles' middles) and its answer is then the only one.
  const C = cesium(), level = {height: () => 40}, west = tile(C, level), east = tile(C, {...level, west: 127.07}), kit = installGridPick(C);
  const beside = (127.07 + .02 * .02 / 16) * RAD, down = towards(C, place(C, 127.09 * RAD, 37.51 * RAD, 1500), place(C, beside, 37.51 * RAD, 40));
  assert.equal(kit.whole.call(west, down, true, 3), undefined);
  assert.equal(west.pick(down, true, 3), undefined);
  const hit = C.Ellipsoid.WGS84.cartesianToCartographic(east.pick(down, true, 3));
  assert.ok(Math.abs(hit.height - 40) < .02 && Math.abs(hit.longitude - beside) < 1e-8);
});

test('ground that is no such grid, a flat map and an exaggerated ground stay with the engine', () => {
  const C = cesium(), kit = installGridPick(C), ray = plumb(C, 127.06 * RAD, 37.51 * RAD);
  const asks = (mesh, mode = 3) => {const before = C.asked.mesh; mesh.pick(ray, false, mode); return C.asked.mesh - before;};
  assert.equal(asks(tile(C)), 0);
  assert.equal(asks(tile(C), 2), 1, 'the flat map');
  const exaggerated = tile(C); exaggerated.encoding.exaggeration = 2;
  assert.equal(asks(exaggerated), 1);
  const turned = tile(C); [turned.indices[1], turned.indices[2]] = [turned.indices[2], turned.indices[1]];
  assert.equal(asks(turned), 1, 'other triangles');
  const thinned = tile(C); thinned.indexCountWithoutSkirts -= 6;
  assert.equal(asks(thinned), 1, 'a cell missing');
  const uneven = tile(C); uneven.rectangle = {...uneven.rectangle, north: uneven.rectangle.north + .001};
  assert.equal(asks(uneven), 1, 'corners that are not where the grid has them');
  assert.equal(kit.stats.engine, 5);
});

test('a look at the Earth that finds no ground is asked of the engine once more', () => {
  const C = cesium(), kit = installGridPick(C), globe = new C.Globe(tile(C)), scene = {mode: 3};
  const beside = towards(C, place(C, 127.2 * RAD, 37.5 * RAD, 900), place(C, 127.21 * RAD, 37.5 * RAD, 0));
  C.asked.mesh = C.asked.look = 0;
  assert.equal(globe.pickWorldCoordinates(beside, scene, false), undefined);
  assert.deepEqual([C.asked.look, C.asked.mesh, kit.stats.again], [2, 1, 1]);
  const sky = towards(C, place(C, 127.06 * RAD, 37.51 * RAD, 900), place(C, 127.06 * RAD, 37.51 * RAD, 5000));
  assert.equal(globe.pickWorldCoordinates(sky, scene, false), undefined);
  assert.equal(kit.stats.again, 1, 'nothing to find in the sky');
  kit.uninstall();
  assert.equal(C.TerrainMesh.prototype.pick, kit.whole);
  assert.equal(C.Globe.prototype.pickWorldCoordinates, kit.look);
});

test('an engine without these parts is left alone', () => {
  assert.equal(installGridPick(undefined), null);
  const C = cesium(), pick = C.TerrainMesh.prototype.pick;
  delete C.IntersectionTests.rayTriangleParametric;
  assert.equal(installGridPick(C), null);
  assert.equal(C.TerrainMesh.prototype.pick, pick);
});
