import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CORNER_BYTES, readTerminalKit} from '../../../visualization/web/terminal_kit.js';
import {Directions} from '../../../visualization/web/terminal_walk/directions.js';
import {Inspector, floorOf as walkFloor, distance, along} from '../../../visualization/web/terminal_walk/floor.js';
import {labelPositions} from '../../../visualization/web/terminal_walk/map.js';
import {FloorContacts, assemble, choose, concourse, floorMap, interiorBlocks, interiorPlacements, ringGap, signCell, staticFloor, roomView} from '../../../visualization/web/terminal_interior.js';

// The storey under a deck, put together from the modelled parts. The plan is the server's; what can go wrong here is a
// part standing in a wall or in another part's way, a sign nobody wrote, or a floor that costs more than it may.

const raw = readFileSync(new URL('../../../models/visual_assets/procedural/terminal_kit/terminal_kit.glb', import.meta.url));
const kit = readTerminalKit(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));

const rect = (cx, cy, w, d) => [[cx - w / 2, cy - d / 2], [cx + w / 2, cy - d / 2], [cx + w / 2, cy + d / 2], [cx - w / 2, cy + d / 2]];
const bench = (cx, cy) => ({outline_m: rect(cx, cy, 3.3, .6), seats_m: [[cx - 1, cy], [cx, cy], [cx + 1, cy]], facing_m: [0, 1]});
const lounge = (id, gate, core, x) => ({id, gate, core, center_m: [x, 0], outline_m: rect(x, 0, 3.3, 2.9), rows: [bench(x, -1.15), bench(x, 1.15)], seats: 10});
const core = (id, x) => ({id, center_m: [x, 6], landing_m: [x, 3], outline_m: rect(x, 6, 4, 4), size_m: [4, 4]});
const floorOf = () => ({frame: {latitude: 37.5, longitude: 127, heading_deg: 0}, gates: [{id: 'G1'}, {id: 'G2'}],
  terminal: {floor_drop_m: 4.6, clear_height_m: 3.4, outline_m: rect(0, 0, 120, 120), cores: [core('T1', -20), core('T2', 20)], plan: {
    entry: {center_m: [0, -40], size_m: [34, 20], outline_m: rect(0, -40, 34, 20), core_m: [0, -46.6], core_outline_m: rect(0, -46.6, 6, 6), facing_m: [0, 1]},
    security: {lanes: [{id: 'S1', center_m: [-1.7, -33.8], outline_m: rect(-1.7, -33.8, 1.7, 6.5)}, {id: 'S2', center_m: [1.7, -33.8], outline_m: rect(1.7, -33.8, 1.7, 6.5)}],
      runs_m: [[[-17, -33.8], [-2.55, -33.8]], [[2.55, -33.8], [17, -33.8]]], line_m: [[-17, -33.8], [17, -33.8]]},
    lounges: [lounge('L1', 'G1', 'T1', -20), lounge('L2', 'G2', 'T2', 20)],
    rest: [{id: 'R1', center_m: [0, 10], outline_m: rect(0, 10, 3.3, 1.3), rows: [bench(0, 9.7), bench(0, 10.3)], seats: 10}],
    units: [{id: 'U1', kind: 'mart', name: '마트 1', center_m: [-54, 20], size_m: [14.4, 10], outline_m: rect(-54, 20, 10, 14.4), facing_m: [1, 0]},
      {id: 'U2', kind: 'cafe', name: '카페 2', center_m: [54, 20], size_m: [14.4, 10], outline_m: rect(54, 20, 10, 14.4), facing_m: [1, 0]},
      {id: 'U3', kind: 'toilet', name: '화장실 3', center_m: [0, 54], size_m: [9, 10], outline_m: rect(0, 54, 9, 10), facing_m: [0, -1]}],
    board: {center_m: [0, -20], size_m: [7.2, 2.6], outline_m: rect(0, -20, 7.2, .5), facing_m: [0, -1]}, blocks_m: []}}});

test('the kit holds what its file says, and every part that thins out with distance has something to thin out to', () => {
  assert.equal(CORNER_BYTES, 24);
  for (const [name, part] of kit.modules) for (const kind of ['solid', 'clear']) {
    const own = part[kind];
    if (!own) continue;
    for (let k = 0; k < own.faceCount; k++) assert.ok(kit.faces[own.faceFirst + k] < own.count, name);
    if (name.endsWith('__far')) {
      const near = kit.modules.get(name.slice(0, -5));
      assert.ok(near, name);
      assert.ok(near[kind] && own.faceCount <= near[kind].faceCount, `${name} is the lighter one`);
    }
  }
});

test('a shop turns its front to the floor, not to the outside wall 0.3 m behind it', () => {
  const units = concourse(floorOf().terminal).units;
  const faces = (index, x, y) => units[index].facing_m[0] === x && units[index].facing_m[1] === y;
  assert.ok(faces(0, 1, 0));
  assert.ok(faces(1, -1, 0), 'the plan pointed this one at the wall');
  assert.ok(faces(2, 0, -1));
});

test('every part placed is in the kit, inside the walls and carries a sign that exists', () => {
  const layout = floorOf(), plan = interiorPlacements(layout);
  assert.equal(interiorPlacements(layout), plan, 'worked out once');
  const parts = new Set(plan.items.map(item => item.part));
  for (const part of ['street_core', 'stair_core', 'security_lane', 'flight_board', 'checkin', 'column', 'luminaire', 'restroom', 'shop', 'cafe_counter']) assert.ok(parts.has(part), part);
  for (const item of plan.items) {
    assert.ok(kit.modules.has(item.part), item.part);
    assert.ok(Math.max(...item.at.map(Math.abs)) <= 60.4, `${item.part} at ${item.at}`);
    assert.ok(Math.abs(Math.hypot(...item.face) - 1) < 1e-6);
    if (item.sign !== undefined) assert.ok(plan.signs[item.sign], item.part);
  }
  const cells = plan.signs.map((_, index) => signCell(index).join());
  assert.equal(new Set(cells).size, cells.length, 'no two signs share a place on the sheet');
});

test('what a walker cannot pass stays clear of the benches, the lanes and the ways through', () => {
  const layout = floorOf(), plan = layout.terminal.plan, blocks = interiorBlocks(layout);
  assert.ok(blocks.length > 4);
  const keep = [...plan.lounges.map(item => item.outline_m), ...plan.security.lanes.map(item => item.outline_m), ...layout.terminal.cores.map(item => rect(...item.landing_m, 1, 1))];
  for (const block of blocks) for (const other of keep) assert.ok(ringGap(block, other) >= 0, JSON.stringify(block));
  assert.deepEqual(interiorBlocks({}), []);
});

test('assembly reports completed parts and a closed hall stops at the next yield', async () => {
  const plan = interiorPlacements(floorOf()), steps = [];
  let time = 0, closed = false;
  const opts = {slice: 80, now: () => ++time, rest: async () => {}, cancelled: () => closed,
    onProgress: (n, total) => steps.push([n, total])};
  assert.ok((await assemble(kit, plan, opts)).solid);
  assert.deepEqual(steps[0], [81, plan.items.length]);
  assert.deepEqual(steps.at(-1), [plan.items.length, plan.items.length]);
  assert.ok(steps.every(([n], i) => !i || n > steps[i-1][0]));
  steps.length = 0;
  const stopped = await assemble(kit, plan, {...opts, rest: async () => {closed = true;}});
  assert.equal(stopped, null);
  assert.deepEqual(steps, [[81, plan.items.length]]);
});

test('only the last static floor per scene is reused, and only while its occluders match', () => {
  const scene = {}, plan = interiorPlacements(floorOf()), other = {};
  const first = staticFloor(scene, plan);
  assert.equal(staticFloor(scene, {...interiorPlacements(floorOf()), signs: []}) === first, true);
  assert.equal(staticFloor(other, plan) === first, false);
  const edited = {...plan, solids: [...plan.solids, rect(11, 11, 3, 3)]};
  const updated = staticFloor(scene, edited);
  assert.ok(first.data.some((value, i) => value !== updated.data[i]));
  assert.equal(staticFloor(scene, plan) === first, false);
});

test('the whole floor is two draws, with near parts in full and far ones lighter', async () => {
  const plan = interiorPlacements(floorOf()), made = await assemble(kit, plan, {rest: () => Promise.resolve()});
  assert.deepEqual(Object.keys(made).sort(), ['clear', 'solid']);
  for (const kind of ['solid', 'clear']) {
    const {faces, corners, pieces, place} = made[kind], count = corners.byteLength / CORNER_BYTES;
    assert.ok(faces.every(corner => corner < count));
    assert.equal(pieces.length % 9, 0);
    for (let k = 0; k < count; k++) {
      const z = place[k * 6 + 2];
      assert.ok(Number.isFinite(place[k * 6]) && Number.isFinite(place[k * 6 + 1]) && z > -6 && z < 4.3, `${kind} corner at ${z}`);
    }
  }
  const out = new Uint32Array(made.solid.faces.length);
  const middle = choose(made.solid, 0, -30, out) / 3, corner = choose(made.solid, -58, 58, out) / 3;
  assert.ok(middle < made.solid.faces.length / 3, 'not everything in full at once');
  assert.ok(middle > corner, 'the hall is where the parts are');
  assert.ok(middle < 200000, `${middle} triangles from the hall`);
});

test('the view discards parts behind the visitor without missing the edges during short steps or turns', async () => {
  const made = await assemble(kit, interiorPlacements(floorOf()), {rest: async () => {}});
  // Local (x,y,z) is world (z,x,y), translated far from the origin.
  const matrix = [0,1,0,0, 0,0,1,0, 1,0,0,0, 6e6,7e5,4e5,1];
  const start = {x:0, y:0, z:1.5}, step = {x:2.8,y:0,z:1.7};
  function look(eye, angle, pitch=0) {
    const direction=[Math.sin(angle)*Math.cos(pitch),Math.cos(angle)*Math.cos(pitch),Math.sin(pitch)];
    const right=[Math.cos(angle),-Math.sin(angle),0],up=[-Math.sin(angle)*Math.sin(pitch),-Math.cos(angle)*Math.sin(pitch),Math.cos(pitch)];
    const normals=[right,right,up,up].map((v,i)=>v.map((a,j)=>(direction[j]+(i%2?-a:a))*Math.SQRT1_2));
    const positionWC={x:6e6+eye.z,y:7e5+eye.x,z:4e5+eye.y};
    const planes=normals.map(([y,z,x])=>({x,y,z,w:-x*positionWC.x-y*positionWC.y-z*positionWC.z}));
    return {camera:{positionWC}, cullingVolume:{planes}, normals};
  }
  const front=roomView(start,look(start,0),matrix);
  assert.equal(roomView(step,look(step,.12),matrix,front),front);
  assert.notEqual(roomView(start,look(start,.4),matrix,front),front);
  const aside={x:3.2,y:0,z:1.5};
  assert.notEqual(roomView(aside,look(aside,0),matrix,front),front);
  assert.equal(roomView(start,{},matrix,front).planes,null);
  const flat=look(start,0);
  flat.cullingVolume.planes[0].w+=6;
  assert.equal(roomView(start,flat,matrix,front).planes,null);
  for (const part of Object.values(made)) {
    const all=new Uint32Array(part.faces.length), out=new Uint32Array(part.faces.length);
    const total=choose(part,0,0,all);
    for (const [yaw,tilt] of [[0,0],[Math.PI,-.1],[.8,.65],[-.89,-.7]]) {
      const view=roomView(start,look(start,yaw,tilt),matrix);
      const count=choose(part,0,0,out,1,view);
      assert.ok(count < total, 'at least one part was culled');
      const selected=new Set(out.subarray(0,count)), next=look(step,yaw+.12,tilt);
      assert.equal(roomView(step,next,matrix,view),view);
      for (const i of new Set(all.subarray(0,total))) {
        if (selected.has(i)) continue;
        const x=part.place[i*6]-step.x,y=part.place[i*6+1]-step.y,z=part.place[i*6+2]-step.z;
        assert.ok(next.normals.some(([a,b,c])=>a*x+b*y+c*z < 0), 'a visible vertex would have been lost');
      }
    }
  }
});

test('the picture of the floor knows the inside from the outside and the daylight by the glass', () => {
  const {data, size, low, span} = floorMap(interiorPlacements(floorOf()));
  const cell = (x, y) => {
    const i = Math.floor((x - low[0]) / span * size), j = Math.floor((y - low[1]) / span * size);
    return data.subarray((j * size + i) * 4, (j * size + i) * 4 + 4);
  };
  assert.equal(cell(0, 25)[2], 255);
  assert.ok(cell(-59, -30)[1] > cell(-20, -20)[1], 'more day by the glass');
});

function entrance() {
  const layout=floorOf();
  const {plan}=layout.terminal;
  // The installed shell supplies its fixed obstacles, the kit adds the movable ones.
  plan.blocks_m=[plan.board.outline_m,...plan.lounges.flatMap(l=>l.rows.map(r=>r.outline_m))];
  layout.terminal.cores.forEach((c,i)=>{
    c.gate=layout.gates[i].id;
    c.deck_exit_m=[c.center_m[0],c.center_m[1]+4];
  });
  return walkFloor({id:'V1',layout});
}

function walkFor(user,seconds,input,reduced=false){
  for(let i=0;i<seconds*30;i++)user.advance(1/30,input,reduced);
}

test('a manager cannot run through a closed gate, a shop, a seat or the outer wall',()=>{
  const floor=entrance(),user=new Inspector(floor);
  assert.ok(user.canStand(user.at));
  assert.equal(user.canStand(floor.lanes[0].after),false);
  walkFor(user,10,{y:1,run:true});
  assert.equal(user.cleared,false);
  assert.ok(floor.local(user.at)[1]<floor.line-3.88);
  user.at=floor.lanes[0].check;
  assert.equal(user.action().kind,'screen');
  assert.ok(user.start());
  assert.equal(user.start(),false);
  walkFor(user,2,{y:-1,x:1});
  assert.equal(user.cleared,false);
  walkFor(user,4.5,{});
  assert.equal(user.cleared,true);
  assert.ok(distance(user.at,floor.lanes[0].after)<.01);
  assert.equal(user.canStand(floor.spawn),false);
  assert.equal(user.canStand(floor.plan.board.center_m),false);
  assert.equal(user.canStand(floor.plan.lounges[0].rows[0].seats_m[0]),false);
  assert.equal(user.canStand([200,0]),false);
  assert.equal(user.canStand([0,NaN]),false);
  user.at=[0,39];
  walkFor(user,16,{y:1,run:true});
  assert.ok(user.at[1]<60&&floor.free(user.at));
});

test('a security lane links to both lifts, with a reduced-motion round trip to the chosen gate',()=>{
  const floor=entrance(),user=new Inspector(floor),directions=new Directions(floor);
  const lane=floor.lanes[1];
  assert.ok(directions.path(user,lane.check).length);
  user.at=lane.check;
  user.start();walkFor(user,1,{},true);
  assert.equal(user.cleared,true);
  for(const lift of floor.lifts){
    const route=directions.path(user,lift.threshold);
    assert.ok(route.length>0);
    for(const stop of route){
      const start=user.at;
      const steps=Math.ceil(distance(start,stop)/.09);
      for(let i=1;i<=steps;i++){
        const at=stop.map((v,j)=>start[j]+(v-start[j])*i/steps);
        assert.ok(user.canStand(at),'the highlighted aisle clears furniture');
      }
      user.at=stop;
    }
    assert.equal(user.action().kind,'up');
    assert.ok(user.start());walkFor(user,.5,{},true);
    assert.equal(user.level,0,'still in the enclosed cabin');
    walkFor(user,.3,{},true);
    assert.equal(user.level,1);
    assert.equal(user.action().lift.gate,lift.gate);
    assert.equal(user.canStand([0,63]),false);
    assert.ok(user.start());walkFor(user,1,{},true);
    assert.equal(user.level,0);
    assert.deepEqual(user.at,lift.threshold);
  }
});

test('a service kiosk works once per visitor and a second visit starts at the entrance',()=>{
  const floor=entrance(),user=new Inspector(floor);
  assert.ok(floor.kiosks.length>0);
  const front=along(floor.kiosks[0],floor.f,0,1.05);
  assert.ok(user.canStand(front));user.at=front;
  assert.equal(user.action().kind,'kiosk');
  assert.equal(user.start(),true);
  assert.ok(user.ticket);
  assert.equal(new Inspector(floor).ticket,false);
});

test('packed mobile labels move, while their leaders and the position of the observer stay accurate',()=>{
  const pins=Array.from({length:8},(_,i)=>({x:170+i%2*5,y:120+Math.floor(i/2)*6,name:'G'+(i+1)}));
  const labels=labelPositions(pins,330,305,13,[174,127]);
  for(const [i,pin] of labels.entries()) {
    assert.deepEqual(pin.at,[pins[i].x,pins[i].y]);
    assert.ok(Math.abs(pin.x-174)>=21||Math.abs(pin.y-127)>=21);
    for(const other of labels.slice(i+1))assert.ok(Math.abs(other.x-pin.x)>=26||Math.abs(other.y-pin.y)>=22);
  }
});

test('floor contact is local, skips seated people and does not re-upload on pause',()=>{
  const patch=new FloorContacts();
  patch.mark([0,0],[{at:[0,1],seated:true},{at:[100,20]}]);
  assert.ok(!patch.dirty);
  patch.mark([0,0],[{at:[2,2]}]);
  assert.ok(patch.dirty&&patch.data.some(v=>v>120));
  assert.ok(patch.data.byteLength<=65536);
  patch.dirty=false;
  patch.mark([0,0],[{at:[2,2]}]);
  assert.ok(!patch.dirty);
  patch.mark([20,20],[{at:[2,2]}]);
  assert.ok(patch.dirty&&!patch.data.some(Boolean));
});

// Use the installed floor, controls and camera. Replace only the modal dialog with its event targets.
async function indoorWalk(run){
  const {registerHooks}=await import('node:module');
  const hook=registerHooks({load(url,context,next){
    if(!url.endsWith('/terminal_walk/hud.js'))return next(url,context);
    return {format:'module',shortCircuit:true,source:'export class WalkHud {constructor({parts}){return parts;}}'};
  }});
  const {openTerminal}=await import('../../../visualization/web/terminal_walk/visit.js').finally(()=>hook.deregister());
  const {port}=entrance(),{id}=port;
  const node=()=>Object.assign(new EventTarget(),{dataset:{},isConnected:true,removeAttribute(){},hasAttribute:()=>false});
  const window=node(),document=Object.assign(node(),{body:node(),head:{append:link=>link.onload()},createElement:node,querySelector:()=>null});
  const viewer={container:Object.assign(node(),{getBoundingClientRect:()=>({top:0,left:0,width:800})}),
    canvas:node(),camera:{frustum:{near:1},setView(){},lookAtTransform(){}},
    scene:{screenSpaceCameraController:{enableInputs:true},requestRender(){}}};
  const layer={records:new Map([[id,port]]),deckTop:()=>60,showTerminal:()=>true,terminals:{has:()=>true,rooms:new Map([[id,{ready:true}]])}};
  class Vector{static clone(){} static fromElements(){} static fromDegrees(){} static multiplyByPoint(){}}
  const C={Cartesian3:Vector,Matrix4:Vector,Transforms:{eastNorthUpToFixedFrame(){}}};
  let frame,visitor,now=0,draws=0,updates=0;
  const parts={root:{classList:{toggle(){}}},stick:{style:{}},look:node(),joy:node(),show(){},walked(){},destroy(){},update(){updates++;}};
  const globals={document,window,innerWidth:800,matchMedia:q=>({matches:q.includes('coarse')}),getComputedStyle:()=>({}),
    performance:{now:()=>now},requestAnimationFrame:fn=>{frame=fn;return 1;},cancelAnimationFrame:()=>{frame=null;}};
  const prior=Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  try{
    Object.assign(globalThis,globals);
    visitor=await openTerminal({C,viewer,layer,id,parts,language:'en',drawFrame:()=>draws++});
    const key=(type,flags={})=>window.dispatchEvent(Object.assign(new Event(type),{code:'ArrowRight',...flags}));
    run({advance:time=>frame(now=time),key,document,user:visitor.user,counts:()=>({draws,updates})});
    visitor.close();
    assert.equal(frame,null);
    assert.equal(viewer.scene.screenSpaceCameraController.enableInputs,true);
  }finally{
    visitor?.close();
    for(const [key,before] of prior)if(before)Object.defineProperty(globalThis,key,before);else delete globalThis[key];
  }
}

test('the flight room draws a touch walk at display pace while the indoor overlay keeps its own cadence',async()=>{
  for(const hz of [60,90,120])await indoorWalk(({advance,key,user,counts})=>{
    key('keydown');
    for(let i=1;i<=hz*4;i++)advance(i*1000/hz);
    assert.ok(Math.abs(user.yaw-6.8)<1e-8,'turning follows elapsed time');
    const {draws,updates}=counts();
    assert.ok(Math.abs(draws-121)<=2,hz+' Hz produced '+draws+' pictures');
    assert.ok(updates>=70&&updates<=81,'the touch overlay was updated '+updates+' times');
  });
});

test('releasing a direction while a menu or a modifier owns the keys stops the walk',async()=>{
  for(const owner of ['menu','ctrlKey','altKey','metaKey'])await indoorWalk(({advance,key,document,user})=>{
    key('keydown');advance(50);
    const yaw=user.yaw;
    assert.ok(yaw>0);
    if(owner==='menu')document.querySelector=()=>({});
    key('keyup',{[owner]:true});
    document.querySelector=()=>null;
    advance(100);
    assert.equal(user.yaw,yaw,owner);
  });
});
