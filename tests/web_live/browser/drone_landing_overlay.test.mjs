import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {FakeElement} from './fake_dom.mjs';

const bundle = new URL('../../../data/workspace/environment/visual_assets/node_modules/three/', import.meta.url);
const three = new URL('build/three.module.js', bundle);
const resolver = registerHooks({resolve(id, context, next) {
  if (id === 'three') return next(three.href, context);
  if (id.startsWith('three/addons/')) return next(new URL(id.replace('three/addons/', 'examples/jsm/'), bundle).href, context);
  return next(id, context);
}});
const [T, {LandingOverlay}] = await Promise.all([
  import(three.href),
  import('../../../solutions/aam/flight_simulation/ui/reality_view/landing_overlay.js'),
]);
resolver.deregister();

const ready = {
  phase: 'ready', armed: false, stale: false,
  pose: {north_m: 0, east_m: 0, height_m: 4, heading_deg: 90},
  target: {source: 'H', north_m: -2, east_m: 3},
  threats: [],
};

function overlayFixture(callbacks = {}) {
  const painted = [];
  const host = new FakeElement('section');
  host.ownerDocument = {
    defaultView: {getComputedStyle() {return {getPropertyValue() {return '#75bde7';}};}},
    createElement(tag) {
      const node = new FakeElement(tag);
      if (tag === 'canvas') {
        node.getContext = () => ({drawImage: image => painted.push(image), clearRect: () => {painted.length = 0;}});
        node.getBoundingClientRect = () => ({left: 18, top: 86, width: 144, height: 144});
      }
      return node;
    },
  };
  const overlay = new LandingOverlay(host, (_ko, en) => en, callbacks);
  return {overlay, host, painted};
}

function photo() {
  return {width: 600, height: 600, closed: false, close() {this.closed = true;}};
}

test('point selection uses the photo pixels and sequence still on screen after a late frame', () => {
  const picks = [];
  const {overlay, host, painted} = overlayFixture({onSelectPoint: value => picks.push(value)});
  const newer = photo();
  const late = photo();
  overlay.present(ready);
  overlay.photo(newer, 384);
  overlay.photo(late, 383);
  const image = host.querySelector('.street-landing-image');
  image.onclick({clientX: 54, clientY: 194, detail: 1});
  assert.deepEqual(picks, [{u: .25, v: .75, sequence: 384}]);
  assert.deepEqual(painted, [newer]);
  assert.equal(newer.closed, true);
  assert.equal(late.closed, true);
  overlay.clear();
  image.onclick({clientX: 54, clientY: 194, detail: 1});
  assert.equal(picks.length, 1);
  assert.deepEqual(painted, []);
});

test('marker selection and keyboard photo selection leave arming to the explicit button', () => {
  const commands = [];
  const {overlay, host} = overlayFixture({
    onSelectPoint: point => commands.push(point), onSelectMarker: source => commands.push(source),
    onArm: armed => commands.push(armed),
  });
  overlay.present({...ready, selection: 'AUTO'});
  overlay.photo(photo(), 4);
  const choices = host.querySelector('.street-landing-markers');
  assert.equal(choices.children[2].getAttribute('aria-pressed'), 'true');
  choices.children[1].click();
  const image = host.querySelector('.street-landing-image');
  image.onkeydown({key: 'ArrowRight', preventDefault() {}});
  image.onclick({detail: 0});
  assert.deepEqual(commands, ['V', {u: .55, v: .5, sequence: 4}]);
  host.querySelector('.street-landing-arm').click();
  assert.deepEqual(commands, ['V', {u: .55, v: .5, sequence: 4}, true]);
});

test('an armed pilot can cancel with stale observations while target selection and old warnings are inactive', () => {
  const commands = [];
  const {overlay, host} = overlayFixture({onArm: armed => commands.push(armed)});
  overlay.photo(photo(), 3);
  overlay.present({...ready, phase: 'holding', hold: true, stale: true, armed: true,
    threats: [{id: 1, kind: 'person', severity: 'warning', relative_deg: 15}]});
  const arm = host.querySelector('.street-landing-arm');
  assert.equal(arm.textContent, 'Cancel auto land');
  assert.equal(arm.disabled, false);
  assert.equal(host.querySelector('.street-landing-image').disabled, true);
  assert.equal(host.querySelector('.street-landing-hazard').hidden, true);
  assert.equal(host.querySelector('.street-landing-edge').hidden, true);
  arm.click();
  assert.deepEqual(commands, [false]);
});

test('the warning follows the camera-projected side and target and forecasts preserve launch-local coordinates', () => {
  const {overlay, host} = overlayFixture();
  const layer = new T.Group();
  layer.position.set(8, 0, -13);
  const camera = new T.OrthographicCamera(-12, 12, 12, -12, .1, 100);
  camera.up.set(0, 0, -1);
  camera.position.set(8, 30, -13);
  camera.lookAt(8, 0, -13);
  const scene = {layer, camera};
  const threats = [
    {id: 'p', kind: 'person', severity: 'warning', relative_deg: 90, path: [[-4, 1, .1], [-1, 1, .2]], eta_s: 2},
    {id: 'b', kind: 'bird', severity: 'caution', relative_deg: -90, path: [[4, 9, .1], [1, 7, .2]], eta_s: 3},
  ];
  overlay.present({...ready, threats}, scene);
  const [warning, caution] = host.querySelectorAll('.street-landing-edge');
  assert.equal(warning.style.getPropertyValue('--landing-edge-x'), '0%');
  assert.equal(caution.style.getPropertyValue('--landing-edge-x'), '100%');
  const world = layer.getObjectByName('landing-assist');
  const targetPosition = world.getObjectByName('landing-target').position;
  assert.deepEqual([targetPosition.x, targetPosition.z], [3, 2]);
  assert.ok(targetPosition.y > 0 && targetPosition.y < .25);
  const bird = world.getObjectByName('landing-path-b');
  assert.equal(bird.geometry.getAttribute('instanceStart').getY(0), 9);
  assert.equal(bird.geometry.getAttribute('instanceEnd').getY(0), 7);

  camera.up.set(0, 0, 1);
  camera.lookAt(8, 0, -13);
  overlay.project(scene);
  assert.equal(warning.style.getPropertyValue('--landing-edge-x'), '100%');
  assert.equal(caution.style.getPropertyValue('--landing-edge-x'), '0%');

  let released = false;
  bird.geometry.addEventListener('dispose', () => {released = true;});
  overlay.dispose();
  assert.equal(released, true);
  assert.equal(layer.getObjectByName('landing-assist'), undefined);
  assert.deepEqual(host.children, []);
});

test('a stationary obstacle keeps its warning without a zero-length forecast on the map', () => {
  const {overlay, host} = overlayFixture();
  const layer = new T.Group();
  overlay.present({...ready, threats: [
    {id: 'pathless', kind: 'person', severity: 'warning', relative_deg: 65, path: [[2, 1, -3], [2, 1, -3]]},
  ]}, {layer});
  assert.equal(host.querySelector('.street-landing-hazard').hidden, false);
  assert.equal(Boolean(layer.getObjectByName('landing-path-pathless')), false);
  overlay.dispose();
});

test('the staged approach starts at the displayed aircraft and connects the hover waypoint to the pad', () => {
  const {overlay, host} = overlayFixture();
  const layer = new T.Group();
  layer.position.set(8, 0, -13);
  const scene = {layer, presentedPose: {north_m: 4, east_m: -6, height_m: 40}};
  const guide = {north_m: 12, east_m: 9, height_m: .2, hover_height_m: 7.5, source: 'H'};
  overlay.present({...ready, phase: 'approach_high', target: null, guide}, scene);

  const path = layer.getObjectByName('landing-approach-line');
  assert.ok(path?.visible, 'a planned pad needs an approach path before optical confirmation');
  const endpoint = (line, name) => {
    const attribute = line.geometry.getAttribute(name);
    return [attribute.getX(0), attribute.getY(0), attribute.getZ(0)];
  };
  assert.deepEqual(endpoint(path, 'instanceStart'), [-6, 40, -4]);
  assert.deepEqual(endpoint(path, 'instanceEnd'), [9, 7.5, -12]);
  const arrows = layer.getObjectByName('landing-approach-chevrons');
  assert.ok(arrows.visible && arrows.geometry.instanceCount >= 4);
  assert.ok(endpoint(arrows, 'instanceEnd')[1] < endpoint(arrows, 'instanceStart')[1]);
  const target = layer.getObjectByName('landing-target');
  assert.deepEqual(target.getWorldPosition(new T.Vector3()).toArray().map(value => +value.toFixed(2)), [17, .34, -25]);
  const drop = layer.getObjectByName('landing-pad-projection');
  assert.deepEqual(endpoint(drop, 'instanceStart'), [9, 7.5, -12]);
  assert.ok(Math.abs(endpoint(drop, 'instanceEnd')[1] - .34) < 1e-5);
  assert.equal(host.querySelector('.street-landing-phase').textContent, 'High approach');
  assert.equal(host.querySelector('.street-landing-guide-status').textContent, 'Approach guide, H');
  assert.equal(host.querySelector('.street-landing-offset').textContent, '17.0 m');

  scene.presentedPose = {north_m: 11, east_m: 7, height_m: 7.5};
  overlay.project(scene);
  assert.deepEqual(endpoint(path, 'instanceStart'), [7, 7.5, -11]);
  assert.equal(host.querySelector('.street-landing-offset').textContent, '2.2 m');
  overlay.dispose();
});

test('an explicit decision to withhold world guidance still allows a matching camera reticle', () => {
  const {overlay, host} = overlayFixture();
  const layer = new T.Group();
  overlay.photo(photo(), 12);
  overlay.present({...ready, phase: 'cruise', guide: null,
    target: {...ready.target, u: .45, v: .64, sequence: 12}}, {layer});
  assert.equal(layer.getObjectByName('landing-target').visible, false);
  assert.equal(layer.getObjectByName('landing-approach-line').visible, false);
  assert.equal(host.querySelector('.street-landing-photo-target').hidden, false);
  assert.equal(host.querySelector('.street-landing-phase').textContent, 'Cruising');
  overlay.dispose();
});

test('the pad beacon grows with viewing distance while staying on the same world point', () => {
  const {overlay} = overlayFixture();
  const layer = new T.Group();
  const camera = new T.PerspectiveCamera(46, 1, .1, 300);
  const canvas = {clientHeight: 520};
  const scene = {layer, camera, canvas};
  const guide = {north_m: 2, east_m: -4, height_m: 0, verified: true};
  const place = (camera, x, y, z) => {
    camera.position.set(x, y, z);
    camera.lookAt(-4, 0, -2);
  };
  place(camera, 4, 5, 13);
  overlay.present({...ready, guide}, scene);
  const target = layer.getObjectByName('landing-target');
  const nearSize = target.scale.x;
  place(camera, 42, 48, 63);
  overlay.project(scene);
  assert.ok(target.scale.x > nearSize * 1.4);
  assert.deepEqual(target.getWorldPosition(new T.Vector3()).toArray(), [-4, .14, -2]);

  const top = new T.OrthographicCamera(-36, 36, 36, -36, .1, 300);
  top.up.set(0, 0, -1);
  place(top, -4, 90, -2);
  scene.camera = top;
  overlay.project(scene);
  assert.ok(target.scale.x > nearSize);
  const centre = target.getWorldPosition(new T.Vector3()).project(top);
  assert.ok(Math.hypot(centre.x, centre.y) < 1e-8);
  overlay.dispose();
});

test('a hold dims guidance and keeps higher-priority warning forecasts and live directional gradients', () => {
  const {overlay, host} = overlayFixture();
  const layer = new T.Group();
  const scene = {layer};
  overlay.present({...ready, guide: {...ready.target, verified: true}}, scene);
  const path = layer.getObjectByName('landing-approach-line');
  assert.ok(path?.visible);
  const clearOpacity = path.material.opacity;
  overlay.present({...ready, phase: 'holding', hold: false,
    threats: [{id: 'b', kind: 'bird', severity: 'warning', relative_deg: 90, path: [[2, 4, -2], [3, 4, -1]]}],
  }, scene);
  const warningPath = layer.getObjectByName('landing-path-b');
  assert.equal(path.visible, true);
  assert.ok(path.material.opacity < clearOpacity);
  assert.ok(warningPath.renderOrder > path.renderOrder);
  assert.equal(host.querySelector('.street-landing-edge').dataset.tone, 'warning');
  assert.equal(host.querySelector('.street-landing-edge').style.getPropertyValue('--landing-edge-x'), '100%');
  assert.equal(host.querySelector('.street-landing-phase').textContent, 'Landing hold');
  assert.equal(host.querySelector('.street-landing-phase').dataset.hold, 'true');
  overlay.dispose();
});

test('the down camera reticle belongs to the displayed exposure, while a retained pad is still guided in 3D', () => {
  const {overlay, host} = overlayFixture();
  const layer = new T.Group();
  const scene = {layer};
  const guide = {...ready.target, verified: true, hover_height_m: 7.5};
  const status = {...ready, guide, phase: 'descending', armed: true};
  const target = {...ready.target, u: .25, v: .75, sequence: 21};
  overlay.photo(photo(), 21);
  overlay.present({...status, target}, scene);
  const reticle = host.querySelector('.street-landing-photo-target');
  const photoLine = host.querySelector('.street-landing-photo-line');
  assert.equal(reticle.hidden, false);
  assert.equal(photoLine.hidden, false);
  assert.equal(reticle.style.getPropertyValue('--landing-u'), '25%');
  assert.equal(reticle.style.getPropertyValue('--landing-v'), '75%');
  assert.equal(host.querySelector('.street-landing-camera-live').dataset.state, 'live');
  assert.equal(layer.getObjectByName('landing-approach-line').geometry.getAttribute('instanceEnd').getY(0).toFixed(2), '0.14');

  overlay.photo(photo(), 22);
  assert.equal(reticle.hidden, true);
  assert.equal(photoLine.hidden, true);
  overlay.present({...status, target: null}, scene);
  assert.equal(host.querySelector('.street-landing-guide-status').textContent, 'Target confirmed, H');
  assert.equal(layer.getObjectByName('landing-target').visible, true);

  overlay.present({...status, target: {...target, sequence: 22}, cameraLive: false}, scene);
  assert.equal(host.querySelector('.street-landing-camera-live').dataset.state, 'last');
  assert.equal(reticle.hidden, true);
  assert.equal(host.querySelector('.street-landing-image').disabled, true);

  overlay.present({...status, target, stale: true}, scene);
  assert.equal(host.querySelector('.street-landing-camera-live').dataset.state, 'last');
  assert.equal(layer.getObjectByName('landing-target').visible, false);
  assert.equal(layer.getObjectByName('landing-approach-line').visible, false);
  overlay.dispose();
});
