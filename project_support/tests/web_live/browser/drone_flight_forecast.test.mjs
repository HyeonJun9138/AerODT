// The aircraft's own forecast on the reality view's map: the flight says where the command in hand takes it over the
// next seconds (user_application/drone_mission/flight_forecast.py: its response model flown ahead, in the wind), and
// the map draws that as the aircraft's path, with the path it has flown, the point under it and the wind. The same
// marks stand over the reconstruction as a photograph. 2026-12-12: until then the map carried the aircraft on at the
// velocity it had, which a turn or a stick held to the side put many metres wrong.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';

const repo = new URL('../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, repo), 'utf8').replaceAll('\r\n', '\n');
const hooks = registerHooks({resolve(id, context, next) {
  const three = new URL('project_support/environment/visual_assets/node_modules/three/', repo);
  if (id === 'three') return next(new URL('build/three.module.js', three).href, context);
  if (id.startsWith('three/addons/')) return next(new URL('examples/jsm/' + id.slice(13), three).href, context);
  if (id.startsWith('/visualization/')) return next(new URL('digital_twin/visualization/web/' + id.slice(15), repo).href, context);
  if (id.startsWith('/communication/')) return next(new URL('communication/browser/' + id.slice(15), repo).href, context);
  return next(id, context);
}});
const T = await import('three');
const {FlightRibbon, FlightTrail, GroundMark, PlumbLine} = await import(new URL('digital_twin/visualization/web/drone_flight_ribbon.js', repo).href);
const {DroneStreetScene} = await import(new URL('digital_twin/visualization/web/drone_street_scene.js', repo).href);
hooks.deregister();
const {StreetPanel} = await import(new URL('user_application/web/domains/drone/reality_view/street_panel.js', repo).href);

const row = (ribbon, index) => [0, 1].map(side => new T.Vector3().fromBufferAttribute(ribbon.strip, 2 * index + side));
const middle = (ribbon, index) => row(ribbon, index).reduce((sum, p) => sum.add(p), new T.Vector3()).multiplyScalar(.5);
const last = 72;

test('the forecast path runs through the points it is given, with a bead at every second', () => {
  const ribbon = new FlightRibbon(), origin = new T.Vector3(12, 7, -40);
  // 6 m/s to the east for 5 s, a point every quarter second, climbing a metre on the way.
  const points = [[0, 0, 0]], seconds = [0];
  for (let i = 1; i <= 20; i++) {points.push([1.5 * i, i / 20, 0]); seconds.push(i / 4);}
  ribbon.follow(points, origin, seconds, false, 0);
  assert.equal(ribbon.visible, true);
  assert.ok(ribbon.position.equals(origin), 'it starts at the aircraft');
  assert.ok(Math.abs(ribbon.uniforms.metres.value - Math.hypot(30, 1)) < 1e-6);
  const [left, right] = row(ribbon, 0), end = middle(ribbon, last);
  assert.ok(Math.abs(left.x) < 1e-6 && Math.abs(right.x) < 1e-6 && Math.abs(left.z + right.z) < 1e-6 && Math.abs(right.z - left.z) > .5,
    'as wide as the ribbon, across the way it runs');
  assert.ok(Math.abs(end.x - 30) < 1e-3 && Math.abs(end.y - 1) < 1e-3, 'and ends where the forecast does, a metre higher');
  // A bead at every whole second the path goes on past: the fifth lies at its thinned-out tip and is left out.
  assert.deepEqual(ribbon.seconds, [1, 2, 3, 4]);
  for (let second = 1; second <= 4; second++)
    assert.ok(Math.abs(ribbon.uniforms.beadsAt.value[second - 1] - Math.hypot(6, .2) * second) < 1e-3, `the bead of second ${second}`);
  assert.equal(ribbon.uniforms.beadsAt.value[4], 0);
  assert.equal(ribbon.uniforms.stop.value, 0, 'no end ring on a way that is clear');

  // Forward with a turn held: the path comes round, and the beads follow it.
  const circle = [[0, 0, 0]], when = [0];
  for (let i = 1; i <= 20; i++) {
    const angle = 1.25 * i / 4;
    circle.push([3.7 * (1 - Math.cos(angle)), 0, -3.7 * Math.sin(angle)]); when.push(i / 4);
  }
  ribbon.follow(circle, origin, when, false, 1000);
  assert.ok(Math.abs(ribbon.uniforms.metres.value - 3.7 * 1.25 * 5) < .15);
  const turned = middle(ribbon, last);
  assert.ok(Math.hypot(turned.x - circle[20][0], turned.z - circle[20][2]) < 1e-3 && Math.hypot(turned.x, turned.z) < 4, 'nearly back where it began');
  assert.deepEqual(ribbon.seconds, [1, 2, 3, 4]);

  // Nothing to draw of a stop: the point is held.
  ribbon.follow([[0, 0, 0], [.2, 0, 0], [.3, 0, 0]], origin, [0, .25, .5], false, 2000);
  assert.equal(ribbon.visible, false);
  // Carried on at the velocity in hand (no forecast from the flight): three seconds of it, beads at the first two.
  ribbon.show({north: 0, east: 6, up: 0, turn: 0, course: Math.PI / 2}, origin, 3000);
  assert.deepEqual([ribbon.visible, ribbon.seconds], [true, [1, 2]]);
  assert.ok(Math.abs(middle(ribbon, last).x - 18) < 1e-3);
});

test('a new forecast bends the path over to it within a fraction of a second instead of jumping', () => {
  const ribbon = new FlightRibbon(), origin = new T.Vector3();
  const line = (east, south) => {
    const points = [[0, 0, 0]], seconds = [0];
    for (let i = 1; i <= 20; i++) {points.push([east * i / 4, 0, south * i / 4]); seconds.push(i / 4);}
    return [points, seconds];
  };
  const follow = ([points, seconds], now) => ribbon.follow(points, origin, seconds, false, now);
  follow(line(6, 0), 1000);
  // A stick moved: the forecast now goes north. A frame later the far end has moved a fifth of the way.
  follow(line(0, -6), 1016);
  const early = middle(ribbon, last);
  assert.ok(early.x > 20 && early.x < 27 && early.z < -3 && early.z > -9, `part of the way: ${early.x.toFixed(2)}, ${early.z.toFixed(2)}`);
  follow(line(0, -6), 1116);
  const later = middle(ribbon, last);
  assert.ok(later.x < early.x / 2 && later.z < early.z, 'and most of it a tenth of a second on');
  const [left, right] = row(ribbon, 0);
  assert.ok(Math.abs((left.x + right.x) / 2) < 1e-9 && Math.abs((left.z + right.z) / 2) < 1e-9, 'always from the aircraft itself');
  // After a pause (no forecast for half a second or more) the new one is taken as it is.
  follow(line(0, -6), 2000);
  const taken = middle(ribbon, last);
  assert.ok(Math.abs(taken.x) < 1e-6 && Math.abs(taken.z + 30) < 1e-6);
});

test('the marks are drawn larger seen from further off, and dressed for a photograph beneath them', () => {
  const ribbon = new FlightRibbon(), trail = new FlightTrail(), pad = new GroundMark(), plumb = new PlumbLine(), origin = new T.Vector3();
  const points = [[0, 0, 0]], seconds = [0];
  for (let i = 1; i <= 20; i++) {points.push([1.5 * i, 0, 0]); seconds.push(i / 4);}
  ribbon.follow(points, origin, seconds, false, 0);
  const width = () => {const [left, right] = row(ribbon, 0); return right.z - left.z;};
  const narrow = width();
  ribbon.setSize(2);
  assert.ok(Math.abs(width() - 2 * narrow) < 1e-6 && ribbon.uniforms.size.value === 2, 'twice the size, twice as wide');
  assert.ok(Math.abs(ribbon.uniforms.metres.value - 30) < 1e-6, 'as long as before: the way is where it is');
  pad.setSize(2);plumb.setSize(2);
  assert.deepEqual([pad.scale.x, pad.scale.z, plumb.scale.x], [2, 2, 2]);
  for (const mark of [ribbon, trail, pad]) {
    mark.setTheme('photo');
    assert.ok(mark.uniforms.shade.value > 0, 'a soft shade under it, so it reads on light ground and on dark');
    mark.setTheme('light');
    assert.equal(mark.uniforms.shade.value, 0, 'none on the map');
  }
  ribbon.setTheme('photo');
  assert.equal(ribbon.uniforms.stroke.value.getHex(), 0x5fd0e0, 'brighter over a photograph');

  // The scene dresses them: what they lie on, and how far off the aircraft is seen.
  const calls = [];
  const stub = {setTheme: ground => calls.push(['theme', ground]), setSize: size => calls.push(['size', size])};
  const scene = Object.assign(Object.create(DroneStreetScene.prototype), {
    marks: [stub], markGround: '', markSize: 1, theme: 'light', pictureElsewhere: false, height: 500,
    ego: {visible: true, position: new T.Vector3(10, 7, -20)}, layer: {position: new T.Vector3()},
    camera: {isOrthographicCamera: true, top: 50, bottom: -50, zoom: 1}});
  scene.dressMarks();
  assert.deepEqual(calls.splice(0), [['theme', 'light'], ['size', 3.2]], '100 m on 500 pixels: 3.2 times their size in metres');
  scene.camera.zoom = 4;scene.dressMarks();
  assert.deepEqual(calls.splice(0), [['size', 1]], 'close enough to be drawn at their own size');
  scene.pictureElsewhere = true;scene.camera.zoom = .1;scene.dressMarks();
  assert.deepEqual(calls.splice(0), [['theme', 'photo'], ['size', 3.5]], 'and no larger than three and a half times');
  scene.dressMarks();
  assert.deepEqual(calls, [], 'nothing told again that has not changed');
});

test('a step of the zoom eases in, unless motion is to be reduced', () => {
  const frames = [];
  const scene = Object.assign(Object.create(DroneStreetScene.prototype), {
    camera: {zoom: 1, updateProjectionMatrix() {}}, controls: {minZoom: .18, maxZoom: 9}, draw() {}, zoomGoal: null});
  scene.zoom(1.25, step => frames.push(step), false);
  assert.equal(scene.camera.zoom, 1, 'not there at once');
  const seen = [];
  for (let time = 0; frames.length && time < 2000; time += 16) {seen.push(scene.camera.zoom); frames.shift()(time);}
  assert.equal(scene.camera.zoom, 1.25);
  assert.ok(seen.every((zoom, i) => i === 0 || zoom >= seen[i - 1]) && seen.length > 5 && seen.length < 40, `${seen.length} frames, each nearer`);
  // A second step while the first is under way goes on from where the first was going.
  scene.zoom(1.25, step => frames.push(step), false);
  scene.zoom(1.25, step => frames.push(step), false);
  assert.equal(frames.length, 1, 'one easing at a time');
  for (let time = 0; frames.length && time < 2000; time += 16) frames.shift()(time);
  assert.ok(Math.abs(scene.camera.zoom - 1.25 ** 3) < 1e-9);
  scene.zoom(.8, step => frames.push(step), true);
  assert.ok(Math.abs(scene.camera.zoom - 1.25 ** 2) < 1e-9 && frames.length === 0, 'at once with reduced motion');
});

test('the path flown runs back from the aircraft, no longer than its length, and starts again after a jump', () => {
  const trail = new FlightTrail();
  for (let i = 0; i <= 200; i++) trail.add(new T.Vector3(.5 * i, 7, 0));
  assert.equal(trail.visible, true);
  const head = new T.Vector3().fromBufferAttribute(trail.strip, 0), tail = new T.Vector3().fromBufferAttribute(trail.strip, 2 * 60);
  assert.ok(Math.abs(head.x - 100) < 1e-6 && Math.abs(tail.x - 55) < .6, '45 m of it, from the aircraft back');
  assert.ok(trail.points.length < 100, 'what lies further back is let go');
  trail.add(new T.Vector3(400, 7, 0));
  assert.deepEqual([trail.points.length, trail.visible], [1, false], 'another flight, or a moment gone back to');
  trail.clear();
  assert.equal(trail.points.length, 0);
});

test('the map draws the flight\'s own forecast where it has a fresh one, from the aircraft as it is shown', () => {
  const calls = [];
  const scene = Object.assign(Object.create(DroneStreetScene.prototype), {
    ego: {position: new T.Vector3(12, 7, -40)}, landingGuideVisible: false,
    path: {follow: (...args) => calls.push(['follow', ...args]), show: (...args) => calls.push(['show', ...args])}});
  // Made at 20.0 s for a flight at 7.2 m then; the aircraft is shown as it is at 20.1 s.
  const forecast = {time_s: 20, altitude_m: 7.2, interval_s: .25, points: Array.from({length: 20}, (_, i) => [40 + 1.5 * (i + 1), 12, 7.2 + .1 * (i + 1), 0])};
  scene.setForecast(forecast);
  const motion = {north: 6, east: 0, up: 0, turn: 0, course: 0};
  scene.drawPath({time_s: 20.1, north_m: 40.6, east_m: 12, height_m: 7.3, forecast_motion: motion});
  const [kind, points, origin, seconds] = calls.pop();
  assert.equal(kind, 'follow');
  assert.equal(origin, scene.ego.position);
  assert.deepEqual(points[0], [0, 0, 0]);
  assert.deepEqual(points[1].map(v => Math.round(v * 1000) / 1000), [0, .1, -1.5], 'east, up and south of the aircraft: a height gained since the forecast was made');
  assert.ok(Math.abs(seconds[1] - .15) < 1e-9 && Math.abs(seconds.at(-1) - 4.9) < 1e-9 && points.length === 21, 'timed from the moment shown');
  // A forecast point already behind the moment shown is left out.
  scene.drawPath({time_s: 20.3, north_m: 41.8, east_m: 12, height_m: 7.3, forecast_motion: motion});
  assert.equal(calls.pop()[1].length, 20);
  // No forecast, or one made for another moment (a flight gone back to, a server that makes none): the motion in hand.
  scene.drawPath({time_s: 24, north_m: 60, east_m: 12, height_m: 7.3, forecast_motion: motion});
  assert.deepEqual(calls.pop().slice(0, 2), ['show', motion]);
  scene.setForecast({time_s: 24, interval_s: .25, points: []});
  assert.equal(scene.forecast, null);
  scene.drawPath({time_s: 24, north_m: 60, east_m: 12, height_m: 7.3, forecast_motion: motion});
  assert.deepEqual(calls.pop().slice(0, 2), ['show', motion]);
  // While a landing is guided the path is not drawn.
  scene.setForecast(forecast);scene.landingGuideVisible = true;
  scene.drawPath({time_s: 20.1, north_m: 40.6, east_m: 12, height_m: 7.3, forecast_motion: motion});
  assert.deepEqual(calls.pop().slice(0, 2), ['show', null]);
});

test('the flight is flown in the wind that is set, and the reality view is told the forecast and the wind', () => {
  const windows = read('user_application/web/domains/drone/reality_view/block_comparison.js');
  const studio = read('user_application/web/domains/drone/reality_view/studio.js');
  const receiver = read('user_application/web/domains/drone/reality_view/receiver.js');
  const panel = read('user_application/web/domains/drone/reality_view/street_panel.js');
  const map = read('digital_twin/visualization/web/drone_street_scene.js');
  const css = read('user_application/web/domains/drone/reality_view/street_view.css');
  assert.match(windows, /<label>\$\{t\('바람','Wind'\)\}<select class="adt-select" data-wind>/);
  assert.match(windows, /<label>\$\{t\('풍향','Wind from'\)\}<select class="adt-select" data-wind-from>/);
  assert.match(windows, /this\.wind\.value=asked in WIND_SPEEDS\?asked:'calm';/, 'still air unless a wind is chosen');
  assert.match(windows, /for\(const control of \[this\.trial,this\.weather,this\.cameraMode,this\.level,this\.traffic,this\.wind,this\.windFrom,this\.pilot,this\.record\]\)/,
    'set before the flight, like the rest');
  assert.match(studio, /\.\.\.\(WIND_SPEEDS\[this\.block\.wind\.value\]\?\.mps\?\{wind:\{speed_mps:WIND_SPEEDS\[this\.block\.wind\.value\]\.mps,from_deg:Number\(this\.block\.windFrom\.value\)\}\}:\{\}\)/);
  assert.match(windows, /for\(const made of \[a\.forecast,b\.forecast,head\?\.forecast,live\?\.forecast\]\)\n\s+if\(made&&made\.time_s<=shownAt\+\.06&&\(!forecast\|\|made\.time_s>forecast\.time_s\)\)forecast=made;/,
    'the newest forecast made by the moment the aircraft is drawn for');
  assert.match(windows, /manual:Boolean\(state\.urban_course\?\.manual\),forecast,wind:head\?\.wind\?\?a\.wind\?\?null,/);
  assert.match(receiver, /aircraftForecast=d\.forecast\?\?null;street\.setWind\(d\.wind\?\?null\);/);
  assert.match(receiver, /street\.setForecast\(received\.intent\?\?null\);/, 'the path ahead is drawn from the intent the messages carry');
  assert.match(panel, /<output class="street-wind" data-wind hidden>\$\{iconSvg\('arrow',\{size:16\}\)\}<span><\/span><\/output>/);
  assert.match(panel, /this\.windArrow=this\.el\('\[data-wind\] svg'\)/);
  assert.match(panel, /if\(this\.windChip&&!this\.windChip\.hidden\)this\.windArrow\.style\.transform='rotate\('\+\(bearing\+this\.windFrom\+180\)\+'deg\)';/,
    'the arrow points the way the wind blows, across the map as it is turned');
  assert.match(css, /body\[data-comparison=true\] \.street-wind \{ top:auto; bottom:190px; right:14px; \}/);
  // A status chip: it fades in and out, and not at all with reduced motion.
  assert.match(css, /\.street-panel :is\(\.street-wind,\.street-alert\)\[hidden\] \{ opacity:0; translate:0 -4px; \}/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\) \{ \.street-panel :is\(\.street-wind,\.street-alert\) \{ transition:none; \} \}/);
  // Over the reconstruction as a photograph only the marks are drawn, on a see-through picture above it.
  assert.match(panel, /place:canvas=>world\.before\(canvas\),/);
  assert.match(map, /new T\.WebGLRenderer\(\{canvas,antialias:true,alpha:true\}\)/);
  assert.match(map, /this\.marks=\[this\.path,this\.flown,this\.pad,this\.plumb\];\n\s+for\(const mark of this\.marks\)mark\.traverse\(node=>node\.layers\.set\(MARKS\)\);/);
  assert.match(map, /this\.scene\.background=null;this\.camera\.layers\.set\(MARKS\);\n\s+try\{this\.renderer\.setClearColor\(0x000000,0\);this\.renderer\.render\(this\.scene,this\.camera\);\}\n\s+finally\{this\.scene\.background=background;this\.camera\.layers\.enable\(0\);\}/);
});

test('a forecast that ends at a building is drawn as a warning and said in so many seconds', () => {
  const ribbon = new FlightRibbon(), origin = new T.Vector3();
  const points = [[0, 0, 0]], seconds = [0];
  for (let i = 1; i <= 10; i++) {points.push([0, 0, -1.5 * i]); seconds.push(i / 4);}   // 15 m north, then a wall
  const calm = ribbon.uniforms.stroke.value.getHex();
  ribbon.follow(points, origin, seconds, true, 0);
  assert.equal(ribbon.uniforms.stroke.value.getHex(), 0xc0392b);
  assert.deepEqual(ribbon.seconds, [1, 2], 'the beads of seconds 1 and 2');
  assert.ok(Math.abs(ribbon.uniforms.stop.value - 15) < 1e-6, 'and a ring round the end, at the wall');
  const [left, right] = row(ribbon, last);
  assert.ok(Math.abs(Math.abs(right.x - left.x) - 1.32) < 1e-6, 'its full width to the wall');
  ribbon.follow(points, origin, seconds, false, 1000);
  assert.deepEqual([ribbon.uniforms.stroke.value.getHex(), ribbon.seconds, ribbon.uniforms.stop.value], [calm, [1, 2], 0], 'clear again, its own colour');
  ribbon.follow(points, origin, seconds, true, 2000);
  ribbon.setTheme('dark');
  assert.equal(ribbon.uniforms.stroke.value.getHex(), 0xff7d6b, 'the warning keeps through a change of theme');

  const chip = {hidden: true, dataset: {}, lastElementChild: {textContent: ''}};
  const panel = Object.assign(Object.create(StreetPanel.prototype), {alertChip: chip, text: ko => ko, labels: {},
    scene: {forecast: {time_s: 20, interval_s: .25, altitude_m: 7, points: [[1.5, 0, 7, 0]], hazard: {seconds: 2.5, obstacle: '공학관'}}}});
  const pose = {time_s: 20, north_m: 0, east_m: 0, height_m: 7, forecast_motion: {north: 6, east: 0, up: 0}};
  panel.showProximity([], pose);
  assert.deepEqual([chip.hidden, chip.dataset.level, chip.lastElementChild.textContent], [false, 'close', '건물 충돌 예상 2.5초']);
  panel.scene.forecast = {...panel.scene.forecast, hazard: undefined};
  panel.showProximity([], pose);
  assert.equal(chip.hidden, true);
});

test('another aircraft is judged against where the forecast takes this one, not against a straight line', () => {
  // A drone hovering 20 m ahead at this aircraft's height.
  const other = {id: 5, label: 13, fused: true, displayAlpha: 1, world: [0, 7, -20], velocity: [0, 0, 0]};
  const pose = {time_s: 20, north_m: 0, east_m: 0, height_m: 7, forecast_motion: {north: 6, east: 0, up: 0}};
  const judged = forecast => StreetPanel.prototype.proximity.call({scene: {forecast}}, [other], pose).get(5)?.level ?? null;
  const path = at => ({time_s: 20, interval_s: .25, altitude_m: 7, points: Array.from({length: 20}, (_, i) => at((i + 1) / 4))});
  assert.equal(judged(null), 'near', 'carried on at 6 m/s it passes within 6 m in under four seconds');
  assert.equal(judged(path(t => [6 * t, 0, 7, 0])), 'near', 'and so says a forecast that flies straight on');
  // A turn in hand takes it clear: 6 m/s on a circle of 6 m to the east.
  assert.equal(judged(path(t => [6 * Math.sin(t), 6 * (1 - Math.cos(t)), 7, 0])), null);
  // A stop in hand keeps it 14 m short.
  assert.equal(judged(path(t => [Math.min(6, 6 * t), 0, 7, 0])), null);
  // Climbing over it by 8 m.
  assert.equal(judged(path(t => [6 * t, 0, 7 + Math.min(8, 4 * t), 0])), null);
  // Close: within 4 m in the next two and a half seconds.
  const closer = {...other, world: [0, 7, -13]};
  assert.equal(StreetPanel.prototype.proximity.call({scene: {forecast: path(t => [6 * t, 0, 7, 0])}}, [closer], pose).get(5).level, 'close');
  // A forecast made for another moment is not used.
  assert.equal(judged({...path(t => [0, 0, 7, 0]), time_s: 3}), 'near');
});
