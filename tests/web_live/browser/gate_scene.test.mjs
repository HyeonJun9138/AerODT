// The deck round an aircraft somebody flies by hand (vdt_gate_scene.js): who sits in it, its charging cable, the carrier
// under it, the doors of the lift and the crew of its stand.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const repo = new URL('../../../', import.meta.url);
registerHooks({resolve(specifier, context, next) {
  return next(specifier.startsWith('/visualization/') ? new URL('visualization/web/' + specifier.slice(15), repo).href : specifier, context);
}});
globalThis.fetch = () => new Promise(() => {});
const {GateScene} = await import(new URL('solutions/aam/flight_simulation/ui/vdt_gate_scene.js', repo));

const C = {Math: {toDegrees: v => v, toRadians: v => v}, Cartographic: {fromCartesian: p => p},
  Cartesian3: {distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y)}};
// A walk whose pilot comes out of the lounge first (boarding_staff.js pilotRun).
const boarding = {release_s: [4], lounge: {gather: [[0, 0]]}, path: [[0, 0], [0, 1], [0, 2]], distances_m: [0, 10, 12], walk_mps: 1.2,
  walk_s: 10, enter_s: 1, exterior_limit_m: 12, duration_s: 30, crew: {at_post_s: 1}};
function room(id, options = {}) {
  const nodes = {}, crew = {out: new Map(), told: [], pose: null, at() {}, tell(rows) {this.told.push(rows);},
    atStair(owner, port, gate) {this.stair = port ? port + ':' + gate : null;}, cable() {return this.pose;}};
  const model = {ready: true, getNode: name => nodes[name] ??= {show: false, aerodtSized: true}};
  const detail = {};
  const view = {C, view: 'chase', map: {scene: {primitives: {add: v => v, remove() {}}}}, model: {id, visual_scale: 1, ...options}, decks: [{id: 'VP', top: 30}],
    frameHeight: 30, dronePosition: {longitude: 127, latitude: 37}, site: {deck: {}}, toWorld: () => ({}), droneModel: () => model,
    gateProfile: {occupant_nodes: ['seat_1', 'seat_2'], pilot_node: 'pilot', charging_port: {forward_m: 1, right_m: .8, height_m: 1.1}},
    vertiports: {crew, layers: [{facilityDetail: detail, chargerCabinet: () => null}]}};
  return {view, nodes, crew, detail, scene: new GateScene(view, {VP: {}})};
}
const state = (stage, more = {}) => ({time_s: 10, north_m: 0, east_m: 0, heading_deg: 0,
  ground_service: {stage, start_s: 0, vertiport: 'VP', gate: 'G1', charger: 'C1', on_board: 0, passengers: 0, ...more}});

test('the live marshal receives the pilot route and the other aircraft on this deck',()=>{
  const {view,scene,crew}=room('joby_s4'),drive={bearing_deg:58,remaining_m:17};
  const position={longitude:127,latitude:37.0001};
  view.peers={peers:new Map([['B',{position,gate:{deck:'VP'}}],['C',{position,gate:{deck:'other'}}]])};
  let last;
  crew.at=(time,pilot,nearby)=>{last={time,pilot,nearby};};
  scene.update(state('gate_out',{drive}));
  assert.equal(last.pilot.drive,drive);
  assert.equal(last.pilot.stand,'G1');
  assert.equal(last.nearby.length,1);
  assert.deepEqual(last.nearby[0].point,[127,37.0001]);
  scene.update(state('service'));
  assert.equal(last.pilot,null);
  const peer=new GateScene(view,{},[],{peer:true});
  peer.update(state('taxi_in'));
  assert.equal(peer.deck,'VP');
  peer.update(state('air'));
  assert.equal(peer.deck,null,'an overflight is not conflicting traffic on the deck');
  peer.destroy();
});

test('every aircraft on skids has its own fit on the carrier, a KP-2A that of its skid version', () => {
  assert.equal(room('volocity', {on_skids: true}).scene.liftedAs, 'volocity');
  assert.equal(room('projectairsim_airtaxi', {on_skids: true}).scene.liftedAs, 'projectairsim_airtaxi');
  assert.equal(room('kp2a_v04').scene.liftedAs, 'kp2a_skid');
});

test('the cable is there from the request on, green once it is plugged in, white when the battery is full', () => {
  const {scene} = room('joby_s4'), asked = [];
  scene.cable.update = (...args) => asked.push(args);
  const last = () => asked.at(-1);
  scene.update(state('service'));
  assert.equal(last()[0], null);
  scene.update(state('charging', {plugged: false}));
  assert.equal(last()[0].state, 'connecting');
  scene.update(state('charging', {plugged: true}));
  assert.equal(last()[0].state, 'charging');
  assert.equal(last()[0].profile.height_m, 1.1, 'into the port of this airframe');
  scene.update(state('charged'));
  assert.equal(last()[0].state, 'complete');
  // Taken out by the hand that brought it, after the pilot has asked for it.
  scene.crew.pose = {row: {charger_id: 'C1'}, action: 'stow'};
  scene.update(state('service'));
  assert.equal(last()[1].action, 'stow');
});

test('the seat of the pilot is empty until the pilot has walked over with the passengers', async () => {
  const {scene, nodes} = room('joby_s4');
  const {pilotRun} = await import(new URL('visualization/web/boarding_staff.js', repo));
  assert.ok(pilotRun(boarding), 'the walk has a pilot');
  scene.walks = {VP: {boarding}};
  scene.update(state('gate'));
  assert.equal(nodes.pilot.show, false);
  scene.update(state('boarded', {on_board: 1}));
  assert.equal(nodes.pilot.show, true);
  assert.equal(nodes.seat_1.show, true);
  scene.walks = {VP: {}};
  scene.update(state('gate'));
  assert.equal(nodes.pilot.show, true, 'without passengers the pilot sits in it from the start');
});

test('the lift opens for this flight and for the others on the deck, and closes with the scene', () => {
  const {scene, view, detail} = room('joby_s4');
  view.peers = {peers: new Map([['p', {gate: {walkers: {lift: {position: {x: 50, y: 0}, opening: .4}}}}], ['q', {}]])};
  scene.walkers = {lift: {position: {x: 0, y: 0}, opening: .7}, destroy() {}};
  assert.equal(detail.liftAt({x: 1, y: 0}), .7);
  assert.equal(detail.liftAt({x: 51, y: 0}), .4);
  assert.equal(detail.liftAt({x: 25, y: 0}), 0);
  scene.destroy();
  assert.equal(detail.liftAt, null);
});

test('another pilot on this deck neither takes the lift nor speaks for the crew of this flight', () => {
  const {view, crew, detail} = room('joby_s4'), mine = detail.liftAt;
  const peer = new GateScene(view, {}, [], {peer: true});
  assert.equal(detail.liftAt, mine);
  peer.destroy();
  assert.equal(detail.liftAt, mine);
  assert.deepEqual(crew.told, []);
});
