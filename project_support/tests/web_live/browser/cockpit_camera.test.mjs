import test from 'node:test';
import assert from 'node:assert/strict';
import {CockpitCamera, fixedPilotView, PilotHead} from '../../../../digital_twin/visualization/web/cockpit_camera.js';
const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
class V {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});} static clone(p){return new V(p.x,p.y,p.z);}}
const C={Cartesian3:V,SceneMode:{SCENE3D:3},Matrix4:{IDENTITY:identity,clone:m=>[...m]}};
function transform(m,v,w,out){
 for(const [i,key] of ['x','y','z'].entries())out[key]=m[i]*v.x+m[4+i]*v.y+m[8+i]*v.z+w*m[12+i];
 return out;
}
C.Matrix4.multiplyByPoint=(m,v,out)=>transform(m,v,1,out);
C.Matrix4.multiplyByPointAsVector=(m,v,out)=>transform(m,v,0,out);
function fixture(){
 const inputs={enableInputs:true,enableRotate:false,enableZoom:true,enableTranslate:true,enableTilt:false,enableLook:true,enableCollisionDetection:true};
 const frustum={near:1,far:1e8,fov:1.2,aspectRatio:1.7,clone(){return {...this};}};
 const camera={frustum,positionWC:new V(10,20,30),directionWC:new V(1,0,0),upWC:new V(0,0,1),transform:identity,
 cancelFlight(){this.cancelled=true;},setView(v){this.last=v;}};
 const viewer={camera,scene:{mode:3,screenSpaceCameraController:inputs},isDestroyed:()=>false};
 return {camera,viewer,inputs,frustum,cockpit:new CockpitCamera(C,viewer)};
}
const profile={eye:[2,3,4],forward:[1,0,0],up:[0,1,0]};
const enter=f=>f.cockpit.enter({entityId:'uam1',profile});
const tick=(f,more={})=>f.cockpit.update({matrix:identity,scale:2,now:0,epoch:1,...more});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} != ${b}`);

test('operations seat height moves the eye in physical centimetres along the banked cabin up axis',()=>{
 const f=fixture(),matrix=[0,1,0,0,0,0,1,0,1,0,0,0,10,20,30,1];
 f.cockpit.enter({entityId:'fleet:1',profile,spanMeters:12});f.cockpit.look(190,-40);
 tick(f,{matrix,scale:.3});const first=f.camera.last;
 f.cockpit.headHeight.raise(1);tick(f,{matrix,scale:.3});
 near(f.camera.last.destination.x-first.destination.x,.05);near(f.camera.last.destination.y,first.destination.y);
 near(f.camera.last.destination.z,first.destination.z);assert.deepEqual(f.camera.last.orientation,first.orientation);
 f.cockpit.setViewpoint('cabin');assert.equal(f.cockpit.headHeight.heightCm,0);
});

test('a fixed pilot eye stays on its scaled seat through a bank and a turn', () => {
 const view = fixedPilotView(C,profile,2);
 const bankAndTurn = [0,1,0,0, 0,0,1,0, 1,0,0,0, 10,20,30,1];
 const pose = view(bankAndTurn);
 assert.deepEqual(pose.position,new V(16,24,22));
 assert.deepEqual(pose.direction,new V(0,1,0));
 near(pose.up.x,1); near(pose.up.y,0); near(pose.up.z,0);
 const tilted = fixedPilotView(C,profile,2,-10)(bankAndTurn);
 near(tilted.direction.x, -Math.sin(Math.PI/18));
 near(tilted.direction.y, Math.cos(Math.PI/18));
 assert.deepEqual(tilted.position,pose.position);
 assert.equal(view(identity),pose);
 assert.equal(fixedPilotView(C,null),null);
});

test('head turns pivot at the raised eye, and forward follows the banked nose at the chosen height', () => {
 const bankAndTurn = [0,1,0,0, 0,0,1,0, 1,0,0,0, 10,20,30,1];
 const pilot = new PilotHead(10), view = fixedPilotView(C,profile,2);
 pilot.raise(2);
 pilot.drag(Math.PI / 2 / .003,-Math.PI / 6 / .003);
 const pose = view(bankAndTurn,pilot);
 near(pose.position.x,16.1); near(pose.position.y,24); near(pose.position.z,22);
 near(pose.direction.x,.5); near(pose.direction.y,0); near(pose.direction.z,-Math.sqrt(3)/2);
 const eye = V.clone(pose.position);
 pilot.faceForward();
 assert.equal(view(bankAndTurn,pilot),pose);
 assert.deepEqual(pose.position,eye); assert.equal(pilot.heightCm,10);
 near(pose.direction.y,1); near(pose.up.x,1);
});

test('full turns wrap, looking near vertical stays upright, zoom slows a drag and eye travel scales to the aircraft', () => {
 for (const [span,limit] of [[10,20],[2,4]]) {
   const head = new PilotHead(span), view = fixedPilotView(C,profile);
   head.raise(100); assert.equal(head.heightCm,limit);
   head.raise(-100); assert.equal(head.heightCm,-limit);
   head.drag((2*Math.PI+.3)/.003,-5000); near(head.yaw,.3); near(head.pitch,85*Math.PI/180);
   head.drag(0,10000); near(head.pitch,-85*Math.PI/180);
   let p=view(identity,head); near(p.position.z,3-limit/100);
   near(p.direction.x*p.up.x+p.direction.y*p.up.y+p.direction.z*p.up.z,0);
   head.faceForward(); head.drag(-100,80,.25);
   near(head.yaw,-.075); near(head.pitch,-.06);
   head.drag(NaN,1); head.drag(1,1,NaN); near(head.pitch,-.06);
   head.raise(NaN); assert.equal(head.heightCm,-limit);
 }
});

test('a destination frustum uses the true seat heading, airframe pose and scale without moving the displayed eye',()=>{
 const f=fixture(),p={...profile,viewpoints:[{id:'seat_01',eye:[-2,1,3],forward:[-1,0,0]}]};
 f.cockpit.enter({entityId:'1',profile:p});tick(f);const external=f.camera.last;
 const matrix=[0,1,0,0,-1,0,0,0,0,0,1,0,100,200,300,1];
 const pose=f.cockpit.poseForViewpoint('seat_01',matrix,2);
 assert.equal(f.camera.last,external);assert.equal(f.cockpit.viewpoint,'pilot');
 f.cockpit.setViewpoint('seat_01');tick(f,{matrix});
 assert.deepEqual(pose.position,f.camera.last.destination);assert.deepEqual(pose.direction,f.camera.last.orientation.direction);
 assert.deepEqual(pose.up,f.camera.last.orientation.up);
});

test('360 degree head turn reaches cabin; explicit passenger eye keeps aircraft tracking and restores pilot',()=>{
 const f=fixture();f.cockpit.enter({entityId:'uam1',profile:{...profile,viewpoints:[{id:'seat_01',eye:[-1,2,0]}]}});
 f.cockpit.look(Math.PI/.003,0);tick(f);assert.ok(f.camera.last.orientation.direction.x<-.9);
 assert.equal(f.cockpit.setViewpoint('seat_01'),true);tick(f);assert.deepEqual(f.camera.last.destination,new V(-2,0,4));
 assert.equal(f.cockpit.setViewpoint('absent'),false);assert.equal(f.cockpit.setViewpoint('cabin'),true);tick(f);assert.ok(f.camera.last.orientation.direction.x<-.9);
 f.cockpit.setViewpoint('pilot');tick(f);assert.deepEqual(f.camera.last.destination,new V(4,-8,6));assert.ok(f.camera.last.orientation.direction.x>.9);
});
test('passenger direction and up follow the seat, then reset to the aircraft frame',()=>{
 const f=fixture();
 const viewpoints=[
  {id:'aft',eye:[-1,2,0],forward:[-1,0,0],up:[0,0,1]},
  {id:'legacy',eye:[0,2,0]},
  {id:'bad',eye:[1,2,0],forward:[0,1,0]}
 ];
 f.cockpit.enter({entityId:'uam1',profile:{...profile,viewpoints}});
 const select=id=>{assert.equal(f.cockpit.setViewpoint(id),true);tick(f);return f.camera.last.orientation;};
 const aft=select('aft');
 assert.ok(aft.direction.x<-.9&&aft.up.y<-.9);
 assert.equal(f.cockpit.setViewpoint('bad'),false);
 tick(f);assert.deepEqual(f.camera.last.orientation,aft);
 assert.ok(select('legacy').direction.x>.9);
 select('aft');assert.ok(select('cabin').direction.x<-.9);
 select('aft');const pilot=select('pilot');assert.ok(pilot.direction.x>.9&&pilot.up.z>.9);
});

test('authored axis correction, scale, translation and rotation match displayed model',()=>{
 const f=fixture();assert.equal(enter(f),true);tick(f);
 assert.deepEqual(f.camera.last.destination,new V(4,-8,6));
 near(f.camera.last.orientation.direction.x,Math.cos(22*Math.PI/180));near(f.camera.last.orientation.direction.z,-Math.sin(22*Math.PI/180));
 const matrix=[0,1,0,0,-1,0,0,0,0,0,1,0,100,200,300,1];
 tick(f,{matrix});assert.deepEqual(f.camera.last.destination,new V(108,204,306));
 near(f.camera.last.orientation.direction.y,Math.cos(22*Math.PI/180));near(f.camera.last.orientation.direction.z,-Math.sin(22*Math.PI/180));
 assert.deepEqual(matrix,[0,1,0,0,-1,0,0,0,0,0,1,0,100,200,300,1]);
});
test('head look and wheel never move eye; FOV clamps, modes and reset are bounded',()=>{
 const f=fixture();enter(f);tick(f);const eye=f.camera.last.destination;
 f.cockpit.look(1e6,-1e6);tick(f);assert.deepEqual(f.camera.last.destination,eye);
 const d=f.camera.last.orientation.direction,u=f.camera.last.orientation.up;
 near(Math.hypot(d.x,d.y,d.z),1);near(d.x*u.x+d.y*u.y+d.z*u.z,0);
 f.cockpit.zoom(-1e6,0);near(f.camera.frustum.fov,35*Math.PI/180);
 f.cockpit.zoom(1e6,2);near(f.camera.frustum.fov,Math.PI/2);
 f.cockpit.resetLook();tick(f);near(f.camera.frustum.fov,78*Math.PI/180);
 near(f.camera.last.orientation.direction.x,Math.cos(22*Math.PI/180));near(f.camera.last.orientation.direction.z,-Math.sin(22*Math.PI/180));
 f.cockpit.zoom(1,1);const line=f.camera.frustum.fov;f.cockpit.resetLook();f.cockpit.zoom(16,0);near(f.camera.frustum.fov,line);
});
test('repeated enter/exit restores full frustum, external pose and exact input values',()=>{
 const f=fixture(),saved={...f.inputs};enter(f);enter(f);assert.equal(f.inputs.enableInputs,false);
 assert.equal(f.camera.cancelled,true);assert.ok(f.camera.frustum.near<0.1);tick(f);f.cockpit.exit();f.cockpit.exit();
 assert.equal(f.camera.frustum,f.frustum);assert.deepEqual(f.inputs,saved);
 assert.deepEqual(f.camera.last.destination,new V(10,20,30));assert.equal(f.cockpit.active,false);
});
test('no spatial lag; discontinuity, epoch, missing target and 2D cancel',()=>{
 for(const more of [{epoch:2},{continuity:false},{matrix:null},{scale:NaN}]){
  const f=fixture();enter(f);tick(f);assert.equal(tick(f,more),false);assert.equal(f.cockpit.active,false);
 }
 const f=fixture();enter(f);tick(f);const matrix=[...identity];matrix[12]=10000;
 tick(f,{matrix,now:100000});assert.equal(f.camera.last.destination.x,10004);
 f.viewer.scene.mode=2;assert.equal(tick(f),false);
});
test('unprepared profile, nonfinite input and destroyed lifecycle are safe',()=>{
 const f=fixture();assert.equal(f.cockpit.enter({entityId:'a',profile:null}),false);
 assert.equal(f.cockpit.enter({entityId:'a',profile:{...profile,eye:[NaN,0,0]}}),false);
 enter(f);f.cockpit.look(NaN,Infinity);f.cockpit.zoom(NaN,0);tick(f);near(f.camera.frustum.fov,78*Math.PI/180);
 f.viewer.isDestroyed=()=>true;assert.doesNotThrow(()=>f.cockpit.destroy());assert.equal(f.cockpit.active,false);assert.equal(enter(f),false);
});
test('terrain collision correction cannot displace the fixed cockpit eye',()=>{
 const f=fixture();f.inputs.enableCollisionDetection=true;enter(f);
 assert.equal(f.inputs.enableCollisionDetection,false);f.cockpit.exit();
 assert.equal(f.inputs.enableCollisionDetection,true);
});

test('KP-2 overhead preloading and handoff share the pilot eye, pitch and zoom without dragging it back down',()=>{
 const f=fixture();
 assert.equal(f.cockpit.poseForViewpoint('overhead',identity,1,profile),null);
 const kp={...profile,cockpit_module:{version:'kp2a_v1'}};
 f.cockpit.enter({entityId:'flight',profile:kp});
 const pose=f.cockpit.poseForViewpoint('overhead',identity,2);
 assert.ok(pose);assert.equal(f.cockpit.viewpoint,'pilot');
 near(pose.fov,Math.PI/2);near(pose.direction.z,Math.sin(67*Math.PI/180));
 assert.equal(f.cockpit.setViewpoint('overhead'),true);
 f.cockpit.look(0,0);tick(f);
 assert.deepEqual(f.camera.last.orientation.direction,pose.direction);
 assert.deepEqual(f.camera.last.destination,pose.position);
 near(f.camera.frustum.fov,pose.fov);
 assert.equal(f.cockpit.viewpoint,'pilot','the observing pilot is still hidden in this seat');
 assert.equal(f.cockpit.preset,'overhead');
 f.cockpit.look(10,-2); assert.ok(f.cockpit.pitch>67*Math.PI/180);
 f.cockpit.resetLook();tick(f);
 assert.equal(f.cockpit.preset,'pilot');near(f.camera.frustum.fov,78*Math.PI/180);
});

