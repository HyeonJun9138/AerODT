import test from 'node:test';
import assert from 'node:assert/strict';
import {CELL_DEGREES, CityInfill, HOLE_M, INFILL, boundsOfCell, cellOf, cellsRound, coverOf, photoCityIn} from '../../../visualization/web/city_infill.js';
import {readFileSync} from 'node:fs';
import {amidTowers, isBuilding, STEP_M, TALLS, VERTEX_BYTES, areaOf, cellMesh, drawnIn, earsOf, joinOutlines, metresAt, outlinesOf, plausibleHeight, ringsMeet, tidyRing} from '../../../visualization/web/city_infill_mesh.js';
import {FACE} from '../../../visualization/web/far_block_faces.js';

const RAD = Math.PI / 180, [COLUMN, ROW] = cellOf(129.1316, 35.5556), BOUNDS = boundsOfCell(COLUMN, ROW), SIDE = 33;
const metres = metresAt((BOUNDS[1] + BOUNDS[3]) / 2), lon0 = (BOUNDS[0] + BOUNDS[2]) / 2, lat0 = (BOUNDS[1] + BOUNDS[3]) / 2;
const place = ([e, n]) => [lon0 + e / metres.east, lat0 + n / metres.north];
const building = (ring, height_m, floors = 0) => ({rings: [{outer: [...ring, ring[0]].map(place)}], height_m, floors});
const box = (e, n, w, d, turn = 0) => [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([x, y]) => [e + x * Math.cos(turn) - y * Math.sin(turn), n + x * Math.sin(turn) + y * Math.cos(turn)]);
const slope = Float32Array.from({length: SIDE * SIDE}, (_, k) => 20 + .4 * (k % SIDE));
const make = (buildings, more = {}) => cellMesh(buildings, {bounds: BOUNDS, heights: slope, side: SIDE, ground0: slope[(SIDE * SIDE - 1) / 2], ...more});
const corners = mesh => { const v = new DataView(mesh.vertices.buffer, mesh.vertices.byteOffset); return Array.from({length: mesh.count}, (_, i) => { const at = i * VERTEX_BYTES; return {p: [0, 2, 4].map(k => v.getInt16(at + k, true) * STEP_M), tall: v.getInt16(at + 6, true) / 10, face: v.getUint8(at + 19) >> 4}; }); };

test('a cell is made of closed bodies whose walls and roofs face outward, on the ground it was given', () => {
  const mesh = make([building(box(0, 0, 50, 12, .3), 42, 15), building(box(120, 60, 11, 9, -.4), 6.4, 2), building(box(-200, 90, 60, 40), 9), building([[-100, -100], [-60, -100], [-60, -80], [-85, -80], [-85, -60], [-100, -60]], 18, 5)]), at = corners(mesh);
  assert.equal(mesh.blocks, 4);
  let volume = 0;
  for (let k = 0; k < mesh.indices.length; k += 3) { const [a, b, c] = [0, 1, 2].map(i => at[mesh.indices[k + i]].p); volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; }
  assert.ok(volume > 0);
  // The ground rises to the east by 12.8 m: the hall in the west stands lower than the house in the east.
  const foot = (e0, e1) => Math.min(...at.filter(v => v.p[0] > e0 && v.p[0] < e1).map(v => v.p[2]));
  assert.ok(foot(110, 130) - foot(-235, -165) > 4);
  assert.ok(at.some(v => v.face === FACE.front) && at.some(v => v.face === FACE.end) && at.some(v => v.face === FACE.low) && at.some(v => v.face === FACE.hall));
});
test('a tall footprint can meet a photo in the next cell without occupying any of its owner cell', () => {
  const edge = (BOUNDS[2] - lon0) * metres.east;
  const tower = building(box(edge - 7, 0, 44, 18), 72);
  const out = [...place([edge + 2, -15]), ...place([edge + 40, 15])];
  const mask = coverOf([out], BOUNDS);
  assert.equal(mask.share, 0);
  assert.equal(make([tower]).blocks, 1);
  assert.equal(make([tower], {covered: mask.inside}).blocks, 0);
  assert.equal(make([building(box(edge - 40, 0, 20, 20), 54)], {covered: mask.inside}).blocks, 1);
});

test('the triangles stand in the order of what a building is worth from afar', () => {
  const mesh = make(Array.from({length: 40}, (_, k) => building(box(-300 + 15 * k, 40, 10, 8), 4 + k)));
  assert.deepEqual(mesh.steps.map(([tall]) => tall), TALLS);
  const at = corners(mesh);
  for (const [tall, count] of mesh.steps) {
    assert.equal(count % 3, 0);
    assert.ok(Array.from(mesh.indices.subarray(0, count)).every(i => at[i].tall >= tall - .06), 'nothing smaller among the first');
    assert.ok(Array.from(mesh.indices.subarray(count)).every(i => at[i].tall <= tall + .06), 'nothing larger after them');
  }
  assert.equal(mesh.steps.at(-1)[1], mesh.indices.length);
});
test('a building is raised once, and not where the photo city, a deck or another cell has it', () => {
  const list = [building(box(0, 0, 20, 10), 12), building(box(100, 0, 20, 10), 12)];
  assert.equal(make(list).blocks, 2);
  assert.deepEqual(make(list).vertices, make(list).vertices);
  assert.equal(make(list, {covered: [[...place([80, -40]), ...place([140, 40])]]}).blocks, 1);
  assert.equal(make(list, {covered: [[...place([5, -20]), ...place([14, 20])]]}).blocks, 1,
    'a wall crossing the edge of the detailed district must not cut through a photo building');
  assert.equal(make(list, {covered: [[...place([13, -20]), ...place([60, 20])]]}).blocks, 2,
    'a neighbour across the street is still needed');
  assert.equal(make(list, {cleared: [box(5, 0, 30, 30).map(place).map(([longitude, latitude]) => ({longitude, latitude}))]}).blocks, 1);
  const edge = building(box((BOUNDS[2] - lon0) * metres.east + 3, 0, 20, 10), 12), next = boundsOfCell(COLUMN + 1, ROW);
  assert.equal(make([edge]).blocks + cellMesh([edge], {bounds: next, heights: slope, side: SIDE}).blocks, 1);
  assert.equal(make([building(box(0, 0, 3, 3), 3)]).blocks, 0, 'a shed is left to the photograph');
});
test('an estate missing in the register is taken from the outlines of the town, and none stands twice', () => {
  const file = readFileSync(new URL('../../../models/visual_assets/environment/city_outlines/ulsan.bin', import.meta.url)), view = new DataView(file.buffer, file.byteOffset);
  const [column, row, count] = [view.getUint16(8, true), view.getUint16(10, true), view.getUint16(16, true)], bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
  const found = outlinesOf(bytes, column, row), [w, s, e, n] = boundsOfCell(column, row);
  assert.equal(found.length, count); assert.ok(count > 0);
  for (const {rings: [{outer}]} of found) assert.ok(outer.length > 2 && outer.every(([lon, lat]) => lon > w - .01 && lon < e + .01 && lat > s - .01 && lat < n + .01));
  assert.deepEqual(outlinesOf(bytes, 1, 1), []); assert.deepEqual(outlinesOf(new ArrayBuffer(4), column, row), []);
  const flats = {...building(box(0, 0, 50, 12), 46, 15), use: 'homes'}, known = building(box(1, 1, 50, 12), 44), shed = building(box(0, 0, 9, 7), 4), next = building(box(90, 0, 10, 8), 6);
  assert.deepEqual(joinOutlines([known, next], [flats]), [known, next], 'the register has it');
  assert.deepEqual(joinOutlines([shed, next], [flats]), [next, flats], 'the shed that stood there before is gone');
  assert.deepEqual(joinOutlines([next], [flats]), [next, flats]);
  assert.deepEqual(joinOutlines([next], []), [next]);
});
test('what stands on a roof comes last, so that it is drawn for near houses only', () => {
  const mesh = make([building(box(0, 0, 16, 11), 13, 4), building(box(60, 0, 14, 10), 9, 3)]), at = corners(mesh), small = TALLS.at(-2);
  const [, before] = mesh.steps.at(-2), parts = Array.from(mesh.indices.subarray(before));
  assert.ok(parts.length > 0 && parts.every(i => at[i].tall <= small)); assert.ok(Array.from(mesh.indices.subarray(0, before)).every(i => at[i].tall > small));
  const ring = box(0, 0, 10, 8), inner = drawnIn(ring, .5);
  assert.ok(Math.abs(areaOf(inner) - 63) < .01);
});
test('photo coverage includes sample centres on shared edges once and keeps catalogue order', () => {
  const edge = [0, 0, 4.5, 9.5], touching = [4.5, .5, 6.5, 10], out = [11, 0, 12, 10];
  const hit = coverOf([edge, out, touching, edge], [0, 0, 10, 10]);
  assert.deepEqual(hit.inside, [edge, touching, edge]);
  assert.equal(hit.share, .7);
  assert.equal(hit.sum, [edge, touching, edge].reduce((total, [w, s, e, n]) =>
    (total * 31 + Math.round((w + 2*s + 4*e + 8*n) * 1e5)) % 2147483647, 3));
  assert.deepEqual(hit.holes, Uint8Array.from({length: 100}, (_, k) => k % 10 >= 7 ? 1 : 0));
  const full = coverOf([[.5, .5, 9.5, 9.5]], [0, 0, 10, 10]);
  assert.equal(full.share, 1);
  assert.equal(full.holes, null);
});

test('a hole the photo city leaves gets its houses, and between its tiles only towers rise', () => {
  const low = Array.from({length: 30}, (_, k) => building(box(22 + 13 * (k % 5), 24 + 12 * Math.floor(k / 5), 9, 8), 7, 2)), list = [...low, building(box(100, 0, 30, 14), 96, 33), building(box(-150, 0, 30, 14), 96, 33)], [w, s] = place([-200, -50]), [e, n] = place([-100, 50]);
  const covered = [[w, s, e, n]], open = new Uint8Array(100), [lon, lat] = place([30, 40]);
  assert.equal(make(list, {covered}).blocks, 31);
  assert.equal(make(list, {covered, holes: open}).blocks, 1);
  open[Math.floor((lat - BOUNDS[1]) / (BOUNDS[3] - BOUNDS[1]) * 10) * 10 + Math.floor((lon - BOUNDS[0]) / (BOUNDS[2] - BOUNDS[0]) * 10)] = 1;
  assert.equal(make(list, {covered, holes: open}).blocks, 31);
  // A gate and two halls in a wide court are no quarter.
  assert.equal(make([...low.slice(0, 3), ...list.slice(30)], {covered, holes: open}).blocks, 1);
  // The photo city stands in the west and the east of this cell and leaves the middle open; the next one has only streets open.
  const cover = gap => { const [w, s, e, n] = BOUNDS, x = f => w + (e - w) * f; return coverOf([[w, s, x(.5 - gap / 2), n], [x(.5 + gap / 2), s, e, n]], BOUNDS); };
  assert.ok(cover(.3).share > .55 && cover(.3).holes.reduce((a, b) => a + b) >= 20);
  assert.ok(cover(.3).holes.every((v, k) => !v || Math.abs(k % 10 - 4.5) < 2.6));
  assert.ok(cover(.1).share > .55 && !cover(.1).holes);
  const taken = (gap, near, sheets = []) => CityInfill.prototype.taken.call(null, {cover: cover(gap), near, sheets});
  assert.equal(taken(.3, 500), false);
  assert.equal(taken(.3, HOLE_M + 1), true);
  // What stands there stays as the camera goes.
  assert.equal(taken(.3, HOLE_M + 1, [{}]), false);
  assert.equal(taken(.1, 500), true);
  assert.equal(taken(.6, HOLE_M + 1), false);
});
test('small houses with the towers of a new estate all round them are taken for gone', () => {
  const towers = Array.from({length: 8}, (_, k) => building(box(90 * Math.cos(k * Math.PI / 4), 90 * Math.sin(k * Math.PI / 4), 24, 16), 96, 33));
  const small = building(box(5, 8, 9, 8), 6, 2), shops = building(box(30, -10, 30, 16), 9, 2), beyond = building(box(210, 40, 9, 8), 6, 2);
  assert.equal(make([...towers, small]).blocks, 8);
  assert.equal(make([...towers, shops, beyond]).blocks, 10);
  // Four towers in a street of small houses are no estate.
  assert.equal(make([...towers.slice(0, 4), small]).blocks, 5);
  assert.equal(amidTowers([0, 0], [[50, 0], [50, 10], [50, 20], [50, -10], [50, -20], [50, 30]]), false);
});
test('a height the building cannot have is not believed', () => {
  assert.ok(plausibleHeight(247.7, 9, 420) < 35, 'nine floors');
  assert.ok(plausibleHeight(310, 0, 200) < 130, 'a chimney on a small plot');
  assert.ok(plausibleHeight(58, 19, 34) < 32, 'a lift shaft');
  assert.ok(plausibleHeight(1112.1, 337, 1369) < 15, 'both points lost');
  for (const [height, floors, area] of [[182.5, 54, 1500], [15, 1, 900], [48, 2, 4000], [30, 0, 200], [8.4, 2, 90]]) assert.equal(plausibleHeight(height, floors, area), height);
});
test('on a building site only the new towers stand', () => {
  const list = [building(box(40, 40, 60, 12), 15, 5), building(box(40, 90, 30, 16), 96, 33), building(box(-160, 40, 60, 12), 15, 5)];
  const site = [[0, 0], [120, 0], [120, 140], [0, 140]].map(place);
  assert.equal(make(list).blocks, 3);
  assert.equal(make(list, {bare: [site]}).blocks, 2);
});
test('a plot drawn by hand and a station under the road are no buildings', () => {
  assert.equal(isBuilding([[0, 0], [291, -31], [164, -221], [-23, -199]], 48509), false);
  assert.equal(isBuilding(box(0, 0, 260, 180, .4), 46800), true);
  assert.equal(isBuilding(box(0, 0, 40, 20), 800, {name: '구반포역'}), false);
  assert.equal(isBuilding(box(0, 0, 40, 20), 800, {name: '9호선 동작역 Dongjak s.t'}), false);
  assert.equal(isBuilding(box(0, 0, 40, 20), 800, {name: '구반포역', floors: 4}), true);
  assert.equal(isBuilding(box(0, 0, 40, 20), 800, {name: '역삼빌딩'}), true);
});
test('outlines come out tidy', () => {
  assert.equal(tidyRing([[0, 0], [10, 0], [10, .1], [10, 8], [5, 8.1], [0, 8]]).length, 4);
  assert.ok(areaOf(tidyRing([[0, 0], [0, 8], [10, 8], [10, 0]])) > 0);
  assert.equal(tidyRing([[0, 0], [10, 0], [10.1, .1]]), null);
  const corner = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]], ears = earsOf(corner);
  let area = 0; for (let k = 0; k < ears.length; k += 3) { const a = areaOf([0, 1, 2].map(i => corner[ears[k + i]])); assert.ok(a > 0); area += a; }
  assert.equal(area, areaOf(corner));
  assert.ok(ringsMeet(box(0, 0, 10, 10), box(6, 0, 10, 4)) && ringsMeet(box(0, 0, 10, 10), box(0, 0, 2, 2)) && !ringsMeet(box(0, 0, 10, 10), box(20, 0, 10, 10)));
});
test('the nearest cells come first, those ahead of the camera before those behind', () => {
  const cells = cellsRound(129.135, 35.555, INFILL.plain.reach, INFILL.plain.cells, 0);
  assert.equal(cells.length, INFILL.plain.cells);
  assert.equal(cells[0].key, cellOf(129.135, 35.555).join());
  assert.ok(cells.findIndex(c => c.key === [COLUMN, ROW + 2].join()) < cells.findIndex(c => c.key === [COLUMN, ROW - 2].join()));
});
const region = (w, s, e, n) => ({boundingVolume: {region: [w * RAD, s * RAD, e * RAD, n * RAD, 0, 60]}});
test('the photo city keeps its places, and so do the parts of its catalogue that have not arrived', () => {
  const [w, s] = BOUNDS, d = CELL_DEGREES, leaf = {_header: region(w, s, w + d / 2, s + d)}, unknown = {_header: region(w + d, s, w + 2 * d, s + d), hasTilesetContent: true}, root = {_header: region(w, s, w + 2 * d, s + d), children: [leaf, unknown]};
  const boxes = photoCityIn({root}, [w, s, w + 2 * d, s + d]);
  assert.equal(boxes.length, 2);
  assert.equal(coverOf(boxes, BOUNDS).share, .5);
  assert.equal(coverOf(boxes, boundsOfCell(COLUMN + 1, ROW)).share, 1);
  assert.equal(coverOf(boxes, boundsOfCell(COLUMN + 3, ROW)).share, 0);
  assert.notEqual(coverOf(boxes, BOUNDS).sum, coverOf([boxes[1]], BOUNDS).sum);
  unknown.contentFailed = true;
  assert.equal(photoCityIn({root}, [w, s, w + 2 * d, s + d]).length, 1, 'a part that cannot be had is not waited for');
});

// As much of the engine as the layer asks for.
function engine() {
  class Cartographic { static fromDegrees(lon, lat, h, out = new Cartographic()) { out.longitude = lon * RAD; out.latitude = lat * RAD; out.height = h; return out; } }
  class Cartesian3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, {x, y, z}); } static distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); } static fromDegrees(lon, lat, h) { return new Cartesian3((lon - lon0) * metres.east, (lat - lat0) * metres.north, h); } }
  const made = {buffers: 0, arrays: 0, destroyed: 0};
  return {made, Cartographic, Cartesian3, Cartesian4: class {}, Transforms: {eastNorthUpToFixedFrame: () => ({})},
    BoundingSphere: class {}, ShaderSource: class { constructor(o) { Object.assign(this, o); } }, ShaderProgram: {fromCache: o => ({...o, destroy() {}})}, RenderState: {fromCache: o => o}, CullFace: {BACK: 1}, IndexDatatype: {}, ComponentDatatype: {}, PrimitiveType: {}, BufferUsage: {}, Pass: {CESIUM_3D_TILE: 4}, SceneMode: {SCENE3D: 3},
    Buffer: {createVertexBuffer: () => ++made.buffers, createIndexBuffer: () => ++made.buffers}, VertexArray: class { constructor() { made.arrays++; } destroy() { made.destroyed++; } }, DrawCommand: class { constructor(o) { Object.assign(this, o); } }};
}
function layer({fails = false, known = false} = {}) {
  const C = engine(), asked = [], camera = {positionCartographic: {longitude: lon0 * RAD, latitude: lat0 * RAD, height: 300}, heading: 0, pitch: -.3, positionWC: new C.Cartesian3(), frustum: {fovy: 1}};
  const scene = {globe: {getHeight: () => 20}, requestRender() {}, drawingBufferHeight: 768, context: {_gl: {getExtension: name => known && name === 'EXT_conservative_depth' ? {} : null}}}, worker = {postMessage(data) { asked.push(data); }, terminate() { this.ended = true; }};
  const infill = new CityInfill(C, {camera, scene}, {shader: () => ({glsl: '', uniforms: {}}), createWorker: () => worker, size: {reach: 900, cells: 4, busy: 1}});
  const answer = () => { const data = asked.shift(); if (!data || data.abort) return; const mesh = fails ? {failed: true} : cellMesh([building(box(0, 0, 40, 12), 40)], {...data, bounds: BOUNDS}); worker.onmessage({data: {id: data.id, ...mesh}}); };
  let now = 0; const list = [], focus = {tileset: {root: {_header: region(120, 30, 135, 40), children: []}, tilesLoaded: true, _statistics: {numberOfTilesTotal: 1}}};
  focus.tileset.root.children.push({_header: region(120, 30, 121, 31)});
  const step = (ms = 100, on = true) => { now += ms; infill.sync(now, on, {focus}); list.length = 0; infill.update({passes: {render: true}, mode: 3, camera, commandList: list, frameNumber: now}); return list.length; };
  return {C, infill, asked, worker, answer, step, list, focus, camera};
}
test('a late cell built before a partial photo update is never put over the arriving walls', () => {
  const {infill, asked, answer, step} = layer();
  for (let i=0;i<30&&!asked.length;++i) step(100);
  const {cell}=infill.waiting.get(asked[0].id);
  cell.cover=coverOf([[...place([5,-20]),...place([14,20])]],cell.bounds);
  answer();
  assert.equal(cell.asked,null);
  assert.equal(cell.sheets.length,0);
  assert.equal(cell.from,undefined);
});
test('replacement of an unfinished block never brings it to full opacity for a frame', () => {
  const {infill}=layer();
  const sheet={share:.23,drawn:true,array:{destroy(){}}};
  const cell={sheets:[sheet]};
  infill.cells.set('edge',cell);
  infill.leave(cell,0);
  infill.age(0);assert.equal(sheet.share,.23);
  infill.age(80);assert.ok(sheet.share>0&&sheet.share<.23);
  infill.leave(cell,100);
  infill.age(250);assert.equal(sheet.share,.115);
  infill.age(520);assert.equal(cell.sheets.length,0);
  cell.sheets.push({...sheet,leaving:undefined,exitShare:undefined,share:0,drawn:false});
  infill.leave(cell,800);infill.age(810);
  assert.equal(cell.sheets.length,0,'a block that never drew is not shown on its way out');
});
test('a quarter without a photo city dissolves in, and out again when one arrives', () => {
  const {C, infill, asked, answer, step, list, focus} = layer();
  for (let k = 0; k < 12; k++) step();
  assert.equal(asked.length, 1, 'one cell at a time');
  assert.equal(asked[0].heights.length, SIDE * SIDE);
  answer(); step(16); step(16);
  const cell = [...infill.cells.values()].find(c => c.sheets.length), look = list[0].uniformMap.u_infill();
  assert.ok(look.x < .1, 'nothing pops in');
  let last = look.x; for (let k = 0; k < 14; k++) { step(80); const share = list[0].uniformMap.u_infill().x; assert.ok(share >= last && share - last < .2); last = share; }
  assert.equal(last, 1);
  assert.equal(list[0].pass, C.Pass.CESIUM_3D_TILE);
  // With a matrix of its own a draw gets the camera in that frame too: a place worked out from the world's middle would
  // lie thousands of kilometres off, and nothing would show, without an error.
  const vertex = list[0].shaderProgram.vertexShaderSource.sources.join('');
  assert.doesNotMatch(vertex,/if\s*\(v_show\s*<=/, 'adjacent vertices can straddle the distance fade and must stay on the same wall');
  assert.ok(list[0].modelMatrix); assert.match(vertex, /czm_modelView\*vec4\(place\.xyz/); assert.doesNotMatch(vertex, /CameraPosition/);
  assert.equal(infill.standing().length, 1);
  focus.tileset.root.children = [{_header: region(...cell.bounds)}]; focus.tileset._statistics.numberOfTilesTotal++;
  step(1000); for (let k = 0; k < 3; k++) step(100);
  assert.ok(cell.sheets[0].share < 1 && cell.sheets[0].share > 0, 'gives way by dissolving');
  for (let k = 0; k < 6; k++) step(100);
  assert.equal(cell.sheets.length, 0); assert.equal(C.made.destroyed, 1);
});
test('where the card can be promised a lowest depth, hidden houses are left out before they are painted', () => {
  for (const known of [false, true]) {
    const {infill, answer, step, list} = layer({known});
    for (let k = 0; k < 12; k++) step(); answer(); step(16); step(16);
    const {vertexShaderSource: vertex, fragmentShaderSource: fragment} = list[0].shaderProgram;
    // The engine adds a depth of its own to a program without this second word.
    assert.deepEqual(fragment.defines, known ? ['DEPTH_AHEAD', 'LOG_DEPTH_WRITE'] : []); assert.deepEqual(vertex.defines, fragment.defines);
    assert.equal(fragment.sources[0].startsWith('#extension GL_EXT_conservative_depth : require\nlayout(depth_greater)'), known);
    infill.destroy();
  }
});
test('without an answer the place stays as it was, and is asked for again later, not at once', () => {
  const {infill, asked, answer, step} = layer({fails: true});
  for (let k = 0; k < 12; k++) step();
  const first = asked[0].url; answer();
  for (let k = 0; k < 40; k++) { step(); assert.ok(!asked.length || asked[0].url !== first); if (asked.length) answer(); }
  assert.equal(infill.stats().raised, 0);
  step(8000); for (let k = 0; k < 12; k++) step();
  assert.equal(asked[0].url, first); answer();
  // Failed once more it waits longer.
  step(8000); for (let k = 0; k < 12; k++) { step(); assert.ok(asked.every(a => a.url !== first)); if (asked.length) answer(); }
  step(61000); for (let k = 0; k < 24 && !asked.some(a => a.url === first); k++) { if (asked.length) answer(); step(); }
  assert.ok(asked.some(a => a.url === first));
});
test('off means nothing is asked for or drawn, and an end leaves nothing behind', () => {
  const {C, infill, asked, worker, answer, step} = layer();
  for (let k = 0; k < 8; k++) assert.equal(step(100, false), 0);
  assert.equal(asked.length, 0);
  for (let k = 0; k < 12; k++) step(); answer(); step(); assert.equal(step(), 1); assert.equal(step(100, false), 0);
  infill.destroy(); infill.destroy();
  assert.ok(worker.ended && infill.isDestroyed()); assert.equal(C.made.destroyed, C.made.arrays);
});
