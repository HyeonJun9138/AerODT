import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TerrainDetail} from '../../../visualization/web/terrain_detail.js';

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
