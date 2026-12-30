import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EXPOSURE_SHADER,EXPOSURE_STAGE,EXPOSURE_TAPS,FlightExposure,LONGEST_TRAIL,arrival,ballOnScreen,carryBack,flown,onTheWay,shutterShare,travelled} from '../../../visualization/web/flight_exposure.js';
import {ATMOSPHERE_STAGE} from '../../../visualization/web/atmosphere_pass.js';

// An eye that looks along `yaw` over a level ground: x to the right, y up, -z ahead, as the engine's eye axes are.
const looking=(yaw,position)=>{
  const c=Math.cos(yaw),s=Math.sin(yaw),right=[c,-s,0],up=[0,0,1],back=[-s,-c,0];
  return {position,rotation:[right[0],up[0],back[0],right[1],up[1],back[1],right[2],up[2],back[2]]};
};
const toEye=({position:p,rotation:r},w)=>{
  const d=[w[0]-p[0],w[1]-p[1],w[2]-p[2]];
  return [0,1,2].map(row=>r[row]*d[0]+r[3+row]*d[1]+r[6+row]*d[2]);
};
const FX=1.3,FY=2.3;
const onScreen=(pose,w)=>{const e=toEye(pose,w);return [FX*e[0]/-e[2],FY*e[1]/-e[2]];};
const carried=(now,before,w)=>{
  const m=carryBack(now,before,FX,FY),e=[...toEye(now,w),1];
  const out=[0,1,3].map(row=>m[row]*e[0]+m[4+row]*e[1]+m[8+row]*e[2]+m[12+row]*e[3]);
  return [out[0]/out[2],out[1]/out[2]];
};

test('every place is carried back to where the last picture had it',()=>{
  const now=looking(.31,[4_100_020,3_020_001.5,161]),before=looking(.30,[4_100_018.4,3_020_000,160.8]);
  for(const w of [[4_100_060,3_020_130,20],[4_100_010,3_020_400,90],[4_099_900,3_022_000,0]]){
    const [x,y]=carried(now,before,w),[u,v]=onScreen(before,w);
    assert.ok(Math.abs(x-u)<1e-6&&Math.abs(y-v)<1e-6);
  }
  const [x,y]=carried(now,now,[4_100_060,3_020_130,20]),[u,v]=onScreen(now,[4_100_060,3_020_130,20]);
  assert.ok(Math.abs(x-u)<1e-9&&Math.abs(y-v)<1e-9,'an eye at rest sees nothing move');
});

test('a lens that is shifted beside an open window draws nothing out by itself',()=>{
  const now=looking(.2,[0,0,150]),w=[80,900,40],e=[...toEye(now,w),1],shift=.31;
  const m=carryBack(now,now,FX,FY,undefined,shift,-.1),out=[0,1,3].map(row=>m[row]*e[0]+m[4+row]*e[1]+m[8+row]*e[2]+m[12+row]*e[3]);
  assert.ok(Math.abs(out[0]/out[2]-(FX*e[0]/-e[2]-shift))<1e-9&&Math.abs(out[1]/out[2]-(FY*e[1]/-e[2]+.1))<1e-9);
  const ball={x:3,y:2,z:-40,w:6},plain=ballOnScreen(ball,FX,FY,0,0),moved=ballOnScreen(ball,FX,FY,0,0,{},shift,-.1);
  assert.ok(Math.abs(plain.x-moved.x-.5*shift)<1e-9&&Math.abs(moved.w-plain.w-.05)<1e-9,'the ball goes with the picture');
});

test('near things run past, the far city stands still',()=>{
  // 50 m/s, 25 pictures a second, 150 m over the ground, on a picture 1600 px wide.
  const before=looking(0,[0,0,150]),now=looking(0,[0,2,150]);
  const pixels=w=>{const a=onScreen(now,w),b=carried(now,before,w);return Math.hypot(a[0]-b[0],a[1]-b[1])*800*shutterShare(40,40);};
  assert.ok(pixels([60,120,0])>4,'ground just ahead');
  assert.ok(pixels([60,120,0])<LONGEST_TRAIL*1600);
  assert.ok(pixels([300,3000,0])<.3,'the city beyond');
});

test('the part of the screen where a step has to look what it landed on holds all of the ball that flies along',()=>{
  let widest=0;
  for(const ball of [{x:0,y:0,z:-24,w:12},{x:9,y:-4,z:-40,w:12},{x:-60,y:20,z:-45,w:9},{x:3,y:2,z:-300,w:12}]){
    const r=ballOnScreen(ball,FX,FY,.0078,.0139);widest=Math.max(widest,(r.z-r.x)*(r.w-r.y));
    for(let i=0;i<400;i++){
      const a=i*2.399963,h=1-2*(i+.5)/400,s=Math.sqrt(1-h*h),k=1.3*ball.w,p=[ball.x+k*s*Math.cos(a),ball.y+k*h,ball.z+k*s*Math.sin(a)];
      const u=.5+.5*FX*p[0]/-p[2],v=.5+.5*FY*p[1]/-p[2];
      assert.ok(u-.0078>=r.x&&u+.0078<=r.z&&v-.0139>=r.y&&v+.0139<=r.w,'with room for half a trail on every side');
    }
  }
  const far=ballOnScreen({x:3,y:2,z:-300,w:12},FX,FY,.0078,.0139);
  assert.ok((far.z-far.x)*(far.w-far.y)<.05,'one that is far off takes up little of it');
  for(const ball of [{x:0,y:0,z:0,w:4},{x:0,y:0,z:-13,w:12},{x:5,y:0,z:30,w:12}]){
    const r=ballOnScreen(ball,FX,FY,0,0);
    assert.ok(r.x<0&&r.y<0&&r.z>1&&r.w>1,'round the eye it may be anywhere');
  }
});

test('a cut, a jump and a hitch are never taken for flight',()=>{
  const here=looking(0,[0,0,100]);
  assert.ok(flown(looking(.02,[0,4,100]),here));
  assert.ok(!flown(looking(0,[0,60,100]),here),'a jump');
  assert.ok(flown(looking(.2,[0,1,100]),here),'a head that looks round');
  assert.ok(!flown(looking(.3,[0,1,100]),here),'a turn nobody makes');
  assert.ok(!flown(looking(0,[0,NaN,100]),here));
  assert.equal(shutterShare(40,400),0);
  assert.equal(shutterShare(40,0),0);
});

test('the shutter stands open for most of a picture, never in slow motion, and fast replay joins its pictures without a smear',()=>{
  assert.ok(Math.abs(shutterShare(40,40)-.83)<.01);
  assert.equal(shutterShare(33,33),1,'24 pictures a second is the slowest shutter a film has');
  assert.equal(shutterShare(40,40,.5),0);
  assert.ok(shutterShare(40,40,.7)>.8,'a clock that waits a little for its line is no slow motion');
  assert.equal(shutterShare(40,40,0),0);
  assert.ok(Math.abs(shutterShare(50,50,8)-shutterShare(50,50)/Math.sqrt(8))<1e-9);
  // Eight times as fast is eight times as far from one picture to the next, and the trail not three times as long.
  assert.ok(8*shutterShare(50,50,8)>2*shutterShare(50,50)&&8*shutterShare(50,50,8)<3*shutterShare(50,50));
  assert.ok(shutterShare(300,60)<=.67,'a slow machine does not open it longer');
});

function rig({mode=3,active=true,off=false,frontLayer=false}={}){
  const stages=[];let built=0;
  const collection={get length(){return stages.length;},get:i=>stages[i],add:s=>(stages.push(s),s),remove:s=>{const i=stages.indexOf(s);if(i>=0)stages.splice(i,1);return i>=0;}};
  class Cartesian{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}}
  class Matrix4 extends Array{
    static fromArray(from,_,out){for(let i=0;i<16;i++)out[i]=from[i];return out;}
    static multiplyByPoint(m,p,out){
      out.x=m[0]*p.x+m[4]*p.y+m[8]*p.z+m[12];out.y=m[1]*p.x+m[5]*p.y+m[9]*p.z+m[13];out.z=m[2]*p.x+m[6]*p.y+m[10]*p.z+m[14];return out;}
  }
  const C={SceneMode:{SCENE3D:3},Matrix4,Cartesian3:Cartesian,Cartesian4:Cartesian,
    PostProcessStage:class{constructor(options){built++;Object.assign(this,options,{enabled:true});}}};
  const camera={positionWC:{x:0,y:0,z:0},frustum:{fovy:1,projectionMatrix:{0:FX,5:FY}},viewMatrix:null};
  const put=(yaw,position)=>{
    const {rotation:r}=looking(yaw,position),p=position;
    camera.positionWC={x:p[0],y:p[1],z:p[2]};
    const m=new Array(16).fill(0);
    for(let c=0;c<3;c++)for(let row=0;row<3;row++)m[4*c+row]=r[3*c+row];
    for(let row=0;row<3;row++)m[12+row]=-(r[row]*p[0]+r[3+row]*p[1]+r[6+row]*p[2]);
    m[15]=1;camera.viewMatrix=m;
  };
  put(0,[0,0,150]);
  collection.add({name:ATMOSPHERE_STAGE});
  const scene={mode,camera,context:{defaultTexture:'none'},drawingBufferWidth:1600,drawingBufferHeight:900,postProcessStages:collection,
    globe:{depthTestAgainstTerrain:true},aerodtAtmosphere:{active},
    ...(frontLayer?{_environmentState:{useOIT:true},_view:{oit:{_translucentMRTSupport:true,_accumulationTexture:'front',_revealageTexture:'weight',_opaqueTexture:'solid'}}}:{})};
  const exposure=new FlightExposure(C,scene,{off});
  // 50 m/s at 25 pictures a second.
  const fly=(pictures,options={},{from=1,speed=50,gap=40}={})=>{
    for(let i=from;i<from+pictures;i++){put(0,[0,speed*i*.04,150]);exposure.step(1000+i*gap,{seconds:i*.04,still:false,...options});}
    return from+pictures;
  };
  return {exposure,scene,stages,put,fly,built:()=>built,stage:()=>stages.find(s=>s.name===EXPOSURE_STAGE)};
}

test('a flight opens the shutter gently, after the air, and what flies along stays sharp',()=>{
  const {exposure,fly,stages,stage}=rig();
  let i=fly(3,{centre:{x:0,y:30,z:150}});
  const first=exposure.share;
  assert.ok(first>0&&first<.15,'it comes in over a third of a second');
  i=fly(20,{centre:{x:0,y:80,z:150}},{from:i});
  assert.ok(exposure.share>.95&&exposure.share<1.15,'a longer flight exposure also at 25 Hz');
  assert.deepEqual(stages.map(s=>s.name),[ATMOSPHERE_STAGE,EXPOSURE_STAGE]);
  const u=stage().uniforms;
  assert.equal(u.u_shutter().x,exposure.share);
  assert.equal(u.u_shutter().y,LONGEST_TRAIL*1600);
  assert.equal(u.u_subject().w,12);
  assert.ok(u.u_subject().z<0,'the followed aircraft stands ahead of the eye');
  const reach=u.u_reach();
  assert.ok(reach.x<.5&&reach.z>.5&&reach.y<.5&&reach.w>.5&&[reach.x,reach.y,reach.z,reach.w].every(Number.isFinite));
  fly(2,{centre:null},{from:i});
  assert.deepEqual([u.u_subject().x,u.u_subject().y,u.u_subject().z],[0,0,0],'in a cockpit the ball is round the eye');
});

test('a hand, a pause, slow motion and reduced motion leave the picture alone at once',()=>{
  for(const [name,options] of Object.entries({hand:{hand:true},pause:{flying:false},still:{still:true},lean:{lean:true}})){
    const {exposure,fly}=rig(),i=fly(20);
    assert.ok(exposure.share>.4);
    fly(1,options,{from:i});
    assert.equal(exposure.share,0,name);
  }
  // Slow motion: the clock of the flight runs at a quarter of the wall's.
  const slow=rig();
  for(let k=1;k<30;k++){slow.put(0,[0,.5*k,150]);slow.exposure.step(1000+k*40,{seconds:k*.01,still:false});}
  assert.equal(slow.exposure.share,0);
});

test('the way from one view to another ends in the new one, and is only its last part',()=>{
  const chase=looking(0,[0,0,150]),side=looking(1.2,[30,40,150]),way=arrival(side,chase,{turn:.085,metres:16});
  assert.ok(Math.abs(way.turn-.085)<1e-9&&Math.abs(Math.hypot(...way.way)-16)<1e-9,'no more of it than is asked for');
  assert.ok(Math.abs(Math.abs(way.axis[1])-1)<1e-9&&Math.abs(way.axis[0])<1e-9,'a turn to the side is about the upright axis');
  const from=onTheWay(side,way,1),end=onTheWay(side,way,0);
  for(let i=0;i<9;i++)assert.ok(Math.abs(end.rotation[i]-side.rotation[i])<1e-9);
  assert.deepEqual(end.position,side.position);
  // Turned toward where the eye looked before, and a rotation still.
  const ahead=({rotation:r})=>[-r[2],-r[5],-r[8]],dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  assert.ok(Math.abs(Math.acos(dot(ahead(from),ahead(side)))-.085)<1e-6);
  assert.ok(dot(ahead(from),ahead(chase))>dot(ahead(side),ahead(chase)));
  for(let row=0;row<3;row++)assert.ok(Math.abs(Math.hypot(from.rotation[row],from.rotation[3+row],from.rotation[6+row])-1)<1e-9);
  const same=arrival(looking(0,[0,25,150]),chase);
  assert.ok(same.turn<1e-6&&Math.abs(same.way[1]+16)<1e-6,'straight ahead there is only the distance');
});

test('another view of the flight opens with a trail that is gone within half a second, and the flight goes on',()=>{
  const trail=exposure=>{const m=exposure.values.before;return Math.hypot(m[8],m[9]);};
  const {exposure,put,fly}=rig(),i=fly(20,{centre:{x:0,y:80,z:150}});
  const shares=[],turns=[];
  for(let k=0;k<20;k++){
    put(1.3,[60,50*(i+k)*.04,190]);
    exposure.step(1000+(i+k)*40,{seconds:(i+k)*.04,still:false,centre:{x:0,y:50*(i+k)*.04,z:150}});
    shares.push(exposure.share);turns.push(trail(exposure));
  }
  assert.ok(shares[0]>.7&&turns[0]>.08,'the very first picture of the new view');
  for(let k=1;k<11;k++)assert.ok(turns[k]<turns[k-1]);
  assert.equal(exposure.arriving,null);
  assert.ok(turns[13]<.01&&shares[13]>.7,'then only the flight draws its own');
  // Into the seat of the same aircraft: near, and looking the same way.
  const seat=rig(),n=seat.fly(20,{centre:{x:0,y:80,z:150}});
  seat.put(0,[0,50*n*.04+24,146]);seat.exposure.step(1000+n*40,{seconds:n*.04,still:false,centre:null});
  assert.ok(seat.exposure.arriving&&seat.exposure.share>.7);
  // A view that is changed while nothing flies, by a hand or for a system that asks for less motion.
  for(const options of [{flying:false},{hand:true},{still:true},{lean:true}]){
    const r=rig(),from=r.fly(20,{centre:{x:0,y:80,z:150}});
    r.put(1.3,[60,300,190]);r.exposure.step(1000+from*40,{seconds:from*.04,still:false,centre:{x:0,y:80,z:150},...options});
    assert.equal(r.exposure.share,0);assert.equal(r.exposure.arriving,null);
  }
  const first=rig();first.put(1,[0,900,150]);first.exposure.step(1000,{seconds:0,still:false});
  assert.equal(first.exposure.share,0,'the first picture of a flight comes from nowhere');
  // The aircraft's own camera: 24 m on and hardly turned. A page that says so is believed, one that does not is flown on.
  for(const asked of [true,false]){
    const r=rig(),from=r.fly(20,{centre:{x:0,y:80,z:150}});
    if(asked)r.exposure.another(1000+from*40-5);
    r.put(.02,[0,50*from*.04+24,150]);r.exposure.step(1000+from*40,{seconds:from*.04,still:false,centre:{x:0,y:80,z:150}});
    assert.equal(Boolean(r.exposure.arriving),asked);
  }
  // Asked for a view that has no picture before it, and one that comes too late to be meant.
  const own=rig();own.exposure.another(990);own.exposure.step(1000,{seconds:0,still:false});
  assert.ok(own.exposure.arriving&&own.exposure.share>.7);
  const late=rig();late.exposure.another(0);late.exposure.step(1000,{seconds:0,still:false});
  assert.equal(late.exposure.arriving,null);
  // A leap straight ahead is a hitch.
  const hitch=rig(),k=hitch.fly(20);hitch.put(0,[0,900,150]);hitch.exposure.step(1000+k*40,{seconds:k*.04,still:false});
  assert.equal(hitch.exposure.share,0);assert.equal(hitch.exposure.arriving,null);
});

test('the long way between two pictures of a fast replay is a flight and no change of view',()=>{
  // 67 m/s at eight times the pace on a computer that draws ten pictures a second.
  const {exposure,put}=rig();
  for(let k=1;k<40;k++){put(0,[0,53.6*k,150]);exposure.step(1000+k*100,{seconds:k*.8,still:false,centre:{x:0,y:53.6*k,z:150}});}
  assert.equal(exposure.arriving,null);
  assert.ok(exposure.share>.05);
});

test('a view that is moved draws trails by the clock of the display, and never bridges a cut',()=>{
  const {exposure,scene,put,fly,stage}=rig(),nav={navigating:true,hand:true,flying:false,seconds:0,still:false,centre:{x:0,y:40,z:150}};
  const next=fly(5,nav);
  assert.ok(exposure.share>.5&&exposure.share<=.55);
  assert.ok(Math.abs(stage().uniforms.u_shutter().y-.014*1600)<1e-9,'half as long as those of a flight');
  assert.equal(stage().uniforms.u_subject().w,12);
  const at=1000+40*next;
  put(0,[0,120,150]);exposure.step(at,nav);
  assert.equal(exposure.share,0,'a jump at a low height');
  scene.camera.positionCartographic={height:3500};
  put(0,[0,240,150]);exposure.step(at+40,nav);
  assert.ok(exposure.share>0,'the same distance from high up on the map');
  put(0,[0,360,150]);exposure.step(at+240,nav);
  assert.equal(exposure.share,0,'an interrupted gesture');
  put(1,[0,370,150]);exposure.step(at+280,nav);
  assert.equal(exposure.share,0,'a sudden turn');
  for(const guard of [{lean:true},{still:true}]) {
    const r=rig();r.fly(10,{...nav,...guard});
    assert.equal(r.built(),0);
  }
  exposure.step(at+320,{flying:false,still:false});
  assert.equal(exposure.share,0);
});

test('a hand laid on the view of a flight goes over to its shorter trails without a jolt, and a glide across the city is no cut',()=>{
  const {exposure,put,fly,stage}=rig(),from=fly(20),shares=[exposure.share],trails=[stage().uniforms.u_shutter().y];
  for(let k=0;k<12;k++){
    put(.01*(k+1),[0,50*(from+k)*.04,150]);
    exposure.step(1000+(from+k)*40,{seconds:(from+k)*.04,still:false,hand:true,navigating:true});
    shares.push(exposure.share);trails.push(stage().uniforms.u_shutter().y);
  }
  assert.ok(Math.abs(shares.at(-1)-.76)<.01&&Math.abs(trails.at(-1)-.021*1600)<.5);
  for(let k=1;k<shares.length;k++)assert.ok(shares[k-1]-shares[k]<.1&&trails[k-1]-trails[k]<8);
  // 200 m from one picture to the next: the page takes the view to another aircraft.
  const glide=(at,step,gliding)=>{put(.1,[0,step,150]);exposure.step(at,{seconds:9,still:false,navigating:true,gliding,flying:false});};
  const at=1000+(from+12)*40;
  glide(at,3000,true);assert.equal(exposure.share,0,'the leap to where the glide begins');
  for(let k=1;k<6;k++)glide(at+40*k,3000+200*k,true);
  assert.ok(exposure.share>.4);
  glide(at+240,4200,false);assert.equal(exposure.share,0,'under a hand it would be a cut');
});

test('an eye that hovers draws no trails and spends no pass',()=>{
  const here=looking(.4,[100,200,30]);
  assert.equal(travelled(here,here),false);
  assert.equal(travelled(looking(.4,[100,200.002,30]),here),false);
  assert.equal(travelled(looking(.4001,[100,200,30]),here),false);
  assert.equal(travelled(looking(.4,[100,200.1,30]),here),true);
  assert.equal(travelled(looking(.402,[100,200,30]),here),true,'a turn on the spot is seen');
  const {exposure,fly,built}=rig();
  fly(40,{},{speed:0});
  assert.equal(exposure.share,0);assert.equal(built(),0);
});

test('the stage is only there for flight: none at rest, on a phone or on the flat map, and it goes a little after',()=>{
  for(const options of [{off:true},{mode:2},{active:false}]){
    const {fly,built}=rig(options);fly(20);
    assert.equal(built(),0);
  }
  const {exposure,fly,built,stage}=rig();
  for(let k=0;k<30;k++)exposure.rest(1000+k*40);
  assert.equal(built(),0);
  const i=fly(20);
  assert.equal(stage().enabled,true);
  exposure.rest(1000+i*40+500);
  assert.equal(stage().enabled,true,'switching a stage rebuilds the buffers of the picture');
  exposure.rest(1000+i*40+4000);
  assert.equal(stage().enabled,false);
  exposure.destroy();
  assert.equal(stage(),undefined);
});

test('re-anchoring the same eye keeps its exposure through floating point roundoff, never a second heading',()=>{
  const {fly,scene,stage,exposure,put}=rig();
  fly(20,{centre:{x:0,y:80,z:150}});
  const shutter=stage().uniforms.u_shutter;
  put(0,[1e-9,40+1e-9,150-1e-9]);
  assert.equal(shutter().x,exposure.share);
  put(.2,[0,40,150]);
  assert.equal(shutter().x,0,'an inset looking elsewhere from the same place');
  put(0,[0,40,150]);assert.equal(shutter().x,exposure.share);
});

test('another eye that draws the same scene gets its picture untouched',()=>{
  const {exposure,fly,scene,stage}=rig({frontLayer:true});fly(20);
  const u=stage().uniforms;
  assert.ok(u.u_shutter().x>0);
  assert.equal(u.u_shutter().z,1,'names and rotors are read from the front layer');
  assert.equal(u.u_frontColor(),'front');
  const own=scene.camera.positionWC;
  scene.camera.positionWC={x:own.x+2,y:own.y,z:own.z};
  assert.equal(u.u_shutter().x,0);
  scene.camera.positionWC=own;
  assert.equal(u.u_shutter().x,exposure.share);
});

test('an air pass that is put in again later never ends up behind the exposure',()=>{
  const {fly,stages}=rig(),i=fly(5);
  stages.splice(0,1);stages.push({name:ATMOSPHERE_STAGE});
  fly(2,{},{from:i});
  assert.deepEqual(stages.map(s=>s.name),[ATMOSPHERE_STAGE,EXPOSURE_STAGE]);
});

test('the shader keeps to the rules of Direct3D and to its few taps',()=>{
  assert.doesNotMatch(EXPOSURE_SHADER,/\btexture\s*\(|dFd[xy]|fwidth/);
  assert.ok(EXPOSURE_TAPS>=8&&EXPOSURE_TAPS<=16);
  // A wet glint receives less exposure than the clear outer pane, before the tap count is chosen.
  assert.match(EXPOSURE_SHADER,/visible\*=smoothstep\(\.56,\.91,visible\);[^]*?if\(run<\.55\)return;[^]*?float taps=/);
  assert.ok(LONGEST_TRAIL<=.03,'the ground stays a ground');
  // Nothing moves in the pattern: it depends on the place on the screen alone.
  assert.doesNotMatch(EXPOSURE_SHADER,/czm_frameNumber|u_time/);
  // The flight's own blur is not drawn a second time inside the air pass.
  const air=readFileSync(new URL('../../../visualization/web/atmosphere_pass.js',import.meta.url),'utf8');
  assert.doesNotMatch(air,/u_travel|flightExposure/);
});
