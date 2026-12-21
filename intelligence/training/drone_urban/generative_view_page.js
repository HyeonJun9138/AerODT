// The pictures the generative view learns from: the six lenses and the flight scene of one exposure, both drawn by
// the reality view's own flight scene (UrbanFlight). This module is served only inside the capture browser
// (generative_view_capture.py).
import * as T from 'three';
import {UrbanFlight} from '/static/domains/drone/reality_view/urban_flight.js';

let flight = null, host = null;
const still = document.createElement('canvas');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function jpeg(source, width, height, quality, type = 'image/jpeg') {
  if (still.width !== width || still.height !== height) {still.width = width; still.height = height;}
  still.getContext('2d', {alpha: false}).drawImage(source, 0, 0, width, height, 0, 0, width, height);
  return still.toDataURL(type, quality).split(',')[1];
}

// What each pixel of the flight scene shows, as the scene itself knows it. A class is written as sixteen times its
// number in the red channel (photoreal_view.py reads it back): 0 the sky, 2 a parked car, 4 trees and bushes,
// 5 a building, 6 the ground, 7 water, 8 a street lamp, 15 everything else (road users, the aircraft itself).
const CLASS = {parked: 2, foliage: 4, building: 5, ground: 6, water: 7, lamp: 8, other: 15};
const tagged = new Map();

function tagMaterial(original, label) {
  let variants = tagged.get(original);
  if (!variants) {variants = new Map(); tagged.set(original, variants);}
  if (variants.has(label)) return variants.get(label);
  const m = original.clone();
  if (original.isShaderMaterial) m.uniforms = original.uniforms;
  m.toneMapped = false; m.blending = T.NoBlending;
  // The material's own vertex stage (instancing, wind, waves) is kept: only what it writes is replaced.
  m.onBeforeCompile = (shader, renderer) => {
    original.onBeforeCompile.call(original, shader, renderer);
    const tail = shader.fragmentShader.lastIndexOf('}');
    shader.fragmentShader = shader.fragmentShader.slice(0, tail) + `gl_FragColor=vec4(${(16 * label / 255).toFixed(6)},0.,0.,1.);}`;
  };
  m.customProgramCacheKey = () => original.customProgramCacheKey() + '-scene-class-' + label;
  variants.set(label, m);
  return m;
}

function sceneClasses(world) {
  const tags = new Map();
  const mark = (root, label) => root?.traverse(node => {if (node.isMesh && !tags.has(node)) tags.set(node, label);});
  mark(world.water?.group, CLASS.water);
  for (const [url, group] of world.photos.loaded) mark(group, url.includes('/3d/') ? CLASS.building : CLASS.ground);
  mark(world.photos.monument, CLASS.building);
  mark(world.foliage?.group, CLASS.foliage);
  mark(world.parking?.group, CLASS.parked);
  for (const lamp of world.lamps ?? []) mark(lamp, CLASS.lamp);
  return tags;
}

async function settled(limit = 45000) {
  const photos = flight.world.photos, began = performance.now();
  while (photos.pending.size || photos.queue.length) {
    if (performance.now() - began > limit) throw Error('Campus tiles did not settle');
    await pause(20);
  }
}

window.openGenerativeView = async ({condition = 'day', courseId = 'campus_lakeside', width = 640, height = 360}) => {
  flight?.dispose(); host?.remove();
  const [config, campus] = await Promise.all(['/api/v1/drone/config', '/api/v1/drone/urban/campus']
    .map(async url => (await fetch(url)).json()));
  const model = config.models.find(row => row.id === 'camera');
  const course = campus.courses.find(row => row.id === courseId);
  host = document.createElement('div');
  host.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;overflow:hidden`;
  document.body.append(host);
  flight = await UrbanFlight.open(host, model, condition, {site: campus.site, course});
  const {sensor} = flight;
  return {lenses: sensor.mounts.map(mount => mount.id), lens_hfov_deg: sensor.mounts.map(mount => mount.hfov_deg ?? null),
    side: sensor.size, columns: sensor.columns, rows: sensor.rows, chase: [width, height],
    view_fov_deg: flight.view.fov, shared_framebuffer: Boolean(flight.observerPixels)};
};

// The flight scene as the page shows it. It is drawn into a corner of the lenses' framebuffer and handed to a canvas
// of its own.
async function flightScene(state) {
  flight.render(state, true);
  const began = performance.now();
  while (flight.observerFramePending) {
    if (performance.now() - began > 5000) throw Error('The flight scene was not presented');
    await pause(1);
  }
  const shown = flight.observerCanvas;
  return jpeg(shown, shown.width, shown.height, .93);
}

window.captureGenerativeView = async state => {
  flight.world.update(state.time_s, state);
  await settled();
  // The lenses as a live flight photographs them: no sun shadows, the far backdrop drawn once for all six. They are
  // kept before the flight scene is drawn over their corner of the framebuffer.
  flight.captureMounts(state, 0, flight.sensor.mounts.length, 'traffic');
  const atlas = flight.sensor.renderer.domElement;
  const lenses = jpeg(atlas, atlas.width, atlas.height, .92);
  return {lenses, chase: await flightScene(state)};
};

// The down lens alone, for the visual position fix (visual_fix/record_flights.py): only that lens is drawn, and its
// square is cut from the lenses' framebuffer where the atlas keeps it. With it, the highest roof under and round the
// aircraft (`reach` metres to each side), so that a flight planned over buildings the campus file does not know can
// climb above them: null where nothing is built.
const roofRay = new T.Raycaster(), roofDown = new T.Vector3(0, -1, 0), roofFrom = new T.Vector3();

function roofBelow(state, reach) {
  const photos = flight.world.photos, built = [];
  for (const [url, group] of photos?.loaded ?? []) if (url.includes('/3d/')) built.push(group);
  if (photos?.monument) built.push(photos.monument);
  let roof = null;
  for (const [east, north] of [[0, 0], [reach, 0], [-reach, 0], [0, reach], [0, -reach]]) {
    roofFrom.set(state.east_m + east, 600, -(state.north_m + north));
    roofRay.set(roofFrom, roofDown);
    const hit = roofRay.intersectObjects(built, true)[0];
    if (hit) roof = Math.max(roof ?? -Infinity, hit.point.y);
  }
  return roof;
}

window.captureDownLens = async (state, quality = .92, reach = 12) => {
  flight.world.update(state.time_s, state);
  await settled();
  const {mounts, size, columns} = flight.sensor, index = mounts.findIndex(mount => mount.id === 'down');
  flight.captureMounts(state, index, index + 1, 'traffic');
  const atlas = flight.sensor.renderer.domElement, x = (index % columns) * size, y = Math.floor(index / columns) * size;
  if (still.width !== size || still.height !== size) {still.width = size; still.height = size;}
  still.getContext('2d', {alpha: false}).drawImage(atlas, x, y, size, size, 0, 0, size, size);
  let roof = null;
  try {roof = roofBelow(state, reach);} catch (error) {roof = null;}
  return {picture: still.toDataURL('image/jpeg', quality).split(',')[1], roof};
};

// The flight scene alone, for the same flight with nobody on the road: what is left when it is taken from the
// recorded scene is the traffic and its shadows (generative_view_capture.py --empty).
window.captureFlightScene = async (state, classes = false) => {
  flight.world.update(state.time_s, state);
  await settled();
  const chase = await flightScene(state);
  return classes ? {chase, classes: classMap()} : {chase};
};

// The reconstruction as the reality view's map looks at it (urban_flight.js operatorScene): the exposure seen from
// `view` (the eye and the point looked at in metres east, up and south of the launch point, the vertical field of
// view, and the picture's [width, height] as `size`), the aircraft as large as the map draws it, without the sun's
// shadows, and with the cars parked in the scene (they stand in for the parked cars an aircraft recognises). With
// it, what every pixel of that picture shows.
window.captureOperatorScene = async (state, view) => {
  flight.world.update(state.time_s, state);
  await settled();
  const [width, height] = view.size;
  flight.setOperatorView({...view, aspect: width / height});
  const picture = await flight.operatorScene(state, width, height, {parked: true});
  const chase = jpeg(picture, width, height, .93);
  picture.close();
  const classes = flight.operatorScene(state, width, height,
    {parked: true, draw: (renderer, camera) => classPicture(renderer, camera, width, height)});
  return {chase, classes};
};

// The class of every pixel of the flight scene just drawn: the same view, each surface in its class's flat colour.
function classMap() {
  const renderer = flight.observer, atlas = renderer.domElement, {width, height} = flight.observerCanvas;
  try {
    renderer.setViewport(0, atlas.height - height, width, height);
    renderer.setScissor(0, atlas.height - height, width, height);
    renderer.setScissorTest(true);
    return classPicture(renderer, flight.view, width, height);
  } finally {
    renderer.setScissorTest(false); renderer.setViewport(0, 0, atlas.width, atlas.height);
  }
}

// The class of every pixel as `camera` sees the scene, drawn where the renderer's viewport stands (the top left
// corner of its framebuffer, width x height) and read from there.
function classPicture(renderer, camera, width, height) {
  const world = flight.world, atlas = renderer.domElement;
  const tags = sceneClasses(world), swapped = [], hidden = [];
  world.scene.traverse(node => {
    if (!node.isMesh) return;
    if (node.material === world.shadowMaterial) {hidden.push([node, node.visible]); node.visible = false; return;}
    const label = tags.get(node) ?? CLASS.other;
    swapped.push([node, node.material]);
    node.material = Array.isArray(node.material) ? node.material.map(m => tagMaterial(m, label)) : tagMaterial(node.material, label);
  });
  const background = world.scene.background, fog = world.scene.fog, receiver = world.groundShadow?.visible;
  const clear = renderer.getClearColor(new T.Color()), alpha = renderer.getClearAlpha();
  try {
    if (world.groundShadow) world.groundShadow.visible = false;
    world.scene.background = new T.Color(0, 0, 0); world.scene.fog = null; world.packed = true;
    renderer.setClearColor(0x000000, 1); renderer.clear();
    renderer.render(world.scene, camera);
    return jpeg(atlas, width, height, undefined, 'image/png');
  } finally {
    renderer.setClearColor(clear, alpha);
    world.packed = false; world.scene.background = background; world.scene.fog = fog;
    if (world.groundShadow) world.groundShadow.visible = receiver;
    for (const [node, material] of swapped) node.material = material;
    for (const [node, visible] of hidden) node.visible = visible;
  }
}
