import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {projectWidePoint,wideTrafficLenses,wideTrafficObjects} from '../../../../digital_twin/visualization/web/camera_wide_traffic.js';

const opticsUrl=new URL('../../../../digital_twin/visualization/web/landing_optics.js',import.meta.url);
const rig=JSON.parse(readFileSync(new URL(
  '../../../../digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json',
  import.meta.url))).models.camera.reality_cameras;
const down=rig.vertical_mounts.find(lens=>lens.id==='down');
const tilt=Math.tan(down.hfov_deg*Math.PI/360);
const rad=Math.PI/180;
const side=448;
const pose=(changes={})=>({
  rig,north_m:2.1,east_m:-3.6,height_m:4.8,heading_deg:73,pitch_deg:7,roll_deg:-9,time_s:2,...changes,
});

// Construct the pixels from a flat scene using the downward camera's pinhole
// in FRD. The fixture never calls the observer's inverse projection or stencil.
function groundAt(camera,u,v,elevation=0){
  const roll=camera.roll_deg*rad,pitch=camera.pitch_deg*rad,yaw=camera.heading_deg*rad;
  const f=(1-2*v)*tilt,r=(2*u-1)*tilt;
  const right=r*Math.cos(roll)-Math.sin(roll);
  const rolledDown=r*Math.sin(roll)+Math.cos(roll);
  const forward=f*Math.cos(pitch)+rolledDown*Math.sin(pitch);
  const downDir=rolledDown*Math.cos(pitch)-f*Math.sin(pitch);
  const offset=down.offset_frd_m[2];
  const t=(camera.height_m-elevation-offset*Math.cos(pitch)*Math.cos(roll))/downDir;
  const n=t*forward+offset*Math.cos(roll)*Math.sin(pitch);
  const e=t*right-offset*Math.sin(roll);
  return [camera.north_m+n*Math.cos(yaw)-e*Math.sin(yaw),
    camera.east_m+n*Math.sin(yaw)+e*Math.cos(yaw)];
}

function paint(north,east,pad){
  const angle=pad.heading_deg*rad,dn=north-pad.north_m,de=east-pad.east_m;
  const x=(de*Math.cos(angle)-dn*Math.sin(angle))/pad.side_m;
  const y=-(dn*Math.cos(angle)+de*Math.sin(angle))/pad.side_m;
  const a=Math.abs(x),b=Math.abs(y);
  if(a>.5||b>.5)return null;
  if(Math.abs(a-.249)<.041&&Math.abs(b-.249)<.041)return x<0&&y<0?[241,167,56]:[11,200,220];
  const inH=b<.27&&((a>.112&&a<.205)||(a<.205&&b<.043));
  const innerV=Math.max(0,.117*(.115-y)/.385),outerV=.205-(y+.27)*.155/.54;
  const inV=b<.27&&a>innerV&&a<outerV;
  if((pad.symbol==='H'&&inH)||(pad.symbol==='V'&&inV))return [243,239,221];
  return [48,54,58];
}

function image(camera,{pads=[],roof=null,channels=3,flat=false,alpha=255}={}){
  const data=new Uint8Array(side*side*channels);
  for(let y=0;y<side;y++)for(let x=0;x<side;x++){
    const [north,east]=groundAt(camera,(x+.5)/side,(y+.5)/side);
    const grey=flat?101:103+23*Math.sin(north*20+east*7)+24*Math.cos(east*17-north*2);
    const rgb=(roof&&roofRgb(camera,(x+.5)/side,(y+.5)/side,roof))??
      pads.map(pad=>paint(north,east,pad)).find(Boolean)??[grey+8,grey+12,grey];
    const i=channels*(y*side+x);
    data[i]=rgb[0];data[i+1]=rgb[1];data[i+2]=rgb[2];
    if(channels===4)data[i+3]=alpha;
  }
  return {data,width:side,height:side,channels};
}

const padH={symbol:'H',north_m:.7,east_m:-1.7,heading_deg:121,side_m:3.4};
const padV={symbol:'V',north_m:4,east_m:-1.3,heading_deg:-18,side_m:3.4};
const err=(observation,{north_m,east_m})=>Math.hypot(observation.north_m-north_m,observation.east_m-east_m);

const zone={north_m:1,east_m:-1.7,radius_m:4};
const sedan={label:2,north_m:.7,east_m:-1.7,width:1.8,length:3.9,height:1.12};

function roofRgb(camera,u,v,roof){
  const [north,east]=groundAt(camera,u,v,roof.height);
  const y=(north-roof.north_m)/roof.length,x=(east-roof.east_m)/roof.width;
  if(Math.abs(x)>.5||Math.abs(y)>.5)return null;
  const light=110+39*Math.sin(x*54+y*12)+33*Math.cos(x*17+y*39);
  if(Math.abs(x)>.38||Math.abs(y)>.34)return [light+40,light+28,light+18];
  return [light-32,light-36,light-25];
}

function reportedRoof(camera,roof){
  const lens=wideTrafficLenses(camera)[1].camera;
  const project=(north,east)=>{
    const n=north-camera.north_m,e=east-camera.east_m,c=Math.cos(camera.heading_deg*rad),s=Math.sin(camera.heading_deg*rad);
    return projectWidePoint(lens,[e*c-n*s,roof.height-camera.height_m,-(n*c+e*s)]);
  };
  const [u,v]=project(roof.north_m,roof.east_m);
  const corners=[-.5,.5].flatMap(y=>[-.5,.5].map(x=>project(roof.north_m+y*roof.length,roof.east_m+x*roof.width)));
  const xs=corners.map(site=>site[0]),ys=corners.map(site=>site[1]);
  return [1,roof.label,.83,Math.max(0,Math.min(...xs)),Math.max(0,Math.min(...ys)),Math.min(1,Math.max(...xs)),
    Math.min(1,Math.max(...ys)),u,v,Math.hypot(roof.north_m-camera.north_m,roof.east_m-camera.east_m,roof.height-camera.height_m),0,1];
}

async function vehicleTrials(scenes,area=zone){
  const {LandingVehicleEvidence}=await import(opticsUrl.href);
  const detector=new LandingVehicleEvidence();
  return scenes.map(({camera,roof,draw})=>{
    const row=reportedRoof(camera,roof);
    const rgb=image(camera,draw);
    const rows=detector.filter([row],camera,wideTrafficLenses(camera),area,()=>rgb);
    // A subsequent camera capture can reuse the original transport buffer.
    rgb.data.fill(0);
    return rows.map(row=>row[1]);
  });
}

test('repeated view of landing paint and a car printed on the ground do not qualify as vehicles',async()=>{
  const cameras=[pose({east_m:-2.85}),pose({east_m:-2.14,time_s:2.24}),
    pose({east_m:-1.59,time_s:2.46,roll_deg:-7,pitch_deg:6})];
  const flat={...sedan,height:0};
  for(const [roof,draw] of [[flat,{pads:[padH]}],[{...flat,label:11},{roof:flat}]]){
    assert.deepEqual(await vehicleTrials(cameras.map(camera=>({camera,roof,draw}))),[[],[],[]]);
  }
});

test('calibrated parallax qualifies a stopped vehicle without requiring reported movement',async()=>{
  const cameras=[pose({east_m:-3.0}),pose({east_m:-2.0,time_s:2.28}),
    pose({east_m:-1.59,time_s:2.50,roll_deg:-7,pitch_deg:6})];
  cameras.push({...cameras.at(-1),time_s:24});
  assert.deepEqual(await vehicleTrials(cameras.map(camera=>({camera,roof:sedan,draw:{roof:sedan}}))),[[],[2],[2],[2]]);
});

test('a car crossing the landing verification area is confirmed from its moving RGB crop',async()=>{
  const camera=pose({roll_deg:0,pitch_deg:0,heading_deg:0,height_m:7,north_m:1,east_m:-1.6});
  const across={...sedan,east_m:-.85};
  const first={camera,roof:sedan,draw:{roof:sedan}},second={camera:{...camera,time_s:2.25},roof:across,draw:{roof:across}};
  assert.deepEqual(await vehicleTrials([first,second]),[[],[2]]);
});

test('an in-zone bus proposal enters the ordinary wide-camera geometry path without pavement parallax',async()=>{
  const {LandingVehicleEvidence}=await import(opticsUrl.href);
  const camera=pose({roll_deg:0,pitch_deg:0,heading_deg:0,height_m:8,north_m:1,east_m:-1.6});
  const bus={...sedan,label:12,width:2.65,length:8,height:2.8};
  const images=image(camera,{roof:bus}),lenses=wideTrafficLenses(camera);
  const rows=new LandingVehicleEvidence().filter([reportedRoof(camera,bus)],camera,lenses,zone,()=>images);
  assert.deepEqual(wideTrafficObjects(rows,camera,{},lenses).map(row=>row.label),[12]);
});

test('camera observations outside the verification area keep the ordinary traffic pipeline',async()=>{
  const rows=await vehicleTrials([{camera:pose(),roof:sedan,draw:{roof:sedan}}],{north_m:42,east_m:-1.7,radius_m:4});
  assert.deepEqual(rows,[[2]]);
});

test('colored corners and each visible stencil locate a different level landing pad through a tilted camera',async()=>{
  const {LandingOptics}=await import(opticsUrl.href);
  const camera=pose();
  const result=new LandingOptics().observe(image(camera,{pads:[padH,padV]}),camera,32);
  assert.deepEqual(result.markers.map(m=>m.source).sort(),['H','V']);
  for(const marker of result.markers){
    const pad=marker.source==='H'?padH:padV;
    assert.ok(err(marker,pad)<.09,JSON.stringify(marker));
    assert.ok(marker.u>0&&marker.u<1&&marker.v>0&&marker.v<1&&marker.confidence>.8);
  }
});

test('a cropped or unpainted pad and transparent camera pixels provide no marker evidence',async()=>{
  const {LandingOptics}=await import(opticsUrl.href);
  const camera=pose({pitch_deg:0,roll_deg:0,heading_deg:0});
  const optics=new LandingOptics();
  assert.deepEqual(optics.observe(image(camera,{pads:[{...padH,symbol:'none'}]}),camera,1).markers,[]);
  const edge={...padH,north_m:camera.north_m-.1,east_m:camera.east_m+6.05,heading_deg:0};
  assert.deepEqual(optics.observe(image(camera,{pads:[edge]}),camera,2).markers,[]);
  assert.deepEqual(optics.observe(image(camera,{pads:[padH],channels:4,alpha:0}),camera,3).markers,[]);
});

test('the inboard marks remain measurable at the final descent cutoff with the pad edge cropped',async()=>{
  const {LandingOptics}=await import(opticsUrl.href);
  for(const pad of [padH,padV]){
    const target={...pad,heading_deg:90};
    const camera=pose({north_m:target.north_m+.13,east_m:target.east_m-.13,
      height_m:.95+.096,heading_deg:90,pitch_deg:-3,roll_deg:3});
    const [marker]=new LandingOptics().observe(image(camera,{pads:[target]}),camera,1).markers;
    assert.equal(marker?.source,target.symbol);
    assert.ok(err(marker,target)<.055);
  }
});

test('an exact clicked exposure is re-observed from its texture after the aircraft moves',async()=>{
  const {LandingOptics}=await import(opticsUrl.href);
  const optics=new LandingOptics(),before=pose(),u=.51,v=.57;
  const [north_m,east_m]=groundAt(before,u,v);
  const exposure=image(before,{channels:4});
  assert.equal(optics.observe(exposure,before,78).point,null);
  // The camera pipeline is free to reuse the exposure's bytes and pose object.
  exposure.data.fill(0);
  before.north_m+=10;
  assert.equal(optics.select({sequence:78,u,v}),true);
  assert.equal(optics.observe(image(before),before,78).point,null);
  const after=pose({north_m:2.7,east_m:-2.9,height_m:3.8,heading_deg:96,pitch_deg:-6,roll_deg:5,time_s:2.2});
  const result=optics.observe(image(after),after,79).point;
  assert.ok(result, 'the new exposure must independently support the clicked point');
  assert.equal(result.source,'point');
  assert.ok(err(result,{north_m,east_m})<.12,JSON.stringify(result));
  assert.equal(optics.observe(image(after,{flat:true}),{...after,time_s:2.4},80).point,null);
  assert.ok(optics.observe(image(after),{...after,time_s:2.6},81).point);
  optics.clearSelection();
  assert.equal(optics.observe(image(after),{...after,time_s:2.8},82).point,null);
});

test('clicks require a retained exposure and valid textured pixels',async()=>{
  const {LandingOptics}=await import(opticsUrl.href);
  const optics=new LandingOptics(),camera=pose(),u=.5,v=.5;
  const frame=image(camera);
  optics.observe(frame,camera,1);
  assert.equal(optics.select({sequence:1,u:1.01,v}),false);
  assert.equal(optics.select({sequence:1,u:'0.5',v}),false);
  assert.equal(optics.select({sequence:2,u,v}),false);
  const flat=image(camera,{flat:true});
  for(let sequence=2;sequence<=15;sequence++)optics.observe(flat,{...camera,time_s:2+sequence/6},sequence);
  assert.equal(optics.select({sequence:1,u,v}),false);
  assert.equal(optics.select({sequence:15,u,v}),false);
  optics.observe({...frame,data:new Uint8Array(2)},camera,16);
  assert.equal(optics.select({sequence:16,u,v}),false);
});

test('the physical H and V stencils lie on their level launch-relative pads',async()=>{
  const root=new URL('../../../environment/visual_assets/node_modules/three/',import.meta.url);
  const three=new URL('build/three.module.js',root);
  const hook=registerHooks({resolve(id,context,next){
    return next(id==='three'?three.href:id,context);
  }});
  try{
    const {CampusLandingPads}=await import('../../../../digital_twin/visualization/web/campus_landing_pads.js');
    const T=await import(three.href),pads=new CampusLandingPads([padH,padV],0);
    pads.group.updateMatrixWorld(true);
    function ray(pad,x,y){
      const a=pad.heading_deg*rad,n=pad.north_m+pad.side_m*(-x*Math.sin(a)-y*Math.cos(a));
      const e=pad.east_m+pad.side_m*(x*Math.cos(a)-y*Math.sin(a));
      const cast=new T.Raycaster(new T.Vector3(e,4,-n),new T.Vector3(0,-1,0));
      const [hit]=cast.intersectObject(pads.group,true);
      return hit;
    }
    function light(hit){
      assert.ok(hit?.point.y>=0&&hit?.point.y<.03);
      const {object,face}=hit,color=object.geometry.getAttribute('color');
      return color.getX(face.a)>.55&&color.getY(face.a)>.55&&color.getZ(face.a)>.55;
    }
    assert.equal(light(ray(padH,0,0)),true);
    assert.equal(light(ray(padH,.16,.18)),true);
    assert.equal(light(ray(padH,0,.20)),false);
    assert.equal(light(ray(padV,0,0)),false);
    assert.equal(light(ray(padV,0,.23)),true);
    assert.equal(light(ray(padV,.16,-.20)),true);
    pads.dispose();
  }finally{hook.deregister();}
});
