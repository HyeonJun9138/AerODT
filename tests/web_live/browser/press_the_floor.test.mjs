// Pressing a vertiport from close by (display_only.js, vertiport_layer.js floorUnder, globe.js portAt): its whole floor
// answers, also where fine pavement, a lamp, a route's band or a pad's marks lie over it. Up to 2026-12-29 one had to zoom
// out and press the marker.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {displayOnly} from '../../../visualization/web/display_only.js';
import {VertiportLayer} from '../../../visualization/web/vertiport_layer.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';

const read = path => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

test('what is only looked at is drawn and takes no part in a pick, so what lies under it answers', () => {
  const drawn = [], mine = {show: true, update(frameState) {drawn.push([this, frameState]);}};
  assert.equal(displayOnly(mine), mine, 'the same object goes on');
  const picture = {passes: {render: true, pick: false}}, bare = {};
  mine.update(picture); mine.update({passes: {pick: true}}); mine.update(bare);
  assert.deepEqual(drawn, [[mine, picture], [mine, bare]]);
  assert.equal(displayOnly(null), null); assert.deepEqual(displayOnly({}), {}, 'nor is a stand-in without update refused');
  for (const [file, said] of [
    ['vertiport_pilot_detail.js', /displayOnly\(/], ['vertiport_base.js', /displayOnly\(/], ['vertiport_windsock.js', /displayOnly\(/],
    ['passenger_boarding.js', /displayOnly\(/], ['skid_carrier.js', /displayOnly\(/], ['deck_lights.js', /displayOnly\(/], ['charging_cables.js', /displayOnly\(/],
  ]) assert.match(read(`visualization/web/${file}`), said, file);
});

// Two decks 40 m square on a flat earth whose up is +z: the frame's own zero lies far below, as the earth's middle does.
const FAR = 6.4e6;
function decks() {
  const layer = new VertiportLayer({}, {entities: {add() {}, remove() {}}, scene: {}});
  const deck = (x, z) => ({state: {world: {origin: {x, y: 0, z: FAR + z}, outline: [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([a, b]) => ({x: x + a, y: b, z: FAR + z}))}}, radius: 29});
  layer.deckDetails = new Map([['low', deck(0, 10)], ['high', deck(300, 60)], ['gone', deck(-300, 10)]]);
  layer.owned = new Map([['low', []], ['high', []]]);
  return layer;
}
const toward = (from, to) => {
  const d = {x: to[0] - from[0], y: to[1] - from[1], z: to[2] - from[2]}, n = Math.hypot(d.x, d.y, d.z);
  return {origin: {x: from[0], y: from[1], z: FAR + from[2]}, direction: {x: d.x / n, y: d.y / n, z: d.z / n}};
};

test('a line of sight finds the floor it comes down on first, inside its outline and from above only', () => {
  const layer = decks(), at = (from, to, options) => layer.floorUnder(toward(from, to), options)?.id ?? null;
  assert.equal(at([5, 5, 300], [5, 5, 10]), 'low');
  assert.equal(at([200, 0, 120], [19, 19, 10]), 'low', 'right into its corner');
  assert.equal(at([200, 0, 120], [21, 0, 10]), null, 'and not a step beside it');
  assert.equal(at([300, 0, -20], [300, 0, 60]), null, 'a deck is not pressed from below');
  assert.equal(at([5, 5, 300], [5, 5, 900]), null, 'nor looking away from it');
  assert.equal(at([2000, 0, 40], [0, 0, 10]), null, 'from as low as that a hair is most of a deck');
  assert.equal(at([2000, 0, 40], [0, 0, 10], {lowest: .001}), 'low');
  assert.equal(at([-300, 0, 200], [-300, 0, 10]), null, 'one that has been taken off the map');
  assert.equal(at([600, 0, 160], [10, 0, 10]), 'low', 'over the high deck and past it');
  layer.deckDetails.get('high').state.world.outline.forEach((p, i, all) => {all[i] = {...p, x: p.x - 300};});
  layer.deckDetails.get('high').state.world.origin.x = 0;
  assert.equal(at([5, 5, 300], [5, 5, 10]), 'high', 'of two in line the nearer one');
  layer.visible = false;
  assert.equal(at([5, 5, 300], [5, 5, 10]), null, 'none of a layer that is switched off');
  assert.equal(decks().floorUnder(null), null);
});

class Tileset {}
function globe({picked = {id: {id: 'link:rl-1'}}, floor = 'vp-1', mode = 3, ...own} = {}) {
  const asked = [], g = Object.create(LiveGlobe.prototype);
  const layer = {visible: true, floorUnder: ray => {asked.push(ray); return floor ? {kind: 'vertiport', id: floor, metres: 90} : null;},
    pick: hit => String(hit?.id?.id ?? '').startsWith('vertiport:') ? {kind: 'vertiport', id: hit.id.id.split(':')[1]} : null,
    pickAt: () => ({kind: 'vertiport', id: 'beside'}), setHovered() {return false;}};
  const scene = {mode, pick: () => picked ?? undefined, drillPick: () => picked ? [picked] : [], requestRender() {}, canvas: {clientWidth: 800, clientHeight: 600}};
  Object.assign(g, {C: {Cesium3DTileset: Tileset, SceneMode: {MORPHING: 0, SCENE2D: 2, SCENE3D: 3}}, viewer: {scene, camera: {getPickRay: p => ({p})}, canvas: {getBoundingClientRect: () => ({left: 0, top: 0})}},
    vertiportLayer: layer, items: new Map(), entityScene: {items: new Map(), frameItems: [], layers: {uam: {visible: true}}, setHovered() {}},
    flightLayer: {pick: () => null}, routeLayer: {pick: () => null, hover() {}}, cue() {}, pressed: [], selected: null,
    select(id) {this.pressed.push(['select', id]);}, onVertiportPick(id) {this.pressed.push(['port', id]);}}, own);
  return {g, asked};
}

test('a watch bead under a beacon and another aircraft tail keeps its GPU-tested centre for hover and press',async()=>{
  const {g}=globe({watchActive:true}),{scene}=g.viewer;
  const far=g.entityScene.far={beadPickRadius:4,commands:[{}]};
  const point={x:218.2,y:156.2},item={entity:{kind:'uam',entity_id:'UAM10'},lod:'billboard',
    billboard:{position:point,show:true,shown:1,layer:far}};
  g.C.Cartesian2=class {};
  g.C.SceneTransforms={worldToWindowCoordinates:(_,p)=>p};
  const plane={id:'UAM10',primitive:item.billboard},port={id:'vertiport:VP001:light'};
  g.entityScene.frameItems=[item];g.items.set('UAM10',item);
  const reads=[];
  scene.pick=(p,w,h)=>{reads.push([scene.aerodtBeadPick===far,w,h]);return scene.aerodtBeadPick===far?plane:port;};
  scene.pickAsync=async(...args)=>scene.pick(...args);
  const hover=g.surfacePick(point,true);
  assert.equal(scene.aerodtBeadPick,undefined);
  assert.equal(await hover,plane);
  assert.equal(g.surfacePick({x:218.2,y:161.92}),port);
  assert.equal(g.surfacePick(point),plane);
  assert.deepEqual(reads,[[true,15,15],[false,15,15],[true,15,15]]);
  g.flightLayer={pick:()=>null};g.refreshDetails=()=>{};
  g.handleRightClick(point);
  assert.equal(g.detailId,'UAM10');
  assert.equal(reads.length,4,'flight and details share the same pick');
  assert.equal(g.pickEntity(point),'UAM10');
  g.flightPortPicker={};assert.equal(g.surfacePick(point),port);g.flightPortPicker=null;
  item.lod='hidden';assert.equal(g.surfacePick(point),port);item.lod='billboard';
  item.billboard.shown=.3;assert.equal(g.surfacePick(point),port);item.billboard.shown=1;
  const building={primitive:new Tileset()};
  scene.pick=()=>building;
  assert.equal(g.pickInteraction(point),building,'a projection cannot select through a building');
  scene.pick=()=>{throw Error('context lost');};
  assert.throws(()=>g.surfacePick(point),/context lost/);
  assert.equal(scene.aerodtBeadPick,undefined);
});

test('an incomplete first pass does not run nearby probes until the hit is usable',async()=>{
  const {g}=globe({motion:{now:()=>0}});
  let deferred=0,reads=0,nearby=0;
  g.C.DrawCommand=class {};
  g.C.DrawCommand.prototype.aerodtParallelCompile={deferred:()=>deferred};
  g.viewer.scene.pick=()=>{if(++reads<4)deferred++;};
  g.items.set('UAM1',{entity:{kind:'uam'},lod:'model'});
  g.pickInteraction=()=>{nearby++;return {id:'UAM1'};};
  g.press({x:10,y:10});
  for(let j=0;j<3;j++){
    assert.equal(nearby,0);
    g.stepPress();await null;
  }
  assert.equal(reads,4);assert.equal(nearby,1);
  assert.deepEqual(g.pressed,[['select','UAM1']]);
});

test('an ordinary direct press uses a single depth-tested read and a DOM plate needs none',()=>{
  for(const [target,expected] of [[{id:'UAM1'},['select','UAM1']],[{id:{id:'vertiport:VP001:deck'}},['port','VP001']]]){
    const {g}=globe({picked:target,motion:{now:()=>0}});
    g.items.set('UAM1',{entity:{kind:'uam'},lod:'model'});
    g.C.DrawCommand=class {};
    g.C.DrawCommand.prototype.aerodtParallelCompile={deferred:()=>0};
    const reads=[];
    g.viewer.scene.pick=(_,w,h)=>{reads.push([w,h]);return target;};
    g.press({x:200,y:140});
    assert.deepEqual(g.pressed.at(-1),expected);
    assert.deepEqual(reads,[[15,15]]);
    g.pickWatchOverlay=()=>true;
    g.press({x:420,y:240});
    assert.equal(reads.length,1);
  }
});

test('the first tap waits until nothing is left out of the picture it is looked up in, and is answered once', async t => {
  let clock = 1000; t.mock.method(performance, 'now', () => clock);
  // The programs of the picking picture are linked when they are first asked for: 3, 2, 1 of its draws are left out.
  const linking = left => {
    const {g} = globe(), pick = g.viewer.scene.pick; let out = 0, looks = 0;
    g.C.DrawCommand = class {}; g.C.DrawCommand.prototype.aerodtParallelCompile = {deferred: () => out};
    g.viewer.scene.pick = (...args) => {const missing = left(looks++); out += missing; return missing ? undefined : pick(...args);};
    return g;
  };
  const position = {x: 400, y: 300}, g = linking(k => Math.max(0, 3 - k));
  g.press(position);
  Object.assign(position, {x: 0, y: 0});   // the engine goes on using the same object
  assert.deepEqual(g.pressed, [], 'nothing is taken for empty ground on the way');
  // It is asked again after the frame, not within it: an error in what a press sets off must not stop the map.
  const frame = async (tap, ms = 33) => {const {length} = tap.pressed; clock += ms; tap.stepPress(); assert.equal(tap.pressed.length, length); await null;};
  let frames = 0; while (g.waitingPress) {frames++; await frame(g);}
  assert.equal(frames, 3); assert.deepEqual(g.pressed, [['select', null], ['port', 'vp-1']]);
  await frame(g); assert.equal(g.pressed.length, 2);
  const never = linking(() => 1); never.press({x: 400, y: 300});
  for (frames = 0; never.waitingPress && frames < 100;) {frames++; await frame(never);}
  assert.equal(frames, Math.ceil(1500 / 33), 'a second and a half at most, and then with what there is');
  assert.deepEqual(never.pressed, [['select', null]]);
  const left = linking(() => 1); left.press({x: 400, y: 300}); await frame(left, 60000);
  assert.equal(left.waitingPress, null); assert.deepEqual(left.pressed, [], 'nobody means it any more after a minute on another page');
  const placing = linking(() => 1), placed = []; Object.assign(placing, {groundPick: {resolve: ground => placed.push(ground)}, groundAt: ({x, y}) => [x, y], viewer: {...placing.viewer, canvas: {style: {}}}});
  placing.press({x: 5, y: 6}); assert.deepEqual(placed, [[5, 6]], 'what is put on the ground asks for no picture');
  assert.match(read('visualization/web/globe.js'), /setInputAction\(event => this\.press\(event\.position\), C\.ScreenSpaceEventType\.LEFT_CLICK\)/);
  // An aircraft that is found already is taken at once, whatever else is still left out round it.
  const plane = linking(() => 1); plane.items.set('UAM1', {}); plane.pickInteraction = () => null; plane.pickEntity = () => 'UAM1';
  plane.viewer.scene.pick = (pick => (...args) => (pick(...args), {id: 'UAM1'}))(plane.viewer.scene.pick); plane.motion = {now: () => 0};
  plane.press({x: 400, y: 300}); assert.equal(plane.waitingPress, null); assert.deepEqual(plane.pressed, [['select', 'UAM1']]);
  // One at the edge of the picture that is asked for, too far from the pointer to be the one meant: the floor may still come.
  plane.pressed.length = 0; plane.tookAt = null; plane.pickEntity = () => null; plane.press({x: 400, y: 300}); assert.ok(plane.waitingPress); assert.deepEqual(plane.pressed, []);
});

test('of two presses the newer one counts, and nothing waits any more once a place on the ground is asked for', async () => {
  const waiting = () => {
    const {g} = globe(); let out = 0; g.left = true; g.answered = []; g.handleClick = at => g.answered.push(at.x);
    g.C.DrawCommand = class {}; g.C.DrawCommand.prototype.aerodtParallelCompile = {deferred: () => out};
    g.viewer.scene.pick = () => {if (g.left) out += 1;}; return g;
  };
  const g = waiting(); g.press({x: 1, y: 1}); g.press({x: 200, y: 1}); g.left = false; g.stepPress(); await null; g.stepPress(); await null;
  assert.deepEqual(g.answered, [200]);
  const quick = waiting(); quick.press({x: 1, y: 1}); quick.stepPress(); quick.left = false; quick.press({x: 200, y: 1}); await null; quick.stepPress(); await null;
  assert.deepEqual(quick.answered, [200], 'also between the frame and the asking');
  const armed = waiting(); armed.press({x: 1, y: 1}); Object.assign(armed, {cancelGroundPick() {}, viewer: {...armed.viewer, canvas: {style: {}}}});
  void armed.pickGroundOnce(); armed.left = false; armed.stepPress(); await null; assert.deepEqual(armed.answered, []);
});

test('the second press of a double click belongs to the first, whatever the pointer is over by then', () => {
  // The aircraft that was taken flies on and the view sets out for it: what the second press would find is the ground.
  const twice = ({after = 200, down = after, aside = 0, other = {}} = {}) => {
    const {g} = globe(); let now = 1000, over = 'UAM1'; g.motion = {now: () => now}; g.items.set('UAM1', {});
    Object.assign(g, {pickInteraction: () => null, pickEntity: () => over, portAt: () => ({id: 'vp-1'}), select(id) {this.selected = id; this.pressed.push(['select', id]);}});
    g.wentDownAt = now; g.press({x: 400, y: 300}); over = null; g.wentDownAt = now + down; now += after; Object.assign(g, other); g.press({x: 400 + aside, y: 300});
    return g.pressed.slice(1);
  };
  assert.deepEqual(twice(), [['select', 'UAM1']]); assert.deepEqual(twice({aside: 20}), [['select', 'UAM1']], 'a finger comes down beside it');
  assert.deepEqual(twice({after: 700, down: 430}), [['select', 'UAM1']], 'held down a little longer it is one all the same');
  const floor = [['select', null], ['port', 'vp-1']];
  assert.deepEqual(twice({after: 900}), floor, 'a later press is one of its own'); assert.deepEqual(twice({aside: 60}), floor);
  assert.deepEqual(twice({other: {orbitPress: {dragged: true}}}), [], 'a drag is no press');
  assert.deepEqual(twice({other: {selected: 'UAM2'}}), floor, 'another aircraft has been taken meanwhile');
});

test('a tap on the picture that is held under the loading card of a phone takes nothing behind it', () => {
  for (const [report, pressed] of [[true, 0], [false, 2]]) {
    const {g} = globe({heldPicture: {report}}); g.press({x: 400, y: 300}); assert.equal(g.pressed.length, pressed);
  }
});

test('a press on something over a deck that is nothing to press itself takes the deck', () => {
  const at = {x: 400, y: 300};
  const direct = globe({picked: {id: {id: 'vertiport:vp-9:gate:G1'}}});
  assert.equal(direct.g.portAt(at, {id: {id: 'vertiport:vp-9:gate:G1'}}).id, 'vp-9');
  assert.equal(direct.asked.length, 0, 'a part of it that was hit is enough');
  const band = globe(); band.g.handleClick(at);
  assert.deepEqual(band.g.pressed, [['select', null], ['port', 'vp-1']], 'the aircraft that was followed is let go of with the press');
  const tower = globe({picked: {primitive: new Tileset()}}); tower.g.handleClick(at);
  assert.deepEqual(tower.g.pressed.filter(([what]) => what === 'port'), [], 'a building before the deck keeps it covered');
  assert.equal(tower.asked.length, 0);
  const nothing = globe({picked: null}); nothing.g.handleClick(at);
  assert.deepEqual(nothing.g.pressed.filter(([what]) => what === 'port'), [], 'nothing there stays nothing');
  assert.equal(globe({mode: 2}).g.portAt(at, {id: {id: 'link:rl-1'}}), null, 'on the map the marker is pressed');
  assert.equal(globe().g.editedPortAt(at, {id: {id: 'link:rl-1'}}).id, 'vp-1');
  assert.equal(globe({floor: null}).g.editedPortAt(at, {id: {id: 'link:rl-1'}}).id, 'beside', 'while editing a near miss counts too');
});

test('whoever walks on the deck presses no vertiport with every turn of the head', () => {
  const walking = globe({onFoot: () => true}); walking.g.handleClick({x: 400, y: 300});
  assert.deepEqual(walking.g.pressed.filter(([what]) => what === 'port'), []);
  assert.match(read('platform/web/app.js'), /globe\.onFoot=\(\)=>deckWalk\.walking\|\|Boolean\(globe\.terminalWalk\?\.active\);/);
});

test('what lights up under the pointer is what a press takes', () => {
  // The deck itself, a route's band over it, and an aircraft that stands within reach of the pointer, or not.
  for (const hit of [{id: {id: 'vertiport:vp-1:platform'}}, {id: {id: 'link:rl-1'}}]) for (const plane of [null, 'UAM1']) for (const walking of [false, true]) {
    const {g} = globe({picked: hit, onFoot: () => walking}), lit = []; g.items.set('UAM1', {entity: {}});
    Object.assign(g, {hoverPointer: {x: 400, y: 300}, motion: {now: () => 0}, onHover() {}, pickInteraction: (at, picked = hit) => plane ? {id: plane} : picked});
    g.pickEntity = (at, picked) => typeof picked?.id === 'string' ? picked.id : null;
    g.entityScene.setHovered = id => {if (id) lit.push(['select', id]);}; g.vertiportLayer.setHovered = id => {if (id) lit.push(['port', id]); return false;};
    g.viewer.canvas.style = {}; g.showHover(hit); g.handleClick({x: 400, y: 300});
    assert.deepEqual(g.pressed.filter(([, id]) => id), lit, JSON.stringify([hit, plane, walking]));
    assert.equal(lit.length, plane || !walking ? 1 : 0);
  }
  // The two ends of a flight are picked: it is the vertiport, whatever stands on it.
  for (const plane of [null, 'UAM1']) {
    const taken = [], {g} = globe({picked: {id: {id: 'link:rl-1'}}, flightPortPicker: {records: () => [], onToggle: id => taken.push(id)}}), lit = []; g.items.set('UAM1', {entity: {}});
    Object.assign(g, {hoverPointer: {x: 400, y: 300}, onHover() {}, pickInteraction: (at, picked) => plane ? {id: plane} : picked});
    g.pickEntity = (at, picked) => typeof picked?.id === 'string' ? picked.id : null;
    g.entityScene.setHovered = id => {if (id) lit.push(id);}; g.vertiportLayer.setHovered = id => {if (id) lit.push(id); return false;};
    g.viewer.canvas.style = {}; g.showHover({id: {id: 'link:rl-1'}}); g.handleClick({x: 400, y: 300});
    assert.deepEqual([lit, taken], [['vp-1'], ['vp-1']]);
  }
});

test('a vertiport pressed from close by opens with the view as it is, and from afar the view goes there', () => {
  const C = {Cartesian3: Object.assign(class {}, {fromDegrees: (x, y, z) => ({x, y, z})})};
  for (const [far, pressed, stays] of [[300, true, true], [799, true, true], [900, true, false], [300, false, false]]) {
    const g = Object.create(LiveGlobe.prototype), done = [];
    Object.assign(g, {C, motion: {cancel() {}}, viewer: {camera: {positionWC: {x: 0, y: 0, z: far}}, scene: {requestRender: () => done.push('stays')}},
      stopTracking: () => done.push('lets go'), select: id => done.push(id), queueWatchView: () => done.push('goes'), watchActive: true});
    Object.defineProperty(g, 'buildingsEnabled', {value: false});
    // On its way the camera is asked for more than this stand-in has: that is the going.
    try {g.flyToVertiport({longitude: 0, latitude: 0, altitude_m: 0}, 520, {pressed});} catch {done.push('goes');}
    // Staying where it is, it leaves alone what has been pressed since the vertiport: the press has let go itself.
    assert.deepEqual(done, stays ? ['stays'] : ['lets go', null, 'goes'], `${far} m, pressed ${pressed}`);
  }
  // From afar the view goes there, unless an aircraft has been pressed while the server was asked about the vertiport.
  const g = Object.create(LiveGlobe.prototype), never = () => assert.fail('the aircraft pressed since is kept');
  Object.assign(g, {C, selected: 'UAM1', motion: {cancel: never}, viewer: {camera: {positionWC: {x: 0, y: 0, z: 2000}}, scene: {}}, stopTracking: never, select: never, queueWatchView: never});
  Object.defineProperty(g, 'buildingsEnabled', {value: false}); g.flyToVertiport({longitude: 0, latitude: 0, altitude_m: 0}, 520, {pressed: true});
  assert.match(read('platform/web/app.js'), /globe\.onVertiportPick=id=>\{void \(operationsWatch\?operationsWatch\.openPort\(id,PRESSED_ON_THE_MAP\):dayPage\?\.openPort\(id\)\|\|vertiportPanel\.showInfo\(id,PRESSED_ON_THE_MAP\)\);\}/);
  assert.match(read('solutions/aam/integrated_operations/ui/operations/day_page.js'), /openPort\(id\) \{[^\n]*this\.panel\.openPort\(id, \{pressed: true\}\)/);
});
