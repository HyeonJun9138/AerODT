// The reality view on the recognition link (P2D). The research's concept: the aircraft's own AI recognises, only the
// result crosses the link instead of the six cameras' pictures, and the remote operator's screen (the reality view:
// the reconstruction as 3D models, or as a photograph) is made from that result alone. 2026-12-12: until then the
// map was drawn from the tracker's own rows, the photograph was laid over the simulated world itself, which an
// operator would not have, and nothing said how many bytes either way of sending takes. The same day, corrected
// again: the flight picture is the drone's own footage and only that; how the reconstruction looks
// (`3D 모델 | 실사화`) is chosen inside the reality view, from the map's own viewpoints.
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
const {RecognitionReceiver, RecognitionSender} = await import(new URL('communication/browser/drone_perception_link.js', repo).href);
const {SENT_LABELS, mapRows, recognised} = await import(new URL(folder + 'recognition_link.js', repo).href);
const {ReconstructedActors} = await import(new URL(folder + 'reconstructed_actors.js', repo).href);
const {UrbanFlight} = await import(new URL(folder + 'urban_flight.js', repo).href);
const {DroneStreetScene} = await import(new URL('digital_twin/visualization/web/drone_street_scene.js', repo).href);
const T = await import('three');
hooks.deregister();

const pose = {time_s: 20, north_m: -40, east_m: 12, height_m: 7.2, heading_deg: 90, pitch_deg: 0, roll_deg: 0};
// Rows as the aircraft's tracker answers them (traffic_fusion.js): a bus, a walker and a bird, and a tree of the site.
const rows = [
  {id: 31, label: 12, world: [30, 1.65, 44], headingDeg: 135, velocity: [2.8, 0, 2.8], q: .9, displayAlpha: 1, positionSigma: .3, age: 0,
   cameras: [0, 1], motion: 'moving', coasting: false, remembered: false, occludedByTraffic: false, fused: true, hits: 40},
  {id: 32, label: 1, world: [10, .85, 46], headingDeg: null, velocity: [0, 0, -1.2], q: .7, displayAlpha: 1, positionSigma: .2, age: 0,
   cameras: [2], motion: 'moving', coasting: false, remembered: false, occludedByTraffic: false, fused: true, hits: 12},
  {id: 33, label: 3, world: [14, 15, 30], headingDeg: 270, velocity: [-9, .4, 0], q: .5, displayAlpha: .3, positionSigma: 2.5, age: .8,
   cameras: [4], motion: 'moving', coasting: true, remembered: false, occludedByTraffic: false, fused: true, hits: 5},
  {id: 'tree/41', label: 4, world: [18, 3, 52], mapKey: 'tree/41'},
];

test('of the tracker\'s rows the road users and fliers are sent, and the map\'s rows are made from the message alone', () => {
  const sent = recognised(rows);
  assert.deepEqual(sent.map(row => row.id), [31, 32, 33], 'a tree stands on the operator\'s own map of the site');
  assert.ok([1, 2, 3, 9, 10, 11, 12, 13, 15].every(label => SENT_LABELS.has(label)) && !SENT_LABELS.has(4) && !SENT_LABELS.has(8));
  const received = new RecognitionReceiver().read(new RecognitionSender().pack(7, pose, sent)), drawn = mapRows(received);
  assert.equal(drawn.length, 3);
  const bus = drawn[0], walker = drawn[1], bird = drawn[2];
  assert.ok(Math.hypot(bus.world[0] - 30, bus.world[2] - 44) < .03 && Math.abs(bus.world[1] - 1.65) < .01);
  assert.deepEqual([bus.id, bus.label, bus.fused, bus.received, bus.motion, bus.shapeKind], [31, 12, true, true, 'moving', 'vehicle']);
  assert.ok(Math.abs(bus.headingDeg - 135) < .8 && bus.bodyHeadingDeg === bus.headingDeg && Math.abs(bus.axisDeg - 135) < .8);
  assert.ok(bus.dimensions.length > 10, 'a bus\'s body comes from its class, not from the message');
  assert.ok(Math.abs(bus.speed - Math.hypot(2.8, 2.8)) < .15 && Math.abs(bus.courseDeg - 135) < 3, 'course and speed from the velocity');
  // In the aircraft's own level frame (facing east: right is south, behind is west).
  assert.ok(Math.abs(bus.p[0] - (44 - 40)) < .05 && Math.abs(bus.p[2] - -(30 - 12)) < .05 && Math.abs(bus.p[1] - (1.65 - 7.2)) < .03);
  assert.deepEqual([walker.headingDeg, walker.bodyHeadingDeg, walker.shapeKind, walker.groundContact], [null, null, 'wide_rgb', true]);
  assert.deepEqual([bird.coasting, bird.groundContact], [true, false]);
  assert.ok(Math.abs(bird.displayAlpha - .3) < .01 && Math.abs(bird.age - .8) < .011 && bird.hits >= 2);
  // A few exposures missed and seen again are not said as unseen: the flag would cross the link with every flicker.
  assert.equal(recognised([{...rows[2], age: .2}])[0].coasting, false);
  // The operator's guess of a bus may stand further from it than a walker's, and a flier's a metre.
  assert.deepEqual(sent.map(row => Math.round(row.tolerance_m * 100) / 100), [.81, .4, 1]);
  assert.equal(bus.imageRegion, null, 'no picture crosses the link: there is no crop of the object to show');
});

test('the scene in three dimensions is given the message\'s road users as actors, where the message puts them', () => {
  const rebuilt = new ReconstructedActors();
  const objects = time => new RecognitionReceiver().read(new RecognitionSender().pack(1, {...pose, time_s: time}, recognised(rows))).objects;
  const first = rebuilt.actors(objects(20), 20);
  assert.deepEqual(first.map(a => [a.id, a.kind]), [['seen-31', 'bus'], ['crowd-seen-32', 'person']],
    'people are drawn as one crowd, and a track faded to a third is not drawn');
  const bus = first[0], walker = first[1];
  assert.ok(Math.abs(bus.east_m - 30) < .03 && Math.abs(bus.north_m + 44) < .03 && bus.height_m === 0 && Math.abs(bus.heading_deg - 135) < .8);
  assert.ok(Math.abs(walker.heading_deg - 0) < 1.5, 'one whose facing is not said faces the way it moves (north)');
  assert.equal(walker.travel_m, 0);
  const later = rebuilt.actors(objects(20.4), 20.4);
  assert.ok(Math.abs(later[1].travel_m - 1.2 * .4) < .03, 'its stride goes on with the distance it has walked');
  // A drone keeps one of the two airframes by its number, and flies at the height it was seen at.
  const drone = rebuilt.actors([{id: 8, label: 13, east_m: 5, up_m: 11, south_m: 9, heading_deg: 10, velocity: [0, 0, 0], alpha: 1}], 21)[0];
  assert.deepEqual([drone.id, drone.kind, drone.height_m, drone.marker_id], ['seen-8', 'drone', 11, 1]);
  // A scene built without buses, children or birds (the campus loop) is asked only for what it has models of.
  const seen = [{id: 1, label: 12}, {id: 2, label: 15}, {id: 3, label: 3}, {id: 4, label: 1}, {id: 5, label: 10}]
    .map(row => ({...row, east_m: 0, up_m: 0, south_m: 0, heading_deg: 0, velocity: [0, 0, 0], alpha: 1}));
  assert.deepEqual(new ReconstructedActors().actors(seen, 5, new Set(['person', 'car'])).map(a => [a.id, a.kind]),
    [['seen-1', 'car'], ['crowd-seen-2', 'person'], ['crowd-seen-4', 'person'], ['crowd-seen-5', 'person']],
    'a bus as a car, a child and a scooter rider as people, a bird not at all');
  assert.deepEqual(new ReconstructedActors().actors(seen, 5, new Set()), [], 'a site without traffic draws none');
  assert.equal(new ReconstructedActors().actors(seen, 5).length, 5);
});

test('the operator\'s picture is made of the messages alone, at the map\'s viewpoint and moment', async () => {
  const flight = Object.create(UrbanFlight.prototype);
  Object.assign(flight, {operator: new RecognitionReceiver(), rebuilt: new ReconstructedActors(), received: null, receivedBefore: null,
    clearance: .2, operatorView: new T.PerspectiveCamera(), operatorNews: 0, operatorDrawn: -1, operatorTurn: 0, operatorWake: null,
    operatorAspect: null, operatorTime: null, world: {photos: {launchElevation: 30, groundHeight: (north, east) => east > 500 ? 41 : 30}}});
  const flown = {time_s: 20.04, north_m: 99, east_m: 99, altitude_m: 99, heading_deg: 1, urban_actors: [{id: 'truth'}], rotors_rpm: [1]};
  assert.deepEqual(flight.reconstructed(flown).urban_actors, [], 'before any message nothing stands on the site');
  const sender = new RecognitionSender();
  flight.receive(sender.pack(1, pose, recognised(rows)));
  flight.receive(sender.pack(2, {...pose, time_s: 20.04, north_m: -40, east_m: 12.2}, recognised(rows)));
  const scene = flight.reconstructed(flown);
  assert.ok(!scene.urban_actors.some(a => a.id === 'truth') && scene.urban_actors.length === 2);
  assert.ok(Math.abs(scene.east_m - 12.2) < .011 && Math.abs(scene.north_m + 40) < .011 && Math.abs(scene.altitude_m - (7.2 - .2)) < .021,
    'the aircraft stands where its own message says, not where the simulation has it');
  assert.equal(scene.rotors_rpm, flown.rotors_rpm);
  // The map shows a moment a little before the last message: the picture is drawn for that moment, carried back.
  const bus = at => flight.reconstructed({time_s: at}).urban_actors.find(actor => actor.id === 'seen-31');
  assert.ok(Math.abs(bus(20.04).east_m - bus(19.94).east_m - 2.8 * .1) < .02 && Math.abs(bus(20.54).east_m - bus(20.04).east_m - 2.8 * .5) < .03);
  assert.ok(Math.abs(bus(10).east_m - bus(19.54).east_m) < 1e-9, 'no further back than half a second');
  flight.receive(Uint8Array.of(9, 9, 9));
  assert.equal(flight.received.sequence, 2, 'a message that cannot be read leaves the last one standing');

  // Where the map looks from, in metres from the launch point; this scene's ground lies at the launch point's height.
  const news = flight.operatorNews;
  flight.setOperatorView({position: [10, 24, 36], target: [10, 3.7, 0], fov_deg: 57, aspect: .6, time_s: 19.98});
  assert.deepEqual([flight.operatorView.position.toArray(), flight.operatorView.fov, flight.operatorAspect, flight.operatorTime],
    [[10, 54, 36], 57, .6, 19.98]);
  assert.equal(flight.operatorNews, news + 1, 'another viewpoint is something new to draw');
  assert.deepEqual(flight.operatorTold, {position: [10, 24, 36], target: [10, 3.7, 0], fov_deg: 57, aspect: .6, time_s: 19.98},
    'kept as told, to go with the picture drawn from it');
  const ahead = flight.operatorView.getWorldDirection(new T.Vector3());
  assert.ok(ahead.z < -.8 && ahead.y < -.4, 'looking north and down, at the point the map looks at');
  flight.setOperatorView({position: [600, .2, 0], target: [590, 0, 0], fov_deg: 46});
  assert.ok(Math.abs(flight.operatorView.position.y - 41.4) < 1e-9, 'the eye is kept above this scene\'s ground, which rises and falls');
  assert.deepEqual([flight.operatorAspect, flight.operatorTime], [null, null]);
  flight.setOperatorView({position: [NaN, 1, 1], target: [0, 0, 0], fov_deg: 46});
  flight.setOperatorView({position: [1, 1, 1], target: [0, 0, 0], fov_deg: 0});
  assert.equal(flight.operatorView.position.x, 600, 'a viewpoint that makes no sense is not taken');

  // One picture is waited for at a time: asked again, the earlier wait is given up, and a closed flight ends it.
  const waiting = Object.assign(Object.create(UrbanFlight.prototype), {received: null, operatorNews: 0, operatorDrawn: -1, operatorTurn: 0,
    operatorWake: null, rigReady: null, disposed: false});
  const first = waiting.operatorPicture(320, 512), second = waiting.operatorPicture(320, 512);
  await assert.rejects(first, /Another picture was asked for/);
  waiting.disposed = true; waiting.operatorWake();
  await assert.rejects(second, /Flight closed/);

  const source = read('urban_flight.js');
  assert.match(source, /render\(state,force=false,liveComparison=this\.liveComparison\?\?false\) \{[^]*?\n    this\.world\.update\(state\.time_s,state\);\n    this\.presentedState=state;/,
    'the flight picture is the world as it is: the drone\'s own footage');
  assert.doesNotMatch(source, /this\.source===|setViewpoint|flight-viewpoints/, 'no choice of what it shows, and no viewpoints of its own');
  assert.match(source, /captureMounts\(state,first,end,liveStreet=false\) \{\n    this\.world\.update\(state\.time_s,state\);/,
    'the cameras photograph the world as it is');
  assert.match(source, /const picture=await this\.operatorScene\(this\.reconstructed\(\{time_s:this\.operatorTime\?\?this\.received\.pose\.time_s,\n\s+rotors_rpm:this\.presentedState\?\.rotors_rpm\}\),width,height,\{craft:false\}\);\n\s+picture\.view=told;/,
    'the aircraft is left out (the map draws it over the photograph) and the picture says where it was seen from');
  assert.match(source, /if\(!craft\)this\.craft\.visible=false;/);
  assert.match(source, /this\.craft\.scale\.setScalar\(1\);this\.craft\.visible=craftShown;/);
  assert.match(source, /if\(lot&&!parked\)lot\.visible=false;\n      this\.craft\.scale\.setScalar\(this\.symbolScale\);/,
    'cars parked in the simulated world are not the operator\'s to know, and the aircraft is drawn as large as on the map');
  assert.match(source, /view\.aspect=this\.operatorAspect\?\?width\/height;view\.updateProjectionMatrix\(\);/);
});

test('the receiver draws its map from what crosses the link and says the bytes, and the flight window shows them', () => {
  const receiver = read('receiver.js'), windows = read('block_comparison.js'), worker = read('live_street_worker.js');
  assert.match(receiver, /const message=linkSender\.pack\(linkNumber\+\+,pose,sent,aircraftForecast\),weighed=urban\.exposurePicture;/,
    'the messages are numbered on their own, so a gap is a lost message');
  assert.match(receiver, /const received=linkReceiver\.read\(message\);\n    \/\/ Messages that never arrived[^\n]*\n    if\(received\.missed\)linkSender\.restart\(\);\n    \/\/ The aircraft's path ahead[^\n]*\n    street\.setForecast\(received\.intent\?\?null\);\n    drawn=\[\.\.\.mapRows\(received\),\.\.\.still\];recognition=message;/,
    'the map, and the aircraft\'s path ahead, are drawn from the message alone');
  assert.match(receiver, /street\.setObjects\(drawn,pose\);/);
  assert.doesNotMatch(receiver, /street\.setObjects\(observed,pose\)/);
  assert.match(receiver, /linkMeter\.add\(pose\.time_s,message\.byteLength\+SITE_BYTES\*siteChanges\(still\),sent\.length,weighed\?\.raw\?\?0\);/,
    'the trees and lamps that come into view or leave it are counted by their numbers');
  assert.match(worker, /canvas\.convertToBlob\(\{type:'image\/jpeg',quality:PICTURE_JPEG_QUALITY\}\)\.then\(blob=>\{picture=\{\.\.\.picture,jpeg:blob\.size\};\}\)/,
    'the same exposure\'s six pictures are weighed as the JPEG a camera link would carry');
  assert.match(windows, /if\(m\.recognition\)s\.urban\?\.receive\?\.\(m\.recognition\);/);
  assert.match(windows, /<div hidden><dt>\$\{t\('인식 결과 전송','Recognition link'\)\}<\/dt><dd data-link-result><\/dd><\/div>\n\s*<div hidden><dt>\$\{t\('영상 전송 대비','Against video'\)\}<\/dt><dd data-link-saving><\/dd><\/div>/);
});

test('how the reconstruction looks is chosen inside the reality view, and its photograph is seen from where the map looks', () => {
  // The map's own camera, as the eye and the point looked at in metres east, up and south of the launch point.
  const scene = Object.assign(Object.create(DroneStreetScene.prototype), {width: 522, height: 848, ego: {visible: true}, mode: 'orbit',
    layer: {position: new T.Vector3(100, 0, -100)}, controls: {target: new T.Vector3(112, 3.7, -100)}});
  scene.camera = Object.assign(new T.PerspectiveCamera(46, 522 / 848), {zoom: 2});
  scene.camera.position.set(112, 24, -64);
  const orbit = scene.viewpoint();
  assert.deepEqual([orbit.position, orbit.target], [[12, 24, 36], [12, 3.7, 0]]);
  assert.ok(Math.abs(orbit.fov_deg - 2 * Math.atan(Math.tan(23 * Math.PI / 180) / 2) * 180 / Math.PI) < 1e-9, 'the zoom is in the field of view');
  assert.equal(orbit.aspect, 522 / 848);
  // The top view's parallel picture, as an eye high above the ground with the narrow field that shows the same ground.
  scene.mode = 'top';
  scene.camera = Object.assign(new T.OrthographicCamera(-16.6, 16.6, 27, -27), {zoom: 1});
  const top = scene.viewpoint(), high = 27 / Math.tan(15 * Math.PI / 180);
  assert.ok(Math.abs(top.position[1] - high) < 1e-9 && Math.abs(top.fov_deg - 30) < 1e-9 && top.position[0] === 12 && top.target[1] === 0);
  assert.ok(top.position[2] > 0 && top.position[2] < .02, 'a hair to the south, so north is at the top as on the map');
  scene.camera.zoom = .5;
  const wide = scene.viewpoint();
  assert.ok(wide.position[1] === 140 && Math.abs(Math.tan(wide.fov_deg * Math.PI / 360) * 140 - 54) < 1e-9, 'no higher than 140 m: the field widens instead');
  scene.ego.visible = false;
  assert.equal(scene.viewpoint(), null, 'nothing to look at before the aircraft is on the map');

  const panel = read('street_panel.js'), receiver = read('receiver.js'), windows = read('block_comparison.js');
  const map = readFileSync(new URL('digital_twin/visualization/web/drone_street_scene.js', repo), 'utf8').replaceAll('\r\n', '\n');
  assert.match(panel, /\$\{paired\?`<div class="adt-seg" role="group" data-looks aria-label="\$\{t\('재구성 모습','Reconstruction look'\)\}" hidden>/,
    'beside 3D | 탑뷰, in the reality view');
  assert.match(panel, /for\(const b of host\.querySelectorAll\('\[data-look\]'\)\)b\.onclick=\(\)=>this\.setLook\(b\.dataset\.look\);/);
  assert.match(panel, /this\.scene\.pictureElsewhere=photo&&Boolean\(this\.photoreal&&!this\.photoreal\.canvas\.hidden\);\n        if\(photo\)\{this\.tellView\(\);this\.photoreal\?\.drawn\(\);\}/,
    'the map\'s own picture stays until a photograph lies over it, and every picture of the map says where it looks from');
  assert.match(panel, /const time_s=this\.paired\?this\.scene\.presentedTime:this\.observedPose\?\.time_s;/, 'and the moment it shows');
  assert.match(map, /if\(this\.pictureElsewhere\)\{\n[^]*?\n    \}else this\.meshBatches\.draw\(this\.items\.values\(\),this\.camera,\(\)=>this\.renderer\.render\(this\.scene,this\.camera\)\);\n    this\.onDrawn\?\.\(\);/,
    'over a photograph the map draws only its marks (drone_flight_forecast.test.mjs)');
  assert.match(receiver, /street\.onLook=look=>parent\.postMessage\(\{type:'aerodt\.block\.look',session,look\},location\.origin\);\n  street\.onView=view=>parent\.postMessage\(\{type:'aerodt\.block\.view',session,\.\.\.view\},location\.origin\);/);
  assert.match(receiver, /parent\.postMessage\(\{type:'aerodt\.block\.operator-picture',session,id,width,height\},location\.origin\);/);
  assert.match(windows, /if\(m\.type==='aerodt\.block\.view'\)\{s\.urban\?\.setOperatorView\?\.\(m\);return;\}\n    if\(m\.type==='aerodt\.block\.operator-picture'\)\{void this\.operatorPicture\(m\);return;\}/);
  assert.match(windows, /const picture=await urban\.operatorPicture\(width,height\);\n[^\n]*\n      if\(this\.frame\?\.contentWindow\)reply\(\{picture,view:picture\.view\?\?null\},\[picture\]\);else picture\.close\(\);/,
    'the picture is handed to the reality view, not copied, with the viewpoint it was drawn from');
  assert.match(receiver, /else if\(m\.picture\)\{if\(m\.view\)m\.picture\.view=m\.view;asked\.resolve\(m\.picture\);\}/);
  assert.match(map, /this\.ego\.traverse\(node=>node\.layers\.enable\(MARKS\)\);this\.fillLight\.layers\.enable\(MARKS\);/,
    'over the photograph the aircraft is drawn where it is now, with its marks');
  assert.match(windows, /this\.frame\.contentWindow\.postMessage\(\{type:'aerodt\.block\.photoreal',session:s\.session,student:\{size,widths,sides\},\n\s+most:\[atlas\.width,atlas\.height\],look:s\.reconstructionLook\?\?'model'\},s\.win\.location\.origin\);/,
    'offered once the server has a student, with the look chosen last');
});
