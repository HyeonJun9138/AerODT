import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {KEPT_GROUND,KeptGround,TerrainDetail} from '../../../visualization/web/terrain_detail.js';

test('a long load queue raises the allowed error half a step at a time, never past the maximum',()=>{
 const detail=new TerrainDetail();
 assert.equal(detail.observe(300,1000,0),2,'not before the backlog has lasted');
 assert.equal(detail.observe(300,1000,500),2);
 assert.equal(detail.observe(300,1000,600),2.5,'one notch, uniformly, once the queue has stayed long');
 assert.equal(detail.observe(300,1000,700),2.5,'the next notch waits for the queue to stay long again');
 assert.equal(detail.observe(300,1000,1200),3);
 let value=3;for(let t=1300;t<20000;t+=100)value=detail.observe(500,1000,t);
 assert.equal(value,6,'bounded');
});

test('a drained queue brings detail back half a step at a time, slower than it went',()=>{
 const detail=new TerrainDetail();
 detail.observe(300,1000,0);detail.observe(300,1000,600);detail.observe(300,1000,1200);
 assert.equal(detail.value,3);
 assert.equal(detail.observe(0,1000,1300),3,'not at once');
 assert.equal(detail.observe(0,1000,3300),2.5,'after the queue has stayed drained');
 assert.equal(detail.observe(0,1000,5300),2);
 assert.equal(detail.observe(0,1000,9000),2,'never below the base');
});

test('a view at rest has all of its detail back in about a second, in steps nobody sees',()=>{
 for(const [onTime,within] of [[true,1300],[false,3100]]){
  const detail=new TerrainDetail();
  for(let t=0;t<=20000;t+=200)detail.observe(300,1000,t,{resting:true,onTime});
  assert.equal(detail.value,6);
  // Drained: from here on the page looks five times a second, as it does (globe.js frame).
  let before=6,back=null;
  for(let t=20200;back===null&&t<40000;t+=200){
   const value=detail.observe(0,1000,t,{resting:true,onTime});
   assert.ok(value<=before&&before-value<2.2,`${before} to ${value} at ${t}`);
   if(value===2)back=t-20200;
   before=value;
  }
  assert.ok(back<=within,`back after ${back} ms`);
 }
});

test('the tiles the way back asks for do not send a view at rest off again, and a view that moves starts over',()=>{
 const detail=new TerrainDetail();
 for(let t=0;t<=3000;t+=200)detail.observe(300,1000,t,{resting:true,onTime:true});
 assert.ok(detail.value>=4);
 let t=3200;
 for(;detail.value>2;t+=200)detail.observe(t<4000?0:260,1000,t,{resting:true,onTime:true});
 // A slow line: the queue is long for as long as it takes, and the ground keeps getting sharper.
 for(const end=t+15000;t<end;t+=200)assert.equal(detail.observe(260,1000,t,{resting:true,onTime:true}),2);
 // The view moves on: the same queue is a backlog again after the usual time, not at once.
 assert.equal(detail.observe(260,1000,t),2);
 assert.equal(detail.observe(260,1000,t+400),2);
 assert.equal(detail.observe(260,1000,t+600),2.5);
 // While it moves, detail returns as slowly as ever.
 assert.equal(detail.observe(0,1000,t+700),2.5);
 assert.equal(detail.observe(0,1000,t+2600),2.5);
 assert.equal(detail.observe(0,1000,t+2700),2);
});

test('a queue that hovers between the thresholds changes nothing and resets both timers',()=>{
 const detail=new TerrainDetail();
 detail.observe(300,1000,0);
 assert.equal(detail.observe(40,1000,500),2,'in between: neither congested nor drained');
 assert.equal(detail.observe(300,1000,700),2,'the congestion clock restarted');
 assert.equal(detail.observe(300,1000,1300),2.5);
});

test('a high view starts from a coarser floor and the floor releases with descent',()=>{
 assert.equal(TerrainDetail.floor(1000),2);
 assert.equal(TerrainDetail.floor(6500),2.5);
 assert.equal(TerrainDetail.floor(10000),3);
 assert.equal(TerrainDetail.floor(50000),3,'no coarser than one level from altitude alone');
 const detail=new TerrainDetail();
 assert.equal(detail.observe(0,12000,0),3,'the floor applies at once when climbing');
 assert.equal(detail.observe(0,1000,100),3,'descending does not sharpen at once');
 assert.equal(detail.observe(0,1000,2100),2.5,'it returns at the usual pace');
});

test('landing reset restores full city detail without carrying a distant backlog',()=>{
 const detail=new TerrainDetail();
 detail.observe(300,12000,0);detail.observe(300,12000,600);
 assert.ok(detail.value>2);
 assert.equal(detail.reset(),2);
 assert.equal(detail.observe(0,1000,700),2);
});

test('where a flight has landed the last levels come within a second, with no jump and no wait for a wheel',()=>{
 const detail=new TerrainDetail();
 for(let t=0;t<=1600;t+=40)detail.flight(true,false,t);
 // What the flight moved last still counts as movement for 0.3 s (render_budget.js), and the first picture after it
 // may still differ from the one before.
 let before=1,done=null;
 for(let t=1640;t<=3000;t+=40){
  detail.flight(false,t>1640,t);
  const weight=detail.navigationWeight(t<1940,t);
  if(t===1640)assert.equal(weight,1,'the first picture is as coarse as the flight');
  assert.ok(weight<=before&&before-weight<.07,`${before} to ${weight} at ${t}`);
  before=weight;if(weight===0)done??=t;
 }
 assert.ok(done-1640<=1000,`all of it after ${done-1640} ms`);
});

test('a hand on the view has its pause again after a flight, also one that broke the flight off',()=>{
 for(const pause of [2000,0]){
  const detail=new TerrainDetail();
  detail.flight(true,false,0);detail.flight(false,false,40);detail.navigationWeight(true,40);
  let t=40;for(;t<40+pause;t+=40){detail.flight(false,true,t);detail.navigationWeight(t<300,t);}
  // A turn of the wheel, and the time until the next one.
  for(const end=t+200;t<end;t+=40){detail.flight(false,false,t);assert.equal(detail.navigationWeight(true,t),1);}
  for(const end=t+280;t<end;t+=40){detail.flight(false,true,t);assert.equal(detail.navigationWeight(true,t),1);}
  detail.flight(false,true,t+100);assert.equal(detail.navigationWeight(false,t+100),1,'through the pause');
  detail.flight(false,true,t+600);const middle=detail.navigationWeight(false,t+600);assert.ok(middle>0&&middle<1);
 }
 const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
 const told=globe.indexOf('this.detail?.flight?.(flying,this.eyeRest?.still===true,now);'),asked=globe.indexOf('this.detail.navigationWeight(moving,now)');
 assert.ok(told>0&&told<asked&&told>globe.indexOf('this.eyeRest?.observe(v.camera,now)'),'told in the same picture, before it is asked');
});

test('photo terrain refines progressively through a pause and resumes immediately on another drag',()=>{
 const detail=new TerrainDetail();
 assert.equal(detail.navigationWeight(false,0),0);
 assert.equal(detail.navigationWeight(true,100),1);
 assert.equal(detail.navigationWeight(false,116),1,'ignore the first quiet frame');
 const middle=detail.navigationWeight(false,700);
 assert.ok(middle>0&&middle<1,'the full-detail view is not requested in one step');
 assert.equal(detail.navigationWeight(true,740),1);
 assert.equal(detail.navigationWeight(false,2000),0);
 detail.navigationWeight(true,2100);detail.reset();
 assert.equal(detail.navigationWeight(false,2116),0,'a new entry owns its initial detail');
});

// The engine's surface as far as the rule asks for it: pieces with a level, a distance and what is loaded below them.
function surfaceRig(){
 const provider={canRefine:tile=>tile.available!==false,getLevelMaximumGeometricError:level=>77067.34/2**level};
 const scene={globe:{_surface:{tileProvider:provider,_lastSelectionFrameNumber:9}},camera:{frustum:{sseDenominator:1.1547}},
  fog:{enabled:true,density:0,screenSpaceErrorFactor:4},drawingBufferHeight:1219,pixelRatio:1};
 const child=state=>({state});
 const tile=(level,distance,{loaded=[2,2,2,2],drawn=0,frame=9,available=true}={})=>({level,_distance:distance,available,_lastSelectionResult:drawn,_lastSelectionResultFrame:frame,
  _southwestChild:child(loaded[0]),_southeastChild:child(loaded[1]),_northwestChild:child(loaded[2]),_northeastChild:child(loaded[3])});
 const error=(level,distance)=>provider.getLevelMaximumGeometricError(level)*1219/(distance*1.1547);
 return {scene,provider,tile,error,kept:new KeptGround(scene)};
}

test('a view that begins to move keeps the ground it has, and asks for new ground only coarsely',()=>{
 const {provider,tile,error,kept}=surfaceRig(),far=7500,level=12,own=error(level,far);
 assert.ok(own>2&&own<3.5,`a piece on the horizon a view at rest refines: ${own.toFixed(2)} pixels`);
 assert.equal(kept.update(0,{error:0,rest:2}),false,'at rest the engine is left alone');
 assert.equal(provider.canRefine(tile(level,far,{loaded:[2,2,0,2]})),true);
 assert.equal(kept.update(33,{error:3.5,rest:2,haze:12,moving:true}),true);
 assert.equal(provider.canRefine(tile(level,far)),true,'all four parts are there');
 assert.equal(provider.canRefine(tile(level,far,{loaded:[2,1,2,2]})),false,'one of them would have to be fetched');
 assert.equal(provider.canRefine(tile(level,far,{loaded:[2,1,2,2],drawn:3})),true,'but it was drawn as its parts a picture ago');
 assert.equal(provider.canRefine(tile(level,far,{loaded:[2,1,2,2],drawn:3,frame:4})),false,'some time ago does not count');
 assert.equal(provider.canRefine(tile(level,far/2,{loaded:[2,0,0,0]})),true,'what a view that moves needs is fetched as before');
 assert.equal(provider.canRefine(tile(level,far/2,{available:false})),false,'and the provider still has the first word');
 assert.equal(kept.update(66,{error:2,rest:2,moving:false}),false,'at rest again');
 assert.equal(provider.canRefine(tile(level,far,{loaded:[2,0,2,2]})),true);
});

test('where pictures come late the near ground gives up first, the horizon after it, and both are tried again later',()=>{
 const {provider,tile,error,kept}=surfaceRig(),near=()=>tile(14,1900),far=()=>tile(12,7500);
 for(const [level,distance] of [[14,1900],[12,7500]])assert.ok(error(level,distance)>2&&error(level,distance)<3.5);
 let now=0;const run=(ms,given)=>{let on=null;for(const end=now+ms;now<end;now+=33)on=kept.update(now,{error:3.5,rest:2,...given});return on;};
 assert.equal(run(3000,{moving:true}),true,'pictures that come in time change nothing');
 assert.equal(run(500,{moving:true,late:true}),true);assert.equal(kept.level,2,'nor does a short stumble');
 run(400,{moving:true,late:true});assert.equal(kept.level,1);
 assert.equal(provider.canRefine(near()),false,'the near ground is as coarse as it used to be');
 assert.equal(provider.canRefine(far()),true,'the horizon stays');
 assert.equal(run(900,{moving:true,late:true}),false);assert.equal(kept.level,0,'then everything is as it used to be');
 run(KEPT_GROUND.againMs-3000,{moving:true});run(1000,{moving:false,error:2});assert.equal(kept.level,0,'never in the midst of a movement, and not before its time');
 run(3000,{moving:false,error:2});assert.equal(kept.level,2,'tried again while the view rests');
 run(1800,{moving:true,late:true});assert.equal(kept.level,0);run(KEPT_GROUND.againMs+5000,{moving:false,error:2});
 assert.equal(kept.level,0,'the next time it waits twice as long');run(KEPT_GROUND.againMs,{moving:false,error:2});assert.equal(kept.level,2);
 // Once it has held through a good while of movement, the next stumble is the first one again.
 assert.ok(kept.waitMs>KEPT_GROUND.againMs);run(KEPT_GROUND.provenMs+100,{moving:true});assert.equal(kept.waitMs,KEPT_GROUND.againMs);
});

test('pictures that come late because a place is arriving do not cost a view that moves its ground',()=>{
 const {kept}=surfaceRig();let now=0;const run=(ms,given)=>{for(const end=now+ms;now<end;now+=33)kept.update(now,{error:3.5,rest:2,...given});};
 run(9000,{moving:true,late:true,arriving:true});assert.equal(kept.level,2,'the city of another place is being built');
 run(1500,{moving:true,late:true});assert.equal(kept.level,2,'and what came last is still being made ready');
 run(1400,{moving:true,late:true});assert.equal(kept.level,1,'after that a late picture counts');
 const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
 assert.match(globe,/arriving:loading>=LOADING_TILES/,'by the same count as the size of the picture (display_resolution.js)');
});

test('an engine that chooses its ground another way keeps the plain rule, and the map uses the rule for the hand alone',()=>{
 const other=new KeptGround({globe:{_surface:{tileProvider:{}}}});
 assert.equal(other.update(0,{error:3.5,rest:2,moving:true}),false);
 assert.equal(new KeptGround({globe:{}}).update(0,{error:3.5,rest:2,moving:true}),false);
 const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
 assert.match(globe,/this\.keptGround=this\.handheld\?null:new KeptGround\(v\.scene\)/,'a phone draws less while it moves, as before');
 assert.match(globe,/update\(now,\{error:flying\?0:motionFloor,rest,haze:hazeOver,moving,/,'a flight fetches as it goes');
 assert.match(globe,/maximumScreenSpaceError=Math\.max\(rest,kept\?0:motionFloor,handFloor\)/);
 assert.match(globe,/if\(kept\)hazeOver=0;/);assert.match(globe,/this\.world\?\.haze\(environment,height,hazeOver\)/);
});

test('under the still of a cut the ground is given the detail of a view at rest at once',()=>{
  const detail=new TerrainDetail();
  assert.equal(detail.navigationWeight(true,1000),1);assert.ok(detail.navigationWeight(false,1500)>.5);
  detail.stand();assert.equal(detail.navigationWeight(false,1533),0);
});
