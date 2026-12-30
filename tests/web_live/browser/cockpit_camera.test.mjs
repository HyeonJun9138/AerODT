import test from 'node:test';
import assert from 'node:assert/strict';
import {cabinPlaces, CockpitCamera, firstLook, fixedPilotView, freeMiddle, PilotHead, shiftLens,SEAT,hasOverhead} from '../../../visualization/web/cockpit_camera.js';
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
   head.drag((2*Math.PI+.3)/.003,-5000); near(head.yaw,.3); near(head.pitch,SEAT.up*Math.PI/180);
   head.drag(0,10000); near(head.pitch,SEAT.down*Math.PI/180);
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
test('a burst of look events cannot queue extra spins after a slow frame or outlive the seat',()=>{
 const head=new PilotHead(10);
 head.advance(50);
 for(let i=0;i<40;i++)head.drag(100,-8);
 const shown=head.advance(760);
 assert.ok(shown.yaw>0&&shown.yaw<.15);
 assert.ok(shown.pitch>0&&shown.pitch<.15);
 assert.ok(head.yaw>0&&head.yaw<.6&&head.pitch>0&&head.pitch<.6);
 for(let now=776;now<1410;now+=16)head.advance(now);
 assert.equal(head.turning,false);
 head.faceForward();head.drag(400,0);near(head.advance(1440,true).yaw,1.2);
 const f=fixture(),c=f.cockpit;enter(f);tick(f,{now:30});
 c.look(80,0);assert.equal(c.turning,true);c.exit();assert.equal(c.turning,false);
 enter(f);c.look(10,0);assert.equal(c.turning,false);
});

test('head motion eases over several pictures while the eye rides the airframe without delay',()=>{
 const f=fixture(),c=f.cockpit;enter(f);tick(f,{now:10});
 const bearing=()=>Math.atan2(-f.camera.last.orientation.direction.y,f.camera.last.orientation.direction.x);
 const start=bearing(),eye=f.camera.last.destination;
 c.look(110,0);
 const matrix=identity.slice();matrix[12]=50;
 tick(f,{now:43,matrix});
 const first=Math.abs(bearing()-start),amount=Math.abs(c.yaw);
 assert.ok(first>0 && first<amount*.55,'the mouse does not turn the full angle at once');
 assert.equal(c.turning,true);
 near(f.camera.last.destination.x,eye.x+50);
 for(let now=76;now<900;now+=33)tick(f,{now,matrix});
 near(Math.abs(bearing()-start),amount);assert.equal(c.turning,false);
 c.look(110,0);tick(f,{now:930,matrix,still:true});near(Math.abs(bearing()-start),2*amount);
 c.look(-64,0);c.resetLook();tick(f,{now:963,matrix});near(bearing(),start);
});

test('the flight room shows a cushioned turn across the rear bearing and a seat change cuts it',()=>{
 const head=new PilotHead(10);
 head.yaw=3.1;head.advance(100);head.drag(120,0);
 const seen=head.advance(134);
 assert.ok(Math.cos(seen.yaw-3.1)>.98&&Math.sin(seen.yaw-3.1)>0);
 assert.equal(head.turning,true);
 for(let now=167;now<930;now+=33)head.advance(now);
 assert.equal(head.turning,false);near(head.advance(950).yaw,head.yaw);
 head.drag(-60,0);head.take('pilot',profile);near(head.advance(983).yaw,0);
});

test('head look and wheel never move eye; FOV clamps, modes and reset are bounded',()=>{
 const f=fixture();enter(f);tick(f);const eye=f.camera.last.destination;
 f.cockpit.look(1e6,-1e6);tick(f);assert.deepEqual(f.camera.last.destination,eye);
 const d=f.camera.last.orientation.direction,u=f.camera.last.orientation.up;
 near(Math.hypot(d.x,d.y,d.z),1);near(d.x*u.x+d.y*u.y+d.z*u.z,0);
 f.cockpit.zoom(-1e6,0);near(f.camera.frustum.fov,SEAT.min*Math.PI/180);
 f.cockpit.zoom(1e6,2);near(f.camera.frustum.fov,130*Math.PI/180);
 f.cockpit.resetLook();tick(f);near(f.camera.frustum.fov,100*Math.PI/180);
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
 enter(f);f.cockpit.look(NaN,Infinity);f.cockpit.zoom(NaN,0);tick(f);near(f.camera.frustum.fov,100*Math.PI/180);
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
 assert.equal(f.cockpit.preset,'pilot');near(f.camera.frustum.fov,100*Math.PI/180);
});

// Three screens 0.6 m ahead of the eye, `drop` metres under it, 0.18 m high.
const panel=drop=>({eye:[0,1,0],forward:[1,0,0],up:[0,1,0],
 screens:[-.25,0,.25].map((side,i)=>({id:'s'+i,center:[.6,1-drop,side],width:.2,height:.18}))});
test('the first look shows the three screens whole and keeps the horizon in the picture',()=>{
 const RAD=Math.PI/180,high=firstLook(panel(.25),1.4,-20*RAD,78);
 near(high.pitch,-20*RAD);assert.equal(high.fov,78);
 for(const aspect of [1.4,1.55,1.7]){
  const low=firstLook(panel(.62),aspect,-20*RAD,78),half=Math.tan(low.fov*RAD/2)/aspect,bottom=Math.atan2(-.71,.6);
  assert.ok(low.pitch<-20*RAD&&low.fov<=88);
  assert.ok(Math.tan(low.pitch-bottom)<half,'the lower edge of the screens');
  assert.ok(Math.tan(-low.pitch)<half,'the horizon');
 }
 for(const [drop,wider] of [[.35,true],[.62,false]]){
  const lying=firstLook(panel(drop),2.6,-20*RAD,78),half=Math.tan(lying.fov*RAD/2)/2.6;
  assert.ok(Math.tan(-lying.pitch)<half,'a low window keeps the horizon');
  assert.equal(lying.fov>78,wider,'the angle widens only where the screens fit then');
 }
 near(firstLook(profile,1.4).pitch,-22*RAD);
 const head=new PilotHead(10,-20);head.showScreens(panel(.62),1.7,78);
 const fitted=head.pitch;assert.ok(fitted<-20*RAD&&head.fov>78);
 head.showScreens(panel(.62),1.2,78);assert.ok(head.pitch>fitted,'the first look follows the shape of the window');
 head.drag(10,10);const seen=head.pitch;head.showScreens(panel(.62),1.7,78);assert.equal(head.pitch,seen,'the pilot looks by himself');
});

test('a seat beside the middle of its panel turns the head until the screens are whole',()=>{
 const RAD=Math.PI/180,beside={...panel(.25),eye:[0,1,-.3]},look=firstLook(beside,1.6,-20*RAD,78),edge=Math.tan(39*RAD);
 assert.ok(look.yaw>0&&look.yaw<20*RAD,'to the right, where the screens are, and no further than they need');
 assert.ok(look.reach*1.1<edge&&firstLook(panel(.25),1.6,-20*RAD,78).yaw===0);
 near(firstLook({...beside,eye:[0,1,.3]},1.6,-20*RAD,78).yaw,-look.yaw);
 assert.equal(firstLook(beside,.46,-20*RAD,78).yaw,0,'on a phone they do not fit, the head stays');
 const head=new PilotHead(10,-20);head.showScreens(beside,1.6,78);assert.equal(head.yaw,look.yaw);
 const f=fixture();f.cockpit.enter({entityId:'uam1',profile:beside});
 assert.equal(f.cockpit.yaw,0,'the wider default already fits this offset panel');
 assert.ok(f.cockpit.reach*1.06<Math.tan(50*RAD));
 f.cockpit.look(100,0);f.cockpit.resetLook();assert.equal(f.cockpit.yaw,0);
});

test('on the map the screens stand beside the open window as well',()=>{
 const f=fixture(),window={left:780,right:1200,top:200,bottom:740};
 f.cockpit.C={...C,PerspectiveFrustum:class {clone(){}}};f.viewer.canvas={clientWidth:1200,clientHeight:800};
 f.cockpit.enter({entityId:'uam1',profile:panel(.25)});
 const at=(now,windows)=>{f.cockpit.update({matrix:identity,scale:1,epoch:1,now,windows});return f.camera.frustum.shift??0;};
 assert.equal(at(0,[]),0);
 const first=at(16,[window]);assert.ok(first<0&&first>-.1,'it moves there');
 let now=16;while(now<2000)at(now+=16,[window]);
 const free=freeMiddle([window],1200,800,f.cockpit.reach,f.camera.frustum);
 assert.ok(free<-.2);near(at(now,[window]),free);
 while(now<4000)at(now+=16,[]);
 assert.equal(at(now,[]),0,'and back when the window is closed');
});

test('the seat\'s middle moves beside a window that reaches down to the screens',()=>{
 const window={left:12,right:274,top:12,bottom:697},chip={left:960,right:1180,top:12,bottom:66};
 assert.equal(freeMiddle([],1192,848),0);assert.equal(freeMiddle([chip],1192,848),0);
 near(freeMiddle([window,chip],1192,848),274/1192);
 near(freeMiddle([window,{left:930,right:1180,top:12,bottom:700}],1192,848),(274+930)/1192-1);
 assert.equal(freeMiddle([{left:0,right:390,top:300,bottom:700}],390,700),0,'a sheet leaves no side');
 const lens={fov:78*Math.PI/180,aspectRatio:.75},half=Math.tan(39*Math.PI/180)*.75;
 near(freeMiddle([window],768,1024,.5,lens),1-.5*1.06/half);
 assert.equal(freeMiddle([window],768,1024,2,lens),0);
});

test('a shifted lens keeps its share of the picture through every near wall and every clone',()=>{
 class PerspectiveFrustum {
  constructor(){Object.assign(this,{fov:1.2,aspectRatio:1.5,near:.1,xOffset:0});}
  clone(to=new PerspectiveFrustum()){to.fov=this.fov;to.aspectRatio=this.aspectRatio;to.near=this.near;return to;}
 }
 const C={PerspectiveFrustum},lens=new PerspectiveFrustum();
 shiftLens(C,lens,0);assert.equal(lens.xOffset,0);
 shiftLens(C,lens,.25);near(lens.xOffset,-.25*Math.tan(.6)*.1);
 const wall=lens.clone();wall.near=40;near(wall.xOffset,-.25*Math.tan(.6)*40);
 new PerspectiveFrustum().clone(wall);assert.equal(wall.xOffset+0,0,'the next picture drawn with the same clone is straight');
 shiftLens(C,lens,0);assert.equal(lens.xOffset+0,0);assert.equal(lens.clone(wall).xOffset+0,0);
});

test('the seat of the flight room and of the map is one: the lens, the turn of the head, the overhead switches and a display framed',()=>{
 const head=new PilotHead(10,-22),f=fixture();enter(f);tick(f);
 // Through a lens half as wide the head turns half as far for the same hand, on both.
 head.drag(100,0,.5);f.cockpit.setLens(SEAT.fov/2);f.cockpit.look(100,0);near(head.yaw,f.cockpit.yaw);
 f.cockpit.setLens(200);near(f.camera.frustum.fov,SEAT.max*Math.PI/180);f.cockpit.setLens(1);near(f.camera.frustum.fov,SEAT.min*Math.PI/180);
 head.lookAhead();assert.deepEqual([head.yaw,head.entry],[0,true],'정면 is the first look again: instruments and horizon');
  const module=version=>({cockpit_module:{version}});
 assert.deepEqual([hasOverhead(module('kp2a_v3')),hasOverhead(module('joby')),hasOverhead({cockpit_module:{version:'kp2a_v3',transplant:true}}),hasOverhead(null)],[true,false,false,false]);
});

test('the look at the overhead panel goes to where the record has the panel',()=>{
 const kp={eye:[1.776,1.3628,0],forward:[1,0,0],up:[0,1,0],cockpit_module:{version:'kp2a_cockpit_1',overhead_shift:[.13,.105,0]}};
 const f=fixture();f.cockpit.enter({entityId:'flight',profile:kp});
 near(f.cockpit.poseForViewpoint('overhead',identity,1).direction.z,Math.sin(Math.atan2(1.342+.105-1.3628,1.842+.13-1.776)));
});

test('the places of a cabin are the map cockpit\'s own, and the flight room\'s head takes each as the map does',()=>{
 const kp={eye:[2,1,0],forward:[1,0,0],up:[0,1,0],cockpit_module:{version:'kp2a_v1'},
  viewpoints:[{id:'seat_01',label:'승객석 1',eye:[1,1,.5]},{id:'seat_02',eye:[0,1,-.5]}]};
 assert.deepEqual(cabinPlaces(kp).map(place=>place.id),['pilot','overhead','seat_01','seat_02','cabin']);
 assert.deepEqual(cabinPlaces(kp).map(place=>place.ko),['조종석','천장 패널','승객석 1','승객석 2','객실 뒤쪽']);
 assert.ok(!cabinPlaces({...kp,cockpit_module:{version:'kp2a_v1',transplant:{}}}).some(place=>place.id==='overhead'));
 assert.deepEqual(cabinPlaces(null),[]);
 const f=fixture();f.cockpit.enter({entityId:'flight',profile:kp});
 const head=new PilotHead(10,-20);
 for(const {id} of cabinPlaces(kp).slice(1)){
  assert.equal(head.take(id,kp),true);
  const mine=fixedPilotView(C,kp,1,0,id==='overhead'?'pilot':id)(identity,head),map=f.cockpit.poseForViewpoint(id,identity,1);
  for(const key of ['position','direction','up'])for(const axis of ['x','y','z'])near(mine[key][axis],map[key][axis]);
  assert.equal(head.entry,false,'no first look at the displays from there');
 }
 // Looked round from a passenger's seat, Home faces its own way ahead again.
 head.take('seat_01',kp);const rest=head.pitch;head.drag(300,40);head.raise(2);head.lookAhead();
 assert.deepEqual([head.yaw,head.pitch,head.place],[0,rest,'seat_01']);
 // From the panel over the windscreen it is the way ahead of the pilot, in the ordinary lens.
 head.take('overhead',kp);near(head.fov,SEAT.overhead.fov);head.lookAhead();assert.deepEqual([head.place,head.fov,head.entry],['pilot',0,true]);
 assert.equal(head.take('seat_09',kp),false);assert.equal(head.place,'pilot');
});
