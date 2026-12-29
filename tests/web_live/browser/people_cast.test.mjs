// Who is drawn for whom (people_cast.js), and the walk through a stand's lounge (passenger_boarding.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {CAST, FIGURE_LIGHT, castAsset, inCast, nativeHeight, figureScale, playClip} from '../../../visualization/web/people_cast.js';
import {walkersAt, gatherFrom, crewAt, stepsUnfold, liftOpening} from '../../../visualization/web/passenger_boarding.js';
import {partyOf, carryPlacement} from '../../../visualization/web/traveller_kit.js';
import {deckFurniture} from '../../../visualization/web/vertiport_layer.js';
import {rotateLayout} from '../../../visualization/web/vertiport_paint.js';
import {ScenarioPassengerLayer} from '../../../visualization/web/scenario_passengers.js';

const WEB = new URL('../../../visualization/web/', import.meta.url);
const library = known => id => (known.includes(id) ? {asset_id: id, uri: `/models/${id}.glb`, size_m: id.startsWith('aerodt_') ? 1.7 : 2.7} : null);

test('each person of a pool is a figure of the cast for the part they play, and the schedule\'s own body without the cast', () => {
  const everyone = library([...CAST.passenger, ...CAST.crew, ...CAST.staff, ...CAST.officer, 'kenney_blocky_person_a']);
  assert.equal(CAST.passenger.length, 8);
  assert.deepEqual(Array.from({length: 9}, (_, i) => castAsset(everyone, 'passenger', i, 'kenney_blocky_person_a').asset_id),
    [...CAST.passenger, CAST.passenger[0]], 'a party is different people, in turn');
  assert.equal(castAsset(everyone, 'crew', 3, 'kenney_blocky_person_a').asset_id, CAST.crew[1]);
  assert.equal(castAsset(everyone, 'staff', 0, 'kenney_blocky_person_a').asset_id, 'aerodt_staff_01');
  assert.equal(castAsset(everyone, 'nobody-knows', 0, 'kenney_blocky_person_a').asset_id, CAST.passenger[0]);
  const before = library(['kenney_blocky_person_a']);
  assert.equal(castAsset(before, 'passenger', 2, 'kenney_blocky_person_a').asset_id, 'kenney_blocky_person_a');
  assert.equal(castAsset(library([]), 'passenger', 0, 'kenney_blocky_person_a'), null);
  assert.equal(castAsset(null, 'passenger', 0, 'x'), null);
});

test('a figure of the cast is drawn at its own stature; a blocky one is scaled from its 2.7 units', () => {
  const made = {asset_id: 'aerodt_person_02', size_m: 1.64}, blocky = {asset_id: 'kenney_blocky_person_a', size_m: 2.7};
  assert.ok(inCast(made) && !inCast(blocky) && !inCast(null));
  assert.equal(nativeHeight(made), 1.64);
  assert.equal(nativeHeight(blocky), 2.7);
  assert.equal(figureScale(blocky, 1.75, 4), 1.75 / 2.7);
  const scales = Array.from({length: 11}, (_, i) => figureScale(made, 1.75, i));
  assert.ok(scales.every(scale => Math.abs(scale - 1) <= 0.0251), 'its own height, a little varied');
  assert.ok(new Set(scales).size > 5, 'and not all the same');
});

test('figures are lit as the aircraft and the buildings are: without the display\'s guess at their surroundings', async () => {
  assert.deepEqual(FIGURE_LIGHT, {environmentMapOptions: {enabled: false}});
  assert.ok(Object.isFrozen(FIGURE_LIGHT));
  for (const file of ['passenger_boarding.js', 'scenario_passengers.js', 'terminal_people.js']) {
    const source = await readFile(new URL(file, WEB), 'utf8');
    assert.match(source, /fromGltfAsync\(\{[^}]*\.\.\.FIGURE_LIGHT/s, `${file} lights its people that way`);
  }
});

test('one skin evaluation uses the final pose of each person, with ordinary direct calls and version fallback',()=>{
  const C={VERSION:'1.143.0',ModelAnimationLoop:{REPEAT:1}};
  const rig=()=>{
    const hits=[];
    const sceneGraph={_runtimeSkins:[{}],pose:0,updateJointMatrices(){hits.push(this.pose);},
      update(state,animate){
        for(let i=0;i<22;i++){
          this.pose=state.offset+i;
          if(animate)this.updateJointMatrices();
          if(state.fail)throw Error('interrupted');
        }
        return this.pose;
      }};
    return {hits,model:{ready:true,sceneGraph,activeAnimations:{add(){}}}};
  };
  const a=rig(),b=rig(),graph=a.model.sceneGraph,updateJoints=graph.updateJointMatrices;
  playClip(C,a,'walk',0);playClip(C,a,'idle',1);
  assert.equal(graph.update({offset:20},true),41);
  graph.update({offset:42},false);
  assert.deepEqual(a.hits,[41]);
  graph.updateJointMatrices();
  assert.throws(()=>graph.update({offset:1,fail:true},true),/interrupted/);
  assert.equal(graph.updateJointMatrices,updateJoints);
  graph.update({offset:80},true);
  assert.deepEqual(a.hits,[41,63,101]);
  playClip({...C,VERSION:'1.144.0'},b,'walk',0);
  b.model.sceneGraph.update({offset:0},true);
  assert.equal(b.hits.length,22);
});

test('a slot plays one clip at a time, at the seconds it is told, and falls back when a figure has no such clip', () => {
  const C = {ModelAnimationLoop: {REPEAT: 'repeat'}};
  const player = clips => {
    const playing = [];
    return {playing, activeAnimations: {removeAll() {playing.length = 0;},
      add(options) {if (!clips.includes(options.name)) throw new Error('no clip'); playing.push(options); return options;}}};
  };
  const animations = player(['walk', 'idle', 'sit']), slot = {model: {ready: true, activeAnimations: animations.activeAnimations}};
  playClip(C, slot, 'walk', 0.5);
  assert.equal(animations.playing.length, 1);
  assert.equal(animations.playing[0].name, 'walk');
  assert.equal(animations.playing[0].loop, 'repeat');
  assert.equal(animations.playing[0].animationTime(2), 0.25, 'the fraction of the clip the seconds are');
  playClip(C, slot, 'walk', 1.5);
  assert.equal(animations.playing.length, 1, 'the same clip is not started again');
  assert.equal(animations.playing[0].animationTime(2), 0.75);
  playClip(C, slot, 'sit', 3);
  assert.deepEqual(animations.playing.map(item => item.name), ['sit'], 'changing clip replaces the one that was playing');
  playClip(C, slot, 'signal', 0);
  assert.deepEqual(animations.playing.map(item => item.name), ['idle'], 'a traveller asked to signal stands');
  const blocky = player(['walk']), old = {model: {ready: true, activeAnimations: blocky.activeAnimations}};
  playClip(C, old, 'idle', 0);
  assert.deepEqual(blocky.playing.map(item => item.name), ['walk'], 'a figure with one clip keeps it');
  const loading = {model: {ready: false}};
  playClip(C, loading, 'walk', 1);
  assert.equal(loading.clip, undefined, 'nothing is asked of a model that is not ready');
});

// A stand at 37 N: metres east and north of it as degrees.
const LAT = 37, DEG = 1 / 111320;
const at = (east, north) => [127 + east * DEG / Math.cos(LAT * Math.PI / 180), LAT + north * DEG];
const metres = point => [(point.longitude - 127) / DEG * Math.cos(LAT * Math.PI / 180), (point.latitude - LAT) / DEG];
const near = (point, east, north, slack = 1e-3) => {
  const [e, n] = metres(point);
  assert.ok(Math.hypot(e - east, n - north) < slack, `${e.toFixed(3)}, ${n.toFixed(3)} is not ${east}, ${north}`);
};

test('a boarding party waits in the lounge and each walks out to be at the door when released', () => {
  const schedule = {count: 2, path: [at(0, 0), at(0, 10)], distances_m: [0, 10], walk_mps: 1, walk_s: 10, enter_s: 1,
    release_s: [2, 5], duration_s: 18, height_m: 1.75,
    lounge: {queue: [at(0, -3), at(3, -4)], queue_bearing_deg: 15, duration_s: 5}};
  let state = walkersAt(schedule, -3);
  assert.equal(state.active, false);
  state = walkersAt(schedule, -2);
  for (const person of state.passengers) {
    assert.ok(person.visible && person.waiting && !person.walking && !person.boarded);
    assert.equal(person.heading, 15, 'facing the way the queue faces');
    assert.equal(person.stride_s, 0);
  }
  near(state.passengers[0], 0, -3);
  near(state.passengers[1], 3, -4);
  // the first is three metres from the door: at one metre a second they set off three seconds before their release
  state = walkersAt(schedule, 0.5);
  const first = state.passengers[0];
  assert.ok(first.walking && !first.waiting && first.visible);
  near(first, 0, -1.5);
  assert.ok(Math.abs(first.stride_s - 1.5) < 1e-9, 'a stride that began when they set off');
  assert.ok(state.passengers[1].walking, 'the second, five metres away, set off five seconds before theirs');
  const earlier = walkersAt(schedule, -0.5);
  assert.ok(earlier.passengers[0].walking && earlier.passengers[1].waiting, 'each sets off in their own time');
  near(earlier.passengers[0], 0, -2.5);
  near(walkersAt(schedule, 2 - 1e-6).passengers[0], 0, 0, 1e-3);
  near(walkersAt(schedule, 2).passengers[0], 0, 0, 1e-9);
  assert.equal(walkersAt(schedule, 2).passengers[0].waiting, undefined, 'from their release they are on the deck as the schedule has them');
  near(walkersAt(schedule, 6).passengers[0], 0, 4, 1e-6);
  // a schedule without a lounge is read as it always was
  const bare = {...schedule, lounge: undefined};
  assert.equal(walkersAt(bare, 0.5).passengers[0].visible, false);
  assert.equal(walkersAt(bare, 18.5).active, false);
});

test('arriving people carry on through the lounge to the stair and down, a little after the schedule ends', () => {
  const schedule = {count: 1, alighting: true, path: [at(0, 10), at(0, 0)], distances_m: [0, 10], walk_mps: 1, walk_s: 10, enter_s: 1,
    release_s: [1], duration_s: 12, height_m: 1.75,
    lounge: {path: [at(0, 0), at(0, -2), at(2, -2)], distances_m: [0, 2, 4], height_offsets_m: [0, 0, -1.9], duration_s: 4}};
  const walking = walkersAt(schedule, 6).passengers[0];
  near(walking, 0, 5, 1e-6);
  assert.equal(walking.height_offset_m, 0);
  let person = walkersAt(schedule, 12).passengers[0];      // one second into the lounge
  assert.ok(person.visible && person.walking);
  near(person, 0, -1);
  assert.equal(person.height_offset_m, 0);
  assert.ok(Math.abs(person.heading - 180) < 1e-6 || Math.abs(person.heading + 180) < 1e-6, 'walking in, southward');
  assert.equal(person.stride_s, 11, 'still in the stride of the walk across the deck');
  person = walkersAt(schedule, 14).passengers[0];          // three seconds in: half way down the stair
  near(person, 1, -2);
  assert.ok(Math.abs(person.height_offset_m + 0.95) < 1e-9);
  assert.equal(walkersAt(schedule, 14).active, true, 'the schedule ended at 12 s; its people are still on the stair');
  assert.equal(walkersAt(schedule, 16.9).active, true);
  assert.equal(walkersAt(schedule, 17.1).active, false);
  assert.equal(walkersAt({...schedule, lounge: undefined}, 12.5).active, false);
});

test('a stand with a lounge is drawn as its lounge, turned the way the layout says, and painted on the apron', () => {
  const lounge = {center_m: [10, 5], size_m: [9.6, 5.2], height_m: 3.6, bearing_deg: 127,
    corners_m: [[5, 9], [13, 3], [15, 1], [7, 7]], door_m: [9, 6], outside_m: [9, 6.5], door_width_m: 1.8};
  const layout = {boarding_points: [{id: 'B1', gate: 'G1', center_m: [8, 6], size_m: [3.6, 2.6], height_m: 2.8, lounge},
    {id: 'B2', gate: 'G2', center_m: [-8, 6], size_m: [3.6, 2.6], height_m: 2.8}], chargers: []};
  const {boarding} = deckFurniture(layout);
  assert.deepEqual(boarding[0], {id: 'B1', gate: 'G1', centre: [10, 5], size: [9.6, 5.2], height: 3.6, kind: 'lounge', bearing: 127});
  assert.deepEqual(boarding[1], {id: 'B2', gate: 'G2', centre: [-8, 6], size: [3.6, 2.6], height: 2.8, kind: 'core'},
    'a layout made before lounges draws its core as before');
  const turned = rotateLayout({...layout, fatos: [], gates: [], nodes: [], edges: []}, 90).boarding_points[0].lounge;
  const length = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  assert.ok(Math.abs(length(turned.corners_m[0], turned.corners_m[1]) - length(lounge.corners_m[0], lounge.corners_m[1])) < 1e-9, 'turned, not stretched');
  assert.ok(Math.abs(length(turned.door_m, turned.outside_m) - 0.5) < 1e-9);
  assert.notDeepEqual(turned.center_m, lounge.center_m);
});

test("a day keeps an arrival it has finished with until its people are down the lounge's stair, and nothing else", async () => {
  class Point {constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});} static fromDegrees(x, y, z) {return new Point(x, y, z);}
    static distance(a, b) {return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);}}
  const C = {Cartesian3: Point, PrimitiveCollection: class {}};
  const scene = {primitives: {add: x => x, remove: () => {}}, camera: {positionWC: new Point()}};
  const arrival = (elapsed, flight, more = {}) => ({aircraft_id: 'A', flight_id: flight, phase: 'alighting', elapsed_s: elapsed, deck_m: 0,
    walk: {count: 1, alighting: true, path: [at(0, 10), at(0, 0)], distances_m: [0, 10], release_s: [1], walk_mps: 1, walk_s: 10, enter_s: 1, duration_s: 12,
      lounge: {path: [at(0, 0), at(0, -2), at(2, -2)], distances_m: [0, 2, 4], height_offsets_m: [0, 0, -1.9], duration_s: 4}, ...more}});
  let answer = {state_time: 100, time_s: 10, aircraft: [arrival(11.5, 'F1'), arrival(11.5, 'F2', {lounge: undefined}),
    {...arrival(11.5, 'F3'), phase: 'boarding', walk: {...arrival(0, 'F3').walk, alighting: false}}]};
  const layer = new ScenarioPassengerLayer(C, scene, {load: async () => answer, displayAnchor: () => ({time: 100, epoch: 1})});
  layer.setShown(true);
  await layer.refresh();
  assert.equal(layer.walks.length, 3);
  answer = {state_time: 102, time_s: 12, aircraft: []};      // the day's schedules have ended: it names none of them now
  await layer.refresh();
  assert.deepEqual(layer.walks.map(walk => [walk.flight_id, walk.elapsed_s]), [['F1', 13.5]], "the arrival with a lounge is carried on by the day's own clock");
  answer = {state_time: 105, time_s: 15, aircraft: []};
  await layer.refresh();
  assert.deepEqual(layer.walks.map(walk => walk.elapsed_s), [16.5], 'still on the stair: 12 s of schedule and 4 s of lounge');
  answer = {state_time: 106, time_s: 16, aircraft: []};
  await layer.refresh();
  assert.equal(layer.walks.length, 0, 'and gone once they are down');
});

test('the party comes up in the lift before the boarding and walks to its places; nobody is drawn before their car', () => {
  const schedule = {count: 2, path: [at(0, 0), at(0, 10)], distances_m: [0, 10], walk_mps: 1, walk_s: 10, enter_s: 1,
    release_s: [2, 5], duration_s: 18, height_m: 1.75,
    lounge: {queue: [at(0, -3), at(3, -4)], queue_bearing_deg: 15, duration_s: 5,
      gather: [{path: [at(5, -8), at(5, -3), at(0, -3)], distances_m: [0, 5, 10], appear_s: -240},
        {path: [at(5, -8), at(5, -4), at(3, -4)], distances_m: [0, 4, 6], appear_s: -195}]}};
  assert.equal(gatherFrom(schedule), -240);
  assert.equal(walkersAt(schedule, -241).active, false, 'not before the first car comes up');
  let state = walkersAt(schedule, -237);
  assert.ok(state.passengers[0].visible && state.passengers[0].walking);
  near(state.passengers[0], 5, -5);
  assert.equal(state.passengers[1].visible, false, 'the second is still below, on the next car');
  state = walkersAt(schedule, -192);
  near(state.passengers[1], 5, -5);
  near(state.passengers[0], 0, -3);
  assert.ok(state.passengers[0].waiting, 'the first is in the queue by now');
  assert.equal(gatherFrom({...schedule, alighting: true}), 0, 'people getting off do not gather');
});

test('each lift load rises together before walking out one by one, then waits at its own spot',()=>{
  const inside=at(0,0),door=at(0,1),queue=[at(0,4),at(0,5),at(0,6),at(0,7)];
  const b={count:4,path:[door,at(0,10)],distances_m:[0,9],walk_s:9,walk_mps:1,release_s:[2,5,8,11],duration_s:30,enter_s:1,
    lounge:{lift:{inside,door},height_offsets_m:[0,-2],queue,gather:queue.map((p,i)=>({
      path:[inside,door,p],distances_m:[0,1,i+4],appear_s:[-600,-599.1,-598.2,-555][i]}))}};
  const atTime=t=>walkersAt(b,t).passengers;
  assert.ok(atTime(-601).every(p=>!p.visible));
  assert.equal(liftOpening(b,-600),0);
  assert.equal(liftOpening(b,-597),1);
  assert.equal(liftOpening(b,-595),1);
  assert.equal(liftOpening(b,-593),0);
  const arriving={...b,alighting:true,release_s:[0],walk_s:10,
    lounge:{...b.lounge,down:['lift'],lift_path:{distances_m:[0,3,4]}}};
  assert.equal(liftOpening(arriving,13),1);
  assert.equal(liftOpening(arriving,15),0);
  const rising=atTime(-598.75);
  assert.ok(rising.slice(0,3).every(p=>p.waiting && p.height_offset_m===-1));
  assert.equal(new Set(rising.slice(0,3).map(p=>p.longitude)).size,3);
  assert.equal(rising[3].visible,false);
  const exit=atTime(-596.5);
  assert.ok(exit[0].walking && exit[1].waiting && exit[2].waiting);
  assert.equal(exit[0].height_offset_m,0);
  atTime(-60).forEach((p,i)=>{assert.ok(p.waiting);near(p,0,i+4);});
});

test('a hand walks out of the lounge to the stair, stands facing the hatch while people board, and goes back in', () => {
  const schedule = {count: 2, release_s: [2, 5], duration_s: 30, walk_mps: 1.15,
    crew: {path: [at(0, 0), at(0, 7)], distances_m: [0, 7], walk_mps: 1.4, face: at(3, 7)}};
  assert.equal(crewAt(schedule, -1), null);
  let at1 = crewAt(schedule, 2.5);
  assert.ok(at1.walking && at1.action === 'walk');
  near(at1, 0, 3.5);
  at1 = crewAt(schedule, 10);
  assert.ok(!at1.walking && ['idle', 'signal'].includes(at1.action));
  near(at1, 0, 7);
  assert.ok(Math.abs(at1.heading - 90) < 0.5, 'facing the hatch, east of them');
  // back in once the stair is folded (it is folded 1.2 s before the schedule ends)
  assert.ok(!crewAt(schedule, 28.7).walking, 'still beside the stair while it folds');
  at1 = crewAt(schedule, 28.8 + 2.5);
  assert.ok(at1.walking);
  near(at1, 0, 3.5);
  assert.ok(Math.abs(at1.heading - 180) < 0.5, 'walking back the way they came');
  assert.equal(crewAt(schedule, 28.8 + 5.1), null, 'and gone back in');
  assert.equal(crewAt({...schedule, crew: undefined}, 10), null);
});

test('the stair folds out after the hatch opens and back in before it shuts', () => {
  const schedule = {passenger_routes: [{}], duration_s: 20};
  assert.equal(stepsUnfold(schedule, 1), 0);
  assert.ok(Math.abs(stepsUnfold(schedule, 2) - 0.5) < 1e-9);
  assert.equal(stepsUnfold(schedule, 10), 1);
  assert.ok(Math.abs(stepsUnfold(schedule, 18) - 0.5) < 1e-9);
  assert.equal(stepsUnfold({...schedule, walk_visible: false}, 10), 0);
});

test('who travels together is the same every time for a flight: families with a child, now and then a dog, luggage for adults', () => {
  const kinds = {pull: ['suitcase'], hand: ['bag']};
  const parties = Array.from({length: 400}, (_, i) => partyOf(`F${i}`, 4, kinds));
  assert.deepEqual(partyOf('F7', 4, kinds), parties[7], 'decided by the flight, not by chance');
  const children = parties.filter(p => p.some(e => e.role === 'child'));
  assert.ok(children.length > 80 && children.length < 200, `${children.length} families of 400`);
  for (const p of children) assert.ok(p[3].role === 'child' && p[3].with === 2 && !p[3].luggage && !p[3].dog);
  const dogs = parties.filter(p => p.some(e => e.dog));
  assert.ok(dogs.length > 30 && dogs.length < 100, `${dogs.length} dogs of 400`);
  for (const p of dogs) assert.ok(p.filter(e => e.dog).length === 1 && !p.find(e => e.dog).luggage, 'a hand on the lead, the other free');
  const adults = parties.flat().filter(e => e.role === 'passenger' && !e.dog);
  const pulled = adults.filter(e => e.luggage === 'suitcase').length / adults.length;
  assert.ok(pulled > 0.4 && pulled < 0.6, `${pulled} pull a suitcase`);
  assert.ok(adults.some(e => e.luggage === 'bag') && adults.some(e => !e.luggage));
  // Decided for each of them: six adults who all came with nothing were every third flight.
  const sixes = Array.from({length: 200}, (_, i) => partyOf(`FPL${String(i).padStart(6, '0')}`, 6, kinds));
  assert.ok(sixes.filter(p => p.every(e => !e.luggage)).length < 6, 'a party without any luggage is rare');
  assert.ok(sixes.filter(p => new Set(p.map(e => e.luggage)).size > 1).length > 180, 'and so is one where all carry the same');
  assert.equal(partyOf('F1', 2, kinds).filter(e => e.role === 'child').length, 0, 'two travelling are two adults');
  assert.ok(partyOf('F1', 4).every(e => !e.luggage), 'no luggage until there are models of it');
});

test('a suitcase is pulled behind on its wheels and stood upright beside its owner when they stop', () => {
  const item = {carry: 'pull', grip_m: [0, 1.0, 0.073], wheel_contact_m: [0, 0, 0.075], tilt_deg: 35, grip_from_wheels_m: 1.0};
  const pulled = carryPlacement(item, true);
  assert.ok(pulled.x < -0.5 && pulled.y < 0 && pulled.z === 0 && pulled.tilt > 35 && pulled.tilt < 40, 'behind, at the right hand, tilted onto its wheels');
  assert.deepEqual(pulled.pivot, [0.075, 0, 0], 'turned about where its wheels touch the floor');
  const lean = pulled.tilt * Math.PI / 180, grip = pulled.x + Math.sin(lean), height = Math.cos(lean);
  assert.ok(Math.abs(grip - -0.12) < 1e-9 && Math.abs(height - 0.79) < 1e-9, 'just far enough that the grip is in the hand');
  const stood = carryPlacement({carry: 'pull'}, false);
  assert.ok(stood.tilt === 0 && stood.z === 0 && stood.y < -0.3);
  const child = carryPlacement({carry: 'hand'}, true, 1.2), adult = carryPlacement({carry: 'hand'}, true);
  assert.ok(child.z < adult.z && adult.z > 0.6 && adult.z < 0.9, 'a bag hangs at the hand, lower for a shorter person');
});

test('a busy pilot never borrows a passenger model or lends out the uniform',async()=>{
  const {assignBodies}=await import('../../../visualization/web/scenario_passengers.js');
  const {PILOT_FIGURE}=await import('../../../visualization/web/boarding_staff.js');
  const passenger={role:'passenger'},pilot={role:'pilot'},slots=[passenger,pilot],held=new Map();
  const pax={owner:'F1:0'},other={owner:'F1:1'},person={owner:'pilot:F1',figure:PILOT_FIGURE};
  assert.equal(assignBodies(slots,[pax,other],held).size,1);
  const given=assignBodies(slots,[person,pax,other],held);
  assert.equal(given.get(pilot),person);
  assert.equal(given.get(passenger),pax);
  assert.equal(assignBodies([passenger],[person],held).size,0);
});

test('a person keeps their body from frame to frame however the people around them move nearer or further', async () => {
  const {assignBodies} = await import('../../../visualization/web/scenario_passengers.js');
  const slots = [{role: 'passenger', id: 'a'}, {role: 'passenger', id: 'b'}, {role: 'passenger', id: 'c'}, {role: 'child', id: 'k'}, {role: 'crew', id: 'w'}];
  const held = new Map(), who = given => Object.fromEntries([...given].map(([slot, item]) => [item.owner, slot.id]));
  const ann = {owner: 'F1:0'}, bo = {owner: 'F1:1'}, kid = {owner: 'F1:2', party: {role: 'child'}}, hand = {owner: 'charger:A1:C1', crew: {role: 'charger'}};
  const first = who(assignBodies(slots, [ann, bo, kid, hand], held));
  assert.deepEqual(first, {'F1:0': 'a', 'F1:1': 'b', 'F1:2': 'k', 'charger:A1:C1': 'w'});
  // they pass each other: the nearest is now the other one, and nobody changes
  assert.deepEqual(who(assignBodies(slots, [hand, bo, kid, ann], held)), first);
  // one walks out of view and somebody new comes: the newcomer takes a body nobody had, not the one who left
  const cy = {owner: 'F2:0'};
  assert.equal(who(assignBodies(slots, [bo, cy, kid, hand], held))['F2:0'], 'c');
  assert.equal(who(assignBodies(slots, [ann, bo, cy, kid, hand], held))['F1:0'], 'a', 'and back in view, the same body as before');
  // a child has a child's body or none
  const second = {owner: 'F3:3', party: {role: 'child'}};
  assert.equal(who(assignBodies(slots, [kid, second], held))['F3:3'], undefined);
});

function checkTurns(sample, start, end) {
  let previous = sample(start);
  let worst = 0;
  for (let i=1; i <= (end-start)*60; i++) {
    const person = sample(start+i/60);
    const angle = Math.abs(((person.heading-previous.heading)%360+540)%360-180);
    worst = Math.max(worst,angle);
    previous=person;
  }
  assert.ok(worst<6.5, 'degrees at 60 Hz '+worst);
}

test('transfer between lift, queue and deck eases turns and preserves stride distance across the door',()=>{
  const schedule = {count:1,path:[at(0,0),at(0,4),at(0,4),at(4,4)],distances_m:[0,4,4,8],walk_mps:1,walk_s:8,enter_s:1,
    release_s:[3],duration_s:18,height_m:1.75,lounge:{queue:[at(-3,0)],queue_bearing_deg:352,
      gather:[{path:[at(-6,3),at(-6,0),at(-3,0)],distances_m:[0,3,6],appear_s:-12}]}};
  const atTime = t=>walkersAt(schedule,t).passengers[0];
  checkTurns(atTime,-12,10);
  near(atTime(7),0,4);
  for(const t of [.7,2.99,3,3.01,7,9])assert.ok(Math.abs(atTime(t).stride_m-t)<1e-5);
  const position=atTime(7.05);
  atTime(2);
  assert.deepEqual(atTime(7.05),position);
  const arriving={...schedule,alighting:true,lounge:{down:['lift'],lift:{inside:at(1,2),door:at(1,4),close_s:2},
    lift_path:{path:[at(4,4),at(1,4),at(1,2)],distances_m:[0,3,5]}}};
  const off=t=>walkersAt(arriving,t).passengers[0];
  checkTurns(off,9,17);
  assert.ok(Math.abs(off(11.02).stride_m-8.02)<1e-5);
  assert.ok(off(16.5).waiting);
});

test('stair hand turns towards the stand and back even with an arrival hold',()=>{
  const schedule={count:1,release_s:[1],duration_s:24,walk_mps:1.15,crew:{
    path:[at(0,0),at(0,7),at(7,7)],distances_m:[0,7,14],walk_mps:1.4,face:at(7,9),wait_m:4.2}};
  for(const alighting of [false,true]){
    const s={...schedule,alighting}, get=t=>crewAt(s,t);
    checkTurns(get,alighting?-9:0,32);
    near(get(15),7,7);
    assert.ok(Math.abs(get(15).heading%360)<.001);
    assert.ok(Math.abs(get(24).stride_m-1.68)<1e-5);
  }
});

test('walk clip is distance-locked including the scale correction, with legacy elapsed as fallback', async()=>{
  const {walkSeconds}=await import('../../../visualization/web/people_cast.js');
  const slot={figure:'aerodt_person_02',model:{scale:1.025}};
  assert.ok(Math.abs(walkSeconds(slot,{stride_m:2.3575},3)-2)<1e-5);
  assert.equal(walkSeconds(slot,{},3),3);
  assert.equal(walkSeconds({...slot,figure:'kenney_blocky_person_q'},{stride_m:2},3),3);
});

test('luggage rolls smoothly from rest, wheel contact remains fixed and the palm targets the model grip', async()=>{
  const {walkBlend,carryGrip}=await import('../../../visualization/web/traveller_kit.js');
  const item={carry:'pull',grip_m:[0,1,.073],wheel_contact_m:[0,0,.075],grip_from_wheels_m:1};
  let last=null;
  for (let i=0;i<=120;i++) {
    const t=i/60,person={walking:true,stride_m:1.15*t,stop_m:1.15*(2-t)};
    const progress=walkBlend(person),p=carryPlacement(item,progress,1.69);
    const a=p.tilt*Math.PI/180,h=carryGrip(item,p);
    assert.ok(Math.abs(p.z)<1e-8,'wheel not lifted');
    assert.ok(Math.abs(p.x+Math.sin(a)-.002*Math.cos(a)-h.z)<1e-8);
    assert.ok(Math.abs(Math.cos(a)+.002*Math.sin(a)-h.y)<1e-8);
    assert.equal(p.y,h.x);
    if(!i||i===120) assert.equal(p.tilt,0);
    if(i===60)assert.ok(p.tilt>37);
    if(last)assert.ok(Math.abs(last.x-p.x)<.042,'no snap to the pulled pose');
    last=p;
  }
  assert.equal(walkBlend({walking:false,stride_m:25}),0);
  assert.equal(walkBlend({walking:true,stride_m:25,pose:{inside:-2.84,run:1.68}}),0);
  assert.equal(walkBlend({walking:true,stride_m:25,pose:{inside:-3.84,run:1.68}}),1);
});

test('a small case swings a little below its grip and scales with the walker',async()=>{
  const {carryGrip}=await import('../../../visualization/web/traveller_kit.js');
  const item={carry:'hand',grip_m:[0,0,0]};
  const a=carryPlacement(item,1,1.62,.25), b=carryPlacement(item,1,1.62,.75);
  const palm=carryGrip(item,a);
  assert.ok(Math.abs(a.x-b.x)>.045&&Math.abs(a.x-b.x)<.135);
  assert.ok(palm.y>.65&&palm.y<.79);
  assert.ok(palm.x<-.26 && Math.abs(palm.z-a.x)<1e-7);
});

test('reach limits correct the case angle around the wheels, never the person or deck',async()=>{
  const {carryGrip,fitHandle}=await import('../../../visualization/web/traveller_kit.js');
  for (const item of [
    {carry:'pull',grip_m:[0,1,.073],wheel_contact_m:[0,0,.075],grip_from_wheels_m:1},
    {carry:'hand',grip_m:[0,0,0]}
  ]){
    const at=carryPlacement(item,true);
    const goal=carryGrip(item,at),palm={x:goal.x+.002,y:goal.y+.011,z:goal.z+.004};
    const tilt=at.tilt;
    fitHandle(item,at,palm);
    if (item.carry==='pull') {
      assert.ok(at.tilt<tilt);
      assert.equal(at.z,0);
    }
    const actual=carryGrip(item,at);
    for (const key of ['x','y','z'])assert.ok(Math.abs(actual[key]-palm[key])<1e-8);
    fitHandle(item,at,{x:-.2,y:1.2,z:.1});
    assert.ok(Number.isFinite(at.tilt) && at.tilt>=0);
  }
});

test('a manually posed arm does not stall the rest of the walk or idle clip',async()=>{
  const {sampleInteractionClip}=await import('../../../visualization/web/people_cast.js');
  const samples=[],clip={localStopTime:1.5,animate:t=>samples.push(t)};
  const slot={clipSeconds:4,model:{activeAnimations:{length:1,get:()=>clip}}};
  sampleInteractionClip(slot);
  slot.clipSeconds=.25;sampleInteractionClip(slot);
  slot.clipSeconds=1.5;sampleInteractionClip(slot);
  slot.clipSeconds=-2;sampleInteractionClip(slot);
  assert.deepEqual(samples.map(x=>Math.round(x*1000)),[1000,250,0,0]);
  slot.clipSeconds=4;slot.model.activeAnimations.get=()=>({localStopTime:6,animate:clip.animate});
  sampleInteractionClip(slot);
  assert.equal(samples.at(-1),4,'new idle duration used immediately');
  slot.model.activeAnimations.length=0;sampleInteractionClip(slot);
  slot.model.activeAnimations={length:1,get:()=>({localStopTime:1})};sampleInteractionClip(slot);
  slot.model.activeAnimations=null;sampleInteractionClip(slot);
  assert.equal(samples.length,5,'legacy or unavailable actors are safe');
});
