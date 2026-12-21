import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FrameCapture,FRAME_COLUMNS,MESSAGE_COLUMNS} from '../../../../digital_twin/visualization/web/frame_capture.js';
import {FrameClock} from '../../../../digital_twin/visualization/web/frame_clock.js';
import {DisplaySamples} from '../../../../digital_twin/visualization/web/display_samples.js';

class Event {
  constructor(){this.listeners=[];}
  addEventListener(listener){this.listeners.push(listener);return ()=>{this.listeners=this.listeners.filter(l=>l!==listener);};}
  raise(...args){for(const listener of [...this.listeners])listener(...args);}
}
function harness(){
  const clock={now:0,stamp:undefined},saved=[];let begun=0;
  const initializeFrame=function(){begun++;};
  const scene={initializeFrame,preRender:new Event(),postRender:new Event()};
  const samples=new DisplaySamples(),position={x:0,y:0,z:0};
  const globe={viewer:{scene},entityScene:{samples},frameClock:new FrameClock({stamp:()=>clock.stamp}),
    items:new Map([['scenario:U1',{position}]]),selected:'scenario:U1',tracking:true,flightAnchor:null};
  const capture=new FrameCapture(globe,{now:()=>clock.now,stamp:()=>clock.stamp,save:(text,name)=>saved.push({record:JSON.parse(text),name}),
    clock:()=>new Date(Date.UTC(2026,10,23,12,0,0))});
  // One frame as Cesium runs it: initializeFrame (the map reads its frame clock there), preRender, postRender.
  const frame=(vsync,{pre=5,post=12}={})=>{
    clock.stamp=vsync;clock.now=vsync+.4;scene.initializeFrame();globe.frameClock.read(clock.now);
    clock.now=vsync+pre;scene.preRender.raise(scene);position.x+=1.5;
    clock.now=vsync+post;scene.postRender.raise(scene);
  };
  return {clock,saved,scene,samples,globe,capture,frame,initializeFrame,begun:()=>begun};
}

test('a capture records each frame and message for its stretch, saves one file and puts every hook back',async()=>{
  const h=harness();
  for(let k=0;k<4;k++)h.samples.replace({sequence:k+1,state_time:k,clock_rate:8,entities:[{entity_id:'scenario:U1',kind:'uam',source:'scenario',position_ecef_m:[k,0,0]}]},k*125);
  h.clock.now=1000;const done=h.capture.start(1);
  assert.equal(await h.capture.start(1),null,'one capture at a time');
  for(let k=0;k<40;k++){
    h.frame(1000+k*31.25,{pre:k%2?7.5:3});
    if(k%4===0)h.samples.replace({sequence:10+k,state_time:4+k/4,clock_rate:8,entities:[{entity_id:'scenario:U1',kind:'uam',source:'scenario',position_ecef_m:[4+k/4,0,0]}]},h.clock.now);
  }
  const record=await done;
  assert.equal(h.saved.length,1);assert.deepEqual(h.saved[0].record,record);
  assert.match(h.saved[0].name,/^aerodt-frames-2026-11-23T12-00-00-000Z\.json$/);
  assert.deepEqual(record.frame_columns,FRAME_COLUMNS);assert.deepEqual(record.message_columns,MESSAGE_COLUMNS);
  const col=name=>FRAME_COLUMNS.indexOf(name);
  const frames=record.frames;
  assert.ok(frames.length>=30 && frames.length<=33,`one second of 32 Hz frames (${frames.length})`);
  frames.forEach((row,i)=>{
    const vsync=1000+i*31.25;
    assert.equal(row[col('begin_stamp')],vsync);assert.equal(row[col('begin_ms')],vsync+.4);
    assert.equal(row[col('pre_ms')],vsync+(i%2?7.5:3));assert.equal(row[col('post_ms')],vsync+12);
    assert.equal(row[col('shown_ms')],vsync,'the time the frame showed');
    assert.equal(row[col('followed')],'scenario:U1');
    assert.equal(row[col('step_m')],i?1.5:null,'the followed aircraft moved 1.5 m between frames');
  });
  assert.ok(frames.every(row=>row[col('clock_rate')]===8 && Number.isFinite(row[col('newest_s')])),'the display clock is in every frame');
  assert.ok(record.messages.length>=7 && record.messages.every(m=>m[MESSAGE_COLUMNS.indexOf('accepted')]===true));
  // Every hook is back where it was: the map's own frame start, its render events and the samples' own replace.
  assert.equal(h.scene.initializeFrame,h.initializeFrame);
  assert.equal(h.scene.preRender.listeners.length,0);assert.equal(h.scene.postRender.listeners.length,0);
  assert.equal(Object.hasOwn(h.samples,'replace'),false);
  const before=h.saved.length;h.frame(5000);assert.equal(h.saved.length,before,'nothing is recorded after it stopped');
  assert.equal(h.begun(),41,'the map\'s own initializeFrame ran on every frame');
});

test('a second press saves what has been recorded so far',async()=>{
  const h=harness();const done=h.capture.start(60);
  for(let k=0;k<5;k++)h.frame(1000+k*16.7);
  const record=h.capture.stop();
  assert.equal((await done),record);assert.equal(record.frames.length,5);assert.equal(h.saved.length,1);
  assert.equal(h.capture.stop(),null);assert.equal(h.saved.length,1);
});

test('the page creates a capture only when opened with ?diagnostics, and loads it only then',async()=>{
  const app=await readFile(new URL('../../../../user_application/web/app.js',import.meta.url),'utf8');
  assert.doesNotMatch(app,/^import[^\n]*frame_capture/m,'no import for everyone');
  const block=app.slice(app.indexOf("if(new URLSearchParams(location.search).has('diagnostics')){\n    globalThis.aerodtDiagnostics"));
  const end=block.indexOf('\n  globe.viewer.scene.renderError');
  assert.ok(end>0);
  assert.match(block.slice(0,end),/void import\('\/visualization\/frame_capture\.js'\)\.then\(\(\{FrameCapture\}\)=>\{/);
  assert.match(block.slice(0,end),/globalThis\.aerodtDiagnostics\.frames=new FrameCapture\(globe\)/);
});
