import test from 'node:test';
import assert from 'node:assert/strict';
import {DestinationPreparation} from '../../../visualization/web/destination_preparation.js';
function fixture(){
 let now=0;const events=[],loads=[],timers=new Map();let seq=0;
 const item=(id,x,extra={})=>({entity:{entity_id:id,kind:'uam'},assetId:'uam',position:{x,y:0,z:0},...extra});
 const scene={items:new Map(),assets:new Map([['uam',{uri:'/visual-assets/uam.glb'}]]),layers:{uam:{visible:true,showModels:true}},performance:{maxModels:24},
 loadModel:(i,p)=>loads.push([i.entity.entity_id,p])};
 const prep=new DestinationPreparation(scene,{now:()=>now,onStatus:s=>events.push(s),setTimer:(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;},clearTimer:id=>timers.delete(id)});
 return {prep,scene,events,loads,timers,item,time:t=>now=t};
}
test('prepares nearest bounded models during travel, then finishes as GPU and textures become ready',()=>{
 const h=fixture();for(let i=0;i<12;i++)h.scene.items.set(String(i),h.item(String(i),i*30));
 const token=h.prep.start({x:0,y:0,z:0});assert.equal(h.loads.length,8);assert.equal(h.events.at(-1).phase,'moving');
 h.prep.arrive(token);assert.equal(h.events.at(-1).phase,'preparing');
 for(const i of h.scene.destinationItems){i.model={ready:true};i.modelTexturesReady=false;}
 h.time(200);h.prep.update();assert.equal(h.events.at(-1).phase,'preparing');
 for(const i of h.scene.destinationItems)i.modelTexturesReady=true;
 h.time(400);h.prep.update();assert.equal(h.events.at(-1).phase,'ready');assert.equal(h.scene.destinationItems.size,0);assert.equal(h.timers.size,0);
});
test('arrival needs the attached airframe, its parts, then two settled view samples',()=>{
 const h=fixture(),a=h.item('A',0,{lod:'model',model:{ready:true},modelTexturesReady:true,modelAttached:true,modelPartsPending:true});
 h.scene.items.set('A',a);
 let waiting='facilities';h.prep.readView=()=>waiting;
 const token=h.prep.start(a.position);h.prep.arrive(token);
 assert.equal(h.events.at(-1).ready,0);
 a.modelPartsPending=false;a.modelAttached=false;h.prep.update(true);assert.equal(h.events.at(-1).ready,0);
 // The cabin's file is here: the exchange is moments away. While it is on the line the exterior stands, and the view is ready.
 a.modelAttached=true;a.upgrade={model:{}};h.prep.update(true);assert.equal(h.events.at(-1).ready,0);
 a.upgrade={};h.prep.update(true);assert.equal(h.events.at(-1).phase,'facilities');
 a.upgrade=null;h.prep.update(true);assert.equal(h.events.at(-1).phase,'facilities');
 waiting=null;h.time(180);h.prep.update();assert.ok(h.prep.active);
 waiting='terrain';h.time(350);h.prep.update();assert.equal(h.events.at(-1).phase,'terrain');
 waiting=null;h.time(520);h.prep.update();assert.ok(h.prep.active);
 h.time(700);h.prep.update();assert.equal(h.events.at(-1).phase,'ready');
});
test('last destination owns callbacks and maximum 5 second arrival wait',()=>{
 const h=fixture();h.scene.items.set('A',h.item('A',0));const a=h.prep.start({x:0,y:0,z:0});const b=h.prep.start({x:0,y:0,z:0});
 h.prep.arrive(a);assert.equal(h.events.at(-1).phase,'moving');h.prep.arrive(b);
 const deadline=[...h.timers.values()][0];assert.equal(deadline.ms,5000);deadline.fn();
 assert.equal(h.events.at(-1).phase,'timeout');assert.equal(h.scene.destinationItems.size,0);
 h.prep.arrive(a);assert.equal(h.events.at(-1).phase,'timeout');
});
test('empty, hidden, missing, removed and failed models never strand overlay',()=>{
 const h=fixture();h.scene.items.set('far',h.item('far',20000));h.scene.items.set('failed',h.item('failed',0,{failed:true}));
 h.scene.items.set('missing',h.item('missing',0,{assetId:'unknown'}));
 h.scene.items.set('sat',h.item('sat',0,{entity:{entity_id:'sat',kind:'satellite'}}));
 const token=h.prep.start({x:0,y:0,z:0});h.prep.arrive(token);h.time(800);h.prep.update();
 assert.equal(h.events.at(-1).phase,'ready');assert.equal(h.loads.length,0);
 h.scene.items.set('near',h.item('near',0));const t=h.prep.start({x:0,y:0,z:0});h.prep.arrive(t);h.scene.items.delete('near');h.time(1600);h.prep.update();assert.equal(h.events.at(-1).phase,'ready');
});
test('a camera following one aircraft waits for that view without warming a second fleet',()=>{
 const h=fixture(),a=h.item('A',0,{lod:'model',model:{ready:true},modelPartsPending:true});
 h.scene.items.set('A',a);h.scene.items.set('B',h.item('B',20));
 h.prep.readView=()=>null;
 h.prep.watch(a);
 assert.equal(h.events.at(-1).phase,'preparing');assert.equal(h.events.at(-1).total,1);
 assert.equal(h.loads.length,0);
 a.modelPartsPending=false;h.time(200);h.prep.update();h.time(400);h.prep.update();
 assert.equal(h.events.at(-1).phase,'ready');
 h.prep.watch(a);h.scene.items.delete('A');h.time(650);h.prep.update();
 assert.equal(h.events.at(-1).phase,'cancelled');assert.equal(h.timers.size,0);
});
test('a monitor target releases its overlay as soon as its own model is ready',()=>{
 const h=fixture(),a=h.item('A',0,{lod:'model',model:{ready:false}});
 a.entity.monitor_replay=true;h.scene.items.set('A',a);h.prep.readView=()=> 'terrain';
 h.prep.watch(a);
 assert.equal(h.events.at(-1).phase,'preparing');
 a.model.ready=true;h.time(200);h.prep.update();h.time(400);h.prep.update();
 assert.equal(h.events.at(-1).phase,'ready');
 assert.equal(h.timers.size,0);
});
test('manual cancellation releases priorities without destroying cached models',()=>{
 const h=fixture();const model={ready:true};h.scene.items.set('A',h.item('A',0,{model}));h.prep.start({x:0,y:0,z:0});h.prep.cancel();
 assert.equal(h.events.at(-1).phase,'cancelled');assert.equal(h.scene.items.get('A').model,model);assert.equal(h.timers.size,0);
});
import {LiveGlobe} from '../../../visualization/web/globe.js';
test('vertiport flight prepares before animation, arrival checks readiness, old cancellation cannot cancel new target',()=>{
 const calls=[];let options;const host={ridesWith(){},cutsTo(){return false;},sendsAhead(){return false;},C:{Cartesian3:{fromDegrees:(x,y,z)=>({x,y,z})},BoundingSphere:class{},HeadingPitchRange:class{},Math:{toRadians:v=>v}},
  motion:{cancel(){}},stopTracking(){},select(){},entityScene:{modelsMoving:false},destinationPreparation:{start:c=>{assert.equal(host.entityScene.modelsMoving,true);calls.push('start');return 7;},arrive:t=>calls.push(['arrive',t]),cancel:()=>calls.push('cancel'),active:{token:7}},
  viewer:{camera:{flyToBoundingSphere:(_b,o)=>{calls.push('fly');options=o;}}}};
 LiveGlobe.prototype.flyToVertiport.call(host,{longitude:127,latitude:37});assert.deepEqual(calls,['start','fly']);
 options.complete();assert.deepEqual(calls.at(-1),['arrive',7]);host.destinationPreparation.active.token=8;options.cancel();assert.notEqual(calls.at(-1),'cancel');
});

test('vertiport framing leaves the requested map area visible beside an editor',()=>{
 let sphere,prepared;
 class Vector {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}static fromDegrees(x,y,z){return new Vector(x,y,z);}}
 const host={ridesWith(){},cutsTo(){return false;},sendsAhead(){return false;},C:{Cartesian3:Vector,Math:{toRadians:v=>v*Math.PI/180},
  Transforms:{eastNorthUpToFixedFrame:point=>point},Matrix4:{multiplyByPoint:(origin,offset)=>new Vector(origin.x+offset.x,origin.y+offset.y,origin.z+offset.z)},
  BoundingSphere:class{constructor(center){this.center=center;}},HeadingPitchRange:class{}},
  motion:{cancel(){}},stopTracking(){},select(){},destinationPreparation:{start:point=>{prepared=point;}},
  viewer:{camera:{frustum:{fovy:Math.PI/3,aspectRatio:16/9},flyToBoundingSphere:target=>{sphere=target;}}}};
 LiveGlobe.prototype.flyToVertiport.call(host,{longitude:127,latitude:37},520,{screenX:.75});
 assert.equal(prepared.x,127,'tile preparation stays on the actual facility');
 assert.ok(sphere.center.x<127,'the camera aims left so the facility appears to the right of the editor');
 assert.equal(sphere.center.y,37);
});

test('a vertiport comes to stand in the middle of what the panel and the strip leave free',()=>{
 let sphere;
 class Vector {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}static fromDegrees(x,y,z){return new Vector(x,y,z);}}
 const box=(left,top,right,bottom)=>({getBoundingClientRect:()=>({left,top,right,bottom,width:right-left,height:bottom-top})});
 const go=(map,covers)=>{
  const canvas={ownerDocument:{querySelectorAll:()=>covers}};
  const host=Object.assign(Object.create(LiveGlobe.prototype),{C:{Cartesian3:Vector,Math:{toRadians:v=>v*Math.PI/180},
   Transforms:{eastNorthUpToFixedFrame:point=>point},Matrix4:{multiplyByPoint:(origin,offset)=>new Vector(origin.x+offset.x,origin.y+offset.y,origin.z+offset.z)},
   BoundingSphere:class{constructor(center){this.center=center;}},HeadingPitchRange:class{}},
   motion:{cancel(){}},stopTracking(){},select(){},cue(){},
   viewer:{canvas,container:map,scene:{},camera:{frustum:{fovy:Math.PI/3,aspectRatio:16/9},flyToBoundingSphere:target=>{sphere=target;}}}});
  host.flyToVertiport({longitude:127,latitude:37},520);return sphere.center;
 };
 const desk=go(box(0,0,1600,900),[box(1240,20,1588,880)]);
 assert.ok(desk.x>127,'a panel at the right: the camera aims right of it, so that it stands left of the middle');assert.equal(desk.y,37);
 const phone=go(box(0,52,390,844),[box(0,420,390,844)]);
 assert.equal(phone.x,127);assert.ok(phone.y<37,'a sheet from below: the camera aims short of it, so that it stands higher');
 const bare=go(box(0,0,1600,900),[]);assert.equal(bare.x,127);assert.equal(bare.y,37);
});

test('default browser timers are invoked without a class receiver',()=>{
 const oldSet=globalThis.setTimeout,oldClear=globalThis.clearTimeout;
 globalThis.setTimeout=function(){assert.ok(this===undefined||this===globalThis);return 1;};
 globalThis.clearTimeout=function(){assert.ok(this===undefined||this===globalThis);};
 try{const h=fixture(),p=new DestinationPreparation(h.scene);p.start({x:0,y:0,z:0});p.cancel();}
 finally{globalThis.setTimeout=oldSet;globalThis.clearTimeout=oldClear;}
});

test('zoom buttons and slider cancel preparation even after camera flight has ended',()=>{
 const calls=[],globe=Object.create(LiveGlobe.prototype);
 Object.assign(globe,{C:{},destinationPreparation:{cancel:()=>calls.push('cancel')},
   viewer:{camera:{cancelFlight(){}},scene:{}},motion:{moveTo(){}},range:()=>520});
 globe.zoom(.5);globe.setRange(800);assert.deepEqual(calls,['cancel','cancel']);
});

test('covered deck entry goes straight to the destination without the moving camera budget or a flyover cue',()=>{
  const calls=[];
  const host={C:{Cartesian3:{fromDegrees:()=>({})},BoundingSphere:class{},HeadingPitchRange:class{},Math:{toRadians:v=>v}},
    motion:{cancel(){}},stopTracking(){},select(){},entityScene:{modelsMoving:true},
    destinationPreparation:{start:()=>7,arrive:t=>calls.push(t)},
    viewer:{camera:{flyToBoundingSphere:(_b,options)=>{calls.push(options.duration);options.complete();}}}};
  LiveGlobe.prototype.flyToVertiport.call(host,{longitude:127,latitude:37},520,{instant:true});
  assert.equal(host.entityScene.modelsMoving,false);
  assert.deepEqual(calls,[0,7]);
});
