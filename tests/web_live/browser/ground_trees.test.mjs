// A place's trees stood up in 3D and its photo buildings set on the drawn ground (2026-12-17, 광화문광장 first):
// visualization/web/ground_trees.js and ground_fit.js, the drone sky and the drone buildings using them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {GroundPlaces, GROUND_STRUCTURES_ROOT, GROUND_TREES_ROOT, addGroundStructure, addGroundTrees, loadGroundStructures,
  loadGroundTrees, seasonOn, setVegetationSeason, vegetationSeason} from '../../../visualization/web/ground_trees.js';
import {GROUND_FIT_ROOT, groundFitShader, loadGroundFit} from '../../../visualization/web/ground_fit.js';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const json = path => JSON.parse(read(path));
const answers = table => async url => {
  const key = Object.keys(table).find(k => url.startsWith(k));
  return key ? {ok: true, json: async () => table[key]} : {ok: false};
};

test('automatic season follows the Seoul date in each simulation, including month boundaries', () => {
  const C = {JulianDate: {toDate: time => new Date(time)}};
  const view = {clock: {}};
  for (const [time, season] of [['2026-02-28T14:59:59Z', 'winter'], ['2026-02-28T15:00:00Z', 'spring'],
    ['2026-05-31T15:00:00Z', 'summer'], ['2026-08-31T15:00:00Z', 'autumn'], ['2026-11-30T15:00:00Z', 'winter']]) {
    view.clock.currentTime = time;
    assert.equal(vegetationSeason(C, view), season);
    assert.equal(seasonOn(new Date(time)), season);
  }
  setVegetationSeason(view, 'spring');
  assert.equal(vegetationSeason(C, view), 'spring');
  assert.equal(vegetationSeason(C, {clock: view.clock}), 'winter');
  setVegetationSeason(view, 'auto');
  assert.equal(vegetationSeason(C, view), 'winter');
  setVegetationSeason(null, 'winter');
});

test('자동 is the season of today in a flight room too, whose own clock stands on a day of September', async () => {
  const {WorldLayers} = await import('../../../visualization/web/world_layers.js');
  const {roomWorld} = await import('../../../visualization/web/drone_sky.js');
  const C = {JulianDate: {toDate: time => new Date(time)}}, view = {clock: {currentTime: '2026-09-22T05:30:00Z'}, scene: {}};
  class Air {apply() {return {};}}
  const room = new WorldLayers(C, view, {...roomWorld(C, 0), parts: {air: Air, survey: class {}}});
  room.setLook({});
  assert.equal(vegetationSeason(C, view), seasonOn(new Date()));
  room.setLook({season: 'summer'});
  assert.equal(vegetationSeason(C, view), 'summer');
});

test('a change of season updates one uniform without downloading another survey or tinting landmarks', async () => {
  const active = [], updates = [];
  let released = false;
  const C = {
    Resource: class {}, UniformType: {FLOAT: 'float', VEC4: 'vec4'}, Cartesian4: class {},
    CustomShader: class {
      constructor(options) {Object.assign(this, options);}
      setUniform(name, value) {updates.push([name, value]);}
      destroy() {released = true;}
    },
    Cartesian3: {fromDegrees: () => 1, distance: () => 1},
    Cesium3DTileset: {fromUrl: async () => ({})},
  };
  const viewer = {scene: {camera: {positionWC: 1}, requestRender() {},
    primitives: {add(t) {active.push(t);}, remove() {}}}};
  setVegetationSeason(viewer, 'summer');
  const layer = new GroundPlaces(C, viewer, {index: async () => ({park: {version: 'test', center: [127, 37]}})});
  await new Promise(resolve => setImmediate(resolve));
  layer.update(1000);
  await new Promise(resolve => setImmediate(resolve));
  const trees = active.find(t => t.aerodtGroundTrees);
  assert.equal(trees.customShader.uniforms.u_leafSeason.value, 1);
  assert.equal(active.find(t => t.aerodtGroundStructure).customShader, undefined);
  setVegetationSeason(viewer, 'autumn');
  layer.update(1400);
  layer.update(1800);
  assert.deepEqual(updates, [['u_leafSeason', 2]]);
  assert.equal(active.length, 2);
  layer.destroy();
  assert.equal(released, true);
});

test('Yeouido keeps Bamseom and the riverfront when a closer vertiport adds a bounded stand', async () => {
  const source = json('models/visual_assets/environment/ground_trees/index.json').places;
  const records = {yeouido_hangang: source.yeouido_hangang, vp001: source.vp001};
  const active = new Set();
  const C = {
    Resource: class {}, UniformType: {FLOAT: 'float', VEC4: 'vec4'},
    Cartesian3: {
      fromDegrees: (lon, lat) => ({x: lon * 88100, y: lat * 111000, z: 0}),
      distance: (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z),
    },
    Cartesian4: class {constructor(x=0, y=0, z=0, w=0) {Object.assign(this, {x,y,z,w});}},
    CustomShader: class {
      constructor(options) {Object.assign(this, options);}
      setUniform(name, value) {this.uniforms[name].value = value;}
    },
    Cesium3DTileset: {fromUrl: async (_, options) => ({...options})},
  };
  const park = C.Cartesian3.fromDegrees(...records.yeouido_hangang.center);
  const port = C.Cartesian3.fromDegrees(...records.vp001.center);
  const scene = {camera: {positionWC: park}, requestRender() {},
    primitives: {add(t) {active.add(t);}, remove(t) {active.delete(t);}}};
  const layer = new GroundPlaces(C, {scene}, {error: 16, index: async root => root === GROUND_TREES_ROOT ? records : {}});
  const advance = async (t, eye) => {
    scene.camera.positionWC = eye;
    await new Promise(resolve => setImmediate(resolve));
    layer.update(t);
    await new Promise(resolve => setImmediate(resolve));
  };
  await advance(1000, park);
  const [survey] = active;
  assert.equal(survey.aerodtGroundTrees, 'yeouido_hangang');
  assert.equal(active.size, 1);
  await advance(1500, {...port, z:230});
  assert.ok(active.has(survey), 'the original survey stays resident above the vertiport');
  const extra = [...active].find(t => t.aerodtGroundTrees === 'vp001');
  assert.equal(active.size, 2);
  assert.ok(extra.maximumScreenSpaceError > survey.maximumScreenSpaceError);
  const budget = extra.cacheBytes + extra.maximumCacheOverflowBytes, picture = 2048 * 2048 * 4 * 4 / 3;
  assert.ok(budget > picture * 1.25 && budget <= 32 * 1024 * 1024, 'room for the leaf picture and its shapes, and little more');
  assert.equal(extra.preloadFlightDestinations, false);
  assert.equal(extra.customShader.uniforms.u_treeSurvey.value.x, park.x);
  assert.equal(extra.customShader.uniforms.u_treeSurvey.value.w, records.yeouido_hangang.coverage_half_m);
  assert.equal(survey.customShader.uniforms.u_treeSurvey.value.w, 0);
  layer.setDetail(28);
  assert.equal(extra.maximumScreenSpaceError, 42);
  await advance(2000, {...port, x: port.x - 850});
  assert.equal(active.size, 1, 'beyond the aerial survey only the port remains');
  assert.ok(active.has(extra));
  assert.equal(extra.customShader.uniforms.u_treeSurvey.value.w, 0, 'all planting returns when the survey is absent');
  assert.equal(extra.maximumScreenSpaceError, 28);
  await advance(2500, {...park, x: park.x - 275});
  assert.deepEqual([...active].map(t => t.aerodtGroundTrees), ['yeouido_hangang'], 'a phone draws the supplement only close by');
  await advance(3000, {...port, x: port.x - 850});
  C.Cesium3DTileset.fromUrl = async () => {throw Error('survey unavailable');};
  await advance(3500, port);
  assert.deepEqual([...active].map(t => t.aerodtGroundTrees), ['vp001']);
  assert.equal([...active][0].customShader.uniforms.u_treeSurvey.value.w, 0, 'a failed survey never hides the fallback');
  layer.destroy();
  assert.equal(active.size, 0);
});

test('the surveyed trees stand back while the whole map is planted, and return when it is not', async () => {
  const records = {yeouido_hangang: json('models/visual_assets/environment/ground_trees/index.json').places.yeouido_hangang};
  const active = new Set(), shapes = [];
  const C = {
    Resource: class {}, Cartesian3: {fromDegrees: (lon, lat) => ({x: lon * 88100, y: lat * 111000, z: 0}),
      distance: (a, b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z)},
    Cesium3DTileset: {fromUrl: async (_, options) => ({...options})},
  };
  const scene = {camera: {positionWC: C.Cartesian3.fromDegrees(...records.yeouido_hangang.center)}, requestRender() {},
    primitives: {add(t) {active.add(t);}, remove(t) {active.delete(t);}}};
  let planted = true;
  const layer = new GroundPlaces(C, {scene}, {trees: () => !planted, index: async root => {shapes.push(root); return root === GROUND_TREES_ROOT ? records : {};}});
  const advance = async t => {await new Promise(r => setImmediate(r)); layer.update(t); await new Promise(r => setImmediate(r));};
  await advance(1000); await advance(1500);
  assert.equal(active.size, 0);
  assert.ok(!shapes.includes(GROUND_TREES_ROOT), 'nothing of them is even fetched');
  planted = false;
  await advance(2000); await advance(2500);
  assert.equal(active.size, 1);
  planted = true;
  await advance(3000);
  assert.equal(active.size, 0);
  layer.destroy();
});

test('vertiport vegetation uses the shared kit with bounded detail and no missing instances', () => {
  const root = 'models/visual_assets/environment/ground_trees';
  const sites = json(root + '/index.json').places;
  const ports = json('data/simulation/examples/seoul_uam/vertiports.json').vertiports;
  for (const port of ports.filter(port => port.group === '수도권')) {
    const [lon, lat] = sites[port.id === 'VP011' ? 'gwangnaru_rotor' : port.id.toLowerCase()].center;
    assert.ok(Math.hypot((lon - port.longitude) * 88100, (lat - port.latitude) * 111000) < 25, port.id);
  }
  const stands = Object.keys(sites).filter(site => /^vp\d+$/.test(site));
  assert.ok(stands.length >= 27);
  const kit = json(root + '/gwanghwamun_square/trees.json').kit;
  for (const id of ['vp021', 'vp022', 'vp023', 'vp024', 'vp025', 'vp026', 'vp031', 'vp032', 'vp034', 'vp035']) {
    assert.ok(sites[id], id);
  }
  for (const site of stands) {
    const meta = json(`${root}/${site}/trees.json`);
    assert.equal(meta.version, sites[site].version);
    assert.equal(meta.kit, kit);
    assert.ok(meta.kinds.shrub > 0 && meta.trees > 0);
    assert.ok(meta.tiles <= 21 && meta.bytes < 300000, site);
    if (site === 'vp018') assert.equal(meta.kinds.grass + meta.kinds.shrub, meta.trees, 'wetland only');
    let count = 0, files = 0;
    function visit(tile) {
      tile.children?.forEach(visit);
      if (!tile.content) return;
      files++;
      const glb = readFileSync(new URL(`../../../${root}/${site}/${tile.content.uri}`, import.meta.url));
      const jsonEnd = 20 + glb.readUInt32LE(12);
      const doc = JSON.parse(glb.subarray(20, jsonEnd).toString());
      assert.equal(doc.buffers[1].uri, '../' + meta.kit);
      assert.equal(doc.images[0].uri, '../shared/textures/atlas.png');
      if (tile.geometricError === 0) {
        const [, east, north] = /^near_(-?\d+)_(-?\d+)\.glb$/.exec(tile.content.uri);
        for (const node of doc.nodes) {
          const attrs = node.extensions.EXT_mesh_gpu_instancing.attributes;
          const position = doc.accessors[attrs.TRANSLATION];
          const start = jsonEnd + 8 + doc.bufferViews[position.bufferView].byteOffset;
          count += position.count;
          for (let i = start; i < start + 12 * position.count; i += 12) {
            // Tile axes follow glTF east/up/south. The station centre and apron must stay clear.
            const distance = Math.hypot(Number(east) + glb.readFloatLE(i), Number(north) - glb.readFloatLE(i + 8));
            assert.ok(distance > 150 && Number.isFinite(glb.readFloatLE(i + 4)), site);
          }
        }
      }
    }
    visit(json(`${root}/${site}/tileset.json`).root);
    assert.equal(count, meta.trees, site);
    assert.equal(files, meta.tiles, site);
  }
});

test('only a place the trees index lists has trees, at an address carrying its version', async () => {
  const fetch = answers({[`${GROUND_TREES_ROOT}/index.json`]: {places: {gwanghwamun_square: {version: 'abc123'}}}});
  assert.deepEqual(await loadGroundTrees('gwanghwamun_square', {fetch}),
    {place: 'gwanghwamun_square', version: 'abc123', url: `${GROUND_TREES_ROOT}/gwanghwamun_square/tileset.json?v=abc123`});
  assert.equal(await loadGroundTrees('seoul_plaza', {fetch}), null);
  assert.equal(await loadGroundTrees('../etc', {fetch}), null, 'a place id never names a path');
  assert.equal(await loadGroundTrees('gwanghwamun_square', {fetch: async () => {throw new Error('offline');}}), null);
});

test('the trees are a tileset of their own in each viewer, asked for as the photo buildings are', async () => {
  const added = [];
  let options;
  const C = {Resource: class {constructor(o) {Object.assign(this, o);}},
    Cesium3DTileset: {fromUrl: async (resource, o) => {options = o; return {resource};}}};
  const viewer = {scene: {primitives: {add: t => added.push(t)}, requestRender() {}}};
  const tileset = await addGroundTrees(C, viewer, {place: 'gwanghwamun_square', url: '/x/tileset.json?v=1'});
  assert.deepEqual(added, [tileset]);
  assert.equal(tileset.aerodtGroundTrees, 'gwanghwamun_square');
  assert.equal(options.cullRequestsWhileMoving, false);
  assert.equal(options.foveatedScreenSpaceError, false);
});

test('the fit is read only for a listed place and only when its picture can be read', async () => {
  const fit = json('models/visual_assets/environment/ground_fit/gwanghwamun_square/fit.json');
  const fetch = answers({[`${GROUND_FIT_ROOT}/index.json`]: {places: {gwanghwamun_square: {version: fit.version}}},
    [`${GROUND_FIT_ROOT}/gwanghwamun_square/fit.json`]: fit});
  const loaded = await loadGroundFit('gwanghwamun_square', {fetch});
  assert.equal(loaded.url, `${GROUND_FIT_ROOT}/gwanghwamun_square/fit.png?v=${fit.version}`);
  assert.equal(await loadGroundFit('seoul_plaza', {fetch}), null);
  const broken = answers({[`${GROUND_FIT_ROOT}/index.json`]: {places: {gwanghwamun_square: {}}},
    [`${GROUND_FIT_ROOT}/gwanghwamun_square/fit.json`]: {...fit, image: '../x.png'}});
  assert.equal(await loadGroundFit('gwanghwamun_square', {fetch: broken}), null);
});

test('the shader moves each vertex by the picture and hides the provider trees above the ground', () => {
  const fit = {...json('models/visual_assets/environment/ground_fit/gwanghwamun_square/fit.json'), url: '/f.png'};
  const C = {
    Cartesian3: class {constructor(x, y, z) {Object.assign(this, {x, y, z});} static fromDegrees() {return new this(1, 2, 3);}},
    Transforms: {eastNorthUpToFixedFrame: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]},
    UniformType: {SAMPLER_2D: 's', VEC3: 'v3', FLOAT: 'f'}, TextureUniform: class {constructor(o) {this.url = o.url;}},
  };
  const shader = groundFitShader(C, {...fit, shift_buildings: true}, fit.lift_m + 0.4);
  assert.equal(shader.uniforms.u_fit.value.url, '/f.png');
  assert.ok(Math.abs(shader.uniforms.u_fitLiftDelta.value + 0.4) < 1e-9, 'a building lifted otherwise comes down by the difference');
  assert.match(shader.vertexShaderText, /vsOutput\.positionMC \+= \(czm_inverseModel \* vec4\(u_fitUp \* shift, 0\.0\)\)\.xyz;/);
  assert.match(shader.fragmentText, /if \(fit\.g < 0\.5\) return false;/);
  assert.equal(shader.hide, '    if (groundFitHidden(fsInput.attributes.positionEC)) discard;');
  assert.match(shader.fragmentText, /textureLod\(u_fit, uv, 0\.0\)/);
  assert.match(shader.fragmentText, /u_fitEye \+ czm_inverseViewRotation \* positionEC/);
  const garden = groundFitShader(C, {...fit, place:'gwanghwamun_square', shift_buildings:false}, fit.lift_m);
  assert.match(garden.vertexShaderText, /-pavingDrop\(d\)/);
  assert.match(garden.fragmentText, /\+ pavingDrop\(d\)/);
  C.Cartesian3.subtract = (a,b,result) => Object.assign(result, {x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
  let eye;
  garden.updateEye({setUniform(name,v){assert.equal(name,'u_fitEye');eye=v;}},{positionWC:{x:1.05,y:2,z:4}});
  assert.ok(Math.abs(eye.x-.05)<1e-9 && eye.y===0 && eye.z===1);
  assert.equal(groundFitShader(C, {...fit, shift_buildings: false}, fit.lift_m).vertexShaderText, null, 'a tree-only fit moves no building');
});

test('drone, operations, airframe camera and monitor use the same surveyed ground layer', () => {
  for (const file of ['globe', 'drone_sky', 'twinning_monitor_map']) {
    assert.match(read('visualization/web/' + file + '.js'), /new WorldLayers\(C, ?(v|viewer|this\.widget|widget),/);
    assert.doesNotMatch(read('visualization/web/' + file + '.js'), /new (GroundPlaces|Groves|Places|RiverBuses|NightRoads|SceneAtmosphere)\(/, file);
  }
  const world = read('visualization/web/world_layers.js');
  assert.match(world, /survey: GroundPlaces/);
  assert.match(world, /home: this\.home, error: this\.detail\.plants\.trees/);
  assert.match(world, /this\.survey\?\.setDetail\?\.\(row\.plants\.trees\)/);
  assert.match(read('visualization/web/drone_sky.js'), /home: place/);
  const buildings = read('solutions/aam/flight_simulation/ui/drone_buildings.js');
  assert.match(buildings, /const fitting = loadGroundFit\(site\.id\);/);
  assert.match(buildings, /\.\.\.\(fitted\?\.vertexShaderText \? \{vertexShaderText: fitted\.vertexShaderText\} : \{\}\),/);
  assert.match(buildings, /fitted\?\.hide \?\? '',/);
});

// 2026-12-17 the user chose the V-World photograph and buildings for the drone field, with AeroDT's trees among them:
// the trees are listed, the fit only hides the provider's trees (buildings stay), the building fit is parked.
test('광화문광장 has its trees and a fit that moves no building; the building fit is kept, parked', () => {
  const root = 'models/visual_assets/environment';
  const trees = json(`${root}/ground_trees/index.json`).places.gwanghwamun_square;
  const meta = json(`${root}/ground_trees/gwanghwamun_square/trees.json`);
  assert.equal(trees.version, meta.version);
  assert.ok(meta.trees > 3000);
  const tileset = json(`${root}/ground_trees/gwanghwamun_square/tileset.json`);
  const uris = [];
  const walk = tile => {if (tile.content) uris.push(tile.content.uri); (tile.children ?? []).forEach(walk);};
  walk(tileset.root);
  assert.ok(uris.length > 100);
  for (const uri of uris) assert.ok(existsSync(new URL(`../../../${root}/ground_trees/gwanghwamun_square/${uri}`, import.meta.url)), uri);
  const fit = json(`${root}/ground_fit/index.json`);
  const shipped = json(`${root}/ground_fit/gwanghwamun_square/fit.json`);
  assert.equal(fit.places.gwanghwamun_square.version, shipped.version);
  assert.equal(shipped.shift_buildings, false);
  assert.equal(fit.parked.gwanghwamun_square_buildings.version, json(`${root}/ground_fit/gwanghwamun_square_buildings/fit.json`).version);
});

test('the structures modelled for 광화문광장 (감사의 빛 23, 의정부지 유적전시관) are listed, whole, and asked for at their version', async () => {
  const root = 'models/visual_assets/environment/ground_structures';
  const listed = json(`${root}/index.json`).places.gwanghwamun_square;
  const meta = json(`${root}/gwanghwamun_square/structures.json`);
  assert.equal(listed.version, meta.version);
  const names = meta.items.map(item => item.name);
  const paving = meta.items.find(item=>item.name==='감사의 정원 바닥');
  // Level 14 reaches 54.162 m inside the slab, above its corners.
  assert.ok(paving.top_m > 54.26 && paving.ground_h < 53.8);
  for (const rib of meta.items.filter(item=>item.kind==='rib')) {
    assert.ok(rib.ground_h < paving.top_m && paving.top_m - rib.ground_h < .05);
  }
  assert.equal(names.filter(name => name.startsWith('감사의 빛 23 ')).length, 23);
  assert.ok(names.includes('의정부지 유적전시관'));
  const tileset = json(`${root}/gwanghwamun_square/tileset.json`);
  assert.ok(existsSync(new URL(`../../../${root}/gwanghwamun_square/${tileset.root.content.uri}`, import.meta.url)));
  const fetch = answers({[`${GROUND_STRUCTURES_ROOT}/index.json`]: {places: {gwanghwamun_square: {version: 'v1'}}}});
  assert.deepEqual(await loadGroundStructures('gwanghwamun_square', {fetch}),
    {place: 'gwanghwamun_square', version: 'v1', url: `${GROUND_STRUCTURES_ROOT}/gwanghwamun_square/tileset.json?v=v1`});
  assert.equal(await loadGroundStructures('seoul_plaza', {fetch}), null);
});

// 2026-12-17 the user asked for trees at every drone place: each place of the drone list has its trees listed at the
// version it ships, every tile it names is there, and the tiles find the shared tree shapes and textures.
test('every drone place has its trees, whole, and their tiles find the shared shapes and textures', () => {
  const root = 'models/visual_assets/environment/ground_trees';
  const index = json(`${root}/index.json`).places;
  const places = json('data/simulation/drone/places.json').places.map(place => place.id);
  assert.ok(places.length >= 11);
  for (const place of places) {
    assert.equal(index[place].center.length, 2);
    assert.ok(index[place], `${place} is listed`);
    const meta = json(`${root}/${place}/trees.json`);
    assert.equal(index[place].version, meta.version, place);
    assert.ok(meta.trees > 100, place);
    assert.ok(existsSync(new URL(`../../../${root}/${meta.kit}`, import.meta.url)), `${place} kit`);
    // 2026-12-17 the user: open park land and scrub left bare look like a wasteland; they are planted (park_fill.py).
    assert.ok((meta.kinds.shrub ?? 0) + (meta.kinds.grass ?? 0) > 0, `${place} planting`);
    // The same day: the wooded hills round each place are covered with canopy mounds (hill_canopy.py).
    assert.ok(meta.hill_mounds > 1000, `${place} hills`);
    const tileset = json(`${root}/${place}/tileset.json`);
    const uris = [];
    const walk = tile => {if (tile.content) uris.push(tile.content.uri); (tile.children ?? []).forEach(walk);};
    walk(tileset.root);
    for (const uri of uris) assert.ok(existsSync(new URL(`../../../${root}/${place}/${uri}`, import.meta.url)), `${place}/${uri}`);
    // The glTF of one tile: its external buffer (the kit) and images, relative to the tile.
    const glb = readFileSync(new URL(`../../../${root}/${place}/${uris[0]}`, import.meta.url));
    const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
    const external = [...gltf.buffers.filter(b => b.uri).map(b => b.uri), ...(gltf.images ?? []).map(i => i.uri)];
    assert.ok(external.some(uri => uri.startsWith('../shared/kit_')), place);
    for (const uri of external) assert.ok(existsSync(new URL(`../../../${root}/${place}/${uri}`, import.meta.url)), `${place} -> ${uri}`);
  }
});

test('flight and operations share versions, nearby structures, and a single stand of trees', async () => {
  const active = new Set(), calls = [];
  const C = {
    Resource: class {constructor(o) {Object.assign(this, o);}},
    Cartesian3: {fromDegrees: lon => lon * 1000, distance: (a, b) => Math.abs(a - b)},
    Cesium3DTileset: {fromUrl: async resource => {calls.push(resource.url); return {resource};}},
  };
  const scene = {camera: {positionWC: 3000}, requestRender() {},
    primitives: {add(t) {active.add(t);}, remove(t) {active.delete(t);}}};
  let enabled = true;
  const index = async () => ({park: {version: 'v1', center: [3, 0]}, plaza: {version: 'v2', center: [4, 0]},
    '../bad': {version: 'v3', center: [3, 0]}});
  const layer = new GroundPlaces(C, {scene}, {index, enabled: () => enabled});
  const step = async t => {await new Promise(resolve => setImmediate(resolve)); layer.update(t); await new Promise(resolve => setImmediate(resolve));};
  await step(1000);
  assert.equal(active.size, 3);
  assert.deepEqual(calls.sort(), [
    GROUND_STRUCTURES_ROOT + '/park/tileset.json?v=v1', GROUND_STRUCTURES_ROOT + '/plaza/tileset.json?v=v2',
    GROUND_TREES_ROOT + '/park/tileset.json?v=v1',
  ]);
  scene.camera.positionWC = 3540;
  await step(1500);
  assert.equal(calls.length, 3, 'no flicker at the middle of two overlapping tree surveys');
  scene.camera.positionWC = 4000;
  await step(2000);
  assert.equal(active.size, 3);
  assert.equal(calls.at(-1), GROUND_TREES_ROOT + '/plaza/tileset.json?v=v2');
  enabled = false;
  await step(2300);
  assert.equal(active.size, 0);
  enabled = true;
  scene.camera.positionWC = 14000;
  await step(2600);
  assert.equal(active.size, 0);
  scene.camera.positionWC = 3000;
  await step(3000);
  layer.destroy();
  assert.equal(active.size, 0);
});

test('a single surveyed landmark loads at its own transform before the camera faces it', async () => {
  const path = 'models/visual_assets/environment/ground_structures/olympic_park';
  const tiles = json(path + '/tileset.json');
  const input = {place: 'olympic_park', url: GROUND_STRUCTURES_ROOT + '/olympic_park/tileset.json?v=f5'};
  const C = {Model: {fromGltfAsync: async options => ({options})}, Matrix4: {fromArray: a => a}, Axis: {X: 0, Y: 1}};
  const added = [];
  const viewer = {scene: {primitives: {add: object => added.push(object)}, requestRender() {}}};
  const model = await addGroundStructure(C, viewer, input, {fetch: answers({[input.url]: tiles})});
  assert.equal(model.options.url, GROUND_STRUCTURES_ROOT + '/olympic_park/structures.glb?v=f5');
  assert.equal(model.options.modelMatrix, tiles.root.transform);
  assert.equal(model.options.forwardAxis, C.Axis.X);
  assert.equal(model.options.upAxis, C.Axis.Y);
  assert.equal(model.options.allowPicking, false);
  assert.deepEqual(added, [model]);
});

test('a late structure cannot reappear after switching out of a place', async () => {
  let resolve, count = 0;
  const C = {Resource: class {}, Cartesian3: {fromDegrees() {return 1;}, distance() {return 10;}},
    Cesium3DTileset: {fromUrl: () => new Promise(done => {resolve = done;})}};
  const scene = {camera: {positionWC: 1}, requestRender() {},
    primitives: {add() {count++;}, remove() {count--;}}};
  const layer = new GroundPlaces(C, {scene}, {trees: false, index: async () => ({park: {version: '1', center: [1, 2]}})});
  await new Promise(done => setImmediate(done));
  layer.update(500);
  layer.destroy();
  resolve({});
  await new Promise(done => setImmediate(done));
  assert.equal(count, 0);
});

test('the World Peace Gate is an embedded, correctly oriented and scaled landmark', () => {
  const root = 'models/visual_assets/environment/ground_structures';
  const index = json(root + '/index.json').places;
  for (const [name, {center, version}] of Object.entries(index)) {
    const spec = json(root + '/' + name + '/structures.json');
    assert.equal(version, spec.version);
    assert.ok(center[0] > 126 && center[0] < 128 && center[1] > 37 && center[1] < 38);
    const tile = json(root + '/' + name + '/tileset.json').root;
    const url = new URL('../../../' + root + '/' + name + '/' + tile.content.uri, import.meta.url);
    const data = readFileSync(url);
    assert.equal(data.readUInt32LE(8), data.length);
    const doc = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString('utf8'));
    assert.ok(doc.meshes.length && doc.meshes.every(m => m.primitives.length));
    if (name !== 'olympic_park') continue;
    assert.equal(spec.items[0].name, '세계평화의 문');
    assert.ok(doc.images.length > 0 && doc.images.every(i => i.bufferView !== undefined && !i.uri));
    const attributes = doc.meshes[0].primitives.map(p => doc.accessors[p.attributes.POSITION]);
    assert.deepEqual([0,1,2].map(i => Math.max(...attributes.map(a => a.max[i]))), [31,24,18.5]);
    assert.equal(Math.min(...attributes.map(a => a.min[0])), -31);
    assert.equal(tile.transform.length, 16);
    const [lon, lat] = index[name].center.map(x => x * Math.PI / 180);
    const east = [-Math.sin(lon), Math.cos(lon), 0];
    const north = [-Math.cos(lon)*Math.sin(lat), -Math.sin(lon)*Math.sin(lat), Math.cos(lat)];
    const dot = (a,b) => a.reduce((s,x,i) => s + x*b[i], 0);
    assert.ok(Math.abs(dot(east, tile.transform.slice(4)) - Math.cos(Math.PI / 9)) < 1e-6);
    assert.ok(Math.abs(dot(north, tile.transform.slice(4)) - Math.sin(Math.PI / 9)) < 1e-6);
    assert.ok(Math.abs(dot(east, tile.transform.slice(12)) + 90.7) < .01);
  }
});

test('street furniture follows the nearest district, render mode, handset limits and viewer lifetime', async () => {
  const attached = new Set(), loads = [];
  let enabled = true, detailed = false;
  const C = {
    Resource: class {constructor({url}) {this.url = url;}},
    ShadowMode: {DISABLED: 0},
    Cartesian3: {
      fromDegrees: (lon, lat) => ({x: (lon - 127) * 88000, y: (lat - 37.5) * 111000, z: 0}),
      distance: (a,b) => Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z),
    },
    Cesium3DTileset: {fromUrl: async ({url}, options) => {
      loads.push(url);
      return {url, ...options};
    }},
  };
  const camera = {positionCartographic: {longitude: 127*Math.PI/180, latitude: 37.5*Math.PI/180, height: 140}};
  const scene = {camera, requestRender() {}, primitives: {add(t) {attached.add(t);}, remove(t) {attached.delete(t);}}};
  const reads = [];
  const layer = new GroundPlaces(C, {scene}, {trees: false, enabled: () => enabled, streets: () => detailed,
    index: async root => {
      if (!root.includes('/road_')) return {};
      reads.push(root);
      const two = root.endsWith('curbs') ? {vp002: {center: [127.012,37.5], version: 'rev2'}} : {};
      return {vp001: {center: [127,37.5], version: 'rev1', replaces_deck: true, traffic:[{way:5}]}, ...two};
    }});
  let t = performance.now();
  const step = async (x, z=140) => {
    camera.positionWC = {x, y: 0, z};
    camera.positionCartographic.height = z;
    layer.update(t += 500);
    await new Promise(resolve => setImmediate(resolve));
  };
  await step(0);
  assert.equal(reads.length, 0, 'no street requests in classic mode or on mismatched terrain');
  detailed = true;
  await step(0); await step(0);
  assert.equal(reads.length, 4);
  assert.equal(attached.size, 4);
  assert.equal(layer.readyDeck, null, 'a tileset document is not a rendered bridge');
  const deck = [...attached].find(t => t.url.includes('road_bridges'));
  for (const tiles of attached) tiles.root = {contentReady: tiles !== deck};
  assert.equal(layer.readyDeck, null, 'kerbs and other structures cannot hide photo decks');
  deck.root.contentReady = true;
  assert.equal(layer.readyDeck, 'vp001');
  assert.deepEqual(layer.readyBridge.traffic,[{way:5}]);
  deck.show = false;
  assert.equal(layer.readyDeck, null);
  deck.show = true;
  for (const tiles of attached) {
    assert.equal(tiles.maximumScreenSpaceError, 7);
    assert.equal(tiles.allowPicking, false);
    assert.equal(tiles.enableCollision, false);
    assert.equal(tiles.preloadFlightDestinations, false);
    assert.equal(tiles.shadows, 0);
    assert.equal(tiles.cacheBytes + tiles.maximumCacheOverflowBytes, 5*1024*1024);
    assert.equal(tiles.customShader, undefined);
  }
  await step(560);
  assert.equal(loads.length, 4, 'no thrashing where coverage overlaps');
  await step(730);
  assert.equal(loads.length, 5);
  assert.ok(loads.at(-1).endsWith('/vp002/tileset.json?v=rev2'));
  await step(0, 360);
  assert.equal(attached.size, 1);
  assert.ok([...attached][0].url.includes('road_bridges'));
  layer.setDetail(16);
  await step(0, 360);
  assert.equal(attached.size, 4);
  assert.ok([...attached].every(t => t.maximumScreenSpaceError === 4));
  await step(0, 1400);
  assert.equal(attached.size, 0);
  assert.equal(layer.readyDeck, null, 'recover the original as the district unloads');
  await step(0);
  enabled = false;
  await step(0);
  assert.equal(attached.size, 0);
  enabled = true;
  await step(0);
  layer.destroy();
  assert.equal(attached.size, 0);
});
