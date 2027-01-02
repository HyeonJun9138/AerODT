import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveGlobe,mapWorld} from '../../../visualization/web/globe.js';
import {WorldLayers} from '../../../visualization/web/world_layers.js';

// A map that is asked for another look. `left` counts the draws left out for want of a program, as the compiler does.
function map({look='realistic',covers=0,resting=false,space=false,...more}={}) {
  const left={count:0},held=[],globe=Object.create(LiveGlobe.prototype);
  class Cartesian3 {
    static clone(p) {return {...p};}
    static distance(a,b) {return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
    static dot(a,b) {return a.x*b.x+a.y*b.y+a.z*b.z;}
  }
  class DrawCommand {}
  DrawCommand.prototype.aerodtParallelCompile={deferred:()=>left.count};
  const camera={positionWC:{x:0,y:0,z:0},directionWC:{x:1,y:0,z:0},positionCartographic:{height:300}};
  const hands=new Map(),canvas={addEventListener(kind,f) {hands.set(kind,f);}};
  Object.assign(globe,{C:{Cartesian3,DrawCommand},covers,resting,spaceScene:{active:space,leave() {this.active=false;},enter() {}},
    sceneAtmosphere:{active:true,parameters:{look:{style:look}},bare:false},
    viewer:{canvas,scene:{camera,context:{_gl:{}},requestRender() {}}},
    holdPicture(item,options) {held.push(options);this.heldPicture={report:options.report};return true;},...more});
  return {globe,held,left,camera,hands};
}

test('a change of the look keeps the old picture until nothing is left out of the new one', () => {
  const m=map();m.globe.holdLook('classic');
  assert.equal(m.held.length,1);
  const {arrived,bounds}=m.held[0],atmosphere=m.globe.sceneAtmosphere;
  // The ground and the city are left out of the first pictures, and come back as their programs are linked.
  for(const count of [345,690,1031,1040]){m.left.count=count;assert.equal(arrived(),false);}
  assert.equal(arrived(),false,'one whole picture');
  atmosphere.bare=true;assert.equal(arrived(),false,'whole but for the sky');
  atmosphere.bare=false;assert.equal(arrived(),false);assert.equal(arrived(),true);
  assert.ok(bounds[1]<=4000,'a program that never comes does not hold it for ever');
});

test('a view that has gone elsewhere meanwhile is not covered by the picture of the old one', () => {
  const m=map({tracking:{}});m.globe.holdLook('classic');
  const {arrived}=m.held[0];let left=0;
  const next=()=>{m.left.count=left+=300;return arrived();}; // programs are still missing in every picture
  // An aircraft that is followed moves on, and turns; the monitoring view goes to another place.
  m.camera.positionWC={x:130,y:0,z:0};m.camera.directionWC={x:0,y:1,z:0};assert.equal(next(),false);
  m.camera.positionWC={x:20000,y:0,z:0};assert.equal(next(),true);
});

test('whoever moves the map sees it move: a hand, a key, a journey to another place', () => {
  const free=()=>{const m=map();m.globe.holdLook('classic');let left=0;return {...m,next:()=>{m.left.count=left+=300;return m.held[0].arrived();}};};
  for(const kind of ['pointerdown','wheel']){const m=free();assert.equal(m.next(),false);m.hands.get(kind)();assert.equal(m.next(),true,kind);}
  const turned=free();turned.camera.directionWC={x:Math.cos(.05),y:Math.sin(.05),z:0};assert.equal(turned.next(),true,'turned in place by a key');
  const nudged=free();nudged.camera.positionWC={x:3,y:0,z:0};assert.equal(nudged.next(),true,'moved by a key');
  const cut=free();cut.globe.watchNotice=true;assert.equal(cut.next(),true,'a place of the monitoring view');
  const flight=free();flight.globe.approach={};assert.equal(flight.next(),true,'an approach');
  const seat=free();seat.globe.cockpit={active:true};assert.equal(seat.next(),true,'the seat of an aircraft');
  // With a loading card of its own the picture belongs to the place as well, and only the programs count here.
  const both=free();both.globe.heldPicture={report:true};both.hands.get('wheel')();both.globe.approach={};assert.equal(both.next(),false);
});

// A page that can hold a picture, frame by frame.
function page() {
  const frames=new Set(),parts=[],cards=[];
  const part=()=>({style:{},setAttribute() {},getContext:()=>({drawImage() {}}),remove() {parts.splice(parts.indexOf(this),1);}});
  const plate=()=>({still:part});
  const globe=Object.assign(Object.create(LiveGlobe.prototype),{items:new Map(),destinationReport:state=>cards.push(state.phase),handheld:true,
    groundStands:()=>true,destinationSettled() {return this.settled;},settled:false,
    entityScene:{layers:{uam:{labels:plate()}}},flightLayer:{names:plate()},
    viewer:{canvas:{width:800,height:600,ownerDocument:{createElement:part}},container:{append:p=>parts.push(p)},
      scene:{render() {},requestRender() {},postRender:{addEventListener(f) {frames.add(f);return ()=>frames.delete(f);}}}}});
  return {globe,parts,cards,frame:()=>{for(const f of [...frames])f();},watchers:()=>frames.size};
}

function changePage() {
  const p=page(),m=map(),g=p.globe,live=new Map(),canvas=g.viewer.canvas;
  Object.assign(g,{C:m.globe.C,sceneAtmosphere:m.globe.sceneAtmosphere});
  Object.assign(g.viewer.scene,{camera:m.camera,context:{}});
  canvas.addEventListener=(type,fn,{capture})=>{assert.equal(capture,true);live.set([type,fn],fn);};
  canvas.removeEventListener=(type,fn,capture)=>{
    assert.equal(capture,true);
    for(const key of live.keys())if(key[0]===type&&key[1]===fn)live.delete(key);
  };
  return {...p,live,turn:()=>g.holdLook('classic'),touch:type=>{
    for(const [[kind],fn] of [...live])if(kind===type)fn();
  }};
}

test('no map input handlers survive a completed, abandoned or failed change of lighting', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const p=changePage();
  for(let i=0;i<20;i++){
    p.turn();assert.equal(p.live.size,2);
    if(i%2)p.globe.releasePicture(true);
    else {p.frame();p.frame();}
    assert.equal(p.watchers(),0);
    assert.equal(p.live.size,0,'no handlers left for a later gesture');
  }
  p.globe.holdPicture=()=>false;
  p.turn();assert.equal(p.live.size,0);
});

test('lighting changes share one input watch until the last concurrent hold is released', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const type of ['pointerdown','wheel']){
    const p=changePage();
    p.globe.sceneAtmosphere.bare=true;
    p.turn();p.touch(type);p.turn();
    p.frame();assert.equal(p.watchers(),1,'the previous gesture does not cancel a new hold');
    assert.equal(p.live.size,2);
    p.touch(type);p.frame();assert.equal(p.watchers(),0);assert.equal(p.live.size,0);
    p.turn();p.globe.holdPicture(null,{bounds:[100,900],report:false,watch:'watch-map'});
    assert.equal(p.live.size,2);
    t.mock.timers.tick(4100);assert.equal(p.watchers(),0);assert.equal(p.live.size,0);
  }
});

test('the covered watch map primes one visible ID without handling a click or blocking the render',async()=>{
  const {globe:g}=map({covers:1}),seen=[],viewer=g.viewer,controller=new AbortController();
  g.C.SceneTransforms={worldToWindowCoordinates:(_,point)=>point};
  g.watchActive=true;
  Object.assign(viewer.canvas,{clientWidth:800,clientHeight:600});
  Object.assign(viewer.scene,{context:{webgl2:true},pickAsync:async(at,w,h)=>seen.push([at.x,w,h])});
  g.entityScene={items:new Map([-1,10,12].map(x=>[x,{entity:{kind:'uam',source:'scenario'},position:{x,y:30}}]))};
  const run=g.prepareWatchPick(controller.signal);
  assert.equal(seen.length,0);
  await run;
  assert.deepEqual(seen,[[10,15,15]]);
  const cancelled=g.prepareWatchPick(controller.signal);
  controller.abort();
  await cancelled;
  g.covers=0;
  await g.prepareWatchPick();
  assert.equal(seen.length,1);
});

test('warm the actual map ID program before unveiling without another pick',()=>{
  const {globe:g}=map(),seen=[];
  g.watchActive=true;
  const shader={},derived=id=>({picking:{pickCommand:{shaderProgram:id}}});
  g.C.DrawCommand.prototype.aerodtParallelCompile.warm=(_,program,frame)=>{
    seen.push([program===shader,frame]);return seen.length===2;
  };
  g.viewer.scene.frameState={useLogDepth:true,frameNumber:9};
  const draw={derivedCommands:derived({})};
  draw.derivedCommands.logDepth={command:{derivedCommands:derived(shader)}};
  g.beadWarm={draw,until:2000};
  g.primeWatchBead(160);g.viewer.scene.frameState.frameNumber++;g.primeWatchBead(193);
  assert.deepEqual(seen,[[true,9],[true,10]]);
  assert.equal(g.beadWarm,null);
  g.beadWarm={signal:{aborted:true}};g.primeWatchBead(200);
  assert.equal(g.beadWarm,null);
  g.beadWarm={until:150};g.primeWatchBead(200);
  assert.equal(g.beadWarm,null);
  g.beadWarm={until:2000};g.tracking=true;g.primeWatchBead(200);
  assert.equal(g.beadWarm,null);
  assert.equal(seen.length,2);
});

test('returning to a region during monitoring reuses the draw and a new port can supersede it',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const p=page(),g=p.globe,views=[];
  g.viewer.scene.render=()=>assert.fail('extra render during a region change');
  g.viewer.camera={cancelFlight(){}};
  Object.assign(g,{C:{SceneMode:{MORPHING:0}},motion:{cancel(){},now:()=>100},watchActive:true,is2D:()=>false,placeOverview:()=>views.push('region'),
    clearPreload(){},stopTracking(){this.approach?.cancelStill?.();this.approach=null;}});
  g.reset();assert.ok(!g.heldPicture);
  p.frame();g.stepApproach(130);
  assert.deepEqual(views,['region']);
  g.endWatchView();g.reset();
  g.queueWatchView(()=>views.push('port'));
  p.frame();g.stepApproach(145);
  assert.deepEqual(views,['region','port']);
  g.endWatchView();assert.equal(p.watchers(),0);
});

test('switching ports during an aircraft handoff reuses a normal frame and commits just the last camera',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const p=page(),g=p.globe,seen=[];
  g.viewer.scene.render=()=>assert.fail('nested render');
  g.viewer.camera={cancelFlight(){}};
  Object.assign(g,{motion:{cancel(){},now:()=>100},clearPreload(){},stopTracking(){this.approach?.cancelStill?.();this.approach=null;}});
  g.queueWatchView(()=>seen.push(1));
  g.queueWatchView(()=>seen.push(2));
  assert.equal(p.watchers(),1);
  g.stepApproach(108);assert.deepEqual(seen,[]);
  p.frame();assert.deepEqual(seen,[]);
  g.stepApproach(142);assert.deepEqual(seen,[2]);
  assert.equal(g.heldPicture.watch,'watch-map');
  g.endWatchView();assert.equal(p.watchers(),0);
  g.queueWatchView(()=>seen.push(3));
  g.stepApproach(290);assert.deepEqual(seen,[2,3]);
  p.frame();assert.equal(p.watchers(),0);
  g.queueWatchView(()=>seen.push(4));
  g.endWatchView();p.frame();
  assert.equal(g.approach,null);
  assert.deepEqual(seen,[2,3]);
  assert.equal(p.watchers(),0);
});

test('a watch selection takes the next ordinary drawing and cancels obsolete captures',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const handheld of [false,true]){
    const p=page(),g=p.globe,plane={entity:{entity_id:'a'},loading:true};
    let extra=0;
    g.viewer.scene.render=()=>extra++;
    Object.assign(g,{handheld,selected:'a',is2D:()=>false,approach:{id:'a',startedAt:10}});
    g.items.set('a',plane);
    g.prepareWatchStill(plane);
    assert.equal(g.stepApproach(15),true);
    assert.equal(p.parts.length,0);
    g.endWatchView();p.frame();
    assert.equal(p.watchers(),0);
    g.prepareWatchStill(plane);
    p.frame();
    assert.equal(p.parts.length,3);
    assert.equal(extra,0);
    assert.equal(g.approach.cancelStill,null);
    g.endWatchView();assert.equal(p.watchers(),0);assert.equal(p.parts.length,0);
  }
});

test('a monitor pick waits for its model and surroundings, then dissolves and brings back the sound', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let now=100;
  t.mock.method(performance,'now',()=>now);
  for(const handheld of [false,true]){
    const p=page(),g=p.globe,focus=[];
    Object.assign(g,{handheld,settled:true,is2D:()=>false,vworld3d:{enabled:true,near:true,tileset:{show:true,tilesLoaded:false}}});
    g.viewer.canvas.animate=(keys,options)=>{focus.push({keys,options});};
    const plane={entity:{entity_id:'a'},loading:true};
    g.items.set('a',plane);
    assert.ok(g.holdWatchView(plane));
    now+=300;p.frame();assert.equal(g.viewSoundGain(now),0);
    assert.equal(p.watchers(),1);
    plane.loading=false;plane.model={ready:true};p.frame();
    assert.equal(focus.length,0,'the missing city keeps the old picture');
    g.vworld3d.tileset.tilesLoaded=true;
    now+=100;p.frame();assert.equal(p.watchers(),0);
    assert.deepEqual(p.cards,[],'a warm place has no flashing loading notice');
    assert.equal(focus.length,1);assert.match(focus[0].keys.at(-1).filter,/blur\(0px\)/);
    assert.equal(g.viewSoundGain(now),0);assert.equal(g.viewSoundGain(now+550),.5);assert.equal(g.viewSoundGain(now+1100),1);
    t.mock.timers.tick(1500);assert.equal(p.parts.length,0);
  }
});

test('a reduced-motion monitor still waits for its scene and softens sound, without a canvas animation', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const p=page(),g=p.globe;
  Object.assign(g,{settled:true,reducedMotion:true});
  g.viewer.canvas.animate=()=>assert.fail('no blur');
  g.holdWatchView();
  assert.equal(g.viewSoundGain(0),0);
  g.releasePicture();
  assert.equal(p.parts.length,0);assert.equal(p.watchers(),0);
  assert.ok(Math.abs(g.viewSoundGain(g.watchOpenedAt+550)-.5)<1e-12,'half gain at the midpoint of the fade');
});

test('a monitored view counts actual model and terrain checks and resets on a different destination',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const p=page(),g=p.globe;
  g.is2D=()=>false;g.groundStands=()=>false;
  const plane={entity:{entity_id:'a'},loading:true};
  g.items.set('a',plane);g.holdWatchView(plane);
  t.mock.timers.tick(1000);p.frame();
  assert.equal(g.watchProgress,null);
  plane.loading=false;plane.model={ready:true};p.frame();
  const partial=g.watchProgress;
  assert.ok(partial>0&&partial<1);
  g.groundStands=()=>true;p.frame();
  assert.ok(g.watchProgress>partial&&g.watchProgress<1);
  g.groundStands=()=>false;p.frame();
  assert.ok(g.watchProgress>partial);
  g.holdWatchView();
  assert.equal(g.watchProgress,null);
  g.takeOver();assert.equal(g.watchProgress,null);
});

test('a slow city can finish after the aircraft is usable without holding the camera or the clock',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let now=100;t.mock.method(performance,'now',()=>now);
  const p=page(),g=p.globe,plane={entity:{entity_id:'a'},model:{ready:true},modelPartsPending:true};
  Object.assign(g,{is2D:()=>false,groundStands:()=>false,groundDrawn:()=>true,selected:'a'});
  const city=g.buildingStreamingDiagnostics={loaded:267};
  g.items.set('a',plane);
  const pick=()=>{
    g.holdWatchView(plane);now+=900;t.mock.timers.tick(900);p.frame();
    assert.equal(g.watchTiles,0,'a new selection never starts with the previous city count');
    assert.ok(g.watchProgress>0&&g.watchProgress<1,'file available, no stable terrain yet');
    plane.modelPartsPending=false;now+=1300;p.frame();
    assert.equal(g.heldPicture,null);assert.equal(p.watchers(),0);
    assert.equal(g.watchPreparation,'watch-surroundings');
  };
  pick();
  g.groundStands=()=>true;g.vworld3d={enabled:true,near:true,tileset:{show:true,tilesLoaded:false}};
  city.loaded+=16;
  now+=300;g.updateWatchDetail();assert.equal(g.watchPreparation,'watch-surroundings');
  assert.equal(g.watchTiles,16);
  city.loaded+=3;
  now+=180;g.updateWatchDetail();assert.equal(g.watchTiles,16,'do not change the clock on every frame');
  now+=500;g.updateWatchDetail();assert.equal(g.watchTiles,19);
  g.vworld3d.tileset.tilesLoaded=true;
  now+=300;g.updateWatchDetail();assert.equal(g.watchPreparation,'');
  assert.equal(g.watchTiles,0);
  g.groundStands=()=>false;
  pick();g.takeOver();assert.equal(g.watchPreparation,'');
  pick();now+=11000;g.updateWatchDetail();assert.equal(g.watchPreparation,'');
  pick();g.endWatchView();assert.equal(g.watchPreparation,'');
});

test('a cut over a city that comes in without end opens once the ground and the blocks near by are there', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let now=100;t.mock.method(performance,'now',()=>now);
  const p=page(),g=p.globe,far={_contentState:1,_distanceToCamera:5000},near={_contentState:0,_distanceToCamera:300},plane={entity:{entity_id:'a'},model:{ready:true}};
  Object.assign(g,{is2D:()=>false,settled:false,groundStands:()=>true,
    vworld3d:{enabled:true,near:true,tileset:{show:true,tilesLoaded:false,_requestedTiles:[near,far],_requestedTilesInFlight:[],_processingQueue:[]}}});
  g.items.set('a',plane);g.holdWatchView(plane);
  for(let k=0;k<6;k+=1){now+=100;p.frame();}
  assert.ok(g.heldPicture,'a block near by is still to come');
  near._contentState=3;
  for(let k=0;k<3;k+=1){now+=33;p.frame();}
  assert.ok(g.heldPicture,'it may name others');
  now+=33;p.frame();assert.equal(g.heldPicture,null,'those far off may follow');
});

test('a still is a cover but only an opening page can take the large tile budget', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const p=page(),g=p.globe;g.is2D=()=>false;
  const slices=[],bulk=[];g.tileBudget={allow:ms=>slices.push(ms)};
  g.vertiports={cover:on=>bulk.push(on)};
  g.holdWatchView({entity:{entity_id:'a'}});assert.equal(g.covers,1);assert.equal(g.viewer.scene.aerodtCovered,true);
  assert.deepEqual(slices,[undefined],'keep the map responsive to a second press');
  g.coverMap(1);assert.ok(slices.at(-1)>0,'an opening page');
  g.coverMap(-1);assert.equal(slices.at(-1),undefined,'still waiting for the destination');
  assert.deepEqual(bulk,[false,true,false],'only the opening page may stage whole groups of decks');
  g.holdWatchView();assert.equal(g.covers,1,'the next pick stays under the same still');
  g.takeOver();assert.equal(g.covers,0);assert.equal(g.viewer.scene.aerodtCovered,false);
  assert.deepEqual(bulk,[false,true,false,false]);
  g.holdWatchView();t.mock.timers.tick(4500);assert.equal(g.covers,0,'its bound gives it back as well');
  g.holdPicture(null,{bounds:[0,4000],report:false,arrived:()=>false});assert.equal(g.covers,0,'a change of the look is no such cover');
});

test('a second watch pick replaces the first wait, a hand takes over and a lost renderer cannot strand a cover', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const p=page(),g=p.globe;
  g.is2D=()=>false;
  g.holdWatchView({entity:{entity_id:'a'}});
  const first=g.heldPicture.still;
  t.mock.timers.tick(600);g.holdWatchView();
  assert.equal(g.heldPicture.still,first);assert.equal(p.watchers(),1);
  assert.equal(g.heldPicture.reasons.length,1);
  t.mock.timers.tick(400);assert.deepEqual(p.cards,[]);
  assert.equal(g.watchPreparation,'');
  t.mock.timers.tick(400);assert.deepEqual(p.cards,['watch-map']);
  assert.equal(g.watchPreparation,'watch-map');
  g.takeOver();assert.equal(g.heldPicture,null);
  assert.equal(g.watchPreparation,'');
  assert.equal(p.watchers(),0);assert.deepEqual(p.cards,['watch-map','ready']);
  g.holdWatchView();assert.equal(p.parts.length,3,'one still plus its two sets of names');
  t.mock.timers.tick(4500);assert.equal(p.watchers(),0);
  t.mock.timers.tick(750);assert.equal(p.parts.length,0);
  g.holdWatchView();g.endWatchView();assert.equal(p.parts.length,0);assert.equal(g.viewSoundGain(0),1);
});

test('a picture held for the look and one held for a place are one picture, which waits for both', () => {
  for(const order of ['look first','place first']){
    const p=page(),look={met:false},holdLook=()=>p.globe.holdPicture(null,{bounds:[0,4000],report:false,arrived:()=>look.met});
    const holdPlace=()=>p.globe.holdPicture({entity:{entity_id:'a'}},{bounds:[0,4000]});
    if(order==='look first')holdLook();else holdPlace();
    const [still]=p.parts;assert.equal(p.parts.length,3,'the picture, the names of the day and the name of a planned flight');
    if(order==='look first')holdPlace();else holdLook();
    assert.equal(p.parts[0],still,'not one of a map without its programs');assert.equal(p.parts.length,3);assert.equal(p.watchers(),1);
    assert.deepEqual(p.cards,['watch-aircraft'],'the card of the place stays: '+order);
    look.met=true;p.frame();assert.ok(p.globe.heldPicture);
    look.met=false;p.globe.settled=true;p.frame();assert.ok(p.globe.heldPicture);
    look.met=true;p.frame();assert.equal(p.globe.heldPicture,null);assert.equal(p.watchers(),0);
    assert.deepEqual(p.cards,['watch-aircraft','ready']);
  }
});

test('a loading card is taken down while the picture of a look is up, and two looks in a row keep the first picture', () => {
  const p=page(),met=[false,false];
  p.globe.holdPicture(null,{bounds:[0,4000],report:false,arrived:()=>met[0]});
  p.globe.reportDestination({phase:'ready'});assert.deepEqual(p.cards,['ready'],'somebody else\u2019s card');
  const [still]=p.parts;p.globe.holdPicture(null,{bounds:[0,4000],report:false,arrived:()=>met[1]});
  assert.equal(p.parts[0],still);met[0]=true;p.frame();assert.ok(p.globe.heldPicture);
  met[1]=true;p.frame();assert.equal(p.globe.heldPicture,null);
  // Two places in a row are two pictures, as before.
  p.globe.holdPicture({entity:{entity_id:'a'}});const first=p.parts.at(-3);p.globe.holdPicture({entity:{entity_id:'b'}});
  assert.ok(!p.parts.includes(first));p.globe.releasePicture(true);
});

test('the way back to a region is a cut under the picture that was there, which stays until there is ground', t => {
  let now=5000,ground=0,views=0;
  t.mock.method(performance,'now',()=>now);
  const p=page(),{scene,camera}=Object.assign(p.globe.viewer,{camera:{setView() {views++;},cancelFlight() {}}});
  Object.assign(p.globe,{C:{SceneMode:{MORPHING:0}},motion:{cancel() {}},stopTracking() {},is2D:()=>false,overviewPose:()=>({}),standingPose:()=>({}),
    groundStands:()=>ground>1,settled:true});
  Object.defineProperty(scene,'globe',{value:{get _surface() {return {_tilesToRender:ground?[{}]:[],_tileLoadQueueHigh:ground>0?[]:[{}]};}}});
  p.globe.reset();
  assert.equal(views,1,'no flight');assert.ok(p.globe.heldPicture&&camera);
  now+=5000;p.frame();assert.ok(p.globe.heldPicture,'no Earth yet: the picture stays');
  ground=1;p.frame();assert.equal(p.globe.heldPicture,null,'after that long, ground that is drawn is enough');
  // A hand on the map does not wait for the rest, only for ground.
  now+=1000;ground=0;p.globe.reset();p.globe.takeOver();assert.ok(p.globe.heldPicture);
  ground=1;p.globe.takeOver();assert.equal(p.globe.heldPicture,null);
  // A dark map with its lamps on the way has as long again.
  p.globe.sceneAtmosphere={streets:{arriving:true}};p.globe.reset();
  now+=4000;p.frame();assert.ok(p.globe.heldPicture,'land without its lamps is not the night');
  p.globe.sceneAtmosphere.streets.arriving=false;p.frame();assert.equal(p.globe.heldPicture,null);
  p.globe.sceneAtmosphere.streets.arriving=true;p.globe.reset();now+=6100;p.frame();assert.equal(p.globe.heldPicture,null,'they do not hold it for ever');
  p.globe.reset(true);assert.equal(p.globe.heldPicture,null,'under a cover nothing is held');
});

test('under a cover a look is there at once, and goes over by itself only where somebody sees it', () => {
  for(const covers of [0,1]){
    const m=map({covers}),given=[];
    m.globe.viewer.scene.requestRender=()=>{};
    Object.defineProperty(m.globe,'detailRow',{value:{lean:false}});
    m.globe.world={setDetail() {},setLook:(look,tier,options)=>{given.push(options.cut);return {};}};
    m.globe.setSceneLook({style:'realistic',time:'night'},'medium');
    assert.deepEqual(given,[covers>0]);
  }
});

test('nothing is held where nothing changes, or where a cover stands over the map already', () => {
  for(const [given,next] of [[{},'realistic'],[{look:'classic'},'classic'],[{},'space'],[{look:'classic',space:true},'realistic'],
    [{covers:1},'classic'],[{resting:true},'classic'],
    [{cockpit:{active:true}},'classic'],[{entityScene:{manualDisplay:true}},'classic'],[{flightLayer:{sample:{manual:true}}},'classic']]){
    const m=map(given);m.globe.holdLook(next);assert.equal(m.held.length,0,JSON.stringify([given,next]));
  }
  const first=map();first.globe.sceneAtmosphere.parameters=null;first.globe.holdLook('classic');
  assert.equal(first.held.length,0,'the first look of the session');
});

test('the picture is taken before the look is changed', () => {
  const m=map(),order=[];
  m.globe.holdPicture=()=>{order.push('held');return true;};
  m.globe.world=new WorldLayers(m.globe.C,m.globe.viewer,{role:'window',...mapWorld(m.globe),parts:{survey:class{}}});
  m.globe.world.air={apply:look=>{order.push(look.style);return {look};}};
  m.globe.setSceneLook({style:'classic'},'medium');
  assert.deepEqual(order,['held','classic']);
  order.length=0;m.globe.setSceneLook({style:'space'},'medium');
  assert.deepEqual(order,['classic'],'the satellite view has a cover of its own');
});
