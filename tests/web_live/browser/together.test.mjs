import {browserResourceFile} from './web_resource_paths.mjs';
// 동시 접속 비행 (2026-12-17): the room link a flight room holds (together_link.js) and how the other pilots' poses are
// drawn (peer_aircraft.js): a little behind the newest report, between two known ones, angles the short way round,
// and a status in the operations map's words. Only where the aircraft is ever goes out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const web = name => browserResourceFile('/static/'+name);
const hook = registerHooks({resolve(id, ctx, next) {
  return next(id.startsWith('/visualization/') ? new URL('../../../visualization/web/' + id.slice(15), import.meta.url).href : id, ctx);
}});
const peers = await import(web('domains/drone/peer_aircraft.js').href).finally(() => hook.deregister());
const {TogetherLink, TOGETHER_PATH} = await import(web('domains/drone/together_link.js').href);
const {MODE_NAMES} = await import(web('domains/uam/vehicle_vdt/flight_sim_studio.js').href);

const pose = (t, changes = {}) => ({t, north_m: 0, east_m: 0, altitude_m: 0, body_m: .4, heading_deg: 0, pitch_deg: 0,
  roll_deg: 0, grounded: true, stage: 'gate', tilt: [90, 90], rpm: [0, 0], carrier: null, ...changes});

test('the ways of flying are named as the AAM panel names them', () => {
  assert.equal(MODE_NAMES.together, '동시 접속 비행');
  assert.equal(MODE_NAMES.manual, '자유 비행');
  assert.equal(MODE_NAMES.auto, '조건별 시험');
});

test('a pose between two reports is drawn straight in place and the short way round in heading', () => {
  const a = pose(0, {north_m: 0, heading_deg: 350, rpm: [0, 100]}), b = pose(100, {north_m: 10, heading_deg: 10, rpm: [200, 300]});
  const half = peers.blendPose(a, b, .5);
  assert.equal(half.north_m, 5);
  assert.ok(Math.abs(((half.heading_deg % 360) + 360) % 360) < 1e-9);
  assert.deepEqual(half.rpm, [100, 200]);
  assert.equal(peers.blendPose(a, b, 0), a);
  assert.equal(peers.blendPose(a, b, 2), b);
  // a carrier changing phase is shown as the newer report has it, not blended across
  const c1 = pose(0, {carrier: {equipment: 'K1', phase: 'approach', north_m: 4, east_m: 0, heading_deg: 0, lift_m: 0, grip: 0, travel_m: 0}});
  const c2 = pose(100, {carrier: {equipment: 'K1', phase: 'engage', north_m: 0, east_m: 0, heading_deg: 0, lift_m: 0, grip: .5, travel_m: 4}});
  assert.equal(peers.blendPose(c1, c2, .8).carrier.phase, 'engage');
});

test('a track draws a pilot DELAY_MS behind their newest report, in this page\'s clock', () => {
  const track = new peers.PoseTrack();
  assert.equal(track.at(0), null);
  // their clock is 5,000 ms behind this page's; reports a tenth of a second apart, one late by 60 ms
  track.push(pose(1000, {north_m: 0}), 6000);
  track.push(pose(1100, {north_m: 1}), 6160);
  track.push(pose(1200, {north_m: 2}), 6200);
  assert.equal(track.offset, 5000);
  assert.equal(track.at(6000 + peers.DELAY_MS + 150).north_m, 1.5);
  // never guessed ahead of the newest, nor before the oldest kept
  assert.equal(track.at(99999).north_m, 2);
  assert.equal(track.at(0).north_m, 0);
  // a report out of order is dropped
  track.push(pose(1150, {north_m: 9}), 6250);
  assert.equal(track.samples.length, 3);
});

test('a pilot\'s status is said in the operations map\'s words, without a middle dot', () => {
  assert.equal(peers.peerStatus(pose(0, {stage: 'taxi_out'})), '출발 지상이동');
  assert.equal(peers.peerStatus(pose(0, {stage: 'carrier', carrier: {phase: 'secured'}})), '스키드 체결');
  assert.equal(peers.peerStatus(pose(0, {stage: 'air', grounded: false})), '비행 중');
  assert.equal(peers.peerStatus(pose(0, {stage: null})), '지상 대기');
  for (const stage of ['gate', 'boarding', 'taxi_in', 'charging', 'departure', 'carrier'])
    for (const phase of ['approach', 'engage', 'secured', 'lift', 'loaded', 'lower', 'release', 'clear'])
      assert.ok(!peers.peerStatus(pose(0, {stage, carrier: {phase}})).includes('·'));
});

test('how far a stage is and what the rotors push are drawn between two reports, a stage that changes is not', () => {
  const at = (t, stage, elapsed_s, thrust) => pose(t, {stage, thrust, service: {on_board: 1, passengers: 2, elapsed_s}});
  const half = peers.blendPose(at(0, 'boarding', 4, [0]), at(100, 'boarding', 4.2, [100]), .5);
  assert.ok(Math.abs(half.service.elapsed_s - 4.1) < 1e-9);
  assert.deepEqual(half.thrust, [50]);
  assert.equal(peers.blendPose(at(0, 'boarding', 40, []), at(100, 'boarded', 0, []), .8).service.elapsed_s, 0);
  // a page of before 2026-12-30 sends none of it
  assert.deepEqual(peers.blendPose(pose(0), pose(100), .5).thrust, []);
});

test('only switches set by hand go out, and they set the lamps of the drawn aircraft until they are automatic again', () => {
  const lamps = () => ({values: [true, true, true, false, true], lockLanding: false, lockTaxi: false});
  assert.equal(peers.switchesOf(null), null);
  // a landing lamp lit by the dark of this screen is this screen's own affair
  assert.equal(peers.switchesOf(lamps()), null);
  const own = {...lamps(), lockTaxi: true};
  own.values[1] = false;
  assert.deepEqual(peers.switchesOf(own), [true, false, null, false]);
  const drawn = lamps();
  peers.setSwitches(drawn, [true, false, null, true]);
  assert.deepEqual([drawn.values, drawn.lockLanding, drawn.lockTaxi], [[true, false, true, true, true], false, true]);
  peers.setSwitches(drawn, undefined);
  assert.deepEqual([drawn.values.slice(0, 2), drawn.lockLanding, drawn.lockTaxi], [[true, true], false, false]);
});

test('the struts of a drawn aircraft are pressed as far as its pilot\'s', () => {
  const spec = {legs: [{name: 'main_R', static: .02, axis: [0, 1, 0]}, {name: 'main_L', static: .02, axis: [0, -1, 0]}]};
  assert.ok(Math.abs(peers.legShare(spec, 1.36, .02 * 1.36) - 1) < 1e-9);
  assert.equal(peers.legShare(spec, 1.36, 0), 0);
  assert.equal(peers.legShare(spec, 1.36, -.4), 0);
  assert.equal(peers.legShare(spec, 1.36, NaN), 1);
});

test('what goes out of this aircraft is where it is drawn, who is aboard and how far the stage is', () => {
  const view = {vdt: true, wheelHeight: () => 0, model: {clearance_m: .4}, gearDrop: .03, gear: null};
  const state = {north_m: 1, east_m: 2, altitude_m: 0, heading_deg: 3, pitch_deg: 0, roll_deg: 0, grounded: true, time_s: 12, phase: 'ready',
    rotors_rpm: [1], vdt: {tilt_from_vertical_deg: [0, 0], surface_deg: [1], drives: [{thrust_n: 12.4}]},
    ground_service: {stage: 'boarding', start_s: 10, on_board: 1, passengers: 2, vertiport: 'VP002', gate: 'G5', charger: null}};
  const sent = peers.sharedPose(view, state, 77);
  assert.ok(Math.abs(sent.body_m - .37) < 1e-9);
  assert.deepEqual(sent.service, {on_board: 1, passengers: 2, elapsed_s: 2, vertiport: 'VP002', gate: 'G5', charger: null});
  assert.deepEqual(sent.thrust, [0, 12, 0, 0]);
  const flown = peers.sharedPose(view, {...state, grounded: false, altitude_m: 90, ground_service: {...state.ground_service, stage: 'air'}}, 78);
  assert.deepEqual(flown.thrust, []);
  assert.deepEqual(flown.service, {on_board: 1, passengers: 2, elapsed_s: 2});
  const waits = peers.sharedPose(view, {...state, ground_service: {...state.ground_service, stage: 'charging', plugged: false}}, 79);
  assert.equal(waits.service.plugged, false);
  assert.ok(JSON.stringify(sent).length < 700);
});

// A WebSocket that records what it is sent and answers as the test says.
function fakeWindow() {
  const sockets = [];
  class WebSocket {
    static OPEN = 1;
    constructor(url) {this.url = String(url); this.sent = []; this.readyState = 0; sockets.push(this);}
    send(text) {this.sent.push(JSON.parse(text));}
    close() {this.readyState = 3; this.closed = true;}
    open() {this.readyState = 1; this.onopen?.();}
    answer(packet) {this.onmessage?.({data: JSON.stringify(packet)});}
    drop() {this.readyState = 3; this.onclose?.();}
  }
  let now = 0;
  return {sockets, WebSocket, URL, location: {href: 'https://aerodt.example/app'}, aerodtWorkspace: 't3',
    performance: {now: () => now}, tick: ms => {now += ms;},
    setTimeout: () => 1, clearTimeout: () => {}};
}

test('the link joins with the nickname and aircraft, sends at most ten poses a second, and leaves', async () => {
  const win = fakeWindow(), heard = [], lost = [];
  const link = new TogetherLink(win, {nickname: '현준', model: 'kp2a_v04', exterior: 'skid',
    onPeers: packet => heard.push(packet), onLost: message => lost.push(message)});
  const joining = link.join();
  const socket = win.sockets[0];
  assert.equal(socket.url, 'wss://aerodt.example' + TOGETHER_PATH + '?adt_workspace=t3');
  socket.open();
  assert.deepEqual(socket.sent, [{type: 'join', nickname: '현준', model: 'kp2a_v04', exterior: 'skid'}]);
  socket.answer({type: 'seat', seat: {id: 's1', ticket: 'abc', gate: 'G4'}, preview: {gate: 'G4'}, count: 2});
  const joined = await joining;
  assert.equal(joined.preview.gate, 'G4');
  assert.equal(link.ticket, 'abc');
  assert.equal(link.sendPose(pose(0), 1000), true);
  assert.equal(link.sendPose(pose(10), 1050), false);
  assert.equal(link.sendPose(pose(20), 1100), true);
  assert.deepEqual(socket.sent.slice(1).map(packet => packet.type), ['pose', 'pose']);
  assert.equal(link.sendLook('kp2a_v04', 'skid'), false, 'the exterior it joined with is known');
  assert.equal(link.sendLook('kp2a_v04', 'wheels'), true);
  assert.deepEqual(socket.sent.at(-1), {type: 'look', model: 'kp2a_v04', exterior: 'wheels'});
  socket.answer({type: 'peers', count: 2, capacity: 12, peers: [{id: 'p', nickname: '민수'}]});
  assert.equal(heard.length, 1);
  assert.equal(link.count, 2);
  link.close();
  assert.equal(socket.sent.at(-1).type, 'leave');
  assert.equal(socket.closed, true);
  assert.equal(link.sendPose(pose(30), 5000), false);
  assert.deepEqual(lost, []);
});

test('a pilot who chooses another exterior at the gate is drawn anew, where and how they were', () => {
  const made = [], gone = [], view = Object.create(peers.PeerAircraft.prototype);
  Object.assign(view, {peers: new Map(), add(row) {
    const peer = {id: row.id, row, track: new peers.PoseTrack(), walks: {}};
    this.peers.set(row.id, peer); made.push(row.exterior); return peer;
  }, remove(id) {gone.push(this.peers.get(id).row.exterior); this.peers.delete(id);}});
  const row = {id: 'p', nickname: '민수', model: 'kp2a_v04', exterior: 'wheels'};
  view.update({peers: [{...row, pose: pose(0)}]}, 1000);
  view.update({peers: [{...row, pose: pose(100)}]}, 1100);
  const track = view.peers.get('p').track;
  assert.deepEqual([made, gone, track.samples.length], [['wheels'], [], 2]);
  view.update({peers: [{...row, exterior: 'skid', pose: null}]}, 1200);
  assert.deepEqual([made, gone], [['wheels', 'skid'], ['wheels']]);
  assert.equal(view.peers.get('p').track, track);
  view.update({peers: []}, 1300);
  assert.equal(view.peers.size, 0);
});

test('a room that refuses is said in its own words, and one lost after joining is reported once', async () => {
  const win = fakeWindow();
  const full = new TogetherLink(win, {model: 'kp2a_v04'});
  const refused = full.join();
  win.sockets[0].open();
  win.sockets[0].answer({type: 'error', message: '빈 게이트가 없습니다. 지금 12명이 비행 중입니다.'});
  await assert.rejects(refused, {name: 'TogetherError', message: '빈 게이트가 없습니다. 지금 12명이 비행 중입니다.'});
  const lost = [];
  const link = new TogetherLink(win, {model: 'kp2a_v04', onLost: message => lost.push(message)});
  const joining = link.join();
  win.sockets[1].open();
  win.sockets[1].answer({type: 'seat', seat: {ticket: 't'}, preview: {}, count: 1});
  await joining;
  win.sockets[1].drop();
  win.sockets[1].drop();
  assert.equal(lost.length, 1);
  assert.match(lost[0], /동시 접속 연결 끊김/);
});
