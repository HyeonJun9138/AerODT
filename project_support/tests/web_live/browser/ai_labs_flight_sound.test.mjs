// AI Labs' flights are heard (2026-12-09 sound plan, G15): the drone over the field and between the campus
// buildings through the drone studio's own engine, each with the recording of its own place under it.
// What the engine does with a frame is drone_sound_engine.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';

const repo = new URL('../../../../', import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('/visualization/')) return next(new URL('digital_twin/visualization/web/' + specifier.slice(15), repo).href, context);
    return next(specifier, context);
  },
});
const M = await import(new URL('digital_twin/visualization/web/drone_sound_model.js', repo).href);
const {DroneSound} = await import(new URL('digital_twin/visualization/web/drone_sound.js', repo).href);
const {RealityFlightSound, cameraEar, scenePlace, sceneLook} = await import(new URL('user_application/web/domains/drone/reality_view/flight_sound.js', repo).href);
const {SETTINGS_KEY, soundSettingsOf} = await import(new URL('user_application/web/shell/sound/sound_settings.js', repo).href);

test('each scene of AI Labs has the recording of its own place, and fewer birds where there is less green', () => {
  const beds = place => Object.keys(M.ambience({place, time: 'afternoon'}).beds).filter(id => M.ambience({place, time: 'afternoon'}).beds[id] > 0);
  assert.deepEqual(beds('field'), ['AMB_field', 'AMB_city_far']);
  assert.deepEqual(beds('deck'), ['AMB_vertiport', 'AMB_city_far']);
  assert.deepEqual(beds('campus'), ['AMB_campus', 'AMB_city_far']);
  assert.deepEqual(beds('street'), ['AMB_city_near', 'AMB_city_far']);
  const birds = place => M.ambience({place, time: 'morning'}).birds_per_minute;
  assert.equal(birds('campus'), birds('field'));
  assert.ok(birds('street') < birds('campus') && birds('street') > 0);
  // Evening insects belong to grass, not to pavement.
  assert.ok(M.ambience({place: 'campus', time: 'night'}).insects_level > 0);
  assert.equal(M.ambience({place: 'street', time: 'night'}).insects_level, 0);
  assert.equal(scenePlace({environment: 'field'}), 'field');
  assert.equal(scenePlace({environment: 'day', course: {id: 'campus_lakeside'}}), 'campus');
  assert.equal(scenePlace({environment: 'dusk'}), 'street');
  assert.deepEqual(sceneLook('dusk'), {time: 'sunset', weather: 'fair'});
  assert.deepEqual(sceneLook('overcast'), {time: 'afternoon', weather: 'cloudy'});
});

test('the picture\'s eye is the ear: a three.js camera placed in the flight\'s own frame', () => {
  // three.js: x east, y up, z south. The aircraft is drawn lifted by the ground's height; only the offset counts.
  const state = {north_m: 100, east_m: 20, altitude_m: 7, heading_deg: 90};
  const craft = {position: {x: 20, y: 30, z: -100}};
  // 6 m east, 3 m up and 8 m south of the aircraft, looking north-west.
  const looking = Math.SQRT1_2, camera = {position: {x: 26, y: 33, z: -92}, matrixWorld: {elements: [1, 0, 0, 0, 0, 1, 0, 0, looking, 0, looking, 0, 0, 0, 0, 1]}};
  const ear = cameraEar(camera, craft, state);
  assert.deepEqual([ear.north_m, ear.east_m, ear.up_m, ear.onboard], [92, 26, 10, false]);
  assert.ok(Math.abs(ear.facing_deg - 315) < 1e-9, `looking north-west: ${ear.facing_deg}`);
  // A camera with no matrix yet faces the way the aircraft does; with nothing to stand on there is no ear.
  assert.equal(cameraEar({position: camera.position}, craft, state).facing_deg, 90);
  assert.equal(cameraEar(null, craft, state), null);
  assert.equal(cameraEar(camera, {position: {x: NaN, y: 0, z: 0}}, state), null);
  // Through the sound model: as far off as the camera is, and on the side of the picture it is drawn on.
  const spread = M.propagation(state, ear);
  assert.ok(Math.abs(spread.distance_m - Math.hypot(8, 6, 3)) < 1e-9);
  assert.ok(spread.pan > 0 && spread.pan < .3, 'the aircraft is a little right of where this camera looks');
  // The same place looking north: the aircraft, north-west of it, is well to the left.
  const north = cameraEar({position: camera.position, matrixWorld: {elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]}}, craft, state);
  assert.equal(north.facing_deg, 0);
  assert.ok(Math.abs(M.propagation(state, north).pan + .6) < 1e-9);
});

test('the studio\'s sound: the scene names the aircraft and the place, the levels are the page\'s one set', () => {
  const calls = [];
  class Sound {
    constructor() {this.settings = null;}
    apply(settings) {this.settings = settings; calls.push(['apply', Math.round(settings.master * 100), settings.enabled]);}
    setModel(model, family) {calls.push(['model', model.id, family]);}
    resetFlight() {calls.push(['reset']);}
    arm() {calls.push(['arm']); return true;}
    update(state, options) {calls.push(['update', options.view, options.place, options.look.time, Boolean(options.chaseEye)]); return true;}
    setHidden(hidden) {calls.push(['hidden', hidden]);}
    close() {calls.push(['close']);}
  }
  const kept = new Map(), window = {localStorage: {getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, String(value))}};
  const document = {defaultView: window};
  const sound = new RealityFlightSound({window, document, Sound});
  assert.deepEqual(calls.splice(0), [['apply', 80, true]], 'at the set\'s defaults the engine plays as it was made to');
  sound.setScene({model: {id: 'camera'}, environment: 'dusk', course: {id: 'campus_lakeside'}});
  assert.deepEqual(calls.splice(0), [['model', 'camera', 'multirotor'], ['reset']]);
  const state = {north_m: 0, east_m: 0, altitude_m: 5};
  assert.equal(sound.update(state, {ear: {north_m: -3, east_m: 0, up_m: 6, facing_deg: 0, onboard: false}, milliseconds: 10}), true);
  assert.deepEqual(calls.splice(0), [['update', 'chase', 'campus', 'sunset', true]]);
  assert.equal(sound.update(null, {milliseconds: 20}), false);
  sound.setScene({model: {id: 'camera'}, environment: 'overcast'});
  sound.update(state, {milliseconds: 30});
  assert.deepEqual(calls.splice(0), [['model', 'camera', 'multirotor'], ['reset'], ['update', 'chase', 'street', 'afternoon', false]]);
  // Changed anywhere (the sidebar's control), the studio follows; gone, it does not.
  soundSettingsOf(document).set({master: .3, enabled: false});
  assert.deepEqual(calls.splice(0), [['apply', 40, false]]);
  assert.equal(JSON.parse(kept.get(SETTINGS_KEY)).enabled, false);
  sound.destroy();
  soundSettingsOf(document).set({master: .6});
  assert.deepEqual(calls.splice(0), [['close']]);
  // The real player takes the drone and a named place: nothing is heard until a press, and nothing throws.
  const real = new DroneSound({window: {}});
  real.setModel({id: 'camera'}, 'multirotor');
  assert.equal(real.profile.family, 'multirotor');
  assert.equal(real.update({altitude_m: 0}, {view: 'chase', milliseconds: 100, place: 'campus'}), false, 'no audio device yet');
  assert.deepEqual(real.apply({enabled: true, master: 1.2, aircraft: .5, ambient: 3}), {enabled: true, master: 1.2, aircraft: .5, ambient: 2});
});

test('the studio is wired to it: armed by a press, heard from the scene\'s camera, let go on leaving', () => {
  const source = readFileSync(new URL('user_application/web/domains/drone/reality_view/studio.js', repo), 'utf8');
  assert.match(source, /this\.sound = new RealityFlightSound\(\{window: this\.win, document: this\.doc\}\);/);
  assert.match(source, /this\.sound\.setScene\(\{model:this\.model,environment:'field'\}\);/);
  assert.match(source, /this\.sound\.setScene\(\{model:this\.model,environment:this\.weather,course:scene\.course\?\?null\}\);/);
  assert.match(source, /ear:scene\?cameraEar\(scene\.view\?\?scene\.camera,scene\.craft,state\):this\.scene\?\.chaseEye\?\?null/);
  assert.match(source, /for \(const kind of \['pointerdown', 'keydown'\]\) this\.win\.addEventListener\(kind, \(\) => this\.sound\.arm\(\), \{signal, capture: true\}\);/);
  assert.match(source, /this\.sound\.close\(\);\s+hideCredits\(this\.doc, PAGE\);/);
  assert.match(source, /this\.deactivate\(\);\s+this\.sound\.destroy\(\);/);
});
