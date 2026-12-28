import test from 'node:test';import assert from 'node:assert/strict';
import {pilotSigns,signMesh,VertiportPilotDetail} from '../../../visualization/web/vertiport_pilot_detail.js';
import {rotateLayout} from '../../../visualization/web/vertiport_paint.js';
const layout={frame:{heading_deg:0},platform:{corners_m:[[-45,-45],[45,-45],[45,45],[-45,45]]},fatos:[{id:'F7',center_m:[0,22],radius_m:9,safety_radius_m:12}],gates:[{id:'G12',marking:'G12',center_m:[0,-20],radius_m:7}],edges:[{width_m:8,points_m:[[0,-20],[0,22]]}]};
test('all signs preserve actual IDs and stay clear of the manoeuvring circles and taxiway',()=>{
 const signs=pilotSigns(layout);assert.deepEqual(signs.map(s=>s.id),['F7','G12']);
 for(const s of signs){assert.ok(Math.abs(s.center[0])>4+s.radius);for(const z of [...layout.fatos,...layout.gates])assert.ok(Math.hypot(s.center[0]-z.center_m[0],s.center[1]-z.center_m[1])>=(z.safety_radius_m??z.radius_m)+s.radius);}
});
test('a sign avoids the entire glazed waiting room, including the end beyond the lift core',()=>{
 const [x,y]=pilotSigns(layout).find(s=>s.kind==='GATE').design;
 const room={...layout,boarding_points:[{center_m:[x+7,y],size_m:[3.6,2.6],
   lounge:{center_m:[x+3,y],size_m:[9.6,5.2],corners_m:[[x-1.8,y-2.6],[x+7.8,y-2.6],[x+7.8,y+2.6],[x-1.8,y+2.6]]}}]};
 const sign=pilotSigns(room).find(s=>s.kind==='GATE');
 assert.ok(sign && Math.hypot(sign.design[0]-x,sign.design[1]-y)>2.7);
});
test('signs keep their safe rotated positions and expose three readable triangular faces',()=>{
 const a=pilotSigns(layout),b=pilotSigns(rotateLayout(layout,90));for(let i=0;i<a.length;i++){assert.ok(Math.abs(a[i].center[0]+b[i].center[1])<1e-6);assert.ok(Math.abs(a[i].center[1]-b[i].center[0])<1e-6);}
 const m=signMesh(b,90);assert.ok(m.positions.every(Number.isFinite));assert.ok(m.indices.every(i=>i<m.positions.length/3));assert.equal(m.normals.length,m.positions.length);assert.ok(Math.max(...m.indices)<65536);
 const first=signMesh([a[0]]),faces=[0,1,2].map(i=>({
   normal:first.normals.slice(i*12,i*12+3),heights:[0,1,2,3].map(k=>first.positions[i*12+k*3+2]),
 }));
 assert.ok(faces.every(face=>face.heights.every(z=>z>=.45&&z<=1.3)), 'first three quads are the three sign faces, not low support posts');
 for(let i=0;i<3;i++)for(let j=i+1;j<3;j++)
   assert.ok(faces[i].normal[0]*faces[j].normal[0]+faces[i].normal[1]*faces[j].normal[1]<.1,
     'each side faces a different approach direction');
});
test('gate signs favour the approach side without obstructing a boarding route',()=>{
 const routed={...layout,terminal:{deck_walkways_m:[[[10,-30],[10,-10]]]},boarding_points:[]};
 const signs=pilotSigns(routed),gate=signs.find(s=>s.id==='G12');
 assert.ok(gate);
 assert.ok(Math.abs(gate.center[1]+20)<1,'the panel sits beside the taxi approach, not behind the stand');
 assert.ok(Math.max(...signMesh([gate]).positions.filter((_,i)=>i%3===2))<=1.3);
 assert.ok(Math.abs(gate.center[0]-10)>gate.radius+1);
});
test('a completely occupied platform does not invent a sign inside its safety area',()=>{assert.deepEqual(pilotSigns({...layout,platform:{corners_m:[[-8,-8],[8,-8],[8,8],[-8,8]]},gates:[],fatos:[{id:'F1',center_m:[0,0],radius_m:10}]}),[]);});
test('contact shading uses the rotated deck frame, fades with lift and clears when the model is hidden',()=>{
 const pose={x:3,y:5,z:0},nose={},footprint={};
 const C={Cartesian3:{UNIT_X:{}},Matrix4:{
   getTranslation:(p,out)=>Object.assign(out,p),
   multiplyByPoint:(_mat,p,out)=>Object.assign(out,p),
   multiplyByPointAsVector:(_mat,p,out)=>Object.assign(out,p===C.Cartesian3.UNIT_X?{x:1,y:0,z:0}:p)}};
 const d=new VertiportPilotDetail(C,{},()=>{});
 d.ready.set('vp',{deck:{appearance:{material:{uniforms:{nose,footprint}}}},painted:{origin_m:[-60,-40]},local:{},forward:{},turn:{sin:-1,cos:0}});
 const model={modelMatrix:pose,ready:true,show:true};
 d.contact(model,12);assert.deepEqual(footprint,{x:55,y:43,z:12,w:1});assert.equal(nose.y,1);
 pose.z=3;d.contact(model,12);assert.ok(footprint.w>0&&footprint.w<1);
 pose.z=10;d.contact(model,12);assert.equal(footprint.w,0);
 pose.z=0;d.contact(model,12);model.show=false;d.contact(model,12);assert.equal(footprint.w,0);
});
test('close detail has a two-port bound, one build per tick, and frees hidden or removed resources',()=>{
 const removed=[],scene={camera:{positionWC:{x:0,y:0,z:0}},primitives:{remove:x=>removed.push(x)}};
 const C={Cartesian3:{fromDegrees:(x,y,z)=>({x,y,z}),distance:(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)}};
 const d=new VertiportPilotDetail(C,scene,()=>{});d.build=id=>({deck:id,sign:id+'sign'});
 for(let i=0;i<5;i++)d.set(String(i),{layout:{frame:{longitude:i*10,latitude:0}}},{},0);
 d.tick();assert.equal(d.ready.size,1);d.tick();d.tick();assert.equal(d.ready.size,2);
 d.setVisible(false);assert.equal(d.ready.size,0);assert.equal(removed.length,4);d.setVisible(true);d.tick();d.destroy();assert.equal(d.ready.size,0);assert.equal(d.records.size,0);
});

import {ApronUpload, bottomUpRows} from '../../../visualization/web/apron_upload.js';

test('apron strips keep all 4096 columns, UV row order and one pending upload at a time',()=>{
  // Top to bottom in the recorded canvas, bottom to top in GPU memory.
  const source=Uint8ClampedArray.from({length:4*3*3},(_,i)=>i);
  const orig=Array.from(source);
  assert.deepEqual([...bottomUpRows(source,3,3)],[...orig.slice(24),...orig.slice(12,24),...orig.slice(0,12)]);
  const calls=[],messages=[],worker={postMessage(job){messages.push(job)},terminate(){this.closed=true}};
  let deleted=0;
  const tx={copyFrom(o){calls.push(o)},destroy(){++deleted}};
  const job=new ApronUpload({record:{layout:{spans:1},name:'A'},create:()=>worker,
    allocate:(w,h)=>{assert.equal(w,4096);assert.equal(h,4096);return tx;},request(){}});
  assert.equal(messages.length,1);
  worker.onmessage({data:{width:4096,height:4096,painted:{origin_m:[0,0],width_m:50,depth_m:50}}});
  assert.equal(job.finished,false);assert.equal(calls.length,0);
  let rows=0;
  while(rows<4096){
    const {y,count}=messages.at(-1);assert.equal(y,rows);assert.ok(count>0);
    const bytes=new Uint8Array(4096*count*4);assert.ok(bytes.length<=2*1024*1024);
    worker.onmessage({data:{y,count,bytes}});
    assert.equal(job.finished,false);assert.equal(messages.at(-1).y,rows);
    assert.ok(job.advance());assert.equal(job.advance(),false);
    assert.equal(calls.at(-1).yOffset,4096-count-y);
    rows+=count;
  }
  assert.equal(calls.length,32);assert.ok(worker.closed);
  const complete=job.take();assert.equal(complete.texture,tx);assert.equal(complete.width_m,50);
  job.destroy();assert.equal(deleted,0,'finished image belongs to the material');
});
test('a hidden or cancelled apron never overwrites another deck or leaves its partial texture live',()=>{
  for(const fail of [false,true]){
    const worker={postMessage(){},terminate(){this.done=true}};
    let deleted=0;
    const job=new ApronUpload({record:{layout:{}},create:()=>worker,request(){},
      allocate:()=>({copyFrom(){throw Error('context lost')},destroy(){deleted++}})});
    worker.onmessage({data:{width:2,height:2,painted:{origin_m:[0,0]}}});
    const send=worker.onmessage;
    send({data:{y:0,count:2,bytes:new Uint8Array(16)}});
    if(fail){job.advance();assert.equal(job.failed,true);}
    else job.destroy();
    send({data:{y:0,count:2,bytes:new Uint8Array(16)}});
    assert.equal(job.advance(),false);job.destroy();
    assert.ok(worker.done);assert.equal(deleted,1);assert.equal(job.take(),null);
  }
});

test('a camera approaching the apron warms it before 650 m and never sees an incomplete texture',()=>{
  const p={x:1150,y:0,z:0},scene={camera:{positionWC:p},primitives:{remove(){}},requestRender(){}};
  const C={Cartesian3:{fromDegrees:(x,y,z)=>({x,y,z}),distance:(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)}};
  const layer=new VertiportPilotDetail(C,scene,()=>{});
  const jobs=[];
  let freed=0;
  layer.beginUpload=e=>{
    const texture={destroy(){freed++}},job={finished:false,advance(){this.finished=true;return true},
      destroy(){freed++},take(){return {texture}}};
    jobs.push(job);return job;
  };
  layer.build=(id,e,painted)=>({deck:id,painted});
  for(let i=0;i<3;i++)layer.set(String(i),{layout:{frame:{longitude:-40*i,latitude:0}}},{},0);
  layer.tick();p.x=1100;layer.tick();p.x=1050;layer.tick();
  assert.equal(jobs.length,2);assert.equal(layer.ready.size,0);
  assert.equal(layer.pendingVisible,false,'preparing a far apron does not hold entry');
  p.x=400;layer.tick();assert.equal(layer.ready.size,0);
  assert.equal(layer.pendingVisible,true,'a nearby apron is part of the first picture');
  layer.pump();layer.tick();
  assert.equal(layer.ready.size,1);
  assert.ok(layer.ready.get('0').painted.texture);
  assert.equal(layer.uploads.size,1);
  layer.setVisible(false);assert.equal(freed,2);assert.equal(layer.uploads.size,0);
  assert.equal(layer.pendingVisible,false);
  layer.destroy();assert.equal(freed,2);
});
test('signs and outline of a close deck are worked out a piece a tick while its picture is on the way',()=>{
  const p={x:1100,y:0,z:0},scene={camera:{positionWC:p},primitives:{remove(){}},requestRender(){}};
  const C={Cartesian3:{fromDegrees:(x,y,z)=>({x,y,z}),distance:(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)}};
  const ctx=new Proxy({},{get:(_,k)=>k==='canvas'?null:()=>{},set:()=>true}),canvases=[];
  const layer=new VertiportPilotDetail(C,scene,(width,height)=>{const canvas={width,height,getContext:()=>ctx};canvases.push(canvas);return canvas;});
  const job={finished:false,advance(){},destroy(){},take:()=>({texture:null})};
  layer.beginUpload=()=>job;
  const corners=layout.platform.corners_m;
  layer.set('VP',{layout:{...layout,frame:{longitude:0,latitude:0,heading_deg:0}}},{points:corners,texture:corners.map(([x,y])=>[(x+45)/90,(y+45)/90])},0);
  const entry=layer.records.get('VP'),have=()=>Object.keys(entry.parts??{});
  p.x=1150;layer.tick();p.x=1100;layer.tick();
  assert.equal(layer.uploads.get('VP'),job);assert.deepEqual(have(),[],'this tick has started the picture');
  p.x=1050;layer.tick();assert.deepEqual(have(),['signs']);
  p.x=1000;layer.tick();assert.deepEqual(have(),['signs','cap']);
  assert.equal(canvases.length,0);
  p.x=950;layer.tick();assert.deepEqual(have(),['signs','cap','boards']);
  assert.equal(canvases.length,1);assert.equal(entry.parts.boards.canvas,canvases[0]);
  const held=entry.parts;
  p.x=900;layer.tick();assert.equal(entry.parts,held);
  // Needed before that, everything is there in one go and the same as worked out piece by piece.
  const now=layer.prepare({record:entry.record,shell:entry.shell},true);
  assert.deepEqual(now.signs,held.signs);assert.deepEqual(now.cap,held.cap);assert.deepEqual(now.boards.mesh,held.boards.mesh);
  // Flown past before the picture was there: nothing of it is kept, neither the picture nor the boards.
  p.x=5000;layer.tick();
  assert.equal(layer.uploads.size,0);assert.ok(!entry.parts?.boards,'the canvas of the signs is let go');
  p.x=1300;layer.tick();p.x=1250;layer.tick();
  assert.deepEqual(have(),['signs'],'and worked out again for the next approach');
  layer.destroy();
});
test('an approaching pilot sees the base deck through the distance and first-paint transition',async()=>{
 const {apronCoverage}=await import('../../../visualization/web/vertiport_pilot_detail.js');
 assert.equal(apronCoverage(640,1),0);
 assert.equal(apronCoverage(380,0),0);
 assert.ok(apronCoverage(370,.16)>.2&&apronCoverage(370,.16)<.8);
 assert.equal(apronCoverage(370,.6),1);
 const values=Array.from({length:131},(_,i)=>apronCoverage(660-2*i,2));
 assert.ok(values.every((v,i)=>!i||v>=values[i-1]&&v-values[i-1]<.03));
});
test('a tangential pass a kilometre to the side never paints a 4K apron, but a turn towards it still gets lead time',()=>{
 const p={x:-850,y:1000,z:200},scene={camera:{positionWC:p},primitives:{remove(){}},requestRender(){}};
 const C={Cartesian3:{fromDegrees:(x,y,z)=>({x,y,z}),distance:(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)}};
 const layer=new VertiportPilotDetail(C,scene,()=>{});
 let uploads=0;
 layer.beginUpload=()=>{uploads++;return {destroy(){}}};
 layer.set('side',{layout:{frame:{longitude:0,latitude:0}}},{},0);
 for(let x=-850;x<=100;x+=25){p.x=x;layer.tick();}
 assert.equal(uploads,0);
 p.y=960;layer.tick();
 assert.equal(uploads,1);
 assert.equal(layer.pendingVisible,false);
 layer.destroy();
});

test('if the worker is unavailable, the original apron path stays usable',()=>{
  const scene={camera:{positionWC:{x:0,y:0,z:0}},primitives:{remove(){}},requestRender(){}};
  const C={Cartesian3:{fromDegrees:(x,y,z)=>({x,y,z}),distance:()=>0}};
  const layer=new VertiportPilotDetail(C,scene,()=>{});
  let attempts=0;
  layer.beginUpload=()=>{attempts++;return {failed:true,destroy(){}}};
  layer.build=(id,e,image)=>{assert.ok(!image);return {deck:id}};
  layer.set('a',{layout:{frame:{longitude:0,latitude:0}}},{},0);
  layer.tick();layer.tick();
  assert.equal(layer.ready.size,1);assert.equal(attempts,1);assert.equal(layer.uploads.size,0);
  layer.destroy();
});

test('close pavement and aircraft glass consume the same scene-local weather and paused shower clock',async()=>{
 const {skyVector,airframeUniforms,updateAircraftLight}=await import('../../../visualization/web/kp2_optics.js');
 const C={Cartesian4:class{constructor(x,y,z,w){Object.assign(this,{x,y,z,w});}},UniformType:{VEC4:'v4'}};
 const scene={},other={},sky=skyVector(C,scene),dry=skyVector(C,other);
 assert.equal(airframeUniforms(C,scene).u_kp2Sky.value,sky);
 const rain={precipitation:{rain:.8,snow:.05},tones:{daylight:.37}};
 updateAircraftLight(C,scene,rain,3.5);
 assert.deepEqual([sky.x,sky.y,sky.z,sky.w],[.37,.8,.05,3.5]);
 assert.deepEqual([dry.x,dry.y,dry.z,dry.w],[1,0,0,0]);
 updateAircraftLight(C,scene,{...rain,precipitation:{snow:.83}},3.5);
 assert.deepEqual([sky.y,sky.z,sky.w],[0,.83,3.5]);
 updateAircraftLight(C,scene,null,0);
 assert.deepEqual(sky,dry);
});
