// What the operator's picture (urban_flight.js operatorScene, the reconstruction the photoreal student paints) costs
// the page's thread, 2026-12-13. The campus scene keeps every road user it has drawn, hidden while the picture being
// drawn has it not; 28 s into the lakeside flight with the photograph on, 147 hidden figures held 9,777 of the
// scene's 12,876 objects, and every picture brought all of them up to date (2.6 to 7.1 ms). Now only what is shown
// is, and the line of sight to the aircraft is tested triangle by triangle only where it can meet a building before
// the aircraft. In the running page the pictures came out the same to the byte, with the world moved elsewhere in
// between (data/workspace/logs/runs/20261212-weekend/tools/operator_probe.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';

const repo = new URL('../../../../', import.meta.url);
const folder = 'user_application/web/domains/drone/reality_view/';
const read = name => readFileSync(new URL(folder + name, repo), 'utf8').replaceAll('\r\n', '\n');
const hooks = registerHooks({resolve(id, context, next) {
  const three = new URL('project_support/environment/visual_assets/node_modules/three/', repo);
  if (id === 'three') return next(new URL('build/three.module.js', three).href, context);
  if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), three).href, context);
  if (id.startsWith('/visualization/')) return next(new URL('digital_twin/visualization/web/' + id.slice(15), repo).href, context);
  if (id.startsWith('/communication/')) return next(new URL('communication/browser/' + id.slice(15), repo).href, context);
  return next(id, context);
}});
const {UrbanFlight, shownMatrices} = await import(new URL(folder + 'urban_flight.js', repo).href);
const T = await import('three');
hooks.deregister();

const at = object => new T.Vector3().setFromMatrixPosition(object.matrixWorld).toArray().map(v => Math.round(v * 1e6) / 1e6);

test('the scene brings up to date only what is shown, and what is shown again whole', () => {
  const scene = new T.Scene();
  const shown = new T.Group(), part = new T.Object3D(), hidden = new T.Group(), bone = new T.Object3D();
  shown.position.set(1, 2, 3); part.position.x = 1; shown.add(part); scene.add(shown);
  hidden.visible = false; hidden.add(bone); scene.add(hidden);
  scene.updateMatrixWorld = shownMatrices;
  hidden.position.set(5, 0, 0);
  scene.updateMatrixWorld();
  assert.deepEqual(at(part), [2, 2, 3], 'what is shown, as three.js has it');
  assert.deepEqual([at(hidden), at(bone)], [[0, 0, 0], [0, 0, 0]], 'a hidden figure is left as it was');
  hidden.position.set(7, 0, 0); bone.position.set(0, 1, 0); hidden.visible = true;
  scene.updateMatrixWorld();
  assert.deepEqual(at(bone), [7, 1, 0], 'shown again, it is brought up to date with all its parts');
  // A part hidden deeper down is brought up to date as before: only the scene's own children are passed over.
  const inner = new T.Object3D(); inner.visible = false; inner.position.z = 2; part.add(inner);
  scene.updateMatrixWorld();
  assert.deepEqual(at(inner), [2, 2, 5]);
  // Everything shown stands where three.js's own update puts it.
  const twin = scene.clone(true);
  T.Object3D.prototype.updateMatrixWorld.call(twin);
  const mine = [], theirs = [];
  scene.traverseVisible(o => mine.push(o.matrixWorld.toArray())); twin.traverseVisible(o => theirs.push(o.matrixWorld.toArray()));
  assert.deepEqual(mine, theirs);
  const source = read('urban_flight.js');
  assert.match(source, /\n    world\.scene\.updateMatrixWorld=shownMatrices;\n  \}/, 'for the cameras, the flight picture and the operator\'s alike');
  assert.match(source, /world\.scene\.updateMatrixWorld\(\);view\.updateMatrixWorld\(\);/, 'the operator\'s picture brings the scene up to date before drawing it');
});

test('the buildings in the way of the line of sight are the same as when every box was tested', () => {
  // A tile of building blocks round the eye and the aircraft, some before it on the line of sight, some beyond it,
  // one round the eye; from many places, the answer is the one of testing every block's triangles.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tile = new T.Group();
  for (let i = 0; i < 160; i++) {
    const block = new T.Mesh(new T.BoxGeometry(2 + 10 * random(), 4 + 30 * random(), 2 + 10 * random()), new T.MeshBasicMaterial());
    block.position.set(120 * random() - 60, 10 * random(), 120 * random() - 60);
    block.rotation.y = 3 * random();
    tile.add(block);
  }
  const flight = Object.assign(Object.create(UrbanFlight.prototype), {world: {photos: {loaded: new Map([['/tiles/3d/a.glb', tile]])}},
    sight: new T.Raycaster(), buildingParts: new WeakMap(), sightEntry: new T.Vector3()});
  tile.updateMatrixWorld(true);
  const every = (eye, point) => {
    const ray = new T.Raycaster(), found = new Set(), reach = eye.distanceTo(point);
    if (!(reach > 1)) return found;
    ray.set(eye, point.clone().sub(eye).divideScalar(reach)); ray.near = .2; ray.far = reach - .5;
    for (const mesh of tile.children) if (ray.intersectObject(mesh, false).length) found.add(mesh);
    return found;
  };
  let seen = 0;
  for (let i = 0; i < 300; i++) {
    const eye = new T.Vector3(140 * random() - 70, 2 + 40 * random(), 140 * random() - 70);
    const craft = new T.Vector3(100 * random() - 50, 3 + 20 * random(), 100 * random() - 50);
    const found = flight.buildingsInTheWay(eye, [craft]), truth = every(eye, craft);
    assert.deepEqual([...found].map(m => m.id).sort(), [...truth].map(m => m.id).sort(), `from ${eye.toArray()} to ${craft.toArray()}`);
    seen += found.size;
  }
  assert.ok(seen > 30, `the blocks stood in the way often enough to tell (${seen})`);
  const inside = tile.children[0], eye = new T.Box3().setFromObject(inside).getCenter(new T.Vector3());
  const craft = eye.clone().add(new T.Vector3(0, 0, 80));
  assert.deepEqual([...flight.buildingsInTheWay(eye, [craft])].map(m => m.id).sort(), [...every(eye, craft)].map(m => m.id).sort(),
    'from inside a block');
});
