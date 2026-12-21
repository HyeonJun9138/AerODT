// What the reality view spends on drawing (ADR 20261212_reality_view_first_picture_and_water_probe): windows are drawn
// as tinted glass rather than through three's transmission, thin transparent glass in one pass, the lake's probe holds
// only what stands, the flight view builds its first picture's programs before the scene opens, and the map builds a
// model's programs before it draws it.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import test from 'node:test';

const repo = new URL('../../../../', import.meta.url);
const three = new URL('project_support/environment/visual_assets/node_modules/three/', repo);

async function load(file) {
  const hooks = registerHooks({resolve(id, context, next) {
    if (id === 'three') return next(new URL('build/three.module.js', three).href, context);
    if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), three).href, context);
    return next(id, context);
  }});
  try {return await import(new URL('digital_twin/visualization/web/' + file, repo).href);}
  finally {hooks.deregister();}
}

test('windows and lamp lenses lose their transmission once, and clear windows are darkened like the road seen through them', async () => {
  const T = await import(new URL('build/three.module.js', three).href);
  const {opaqueGlass} = await load('campus_optical_scene.js');
  const glass = new T.MeshPhysicalMaterial({name: 'glass', color: 0xa2aaaa, transmission: 1, roughness: 0});
  const palette = new T.MeshPhysicalMaterial({name: 'PaletteMaterial002', color: 0xffffff, transmission: 1, roughness: 1, metalness: 1});
  const lens = new T.MeshPhysicalMaterial({name: 'lens_red', color: 0xed3f38, transmission: 1, roughness: .02});
  const paint = new T.MeshStandardMaterial({name: 'paint', color: 0x902f2c});
  const car = new T.Group().add(new T.Mesh(new T.BoxGeometry(), glass), new T.Mesh(new T.BoxGeometry(), [lens, paint]));
  const bus = new T.Mesh(new T.BoxGeometry(), palette);
  // The same glass reached twice (a template and its clone share materials) is finished once.
  assert.equal(opaqueGlass(car, new Map([['bus', bus], ['again', car]]), [null, undefined], null), 3);
  for (const material of [glass, palette, lens]) assert.equal(material.transmission, 0, material.name);
  // As dark as the old glass looked in the lens pictures (bus and van about RGB 33/37/46, parked cars 44/48/52).
  assert.ok(Math.abs(glass.color.r - .2 * new T.Color(0xa2aaaa).r) < 1e-6, 'a window is darkened, not whitened');
  assert.deepEqual([glass.metalness, glass.roughness], [.1, .3], 'the sky still shows in it');
  assert.ok(Math.abs(palette.color.r - .16) < 1e-6, 'the bus and van windows, darker still');
  assert.deepEqual([palette.metalness, palette.roughness], [.1, .3]);
  assert.equal(lens.roughness, .2);
  assert.ok(lens.color.equals(new T.Color(0xed3f38)), 'a lamp keeps its colour');
  assert.ok(paint.color.equals(new T.Color(0x902f2c)) && !paint.transmission, 'paint is not glass');
});

test('thin transparent double-sided glass is drawn in one pass, so three does not mark it changed at every draw', async () => {
  const T = await import(new URL('build/three.module.js', three).href);
  const {singlePassGlass} = await load('campus_optical_scene.js');
  const globe = new T.MeshStandardMaterial({name: 'street_lamp_01_glass', transparent: true, opacity: .5, side: T.DoubleSide});
  const water = new T.MeshBasicMaterial({transparent: true, side: T.DoubleSide, forceSinglePass: true});
  const decal = new T.MeshBasicMaterial({transparent: true});
  const wall = new T.MeshStandardMaterial({side: T.DoubleSide});
  const lamps = new T.Group().add(...[globe, globe, water, decal, wall].map(m => new T.Mesh(new T.BoxGeometry(), m)));
  assert.equal(singlePassGlass(lamps, [lamps]), 1);
  assert.equal(globe.forceSinglePass, true);
  assert.deepEqual([decal.forceSinglePass, wall.forceSinglePass], [false, false], 'one-sided or opaque materials are left alone');
});

test('the scene finishes its glass when it opens unless the page asks for the old glass', () => {
  const scene = readFileSync(new URL('digital_twin/visualization/web/campus_optical_scene.js', repo), 'utf8');
  assert.match(scene, /if\(new URLSearchParams\(globalThis\.location\?\.search\?\?''\)\.get\('glass'\)!=='transmission'\)\{\s*world\.glassFinished=opaqueGlass\(car\.scene,lamp\.scene,distantLamp,traffic,parkingModels,world\.airframes,world\.gull,world\.children,world\.parking\?\.group\);/);
  assert.match(scene, /world\.singlePassGlass=singlePassGlass\(world\.scene,/, 'the lamp globes are drawn in one pass with either glass');
  const capture = readFileSync(new URL('ai_eng/drone_urban/wide_traffic_capture.py', repo), 'utf8');
  assert.match(capture, /parser\.add_argument\("--glass",choices=\["transmission"\]/, 'renders for a detector can still be made with the old glass');
});

test('the lake probe is drawn without road users and parked cars, which are shown again afterwards', async () => {
  const {CampusWater} = await load('campus_water.js');
  const car = {visible: true}, parked = {visible: true}, away = {visible: false}, drawn = [];
  const water = Object.assign(Object.create(CampusWater.prototype), {
    material: {uniforms: {simTime: {value: 0}, surroundings: {value: null}, hasProbe: {value: false}}},
    group: {children: [{}], visible: true}, probes: new Map(), center: {x: 0, z: 0},
    leaveOut: () => [car, parked, away],
    drawFace(renderer, scene, probe, face) {drawn.push([face, car.visible, parked.visible, this.group.visible]);},
  });
  const renderer = {autoClear: false};
  water.prepare(renderer, {}, 0, 0, 1);
  assert.deepEqual(drawn.map(row => row[0]), [0, 1, 2, 3, 4, 5], 'the first probe is drawn whole');
  assert.ok(drawn.every(([, a, b, lake]) => !a && !b && !lake), 'nothing that moves, and not the lake itself, is in the probe');
  assert.deepEqual([car.visible, parked.visible, away.visible, water.group.visible, renderer.autoClear], [true, true, false, true, false]);
  assert.equal(water.material.uniforms.hasProbe.value, true);
  // 40 m on, the next probe is drawn one face a call, with the same leaving out.
  drawn.length = 0;
  water.prepare(renderer, {}, 40, 0, 2);
  assert.deepEqual(drawn.map(row => row.slice(0, 3)), [[0, false, false]]);
  assert.ok(car.visible && parked.visible);
});

test('the flight view builds its first picture before the scene opens', () => {
  const flight = readFileSync(new URL('user_application/web/domains/drone/reality_view/urban_flight.js', repo), 'utf8').replaceAll('\r\n', '\n');
  assert.match(flight, /const flight=new UrbanFlight\(host,model,world,aircraft,campus\?\.course,text\);\n\s*await flight\.prepareFirstPicture\(\)\.catch\(\(\)=>\{\}\);\n\s*return flight;/);
  // As the first picture draws: the campus scene with the sun's shadows, the parked cars in, to the screen and to a target.
  assert.match(flight, /if\(this\.world\.hasCameraShadow\)\{shadows\.enabled=true;shadows\.type=T\.PCFShadowMap;\}/);
  assert.match(flight, /if\(this\.world\.drawEverything\)this\.world\.drawEverything\(\{north_m:0,east_m:0,altitude_m:0,time_s:0\},compile\);/);
  assert.match(flight, /while\(!built\(\)&&!this\.disposed&&win\.performance\.now\(\)-began<8000\)await pause\(15\);/);
  assert.match(flight, /renderer\.initTexture\(picture\);\n\s*await pause\(0\);/, 'pictures go up one at a time');
});

test('the map builds a model\'s programs, alone and as a batch, before it is drawn', async () => {
  const T = await import(new URL('build/three.module.js', three).href);
  const {DroneStreetScene} = await load('drone_street_scene.js');
  const calls = [];
  const map = {renderer: {compileAsync: async (object, camera, scene) => {calls.push(object);}}, camera: {}, scene: {}, dead: false};
  const model = new T.Group().add(new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial()),
    new T.Group().add(new T.Mesh(new T.SphereGeometry(), new T.MeshBasicMaterial())));
  model.updateMatrixWorld(true);
  map.fadingCopy = DroneStreetScene.prototype.fadingCopy;
  await DroneStreetScene.prototype.prepareModel.call(map, model);
  assert.equal(calls.length, 3);
  assert.equal(calls[0], model, 'as one item');
  assert.equal(calls[1].children.length, 2, 'and every part again as StreetMeshBatches draws two or more of a kind');
  assert.ok(calls[1].children.every(part => part.isInstancedMesh));
  // 2026-12-13: and as an item draws it while it comes in or goes out (fadeItem), with see-through copies of its
  // materials that the map keeps: linked in the draw that first needed them, those programs held the campus loop's
  // map for 0.1 to 0.2 s at the first car and the first bus, and were made again for every bird once the last had gone.
  const fading = [], own = [];
  calls[2].traverse(part => { if (part.material) fading.push(part.material); });
  model.traverse(part => { if (part.material) own.push(part.material); });
  assert.equal(fading.length, 2);
  assert.ok(fading.every((material, i) => material !== own[i] && material.type === own[i].type && material.transparent && !material.depthWrite),
    'the same materials, see-through');
  assert.deepEqual([...map.fadingCopies.keys()], own, 'one copy of each material');
  assert.deepEqual([...map.fadingCopies.values()], fading, 'kept, so three keeps their programs');
  await DroneStreetScene.prototype.prepareModel.call(map, model);
  assert.equal(map.fadingCopies.size, 2, 'the same copies the next time');
  const source = readFileSync(new URL('digital_twin/visualization/web/drone_street_scene.js', repo), 'utf8');
  assert.match(source, /await this\.prepareModel\(model\)\.catch\(\(\)=>\{\}\);\n\s*if\(this\.dead\)\{free\(scene\);return;\}\n\s*this\.assets\.set\(label,\{model,size,parts\}\);/,
    'the model is handed to the map only when its programs are built');
});

test('the road users a flight meets are made ready when the scene opens, in both of the flight picture\'s lights', () => {
  // 2026-12-12: made ready at the flight's first report, 109 programs were still being built when the next frame
  // drew them: the page stood 2.2 s after 비행 시작 and the first picture came 4.3 s after the press (now 1.9 s).
  const flight = readFileSync(new URL('user_application/web/domains/drone/reality_view/urban_flight.js', repo), 'utf8').replaceAll('\r\n', '\n');
  assert.match(flight, /win\.setTimeout\(\(\)=>\{if\(!this\.disposed\)this\.warmUp\(\{north_m:0,east_m:0,altitude_m:0,heading_deg:0,pitch_deg:0,roll_deg:0,time_s:0\}\);\},1500\);\n  \}/,
    'at the launch point, 1.5 s after the scene opens (not before 비행 시작 can be pressed)');
  assert.match(flight, /if\(this\.world\.hasCameraShadow&&\(!observer\|\|!this\.world\.lakeside\)\)ready\.push\(this\.buildPrograms\(this\.world\.scene,this\.sensor\.renderer,true\)\);/,
    'with the sun\'s shadows too where the flight picture shares the cameras\' renderer, and away from the lakeside, where the cameras draw them');
  // Away from the lakeside a building or ground tile that comes in is made ready for the cameras' shadowed drawing too
  // (a campus loop flight built 90 programs again at its start, 2026-12-12).
  assert.match(flight, /const shadowedCameras=Boolean\(this\.world\.hasCameraShadow\)&&!this\.world\.lakeside;\n    const renderers=\[\[this\.sensor\.renderer,false\],\.\.\.\(shadowedCameras\?\[\[this\.sensor\.renderer,true\]\]:\[\]\),/);
  const map = readFileSync(new URL('digital_twin/visualization/web/drone_street_scene.js', repo), 'utf8');
  assert.match(map, /await this\.renderer\.compileAsync\(scene,this\.camera,this\.scene\)\.catch\(\(\)=>\{\}\);\n    if\(this\.dead\)\{free\(scene\);return;\}\n    this\.egoSize=/,
    'the map\'s aircraft is built before it is shown');
});
