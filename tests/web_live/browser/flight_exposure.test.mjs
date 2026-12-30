import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EXPOSURE_SHADER,EXPOSURE_STAGE,EXPOSURE_TAPS,FlightExposure,LONGEST_TRAIL,ballOnScreen,carryBack,flown,shutterShare,travelled} from '../../../visualization/web/flight_exposure.js';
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

test('near things run past, the far city stands still',()=>{
  // 50 m/s, 25 pictures a second, 150 m over the ground, on a picture 1600 px wide.
  const before=looking(0,[0,0,150]),now=looking(0,[0,2,150]);
  const pixels=w=>{const a=onScreen(now,w),b=carried(now,before,w);return Math.hypot(a[0]-b[0],a[1]-b[1])*800*shutterShare(40,40);};
  assert.ok(pixels([60,120,0])>4,'ground just ahead');
  assert.ok(pixels([60,120,0])<.015*1600);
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
  assert.ok(!flown(looking(.2,[0,1,100]),here),'a turn no aircraft makes');
  assert.ok(!flown(looking(0,[0,NaN,100]),here));
  assert.equal(shutterShare(40,400),0);
  assert.equal(shutterShare(40,0),0);
});

test('the shutter stands open for half a picture, never in slow motion, and fast replay is no smear',()=>{
  assert.ok(Math.abs(shutterShare(40,40)-.52)<.01);
  assert.ok(Math.abs(shutterShare(33,33)-.63)<.01,'24 pictures a second is the slowest shutter a film has');
  assert.equal(shutterShare(40,40,.5),0);
  assert.equal(shutterShare(40,40,0),0);
  assert.ok(Math.abs(shutterShare(40,40,8)-shutterShare(40,40)/8)<1e-9);
  assert.ok(shutterShare(300,60)<=.5,'a slow machine does not open it longer');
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
  assert.ok(first>0&&first<.1,'it comes in over half a second');
  i=fly(20,{centre:{x:0,y:80,z:150}},{from:i});
  assert.ok(Math.abs(exposure.share-.5)<.06);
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

test('a hand, a pause, slow motion, a cut and reduced motion leave the picture alone at once',()=>{
  for(const [name,options] of Object.entries({hand:{hand:true},pause:{flying:false},still:{still:true},lean:{lean:true}})){
    const {exposure,fly}=rig(),i=fly(20);
    assert.ok(exposure.share>.4);
    fly(1,options,{from:i});
    assert.equal(exposure.share,0,name);
  }
  const {exposure,put,fly}=rig(),i=fly(20);
  put(0,[0,400,150]);exposure.step(1000+i*40,{seconds:i*.04,still:false});
  assert.equal(exposure.share,0,'cut');
  // Slow motion: the clock of the flight runs at a quarter of the wall's.
  const slow=rig();
  for(let k=1;k<30;k++){slow.put(0,[0,.5*k,150]);slow.exposure.step(1000+k*40,{seconds:k*.01,still:false});}
  assert.equal(slow.exposure.share,0);
});

test('a deliberate camera move has a short exposure independent of the simulation clock and never bridges a cut',()=>{
  const {exposure,scene,put,fly,stage}=rig(),nav={navigating:true,hand:true,flying:false,seconds:0,still:false,centre:{x:0,y:40,z:150}};
  const next=fly(5,nav);
  assert.ok(exposure.share>0&&exposure.share<=.35);
  assert.ok(stage().uniforms.u_shutter().y<=6);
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
  assert.ok(EXPOSURE_TAPS>=5&&EXPOSURE_TAPS<=8);
  assert.ok(LONGEST_TRAIL<=.015);
  // Nothing moves in the pattern: it depends on the place on the screen alone.
  assert.doesNotMatch(EXPOSURE_SHADER,/czm_frameNumber|u_time/);
  // The flight's own blur is not drawn a second time inside the air pass.
  const air=readFileSync(new URL('../../../visualization/web/atmosphere_pass.js',import.meta.url),'utf8');
  assert.doesNotMatch(air,/u_travel|flightExposure/);
});
