import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FrameClock,FRAME_STAMP_MS,PERIOD_FIRST,PERIOD_GAPS,PERIOD_LONGEST_MS} from '../../../visualization/web/frame_clock.js';

// A clock whose browser stamp the test sets, the way document.timeline.currentTime reads in a frame.
const clockWith=()=>{const box={stamp:undefined};return {box,clock:new FrameClock({stamp:()=>box.stamp})};};

test('the frame stamp is taken while it is a sane one: a number, recent, not ahead of the reading',()=>{
  const {box,clock}=clockWith();
  box.stamp=1000;assert.equal(clock.read(1004.5),1000,'the stamp of the frame, not the moment of reading');
  box.stamp=1031.25;assert.equal(clock.read(1040),1031.25);
  box.stamp=1062.5;assert.equal(clock.read(1062.5),1062.5,'a stamp equal to the reading');
  box.stamp=1094.2;assert.equal(clock.read(1093.5),1094.2,'up to 1 ms of rounding between the two clocks is accepted');
  box.stamp=1100;assert.equal(clock.read(1100+FRAME_STAMP_MS-.01),1100,'a stamp just inside the quarter second');
});

test('outside the window, or without a usable stamp, the moment of reading is the time',()=>{
  const {box,clock}=clockWith();
  box.stamp=1000;assert.equal(clock.read(1000+FRAME_STAMP_MS),1000+FRAME_STAMP_MS,'a stamp a quarter second old is a stale one');
  box.stamp=2000;assert.equal(clock.read(1500),1500,'a stamp ahead of the reading is not taken');
  for(const stamp of [undefined,null,NaN,Infinity,-Infinity,'1600',{value:1600}]){
    box.stamp=stamp;const raw=1600+clock.time;assert.equal(clock.read(raw),raw,String(stamp));
  }
  assert.equal(new FrameClock({stamp:()=>undefined}).read(42),42,'no document timeline at all');
});

test('the time never runs back and never leads the reading by more than the 1 ms slack',()=>{
  const {box,clock}=clockWith();let last=-Infinity,seed=7;
  const random=()=>((seed=(seed*1664525+1013904223)>>>0)/2**32);
  for(let k=0,raw=500;k<4000;k++){
    raw+=random()*40;
    const r=random();
    // a frame stamp a little before the reading, a stale one, one rounded a hair ahead, garbage, or none
    box.stamp=r<.6?raw-random()*30:r<.7?raw-300-random()*500:r<.8?raw+random()*1.5:r<.9?NaN:undefined;
    const t=clock.read(raw);
    assert.ok(t>=last,`monotonic at ${k}`);
    assert.ok(t<=raw+1,`never more than 1 ms ahead of the reading at ${k}`);
    last=t;
  }
  // A stamp older than one already handed out does not move the time back.
  const fresh=clockWith();
  fresh.box.stamp=100;assert.equal(fresh.clock.read(104),100);fresh.box.stamp=60;assert.equal(fresh.clock.read(120),100);
});

test('a vsync-aligned stamp gives whole display periods where the reading alternates 27 and 36 ms',()=>{
  const {box,clock}=clockWith();const times=[];
  for(let k=0;k<64;k++){const vsync=1000+k*31.25;box.stamp=vsync;times.push(clock.read(vsync+(k%2?9:0)+.5));}
  const steps=times.slice(1).map((t,i)=>t-times[i]);
  assert.ok(steps.every(step=>Math.abs(step-31.25)<1e-9),'one display period per frame');
});

// Frames on a display refreshing every `period` ms; `refreshes(k)` is how many refreshes frame k took.
const paced=(clock,box,period,count,refreshes=()=>1,start=1000)=>{
  let vsync=start;
  for(let k=0;k<count;k++){vsync+=refreshes(k)*period;box.stamp=vsync;clock.read(vsync+3+(k%2?6:0));}
  return vsync;
};

test('the display period is read from the frame stamps once enough frames were seen',()=>{
  for(const period of [1000/60,31.25,1000/144]){
    const {box,clock}=clockWith();
    paced(clock,box,period,PERIOD_FIRST-1);
    assert.equal(clock.periodMs,undefined,'nothing is said before PERIOD_FIRST gaps');
    paced(clock,box,period,40,undefined,box.stamp);
    assert.ok(Math.abs(clock.periodMs-period)<1e-9,`${period} ms`);
  }
});

test('a burst of uncapped startup callbacks does not lock the motion budget to a sub-millisecond period',()=>{
  for(const period of [1000/240,1000/60,31.25]){
    const {box,clock}=clockWith();
    paced(clock,box,.1,200);
    assert.equal(clock.periodMs,undefined);
    // The first loaded but idle window may still draw at 1 ms. Once a
    // real workload replaces it the startup floor must be forgotten.
    paced(clock,box,1,PERIOD_GAPS,undefined,box.stamp);
    paced(clock,box,period,PERIOD_GAPS+8,undefined,box.stamp);
    assert.ok(Math.abs(clock.periodMs-period)<1e-8);
  }
});

test('frames that miss refreshes are not taken for a slower display',()=>{
  // A heavy view on a 60 Hz display: most frames take two or three refreshes, one in seven takes one.
  const {box,clock}=clockWith();let seed=11;
  const random=()=>((seed=(seed*1664525+1013904223)>>>0)/2**32);
  paced(clock,box,1000/60,PERIOD_GAPS,k=>k%7===3?1:random()<.7?2:3);
  assert.ok(Math.abs(clock.periodMs-1000/60)<1e-9,String(clock.periodMs));
  // The same display drawing every frame on time again.
  paced(clock,box,1000/60,PERIOD_GAPS,undefined,box.stamp);
  assert.ok(Math.abs(clock.periodMs-1000/60)<1e-9);
});

test('short compositor pulses on a remote display never permanently lower camera resolution',()=>{
  const {box,clock}=clockWith();
  // First steady flight. The next view kept its ~31 ms cadence but the
  // browser occasionally posted 1-3 ms stamps between two real frames.
  let stamp=paced(clock,box,31.25,PERIOD_GAPS);
  for(let n=0;n<3000;n++){
    stamp+=n%41===0?1.1+n%3*.6:32.5+n%3*.1;
    box.stamp=stamp;clock.read(stamp+2);
  }
  assert.equal(clock.periodMs,31.25);
  // Coherent, genuinely faster frames still count.
  paced(clock,box,1000/120,PERIOD_GAPS,undefined,stamp);
  assert.ok(Math.abs(clock.periodMs-1000/120)<1e-8);
});

test('only gaps between two frame stamps under PERIOD_LONGEST_MS count',()=>{
  const {box,clock}=clockWith();
  // Readings without a stamp of the frame's own (none, stale, ahead) are not paced by the display.
  for(let k=0,raw=1000;k<100;k++){raw+=k%2?27:36;box.stamp=k%3===0?undefined:k%3===1?raw-400:raw+5;clock.read(raw);}
  assert.equal(clock.periodMs,undefined);
  // A page that was away: its long gaps say nothing about the display.
  let vsync=5000;
  for(let k=0;k<60;k++){vsync+=PERIOD_LONGEST_MS+k;box.stamp=vsync;clock.read(vsync+1);}
  assert.equal(clock.periodMs,undefined);
  // The same stamp read twice in one frame is no gap.
  paced(clock,box,31.25,2*(PERIOD_FIRST+8),k=>k%2?1:0,vsync);
  assert.ok(Math.abs(clock.periodMs-31.25)<1e-9);
});

test('the map tells the render budget the display period and the last frame\'s main-thread time',async()=>{
  const source=await readFile(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
  // The same callback can contain guarded work after the timing sample.
  const post=source.match(/v\.scene\.postRender\.addEventListener\(\(\)=>\{(\s*const raw=this\.frameClock[\s\S]*?)^    \}\);/m)?.[1]??'';
  assert.match(post,/raw=this\.frameClock\?\.raw,end=performance\.now\(\),info=this\.frameInfo;/);
  assert.match(post,/if\(Number\.isFinite\(raw\)\)info\.cpuMs=end-raw;/,'render budget measures only the active draw');
  assert.match(post,/this\.timing\.complete\(raw,info\.preRender,end,info\.periodMs,this\.pendingTiles\);/);
  const frame=source.slice(source.indexOf('\n  frame() {'),source.indexOf('\n  viewRectangle() {'));
  assert.match(frame,/info\.periodMs=this\.frameClock\?\.periodMs;/);
  assert.match(frame,/this\.renderBudget\?\.update\(v\.camera,\{now,frameMs:[^\n]*\n\s*displayMs:info\.periodMs,cpuMs:info\.cpuMs,/);
  assert.match(frame,/this\.entityScene\.cameraFollowing=Boolean\(this\.tracking\|\|this\.approaching\|\|this\.flightAnchor\);/,
    'the names\' occlusion check is told while the camera follows an aircraft');
});

test('the map reads the frame time where a frame begins and places what moves at it',async()=>{
  const source=await readFile(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
  assert.match(source,/import \{FrameClock\} from '\.\/frame_clock\.js';/);
  assert.match(source,/scene\.initializeFrame=function\(\.\.\.args\)\{\s*globe\.frameShown=globe\.frameClock\.read\(performance\.now\(\)\);\s*const begun=begin\.apply\(this,args\);/,
    'read once, where the frame begins');
  assert.match(source,/const begun=begin\.apply\(this,args\);\s*\/\/[^\n]*\n\s*globe\.pictures\?\.begin\(globe\.frameShown\);\s*return begun;/,
    'a flight the page moves itself steps at that time, after the input and before the drawing');
  const frame=source.slice(source.indexOf('\n  frame() {'),source.indexOf('\n  viewRectangle() {'));
  assert.match(frame,/const shown=this\.frameShown\?\?\(this\.frameClock\?\?=new FrameClock\(\)\)\.read\(now\);this\.frameShown=null;\s*\n\s*this\.entityScene\?\.samples\?\.beginFrame\?\.\(shown\);/,
    'one step of the display cursor per frame, at the frame time');
  for(const call of ['this.cockpit?.update(shown);','this.stepApproach(shown,{maxStep:50})','this.entityScene.refreshPosition(centred,shown);',
    'this.springTarget(this.fleetTarget(centred,this.hullShare(centred,shown)),this.selected,shown,','this.followFlight(this.followedFlightSample,{now:shown});','this.entityScene.updateLod(this.selected,shown,'])
    assert.ok(frame.includes(call),call);
  // The frame timing and the glide keep the moment the code runs.
  for(const call of ['this.timing.record(now);','this.glideCamera(now);'])assert.ok(frame.includes(call),call);
});
