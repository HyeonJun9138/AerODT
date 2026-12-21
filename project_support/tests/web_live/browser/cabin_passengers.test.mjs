import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cabinAt,showCabin,showDoors} from '../../../../digital_twin/visualization/web/cabin_passengers.js';
import {ManualTurnaround} from '../../../../digital_twin/visualization/web/manual_turnaround.js';
const walk={phase:'boarding',elapsed_s:0,walk:{release_s:[2,4,6],walk_s:10,enter_s:1,duration_s:19,door_side:-1}};
test('seat changes occur at the door; rewind and multiple aircraft remain independent',()=>{
 assert.deepEqual(cabinAt(null,{...walk,elapsed_s:12}).seats,[]);
 assert.deepEqual(cabinAt(null,{...walk,elapsed_s:13}).seats,[0]);
 assert.deepEqual(cabinAt(null,{...walk,elapsed_s:17}).seats,[0,1,2]);
 assert.deepEqual(cabinAt(null,{...walk,phase:'alighting',elapsed_s:4}).seats,[2]);
 assert.deepEqual(cabinAt(null,walk).seats,[]);
 assert.deepEqual(cabinAt({on_board:2}).seats,[0,1]);
});
test('door opens before first passenger release and closes before taxi',()=>{
 assert.equal(cabinAt(null,walk).open,0);
 assert.equal(cabinAt(null,{...walk,elapsed_s:2}).open,1);
 assert.equal(cabinAt(null,{...walk,elapsed_s:19}).open,0);
 assert.equal(cabinAt(null,walk).side,-1);
});
test('only occupied seat nodes appear, camera seat hidden, correct door only',()=>{
 const nodes=Object.fromEntries(['a','b','c','left','right'].map(k=>[k,{originalMatrix:{}}]));
 const C={Cartesian3:class{},Matrix4:class{static multiplyByScale(){return 'size'}static multiply(a,b){return b}static fromRotationTranslation(r){return r}},Matrix3:{fromRotationY:x=>x}};
 const model={ready:true,getNode:n=>nodes[n]},profile={occupant_nodes:['a','b','c'],ground_door:{nodes:{left:'left',right:'right'},open_deg:78}};
 showCabin(C,model,profile,[0,2],{ownSeat:'a'});
 assert.equal(nodes.a.show,false);assert.equal(nodes.b.show,false);assert.equal(nodes.c.show,true);
 // `right` is the starboard hatch and swings positive, `left` the port hatch
 // and negative, so each free edge travels away from the fuselage. The side
 // that is not being used stays shut. Both halves are pinned here because
 // the two keys once named the nodes on the opposite sides, which opened the
 // door away from the stairs and the queue.
 showDoors(C,model,profile,{side:-1,open:1});
 assert.ok(nodes.left.matrix<0,'the port hatch swings outward');
 assert.equal(nodes.right.matrix,0,'the starboard hatch stays shut');
 showDoors(C,model,profile,{side:1,open:1});
 assert.ok(nodes.right.matrix>0,'the starboard hatch swings outward');
 assert.equal(nodes.left.matrix,0,'the port hatch stays shut');
 showDoors(C,model,profile,{side:1,open:0});assert.equal(Math.abs(nodes.right.matrix),0);
 showCabin(C,model,profile,[]);assert.equal(nodes.c.show,false);
});

test('returning a model from manual handling restores the paused replay door pose', () => {
  const C = {Matrix3: {fromRotationY: angle => angle}, Matrix4: class {
    static fromRotationTranslation(angle) {return angle;}
    static multiply(base, angle) {return base + angle;}
  }, Cartesian3: {fromDegrees: (...p) => p, distance: () => 0}};
  const profile = {ground_door: {nodes: {right:'r',left:'l'}, open_deg:78}};
  const model = () => {
    const nodes = {r:{originalMatrix:0}, l:{originalMatrix:0}};
    return {ready:true, getNode: name => nodes[name]};
  };
  const a = model(), b = model();
  const handling = new ManualTurnaround(C, {scene:{camera:{positionWC:{}}}}, {});
  const sample = {time_s:2, ground_handling:{start_s:0, position:[0,0,0], door_side:1,
    door_open:1, crew_start_s:0, crew_walk_s:1}};
  const paused = {side:-1,open:.5};
  for (const m of [a,b]) {
    showDoors(C, m, profile, paused);
    assert.equal(m.getNode('l').matrix, -39*Math.PI/180);
    handling.update(sample, m, {cockpit:profile}, {}, true);
    assert.equal(m.getNode('r').matrix, 78*Math.PI/180);
  }
  // Rebinding during the same procedure releases A; ending it releases B.
  handling.update({}, b, {cockpit:profile}, {}, true);
  for (const m of [a,b]) {
    assert.equal(m.getNode('r').matrix, 0);
    showDoors(C, m, profile, paused);
    assert.equal(m.getNode('l').matrix, -39*Math.PI/180);
    assert.equal(m.getNode('r').matrix, 0);
  }
});

test('KP2A manual and replay hatch poses keep both jamb bearings fixed throughout an outward swing', () => {
  const folder = new URL('../../../../digital_twin/model_library/visual_assets/aircraft/civilian/kp2a/', import.meta.url);
  const asset = JSON.parse(readFileSync(new URL('asset.json', folder)));
  const buffer = readFileSync(new URL(asset.flight_visual.path, folder));
  const doc = JSON.parse(buffer.subarray(20, 20 + buffer.readUInt32LE(12)));
  const roots = doc.scenes[doc.scene ?? 0].nodes.map(i => doc.nodes[i]);
  // Independently sampled on the fixed donor skin, with the bearing stand-off,
  // in unscaled +X-forward / +Y-up / +Z-starboard glTF scene coordinates.
  const bearings = {
    right: [[.72, .830, .58429859], [.72, .975, .59262548]],
    left:  [[.72, .830, -.58102945], [.72, .975, -.58958944]],
  };
  // The two runtime paths only need Cesium's local-Y rotation and column-major
  // multiplication. Carry points through affine maps to expose ordering errors.
  const C = {
    Matrix3: {fromRotationY: a => ([x,y,z]) =>
      [Math.cos(a)*x + Math.sin(a)*z, y, -Math.sin(a)*x + Math.cos(a)*z]},
    Matrix4: class {
      static fromRotationTranslation(rotate) {return rotate;}
      static multiply(left, right) {return point => left(right(point));}
    },
    Cartesian3: {fromDegrees: (...p) => p, distance: () => 0},
  };
  const sides = Object.entries(asset.cockpit.ground_door.nodes);
  function authoredPose(root) {
    if (root.matrix) {
      const m = root.matrix;
      return ([x,y,z]) => [0,1,2].map(i => m[i]*x + m[4+i]*y + m[8+i]*z + m[12+i]);
    }
    const [x,y,z,w] = root.rotation ?? [0,0,0,1], scale = root.scale ?? [1,1,1];
    const origin = root.translation ?? [0,0,0];
    return point => {
      const [px,py,pz] = point.map((v,i) => v*scale[i]);
      const tx=2*(y*pz-z*py), ty=2*(z*px-x*pz), tz=2*(x*py-y*px);
      return [origin[0]+px+w*tx+y*tz-z*ty, origin[1]+py+w*ty+z*tx-x*tz,
        origin[2]+pz+w*tz+x*ty-y*tx];
    };
  }
  const model = () => {
    const nodes = new Map(sides.map(([, name]) => {
      const root = roots.find(n => n.name === name);
      assert.ok(root, name + ' must be a reachable scene root');
      const authored = authoredPose(root);
      return [name, {originalMatrix: authored, matrix: authored}];
    }));
    return {ready: true, getNode: name => nodes.get(name)};
  };
  const replay = model(), manual = model();
  const ground = new ManualTurnaround(C, {scene: {camera: {positionWC: {}}}}, {});
  const close = (point, expected, label, tolerance=1e-7) =>
    assert.ok(Math.hypot(...point.map((v,i) => v-expected[i])) < tolerance, label);
  const {open_deg: degrees} = asset.cockpit.ground_door;
  for (const side of [1,-1]) {
    for (const open of [0, 15/degrees, .5, 1, .5, 15/degrees, 0]) {
      showDoors(C, replay, asset.cockpit, {side, open});
      ground.update({time_s: 2, ground_handling: {start_s: 0, position: [0,0,0], door_side: side,
        door_open: open, crew_start_s: 0, crew_walk_s: 1}}, manual, asset, {}, true);
      for (const [label,name] of sides) {
        const node = replay.getNode(name), other = manual.getNode(name);
        const [lower,upper] = bearings[label];
        const length = Math.hypot(...upper.map((v,i) => v-lower[i]));
        const sign = label === 'right' ? 1 : -1;
        const angle = sign === side ? sign*open*degrees*Math.PI/180 : 0;
        for (const pose of [node.matrix, other.matrix]) {
          close(pose([0,0,0]), lower, label+' lower bearing walked', .001);
          close(pose([0,length,0]), upper, label+' upper bearing walked', .001);
          // The aft panel edge swings outward with the given magnitude. This
          // also checks the inactive hatch, zero pose and reverse progression.
          const sample = [-.5, length/2, 0];
          const expected = node.originalMatrix([-.5*Math.cos(angle), length/2, .5*Math.sin(angle)]);
          close(pose(sample), expected, label+' latch at open='+open);
        }
      }
    }
  }
});

test('archived alighting holds each seat until that person is walking, once only, on rewind too',async()=>{
 const {walkersAt}=await import('../../../../digital_twin/visualization/web/passenger_boarding.js');
 for (const hold of [2.4,0]){
   const b={...walk.walk,count:3,path:[[127,37],[127.0001,37]],distances_m:[0,10],walk_mps:1,alighting:true,crew:{hold_s:hold}};
   const at=t=>cabinAt(null,{walk:b,phase:'alighting',elapsed_s:t});
   for(const index of [1,2,0]){
     for(const delta of [-.01,0,.01,1.5,-.001]){
       const t=b.release_s[index]+hold+delta;
       const seated=at(t).seats.includes(index);
       const p=walkersAt(b,t).passengers[index];
       assert.notEqual(seated,p.visible,'one body through the release '+t);
     }
   }
   assert.equal(at(hold+19).open,0);
   assert.equal(at(hold+16).open,1);
 }
});

test('the cruise display reads the schedule without evaluating walking poses',async()=>{
 const {boardingWindow}=await import('../../../../digital_twin/visualization/web/passenger_boarding.js');
 const b={...walk.walk,release_s:[1,3],count:2,height_m:1.75,walk_mps:1};
 const plan={boarding:b,legs:[{stage:'charge',start_s:300}],alighting:{...b,alighting:true,crew:{hold_s:2.4}}};
 assert.equal(boardingWindow(plan,10).active,true);
 assert.equal(boardingWindow(plan,100).active,false);
 assert.equal(boardingWindow(plan,321).active,true);
 assert.equal(boardingWindow(plan,322).active,false);
 const leg=boardingWindow(plan,301);
 assert.equal(leg.schedule,plan.alighting);
 assert.equal(leg.elapsed_s,1);
 assert.deepEqual(cabinAt(null,{walk:b,phase:'boarding',elapsed_s:100}).seats,[0,1]);
 assert.equal(boardingWindow(plan,NaN),null);
});

test('seated head motion uses the playhead, holds for a transfer and replays exactly after seeking',()=>{
 const C={Cartesian3:class{},Matrix4:class{static multiplyByScale(){return 1;}}};
 const clock={x:0,y:0,z:0,w:0};
 const model={ready:true,getNode:()=>null,customShader:{uniforms:{u_kp2Seated:{value:clock}}}};
 const draw=(seconds,doorOpen=0)=>{showCabin(C,model,{occupant_nodes:[]},[],{seconds,doorOpen});return {...clock};};
 const at=draw(1.75);
 assert.ok(at.x>0 && at.y===1 && at.z===1);
 assert.equal(draw(3,1).y,0);
 assert.deepEqual(draw(1.75),at);
 assert.deepEqual(draw(1.75+96),at);
 assert.ok(draw(-.6).x>0);
 assert.equal(draw(NaN).z,0);
});
