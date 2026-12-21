// The campus scene draws a road user it has not seen before with a model of the same look that no picture has drawn
// for a while, instead of a model made anew; and a track the reconstruction now takes for another kind is drawn as
// that kind (2026-12-13). Made anew, the models only gathered (28 s into the lakeside flight with the photograph on,
// 328 of them, 282 hidden), and 3 to 6 of the reconstruction's 75 to 80 road users were drawn as what they were first
// taken for (a van as a car, a bicycle as a scooter). In the running page the pictures with models used again are
// the same, to the byte, as those with models made anew, once every material's program is chosen again for each
// picture (data/workspace/logs/runs/20261212-weekend/tools/actor_probe.py --reselect). Without that they differed
// in at most 0.1% of their bytes: three goes on with the program a material last chose when the sun's shadows are
// only turned off or on, so what was drawn before tells (followShadows, the last test here).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';

const repo = new URL('../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, repo), 'utf8').replaceAll('\r\n', '\n');
const three = new URL('project_support/environment/visual_assets/node_modules/three/', repo);
const hooks = registerHooks({resolve(id, context, next) {
  if (id === 'three') return next(new URL('build/three.module.js', three).href, context);
  if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), three).href, context);
  return next(id, context);
}});
const T = await import('three');
const {CampusOpticalScene} = await import(new URL('digital_twin/visualization/web/campus_optical_scene.js', repo).href);
hooks.deregister();

// A scene of the fields the choice of model reads, whose models are plain groups made on demand.
function scene() {
  const world = Object.assign(Object.create(CampusOpticalScene.prototype), {actors: new Map(), people: [0, 1, 2], children: [0, 1, 2],
    traffic: new Map([['bus', 0], ['van', 0], ['bicycle', 0], ['dog', 0]]), lakeside: true, actorFrame: 0, made: 0});
  world.makeActor = function(sample) {
    this.made++;
    const actor = {node: new T.Group(), id: sample.id, look: this.actorLook(sample), kind: sample.kind, species: sample.species,
      marker: sample.marker_id};
    this.actors.set(sample.id, actor);
    return actor;
  };
  return world;
}
// A name not taken whose look is the given sample's (the look follows the name, as makeActor makes it).
function alike(world, sample, mark) {
  for (let n = 0; ; n++) {
    const id = sample.id + mark + n;
    if (!world.actors.has(id) && world.actorLook({...sample, id}) === world.actorLook(sample)) return {...sample, id};
  }
}

test('the look of a model follows what makeActor takes from the name and the kind', () => {
  const world = scene();
  const looks = new Set(), cars = new Set();
  for (let i = 0; i < 200; i++) {
    looks.add(world.actorLook({id: 'p' + i, kind: 'person'}));
    cars.add(world.actorLook({id: 'c' + i, kind: 'car'}));
  }
  assert.deepEqual([...looks].sort(), ['person/0', 'person/1', 'person/2'], 'a walker is one of the three figures');
  assert.equal(cars.size, 32, 'a car is one of four bodies in one of eight colours');
  assert.equal(world.actorLook({id: 'b', kind: 'bus'}), world.actorLook({id: 'other bus', kind: 'bus'}), 'every bus alike');
  assert.notEqual(world.actorLook({id: 'd', kind: 'drone', marker_id: 1}), world.actorLook({id: 'd', kind: 'drone', marker_id: 2}));
  assert.equal(world.actorLook({id: 'g', kind: 'bird', species: 'gull'}), 'gull');
  assert.equal(world.actorLook({id: 'x', kind: 'tram'}), null, 'a kind it does not make');
  const source = read('digital_twin/visualization/web/campus_optical_scene.js');
  assert.match(source, /const actor=this\.actorFor\(sample\),\{node,advance\}=actor;/);
});

test('a road user not seen before is drawn with a model of its look that has not been drawn for a while', () => {
  const world = scene(), car = {id: 'car-7', kind: 'car'};
  const first = world.actorFor(car);
  first.frame = world.actorFrame = 1;
  assert.equal(world.made, 1);
  const soon = alike(world, car, '~a');
  world.actorFrame = 30;
  const second = world.actorFor(soon);
  assert.notEqual(second, first, 'one drawn a moment ago stays its own (the cameras and the reconstruction take turns)');
  second.frame = 30;
  world.actorFrame = 200;
  const later = alike(world, car, '~b'), other = world.actorFor({...later});
  assert.equal(other, first, 'one not drawn for a while is drawn again under the new name');
  assert.equal(world.actors.get(later.id), first);
  assert.ok(!world.actors.has(car.id), 'and no longer under its old one');
  assert.equal(world.made, 2);
  const bus = world.actorFor({id: 'bus-1', kind: 'bus'});
  assert.notEqual(bus, second, 'only a model of the same look');
});

test('with shadows=consistent every material chooses its program again when the cameras\' pictures change kind', () => {
  // 2026-12-13: three does not choose a program again when a renderer's shadow map is only turned off or on; in a
  // live lakeside flight 245 to 263 of some 640 materials shown went on reading the sun's shadow map, and the same
  // state came out a little differently by what had been drawn before it. With every program chosen again for each
  // picture, pictures drawn with reused models, new models or copied materials were the same to the byte
  // (tools/state_probe.py, actor_probe.py --reselect).
  const world = Object.assign(Object.create(CampusOpticalScene.prototype), {scene: new T.Scene()});
  const wall = new T.MeshStandardMaterial(), paint = new T.MeshStandardMaterial(), hidden = new T.Mesh(new T.BoxGeometry(), paint);
  hidden.visible = false;
  world.scene.add(new T.Mesh(new T.BoxGeometry(), wall), new T.Group().add(hidden));
  const cameras = {}, other = {}, versions = () => [wall.version, paint.version];
  world.liveCameraRenderer = cameras;
  world.followShadows(cameras);
  assert.deepEqual([world.programShadows, versions()], [false, [1, 1]], 'the live cameras draw without the sun\'s shadows: all choose again, the hidden too');
  world.followShadows(cameras);
  assert.deepEqual(versions(), [1, 1], 'and not again while they go on so');
  world.liveCameraRenderer = null; world.liveObserverRenderer = other;
  world.followShadows(other);
  assert.deepEqual([world.programShadows, versions()], [false, [1, 1]], 'the flight picture and the operator\'s picture follow the cameras');
  world.liveObserverRenderer = null;
  world.followShadows(cameras);
  assert.deepEqual([world.programShadows, versions()], [true, [2, 2]], 'pictures with the sun\'s shadows again (low over the ground): all choose again');
  const source = read('digital_twin/visualization/web/campus_optical_scene.js');
  assert.match(source, /this\.consistentShadows=new URLSearchParams\(globalThis\.location\?\.search\?\?''\)\.get\('shadows'\)==='consistent';/,
    'only where the page\'s address asks for it: what the detector is shown changes, and that is not scored yet');
  assert.match(source, /if\(this\.consistentShadows&&!target&&!this\.warming\)this\.followShadows\(renderer\);/,
    'for pictures on the screen, not for the lake\'s probe, the far backdrop or the warm-up');
});

test('a track taken for another kind is drawn as that kind, and its earlier model waits for one of its look', () => {
  const world = scene();
  const first = world.actorFor({id: 'seen-31', kind: 'car'});
  first.frame = world.actorFrame = 1;
  const again = world.actorFor({id: 'seen-31', kind: 'car'});
  assert.equal(again, first, 'the same kind keeps its model');
  const now = world.actorFor({id: 'seen-31', kind: 'van'});
  assert.notEqual(now, first);
  assert.equal(now.look, world.actorLook({id: 'seen-31', kind: 'van'}));
  assert.equal(world.actors.get('seen-31'), now);
  assert.ok([...world.actors.values()].includes(first), 'kept, under a name no sample has');
  world.actorFrame = 500;
  const later = alike(world, {id: 'seen-31', kind: 'car'}, '~c');
  assert.equal(world.actorFor(later), first, 'and drawn again for a car of its look');
});
