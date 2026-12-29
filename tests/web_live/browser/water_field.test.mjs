// The map of open water round the eye (visualization/web/water_field.js): what is in the two files a page
// loads, how a worker lays a square of them out, and how the squares follow the camera.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {siteFrame} from '../../../visualization/web/skyline_mesh.js';
import {WATER_BASE_M, WATER_LEVEL_M, layWater, readWaterMap} from '../../../visualization/web/water_field_raster.js';
import {STREET_GLSL} from '../../../visualization/web/night_street_shader.js';
import {lookParameters} from '../../../visualization/web/scene_look.js';
import {WATER_WAKE_GLSL} from '../../../visualization/web/water_wakes.js';
import {WATER_CEILING_M, WATER_FIELD_GLSL, WATER_GRID, WATER_REGIONS, WaterField, waterRegion, waterWindow} from '../../../visualization/web/water_field.js';

const folder = new URL('../../../models/visual_assets/environment/water/', import.meta.url);
const bytes = Object.fromEntries(Object.keys(WATER_REGIONS).map(region => {
  const file = readFileSync(new URL(`water_${region}.bin`, folder));
  return [region, file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)];
}));
const maps = {capital: await readWaterMap(bytes.capital), ulsan: await readWaterMap(bytes.ulsan)};
const ground = (longitude, latitude, height = 0) => { const [x, y, z] = siteFrame(longitude, latitude, height).point; return {x, y, z}; };
function onPlane(region, longitude, latitude, height = 0) {
  const {longitude: a, latitude: b} = WATER_REGIONS[region], {point, east, north} = siteFrame(a, b), p = ground(longitude, latitude, height);
  const d = [p.x - point[0], p.y - point[1], p.z - point[2]];
  const along = axis => d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2];
  return {x: along(east), y: along(north)};
}
// What the map says of one place, read from a small square laid round it.
function told(region, longitude, latitude, cell = 4) {
  const {x, y} = onPlane(region, longitude, latitude), size = 32;
  const pixels = layWater(maps[region], {west: x - size / 2 * cell, south: y - size / 2 * cell, cell, size});
  if (!pixels) return null;
  const o = 4 * (size / 2 * size + size / 2);
  return {bank: (pixels[o] - 128) * cell / 8, east: (pixels[o + 1] - 128) / 127, north: (pixels[o + 2] - 128) / 127,
    level: pixels[o + 3] ? WATER_BASE_M + WATER_LEVEL_M * pixels[o + 3] : null};
}

test('both maps together weigh less than one photograph, are what the notes say, and refuse damage', async () => {
  const notes = JSON.parse(readFileSync(new URL('sources.json', folder), 'utf8'));
  assert.match(notes.attribution, /OpenStreetMap contributors/);
  assert.match(notes.license, /odbl/);
  let all = 0;
  for (const [region, buffer] of Object.entries(bytes)) {
    const note = notes.files[`water_${region}.bin`];
    assert.equal(buffer.byteLength, note.bytes);
    assert.equal(createHash('sha256').update(new Uint8Array(buffer)).digest('hex'), note.sha256);
    assert.deepEqual([maps[region].longitude, maps[region].latitude], note.plane);
    assert.deepEqual(note.plane, [WATER_REGIONS[region].longitude, WATER_REGIONS[region].latitude]);
    all += buffer.byteLength;
    await assert.rejects(readWaterMap(buffer.slice(0, 40)));
    await assert.rejects(readWaterMap(buffer.slice(0, -9)));
    const other = buffer.slice(); new Uint8Array(other)[2] ^= 5;
    await assert.rejects(readWaterMap(other));
  }
  assert.ok(all < 320_000, `${all} bytes`);
});

test('the rivers, streams, lakes, canal, harbours and sea are water, and the city beside them is dry', () => {
  const water = {
    capital: {'한강 잠실': [127.09, 37.524], '한강 여의도': [126.928, 37.534], '한강 마곡': [126.83, 37.585], '중랑천': [127.05092, 37.55276], '안양천': [126.88476, 37.52831],
      '탄천': [127.06835, 37.51222], '양재천': [127.05077, 37.48424], '홍제천': [126.91077, 37.56532], '청계천': [127.03567, 37.57219],
      '석촌호수': [127.10181, 37.50932], '올림픽공원': [127.11818, 37.51864], '아라뱃길': [126.71737, 37.57263], '일감호': [127.0768, 37.5409],
      '밤섬 뒤 물길': [126.92602, 37.54344], '밤섬 아래 물길': [126.92984, 37.54115], '인천 앞바다': [126.58, 37.47], '송도 앞바다': [126.60, 37.37]},
    ulsan: {'태화강': [129.345, 35.54869], '동천': [129.35306, 35.56029], '울산항': [129.385, 35.50], '울산만': [129.42, 35.46]},
  };
  const dry = {
    capital: {'잠실 버티포트': [127.07181, 37.512246], '여의도 버티포트': [126.920426, 37.52479], '용산 버티포트': [126.959954, 37.529999],
      '여의도': [126.924, 37.524], '밤섬': [126.9265, 37.5395], '강남역': [127.0276, 37.4979], '서울시청': [126.978, 37.5665], '탄천 옆 도로': [127.06951, 37.51389]},
    ulsan: {'태화강역 버티포트': [129.35643, 35.538984], '울산시청': [129.3114, 35.5396]},
  };
  for (const region of ['capital', 'ulsan']) {
    for (const [name, at] of Object.entries(water[region])) assert.ok(told(region, ...at)?.bank > 0, `${name} is water`);
    for (const [name, at] of Object.entries(dry[region])) assert.ok(!(told(region, ...at)?.bank > 0), `${name} is dry`);
  }
});

test('water runs to the sea: the Han west past Jamsil, Yeouido and Gimpo, the Jungnang to the Han, the Taehwa east', () => {
  for (const at of [[127.09, 37.5235], [127.04, 37.5335], [126.99, 37.514], [126.94, 37.5325], [126.89, 37.5545], [126.82, 37.588]]) {
    const {east, north, bank} = told('capital', ...at, 12);
    assert.ok(bank > 60, `${at} is mid river`);
    assert.ok(east < -.2, `${at} runs west, ${east}`);
    assert.ok(Math.abs(north) < Math.abs(east) * 1.9, `${at}`);
  }
  assert.ok(told('capital', 127.05092, 37.55276).east < -.2, 'the Jungnang turns west to the Han');
  assert.ok(told('capital', 127.06835, 37.51222).north > .2, 'the Tan runs north to it');
  assert.ok(told('ulsan', 129.345, 35.54869, 12).east > .2, 'the Taehwa runs east to the bay');
  assert.ok(told('ulsan', 129.35306, 35.56029).north < -.2, 'the Dong runs south to the Taehwa');
  // The sea has no current of its own, a lake neither, nor a canal between its gates.
  for (const [region, ...at] of [['capital', 126.58, 37.47], ['capital', 127.10181, 37.50932], ['capital', 126.719, 37.5727]]) {
    const {east, north} = told(region, ...at, 12);
    assert.ok(Math.hypot(east, north) < .08, `${at} lies still`);
  }
  // Nothing that runs is as strong as a weir (water_field.js reads more than .6 as white water).
  const {x, y} = onPlane('capital', 126.928, 37.534), river = layWater(maps.capital, {west: x - 1536, south: y - 1536, cell: 12, size: 256});
  for (let o = 0; o < river.length; o += 4) assert.ok(Math.hypot(river[o + 1] - 128, river[o + 2] - 128) / 127 < .58);
});

test('the weirs at Jamsil and Singok break white, downstream of their line and not far', () => {
  for (const [longitude, latitude] of [[127.092, 37.5232], [126.793, 37.6144]]) {
    const {x, y} = onPlane('capital', longitude, latitude), cell = 4, size = 256;
    const pixels = layWater(maps.capital, {west: x - 512, south: y - 512, cell, size});
    let white = 0;
    for (let o = 0; o < pixels.length; o += 4) if (Math.hypot(pixels[o + 1] - 128, pixels[o + 2] - 128) / 127 > .62) white++;
    const ground = white * cell * cell;
    assert.ok(ground > 4000 && ground < 60000, `${ground} m² of white water`);
  }
});

test('a bridge that is in the photograph alone is left out of the water, and one the city model has is not', () => {
  const [longitude, latitude] = [129.35345, 35.56073], north = 1 / 111000;        // a road over the Dongcheon in Ulsan
  assert.ok(told('ulsan', longitude, latitude).bank < -4, 'the deck is dry');
  assert.ok(told('ulsan', longitude, latitude, 12).bank < 0, 'from farther off too');
  for (const metres of [-45, 45]) assert.ok(told('ulsan', longitude, latitude + metres * north).bank > 12, `${metres} m beside it is water`);
  // Its edge is steeper than a shore, so that no foam and no wet stones lie along it.
  const across = [5, 6, 7, 8, 9, 10].map(metres => told('ulsan', longitude, latitude + metres * north, 1).bank);
  assert.ok(Math.max(...across.slice(1).map((v, i) => v - across[i])) > 3, across.join());
  assert.ok(told('capital', 127.092, 37.5247).bank > 40, 'under Jamsil bridge the river goes on');
  assert.ok(maps.ulsan.decks.length > 100 && maps.capital.decks.every(deck => deck.half >= 3.5 && deck.half < 20));
});

test('a water stands at one height across, steps down a river, and is told on the terrain\'s own scale', () => {
  const jamsil = told('capital', 127.10, 37.5262, 12), yeouido = told('capital', 126.928, 37.534, 12), gimpo = told('capital', 126.80, 37.605, 12);
  assert.ok(jamsil.level >= yeouido.level && yeouido.level >= gimpo.level, 'the Han falls to the west');
  for (const {level} of [jamsil, yeouido, gimpo]) assert.ok(level > 20 && level < 36, `${level} m over the ellipsoid`);
  assert.ok(Math.abs(told('capital', 126.58, 37.47, 12).level - told('capital', 126.60, 37.37, 12).level) <= 2, 'the sea is one level');
});

test('a square with no shore and no water is told as dry, and one in the middle of the sea as all water', () => {
  const dry = onPlane('capital', 127.0276, 37.4979);
  assert.equal(layWater(maps.capital, {west: dry.x - 60, south: dry.y - 60, cell: 4, size: 32}), null);
  const sea = onPlane('capital', 126.58, 37.47);
  const pixels = layWater(maps.capital, {west: sea.x - 64, south: sea.y - 64, cell: 4, size: 32});
  for (let o = 0; o < pixels.length; o += 4) assert.equal(pixels[o], 255);
});

test('two squares of one window meet without a step, texel for texel in the border they share', () => {
  const {x, y} = onPlane('capital', 127.0765, 37.5205), cell = 4, size = 64, span = cell * (size - 4);
  const west = x - 120, south = y - 120;
  const a = layWater(maps.capital, {west, south, cell, size}), b = layWater(maps.capital, {west: west + span, south, cell, size});
  for (let row = 0; row < size; row++) for (let i = 0; i < 4; i++) for (let c = 0; c < 4; c++) {
    const from = a[4 * (row * size + size - 4 + i) + c], to = b[4 * (row * size + i) + c];
    assert.ok(Math.abs(from - to) <= 1, `row ${row}`);
  }
});

test('the window keeps the eye at least a square and a half from its edge, one slot to a square', () => {
  for (const [x, y] of [[0, 0], [503, -2411], [-17321.5, 9120.2], [44000, -23001]]) {
    const {blocks, i, j} = waterWindow(x, y, 1008);
    assert.equal(blocks.length, 16);
    assert.equal(new Set(blocks.map(b => b.slot)).size, 16);
    assert.ok(x - i * 1008 >= 1.5 * 1008 && (i + 4) * 1008 - x >= 1.5 * 1008);
    assert.ok(y - j * 1008 >= 1.5 * 1008 && (j + 4) * 1008 - y >= 1.5 * 1008);
    const far = b => Math.max(Math.abs((b.i + .5) * 1008 - x), Math.abs((b.j + .5) * 1008 - y));
    for (let k = 1; k < 16; k++) assert.ok(far(blocks[k]) >= far(blocks[k - 1]), 'the nearest square comes first');
  }
  assert.equal(waterRegion(127.07, 37.51), 'capital');
  assert.equal(waterRegion(129.36, 35.54), 'ulsan');
  assert.equal(waterRegion(128.6, 36.1), null);
});

function harness({grid = WATER_GRID.desktop, texture = true} = {}) {
  const C = {
    Cartesian3: class { constructor(x = 0, y = 0, z = 0) { Object.assign(this, {x, y, z}); } },
    Cartesian4: class { constructor(x = 0, y = 0, z = 0, w = 0) { Object.assign(this, {x, y, z, w}); } },
    Credit: class { constructor(html) { this.html = html; } },
  };
  const credits = new Set(), workers = [], textures = [];
  const scene = {requestRender() {}, context: {defaultTexture: {}}, camera: {},
    frameState: {creditDisplay: {addStaticCredit: c => credits.add(c), removeStaticCredit: c => credits.delete(c)}}};
  const field = new WaterField(C, scene, {grid,
    createWorker: () => { const worker = {sent: [], postMessage(m) { this.sent.push(m); }, terminate() { this.gone = true; }}; workers.push(worker); return worker; },
    createTexture: (width, height) => {
      if (!texture) throw Error('No memory');
      const t = {width, height, copies: [], copyFrom(o) { this.copies.push(o); }, destroy() { this.gone = true; }}; textures.push(t); return t;
    }});
  const fly = (longitude, latitude, height) => {
    scene.camera.positionWC = ground(longitude, latitude, height);
    scene.camera.positionCartographic = {longitude: longitude * Math.PI / 180, latitude: latitude * Math.PI / 180, height};
  };
  // Answers what has been asked, frame after frame, until nothing more is asked for.
  let now = 0;
  const settle = (dry = () => false, frames = 400) => {
    for (let k = 0; k < frames; k++) {
      field.update(now += 33, true);
      const worker = workers.at(-1), asked = worker?.sent.at(-1);
      if (asked && !asked.done) { asked.done = true; worker.onmessage({data: {id: asked.id, pixels: dry(asked) ? null : new Uint8Array(4)}}); }
    }
    return now;
  };
  return {field, scene, credits, workers, textures, fly, settle};
}
const bits = value => value.toString(2).split('1').length - 1;

test('squares are asked for one at a time, the far window first, and fade in when a window is whole', () => {
  const {field, workers, textures, credits, fly} = harness();
  field.update(0, true); assert.equal(workers.length, 0, 'no camera yet');
  fly(127.07, 37.52, 300);
  field.update(10, false); assert.equal(workers.length, 0, 'nothing is loaded for a plain map');
  field.update(20, true); field.update(40, true); field.update(60, true);
  assert.equal(workers.length, 1); assert.equal(workers[0].sent.length, 1, 'one square at a time');
  assert.match(workers[0].sent[0].id, /^2\//);
  assert.equal(workers[0].sent[0].cell, 40);
  assert.equal(field.uniforms.u_waterEye().z, 0);
  let now = 60, last;
  for (let k = 0; k < 60 && !field.shown.z; k++) {
    const asked = workers[0].sent.at(-1);
    if (asked !== last) { last = asked; workers[0].onmessage({data: {id: asked.id, pixels: new Uint8Array(4)}}); }
    field.update(now += 33, true);
  }
  assert.ok(field.shown.z > 0 && field.shown.z < .2, 'the water comes in over some frames');
  assert.equal(textures.length, 1); assert.equal(credits.size, 1);
  assert.equal(field.reach, 0, 'until it is all there the ground keeps its own water');
  assert.deepEqual([textures[0].width, textures[0].height], [1024, 3072]);
});

test('a page at rest asks for nothing more, a step within a square neither, and a flight only for what is new', () => {
  const {field, workers, textures, fly, settle} = harness();
  fly(127.07, 37.52, 300); settle();
  const count = workers[0].sent.length;
  assert.ok(count <= 48);
  assert.deepEqual([field.shown.x, field.shown.y, field.shown.z], [1, 1, 1]);
  assert.ok(field.reach > 9000);
  settle(); assert.equal(workers[0].sent.length, count);
  fly(127.0715, 37.5205, 300); settle();
  assert.ok(workers[0].sent.length - count <= 5, 'at most a row of near squares');
  const before = workers[0].sent.length, near = field.windows[0];
  fly(127.0835, 37.5205, 300); field.update(1e6, true);
  assert.ok(bits(near.uniform.z) < 16, 'a slot that held a square left behind is no longer read');
  settle();
  const asked = workers[0].sent.slice(before);
  assert.ok(asked.length > 0 && asked.length <= 12, `${asked.length}`);
  assert.equal(new Set(asked.map(m => m.id)).size, asked.length);
  assert.equal(textures.length, 1, 'one texture for all of it');
  assert.equal(bits(near.uniform.z), 16);
  for (const {slot, id} of near.blocks) assert.equal(near.ids[slot], id);
});

test('dry squares are known without being drawn, and high up only the coarse windows are kept', () => {
  const {field, textures, workers, fly, settle} = harness();
  fly(127.0276, 37.4979, 5000);
  settle(({cell}) => cell < 40);
  assert.ok(workers[0].sent.every(m => m.cell > 4), 'the finest squares are not asked for from 5 km');
  const [near, middle, far] = field.windows;
  assert.equal(near.uniform.z + near.uniform.w, 0);
  assert.equal(bits(middle.uniform.w), 16); assert.equal(middle.uniform.z, 0);
  assert.equal(bits(far.uniform.z), 16);
  assert.equal(textures[0].copies.length, 16);
  assert.deepEqual([field.shown.x, field.shown.y, field.shown.z], [0, 1, 1]);
  fly(127.0276, 37.4979, WATER_CEILING_M + 1); field.update(9e6, true);
  assert.equal(field.uniforms.u_waterEye().z, 0); assert.ok(textures[0].gone && workers[0].gone, 'nothing is kept above the ceiling');
});

test('the other region starts again, leaving gives everything back, and a second eye moves the water with it', () => {
  const {field, scene, credits, textures, workers, fly, settle} = harness();
  fly(127.07, 37.52, 300); settle();
  const here = {...field.uniforms.u_waterEye()};
  scene.camera.positionWC = ground(127.08, 37.53, 220);
  const there = field.uniforms.u_waterEye(), expected = onPlane('capital', 127.08, 37.53, 220);
  assert.ok(Math.hypot(there.x - expected.x, there.y - expected.y) < .5, 'taken where the picture is drawn, not at the last update');
  assert.ok(Math.hypot(there.x - here.x, there.y - here.y) > 900);
  fly(129.36, 35.54, 300); field.update(1e6, true);
  assert.ok(workers[0].gone && textures[0].gone); assert.equal(credits.size, 0);
  assert.equal(field.uniforms.u_bankDistances(), scene.context.defaultTexture);
  assert.match(workers[1].sent[0].url, /water_ulsan\.bin$/);
  settle(); assert.equal(credits.size, 1);
  field.update(2e6, false);
  assert.equal(credits.size, 0); assert.ok(textures[1].gone && workers[1].gone);
  assert.equal(field.reach, 0);
  workers[1].onmessage({data: {id: 'late', pixels: new Uint8Array(4)}});   // an answer after leaving is nobody's
  assert.equal(textures.length, 2);
});

test('a map that cannot be had leaves the water as the terrain tells it and is not asked for again and again', () => {
  for (const options of [{}, {texture: false}]) {
    const {field, workers, fly} = harness(options);
    fly(127.07, 37.52, 300); field.update(0, true);
    if (options.texture === false) workers[0].onmessage({data: {id: workers[0].sent[0].id, pixels: new Uint8Array(4)}});
    else workers[0].onmessage({data: {id: workers[0].sent[0].id, error: true}});
    for (let k = 0; k < 50; k++) field.update(33 * k, true);
    assert.equal(workers.length, 1); assert.ok(workers[0].gone);
    assert.equal(field.uniforms.u_waterEye().z, 0); assert.equal(field.reach, 0);
    fly(129.36, 35.54, 300); field.update(1e5, true);
    assert.equal(workers.length, 2, 'the other region has a map of its own');
  }
});

test('a phone keeps a quarter of the texels over the same ground and draws the plainer water', () => {
  const {field, textures, fly, settle} = harness({grid: WATER_GRID.handheld});
  fly(127.07, 37.52, 300); settle();
  assert.deepEqual([textures[0].width, textures[0].height], [512, 1536]);
  assert.ok(textures[0].width * textures[0].height * 4 <= 3.2 * 2 ** 20);
  assert.equal(field.uniforms.u_waterCells().w, 0);
  const spans = WATER_GRID.desktop.cells.map(c => c * 252);
  field.windows.forEach((w, k) => assert.ok(Math.abs(w.span - spans[k]) / spans[k] < .02, 'as far as on a desktop page'));
});

test('a lean screen mirrors the city only in a low glance, a phone not at all, and the photograph is told as the hour graded it', () => {
  const look = {brightness: .97, contrast: .95, saturation: .62};
  for (const [grid, plain, lean] of [[WATER_GRID.desktop, 1, .5], [WATER_GRID.handheld, 0, 0]]) {
    const {field, fly} = harness({grid});
    fly(127.07, 37.52, 300);
    assert.equal(field.uniforms.u_waterCells().w, plain);
    field.update(1e6, true, look, true);
    assert.equal(field.uniforms.u_waterCells().w, plain, 'nothing changes from one picture to the next');
    field.update(1e6 + 250, true, look, true);
    assert.ok(Math.abs(field.uniforms.u_waterCells().w - (plain + lean) / 2) < 1e-6);
    field.update(1e6 + 600, true, look, true);
    assert.equal(field.uniforms.u_waterCells().w, lean);
    const {x, y, z} = field.uniforms.u_waterPhoto();
    assert.deepEqual([x, y, z], [.97, .95, .62]);
    field.update(1e6 + 1200, true, look, false);
    assert.equal(field.uniforms.u_waterCells().w, plain);
  }
});

test('the shader reads the one texture in one place, by level, and knows every name it is given', () => {
  assert.equal((WATER_FIELD_GLSL.match(/textureLod\(u_bankDistances,/g) ?? []).length, 1);
  assert.doesNotMatch(WATER_FIELD_GLSL, /\btexture\(|dFdx|dFdy|fwidth/);
  assert.equal((WATER_FIELD_GLSL.match(/uniform sampler2D/g) ?? []).length, 1);
  const {field} = harness();
  const declared = [...(WATER_FIELD_GLSL + WATER_WAKE_GLSL).matchAll(/^uniform \w+ (u_\w+)(?:\[\d+\])?;/gm)].map(m => m[1]).sort();
  assert.deepEqual(Object.keys(field.uniforms).sort(), declared);
});

test('still water that lies higher than its level is told is known by the photograph, and a wall is not', () => {
  const at = STREET_GLSL.slice(STREET_GLSL.indexOf('vec3 waterAt('));
  const rule = at.slice(at.indexOf('float leaning=0.;'), at.indexOf('float wet=smoothstep(-aa'));
  assert.match(rule, /waterInPhoto\(plain,1\.4,\.69\)/, 'dark blue-green water only');
  assert.match(rule, /length\(waterHere\.yz\)/, 'a river keeps its level');
  assert.match(rule, /\(1\.-smoothstep\(\.45,\.65,slope\)\)/, 'no pier and no wall');
  assert.match(at, /\*\(1\.-leaning\),/, 'a bank the coarse ground puts into a canal is trusted as level water is');
});

test('water that no map draws is told by the photograph and the level of the sea, and nothing else is', () => {
  const part = name => STREET_GLSL.match(new RegExp(`float ${name}\\([^)]*\\)\\{([\\s\\S]*?)\\n\\}`))[1]
    .replace(/vec3 plain=/, 'let plain=').replace(/\bvec3\(([^)]*)\)/g, '[$1]').replace(/\bfloat /g, 'let ');
  const clamp = v => Math.max(0, Math.min(1, v));
  const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const known = 'smoothstep,mix,max,min,abs,length,dot,terrainSlope,plainPhoto,u_waterSea,waterHere';
  const run = new Function(known, 'photo', 'site', 'altitude', 'level', 'have', 'd', `
    const waterInPhoto=(photo,blue,green)=>{${part('waterInPhoto')}};
    ${part('unmappedWater')}`);
  const dot = (a, b) => Array.isArray(b) ? a.r * b[0] + a.g * b[1] + a.b * b[2] : 0;
  // As plainPhoto() undoes it, and as the map's own shader does it: brightness, contrast, saturation, then the light.
  assert.match(STREET_GLSL, /vec3 plainPhoto\(vec3 photo\)\{\s*photo\/=max\(czm_lightColor,vec3\(\.1\)\);\s*photo=mix\(vec3\(dot\(photo,vec3\(\.2125,\.7154,\.0721\)\)\),photo,1\.\/max\(u_waterPhoto\.z,\.4\)\);\s*return max\(\(photo-\.5\)\/max\(u_waterPhoto\.y,\.5\)\+\.5,vec3\(0\.\)\)\/max\(u_waterPhoto\.x,\.5\);/);
  const grey = c => .2125 * c.r + .7154 * c.g + .0721 * c.b, each = (c, f) => ({r: f(c.r, 0), g: f(c.g, 1), b: f(c.b, 2)});
  const plain = (light, look) => c => {
    c = each(c, (v, k) => v / light[k]); const y = grey(c);
    return each(each(c, v => y + (v - y) / look.saturation), v => Math.max(0, (v - .5) / look.contrast + .5) / look.brightness);
  };
  const seen = (rgb, light, look) => {
    const c = each({r: rgb[0] / 255, g: rgb[1] / 255, b: rgb[2] / 255}, v => (v * look.brightness - .5) * look.contrast + .5), y = grey(c);
    return Object.values(each(c, (v, k) => Math.round(255 * (y + (v - y) * look.saturation) * light[k])));
  };
  const wet = ([r, g, b], over, {level = 22.8, bank = -600, current = 0, have = 1, d = 900, slope = 0, light = [1, 1, 1], look = {brightness: 1, contrast: 1, saturation: 1}} = {}) =>
    run(smoothstep, (a, b, t) => a + (b - a) * t, Math.max, Math.min, Math.abs, v => Math.hypot(v.x, v.y), dot, () => slope,
      plain(light, look), {x: 22.8, yz: null}, {x: bank, yz: {x: current, y: 0}}, {r: r / 255, g: g / 255, b: b / 255}, {}, 22.8 + over, level, have, d);
  assert.ok(wet([31, 88, 82], .1) > .95, 'a basin behind a sea wall');
  assert.ok(wet([24, 74, 70], 6, {bank: -30}) > .95, 'the strip in front of the wall, where the ground already rises');
  assert.ok(wet([10, 35, 32], 4, {level: 26.5, bank: -18, current: .5}) > .85, 'and beside a deep canal');
  assert.ok(wet([10, 35, 32], 20, {level: 26.5, bank: -18, current: .5, slope: .08}) > .85, 'where the ground climbs out of it');
  assert.equal(wet([10, 35, 32], 20, {level: 26.5, bank: -18, current: .5, slope: .9}), 0, 'a dark wall over the bank');
  assert.ok(wet([12, 66, 70], 3, {level: 24, bank: -52, current: .5}) > .8, 'the strip beside a river near its mouth');
  assert.equal(wet([34, 104, 98], 3, {level: 24, bank: -52, current: .5}), 0, 'not the painted court there');
  assert.ok(wet([13, 42, 34], 12, {level: 26, bank: -50, slope: .1}) > .8, 'the shaded side of a canal between its gates');
  assert.ok(wet([20, 45, 35], 3.5, {level: 26, bank: -20}) < .01, 'and the shadow on a lawn beside it');
  assert.ok(wet([15, 40, 33], 11, {level: 26, bank: -35}) > .9, 'a level triangle of the ground that covers a canal');
  assert.ok(wet([0, 15, 20], 4, {level: 26, bank: -35}) > .9, 'and where the canal is nearly black');
  assert.ok(wet([75, 94, 69], 5, {level: 26, bank: -35}) < .01, 'not the bank that rises from it');
  assert.ok(wet([33, 91, 90], 4.5, {level: 24, bank: -10, current: .5}) > .9, 'the shallows of a river near its mouth');
  assert.ok(wet([56, 96, 92], 1.5, {level: 23.6, bank: -12}) > .6, 'and along a sea wall');
  assert.ok(wet([64, 88, 84], 3, {level: 24, bank: -10, current: .5}) < .05, 'not the street on the bank there');
  assert.ok(wet([42, 62, 108], 9, {level: -1000, bank: -1000, have: 0, d: 30000}) > .95, 'the open sea past the map');
  assert.equal(wet([24, 74, 70], 1.6), 0, 'the same colour on low ground beside a harbour');
  assert.equal(wet([34, 104, 98], 4, {level: 26.5, bank: -18, current: .5}), 0, 'a court painted green on the bank of a river');
  assert.equal(wet([24, 74, 70], 9, {level: 26.5, bank: -18, current: .5}), 0, 'or on top of a dike');
  assert.ok(wet([58, 92, 55], .1) < .01, 'a lawn at the level of the sea');
  assert.ok(wet([20, 45, 35], 4, {level: 26.5, bank: -18, current: .5}) < .01, 'a shadow on a lawn');
  assert.ok(wet([64, 88, 84], .1) < .05, 'a street in the greenish photograph of Ulsan');
  assert.equal(wet([170, 150, 120], .1), 0, 'sand');
  assert.equal(wet([128, 130, 134], .1), 0, 'concrete');
  assert.equal(wet([30, 70, 120], 4.5, {bank: -20}), 0, 'a blue roof by the harbour');
  const night = {light: [.446, .518, .691], look: lookParameters({time: 'night', weather: 'clear'}).photo};
  assert.equal(wet([14, 29, 26], .1, night), 0, 'a lawn by night');
  assert.equal(wet([57, 70, 87], .1, night), 0, 'a sea wall by night');
  assert.ok(wet([21, 41, 52], .1, night) > .9, 'the basin by night');
  assert.ok(wet([7, 16, 21], 20, {level: 26.5, bank: -18, current: .5, slope: .08, ...night}) > .9, 'the canal by night');
  for (const time of ['noon', 'sunset', 'night']) for (const weather of ['clear', 'cloudy', 'rain', 'snow']) {
    const hour = {light: [.9, .8, .7], look: lookParameters({time, weather}).photo};
    assert.ok(wet(seen([31, 88, 82], hour.light, hour.look), .1, hour) > .9, `the basin, ${time}, ${weather}`);
    assert.ok(wet(seen([64, 88, 84], hour.light, hour.look), .1, hour) < .08, `a street, ${time}, ${weather}`);
  }
});

test('the sea is where the map has it', () => {
  for (const [region, places] of [['capital', [[126.35, 37.45], [126.58, 37.47], [126.60, 37.37]]], ['ulsan', [[129.42, 35.46], [129.60, 35.5]]]]) {
    const [level, east, north] = WATER_REGIONS[region].sea;
    for (const [longitude, latitude] of places) {
      const {x, y} = onPlane(region, longitude, latitude), here = told(region, longitude, latitude, 40);
      assert.ok(Math.abs(level + east * x + north * y - here.level) <= WATER_LEVEL_M * .6 + .1, `${longitude},${latitude}`);
    }
  }
});
