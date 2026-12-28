import test from 'node:test';
import assert from 'node:assert/strict';
import {ScenarioPassengerLayer} from '../../../visualization/web/scenario_passengers.js';
import {BoardingSteps} from '../../../visualization/web/passenger_boarding.js';

class Spec {constructor(options){Object.assign(this,options);}}
class Point {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}static fromDegrees(...at){return new Point(...at);}
  static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}}
class Matrix {static clone(m,out=new Matrix()){return Object.assign(out,m);}static fromRotationTranslation(r,p){return Object.assign(new Matrix(),{at:p});}
  static multiplyByScale(m,s,out){return Object.assign(out,m,{size:s.x});}}
const C={Cartesian3:Point,Matrix4:Matrix,Matrix3:{fromRotationY:a=>a},Primitive:Spec,GeometryInstance:Spec,
  PerInstanceColorAppearance:Spec,Color:{fromCssColorString:s=>s},ColorGeometryInstanceAttribute:{fromColor:s=>s},
  BoxGeometry:{fromDimensions:v=>v},CylinderGeometry:Spec,ShowGeometryInstanceAttribute:Spec,HeadingPitchRoll:class {},
  Transforms:{headingPitchRollToFixedFrame:p=>Object.assign(new Matrix(),{at:p})},PrimitiveCollection:class {add(p){return p;}}};
const M=111320;
// A KP-2 hatch `east` metres along the deck, its sill `rise` above it.
const hatch=(east,rise=1.32)=>{
  const at=(x,y)=>[(east+x)/M,y/M],path=[at(0,-2),at(0,0),at(1.68,0),at(2,0),at(2,.3)],heights=[0,0,rise,rise,rise-.17];
  return {count:1,path:path.slice(0,3),distances_m:[0,2,3.68],path_height_offsets_m:heights.slice(0,3),door_side:1,
    boarding_motion:{version:1,run_m:1.68,treads:6,heading_deg:0,seat_top_m:.356,stair_open_s:2.6},
    height_m:1.75,walk_height_m:1.22,walk_width_m:.42,walk_mps:1.15,enter_s:1.5,duration_s:17,release_s:[4],
    passenger_routes:[{path,distances_m:[0,2,3.68,4,4.3],path_height_offsets_m:heights,path_altitudes_m:heights,times_s:[0,2,5,5.6,6.1],
      seat_index:0,walk_s:6.1,sill_distance_m:3.68,sill_s:5,foot_s:2,seat:{figure:'person',heading_deg:180,at:at(2,.76)}}]};
};
function deck() {
  const drawn=[];let made=0;
  const scene={camera:{positionWC:new Point()},primitives:{add(p){if(p.geometryInstances){made++;drawn.push(p);}return p;},
    remove(p){const at=drawn.indexOf(p);if(at>=0)drawn.splice(at,1);}}};
  return {scene,drawn,made:()=>made};
}

test('a deck reached in the middle of its boardings builds one stair a turn, the nearest first, each folding out',()=>{
  const {scene,drawn,made}=deck();let now=1000;
  const layer=new ScenarioPassengerLayer(C,scene,{now:()=>now});
  layer.shown=true;layer.fetchedAt=Infinity;layer.stations={};
  let open=[30,10,20].map(east=>({id:`S${east}`,schedule:hatch(east),deck:0,distance:east,unfold:1}));
  layer.people=(eye,stairs)=>{stairs.push(...open);return [];};
  const size=id=>layer.steps.get(id).primitive?.modelMatrix.size;
  assert.equal(layer.update(),true,'the others wait: the next frame is asked for');
  assert.equal(made(),1);assert.ok(layer.steps.get('S10').primitive&&!layer.steps.get('S20').primitive);
  assert.equal(drawn[0].show,false,'not there all at once');
  now+=120;layer.update();assert.equal(made(),2);assert.equal(size('S10'),.5);assert.ok(layer.steps.get('S20').primitive);
  now+=120;layer.update();assert.equal(made(),3);assert.equal(size('S10'),1);assert.equal(size('S20'),.5);
  now+=240;layer.update();assert.ok(drawn.every(p=>p.show&&p.modelMatrix.size===1));
  assert.equal(layer.update(),false,'at rest');
  // An hour of traffic: hatches shut and others open, on the stairs that are there.
  for(let k=0;k<5;k++){
    open=[1,2,3].map(n=>({id:`T${k}${n}`,schedule:hatch(100*k+n),deck:0,distance:n,unfold:1}));
    now+=1000;layer.update();now+=300;layer.update();
  }
  assert.equal(made(),3);assert.equal(drawn.length,3);
  assert.ok(drawn.every(p=>p.show&&p.modelMatrix.at.x>400/M));
  open=[];layer.update();assert.ok(drawn.every(p=>!p.show));
  layer.destroy();assert.equal(drawn.length,0);
});

test('a stair folds out with its hatch, no faster than the hatch opens',()=>{
  const {scene}=deck();let now=0;
  const layer=new ScenarioPassengerLayer(C,scene,{now:()=>now}),item={id:'S',schedule:hatch(5),deck:0,distance:1,unfold:.05};
  layer.shown=true;layer.fetchedAt=Infinity;layer.stations={};layer.people=(eye,stairs)=>{stairs.push(item);return [];};
  layer.update();now=1000;item.unfold=.5;layer.update();
  assert.equal(layer.steps.get('S').primitive.modelMatrix.size,.5);
});

test('a kept stair serves hatches of its own shape only, and no more are kept than are ever drawn',()=>{
  const {scene,drawn,made}=deck(),folded=new Map();
  const use=(...rises)=>rises.map((rise,i)=>{const steps=new BoardingSteps(C,scene,folded);steps.update(hatch(i,rise),0,true,1);return steps;});
  use(1.32)[0].destroy();assert.equal(made(),1);
  const [same,other]=use(1.32,1.1);assert.equal(made(),2,'the lower hatch needs its own');
  same.destroy();other.destroy();
  for(const steps of use(...Array.from({length:12},(_,i)=>1+i/10)))steps.destroy();
  assert.equal(drawn.length,8);
  // The replay of a single flight has one stair and keeps none.
  const alone=new BoardingSteps(C,scene);alone.update(hatch(3),0,true,1);alone.destroy();assert.equal(drawn.length,8);
});
