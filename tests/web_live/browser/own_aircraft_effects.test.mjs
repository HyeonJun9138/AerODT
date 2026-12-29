// The lamps, the spray, the downwash and the pilot of the aircraft of the flight room, by the map's own parts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const repo = new URL('../../../', import.meta.url);
globalThis.__cabins = [];
registerHooks({resolve(specifier, context, next) {
  if (specifier === '/visualization/cabin_passengers.js') {
    return {shortCircuit: true, url: 'data:text/javascript,export const showCabin=(...given)=>globalThis.__cabins.push(given);'};
  }
  return next(specifier.startsWith('/visualization/') ? new URL('visualization/web/' + specifier.slice(15), repo).href : specifier, context);
}});
const {OwnAircraftEffects} = await import('../../../solutions/aam/flight_simulation/ui/own_aircraft_effects.js');

function room(more = {}) {
  const model = {ready: true, show: true, scale: 1.36, customShader: {uniforms: {}}, getNode: () => null};
  const washed = [];
  const view = {C: {}, model: {id: 'kp2a', aam_practice: true, aam_rotors: {nodes: [{name: 'a', exposure_channel: 0}]}}, pilotMatrix: [1],
    droneModel: () => model, wash: {update: (...given) => washed.push(given)}, view: 'chase', frame: Array(16).fill(0), ...more};
  const said = {};
  const air = {active: true, scene: {camera: 'eye'}, parameters: {tones: {daylight: .2}, precipitation: {rain: .5, snow: 0}},
    airframeLamps: {update: (...given) => {said.lamps = given;}}, precipitation: {follow: (...given) => {said.rain = given;}}};
  return {view, model, air, said, washed, effects: new OwnAircraftEffects(view)};
}

test('the lamps and the spray read the drawn model in the flight\'s own frame, for each eye with its own decks', () => {
  const decks = new Map(), {effects, view, air, said, model} = room();
  view.vertiports = {layers: [null, {pilotDetail: {ready: decks}}]};
  view.gear = {light: {on: true}};
  view.gearSpec = {kind: 'wheels'};
  effects.light(air, 1, 40);
  const [rig, camera, daylight, now, weather] = said.lamps;
  assert.equal(rig.model.modelMatrix, view.pilotMatrix, 'the nose is where the flight says, not where the mount turns the file');
  assert.ok(rig.model.ready && rig.model.show && rig.model.scale === 1.36 && rig.model.customShader === model.customShader);
  assert.ok(rig.gear === view.gear && rig.gearSpec === view.gearSpec);
  assert.deepEqual([camera, daylight, now, weather.rain], ['eye', .2, 40, .5]);
  assert.deepEqual(said.rain, [rig, decks, air.airframeLamps]);
  assert.deepEqual(rig.rotors.spinning, view.model.aam_rotors.nodes);
  air.parameters.precipitation.rain = 0;
  effects.light(air, 1, 41);
  assert.equal(said.rain[0], null, 'a dry deck throws nothing up');
  air.active = false;
  effects.light(air, 1, 42);
  assert.equal(said.lamps[0], null);
  view.droneModel = () => null;
  air.active = true;
  effects.light(air, 1, 43);
  assert.equal(said.lamps[0], null, 'nothing before the aircraft is there');
});

test('the downwash is drawn from the drives at Jamsil, never for a small drone or where it is not to be seen', () => {
  const at = room({vdt: true, flatWorld: () => ({})}), state = {time_s: 3, north_m: 0, east_m: 0, altitude_m: 1, vdt: {drives: [{}, {}, {}, {}]}};
  at.effects.downwash(state, {}, true);
  assert.equal(at.washed[0][0].length, 4);
  at.effects.downwash(state, {}, false);
  assert.equal(at.washed[1][0], null);
  const drone = room({model: {id: 'kp2_mini', propellers: []}});
  drone.effects.downwash({time_s: 1}, {}, true);
  assert.equal(drone.washed[0][0], null);
});

test('the pilot sits in the cabin at an open field, and is left to the gate\'s own scene where there is one', () => {
  globalThis.__cabins.length = 0;
  const {effects, view, model} = room({gateProfile: {eye: []}});
  effects.seatPilot({time_s: 7});
  const [[, drawn, profile, seats, options]] = globalThis.__cabins;
  assert.ok(drawn === model && profile === view.gateProfile && !seats.length && options.seconds === 7);
  assert.equal(model.aerodtPilotView(), false);
  view.view = 'pilot';
  assert.equal(model.aerodtPilotView(), true);
  view.gateScene = {};
  effects.seatPilot({time_s: 8});
  view.gateScene = null;
  view.gateProfile = null;
  effects.seatPilot({time_s: 9});
  assert.equal(globalThis.__cabins.length, 1);
});
