import test from 'node:test';
import assert from 'node:assert/strict';
import {boardingAt,PassengerBoardingLayer,passageMatrix,BoardingSteps} from '../../../visualization/web/passenger_boarding.js';
import {cabinAt,manualCabinAt} from '../../../visualization/web/cabin_passengers.js';
const plan={vehicle:{id:'test'},legs:[{path:[[127,37,100]]}],boarding:{count:3,path:[[127,37],[127.0001,37]],
  distances_m:[0,10],walk_mps:1,walk_s:10,enter_s:1,release_s:[1,3,5],duration_s:18,asset_id:'person',height_m:1.75}};

test('five open steps on stringers span deck to sill for boarding and reversed alighting',()=>{
  class Descriptor {constructor(object){Object.assign(this,object);}}
  class Point {constructor(x,y,z){Object.assign(this,{x,y,z});} static fromDegrees(...v){return new Point(...v);}}
  const C={Cartesian3:Point,Primitive:Descriptor,GeometryInstance:Descriptor,PerInstanceColorAppearance:Descriptor,
    Matrix4:{clone:a=>({...a}),fromRotationTranslation:(rotation,p)=>p,multiplyByScale:(m,s,out)=>Object.assign(out,{s})},
    Matrix3:{fromRotationY:x=>x},CylinderGeometry:Descriptor,
    Color:{fromCssColorString:s=>s},ColorGeometryInstanceAttribute:{fromColor:s=>s},BoxGeometry:{fromDimensions:o=>o},
    HeadingPitchRoll:class{},Transforms:{headingPitchRollToFixedFrame:p=>p}};
  const draws=[],scene={primitives:{add(p){draws.push(p);return p;},remove(p){draws.splice(draws.indexOf(p),1);}}};
  const stairs=new BoardingSteps(C,scene),foot=[127,37],sill=[127+.000014,37],b={path:[foot,sill],path_height_offsets_m:[0,1.33],door_side:-1};
  stairs.update(b,80,true);
  assert.equal(draws.length,1);const primitive=draws[0],treads=primitive.geometryInstances.filter(part=>part.id);
  assert.deepEqual(treads.map(part=>part.id),[0,1,2,3,4].map(i=>`tread:${i}`));
  assert.equal(treads[0].geometry.dimensions.y,.52);
  // Its origin is the sill, set forward of the walking line to clear the undercarriage behind the hatch.
  assert.ok(Math.abs((primitive.modelMatrix.y-sill[1])*111320-.111)<1e-8);
  assert.ok(Math.abs(primitive.modelMatrix.z-81.33)<1e-8);
  // The top faces are where the feet are put: a fifth of the rise lower with every step out.
  const run=.000014*Math.cos(37*Math.PI/180)*111320;
  treads.forEach((part,i)=>{
    assert.ok(Math.abs(part.modelMatrix.z+part.geometry.dimensions.z/2+i*1.33/5)<.01,'top face');
    assert.ok(Math.abs(part.modelMatrix.x-(i+.5)*run/5)<1e-6,'one behind the other');
  });
  const low=Math.min(...primitive.geometryInstances.filter(part=>part.geometry.dimensions).map(part=>part.modelMatrix.z-part.geometry.dimensions.z/2));
  assert.ok(low>-1.33-.02,'and nothing goes into the deck');
  stairs.update({...b,alighting:true,path:[sill,foot],path_height_offsets_m:[1.33,0]},80,true);
  assert.equal(draws[0],primitive);
  // it unfolds from the sill, whole
  stairs.update({...b,alighting:true,path:[sill,foot],path_height_offsets_m:[1.33,0]},80,true,.45);
  assert.ok(primitive.modelMatrix.s.x>.3&&primitive.modelMatrix.s.x<.5);assert.equal(primitive.modelMatrix.s.y,1);
  stairs.update(b,80,false);assert.equal(primitive.show,false);
  stairs.destroy();assert.equal(draws.length,0);
  const schedule={count:1,path:[foot,sill],distances_m:[0,1.3],path_height_offsets_m:[0,1.33],
    walk_mps:1,enter_s:1,duration_s:5,release_s:[0],passenger_routes:[{seat_index:0,
      path:[foot,sill,[sill[0]+.1,sill[1]]],distances_m:[0,1.3,2.3],sill_distance_m:1.3,
      path_height_offsets_m:[0,1.33,1.33],path_altitudes_m:[80,81.33,81.33],walk_s:2.3}]};
  const onTread=boardingAt({...plan,boarding:schedule},.4).passengers[0];
  assert.ok(Math.abs(onTread.height_offset_m-1.33*2/5)<1e-8);
  assert.ok(Math.abs(onTread.altitude_m-80-1.33*2/5)<1e-8);
});

test('a passenger crosses the sill at cabin height and hands over to the assigned seat',()=>{
  const route={seat_index:1,path:[[0,0],[0,10],[0,12]],distances_m:[0,10,12],
    path_height_offsets_m:[0,1,1.2],path_altitudes_m:[100,101,101.2],sill_distance_m:10,walk_s:12};
  const schedule={...plan.boarding,count:1,release_s:[2],passenger_routes:[route],walk_height_m:1.22,walk_width_m:.42};
  const sample=t=>boardingAt({...plan,boarding:schedule},t).passengers[0];
  assert.equal(sample(10).height_scale,1);
  assert.ok(sample(11.5).height_scale>1.22/1.75 && sample(11.5).height_scale<1);
  assert.equal(sample(12).width_scale,.42/(1.75*.924/2.7));
  const C={Matrix4:{multiplyByScale:(m,s)=>s}};
  const tall=passageMatrix(C,sample(12),{}, {},schedule,1.85);
  assert.equal(tall.z*1.85,1.22);
  assert.ok(Math.abs(tall.y*1.85*.924/2.7-.42)<1e-9);
  assert.equal(sample(13).altitude_m,101.1);
  assert.equal(sample(13).latitude,11);
  assert.equal(sample(14.99).visible,true);
  assert.deepEqual(cabinAt(null,{walk:schedule,phase:'boarding',elapsed_s:14.99}).seats,[]);
  assert.deepEqual(cabinAt(null,{walk:schedule,phase:'boarding',elapsed_s:15}).seats,[1]);
  assert.equal(sample(15).visible,false);
  assert.deepEqual(manualCabinAt({walk:schedule,start_s:0,alighting_start_s:null},100).seats,[1]);
  assert.deepEqual(manualCabinAt({walk:schedule,start_s:0,alighting_start_s:90},91.99).seats,[1]);
  assert.deepEqual(manualCabinAt({walk:schedule,start_s:0,alighting_start_s:90},92).seats,[]);
  assert.deepEqual(manualCabinAt({walk:schedule,start_s:0},4).seats,[]);
  assert.equal(boardingAt({...plan,boarding:{...schedule,walk_visible:false}},12).passengers[0].visible,false);
});
test('one passenger per manifest entry, staggered release and exact boarding completion',()=>{
  assert.equal(boardingAt(plan,0).passengers.filter(p=>p.visible).length,0);
  assert.equal(boardingAt(plan,4).passengers.filter(p=>p.visible).length,2);
  assert.equal(boardingAt(plan,12).boarded,1);
  assert.equal(boardingAt(plan,16).boarded,3);
  assert.equal(boardingAt(plan,18).active,false);
});
test('seek and rewind are deterministic, with no accumulated passenger state',()=>{
  const a=boardingAt(plan,6);boardingAt(plan,50);
  assert.deepEqual(boardingAt(plan,6),a);
  assert.equal(boardingAt({},5),null);
  assert.equal(boardingAt(plan,NaN),null);
});
test('distant/completed flights never load people; late loads are destroyed after clear',async()=>{
  let loaded=0,destroyed=0,resolve;
  const C={Cartesian3:class {static fromDegrees(){return {};}static distance(){return 9999;}},
    PrimitiveCollection:class {},Transforms:{eastNorthUpToFixedFrame:()=>[]},Axis:{Z:2,Y:1},
    Model:{fromGltfAsync(){loaded++;return new Promise(r=>resolve=r);}}};
  const scene={primitives:{add:x=>x,remove(){}},camera:{positionWC:{}},requestRender(){}};
  const layer=new PassengerBoardingLayer(C,scene,plan,()=>({uri:'/person.glb'}));
  layer.update(5);assert.equal(loaded,0);
  C.Cartesian3.distance=()=>20;
  layer.update(20);assert.equal(loaded,0);
  layer.update(5);layer.update(6);assert.equal(loaded,1,'only one bounded load batch');
  layer.destroy();resolve({destroy(){destroyed++;}});
  await new Promise(r=>setTimeout(r,0));assert.equal(destroyed,1);
});

test('alighting starts only with charge, follows arrival path and resets on rewind',()=>{
  const arrival={...plan.boarding,path:[[128,36],[128.0001,36]],start_stage:'charge'};
  const p={...plan,alighting:arrival,legs:[...plan.legs,{stage:'charge',start_s:100,path:[[128,36,200]]}]};
  assert.equal(boardingAt(p,99).active,false);
  assert.equal(boardingAt(p,100).phase,'alighting');
  assert.equal(boardingAt(p,100).passengers.filter(p=>p.visible).length,0);
  assert.equal(boardingAt(p,104).passengers.filter(p=>p.visible).length,2);
  assert.equal(boardingAt(p,104).schedule,arrival);
  assert.ok(boardingAt(p,104).passengers[0].longitude>=128);
  assert.equal(boardingAt(p,116).boarded,3);
  assert.equal(boardingAt(p,118).active,false);
  assert.equal(boardingAt(p,4).phase,'boarding');
  p.legs[1].start_s=200;
  assert.equal(boardingAt(p,104).active,false,'Native retiming shifts alighting with charge');
  assert.equal(boardingAt(p,204).phase,'alighting');
});

test('departure and arrival reuse the same bounded pool at each resolved deck height',async()=>{
  let loads=0;
  const C={Cartesian3:class {
    static fromDegrees(x,y,z,ellipsoid,result={}){return Object.assign(result,{x,y,z});}
    static distance(){return 10;}
  },PrimitiveCollection:class {add(x){return x;}},Matrix4:class {},HeadingPitchRoll:class {},
    Math:{toRadians:x=>x*Math.PI/180},Axis:{Z:2,Y:1},
    Transforms:{eastNorthUpToFixedFrame:x=>x,headingPitchRollToFixedFrame:(p,h,e,f,r)=>Object.assign(r,p)},
    Model:{async fromGltfAsync(){loads++;return {ready:false};}}};
  const p={...plan,alighting:{...plan.boarding,path:[[128,36],[128.0001,36]]},
    legs:[...plan.legs,{stage:'charge',start_s:100,path:[[128,36,200]]}]};
  const scene={primitives:{add:x=>x,remove(){}},camera:{positionWC:{}},requestRender(){}};
  const layer=new PassengerBoardingLayer(C,scene,p,()=>({uri:'/person.glb'}));
  layer.update(7);await new Promise(r=>setTimeout(r,0));layer.update(7);
  assert.equal(loads,3);assert.equal(layer.slots[0].model.modelMatrix.z,100.03);
  layer.update(107);
  assert.equal(loads,3);assert.equal(layer.slots[0].model.modelMatrix.z,200.03);
  assert.ok(layer.slots.every(s=>s.model.show));
  layer.update(118);assert.ok(layer.slots.every(s=>!s.model.show));
  layer.update(7);assert.equal(loads,3);assert.equal(layer.slots[0].model.modelMatrix.z,100.03);
});

function kpPlan(out=false) {
  const M=111320, pt=(x,y)=>[x/M,y/M];
  const path=[pt(0,-2),pt(0,0),pt(1.68,0),pt(2,0),pt(2,.3)], heights=[0,0,1.32,1.32,1.15];
  const distances_m=out?[0,.3,.62,2.3,4.3]:[0,2,3.68,4,4.3];
  const times_s=out?[0,2,2.6,5.6,7.6]:[0,2,5,5.6,6.1];
  if(out){path.reverse();heights.reverse();}
  const track={path,distances_m,path_height_offsets_m:heights,times_s,seat_index:0,
    path_altitudes_m:heights.map(y=>y+100),walk_s:times_s.at(-1),sill_distance_m:distances_m[2],
    sill_s:times_s[2],foot_s:times_s[out?3:1],seat:{figure:'aerodt_person_01',heading_deg:180,at:pt(2,.76)}};
  return {...plan,boarding:{count:1,path:out?path.slice(2):path.slice(0,3),alighting:out,
    distances_m:out?[0,1.68,3.68]:[0,2,3.68],path_height_offsets_m:out?[1.32,0,0]:[0,0,1.32],
    boarding_motion:{version:1,run_m:1.68,treads:6,heading_deg:0,seat_top_m:.356,stair_open_s:2.6},
    door_side:1,height_m:1.75,walk_height_m:1.22,walk_width_m:.42,walk_mps:1.15,enter_s:1.5,
    duration_s:17,release_s:[4],passenger_routes:[track]}};
}

test('a gate pilot precedes the first traveller, hands over once and never takes a passenger seat',async()=>{
  const {pilotRun,assistanceAt}=await import('../../../visualization/web/boarding_staff.js');
  const p=kpPlan(),b=p.boarding,r=b.passenger_routes[0];
  b.lounge={queue:[r.path[0]],gather:[{appear_s:-600,path:r.path,distances_m:r.distances_m}]};
  const original=structuredClone(b),run=pilotRun(b),seat=b.release_s[0]+r.walk_s+b.enter_s;
  const cabin=elapsed_s=>cabinAt(null,{phase:'boarding',walk:b,elapsed_s});
  assert.equal(cabinAt(null,{phase:'gathering',walk:b,elapsed_s:-1}).pilotAboard,false);
  assert.ok(run.foot>=b.boarding_motion.stair_open_s+1.6);
  assert.ok(run.delay>0);
  const mid=run.foot+(r.sill_s-r.foot_s)*.39;
  const early=boardingAt(p,mid);
  assert.ok(Math.abs(early.pilot.pose.step-3)<1e-6);
  assert.ok(early.passengers[0].pose.step<0);
  assert.equal(early.total,1);assert.equal(early.boarded,0);
  assert.equal(assistanceAt(b,3.5).action,'deploy');
  assert.equal(assistanceAt(b,b.release_s[0]+r.foot_s+run.delay).action,'guide');
  assert.equal(assistanceAt(b,b.duration_s-2).action,'stow');
  assert.equal(cabin(run.end-.001).pilotAboard,false);
  assert.ok(boardingAt(p,run.end-.001).pilot.pose.sit>.99);
  assert.equal(boardingAt(p,run.end).pilot,null);
  assert.notEqual(cabin(run.end).pilotAboard,false);
  assert.deepEqual(cabin(seat-.001).seats,[]);
  assert.deepEqual(cabin(seat).seats,[0]);
  assert.equal(boardingAt(p,seat).boarded,1);
  assert.deepEqual(boardingAt(p,mid).pilot,early.pilot);
  assert.deepEqual(b,original);
  const arrival=kpPlan(true).boarding;
  assert.equal(pilotRun(arrival),null);
  assert.equal(assistanceAt(arrival,arrival.release_s[0]+arrival.passenger_routes[0].foot_s).action,'welcome');
});

test('an exterior-only aircraft hands the pilot over at the exterior limit',async()=>{
  const {pilotRun}=await import('../../../visualization/web/boarding_staff.js');
  const b={...plan.boarding,exterior_limit_m:10,distances_m:[0,10,11],walk_s:11,
    path:[[127,37],[127.0001,37],[127.00011,37]],release_s:[2],
    lounge:{gather:[{appear_s:-600}]},crew:{at_post_s:9.75}};
  const run=pilotRun(b);
  assert.ok(run.end>=9.75);
  assert.ok(boardingAt({boarding:b},run.end-.01).pilot.longitude<127.0001);
  assert.equal(boardingAt({boarding:b},run.end).pilot,null);
  assert.equal(pilotRun({...b,walk_visible:false}),null);
});

test('KP2 follows the timed tread contacts in both directions and turns continuously even on a scrub',()=>{
  for(const out of [false,true]) {
    const p=kpPlan(out),track=p.boarding.passenger_routes[0],at=t=>boardingAt(p,4+t).passengers[0];
    const contact=at((track.foot_s+track.sill_s)/2);
    assert.ok(Math.abs(contact.height_offset_m-.66)<.00001);
    assert.equal(contact.altitude_m,100.66);
    assert.ok(Math.abs(contact.pose.step-3)<1e-5);
    assert.equal(contact.height_scale,1);
    assert.equal(contact.width_scale,1);
    let last=at(0);
    for(let i=1;i<=760;i++){
      const u=at(i*.01);
      assert.ok(Math.abs(u.height_offset_m-last.height_offset_m)<.009);
      const degrees=Math.abs(((u.heading-last.heading+540)%360)-180);
      assert.ok(degrees<3.6,`rotation ${degrees} at ${i} out=${out}`);
      assert.ok(111320*Math.hypot(u.latitude-last.latitude,u.longitude-last.longitude)<.016);
      last=u;
    }
    assert.deepEqual(at((track.foot_s+track.sill_s)/2),contact);
    const seated=at(out?0:7.6);
    assert.ok(seated.pose.sit>.99999);
    assert.ok(Math.abs(seated.heading%360)===180);
    assert.ok(Math.abs(seated.latitude-track.seat.at[1])<1e-11);
    assert.equal(seated.visible,out);
    const hold=at(out?1.3:6.3);
    const matrix={};assert.equal(passageMatrix({},hold,matrix,{},p.boarding),matrix);
  }
});

test('KP2 stair uses the crew time in the compact day observation',async()=>{
  const {stepsUnfold}=await import('../../../visualization/web/passenger_boarding.js');
  const p=kpPlan().boarding;
  assert.equal(stepsUnfold(p,2.25),0);
  assert.ok(Math.abs(stepsUnfold(p,3.4)-.5)<1e-8);
});

test('the planted ankle stays on its tread while the other leg swings, without stretching bones',async()=>{
  const {stepLegs}=await import('../../../visualization/web/boarding_pose.js');
  for(const out of [false,true]){
    const p=kpPlan(out),track=p.boarding.passenger_routes[0];
    const pose=s=>boardingAt(p,4+track.foot_s+(track.sill_s-track.foot_s)*s/6).passengers[0].pose;
    for(let s=1;s<=5;s++){
      const a=stepLegs(pose(s-.24),1),b=stepLegs(pose(s+.24),1);
      const support=s%2?'l':'r';
      for(const [legs,x] of [[a,s-.24],[b,s+.24]]){
        const foot=legs[support];
        assert.ok(Math.abs(foot.y+.22*x-.075-.22*s)<1e-6);
        const tread=x*.28+(out?-1:1)*foot.z;
        assert.ok(tread<(s*.28) && tread>(s-1)*.28);
        for(const leg of [legs.l,legs.r]){
          assert.ok(leg.bend>0 && leg.bend<Math.PI);
          const forward=.43*Math.sin(leg.thigh)+.425*Math.sin(leg.thigh-leg.bend);
          const down=.43*Math.cos(leg.thigh)+.425*Math.cos(leg.thigh-leg.bend);
          assert.ok(Math.abs(forward-leg.z)<1e-5);
          assert.ok(Math.abs(down-(legs.hip-leg.y))<1e-5);
        }
      }
      assert.ok(Math.abs((a[support].z-b[support].z)*(out?-1:1)-.48*.28)<1e-6);
    }
  }
});

test('both KP2 hatches build one open stair from the same six supports as the feet',()=>{
  class Spec{constructor(args){Object.assign(this,args);}}
  class Point{constructor(x,y,z){Object.assign(this,{x,y,z});}static fromDegrees(...xyz){return new Point(...xyz);}}
  const C={Cartesian3:Point,Matrix4:{clone:a=>({...a}),fromRotationTranslation:(rotation,p)=>p,
    multiplyByScale:(m,s,out)=>Object.assign(out,{s})},Matrix3:{fromRotationY:x=>x},Primitive:Spec,
    GeometryInstance:Spec,PerInstanceColorAppearance:Spec,Color:{fromCssColorString:s=>s},
    ColorGeometryInstanceAttribute:{fromColor:s=>s},BoxGeometry:{fromDimensions:v=>v},
    CylinderGeometry:Spec,ShowGeometryInstanceAttribute:class{},HeadingPitchRoll:class{},Transforms:{headingPitchRollToFixedFrame:p=>p}};
  for(const out of [false,true]){
    const draws=[],layer=new BoardingSteps(C,{primitives:{add:m=>(draws.push(m),m)}});
    const schedule=kpPlan(out).boarding;
    layer.update(schedule,110,true,.5);
    const steps=draws[0].geometryInstances.filter(o=>o.id);
    assert.equal(steps.length,6);
    assert.equal(draws[0].modelMatrix.s.x,.5);
    assert.equal(draws[0].modelMatrix.s.y,1);
    assert.ok(steps.every(o=>o.geometry.dimensions.z<.065));
    assert.ok(Math.abs(steps[5].modelMatrix.z-steps[0].modelMatrix.z+1.10)<.001);
    layer.update({...schedule},110,true,1);
    assert.equal(draws[0].modelMatrix.s.z,1);
    assert.equal(draws.length,1);
  }
});

test('the gripping hand runs along the aft rail and releases at the cabin',async()=>{
  const {handContact}=await import('../../../visualization/web/boarding_pose.js');
  for(const out of [false,true])for(const side of [1,-1]){
    const p=kpPlan(out);p.boarding.door_side=side;
    const contact=t=>handContact(boardingAt(p,4+t).passengers[0].pose,1);
    assert.equal(contact(0).weight,0);
    const c=contact(out?4.1:3.5);
    assert.equal(c.left,side*(out?-1:1)>0);
    assert.equal(c.weight,1);
    assert.ok(Math.abs(Math.abs(c.x)-.271)<1e-6);
    assert.ok(Math.abs(c.y-(.885+(out?-1:1)*c.z*1.32/1.68))<1e-6);
    assert.equal(contact(7.59).weight,0);
  }
});

test('KP2 cabin and deck footsteps carry the distance from the lounge in both directions',()=>{
  for (const out of [false,true]) {
    const p=kpPlan(out), b=p.boarding, r=b.passenger_routes[0], get=t=>boardingAt(p,4+t).passengers[0];
    const q=[-3/111320,-2/111320],door=[0,-2/111320];
    b.lounge={queue:[q],queue_bearing_deg:90,path:[door,q],distances_m:[0,3],duration_s:3};
    const gate=out?r.walk_s:0;
    let last=get(gate-1.2);
    for(let i=-119;i<120;i++){
      const u=get(gate+i*.01), degrees=Math.abs(((u.heading-last.heading+540)%360)-180);
      assert.ok(degrees<3.6,'turn at the door '+degrees);
      assert.ok(u.stride_m>last.stride_m && u.stride_m-last.stride_m<.014,'distance at the door '+u.stride_m);
      last=u;
    }
    assert.ok(Math.abs(get(gate).stride_m-(out?r.distances_m.at(-1):3))<1e-5);
  }
});
